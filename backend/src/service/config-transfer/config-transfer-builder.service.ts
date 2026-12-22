import type { ConfigurationWorkflowCommandDTO } from '../../../shared/model/api/configuration-workflow.model';
import type { HistoryQueryCommandDTO } from '../../../shared/model/api/history-query.model';
import type { Language } from '../../../shared/model/common/types';
import type { OIBusObjectAttribute } from '../../../shared/model/connector/form.model';
import type {
  OIAnalyticsCertificateCommandDTO,
  OIAnalyticsEngineCommandDTO,
  OIAnalyticsNorthCommandDTO,
  OIAnalyticsRegistrationCommandDTO,
  OIAnalyticsScanModeCommandDTO,
  OIAnalyticsSouthCommandDTO,
  OIAnalyticsTransformerCommandDTO,
  OIAnalyticsUserCommandDTO,
  OIBusFullConfigurationCommandDTO,
  OIBusHistoryQueriesCommandDTO
} from '../../../shared/model/oia/oianalytics-configuration.model';

import type { ConfigurationWorkflowEntity } from '../../model/configuration-workflow.model';
import type { OIAnalyticsRegistration } from '../../model/oianalytics-registration.model';
import type CertificateRepository from '../../repository/config/certificate.repository';
import type ConfigurationWorkflowRepository from '../../repository/config/configuration-workflow.repository';
import type EngineRepository from '../../repository/config/engine.repository';
import type HistoryQueryRepository from '../../repository/config/history-query.repository';
import type NorthConnectorRepository from '../../repository/config/north-connector.repository';
import type ScanModeRepository from '../../repository/config/scan-mode.repository';
import type SouthConnectorRepository from '../../repository/config/south-connector.repository';
import type TransformerRepository from '../../repository/config/transformer.repository';
import type UserRepository from '../../repository/config/user.repository';
import { encryptionService } from '../encryption.service';
import { northManifestList } from '../north-manifests';
import { getPartialCommandPermissions, toCommandPermissions } from '../oia/command-permissions.utils';
import { southManifestList } from '../south-manifests';
import { getStandardManifest } from '../transformer.service';
import { filterTransformerOptions } from '../transformer-options.utils';
import { getOIBusInfo } from '../utils';
import { describeCertificate, describeSshPublicKey } from '../utils-certificate';

/**
 * The shape `NorthConnectorEntity['caching']` and `HistoryQueryEntity['caching']` both share —
 * used by `buildCachingCommand` so the north-connector and history-query builders don't each hand-map
 * the same four fields out of a `caching` entity.
 */
interface CachingEntity {
  trigger: { scanMode: { id: string }; numberOfElements: number; numberOfFiles: number };
  // The limits of the queue of the north: absent from a history query
  throttling: {
    runMinDelay: number;
    maxSize: number;
    maxNumberOfElements: number;
    maxQueuedContents?: number;
    maxQueuedContentSize?: number;
  };
  error: { retryInterval: number; retryCount: number; retentionDuration: number; maxSize: number };
  archive: { enabled: boolean; retentionDuration: number; maxSize: number };
}

/**
 * Builds the full-configuration and history-queries DTOs used both by the OIAnalytics sync
 * message service and by the config export/import feature. This service has no OIAnalytics
 * connectivity of its own — it only reads from the local repositories.
 */
export default class ConfigTransferBuilderService {
  private engineRepository: EngineRepository;
  private scanModeRepository: ScanModeRepository;
  private certificateRepository: CertificateRepository;
  private userRepository: UserRepository;
  private southRepository: SouthConnectorRepository;
  private northRepository: NorthConnectorRepository;
  private historyQueryRepository: HistoryQueryRepository;
  private transformerRepository: TransformerRepository;
  private configurationWorkflowRepository: ConfigurationWorkflowRepository;
  private readonly ignoreIpFilters: boolean;
  private readonly ignoreRemoteUpdate: boolean;

  constructor(
    engineRepository: EngineRepository,
    scanModeRepository: ScanModeRepository,
    certificateRepository: CertificateRepository,
    userRepository: UserRepository,
    southRepository: SouthConnectorRepository,
    northRepository: NorthConnectorRepository,
    historyQueryRepository: HistoryQueryRepository,
    transformerRepository: TransformerRepository,
    configurationWorkflowRepository: ConfigurationWorkflowRepository,
    ignoreIpFilters: boolean,
    ignoreRemoteUpdate: boolean
  ) {
    this.engineRepository = engineRepository;
    this.scanModeRepository = scanModeRepository;
    this.certificateRepository = certificateRepository;
    this.userRepository = userRepository;
    this.southRepository = southRepository;
    this.northRepository = northRepository;
    this.historyQueryRepository = historyQueryRepository;
    this.transformerRepository = transformerRepository;
    this.configurationWorkflowRepository = configurationWorkflowRepository;
    this.ignoreIpFilters = ignoreIpFilters;
    this.ignoreRemoteUpdate = ignoreRemoteUpdate;
  }

  buildFullConfiguration(registration: OIAnalyticsRegistration): OIBusFullConfigurationCommandDTO {
    return {
      engine: this.createEngineCommand(),
      registration: this.createRegistrationCommand(registration),
      scanModes: this.createScanModesCommand(),
      certificates: this.createCertificatesCommand(),
      southConnectors: this.createSouthConnectorsCommand(),
      northConnectors: this.createNorthConnectorsCommand(),
      users: this.createUsersCommand(),
      transformers: this.createTransformersCommand()
    };
  }

  buildHistoryQueriesConfiguration(): OIBusHistoryQueriesCommandDTO {
    const historyQueries = this.historyQueryRepository.findAllHistoriesFull();
    return {
      historyQueries: historyQueries.map(historyQuery => {
        const southManifest = southManifestList.find(manifest => manifest.id === historyQuery.southType)!;
        const itemSettingsManifest = southManifest.items.rootAttribute.attributes.find(
          attribute => attribute.key === 'settings'
        )! as OIBusObjectAttribute;
        const northManifest = northManifestList.find(manifest => manifest.id === historyQuery.northType)!;
        const result = {
          oIBusInternalId: historyQuery.id,
          oIBusCreatedBy: historyQuery.createdBy,
          oIBusUpdatedBy: historyQuery.updatedBy,
          oIBusCreatedAt: historyQuery.createdAt,
          oIBusUpdatedAt: historyQuery.updatedAt,
          settings: {
            name: historyQuery.name,
            description: historyQuery.description,
            status: historyQuery.status,
            southType: historyQuery.southType,
            southSettings: encryptionService.filterSecrets(historyQuery.southSettings, southManifest.settings),
            queryTimeRange: {
              startTime: historyQuery.queryTimeRange.startTime,
              endTime: historyQuery.queryTimeRange.endTime,
              maxReadInterval: historyQuery.queryTimeRange.maxReadInterval,
              readDelay: historyQuery.queryTimeRange.readDelay
            },
            northType: historyQuery.northType,
            northSettings: encryptionService.filterSecrets(historyQuery.northSettings, northManifest.settings),
            caching: this.buildCachingCommand(historyQuery.caching),
            items: historyQuery.items.map(item => ({
              id: item.id,
              oIBusCreatedBy: item.createdBy,
              oIBusUpdatedBy: item.updatedBy,
              oIBusCreatedAt: item.createdAt,
              oIBusUpdatedAt: item.updatedAt,
              name: item.name,
              description: item.description,
              enabled: item.enabled,
              settings: encryptionService.filterSecrets(item.settings, itemSettingsManifest)
            })),
            northTransformers: historyQuery.northTransformers.map(transformerWithOptions => ({
              id: transformerWithOptions.id,
              transformerId: transformerWithOptions.transformer.id,
              options: filterTransformerOptions(transformerWithOptions.transformer, transformerWithOptions.options),
              items: transformerWithOptions.items
            }))
          }
        };
        // Type assertion is safe because we know the southType and northType match the settings at runtime
        return result as {
          oIBusInternalId: string;
          oIBusCreatedBy: string;
          oIBusUpdatedBy: string;
          oIBusCreatedAt: string;
          oIBusUpdatedAt: string;
          settings: HistoryQueryCommandDTO;
        };
      })
    };
  }

  private createEngineCommand(): OIAnalyticsEngineCommandDTO {
    const engine = this.engineRepository.get()!;
    const info = getOIBusInfo(engine, this.ignoreIpFilters, this.ignoreRemoteUpdate);
    return {
      oIBusInternalId: engine.id,
      oIBusCreatedBy: engine.createdBy,
      oIBusUpdatedBy: engine.updatedBy,
      oIBusCreatedAt: engine.createdAt,
      oIBusUpdatedAt: engine.updatedAt,
      name: engine.general.name,
      softwareVersion: engine.version,
      launcherVersion: engine.launcherVersion,
      architecture: info.architecture,
      operatingSystem: info.operatingSystem,
      runningUser: info.runningUser,
      dataFolder: info.dataDirectory,
      binaryFolder: info.binaryDirectory,
      ignoreIpFilters: info.ignoreIpFilters,
      ignoreRemoteUpdate: info.ignoreRemoteUpdate,
      settings: {
        auditRetentionDuration: engine.auditRetentionDuration,
        metricsRetentionDuration: engine.metricsRetentionDuration,
        general: {
          name: engine.general.name,
          description: engine.general.description
        },
        webServer: {
          port: engine.webServer.port,
          authTokenDuration: engine.webServer.authTokenDuration,
          https: { ...engine.webServer.https },
          strictTransportSecurity: engine.webServer.strictTransportSecurity,
          allowedAddresses: engine.webServer.allowedAddresses.map(allowed => ({ ...allowed })),
          contentEndpoint: {
            enabled: engine.webServer.contentEndpoint.enabled,
            allowedAddresses: engine.webServer.contentEndpoint.allowedAddresses.map(allowed => ({ ...allowed })),
            maxFileSize: engine.webServer.contentEndpoint.maxFileSize,
            maxContentSize: engine.webServer.contentEndpoint.maxContentSize
          }
        },
        transformation: { ...engine.transformation },
        proxyServer: {
          enabled: engine.proxyServer.enabled,
          port: engine.proxyServer.port,
          username: engine.proxyServer.username,
          password: null,
          https: { ...engine.proxyServer.https },
          forward: {
            enabled: engine.proxyServer.forward.enabled,
            url: engine.proxyServer.forward.url,
            certificateValidation: engine.proxyServer.forward.certificateValidation,
            trustedCertificateId: engine.proxyServer.forward.trustedCertificateId,
            username: engine.proxyServer.forward.username,
            password: null
          },
          allowedAddresses: engine.proxyServer.allowedAddresses.map(allowed => ({ ...allowed })),
          allowedDestinations: engine.proxyServer.allowedDestinations.map(allowed => ({ ...allowed }))
        },
        logger: {
          auditRetentionDuration: engine.auditRetentionDuration,
          metricsRetentionDuration: engine.metricsRetentionDuration,
          console: {
            level: engine.logger.console.level
          },
          file: {
            level: engine.logger.file.level,
            maxFileSize: engine.logger.file.maxFileSize,
            numberOfFiles: engine.logger.file.numberOfFiles
          },
          database: {
            level: engine.logger.database.level,
            retention: { ...engine.logger.database.retention }
          },
          loki: {
            level: engine.logger.loki.level,
            interval: engine.logger.loki.interval,
            address: engine.logger.loki.address,
            certificateValidation: engine.logger.loki.certificateValidation,
            trustedCertificateId: engine.logger.loki.trustedCertificateId,
            username: engine.logger.loki.username,
            password: ''
          },
          oia: {
            level: engine.logger.oia.level,
            interval: engine.logger.oia.interval
          },
          syslog: {
            level: engine.logger.syslog.level,
            host: engine.logger.syslog.host,
            port: engine.logger.syslog.port,
            protocol: engine.logger.syslog.protocol,
            certificateValidation: engine.logger.syslog.certificateValidation,
            trustedCertificateId: engine.logger.syslog.trustedCertificateId,
            clientCertificateId: engine.logger.syslog.clientCertificateId
          }
        }
      }
    };
  }

  private createRegistrationCommand(registration: OIAnalyticsRegistration): OIAnalyticsRegistrationCommandDTO {
    return {
      oIBusInternalId: registration.id,
      oIBusCreatedBy: registration.createdBy,
      oIBusUpdatedBy: registration.updatedBy,
      oIBusCreatedAt: registration.createdAt,
      oIBusUpdatedAt: registration.updatedAt,
      publicKey: registration.publicCipherKey || '',
      settings: {
        commandRefreshInterval: registration.commandRefreshInterval,
        commandRetryInterval: registration.commandRetryInterval,
        messageRetryInterval: registration.messageRetryInterval,
        commandPermissions: toCommandPermissions(registration.allowedCommands),
        partialCommandPermissions: getPartialCommandPermissions(registration.allowedCommands),
        allowedCommands: registration.allowedCommands
      }
    };
  }

  private createScanModesCommand(): Array<OIAnalyticsScanModeCommandDTO> {
    const scanModes = this.scanModeRepository.findAll();
    return scanModes.map(scanMode => ({
      oIBusInternalId: scanMode.id,
      oIBusCreatedBy: scanMode.createdBy,
      oIBusUpdatedBy: scanMode.updatedBy,
      oIBusCreatedAt: scanMode.createdAt,
      oIBusUpdatedAt: scanMode.updatedAt,
      settings: {
        name: scanMode.name,
        description: scanMode.description,
        type: scanMode.type,
        cron: scanMode.cron,
        interval: scanMode.interval,
        activationWindow: scanMode.activationWindow
      }
    }));
  }

  private createCertificatesCommand(): Array<OIAnalyticsCertificateCommandDTO> {
    const certificates = this.certificateRepository.list();
    return certificates.map(certificate => ({
      oIBusInternalId: certificate.id,
      oIBusCreatedBy: certificate.createdBy,
      oIBusUpdatedBy: certificate.updatedBy,
      oIBusCreatedAt: certificate.createdAt,
      oIBusUpdatedAt: certificate.updatedAt,
      settings: {
        name: certificate.name,
        description: certificate.description,
        format: certificate.format,
        origin: certificate.origin,
        publicKey: certificate.publicKey,
        certificate: certificate.certificate,
        certificateChain: certificate.certificateChain,
        expiry: certificate.expiry,
        kind: certificate.kind,
        purposes: certificate.purposes,
        status: certificate.status,
        revokedAt: certificate.revokedAt,
        revokedBy: certificate.revokedBy,
        revocationReason: certificate.revocationReason,
        ...(certificate.format === 'ssh' ? describeSshPublicKey(certificate.publicKey) : describeCertificate(certificate.certificate))
      }
    }));
  }

  private createUsersCommand(): Array<OIAnalyticsUserCommandDTO> {
    const users = this.userRepository.list();
    return users.map(user => ({
      oIBusInternalId: user.id,
      oIBusCreatedBy: user.createdBy,
      oIBusUpdatedBy: user.updatedBy,
      oIBusCreatedAt: user.createdAt,
      oIBusUpdatedAt: user.updatedAt,
      settings: {
        login: user.login,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        language: user.language as Language,
        timezone: user.timezone,
        theme: user.theme
      }
    }));
  }

  /** Shared by `buildHistoryQueriesConfiguration` and `createNorthConnectorsCommand` — see `CachingEntity`. */
  private buildCachingCommand(caching: CachingEntity): {
    trigger: { scanModeId: string; scanModeName: null; numberOfElements: number; numberOfFiles: number };
    throttling: {
      runMinDelay: number;
      maxSize: number;
      maxNumberOfElements: number;
      maxQueuedContents?: number;
      maxQueuedContentSize?: number;
    };
    error: { retryInterval: number; retryCount: number; retentionDuration: number; maxSize: number };
    archive: { enabled: boolean; retentionDuration: number; maxSize: number };
  } {
    return {
      trigger: {
        scanModeId: caching.trigger.scanMode.id,
        scanModeName: null,
        numberOfElements: caching.trigger.numberOfElements,
        numberOfFiles: caching.trigger.numberOfFiles
      },
      throttling: { ...caching.throttling },
      error: { ...caching.error },
      archive: { ...caching.archive }
    };
  }

  private createSouthConnectorsCommand(): Array<OIAnalyticsSouthCommandDTO> {
    // `findAllSouthFull` fetches every connector's base row in one query instead of a light list
    // re-hydrated one `findSouthById` round-trip per connector (mirrors `createNorthConnectorsCommand`
    // below).
    const souths = this.southRepository.findAllSouthFull();
    const workflowsBySouth = new Map<string, Array<ConfigurationWorkflowEntity>>();
    for (const workflow of this.configurationWorkflowRepository.findAll()) {
      workflowsBySouth.set(workflow.southId, [...(workflowsBySouth.get(workflow.southId) ?? []), workflow]);
    }
    return souths.map(south => {
      const manifest = southManifestList.find(manifest => manifest.id === south.type)!;
      const itemSettingsManifest = manifest.items.rootAttribute.attributes.find(
        attribute => attribute.key === 'settings'
      )! as OIBusObjectAttribute;
      const result = {
        oIBusInternalId: south.id,
        oIBusCreatedBy: south.createdBy,
        oIBusUpdatedBy: south.updatedBy,
        oIBusCreatedAt: south.createdAt,
        oIBusUpdatedAt: south.updatedAt,
        type: south.type,
        settings: {
          type: south.type,
          name: south.name,
          description: south.description,
          enabled: south.enabled,
          settings: encryptionService.filterSecrets(south.settings, manifest.settings),
          items: south.items.map(item => ({
            id: item.id,
            oIBusCreatedBy: item.createdBy,
            oIBusUpdatedBy: item.updatedBy,
            oIBusCreatedAt: item.createdAt,
            oIBusUpdatedAt: item.updatedAt,
            name: item.name,
            description: item.description,
            enabled: item.enabled,
            scanModeId: item.scanMode?.id || null,
            scanModeName: null,
            groupId: item.group?.id || null,
            groupName: null,
            settings: encryptionService.filterSecrets(item.settings, itemSettingsManifest),
            maxReadInterval: item.maxReadInterval,
            readDelay: item.readDelay,
            startTimeOffset: item.startTimeOffset,
            endTimeOffset: item.endTimeOffset,
            recoveryStrategy: item.recoveryStrategy,
            emptyIntervalStrategy: item.emptyIntervalStrategy,
            cachingStrategy: item.cachingStrategy,
            thresholdType: item.thresholdType,
            threshold: item.threshold,
            rangeLow: item.rangeLow,
            rangeHigh: item.rangeHigh,
            maxCachingInterval: item.maxCachingInterval,
            // Which workflow owns the item (and why it auto-disabled it, if it did), so ownership survives
            // a config export/import - not part of the item command itself, like the oIBus* audit fields.
            createdByWorkflowId: item.createdByWorkflowId ?? null,
            disabledReason: item.disabledReason ?? null
          })),
          groups: south.groups.map(group => ({
            id: group.id,
            standardSettings: {
              name: group.name,
              scanModeId: group.scanMode.id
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
          configurationWorkflows: (workflowsBySouth.get(south.id) ?? []).map(workflow => this.buildConfigurationWorkflowCommand(workflow))
        }
      };
      // Type assertion is safe because we know the type field matches the settings and items at runtime
      return result as OIAnalyticsSouthCommandDTO;
    });
  }

  private buildConfigurationWorkflowCommand(workflow: ConfigurationWorkflowEntity): ConfigurationWorkflowCommandDTO {
    return {
      id: workflow.id,
      name: workflow.name,
      description: workflow.description,
      discoveryScope: workflow.discoveryScope,
      identityKeyFields: workflow.identityKeyFields,
      fieldProcesses: workflow.fieldProcesses,
      addedFields: workflow.addedFields,
      eligibilityFilter: workflow.eligibilityFilter,
      itemFieldMapping: workflow.itemFieldMapping,
      pushToOIAnalytics: workflow.pushToOIAnalytics,
      pushedFields: workflow.pushedFields,
      scanModeId: workflow.scanMode?.id ?? null,
      enabled: workflow.enabled
    };
  }

  private createNorthConnectorsCommand(): Array<OIAnalyticsNorthCommandDTO> {
    // `findAllNorthFull` fetches every column (including caching/transformers) in the same query
    // instead of a light list re-hydrated one `findNorthById` round-trip per connector.
    const norths = this.northRepository.findAllNorthFull();
    return norths.map(north => {
      const manifest = northManifestList.find(manifest => manifest.id === north.type)!;
      const result = {
        oIBusInternalId: north.id,
        oIBusCreatedBy: north.createdBy,
        oIBusUpdatedBy: north.updatedBy,
        oIBusCreatedAt: north.createdAt,
        oIBusUpdatedAt: north.updatedAt,
        type: north.type,
        settings: {
          type: north.type,
          name: north.name,
          description: north.description,
          enabled: north.enabled,
          settings: encryptionService.filterSecrets(north.settings, manifest.settings),
          caching: this.buildCachingCommand(north.caching),
          transformers: north.transformers.map(transformerWithOptions => ({
            id: transformerWithOptions.id,
            transformerId: transformerWithOptions.transformer.id,
            source: {
              type: transformerWithOptions.source.type,
              southId: transformerWithOptions.source.type === 'south' ? transformerWithOptions.source.south.id : undefined,
              groupId:
                transformerWithOptions.source.type === 'south' && transformerWithOptions.source.group
                  ? transformerWithOptions.source.group.id
                  : undefined,
              items:
                transformerWithOptions.source.type === 'south'
                  ? transformerWithOptions.source.items.map(item => ({ id: item.id, name: item.name, enabled: item.enabled }))
                  : undefined,
              // Only exported when some items are left out, as in the exports of the versions without exclusions
              excludedItems:
                transformerWithOptions.source.type === 'south' && transformerWithOptions.source.excludedItems?.length
                  ? transformerWithOptions.source.excludedItems.map(item => ({ id: item.id, name: item.name, enabled: item.enabled }))
                  : undefined,
              dataSourceId: transformerWithOptions.source.type === 'oibus-api' ? transformerWithOptions.source.dataSourceId : undefined
            },
            options: filterTransformerOptions(transformerWithOptions.transformer, transformerWithOptions.options)
          }))
        }
      };
      // Type assertion is safe because we know the type field matches the settings at runtime
      return result as unknown as OIAnalyticsNorthCommandDTO;
    });
  }

  private createTransformersCommand(): Array<OIAnalyticsTransformerCommandDTO> {
    const transformers = this.transformerRepository.list();
    return transformers.map(transformer => {
      if (transformer.type === 'standard') {
        return {
          oIBusInternalId: transformer.id,
          type: transformer.type,
          settings: {
            functionName: transformer.functionName,
            inputType: transformer.inputType,
            outputType: transformer.outputType
          },
          manifest: getStandardManifest(transformer.functionName)
        };
      } else {
        return {
          oIBusInternalId: transformer.id,
          oIBusCreatedBy: transformer.createdBy,
          oIBusUpdatedBy: transformer.updatedBy,
          oIBusCreatedAt: transformer.createdAt,
          oIBusUpdatedAt: transformer.updatedAt,
          type: transformer.type,
          settings: {
            name: transformer.name,
            description: transformer.description,
            inputType: transformer.inputType,
            language: transformer.language,
            timeout: transformer.timeout,
            maxInputSize: transformer.maxInputSize,
            outputType: transformer.outputType,
            customCode: transformer.customCode
          },
          manifest: transformer.customManifest
        };
      }
    });
  }
}
