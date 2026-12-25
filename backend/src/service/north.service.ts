import type {
  NorthConnectorCommandDTO,
  NorthConnectorLightDTO,
  NorthConnectorTypedDTO
} from '../../shared/model/api/north-connector.model';
import type { NorthConnectorManifest, OIBusNorthType } from '../../shared/model/connector/north-manifest.model';
import { DEFAULT_NORTH_CACHE_QUEUE_LIMITS, NORTH_CACHE_QUEUE_LIMITS_BOUNDS } from '../../shared/model/domain/engine.model';

import { encryptionService } from './encryption.service';
import { northManifestList } from './north-manifests';
export { northManifestList } from './north-manifests';
import type { SouthItemGroupLightDTO } from '../../shared/model/api/south-connector.model';
import type { TransformerSourceCommandDTO, TransformerSourceDTO } from '../../shared/model/api/transformer.model';
import type { OIBusRecordListContent } from '../../shared/model/common/content.model';
import type { GetUserInfo } from '../../shared/model/common/types';
import type { NorthSettings } from '../../shared/model/connector/north-settings.model';
import type { NorthConnectorMetrics, OIBusConnectionTestResult } from '../../shared/model/domain/engine.model';
import type {
  PresentedServerIdentity,
  ServerIdentity,
  ServerTrust,
  ServerTrustState
} from '../../shared/model/domain/server-identity.model';

import type DataStreamEngine from '../engine/data-stream-engine';
import type { CacheMetadataSource } from '../model/engine.model';
import type { NorthConnectorEntity, NorthConnectorEntityLight } from '../model/north-connector.model';
import type { ScanMode } from '../model/scan-mode.model';
import type { SouthConnectorItemEntityLight, SouthItemGroupEntity, SouthItemGroupEntityLight } from '../model/south-connector.model';
import type { NorthTransformerWithOptions, TransformerSource } from '../model/transformer.model';
import { NotFoundError, OIBusValidationError } from '../model/types';
import type NorthConnector from '../north/north-connector';
import { buildNorth, createNorthOrchestrator } from '../north/north-connector-factory';
import type NorthConnectorRepository from '../repository/config/north-connector.repository';
import type OIAnalyticsRegistrationRepository from '../repository/config/oianalytics-registration.repository';
import type ScanModeRepository from '../repository/config/scan-mode.repository';
import type SouthConnectorRepository from '../repository/config/south-connector.repository';
import type SouthItemGroupRepository from '../repository/config/south-item-group.repository';
import type LogRepository from '../repository/logs/log.repository';
import type NorthConnectorMetricsRepository from '../repository/metrics/north-connector-metrics.repository';
import type JoiValidator from '../web-server/controllers/validators/joi.validator';
import type CertificateService from './certificate.service';
import type OIAnalyticsMessageService from './oia/oianalytics-message.service';
import { toScanModeDTO } from './scan-mode.service';
import {
  getStoreTrustSettings,
  resolveFormServerIdentity,
  retrievePresentedServerIdentity,
  retrieveServerIdentityToTrust,
  testConnectionWithServerIdentity,
  toServerTrustDTO,
  toStoreServerTrust,
  toTrustedEntrySettings,
  trustFormIdentityInStore
} from './server-trust.utils';
import { toSouthConnectorLightDTO, toSouthItemLightDTO } from './south.service';
import type TransformerService from './transformer.service';
import { toTransformerDTO } from './transformer.service';
import { encryptTransformerOptions, filterTransformerOptions, findSavedTransformer } from './transformer-options.utils';
import { checkScanMode } from './utils';
import type { TrustedStoreEntry } from './utils-server-identity';

export default class NorthService {
  protected readonly validator: JoiValidator;
  private northConnectorRepository: NorthConnectorRepository;
  private southConnectorRepository: SouthConnectorRepository;
  private southItemGroupRepository: SouthItemGroupRepository;
  private northMetricsRepository: NorthConnectorMetricsRepository;
  private scanModeRepository: ScanModeRepository;
  private logRepository: LogRepository;
  private readonly certificateService: CertificateService;
  private readonly oIAnalyticsRegistrationRepository: OIAnalyticsRegistrationRepository;
  private oIAnalyticsMessageService: OIAnalyticsMessageService;
  private readonly transformerService: TransformerService;
  private readonly engine: DataStreamEngine;

  constructor(
    validator: JoiValidator,
    northConnectorRepository: NorthConnectorRepository,
    southConnectorRepository: SouthConnectorRepository,
    southItemGroupRepository: SouthItemGroupRepository,
    northMetricsRepository: NorthConnectorMetricsRepository,
    scanModeRepository: ScanModeRepository,
    logRepository: LogRepository,
    certificateService: CertificateService,
    oIAnalyticsRegistrationRepository: OIAnalyticsRegistrationRepository,
    oIAnalyticsMessageService: OIAnalyticsMessageService,
    transformerService: TransformerService,
    engine: DataStreamEngine
  ) {
    this.validator = validator;
    this.northConnectorRepository = northConnectorRepository;
    this.southConnectorRepository = southConnectorRepository;
    this.southItemGroupRepository = southItemGroupRepository;
    this.northMetricsRepository = northMetricsRepository;
    this.scanModeRepository = scanModeRepository;
    this.logRepository = logRepository;
    this.certificateService = certificateService;
    this.oIAnalyticsRegistrationRepository = oIAnalyticsRegistrationRepository;
    this.oIAnalyticsMessageService = oIAnalyticsMessageService;
    this.transformerService = transformerService;
    this.engine = engine;
  }

  listManifest(): Array<NorthConnectorManifest> {
    return northManifestList;
  }

  getManifest(type: string): NorthConnectorManifest {
    const manifest = northManifestList.find(element => element.id === type);
    if (!manifest) {
      throw new NotFoundError(`North manifest "${type}" not found`);
    }
    return manifest;
  }

  list(): Array<NorthConnectorEntityLight> {
    return this.northConnectorRepository.findAllNorth();
  }

  /** The settings of a North connector, without loading its transformers: null when there is no such connector */
  findSettings(northId: string): NorthSettings | null {
    return this.northConnectorRepository.findNorthSettings(northId);
  }

  findById(northId: string): NorthConnectorEntity<NorthSettings> {
    const north = this.northConnectorRepository.findNorthById(northId);
    if (!north) {
      throw new NotFoundError(`North "${northId}" not found`);
    }
    return north;
  }

  async create(
    command: NorthConnectorCommandDTO,
    retrieveSecretsFromNorth: string | null,
    createdBy: string
  ): Promise<NorthConnectorEntity<NorthSettings>> {
    const manifest = this.getManifest(command.type);
    await this.validator.validateSettings(manifest.settings, command.settings);

    // Check for unique name
    const existingNorths = this.northConnectorRepository.findAllNorth();
    if (existingNorths.some(north => north.name === command.name)) {
      throw new OIBusValidationError(`North connector name "${command.name}" already exists`);
    }

    const northEntity = {} as NorthConnectorEntity<NorthSettings>;
    const sourceNorth = this.retrieveSecretsFromNorth(retrieveSecretsFromNorth, manifest);
    copyNorthConnectorCommandToNorthEntity(northEntity, command, sourceNorth, this.scanModeRepository.findAll());
    assertCacheQueueLimits(northEntity);
    northEntity.createdBy = createdBy;
    northEntity.updatedBy = createdBy;
    const transformers = this.transformerService.findAll();
    northEntity.transformers = command.transformers.map(transformerWithOptions => {
      const foundTransformer = transformers.find(transformer => transformer.id === transformerWithOptions.transformerId);
      if (!foundTransformer) {
        throw new NotFoundError(`Could not find OIBus transformer "${transformerWithOptions.transformerId}"`);
      }
      return {
        id: '',
        transformer: foundTransformer,
        options: encryptTransformerOptions(
          foundTransformer,
          transformerWithOptions.options,
          findSavedTransformer(sourceNorth?.transformers, transformerWithOptions.id) ??
            this.transformerService.findSecretsSource(foundTransformer, transformerWithOptions.retrieveSecretsFromTransformer)
        ),
        source: this.transformerSourceFromCommand(transformerWithOptions.source)
      };
    });
    await this.certificateService.saveTrustingServerCertificates(createdBy, trustIdentity => {
      this.trustFormIdentity(northEntity, command, trustIdentity);
      this.certificateService.checkSettingsCertificates(manifest.settings, northEntity.settings, `North connector "${northEntity.name}"`);
      this.northConnectorRepository.saveNorth(northEntity, true);
    });
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();

    await this.engine.createNorth(northEntity.id);
    if (northEntity.enabled) {
      await this.engine.startNorth(northEntity.id);
    }
    return northEntity;
  }

  async update(northId: string, command: NorthConnectorCommandDTO, updatedBy: string) {
    const previousSettings = this.findById(northId);
    const manifest = this.getManifest(command.type);
    await this.validator.validateSettings(manifest.settings, command.settings);

    // Check for unique name (excluding current entity)
    if (command.name !== previousSettings.name) {
      const existingNorths = this.northConnectorRepository.findAllNorth();
      if (existingNorths.some(north => north.id !== northId && north.name === command.name)) {
        throw new OIBusValidationError(`North connector name "${command.name}" already exists`);
      }
    }

    const northEntity = { id: previousSettings.id } as NorthConnectorEntity<NorthSettings>;
    copyNorthConnectorCommandToNorthEntity(northEntity, command, previousSettings, this.scanModeRepository.findAll());
    assertCacheQueueLimits(northEntity);
    northEntity.createdBy = previousSettings.createdBy;
    northEntity.updatedBy = updatedBy;
    const transformers = this.transformerService.findAll();
    northEntity.transformers = command.transformers.map(transformerWithOptions => {
      const foundTransformer = transformers.find(transformer => transformer.id === transformerWithOptions.transformerId);
      if (!foundTransformer) {
        throw new NotFoundError(`Could not find OIBus transformer "${transformerWithOptions.transformerId}"`);
      }
      return {
        id: transformerWithOptions.id,
        transformer: foundTransformer,
        options: encryptTransformerOptions(
          foundTransformer,
          transformerWithOptions.options,
          findSavedTransformer(previousSettings.transformers, transformerWithOptions.id) ??
            this.transformerService.findSecretsSource(foundTransformer, transformerWithOptions.retrieveSecretsFromTransformer)
        ),
        source: this.transformerSourceFromCommand(transformerWithOptions.source)
      };
    });

    await this.certificateService.saveTrustingServerCertificates(updatedBy, trustIdentity => {
      this.trustFormIdentity(northEntity, command, trustIdentity);
      this.certificateService.checkSettingsCertificates(manifest.settings, northEntity.settings, `North connector "${northEntity.name}"`);
      this.northConnectorRepository.saveNorth(northEntity, false);
    });
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadNorth(northEntity);
  }

  async delete(northId: string, userId: string) {
    const northConnector = this.findById(northId);
    await this.engine.deleteNorth(northConnector);
    this.northConnectorRepository.deleteNorth(northId, userId);
    await this.logRepository.deleteLogsByScopeId('north', northConnector.id);
    this.northMetricsRepository.removeMetrics(northConnector.id);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();

    this.engine.logger.info(`Deleted North connector "${northConnector.name}" (${northConnector.id})`);
  }

  async start(northId: string, updatedBy: string) {
    const northConnector = this.findById(northId);
    this.northConnectorRepository.startNorth(northId, updatedBy);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.startNorth(northConnector.id);
  }

  async stop(northId: string, updatedBy: string) {
    const northConnector = this.findById(northId);
    this.northConnectorRepository.stopNorth(northId, updatedBy);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.stopNorth(northConnector.id);
  }

  getNorthMetric(northId: string): NorthConnectorMetrics {
    return this.engine.getNorthMetrics(northId);
  }

  /**
   * The trust of the connector in the identity of its server (the entry of the certificate store its settings select), with
   * the identity the connector refused at its last connection (pending, until a user trusts it).
   */
  getServerTrustState(northId: string): ServerTrustState {
    const northConnector = this.findById(northId);
    let pending = null;
    try {
      pending = this.engine.getNorth(northId).north.getPendingServerIdentity();
    } catch {
      // Not in the engine
    }
    return { ...this.getServerTrust(northConnector.type, northConnector.settings), pending };
  }

  /** The trust of a connector of this type in the identity of its server: the entry of the store these settings select */
  getServerTrust(northType: OIBusNorthType, settings: NorthSettings): ServerTrust {
    return toStoreServerTrust(getStoreTrustSettings(this.getManifest(northType), settings), id => this.certificateService.findEntry(id));
  }

  /** The identity trusted in the form of the connector, added to the store and selected in its settings (see `trustFormIdentityInStore`) */
  private trustFormIdentity(
    northEntity: NorthConnectorEntity<NorthSettings>,
    command: NorthConnectorCommandDTO,
    trustIdentity: (identity: ServerIdentity, name: string) => { id: string }
  ): void {
    trustFormIdentityInStore(
      getStoreTrustSettings(this.getManifest(northEntity.type), northEntity.settings),
      command.serverTrust,
      identity => trustIdentity(identity, `${northEntity.name} server`)
    );
  }

  /**
   * The identity the server of the saved connector presents now, and how it compares with the identity trusted, without
   * connecting further (no credential is sent). `null` when the connector does not check it.
   */
  async retrieveSavedServerIdentity(northId: string): Promise<PresentedServerIdentity | null> {
    const northConnector = this.findById(northId);
    const north = this.buildThrowawayNorth({ ...northConnector, enabled: false, transformers: [] });
    return await retrievePresentedServerIdentity(north);
  }

  /**
   * Trust the identity the server of the connector presents, when its fingerprint is the one the user reviewed: its
   * certificate or host key is added to the store (or the same entry is reused) and selected in the settings, and the
   * connector restarts so that it connects with it.
   */
  async trustServerIdentity(northId: string, fingerprint: string, trustedBy: string): Promise<void> {
    const northConnector = this.findById(northId);
    const manifest = this.getManifest(northConnector.type);
    const trustSettings = getStoreTrustSettings(manifest, northConnector.settings);
    if (!trustSettings) {
      throw new OIBusValidationError('The connector does not check the identity of its server with its current settings');
    }
    const north = this.buildThrowawayNorth({ ...northConnector, enabled: false, transformers: [] });
    const identity = await retrieveServerIdentityToTrust(north, fingerprint);
    const trusted = this.certificateService.trustServerIdentity(identity, `${northConnector.name} server`, trustedBy);
    this.northConnectorRepository.trustCertificate(
      northId,
      toTrustedEntrySettings(trustSettings, trusted.id),
      trustedBy,
      manifest.serverTrustSettingsKey
    );
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    await this.engine.reloadNorth(this.findById(northId));
    this.engine.logger.info(
      `Server identity ${identity.fingerprint} trusted by "${trustedBy}" for North connector "${northConnector.name}" (${northId})`
    );
  }

  /**
   * Test the connection with these settings. For a connector checking the identity of its server, the connection is only
   * tested further when the server is trusted (see `testConnectionWithServerIdentity`), by the entry of the store the
   * settings select, or in the form of the connector (`trustedFingerprint`, not saved yet).
   */
  async testNorth(
    northId: string,
    northType: OIBusNorthType,
    settingsToTest: NorthSettings,
    trustedFingerprint: string | null = null,
    // Whether the caller shows the identity of a server not trusted (otherwise, the test fails)
    withServerIdentity = false
  ): Promise<OIBusConnectionTestResult> {
    const north = await this.buildEphemeralNorth(northId, northType, settingsToTest, trustedFingerprint);
    return await testConnectionWithServerIdentity(north, withServerIdentity);
  }

  /**
   * The identity the server presents with these settings, and how it compares with the identity trusted (as for
   * `testNorth`), without connecting further: no credential is sent. `null` when the connector does not check it.
   */
  async retrieveServerIdentity(
    northId: string,
    northType: OIBusNorthType,
    settingsToTest: NorthSettings,
    trustedFingerprint: string | null = null
  ): Promise<PresentedServerIdentity | null> {
    const north = await this.buildEphemeralNorth(northId, northType, settingsToTest, trustedFingerprint);
    return await retrievePresentedServerIdentity(north);
  }

  /**
   * A throwaway North connector built from raw settings, the secrets left blank taken from the saved connector, which trusts
   * the entry of the store the settings select, or the identity trusted in its form (`trustedFingerprint`).
   */
  private async buildEphemeralNorth(
    northId: string,
    northType: OIBusNorthType,
    settingsToTest: NorthSettings,
    trustedFingerprint: string | null
  ): Promise<NorthConnector<NorthSettings>> {
    let northConnector: NorthConnectorEntity<NorthSettings> | null = null;
    if (northId !== 'create' && northId !== 'history') {
      northConnector = this.findById(northId);
    }
    const manifest = this.getManifest(northType);
    await this.validator.validateSettings(manifest.settings, settingsToTest);

    const settings = encryptionService.encryptConnectorSecrets(settingsToTest, northConnector?.settings || null, manifest.settings);
    const north = this.buildThrowawayNorth({
      id: 'test',
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: '',
      type: northType,
      description: '',
      enabled: false,
      settings,
      name: `${northType}:test-connection`,
      transformers: [],
      caching: {
        trigger: {
          scanMode: {
            id: 'test',
            name: 'test',
            description: '',
            type: 'cron',
            cron: '',
            interval: null,
            activationWindow: null,
            createdBy: '',
            updatedBy: '',
            createdAt: '',
            updatedAt: ''
          },
          numberOfElements: 0,
          numberOfFiles: 0
        },
        throttling: {
          runMinDelay: 0,
          maxSize: 0,
          maxNumberOfElements: 0,
          ...DEFAULT_NORTH_CACHE_QUEUE_LIMITS
        },
        error: {
          retryInterval: 0,
          retryCount: 0,
          retentionDuration: 0,
          maxSize: 0
        },
        archive: {
          enabled: false,
          retentionDuration: 0,
          maxSize: 0
        }
      }
    });
    // The identity trusted in the form of the connector, not saved yet, is trusted by the throwaway connector
    north.trustFormServerIdentity(
      await resolveFormServerIdentity(this.getServerTrust(northType, settings), trustedFingerprint, () => north.retrieveServerIdentity())
    );
    return north;
  }

  /** A North connector built from an entity, never started by the engine. */
  buildThrowawayNorth(entity: NorthConnectorEntity<NorthSettings>): NorthConnector<NorthSettings> {
    return buildNorth(
      entity,
      this.certificateService,
      this.oIAnalyticsRegistrationRepository,
      createNorthOrchestrator(this.engine.baseFolder, 'test', entity.name)
    );
  }

  addOrEditTransformer(
    northId: string,
    {
      retrieveSecretsFromTransformer,
      ...transformerWithOptions
    }: NorthTransformerWithOptions & { retrieveSecretsFromTransformer?: string },
    userId: string
  ): void {
    const northConnector = this.findById(northId);
    const transformer = this.transformerService.findById(transformerWithOptions.transformer.id);
    const options = encryptTransformerOptions(
      transformer,
      transformerWithOptions.options,
      findSavedTransformer(northConnector.transformers, transformerWithOptions.id) ??
        this.transformerService.findSecretsSource(transformer, retrieveSecretsFromTransformer)
    );
    this.northConnectorRepository.addOrEditTransformer(northConnector.id, { ...transformerWithOptions, transformer, options }, userId);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    this.engine.updateNorthConfiguration(northConnector.id);
  }

  removeTransformer(northId: string, northTransformerId: string, userId: string): void {
    const northConnector = this.findById(northId);
    this.northConnectorRepository.removeTransformer(northTransformerId, userId);
    this.oIAnalyticsMessageService.createFullConfigMessageIfNotPending();
    this.engine.updateNorthConfiguration(northConnector.id);
  }

  async executeSetpoint(
    northConnectorId: string,
    commandContent: Array<{
      reference: string;
      value: string;
    }>,
    callback: (result: string) => void
  ) {
    const northConnector = this.engine.getNorth(northConnectorId).north;
    if (!northConnector.isEnabled()) {
      throw new OIBusValidationError(`North connector "${northConnectorId}" disabled`);
    }

    // The setpoints are sent as records: their reference and value
    const setpointContent: OIBusRecordListContent = {
      type: 'record-list',
      content: commandContent
    };

    const source: CacheMetadataSource = {
      source: 'oianalytics-setpoints'
    };
    await northConnector.cacheContent(setpointContent, source);

    callback(`Setpoint ${JSON.stringify(commandContent)} properly sent into the cache of ${northConnectorId}`);
  }

  retrieveSecretsFromNorth(
    retrieveSecretsFromNorth: string | null,
    manifest: NorthConnectorManifest
  ): NorthConnectorEntity<NorthSettings> | null {
    if (!retrieveSecretsFromNorth) return null;
    const source = this.findById(retrieveSecretsFromNorth);
    if (source.type !== manifest.id) {
      throw new Error(`North connector "${retrieveSecretsFromNorth}" (type "${source.type}") must be of the type "${manifest.id}"`);
    }
    return source;
  }

  transformerSourceFromCommand(sourceCommand: TransformerSourceCommandDTO): TransformerSource {
    switch (sourceCommand.type) {
      case 'south': {
        const south = this.southConnectorRepository.findSouthById(sourceCommand.southId);
        if (!south) {
          throw new NotFoundError(`Could not find South connector "${sourceCommand.southId}"`);
        }
        let group: SouthItemGroupEntity | undefined;
        if (sourceCommand.groupId) {
          const result = this.southItemGroupRepository.findById(sourceCommand.groupId);
          if (!result) {
            throw new NotFoundError(`Could not find Group "${sourceCommand.groupId}"`);
          }
          group = result;
        }
        const toItem = (itemLight: { id: string; name: string }): SouthConnectorItemEntityLight => {
          const item = south.items.find(element => element.id === itemLight.id);
          if (!item) {
            throw new NotFoundError(`Could not find South connector item "${itemLight.name}" (${itemLight.id})`);
          }
          return {
            id: item.id,
            name: item.name,
            enabled: item.enabled,
            createdBy: item.createdBy,
            updatedBy: item.updatedBy,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt
          };
        };
        const items = sourceCommand.items.map(toItem);
        return {
          type: 'south',
          south: {
            id: south.id,
            name: south.name,
            type: south.type,
            description: south.description,
            enabled: south.enabled,
            createdBy: south.createdBy,
            updatedBy: south.updatedBy,
            createdAt: south.createdAt,
            updatedAt: south.updatedAt
          },
          group,
          items,
          // Only a transformer applying to all the items of the south, or of the group, leaves items out
          excludedItems: items.length === 0 ? (sourceCommand.excludedItems ?? []).map(toItem) : []
        };
      }
      case 'oianalytics-setpoint':
      case 'oibus-api':
        return sourceCommand;
    }
  }
}

export const toNorthConnectorLightDTO = (northEntity: NorthConnectorEntityLight, getUserInfo: GetUserInfo): NorthConnectorLightDTO => {
  return {
    id: northEntity.id,
    name: northEntity.name,
    type: northEntity.type,
    description: northEntity.description,
    enabled: northEntity.enabled,
    createdBy: getUserInfo(northEntity.createdBy),
    updatedBy: getUserInfo(northEntity.updatedBy),
    createdAt: northEntity.createdAt,
    updatedAt: northEntity.updatedAt
  };
};

export const toNorthConnectorDTO = (
  northEntity: NorthConnectorEntity<NorthSettings>,
  getUserInfo: GetUserInfo,
  // the entries of the certificate store, the one the settings select being the identity of the server trusted
  findTrustedEntry: (entryId: string) => TrustedStoreEntry | null
): NorthConnectorTypedDTO<OIBusNorthType, NorthSettings> => {
  return {
    id: northEntity.id,
    name: northEntity.name,
    type: northEntity.type,
    description: northEntity.description,
    enabled: northEntity.enabled,
    settings: encryptionService.filterSecrets(
      northEntity.settings,
      northManifestList.find(element => element.id === northEntity.type)!.settings
    ),
    serverTrust: toServerTrustDTO(
      toStoreServerTrust(
        getStoreTrustSettings(
          northManifestList.find(manifest => manifest.id === northEntity.type)!,
          northEntity.settings
        ),
        findTrustedEntry
      ),
      getUserInfo
    ),
    caching: {
      trigger: {
        scanMode: toScanModeDTO(northEntity.caching.trigger.scanMode, getUserInfo),
        numberOfElements: northEntity.caching.trigger.numberOfElements,
        numberOfFiles: northEntity.caching.trigger.numberOfFiles
      },
      throttling: {
        runMinDelay: northEntity.caching.throttling.runMinDelay,
        maxSize: northEntity.caching.throttling.maxSize,
        maxNumberOfElements: northEntity.caching.throttling.maxNumberOfElements,
        maxQueuedContents: northEntity.caching.throttling.maxQueuedContents,
        maxQueuedContentSize: northEntity.caching.throttling.maxQueuedContentSize
      },
      error: {
        retryInterval: northEntity.caching.error.retryInterval,
        retryCount: northEntity.caching.error.retryCount,
        retentionDuration: northEntity.caching.error.retentionDuration,
        maxSize: northEntity.caching.error.maxSize
      },
      archive: {
        enabled: northEntity.caching.archive.enabled,
        retentionDuration: northEntity.caching.archive.retentionDuration,
        maxSize: northEntity.caching.archive.maxSize
      }
    },
    transformers: northEntity.transformers.map(transformerWithOptions => ({
      id: transformerWithOptions.id,
      transformer: toTransformerDTO(transformerWithOptions.transformer, getUserInfo),
      options: filterTransformerOptions(transformerWithOptions.transformer, transformerWithOptions.options),
      source: toTransformerSourceDTO(transformerWithOptions.source, getUserInfo)
    })),
    createdBy: getUserInfo(northEntity.createdBy),
    updatedBy: getUserInfo(northEntity.updatedBy),
    createdAt: northEntity.createdAt,
    updatedAt: northEntity.updatedAt
  };
};

export const toTransformerSourceDTO = (source: TransformerSource, getUserInfo: GetUserInfo): TransformerSourceDTO => {
  switch (source.type) {
    case 'south':
      return {
        type: 'south',
        south: toSouthConnectorLightDTO(source.south, getUserInfo),
        group: source.group ? toSouthItemGroupLightDTO(source.group) : undefined,
        items: source.items.map(item => toSouthItemLightDTO(item, getUserInfo)),
        excludedItems: (source.excludedItems ?? []).map(item => toSouthItemLightDTO(item, getUserInfo))
      };
    case 'oibus-api':
    case 'oianalytics-setpoint':
      return source;
  }
};

/** Throws an OIBusValidationError when a limit of the queue of the north is not an integer within its bounds */
const assertCacheQueueLimits = (northEntity: NorthConnectorEntity<NorthSettings>): void => {
  for (const [key, { min, max }] of Object.entries(NORTH_CACHE_QUEUE_LIMITS_BOUNDS)) {
    const value = northEntity.caching.throttling[key as keyof typeof NORTH_CACHE_QUEUE_LIMITS_BOUNDS];
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new OIBusValidationError(`The caching throttling "${key}" must be an integer between ${min} and ${max}`);
    }
  }
};

export const copyNorthConnectorCommandToNorthEntity = (
  northEntity: NorthConnectorEntity<NorthSettings>,
  command: NorthConnectorCommandDTO,
  currentSettings: NorthConnectorEntity<NorthSettings> | null,
  scanModes: Array<ScanMode>
): void => {
  northEntity.name = command.name;
  northEntity.type = command.type;
  northEntity.description = command.description;
  northEntity.enabled = command.enabled;
  northEntity.settings = encryptionService.encryptConnectorSecrets(
    command.settings,
    currentSettings?.settings || null,
    northManifestList.find(element => element.id === northEntity.type)!.settings
  );
  northEntity.caching = {
    trigger: {
      scanMode: checkScanMode(scanModes, command.caching.trigger.scanModeId, command.caching.trigger.scanModeName),
      numberOfElements: command.caching.trigger.numberOfElements,
      numberOfFiles: command.caching.trigger.numberOfFiles
    },
    throttling: {
      runMinDelay: command.caching.throttling.runMinDelay,
      maxSize: command.caching.throttling.maxSize,
      maxNumberOfElements: command.caching.throttling.maxNumberOfElements,
      maxQueuedContents: command.caching.throttling.maxQueuedContents,
      maxQueuedContentSize: command.caching.throttling.maxQueuedContentSize
    },
    error: {
      retryInterval: command.caching.error.retryInterval,
      retryCount: command.caching.error.retryCount,
      retentionDuration: command.caching.error.retentionDuration,
      maxSize: command.caching.error.maxSize
    },
    archive: {
      enabled: command.caching.archive.enabled,
      retentionDuration: command.caching.archive.retentionDuration,
      maxSize: command.caching.archive.maxSize
    }
  };
};

export const toSouthItemGroupLightDTO = (entity: SouthItemGroupEntityLight): SouthItemGroupLightDTO => {
  return {
    id: entity.id,
    name: entity.name
  };
};
