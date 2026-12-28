import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { DateTime } from 'luxon';

import type { HistoryQueryCommandDTO } from '../../../shared/model/api/history-query.model';
import type { NorthConnectorCommandDTO } from '../../../shared/model/api/north-connector.model';
import type { ScanModeCommandDTO } from '../../../shared/model/api/scan-mode.model';
import type { ServerTrustCommandDTO } from '../../../shared/model/api/server-identity.model';
import type {
  SouthConnectorCommandDTO,
  SouthConnectorItemCommandDTO,
  SouthConnectorItemTestResult
} from '../../../shared/model/api/south-connector.model';
import type { OIBusContent } from '../../../shared/model/common/content.model';
import type { Page } from '../../../shared/model/common/types';
import type { OIBusObjectAttribute } from '../../../shared/model/connector/form.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';
import type { FileTruncation } from '../../../shared/model/domain/south-connector.model';
import type {
  BaseOIBusCommandDTO,
  CommandSearchParam,
  OIBusCommandDTO,
  OIBusTestTransformerItemCommandContent,
  OIBusUploadedFileCommandResult
} from '../../../shared/model/oia/command.model';
import type { ConfigImportResponseDTO } from '../../../shared/model/oia/config-transfer.model';
import type { OIBusServerTrustTarget } from '../../../shared/model/oia/interactive-session.model';
import { OIBUS_SERVER_TRUST_TARGET_COMMANDS } from '../../../shared/model/oia/interactive-session.model';

import { version } from '../../../package.json';
import type { ILogger } from '../../model/logger.model';
import type {
  OIBusCommand,
  OIBusCreateCertificateCommand,
  OIBusCreateCustomTransformerCommand,
  OIBusCreateHistoryQueryCommand,
  OIBusCreateNorthConnectorCommand,
  OIBusCreateOrUpdateHistoryQuerySouthItemsFromCSVCommand,
  OIBusCreateOrUpdateSouthConnectorItemsFromCSVCommand,
  OIBusCreateScanModeCommand,
  OIBusCreateSouthConnectorCommand,
  OIBusDeleteCertificateCommand,
  OIBusDeleteCustomTransformerCommand,
  OIBusDeleteHistoryQueryCommand,
  OIBusDeleteNorthConnectorCommand,
  OIBusDeleteScanModeCommand,
  OIBusDeleteSouthConnectorCommand,
  OIBusDumpMemoryCommand,
  OIBusGetHistoryCacheFileContentCommand,
  OIBusGetNorthCacheFileContentCommand,
  OIBusImportCertificateCommand,
  OIBusImportConfigurationCommand,
  OIBusOpenInteractiveSessionCommand,
  OIBusReinstateCertificateCommand,
  OIBusRestartEngineCommand,
  OIBusRetrieveLogsDatabaseCommand,
  OIBusRevokeCertificateAuthorityCommand,
  OIBusRevokeCertificateCommand,
  OIBusSearchHistoryCacheContentCommand,
  OIBusSearchNorthCacheContentCommand,
  OIBusSetpointCommand,
  OIBusTestCustomTransformerCommand,
  OIBusTestHistoryQueryNorthConnectionCommand,
  OIBusTestHistoryQuerySouthConnectionCommand,
  OIBusTestHistoryQuerySouthItemCommand,
  OIBusTestNorthConnectorCommand,
  OIBusTestSouthConnectorCommand,
  OIBusTestSouthConnectorItemCommand,
  OIBusTestTransformerCommand,
  OIBusUpdateCertificateCommand,
  OIBusUpdateCustomTransformerCommand,
  OIBusUpdateEngineGeneralCommand,
  OIBusUpdateEngineLoggerCommand,
  OIBusUpdateEngineProxyCommand,
  OIBusUpdateEngineTransformationCommand,
  OIBusUpdateEngineWebServerCommand,
  OIBusUpdateHistoryCacheContentCommand,
  OIBusUpdateHistoryQueryCommand,
  OIBusUpdateHistoryQueryStatusCommand,
  OIBusUpdateNorthCacheContentCommand,
  OIBusUpdateNorthConnectorCommand,
  OIBusUpdateNorthConnectorStatusCommand,
  OIBusUpdateRegistrationSettingsCommand,
  OIBusUpdateScanModeCommand,
  OIBusUpdateSouthConnectorCommand,
  OIBusUpdateSouthConnectorStatusCommand,
  OIBusUpdateVersionCommand
} from '../../model/oianalytics-command.model';
import type { OIAnalyticsRegistration } from '../../model/oianalytics-registration.model';
import { NotFoundError, OIAnalyticsResponseError } from '../../model/types';
import type OIAnalyticsCommandRepository from '../../repository/config/oianalytics-command.repository';
import type CertificateService from '../certificate.service';
import type ConfigImportService from '../config-transfer/config-import.service';
import { ConfigImportError, describeConfigImportError } from '../config-transfer/config-import.service';
import { encryptionService } from '../encryption.service';
import { writeRedactedHeapSnapshot } from '../heap-snapshot';
import type HistoryQueryService from '../history-query.service';
import { toHistoryQueryItemDTO } from '../history-query-item-dto.utils';
import type NorthService from '../north.service';
import type OIBusService from '../oibus.service';
import type ScanModeService from '../scan-mode.service';
import type SouthService from '../south.service';
import { toSouthConnectorItemDTO } from '../south-connector-dto.utils';
import type TransformerService from '../transformer.service';
import {
  delay,
  getErrorMessage,
  getFileSha256,
  getOIBusInfo,
  makeExecutable,
  sanitizeFilename,
  unzip,
  withTimeout,
  zipFile
} from '../utils';
import { isCommandAllowed } from './command-permissions.utils';
import { withoutCommandSecrets } from './command-secrets.utils';
import { OIANALYTICS_FETCH_COMMAND_TYPES } from './oianalytics.model';
import type OIAnalyticsClient from './oianalytics-client.service';
import type OIAnalyticsMessageService from './oianalytics-message.service';
import type OIAnalyticsRegistrationService from './oianalytics-registration.service';
import { getPrivateCipherKeys } from './oianalytics-registration.service';
import type OIAnalyticsSessionService from './oianalytics-session.service';
import { getUpdateChannelRefusal, getUpdateDigestRefusal, isExpectedDigest } from './update-verification.utils';

const UPDATE_SETTINGS_FILE = 'update.json';

// Test commands open real connections whose timeouts are controlled by the remote
// system, not by OIBus. Without a deadline here, a hung connection keeps
// `isExecutingCommand` true forever, blocking every subsequent command.
const TEST_COMMAND_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

// The commands uploading a file, which they write in a temporary folder named after their type (see uploadZippedFile)
const UPLOAD_COMMAND_TYPES: ReadonlyArray<OIBusCommand['type']> = ['dump-memory', 'retrieve-logs-database'];

// The commands whose content is downloaded from OIAnalytics when they are executed
const CONTENT_FILE_COMMAND_TYPES = [
  'create-south',
  'update-south',
  'create-or-update-south-items-from-csv',
  'create-north',
  'update-north',
  'create-history-query',
  'update-history-query',
  'create-or-update-history-query-south-items-from-csv'
] as const satisfies ReadonlyArray<OIBusCommand['type']>;
type OIBusContentFileCommand = Extract<OIBusCommand, { type: (typeof CONTENT_FILE_COMMAND_TYPES)[number] }>;

const hasContentFile = (command: OIBusCommand): command is OIBusContentFileCommand =>
  (CONTENT_FILE_COMMAND_TYPES as ReadonlyArray<OIBusCommand['type']>).includes(command.type);

/** The content of a command can't be retrieved, and trying again would not help */
class CommandContentError extends Error {}

/** What OIAnalytics reads of a command whose status changed: it already has the rest of it */
const toCommandStatusUpdate = ({ id, status, result, retrievedDate, completedDate }: OIBusCommand) => ({
  id,
  status,
  result,
  retrievedDate,
  completedDate
});

export default class OIAnalyticsCommandService {
  private isRetrievingCommands = false;
  private isExecutingCommand = false;
  private isAckFlushInProgress = false;
  private readonly ackQueue = new Map<string, OIBusCommand>();
  private refreshCommandsTimeout: NodeJS.Timeout | null = null;
  private ackRetryTimeout: NodeJS.Timeout | null = null;
  private stopped = false;
  public commandEvent: EventEmitter = new EventEmitter(); // Used to trigger command execution

  private oIAnalyticsCommandRepository: OIAnalyticsCommandRepository;
  private oIAnalyticsRegistrationService: OIAnalyticsRegistrationService;
  private oIAnalyticsMessageService: OIAnalyticsMessageService;
  private oIAnalyticsClient: OIAnalyticsClient;
  private oIBusService: OIBusService;
  private scanModeService: ScanModeService;
  private certificateService: CertificateService;
  private southService: SouthService;
  private northService: NorthService;
  private historyQueryService: HistoryQueryService;
  private transformerService: TransformerService;
  private configImportService: ConfigImportService;
  private oIAnalyticsSessionService: OIAnalyticsSessionService;
  private logger: ILogger;
  private binaryFolder: string;
  private logsDatabasePath: string;
  private tmpFolder: string;
  private ignoreRemoteUpdate: boolean;

  constructor(
    oIAnalyticsCommandRepository: OIAnalyticsCommandRepository,
    oIAnalyticsRegistrationService: OIAnalyticsRegistrationService,
    oIAnalyticsMessageService: OIAnalyticsMessageService,
    oIAnalyticsClient: OIAnalyticsClient,
    oIBusService: OIBusService,
    scanModeService: ScanModeService,
    certificateService: CertificateService,
    southService: SouthService,
    northService: NorthService,
    historyQueryService: HistoryQueryService,
    transformerService: TransformerService,
    configImportService: ConfigImportService,
    oIAnalyticsSessionService: OIAnalyticsSessionService,
    logger: ILogger,
    binaryFolder: string,
    logsDatabasePath: string,
    tmpFolder: string,
    ignoreRemoteUpdate: boolean,
    launcherVersion: string
  ) {
    this.oIAnalyticsCommandRepository = oIAnalyticsCommandRepository;
    this.oIAnalyticsRegistrationService = oIAnalyticsRegistrationService;
    this.oIAnalyticsMessageService = oIAnalyticsMessageService;
    this.oIAnalyticsClient = oIAnalyticsClient;
    this.oIBusService = oIBusService;
    this.scanModeService = scanModeService;
    this.certificateService = certificateService;
    this.southService = southService;
    this.northService = northService;
    this.historyQueryService = historyQueryService;
    this.transformerService = transformerService;
    this.configImportService = configImportService;
    this.oIAnalyticsSessionService = oIAnalyticsSessionService;
    this.logger = logger;
    this.binaryFolder = binaryFolder;
    this.logsDatabasePath = logsDatabasePath;
    this.tmpFolder = tmpFolder;
    this.ignoreRemoteUpdate = ignoreRemoteUpdate;
    const engineSettings = this.oIBusService.getEngineSettings();
    const currentUpgradeCommand = this.oIAnalyticsCommandRepository.list({
      status: ['RUNNING'],
      types: ['update-version'],
      ack: undefined,
      start: undefined,
      end: undefined
    });
    if (currentUpgradeCommand.length > 0) {
      const updateVersion = (currentUpgradeCommand[0] as OIBusUpdateVersionCommand).commandContent.version.startsWith('v')
        ? (currentUpgradeCommand[0] as OIBusUpdateVersionCommand).commandContent.version.slice(1)
        : (currentUpgradeCommand[0] as OIBusUpdateVersionCommand).commandContent.version;
      if (engineSettings.version !== updateVersion || engineSettings.launcherVersion !== launcherVersion) {
        this.oIBusService.updateOIBusVersion(updateVersion, launcherVersion);
        this.oIAnalyticsCommandRepository.markAsCompleted(
          currentUpgradeCommand[0].id,
          DateTime.now().toUTC().toISO(),
          `OIBus updated to version ${updateVersion}, launcher updated to version ${launcherVersion}`
        );
        this.logger.info(`OIBus updated to version ${version}, launcher updated to version ${launcherVersion}`);
      } else {
        this.oIAnalyticsCommandRepository.markAsErrored(
          currentUpgradeCommand[0].id,
          `OIBus has not been updated. Rollback to version ${version}`
        );
      }
    } else if (engineSettings.version !== version || engineSettings.launcherVersion !== launcherVersion) {
      this.oIBusService.updateOIBusVersion(version, launcherVersion);
      this.logger.info(`OIBus updated to version ${version}, launcher updated to version ${launcherVersion}`);
    }
    this.failInterruptedCommands();
  }

  /**
   * A command still running at startup was interrupted by a crash or a kill of OIBus (commands that restart OIBus on
   * purpose are completed beforehand, and the update is handled above). Running it again could crash OIBus again, and
   * then forever on each restart, blocking every other command: fail it instead, OIAnalytics can send it again.
   */
  private failInterruptedCommands(): void {
    const interruptedCommands = this.oIAnalyticsCommandRepository.list({
      status: ['RUNNING'],
      types: [],
      ack: undefined,
      start: undefined,
      end: undefined
    });
    for (const command of interruptedCommands) {
      this.oIAnalyticsCommandRepository.markAsErrored(command.id, 'OIBus stopped unexpectedly while executing this command');
      this.removeSecretOptions(command.id);
      this.logger.warn(`Command ${command.id} of type ${command.type} interrupted by an unexpected stop of OIBus: marked as errored`);
    }
  }

  async start(): Promise<void> {
    this.oIBusService.loggerEvent.on('updated', (logger: ILogger) => {
      this.logger = logger;
      this.oIAnalyticsSessionService.setLogger(logger);
    });

    this.oIAnalyticsRegistrationService.registrationEvent.on('updated', async () => {
      if (this.stopped) return;
      if (this.refreshCommandsTimeout) {
        clearTimeout(this.refreshCommandsTimeout);
        this.refreshCommandsTimeout = null;
      }
      await this.refreshCommands();
    });

    // Before any command is executed
    await this.removeInterruptedUploads();

    this.commandEvent.on('next', async () => {
      await this.processNextCommand();
    });
    this.commandEvent.emit('next');

    await this.refreshCommands();
  }

  /**
   * Removes the temporary folders of the commands uploading a file (see `uploadZippedFile`) OIBus was executing when it stopped
   */
  private async removeInterruptedUploads(): Promise<void> {
    try {
      const folders = (await fs.readdir(this.tmpFolder, { withFileTypes: true })).filter(
        entry => entry.isDirectory() && UPLOAD_COMMAND_TYPES.some(type => entry.name.startsWith(`${type}-`))
      );
      for (const folder of folders) {
        await fs.rm(path.join(this.tmpFolder, folder.name), { recursive: true, force: true });
      }
    } catch (error: unknown) {
      // The folder is created by the first command which needs it
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.logger.error(`Could not remove the temporary files of the interrupted commands: ${getErrorMessage(error)}`);
      }
    }
  }

  search(searchParams: CommandSearchParam): Page<OIBusCommand> {
    return this.oIAnalyticsCommandRepository.search(searchParams);
  }

  findById(commandId: string): OIBusCommand {
    const command = this.oIAnalyticsCommandRepository.findById(commandId);
    if (!command) {
      throw new NotFoundError(`OIAnalytics command "${commandId}" not found`);
    }
    return command;
  }

  delete(commandId: string): void {
    const command = this.findById(commandId);
    return this.oIAnalyticsCommandRepository.delete(command.id);
  }

  async refreshCommands(): Promise<void> {
    if (this.stopped) return;
    const registration = this.oIAnalyticsRegistrationService.getRegistrationSettings()!;
    if (registration.status !== 'REGISTERED') {
      this.logger.trace(`OIAnalytics not registered. OIBus won't retrieve commands`);
      return;
    }

    if (this.isRetrievingCommands) {
      this.logger.warn(
        `OIBus is already retrieving commands from OIAnalytics. Increase refresh interval (currently ${registration.commandRefreshInterval} seconds)`
      );
      this.refreshCommandsTimeout = setTimeout(this.refreshCommands.bind(this), registration.commandRefreshInterval * 1000);
      return;
    }
    this.isRetrievingCommands = true;

    try {
      // First, check if the commands already retrieved have been canceled
      await this.checkForCancelledCommands(registration);
      // Second, retrieve commands from OIAnalytics
      await this.fetchNewCommands(registration);
      // Third, acknowledge commands whose execution has completed
      await this.acknowledgeCommands(registration);
    } catch (error: unknown) {
      this.isRetrievingCommands = false;
      this.logger.error(getErrorMessage(error));
      this.refreshCommandsTimeout = setTimeout(this.refreshCommands.bind(this), registration.commandRetryInterval * 1000);
      return;
    }

    this.isRetrievingCommands = false;
    this.refreshCommandsTimeout = setTimeout(this.refreshCommands.bind(this), registration.commandRefreshInterval * 1000);
    this.commandEvent.emit('next');
  }

  async acknowledgeCommands(registration: OIAnalyticsRegistration): Promise<void> {
    const commandsToAck = this.oIAnalyticsCommandRepository.list({
      status: [],
      types: [],
      ack: false,
      start: undefined,
      end: undefined
    });
    if (commandsToAck.length === 0) {
      this.logger.trace('No command to ack');
      return;
    }

    for (const command of commandsToAck) {
      const errorMessage = await this.acknowledgeCommand(registration, command);
      if (errorMessage !== null) {
        this.logger.error(`Error while acknowledging command ${command.id} of type ${command.type}: ${errorMessage}`);
      }
    }
  }

  /**
   * Acknowledge a single command, or mark it as deleted if it does not exist anymore on OIAnalytics
   * @returns the error if the command must be acknowledged again later, null otherwise
   */
  private async acknowledgeCommand(registration: OIAnalyticsRegistration, command: OIBusCommand): Promise<string | null> {
    try {
      await this.oIAnalyticsClient.updateCommandStatus(registration, JSON.stringify([toCommandStatusUpdate(command)]));
      this.oIAnalyticsCommandRepository.markAsAcknowledged(command.id);
      this.logger.trace(`Command ${command.id} of type ${command.type} acknowledged`);
      return null;
    } catch (error: unknown) {
      const errorMessage = getErrorMessage(error);
      if (isCommandNotFound(errorMessage)) {
        this.markAsDeleted(command);
        return null;
      }
      return errorMessage;
    }
  }

  /**
   * Mark a command which does not exist anymore on OIAnalytics as deleted. The cleanup removes it later.
   */
  private markAsDeleted(command: OIBusCommand): void {
    this.oIAnalyticsCommandRepository.markAsDeleted(command.id);
    this.removeSecretOptions(command.id);
    this.ackQueue.delete(command.id);
    this.logger.info(`Command ${command.id} of type ${command.type} does not exist anymore on OIAnalytics`);
  }

  /**
   * Check if retrieved commands have been canceled on OIAnalytics before running them
   */
  async checkForCancelledCommands(registration: OIAnalyticsRegistration): Promise<void> {
    const pendingCommands = this.oIAnalyticsCommandRepository.list({
      status: ['RETRIEVED'],
      types: [],
      ack: undefined,
      start: undefined,
      end: undefined
    });
    if (pendingCommands.length === 0) {
      this.logger.trace('No command retrieved to check');
      return;
    }
    try {
      const commandsToCancel = await this.oIAnalyticsClient.retrieveCancelledCommands(registration, pendingCommands);
      if (commandsToCancel.length > 0) {
        this.logger.trace(`${commandsToCancel.length} commands cancelled among the ${pendingCommands.length} pending commands`);
        for (const command of commandsToCancel) {
          this.oIAnalyticsCommandRepository.cancel(command.id);
          this.removeSecretOptions(command.id);
        }
      }
    } catch (error: unknown) {
      throw new Error(`Error while checking PENDING commands status: ${getErrorMessage(error)}`);
    }
  }

  async fetchNewCommands(registration: OIAnalyticsRegistration): Promise<void> {
    try {
      const newCommands = await this.oIAnalyticsClient.retrievePendingCommands(registration);
      if (newCommands.length > 0) {
        this.logger.trace(`${newCommands.length} commands to add`);
        for (const command of newCommands) {
          // a command this version doesn't know (one removed, or sent by mistake) can't be stored: it is skipped rather
          // than failing the retrieval of the others
          if (!(OIANALYTICS_FETCH_COMMAND_TYPES as ReadonlyArray<string>).includes(command.type)) {
            this.logger.warn(`Command ${command.id} of unknown type ${command.type} ignored`);
            continue;
          }
          // still pending in OIAnalytics when its acknowledgement failed: it is acknowledged again after the retrieval
          if (this.oIAnalyticsCommandRepository.findById(command.id)) {
            this.logger.trace(`Command ${command.id} of type ${command.type} already retrieved`);
            continue;
          }
          this.oIAnalyticsCommandRepository.create(command);
        }
      }
    } catch (error: unknown) {
      throw new Error(`Error while retrieving commands: ${getErrorMessage(error)}`);
    }
  }

  async processNextCommand(): Promise<void> {
    if (this.stopped) return;
    if (this.isExecutingCommand) {
      this.logger.trace(`A command is already being executed`);
      return;
    }

    const registration = this.oIAnalyticsRegistrationService.getRegistrationSettings()!;
    if (registration.status !== 'REGISTERED') {
      this.logger.trace(`OIAnalytics not registered. OIBus won't retrieve commands`);
      return;
    }

    const command = this.oIAnalyticsCommandRepository.findFirstToExecute();
    if (!command) {
      this.logger.trace(`No command to execute`);
      return;
    }

    const engineSettings = this.oIBusService.getEngineSettings();
    if (command.targetVersion !== engineSettings.version) {
      this.oIAnalyticsCommandRepository.markAsErrored(
        command.id,
        `Wrong target version: ${command.targetVersion} for OIBus version ${engineSettings.version}`
      );
      this.removeSecretOptions(command.id);
      this.commandEvent.emit('next');
      return;
    }

    if (!isCommandAllowed(command.type, registration.allowedCommands)) {
      this.oIAnalyticsCommandRepository.markAsErrored(command.id, `Command ${command.id} of type ${command.type} is not authorized`);
      this.removeSecretOptions(command.id);
      this.commandEvent.emit('next');
      return;
    }

    this.isExecutingCommand = true;
    let content = '';
    if (hasContentFile(command)) {
      try {
        content = await this.retrieveCommandContent(command, registration);
      } catch (error: unknown) {
        this.isExecutingCommand = false;
        if (error instanceof CommandContentError) {
          this.logger.error(`Error while retrieving the content of command ${command.id} of type ${command.type}: ${error.message}`);
          this.oIAnalyticsCommandRepository.markAsErrored(command.id, error.message);
          this.commandEvent.emit('next');
        } else {
          // Not executed yet: it is tried again once the commands are next retrieved, before the commands which follow it
          this.logger.warn(
            `Could not download the content of command ${command.id} of type ${command.type}, OIBus will try again: ${getErrorMessage(error)}`
          );
        }
        return;
      }
      // During the download, the command may have been cancelled or deleted, OIBus may be stopping (the command is then
      // executed at its next start), or the registration may have changed: the command is checked again from the beginning
      const currentRegistration = this.oIAnalyticsRegistrationService.getRegistrationSettings()!;
      if (
        this.stopped ||
        this.oIAnalyticsCommandRepository.findById(command.id)?.status !== command.status ||
        currentRegistration.status !== 'REGISTERED' ||
        !isCommandAllowed(command.type, currentRegistration.allowedCommands)
      ) {
        this.isExecutingCommand = false;
        this.commandEvent.emit('next');
        return;
      }
    }
    this.oIAnalyticsCommandRepository.markAsRunning(command.id);
    this.logger.info(`Executing command ${command.type} (${command.id})`);
    try {
      switch (command.type) {
        case 'update-version':
          await this.executeUpdateVersionCommand(command, registration);
          break;
        case 'restart-engine':
          await this.executeRestartCommand(command);
          break;
        case 'update-engine-general':
          await this.executeUpdateEngineGeneralCommand(command);
          break;
        case 'update-engine-web-server':
          await this.executeUpdateEngineWebServerCommand(command);
          break;
        case 'update-engine-proxy':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await this.executeUpdateEngineProxyCommand(command, privateKeys);
          }
          break;
        case 'update-engine-logger':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await this.executeUpdateEngineLoggerCommand(command, privateKeys);
          }
          break;
        case 'update-engine-transformation':
          await this.executeUpdateEngineTransformationCommand(command);
          break;
        case 'import-configuration':
          await this.executeImportConfigurationCommand(command, registration);
          break;
        case 'open-interactive-session':
          this.executeOpenInteractiveSessionCommand(command);
          break;
        case 'dump-memory':
          await this.executeDumpMemoryCommand(command);
          break;
        case 'retrieve-logs-database':
          await this.executeRetrieveLogsDatabaseCommand(command);
          break;
        case 'update-registration-settings':
          await this.executeUpdateRegistrationSettingsCommand(command);
          break;
        case 'create-scan-mode':
          await this.executeCreateScanModeCommand(command);
          break;
        case 'update-scan-mode':
          await this.executeUpdateScanModeCommand(command);
          break;
        case 'delete-scan-mode':
          await this.executeDeleteScanModeCommand(command);
          break;
        case 'create-certificate':
          await this.executeCreateCertificateCommand(command);
          break;
        case 'import-certificate':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await this.executeImportCertificateCommand(command, privateKeys);
          }
          break;
        case 'update-certificate':
          await this.executeUpdateCertificateCommand(command);
          break;
        case 'delete-certificate':
          await this.executeDeleteCertificateCommand(command);
          break;
        case 'revoke-certificate':
          await this.executeRevokeCertificateCommand(command);
          break;
        case 'reinstate-certificate':
          await this.executeReinstateCertificateCommand(command);
          break;
        case 'revoke-certificate-authority':
          await this.executeRevokeCertificateAuthorityCommand(command);
          break;
        case 'create-south':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await this.executeCreateSouthCommand(command, JSON.parse(content), privateKeys);
          }
          break;
        case 'update-south':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await this.executeUpdateSouthCommand(command, JSON.parse(content), privateKeys);
          }
          break;
        case 'delete-south':
          await this.executeDeleteSouthCommand(command);
          break;
        case 'update-south-status':
          await this.executeUpdateSouthStatusCommand(command);
          break;
        case 'create-or-update-south-items-from-csv':
          await this.executeCreateOrUpdateSouthConnectorItemsFromCSVCommand(command, content);
          break;
        case 'test-south-connection':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await withTimeout(this.executeTestSouthConnectionCommand(command, privateKeys), TEST_COMMAND_TIMEOUT_MS, command.type);
          }
          break;
        case 'test-south-item':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await withTimeout(this.executeTestSouthItemCommand(command, privateKeys), TEST_COMMAND_TIMEOUT_MS, command.type);
          }
          break;
        case 'create-north':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await this.executeCreateNorthCommand(command, JSON.parse(content), privateKeys);
          }
          break;
        case 'update-north':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await this.executeUpdateNorthCommand(command, JSON.parse(content), privateKeys);
          }
          break;
        case 'delete-north':
          await this.executeDeleteNorthCommand(command);
          break;
        case 'update-north-status':
          await this.executeUpdateNorthStatusCommand(command);
          break;
        case 'test-north-connection':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await withTimeout(this.executeTestNorthConnectionCommand(command, privateKeys), TEST_COMMAND_TIMEOUT_MS, command.type);
          }
          break;
        case 'create-history-query':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await this.executeCreateHistoryQueryCommand(command, JSON.parse(content), privateKeys);
          }
          break;
        case 'update-history-query':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await this.executeUpdateHistoryQueryCommand(command, JSON.parse(content), privateKeys);
          }
          break;
        case 'delete-history-query':
          await this.executeDeleteHistoryQueryCommand(command);
          break;
        case 'create-or-update-history-query-south-items-from-csv':
          await this.executeCreateOrUpdateHistoryQuerySouthItemsFromCSVCommand(command, content);
          break;
        case 'test-history-query-north-connection':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await withTimeout(
              this.executeTestHistoryQueryNorthConnectionCommand(command, privateKeys),
              TEST_COMMAND_TIMEOUT_MS,
              command.type
            );
          }
          break;
        case 'test-history-query-south-connection':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await withTimeout(
              this.executeTestHistoryQuerySouthConnectionCommand(command, privateKeys),
              TEST_COMMAND_TIMEOUT_MS,
              command.type
            );
          }
          break;
        case 'test-history-query-south-item':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await withTimeout(this.executeTestHistoryQuerySouthItemCommand(command, privateKeys), TEST_COMMAND_TIMEOUT_MS, command.type);
          }
          break;
        case 'update-history-query-status':
          await this.executeUpdateHistoryQueryStatusCommand(command);
          break;
        case 'setpoint':
          await this.executeSetpointCommand(command);
          break;
        case 'search-north-cache-content':
          await this.executeSearchNorthCacheContentCommand(command);
          break;
        case 'search-history-cache-content':
          await this.executeSearchHistoryCacheContentCommand(command);
          break;
        case 'get-north-cache-file-content':
          await this.executeGetNorthCacheFileContentCommand(command);
          break;
        case 'get-history-cache-file-content':
          await this.executeGetHistoryCacheFileContentCommand(command);
          break;
        case 'update-north-cache-content':
          await this.executeUpdateNorthCacheContentCommand(command);
          break;
        case 'update-history-cache-content':
          await this.executeUpdateHistoryCacheContentCommand(command);
          break;
        case 'create-custom-transformer':
          await this.executeCreateCustomTransformerCommand(command);
          break;
        case 'update-custom-transformer':
          await this.executeUpdateCustomTransformerCommand(command);
          break;
        case 'delete-custom-transformer':
          await this.executeDeleteCustomTransformerCommand(command);
          break;
        case 'test-custom-transformer':
          await withTimeout(this.executeTestCustomTransformerConnectionCommand(command), TEST_COMMAND_TIMEOUT_MS, command.type);
          break;
        case 'test-transformer':
          {
            const privateKeys = getPrivateCipherKeys(registration);
            await withTimeout(this.executeTestTransformerCommand(command, privateKeys), TEST_COMMAND_TIMEOUT_MS, command.type);
          }
          break;
      }
    } catch (error: unknown) {
      const errorMessage = getErrorMessage(error);
      this.logger.error(
        `Error while executing command ${command.id} (retrieved ${command.retrievedDate}) of type ${command.type}. Error: ${errorMessage}`
      );
      this.oIAnalyticsCommandRepository.markAsErrored(command.id, errorMessage);
    }
    this.removeSecretOptions(command.id);
    this.isExecutingCommand = false;

    this.commandEvent.emit('next');
    await this.enqueueAck(command);
  }

  /**
   * Downloads the content of a command from OIAnalytics, and checks its digest.
   * @throws CommandContentError when the content will never be available: the command must fail. The other errors (network,
   * OIAnalytics unavailable...) are transient.
   */
  private async retrieveCommandContent(command: OIBusContentFileCommand, registration: OIAnalyticsRegistration): Promise<string> {
    const { contentSha256 } = command.commandContent;
    if (!contentSha256) {
      throw new CommandContentError('The content of the command is not available as a file');
    }
    let content: Buffer;
    try {
      content = await this.oIAnalyticsClient.retrieveCommandContent(registration, command.id);
    } catch (error: unknown) {
      if (error instanceof OIAnalyticsResponseError && error.statusCode === 404) {
        throw new CommandContentError('The content of the command does not exist in OIAnalytics anymore');
      }
      throw error;
    }
    const sha256 = createHash('sha256').update(content).digest('hex');
    if (sha256 !== contentSha256) {
      throw new CommandContentError(`Unexpected digest of the content of the command: ${sha256} instead of ${contentSha256}`);
    }
    return content.toString('utf8');
  }

  /**
   * Removes the secret options of the transformers from the stored content of a command which will not be executed (again).
   * It is read again: executing a command decrypts the secrets of its content.
   */
  private removeSecretOptions(commandId: string): void {
    try {
      const command = this.oIAnalyticsCommandRepository.findById(commandId);
      const content = command ? withoutCommandSecrets(command, this.transformerService.findAll()) : null;
      if (content) {
        this.oIAnalyticsCommandRepository.updateContent(commandId, content);
      }
    } catch (error: unknown) {
      this.logger.error(`Error while removing the secret options from command ${commandId}: ${getErrorMessage(error)}`);
    }
  }

  /**
   * Stop services and timer
   */
  stop(): void {
    this.logger.debug(`Stopping OIAnalytics command service...`);
    this.stopped = true;
    this.commandEvent.removeAllListeners();
    if (this.refreshCommandsTimeout) {
      clearTimeout(this.refreshCommandsTimeout);
      this.refreshCommandsTimeout = null;
    }
    if (this.ackRetryTimeout) {
      clearTimeout(this.ackRetryTimeout);
      this.ackRetryTimeout = null;
    }
    this.logger.debug(`OIAnalytics command service stopped`);
  }

  private async executeUpdateVersionCommand(command: OIBusUpdateVersionCommand, registration: OIAnalyticsRegistration) {
    if (this.ignoreRemoteUpdate) {
      throw new Error(`OIBus is not set up to execute remote update`);
    }

    // OIBus trusts OIAnalytics to offer only a genuine release, whose build provenance it checked: the archive and its
    // digest must come from OIAnalytics over an authenticated channel, and the archive must be the one OIAnalytics checked
    const refusal = getUpdateChannelRefusal(registration) ?? getUpdateDigestRefusal(command.commandContent.assetSha256);
    if (refusal) {
      throw new Error(`Update to OIBus ${command.commandContent.version} refused: ${refusal}`);
    }
    const expectedSha256 = command.commandContent.assetSha256!;

    const runStart = DateTime.now();
    const engineSettings = this.oIBusService.getEngineSettings()!;
    const oibusInfo = getOIBusInfo(engineSettings);

    this.logger.info(
      `Upgrading OIBus from ${oibusInfo.version} to ${command.commandContent.version} for platform ${oibusInfo.platform} and architecture ${oibusInfo.architecture}...`
    );
    const filename = path.resolve(this.binaryFolder, '..', `oibus-${oibusInfo.platform}_${oibusInfo.architecture}.zip`);
    const updateDir = path.resolve(this.binaryFolder, '..', 'update');

    await this.oIAnalyticsClient.downloadFile(registration, command.commandContent.assetId, filename);
    this.logger.trace(`File ${filename} downloaded`);
    try {
      const sha256 = await getFileSha256(filename);
      if (!isExpectedDigest(sha256, expectedSha256)) {
        throw new Error(
          `Update to OIBus ${command.commandContent.version} refused: the SHA-256 digest of the downloaded archive (${sha256}) is ` +
            `not the one OIAnalytics checked (${expectedSha256}). The archive was altered or replaced after OIAnalytics checked it`
        );
      }
      this.logger.info(`SHA-256 digest of the archive of OIBus ${command.commandContent.version} verified (${sha256})`);
      await unzip(filename, updateDir);
      this.logger.trace(`File ${filename} unzipped`);
    } finally {
      await fs.unlink(filename).catch(err => this.logger.error(`Could not delete zip file ${filename}: ${(err as Error).message}`));
    }
    this.logger.trace(`File ${filename} removed`);

    const duration = DateTime.now().toMillis() - runStart.toMillis();
    try {
      // The extraction does not keep the permissions of the archived files: the new binaries are made executable, or the
      // launcher could not start the new OIBus binary, nor the service the new launcher
      await makeExecutable(path.resolve(updateDir, 'binaries', 'oibus'));
      if (command.commandContent.updateLauncher) {
        this.logger.info(`Updating OIBus launcher`);
        const extension = os.type() === 'Windows_NT' ? '.exe' : '';
        const launcherPath = path.resolve(this.binaryFolder, '..', `oibus-launcher${extension}`);
        const launcherBackupPath = path.resolve(this.binaryFolder, '..', `oibus-launcher_backup${extension}`);
        const updatedLauncherPath = path.resolve(updateDir, `oibus-launcher${extension}`);
        await makeExecutable(updatedLauncherPath);
        await fs.rename(launcherPath, launcherBackupPath);
        try {
          await fs.rename(updatedLauncherPath, launcherPath);
        } catch (err) {
          await fs
            .rename(launcherBackupPath, launcherPath)
            .catch(restoreErr => this.logger.error(`Could not restore launcher backup: ${(restoreErr as Error).message}`));
          throw err;
        }
      }
      await fs.writeFile(path.resolve(this.binaryFolder, '..', UPDATE_SETTINGS_FILE), JSON.stringify(command.commandContent));
    } catch (err) {
      await fs
        .rm(updateDir, { recursive: true, force: true })
        .catch(rmErr => this.logger.error(`Could not clean update directory: ${(rmErr as Error).message}`));
      throw err;
    }

    this.logger.info(
      `OIBus version ${command.commandContent.version} downloaded after ${duration} ms of execution. Restarting OIBus to upgrade...`
    );
    await delay(1500);
    if (command.commandContent.updateLauncher) {
      process.kill(process.ppid, 'SIGTERM'); // or 'SIGKILL' for forceful termination
    } else {
      await this.oIBusService.stopAndExit();
    }
  }

  private async executeRestartCommand(command: OIBusRestartEngineCommand) {
    this.logger.info(`Restarting OIBus...`);
    await delay(1500);
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), `OIBus restarted`);
    await this.oIBusService.stopAndExit();
  }

  private async executeUpdateEngineGeneralCommand(command: OIBusUpdateEngineGeneralCommand) {
    await this.oIBusService.updateEngineGeneral(command.commandContent, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(
      command.id,
      DateTime.now().toUTC().toISO(),
      'Engine general settings updated successfully'
    );
  }

  private async executeUpdateEngineWebServerCommand(command: OIBusUpdateEngineWebServerCommand) {
    await this.oIBusService.updateEngineWebServer(command.commandContent, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(
      command.id,
      DateTime.now().toUTC().toISO(),
      'Engine web server settings updated successfully'
    );
  }

  private async executeUpdateEngineProxyCommand(command: OIBusUpdateEngineProxyCommand, privateKeys: Array<string>) {
    // an empty password is left as is: the saved one is kept
    const decrypted = <T extends { password?: string | null }>(settings: T): T =>
      settings.password ? { ...settings, password: encryptionService.decryptTextWithPrivateKey(settings.password, privateKeys) } : settings;
    const { forward } = command.commandContent;
    await this.oIBusService.updateEngineProxy(
      { ...decrypted(command.commandContent), ...(forward && { forward: decrypted(forward) }) },
      'oianalytics'
    );
    this.oIAnalyticsCommandRepository.markAsCompleted(
      command.id,
      DateTime.now().toUTC().toISO(),
      'Engine proxy settings updated successfully'
    );
  }

  private async executeUpdateEngineLoggerCommand(command: OIBusUpdateEngineLoggerCommand, privateKeys: Array<string>) {
    command.commandContent.loki.password = command.commandContent.loki.password
      ? encryptionService.decryptTextWithPrivateKey(command.commandContent.loki.password, privateKeys)
      : '';
    await this.oIBusService.updateEngineLogger(command.commandContent, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(
      command.id,
      DateTime.now().toUTC().toISO(),
      'Engine logger settings updated successfully'
    );
  }

  private async executeUpdateEngineTransformationCommand(command: OIBusUpdateEngineTransformationCommand) {
    await this.oIBusService.updateEngineTransformation(command.commandContent, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(
      command.id,
      DateTime.now().toUTC().toISO(),
      'Engine transformation settings updated successfully'
    );
  }

  /**
   * Downloads the configuration file from OIAnalytics and imports it (keeping the local users and the registration),
   * then restarts OIBus to run the new configuration. Like restart-engine, the command is acknowledged on the next start.
   */
  /**
   * Opens an interactive session: OIBus then polls its requests at a short interval, until OIAnalytics closes it. The
   * command completes as soon as the session is open.
   */
  private executeOpenInteractiveSessionCommand(command: OIBusOpenInteractiveSessionCommand) {
    this.oIAnalyticsSessionService.open(command.commandContent.sessionId);
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'Interactive session opened');
  }

  private async executeImportConfigurationCommand(command: OIBusImportConfigurationCommand, registration: OIAnalyticsRegistration) {
    const fileContent = await this.oIAnalyticsClient.retrieveConfigurationFile(registration, command.commandContent.fileId);
    let configuration: unknown;
    try {
      configuration = JSON.parse(fileContent);
    } catch {
      throw new Error(`Configuration file ${command.commandContent.fileId} is not valid JSON`);
    }
    let result: ConfigImportResponseDTO;
    try {
      result = await this.configImportService.importConfigurationFromOIAnalytics(configuration);
    } catch (error: unknown) {
      throw error instanceof ConfigImportError ? new Error(describeConfigImportError(error)) : error;
    }
    this.logger.info(`Configuration imported (from version ${result.fromVersion}), restarting OIBus...`);
    await delay(1500);
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), JSON.stringify(result));
    await this.oIBusService.stopAndExit();
  }

  /**
   * Writes a V8 heap snapshot, without the values held in memory, and uploads it (zipped) to OIAnalytics. Every data flow is
   * paused until the snapshot is taken.
   */
  private async executeDumpMemoryCommand(command: OIBusDumpMemoryCommand) {
    const basename = this.commandFileBasename('heapdump');
    await this.uploadZippedFile(command, basename, `${basename}.heapsnapshot`, async filePath => {
      this.logger.warn(`Writing memory dump for command ${command.id}. Data flows are paused until the snapshot is taken`);
      await writeRedactedHeapSnapshot(filePath);
    });
  }

  /**
   * Uploads a copy (zipped) of the logs database to OIAnalytics. The copy is made with the SQLite backup API, consistent
   * while the logger keeps writing in the database.
   */
  private async executeRetrieveLogsDatabaseCommand(command: OIBusRetrieveLogsDatabaseCommand) {
    await this.uploadZippedFile(command, this.commandFileBasename('logs'), 'logs.db', async filePath => {
      const logsDatabase = new Database(this.logsDatabasePath, { readonly: true, fileMustExist: true });
      try {
        await logsDatabase.backup(filePath);
      } finally {
        logsDatabase.close();
      }
    });
  }

  private commandFileBasename(prefix: string): string {
    const engineName = sanitizeFilename(this.oIBusService.getEngineSettings().general.name);
    return `${prefix}-${engineName}-${DateTime.now().toUTC().toFormat('yyyy_MM_dd_HH_mm_ss')}`;
  }

  /**
   * Writes a file with `writeFile` in a temporary folder, zips it, uploads the zip to OIAnalytics and completes the
   * command with the description of the uploaded file. The temporary files are always removed.
   */
  private async uploadZippedFile(
    command: OIBusCommand,
    basename: string,
    entryName: string,
    writeFile: (filePath: string) => Promise<void> | void
  ) {
    await fs.mkdir(this.tmpFolder, { recursive: true });
    const folder = await fs.mkdtemp(path.join(this.tmpFolder, `${command.type}-`));
    try {
      const filePath = path.join(folder, entryName);
      await writeFile(filePath);
      const filename = `${basename}.zip`;
      const zipPath = path.join(folder, filename);
      await zipFile(filePath, entryName, zipPath);
      const uncompressedSize = (await fs.stat(filePath)).size;
      const compressedSize = (await fs.stat(zipPath)).size;
      // Read the registration once the file is written: writing it may take longer than the access token lives
      const registration = this.oIAnalyticsRegistrationService.getRegistrationSettings();
      const fileId = await this.oIAnalyticsClient.uploadCommandFile(registration, command.id, zipPath, filename);
      const result: OIBusUploadedFileCommandResult = { fileId, filename, compressedSize, uncompressedSize };
      this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), JSON.stringify(result));
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  }

  private async executeUpdateRegistrationSettingsCommand(command: OIBusUpdateRegistrationSettingsCommand) {
    await this.oIAnalyticsRegistrationService.updateFromOIAnalytics(command.commandContent);

    this.oIAnalyticsCommandRepository.markAsCompleted(
      command.id,
      DateTime.now().toUTC().toISO(),
      'Registration settings updated successfully'
    );
  }

  /**
   * OIAnalytics versions predating interval scan modes send no `type`, `interval` or
   * `activationWindow`. Every scan mode used to be cron-driven, so a missing `type` means 'cron' —
   * matching how existing rows are backfilled on upgrade.
   */
  private toScanModeCommand(commandContent: ScanModeCommandDTO): ScanModeCommandDTO {
    return {
      name: commandContent.name,
      description: commandContent.description,
      type: commandContent.type ?? 'cron',
      cron: commandContent.cron ?? '',
      interval: commandContent.interval ?? null,
      activationWindow: commandContent.activationWindow ?? null
    };
  }

  private async executeCreateScanModeCommand(command: OIBusCreateScanModeCommand) {
    await this.scanModeService.create(this.toScanModeCommand(command.commandContent), 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'Scan mode created successfully');
  }

  private async executeUpdateScanModeCommand(command: OIBusUpdateScanModeCommand) {
    await this.scanModeService.update(command.scanModeId, this.toScanModeCommand(command.commandContent), 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'Scan mode updated successfully');
  }

  private async executeDeleteScanModeCommand(command: OIBusDeleteScanModeCommand) {
    await this.scanModeService.delete(command.scanModeId, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'Scan mode deleted successfully');
  }

  private async executeCreateCertificateCommand(command: OIBusCreateCertificateCommand) {
    await this.certificateService.create(command.commandContent, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'Certificate created successfully');
  }

  /**
   * Imports a certificate: with its private key, decrypted with the private key of OIBus (as its passphrase), or a trusted
   * certificate, without private key.
   */
  private async executeImportCertificateCommand(command: OIBusImportCertificateCommand, privateKeys: Array<string>) {
    const content = command.commandContent;
    if (content.kind !== 'key-pair' && content.kind !== 'trusted') {
      throw new Error(`Unknown kind of certificate to import: ${content.kind}`);
    }
    if (typeof content.certificate !== 'string' || !content.certificate.trim()) {
      throw new Error('The certificate to import is missing');
    }
    if (content.format === 'ssh') {
      if (content.kind !== 'trusted' || content.privateKey || content.certificateChain) {
        throw new Error('The host key of an SSH server is imported as a trusted entry, without private key nor chain');
      }
      await this.certificateService.importSshHostKey(
        { name: content.name, description: content.description ?? '', publicKey: content.certificate },
        'oianalytics'
      );
      this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'SSH host key imported successfully');
      return;
    }
    const keyPair = content.kind === 'key-pair';
    if (keyPair && !content.privateKey) {
      throw new Error('The private key of the certificate to import is missing');
    }
    if (!keyPair && (content.privateKey || content.certificateChain)) {
      throw new Error('A trusted certificate is imported without private key nor chain: import each certificate to trust');
    }
    const privateKey = keyPair ? encryptionService.decryptSecretWithPrivateKey(content.privateKey!, privateKeys) : null;
    const privateKeyPassphrase =
      keyPair && content.privateKeyPassphrase
        ? encryptionService.decryptTextWithPrivateKey(content.privateKeyPassphrase, privateKeys)
        : null;
    await this.certificateService.import(
      {
        name: content.name,
        description: content.description ?? '',
        certificateContent: Buffer.from(content.certificate, 'utf8'),
        privateKeyContent: privateKey === null ? null : Buffer.from(privateKey, 'utf8'),
        privateKeyPassphrase,
        certificateChainContent: keyPair && content.certificateChain ? Buffer.from(content.certificateChain, 'utf8') : null,
        purposes: content.purposes ?? null
      },
      'oianalytics'
    );
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'Certificate imported successfully');
  }

  private async executeUpdateCertificateCommand(command: OIBusUpdateCertificateCommand) {
    await this.certificateService.update(command.certificateId, command.commandContent, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'Certificate updated successfully');
  }

  private async executeDeleteCertificateCommand(command: OIBusDeleteCertificateCommand) {
    await this.certificateService.delete(command.certificateId, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'Certificate deleted successfully');
  }

  private async executeRevokeCertificateCommand(command: OIBusRevokeCertificateCommand) {
    await this.certificateService.revoke(command.certificateId, command.commandContent.reason ?? null, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'Certificate revoked successfully');
  }

  private async executeReinstateCertificateCommand(command: OIBusReinstateCertificateCommand) {
    await this.certificateService.reinstate(command.certificateId, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'Certificate reinstated successfully');
  }

  private async executeRevokeCertificateAuthorityCommand(command: OIBusRevokeCertificateAuthorityCommand) {
    const { fingerprint, reason } = command.commandContent;
    await this.certificateService.revokeAuthority(fingerprint, reason ?? null, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(
      command.id,
      DateTime.now().toUTC().toISO(),
      'Certification authority revoked successfully'
    );
  }

  private decryptSouthSettings(content: SouthConnectorCommandDTO, privateKeys: Array<string>) {
    const manifest = this.southService.listManifest().find(element => element.id === content.type)!;
    const itemSettingsManifest = manifest.items.rootAttribute.attributes.find(
      attribute => attribute.key === 'settings'
    )! as OIBusObjectAttribute;
    content.settings = encryptionService.decryptSecretsWithPrivateKey(content.settings, manifest.settings, privateKeys);
    // Type assertion is safe because we know the items match the connector type at runtime
    content.items = content.items.map(item => ({
      id: item.id,
      enabled: item.enabled,
      name: item.name,
      description: item.description ?? null,
      settings: encryptionService.decryptSecretsWithPrivateKey(item.settings, itemSettingsManifest, privateKeys),
      scanModeId: item.scanModeId,
      scanModeName: item.scanModeName,
      groupId: item.groupId,
      groupName: item.groupName,
      maxReadInterval: item.maxReadInterval,
      readDelay: item.readDelay,
      recoveryStrategy: item.recoveryStrategy,
      emptyIntervalStrategy: item.emptyIntervalStrategy ?? null,
      startTimeOffset: item.startTimeOffset,
      endTimeOffset: item.endTimeOffset,
      cachingStrategy: item.cachingStrategy,
      thresholdType: item.thresholdType,
      threshold: item.threshold,
      rangeLow: item.rangeLow,
      rangeHigh: item.rangeHigh,
      maxCachingInterval: item.maxCachingInterval
    })) as typeof content.items;
  }

  private decryptSouthItemSettings(command: OIBusTestSouthConnectorItemCommand, privateKeys: Array<string>) {
    const manifest = this.southService.listManifest().find(element => element.id === command.commandContent.southCommand.type)!;
    const itemSettingsManifest = manifest.items.rootAttribute.attributes.find(
      attribute => attribute.key === 'settings'
    )! as OIBusObjectAttribute;
    command.commandContent.southCommand.settings = encryptionService.decryptSecretsWithPrivateKey(
      command.commandContent.southCommand.settings,
      manifest.settings,
      privateKeys
    );
    command.commandContent.itemCommand.settings = encryptionService.decryptSecretsWithPrivateKey(
      command.commandContent.itemCommand.settings,
      itemSettingsManifest,
      privateKeys
    );
  }

  private async executeCreateSouthCommand(
    command: OIBusCreateSouthConnectorCommand,
    content: SouthConnectorCommandDTO,
    privateKeys: Array<string>
  ) {
    this.decryptSouthSettings(content, privateKeys);
    await this.southService.create(withoutEchoedServerTrust(content), command.southConnectorId, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'South connector created successfully');
  }

  private async executeUpdateSouthCommand(
    command: OIBusUpdateSouthConnectorCommand,
    content: SouthConnectorCommandDTO,
    privateKeys: Array<string>
  ) {
    this.decryptSouthSettings(content, privateKeys);
    await this.southService.update(command.southConnectorId, withoutEchoedServerTrust(content), 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'South connector updated successfully');
  }

  private async executeDeleteSouthCommand(command: OIBusDeleteSouthConnectorCommand) {
    await this.southService.delete(command.southConnectorId, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'South connector deleted successfully');
  }

  private async executeUpdateSouthStatusCommand(command: OIBusUpdateSouthConnectorStatusCommand) {
    if (command.commandContent.enabled) {
      await this.southService.start(command.southConnectorId, 'oianalytics');
      this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'South connector started');
    } else {
      await this.southService.stop(command.southConnectorId, 'oianalytics');
      this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'South connector stopped');
    }
  }

  private async executeCreateOrUpdateSouthConnectorItemsFromCSVCommand(
    command: OIBusCreateOrUpdateSouthConnectorItemsFromCSVCommand,
    csvContent: string
  ) {
    const southConnector = this.southService.findById(command.southConnectorId);
    if (!southConnector) {
      throw new Error(`South connector ${command.southConnectorId} not found`);
    }

    const { items, errors } = await this.southService.checkImportItems(
      southConnector.type,
      csvContent,
      command.commandContent.delimiter,
      command.commandContent.deleteItemsNotPresent
        ? []
        : southConnector.items.map(i => toSouthConnectorItemDTO(i, southConnector.type, (id: string) => ({ id, friendlyName: id })))
    );

    if (errors.length > 0) {
      let stringError = 'Error when checking csv items:';
      for (const error of errors) {
        stringError += `\n${error.item.name}: ${error.error}`;
      }
      throw new Error(stringError);
    }
    // Type assertion is safe because items come from checkImportItems which validates the type
    // Keep the group (resolved by name, and created if missing) and the history settings of each item: an item of a
    // group may have no scan mode of its own
    await this.southService.importItems(
      southConnector.id,
      items.map(item => ({
        id: item.id,
        enabled: item.enabled,
        name: item.name,
        description: item.description ?? null,
        settings: item.settings,
        scanModeId: item.scanMode?.id || null,
        scanModeName: null,
        groupId: null,
        groupName: item.group?.standardSettings.name || null,
        maxReadInterval: item.maxReadInterval,
        readDelay: item.readDelay,
        startTimeOffset: item.startTimeOffset,
        endTimeOffset: item.endTimeOffset,
        recoveryStrategy: item.recoveryStrategy,
        emptyIntervalStrategy: item.emptyIntervalStrategy
      })) as Array<SouthConnectorItemCommandDTO>,
      'oianalytics',
      command.commandContent.deleteItemsNotPresent
    );
    this.oIAnalyticsCommandRepository.markAsCompleted(
      command.id,
      DateTime.now().toUTC().toISO(),
      `${items.length} items imported on South connector ${southConnector.name}`
    );
  }

  /**
   * How a test sent by OIAnalytics treats the identity of the server, from the trust its command carries: the fingerprint of
   * an identity trusted in the form of the connector in OIAnalytics, not saved yet, and whether the result carries the
   * identity of a server not trusted, for the user to review it. An OIAnalytics which does not know about the trust sends
   * none: the test of a server not trusted then fails, instead of looking successful.
   *
   * The fingerprint is ignored when OIAnalytics is not allowed to update the connector or history query tested (it would
   * trust a server for the test without the command trusting it requires), and for an identity already trusted (with who trusted it, as in the
   * configuration OIBus sent): it may no longer be the trusted one, which then applies.
   */
  private testedServerTrust(
    serverTrust: ServerTrustCommandDTO | undefined,
    target: OIBusServerTrustTarget['target']
  ): {
    trustedFingerprint: string | null;
    withServerIdentity: boolean;
  } {
    const identity = serverTrust?.identity;
    const registration = this.oIAnalyticsRegistrationService.getRegistrationSettings();
    const canTrust = !!registration && isCommandAllowed(OIBUS_SERVER_TRUST_TARGET_COMMANDS[target], registration.allowedCommands);
    return {
      trustedFingerprint: identity && !isEchoedIdentity(identity) && canTrust ? identity.fingerprint : null,
      withServerIdentity: serverTrust !== undefined
    };
  }

  private async executeTestSouthConnectionCommand(command: OIBusTestSouthConnectorCommand, privateKeys: Array<string>) {
    this.decryptSouthSettings(command.commandContent, privateKeys);
    const { trustedFingerprint, withServerIdentity } = this.testedServerTrust(command.commandContent.serverTrust, 'south');
    const result = await this.southService.testSouth(
      command.southConnectorId,
      command.commandContent.type,
      command.commandContent.settings,
      trustedFingerprint,
      withServerIdentity
    );
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), JSON.stringify(result));
  }

  private async executeTestSouthItemCommand(command: OIBusTestSouthConnectorItemCommand, privateKeys: Array<string>) {
    this.decryptSouthItemSettings(command, privateKeys);

    const result = await this.southService.testItem(
      command.southConnectorId,
      command.commandContent.southCommand.type,
      command.commandContent.itemCommand.name,
      command.commandContent.southCommand.settings,
      command.commandContent.itemCommand.settings,
      command.commandContent.testingSettings,
      undefined,
      this.testedServerTrust(command.commandContent.southCommand.serverTrust, 'south').trustedFingerprint
    );
    this.completeDualResultTestCommand(command, result);
  }

  private decryptNorthSettings(content: NorthConnectorCommandDTO, privateKeys: Array<string>) {
    const manifest = this.northService.listManifest().find(element => element.id === content.type)!;
    content.settings = encryptionService.decryptSecretsWithPrivateKey(content.settings, manifest.settings, privateKeys);
  }

  private async executeCreateNorthCommand(
    command: OIBusCreateNorthConnectorCommand,
    content: NorthConnectorCommandDTO,
    privateKeys: Array<string>
  ) {
    this.decryptNorthSettings(content, privateKeys);
    await this.northService.create(withoutEchoedServerTrust(content), command.northConnectorId, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'North connector created successfully');
  }

  private async executeUpdateNorthCommand(
    command: OIBusUpdateNorthConnectorCommand,
    content: NorthConnectorCommandDTO,
    privateKeys: Array<string>
  ) {
    this.decryptNorthSettings(content, privateKeys);
    await this.northService.update(command.northConnectorId, withoutEchoedServerTrust(content), 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'North connector updated successfully');
  }

  private async executeDeleteNorthCommand(command: OIBusDeleteNorthConnectorCommand) {
    await this.northService.delete(command.northConnectorId, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'North connector deleted successfully');
  }

  private async executeUpdateNorthStatusCommand(command: OIBusUpdateNorthConnectorStatusCommand) {
    if (command.commandContent.enabled) {
      await this.northService.start(command.northConnectorId, 'oianalytics');
      this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'North connector started');
    } else {
      await this.northService.stop(command.northConnectorId, 'oianalytics');
      this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'North connector stopped');
    }
  }

  private async executeTestNorthConnectionCommand(command: OIBusTestNorthConnectorCommand, privateKeys: Array<string>) {
    this.decryptNorthSettings(command.commandContent, privateKeys);
    const { trustedFingerprint, withServerIdentity } = this.testedServerTrust(command.commandContent.serverTrust, 'north');
    const result = await this.northService.testNorth(
      command.northConnectorId,
      command.commandContent.type,
      command.commandContent.settings,
      trustedFingerprint,
      withServerIdentity
    );
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), JSON.stringify(result));
  }

  private decryptHistoryQuerySettings(command: HistoryQueryCommandDTO, privateKeys: Array<string>) {
    const northManifest = this.northService.listManifest().find(element => element.id === command.northType)!;
    const southManifest = this.southService.listManifest().find(element => element.id === command.southType)!;
    const itemSettingsManifest = southManifest.items.rootAttribute.attributes.find(
      attribute => attribute.key === 'settings'
    )! as OIBusObjectAttribute;
    command.northSettings = encryptionService.decryptSecretsWithPrivateKey(command.northSettings, northManifest.settings, privateKeys);
    command.southSettings = encryptionService.decryptSecretsWithPrivateKey(command.southSettings, southManifest.settings, privateKeys);
    // Type assertion is safe because we know the items match the history query type at runtime
    command.items = command.items.map(item => ({
      id: item.id,
      enabled: item.enabled,
      name: item.name,
      description: item.description ?? null,
      settings: encryptionService.decryptSecretsWithPrivateKey(item.settings, itemSettingsManifest, privateKeys)
    })) as typeof command.items;
  }

  private decryptHistoryQuerySouthItemSettings(command: OIBusTestHistoryQuerySouthItemCommand, privateKeys: Array<string>) {
    const manifest = this.southService.listManifest().find(element => element.id === command.commandContent.historyCommand.southType)!;
    const itemSettingsManifest = manifest.items.rootAttribute.attributes.find(
      attribute => attribute.key === 'settings'
    )! as OIBusObjectAttribute;
    command.commandContent.historyCommand.southSettings = encryptionService.decryptSecretsWithPrivateKey(
      command.commandContent.historyCommand.southSettings,
      manifest.settings,
      privateKeys
    );
    command.commandContent.itemCommand.settings = encryptionService.decryptSecretsWithPrivateKey(
      command.commandContent.itemCommand.settings,
      itemSettingsManifest,
      privateKeys
    );
  }

  private async executeCreateHistoryQueryCommand(
    command: OIBusCreateHistoryQueryCommand,
    content: HistoryQueryCommandDTO,
    privateKeys: Array<string>
  ) {
    this.decryptHistoryQuerySettings(content, privateKeys);
    await this.historyQueryService.create(
      withoutEchoedHistoryServerTrust(content),
      command.southConnectorId,
      command.northConnectorId,
      command.historyQueryId,
      'oianalytics'
    );
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'History query created successfully');
  }

  private async executeUpdateHistoryQueryCommand(
    command: OIBusUpdateHistoryQueryCommand,
    content: { resetCache: boolean; historyQuery: HistoryQueryCommandDTO },
    privateKeys: Array<string>
  ) {
    this.decryptHistoryQuerySettings(content.historyQuery, privateKeys);
    await this.historyQueryService.update(
      command.historyQueryId,
      withoutEchoedHistoryServerTrust(content.historyQuery),
      content.resetCache,
      'oianalytics'
    );
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'History query updated successfully');
  }

  private async executeDeleteHistoryQueryCommand(command: OIBusDeleteHistoryQueryCommand) {
    await this.historyQueryService.delete(command.historyQueryId, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'History query deleted successfully');
  }

  private async executeCreateOrUpdateHistoryQuerySouthItemsFromCSVCommand(
    command: OIBusCreateOrUpdateHistoryQuerySouthItemsFromCSVCommand,
    csvContent: string
  ) {
    const historyQuery = this.historyQueryService.findById(command.historyQueryId);
    if (!historyQuery) {
      throw new Error(`History query ${command.historyQueryId} not found`);
    }

    const { items, errors } = await this.historyQueryService.checkImportItems(
      historyQuery.southType,
      csvContent,
      command.commandContent.delimiter,
      // Type assertion is safe because checkImportItems accepts the union type
      command.commandContent.deleteItemsNotPresent
        ? []
        : historyQuery.items.map(item => toHistoryQueryItemDTO(item, historyQuery.southType, (id: string) => ({ id, friendlyName: id })))
    );

    if (errors.length > 0) {
      let stringError = 'Error when checking csv items:';
      for (const error of errors) {
        stringError += `\n${error.item.name}: ${error.error}`;
      }
      throw new Error(stringError);
    }
    await this.historyQueryService.importItems(historyQuery.id, items, 'oianalytics', command.commandContent.deleteItemsNotPresent);
    this.oIAnalyticsCommandRepository.markAsCompleted(
      command.id,
      DateTime.now().toUTC().toISO(),
      `${items.length} items imported on History query ${historyQuery.name}`
    );
  }

  private async executeTestHistoryQueryNorthConnectionCommand(
    command: OIBusTestHistoryQueryNorthConnectionCommand,
    privateKeys: Array<string>
  ) {
    this.decryptHistoryQuerySettings(command.commandContent, privateKeys);
    const { trustedFingerprint, withServerIdentity } = this.testedServerTrust(command.commandContent.northServerTrust, 'history-query');
    const result = await this.historyQueryService.testNorth(
      command.historyQueryId,
      command.commandContent.northType,
      command.northConnectorId,
      command.commandContent.northSettings,
      trustedFingerprint,
      withServerIdentity
    );
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), JSON.stringify(result));
  }

  private async executeTestHistoryQuerySouthConnectionCommand(
    command: OIBusTestHistoryQuerySouthConnectionCommand,
    privateKeys: Array<string>
  ) {
    this.decryptHistoryQuerySettings(command.commandContent, privateKeys);
    const { trustedFingerprint, withServerIdentity } = this.testedServerTrust(command.commandContent.southServerTrust, 'history-query');
    const result = await this.historyQueryService.testSouth(
      command.historyQueryId,
      command.commandContent.southType,
      command.southConnectorId,
      command.commandContent.southSettings,
      trustedFingerprint,
      withServerIdentity
    );
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), JSON.stringify(result));
  }

  private async executeTestHistoryQuerySouthItemCommand(command: OIBusTestHistoryQuerySouthItemCommand, privateKeys: Array<string>) {
    this.decryptHistoryQuerySouthItemSettings(command, privateKeys);

    const result = await this.historyQueryService.testItem(
      command.historyQueryId,
      command.commandContent.historyCommand.southType,
      command.commandContent.itemCommand.name,
      command.southConnectorId,
      command.commandContent.historyCommand.southSettings,
      command.commandContent.itemCommand.settings,
      command.commandContent.testingSettings,
      this.testedServerTrust(command.commandContent.historyCommand.southServerTrust, 'history-query').trustedFingerprint
    );
    this.completeDualResultTestCommand(command, result);
  }

  private async executeUpdateHistoryQueryStatusCommand(command: OIBusUpdateHistoryQueryStatusCommand) {
    switch (command.commandContent.historyQueryStatus) {
      case 'RUNNING':
        await this.historyQueryService.start(command.historyQueryId, 'oianalytics');
        this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'History query started');
        break;
      case 'PAUSED':
        await this.historyQueryService.pause(command.historyQueryId, 'oianalytics');
        this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'History query paused');
        break;
      case 'ERRORED':
      case 'FINISHED':
      case 'PENDING':
        throw new Error(
          `History query status of ${command.historyQueryId} can not be updated to ${command.commandContent.historyQueryStatus}`
        );
    }
  }

  private async executeSetpointCommand(command: OIBusSetpointCommand) {
    await this.northService.executeSetpoint(command.northConnectorId, command.commandContent, result => {
      this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), result);
    });
  }

  private async executeCreateCustomTransformerCommand(command: OIBusCreateCustomTransformerCommand) {
    await this.transformerService.create(command.commandContent, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'Transformer created successfully');
  }

  private async executeUpdateCustomTransformerCommand(command: OIBusUpdateCustomTransformerCommand) {
    await this.transformerService.update(command.transformerId, command.commandContent, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'Transformer updated successfully');
  }

  private async executeDeleteCustomTransformerCommand(command: OIBusDeleteCustomTransformerCommand) {
    await this.transformerService.delete(command.transformerId, 'oianalytics');
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'Transformer deleted successfully');
  }

  private async executeTestCustomTransformerConnectionCommand(command: OIBusTestCustomTransformerCommand) {
    const result = await this.transformerService.test(command.commandContent.command, command.commandContent.testRequest);
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), JSON.stringify(result));
  }

  private decryptTestTransformerItemSettings(content: OIBusTestTransformerItemCommandContent, privateKeys: Array<string>) {
    const manifest = this.southService.listManifest().find(element => element.id === content.southType)!;
    const itemSettingsManifest = manifest.items.rootAttribute.attributes.find(
      attribute => attribute.key === 'settings'
    )! as OIBusObjectAttribute;
    content.southSettings = encryptionService.decryptSecretsWithPrivateKey(content.southSettings, manifest.settings, privateKeys);
    content.itemSettings = encryptionService.decryptSecretsWithPrivateKey(content.itemSettings, itemSettingsManifest, privateKeys);
  }

  private async executeTestTransformerCommand(command: OIBusTestTransformerCommand, privateKeys: Array<string>) {
    // Two ways to test a transformer, mirroring the UI: with pasted input data, or by running an
    // actual south item read through it.
    let result: SouthConnectorItemTestResult;
    if ('inputData' in command.commandContent) {
      result = await this.transformerService.testTransformer(
        command.transformerId,
        (command.commandContent.options as Record<string, unknown>) || {},
        command.commandContent.inputData,
        command.commandContent.retrieveSecretsFromTransformer
      );
    } else {
      this.decryptTestTransformerItemSettings(command.commandContent, privateKeys);
      result = await this.southService.testItem(
        command.commandContent.southId,
        command.commandContent.southType,
        command.commandContent.itemName,
        command.commandContent.southSettings,
        command.commandContent.itemSettings,
        command.commandContent.testingSettings
      );
    }
    this.completeDualResultTestCommand(command, result);
  }

  /**
   * Caps content size before it goes into a command result (the OIAnalytics command payload has its
   * own size limits): first 1000 elements for records, first 500 KB for arbitrary file
   * content. Returns the (possibly truncated) content plus `truncated`/`totalSize` so the UI can tell
   * the user more was collected than shown. A file the South read truncated (`fileTruncation`) is truncated, of the size
   * in bytes of the whole file, or of its part read when it is not known.
   */
  private truncateContentForResult(
    result: OIBusContent,
    fileTruncation?: FileTruncation
  ): OIBusContent & { truncated: boolean; totalSize: number } {
    let truncated = false;
    let totalSize = 0;
    switch (result.type) {
      case 'record-list':
        totalSize = result.content.length;
        if (result.content.length > 1000) {
          // Only retrieve the first 1000 elements
          truncated = true;
          result.content = result.content.slice(0, 1000);
        }
        break;
      case 'file':
        if (result.content) {
          totalSize = result.content.length;
          if (result.content.length > 1024 * 500) {
            // limit content size to the first 500 KBytes
            truncated = true;
            result.content = result.content.slice(0, 1024 * 500);
          }
        }
        break;
    }
    if (fileTruncation) {
      truncated = true;
      totalSize = fileTruncation.totalSize ?? fileTruncation.size;
    }
    return { ...result, truncated, totalSize };
  }

  /**
   * These results show the full raw → transformer → output pipeline, so both raw and transformed
   * (when there is one) are kept and truncated independently.
   */
  private completeDualResultTestCommand(
    command: OIBusTestSouthConnectorItemCommand | OIBusTestTransformerCommand | OIBusTestHistoryQuerySouthItemCommand,
    result: SouthConnectorItemTestResult
  ) {
    this.oIAnalyticsCommandRepository.markAsCompleted(
      command.id,
      DateTime.now().toUTC().toISO(),
      JSON.stringify({
        raw: this.truncateContentForResult(result.raw, result.truncated),
        transformed: result.transformed ? this.truncateContentForResult(result.transformed) : null,
        connectionDuration: result.connectionDuration,
        queryDuration: result.queryDuration
      })
    );
  }

  async executeSearchNorthCacheContentCommand(command: OIBusSearchNorthCacheContentCommand): Promise<void> {
    const result = await this.oIBusService.searchCacheContent('north', command.northConnectorId, command.commandContent);
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), JSON.stringify(result));
  }

  async executeSearchHistoryCacheContentCommand(command: OIBusSearchHistoryCacheContentCommand): Promise<void> {
    const result = await this.oIBusService.searchCacheContent('history', command.historyQueryId, command.commandContent);
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), JSON.stringify(result));
  }

  async executeGetNorthCacheFileContentCommand(command: OIBusGetNorthCacheFileContentCommand): Promise<void> {
    const result = await this.oIBusService.getFileFromCache(
      'north',
      command.northConnectorId,
      command.commandContent.folder,
      command.commandContent.filename
    );
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), JSON.stringify(result));
  }

  async executeGetHistoryCacheFileContentCommand(command: OIBusGetHistoryCacheFileContentCommand): Promise<void> {
    const result = await this.oIBusService.getFileFromCache(
      'history',
      command.historyQueryId,
      command.commandContent.folder,
      command.commandContent.filename
    );
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), JSON.stringify(result));
  }

  async executeUpdateNorthCacheContentCommand(command: OIBusUpdateNorthCacheContentCommand): Promise<void> {
    await this.oIBusService.updateCacheContent('north', command.northConnectorId, command.commandContent);
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'Cache updated successfully');
  }

  async executeUpdateHistoryCacheContentCommand(command: OIBusUpdateHistoryCacheContentCommand): Promise<void> {
    await this.oIBusService.updateCacheContent('history', command.historyQueryId, command.commandContent);
    this.oIAnalyticsCommandRepository.markAsCompleted(command.id, DateTime.now().toUTC().toISO(), 'Cache updated successfully');
  }

  /**
   * Add a command to the pending ack queue and trigger an immediate flush attempt.
   * If a flush is already in progress or a retry is already scheduled, the new entry
   * will be picked up when that flush runs (either directly or via the retry).
   *
   * NOTE: restart-engine and update-version terminate the process before this is called.
   * Their acks are sent on the next boot by acknowledgeCommands inside refreshCommands.
   */
  private async enqueueAck(command: OIBusCommand): Promise<void> {
    this.ackQueue.set(command.id, command);
    await this.sendPendingAcks();
  }

  /**
   * Send all queued commands to OIAnalytics in a single request.
   *
   * On success: marks each command as acknowledged and removes it from the queue.
   * On 404: at least one command does not exist anymore on OIAnalytics, which has then ignored the whole request. The
   *   commands are sent one by one: the missing ones are marked as deleted, the others are acknowledged.
   * On network failure: leaves commands in the queue and schedules a background retry
   *   via setTimeout — the function returns immediately so the process can exit freely.
   *   Commands added to the queue while a retry is pending are sent together on the next flush.
   */
  private async sendPendingAcks(): Promise<void> {
    if (this.stopped) return;
    if (this.ackRetryTimeout) {
      clearTimeout(this.ackRetryTimeout);
      this.ackRetryTimeout = null;
    }

    if (this.ackQueue.size === 0) return;

    const registration = this.oIAnalyticsRegistrationService.getRegistrationSettings()!;
    if (registration.status !== 'REGISTERED') {
      this.logger.trace(`OIAnalytics not registered. OIBus won't ack commands`);
      return;
    }

    this.isAckFlushInProgress = true;

    // Snapshot the current queue and fetch up-to-date statuses from the repository
    const commandIds = [...this.ackQueue.keys()];
    const freshCommands = commandIds
      .map(id => this.oIAnalyticsCommandRepository.findById(id))
      .filter((c): c is OIBusCommand => c != null && c.status !== 'DELETED');

    // Drop IDs that no longer exist locally, or on OIAnalytics (which does not know the DELETED status)
    for (const id of commandIds) {
      if (!freshCommands.some(c => c.id === id)) {
        this.ackQueue.delete(id);
      }
    }

    if (freshCommands.length === 0) {
      this.isAckFlushInProgress = false;
      return;
    }

    try {
      await this.oIAnalyticsClient.updateCommandStatus(registration, JSON.stringify(freshCommands.map(toCommandStatusUpdate)));
      for (const cmd of freshCommands) {
        this.oIAnalyticsCommandRepository.markAsAcknowledged(cmd.id);
        this.ackQueue.delete(cmd.id);
      }
      this.logger.trace(`${freshCommands.length} command(s) acknowledged`);
      this.isAckFlushInProgress = false;
    } catch (error: unknown) {
      let message = getErrorMessage(error);
      let commandsToRetry = freshCommands;
      if (isCommandNotFound(message)) {
        commandsToRetry = [];
        if (freshCommands.length === 1) {
          this.markAsDeleted(freshCommands[0]);
        } else {
          for (const cmd of freshCommands) {
            const errorMessage = await this.acknowledgeCommand(registration, cmd);
            if (errorMessage !== null) {
              message = errorMessage;
              commandsToRetry.push(cmd);
            } else {
              this.ackQueue.delete(cmd.id);
            }
          }
        }
      }
      this.isAckFlushInProgress = false;
      if (commandsToRetry.length === 0) {
        return;
      }
      // Network failure: do not mark as acknowledged; keep commands in queue for the retry
      const freshRegistration = this.oIAnalyticsRegistrationService.getRegistrationSettings()!;
      this.logger.error(
        `Error while acknowledging ${commandsToRetry.length} command(s): ${message}. ` +
          `Retrying in ${freshRegistration.commandRetryInterval}s`
      );
      this.ackRetryTimeout = setTimeout(
        () => this.sendPendingAcks().catch(err => this.logger.error(`Unexpected error in ack flush: ${getErrorMessage(err)}`)),
        freshRegistration.commandRetryInterval * 1000
      );
    }
  }
}

/**
 * Whether OIAnalytics does not know a command it is sent the status of, from the error of its client. The 404 must have the body
 * of the errors of OIAnalytics: a gateway or a proxy can also answer 404, during a deployment for example, and the command still
 * exists. The body is not parsed: it can be truncated (see `readErrorBody`).
 */
const isCommandNotFound = (errorMessage: string): boolean =>
  errorMessage.startsWith('404 - {') && errorMessage.includes('"status":404') && errorMessage.includes('"error":"Not Found"');

const toBaseOIBusCommandDTO = (command: OIBusCommand): Omit<BaseOIBusCommandDTO, 'type'> => ({
  id: command.id,
  status: command.status,
  ack: command.ack,
  retrievedDate: command.retrievedDate,
  completedDate: command.completedDate,
  result: command.result,
  targetVersion: command.targetVersion
});

export const toOIBusCommandDTO = (command: OIBusCommand): OIBusCommandDTO => {
  switch (command.type) {
    case 'update-version':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        commandContent: command.commandContent
      };
    case 'restart-engine':
      return { ...toBaseOIBusCommandDTO(command), type: command.type };
    case 'update-engine-general':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        commandContent: command.commandContent
      };
    case 'update-engine-web-server':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        commandContent: command.commandContent
      };
    case 'update-engine-proxy':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        commandContent: command.commandContent
      };
    case 'update-engine-logger':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        commandContent: command.commandContent
      };
    case 'update-engine-transformation':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        commandContent: command.commandContent
      };
    case 'import-configuration':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        commandContent: command.commandContent
      };
    case 'open-interactive-session':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        commandContent: command.commandContent
      };
    case 'dump-memory':
    case 'retrieve-logs-database':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type
      };
    case 'update-registration-settings':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        commandContent: command.commandContent
      };
    case 'create-scan-mode':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        commandContent: command.commandContent
      };
    case 'update-scan-mode':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        scanModeId: command.scanModeId,
        commandContent: command.commandContent
      };
    case 'delete-scan-mode':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        scanModeId: command.scanModeId
      };
    case 'create-certificate':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        commandContent: command.commandContent
      };
    case 'import-certificate':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        // the private key and its passphrase are encrypted, but never returned, even encrypted
        commandContent: {
          ...command.commandContent,
          privateKey: command.commandContent.privateKey ? { encryptedKey: '***', iv: '***', ciphertext: '***' } : null,
          privateKeyPassphrase: command.commandContent.privateKeyPassphrase ? '***' : null
        }
      };
    case 'update-certificate':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        certificateId: command.certificateId,
        commandContent: command.commandContent
      };
    case 'delete-certificate':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        certificateId: command.certificateId
      };
    case 'revoke-certificate-authority':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        commandContent: command.commandContent
      };
    case 'reinstate-certificate':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        certificateId: command.certificateId
      };
    case 'revoke-certificate':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        certificateId: command.certificateId,
        commandContent: command.commandContent
      };
    case 'create-south':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        southConnectorId: command.southConnectorId,
        commandContent: command.commandContent
      };
    case 'update-south':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        southConnectorId: command.southConnectorId,
        commandContent: command.commandContent
      };
    case 'delete-south':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        southConnectorId: command.southConnectorId
      };
    case 'update-south-status':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        southConnectorId: command.southConnectorId,
        commandContent: command.commandContent
      };
    case 'test-south-connection':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        southConnectorId: command.southConnectorId,
        commandContent: command.commandContent
      };
    case 'test-south-item':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        southConnectorId: command.southConnectorId,
        itemId: command.itemId,
        commandContent: command.commandContent
      };
    case 'create-north':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        northConnectorId: command.northConnectorId,
        commandContent: command.commandContent
      };
    case 'update-north':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        northConnectorId: command.northConnectorId,
        commandContent: command.commandContent
      };
    case 'delete-north':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        northConnectorId: command.northConnectorId
      };
    case 'update-north-status':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        northConnectorId: command.northConnectorId,
        commandContent: command.commandContent
      };
    case 'test-north-connection':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        northConnectorId: command.northConnectorId,
        commandContent: command.commandContent
      };
    case 'create-or-update-south-items-from-csv':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        southConnectorId: command.southConnectorId,
        commandContent: command.commandContent
      };
    case 'create-history-query':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        northConnectorId: command.northConnectorId,
        southConnectorId: command.southConnectorId,
        historyQueryId: command.historyQueryId,
        commandContent: command.commandContent
      };
    case 'update-history-query':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        historyQueryId: command.historyQueryId,
        commandContent: command.commandContent
      };
    case 'delete-history-query':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        historyQueryId: command.historyQueryId
      };
    case 'test-history-query-north-connection':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        historyQueryId: command.historyQueryId,
        northConnectorId: command.northConnectorId,
        commandContent: command.commandContent
      };
    case 'test-history-query-south-connection':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        historyQueryId: command.historyQueryId,
        southConnectorId: command.southConnectorId,
        commandContent: command.commandContent
      };
    case 'test-history-query-south-item':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        historyQueryId: command.historyQueryId,
        southConnectorId: command.southConnectorId,
        itemId: command.itemId,
        commandContent: command.commandContent
      };
    case 'create-or-update-history-query-south-items-from-csv':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        historyQueryId: command.historyQueryId,
        commandContent: command.commandContent
      };
    case 'update-history-query-status':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        historyQueryId: command.historyQueryId,
        commandContent: command.commandContent
      };
    case 'setpoint':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        northConnectorId: command.northConnectorId,
        commandContent: command.commandContent
      };
    case 'search-north-cache-content':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        northConnectorId: command.northConnectorId,
        commandContent: command.commandContent
      };
    case 'search-history-cache-content':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        historyQueryId: command.historyQueryId,
        commandContent: command.commandContent
      };
    case 'get-north-cache-file-content':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        northConnectorId: command.northConnectorId,
        commandContent: command.commandContent
      };
    case 'get-history-cache-file-content':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        historyQueryId: command.historyQueryId,
        commandContent: command.commandContent
      };
    case 'update-north-cache-content':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        northConnectorId: command.northConnectorId,
        commandContent: command.commandContent
      };
    case 'update-history-cache-content':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        historyQueryId: command.historyQueryId,
        commandContent: command.commandContent
      };
    case 'create-custom-transformer':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        commandContent: command.commandContent
      };
    case 'update-custom-transformer':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        transformerId: command.transformerId,
        commandContent: command.commandContent
      };
    case 'delete-custom-transformer':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        transformerId: command.transformerId
      };
    case 'test-custom-transformer':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        commandContent: command.commandContent
      };
    case 'test-transformer':
      return {
        ...toBaseOIBusCommandDTO(command),
        type: command.type,
        transformerId: command.transformerId,
        commandContent: command.commandContent
      };
  }
};

/**
 * Whether an identity of a command is the one the saved connector trusted, echoed with who trusted it (an OIAnalytics
 * predating the certificate store), rather than an identity trusted in the form of the connector in OIAnalytics
 */
const isEchoedIdentity = (identity: ServerIdentity): boolean => 'trustedBy' in identity;

/** Whether a trust of a command holds an identity echoed (see `isEchoedIdentity`): it would select it again in the settings */
const isEchoed = (serverTrust: ServerTrustCommandDTO | undefined): boolean =>
  !!serverTrust?.identity && isEchoedIdentity(serverTrust.identity);

/** A connector command which only trusts an identity trusted in the form of the connector in OIAnalytics */
const withoutEchoedServerTrust = <T extends { serverTrust?: ServerTrustCommandDTO }>(command: T): T =>
  isEchoed(command.serverTrust) ? { ...command, serverTrust: undefined } : command;

/** A history query command which only trusts identities trusted in its form in OIAnalytics */
const withoutEchoedHistoryServerTrust = <T extends { southServerTrust?: ServerTrustCommandDTO; northServerTrust?: ServerTrustCommandDTO }>(
  command: T
): T => ({
  ...command,
  ...(isEchoed(command.southServerTrust) ? { southServerTrust: undefined } : {}),
  ...(isEchoed(command.northServerTrust) ? { northServerTrust: undefined } : {})
});
