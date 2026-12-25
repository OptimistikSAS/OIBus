import { isDeepStrictEqual } from 'node:util';

import type { Database } from 'better-sqlite3';
import { DateTime } from 'luxon';

import type {
  SouthConnectorCommandDTO,
  SouthConnectorItemCommandDTO,
  SouthConnectorItemDTO,
  SouthConnectorItemTestResult,
  SouthConnectorLightDTO,
  SouthConnectorListDTO,
  SouthConnectorTypedDTO,
  SouthItemGroupCommandDTO,
  SouthItemGroupDTO,
  SouthItemLastValueResponse
} from '../../shared/model/api/south-connector.model';
// South imports
import type { OIBusSouthType, SouthConnectorManifest } from '../../shared/model/connector/south-manifest.model';
import { IOT_FAMILY_SOUTH_TYPES, SOUTH_SINGLE_ITEMS } from '../../shared/model/connector/south-manifest.model';
import type { CachingCsvError, SouthCachingSettings } from '../../shared/model/domain/south-caching.model';
import { parseCachingCsvCell } from '../../shared/model/domain/south-caching.model';
import type {
  SouthCachingStrategy,
  SouthConnectorItemQueryResult,
  SouthConnectorItemSearchParam,
  SouthConnectorItemTestingSettings,
  SouthHistoryEmptyIntervalStrategy,
  SouthHistoryRecoveryStrategy,
  SouthItemLastValue
} from '../../shared/model/domain/south-connector.model';
import type { SouthExploreBrowseResult, SouthExploreStartResult } from '../../shared/model/internal/south-connector.model';

import { encryptionService } from './encryption.service';
import { southManifestList } from './south-manifests';
export { southManifestList } from './south-manifests';

import type { OIBusContent, OIBusRecord } from '../../shared/model/common/content.model';
import type { GetUserInfo, Instant, Page } from '../../shared/model/common/types';
import type { OIBusObjectAttribute } from '../../shared/model/connector/form.model';
import type { SouthItemSettings, SouthSettings } from '../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult, SouthConnectorMetrics } from '../../shared/model/domain/engine.model';
import type {
  PresentedServerIdentity,
  ServerIdentity,
  ServerTrust,
  ServerTrustState
} from '../../shared/model/domain/server-identity.model';

import type DataStreamEngine from '../engine/data-stream-engine';
import type { ConfigurationWorkflowSouthCommand } from '../model/configuration-workflow.model';
import type { ScanMode } from '../model/scan-mode.model';
import type {
  SouthConnectorEntity,
  SouthConnectorEntityLight,
  SouthConnectorItemEntity,
  SouthConnectorListEntity,
  SouthItemGroupCommand,
  SouthItemGroupEntity,
  SouthItemGroupEntityLight
} from '../model/south-connector.model';
import { NotFoundError, OIBusValidationError } from '../model/types';
import type SouthCacheRepository from '../repository/cache/south-cache.repository';
import type NorthConnectorRepository from '../repository/config/north-connector.repository';
import type OIAnalyticsRegistrationRepository from '../repository/config/oianalytics-registration.repository';
import type ScanModeRepository from '../repository/config/scan-mode.repository';
import type SouthConnectorRepository from '../repository/config/south-connector.repository';
import type SouthItemGroupRepository from '../repository/config/south-item-group.repository';
import type LogRepository from '../repository/logs/log.repository';
import type SouthConnectorMetricsRepository from '../repository/metrics/south-connector-metrics.repository';
import { toExploreError } from '../south/explore-error';
import { buildSouth } from '../south/south-connector-factory';
import type JoiValidator from '../web-server/controllers/validators/joi.validator';
import type CertificateService from './certificate.service';
import {
  checkAddedFields,
  checkPushedIdentityKeyFields,
  checkWorkflowMode,
  resolveIdentityKeyFields,
  resolvePushedFields
} from './configuration-workflow.utils';
import type OIAnalyticsMessageService from './oia/oianalytics-message.service';
import { toScanModeDTO } from './scan-mode-dto.utils';
import {
  getStoreTrustSettings,
  resolveFormServerIdentity,
  retrievePresentedServerIdentity,
  retrieveServerIdentityToTrust,
  testConnectionWithServerIdentity,
  toServerNotTrustedError,
  toServerTrustDTO,
  toStoreServerTrust,
  toTrustedEntrySettings,
  trustFormIdentityInStore
} from './server-trust.utils';
import { toSouthConnectorItemDTO } from './south-connector-dto.utils';
import SouthExploreSessionManager from './south-explore-session-manager';
import type TransformerService from './transformer.service';
import { encryptTransformerOptions } from './transformer-options.utils';
import type { ITEM_HISTORY_CSV_COLUMNS } from './utils';
import { checkGroups, checkScanMode, ITEM_CACHING_CSV_COLUMN, parseCsvImport, stringToBoolean, toItemCsvColumns } from './utils';
import type { TrustedStoreEntry } from './utils-server-identity';
import { sameFingerprint } from './utils-server-identity';

/** What the items of a south refer to */
export interface SouthItemReferences {
  southType: OIBusSouthType;
  scanModes: Array<ScanMode>;
  groups: Array<SouthItemGroupEntity>;
}

/** An updated item as it was, with the group it is in now */
export interface SouthItemGroupChange {
  before: SouthConnectorItemEntity<SouthItemSettings>;
  afterGroupId: string | null;
}

export default class SouthService {
  private readonly exploreSessionManager = new SouthExploreSessionManager();

  private readonly validator: JoiValidator;
  private readonly southConnectorRepository: SouthConnectorRepository;
  private readonly logRepository: LogRepository;
  private readonly southMetricsRepository: SouthConnectorMetricsRepository;
  private readonly southCacheRepository: SouthCacheRepository;
  private readonly scanModeRepository: ScanModeRepository;
  private readonly oIAnalyticsRegistrationRepository: OIAnalyticsRegistrationRepository;
  private readonly certificateService: CertificateService;
  private readonly oIAnalyticsMessageService: OIAnalyticsMessageService;
  private readonly engine: DataStreamEngine;
  private readonly southItemGroupRepository: SouthItemGroupRepository;
  private readonly transformerService: TransformerService;
  private readonly northConnectorRepository: NorthConnectorRepository;
  private readonly database: Database;

  constructor(
    validator: JoiValidator,
    southConnectorRepository: SouthConnectorRepository,
    logRepository: LogRepository,
    southMetricsRepository: SouthConnectorMetricsRepository,
    southCacheRepository: SouthCacheRepository,
    scanModeRepository: ScanModeRepository,
    oIAnalyticsRegistrationRepository: OIAnalyticsRegistrationRepository,
    certificateService: CertificateService,
    oIAnalyticsMessageService: OIAnalyticsMessageService,
    engine: DataStreamEngine,
    southItemGroupRepository: SouthItemGroupRepository,
    transformerService: TransformerService,
    northConnectorRepository: NorthConnectorRepository,
    /** The configuration database, to save items and the north transformers attached along with them in one transaction */
    database: Database
  ) {
    this.validator = validator;
    this.southConnectorRepository = southConnectorRepository;
    this.logRepository = logRepository;
    this.southMetricsRepository = southMetricsRepository;
    this.southCacheRepository = southCacheRepository;
    this.scanModeRepository = scanModeRepository;
    this.oIAnalyticsRegistrationRepository = oIAnalyticsRegistrationRepository;
    this.certificateService = certificateService;
    this.oIAnalyticsMessageService = oIAnalyticsMessageService;
    this.engine = engine;
    this.southItemGroupRepository = southItemGroupRepository;
    this.transformerService = transformerService;
    this.northConnectorRepository = northConnectorRepository;
    this.database = database;
  }

  listManifest(): Array<SouthConnectorManifest> {
    return southManifestList;
  }

  getManifest(type: string): SouthConnectorManifest {
    const manifest = southManifestList.find(element => element.id === type);
    if (!manifest) {
      throw new NotFoundError(`South manifest "${type}" not found`);
    }
    return manifest;
  }

  list(): Array<SouthConnectorListEntity> {
    return this.southConnectorRepository.findAllSouth();
  }

  /** The settings of a South connector, without loading its items: null when there is no such connector */
  findSettings(southId: string): SouthSettings | null {
    return this.southConnectorRepository.findSouthSettings(southId);
  }

  findById(southId: string): SouthConnectorEntity<SouthSettings, SouthItemSettings> {
    const south = this.southConnectorRepository.findSouthById(southId);
    if (!south) {
      throw new NotFoundError(`South "${southId}" not found`);
    }
    return south;
  }

  async create(
    command: SouthConnectorCommandDTO,
    retrieveSecretsFromSouth: string | null,
    createdBy: string
  ): Promise<SouthConnectorEntity<SouthSettings, SouthItemSettings>> {
    // Check for unique name
    if (this.southConnectorRepository.findAllSouth().some(south => south.name === command.name)) {
      throw new OIBusValidationError(`South connector name "${command.name}" already exists`);
    }

    const manifest = this.getManifest(command.type);
    await this.validator.validateSettings(manifest.settings, command.settings);

    // Check if item settings match the item schema, throw an error otherwise
    const itemSettingsManifest = manifest.items.rootAttribute.attributes.find(
      attribute => attribute.key === 'settings'
    )! as OIBusObjectAttribute;
    for (const item of command.items) {
      await this.validator.validateSettings(itemSettingsManifest, item.settings);
      item.id = null;
    }
    this.checkNorthTransformers(command.items);

    // Create a minimal south entity first to get the ID, then create groups
    const southEntity = {} as SouthConnectorEntity<SouthSettings, SouthItemSettings>;
    const scanModes = this.scanModeRepository.findAll();
    copySouthConnectorCommandToSouthEntity(
      southEntity,
      command,
      this.retrieveSecretsFromSouth(retrieveSecretsFromSouth, manifest),
      scanModes,
      [], // in create mode, there is no group attached to the south yet
      !!retrieveSecretsFromSouth
    );
    southEntity.createdBy = createdBy;
    southEntity.updatedBy = createdBy;
    for (const item of southEntity.items) {
      item.createdBy = createdBy;
      item.updatedBy = createdBy;
    }
    const configurationWorkflows = this.toConfigurationWorkflowCommands(command, scanModes);
    const northIds = await this.certificateService.saveTrustingServerCertificates(createdBy, trustIdentity => {
      this.trustFormIdentity(southEntity, command, trustIdentity);
      this.certificateService.checkSettingsCertificates(manifest.settings, southEntity.settings, `South connector "${southEntity.name}"`);
      return this.saveWithNorthTransformers(command.items, createdBy, () => {
        this.southConnectorRepository.saveSouth(southEntity, true, configurationWorkflows);
        return southEntity.id;
      });
    });
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.createSouth(southEntity.id);
    this.updateNorths(northIds);
    if (configurationWorkflows) {
      this.engine.reloadWorkflows(southEntity.id);
    }
    if (southEntity.enabled) {
      await this.engine.startSouth(southEntity.id);
    }
    return this.findById(southEntity.id);
  }

  async update(southId: string, command: SouthConnectorCommandDTO, updatedBy: string) {
    const previousSettings = this.findById(southId);
    if (command.name !== previousSettings.name) {
      // Check for unique name (excluding current entity)
      if (this.southConnectorRepository.findAllSouth().some(south => south.id !== southId && south.name === command.name)) {
        throw new OIBusValidationError(`South connector name "${command.name}" already exists`);
      }
    }

    const manifest = this.getManifest(command.type);
    await this.validator.validateSettings(manifest.settings, command.settings);

    // Check if item settings match the item schema, throw an error otherwise
    const itemSettingsManifest = manifest.items.rootAttribute.attributes.find(
      attribute => attribute.key === 'settings'
    )! as OIBusObjectAttribute;
    for (const item of command.items) {
      await this.validator.validateSettings(itemSettingsManifest, item.settings);
    }
    this.checkNorthTransformers(command.items);

    const southEntity = { id: previousSettings.id } as SouthConnectorEntity<SouthSettings, SouthItemSettings>;
    const scanModes = this.scanModeRepository.findAll();
    copySouthConnectorCommandToSouthEntity(
      southEntity,
      command,
      previousSettings,
      scanModes,
      this.southItemGroupRepository.findBySouthId(southEntity.id),
      false
    );
    southEntity.createdBy = previousSettings.createdBy;
    southEntity.updatedBy = updatedBy;
    for (const item of southEntity.items) {
      if (!item.id) {
        item.createdBy = updatedBy;
      }
      item.updatedBy = updatedBy;
    }
    const configurationWorkflows = this.toConfigurationWorkflowCommands(command, scanModes);
    const northIds = await this.certificateService.saveTrustingServerCertificates(updatedBy, trustIdentity => {
      this.trustFormIdentity(southEntity, command, trustIdentity);
      this.certificateService.checkSettingsCertificates(manifest.settings, southEntity.settings, `South connector "${southEntity.name}"`);
      return this.saveWithNorthTransformers(command.items, updatedBy, () => {
        this.southConnectorRepository.saveSouth(southEntity, false, configurationWorkflows);
        return southEntity.id;
      });
    });
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouth(southEntity);
    this.updateNorths(northIds);
    if (configurationWorkflows) {
      this.engine.reloadWorkflows(southEntity.id);
    }
  }

  /**
   * Validates a connector command's configuration workflows the same way the standalone workflow endpoints
   * do (see ConfigurationWorkflowService), and resolves their scan modes. Undefined - a command that
   * predates workflows being part of it, e.g. from an older OIAnalytics - leaves the connector's
   * workflows untouched rather than deleting them all.
   */
  private toConfigurationWorkflowCommands(
    command: SouthConnectorCommandDTO,
    scanModes: Array<ScanMode>
  ): Array<ConfigurationWorkflowSouthCommand> | undefined {
    if (!command.configurationWorkflows) {
      return undefined;
    }
    const names = new Set<string>();
    return command.configurationWorkflows.map(workflow => {
      checkWorkflowMode(workflow);
      checkPushedIdentityKeyFields(workflow);
      checkAddedFields(workflow);
      if (names.has(workflow.name)) {
        throw new OIBusValidationError(`A configuration workflow with name "${workflow.name}" already exists for this south connector`);
      }
      names.add(workflow.name);
      if (workflow.pushToOIAnalytics && this.oIAnalyticsRegistrationRepository.get()?.status !== 'REGISTERED') {
        this.engine.logger.warn(
          `Configuration workflow "${workflow.name}" is set to push to OIAnalytics, but OIBus is not registered with OIAnalytics - ` +
            'nothing will be pushed until it is registered'
        );
      }
      return {
        id: workflow.id,
        name: workflow.name,
        description: workflow.description ?? null,
        discoveryScope: workflow.discoveryScope,
        identityKeyFields: resolveIdentityKeyFields(workflow),
        fieldProcesses: workflow.fieldProcesses,
        addedFields: workflow.addedFields,
        eligibilityFilter: workflow.eligibilityFilter,
        itemFieldMapping: workflow.itemFieldMapping,
        pushToOIAnalytics: workflow.pushToOIAnalytics,
        pushedFields: resolvePushedFields(workflow),
        scanMode: workflow.scanModeId ? checkScanMode(scanModes, workflow.scanModeId, null) : null,
        enabled: workflow.enabled
      };
    });
  }

  async delete(southId: string, userId: string): Promise<void> {
    const southConnector = this.findById(southId);
    await this.engine.deleteSouth(southConnector);
    this.southConnectorRepository.deleteSouth(southConnector.id, userId);
    await this.logRepository.deleteLogsByScopeId('south', southConnector.id);
    this.southMetricsRepository.removeMetrics(southConnector.id);
    this.southCacheRepository.deleteItemsBySouth(southConnector.id);
    this.engine.updateNorthTransformerBySouth(southConnector.id); // Do this once it has been removed from the database to properly reload the subscription list
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();

    this.engine.logger.info(`Deleted South connector "${southConnector.name}" (${southConnector.id})`);
  }

  async start(southId: string, updatedBy: string): Promise<void> {
    const southConnector = this.findById(southId);
    this.southConnectorRepository.start(southConnector.id, updatedBy);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.startSouth(southConnector.id);
  }

  async stop(southId: string, updatedBy: string): Promise<void> {
    const southConnector = this.findById(southId);
    this.southConnectorRepository.stop(southConnector.id, updatedBy);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.stopSouth(southConnector.id);
  }

  /**
   * The trust of the connector in the identity of its server (the entry of the certificate store its settings select), with
   * the identity the connector refused at its last connection (pending, until a user trusts it).
   */
  getServerTrustState(southId: string): ServerTrustState {
    const southConnector = this.findById(southId);
    const pending = this.engine.hasSouth(southId) ? this.engine.getSouth(southId).south.getPendingServerIdentity() : null;
    return { ...this.getServerTrust(southConnector.type, southConnector.settings), pending };
  }

  /** The trust of a connector of this type in the identity of its server: the entry of the store these settings select */
  getServerTrust(southType: OIBusSouthType, settings: SouthSettings): ServerTrust {
    return toStoreServerTrust(getStoreTrustSettings(this.getManifest(southType), settings), id => this.certificateService.findEntry(id));
  }

  /** Trusts the identity a server presents in the store (see `CertificateService.trustServerIdentity`), as a history query does */
  trustIdentityInStore(identity: ServerIdentity, name: string, trustedBy: string): { id: string } {
    return this.certificateService.trustServerIdentity(identity, name, trustedBy);
  }

  /** Saves trusting the identities of servers, removing the entries added when the save fails (see `CertificateService`) */
  async saveTrustingServerCertificates<T>(
    trustedBy: string,
    trustAndSave: (trustIdentity: (identity: ServerIdentity, name: string) => { id: string }) => T | Promise<T>
  ): Promise<T> {
    return await this.certificateService.saveTrustingServerCertificates(trustedBy, trustAndSave);
  }

  /** Checks the certificates the settings select (see `CertificateService.checkSettingsCertificates`) */
  checkSettingsCertificates(manifest: OIBusObjectAttribute, settings: object | null | undefined, owner: string): void {
    this.certificateService.checkSettingsCertificates(manifest, settings, owner);
  }

  /** The identity trusted in the form of the connector, added to the store and selected in its settings (see `trustFormIdentityInStore`) */
  private trustFormIdentity(
    southEntity: SouthConnectorEntity<SouthSettings, SouthItemSettings>,
    command: SouthConnectorCommandDTO,
    trustIdentity: (identity: ServerIdentity, name: string) => { id: string }
  ): void {
    trustFormIdentityInStore(
      getStoreTrustSettings(this.getManifest(southEntity.type), southEntity.settings),
      command.serverTrust,
      identity => trustIdentity(identity, `${southEntity.name} server`)
    );
  }

  /**
   * The identity the server of the saved connector presents now, and how it compares with the identity trusted, without
   * connecting further (no credential is sent). `null` when the connector does not check it.
   */
  async retrieveSavedServerIdentity(southId: string): Promise<PresentedServerIdentity | null> {
    const southConnector = this.findById(southId);
    const south = this.buildThrowawaySouth({ ...southConnector, enabled: false, items: [], groups: [] });
    return await retrievePresentedServerIdentity(south);
  }

  /**
   * Trust the identity the server of the connector presents, when its fingerprint is the one the user reviewed: its
   * certificate or host key is added to the store (or the same entry is reused) and selected in the settings, and the
   * connector restarts so that it connects with it.
   */
  async trustServerIdentity(southId: string, fingerprint: string, trustedBy: string): Promise<void> {
    const southConnector = this.findById(southId);
    const manifest = this.getManifest(southConnector.type);
    const trustSettings = getStoreTrustSettings(manifest, southConnector.settings);
    if (!trustSettings) {
      throw new OIBusValidationError('The connector does not check the identity of its server with its current settings');
    }
    const south = this.buildThrowawaySouth({ ...southConnector, enabled: false, items: [], groups: [] });
    const identity = await retrieveServerIdentityToTrust(south, fingerprint);
    const trusted = this.certificateService.trustServerIdentity(identity, `${southConnector.name} server`, trustedBy);
    this.southConnectorRepository.trustCertificate(
      southId,
      toTrustedEntrySettings(trustSettings, trusted.id),
      trustedBy,
      manifest.serverTrustSettingsKey
    );
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouth(this.findById(southId));
    this.engine.logger.info(
      `Server identity ${identity.fingerprint} trusted by "${trustedBy}" for South connector "${southConnector.name}" (${southId})`
    );
  }

  getSouthMetric(southId: string): SouthConnectorMetrics {
    return this.engine.getSouthMetrics(southId);
  }

  /**
   * Build an ephemeral, non-persisted South connector from raw settings, mirroring how a
   * running connector is instantiated but with a no-op content callback and no cache folder.
   * In edition mode (an existing `southId`) empty secret fields fall back to the stored values.
   * Shared by `testSouth` and the explore feature.
   */
  private async buildEphemeralSouth(
    southId: string,
    southType: OIBusSouthType,
    settingsToTest: SouthSettings,
    trustedFingerprint: string | null
  ): Promise<ReturnType<typeof buildSouth>> {
    let southConnector: SouthConnectorEntity<SouthSettings, SouthItemSettings> | null = null;
    if (southId !== 'create' && southId !== 'history') {
      southConnector = this.findById(southId);
    }
    const manifest = this.getManifest(southType);
    await this.validator.validateSettings(manifest.settings, settingsToTest);

    const testSettings = encryptionService.encryptConnectorSecrets(settingsToTest, southConnector?.settings || null, manifest.settings);

    // the settings tested select the entry of the store trusted, the identity trusted in the form (not saved yet) aside
    const savedServerTrust = this.getServerTrust(southType, testSettings);
    const runningSouth =
      !trustedFingerprint || sameFingerprint(trustedFingerprint, savedServerTrust.identity?.fingerprint)
        ? this.findRunningSouth(southConnector, testSettings)
        : null;
    if (runningSouth) {
      return runningSouth;
    }

    const south = this.buildThrowawaySouth({
      id: 'test',
      type: southType,
      description: '',
      enabled: false,
      settings: testSettings,
      name: southConnector ? southConnector.name : `${southType}:test-connection`,
      items: [] as Array<SouthConnectorItemEntity<SouthItemSettings>>,
      groups: [] as Array<SouthItemGroupEntityLight>,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    });
    // The identity trusted in the form of the connector, not saved yet, is trusted by the throwaway connector
    south.trustFormServerIdentity(
      await resolveFormServerIdentity(savedServerTrust, trustedFingerprint, () => south.retrieveServerIdentity())
    );
    return south;
  }

  /** A South connector built from an entity, with a no-op content callback and no cache folder: never started by the engine. */
  buildThrowawaySouth(entity: SouthConnectorEntity<SouthSettings, SouthItemSettings>): ReturnType<typeof buildSouth> {
    /* istanbul ignore next */
    const mockedAddContent = (_southId: string, _content: OIBusContent): Promise<void> => Promise.resolve();
    return buildSouth(
      entity,
      mockedAddContent,
      '',
      this.southCacheRepository,
      this.certificateService,
      this.oIAnalyticsRegistrationRepository
    );
  }

  /**
   * The engine's instance of a connector when it is running (enabled) with these exact settings — a
   * test, discovery or explore then reuses whatever connection it already has open, rather than
   * opening a second one that could exceed a server-side limit on concurrent connections per client
   * (e.g. OPC-UA session caps). A disabled connector has no connection to reuse, and its engine
   * instance is wired to the engine (its items, the north caches): connecting it would start its
   * subscriptions, so it gets a throwaway instance like an unsaved one.
   */
  private findRunningSouth(
    southConnector: SouthConnectorEntity<SouthSettings, SouthItemSettings> | null,
    settings: SouthSettings
  ): ReturnType<typeof buildSouth> | null {
    if (!southConnector || !this.engine.hasSouth(southConnector.id) || !isDeepStrictEqual(settings, southConnector.settings)) {
      return null;
    }
    const south = this.engine.getSouth(southConnector.id).south;
    return south.isEnabled() ? south : null;
  }

  /** True when `south` is the engine's own instance rather than a throwaway one built for the caller. */
  private isLiveInstance(southId: string, south: ReturnType<typeof buildSouth>): boolean {
    return this.engine.hasSouth(southId) && this.engine.getSouth(southId).south === south;
  }

  /**
   * Test the connection with these settings. For a connector checking the identity of its server, the connection is only
   * tested further when the server is trusted (see `testConnectionWithServerIdentity`), by the entry of the store the
   * settings select, or in the form of the connector (`trustedFingerprint`, not saved yet).
   */
  async testSouth(
    southId: string,
    southType: OIBusSouthType,
    settingsToTest: SouthSettings,
    trustedFingerprint: string | null = null,
    // Whether the caller shows the identity of a server not trusted (otherwise, the test fails)
    withServerIdentity = false
  ): Promise<OIBusConnectionTestResult> {
    const south = await this.buildEphemeralSouth(southId, southType, settingsToTest, trustedFingerprint);
    return await testConnectionWithServerIdentity(south, withServerIdentity);
  }

  /**
   * The identity the server presents with these settings, and how it compares with the identity trusted (as for
   * `testSouth`), without connecting further: no credential is sent. `null` when the connector does not check it.
   */
  async retrieveServerIdentity(
    southId: string,
    southType: OIBusSouthType,
    settingsToTest: SouthSettings,
    trustedFingerprint: string | null = null
  ): Promise<PresentedServerIdentity | null> {
    const south = await this.buildEphemeralSouth(southId, southType, settingsToTest, trustedFingerprint);
    return await retrievePresentedServerIdentity(south);
  }

  /**
   * Run a Configuration Workflow discovery query as typed (before the workflow itself is saved) and
   * return its raw rows - lets the user check a SQL-family discovery query works, the same way
   * `testItem` lets them check an item's own query, without needing a persisted workflow to preview.
   */
  async testDiscoveryQuery(
    southId: string,
    southType: OIBusSouthType,
    settingsToTest: SouthSettings,
    query: string,
    trustedFingerprint: string | null = null
  ): Promise<Array<OIBusRecord>> {
    return await this.discover(southId, southType, settingsToTest, { query }, trustedFingerprint);
  }

  /**
   * Run a Configuration Workflow's discovery against raw (possibly not yet saved) connector settings - on
   * the live instance when it already runs with these exact settings (see `buildEphemeralSouth`),
   * otherwise on a throwaway one, stopped afterward so a session it opened (e.g. OPC-UA) doesn't leak.
   */
  async discover(
    southId: string,
    southType: OIBusSouthType,
    settingsToTest: SouthSettings,
    scope: Record<string, unknown>,
    trustedFingerprint: string | null = null
  ): Promise<Array<OIBusRecord>> {
    const south = await this.buildEphemeralSouth(southId, southType, settingsToTest, trustedFingerprint);
    if (!south.hasConfigurationDiscovery()) {
      throw new Error(`South connector of type "${southType}" does not support configuration discovery`);
    }
    const isLiveInstance = this.isLiveInstance(southId, south);
    try {
      return await south.discover(scope);
    } catch (error: unknown) {
      throw toServerNotTrustedError(south, error);
    } finally {
      if (!isLiveInstance) {
        await south.stop();
      }
    }
  }

  /**
   * Start an interactive explore session: build a connector, connect it, and return the
   * root-level entries plus a session id used for subsequent browse/close calls. A running connector
   * with these exact settings is explored through its live instance (see `findRunningSouth`), which is
   * already connected and must keep running once the session is closed. When the data source can't be explored, the error
   * tells why when it can (see `toExploreError()`).
   */
  async startExplore(
    southId: string,
    southType: OIBusSouthType,
    settingsToTest: SouthSettings,
    trustedFingerprint: string | null = null
  ): Promise<SouthExploreStartResult> {
    const south = await this.buildEphemeralSouth(southId, southType, settingsToTest, trustedFingerprint);
    if (!south.hasExplore()) {
      throw new Error(`South connector of type "${southType}" does not support exploration`);
    }
    const isLiveInstance = this.isLiveInstance(southId, south);
    if (!isLiveInstance) {
      try {
        await south.connect();
      } catch (error) {
        // connect() failed before the session was registered — release the connector so it doesn't leak.
        await south.stop();
        throw toExploreError(toServerNotTrustedError(south, error), 'connection');
      }
    }
    const sessionId = await this.exploreSessionManager.start(south, !isLiveInstance);
    try {
      const entries = await this.exploreSessionManager.browse(sessionId, null);
      return { sessionId, entries };
    } catch (error) {
      await this.exploreSessionManager.close(sessionId);
      throw toExploreError(error);
    }
  }

  /**
   * Browse (expand) an entry within an existing explore session - the error telling why it failed when it can (see
   * `toExploreError()`).
   */
  async browseExplore(sessionId: string, parentId: string | null): Promise<SouthExploreBrowseResult> {
    try {
      const entries = await this.exploreSessionManager.browse(sessionId, parentId);
      return { entries };
    } catch (error) {
      throw toExploreError(error);
    }
  }

  /**
   * Close an explore session and release its connector.
   */
  async closeExplore(sessionId: string): Promise<void> {
    await this.exploreSessionManager.close(sessionId);
  }

  /**
   * Close all open explore sessions. Called on OIBus shutdown.
   */
  async closeAllExploreSessions(): Promise<void> {
    await this.exploreSessionManager.closeAll();
  }

  async testItem(
    southId: string,
    southType: OIBusSouthType,
    itemName: string,
    southSettings: SouthSettings,
    itemSettings: SouthItemSettings,
    testingSettings: SouthConnectorItemTestingSettings,
    // The name of the connector the item is tested for, when it is not a south connector (the history query)
    connectorName?: string,
    // The fingerprint of the identity of the server trusted in the form of the connector, not saved yet
    trustedFingerprint: string | null = null
  ): Promise<SouthConnectorItemTestResult> {
    let southConnector: SouthConnectorEntity<SouthSettings, SouthItemSettings> | null = null;
    if (southId !== 'create' && southId !== 'history') {
      southConnector = this.findById(southId);
    }
    const manifest = this.getManifest(southType);
    await this.validator.validateSettings(manifest.settings, southSettings);
    const itemSettingsManifest = manifest.items.rootAttribute.attributes.find(
      attribute => attribute.key === 'settings'
    )! as OIBusObjectAttribute;
    await this.validator.validateSettings(itemSettingsManifest, itemSettings);

    const testItemToRun: SouthConnectorItemEntity<SouthItemSettings> = {
      id: 'test',
      enabled: false,
      name: itemName,
      description: null,
      group: null,
      scanMode: {
        id: '',
        name: '',
        description: '',
        type: 'cron',
        cron: '',
        interval: null,
        // A manual test run is never gated by an activation window: a silent no-op would be
        // impossible for the user to diagnose.
        activationWindow: null,
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      },
      settings: encryptionService.encryptConnectorSecrets(itemSettings, null, itemSettingsManifest),
      maxReadInterval: null,
      readDelay: 0,
      startTimeOffset: null,
      endTimeOffset: null,
      recoveryStrategy: null,
      emptyIntervalStrategy: null,
      cachingStrategy: null,
      thresholdType: null,
      threshold: null,
      rangeLow: null,
      rangeHigh: null,
      maxCachingInterval: null,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };
    const testConnectorSettings = encryptionService.encryptConnectorSecrets(
      southSettings,
      southConnector?.settings || null,
      manifest.settings
    );

    let queryResult: SouthConnectorItemQueryResult;
    const savedServerTrust = this.getServerTrust(southType, testConnectorSettings);
    const runningSouth =
      !trustedFingerprint || sameFingerprint(trustedFingerprint, savedServerTrust.identity?.fingerprint)
        ? this.findRunningSouth(southConnector, testConnectorSettings)
        : null;
    if (runningSouth) {
      queryResult = await runningSouth.testItem(testItemToRun, testingSettings);
    } else {
      const south = this.buildThrowawaySouth({
        id: 'test',
        type: southType,
        enabled: false,
        description: '',
        settings: testConnectorSettings,
        name: `${southType}:test-connection`,
        items: [testItemToRun],
        groups: [] as Array<SouthItemGroupEntityLight>,
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      });
      // The identity trusted in the form of the connector, not saved yet, is trusted by the throwaway connector
      south.trustFormServerIdentity(
        await resolveFormServerIdentity(savedServerTrust, trustedFingerprint, () => south.retrieveServerIdentity())
      );
      try {
        queryResult = await south.testItem(testItemToRun, testingSettings);
      } catch (error: unknown) {
        throw toServerNotTrustedError(south, error);
      }
    }

    // Delegate the transform to the shared runner so the south/history item test and the
    // north/history transformer test (#4774) apply transformers identically.
    return {
      raw: queryResult.result,
      transformed: testingSettings.transformer
        ? await this.transformerService.runTransformer(
            testingSettings.transformer.transformerId,
            testingSettings.transformer.options,
            queryResult.result,
            // The tested item is the source of the content, as for the content a south connector sends to its norths
            {
              source: 'south',
              queryTime: DateTime.now().toUTC().toISO()!,
              queryStartTime: testingSettings.history?.startTime ?? null,
              queryEndTime: testingSettings.history?.endTime ?? null,
              southId,
              southName: southConnector?.name ?? connectorName ?? '',
              items: [testItemToRun]
            },
            testingSettings.transformer.retrieveSecretsFromTransformer
          )
        : null,
      connectionDuration: queryResult.connectionDuration,
      queryDuration: queryResult.queryDuration,
      ...(queryResult.truncated && { truncated: queryResult.truncated })
    };
  }

  listItems(southId: string): Array<SouthConnectorItemEntity<SouthItemSettings>> {
    return this.southConnectorRepository.findAllItemsForSouth(southId);
  }

  searchItems(southId: string, searchParams: SouthConnectorItemSearchParam): Page<SouthConnectorItemEntity<SouthItemSettings>> {
    return this.southConnectorRepository.searchItems(southId, searchParams);
  }

  findItemById(southId: string, itemId: string): SouthConnectorItemEntity<SouthItemSettings> {
    const item = this.southConnectorRepository.findItemById(southId, itemId);
    if (!item) {
      throw new NotFoundError(`Item "${itemId}" not found`);
    }
    return item;
  }

  getItemLastValue(southId: string, itemId: string): SouthItemLastValueResponse {
    // Verify south connector and item exist
    const southConnector = this.findById(southId);
    const item = this.findItemById(southId, itemId);

    // The item's own last value/instant. IoT-family connectors persist their own per-item
    // caching-strategy state in the dedicated cached_value/cached_instant columns (via
    // saveItemsLastValues/getItemCachedValue), kept separate from the legacy value/tracked_instant
    // columns used by the pre-existing "show a raw last value in the UI" mechanism on other
    // direct-query connectors — read from whichever mechanism this south type actually populates.
    let itemLastValue: SouthItemLastValue | null;
    if (IOT_FAMILY_SOUTH_TYPES.includes(southConnector.type)) {
      const cachedValue = this.southCacheRepository.getItemCachedValue(southId, itemId);
      itemLastValue = cachedValue
        ? {
            groupId: item.group?.id || null,
            itemId,
            itemName: item.name,
            groupName: item.group?.name || '',
            queryTime: cachedValue.trackedInstant,
            value: cachedValue.value,
            trackedInstant: cachedValue.trackedInstant
          }
        : null;
    } else {
      const ownLastValue = this.southCacheRepository.getItemLastValue(southId, itemId);
      itemLastValue = ownLastValue
        ? {
            groupId: item.group?.id || null,
            itemId,
            itemName: item.name,
            groupName: item.group?.name || '',
            queryTime: ownLastValue.queryTime,
            value: ownLastValue.value,
            trackedInstant: ownLastValue.trackedInstant
          }
        : null;
    }

    // When the item is read with its group (a connector reading the items of a group together), also surface the group's
    // own last tracked instant (group-keyed row, shared across the whole group) alongside the item's own value. The items of
    // a group of a single-item connector are read one by one, each with its own row.
    const groupLastValueEntry =
      item.group && !SOUTH_SINGLE_ITEMS.includes(southConnector.type)
        ? this.southCacheRepository.getGroupLastValue(southId, item.group.id)
        : null;
    const groupLastValue: SouthItemLastValue | null = groupLastValueEntry
      ? {
          groupId: item.group!.id,
          itemId,
          itemName: item.name,
          groupName: item.group!.name,
          queryTime: groupLastValueEntry.queryTime,
          value: groupLastValueEntry.value,
          trackedInstant: groupLastValueEntry.trackedInstant
        }
      : null;

    return { itemLastValue, groupLastValue };
  }

  /** Reads what the items of a south refer to, once for all the items to prepare */
  getItemReferences(southId: string): SouthItemReferences {
    const southType = this.southConnectorRepository.findSouthType(southId);
    if (!southType) {
      throw new NotFoundError(`South "${southId}" not found`);
    }
    return {
      southType,
      scanModes: this.scanModeRepository.findAll(),
      groups: this.southItemGroupRepository.findBySouthId(southId)
    };
  }

  /** Validates the command of an item to create (without existing item) or update, and builds the item to save */
  async prepareItem(
    references: SouthItemReferences,
    command: SouthConnectorItemCommandDTO,
    existingItem: SouthConnectorItemEntity<SouthItemSettings> | null,
    userId: string
  ): Promise<SouthConnectorItemEntity<SouthItemSettings>> {
    const manifest = this.getManifest(references.southType);
    const itemSettingsManifest = manifest.items.rootAttribute.attributes.find(
      attribute => attribute.key === 'settings'
    )! as OIBusObjectAttribute;
    await this.validator.validateSettings(itemSettingsManifest, command.settings);
    this.checkNorthTransformers([command]);

    const southItemEntity = {} as SouthConnectorItemEntity<SouthItemSettings>;
    copySouthItemCommandToSouthItemEntity(
      southItemEntity,
      command,
      existingItem,
      references.southType,
      references.scanModes,
      references.groups,
      false
    );
    southItemEntity.createdBy = existingItem?.createdBy ?? userId;
    southItemEntity.updatedBy = userId;
    return southItemEntity;
  }

  /**
   * Applies the items a workflow run saved, all at once: the engine reads every item of the south again, whatever the number
   * of items that changed.
   */
  async applyItemChanges(southId: string): Promise<void> {
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouthItems({ id: southId });
  }

  async createItem(
    southId: string,
    command: SouthConnectorItemCommandDTO,
    createdBy: string
  ): Promise<SouthConnectorItemEntity<SouthItemSettings>> {
    const southConnector = this.findById(southId);
    const southItemEntity = await this.prepareItem(this.getItemReferences(southId), command, null, createdBy);
    const northIds = this.saveWithNorthTransformers([command], createdBy, () => {
      this.southConnectorRepository.saveItem(southConnector.id, southItemEntity);
      return southConnector.id;
    });
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouthItems(southConnector);
    this.updateNorths(northIds);
    return southItemEntity;
  }

  async updateItem(southId: string, itemId: string, command: SouthConnectorItemCommandDTO, updatedBy: string): Promise<void> {
    const southConnector = this.findById(southId)!;
    const existingItem = this.findItemById(southId, itemId);
    const southItemEntity = await this.prepareItem(this.getItemReferences(southId), command, existingItem, updatedBy);
    const northIds = this.saveWithNorthTransformers([command], updatedBy, () => {
      this.southConnectorRepository.saveItem(southId, southItemEntity);
      return southId;
    });
    this.carryOverTrackedInstant(southConnector, [{ before: existingItem, afterGroupId: southItemEntity.group?.id ?? null }]);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouthItems(southConnector);
    this.updateNorths(northIds);
  }

  /**
   * Checks the transformers to attach to norths along with items, before anything is saved: their norths and transformers
   * must exist, and a transformer can only apply to the group of an item having one.
   */
  private checkNorthTransformers(items: Array<SouthConnectorItemCommandDTO>): void {
    for (const item of items) {
      for (const northTransformer of item.northTransformers ?? []) {
        if (!this.northConnectorRepository.findNorthById(northTransformer.northId)) {
          throw new NotFoundError(`North "${northTransformer.northId}" not found`);
        }
        this.transformerService.findById(northTransformer.transformerId);
        if (northTransformer.scope === 'group' && !item.groupId && !item.groupName) {
          throw new OIBusValidationError(`Item "${item.name}" has no group to attach a transformer to`);
        }
      }
    }
  }

  /**
   * Saves items, and the transformers attached to norths along with them, in one transaction: a failure leaves neither saved.
   * The transformers are attached once the items are saved, when a new item (or a new group) has an id. The items are found
   * by name, which is unique in a south.
   *
   * @param save saves the items, and returns the id of their south (a new south has one once saved)
   * @returns the ids of the norths given a transformer
   */
  private saveWithNorthTransformers(items: Array<SouthConnectorItemCommandDTO>, userId: string, save: () => string): Set<string> {
    const northIds = new Set<string>();
    this.database.transaction(() => {
      const southId = save();
      if (!items.some(item => item.northTransformers?.length)) return;
      const south = this.southConnectorRepository.findSouthById(southId)!;
      for (const itemCommand of items) {
        const item = south.items.find(element => element.name === itemCommand.name)!;
        for (const northTransformer of itemCommand.northTransformers ?? []) {
          const transformer = this.transformerService.findById(northTransformer.transformerId);
          // Before the item is taken over: the transformer its secrets come from may be the one removed then
          const options = encryptTransformerOptions(
            transformer,
            northTransformer.options,
            this.transformerService.findSecretsSource(transformer, northTransformer.retrieveSecretsFromTransformer)
          );
          if (northTransformer.scope === 'item') {
            this.takeOverItem(northTransformer.northId, southId, item.id, userId);
          }
          this.northConnectorRepository.addOrEditTransformer(
            northTransformer.northId,
            {
              id: '',
              transformer,
              options,
              source: {
                type: 'south',
                south,
                group: northTransformer.scope === 'group' ? this.southItemGroupRepository.findById(item.group!.id)! : undefined,
                items: northTransformer.scope === 'item' ? [item] : [],
                excludedItems: []
              }
            },
            userId
          );
          northIds.add(northTransformer.northId);
        }
      }
    })();
    return northIds;
  }

  /**
   * Takes an item out of the transformers of a north attached to it (not to its group nor to its whole south), before
   * another one is attached to it: an item goes through one of them. A transformer attached to this item alone is removed.
   */
  private takeOverItem(northId: string, southId: string, itemId: string, userId: string): void {
    for (const northTransformer of this.northConnectorRepository.findNorthById(northId)!.transformers) {
      const source = northTransformer.source;
      if (source.type !== 'south' || source.south.id !== southId || source.group || !source.items.some(item => item.id === itemId)) {
        continue;
      }
      const items = source.items.filter(item => item.id !== itemId);
      if (items.length === 0) {
        this.northConnectorRepository.removeTransformer(northTransformer.id, userId);
      } else {
        this.northConnectorRepository.addOrEditTransformer(northId, { ...northTransformer, source: { ...source, items } }, userId);
      }
    }
  }

  /** Reloads the norths whose transformers changed, so that they route the data of the items accordingly */
  private updateNorths(northIds: Set<string>): void {
    for (const northId of northIds) {
      this.engine.updateNorthConfiguration(northId);
    }
  }

  /**
   * Keeps the history of items changing the cache row their history queries resume from, on a connector reading the items of
   * a group together (sharing one row, keyed by the group), when they change group:
   * - an item leaving its group gets the tracked instant of the group in its own row, so it resumes history queries from
   *   where the group left off instead of re-querying a full lookback window;
   * - a group gaining items which has not tracked any instant yet gets the oldest tracked instant of these items (from their
   *   own row, or the one of their former group), so that none of them misses data. A group which has one keeps it: its
   *   new items resume from it.
   * The cached *value* is intentionally NOT carried over: it belonged to the last query of the former row.
   *
   * No-op for `SOUTH_SINGLE_ITEMS` connectors, whose items always have their own row.
   */
  carryOverTrackedInstant(
    southConnector: Pick<SouthConnectorEntity<SouthSettings, SouthItemSettings>, 'id' | 'type'>,
    items: Array<SouthItemGroupChange>
  ): void {
    if (SOUTH_SINGLE_ITEMS.includes(southConnector.type)) return;

    // Many affected items can share the same group (e.g. deleting a group with hundreds of items) — cache each group's row
    // per call instead of re-reading it once per item.
    const groupCacheById = new Map<string, ReturnType<SouthCacheRepository['getGroupLastValue']>>();
    const getGroupCache = (groupId: string) => {
      if (!groupCacheById.has(groupId)) {
        groupCacheById.set(groupId, this.southCacheRepository.getGroupLastValue(southConnector.id, groupId));
      }
      return groupCacheById.get(groupId) ?? null;
    };
    const oldestInstantByGroupId = new Map<string, { trackedInstant: Instant; queryTime: Instant | null }>();
    for (const { before, afterGroupId } of items) {
      const beforeGroupId = before.group?.id ?? null;
      if (beforeGroupId === afterGroupId) continue;
      const source = beforeGroupId
        ? getGroupCache(beforeGroupId)
        : this.southCacheRepository.getItemLastValue(southConnector.id, before.id);
      if (!source?.trackedInstant) continue;

      if (!afterGroupId) {
        this.southCacheRepository.saveItemLastValue(southConnector.id, {
          itemId: before.id,
          groupId: null,
          queryTime: source.queryTime,
          value: null,
          trackedInstant: source.trackedInstant
        });
      } else if (!getGroupCache(afterGroupId)?.trackedInstant) {
        const oldest = oldestInstantByGroupId.get(afterGroupId);
        if (!oldest || source.trackedInstant < oldest.trackedInstant) {
          oldestInstantByGroupId.set(afterGroupId, { trackedInstant: source.trackedInstant, queryTime: source.queryTime });
        }
      }
    }
    for (const [groupId, oldest] of oldestInstantByGroupId) {
      this.southCacheRepository.saveGroupLastValue(southConnector.id, groupId, {
        queryTime: oldest.queryTime,
        value: getGroupCache(groupId)?.value ?? null,
        trackedInstant: oldest.trackedInstant
      });
    }
  }

  async enableItem(southId: string, itemId: string, updatedBy: string): Promise<void> {
    const southConnector = this.findById(southId)!;
    const southItem = this.findItemById(southId, itemId);
    this.southConnectorRepository.enableItem(southId, southItem.id, updatedBy);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouthItems(southConnector);
  }

  async disableItem(southId: string, itemId: string, updatedBy: string): Promise<void> {
    const southConnector = this.findById(southId)!;
    const southItem = this.findItemById(southId, itemId);
    this.southConnectorRepository.disableItem(southId, southItem.id, updatedBy);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouthItems(southConnector);
  }

  async enableItems(southId: string, itemIds: Array<string>, updatedBy: string): Promise<void> {
    const southConnector = this.findById(southId);
    for (const itemId of itemIds) {
      const southItem = this.findItemById(southId, itemId);
      this.southConnectorRepository.enableItem(southId, southItem.id, updatedBy);
    }
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouthItems(southConnector);
  }

  async deleteItem(southId: string, itemId: string, userId: string): Promise<void> {
    const southConnector = this.findById(southId)!;
    const southItem = this.findItemById(southId, itemId);
    this.southConnectorRepository.deleteItem(southConnector.id, southItem.id, userId);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouthItems(southConnector);
  }

  async disableItems(southId: string, itemIds: Array<string>, updatedBy: string): Promise<void> {
    const southConnector = this.findById(southId);

    for (const itemId of itemIds) {
      const southItem = this.findItemById(southId, itemId);
      this.southConnectorRepository.disableItem(southId, southItem.id, updatedBy);
    }
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouthItems(southConnector);
  }

  async deleteItems(southId: string, itemIds: Array<string>, userId: string): Promise<void> {
    const southConnector = this.findById(southId);
    for (const itemId of itemIds) {
      const southItem = this.findItemById(southId, itemId);
      this.southConnectorRepository.deleteItem(southConnector.id, southItem.id, userId);
    }
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouthItems(southConnector);
  }

  async deleteAllItems(southId: string, userId: string): Promise<void> {
    const southConnector = this.findById(southId)!;
    this.southConnectorRepository.deleteAllItemsBySouth(southId, userId);
    this.southCacheRepository.deleteItemsBySouth(southId);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouthItems(southConnector);
  }

  async checkImportItems(
    southType: string,
    fileContent: string,
    delimiter: string,
    existingItems: Array<{ name: string }>,
    groupNames: Array<string> | null = null
  ): Promise<{
    items: Array<SouthConnectorItemDTO>;
    errors: Array<{ item: Record<string, string>; error: string }>;
  }> {
    const manifest = this.getManifest(southType);
    const csvColumns = toItemCsvColumns(manifest);
    const csvData = parseCsvImport(fileContent, delimiter);
    const scanModes = this.scanModeRepository.findAll();
    // A group that does not exist is created by the import with the scan mode of one of its items (see `importItems`)
    const groupsGivenAScanMode = new Set(csvData.filter(data => data.group?.trim() && data.scanMode).map(data => data.group.trim()));

    const validItems: Array<SouthConnectorItemDTO> = [];
    const errors: Array<{ item: Record<string, string>; error: string }> = [];
    for (const data of csvData) {
      let scanMode = null;
      if (data.scanMode) {
        const foundScanMode = scanModes.find(scanMode => scanMode.name === data.scanMode);
        if (!foundScanMode) {
          errors.push({
            item: data,
            error: `Scan mode "${data.scanMode}" not found for item "${data.name}"`
          });
          continue;
        }
        scanMode = toScanModeDTO(foundScanMode, id => ({ id: id, friendlyName: '' }));
      } else if (!data.group) {
        errors.push({
          item: data,
          error: `Scan mode not specified for item "${data.name}"`
        });
        continue;
      } else if (groupNames && !groupNames.includes(data.group.trim()) && !groupsGivenAScanMode.has(data.group.trim())) {
        errors.push({
          item: data,
          error: `Group "${data.group.trim()}" does not exist: give a scan mode to one of its items to create it`
        });
        continue;
      }

      // The history and caching settings of an item of a group are the ones of the group, used to create it when it does not exist
      let item: SouthConnectorItemDTO;
      try {
        item = {
          id: '',
          name: data.name,
          description: data.description || null,
          enabled: stringToBoolean(data.enabled),
          scanMode,
          settings: {} as SouthItemSettings,
          group: data.group ? ({ id: '', standardSettings: { name: data.group } } as SouthItemGroupDTO) : null,
          ...toCsvItemOptionalSettings(data, csvColumns)
        } as SouthConnectorItemDTO;
        assertCachingStrategyValidForType(southType, item.cachingStrategy);
      } catch (error: unknown) {
        errors.push({ item: data, error: (error as Error).message });
        continue;
      }

      if (existingItems.find(existingItem => existingItem.name === item.name)) {
        errors.push({
          item: data,
          error: `Item name "${data.name}" already used`
        });
        continue;
      }

      let hasSettingsError = false;
      const settings: Record<string, string | number | object | boolean | undefined> = {};
      const itemSettingsManifest = manifest.items.rootAttribute.attributes.find(
        attribute => attribute.key === 'settings'
      )! as OIBusObjectAttribute;
      for (const [key, value] of Object.entries(data)) {
        if (key.startsWith('settings_')) {
          const settingsKey = key.replace('settings_', '');
          const manifestSettings = itemSettingsManifest.attributes.find(settings => settings.key === settingsKey);
          if (!manifestSettings) {
            hasSettingsError = true;
            errors.push({
              item: data,
              error: `Settings "${settingsKey}" not accepted in manifest`
            });
            break;
          }
          if ((manifestSettings.type === 'array' || manifestSettings.type === 'object') && value) {
            try {
              settings[settingsKey] = JSON.parse(value);
            } catch {
              hasSettingsError = true;
              errors.push({
                item: data,
                error: `Settings "${settingsKey}" of item "${data.name}" is not valid JSON: "${value}"`
              });
              break;
            }
          } else if (manifestSettings.type === 'boolean') {
            settings[settingsKey] = stringToBoolean(value);
          } else if (manifestSettings.type === 'number') {
            settings[settingsKey] = value ? Number(value) : undefined;
          } else {
            settings[settingsKey] = value || undefined;
          }
        }
      }
      if (hasSettingsError) continue;
      item.settings = settings as unknown as SouthItemSettings;

      try {
        await this.validator.validateSettings(itemSettingsManifest, item.settings);
        validItems.push(item);
      } catch (itemError: unknown) {
        errors.push({ item: data, error: (itemError as Error).message });
      }
    }
    return { items: validItems, errors };
  }

  async importItems(southId: string, items: Array<SouthConnectorItemCommandDTO>, user: string, deleteItemsNotPresent = false) {
    const southConnector = this.findById(southId);
    const manifest = this.getManifest(southConnector.type);
    const scanModes = this.scanModeRepository.findAll();
    const itemSettingsManifest = manifest.items.rootAttribute.attributes.find(
      attribute => attribute.key === 'settings'
    )! as OIBusObjectAttribute;

    // Normalize group names once so every subsequent comparison/lookup below uses the same trimmed value
    const normalizedItems = items.map(itemCommand =>
      itemCommand.groupName ? { ...itemCommand, groupName: itemCommand.groupName.trim() } : itemCommand
    );

    // Everything is checked before a group is created, so that an invalid file creates nothing
    for (const itemCommand of normalizedItems) {
      await this.validator.validateSettings(itemSettingsManifest, itemCommand.settings);
      assertCachingStrategyValidForType(southConnector.type, itemCommand.cachingStrategy ?? null);
      if (itemCommand.scanModeId || itemCommand.scanModeName) {
        checkScanMode(scanModes, itemCommand.scanModeId, itemCommand.scanModeName);
      } else if (itemCommand.enabled && !itemCommand.groupId && !itemCommand.groupName) {
        throw new OIBusValidationError(`Item "${itemCommand.name}" must have a scan mode or belong to a group`);
      }
    }

    // A group that does not exist yet is created with the scan mode and settings of its first item having a scan mode
    const groups = this.southItemGroupRepository.findBySouthId(southId);
    const groupsToCreate: Array<SouthItemGroupCommand> = [];
    for (const groupName of new Set(normalizedItems.map(itemCommand => itemCommand.groupName).filter(name => !!name) as Array<string>)) {
      if (groups.some(group => group.name === groupName)) continue;
      const itemWithGroup = normalizedItems.find(item => item.groupName === groupName && (item.scanModeId || item.scanModeName));
      if (!itemWithGroup) {
        throw new OIBusValidationError(`Group "${groupName}" does not exist: give a scan mode to one of its items to create it`);
      }
      groupsToCreate.push({
        name: groupName,
        southId: southConnector.id,
        scanMode: checkScanMode(scanModes, itemWithGroup.scanModeId, itemWithGroup.scanModeName),
        startTimeOffset: itemWithGroup.startTimeOffset,
        endTimeOffset: itemWithGroup.endTimeOffset,
        maxReadInterval: itemWithGroup.maxReadInterval,
        readDelay: itemWithGroup.readDelay,
        recoveryStrategy: itemWithGroup.recoveryStrategy,
        emptyIntervalStrategy: itemWithGroup.emptyIntervalStrategy,
        cachingStrategy: itemWithGroup.cachingStrategy,
        thresholdType: itemWithGroup.thresholdType ?? null,
        threshold: itemWithGroup.threshold ?? null,
        rangeLow: itemWithGroup.rangeLow ?? null,
        rangeHigh: itemWithGroup.rangeHigh ?? null,
        maxCachingInterval: itemWithGroup.maxCachingInterval ?? null
      });
    }
    for (const groupCommand of groupsToCreate) {
      groups.push(this.southItemGroupRepository.create(groupCommand, user));
    }

    const groupIdsByName = new Map(groups.map(group => [group.name, group.id]));
    const itemsToAdd: Array<SouthConnectorItemEntity<SouthItemSettings>> = [];
    for (const normalizedItem of normalizedItems) {
      const itemCommand = normalizedItem.groupName
        ? { ...normalizedItem, groupId: groupIdsByName.get(normalizedItem.groupName)!, groupName: null }
        : normalizedItem;
      const southItemEntity = {} as SouthConnectorItemEntity<SouthItemSettings>;
      copySouthItemCommandToSouthItemEntity(southItemEntity, itemCommand, null, southConnector.type, scanModes, groups, false);
      // The file gives an item of a group the caching settings of the group: the item only overrides the ones it differs in
      if (southItemEntity.group) {
        for (const key of ['threshold', 'rangeLow', 'rangeHigh'] as const) {
          if (southItemEntity[key] === southItemEntity.group[key]) southItemEntity[key] = null;
        }
      }
      southItemEntity.createdBy = user;
      southItemEntity.updatedBy = user;
      itemsToAdd.push(southItemEntity);
    }

    this.southConnectorRepository.saveAllItems(southConnector.id, itemsToAdd, deleteItemsNotPresent, user);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouthItems(southConnector);
  }

  getGroups(southId: string): Array<SouthItemGroupEntity> {
    this.findById(southId); // Verify south connector exists
    return this.southItemGroupRepository.findBySouthId(southId);
  }

  getGroup(southId: string, groupId: string): SouthItemGroupEntity {
    this.findById(southId); // Verify south connector exists
    const group = this.southItemGroupRepository.findById(groupId);
    if (!group) {
      throw new NotFoundError(`South item group "${groupId}" not found`);
    }
    if (group.southId !== southId) {
      throw new NotFoundError(`South item group "${groupId}" does not belong to south connector "${southId}"`);
    }
    return group;
  }

  createGroup(southId: string, command: SouthItemGroupCommandDTO, user: string): SouthItemGroupEntity {
    this.findById(southId); // Verify south connector exists
    const scanModes = this.scanModeRepository.findAll();
    const scanMode = checkScanMode(scanModes, command.standardSettings.scanModeId, null);

    // Check for duplicate name
    const existingGroups = this.southItemGroupRepository.findBySouthId(southId);
    if (existingGroups.some(g => g.name === command.standardSettings.name)) {
      throw new OIBusValidationError(`A group with name "${command.standardSettings.name}" already exists for this south connector`);
    }

    const southConnector = this.findById(southId);

    assertCachingStrategyValidForType(southConnector.type, command.historySettings.cachingStrategy ?? null);

    const groupEntity: SouthItemGroupCommand = {
      name: command.standardSettings.name,
      southId: southConnector.id,
      scanMode,
      startTimeOffset: command.historySettings.startTimeOffset,
      endTimeOffset: command.historySettings.endTimeOffset,
      maxReadInterval: command.historySettings.maxReadInterval,
      readDelay: command.historySettings.readDelay,
      recoveryStrategy: command.historySettings.recoveryStrategy ?? null,
      emptyIntervalStrategy: command.historySettings.emptyIntervalStrategy ?? null,
      cachingStrategy: command.historySettings.cachingStrategy ?? null,
      ...toGroupCachingSettings(command.historySettings)
    };
    return this.southItemGroupRepository.create(groupEntity, user);
  }

  async updateGroup(southId: string, groupId: string, user: string, command: SouthItemGroupCommandDTO): Promise<SouthItemGroupEntity> {
    const southConnector = this.findById(southId);
    const existingGroup = this.southItemGroupRepository.findById(groupId);
    if (!existingGroup) {
      throw new NotFoundError(`South item group "${groupId}" not found`);
    }
    if (existingGroup.southId !== southId) {
      throw new NotFoundError(`South item group "${groupId}" does not belong to south connector "${southId}"`);
    }

    const scanModes = this.scanModeRepository.findAll();
    const scanMode = checkScanMode(scanModes, command.standardSettings.scanModeId, null);

    // Check for duplicate name (excluding current group)
    const existingGroups = this.southItemGroupRepository.findBySouthId(southId);
    if (existingGroups.some(g => g.name === command.standardSettings.name && g.id !== groupId)) {
      throw new OIBusValidationError(`A group with name "${command.standardSettings.name}" already exists for this south connector`);
    }

    const startTimeOffset = command.historySettings.startTimeOffset != null ? command.historySettings.startTimeOffset : null;
    const endTimeOffset = command.historySettings.endTimeOffset != null ? command.historySettings.endTimeOffset : null;
    const maxReadInterval = command.historySettings.maxReadInterval != null ? command.historySettings.maxReadInterval : null;
    const readDelay = command.historySettings.readDelay != null ? command.historySettings.readDelay : 0;
    const recoveryStrategy = command.historySettings.recoveryStrategy ?? null;
    const emptyIntervalStrategy = command.historySettings.emptyIntervalStrategy ?? null;
    const cachingStrategy = command.historySettings.cachingStrategy ?? null;
    assertCachingStrategyValidForType(southConnector.type, cachingStrategy);
    const groupEntity: Omit<SouthItemGroupCommand, 'southId'> = {
      name: command.standardSettings.name,
      scanMode,
      startTimeOffset,
      endTimeOffset,
      maxReadInterval,
      readDelay,
      recoveryStrategy,
      emptyIntervalStrategy,
      cachingStrategy,
      ...toGroupCachingSettings(command.historySettings)
    };
    this.southItemGroupRepository.update(groupId, groupEntity, user);
    const updated = this.southItemGroupRepository.findById(groupId);
    if (!updated) {
      throw new NotFoundError(`Failed to update south item group "${groupId}"`);
    }
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouthItems(southConnector);
    return updated;
  }

  async deleteGroup(southId: string, groupId: string, userId: string): Promise<void> {
    const southConnector = this.findById(southId);
    const group = this.southItemGroupRepository.findById(groupId);
    if (!group) {
      throw new NotFoundError(`South item group "${groupId}" not found`);
    }
    if (group.southId !== southId) {
      throw new NotFoundError(`South item group "${groupId}" does not belong to south connector "${southId}"`);
    }
    const manifest = this.getManifest(southConnector.type);
    // Fetched before deleteGroupAndUpdateItems() clears item.group, so we still know which items were in this group when
    // seeding their per-item cache below.
    const affectedItems = this.southConnectorRepository.findAllItemsForSouth(southId).filter(item => item.group?.id === groupId);
    this.southConnectorRepository.deleteGroupAndUpdateItems(southId, group, manifest.modes.history, userId);
    this.carryOverTrackedInstant(
      southConnector,
      affectedItems.map(item => ({ before: item, afterGroupId: null }))
    );
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouthItems(southConnector);
  }

  async moveItemsToGroup(southId: string, itemIds: Array<string>, groupId: string | null, userId: string): Promise<void> {
    const southConnector = this.findById(southId);

    let group: SouthItemGroupEntity | null = null;
    if (groupId !== null) {
      group = this.southItemGroupRepository.findById(groupId);
      if (!group) {
        throw new NotFoundError(`South item group "${groupId}" not found`);
      }
      if (group.southId !== southId) {
        throw new NotFoundError(`South item group "${groupId}" does not belong to south connector "${southId}"`);
      }
    }

    // Verify all items belong to this south connector, keeping their pre-move group for the cache carry-over below.
    const items: Array<SouthConnectorItemEntity<SouthItemSettings>> = [];
    for (const itemId of itemIds) {
      const item = this.southConnectorRepository.findItemById(southId, itemId);
      if (!item) {
        throw new NotFoundError(`South item "${itemId}" not found`);
      }
      items.push(item);
    }

    const manifest = this.getManifest(southConnector.type);
    const { items: _items, southId: _southId, ...groupLight } = group ?? ({} as SouthItemGroupEntity);
    this.southConnectorRepository.moveItemsToGroup(southId, itemIds, group ? groupLight : null, manifest.modes.history, userId);
    this.carryOverTrackedInstant(
      southConnector,
      items.map(item => ({ before: item, afterGroupId: groupId }))
    );
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadSouthItems(southConnector);
  }

  retrieveSecretsFromSouth(
    retrieveSecretsFromSouth: string | null,
    manifest: SouthConnectorManifest
  ): SouthConnectorEntity<SouthSettings, SouthItemSettings> | null {
    if (!retrieveSecretsFromSouth) {
      return null;
    }
    const source = this.findById(retrieveSecretsFromSouth);
    if (source.type !== manifest.id) {
      throw new OIBusValidationError(
        `South connector "${retrieveSecretsFromSouth}" (type "${source.type}") must be of the type "${manifest.id}"`
      );
    }
    return source;
  }
}

const copySouthConnectorCommandToSouthEntity = (
  southEntity: SouthConnectorEntity<SouthSettings, SouthItemSettings>,
  command: SouthConnectorCommandDTO,
  currentSettings: SouthConnectorEntity<SouthSettings, SouthItemSettings> | null,
  scanModes: Array<ScanMode>,
  groups: Array<SouthItemGroupEntity>,
  retrieveSecretsFromSouth: boolean
): void => {
  const manifest = southManifestList.find(element => element.id === command.type)!;
  southEntity.name = command.name;
  southEntity.type = command.type;
  southEntity.description = command.description;
  southEntity.enabled = command.enabled;
  southEntity.settings = encryptionService.encryptConnectorSecrets(command.settings, currentSettings?.settings || null, manifest.settings);
  const currentItems = new Map((currentSettings?.items ?? []).map(item => [item.id, item]));
  southEntity.items = command.items.map(itemCommand => {
    const itemEntity = {} as SouthConnectorItemEntity<SouthItemSettings>;
    copySouthItemCommandToSouthItemEntity(
      itemEntity,
      itemCommand,
      (itemCommand.id && currentItems.get(itemCommand.id)) || null,
      southEntity.type,
      scanModes,
      groups,
      retrieveSecretsFromSouth
    );
    return itemEntity;
  });
  southEntity.groups = command.groups.map(group => {
    const groupEntity = {} as SouthItemGroupEntityLight;
    copyGroupCommandToGroupEntity(groupEntity, group, scanModes);
    return groupEntity;
  });
};

/**
 * MQTT's payload is arbitrary JSON, not a guaranteed scalar, so the 'threshold'
 * caching strategy is never valid on an MQTT south connector's items or groups (only
 * 'allValues'/'onChange' are). The frontend already hides/rejects this combination in both the
 * item and group edit modals; this is the defense-in-depth backend guard for any other path that
 * can set it (API calls, OIAnalytics-pushed config, imports, …).
 */
const assertCachingStrategyValidForType = (southType: string, cachingStrategy: SouthCachingStrategy | null): void => {
  if (southType === 'mqtt' && cachingStrategy === 'threshold') {
    throw new OIBusValidationError(`Caching strategy "threshold" is not supported by MQTT south items or groups`);
  }
};

/**
 * The history and caching settings of an item read from a row of its CSV file, those of the columns of its connector (see
 * `toItemCsvColumns`), the others being null. An empty cell is null.
 */
const toCsvItemOptionalSettings = (
  data: Record<string, string>,
  csvColumns: { history: boolean; caching: boolean }
): Pick<SouthConnectorItemDTO, (typeof ITEM_HISTORY_CSV_COLUMNS)[number] | keyof SouthCachingSettings> => {
  const text = (column: string): string | null => (data[column] ? data[column].trim() || null : null);
  const number = (column: string): number | null => {
    const value = text(column);
    if (value === null) return null;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
      throw new OIBusValidationError(`Column "${column}" of item "${data.name}" is not a number: "${value}"`);
    }
    return parsed;
  };
  const oneOf = <T extends string>(column: string, values: ReadonlyArray<T>): T | null => {
    const value = text(column);
    if (value === null) return null;
    if (!values.includes(value as T)) {
      throw new OIBusValidationError(`Column "${column}" of item "${data.name}" must be one of ${values.join(', ')}: "${value}"`);
    }
    return value as T;
  };
  const history = csvColumns.history;
  const caching = csvColumns.caching ? parseCachingCsvCell(data[ITEM_CACHING_CSV_COLUMN]) : null;
  if (caching && 'error' in caching) {
    throw new OIBusValidationError(`Column "${ITEM_CACHING_CSV_COLUMN}" of item "${data.name}" ${cachingCsvErrorMessage(caching.error)}`);
  }
  return {
    maxReadInterval: history ? number('maxReadInterval') : null,
    readDelay: history ? number('readDelay') : null,
    startTimeOffset: history ? number('startTimeOffset') : null,
    endTimeOffset: history ? number('endTimeOffset') : null,
    recoveryStrategy: history ? oneOf<SouthHistoryRecoveryStrategy>('recoveryStrategy', ['oldest', 'newest']) : null,
    emptyIntervalStrategy: history ? oneOf<SouthHistoryEmptyIntervalStrategy>('emptyIntervalStrategy', ['keep', 'advance']) : null,
    ...(caching?.settings ?? {
      cachingStrategy: null,
      thresholdType: null,
      threshold: null,
      rangeLow: null,
      rangeHigh: null,
      maxCachingInterval: null
    })
  };
};

/** Why a `caching` cell could not be read, in English */
const cachingCsvErrorMessage = (error: CachingCsvError): string => {
  switch (error.reason) {
    case 'not-an-object':
      return `is not a JSON object: "${error.value}"`;
    case 'unknown-key':
      return `has an unknown key "${error.key}"`;
    case 'invalid-value':
      return `has a "${error.key}" which must be one of ${error.values.join(', ')}: "${error.value}"`;
    case 'not-a-number':
      return `has a "${error.key}" which is not a number: ${error.value}`;
  }
};

/** The caching settings of a group but its caching strategy, from its command */
const toGroupCachingSettings = (
  historySettings: SouthItemGroupCommandDTO['historySettings']
): Pick<SouthItemGroupCommand, 'thresholdType' | 'threshold' | 'rangeLow' | 'rangeHigh' | 'maxCachingInterval'> => ({
  thresholdType: historySettings.thresholdType ?? null,
  threshold: historySettings.threshold ?? null,
  rangeLow: historySettings.rangeLow ?? null,
  rangeHigh: historySettings.rangeHigh ?? null,
  maxCachingInterval: historySettings.maxCachingInterval ?? null
});

const copyGroupCommandToGroupEntity = (
  groupEntity: SouthItemGroupEntityLight,
  command: SouthItemGroupCommandDTO,
  scanModes: Array<ScanMode>
) => {
  groupEntity.id = command.id!;
  groupEntity.name = command.standardSettings.name;
  groupEntity.startTimeOffset = command.historySettings.startTimeOffset;
  groupEntity.endTimeOffset = command.historySettings.endTimeOffset;
  groupEntity.maxReadInterval = command.historySettings.maxReadInterval;
  groupEntity.readDelay = command.historySettings.readDelay;
  groupEntity.recoveryStrategy = command.historySettings.recoveryStrategy ?? null;
  groupEntity.emptyIntervalStrategy = command.historySettings.emptyIntervalStrategy ?? null;
  groupEntity.cachingStrategy = command.historySettings.cachingStrategy ?? null;
  Object.assign(groupEntity, toGroupCachingSettings(command.historySettings));
  groupEntity.scanMode = checkScanMode(scanModes, command.standardSettings.scanModeId, null)!;
};

export const copySouthItemCommandToSouthItemEntity = (
  southItemEntity: SouthConnectorItemEntity<SouthItemSettings>,
  command: SouthConnectorItemCommandDTO,
  currentSettings: SouthConnectorItemEntity<SouthItemSettings> | null,
  southType: string,
  scanModes: Array<ScanMode>,
  groups: Array<SouthItemGroupEntity>,
  retrieveSecretsFromSouth = false
): void => {
  assertCachingStrategyValidForType(southType, command.cachingStrategy ?? null);
  const manifest = southManifestList.find(element => element.id === southType)!;
  const itemSettingsManifest = manifest.items.rootAttribute.attributes.find(
    attribute => attribute.key === 'settings'
  )! as OIBusObjectAttribute;
  southItemEntity.id = retrieveSecretsFromSouth ? '' : command.id || ''; // reset id if it is a copy from another connector
  southItemEntity.name = command.name;
  southItemEntity.description = command.description ?? null;
  southItemEntity.enabled = command.enabled;
  southItemEntity.settings = encryptionService.encryptConnectorSecrets(
    command.settings,
    currentSettings?.settings || null,
    itemSettingsManifest
  );
  southItemEntity.maxReadInterval = command.maxReadInterval != null ? command.maxReadInterval : null;
  southItemEntity.readDelay = command.readDelay != null ? command.readDelay : null;
  southItemEntity.startTimeOffset = command.startTimeOffset != null ? command.startTimeOffset : null;
  southItemEntity.endTimeOffset = command.endTimeOffset != null ? command.endTimeOffset : null;
  southItemEntity.recoveryStrategy = command.recoveryStrategy ?? null;
  southItemEntity.emptyIntervalStrategy = command.emptyIntervalStrategy ?? null;
  southItemEntity.cachingStrategy = command.cachingStrategy ?? null;
  southItemEntity.thresholdType = command.thresholdType ?? null;
  southItemEntity.threshold = command.threshold ?? null;
  southItemEntity.rangeLow = command.rangeLow ?? null;
  southItemEntity.rangeHigh = command.rangeHigh ?? null;
  southItemEntity.maxCachingInterval = command.maxCachingInterval ?? null;
  southItemEntity.scanMode =
    command.scanModeId || command.scanModeName ? checkScanMode(scanModes, command.scanModeId, command.scanModeName) : null;
  southItemEntity.group = command.groupId || command.groupName ? checkGroups(groups, command.groupId, command.groupName) : null;
  // An enabled item with neither its own scan mode nor a group has nothing to schedule it: it would
  // otherwise sail through here as valid and only be skipped later, when the engine (re)builds the
  // connector's scan-mode groups (south-connector.ts's rebuildItemGroupsByScanMode). Reject it here
  // instead, before any of it reaches the database — a disabled item is exempt since
  // rebuildItemGroupsByScanMode skips it outright. The settings an item of a group has of its own (history
  // settings, caching strategy) are not kept: the repository saves them empty, the group's apply.
  if (southItemEntity.enabled && !southItemEntity.scanMode && !southItemEntity.group) {
    throw new OIBusValidationError(`Item "${southItemEntity.name}" must have a scan mode or belong to a group`);
  }
};

export const toSouthConnectorLightDTO = (entity: SouthConnectorEntityLight, getUserInfo: GetUserInfo): SouthConnectorLightDTO => {
  return {
    id: entity.id,
    name: entity.name,
    type: entity.type,
    description: entity.description,
    enabled: entity.enabled,
    createdBy: getUserInfo(entity.createdBy),
    updatedBy: getUserInfo(entity.updatedBy),
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt
  };
};

export const toSouthConnectorListDTO = (entity: SouthConnectorListEntity, getUserInfo: GetUserInfo): SouthConnectorListDTO => {
  return {
    ...toSouthConnectorLightDTO(entity, getUserInfo),
    itemCount: entity.itemCount,
    enabledItemCount: entity.enabledItemCount
  };
};

export const toSouthConnectorDTO = (
  southEntity: SouthConnectorEntity<SouthSettings, SouthItemSettings>,
  getUserInfo: GetUserInfo,
  // the entries of the certificate store, the one the settings select being the identity of the server trusted
  findTrustedEntry: (entryId: string) => TrustedStoreEntry | null
): SouthConnectorTypedDTO<OIBusSouthType, SouthSettings, SouthItemSettings> => {
  const manifest = southManifestList.find(element => element.id === southEntity.type)!;
  const items = southEntity.items.map(item => toSouthConnectorItemDTO(item, southEntity.type, getUserInfo));
  return {
    id: southEntity.id,
    name: southEntity.name,
    type: southEntity.type,
    description: southEntity.description,
    enabled: southEntity.enabled,
    settings: encryptionService.filterSecrets(southEntity.settings, manifest.settings),
    serverTrust: toServerTrustDTO(toStoreServerTrust(getStoreTrustSettings(manifest, southEntity.settings), findTrustedEntry), getUserInfo),
    items,
    groups: southEntity.groups.map(group => ({
      id: group.id,
      createdBy: getUserInfo(group.createdBy),
      updatedBy: getUserInfo(group.updatedBy),
      createdAt: group.createdAt,
      updatedAt: group.updatedAt,
      standardSettings: {
        name: group.name,
        scanMode: toScanModeDTO(group.scanMode, getUserInfo)
      },
      historySettings: {
        startTimeOffset: group.startTimeOffset,
        endTimeOffset: group.endTimeOffset,
        maxReadInterval: group.maxReadInterval,
        readDelay: group.readDelay,
        recoveryStrategy: group.recoveryStrategy,
        emptyIntervalStrategy: group.emptyIntervalStrategy,
        cachingStrategy: group.cachingStrategy,
        thresholdType: group.thresholdType,
        threshold: group.threshold,
        rangeLow: group.rangeLow,
        rangeHigh: group.rangeHigh,
        maxCachingInterval: group.maxCachingInterval
      }
    })),
    createdBy: getUserInfo(southEntity.createdBy),
    updatedBy: getUserInfo(southEntity.updatedBy),
    createdAt: southEntity.createdAt,
    updatedAt: southEntity.updatedAt
  };
};

export { toSouthConnectorItemDTO, toSouthItemGroupDTO, toSouthItemLightDTO } from './south-connector-dto.utils';
