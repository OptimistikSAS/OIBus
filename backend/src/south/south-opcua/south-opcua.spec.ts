import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import Stream from 'node:stream';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import { DateTime } from 'luxon';
import {
  AggregateFunction,
  AttributeIds,
  ClientMonitoredItem,
  ClientSession,
  ClientSubscription,
  DataType,
  HistoryReadRequest,
  MessageSecurityMode,
  NodeClass,
  NodeId,
  SecurityPolicy,
  StatusCodes,
  TimestampsToReturn,
  UserTokenType
} from 'node-opcua';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type { SouthItemSettings, SouthOPCUAItemSettings, SouthOPCUASettings } from '../../../shared/model/connector/south-settings.model';
import { SouthConnectorExploreEntry } from '../../../shared/model/domain/south-connector.model';

import HistoryQueryStoppedError from '../../engine/history-query-stopped-error';
import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import nodeOPCUAMock from '../../tests/__mocks__/node-opcua.mock';
import SouthCacheRepositoryMock from '../../tests/__mocks__/repository/cache/south-cache-repository.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { flushPromises, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type SouthOPCUAClass from './south-opcua';

const nodeRequire = createRequire(import.meta.url);

class CustomStream extends Stream {
  constructor() {
    super();
  }

  terminate() {
    return;
  }
}

describe('SouthOPCUA', () => {
  let SouthOPCUA: typeof SouthOPCUAClass;
  let south: SouthOPCUAClass;

  const logger = new PinoLogger();
  const addContentCallback: Mock<
    (southId: string, data: OIBusContent, queryTime: string, items: Array<SouthConnectorItemEntity<SouthItemSettings>>) => Promise<void>
  > = mock.fn(
    async (_southId: string, _data: OIBusContent, _queryTime: string, _items: Array<SouthConnectorItemEntity<SouthItemSettings>>) =>
      undefined
  );
  const southCacheRepository = new SouthCacheRepositoryMock() as unknown as SouthCacheRepository;

  const opcuaOptions = {
    applicationName: 'OIBus',
    clientName: 'connectorName-connectorId',
    connectionStrategy: {
      initialDelay: 1000,
      maxRetry: 1
    },
    securityMode: 1,
    securityPolicy: 'none',
    endpointMustExist: false,
    keepSessionAlive: false,
    keepPendingSessionsOnDisconnect: false,
    requestedSessionTimeout: 15000,
    clientCertificateManager: { state: 2 }
  };
  const opcuaUserIdentity = { type: 0 };

  const utilsOpcuaExports = {
    createSessionConfigs: mock.fn(() => ({ options: opcuaOptions, userIdentity: opcuaUserIdentity })),
    createOPCUASession: mock.fn(async (..._args: Array<unknown>): Promise<ClientSession> => ({}) as ClientSession),
    getHistoryReadRequest: mock.fn(() => ({ requestHeader: {} }) as unknown as HistoryReadRequest),
    getTimestamp: mock.fn(() => testData.constants.dates.FAKE_NOW),
    logMessages: mock.fn(),
    parseOPCUAValue: mock.fn((): string | null => null),
    toOPCUASecurityMode: mock.fn(() => 1),
    toOPCUASecurityPolicy: mock.fn(() => 'none')
  };

  const utilsExports = {
    delay: mock.fn(async () => undefined),
    generateIntervals: mock.fn(() => ({ intervals: [], numberOfIntervalsDone: 0 })),
    groupItemsByGroup: mock.fn((_type: unknown, items: Array<unknown>) => [items]),
    validateCronExpression: mock.fn(() => ({ expression: '' })),
    checkAge: mock.fn(() => true),
    compress: mock.fn(async () => undefined),
    convertDateTimeToInstant: mock.fn((v: unknown) => v),
    convertDelimiter: mock.fn((v: unknown) => v),
    formatInstant: mock.fn((v: unknown) => v),
    generateCsvContent: mock.fn(() => ''),
    generateFilenameForSerialization: mock.fn(() => 'filename.csv'),
    // Mirrors the real implementation in service/utils.ts — kept in sync manually since it's a
    // handful of lines and several tests assert the exact { itemId/itemName } / { groupId/groupName } shape.
    workUnitLogCtx: mock.fn((items: Array<{ id: string; name: string; group?: { id: string; name: string } | null }>) => {
      if (items.length === 0) return {};
      if (items.length === 1) return { itemId: items[0].id, itemName: items[0].name };
      const lead = items[0];
      return lead.group ? { groupId: lead.group.id, groupName: lead.group.name } : {};
    }),
    generateReplacementParameters: mock.fn(() => []),
    getErrorMessage: mock.fn((error: unknown) => {
      if (error instanceof Error) return error.message;
      if (typeof error === 'string') return error;
      if (error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
        return (error as { message: string }).message;
      }
      return String(error);
    }),
    logQuery: mock.fn(),
    persistResults: mock.fn(async () => undefined)
  };

  const cryptoExports = { ...nodeRequire('crypto'), randomUUID: mock.fn(() => 'randomUUID') };

  const readOperationLimits = mock.fn(async (_session: unknown): Promise<{ maxNodesPerRead?: number; maxNodesPerBrowse?: number }> => ({}));
  const opcuaModuleExports = {
    __esModule: true,
    ...nodeOPCUAMock,
    readOperationLimits,
    DataType,
    StatusCodes,
    SecurityPolicy,
    AttributeIds,
    UserTokenType,
    MessageSecurityMode,
    TimestampsToReturn,
    AggregateFunction,
    HistoryReadRequest,
    NodeClass
  };

  const configuration: SouthConnectorEntity<SouthOPCUASettings, SouthOPCUAItemSettings> = {
    id: 'southId',
    name: 'south',
    type: 'opcua',
    description: 'my test connector',
    enabled: true,
    settings: {
      url: 'opc.tcp://localhost:666/OPCUA/SimulationServer',
      retryInterval: 10000,
      readTimeout: 15000,
      maxParallelRun: 1,
      flushMessageTimeout: 1000,
      maxNumberOfMessages: 1000,
      authentication: {
        type: 'none'
      },
      securityMode: 'none',
      securityPolicy: 'none',
      keepSessionAlive: false
    },
    groups: [],
    items: [
      {
        id: 'id1',
        name: 'item1',
        enabled: true,
        settings: {
          nodeId: 'ns=3;s=Random',
          mode: 'ha',
          haMode: {
            aggregate: 'raw',
            resampling: 'none'
          }
        },
        scanMode: testData.scanMode.list[0],
        group: null,
        syncWithGroup: false,
        maxReadInterval: 3600,
        readDelay: 0,
        startTimeOffset: 0,
        endTimeOffset: null,
        recoveryStrategy: 'oldest',
        cachingStrategy: 'allValues',
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null,
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      },
      {
        id: 'id2',
        name: 'item2',
        enabled: true,
        settings: {
          nodeId: 'ns=3;s=Counter',
          mode: 'ha',
          haMode: {
            aggregate: 'raw',
            resampling: 'none'
          }
        },
        scanMode: testData.scanMode.list[0],
        group: null,
        syncWithGroup: false,
        maxReadInterval: 3600,
        readDelay: 0,
        startTimeOffset: 0,
        endTimeOffset: null,
        recoveryStrategy: 'oldest',
        cachingStrategy: 'allValues',
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null,
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      },
      {
        id: 'id3',
        name: 'item3',
        enabled: true,
        settings: {
          nodeId: 'ns=3;s=Triangle',
          mode: 'ha',
          haMode: {
            aggregate: 'raw',
            resampling: 'none'
          }
        },
        scanMode: testData.scanMode.list[1],
        group: null,
        syncWithGroup: false,
        maxReadInterval: 3600,
        readDelay: 0,
        startTimeOffset: 0,
        endTimeOffset: null,
        recoveryStrategy: 'oldest',
        cachingStrategy: 'allValues',
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null,
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      },
      {
        id: 'id1',
        name: 'item1',
        enabled: true,
        settings: {
          nodeId: 'ns=3;s=Random',
          mode: 'da',
          timestampOrigin: 'oibus'
        },
        scanMode: testData.scanMode.list[0],
        group: null,
        syncWithGroup: false,
        maxReadInterval: 3600,
        readDelay: 0,
        startTimeOffset: 0,
        endTimeOffset: null,
        recoveryStrategy: 'oldest',
        cachingStrategy: 'allValues',
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null,
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      },
      {
        id: 'id2',
        name: 'item2',
        enabled: true,
        settings: {
          nodeId: 'ns=3;s=Counter',
          mode: 'da',
          timestampOrigin: 'point'
        },
        scanMode: testData.scanMode.list[0],
        group: null,
        syncWithGroup: false,
        maxReadInterval: 3600,
        readDelay: 0,
        startTimeOffset: 0,
        endTimeOffset: null,
        recoveryStrategy: 'oldest',
        cachingStrategy: 'allValues',
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null,
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      },
      {
        id: 'id3',
        name: 'item3',
        enabled: true,
        settings: {
          nodeId: 'ns=3;s=Triangle',
          mode: 'da',
          timestampOrigin: 'server'
        },
        scanMode: testData.scanMode.list[1],
        group: null,
        syncWithGroup: false,
        maxReadInterval: 3600,
        readDelay: 0,
        startTimeOffset: 0,
        endTimeOffset: null,
        recoveryStrategy: 'oldest',
        cachingStrategy: 'allValues',
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null,
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      }
    ],
    createdBy: '',
    updatedBy: '',
    createdAt: '',
    updatedAt: ''
  };

  before(() => {
    mockModule(nodeRequire, 'node-opcua', opcuaModuleExports);
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, '../../service/utils-opcua', utilsOpcuaExports);
    mockModule(nodeRequire, 'crypto', cryptoExports);
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => logger) },
      default: class {}
    });

    SouthOPCUA = reloadModule<{ default: typeof SouthOPCUAClass }>(nodeRequire, './south-opcua').default;
  });

  beforeEach(() => {
    addContentCallback.mock.resetCalls();
    for (const fn of [logger.trace, logger.debug, logger.info, logger.warn, logger.error]) {
      (fn as ReturnType<typeof mock.fn>).mock.resetCalls();
    }
    utilsOpcuaExports.createSessionConfigs.mock.resetCalls();
    utilsOpcuaExports.getHistoryReadRequest.mock.resetCalls();
    utilsOpcuaExports.getTimestamp.mock.resetCalls();
    utilsOpcuaExports.logMessages.mock.resetCalls();
    utilsOpcuaExports.parseOPCUAValue.mock.resetCalls();
    utilsOpcuaExports.toOPCUASecurityMode.mock.resetCalls();
    utilsOpcuaExports.toOPCUASecurityPolicy.mock.resetCalls();
    cryptoExports.randomUUID.mock.resetCalls();
    nodeOPCUAMock.resolveNodeId.mock.resetCalls();
    readOperationLimits.mock.resetCalls();
    readOperationLimits.mock.mockImplementation(async () => ({}));
    // Reset the mock implementations to defaults
    utilsOpcuaExports.createSessionConfigs.mock.mockImplementation(() => ({ options: opcuaOptions, userIdentity: opcuaUserIdentity }));
    utilsOpcuaExports.getHistoryReadRequest.mock.mockImplementation(() => ({ requestHeader: {} }) as unknown as HistoryReadRequest);
    utilsOpcuaExports.getTimestamp.mock.mockImplementation(() => testData.constants.dates.FAKE_NOW);
    utilsOpcuaExports.parseOPCUAValue.mock.mockImplementation(() => null);
    cryptoExports.randomUUID.mock.mockImplementation(() => 'randomUUID');
    nodeOPCUAMock.resolveNodeId.mock.mockImplementation((nodeId: unknown) => nodeId);
    nodeOPCUAMock.OPCUAClient.create.mock.resetCalls();
    nodeOPCUAMock.OPCUAClient.create.mock.mockImplementation(() => null as unknown);
    (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.resetCalls();
    (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(() => new Map());
    (southCacheRepository.saveItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.resetCalls();
    (southCacheRepository.saveItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(() => undefined);

    mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: new Date(testData.constants.dates.FAKE_NOW) });
    south = new SouthOPCUA(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should be properly initialized', async () => {
    const connectMock = mock.fn(async () => undefined);
    const createSessionMock = mock.fn(async (): Promise<ClientSession> => ({}) as ClientSession);
    south.connect = connectMock;
    south.createSession = createSessionMock;
    await south.start();
    await south.start();
    // createSession should not be called right after starting, because
    // it will be eventually called when the first session is needed.
    // The cert is loaded inside createSession (not in start) so we don't assert here.
    assert.strictEqual(createSessionMock.mock.calls.length, 0);
    assert.strictEqual(connectMock.mock.calls.length, 2);
  });

  it('should properly connect', async () => {
    const mockedSession = {} as unknown as ClientSession;
    const createSessionMock = mock.fn(async () => mockedSession);
    const disconnectMock = mock.fn(async () => undefined);
    south.createSession = createSessionMock;
    south.disconnect = disconnectMock;
    south['reconnectTimeout'] = setTimeout(() => null);
    south['flushTimeout'] = setTimeout(() => null);
    await south.connect();
    // A single shared session is created — reused by both queries and, if the connector has
    // subscription-mode items, the subscription itself (see subscribe()).
    assert.strictEqual(createSessionMock.mock.calls.length, 1);
    assert.strictEqual(south['session'], mockedSession);
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
  });

  it('should properly create a real OPCUA session', async () => {
    const createdSession = { close: mock.fn(async () => undefined) };
    utilsOpcuaExports.createOPCUASession.mock.mockImplementationOnce(async () => createdSession as unknown as ClientSession);

    const session = await south.createSession();

    assert.strictEqual(session, createdSession);
    assert.strictEqual(utilsOpcuaExports.createSessionConfigs.mock.calls.length, 1);
    assert.strictEqual(utilsOpcuaExports.createOPCUASession.mock.calls.length, 1);
    assert.deepStrictEqual(utilsOpcuaExports.createOPCUASession.mock.calls[0].arguments, [
      configuration.settings.url,
      opcuaUserIdentity,
      opcuaOptions
    ]);
    assert.ok(
      (logger.info as ReturnType<typeof mock.fn>).mock.calls.some(
        c => typeof c.arguments[0] === 'string' && c.arguments[0].startsWith(`Connected to OPCUA server ${configuration.settings.url}`)
      )
    );
  });

  it('should not reconnect if disconnecting', async () => {
    south.createSession = mock.fn(() => {
      throw new Error('get session error');
    });
    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;
    south['disconnecting'] = true;
    await south.connect();
    assert.strictEqual(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.filter(
        c => c.arguments[0] === 'Error while connecting to the OPCUA server: get session error'
      ).length,
      1
    );
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
  });

  it('should properly reconnect if not disconnecting', async () => {
    south.createSession = mock.fn(() => {
      throw new Error('get session error');
    });
    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;
    south['disconnecting'] = false;
    await south.connect();
    assert.strictEqual(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.filter(
        c => c.arguments[0] === 'Error while connecting to the OPCUA server: get session error'
      ).length,
      1
    );
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    // setTimeout should have been called for reconnect
  });

  it('should not schedule a reconnect after a failed connect when the connector is disabled', async () => {
    south.createSession = mock.fn(() => {
      throw new Error('get session error');
    });
    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;
    south['disconnecting'] = false;
    south['connector'].enabled = false;
    await south.connect();
    assert.strictEqual(south['reconnectTimeout'], null);
    south['connector'].enabled = true;
  });

  it('should properly disconnect', async () => {
    await south.disconnect();

    south['flushTimeout'] = setTimeout(() => null);
    south['reconnectTimeout'] = setTimeout(() => null);
    south['subscriptionWatchdog'] = setTimeout(() => null);
    const terminate = mock.fn(async () => undefined);
    const closeSession = mock.fn(async () => undefined);
    south['subscription'] = { terminate } as unknown as ClientSubscription;
    south['session'] = { close: closeSession } as unknown as ClientSession;
    south['monitoredItems'].set('someItem', {} as unknown as ClientMonitoredItem);

    await south.disconnect();
    assert.strictEqual(terminate.mock.calls.length, 1);
    assert.strictEqual(closeSession.mock.calls.length, 1);
    assert.strictEqual(south['session'], null);
    assert.strictEqual(south['subscriptionWatchdog'], null);
    assert.strictEqual(south['monitoredItems'].size, 0);
  });

  it('should properly test connection', async () => {
    const mockedClient = {
      close: mock.fn(async () => undefined),
      read: mock.fn(async () => [
        { statusCode: { value: 0 }, value: { value: 0 } }, // State = Running
        { statusCode: { value: 0 }, value: { value: 'Prosys OPC' } }, // ManufacturerName
        { statusCode: { value: 0 }, value: { value: 'OPC UA Server' } }, // ProductName
        { statusCode: { value: 0 }, value: { value: '1.2.3' } }, // SoftwareVersion
        { statusCode: { value: 0 }, value: { value: '1234' } } // BuildNumber
      ])
    };
    const createSessionMock = mock.fn(async () => mockedClient as unknown as ClientSession);
    south.createSession = createSessionMock;
    const testResult = await south.testConnection();
    assert.strictEqual(createSessionMock.mock.calls.length, 1);
    assert.strictEqual(mockedClient.read.mock.calls.length, 1);
    assert.strictEqual(mockedClient.close.mock.calls.length, 1);
    assert.strictEqual(testResult.items.length, 5);
    assert.deepStrictEqual(testResult.items[0], { key: 'State', value: 'Running' });
  });

  it('should reuse the already-open shared session for testConnection and not close it', async () => {
    const mockedClient = {
      close: mock.fn(async () => undefined),
      read: mock.fn(async () => [
        { statusCode: { value: 0 }, value: { value: 0 } },
        { statusCode: { value: 0 }, value: { value: 'Prosys OPC' } },
        { statusCode: { value: 0 }, value: { value: 'OPC UA Server' } },
        { statusCode: { value: 0 }, value: { value: '1.2.3' } },
        { statusCode: { value: 0 }, value: { value: '1234' } }
      ])
    };
    south['session'] = mockedClient as unknown as ClientSession;
    const createSessionMock = mock.fn(async () => ({}) as unknown as ClientSession);
    south.createSession = createSessionMock;

    const testResult = await south.testConnection();

    // The persistent session is reused, not replaced, and must not be closed by this call —
    // it's still owned by connect()/disconnect(), not by testConnection().
    assert.strictEqual(createSessionMock.mock.calls.length, 0);
    assert.strictEqual(mockedClient.read.mock.calls.length, 1);
    assert.strictEqual(mockedClient.close.mock.calls.length, 0);
    assert.strictEqual(south['session'], mockedClient);
    assert.strictEqual(testResult.items.length, 5);
  });

  it('should properly test connection with graceful degradation when session.read throws', async () => {
    const mockedClient = {
      close: mock.fn(async () => undefined),
      read: mock.fn(async () => {
        throw new Error('Read not supported');
      })
    };
    const createSessionMock = mock.fn(async () => mockedClient as unknown as ClientSession);
    south.createSession = createSessionMock;
    const fsMock = mock.method(fs, 'rm', async () => undefined);
    const testResult = await south.testConnection();
    assert.strictEqual(createSessionMock.mock.calls.length, 1);
    assert.strictEqual(mockedClient.read.mock.calls.length, 1);
    assert.strictEqual(mockedClient.close.mock.calls.length, 1);
    assert.deepStrictEqual(testResult, { items: [] });
    fsMock.mock.restore();
  });

  it('should skip data values with bad status codes or null values', async () => {
    const mockedClient = {
      close: mock.fn(async () => undefined),
      read: mock.fn(async () => [
        { statusCode: { value: 0 }, value: { value: 0 } }, // State Good — included (Running)
        { statusCode: { value: 0 }, value: { value: 'Prosys OPC' } }, // ManufacturerName Good — included
        { statusCode: { value: 0x80350000 }, value: { value: 'bad' } }, // ProductName Bad status — skipped
        { statusCode: { value: 0 }, value: { value: null } }, // SoftwareVersion null value — skipped
        { statusCode: { value: 0 }, value: { value: '1234' } } // BuildNumber Good — included
      ])
    };
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    const fsMock = mock.method(fs, 'rm', async () => undefined);
    const testResult = await south.testConnection();
    assert.strictEqual(testResult.items.length, 3);
    assert.deepStrictEqual(testResult.items[0], { key: 'State', value: 'Running' });
    assert.deepStrictEqual(testResult.items[1], { key: 'ManufacturerName', value: 'Prosys OPC' });
    assert.deepStrictEqual(testResult.items[2], { key: 'BuildNumber', value: '1234' });
    fsMock.mock.restore();
  });

  it('should fall back to numeric string for unknown state values', async () => {
    const mockedClient = {
      close: mock.fn(async () => undefined),
      read: mock.fn(async () => [
        { statusCode: { value: 0 }, value: { value: 99 } }, // State = unknown value not in labels
        { statusCode: { value: 0 }, value: { value: 'Prosys OPC' } },
        { statusCode: { value: 0 }, value: { value: 'OPC UA Server' } },
        { statusCode: { value: 0 }, value: { value: '1.2.3' } },
        { statusCode: { value: 0 }, value: { value: '1234' } }
      ])
    };
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    const fsMock = mock.method(fs, 'rm', async () => undefined);
    const testResult = await south.testConnection();
    assert.deepStrictEqual(testResult.items[0], { key: 'State', value: '99' });
    fsMock.mock.restore();
  });

  it('should test connection with endpoint discovery, security policies, and aggregates', async () => {
    const mockEndpointClient = {
      connect: mock.fn(async () => undefined),
      getEndpoints: mock.fn(async () => [
        {
          securityMode: MessageSecurityMode.None,
          securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#None',
          userIdentityTokens: [{ tokenType: UserTokenType.Anonymous }, { tokenType: UserTokenType.UserName }]
        },
        {
          securityMode: MessageSecurityMode.SignAndEncrypt,
          securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256',
          userIdentityTokens: [{ tokenType: UserTokenType.Certificate }]
        }
      ]),
      disconnect: mock.fn(async () => undefined)
    };
    nodeOPCUAMock.OPCUAClient.create.mock.mockImplementation(() => mockEndpointClient);

    const mockedClient = {
      close: mock.fn(async () => undefined),
      read: mock.fn(async () => [
        { statusCode: { value: 0 }, value: { value: 0 } },
        { statusCode: { value: 0 }, value: { value: 'Prosys OPC' } },
        { statusCode: { value: 0 }, value: { value: 'OPC UA Server' } },
        { statusCode: { value: 0 }, value: { value: '1.2.3' } },
        { statusCode: { value: 0 }, value: { value: '1234' } }
      ]),
      browse: mock.fn(async () => ({
        references: [{ displayName: { text: 'Average' } }, { displayName: { text: 'Minimum' } }]
      }))
    };
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    const fsMock = mock.method(fs, 'rm', async () => undefined);

    const testResult = await south.testConnection();

    assert.ok(testResult.items.some(i => i.key === 'State'));
    assert.ok(testResult.items.some(i => i.key === 'SecurityModes'));
    assert.ok(testResult.items.some(i => i.key === 'SecurityPolicies'));
    assert.ok(testResult.items.some(i => i.key === 'AuthenticationModes'));
    assert.ok(testResult.items.some(i => i.key === 'SupportedAggregates'));
    assert.strictEqual(mockEndpointClient.connect.mock.calls.length, 1);
    assert.strictEqual(mockEndpointClient.disconnect.mock.calls.length, 1);
    fsMock.mock.restore();
  });

  it('should test connection and fall back to raw values for unmapped security mode, empty policy uri, and unmapped token type', async () => {
    const mockEndpointClient = {
      connect: mock.fn(async () => undefined),
      getEndpoints: mock.fn(async () => [
        {
          securityMode: 99, // not present in SECURITY_MODE_LABELS
          securityPolicyUri: undefined,
          userIdentityTokens: [{ tokenType: 42 }] // not present in AUTH_TYPE_LABELS
        }
      ]),
      disconnect: mock.fn(async () => undefined)
    };
    nodeOPCUAMock.OPCUAClient.create.mock.mockImplementation(() => mockEndpointClient);

    const mockedClient = {
      close: mock.fn(async () => undefined),
      read: mock.fn(async () => [
        { statusCode: { value: 0 }, value: { value: 0 } },
        { statusCode: { value: 0 }, value: { value: 'Prosys OPC' } },
        { statusCode: { value: 0 }, value: { value: 'OPC UA Server' } },
        { statusCode: { value: 0 }, value: { value: '1.2.3' } },
        { statusCode: { value: 0 }, value: { value: '1234' } }
      ])
    };
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    const fsMock = mock.method(fs, 'rm', async () => undefined);

    const testResult = await south.testConnection();

    assert.ok(testResult.items.some(i => i.key === 'SecurityModes' && i.value === '99'));
    assert.ok(!testResult.items.some(i => i.key === 'SecurityPolicies'));
    assert.ok(testResult.items.some(i => i.key === 'AuthenticationModes' && i.value === '42'));
    fsMock.mock.restore();
  });

  it('should properly throw error if test fails', async () => {
    const createSessionMock = mock.fn(() => {
      throw new Error('get session error');
    });
    south.createSession = createSessionMock;
    await assert.rejects(async () => south.testConnection(), /get session error/);
    assert.strictEqual(createSessionMock.mock.calls.length, 1);
  });

  it('should properly test ha item', async () => {
    const mockedClient = { close: mock.fn(async () => undefined) };
    const createSessionMock = mock.fn(async () => mockedClient as unknown as ClientSession);
    const getDAValuesMock = mock.fn(async () => []);
    const getHAValuesMock = mock.fn(async () => ({ value: null, trackedInstant: null }));
    south.createSession = createSessionMock;
    south.getDAValues = getDAValuesMock;
    south.getHAValues = getHAValuesMock;

    const result = await south.testItem(configuration.items[0], {
      history: {
        startTime: testData.constants.dates.DATE_1,
        endTime: testData.constants.dates.DATE_2
      }
    });
    assert.deepStrictEqual(getHAValuesMock.mock.calls[0].arguments, [
      [configuration.items[0]],
      testData.constants.dates.DATE_1,
      testData.constants.dates.DATE_2,
      mockedClient,
      true
    ]);
    assert.strictEqual(nodeOPCUAMock.resolveNodeId.mock.calls.length, 0);
    assert.strictEqual(getDAValuesMock.mock.calls.length, 0);
    assert.strictEqual(createSessionMock.mock.calls.length, 1);
    assert.strictEqual(mockedClient.close.mock.calls.length, 1);
    assert.strictEqual(typeof result.connectionDuration, 'number');
    assert.strictEqual(typeof result.queryDuration, 'number');
  });

  it('should properly test da item', async () => {
    const mockedClient = { close: mock.fn(async () => undefined) };
    const createSessionMock = mock.fn(async () => mockedClient as unknown as ClientSession);
    south.createSession = createSessionMock;
    south.getDAValues = mock.fn(async () => []);
    south.getHAValues = mock.fn(async () => ({ value: null, trackedInstant: null }));

    const result = await south.testItem(configuration.items[3], { history: undefined });
    assert.deepStrictEqual(nodeOPCUAMock.resolveNodeId.mock.calls[0].arguments, [configuration.items[0].settings.nodeId]);
    assert.strictEqual(createSessionMock.mock.calls.length, 1);
    assert.strictEqual(mockedClient.close.mock.calls.length, 1);
    assert.strictEqual(typeof result.connectionDuration, 'number');
    assert.strictEqual(typeof result.queryDuration, 'number');
  });

  it('should measure connection and query durations separately for testItem', async () => {
    const mockedClient = { close: mock.fn(async () => undefined) };
    south.createSession = mock.fn(async () => {
      mock.timers.tick(50);
      return mockedClient as unknown as ClientSession;
    });
    south.getDAValues = mock.fn(async () => {
      mock.timers.tick(20);
      return [];
    });

    const result = await south.testItem(configuration.items[3], { history: undefined });

    assert.strictEqual(result.connectionDuration, 50);
    assert.strictEqual(result.queryDuration, 20);
  });

  it('should reuse the already-open shared session for testItem and not close it', async () => {
    const mockedClient = { close: mock.fn(async () => undefined) };
    south['session'] = mockedClient as unknown as ClientSession;
    const createSessionMock = mock.fn(async () => ({}) as unknown as ClientSession);
    south.createSession = createSessionMock;
    const getDAValuesMock = mock.fn(async () => []);
    south.getDAValues = getDAValuesMock;

    const result = await south.testItem(configuration.items[3], { history: undefined });

    assert.deepStrictEqual(getDAValuesMock.mock.calls[0].arguments, [
      [{ nodeId: configuration.items[3].settings.nodeId, name: configuration.items[3].name, settings: configuration.items[3].settings }],
      mockedClient,
      { itemId: configuration.items[3].id, itemName: configuration.items[3].name }
    ]);
    // The persistent session is reused, not replaced, and must not be closed by this call.
    assert.strictEqual(createSessionMock.mock.calls.length, 0);
    assert.strictEqual(mockedClient.close.mock.calls.length, 0);
    assert.strictEqual(south['session'], mockedClient);
    // No session was created, so there's nothing to attribute connection time to.
    assert.strictEqual(result.connectionDuration, 0);
  });

  it('should properly throw error if test item fails', async () => {
    const createSessionMock = mock.fn(() => {
      throw new Error('get session error');
    });
    const getDAValuesMock = mock.fn(async () => []);
    const getHAValuesMock = mock.fn(async () => ({ value: null, trackedInstant: null }));
    south.createSession = createSessionMock;
    south.getDAValues = getDAValuesMock;
    south.getHAValues = getHAValuesMock;

    await assert.rejects(async () => south.testItem(configuration.items[3], { history: undefined }), /get session error/);
    assert.strictEqual(createSessionMock.mock.calls.length, 1);
    assert.strictEqual(getDAValuesMock.mock.calls.length, 0);
    assert.strictEqual(getHAValuesMock.mock.calls.length, 0);
  });

  it('should properly manage history query', async () => {
    const getHAValuesMock = mock.fn(async () => ({ value: null, trackedInstant: null }));
    south.getHAValues = getHAValuesMock;
    const mockedSession = {} as unknown as ClientSession;
    south['session'] = mockedSession;
    await south.historyQuery(
      [configuration.items[0], configuration.items[1], configuration.items[2]],
      testData.constants.dates.DATE_1,
      testData.constants.dates.DATE_2
    );

    assert.deepStrictEqual(getHAValuesMock.mock.calls[0].arguments, [
      [configuration.items[0], configuration.items[1], configuration.items[2]],
      testData.constants.dates.DATE_1,
      testData.constants.dates.DATE_2,
      mockedSession
    ]);
    // The shared session is unaffected by a successful query
    assert.strictEqual(south['session'], mockedSession);
  });

  it('should trigger a full reconnect on non-device error, without swallowing the error', async () => {
    const failedSession = {} as unknown as ClientSession;
    south['session'] = failedSession;
    south.getHAValues = mock.fn(() => {
      throw new Error('history error');
    });
    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;

    await assert.rejects(
      async () =>
        south.historyQuery(
          [configuration.items[0], configuration.items[1], configuration.items[2]],
          testData.constants.dates.DATE_1,
          testData.constants.dates.DATE_2
        ),
      /history error/
    );

    // A non-device error means the session/channel itself is broken — the whole connector
    // reconnects (same path a subscription failure already uses), rather than swapping just
    // this one session.
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
  });

  it('should not trigger a reconnect on non-device error while already disconnecting', async () => {
    const failedSession = {} as unknown as ClientSession;
    south['session'] = failedSession;
    south.getHAValues = mock.fn(() => {
      throw new Error('history error');
    });
    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;
    south['disconnecting'] = true;

    await assert.rejects(
      async () =>
        south.historyQuery(
          [configuration.items[0], configuration.items[1], configuration.items[2]],
          testData.constants.dates.DATE_1,
          testData.constants.dates.DATE_2
        ),
      /history error/
    );

    assert.strictEqual(disconnectMock.mock.calls.length, 0);
  });

  it('should leave the session opened since when a query stop() did not wait for fails', async () => {
    south['session'] = {} as unknown as ClientSession;
    south.getHAValues = mock.fn(() => {
      throw new Error('history error');
    });
    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;
    const items = [configuration.items[0], configuration.items[1], configuration.items[2]];
    await assert.rejects(
      south['runContext'].run({ items, cancelled: true, abandoned: true }, () =>
        south.historyQuery(items, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2)
      ),
      /history error/
    );
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
  });

  it('should end the HA read without reconnecting when the history query is stopping', async () => {
    const mockedSession = {} as unknown as ClientSession;
    south['session'] = mockedSession;
    south.getHAValues = mock.fn(() => Promise.reject(new HistoryQueryStoppedError()));
    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;

    await assert.rejects(
      south.historyQuery([configuration.items[0]], testData.constants.dates.DATE_1, testData.constants.dates.DATE_2),
      HistoryQueryStoppedError
    );

    // Not a session failure
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    assert.strictEqual(south['session'], mockedSession);
  });

  it('should not go on reading HA values once the history query is stopping', async () => {
    utilsOpcuaExports.getHistoryReadRequest.mock.mockImplementation(() => ({ requestHeader: {} }) as unknown as HistoryReadRequest);
    nodeOPCUAMock.resolveNodeId.mock.mockImplementation((nodeId: unknown) => nodeId);
    const historyRead = mock.fn(async () => ({
      responseHeader: { serviceResult: { isNot: () => false } },
      results: [{ statusCode: { value: -1, name: 'BadSomething', description: 'bad' } }]
    }));
    south.addContent = mock.fn(async () => {
      throw new HistoryQueryStoppedError();
    });

    // Caught and logged like a cache error, the rest of the interval was read, discarded, and its progress saved
    await assert.rejects(
      south.getHAValues([configuration.items[0]], testData.constants.dates.DATE_1, testData.constants.dates.DATE_2, {
        historyRead
      } as unknown as ClientSession),
      HistoryQueryStoppedError
    );

    assert.strictEqual(historyRead.mock.calls.length, 1);
    assert.ok(
      !(logger.error as ReturnType<typeof mock.fn>).mock.calls.some(c => String(c.arguments[1]).startsWith('Error saving HA values'))
    );
  });

  it('should reconnect only once when two concurrent queries hit the same non-device session failure', async () => {
    // Use the real disconnect() (not mocked, unlike other tests here) so its synchronous
    // `this.disconnecting = true` guard — the mechanism this test is verifying — actually runs.
    const failedSession = { close: mock.fn(async () => undefined) } as unknown as ClientSession;
    south['session'] = failedSession;
    south.getHAValues = mock.fn(() => Promise.reject(new Error('history error')));
    south.connect = mock.fn(async () => undefined);

    const items = [configuration.items[0], configuration.items[1], configuration.items[2]];
    const results = await Promise.allSettled([
      south.historyQuery(items, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2),
      south.historyQuery(items, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2)
    ]);

    assert.ok(results.every(r => r.status === 'rejected'));
    // Both calls fail on the same shared session and each calls triggerReconnect(), but
    // disconnect() sets `disconnecting = true` synchronously as its first statement, so
    // triggerReconnect()'s guard means only the first call actually closes the session — the
    // second call's triggerReconnect() is a synchronous no-op.
    assert.strictEqual((failedSession.close as unknown as ReturnType<typeof mock.fn>).mock.calls.length, 1);
  });

  it('should skip HA group without reconnect on device/PLC error (e.g. BadNoCommunication)', async () => {
    const mockedSession = {} as unknown as ClientSession;
    south['session'] = mockedSession;
    south.getHAValues = mock.fn(() => {
      throw new Error('BadNoCommunication: device unreachable');
    });
    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;
    const result = await south.historyQuery(
      [configuration.items[0], configuration.items[1], configuration.items[2]],
      testData.constants.dates.DATE_1,
      testData.constants.dates.DATE_2
    );
    assert.deepStrictEqual(result, { trackedInstant: null, value: null });
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    // Session is untouched
    assert.strictEqual(south['session'], mockedSession);
  });

  it('should return early and skip getHAValues when client not set', async () => {
    const getHAValuesMock = mock.fn(async () => ({ value: null, trackedInstant: null }));
    south.getHAValues = getHAValuesMock;

    const result = await south.historyQuery(
      [configuration.items[0], configuration.items[1], configuration.items[2]],
      testData.constants.dates.DATE_1,
      testData.constants.dates.DATE_2
    );

    assert.deepStrictEqual(result, { trackedInstant: null, value: null });
    assert.strictEqual(getHAValuesMock.mock.calls.length, 0);
  });

  it('should properly get HA values with response status not good', async () => {
    const historyReadRequest = { requestHeader: {} } as unknown as HistoryReadRequest;
    utilsOpcuaExports.getHistoryReadRequest.mock.mockImplementation(() => historyReadRequest);

    const historyRead = mock.fn(() => ({
      responseHeader: {
        serviceResult: {
          isNot: mock.fn(() => true),
          description: 'not ok'
        }
      }
    }));
    const mockedClient = {
      historyRead,
      close: mock.fn()
    } as unknown as ClientSession;

    south.addContent = mock.fn(async () => undefined);
    // Only throw on the first resolveNodeId call; subsequent calls resolve normally
    let resolveCallCount18 = 0;
    nodeOPCUAMock.resolveNodeId.mock.mockImplementation((nodeId: unknown) => {
      resolveCallCount18++;
      if (resolveCallCount18 === 1) {
        throw new Error('node id error');
      }
      return nodeId;
    });

    await south.getHAValues(
      [configuration.items[0], configuration.items[0], configuration.items[1]],
      testData.constants.dates.DATE_1,
      testData.constants.dates.DATE_2,
      mockedClient
    );

    assert.deepStrictEqual(utilsOpcuaExports.getHistoryReadRequest.mock.calls[0].arguments, [
      testData.constants.dates.DATE_1,
      testData.constants.dates.DATE_2,
      'raw',
      'none',
      [
        { continuationPoint: undefined, dataEncoding: undefined, indexRange: undefined, nodeId: configuration.items[0].settings.nodeId },
        { continuationPoint: undefined, dataEncoding: undefined, indexRange: undefined, nodeId: configuration.items[1].settings.nodeId }
      ]
    ]);
    assert.ok(historyRead.mock.calls.length >= 1);
    assert.deepStrictEqual(historyReadRequest.requestHeader.timeoutHint, configuration.settings.readTimeout);
    assert.strictEqual(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.filter(
        c =>
          c.arguments[1] ===
          `Error when parsing node ID ${configuration.items[0].settings.nodeId} for item ${configuration.items[0].name}: node id error`
      ).length,
      1
    );
    assert.strictEqual(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.filter(c => c.arguments[1] === 'Error while reading history: not ok').length,
      1
    );
    assert.strictEqual(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.filter(c => c.arguments[1] === 'No result found in response').length,
      1
    );
  });

  it('should properly retrieve HA values with associated node not found', async () => {
    const historyReadRequest = { requestHeader: {} } as unknown as HistoryReadRequest;
    utilsOpcuaExports.getHistoryReadRequest.mock.mockImplementation(() => historyReadRequest);

    const historyRead = mock.fn(() => ({
      responseHeader: {
        serviceResult: {
          isNot: mock.fn(() => true),
          description: 'not ok'
        }
      }
    }));
    const mockedClient = {
      historyRead,
      close: mock.fn()
    } as unknown as ClientSession;
    south.addContent = mock.fn(async () => undefined);

    await south.getHAValues(
      [configuration.items[0], configuration.items[1]],
      testData.constants.dates.DATE_1,
      testData.constants.dates.DATE_2,
      mockedClient
    );

    assert.deepStrictEqual(utilsOpcuaExports.getHistoryReadRequest.mock.calls[0].arguments, [
      testData.constants.dates.DATE_1,
      testData.constants.dates.DATE_2,
      'raw',
      'none',
      [
        { continuationPoint: undefined, dataEncoding: undefined, indexRange: undefined, nodeId: configuration.items[0].settings.nodeId },
        { continuationPoint: undefined, dataEncoding: undefined, indexRange: undefined, nodeId: configuration.items[1].settings.nodeId }
      ]
    ]);
    assert.ok(historyRead.mock.calls.length >= 1);
    assert.deepStrictEqual(historyReadRequest.requestHeader.timeoutHint, configuration.settings.readTimeout);
    assert.strictEqual(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.filter(c => c.arguments[1] === 'Error while reading history: not ok').length,
      1
    );
    assert.strictEqual(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.filter(c => c.arguments[1] === 'No result found in response').length,
      1
    );
  });

  it('getHAValues() in case of a test', async () => {
    const historyReadRequest = { requestHeader: {} } as unknown as HistoryReadRequest;
    utilsOpcuaExports.getHistoryReadRequest.mock.mockImplementation(() => historyReadRequest);

    const historyRead = mock.fn(() => ({
      responseHeader: {
        serviceResult: StatusCodes.Good
      },
      results: [
        {
          historyData: {
            dataValues: [
              {
                sourceTimestamp: new Date(testData.constants.dates.FAKE_NOW),
                value: {
                  value: '123',
                  dataType: DataType.String
                },
                statusCode: StatusCodes.Good
              },
              {
                sourceTimestamp: new Date(testData.constants.dates.FAKE_NOW),
                value: {
                  value: '456',
                  dataType: DataType.String
                },
                statusCode: StatusCodes.Good
              }
            ],
            createdBy: '',
            updatedBy: '',
            createdAt: '',
            updatedAt: ''
          },
          statusCode: StatusCodes.Good,
          continuationPoint: false
        }
      ]
    }));
    const client = { historyRead } as unknown as ClientSession;

    let parseCallCount = 0;
    utilsOpcuaExports.parseOPCUAValue.mock.mockImplementation((): string | null => {
      parseCallCount++;
      return parseCallCount === 1 ? '' : '123';
    });
    const result = await south.getHAValues(
      [configuration.items[0]],
      testData.constants.dates.FAKE_NOW,
      testData.constants.dates.FAKE_NOW,
      client,
      true
    );
    assert.ok(historyRead.mock.calls.length >= 1);
    assert.deepStrictEqual(result, {
      value: {
        data: { quality: 'Good', value: '123' },
        pointId: 'item1',
        timestamp: testData.constants.dates.FAKE_NOW
      },
      trackedInstant: '2021-01-02T00:00:00.000Z'
    });
  });

  it('getHAValues() in case of run time', async () => {
    const historyReadRequest = { requestHeader: {} } as unknown as HistoryReadRequest;
    utilsOpcuaExports.getHistoryReadRequest.mock.mockImplementation(() => historyReadRequest);

    let historyReadCallCount = 0;
    const historyRead = mock.fn(() => {
      historyReadCallCount++;
      if (historyReadCallCount === 1) {
        return {
          responseHeader: {
            serviceResult: StatusCodes.Good
          },
          results: [
            {
              historyData: {
                dataValues: [
                  {
                    sourceTimestamp: new Date(testData.constants.dates.DATE_2),
                    value: {
                      value: '123',
                      dataType: DataType.String
                    },
                    statusCode: StatusCodes.Good
                  },
                  {
                    serverTimestamp: new Date(testData.constants.dates.DATE_1),
                    value: {
                      value: '123',
                      dataType: DataType.String
                    },
                    statusCode: StatusCodes.Good
                  }
                ],
                createdBy: '',
                updatedBy: '',
                createdAt: '',
                updatedAt: ''
              },
              statusCode: StatusCodes.Good,
              continuationPoint: true
            }
          ]
        };
      }
      return {
        responseHeader: {
          serviceResult: StatusCodes.Good
        },
        results: [
          {
            historyData: {
              dataValues: [
                {
                  sourceTimestamp: new Date(testData.constants.dates.DATE_2),
                  value: {
                    value: '789',
                    dataType: DataType.String
                  },
                  statusCode: StatusCodes.Good
                }
              ],
              createdBy: '',
              updatedBy: '',
              createdAt: '',
              updatedAt: ''
            },
            statusCode: StatusCodes.Good,
            continuationPoint: false
          }
        ]
      };
    });
    const client = { historyRead } as unknown as ClientSession;

    const addContentMock = mock.fn(async () => undefined);
    south.addContent = addContentMock;
    let parseCallCount = 0;
    utilsOpcuaExports.parseOPCUAValue.mock.mockImplementation((): string | null => {
      parseCallCount++;
      return parseCallCount === 1 ? '123' : '456';
    });
    await south.getHAValues([configuration.items[0]], testData.constants.dates.FAKE_NOW, testData.constants.dates.FAKE_NOW, client, false);
    assert.strictEqual(historyRead.mock.calls.length, 2);
    assert.strictEqual(addContentMock.mock.calls.length, 1);
    assert.deepStrictEqual(addContentMock.mock.calls[0].arguments, [
      {
        content: [
          {
            data: { quality: 'Good', value: '123' },
            pointId: 'item1',
            timestamp: testData.constants.dates.DATE_2
          },
          {
            data: { quality: 'Good', value: '456' },
            pointId: 'item1',
            timestamp: testData.constants.dates.DATE_1
          }
        ],
        type: 'time-values'
      },
      testData.constants.dates.FAKE_NOW,
      [configuration.items[0]]
    ]);
  });

  it('getHAValues() in case of a bad result status code', async () => {
    const historyReadRequest = { requestHeader: {} } as unknown as HistoryReadRequest;
    utilsOpcuaExports.getHistoryReadRequest.mock.mockImplementation(() => historyReadRequest);

    const historyRead = mock.fn(() => ({
      responseHeader: {
        serviceResult: StatusCodes.Good
      },
      results: [
        {
          statusCode: StatusCodes.Bad,
          continuationPoint: false
        },
        {
          statusCode: StatusCodes.BadDataLost,
          continuationPoint: false
        },
        {
          statusCode: StatusCodes.Bad,
          continuationPoint: false
        }
      ]
    }));
    const client = { historyRead } as unknown as ClientSession;

    const result = await south.getHAValues(
      [configuration.items[0], configuration.items[1], configuration.items[2]],
      testData.constants.dates.FAKE_NOW,
      testData.constants.dates.FAKE_NOW,
      client,
      true
    );
    assert.ok(historyRead.mock.calls.length >= 1);
    assert.deepStrictEqual(result, {
      value: null,
      trackedInstant: null
    });
    const expectedLogs = new Map();
    expectedLogs.set('Bad', {
      affectedNodes: [configuration.items[0].name, configuration.items[2].name],
      description: 'The operation failed.'
    });
    expectedLogs.set('BadDataLost', {
      affectedNodes: [configuration.items[1].name],
      description: 'Data is missing due to collection started/stopped/lost.'
    });
    assert.strictEqual(utilsOpcuaExports.logMessages.mock.calls.length, 1);
    assert.deepStrictEqual(utilsOpcuaExports.logMessages.mock.calls[0].arguments[0], expectedLogs);
  });

  it('getHAValues() should do nothing if no data values', async () => {
    const historyReadRequest = { requestHeader: {} } as unknown as HistoryReadRequest;
    utilsOpcuaExports.getHistoryReadRequest.mock.mockImplementation(() => historyReadRequest);

    const historyRead = mock.fn(() => ({
      responseHeader: {
        serviceResult: StatusCodes.Good
      },
      results: [
        {
          historyData: {},
          statusCode: StatusCodes.Good,
          continuationPoint: false
        }
      ]
    }));
    const client = { historyRead } as unknown as ClientSession;

    await south.getHAValues([configuration.items[0]], testData.constants.dates.FAKE_NOW, testData.constants.dates.FAKE_NOW, client, true);
    assert.ok(historyRead.mock.calls.length >= 1);
  });

  describe('filter items', () => {
    const items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>> = [
      {
        id: 'id1', // kept
        enabled: true,
        settings: {
          mode: 'ha'
        },
        scanMode: testData.scanMode.list[0],
        group: null,
        syncWithGroup: false
      },
      {
        id: 'id2', // filtered out
        enabled: true,
        settings: {
          mode: 'ha'
        },
        scanMode: { id: 'subscription' },
        group: null,
        syncWithGroup: false
      },
      {
        id: 'id3', // kept
        enabled: true,
        settings: {
          mode: 'ha'
        },
        scanMode: testData.scanMode.list[0],
        group: {
          scanMode: { id: testData.scanMode.list[0] }
        },
        syncWithGroup: true
      },
      {
        id: 'id4', // filtered out
        enabled: true,
        settings: {
          mode: 'ha'
        },
        scanMode: testData.scanMode.list[0],
        group: {
          scanMode: { id: 'subscription' }
        },
        syncWithGroup: true
      },
      {
        id: 'id5', // kept
        enabled: true,
        settings: {
          mode: 'ha'
        },
        scanMode: testData.scanMode.list[0],
        group: {
          scanMode: { id: 'subscription' }
        },
        syncWithGroup: false
      },
      {
        id: 'id6', // filtered out
        enabled: true,
        settings: {
          mode: 'ha'
        },
        scanMode: { id: 'subscription' },
        group: {
          scanMode: { id: testData.scanMode.list[0] }
        },
        syncWithGroup: false
      },
      {
        id: 'id7', // filtered out
        enabled: true,
        settings: {
          mode: 'da'
        },
        scanMode: { id: 'subscription' },
        group: {
          scanMode: { id: testData.scanMode.list[0] }
        },
        syncWithGroup: false
      },
      {
        id: 'id8', // filtered out
        enabled: true,
        settings: {
          mode: 'da'
        },
        scanMode: testData.scanMode.list[0],
        group: {
          scanMode: { id: 'subscription' }
        },
        syncWithGroup: true
      },
      {
        id: 'id9', // filtered out
        enabled: true,
        settings: {
          mode: 'da'
        },
        scanMode: testData.scanMode.list[0],
        group: {
          scanMode: { id: 'subscription' }
        },
        syncWithGroup: false
      },
      {
        id: 'id10', // filtered out
        enabled: true,
        settings: {
          mode: 'da'
        },
        scanMode: { id: 'subscription' },
        group: {
          scanMode: { id: testData.scanMode.list[0] }
        },
        syncWithGroup: false
      },
      {
        id: 'id11', // filtered out
        enabled: true,
        settings: {
          mode: 'da'
        },
        scanMode: testData.scanMode.list[0],
        group: {
          scanMode: { id: testData.scanMode.list[0] }
        },
        syncWithGroup: true
      }
    ] as Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>;

    it('should filter HA items', () => {
      const result = south.filterHistoryItems(items);
      assert.deepStrictEqual(result, [
        {
          id: 'id1',
          enabled: true,
          settings: {
            mode: 'ha'
          },
          scanMode: testData.scanMode.list[0],
          group: null,
          syncWithGroup: false
        },
        {
          id: 'id3',
          enabled: true,
          settings: {
            mode: 'ha'
          },
          scanMode: testData.scanMode.list[0],
          group: {
            scanMode: { id: testData.scanMode.list[0] }
          },
          syncWithGroup: true
        },
        {
          id: 'id5',
          enabled: true,
          settings: {
            mode: 'ha'
          },
          scanMode: testData.scanMode.list[0],
          group: {
            scanMode: { id: 'subscription' }
          },
          syncWithGroup: false
        }
      ]);
    });

    it('should filter DA items', () => {
      const result = south.filterHistoryItems(items);
      assert.deepStrictEqual(result, [
        {
          id: 'id1',
          enabled: true,
          settings: {
            mode: 'ha'
          },
          scanMode: testData.scanMode.list[0],
          group: null,
          syncWithGroup: false
        },
        {
          id: 'id3',
          enabled: true,
          settings: {
            mode: 'ha'
          },
          scanMode: testData.scanMode.list[0],
          group: {
            scanMode: { id: testData.scanMode.list[0] }
          },
          syncWithGroup: true
        },
        {
          id: 'id5',
          enabled: true,
          settings: {
            mode: 'ha'
          },
          scanMode: testData.scanMode.list[0],
          group: {
            scanMode: { id: 'subscription' }
          },
          syncWithGroup: false
        }
      ]);
    });

    it('should filter direct items (DA mode only, non-subscription scanMode)', () => {
      const result = south.filterDirectItems(items);
      assert.deepStrictEqual(result, [
        {
          id: 'id9',
          enabled: true,
          settings: { mode: 'da' },
          scanMode: testData.scanMode.list[0],
          group: { scanMode: { id: 'subscription' } },
          syncWithGroup: false
        },
        {
          id: 'id11',
          enabled: true,
          settings: { mode: 'da' },
          scanMode: testData.scanMode.list[0],
          group: { scanMode: { id: testData.scanMode.list[0] } },
          syncWithGroup: true
        }
      ]);
    });
  });

  it('should return null and skip getDAValues when client not set', async () => {
    const getDAValuesMock = mock.fn(async () => []);
    south.getDAValues = getDAValuesMock;
    const result = await south.directQuery(configuration.items);
    assert.strictEqual(result, null);
    assert.strictEqual(getDAValuesMock.mock.calls.length, 0);
  });

  it('should do nothing on query last point if no nodes to read', async () => {
    south['session'] = {} as unknown as ClientSession;
    const getDAValuesMock = mock.fn(async () => []);
    const addContentMock = mock.fn(async () => undefined);
    south.getDAValues = getDAValuesMock;
    south.addContent = addContentMock;
    await south.directQuery([]);
    assert.strictEqual(getDAValuesMock.mock.calls.length, 0);
    assert.strictEqual(addContentMock.mock.calls.length, 0);
  });

  it('should query last point (only one)', async () => {
    const mockedSession = {} as unknown as ClientSession;
    south['session'] = mockedSession;
    const getDAValuesMock = mock.fn(
      async () => testData.oibusContent[0].content as ReturnType<typeof south.getDAValues> extends Promise<infer T> ? T : never
    );
    const addContentMock = mock.fn(async () => undefined);
    south.getDAValues = getDAValuesMock;
    south.addContent = addContentMock;
    await south.directQuery([configuration.items[0], configuration.items[3]]);
    assert.deepStrictEqual(getDAValuesMock.mock.calls[0].arguments, [
      [{ nodeId: configuration.items[3].settings.nodeId, name: configuration.items[3].name, settings: configuration.items[3].settings }],
      mockedSession,
      {}
    ]);
    assert.strictEqual(addContentMock.mock.calls.length, 1);
    // The shared session is unaffected by a successful query
    assert.strictEqual(south['session'], mockedSession);
  });

  it('should trigger a full reconnect on non-device error, without swallowing the error', async () => {
    const failedSession = {} as unknown as ClientSession;
    south['session'] = failedSession;
    const getDAValuesMock = mock.fn(() => {
      throw new Error('opcua read error');
    });
    const addContentMock = mock.fn(async () => undefined);
    const disconnectMock = mock.fn(async () => undefined);
    south.getDAValues = getDAValuesMock;
    south.addContent = addContentMock;
    south.disconnect = disconnectMock;
    await assert.rejects(async () => south.directQuery([configuration.items[0], configuration.items[3]]), /opcua read error/);
    assert.deepStrictEqual(getDAValuesMock.mock.calls[0].arguments, [
      [{ nodeId: configuration.items[3].settings.nodeId, name: configuration.items[3].name, settings: configuration.items[3].settings }],
      failedSession,
      {}
    ]);
    assert.strictEqual(addContentMock.mock.calls.length, 0);
    // A non-device error means the session/channel itself is broken — the whole connector
    // reconnects (same path a subscription failure already uses), rather than swapping just
    // this one session.
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
  });

  it('should not trigger a reconnect on non-device error while already disconnecting', async () => {
    const failedSession = {} as unknown as ClientSession;
    south['session'] = failedSession;
    const getDAValuesMock = mock.fn(() => {
      throw new Error('opcua read error');
    });
    const addContentMock = mock.fn(async () => undefined);
    const disconnectMock = mock.fn(async () => undefined);
    const connectMock = mock.fn(async () => undefined);
    south.getDAValues = getDAValuesMock;
    south.addContent = addContentMock;
    south.disconnect = disconnectMock;
    south.connect = connectMock;
    south['disconnecting'] = true;
    await assert.rejects(async () => south.directQuery([configuration.items[0], configuration.items[3]]), /opcua read error/);
    assert.strictEqual(addContentMock.mock.calls.length, 0);
    assert.strictEqual(connectMock.mock.calls.length, 0);
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
  });

  it('should query last point and skip group without reconnect on device/PLC error (e.g. BadCommunicationError)', async () => {
    const mockedSession = {} as unknown as ClientSession;
    south['session'] = mockedSession;
    const getDAValuesMock = mock.fn(() => {
      throw new Error('BadCommunicationError: PLC channel offline');
    });
    const addContentMock = mock.fn(async () => undefined);
    const disconnectMock = mock.fn(async () => undefined);
    south.getDAValues = getDAValuesMock;
    south.addContent = addContentMock;
    south.disconnect = disconnectMock;
    // directQuery must return null (skip group) without throwing and without disconnecting
    const result = await south.directQuery([configuration.items[0], configuration.items[3]]);
    assert.strictEqual(result, null);
    assert.strictEqual(addContentMock.mock.calls.length, 0);
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    // Session is untouched
    assert.strictEqual(south['session'], mockedSession);
  });

  it('should not query items if bad node id', async () => {
    south['session'] = {} as unknown as ClientSession;
    const getDAValuesMock = mock.fn(async () => []);
    south.getDAValues = getDAValuesMock;
    let resolveCallCount = 0;
    nodeOPCUAMock.resolveNodeId.mock.mockImplementation(() => {
      resolveCallCount++;
      if (resolveCallCount <= 3) {
        throw new Error('bad node id');
      }
      return 'nodeId';
    });

    await south.directQuery([configuration.items[3], configuration.items[4], configuration.items[5]]);
    assert.strictEqual(getDAValuesMock.mock.calls.length, 0);
    assert.strictEqual((logger.error as ReturnType<typeof mock.fn>).mock.calls.length, 3);
  });

  it('getDAValues() should properly retrieve data', async () => {
    const read = mock.fn(async () => [
      {
        sourceTimestamp: new Date(testData.constants.dates.FAKE_NOW),
        value: {
          value: '123',
          dataType: DataType.String
        },
        statusCode: StatusCodes.Good
      },
      {
        sourceTimestamp: new Date(testData.constants.dates.FAKE_NOW),
        value: {
          value: '456',
          dataType: DataType.String
        },
        statusCode: StatusCodes.Good
      }
    ]);
    const client = { read } as unknown as ClientSession;

    let parseCallCount = 0;
    utilsOpcuaExports.parseOPCUAValue.mock.mockImplementation((): string | null => {
      parseCallCount++;
      return parseCallCount === 1 ? '' : '123';
    });
    const result = await south.getDAValues(
      [
        {
          nodeId: configuration.items[0].settings.nodeId as unknown as NodeId,
          name: configuration.items[0].name,
          settings: configuration.items[0].settings
        },
        {
          nodeId: configuration.items[1].settings.nodeId as unknown as NodeId,
          name: configuration.items[1].name,
          settings: configuration.items[1].settings
        }
      ],
      client
    );
    assert.strictEqual(read.mock.calls.length, 1);
    assert.deepStrictEqual(result, [
      {
        data: { quality: 'Good', value: '123' },
        pointId: 'item2',
        timestamp: testData.constants.dates.FAKE_NOW
      }
    ]);
  });

  it('getDAValues() should properly retrieve empty data', async () => {
    const read = mock.fn(async () => []);
    const client = { read } as unknown as ClientSession;

    const result = await south.getDAValues(
      [
        {
          nodeId: configuration.items[0].settings.nodeId as unknown as NodeId,
          name: configuration.items[0].name,
          settings: configuration.items[0].settings
        }
      ],
      client
    );
    assert.strictEqual(read.mock.calls.length, 1);
    assert.deepStrictEqual(result, []);
    assert.strictEqual(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.filter(
        c => c.arguments[1] === `Received 0 node results, requested 1 nodes. Request done in 0 ms`
      ).length,
      1
    );
  });

  it('getDAValues() should throw when session.read() fails (propagated to directQuery catch)', async () => {
    const read = mock.fn(async () => {
      throw new Error('BadSessionClosed');
    });
    const client = { read } as unknown as ClientSession;
    await assert.rejects(
      async () =>
        south.getDAValues(
          [
            {
              nodeId: configuration.items[0].settings.nodeId as unknown as NodeId,
              name: configuration.items[0].name,
              settings: configuration.items[0].settings
            }
          ],
          client
        ),
      /BadSessionClosed/
    );
  });

  it('getDAValues() should throw BadTimeout when session.read() does not respond within readTimeout', async () => {
    // read() returns a Promise that never resolves (simulates a hanging PLC/server)
    const read = mock.fn(
      () =>
        new Promise<never>(() => {
          /* empty */
        })
    );
    const client = { read } as unknown as ClientSession;

    const getDAValuesPromise = south.getDAValues(
      [
        {
          nodeId: configuration.items[3].settings.nodeId as unknown as NodeId,
          name: configuration.items[3].name,
          settings: configuration.items[3].settings
        }
      ],
      client
    );
    // Register the assertion BEFORE ticking so the rejection handler is already attached
    // when mock.timers.tick fires synchronously — otherwise the promise is briefly unhandled.
    const assertion = assert.rejects(getDAValuesPromise, /BadTimeout/);
    mock.timers.tick(configuration.settings.readTimeout);
    await assertion;
  });

  it('should return null and not disconnect when DA read times out (treated as device error)', async () => {
    south['session'] = {} as unknown as ClientSession;
    // Simulate a hanging read by returning a never-resolving Promise
    south.getDAValues = mock.fn(
      () =>
        new Promise<never>(() => {
          /* empty */
        })
    );
    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;

    // Wrap directQuery and advance the timer to trigger the timeout inside getDAValues.
    // Since getDAValues is mocked here, we simulate the BadTimeout rejection directly.
    south.getDAValues = mock.fn(() => Promise.reject(new Error('BadTimeout: DA read timed out after 15000 ms')));

    const result = await south.directQuery([configuration.items[3]]);

    assert.strictEqual(result, null);
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    assert.ok(
      (logger.warn as ReturnType<typeof mock.fn>).mock.calls.some(
        c => (c.arguments[1] as string).includes('BadTimeout') && (c.arguments[1] as string).includes('device/PLC error, session kept')
      )
    );
  });

  it('should use the already-connected shared session when subscribing', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
    const createSubscription2Mock = mock.fn(async () => subscriptionEmitter);
    south['session'] = { createSubscription2: createSubscription2Mock } as unknown as ClientSession;
    const createSessionMock = mock.fn(async () => ({}) as unknown as ClientSession);
    south.createSession = createSessionMock;

    await south.subscribe(configuration.items);

    // subscribe() reuses the shared session established by connect() — it never opens a session
    // of its own, so a server capping concurrent sessions per client at 1 is never exceeded.
    assert.strictEqual(createSessionMock.mock.calls.length, 0);
    assert.strictEqual(createSubscription2Mock.mock.calls.length, 1);
  });

  it('should not subscribe if no items', async () => {
    await assert.doesNotReject(async () => south.subscribe([]));
  });

  it('should not subscribe if already subscribe', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const createSubscription2Mock = mock.fn(async () => ({ terminate: mock.fn(), monitor: monitorFn }));
    south['session'] = {
      createSubscription2: createSubscription2Mock
    } as unknown as ClientSession;

    south['subscription'] = { terminate: mock.fn(), monitor: monitorFn } as unknown as ClientSubscription;
    await south.subscribe([configuration.items[0]]);
    assert.strictEqual(createSubscription2Mock.mock.calls.length, 0);
    assert.strictEqual(monitorFn.mock.calls.length, 1);
  });

  it('should properly manage subscriptions', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
    const createSubscription2Mock = mock.fn(async () => subscriptionEmitter);
    south['session'] = {
      createSubscription2: createSubscription2Mock
    } as unknown as ClientSession;

    // Only throw on the first resolveNodeId call (for items[0]); items[1] is skipped; items[2] succeeds
    let resolveCallCount36 = 0;
    nodeOPCUAMock.resolveNodeId.mock.mockImplementation((nodeId: unknown) => {
      resolveCallCount36++;
      if (resolveCallCount36 === 1) {
        throw new Error('bad node id');
      }
      return nodeId;
    });
    const addContentMock = mock.fn(async () => undefined);
    south.addContent = addContentMock;

    south['monitoredItems'].set(configuration.items[1].id, {} as unknown as ClientMonitoredItem);

    await south.subscribe([configuration.items[0], configuration.items[1], configuration.items[2]]);
    assert.strictEqual(createSubscription2Mock.mock.calls.length, 1);
    assert.strictEqual(monitorFn.mock.calls.length, 1);
    assert.strictEqual(addContentMock.mock.calls.length, 0);
    assert.strictEqual(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.filter(
        c =>
          c.arguments[0] ===
          `Error when parsing node ID ${configuration.items[0].settings.nodeId} for item ${configuration.items[0].name}: bad node id`
      ).length,
      1
    );
    assert.strictEqual(south['monitoredItems'].size, 2);

    const flushMessagesMock = mock.fn(async () => undefined);
    south.flushMessages = flushMessagesMock;
    let parseCallCount = 0;
    utilsOpcuaExports.parseOPCUAValue.mock.mockImplementation((): string | null => {
      parseCallCount++;
      return parseCallCount === 1 ? '' : 'parsedValue';
    });
    south['connector'].settings.maxNumberOfMessages = 2;
    stream.emit('changed', { value: { value: 1, dataType: DataType.Null }, sourceTimestamp: DateTime.now(), statusCode: StatusCodes.Good });
    stream.emit('changed', { value: { value: 1, dataType: DataType.Null }, sourceTimestamp: DateTime.now(), statusCode: StatusCodes.Good });
    assert.strictEqual(flushMessagesMock.mock.calls.length, 0);
    stream.emit('changed', {
      value: { value: 1, dataType: DataType.Float },
      serverTimestamp: DateTime.now(),
      statusCode: StatusCodes.Good
    });
    assert.strictEqual(flushMessagesMock.mock.calls.length, 1);
    assert.deepStrictEqual(south['bufferedValues'], [
      {
        item: configuration.items[2],
        timestamp: testData.constants.dates.FAKE_NOW,
        value: 'parsedValue',
        quality: 'Good'
      },
      {
        item: configuration.items[2],
        timestamp: testData.constants.dates.FAKE_NOW,
        value: 'parsedValue',
        quality: 'Good'
      }
    ]);
  });

  it('should re-register monitored items after reconnect (monitoredItems cleared on disconnect)', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
    south['session'] = {
      createSubscription2: mock.fn(async () => subscriptionEmitter)
    } as unknown as ClientSession;

    // First subscribe — registers one monitored item
    await south.subscribe([configuration.items[2]]);
    assert.strictEqual(monitorFn.mock.calls.length, 1);
    assert.strictEqual(south['monitoredItems'].size, 1);

    // Simulate disconnect (as triggered by watchdog or terminated event)
    const closeMock = mock.fn(async () => undefined);
    south['session'] = { close: closeMock } as unknown as ClientSession;
    await south.disconnect();
    assert.strictEqual(south['monitoredItems'].size, 0);

    // Simulate reconnect: new session + new subscription
    const subscriptionEmitter2 = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
    south['session'] = {
      createSubscription2: mock.fn(async () => subscriptionEmitter2)
    } as unknown as ClientSession;

    // subscribe() must re-register the item, not skip it
    await south.subscribe([configuration.items[2]]);
    assert.strictEqual(monitorFn.mock.calls.length, 2);
    assert.strictEqual(south['monitoredItems'].size, 1);
  });

  describe('monitored item requests', () => {
    let items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>;
    // Requests sent and not answered yet, in order
    let requests: Array<{ nodeId: string; stream: CustomStream; resolve: () => void; reject: (error: Error) => void }>;
    let subscription: ClientSubscription;

    const buildSubscription = () =>
      ({
        terminate: mock.fn(async () => undefined),
        monitor: mock.fn(
          ({ nodeId }: { nodeId: string }) =>
            new Promise((resolve, reject) => {
              const stream = new CustomStream();
              requests.push({ nodeId, stream, resolve: () => resolve(stream), reject });
            })
        )
      }) as unknown as ClientSubscription;

    const answer = async () => {
      for (const request of requests.splice(0)) request.resolve();
      await flushPromises();
    };

    beforeEach(() => {
      requests = [];
      items = Array.from({ length: 45 }, (_, i) => ({
        ...configuration.items[2],
        id: `monitored-${i}`,
        name: `monitored ${i}`,
        settings: { ...configuration.items[2].settings, nodeId: `node-${i}` }
      }));
      subscription = buildSubscription();
      south['subscription'] = subscription;
    });

    it('should create the monitored items with a bounded number of requests at a time', async () => {
      const subscribing = south.subscribe(items);
      const sizes: Array<number> = [];
      const nodeIds: Array<string> = [];
      while (requests.length > 0) {
        sizes.push(requests.length);
        nodeIds.push(...requests.map(request => request.nodeId));
        await answer();
      }
      await subscribing;

      assert.deepStrictEqual(sizes, [20, 20, 5]);
      assert.deepStrictEqual(
        nodeIds,
        items.map(item => item.settings.nodeId)
      );
      assert.deepStrictEqual(
        Array.from(south['monitoredItems'].keys()),
        items.map(item => item.id)
      );
    });

    it('should receive the values of an item while other items are still being created', async () => {
      utilsOpcuaExports.parseOPCUAValue.mock.mockImplementation(() => 'parsedValue');
      const subscribing = south.subscribe(items.slice(0, 2));
      const [first, second] = requests;
      first.resolve();
      await flushPromises();
      first.stream.emit('changed', { value: { value: 1, dataType: DataType.Float }, statusCode: StatusCodes.Good });

      assert.deepStrictEqual(
        south['bufferedValues'].map(value => value.item.id),
        ['monitored-0']
      );
      second.resolve();
      await subscribing;
    });

    it('should create the items one by one when the server refuses several requests at a time', async () => {
      const subscribing = south.subscribe(items);
      // The server only accepts 5 requests at a time
      for (const request of requests.splice(5)) request.reject(new Error('BadTooManyOperations'));
      await answer();

      const nodeIds: Array<string> = [];
      while (requests.length > 0) {
        assert.strictEqual(requests.length, 1);
        nodeIds.push(requests[0].nodeId);
        await answer();
      }
      await subscribing;

      // The items already created are not requested again
      assert.deepStrictEqual(
        nodeIds,
        items.slice(5).map(item => item.settings.nodeId)
      );
      assert.strictEqual(south['monitoredItems'].size, 45);
    });

    it('should keep the items created before a failing one', async () => {
      const subscribing = south.subscribe(items);
      const rejection = assert.rejects(subscribing, /BadTimeout/);
      requests.splice(3, 1)[0].reject(new Error('BadTimeout'));
      await answer();
      // Requested again alone, then given up
      assert.deepStrictEqual(
        requests.map(request => request.nodeId),
        ['node-3']
      );
      requests.splice(0)[0].reject(new Error('BadTimeout'));
      await rejection;

      assert.strictEqual(south['monitoredItems'].size, 19);
      assert.strictEqual(south['monitoredItems'].has('monitored-3'), false);
      // The next items are not requested
      assert.strictEqual(requests.length, 0);

      // Subscribing again only requests the missing items
      const subscribingAgain = south.subscribe(items);
      assert.deepStrictEqual(
        requests.map(request => request.nodeId),
        ['node-3']
      );
      while (requests.length > 0) await answer();
      await subscribingAgain;
      assert.strictEqual(south['monitoredItems'].size, 45);
    });

    it('should not register the items of a subscription closed in the meantime', async () => {
      const subscribing = south.subscribe(items);
      const rejection = assert.rejects(subscribing, /OPC-UA subscription closed while creating the monitored items/);
      south['session'] = null;
      await south.disconnect();
      await answer();
      await rejection;

      assert.strictEqual(requests.length, 0);
      assert.strictEqual(south['monitoredItems'].size, 0);

      // All the items are monitored again with the next subscription
      south['subscription'] = buildSubscription();
      const subscribingAgain = south.subscribe(items);
      while (requests.length > 0) await answer();
      await subscribingAgain;
      assert.strictEqual(south['monitoredItems'].size, 45);
    });

    it('should stop creating items while disconnecting', async () => {
      const subscribing = south.subscribe(items);
      const rejection = assert.rejects(subscribing, /OPC-UA subscription closed while creating the monitored items/);
      south['disconnecting'] = true;
      await answer();
      await rejection;
      assert.strictEqual(requests.length, 0);
      south['disconnecting'] = false;
    });
  });

  it('should properly unsubscribe', async () => {
    const removeAllListeners = mock.fn();
    const terminate = mock.fn(async () => undefined);
    south['monitoredItems'].set(configuration.items[1].id, { removeAllListeners, terminate } as unknown as ClientMonitoredItem);

    await south.unsubscribe([configuration.items[0], configuration.items[1]]);

    assert.strictEqual(removeAllListeners.mock.calls.length, 1);
    assert.strictEqual(terminate.mock.calls.length, 1);
    assert.strictEqual(south['monitoredItems'].size, 0);
  });

  it('should not flush messages if none in buffer', async () => {
    const addContentMock = mock.fn(async () => undefined);
    south.addContent = addContentMock;
    await south.flushMessages();
    assert.strictEqual(addContentMock.mock.calls.length, 0);
    // setTimeout called for next flush
  });

  it('should flush messages', async () => {
    south['bufferedValues'] = [
      {
        item: { name: 'pointId', id: 'itemId' } as SouthConnectorItemEntity<SouthOPCUAItemSettings>,
        timestamp: testData.constants.dates.FAKE_NOW,
        value: 'value1',
        quality: 'quality1'
      },
      {
        item: { name: 'pointId', id: 'itemId' } as SouthConnectorItemEntity<SouthOPCUAItemSettings>,
        timestamp: testData.constants.dates.FAKE_NOW,
        value: 'value2',
        quality: 'quality2'
      }
    ];
    south['flushTimeout'] = setTimeout(() => null);

    const addContentMock = mock.fn(async () => undefined);
    south.addContent = addContentMock;
    await south.flushMessages();
    assert.deepStrictEqual(addContentMock.mock.calls[0].arguments, [
      {
        type: 'time-values',
        content: [
          {
            pointId: 'pointId',
            timestamp: testData.constants.dates.FAKE_NOW,
            data: {
              value: 'value1',
              quality: 'quality1'
            }
          },
          {
            pointId: 'pointId',
            timestamp: testData.constants.dates.FAKE_NOW,
            data: {
              value: 'value2',
              quality: 'quality2'
            }
          }
        ]
      },
      testData.constants.dates.FAKE_NOW,
      [
        { name: 'pointId', id: 'itemId' },
        { name: 'pointId', id: 'itemId' }
      ]
    ]);
  });

  it('should flush messages and manage addContent error', async () => {
    south['bufferedValues'] = [
      {
        item: { name: 'pointId', id: 'itemId' } as SouthConnectorItemEntity<SouthOPCUAItemSettings>,
        timestamp: testData.constants.dates.FAKE_NOW,
        value: 'value1',
        quality: 'quality1'
      }
    ];

    south.addContent = mock.fn(async () => {
      throw new Error('cache content error');
    });
    await south.flushMessages();
    assert.strictEqual(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.filter(
        c => c.arguments[0] === 'Error when flushing messages: cache content error'
      ).length,
      1
    );
  });

  it('should log disconnect error and still schedule reconnect when disconnect() also throws during connect recovery', async () => {
    south.createSession = mock.fn(() => {
      throw new Error('connect session error');
    });
    south.disconnect = mock.fn(async () => {
      throw new Error('disconnect error');
    });
    south['disconnecting'] = false;

    await south.connect();

    assert.strictEqual(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.filter(
        c => c.arguments[0] === 'Error while connecting to the OPCUA server: connect session error'
      ).length,
      1
    );
    assert.strictEqual(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.filter(
        c => c.arguments[0] === 'Error while disconnecting after failed connect: disconnect error'
      ).length,
      1
    );
    assert.notStrictEqual(south['reconnectTimeout'], null);
  });

  it('should skip HA group without reconnect for every device error code', async () => {
    const deviceErrorCodes = [
      'BadCommunicationError',
      'BadNoCommunication',
      'BadNotConnected',
      'BadDeviceFailure',
      'BadOutOfService',
      'BadTimeout'
    ];
    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;

    for (const code of deviceErrorCodes) {
      const mockedSession = {} as unknown as ClientSession;
      south['session'] = mockedSession;
      south.getHAValues = mock.fn(() => {
        throw new Error(`${code}: server reported device offline`);
      });
      disconnectMock.mock.resetCalls();

      const result = await south.historyQuery([configuration.items[0]], testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);

      assert.deepStrictEqual(result, { trackedInstant: null, value: null }, `Expected null for ${code}`);
      assert.strictEqual(disconnectMock.mock.calls.length, 0, `Expected no disconnect for ${code}`);
      assert.strictEqual(south['session'], mockedSession, `Expected session preserved for ${code}`);
    }
  });

  it('should skip DA group without reconnect for every device error code', async () => {
    const deviceErrorCodes = [
      'BadCommunicationError',
      'BadNoCommunication',
      'BadNotConnected',
      'BadDeviceFailure',
      'BadOutOfService',
      'BadTimeout'
    ];
    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;

    for (const code of deviceErrorCodes) {
      const mockedSession = {} as unknown as ClientSession;
      south['session'] = mockedSession;
      south.getDAValues = mock.fn(() => {
        throw new Error(`${code}: server reported device offline`);
      });
      disconnectMock.mock.resetCalls();

      const result = await south.directQuery([configuration.items[3]]);

      assert.strictEqual(result, null, `Expected null for ${code}`);
      assert.strictEqual(disconnectMock.mock.calls.length, 0, `Expected no disconnect for ${code}`);
      assert.strictEqual(south['session'], mockedSession, `Expected session preserved for ${code}`);
    }
  });

  it('should skip HA group without reconnect on node-opcua secure-channel transaction timeout', async () => {
    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;
    const mockedSession = {} as unknown as ClientSession;
    south['session'] = mockedSession;
    south.getHAValues = mock.fn(() => {
      throw new Error('Transaction has timed out ( timeout = 15000 ms , request = ReadRequest)');
    });

    const result = await south.historyQuery([configuration.items[0]], testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);

    assert.deepStrictEqual(result, { trackedInstant: null, value: null });
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    assert.strictEqual(south['session'], mockedSession);
  });

  it('should skip DA group without reconnect on node-opcua secure-channel transaction timeout', async () => {
    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;
    const mockedSession = {} as unknown as ClientSession;
    south['session'] = mockedSession;
    south.getDAValues = mock.fn(() => {
      throw new Error('Transaction has timed out ( timeout = 15000 ms , request = ReadRequest)');
    });

    const result = await south.directQuery([configuration.items[3]]);

    assert.strictEqual(result, null);
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    assert.strictEqual(south['session'], mockedSession);
  });

  it('should log a bounded message (no per-item name list) in HA device error log, however many items', async () => {
    const manyItems = Array.from({ length: 13 }, (_, i) => ({
      ...configuration.items[0],
      id: `id${i}`,
      name: `item${i}`
    }));
    south['session'] = {} as unknown as ClientSession;
    south.getHAValues = mock.fn(() => {
      throw new Error('BadTimeout: device timeout');
    });
    south.disconnect = mock.fn(async () => undefined);

    await south.historyQuery(manyItems, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);

    const errorCalls = (logger.warn as ReturnType<typeof mock.fn>).mock.calls;
    const deviceErrorLog = errorCalls.find(c => (c.arguments[1] as string)?.startsWith('HA read failed for 13 item(s)'));
    assert.ok(deviceErrorLog, 'Expected item count in device error log');
    assert.ok(
      !(deviceErrorLog.arguments[1] as string).includes('item0'),
      'Expected no per-item name preview — the log context carries item/group identity instead'
    );
    // None of manyItems share a group (group: null in the fixture), so the structured context is empty.
    assert.deepStrictEqual(deviceErrorLog.arguments[0], {});
  });

  it('should log a bounded message (no per-item name list) in DA device error log, however many nodes', async () => {
    const manyItems = Array.from({ length: 12 }, (_, i) => ({
      ...configuration.items[3],
      id: `id${i}`,
      name: `daItem${i}`
    }));
    south['session'] = {} as unknown as ClientSession;
    south.getDAValues = mock.fn(() => {
      throw new Error('BadDeviceFailure: device failure');
    });
    south.disconnect = mock.fn(async () => undefined);

    const result = await south.directQuery(manyItems);

    assert.strictEqual(result, null);
    const errorCalls = (logger.warn as ReturnType<typeof mock.fn>).mock.calls;
    const deviceErrorLog = errorCalls.find(c => (c.arguments[1] as string)?.startsWith('DA read failed for 12 node(s)'));
    assert.ok(deviceErrorLog, 'Expected node count in device error log');
    assert.ok(
      !(deviceErrorLog.arguments[1] as string).includes('daItem0'),
      'Expected no per-item name preview — the log context carries item/group identity instead'
    );
    // None of manyItems share a group (group: null in the fixture), so the structured context is empty.
    assert.deepStrictEqual(deviceErrorLog.arguments[0], {});
  });

  it('should carry group identity in the HA device error log context when items belong to a synced group', async () => {
    const group = {
      id: 'groupId1',
      name: 'group 1',
      scanMode: configuration.items[0].scanMode!,
      startTimeOffset: null,
      endTimeOffset: null,
      maxReadInterval: null,
      readDelay: null,
      recoveryStrategy: null,
      cachingStrategy: null,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };
    const groupedItems = Array.from({ length: 3 }, (_, i) => ({
      ...configuration.items[0],
      id: `id${i}`,
      name: `item${i}`,
      group,
      syncWithGroup: true
    }));
    south['session'] = {} as unknown as ClientSession;
    south.getHAValues = mock.fn(() => {
      throw new Error('BadTimeout: device timeout');
    });
    south.disconnect = mock.fn(async () => undefined);

    await south.historyQuery(groupedItems, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);

    const errorCalls = (logger.warn as ReturnType<typeof mock.fn>).mock.calls;
    const deviceErrorLog = errorCalls.find(c => (c.arguments[1] as string)?.startsWith('HA read failed for 3 item(s)'));
    assert.ok(deviceErrorLog, 'Expected item count in device error log');
    assert.deepStrictEqual(deviceErrorLog.arguments[0], { groupId: 'groupId1', groupName: 'group 1' });
  });

  it('should log error when flushMessages() rejects from the changed handler', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
    south['session'] = {
      createSubscription2: mock.fn(async () => subscriptionEmitter)
    } as unknown as ClientSession;

    south.addContent = mock.fn(async () => undefined);
    await south.subscribe([configuration.items[2]]);

    const flushError = new Error('unexpected flush error');
    south.flushMessages = mock.fn(async () => {
      throw flushError;
    });

    utilsOpcuaExports.parseOPCUAValue.mock.mockImplementation(() => 'parsedValue');
    south['connector'].settings.maxNumberOfMessages = 1;

    stream.emit('changed', { value: { value: 1, dataType: DataType.Float }, statusCode: StatusCodes.Good });
    // Two microtask turns are needed: one for the async fn rejection to propagate,
    // one for the .catch() handler to fire. flushPromises() (setImmediate-based, not faked)
    // drains the entire queue before the test resumes.
    await flushPromises();

    assert.ok(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.some(
        c =>
          (c.arguments[0] as string).includes('Error flushing messages from subscription') &&
          (c.arguments[0] as string).includes(flushError.message)
      )
    );
  });

  it('should trigger reconnect when subscription emits terminated event', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
    south['session'] = {
      createSubscription2: mock.fn(async () => subscriptionEmitter)
    } as unknown as ClientSession;

    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;

    await south.subscribe([configuration.items[2]]);

    subscriptionEmitter.emit('terminated');
    await flushPromises();

    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    assert.ok(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.some(
        c => (c.arguments[0] as string) === 'OPC-UA subscription terminated by server. Triggering reconnect'
      )
    );
  });

  it('should not trigger reconnect on terminated event when already disconnecting', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
    south['session'] = {
      createSubscription2: mock.fn(async () => subscriptionEmitter)
    } as unknown as ClientSession;

    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;

    await south.subscribe([configuration.items[2]]);
    south['disconnecting'] = true;

    subscriptionEmitter.emit('terminated');
    await flushPromises();

    assert.strictEqual(disconnectMock.mock.calls.length, 0);
  });

  it('should reset watchdog when subscription emits keepalive event', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
    south['session'] = {
      createSubscription2: mock.fn(async () => subscriptionEmitter)
    } as unknown as ClientSession;

    await south.subscribe([configuration.items[2]]);

    const watchdogBefore = south['subscriptionWatchdog'];
    subscriptionEmitter.emit('keepalive');
    const watchdogAfter = south['subscriptionWatchdog'];

    assert.ok(watchdogBefore !== null);
    assert.ok(watchdogAfter !== null);
    // A new timer was set (the reference changes after resetSubscriptionWatchdog)
    assert.notStrictEqual(watchdogBefore, watchdogAfter);
  });

  it('should log warning when subscription emits status_changed event', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
    south['session'] = {
      createSubscription2: mock.fn(async () => subscriptionEmitter)
    } as unknown as ClientSession;

    await south.subscribe([configuration.items[2]]);

    subscriptionEmitter.emit('status_changed', StatusCodes.BadTimeout);

    assert.ok(
      (logger.warn as ReturnType<typeof mock.fn>).mock.calls.some(c =>
        (c.arguments[0] as string).includes('OPC-UA subscription status changed')
      )
    );
  });

  it('should reset watchdog when a changed event is received on a monitored item', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
    south['session'] = {
      createSubscription2: mock.fn(async () => subscriptionEmitter)
    } as unknown as ClientSession;

    south.addContent = mock.fn(async () => undefined);
    utilsOpcuaExports.parseOPCUAValue.mock.mockImplementation(() => 'parsedValue');

    await south.subscribe([configuration.items[2]]);

    const watchdogBefore = south['subscriptionWatchdog'];
    stream.emit('changed', { value: { value: 1, dataType: DataType.Float }, statusCode: StatusCodes.Good });
    const watchdogAfter = south['subscriptionWatchdog'];

    assert.ok(watchdogBefore !== null);
    assert.ok(watchdogAfter !== null);
    assert.notStrictEqual(watchdogBefore, watchdogAfter);
  });

  it('should trigger reconnect when subscription watchdog fires after readTimeout ms', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
    south['session'] = {
      createSubscription2: mock.fn(async () => subscriptionEmitter)
    } as unknown as ClientSession;

    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;

    await south.subscribe([configuration.items[2]]);

    // Advance right up to (but not past) the configured readTimeout: must not fire yet
    mock.timers.tick(configuration.settings.readTimeout - 1);
    await flushPromises();
    assert.strictEqual(disconnectMock.mock.calls.length, 0);

    // Advance past the boundary: watchdog fires, using the connector's readTimeout, not a hardcoded value
    mock.timers.tick(1);
    await flushPromises();

    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    assert.ok(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.some(
        c =>
          (c.arguments[0] as string).includes('OPC-UA subscription watchdog') &&
          (c.arguments[0] as string).includes(String(configuration.settings.readTimeout))
      )
    );
  });

  it('should wait for the revised keepalive interval before the subscription watchdog fires', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    // Keepalive every 150 * 10 = 1500 ms, above the 1000 ms read timeout
    const subscriptionEmitter = Object.assign(new EventEmitter(), {
      terminate: mock.fn(async () => undefined),
      monitor: monitorFn,
      publishingInterval: 150,
      maxKeepAliveCount: 10
    });
    south['session'] = {
      createSubscription2: mock.fn(async () => subscriptionEmitter)
    } as unknown as ClientSession;
    configuration.settings.readTimeout = 1000;

    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;

    await south.subscribe([configuration.items[2]]);

    // Past the read timeout and a full keepalive interval: a healthy quiet subscription must not be reconnected
    mock.timers.tick(2999);
    await flushPromises();
    assert.strictEqual(disconnectMock.mock.calls.length, 0);

    // Two keepalive intervals without any keepalive or data: the watchdog fires and reports the actual timeout
    mock.timers.tick(1);
    await flushPromises();
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    assert.ok(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.some(c =>
        (c.arguments[0] as string).includes('no keepalive or data received for 3000 ms')
      )
    );
  });

  it('should use the read timeout as a floor when the keepalive interval is short', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const subscriptionEmitter = Object.assign(new EventEmitter(), {
      terminate: mock.fn(async () => undefined),
      monitor: monitorFn,
      publishingInterval: 100,
      maxKeepAliveCount: 2
    });
    south['session'] = {
      createSubscription2: mock.fn(async () => subscriptionEmitter)
    } as unknown as ClientSession;
    configuration.settings.readTimeout = 15000;

    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;

    await south.subscribe([configuration.items[2]]);

    mock.timers.tick(14999);
    await flushPromises();
    assert.strictEqual(disconnectMock.mock.calls.length, 0);

    mock.timers.tick(1);
    await flushPromises();
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
  });

  it('should schedule a reconnect after triggerReconnect() successfully disconnects', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
    south['session'] = {
      createSubscription2: mock.fn(async () => subscriptionEmitter)
    } as unknown as ClientSession;

    south.disconnect = mock.fn(async () => undefined);
    const connectMock = mock.fn(async () => undefined);
    south.connect = connectMock;

    await south.subscribe([configuration.items[2]]);

    subscriptionEmitter.emit('terminated');
    await flushPromises();

    assert.ok(south['reconnectTimeout'] !== null, 'reconnectTimeout should be armed after a successful disconnect');

    mock.timers.tick(configuration.settings.retryInterval);
    await flushPromises();
    assert.strictEqual(connectMock.mock.calls.length, 1);
  });

  it('should not schedule a reconnect after triggerReconnect() if the connector was disabled while disconnecting', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
    south['session'] = {
      createSubscription2: mock.fn(async () => subscriptionEmitter)
    } as unknown as ClientSession;

    south.disconnect = mock.fn(async () => undefined);
    const connectMock = mock.fn(async () => undefined);
    south.connect = connectMock;
    south['connector'].enabled = false;

    await south.subscribe([configuration.items[2]]);

    subscriptionEmitter.emit('terminated');
    await flushPromises();

    assert.strictEqual(south['reconnectTimeout'], null);
    south['connector'].enabled = true;
  });

  it('should not call disconnect() when triggerReconnect() runs while already disconnecting', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
    south['session'] = {
      createSubscription2: mock.fn(async () => subscriptionEmitter)
    } as unknown as ClientSession;

    const disconnectMock = mock.fn(async () => undefined);
    south.disconnect = disconnectMock;

    await south.subscribe([configuration.items[2]]);
    south['disconnecting'] = true;

    south['triggerReconnect']();
    await flushPromises();

    assert.strictEqual(disconnectMock.mock.calls.length, 0);
  });

  it('should log error when triggerReconnect disconnect() rejects', async () => {
    const stream = new CustomStream();
    stream.terminate = mock.fn();
    const monitorFn = mock.fn(() => stream);
    const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
    south['session'] = {
      createSubscription2: mock.fn(async () => subscriptionEmitter)
    } as unknown as ClientSession;

    south.disconnect = mock.fn(async () => {
      throw new Error('disconnect failed');
    });

    await south.subscribe([configuration.items[2]]);

    subscriptionEmitter.emit('terminated');
    await flushPromises();

    assert.ok(
      (logger.error as ReturnType<typeof mock.fn>).mock.calls.some(c =>
        (c.arguments[0] as string).includes('Error during reconnect after subscription issue')
      )
    );
  });

  it('explore should lazily create a session when not connected', async () => {
    const mockedClient = {
      close: mock.fn(async () => undefined),
      browse: mock.fn(async () => ({ references: [], continuationPoint: null }))
    };
    const createSessionMock = mock.fn(async () => mockedClient as unknown as ClientSession);
    south.createSession = createSessionMock;

    const entries = await south.explore(null);

    assert.strictEqual(createSessionMock.mock.calls.length, 1);
    assert.deepStrictEqual(entries, []);
  });

  it('explore should surface the connection error when the session cannot be created', async () => {
    south.createSession = mock.fn(async () => {
      throw new Error('connection refused');
    });

    await assert.rejects(() => south.explore(null), { message: 'connection refused' });
  });

  it('explore should browse the root and map references', async () => {
    const mockedClient = {
      close: mock.fn(async () => undefined),
      browse: mock.fn(async (_nodeId: string) => ({
        references: [
          { nodeId: 'ns=0;i=85', displayName: { text: 'Objects' }, browseName: { toString: () => 'Objects' }, nodeClass: NodeClass.Object },
          {
            nodeId: 'ns=1;s=Temperature',
            displayName: { text: 'Temperature' },
            browseName: { toString: () => 'Temperature' },
            nodeClass: NodeClass.Variable
          },
          { nodeId: 'ns=1;s=Start', displayName: { text: 'Start' }, browseName: { toString: () => 'Start' }, nodeClass: NodeClass.Method }
        ],
        continuationPoint: null
      })),
      browseNext: mock.fn(async () => ({ references: [], continuationPoint: null }))
    };
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    await south.connect();

    const entries = await south.explore(null);

    // Only one level browse - any other call is the batched property browse for the level's Variables
    assert.deepStrictEqual(
      mockedClient.browse.mock.calls.filter(call => typeof call.arguments[0] === 'string').map(call => call.arguments[0]),
      ['ns=0;i=85']
    );
    assert.deepStrictEqual(entries, [
      { id: 'ns=0;i=85', name: 'Objects', metadata: { type: 'Object', nodeId: 'ns=0;i=85' }, hasChildren: true },
      { id: 'ns=1;s=Temperature', name: 'Temperature', metadata: { type: 'Variable', nodeId: 'ns=1;s=Temperature' }, hasChildren: true },
      { id: 'ns=1;s=Start', name: 'Start', metadata: { type: 'Method', nodeId: 'ns=1;s=Start' }, hasChildren: false }
    ]);
  });

  it('explore should browse a given parent and follow continuation points', async () => {
    const browse = mock.fn(async (_nodeId: string) => ({
      references: [{ nodeId: 'ns=1;s=A', displayName: { text: 'A' }, browseName: { toString: () => 'A' }, nodeClass: NodeClass.Variable }],
      continuationPoint: Buffer.from([1])
    }));
    const browseNext = mock.fn(async () => ({
      references: [{ nodeId: 'ns=1;s=B', displayName: null, browseName: { toString: () => 'B' }, nodeClass: NodeClass.Variable }],
      continuationPoint: null
    }));
    const mockedClient = { close: mock.fn(async () => undefined), browse, browseNext };
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    await south.connect();

    const entries = await south.explore('ns=1;s=Folder');

    assert.strictEqual(browse.mock.calls[0].arguments[0], 'ns=1;s=Folder');
    assert.strictEqual(browseNext.mock.calls.length, 1);
    assert.deepStrictEqual(entries, [
      { id: 'ns=1;s=A', name: 'A', metadata: { type: 'Variable', nodeId: 'ns=1;s=A' }, hasChildren: true },
      { id: 'ns=1;s=B', name: 'B', metadata: { type: 'Variable', nodeId: 'ns=1;s=B' }, hasChildren: true }
    ]);
  });

  it('explore should rethrow a session-expired error with a clear message', async () => {
    const mockedClient = {
      close: mock.fn(async () => undefined),
      browse: mock.fn(async () => {
        throw new Error('BadSessionIdInvalid');
      })
    };
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    await south.connect();

    await assert.rejects(
      () => south.explore(null),
      (error: Error) => error.message.includes('explore session expired')
    );
  });

  it('explore should rethrow non-session errors as-is', async () => {
    const mockedClient = {
      close: mock.fn(async () => undefined),
      browse: mock.fn(async () => {
        throw new Error('some other error');
      })
    };
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    await south.connect();

    await assert.rejects(() => south.explore(null), { message: 'some other error' });
  });

  it('explore should attach current value, description, unit and range for variables that expose them', async () => {
    const browse = mock.fn(async (arg: unknown) => {
      if (typeof arg === 'string') {
        return {
          references: [
            {
              nodeId: 'ns=1;s=Temperature',
              displayName: { text: 'Temperature' },
              browseName: { toString: () => 'Temperature' },
              nodeClass: NodeClass.Variable
            },
            {
              nodeId: 'ns=1;s=Flag',
              displayName: { text: 'Flag' },
              browseName: { toString: () => 'Flag' },
              nodeClass: NodeClass.Variable
            }
          ],
          continuationPoint: null
        };
      }
      // batched property-discovery browse: one BrowseResult per requested variable, same order
      return (arg as Array<string>).map(nodeId =>
        nodeId === 'ns=1;s=Temperature'
          ? {
              references: [
                { nodeId: 'ns=1;s=Temperature.EU', browseName: { name: 'EngineeringUnits' }, nodeClass: NodeClass.Variable },
                { nodeId: 'ns=1;s=Temperature.Range', browseName: { name: 'EURange' }, nodeClass: NodeClass.Variable }
              ]
            }
          : { references: [] }
      );
    });
    const read = mock.fn(async (arg: unknown) => {
      const valuesByNodeIdAndAttribute: Record<string, unknown> = {
        [`ns=1;s=Temperature|${AttributeIds.Value}`]: { statusCode: { value: 0 }, value: { value: 21.5, dataType: DataType.Double } },
        [`ns=1;s=Temperature|${AttributeIds.Description}`]: { statusCode: { value: 0 }, value: { value: { text: 'Reactor temperature' } } },
        [`ns=1;s=Flag|${AttributeIds.Value}`]: { statusCode: { value: 0 }, value: { value: true, dataType: DataType.Boolean } },
        // No description exposed for Flag - left out rather than set to an empty string
        [`ns=1;s=Flag|${AttributeIds.Description}`]: { statusCode: { value: StatusCodes.BadAttributeIdInvalid.value }, value: {} },
        [`ns=1;s=Temperature.EU|${AttributeIds.Value}`]: { statusCode: { value: 0 }, value: { value: { displayName: { text: '°C' } } } },
        [`ns=1;s=Temperature.Range|${AttributeIds.Value}`]: { statusCode: { value: 0 }, value: { value: { low: -20, high: 120 } } }
      };
      return (arg as Array<{ nodeId: string; attributeId: number }>).map(
        ({ nodeId, attributeId }) => valuesByNodeIdAndAttribute[`${nodeId}|${attributeId}`]
      );
    });
    const mockedClient = { close: mock.fn(async () => undefined), browse, read };
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    await south.connect();
    // parseOPCUAValue itself is unit-tested separately (utils-opcua.spec.ts) and mocked here — just
    // prove explore() wires the read DataValue through to it and uses whatever it returns, in order
    // (Temperature is read before Flag, matching the browsed reference order).
    const parsedValues = ['21.5', 'true'];
    let parseCallIndex = 0;
    utilsOpcuaExports.parseOPCUAValue.mock.mockImplementation((): string | null => parsedValues[parseCallIndex++]);

    const entries = await south.explore(null);

    assert.deepStrictEqual(entries, [
      {
        id: 'ns=1;s=Temperature',
        name: 'Temperature',
        metadata: {
          nodeId: 'ns=1;s=Temperature',
          type: 'Variable',
          value: '21.5',
          description: 'Reactor temperature',
          unit: '°C',
          min: -20,
          max: 120
        },
        hasChildren: true
      },
      {
        id: 'ns=1;s=Flag',
        name: 'Flag',
        metadata: { nodeId: 'ns=1;s=Flag', type: 'Variable', value: 'true' },
        hasChildren: true
      }
    ]);
    // 1 top-level browse + 1 batched property-discovery browse (never one browse per variable)
    assert.strictEqual(browse.mock.calls.length, 2);
    // 1 batched description+value read + 1 batched property-value read (never one read per variable)
    assert.strictEqual(read.mock.calls.length, 2);
    assert.strictEqual((read.mock.calls[0].arguments[0] as Array<unknown>).length, 4);
  });

  it('explore should skip value/unit reads entirely when the browsed level has no variables', async () => {
    const browse = mock.fn(async () => ({
      references: [
        { nodeId: 'ns=1;s=Folder', displayName: { text: 'Folder' }, browseName: { toString: () => 'Folder' }, nodeClass: NodeClass.Object }
      ],
      continuationPoint: null
    }));
    const read = mock.fn(async () => []);
    const mockedClient = { close: mock.fn(async () => undefined), browse, read };
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    await south.connect();

    const entries = await south.explore(null);

    assert.deepStrictEqual(entries, [
      { id: 'ns=1;s=Folder', name: 'Folder', metadata: { nodeId: 'ns=1;s=Folder', type: 'Object' }, hasChildren: true }
    ]);
    assert.strictEqual(browse.mock.calls.length, 1); // only the top-level browse — no property-discovery browse
    assert.strictEqual(read.mock.calls.length, 0);
  });

  it('explore should return plain entries when reading value/unit fails (server does not support it)', async () => {
    const browse = mock.fn(async (arg: unknown) => {
      if (typeof arg === 'string') {
        return {
          references: [
            {
              nodeId: 'ns=1;s=Temperature',
              displayName: { text: 'Temperature' },
              browseName: { toString: () => 'Temperature' },
              nodeClass: NodeClass.Variable
            }
          ],
          continuationPoint: null
        };
      }
      throw new Error('BadNotSupported');
    });
    const read = mock.fn(async () => {
      throw new Error('BadNotSupported');
    });
    const mockedClient = { close: mock.fn(async () => undefined), browse, read };
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    await south.connect();

    const entries = await south.explore(null);

    assert.deepStrictEqual(entries, [
      {
        id: 'ns=1;s=Temperature',
        name: 'Temperature',
        metadata: { nodeId: 'ns=1;s=Temperature', type: 'Variable' },
        hasChildren: true
      }
    ]);
  });

  describe('caching strategy filtering', () => {
    const buildDaItem = (
      id: string,
      name: string,
      overrides: Partial<SouthConnectorItemEntity<SouthOPCUAItemSettings>> = {}
    ): SouthConnectorItemEntity<SouthOPCUAItemSettings> => ({
      ...configuration.items[3],
      id,
      name,
      settings: { ...configuration.items[3].settings, nodeId: `ns=3;s=${name}` },
      cachingStrategy: 'allValues',
      thresholdType: null,
      threshold: null,
      rangeLow: null,
      rangeHigh: null,
      maxCachingInterval: null,
      ...overrides
    });

    const buildHaItem = (
      id: string,
      name: string,
      overrides: Partial<SouthConnectorItemEntity<SouthOPCUAItemSettings>> = {}
    ): SouthConnectorItemEntity<SouthOPCUAItemSettings> => ({
      ...configuration.items[0],
      id,
      name,
      settings: { ...configuration.items[0].settings, nodeId: `ns=3;s=${name}` },
      cachingStrategy: 'allValues',
      thresholdType: null,
      threshold: null,
      rangeLow: null,
      rangeHigh: null,
      maxCachingInterval: null,
      ...overrides
    });

    describe('direct/DA query path (directQuery)', () => {
      it('should suppress a no-change value under cachingStrategy=onChange', async () => {
        south['session'] = {} as unknown as ClientSession;
        const item = buildDaItem('daId1', 'daItem1', { cachingStrategy: 'onChange' });
        south.getDAValues = mock.fn(async () => [
          { pointId: 'daItem1', timestamp: testData.constants.dates.FAKE_NOW, data: { value: 42, quality: 'Good' } }
        ]);
        const addContentMock = mock.fn(
          async (_data: OIBusContent, _queryTime: string, _items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>): Promise<void> =>
            undefined
        );
        south.addContent = addContentMock;
        (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(
          () =>
            new Map([
              [
                'daId1',
                {
                  itemId: 'daId1',
                  groupId: null,
                  queryTime: testData.constants.dates.DATE_1,
                  value: 42,
                  trackedInstant: testData.constants.dates.DATE_1
                }
              ]
            ])
        );

        await south.directQuery([item]);

        assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[0], { type: 'time-values', content: [] });
        assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[2], []);
        assert.deepStrictEqual(
          (southCacheRepository.saveItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.calls[0].arguments,
          ['southId', []]
        );
      });

      it('should cache a threshold-exceeding change', async () => {
        south['session'] = {} as unknown as ClientSession;
        const item = buildDaItem('daId1', 'daItem1', { cachingStrategy: 'threshold', thresholdType: 'absolute', threshold: 5 });
        south.getDAValues = mock.fn(async () => [
          { pointId: 'daItem1', timestamp: testData.constants.dates.FAKE_NOW, data: { value: 42, quality: 'Good' } }
        ]);
        const addContentMock = mock.fn(
          async (_data: OIBusContent, _queryTime: string, _items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>): Promise<void> =>
            undefined
        );
        south.addContent = addContentMock;
        (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(
          () =>
            new Map([
              [
                'daId1',
                {
                  itemId: 'daId1',
                  groupId: null,
                  queryTime: testData.constants.dates.DATE_1,
                  value: 30,
                  trackedInstant: testData.constants.dates.DATE_1
                }
              ]
            ])
        );

        await south.directQuery([item]);

        assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[0], {
          type: 'time-values',
          content: [{ pointId: 'daItem1', timestamp: testData.constants.dates.FAKE_NOW, data: { value: 42, quality: 'Good' } }]
        });
        assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[2], [item]);
        assert.deepStrictEqual(
          (southCacheRepository.saveItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.calls[0].arguments[1],
          [{ itemId: 'daId1', value: 42, instant: testData.constants.dates.FAKE_NOW }]
        );
      });

      it('should compute a percentage-of-span threshold correctly, caching one item and suppressing another', async () => {
        south['session'] = {} as unknown as ClientSession;
        // rangeLow=0, rangeHigh=100 -> span=100; threshold=10% -> 10 absolute units
        const overItem = buildDaItem('daId1', 'daItem1', {
          cachingStrategy: 'threshold',
          thresholdType: 'percentage',
          threshold: 10,
          rangeLow: 0,
          rangeHigh: 100
        });
        const underItem = buildDaItem('daId2', 'daItem2', {
          cachingStrategy: 'threshold',
          thresholdType: 'percentage',
          threshold: 10,
          rangeLow: 0,
          rangeHigh: 100
        });
        south.getDAValues = mock.fn(async () => [
          { pointId: 'daItem1', timestamp: testData.constants.dates.FAKE_NOW, data: { value: 42, quality: 'Good' } },
          { pointId: 'daItem2', timestamp: testData.constants.dates.FAKE_NOW, data: { value: 25, quality: 'Good' } }
        ]);
        const addContentMock = mock.fn(
          async (_data: OIBusContent, _queryTime: string, _items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>): Promise<void> =>
            undefined
        );
        south.addContent = addContentMock;
        (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(
          () =>
            new Map([
              [
                'daId1',
                {
                  itemId: 'daId1',
                  groupId: null,
                  queryTime: testData.constants.dates.DATE_1,
                  value: 20,
                  trackedInstant: testData.constants.dates.DATE_1
                }
              ],
              [
                'daId2',
                {
                  itemId: 'daId2',
                  groupId: null,
                  queryTime: testData.constants.dates.DATE_1,
                  value: 20,
                  trackedInstant: testData.constants.dates.DATE_1
                }
              ]
            ])
        );

        await south.directQuery([overItem, underItem]);

        assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[0], {
          type: 'time-values',
          content: [{ pointId: 'daItem1', timestamp: testData.constants.dates.FAKE_NOW, data: { value: 42, quality: 'Good' } }]
        });
        assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[2], [overItem]);
      });

      it('should cache when maxCachingInterval elapses even without a qualifying change', async () => {
        south['session'] = {} as unknown as ClientSession;
        const item = buildDaItem('daId1', 'daItem1', { cachingStrategy: 'onChange', maxCachingInterval: 1000 });
        south.getDAValues = mock.fn(async () => [
          { pointId: 'daItem1', timestamp: testData.constants.dates.FAKE_NOW, data: { value: 42, quality: 'Good' } }
        ]);
        const addContentMock = mock.fn(
          async (_data: OIBusContent, _queryTime: string, _items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>): Promise<void> =>
            undefined
        );
        south.addContent = addContentMock;
        // Identical value (no onChange-qualifying diff), but the cached instant is far in the past.
        (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(
          () =>
            new Map([
              [
                'daId1',
                {
                  itemId: 'daId1',
                  groupId: null,
                  queryTime: testData.constants.dates.DATE_1,
                  value: 42,
                  trackedInstant: testData.constants.dates.DATE_1
                }
              ]
            ])
        );

        await south.directQuery([item]);

        assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[0], {
          type: 'time-values',
          content: [{ pointId: 'daItem1', timestamp: testData.constants.dates.FAKE_NOW, data: { value: 42, quality: 'Good' } }]
        });
      });

      it('should always cache the very first read for an item regardless of strategy', async () => {
        south['session'] = {} as unknown as ClientSession;
        const item = buildDaItem('daId1', 'daItem1', { cachingStrategy: 'onChange' });
        south.getDAValues = mock.fn(async () => [
          { pointId: 'daItem1', timestamp: testData.constants.dates.FAKE_NOW, data: { value: 42, quality: 'Good' } }
        ]);
        const addContentMock = mock.fn(
          async (_data: OIBusContent, _queryTime: string, _items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>): Promise<void> =>
            undefined
        );
        south.addContent = addContentMock;
        // getItemsLastValues default mock returns an empty Map (no prior cached state)

        await south.directQuery([item]);

        assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[0], {
          type: 'time-values',
          content: [{ pointId: 'daItem1', timestamp: testData.constants.dates.FAKE_NOW, data: { value: 42, quality: 'Good' } }]
        });
      });

      it('should call saveItemsLastValues with exactly the items actually cached in the cycle', async () => {
        south['session'] = {} as unknown as ClientSession;
        const suppressedItem = buildDaItem('daId1', 'daItem1', { cachingStrategy: 'onChange' });
        const cachedItem = buildDaItem('daId2', 'daItem2', { cachingStrategy: 'onChange' });
        south.getDAValues = mock.fn(async () => [
          { pointId: 'daItem1', timestamp: testData.constants.dates.FAKE_NOW, data: { value: 42, quality: 'Good' } },
          { pointId: 'daItem2', timestamp: testData.constants.dates.FAKE_NOW, data: { value: 7, quality: 'Good' } }
        ]);
        const addContentMock = mock.fn(
          async (_data: OIBusContent, _queryTime: string, _items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>): Promise<void> =>
            undefined
        );
        south.addContent = addContentMock;
        (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(
          () =>
            new Map([
              [
                'daId1',
                {
                  itemId: 'daId1',
                  groupId: null,
                  queryTime: testData.constants.dates.DATE_1,
                  value: 42,
                  trackedInstant: testData.constants.dates.DATE_1
                }
              ],
              [
                'daId2',
                {
                  itemId: 'daId2',
                  groupId: null,
                  queryTime: testData.constants.dates.DATE_1,
                  value: 1,
                  trackedInstant: testData.constants.dates.DATE_1
                }
              ]
            ])
        );

        await south.directQuery([suppressedItem, cachedItem]);

        assert.deepStrictEqual(
          (southCacheRepository.saveItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.calls[0].arguments,
          ['southId', [{ itemId: 'daId2', value: 7, instant: testData.constants.dates.FAKE_NOW }]]
        );
      });
    });

    describe('polling/HA query path (getHAValues)', () => {
      const singleRoundTripHistoryRead = (pointValue: string) =>
        mock.fn(() => ({
          responseHeader: { serviceResult: StatusCodes.Good },
          results: [
            {
              historyData: {
                dataValues: [
                  {
                    sourceTimestamp: new Date(testData.constants.dates.FAKE_NOW),
                    value: { value: pointValue, dataType: DataType.String },
                    statusCode: StatusCodes.Good
                  }
                ]
              },
              statusCode: StatusCodes.Good,
              continuationPoint: false
            }
          ]
        }));

      it('should suppress a no-change value under cachingStrategy=onChange', async () => {
        const item = buildHaItem('haId1', 'haItem1', { cachingStrategy: 'onChange' });
        const client = { historyRead: singleRoundTripHistoryRead('42') } as unknown as ClientSession;
        utilsOpcuaExports.parseOPCUAValue.mock.mockImplementation((): string | null => '42');
        const addContentMock = mock.fn(
          async (_data: OIBusContent, _queryTime: string, _items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>): Promise<void> =>
            undefined
        );
        south.addContent = addContentMock;
        (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(
          () =>
            new Map([
              [
                'haId1',
                {
                  itemId: 'haId1',
                  groupId: null,
                  queryTime: testData.constants.dates.DATE_1,
                  value: '42',
                  trackedInstant: testData.constants.dates.DATE_1
                }
              ]
            ])
        );

        await south.getHAValues([item], testData.constants.dates.FAKE_NOW, testData.constants.dates.FAKE_NOW, client, false);

        assert.strictEqual(addContentMock.mock.calls.length, 1);
        assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[0], { type: 'time-values', content: [] });
        assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[2], []);
        assert.deepStrictEqual(
          (southCacheRepository.saveItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.calls[0].arguments,
          ['southId', []]
        );
      });

      it('should always cache the very first read for an item regardless of strategy', async () => {
        const item = buildHaItem('haId1', 'haItem1', { cachingStrategy: 'onChange' });
        const client = { historyRead: singleRoundTripHistoryRead('42') } as unknown as ClientSession;
        utilsOpcuaExports.parseOPCUAValue.mock.mockImplementation((): string | null => '42');
        const addContentMock = mock.fn(
          async (_data: OIBusContent, _queryTime: string, _items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>): Promise<void> =>
            undefined
        );
        south.addContent = addContentMock;
        // getItemsLastValues default mock returns an empty Map (no prior cached state)

        await south.getHAValues([item], testData.constants.dates.FAKE_NOW, testData.constants.dates.FAKE_NOW, client, false);

        const content = addContentMock.mock.calls[0].arguments[0] as OIBusContent;
        assert.strictEqual((content.content as Array<unknown>).length, 1);
        assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[2], [item]);
      });
    });

    describe('subscription path (never wrote to south_item_cache before this feature)', () => {
      it('should suppress a no-change value at push time (never buffered, addContent not called for it)', async () => {
        const stream = new CustomStream();
        stream.terminate = mock.fn();
        const monitorFn = mock.fn(() => stream);
        const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
        south['session'] = { createSubscription2: mock.fn(async () => subscriptionEmitter) } as unknown as ClientSession;
        const item = buildHaItem('subId1', 'subItem1', { cachingStrategy: 'onChange' });
        (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(
          () =>
            new Map([
              [
                'subId1',
                {
                  itemId: 'subId1',
                  groupId: null,
                  queryTime: testData.constants.dates.DATE_1,
                  value: 'parsedValue',
                  trackedInstant: testData.constants.dates.DATE_1
                }
              ]
            ])
        );

        await south.subscribe([item]);
        utilsOpcuaExports.parseOPCUAValue.mock.mockImplementation((): string | null => 'parsedValue');
        stream.emit('changed', {
          value: { value: 1, dataType: DataType.Null },
          sourceTimestamp: DateTime.now(),
          statusCode: StatusCodes.Good
        });

        assert.deepStrictEqual(south['bufferedValues'], []);
      });

      it('should cache a changed value at push time and persist it via saveItemsLastValues on flush', async () => {
        const stream = new CustomStream();
        stream.terminate = mock.fn();
        const monitorFn = mock.fn(() => stream);
        const subscriptionEmitter = Object.assign(new EventEmitter(), { terminate: mock.fn(async () => undefined), monitor: monitorFn });
        south['session'] = { createSubscription2: mock.fn(async () => subscriptionEmitter) } as unknown as ClientSession;
        const item = buildHaItem('subId1', 'subItem1', { cachingStrategy: 'onChange' });
        // No prior cached state: first value is always cached regardless of strategy.

        // A prior test in this suite (`south['connector'].settings.maxNumberOfMessages = 1`) mutates
        // the shared `configuration` object in place — `south['connector']` is that same reference,
        // not a clone — so reset it explicitly rather than depend on suite ordering: a threshold of 1
        // would auto-trigger flushMessages() synchronously at push time and empty bufferedValues
        // before this test can observe the buffered (not-yet-flushed) state.
        south['connector'].settings.maxNumberOfMessages = 1000;

        await south.subscribe([item]);
        utilsOpcuaExports.parseOPCUAValue.mock.mockImplementation((): string | null => 'parsedValue');
        stream.emit('changed', {
          value: { value: 1, dataType: DataType.Null },
          sourceTimestamp: DateTime.now(),
          statusCode: StatusCodes.Good
        });

        assert.strictEqual(south['bufferedValues'].length, 1);
        assert.strictEqual(south['bufferedValues'][0].item, item);

        const addContentMock = mock.fn(
          async (_data: OIBusContent, _queryTime: string, _items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>): Promise<void> =>
            undefined
        );
        south.addContent = addContentMock;
        await south.flushMessages();

        assert.strictEqual(addContentMock.mock.calls.length, 1);
        assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[2], [item]);
        assert.deepStrictEqual(
          (southCacheRepository.saveItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.calls[0].arguments,
          ['southId', [{ itemId: 'subId1', value: 'parsedValue', instant: testData.constants.dates.FAKE_NOW }]]
        );
      });
    });
  });

  it('discover should flatten a recursive walk into one record per Variable, never descending into a Variable itself', async () => {
    const browseForDiscovery = mock.fn(async (parentId: string | null) => {
      if (parentId === null) {
        return [
          { id: 'ns=1;s=Folder', name: 'Folder', metadata: { nodeId: 'ns=1;s=Folder', type: 'Object' }, hasChildren: true },
          {
            id: 'ns=1;s=Temperature',
            name: 'Temperature',
            metadata: { nodeId: 'ns=1;s=Temperature', type: 'Variable' },
            hasChildren: true
          }
        ];
      }
      if (parentId === 'ns=1;s=Folder') {
        return [
          {
            id: 'ns=1;s=Folder.Pressure',
            name: 'Pressure',
            metadata: { nodeId: 'ns=1;s=Folder.Pressure', type: 'Variable' },
            hasChildren: false
          }
        ];
      }
      // Would only be reached if discover() incorrectly descended into a Variable's own properties.
      throw new Error(`unexpected browseForDiscovery(${parentId})`);
    });
    south.browseForDiscovery = browseForDiscovery;

    const records = await south.discover({ rootNodeId: null });

    // Depth-first: the root's first entry (the folder) is fully walked — pushing its Pressure leaf —
    // before the loop moves on to the root's second entry (Temperature).
    assert.deepStrictEqual(records, [
      // `path` is relative to the discovery root, so that two Variables of the same name in different folders differ
      { id: 'ns=1;s=Folder.Pressure', name: 'Pressure', path: 'Folder/Pressure', nodeId: 'ns=1;s=Folder.Pressure', type: 'Variable' },
      { id: 'ns=1;s=Temperature', name: 'Temperature', path: 'Temperature', nodeId: 'ns=1;s=Temperature', type: 'Variable' }
    ]);
    assert.strictEqual(browseForDiscovery.mock.calls.length, 2);
  });

  it('discover should record a picked Variable itself and walk a picked folder, paths starting with its name', async () => {
    south.readNodesForDiscovery = mock.fn(async (_nodeIds: Array<string>): Promise<Array<SouthConnectorExploreEntry>> => [
      { id: 'ns=1;s=Flow', name: 'Flow', metadata: { nodeId: 'ns=1;s=Flow', type: 'Variable', unit: 'L/min' }, hasChildren: true },
      { id: 'ns=1;s=Pumps', name: 'Pumps', metadata: { nodeId: 'ns=1;s=Pumps', type: 'Object' }, hasChildren: true }
    ]);
    south.browseForDiscovery = mock.fn(async (_parentId: string | null): Promise<Array<SouthConnectorExploreEntry>> => [
      { id: 'ns=1;s=Pumps.Speed', name: 'Speed', metadata: { nodeId: 'ns=1;s=Pumps.Speed', type: 'Variable' }, hasChildren: true },
      // picked as well: recorded once
      { id: 'ns=1;s=Flow', name: 'Flow', metadata: { nodeId: 'ns=1;s=Flow', type: 'Variable', unit: 'L/min' }, hasChildren: true }
    ]);

    const records = await south.discover({ nodeIds: ['ns=1;s=Flow', 'ns=1;s=Pumps'], rootNodeId: 'ignored' });

    assert.deepStrictEqual((south.readNodesForDiscovery as unknown as Mock<() => void>).mock.calls[0].arguments, [
      ['ns=1;s=Flow', 'ns=1;s=Pumps']
    ]);
    assert.deepStrictEqual((south.browseForDiscovery as unknown as Mock<() => void>).mock.calls[0].arguments, ['ns=1;s=Pumps']);
    assert.deepStrictEqual(records, [
      { id: 'ns=1;s=Flow', name: 'Flow', path: 'Flow', nodeId: 'ns=1;s=Flow', type: 'Variable', unit: 'L/min' },
      { id: 'ns=1;s=Pumps.Speed', name: 'Speed', path: 'Pumps/Speed', nodeId: 'ns=1;s=Pumps.Speed', type: 'Variable' }
    ]);
  });

  it('readNodesForDiscovery should read the picked nodes name and class, and the static metadata of the Variables', async () => {
    const { mockedClient } = mockAddressSpace(1);
    const read = mockedClient.read;
    mockedClient.read = mock.fn(async (arg: unknown) => {
      const nodes = arg as Array<{ nodeId: string; attributeId: number }>;
      if (nodes.some(node => node.attributeId === AttributeIds.NodeClass)) {
        return nodes.map(({ nodeId, attributeId }) =>
          attributeId === AttributeIds.NodeClass
            ? { statusCode: { value: 0 }, value: { value: nodeId === 'ns=1;s=V0' ? NodeClass.Variable : NodeClass.Object } }
            : { statusCode: { value: 0 }, value: { value: { text: `${nodeId} name` } } }
        );
      }
      return read(arg);
    }) as unknown as typeof read;
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    await south.connect();

    const entries = await south.readNodesForDiscovery(['ns=1;s=V0', 'ns=1;s=Folder']);

    assert.deepStrictEqual(entries, [
      {
        id: 'ns=1;s=V0',
        name: 'ns=1;s=V0 name',
        metadata: { nodeId: 'ns=1;s=V0', type: 'Variable', description: 'ns=1;s=V0 description', unit: 'bar', min: 0, max: 10 },
        hasChildren: true
      },
      { id: 'ns=1;s=Folder', name: 'ns=1;s=Folder name', metadata: { nodeId: 'ns=1;s=Folder', type: 'Object' }, hasChildren: true }
    ]);
  });

  it('readNodesForDiscovery should fail on a picked node that does not exist', async () => {
    const { mockedClient } = mockAddressSpace(0);
    mockedClient.read = mock.fn(async (arg: unknown) =>
      (arg as Array<unknown>).map(() => ({ statusCode: { value: 0x80340000, name: 'BadNodeIdUnknown' }, value: { value: null } }))
    ) as unknown as typeof mockedClient.read;
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    await south.connect();

    await assert.rejects(south.readNodesForDiscovery(['ns=1;s=Gone']), new Error('Node ns=1;s=Gone could not be read: BadNodeIdUnknown'));
  });

  it('discover should default to browsing from the root when the scope has no rootNodeId', async () => {
    const browseForDiscovery = mock.fn(async (_parentId: string | null): Promise<Array<SouthConnectorExploreEntry>> => []);
    south.browseForDiscovery = browseForDiscovery;

    await south.discover({});

    assert.strictEqual(browseForDiscovery.mock.calls[0].arguments[0], null);
  });

  it('discover should start from the configured rootNodeId', async () => {
    const browseForDiscovery = mock.fn(async (_parentId: string | null): Promise<Array<SouthConnectorExploreEntry>> => []);
    south.browseForDiscovery = browseForDiscovery;

    await south.discover({ rootNodeId: 'ns=1;s=CustomRoot' });

    assert.strictEqual(browseForDiscovery.mock.calls[0].arguments[0], 'ns=1;s=CustomRoot');
  });

  it('discover should return an empty array for an empty subtree', async () => {
    south.browseForDiscovery = mock.fn(async () => []);

    const records = await south.discover({ rootNodeId: 'ns=1;s=Empty' });

    assert.deepStrictEqual(records, []);
  });

  /** A one-level address space of `variableCount` Variables (`ns=1;s=V<i>`), each with an EngineeringUnits
   *  and an EURange property, answering every read with a description/unit/range and counting requests. */
  function mockAddressSpace(variableCount: number) {
    const variableIds = Array.from({ length: variableCount }, (_, i) => `ns=1;s=V${i}`);
    const browse = mock.fn(async (arg: unknown) => {
      if (typeof arg === 'string') {
        return {
          references: variableIds.map(nodeId => ({
            nodeId,
            displayName: { text: nodeId },
            browseName: { toString: () => nodeId },
            nodeClass: NodeClass.Variable
          })),
          continuationPoint: null
        };
      }
      return (arg as Array<string>).map(nodeId => ({
        references: [
          { nodeId: `${nodeId}.EU`, browseName: { name: 'EngineeringUnits' }, nodeClass: NodeClass.Variable },
          { nodeId: `${nodeId}.Range`, browseName: { name: 'EURange' }, nodeClass: NodeClass.Variable }
        ]
      }));
    });
    const read = mock.fn(async (arg: unknown) =>
      (arg as Array<{ nodeId: string; attributeId: number }>).map(({ nodeId, attributeId }) => {
        if (nodeId.endsWith('.EU')) return { statusCode: { value: 0 }, value: { value: { displayName: { text: 'bar' } } } };
        if (nodeId.endsWith('.Range')) return { statusCode: { value: 0 }, value: { value: { low: 0, high: 10 } } };
        if (attributeId === AttributeIds.Description)
          return { statusCode: { value: 0 }, value: { value: { text: `${nodeId} description` } } };
        return { statusCode: { value: 0 }, value: { value: 1, dataType: DataType.Double } };
      })
    );
    const mockedClient = { close: mock.fn(async () => undefined), browse, read, browseNext: mock.fn() };
    return { variableIds, browse, read, mockedClient };
  }

  it('discover should record static metadata (description, unit, range) but never read live values, unlike explore', async () => {
    const { browse, read, mockedClient } = mockAddressSpace(1);
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    await south.connect();

    const records = await south.discover({ rootNodeId: 'ns=1;s=Folder' });

    // No `value` - a monitored node's identity in the diff never depends on its live value, which would
    // otherwise change on every single run. Static metadata, on the other hand, is exactly what the diff
    // should notice changing.
    assert.deepStrictEqual(records, [
      {
        id: 'ns=1;s=V0',
        name: 'ns=1;s=V0',
        path: 'ns=1;s=V0',
        nodeId: 'ns=1;s=V0',
        type: 'Variable',
        description: 'ns=1;s=V0 description',
        unit: 'bar',
        min: 0,
        max: 10
      }
    ]);
    const readAttributes = read.mock.calls.flatMap(call =>
      (call.arguments[0] as Array<{ nodeId: string; attributeId: number }>).map(node => node)
    );
    assert.ok(!readAttributes.some(node => node.nodeId === 'ns=1;s=V0' && node.attributeId === AttributeIds.Value));
    // 1 folder browse + 1 batched property browse; the Variable itself is never walked into.
    assert.strictEqual(browse.mock.calls.length, 2);
  });

  it('discover should fail the run, instead of silently dropping metadata, when a metadata request fails', async () => {
    const { mockedClient } = mockAddressSpace(1);
    mockedClient.read = mock.fn(async () => {
      throw new Error('BadTooManyOperations');
    });
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    await south.connect();

    await assert.rejects(() => south.discover({ rootNodeId: 'ns=1;s=Folder' }), { message: 'BadTooManyOperations' });
  });

  it("should split metadata reads and browses into chunks within the server's advertised operation limits", async () => {
    readOperationLimits.mock.mockImplementation(async () => ({ maxNodesPerRead: 4, maxNodesPerBrowse: 2 }));
    const { variableIds, browse, read, mockedClient } = mockAddressSpace(5);
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    await south.connect();

    const entries = await south.explore('ns=1;s=Folder');

    // Every chunk respects its limit...
    for (const call of read.mock.calls) {
      assert.ok((call.arguments[0] as Array<unknown>).length <= 4);
    }
    const propertyBrowses = browse.mock.calls.filter(call => Array.isArray(call.arguments[0]));
    assert.deepStrictEqual(
      propertyBrowses.map(call => (call.arguments[0] as Array<string>).length),
      [2, 2, 1]
    );
    // 5 variables x (description + value) = 10 attributes in chunks of 4, then 10 properties in chunks of 4
    assert.strictEqual(read.mock.calls.length, 6);
    // ...and the results are still stitched back to the right variable, in order.
    assert.deepStrictEqual(
      entries.map(entry => [entry.id, entry.metadata.description, entry.metadata.unit, entry.metadata.max]),
      variableIds.map(nodeId => [nodeId, `${nodeId} description`, 'bar', 10])
    );
  });

  it('should read the operation limits once per session, not once per request', async () => {
    const { mockedClient } = mockAddressSpace(2);
    south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
    await south.connect();

    await south.explore('ns=1;s=Folder');
    await south.explore('ns=1;s=Folder');

    assert.strictEqual(readOperationLimits.mock.calls.length, 1);
  });

  it('should fall back to a default batch size when the server limits are unreadable, unadvertised or unlimited (0)', async () => {
    for (const limits of [
      async () => {
        throw new Error('BadNodeIdUnknown');
      },
      async () => ({}),
      async () => ({ maxNodesPerRead: 0, maxNodesPerBrowse: 0 })
    ]) {
      readOperationLimits.mock.mockImplementation(limits);
      const { read, browse, mockedClient } = mockAddressSpace(600);
      south.createSession = mock.fn(async () => mockedClient as unknown as ClientSession);
      await south.connect();

      await south.explore('ns=1;s=Folder');

      // 1200 description+value attributes -> 2 chunks of at most 1000; then 1200 properties -> 2 chunks
      assert.deepStrictEqual(
        read.mock.calls.map(call => (call.arguments[0] as Array<unknown>).length),
        [1000, 200, 1000, 200]
      );
      assert.strictEqual(browse.mock.calls.filter(call => Array.isArray(call.arguments[0])).length, 1);
    }
  });
});
