/*
 * Frontend test fixtures, shaped exactly like the REST API responses and commands (DTOs).
 * Initially generated from the backend test data through the backend's own entity -> DTO mappers; owned by the
 * frontend from then on - edit them here, the frontend must not import backend test code.
 */
import { CertificateAuthorityDTO, CertificateCommandDTO, CertificateDTO } from '@oibus/shared/api/certificate.model';
import {
  EngineGeneralCommandDTO,
  EngineLoggerCommandDTO,
  EngineProxyCommandDTO,
  EngineSettingsCommandDTO,
  EngineTransformationCommandDTO,
  EngineWebServerCommandDTO,
  OIBusInfo,
  RegistrationSettingsCommandDTO,
  RegistrationSettingsDTO
} from '@oibus/shared/api/engine.model';
import {
  HistoryQueryCommandDTO,
  HistoryQueryDTO,
  HistoryQueryItemCommandDTO,
  HistoryQueryLightDTO
} from '@oibus/shared/api/history-query.model';
import {
  EngineMetricsPeriodDTO,
  HistoryQueryMetricsPeriodDTO,
  LogCountsPeriodDTO,
  MetricsHistoryDTO,
  NorthMetricsPeriodDTO,
  SouthMetricsPeriodDTO
} from '@oibus/shared/api/metrics-history.model';
import { NorthConnectorCommandDTO, NorthConnectorDTO, NorthConnectorLightDTO } from '@oibus/shared/api/north-connector.model';
import { ScanModeCommandDTO, ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { TrustedServerIdentityDTO } from '@oibus/shared/api/server-identity.model';
import {
  SouthConnectorCommandDTO,
  SouthConnectorDTO,
  SouthConnectorItemCommandDTO,
  SouthConnectorListDTO
} from '@oibus/shared/api/south-connector.model';
import { CustomTransformerCommandDTO, CustomTransformerDTO } from '@oibus/shared/api/transformer.model';
import { UserCommandDTO } from '@oibus/shared/api/user.model';
import { NorthConnectorManifest } from '@oibus/shared/connector/north-manifest.model';
import { SouthConnectorManifest } from '@oibus/shared/connector/south-manifest.model';
import { EngineMetrics, HistoryQueryMetrics, NorthConnectorMetrics, SouthConnectorMetrics } from '@oibus/shared/domain/engine.model';
import {
  PresentedServerIdentity,
  ServerIdentity,
  SshHostKeyServerIdentityDetails,
  X509ServerIdentityDetails
} from '@oibus/shared/domain/server-identity.model';
import { ApiTokenDTO } from '@oibus/shared/internal/api-token.model';
import { DataFlowLinkDTO, SecurityWarningDTO } from '@oibus/shared/internal/engine.model';
import { ServerIdentityReviewDTO, ServerTrustStateDTO } from '@oibus/shared/internal/server-identity.model';
import { UserDTO } from '@oibus/shared/internal/user.model';
import { UserSessionDTO } from '@oibus/shared/internal/user-session.model';
import { OIBusCommandDTO } from '@oibus/shared/oia/command.model';

const DATE_1 = '2020-03-15T00:00:00.000Z';

const DATE_2 = '2020-03-20T00:00:00.000Z';

const southManifest: SouthConnectorManifest = {
  id: 'folder-scanner',
  category: 'file',
  modes: {
    subscription: true,
    lastPoint: true,
    lastFile: true,
    history: true
  },
  explore: true,
  settings: {
    type: 'object',
    key: 'settings',
    translationKey: 'configuration.oibus.manifest.south.settings',
    attributes: [],
    enablingConditions: [],
    validators: [],
    displayProperties: {
      visible: true,
      wrapInBox: false
    }
  },
  items: {
    type: 'array',
    key: 'items',
    translationKey: 'configuration.oibus.manifest.south.items.title',
    paginate: true,
    numberOfElementPerPage: 20,
    validators: [],
    rootAttribute: {
      type: 'object',
      key: 'item',
      translationKey: 'configuration.oibus.manifest.south.items.item',
      displayProperties: {
        visible: true,
        wrapInBox: false
      },
      enablingConditions: [],
      validators: [],
      attributes: [
        {
          type: 'string',
          key: 'name',
          translationKey: 'configuration.oibus.manifest.south.items.name',
          defaultValue: null,
          validators: [
            {
              type: 'REQUIRED',
              arguments: []
            }
          ],
          displayProperties: {
            row: 0,
            columns: 4,
            displayInViewMode: true
          }
        },
        {
          type: 'boolean',
          key: 'enabled',
          translationKey: 'configuration.oibus.manifest.south.items.enabled',
          defaultValue: true,
          validators: [
            {
              type: 'REQUIRED',
              arguments: []
            }
          ],
          displayProperties: {
            row: 0,
            columns: 4,
            displayInViewMode: true
          }
        },
        {
          type: 'scan-mode',
          key: 'scanMode',
          acceptableType: 'POLL',
          translationKey: 'configuration.oibus.manifest.south.items.scan-mode',
          validators: [
            {
              type: 'REQUIRED',
              arguments: []
            }
          ],
          displayProperties: {
            row: 0,
            columns: 4,
            displayInViewMode: true
          }
        },
        {
          type: 'object',
          key: 'settings',
          translationKey: 'configuration.oibus.manifest.south.items.settings',
          displayProperties: {
            visible: true,
            wrapInBox: true
          },
          enablingConditions: [],
          validators: [],
          attributes: [
            {
              type: 'array',
              key: 'objectArray',
              translationKey: 'configuration.oibus.manifest.south.items.settings',
              paginate: true,
              numberOfElementPerPage: 20,
              validators: [],
              rootAttribute: {
                type: 'object',
                key: 'item',
                translationKey: 'configuration.oibus.manifest.south.items.item',
                displayProperties: {
                  visible: true,
                  wrapInBox: false
                },
                enablingConditions: [],
                validators: [],
                attributes: []
              }
            },
            {
              type: 'object',
              key: 'objectSettings',
              translationKey: 'configuration.oibus.manifest.south.items.settings',
              displayProperties: {
                visible: true,
                wrapInBox: false
              },
              enablingConditions: [],
              validators: [],
              attributes: []
            },
            {
              type: 'number',
              key: 'objectValue',
              translationKey: 'configuration.oibus.manifest.south.items.settings',
              defaultValue: 1,
              unit: null,
              validators: [
                {
                  type: 'REQUIRED',
                  arguments: []
                }
              ],
              displayProperties: {
                row: 0,
                columns: 4,
                displayInViewMode: true
              }
            }
          ]
        }
      ]
    }
  }
};

const southList: Array<SouthConnectorDTO> = [
  {
    id: 'southId1',
    name: 'South 1',
    type: 'folder-scanner',
    description: 'my folder scanner',
    enabled: true,
    serverTrust: { identity: null },
    settings: {
      inputFolder: 'input',
      username: null,
      password: '',
      domain: null
    },
    items: [
      {
        id: 'southItemId1',
        name: 'item1',
        description: null,
        enabled: true,
        scanMode: {
          id: 'scanModeId1',
          name: 'scanMode1',
          description: 'my first scanMode',
          type: 'cron',
          cron: '* * * * * *',
          interval: null,
          activationWindow: null,
          activationWindowExpired: false,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        settings: { regex: '.*', minAge: 100, preserveFiles: true, maxFiles: 0, maxSize: 0, recursive: false },
        createdBy: {
          id: '',
          friendlyName: ''
        },
        updatedBy: {
          id: '',
          friendlyName: ''
        },
        createdAt: '',
        updatedAt: '',
        group: null,
        maxReadInterval: null,
        readDelay: null,
        startTimeOffset: 0,
        endTimeOffset: 0,
        recoveryStrategy: null,
        emptyIntervalStrategy: null,
        cachingStrategy: null,
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null
      },
      {
        id: 'southItemId2',
        name: 'item2',
        description: null,
        enabled: true,
        scanMode: {
          id: 'scanModeId2',
          name: 'scanMode2',
          description: 'my second scanMode',
          type: 'cron',
          cron: '0 * * * * *',
          interval: null,
          activationWindow: null,
          activationWindowExpired: false,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        settings: { regex: '.*', minAge: 100, preserveFiles: true, maxFiles: 0, maxSize: 0, recursive: false },
        createdBy: {
          id: '',
          friendlyName: ''
        },
        updatedBy: {
          id: '',
          friendlyName: ''
        },
        createdAt: '',
        updatedAt: '',
        group: null,
        maxReadInterval: null,
        readDelay: null,
        startTimeOffset: 0,
        endTimeOffset: 0,
        recoveryStrategy: null,
        emptyIntervalStrategy: null,
        cachingStrategy: null,
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null
      }
    ],
    groups: [],
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  },
  {
    id: 'southId2',
    name: 'South 2',
    type: 'mssql',
    description: 'my MSSQL south connector',
    enabled: false,
    serverTrust: { identity: null },
    settings: {
      connectionSettings: {
        host: 'host',
        port: 1433,
        connectionTimeout: 1000,
        database: 'database',
        username: 'oibus',
        password: '',
        domain: 'domain',
        encryption: true,
        certificateValidation: 'none',
        trustedCertificateId: null,
        idleTimeout: 30000
      },
      maxParallelRun: 1
    },
    items: [
      {
        id: 'southItemId3',
        name: 'item3',
        description: null,
        enabled: true,
        scanMode: {
          id: 'scanModeId1',
          name: 'scanMode1',
          description: 'my first scanMode',
          type: 'cron',
          cron: '* * * * * *',
          interval: null,
          activationWindow: null,
          activationWindowExpired: false,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        settings: { query: 'SELECT * FROM logs', requestTimeout: 5000, trackingInstant: null },
        createdBy: {
          id: '',
          friendlyName: ''
        },
        updatedBy: {
          id: '',
          friendlyName: ''
        },
        createdAt: '',
        updatedAt: '',
        group: null,
        maxReadInterval: 3600,
        readDelay: 200,
        startTimeOffset: 0,
        endTimeOffset: null,
        recoveryStrategy: null,
        emptyIntervalStrategy: null,
        cachingStrategy: null,
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null
      },
      {
        id: 'southItemId4',
        name: 'item4',
        description: null,
        enabled: true,
        scanMode: {
          id: 'scanModeId1',
          name: 'scanMode1',
          description: 'my first scanMode',
          type: 'cron',
          cron: '* * * * * *',
          interval: null,
          activationWindow: null,
          activationWindowExpired: false,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        settings: { query: 'SELECT * FROM logs', requestTimeout: 5000, trackingInstant: null },
        createdBy: {
          id: '',
          friendlyName: ''
        },
        updatedBy: {
          id: '',
          friendlyName: ''
        },
        createdAt: '',
        updatedAt: '',
        group: null,
        maxReadInterval: 3600,
        readDelay: 200,
        startTimeOffset: 0,
        endTimeOffset: null,
        recoveryStrategy: null,
        emptyIntervalStrategy: null,
        cachingStrategy: null,
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null
      }
    ],
    groups: [],
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  },
  {
    id: 'southId3',
    name: 'South 3',
    type: 'opcua',
    description: 'my OPCUA south connector',
    enabled: true,
    serverTrust: { identity: null },
    settings: {
      url: 'opc.tcp://localhost:666/OPCUA/SimulationServer',
      connectionTimeout: 15000,
      retryInterval: 10000,
      readTimeout: 15000,
      maxParallelRun: 1,
      subscription: {
        publishingInterval: 150,
        maxKeepAliveCount: 10,
        numberOfMessageBeforeFlush: 1000,
        delayBetweenFlush: 1000
      },
      authentication: {
        type: 'none',
        password: ''
      },
      securityMode: 'none',
      securityPolicy: 'none',
      keepSessionAlive: false
    },
    items: [
      {
        id: 'southItemId5',
        name: 'opcua ha',
        description: null,
        enabled: true,
        scanMode: {
          id: 'scanModeId1',
          name: 'scanMode1',
          description: 'my first scanMode',
          type: 'cron',
          cron: '* * * * * *',
          interval: null,
          activationWindow: null,
          activationWindowExpired: false,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        settings: { nodeId: 'ns=3;s=Random', mode: 'ha' },
        createdBy: {
          id: '',
          friendlyName: ''
        },
        updatedBy: {
          id: '',
          friendlyName: ''
        },
        createdAt: '',
        updatedAt: '',
        group: null,
        maxReadInterval: 3600,
        readDelay: 200,
        startTimeOffset: 10,
        endTimeOffset: null,
        recoveryStrategy: null,
        emptyIntervalStrategy: null,
        cachingStrategy: null,
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null
      },
      {
        id: 'southItemId6',
        name: 'opcua sub',
        description: null,
        enabled: true,
        scanMode: {
          id: 'subscription',
          name: 'subscription',
          description: '',
          type: 'cron',
          cron: '',
          interval: null,
          activationWindow: null,
          activationWindowExpired: false,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        settings: { nodeId: 'ns=3;s=Random', mode: 'da' },
        createdBy: {
          id: '',
          friendlyName: ''
        },
        updatedBy: {
          id: '',
          friendlyName: ''
        },
        createdAt: '',
        updatedAt: '',
        group: null,
        maxReadInterval: 3600,
        readDelay: 200,
        startTimeOffset: 10,
        endTimeOffset: null,
        recoveryStrategy: null,
        emptyIntervalStrategy: null,
        cachingStrategy: null,
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null
      },
      {
        id: 'southItemId7',
        name: 'opcua da',
        description: null,
        enabled: true,
        scanMode: {
          id: 'scanModeId2',
          name: 'scanMode2',
          description: 'my second scanMode',
          type: 'cron',
          cron: '0 * * * * *',
          interval: null,
          activationWindow: null,
          activationWindowExpired: false,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        settings: { nodeId: 'ns=3;s=Random', mode: 'da' },
        createdBy: {
          id: '',
          friendlyName: ''
        },
        updatedBy: {
          id: '',
          friendlyName: ''
        },
        createdAt: '',
        updatedAt: '',
        group: null,
        maxReadInterval: 3600,
        readDelay: 200,
        startTimeOffset: 10,
        endTimeOffset: null,
        recoveryStrategy: null,
        emptyIntervalStrategy: null,
        cachingStrategy: null,
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null
      },
      {
        id: 'southItemId8',
        name: 'opcua ha 2',
        description: null,
        enabled: true,
        scanMode: {
          id: 'scanModeId1',
          name: 'scanMode1',
          description: 'my first scanMode',
          type: 'cron',
          cron: '* * * * * *',
          interval: null,
          activationWindow: null,
          activationWindowExpired: false,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        settings: { nodeId: 'ns=3;s=Random', mode: 'ha' },
        createdBy: {
          id: '',
          friendlyName: ''
        },
        updatedBy: {
          id: '',
          friendlyName: ''
        },
        createdAt: '',
        updatedAt: '',
        group: null,
        maxReadInterval: 3600,
        readDelay: 200,
        startTimeOffset: 10,
        endTimeOffset: null,
        recoveryStrategy: null,
        emptyIntervalStrategy: null,
        cachingStrategy: null,
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null
      }
    ],
    groups: [],
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  }
];

const southListLight: Array<SouthConnectorListDTO> = [
  {
    id: 'southId1',
    name: 'South 1',
    type: 'folder-scanner',
    description: 'my folder scanner',
    enabled: true,
    itemCount: 3,
    enabledItemCount: 2,
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  },
  {
    id: 'southId2',
    name: 'South 2',
    type: 'mssql',
    description: 'my MSSQL south connector',
    enabled: false,
    itemCount: 0,
    enabledItemCount: 0,
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  },
  {
    id: 'southId3',
    name: 'South 3',
    type: 'opcua',
    description: 'my OPCUA south connector',
    enabled: true,
    itemCount: 5,
    enabledItemCount: 5,
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  }
];

const southCommand: SouthConnectorCommandDTO = {
  name: 'South 1',
  type: 'folder-scanner',
  description: 'my folder scanner',
  enabled: true,
  settings: {
    inputFolder: 'input',
    username: null,
    password: null,
    domain: null
  },
  items: [
    {
      id: 'newSouthItemFromConnectorId',
      name: 'my new item from south connector',
      description: null,
      enabled: true,
      settings: {
        regex: '*',
        minAge: 100,
        preserveFiles: true,
        ignoreModifiedDate: false,
        maxFiles: 0,
        maxSize: 0,
        recursive: false
      },
      scanModeId: 'scanModeId2',
      scanModeName: null,
      groupId: null,
      groupName: null,
      maxReadInterval: null,
      readDelay: null,
      startTimeOffset: 0,
      endTimeOffset: 0,
      recoveryStrategy: null,
      emptyIntervalStrategy: null,
      cachingStrategy: null,
      thresholdType: null,
      threshold: null,
      rangeLow: null,
      rangeHigh: null,
      maxCachingInterval: null
    }
  ],
  groups: [],
  configurationWorkflows: []
};

const southItemCommand: SouthConnectorItemCommandDTO = {
  id: 'newSouthItemId',
  name: 'New South Item',
  description: null,
  scanModeId: 'scanModeId1',
  scanModeName: null,
  enabled: true,
  settings: {
    regex: '*',
    minAge: 100,
    preserveFiles: true,
    ignoreModifiedDate: false,
    maxFiles: 0,
    maxSize: 0,
    recursive: false
  },
  groupId: null,
  groupName: null,
  maxReadInterval: null,
  readDelay: null,
  startTimeOffset: 0,
  endTimeOffset: 0,
  recoveryStrategy: null,
  emptyIntervalStrategy: null,
  cachingStrategy: null,
  thresholdType: null,
  threshold: null,
  rangeLow: null,
  rangeHigh: null,
  maxCachingInterval: null
};

const southMetrics: SouthConnectorMetrics = {
  metricsStart: '2020-03-15T00:00:00.000Z',
  lastConnection: null,
  lastRunStart: null,
  lastRunDuration: null,
  numberOfValuesRetrieved: 11,
  numberOfFilesRetrieved: 11,
  lastValueRetrieved: null,
  lastFileRetrieved: null
};

const northManifest: NorthConnectorManifest = {
  id: 'console',
  category: 'debug',
  types: ['file', 'record-list'],
  settings: {
    type: 'object',
    key: 'settings',
    translationKey: 'configuration.oibus.manifest.north.settings',
    displayProperties: {
      visible: true,
      wrapInBox: true
    },
    enablingConditions: [],
    validators: [],
    attributes: []
  }
};

const northList: Array<NorthConnectorDTO> = [
  {
    id: 'northId1',
    name: 'North 1',
    type: 'file-writer',
    description: 'my file writer',
    enabled: true,
    serverTrust: { identity: null },
    settings: {
      outputFolder: 'output-folder',
      username: null,
      password: '',
      domain: null
    },
    caching: {
      trigger: {
        scanMode: {
          id: 'scanModeId1',
          name: 'scanMode1',
          description: 'my first scanMode',
          type: 'cron',
          cron: '* * * * * *',
          interval: null,
          activationWindow: null,
          activationWindowExpired: false,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        numberOfElements: 250,
        numberOfFiles: 1
      },
      throttling: {
        runMinDelay: 200,
        maxSize: 30,
        maxNumberOfElements: 10000,
        maxQueuedContents: 100,
        maxQueuedContentSize: 64
      },
      error: {
        retryInterval: 1000,
        retryCount: 3,
        retentionDuration: 24,
        maxSize: 0
      },
      archive: {
        enabled: false,
        retentionDuration: 72,
        maxSize: 0
      }
    },
    transformers: [
      {
        id: 'northTransformerId1',
        transformer: {
          id: 'transformerId1',
          type: 'custom',
          name: 'my transformer 1',
          description: 'description',
          inputType: 'record-list',
          outputType: 'file',
          customCode: 'console.log("Hello World");',
          language: 'javascript',
          manifest: {
            type: 'object',
            key: 'transformers.options',
            translationKey: '',
            attributes: [],
            enablingConditions: [],
            validators: [],
            displayProperties: {
              visible: true,
              wrapInBox: false
            }
          },
          timeout: 2000,
          maxInputSize: 64,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        options: {},
        source: {
          type: 'south',
          south: {
            id: 'southId1',
            name: 'South 1',
            type: 'folder-scanner',
            description: 'my folder scanner',
            enabled: true,
            createdBy: {
              id: '',
              friendlyName: ''
            },
            updatedBy: {
              id: '',
              friendlyName: ''
            },
            createdAt: '',
            updatedAt: ''
          },
          items: [
            {
              id: 'southItemId1',
              name: 'item1',
              enabled: true,
              createdBy: {
                id: '',
                friendlyName: ''
              },
              updatedBy: {
                id: '',
                friendlyName: ''
              },
              createdAt: '',
              updatedAt: ''
            }
          ]
        }
      },
      {
        id: 'northTransformerId2',
        transformer: {
          id: 'transformerId2',
          type: 'custom',
          name: 'my transformer 2',
          description: 'description',
          inputType: 'file',
          outputType: 'file',
          customCode: 'console.log("Hello World");',
          language: 'javascript',
          manifest: {
            type: 'object',
            key: 'transformers.options',
            translationKey: '',
            attributes: [],
            enablingConditions: [],
            validators: [],
            displayProperties: {
              visible: true,
              wrapInBox: false
            }
          },
          timeout: 2000,
          maxInputSize: 64,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        options: {},
        source: {
          type: 'oibus-api',
          dataSourceId: 'dataSourceId1'
        }
      },
      {
        id: 'northTransformerId3',
        transformer: {
          id: 'transformerId3',
          type: 'custom',
          name: 'my transformer 3',
          description: 'description',
          inputType: 'record-list',
          outputType: 'file',
          customCode: 'console.log("Hello World");',
          language: 'javascript',
          manifest: {
            type: 'object',
            key: 'transformers.options',
            translationKey: '',
            attributes: [],
            enablingConditions: [],
            validators: [],
            displayProperties: {
              visible: true,
              wrapInBox: false
            }
          },
          timeout: 2000,
          maxInputSize: 64,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        options: {},
        source: {
          type: 'south',
          south: {
            id: 'southId2',
            name: 'South 2',
            type: 'mssql',
            description: 'my MSSQL south connector',
            enabled: false,
            createdBy: {
              id: '',
              friendlyName: ''
            },
            updatedBy: {
              id: '',
              friendlyName: ''
            },
            createdAt: '',
            updatedAt: ''
          },
          items: []
        }
      }
    ],
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  },
  {
    id: 'northId2',
    name: 'North 2',
    type: 'oianalytics',
    description: 'my oianalytics',
    enabled: false,
    serverTrust: { identity: null },
    settings: {
      useOiaModule: true,
      timeout: 5000,
      compress: true
    },
    caching: {
      trigger: {
        scanMode: {
          id: 'scanModeId2',
          name: 'scanMode2',
          description: 'my second scanMode',
          type: 'cron',
          cron: '0 * * * * *',
          interval: null,
          activationWindow: null,
          activationWindowExpired: false,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        numberOfElements: 1000,
        numberOfFiles: 1
      },
      throttling: {
        runMinDelay: 200,
        maxSize: 30,
        maxNumberOfElements: 10000,
        maxQueuedContents: 100,
        maxQueuedContentSize: 64
      },
      error: {
        retryInterval: 1000,
        retryCount: 1,
        retentionDuration: 24,
        maxSize: 0
      },
      archive: {
        enabled: false,
        retentionDuration: 72,
        maxSize: 0
      }
    },
    transformers: [],
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  }
];

const northListLight: Array<NorthConnectorLightDTO> = [
  {
    id: 'northId1',
    name: 'North 1',
    type: 'file-writer',
    description: 'my file writer',
    enabled: true,
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  },
  {
    id: 'northId2',
    name: 'North 2',
    type: 'oianalytics',
    description: 'my oianalytics',
    enabled: false,
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  }
];

const northCommand: NorthConnectorCommandDTO = {
  name: 'North 1',
  type: 'file-writer',
  description: 'my file writer',
  enabled: true,
  settings: {
    outputFolder: 'output-folder',
    username: null,
    password: null,
    domain: null
  },
  caching: {
    trigger: {
      scanModeId: 'scanModeId1',
      scanModeName: null,
      numberOfElements: 1000,
      numberOfFiles: 1
    },
    throttling: {
      runMinDelay: 200,
      maxSize: 30,
      maxNumberOfElements: 10000,
      maxQueuedContents: 100,
      maxQueuedContentSize: 64
    },
    error: {
      retryInterval: 1000,
      retryCount: 3,
      retentionDuration: 24,
      maxSize: 0
    },
    archive: {
      enabled: false,
      retentionDuration: 0,
      maxSize: 0
    }
  },
  transformers: [
    {
      id: 'northTransformerId4',
      transformerId: 'transformerId1',
      options: {},
      source: {
        type: 'south',
        southId: 'southId1',
        items: [
          {
            id: 'southItemId1',
            name: 'item1',
            enabled: true
          }
        ]
      }
    },
    {
      id: 'northTransformerId5',
      transformerId: 'transformerId2',
      options: {},
      source: {
        type: 'oibus-api',
        dataSourceId: 'dataSourceId'
      }
    }
  ]
};

const northMetrics: NorthConnectorMetrics = {
  metricsStart: '2020-03-15T00:00:00.000Z',
  lastConnection: null,
  lastRunStart: null,
  lastRunDuration: null,
  contentSentSize: 11,
  contentCachedSize: 22,
  contentErroredSize: 23,
  contentArchivedSize: 24,
  lastContentSent: null,
  currentCacheSize: 10,
  currentErrorSize: 20,
  currentArchiveSize: 30
};

const historyQueryList: Array<HistoryQueryDTO> = [
  {
    id: 'historyId1',
    name: 'my first History Query',
    description: 'description',
    status: 'RUNNING',
    southServerTrust: { identity: null },
    northServerTrust: { identity: null },
    southType: 'mssql',
    southSettings: {
      connectionSettings: {
        host: 'host',
        port: 1433,
        connectionTimeout: 1000,
        database: 'database',
        username: 'oibus',
        password: '',
        domain: 'domain',
        encryption: true,
        certificateValidation: 'none',
        trustedCertificateId: null,
        idleTimeout: 30000
      },
      maxParallelRun: 1
    },
    queryTimeRange: {
      startTime: '2020-03-15T00:00:00.000Z',
      endTime: '2020-03-20T00:00:00.000Z',
      maxReadInterval: 3600,
      readDelay: 200
    },
    northType: 'oianalytics',
    northSettings: {
      useOiaModule: true,
      timeout: 5000,
      compress: true
    },
    caching: {
      trigger: {
        scanMode: {
          id: 'scanModeId1',
          name: 'scanMode1',
          description: 'my first scanMode',
          type: 'cron',
          cron: '* * * * * *',
          interval: null,
          activationWindow: null,
          activationWindowExpired: false,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        numberOfElements: 100,
        numberOfFiles: 1
      },
      throttling: {
        runMinDelay: 200,
        maxSize: 10000,
        maxNumberOfElements: 1000
      },
      error: {
        retryInterval: 1000,
        retryCount: 3,
        retentionDuration: 24,
        maxSize: 0
      },
      archive: {
        enabled: true,
        retentionDuration: 1000,
        maxSize: 0
      }
    },
    items: [
      {
        id: 'historyQueryItem1',
        name: 'item1',
        description: null,
        enabled: true,
        settings: {
          query: 'SELECT * FROM table1',
          requestTimeout: 5000,
          trackingInstant: {
            trackInstant: false
          }
        },
        createdBy: {
          id: '',
          friendlyName: ''
        },
        updatedBy: {
          id: '',
          friendlyName: ''
        },
        createdAt: '',
        updatedAt: ''
      },
      {
        id: 'historyQueryItem2',
        name: 'item2',
        description: null,
        enabled: true,
        settings: {
          query: 'SELECT * FROM table2',
          requestTimeout: 5000,
          trackingInstant: {
            trackInstant: false
          }
        },
        createdBy: {
          id: '',
          friendlyName: ''
        },
        updatedBy: {
          id: '',
          friendlyName: ''
        },
        createdAt: '',
        updatedAt: ''
      }
    ],
    northTransformers: [
      {
        id: 'historyTransformerId1',
        transformer: {
          id: 'transformerId1',
          type: 'custom',
          name: 'my transformer 1',
          description: 'description',
          inputType: 'record-list',
          outputType: 'file',
          customCode: 'console.log("Hello World");',
          language: 'javascript',
          manifest: {
            type: 'object',
            key: 'transformers.options',
            translationKey: '',
            attributes: [],
            enablingConditions: [],
            validators: [],
            displayProperties: {
              visible: true,
              wrapInBox: false
            }
          },
          timeout: 2000,
          maxInputSize: 64,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        options: {},
        items: [
          {
            id: 'historyQueryItem2',
            name: 'item2',
            enabled: true,
            createdBy: {
              id: '',
              friendlyName: ''
            },
            updatedBy: {
              id: '',
              friendlyName: ''
            },
            createdAt: '',
            updatedAt: ''
          }
        ]
      },
      {
        id: 'historyTransformerId2',
        transformer: {
          id: 'transformerId2',
          type: 'custom',
          name: 'my transformer 2',
          description: 'description',
          inputType: 'file',
          outputType: 'file',
          customCode: 'console.log("Hello World");',
          language: 'javascript',
          manifest: {
            type: 'object',
            key: 'transformers.options',
            translationKey: '',
            attributes: [],
            enablingConditions: [],
            validators: [],
            displayProperties: {
              visible: true,
              wrapInBox: false
            }
          },
          timeout: 2000,
          maxInputSize: 64,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        options: {},
        items: []
      }
    ],
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  },
  {
    id: 'historyId2',
    name: 'My second History Query',
    description: 'description',
    status: 'PENDING',
    southServerTrust: { identity: null },
    northServerTrust: { identity: null },
    southType: 'mssql',
    southSettings: {
      connectionSettings: {
        host: 'host',
        port: 1433,
        connectionTimeout: 1000,
        database: 'database',
        username: 'oibus',
        password: '',
        domain: 'domain',
        encryption: true,
        certificateValidation: 'none',
        trustedCertificateId: null,
        idleTimeout: 30000
      },
      maxParallelRun: 1
    },
    queryTimeRange: {
      startTime: '2020-03-15T00:00:00.000Z',
      endTime: '2020-03-20T00:00:00.000Z',
      maxReadInterval: 3600,
      readDelay: 200
    },
    northType: 'file-writer',
    northSettings: {
      outputFolder: 'output-folder',
      username: null,
      password: '',
      domain: null
    },
    caching: {
      trigger: {
        scanMode: {
          id: 'scanModeId1',
          name: 'scanMode1',
          description: 'my first scanMode',
          type: 'cron',
          cron: '* * * * * *',
          interval: null,
          activationWindow: null,
          activationWindowExpired: false,
          createdBy: {
            id: '',
            friendlyName: ''
          },
          updatedBy: {
            id: '',
            friendlyName: ''
          },
          createdAt: '',
          updatedAt: ''
        },
        numberOfElements: 100,
        numberOfFiles: 0
      },
      throttling: {
        runMinDelay: 200,
        maxSize: 10000,
        maxNumberOfElements: 1000
      },
      error: {
        retryInterval: 1000,
        retryCount: 3,
        retentionDuration: 24,
        maxSize: 0
      },
      archive: {
        enabled: true,
        retentionDuration: 1000,
        maxSize: 0
      }
    },
    items: [
      {
        id: 'historyQueryItem3',
        name: 'item3',
        description: null,
        enabled: true,
        settings: {
          query: 'SELECT * FROM table3',
          requestTimeout: 5000,
          trackingInstant: {
            trackInstant: false
          }
        },
        createdBy: {
          id: '',
          friendlyName: ''
        },
        updatedBy: {
          id: '',
          friendlyName: ''
        },
        createdAt: '',
        updatedAt: ''
      }
    ],
    northTransformers: [],
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  }
];

const historyQueryListLight: Array<HistoryQueryLightDTO> = [
  {
    id: 'historyId1',
    name: 'my first History Query',
    description: 'description',
    status: 'RUNNING',
    startTime: '2020-03-15T00:00:00.000Z',
    endTime: '2020-03-20T00:00:00.000Z',
    southType: 'mssql',
    northType: 'oianalytics',
    itemCount: 3,
    enabledItemCount: 2,
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  },
  {
    id: 'historyId2',
    name: 'My second History Query',
    description: 'description',
    status: 'PENDING',
    startTime: '2020-03-15T00:00:00.000Z',
    endTime: '2020-03-20T00:00:00.000Z',
    southType: 'mssql',
    northType: 'file-writer',
    itemCount: 1,
    enabledItemCount: 1,
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  }
];

const historyQueryCommand: HistoryQueryCommandDTO = {
  name: 'name',
  description: 'description',
  queryTimeRange: {
    startTime: '2020-03-15T00:00:00.000Z',
    endTime: '2020-03-20T00:00:00.000Z',
    maxReadInterval: 3600,
    readDelay: 200
  },
  southType: 'mssql',
  northType: 'file-writer',
  southSettings: {
    connectionSettings: {
      host: 'host',
      port: 1433,
      connectionTimeout: 1000,
      database: 'database',
      username: 'oibus',
      password: 'pass',
      domain: 'domain',
      encryption: true,
      certificateValidation: 'none',
      trustedCertificateId: null,
      idleTimeout: 30000
    },
    maxParallelRun: 1
  },
  northSettings: {
    outputFolder: 'output-folder',
    username: null,
    password: null,
    domain: null
  },
  caching: {
    trigger: {
      scanModeId: 'scanModeId1',
      scanModeName: null,
      numberOfElements: 1000,
      numberOfFiles: 1
    },
    throttling: {
      runMinDelay: 200,
      maxSize: 30,
      maxNumberOfElements: 10000
    },
    error: {
      retryInterval: 1000,
      retryCount: 3,
      retentionDuration: 24,
      maxSize: 0
    },
    archive: {
      enabled: false,
      retentionDuration: 0,
      maxSize: 0
    }
  },
  items: [
    {
      id: 'temp_',
      name: 'item4',
      description: null,
      enabled: true,
      settings: {
        query: 'SELECT * FROM table4',
        requestTimeout: 5000,
        trackingInstant: {
          trackInstant: false
        }
      }
    }
  ],
  northTransformers: [
    {
      id: 'historyTransformerId3',
      transformerId: 'transformerId1',
      options: {},
      items: [
        {
          id: 'temp_',
          name: 'item4',
          enabled: true
        }
      ]
    },
    {
      id: 'historyTransformerId4',
      transformerId: 'transformerId2',
      options: {},
      items: []
    }
  ]
};

const historyQueryItemCommand: HistoryQueryItemCommandDTO = {
  id: 'newHistoryQueryItemId',
  name: 'New History query Item',
  description: null,
  enabled: true,
  settings: {
    query: 'SELECT * FROM newTable',
    requestTimeout: 5000,
    trackingInstant: {
      trackInstant: false
    }
  }
};

const historyQueryMetrics: HistoryQueryMetrics = {
  metricsStart: '2020-03-15T00:00:00.000Z',
  south: {
    lastConnection: null,
    lastRunStart: null,
    lastRunDuration: null,
    numberOfValuesRetrieved: 11,
    numberOfFilesRetrieved: 11,
    lastValueRetrieved: null,
    lastFileRetrieved: null
  },
  north: {
    lastConnection: null,
    lastRunStart: null,
    lastRunDuration: null,
    contentSentSize: 11,
    contentCachedSize: 22,
    contentErroredSize: 23,
    contentArchivedSize: 24,
    lastContentSent: null,
    currentCacheSize: 10,
    currentErrorSize: 20,
    currentArchiveSize: 30
  },
  historyMetrics: {
    running: false,
    intervalProgress: 0,
    currentIntervalStart: null,
    currentIntervalEnd: null,
    currentIntervalNumber: 0,
    numberOfIntervals: 0,
    itemName: 'item1',
    currentItemNumber: 1,
    numberOfItems: 3,
    itemIntervalProgress: 0,
    itemIntervalNumber: 0,
    itemNumberOfIntervals: 0,
    itemsStatus: [
      {
        itemId: 'historyQueryItem1',
        itemName: 'item1',
        status: 'running',
        lastValueTimestamp: null,
        recordsCount: 0
      },
      {
        itemId: 'historyQueryItem2',
        itemName: 'item2',
        status: 'pending',
        lastValueTimestamp: null,
        recordsCount: 0
      },
      {
        itemId: 'historyQueryItem3',
        itemName: 'item3',
        status: 'pending',
        lastValueTimestamp: null,
        recordsCount: 0
      }
    ]
  }
};

const scanModeList: Array<ScanModeDTO> = [
  {
    id: 'scanModeId1',
    name: 'scanMode1',
    description: 'my first scanMode',
    type: 'cron',
    cron: '* * * * * *',
    interval: null,
    activationWindow: null,
    activationWindowExpired: false,
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  },
  {
    id: 'scanModeId2',
    name: 'scanMode2',
    description: 'my second scanMode',
    type: 'cron',
    cron: '0 * * * * *',
    interval: null,
    activationWindow: null,
    activationWindowExpired: false,
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  },
  {
    id: 'subscription',
    name: 'Subscription',
    description: 'Subscription',
    type: 'cron',
    cron: 'subscription',
    interval: null,
    activationWindow: null,
    activationWindowExpired: false,
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  }
];

const scanModeCommand: ScanModeCommandDTO = {
  name: 'my new scan mode',
  description: 'another scan mode',
  type: 'cron',
  cron: '0 * * * * *',
  interval: null,
  activationWindow: null
};

const certificateList: Array<CertificateDTO> = [
  {
    id: 'certificate1',
    name: 'Certificate 1',
    description: '',
    publicKey: 'public key',
    certificate: 'certificate',
    certificateChain: null,
    kind: 'key-pair',
    format: 'x509',
    origin: 'oibus',
    purposes: ['server-authentication', 'client-authentication'],
    status: 'active',
    revokedAt: null,
    revokedBy: null,
    revocationReason: null,
    validity: 'expired',
    usages: [],
    certificationAuthority: false,
    fingerprint: 'AA:BB',
    keyType: 'rsa',
    keySize: 2048,
    keyCurve: null,
    subject: 'CN=OIBus, O=Optimistik, C=FR',
    issuer: 'CN=OIBus, O=Optimistik, C=FR',
    subjectAltNames: ['DNS:oibus.local'],
    chain: [],
    expiry: '2020-03-15T00:00:00.000Z',
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  },
  {
    id: 'certificate2',
    name: 'Certificate 2',
    description: '',
    publicKey: 'public key',
    certificate: 'certificate',
    certificateChain: null,
    kind: 'key-pair',
    format: 'x509',
    origin: 'oibus',
    purposes: ['server-authentication', 'client-authentication'],
    status: 'active',
    revokedAt: null,
    revokedBy: null,
    revocationReason: null,
    validity: 'expired',
    usages: [],
    certificationAuthority: false,
    fingerprint: 'AA:BB',
    keyType: 'rsa',
    keySize: 2048,
    keyCurve: null,
    subject: 'CN=Certificate 2',
    issuer: 'CN=Certificate 2',
    subjectAltNames: [],
    chain: [],
    expiry: '2020-03-20T00:00:00.000Z',
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  }
];

/**
 * The entries of a store of every kind: a certification authority in use and expiring, the host key of an SSH server, a
 * revoked server certificate, and a key pair presented by the web server
 */
const certificateStore: Array<CertificateDTO> = [
  {
    ...certificateList[0],
    id: 'ca',
    name: 'Plant CA',
    description: 'Issues the certificates of the OPC UA servers',
    kind: 'trusted',
    purposes: ['trust'],
    validity: 'expiring',
    certificationAuthority: true,
    fingerprint: 'CA:FE',
    keyType: 'ec',
    keySize: 384,
    keyCurve: 'P-384',
    subject: 'CN=Plant CA, O=Plant, C=FR',
    issuer: 'CN=Root CA, O=Plant, C=FR',
    subjectAltNames: [],
    chain: [
      {
        subject: 'CN=Root CA, O=Plant, C=FR',
        issuer: 'CN=Root CA, O=Plant, C=FR',
        expiry: '2040-01-01T00:00:00.000Z',
        fingerprint: '01:02'
      }
    ],
    expiry: '2026-12-10T00:00:00.000Z',
    usages: [
      { type: 'south', id: 'southId', name: 'OPC UA south', purpose: 'trust' },
      { type: 'registration', id: null, name: 'oia.example.com', purpose: 'trust' }
    ],
    createdBy: { id: 'admin', friendlyName: 'Admin' },
    createdAt: '2026-01-01T00:00:00.000Z'
  },
  {
    ...certificateList[0],
    id: 'ssh',
    name: 'SFTP server',
    description: '',
    format: 'ssh',
    kind: 'trusted',
    purposes: ['trust'],
    publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl',
    certificate: '',
    validity: 'no-expiry',
    certificationAuthority: false,
    fingerprint: 'SHA256:abcdef',
    keyType: 'ssh-ed25519',
    keySize: null,
    keyCurve: null,
    subject: null,
    issuer: null,
    subjectAltNames: [],
    expiry: null,
    usages: []
  },
  {
    ...certificateList[0],
    id: 'revoked',
    name: 'Old server',
    kind: 'trusted',
    purposes: ['trust'],
    status: 'revoked',
    revokedAt: '2026-06-01T00:00:00.000Z',
    revokedBy: { id: 'admin', friendlyName: 'Admin' },
    revocationReason: 'Private key leaked',
    validity: 'valid',
    fingerprint: 'DE:AD',
    subject: 'CN=old.example.com',
    issuer: 'CN=old.example.com',
    expiry: '2030-01-01T00:00:00.000Z',
    usages: [{ type: 'north', id: 'northId', name: 'MQTT north', purpose: 'trust' }]
  },
  {
    ...certificateList[1],
    id: 'https',
    name: 'HTTPS',
    purposes: ['server-authentication'],
    validity: 'valid',
    expiry: '2030-01-01T00:00:00.000Z',
    usages: [{ type: 'web-server', id: null, name: 'OIBus', purpose: 'server-authentication' }]
  }
];

// a certification authority of the operating system revoked in OIBus: shown with the authorities of the operating system
const revokedAuthority: CertificateDTO = {
  ...certificateList[1],
  id: 'revoked-system-ca',
  name: 'Revoked System CA',
  kind: 'trusted',
  origin: 'system',
  purposes: ['trust'],
  status: 'revoked',
  certificationAuthority: true,
  fingerprint: '03:03',
  usages: []
};

// bundled with Node.js and trusted by the operating system, of the operating system only (not trusted when the ones of the
// operating system could not be read), and revoked in OIBus
const certificateAuthorities: Array<CertificateAuthorityDTO> = [
  {
    fingerprint: '01:01',
    subject: 'CN=Global Root, O=Global Trust',
    issuer: 'CN=Global Root, O=Global Trust',
    expiry: '2038-01-01T00:00:00.000Z',
    sources: ['nodejs', 'system'],
    trusted: true,
    revokedCertificateId: null,
    reachedHosts: ['instance.oianalytics.fr']
  },
  {
    fingerprint: '02:02',
    subject: 'CN=Plant Root, O=Plant',
    issuer: 'CN=Plant Root, O=Plant',
    expiry: '2035-01-01T00:00:00.000Z',
    sources: ['system'],
    trusted: false,
    revokedCertificateId: null,
    reachedHosts: []
  },
  {
    fingerprint: '03:03',
    subject: 'CN=Revoked System CA',
    issuer: 'CN=Revoked System CA',
    expiry: '2034-01-01T00:00:00.000Z',
    sources: ['system'],
    trusted: false,
    revokedCertificateId: 'revoked-system-ca',
    reachedHosts: []
  }
];

const certificateCommand: CertificateCommandDTO = {
  name: 'new certificate',
  description: 'description',
  regenerateCertificate: false,
  options: {
    commonName: 'OIBus',
    countryName: 'FR',
    stateOrProvinceName: 'Savoie',
    localityName: 'Chambéry',
    organizationName: 'Optimistik',
    keySize: 4096,
    daysBeforeExpiry: 90
  }
};

const userList: Array<UserDTO> = [
  {
    id: 'user1',
    login: 'admin',
    firstName: null,
    lastName: null,
    email: null,
    language: 'en',
    timezone: 'Europe/Paris',
    theme: 'light',
    friendlyName: 'Admin',
    mustChangePassword: false,
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  },
  {
    id: 'user2',
    login: 'secondUser',
    firstName: 'first name',
    lastName: 'last name',
    email: 'email',
    language: 'fr',
    timezone: 'Europe/Paris',
    theme: 'dark',
    friendlyName: 'first name last name (secondUser)',
    mustChangePassword: false,
    createdBy: {
      id: '',
      friendlyName: ''
    },
    updatedBy: {
      id: '',
      friendlyName: ''
    },
    createdAt: '',
    updatedAt: ''
  }
];

const userCommand: UserCommandDTO = {
  login: 'anotherUser',
  firstName: 'first name',
  lastName: 'last name',
  email: 'another-user@mail.com',
  language: 'en',
  timezone: 'Europe/Paris',
  theme: 'system'
};

const apiTokenList: Array<ApiTokenDTO> = [
  {
    id: 'apiTokenId1',
    name: 'Export script',
    prefix: 'oibus_AbCdEf',
    scopes: ['read:config'],
    expiresAt: '2027-03-01T00:00:00.000Z',
    lastUsedAt: '2026-12-08T10:00:00.000Z',
    lastUsedAddress: '192.168.1.10',
    createdAt: '2026-12-01T00:00:00.000Z'
  },
  {
    id: 'apiTokenId2',
    name: 'Supervision push',
    prefix: 'oibus_GhIjKl',
    scopes: ['read:config', 'operate:oibus', 'push:content'],
    expiresAt: null,
    lastUsedAt: null,
    lastUsedAddress: null,
    createdAt: '2026-11-01T00:00:00.000Z'
  }
];

const userSessionList: Array<UserSessionDTO> = [
  {
    id: 'sessionId1',
    user: { id: 'id1', friendlyName: 'Admin' },
    current: true,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
    createdAt: '2026-12-14T08:00:00.000Z',
    expiresAt: '2026-12-21T08:00:00.000Z',
    lastUsedAt: '2026-12-14T09:30:00.000Z',
    lastUsedAddress: '192.168.1.10'
  },
  {
    id: 'sessionId2',
    user: { id: 'id1', friendlyName: 'Admin' },
    current: false,
    userAgent: null,
    createdAt: '2026-12-13T08:00:00.000Z',
    expiresAt: '2026-12-20T08:00:00.000Z',
    lastUsedAt: null,
    lastUsedAddress: '10.0.0.5'
  }
];

const customTransformerList: Array<CustomTransformerDTO> = [
  {
    id: 'transformerId1',
    type: 'custom',
    name: 'my transformer 1',
    description: 'description',
    inputType: 'record-list',
    outputType: 'file',
    customCode: 'console.log("Hello World");',
    language: 'javascript',
    timeout: 2000,
    maxInputSize: 64,
    manifest: {
      type: 'object',
      key: 'transformers.options',
      translationKey: '',
      attributes: [],
      enablingConditions: [],
      validators: [],
      displayProperties: {
        visible: true,
        wrapInBox: false
      }
    },
    createdAt: '2020-03-15T00:00:00.000Z',
    updatedAt: '2020-03-20T00:00:00.000Z',
    createdBy: {
      id: 'admin',
      friendlyName: 'Admin'
    },
    updatedBy: {
      id: 'admin',
      friendlyName: 'Admin'
    }
  },
  {
    id: 'transformerId2',
    type: 'custom',
    name: 'my transformer 2',
    description: 'description',
    inputType: 'file',
    outputType: 'file',
    customCode: 'console.log("Hello World");',
    language: 'javascript',
    timeout: 2000,
    maxInputSize: 64,
    manifest: {
      type: 'object',
      key: 'transformers.options',
      translationKey: '',
      attributes: [],
      enablingConditions: [],
      validators: [],
      displayProperties: {
        visible: true,
        wrapInBox: false
      }
    },
    createdAt: '2020-03-15T00:00:00.000Z',
    updatedAt: '2020-03-20T00:00:00.000Z',
    createdBy: {
      id: 'admin',
      friendlyName: 'Admin'
    },
    updatedBy: {
      id: 'admin',
      friendlyName: 'Admin'
    }
  }
];

const transformerCommand: CustomTransformerCommandDTO = {
  type: 'custom',
  name: 'my new transformer',
  description: 'description',
  inputType: 'record-list',
  outputType: 'file',
  customCode: 'console.log("Hello World");',
  language: 'javascript',
  timeout: 2000,
  maxInputSize: 64,
  customManifest: {
    type: 'object',
    key: 'transformers.options',
    translationKey: '',
    attributes: [],
    enablingConditions: [],
    validators: [],
    displayProperties: {
      visible: true,
      wrapInBox: false
    }
  }
};

const engineCommand: EngineSettingsCommandDTO = {
  general: {
    name: 'updated OIBus',
    description: 'updated description'
  },
  auditRetentionDuration: null,
  metricsRetentionDuration: null,
  webServer: {
    port: 2223,
    authTokenDuration: '7d'
  },
  proxyServer: {
    enabled: true,
    port: 9000,
    forward: {
      enabled: false,
      url: null,
      username: null,
      password: null
    },
    username: null,
    password: null
  },
  transformation: { largeFileSize: 16, maxConcurrentLargeFiles: 2, maxConcurrentCustomTransformers: 3, customTransformerMemory: 256 },
  logger: {
    auditRetentionDuration: 90,
    metricsRetentionDuration: 30,
    console: {
      level: 'silent'
    },
    file: {
      level: 'info',
      maxFileSize: 50,
      numberOfFiles: 5
    },
    database: {
      level: 'info',
      retention: { error: 90, info: 30, debug: 7, trace: 1 }
    },
    loki: {
      level: 'silent',
      interval: 60,
      address: '',
      certificateValidation: 'standard',
      trustedCertificateId: null,
      username: '',
      password: ''
    },
    oia: {
      level: 'silent',
      interval: 10
    },
    syslog: {
      level: 'silent',
      host: '',
      port: 514,
      protocol: 'udp4'
    }
  }
};

const engineGeneralCommand: EngineGeneralCommandDTO = {
  name: 'updated OIBus',
  description: 'updated description'
};

const engineTransformationCommand: EngineTransformationCommandDTO = {
  largeFileSize: 32,
  maxConcurrentLargeFiles: 4,
  maxConcurrentCustomTransformers: 6,
  customTransformerMemory: 512
};

/**
 * The security warnings of the engine: the web server serving HTTPS with the self-signed certificate OIBus generates at its
 * first start, and the proxy server serving HTTP, a warning the user ignores
 */
const securityWarnings: Array<SecurityWarningDTO> = [
  {
    warning: 'web-server-self-signed',
    certificateId: 'web-server-certificate',
    certificateName: 'OIBus web server',
    connector: null,
    ignored: false
  },
  { warning: 'proxy-server-http', certificateId: null, certificateName: null, connector: null, ignored: true }
];

const engineWebServerCommand: EngineWebServerCommandDTO = {
  port: 3333,
  authTokenDuration: '1d'
};

const engineProxyCommand: EngineProxyCommandDTO = {
  enabled: true,
  port: 9000,
  forward: {
    enabled: false,
    url: null,
    username: null,
    password: null
  },
  username: null,
  password: null
};

const engineLoggerCommand: EngineLoggerCommandDTO = {
  auditRetentionDuration: 90,
  metricsRetentionDuration: 30,
  console: {
    level: 'silent'
  },
  file: {
    level: 'info',
    maxFileSize: 50,
    numberOfFiles: 5
  },
  database: {
    level: 'info',
    retention: { error: 90, info: 30, debug: 7, trace: 1 }
  },
  loki: {
    level: 'silent',
    interval: 60,
    address: '',
    username: '',
    password: ''
  },
  oia: {
    level: 'silent',
    interval: 10
  },
  syslog: {
    level: 'silent',
    host: '',
    port: 514,
    protocol: 'udp4'
  }
};

const engineMetrics: EngineMetrics = {
  metricsStart: '2020-01-01T00:00:00.000',
  processCpuUsageInstant: 0,
  processCpuUsageAverage: 2e-7,
  processUptime: 10000,
  freeMemory: 2000000,
  totalMemory: 16000000,
  minRss: 5,
  currentRss: 5,
  maxRss: 5,
  minHeapTotal: 5,
  currentHeapTotal: 5,
  maxHeapTotal: 5,
  minHeapUsed: 5,
  currentHeapUsed: 5,
  maxHeapUsed: 5,
  minExternal: 5,
  currentExternal: 5,
  maxExternal: 5,
  minArrayBuffers: 5,
  currentArrayBuffers: 5,
  maxArrayBuffers: 5
};

/** North 1 takes the data of South 1 and South 3, and of the OIBus API */
const dataFlow: Array<DataFlowLinkDTO> = [
  {
    northId: 'northId1',
    sourceType: 'south',
    southId: 'southId1',
    transformers: [{ id: 'record-list-to-oianalytics', type: 'standard', functionName: 'record-list-to-oianalytics' }],
    itemCount: 2
  },
  {
    northId: 'northId1',
    sourceType: 'south',
    southId: 'southId3',
    transformers: [
      { id: 'record-list-to-oianalytics', type: 'standard', functionName: 'record-list-to-oianalytics' },
      { id: 'customTransformerId1', type: 'custom', name: 'My transformer' }
    ],
    itemCount: 5
  },
  {
    northId: 'northId1',
    sourceType: 'oibus-api',
    southId: null,
    transformers: [{ id: 'file-to-file', type: 'standard', functionName: 'file-to-file' }],
    itemCount: null
  }
];

const oIBusInfo: OIBusInfo = {
  version: '3.4.9',
  launcherVersion: '3.4.9',
  oibusName: 'OIBus',
  oibusId: 'oibusId1',
  dataDirectory: 'data-directory',
  binaryDirectory: 'binary-directory',
  processId: 'pid',
  hostname: 'host name',
  runningUser: 'oibus',
  operatingSystem: 'win',
  architecture: 'x64',
  platform: 'Windows Server',
  ignoreIpFilters: false,
  ignoreRemoteUpdate: false
};

const registrationCompleted: RegistrationSettingsDTO = {
  id: 'registrationId1',
  createdBy: {
    id: '',
    friendlyName: ''
  },
  updatedBy: {
    id: '',
    friendlyName: ''
  },
  createdAt: '',
  updatedAt: '',
  host: 'http://localhost:4200',
  activationCode: '123ABC',
  status: 'REGISTERED',
  activationDate: '2020-03-20T00:00:00.000Z',
  activationExpirationDate: '2020-03-15T00:00:00.000Z',
  checkUrl: '',
  proxy: {
    enabled: false,
    url: null,
    username: null,
    password: '',
    certificateValidation: 'standard',
    trustedCertificateId: null
  },
  useApiGateway: false,
  apiGatewayHeaderKey: null,
  apiGatewayBaseEndpoint: null,
  certificateValidation: 'standard',
  trustedCertificateId: null,
  commandRefreshInterval: 10,
  commandRetryInterval: 5,
  messageRetryInterval: 5,
  commandPermissions: {
    updateVersion: true,
    operate: true,
    configureEngine: true,
    configureDataFlow: true,
    manageCertificates: true,
    configureCustomCode: true,
    manageAccess: true,
    manageRegistration: true,
    connectToDataSources: true,
    manageCache: true,
    diagnostics: true,
    setpoint: true
  },
  partialCommandPermissions: []
};

const registrationCommand: RegistrationSettingsCommandDTO = {
  host: 'http://localhost:4200',
  certificateValidation: 'standard',
  trustedCertificateId: null,
  proxy: { enabled: false },
  useApiGateway: false,
  apiGatewayHeaderKey: null,
  apiGatewayHeaderValue: null,
  apiGatewayBaseEndpoint: null,
  commandRefreshInterval: 10,
  commandRetryInterval: 5,
  messageRetryInterval: 5,
  commandPermissions: {
    updateVersion: true,
    operate: true,
    configureEngine: true,
    configureDataFlow: true,
    manageCertificates: true,
    configureCustomCode: true,
    manageAccess: true,
    manageRegistration: true,
    connectToDataSources: true,
    manageCache: true,
    diagnostics: true,
    setpoint: true
  }
};

const oIBusCommandList: Array<OIBusCommandDTO> = [
  {
    id: 'commandId1',
    type: 'update-version',
    status: 'RUNNING',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok',
    targetVersion: '3.4.9',
    commandContent: {
      version: 'v3.5.0-beta',
      assetId: 'assetId',
      assetSha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      backupFolders: 'cache/*',
      updateLauncher: false
    }
  },
  {
    id: 'commandId2',
    type: 'update-engine-general',
    status: 'RETRIEVED',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok',
    targetVersion: '3.4.9',
    commandContent: {
      name: 'updated OIBus',
      description: 'updated description'
    }
  },
  {
    id: 'commandId3',
    type: 'restart-engine',
    status: 'RETRIEVED',
    targetVersion: '3.4.9',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok'
  },
  {
    id: 'commandId4',
    type: 'update-scan-mode',
    status: 'RETRIEVED',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok',
    scanModeId: 'scanModeId1',
    targetVersion: '3.4.9',
    commandContent: {
      name: 'my new scan mode',
      description: 'another scan mode',
      type: 'cron',
      cron: '0 * * * * *',
      interval: null,
      activationWindow: null
    }
  },
  {
    id: 'commandId5',
    type: 'update-south',
    status: 'RETRIEVED',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok',
    southConnectorId: 'southId1',
    targetVersion: '3.4.9',
    commandContent: {
      name: 'South 1',
      type: 'folder-scanner',
      description: 'my folder scanner',
      enabled: true,
      settings: {
        inputFolder: 'input',
        username: null,
        password: null,
        domain: null
      },
      items: [
        {
          id: 'newSouthItemFromConnectorId',
          name: 'my new item from south connector',
          description: null,
          enabled: true,
          settings: {
            regex: '*',
            minAge: 100,
            preserveFiles: true,
            ignoreModifiedDate: false,
            maxFiles: 0,
            maxSize: 0,
            recursive: false
          },
          scanModeId: 'scanModeId2',
          scanModeName: null,
          groupId: null,
          groupName: null,
          maxReadInterval: null,
          readDelay: null,
          startTimeOffset: 0,
          endTimeOffset: 0,
          recoveryStrategy: null,
          emptyIntervalStrategy: null,
          cachingStrategy: null,
          thresholdType: null,
          threshold: null,
          rangeLow: null,
          rangeHigh: null,
          maxCachingInterval: null
        }
      ],
      groups: [],
      configurationWorkflows: []
    }
  },
  {
    id: 'commandId6',
    type: 'update-north',
    status: 'RETRIEVED',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok',
    northConnectorId: 'northId1',
    targetVersion: '3.4.9',
    commandContent: {
      name: 'North 1',
      type: 'file-writer',
      description: 'my file writer',
      enabled: true,
      settings: {
        outputFolder: 'output-folder',
        username: null,
        password: null,
        domain: null
      },
      caching: {
        trigger: {
          scanModeId: 'scanModeId1',
          scanModeName: null,
          numberOfElements: 1000,
          numberOfFiles: 1
        },
        throttling: {
          runMinDelay: 200,
          maxSize: 30,
          maxNumberOfElements: 10000,
          maxQueuedContents: 100,
          maxQueuedContentSize: 64
        },
        error: {
          retryInterval: 1000,
          retryCount: 3,
          retentionDuration: 24,
          maxSize: 0
        },
        archive: {
          enabled: false,
          retentionDuration: 0,
          maxSize: 0
        }
      },
      transformers: [
        {
          id: 'northTransformerId4',
          transformerId: 'transformerId1',
          options: {},
          source: {
            type: 'south',
            southId: 'southId1',
            items: [
              {
                id: 'southItemId1',
                name: 'item1',
                enabled: true
              }
            ]
          }
        },
        {
          id: 'northTransformerId5',
          transformerId: 'transformerId2',
          options: {},
          source: {
            type: 'oibus-api',
            dataSourceId: 'dataSourceId'
          }
        }
      ]
    }
  },
  {
    id: 'commandId7',
    type: 'delete-scan-mode',
    status: 'RETRIEVED',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok',
    scanModeId: 'scanModeId1',
    targetVersion: '3.4.9'
  },
  {
    id: 'commandId8',
    type: 'delete-south',
    status: 'RETRIEVED',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok',
    southConnectorId: 'southId1',
    targetVersion: '3.4.9'
  },
  {
    id: 'commandId9',
    type: 'delete-north',
    status: 'RETRIEVED',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok',
    northConnectorId: 'northId1',
    targetVersion: '3.4.9'
  },
  {
    id: 'commandId10',
    type: 'create-scan-mode',
    status: 'RETRIEVED',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok',
    targetVersion: '3.4.9',
    commandContent: {
      name: 'my new scan mode',
      description: 'another scan mode',
      type: 'cron',
      cron: '0 * * * * *',
      interval: null,
      activationWindow: null
    }
  },
  {
    id: 'commandId11',
    type: 'create-south',
    status: 'RETRIEVED',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok',
    targetVersion: '3.4.9',
    southConnectorId: null,
    commandContent: {
      name: 'South 1',
      type: 'folder-scanner',
      description: 'my folder scanner',
      enabled: true,
      settings: {
        inputFolder: 'input',
        username: null,
        password: null,
        domain: null
      },
      items: [
        {
          id: 'newSouthItemFromConnectorId',
          name: 'my new item from south connector',
          description: null,
          enabled: true,
          settings: {
            regex: '*',
            minAge: 100,
            preserveFiles: true,
            ignoreModifiedDate: false,
            maxFiles: 0,
            maxSize: 0,
            recursive: false
          },
          scanModeId: 'scanModeId2',
          scanModeName: null,
          groupId: null,
          groupName: null,
          maxReadInterval: null,
          readDelay: null,
          startTimeOffset: 0,
          endTimeOffset: 0,
          recoveryStrategy: null,
          emptyIntervalStrategy: null,
          cachingStrategy: null,
          thresholdType: null,
          threshold: null,
          rangeLow: null,
          rangeHigh: null,
          maxCachingInterval: null
        }
      ],
      groups: [],
      configurationWorkflows: []
    }
  },
  {
    id: 'commandId12',
    type: 'create-north',
    status: 'RETRIEVED',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok',
    targetVersion: '3.4.9',
    northConnectorId: null,
    commandContent: {
      name: 'North 1',
      type: 'file-writer',
      description: 'my file writer',
      enabled: true,
      settings: {
        outputFolder: 'output-folder',
        username: null,
        password: null,
        domain: null
      },
      caching: {
        trigger: {
          scanModeId: 'scanModeId1',
          scanModeName: null,
          numberOfElements: 1000,
          numberOfFiles: 1
        },
        throttling: {
          runMinDelay: 200,
          maxSize: 30,
          maxNumberOfElements: 10000,
          maxQueuedContents: 100,
          maxQueuedContentSize: 64
        },
        error: {
          retryInterval: 1000,
          retryCount: 3,
          retentionDuration: 24,
          maxSize: 0
        },
        archive: {
          enabled: false,
          retentionDuration: 0,
          maxSize: 0
        }
      },
      transformers: [
        {
          id: 'northTransformerId4',
          transformerId: 'transformerId1',
          options: {},
          source: {
            type: 'south',
            southId: 'southId1',
            items: [
              {
                id: 'southItemId1',
                name: 'item1',
                enabled: true
              }
            ]
          }
        },
        {
          id: 'northTransformerId5',
          transformerId: 'transformerId2',
          options: {},
          source: {
            type: 'oibus-api',
            dataSourceId: 'dataSourceId'
          }
        }
      ]
    }
  },
  {
    id: 'commandId13',
    type: 'restart-engine',
    status: 'RETRIEVED',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok',
    targetVersion: '3.4.9'
  },
  {
    id: 'commandId14',
    type: 'restart-engine',
    status: 'RETRIEVED',
    targetVersion: '3.4.9',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok'
  },
  {
    id: 'commandId15',
    type: 'create-or-update-south-items-from-csv',
    status: 'RETRIEVED',
    targetVersion: '3.4.9',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok',
    southConnectorId: 'southId1',
    commandContent: {
      deleteItemsNotPresent: false,
      csvContent: '',
      delimiter: ','
    }
  },
  {
    id: 'newCommandId16',
    type: 'update-registration-settings',
    status: 'RETRIEVED',
    targetVersion: '3.4.9',
    ack: false,
    retrievedDate: '2020-03-15T00:00:00.000Z',
    completedDate: '',
    result: 'ok',
    commandContent: {
      commandRefreshInterval: 15,
      commandRetryInterval: 5,
      messageRetryInterval: 5,
      commandPermissions: registrationCompleted.commandPermissions
    }
  }
];

/** The host key of an SFTP server */
const sshHostKeyIdentity: ServerIdentity & { details: SshHostKeyServerIdentityDetails } = {
  type: 'ssh-host-key',
  fingerprint: 'SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s',
  details: { keyType: 'ssh-ed25519', publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl' }
};

/** Another host key: the one trusted before the server changed it */
const otherSshHostKeyIdentity: ServerIdentity & { details: SshHostKeyServerIdentityDetails } = {
  type: 'ssh-host-key',
  fingerprint: 'SHA256:Lrr0bxlNnSFwVd2k9rXc0DbW6Ys3QUdkb1cR1Zx4QpA',
  details: { keyType: 'ssh-rsa', publicKey: 'ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC7' }
};

/** The self-signed certificate of an OPC UA server, valid now */
const x509Identity: ServerIdentity & { details: X509ServerIdentityDetails } = {
  type: 'x509',
  fingerprint: 'AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89',
  details: {
    subject: 'CN=My OPC UA Server\nO=Optimistik',
    issuer: 'CN=My OPC UA Server\nO=Optimistik',
    serialNumber: '5E2A0C',
    validFrom: '2020-01-01T00:00:00.000Z',
    validTo: '2099-01-01T00:00:00.000Z',
    uris: ['urn:my-server:UA:Server'],
    dnsNames: ['my-server.local'],
    ipAddresses: ['192.168.0.10'],
    selfSigned: true,
    certificate: '-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIUXiozCQ==\n-----END CERTIFICATE-----'
  }
};

/** The renewed certificate of the same server */
const otherX509Identity: ServerIdentity & { details: X509ServerIdentityDetails } = {
  type: 'x509',
  fingerprint: '01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF',
  details: { ...x509Identity.details, serialNumber: '5E2A0D', validFrom: '2026-01-01T00:00:00.000Z' }
};

const trustedSshHostKeyIdentity: TrustedServerIdentityDTO = {
  ...sshHostKeyIdentity,
  certificateId: 'hostKeyId',
  certificateName: 'SFTP server',
  trustedBy: { id: 'user1', friendlyName: 'Admin' },
  trustedAt: '2026-01-01T00:00:00.000Z'
};

const trustedOtherSshHostKeyIdentity: TrustedServerIdentityDTO = {
  ...otherSshHostKeyIdentity,
  certificateId: 'otherHostKeyId',
  certificateName: 'Former SFTP server',
  trustedBy: { id: 'user1', friendlyName: 'Admin' },
  trustedAt: '2026-01-01T00:00:00.000Z'
};

const trustedX509Identity: TrustedServerIdentityDTO = {
  ...x509Identity,
  certificateId: 'certificateId',
  certificateName: 'OPC UA server',
  trustedBy: { id: 'user1', friendlyName: 'Admin' },
  trustedAt: '2026-01-01T00:00:00.000Z'
};

const presentedUnknown: PresentedServerIdentity = { identity: sshHostKeyIdentity, status: 'unknown' };

const presentedChanged: PresentedServerIdentity = { identity: sshHostKeyIdentity, status: 'changed' };

const presentedTrusted: PresentedServerIdentity = { identity: sshHostKeyIdentity, status: 'trusted' };

/** No identity trusted nor refused */
const noServerTrust: ServerTrustStateDTO = { identity: null, pending: null };

const trustedServerTrust: ServerTrustStateDTO = { identity: trustedSshHostKeyIdentity, pending: null };

/** The connector refused the identity of its server, none being trusted yet */
const unknownRefusedServerTrust: ServerTrustStateDTO = { identity: null, pending: presentedUnknown };

/** The connector refused the identity of its server, another one being trusted */
const changedRefusedServerTrust: ServerTrustStateDTO = {
  identity: trustedOtherSshHostKeyIdentity,
  pending: presentedChanged
};

/** What refuses its server until a user reviews its identity, one of each */
const serverIdentityReviews: Array<ServerIdentityReviewDTO> = [
  { type: 'south', id: 'southId1', name: 'South 1', side: null, status: 'unknown' },
  { type: 'north', id: 'northId1', name: 'North 1', side: null, status: 'changed' },
  { type: 'history-query', id: 'historyId1', name: 'History 1', side: 'south', status: 'unknown' },
  { type: 'history-query', id: 'historyId1', name: 'History 1', side: 'north', status: 'unknown' },
  { type: 'registration', id: null, name: null, side: null, status: 'unknown' }
];

const METRICS_START = '2026-01-01T00:00:00.000Z';
const METRICS_PERIOD_2 = '2026-01-01T00:10:00.000Z';
const METRICS_END = '2026-01-01T00:20:00.000Z';

const engineMetricsPeriod: EngineMetricsPeriodDTO = {
  periodStart: METRICS_START,
  samples: 60,
  cpuAverage: 0.12,
  cpuMax: 0.4,
  systemCpuAverage: 0.3,
  systemCpuMax: 0.6,
  loadAverage: 1.2,
  eventLoopUtilization: 0.05,
  eventLoopDelayP99: 12,
  eventLoopDelayMax: 40,
  gcCount: 20,
  gcDuration: 35,
  rssAverage: 150_000_000,
  rssMax: 160_000_000,
  heapTotalAverage: 90_000_000,
  heapTotalMax: 95_000_000,
  heapUsedAverage: 60_000_000,
  heapUsedMax: 70_000_000,
  freeMemory: 4_000_000_000,
  totalMemory: 16_000_000_000,
  diskFree: 100_000_000_000,
  diskTotal: 500_000_000_000,
  configDatabaseSize: 1_000_000,
  cacheDatabaseSize: 2_000_000,
  logsDatabaseSize: 30_000_000,
  metricsDatabaseSize: 10_000_000,
  uptime: 3600,
  activeResources: 25,
  oiaLastContact: null,
  oiaRequests: null,
  oiaFailedRequests: null,
  oiaPendingMessages: null,
  oiaPendingCommands: null
};

const southMetricsPeriod: SouthMetricsPeriodDTO = {
  southId: 'southId1',
  periodStart: METRICS_START,
  valuesRetrieved: 6000,
  filesRetrieved: 0,
  runCount: 60,
  runFailures: 1,
  runDurationMax: 250,
  lastRetrieval: '2026-01-01T00:09:50.000Z',
  newestValueTimestamp: '2026-01-01T00:09:45.000Z',
  disconnections: 0,
  connectedDuration: 600_000
};

const northMetricsPeriod: NorthMetricsPeriodDTO = {
  northId: 'northId1',
  periodStart: METRICS_START,
  runCount: 10,
  runDurationMax: 120,
  contentsSent: 20,
  elementsSent: 6000,
  bytesSent: 400_000,
  sendFailures: 0,
  contentsArchived: 0,
  deliveryDelayCount: 20,
  deliveryDelayAverage: 1500,
  deliveryDelayMax: 3000,
  disconnections: 0,
  connectedDuration: 600_000,
  contentsWaiting: 2,
  oldestContentAge: 2000,
  contentsToTransform: 3,
  cacheSize: 50_000,
  errorSize: 0,
  archiveSize: 0
};

const historyQueryMetricsPeriod: HistoryQueryMetricsPeriodDTO = {
  historyQueryId: 'historyId1',
  periodStart: METRICS_START,
  status: 'RUNNING',
  running: true,
  progress: 0.25,
  valuesRetrieved: 50_000,
  filesRetrieved: 0,
  newestValueTimestamp: '2025-03-01T00:00:00.000Z',
  southDisconnections: 0,
  northDisconnections: 0,
  northRunCount: 10,
  northRunDurationMax: 300,
  contentsSent: 10,
  elementsSent: 50_000,
  bytesSent: 2_000_000,
  sendFailures: 0,
  contentsArchived: 0,
  deliveryDelayCount: 10,
  deliveryDelayAverage: 800,
  deliveryDelayMax: 1200,
  contentsWaiting: 1,
  oldestContentAge: 500,
  cacheSize: 100_000,
  errorSize: 0,
  archiveSize: 0
};

/** Two periods of 10 minutes of the metrics history */
const metricsHistory = {
  engine: {
    start: METRICS_START,
    end: METRICS_END,
    bucketDuration: 600_000,
    periods: [engineMetricsPeriod, { ...engineMetricsPeriod, periodStart: METRICS_PERIOD_2, cpuAverage: 0.2 }]
  } satisfies MetricsHistoryDTO<EngineMetricsPeriodDTO>,
  logCounts: {
    start: METRICS_START,
    end: METRICS_END,
    bucketDuration: 600_000,
    periods: [
      { periodStart: METRICS_START, scopeType: 'south', scopeId: 'southId1', scopeName: 'South 1', warnCount: 2, errorCount: 1 },
      { periodStart: METRICS_START, scopeType: 'internal', scopeId: '', scopeName: null, warnCount: 1, errorCount: 0 },
      { periodStart: METRICS_PERIOD_2, scopeType: 'south', scopeId: 'southId1', scopeName: 'South 1', warnCount: 0, errorCount: 3 }
    ]
  } satisfies MetricsHistoryDTO<LogCountsPeriodDTO>,
  south: {
    start: METRICS_START,
    end: METRICS_END,
    bucketDuration: 600_000,
    periods: [
      southMetricsPeriod,
      { ...southMetricsPeriod, southId: 'southId2', valuesRetrieved: 100, filesRetrieved: 3 },
      { ...southMetricsPeriod, periodStart: METRICS_PERIOD_2, valuesRetrieved: 3000 }
    ]
  } satisfies MetricsHistoryDTO<SouthMetricsPeriodDTO>,
  north: {
    start: METRICS_START,
    end: METRICS_END,
    bucketDuration: 600_000,
    periods: [northMetricsPeriod, { ...northMetricsPeriod, periodStart: METRICS_PERIOD_2, contentsWaiting: 0, cacheSize: 0 }]
  } satisfies MetricsHistoryDTO<NorthMetricsPeriodDTO>,
  historyQueries: {
    start: METRICS_START,
    end: METRICS_END,
    bucketDuration: 600_000,
    periods: [historyQueryMetricsPeriod, { ...historyQueryMetricsPeriod, periodStart: METRICS_PERIOD_2, progress: 0.5 }]
  } satisfies MetricsHistoryDTO<HistoryQueryMetricsPeriodDTO>
};

const testData = {
  constants: { dates: { DATE_1, DATE_2 } },
  south: {
    manifest: southManifest,
    list: southList,
    listLight: southListLight,
    command: southCommand,
    itemCommand: southItemCommand,
    metrics: southMetrics
  },
  north: { manifest: northManifest, list: northList, listLight: northListLight, command: northCommand, metrics: northMetrics },
  historyQueries: {
    list: historyQueryList,
    listLight: historyQueryListLight,
    command: historyQueryCommand,
    itemCommand: historyQueryItemCommand,
    metrics: historyQueryMetrics
  },
  scanMode: { list: scanModeList, command: scanModeCommand },
  certificates: {
    list: certificateList,
    store: certificateStore,
    command: certificateCommand,
    authorities: certificateAuthorities,
    revokedAuthority
  },
  users: { list: userList, command: userCommand },
  apiTokens: { list: apiTokenList },
  userSessions: { list: userSessionList },
  transformers: { customList: customTransformerList, command: transformerCommand },
  engine: {
    command: engineCommand,
    generalCommand: engineGeneralCommand,
    webServerCommand: engineWebServerCommand,
    transformationCommand: engineTransformationCommand,
    proxyCommand: engineProxyCommand,
    loggerCommand: engineLoggerCommand,
    metrics: engineMetrics,
    dataFlow,
    oIBusInfo,
    securityWarnings
  },
  oIAnalytics: {
    registration: { completed: registrationCompleted, command: registrationCommand },
    commands: { oIBusList: oIBusCommandList }
  },
  metricsHistory,
  serverTrust: {
    identities: {
      sshHostKey: sshHostKeyIdentity,
      otherSshHostKey: otherSshHostKeyIdentity,
      x509: x509Identity,
      otherX509: otherX509Identity
    },
    trustedIdentities: {
      sshHostKey: trustedSshHostKeyIdentity,
      otherSshHostKey: trustedOtherSshHostKeyIdentity,
      x509: trustedX509Identity
    },
    presented: { unknown: presentedUnknown, changed: presentedChanged, trusted: presentedTrusted },
    reviews: serverIdentityReviews,
    states: {
      none: noServerTrust,
      trusted: trustedServerTrust,
      unknownRefused: unknownRefusedServerTrust,
      changedRefused: changedRefusedServerTrust
    }
  }
};

export default testData;
