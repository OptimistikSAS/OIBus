import fs from 'node:fs/promises';
import path from 'node:path';

import type { OIBusObjectAttribute } from '../../../shared/model/connector/form.model';
import type { SouthItemSettings, SouthSettings } from '../../../shared/model/connector/south-settings.model';
import type { CommandPermission } from '../../../shared/model/domain/engine.model';
import type { OIBusCommandType } from '../../../shared/model/oia/command.model';
import { COMMAND_REQUIRED_PERMISSIONS } from '../../../shared/model/oia/command.model';
import type {
  OIBusBrowseRequestContent,
  OIBusCloseExploreRequestContent,
  OIBusConfigurationImportPreviewResult,
  OIBusGetServerTrustRequestContent,
  OIBusInteractiveSessionFileResult,
  OIBusInteractiveSessionRequestDTO,
  OIBusInteractiveSessionSouthContent,
  OIBusListScanModeNextExecutionsResult,
  OIBusPreviewWorkflowRequestContent,
  OIBusServerTrustResult,
  OIBusServerTrustTarget,
  OIBusStartExploreResult,
  OIBusTestLoggerRequestContent,
  OIBusTestSouthItemRequestContent,
  OIBusTestUpstreamProxyRequestContent,
  OIBusTrustServerIdentityRequestContent
} from '../../../shared/model/oia/interactive-session.model';
import {
  OIBUS_INTERACTIVE_SESSION_REQUEST_REQUIRED_COMMANDS,
  OIBUS_SERVER_TRUST_TARGET_COMMANDS
} from '../../../shared/model/oia/interactive-session.model';

import type { ILogger } from '../../model/logger.model';
import type { OIAnalyticsRegistration } from '../../model/oianalytics-registration.model';
import type CertificateService from '../certificate.service';
import type ConfigImportService from '../config-transfer/config-import.service';
import { ConfigImportError, describeConfigImportError } from '../config-transfer/config-import.service';
import { compareConfigurations, compareEngineSettings, getImportConsequences } from '../config-transfer/config-import-changes';
import { toImportedEngineSettings } from '../config-transfer/config-import-engine-settings';
import type ConfigTransferService from '../config-transfer/config-transfer.service';
import type ConfigurationWorkflowRunService from '../configuration-workflow-run.service';
import { encryptionService } from '../encryption.service';
import type HistoryQueryService from '../history-query.service';
import type NorthService from '../north.service';
import type OIBusService from '../oibus.service';
import type ScanModeService from '../scan-mode.service';
import type SouthService from '../south.service';
import { generateRandomId, getErrorMessage, withTimeout } from '../utils';
import { isCommandAllowed } from './command-permissions.utils';
import type OIAnalyticsClient from './oianalytics-client.service';
import type OIAnalyticsRegistrationService from './oianalytics-registration.service';
import { getPrivateCipherKeys } from './oianalytics-registration.service';

/** Interval between two polls of the requests of a session: a request waits at most this long before being executed. */
export const SESSION_POLL_INTERVAL_MS = 1000;
/** Like the test commands, a request opening a connection must not hang forever. */
export const SESSION_REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
/** A session OIAnalytics cannot be reached for during this long is closed (OIAnalytics expires it meanwhile). */
export const SESSION_UNREACHABLE_TIMEOUT_MS = 10 * 60 * 1000;
/** Results longer than this (OIAnalytics accepts 1 000 000 characters inline) are uploaded as a file. */
export const MAX_INLINE_RESULT_LENGTH = 900_000;
/** How many of the next executions of each scan mode are listed */
export const SCAN_MODE_NEXT_EXECUTIONS_COUNT = 5;

interface InteractiveSession {
  id: string;
  /** The explores started by the requests of the session: only they can be browsed and closed through it. */
  exploreIds: Set<string>;
  pollTimeout: NodeJS.Timeout | null;
  lastReachedAt: number;
  closed: boolean;
}

/**
 * Executes the interactive sessions opened by OIAnalytics with `open-interactive-session` commands: each open session
 * polls its requests at a short interval, executes them concurrently (exploring a data source, testing a connection,
 * previewing a configuration workflow or an import) and sends their results back. A session is closed when OIAnalytics answers it does
 * not exist anymore (closed by the user, or expired), when OIAnalytics cannot be reached for too long, when OIBus is not
 * registered anymore, or when OIBus stops. The explores of a session are closed with it.
 */
/**
 * The names of the permissions, as OIBus and OIAnalytics show them, for the errors OIAnalytics shows its user.
 */
const COMMAND_PERMISSION_LABELS: Readonly<Record<CommandPermission, string>> = {
  updateVersion: 'Update version',
  operate: 'Operate',
  configureEngine: 'Engine settings',
  configureDataFlow: 'Data flow',
  manageCertificates: 'Manage certificates',
  configureCustomCode: 'Custom code',
  manageAccess: 'Manage access',
  manageRegistration: 'Manage registration',
  connectToDataSources: 'Connect to data sources',
  manageCache: 'Manage cache',
  diagnostics: 'Diagnostics',
  setpoint: 'Setpoints'
};

export default class OIAnalyticsSessionService {
  private readonly sessions = new Map<string, InteractiveSession>();

  private oIAnalyticsRegistrationService: OIAnalyticsRegistrationService;
  private oIAnalyticsClient: OIAnalyticsClient;
  private southService: SouthService;
  private northService: NorthService;
  private historyQueryService: HistoryQueryService;
  private configurationWorkflowRunService: ConfigurationWorkflowRunService;
  private oIBusService: OIBusService;
  private certificateService: CertificateService;
  private scanModeService: ScanModeService;
  private configImportService: ConfigImportService;
  private configTransferService: ConfigTransferService;
  private logger: ILogger;
  private tmpFolder: string;

  constructor(
    oIAnalyticsRegistrationService: OIAnalyticsRegistrationService,
    oIAnalyticsClient: OIAnalyticsClient,
    southService: SouthService,
    northService: NorthService,
    historyQueryService: HistoryQueryService,
    configurationWorkflowRunService: ConfigurationWorkflowRunService,
    oIBusService: OIBusService,
    certificateService: CertificateService,
    scanModeService: ScanModeService,
    configImportService: ConfigImportService,
    configTransferService: ConfigTransferService,
    logger: ILogger,
    tmpFolder: string
  ) {
    this.oIAnalyticsRegistrationService = oIAnalyticsRegistrationService;
    this.oIAnalyticsClient = oIAnalyticsClient;
    this.southService = southService;
    this.northService = northService;
    this.historyQueryService = historyQueryService;
    this.configurationWorkflowRunService = configurationWorkflowRunService;
    this.oIBusService = oIBusService;
    this.certificateService = certificateService;
    this.scanModeService = scanModeService;
    this.configImportService = configImportService;
    this.configTransferService = configTransferService;
    this.logger = logger;
    this.tmpFolder = tmpFolder;
  }

  setLogger(logger: ILogger): void {
    this.logger = logger;
  }

  /**
   * Opens the given session, and starts polling its requests. Opening a session already open does nothing.
   */
  open(sessionId: string): void {
    if (this.sessions.has(sessionId)) {
      return;
    }
    const session: InteractiveSession = {
      id: sessionId,
      exploreIds: new Set(),
      pollTimeout: null,
      lastReachedAt: Date.now(),
      closed: false
    };
    this.sessions.set(sessionId, session);
    this.logger.info(`Interactive session ${sessionId} opened`);
    this.schedulePoll(session, 0);
  }

  getOpenSessionIds(): Array<string> {
    return [...this.sessions.keys()];
  }

  /**
   * Closes every session, telling OIAnalytics so when possible. Called when OIBus stops.
   */
  async stop(): Promise<void> {
    const registration = this.oIAnalyticsRegistrationService.getRegistrationSettings();
    await Promise.all(
      [...this.sessions.values()].map(async session => {
        await this.closeLocally(session);
        if (registration?.status === 'REGISTERED') {
          try {
            await this.oIAnalyticsClient.closeSession(registration, session.id);
          } catch (error: unknown) {
            this.logger.debug(`Could not close interactive session ${session.id} on OIAnalytics: ${getErrorMessage(error)}`);
          }
        }
      })
    );
  }

  private schedulePoll(session: InteractiveSession, delay: number): void {
    if (session.closed) return;
    session.pollTimeout = setTimeout(() => this.poll(session), delay);
  }

  private async poll(session: InteractiveSession): Promise<void> {
    session.pollTimeout = null;
    if (session.closed) return;
    const registration = this.oIAnalyticsRegistrationService.getRegistrationSettings();
    if (registration?.status !== 'REGISTERED') {
      this.logger.info(`OIBus is not registered anymore: interactive session ${session.id} closed`);
      await this.closeLocally(session);
      return;
    }
    if (!isCommandAllowed('open-interactive-session', registration.allowedCommands)) {
      this.logger.info(`OIAnalytics is not allowed to open interactive sessions anymore: interactive session ${session.id} closed`);
      await this.closeLocally(session);
      try {
        await this.oIAnalyticsClient.closeSession(registration, session.id);
      } catch (error: unknown) {
        this.logger.debug(`Could not close interactive session ${session.id} on OIAnalytics: ${getErrorMessage(error)}`);
      }
      return;
    }

    let requests: Array<OIBusInteractiveSessionRequestDTO>;
    try {
      requests = await this.oIAnalyticsClient.retrieveSessionRequests(registration, session.id);
    } catch (error: unknown) {
      const message = getErrorMessage(error);
      if (message.startsWith('404 - ')) {
        this.logger.info(`Interactive session ${session.id} closed by OIAnalytics`);
        await this.closeLocally(session);
      } else if (Date.now() - session.lastReachedAt >= SESSION_UNREACHABLE_TIMEOUT_MS) {
        this.logger.warn(`OIAnalytics unreachable for too long: interactive session ${session.id} closed. Last error: ${message}`);
        await this.closeLocally(session);
      } else {
        this.logger.warn(`Error while retrieving the requests of interactive session ${session.id}: ${message}`);
        this.schedulePoll(session, registration.commandRetryInterval * 1000);
      }
      return;
    }

    session.lastReachedAt = Date.now();
    for (const request of requests) {
      // Not awaited: a long request (a connection test timing out) must not delay the others
      this.executeRequest(session, registration, request).catch((error: unknown) =>
        this.logger.error(`Error while executing request ${request.id} of interactive session ${session.id}: ${getErrorMessage(error)}`)
      );
    }
    this.schedulePoll(session, SESSION_POLL_INTERVAL_MS);
  }

  private async executeRequest(
    session: InteractiveSession,
    registration: OIAnalyticsRegistration,
    request: OIBusInteractiveSessionRequestDTO
  ): Promise<void> {
    this.logger.debug(`Executing request ${request.type} (${request.id}) of interactive session ${session.id}`);
    let status: 'COMPLETED' | 'ERRORED';
    let result: unknown;
    try {
      result = await withTimeout(this.handleRequest(session, registration, request), SESSION_REQUEST_TIMEOUT_MS, request.type);
      status = 'COMPLETED';
    } catch (error: unknown) {
      result = getErrorMessage(error);
      status = 'ERRORED';
    }
    await this.sendResult(session, registration, request, status, result ?? null);
  }

  private async sendResult(
    session: InteractiveSession,
    registration: OIAnalyticsRegistration,
    request: OIBusInteractiveSessionRequestDTO,
    status: 'COMPLETED' | 'ERRORED',
    result: unknown
  ): Promise<void> {
    const serializedResult = JSON.stringify(result);
    if (serializedResult.length <= MAX_INLINE_RESULT_LENGTH) {
      await this.oIAnalyticsClient.completeSessionRequest(registration, session.id, request.id, { status, result });
      return;
    }

    // Named by OIBus: neither the id nor the type of the request, which OIAnalytics sends, is part of the path
    const fileName = `${request.type.toLowerCase().replaceAll('_', '-')}-result.json`;
    const filePath = path.resolve(this.tmpFolder, `session-request-${generateRandomId()}.json`);
    try {
      await fs.writeFile(filePath, serializedResult);
      await this.oIAnalyticsClient.uploadSessionRequestFile(registration, session.id, request.id, filePath, fileName);
    } finally {
      await fs.rm(filePath, { force: true });
    }
    const fileResult: OIBusInteractiveSessionFileResult = { fileName, size: Buffer.byteLength(serializedResult) };
    await this.oIAnalyticsClient.completeSessionRequest(registration, session.id, request.id, { status, result: fileResult });
  }

  private async handleRequest(
    session: InteractiveSession,
    registration: OIAnalyticsRegistration,
    request: OIBusInteractiveSessionRequestDTO
  ): Promise<unknown> {
    this.checkAllowedCommands(request, registration, OIBUS_INTERACTIVE_SESSION_REQUEST_REQUIRED_COMMANDS[request.type] ?? []);
    switch (request.type) {
      case 'START_EXPLORE': {
        const content = this.decryptSouthContent(request.content as OIBusInteractiveSessionSouthContent, registration);
        const explore = await this.southService.startExplore(
          content.southId,
          content.southType,
          content.settings,
          this.formFingerprint(content, registration)
        );
        if (session.closed) {
          // The session was closed while connecting: its explores have already been closed
          await this.southService.closeExplore(explore.sessionId);
          throw new Error(`Interactive session ${session.id} closed`);
        }
        session.exploreIds.add(explore.sessionId);
        const result: OIBusStartExploreResult = { exploreId: explore.sessionId, entries: explore.entries };
        return result;
      }
      case 'BROWSE': {
        const content = request.content as OIBusBrowseRequestContent;
        this.checkExplore(session, content.exploreId);
        return await this.southService.browseExplore(content.exploreId, content.parentId);
      }
      case 'CLOSE_EXPLORE': {
        const content = request.content as OIBusCloseExploreRequestContent;
        this.checkExplore(session, content.exploreId);
        session.exploreIds.delete(content.exploreId);
        await this.southService.closeExplore(content.exploreId);
        return null;
      }
      case 'TEST_SOUTH_CONNECTION': {
        const content = this.decryptSouthContent(request.content as OIBusInteractiveSessionSouthContent, registration);
        // OIAnalytics shows the identity of a server not trusted, for the user to review and trust it
        return await this.southService.testSouth(
          content.southId,
          content.southType,
          content.settings,
          this.formFingerprint(content, registration),
          true
        );
      }
      case 'TEST_SOUTH_ITEM': {
        const content = this.decryptSouthContent(
          request.content as OIBusTestSouthItemRequestContent,
          registration
        ) as OIBusTestSouthItemRequestContent & { southId: string };
        const itemSettings = this.decryptItemSettings(content, registration);
        return await this.southService.testItem(
          content.southId,
          content.southType,
          content.itemName,
          content.settings,
          itemSettings,
          content.testingSettings,
          undefined,
          this.formFingerprint(content, registration)
        );
      }
      case 'PREVIEW_WORKFLOW': {
        const content = this.decryptSouthContent(
          request.content as OIBusPreviewWorkflowRequestContent,
          registration
        ) as OIBusPreviewWorkflowRequestContent & { southId: string };
        return await this.configurationWorkflowRunService.previewCommand(
          content.southId,
          content.southType,
          content.settings,
          content.workflowId,
          content.workflow,
          this.formFingerprint(content, registration)
        );
      }
      case 'GET_SERVER_TRUST': {
        const content = request.content as OIBusGetServerTrustRequestContent;
        const state = this.serverTrustOf(
          content,
          id => this.southService.getServerTrustState(id),
          id => this.northService.getServerTrustState(id),
          (id, side) => this.historyQueryService.getServerTrustState(id, side)
        );
        if (!content.withPresented) {
          return state;
        }
        try {
          const presented = await this.serverTrustOf(
            content,
            id => this.southService.retrieveSavedServerIdentity(id),
            id => this.northService.retrieveSavedServerIdentity(id),
            (id, side) => this.historyQueryService.retrieveSavedServerIdentity(id, side)
          );
          return { ...state, presented, presentedError: null } satisfies OIBusServerTrustResult;
        } catch (error: unknown) {
          return { ...state, presented: null, presentedError: getErrorMessage(error) } satisfies OIBusServerTrustResult;
        }
      }
      case 'TRUST_SERVER_IDENTITY': {
        const content = request.content as OIBusTrustServerIdentityRequestContent;
        this.checkAllowedCommands(request, registration, [OIBUS_SERVER_TRUST_TARGET_COMMANDS[content.target]].filter(Boolean));
        await this.serverTrustOf(
          content,
          id => this.southService.trustServerIdentity(id, content.fingerprint, 'oianalytics'),
          id => this.northService.trustServerIdentity(id, content.fingerprint, 'oianalytics'),
          (id, side) => this.historyQueryService.trustServerIdentity(id, side, content.fingerprint, 'oianalytics')
        );
        return null;
      }
      case 'LIST_CERTIFICATE_AUTHORITIES':
        return this.certificateService.listAuthorities();
      case 'LIST_SCAN_MODE_NEXT_EXECUTIONS':
        return this.scanModeService.findAllNextExecutions(SCAN_MODE_NEXT_EXECUTIONS_COUNT) satisfies OIBusListScanModeNextExecutionsResult;
      case 'PREVIEW_CONFIGURATION_IMPORT':
        return await this.previewConfigurationImport(session, registration, request);
      case 'TEST_LOKI':
        // OIAnalytics shows the identity of a server not trusted, for the user to review it
        return await this.oIBusService.testLoki(
          this.decryptLoggerContent(request.content as OIBusTestLoggerRequestContent, registration),
          true
        );
      case 'TEST_SYSLOG':
        return await this.oIBusService.testSyslog(
          this.decryptLoggerContent(request.content as OIBusTestLoggerRequestContent, registration),
          true
        );
      case 'TEST_UPSTREAM_PROXY':
        return await this.oIBusService.testUpstreamProxy(request.content as OIBusTestUpstreamProxyRequestContent, true);
      default:
        throw new Error(`Interactive session request type "${request.type}" not supported`);
    }
  }

  /**
   * Tells what importing the configuration file of the request would change, without writing anything: the same checks as the
   * `import-configuration` command, then the comparison with the current configuration.
   */
  private async previewConfigurationImport(
    session: InteractiveSession,
    registration: OIAnalyticsRegistration,
    request: OIBusInteractiveSessionRequestDTO
  ): Promise<OIBusConfigurationImportPreviewResult> {
    const fileContent = await this.oIAnalyticsClient.retrieveSessionRequestConfigurationFile(registration, session.id, request.id);
    let configuration: unknown;
    try {
      configuration = JSON.parse(fileContent);
    } catch {
      throw new Error('The configuration file is not valid JSON');
    }
    try {
      const { fromVersion, toVersion, appliedUpgrades, config } = await this.configImportService.previewConfiguration(configuration);
      const { config: current } = this.configTransferService.exportConfiguration();
      const currentEngine = this.oIBusService.getEngineSettings();
      const importedEngine = toImportedEngineSettings(config.engine.settings, currentEngine);
      return {
        fromVersion,
        toVersion,
        appliedUpgrades,
        engine: compareEngineSettings(currentEngine, importedEngine.command),
        sections: compareConfigurations(current, config),
        consequences: getImportConsequences(currentEngine, config, importedEngine)
      };
    } catch (error: unknown) {
      throw error instanceof ConfigImportError ? new Error(describeConfigImportError(error)) : error;
    }
  }

  /** Decrypts the password of Loki, encrypted with the public key of OIBus as in the command updating the logging settings */
  private decryptLoggerContent(
    content: OIBusTestLoggerRequestContent,
    registration: OIAnalyticsRegistration
  ): OIBusTestLoggerRequestContent {
    const password = content.loki.password
      ? encryptionService.decryptTextWithPrivateKey(content.loki.password, getPrivateCipherKeys(registration))
      : '';
    return { ...content, loki: { ...content.loki, password } };
  }

  /**
   * Refuses the request when OIAnalytics is not allowed to send one of the commands it requires, naming them with the
   * permissions which allow them, as OIBus and OIAnalytics show them.
   */
  private checkAllowedCommands(
    request: OIBusInteractiveSessionRequestDTO,
    registration: OIAnalyticsRegistration,
    requiredCommands: ReadonlyArray<OIBusCommandType>
  ): void {
    const missingCommands = requiredCommands.filter(type => !isCommandAllowed(type, registration.allowedCommands));
    if (missingCommands.length > 0) {
      throw new Error(
        `OIAnalytics is not allowed to request ${request.type}: it requires the command ${missingCommands
          .map(
            type =>
              `${type} (${COMMAND_REQUIRED_PERMISSIONS[type]
                .map(permission => `${COMMAND_PERMISSION_LABELS[permission]} permission`)
                .join(', ')})`
          )
          .join(', ')}`
      );
    }
  }

  /**
   * The fingerprint of the identity trusted in the form of the South connector in OIAnalytics, which the request trusts when
   * the server presents it: ignored when OIAnalytics is not allowed to update South connectors, as trusting an identity
   * requires.
   */
  private formFingerprint(content: OIBusInteractiveSessionSouthContent, registration: OIAnalyticsRegistration): string | null {
    return isCommandAllowed(OIBUS_SERVER_TRUST_TARGET_COMMANDS.south, registration.allowedCommands)
      ? (content.trustedFingerprint ?? null)
      : null;
  }

  /**
   * Applies the operation matching the target of a server trust request: its South or North connector, or a side of its
   * history query.
   */
  private serverTrustOf<T>(
    content: OIBusServerTrustTarget,
    south: (id: string) => T,
    north: (id: string) => T,
    historyQuery: (id: string, side: 'south' | 'north') => T
  ): T {
    switch (content.target) {
      case 'south':
        return south(content.id);
      case 'north':
        return north(content.id);
      case 'history-query':
        if (content.side !== 'south' && content.side !== 'north') {
          throw new Error(`The side of history query "${content.id}" whose server is concerned is missing`);
        }
        return historyQuery(content.id, content.side);
      default:
        throw new Error(`Unknown target "${content.target}" of a server trust request`);
    }
  }

  private checkExplore(session: InteractiveSession, exploreId: string): void {
    if (!session.exploreIds.has(exploreId)) {
      throw new Error(`Explore "${exploreId}" not found in interactive session ${session.id}`);
    }
  }

  /**
   * Decrypts the secrets of the settings sent by OIAnalytics (encrypted with the public key of OIBus), and resolves the
   * connector ID the South service expects for a connector not saved yet.
   */
  private decryptSouthContent<T extends OIBusInteractiveSessionSouthContent>(
    content: T,
    registration: OIAnalyticsRegistration
  ): Omit<T, 'southId'> & { southId: string; settings: SouthSettings } {
    const manifest = this.southService.getManifest(content.southType);
    const settings = encryptionService.decryptSecretsWithPrivateKey(
      content.settings,
      manifest.settings,
      getPrivateCipherKeys(registration)
    );
    return { ...content, southId: content.southId ?? 'create', settings };
  }

  private decryptItemSettings(content: OIBusTestSouthItemRequestContent, registration: OIAnalyticsRegistration): SouthItemSettings {
    const manifest = this.southService.getManifest(content.southType);
    const itemSettingsManifest = manifest.items.rootAttribute.attributes.find(
      attribute => attribute.key === 'settings'
    )! as OIBusObjectAttribute;
    return encryptionService.decryptSecretsWithPrivateKey(content.itemSettings, itemSettingsManifest, getPrivateCipherKeys(registration));
  }

  private async closeLocally(session: InteractiveSession): Promise<void> {
    session.closed = true;
    if (session.pollTimeout) {
      clearTimeout(session.pollTimeout);
      session.pollTimeout = null;
    }
    this.sessions.delete(session.id);
    for (const exploreId of session.exploreIds) {
      try {
        await this.southService.closeExplore(exploreId);
      } catch (error: unknown) {
        this.logger.debug(`Could not close explore ${exploreId} of interactive session ${session.id}: ${getErrorMessage(error)}`);
      }
    }
    session.exploreIds.clear();
  }
}
