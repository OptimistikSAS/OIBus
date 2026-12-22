import { ConfigurationWorkflowCommandDTO } from '@oibus/shared/api/configuration-workflow.model';
import { EngineSettingsDTO } from '@oibus/shared/api/engine.model';
import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { SouthItemGroupCommandDTO, SouthItemGroupDTO } from '@oibus/shared/api/south-connector.model';
import { TransformerDTO } from '@oibus/shared/api/transformer.model';
import { ConfigurationWorkflowDTO } from '@oibus/shared/internal/configuration-workflow.model';

import testData from './test-data';

/**
 * Builders for fixtures that tests need in several variants. Each one returns a new object, so tests can mutate it.
 * Static fixtures live in test-data.ts.
 */

export function buildSouthItemGroup(
  id: string,
  name: string,
  scanMode: ScanModeDTO = testData.scanMode.list[0],
  overrides: Partial<SouthItemGroupDTO> = {}
): SouthItemGroupDTO {
  return {
    id,
    createdAt: '',
    updatedAt: '',
    createdBy: { id: '', friendlyName: '' },
    updatedBy: { id: '', friendlyName: '' },
    standardSettings: { name, scanMode },
    historySettings: {
      startTimeOffset: 0,
      endTimeOffset: 0,
      maxReadInterval: 3600,
      readDelay: 200,
      recoveryStrategy: 'oldest',
      emptyIntervalStrategy: 'keep',
      cachingStrategy: null,
      thresholdType: null,
      threshold: null,
      rangeLow: null,
      rangeHigh: null,
      maxCachingInterval: null
    },
    ...overrides
  };
}

export function buildSouthItemGroupCommand(
  id: string | null,
  name: string,
  scanModeId: string = testData.scanMode.list[0].id,
  overrides: Partial<SouthItemGroupCommandDTO> = {}
): SouthItemGroupCommandDTO {
  return {
    id,
    standardSettings: { name, scanModeId },
    historySettings: {
      startTimeOffset: 0,
      endTimeOffset: 0,
      maxReadInterval: 3600,
      readDelay: 200,
      recoveryStrategy: 'oldest',
      emptyIntervalStrategy: 'keep',
      cachingStrategy: null,
      thresholdType: null,
      threshold: null,
      rangeLow: null,
      rangeHigh: null,
      maxCachingInterval: null
    },
    ...overrides
  };
}

export function buildWorkflow(id: string, name: string, overrides: Partial<ConfigurationWorkflowDTO> = {}): ConfigurationWorkflowDTO {
  return {
    id,
    name,
    description: null,
    southId: testData.south.list[0].id,
    discoveryScope: {},
    identityKeyFields: ['nodeId'],
    fieldProcesses: [],
    addedFields: [],
    eligibilityFilter: [],
    itemFieldMapping: { name: '{{name}}' },
    pushToOIAnalytics: false,
    pushedFields: [],
    scanMode: null,
    enabled: true,
    createdAt: '',
    updatedAt: '',
    createdBy: { id: '', friendlyName: '' },
    updatedBy: { id: '', friendlyName: '' },
    ...overrides
  };
}

export function buildWorkflowCommand(
  id: string | null,
  name: string,
  overrides: Partial<ConfigurationWorkflowCommandDTO> = {}
): ConfigurationWorkflowCommandDTO {
  return {
    id,
    name,
    description: null,
    discoveryScope: {},
    identityKeyFields: ['nodeId'],
    fieldProcesses: [],
    addedFields: [],
    eligibilityFilter: [],
    itemFieldMapping: { name: '{{name}}' },
    pushToOIAnalytics: false,
    pushedFields: [],
    scanModeId: null,
    enabled: true,
    ...overrides
  };
}

/**
 * Engine settings, as returned by the API. Returns a new object each time, so tests can mutate it.
 */
export function buildEngineSettings(overrides: Partial<EngineSettingsDTO> = {}): EngineSettingsDTO {
  return {
    id: 'engineId1',
    version: '3.7.0',
    launcherVersion: '3.7.0',
    auditRetentionDuration: 90,
    metricsRetentionDuration: 30,
    general: { name: 'OIBus Test', description: null },
    webServer: {
      port: 2223,
      authTokenDuration: '7d',
      https: { enabled: false, certificateId: null },
      strictTransportSecurity: false,
      allowedAddresses: [],
      contentEndpoint: { enabled: false, allowedAddresses: [], maxFileSize: 1024, maxContentSize: 20 }
    },
    transformation: { largeFileSize: 16, maxConcurrentLargeFiles: 2, maxConcurrentCustomTransformers: 3, customTransformerMemory: 256 },
    proxyServer: {
      enabled: true,
      port: 8888,
      username: 'proxy-user',
      password: '',
      https: { enabled: false, certificateId: null },
      forward: { enabled: false, url: null, certificateValidation: 'standard', trustedCertificateId: null, username: null, password: null },
      allowedAddresses: [],
      allowedDestinations: [{ host: '*.example.com', port: 443, description: 'Cloud' }]
    },
    logger: {
      console: { level: 'silent' },
      file: { level: 'trace', maxFileSize: 50, numberOfFiles: 5 },
      database: { level: 'silent', retention: { error: 90, info: 30, debug: 7, trace: 1 } },
      loki: {
        level: 'error',
        interval: 60,
        address: 'http://loki:3100',
        certificateValidation: 'standard',
        trustedCertificateId: null,
        username: 'loki-user',
        password: 'loki-password'
      },
      oia: { level: 'silent', interval: 10 },
      syslog: {
        level: 'silent',
        host: '',
        port: 514,
        protocol: 'udp4',
        certificateValidation: 'standard',
        trustedCertificateId: null,
        clientCertificateId: null
      }
    },
    createdBy: { id: '', friendlyName: '' },
    updatedBy: { id: '', friendlyName: '' },
    createdAt: '',
    updatedAt: '',
    ...overrides
  };
}

/** A transformer with a secret option, "token", never returned by the API */
export function buildTransformerWithSecret<T extends TransformerDTO>(transformer: T): T {
  return {
    ...transformer,
    manifest: {
      ...transformer.manifest,
      attributes: [
        {
          type: 'secret',
          key: 'token',
          translationKey: 'configuration.oibus.manifest.north.azure-blob.sas-token',
          validators: [],
          displayProperties: { row: 0, columns: 4, displayInViewMode: false }
        }
      ]
    }
  };
}
