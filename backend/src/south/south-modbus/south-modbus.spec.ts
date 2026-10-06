import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import net from 'node:net';
import Stream from 'node:stream';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type ModbusTCPClient from 'jsmodbus/dist/modbus-tcp-client';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type {
  SouthItemSettings,
  SouthModbusItemSettings,
  SouthModbusItemSettingsModbusType,
  SouthModbusSettings
} from '../../../shared/model/connector/south-settings.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type { Instant } from '../../model/types';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import SouthCacheRepositoryMock from '../../tests/__mocks__/repository/cache/south-cache-repository.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { mockModule, reloadModule } from '../../tests/utils/test-utils';
import type SouthModbusClass from './south-modbus';

const nodeRequire = createRequire(import.meta.url);

// Error codes handled by the test function
const ERROR_CODES = {
  ENOTFOUND: 'Please check host and port',
  ECONNREFUSED: 'Please check host and port',
  DEFAULT: 'Unable to connect to socket'
} as const;
type ErrorCodes = keyof typeof ERROR_CODES;

class ModbusError extends Error {
  private code: ErrorCodes;

  constructor(message: string, code: ErrorCodes) {
    super();
    this.name = 'ModbusError';
    this.message = message;
    this.code = code;
  }
}

class CustomStream extends Stream {
  connect(_connectionObject: unknown, _callback: () => Promise<void>): Promise<void> {
    return Promise.resolve();
  }

  end() {
    return Promise.resolve();
  }

  destroy() {
    return this;
  }

  setKeepAlive(_enable: boolean, _initialDelay?: number): this {
    return this;
  }
}

describe('South Modbus', () => {
  let SouthModbus: typeof SouthModbusClass;
  let south: SouthModbusClass;

  const logger = new PinoLogger();
  const addContentCallback = mock.fn(
    async (
      _southId: string,
      _data: OIBusContent,
      _queryTime: Instant,
      _items: Array<SouthConnectorItemEntity<SouthItemSettings>>
    ): Promise<void> => undefined
  );
  const southCacheRepository = new SouthCacheRepositoryMock() as unknown as SouthCacheRepository;
  let mockedEmitter: CustomStream;

  // Track the current Socket mock — updated in beforeEach via mock.method
  let socketMock: ReturnType<typeof mock.method>;

  // jsmodbus mock — SUT does `import { client } from 'jsmodbus'` so we need client at top level
  // TCP must use a regular function (not arrow) since the SUT calls it with `new`
  const jsmdbExports: {
    __esModule: boolean;
    client: { TCP: ReturnType<typeof mock.fn> };
    default: { client: { TCP: ReturnType<typeof mock.fn> } };
  } = {
    __esModule: true,
    client: {
      TCP: mock.fn(function () {
        return {};
      })
    },
    default: {
      client: {
        TCP: mock.fn(function () {
          return {};
        })
      }
    }
  };

  // utils-modbus mock
  const utilsModbusExports = {
    connectSocket: mock.fn(async (_socket: unknown, _settings: unknown): Promise<void> => undefined),
    readCoil: mock.fn(async (): Promise<string | undefined> => undefined),
    readDiscreteInputRegister: mock.fn(async (): Promise<string | undefined> => undefined),
    readHoldingRegister: mock.fn(async (): Promise<string | undefined> => undefined),
    readInputRegister: mock.fn(async (): Promise<string | undefined> => undefined),
    // parseAddress and getNumberOfWords use real implementations so address/grouping logic works correctly in tests
    parseAddress: (address: string): number => (/^0x[0-9a-f]+$/i.test(address) ? parseInt(address, 16) : parseInt(address, 10)),
    getNumberOfWords: (dataType: string): number => {
      if (['uint32', 'int32', 'float'].includes(dataType)) return 2;
      if (['big-uint64', 'big-int64', 'double'].includes(dataType)) return 4;
      return 1;
    },
    getValueFromBuffer: mock.fn((): string => '42')
  };

  // utils mock
  const utilsExports = {
    groupItemsByGroup: mock.fn((_type: unknown, items: Array<unknown>) => [items]),
    generateIntervals: mock.fn(() => []),
    validateCronExpression: mock.fn(() => ({ expression: '' })),
    delay: mock.fn(async () => undefined),
    getErrorMessage: mock.fn((error: unknown) => {
      if (error instanceof Error) return error.message;
      if (typeof error === 'string') return error;
      if (error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
        return (error as { message: string }).message;
      }
      return String(error);
    }),
    // Mirrors the real implementation in service/utils.ts — kept in sync manually since it's a
    // handful of lines and some tests assert the exact { itemId/itemName } / { groupId/groupName } shape.
    workUnitLogCtx: mock.fn((items: Array<{ id: string; name: string; group?: { id: string; name: string } | null }>) => {
      if (items.length === 0) return {};
      if (items.length === 1) return { itemId: items[0].id, itemName: items[0].name };
      const lead = items[0];
      return lead.group ? { groupId: lead.group.id, groupName: lead.group.name } : {};
    })
  };

  before(() => {
    mockModule(nodeRequire, 'jsmodbus', jsmdbExports);
    mockModule(nodeRequire, '../../service/utils-modbus', utilsModbusExports);
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => logger) },
      default: class {}
    });

    SouthModbus = reloadModule<{ default: typeof SouthModbusClass }>(nodeRequire, './south-modbus').default;
  });

  const configuration: SouthConnectorEntity<SouthModbusSettings, SouthModbusItemSettings> = {
    id: 'southId',
    name: 'south',
    type: 'modbus',
    description: 'my test connector',
    enabled: true,
    settings: {
      port: 502,
      host: '127.0.0.1',
      slaveId: 1,
      addressOffset: 'modbus',
      endianness: 'big-endian',
      swapBytesInWords: false,
      swapWordsInDWords: false,
      retryInterval: 10000,
      connectTimeout: 30000,
      networkTimeout: 15000,
      batchQuery: false,
      groupingGap: 0
    },
    groups: [],
    items: [
      {
        id: 'id1',
        name: 'HoldingRegister',
        enabled: true,
        settings: {
          address: '0x4E80',
          modbusType: 'holding-register',
          data: {
            dataType: 'uint16',
            multiplierCoefficient: 1
          }
        },
        scanMode: testData.scanMode.list[0],
        group: null,
        syncWithGroup: false,
        maxReadInterval: null,
        readDelay: null,
        startTimeOffset: null,
        endTimeOffset: null,
        recoveryStrategy: null,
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
        name: 'HoldingRegister',
        enabled: true,
        settings: {
          address: '20097',
          modbusType: 'holding-register',
          data: {
            dataType: 'uint16',
            multiplierCoefficient: 1
          }
        },
        scanMode: testData.scanMode.list[0],
        group: null,
        syncWithGroup: false,
        maxReadInterval: null,
        readDelay: null,
        startTimeOffset: null,
        endTimeOffset: null,
        recoveryStrategy: null,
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
        name: 'InputRegister',
        enabled: true,
        settings: {
          address: '0x3E81',
          modbusType: 'input-register',
          data: {
            dataType: 'uint16',
            multiplierCoefficient: 1
          }
        },
        scanMode: testData.scanMode.list[0],
        group: null,
        syncWithGroup: false,
        maxReadInterval: null,
        readDelay: null,
        startTimeOffset: null,
        endTimeOffset: null,
        recoveryStrategy: null,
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
        id: 'id4',
        name: 'DiscreteInput',
        enabled: true,
        settings: {
          address: '0x1E82',
          modbusType: 'discrete-input'
        },
        scanMode: testData.scanMode.list[0],
        group: null,
        syncWithGroup: false,
        maxReadInterval: null,
        readDelay: null,
        startTimeOffset: null,
        endTimeOffset: null,
        recoveryStrategy: null,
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
        id: 'id5',
        name: 'Coil',
        enabled: true,
        settings: {
          address: '0x0E83',
          modbusType: 'coil'
        },
        scanMode: testData.scanMode.list[0],
        group: null,
        syncWithGroup: false,
        maxReadInterval: null,
        readDelay: null,
        startTimeOffset: null,
        endTimeOffset: null,
        recoveryStrategy: null,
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
        id: 'id6',
        name: 'HoldingRegister',
        enabled: true,
        settings: {
          address: '0x0E88',
          modbusType: 'holding-register',
          data: {
            dataType: 'bit',
            bitIndex: 1,
            multiplierCoefficient: 1
          }
        },
        scanMode: testData.scanMode.list[0],
        group: null,
        syncWithGroup: false,
        maxReadInterval: null,
        readDelay: null,
        startTimeOffset: null,
        endTimeOffset: null,
        recoveryStrategy: null,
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

  beforeEach(() => {
    mockedEmitter = new CustomStream();
    // Mock net.Socket on the real builtin — both test and SUT share the same module reference
    // Must use a regular function (not arrow) since Socket is called with `new`
    const emitter = mockedEmitter;
    socketMock = mock.method(net, 'Socket', function () {
      return emitter;
    });
    jsmdbExports.client.TCP = mock.fn(function () {
      return {};
    });
    jsmdbExports.default.client.TCP = mock.fn(function () {
      return {};
    });
    utilsModbusExports.connectSocket = mock.fn(async (_socket: unknown, _settings: unknown): Promise<void> => undefined);
    utilsModbusExports.readCoil = mock.fn(async (): Promise<string | undefined> => undefined);
    utilsModbusExports.readDiscreteInputRegister = mock.fn(async (): Promise<string | undefined> => undefined);
    utilsModbusExports.readHoldingRegister = mock.fn(async (): Promise<string | undefined> => undefined);
    utilsModbusExports.readInputRegister = mock.fn(async (): Promise<string | undefined> => undefined);
    utilsModbusExports.getValueFromBuffer = mock.fn((): string => '42');
    addContentCallback.mock.resetCalls();
    (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.resetCalls();
    (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(() => new Map());
    (southCacheRepository.saveItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.resetCalls();
    (southCacheRepository.saveItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(() => undefined);
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });
    south = new SouthModbus(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should properly connect', async () => {
    const disconnectMock = mock.fn(async (): Promise<void> => undefined);
    south.disconnect = disconnectMock;
    (south as unknown as Record<string, unknown>)['reconnectTimeout'] = setTimeout(() => null, 1000);
    const setKeepAliveMock = mock.method(mockedEmitter, 'setKeepAlive');

    await south.connect();

    assert.strictEqual(socketMock.mock.calls.length, 1);
    assert.strictEqual(utilsModbusExports.connectSocket.mock.calls.length, 1);
    assert.deepStrictEqual(utilsModbusExports.connectSocket.mock.calls[0].arguments[1], configuration.settings);
    assert.ok(
      logger.debug.mock.calls.some((c: { arguments: Array<unknown> }) =>
        (c.arguments[0] as string).includes(`Connecting Modbus socket into ${configuration.settings.host}:${configuration.settings.port}`)
      )
    );
    assert.ok(
      logger.info.mock.calls.some((c: { arguments: Array<unknown> }) =>
        (c.arguments[0] as string).includes(`Modbus socket connected to ${configuration.settings.host}:${configuration.settings.port}`)
      )
    );
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    assert.strictEqual(setKeepAliveMock.mock.calls.length, 1);
    assert.deepStrictEqual(setKeepAliveMock.mock.calls[0].arguments, [true, configuration.settings.networkTimeout]);
  });

  it('should reconnect when socket closes unexpectedly between scans', async () => {
    const disconnectMock = mock.fn(async (): Promise<void> => undefined);
    south.disconnect = disconnectMock;

    await south.connect();

    // Simulate an unexpected socket close (e.g. server-side idle timeout)
    mockedEmitter.emit('close');
    // Flush the async close handler (it awaits disconnect())
    await Promise.resolve();
    await Promise.resolve();

    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    assert.ok(
      logger.warn.mock.calls.some((c: { arguments: Array<unknown> }) =>
        (c.arguments[0] as string).includes('Modbus socket closed unexpectedly')
      )
    );

    // Ticking the retry interval should trigger a new connect (new Socket creation)
    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(socketMock.mock.calls.length, 2);
  });

  it('should not reconnect when socket closes during an explicit disconnect', async () => {
    const disconnectMock = mock.fn(async (): Promise<void> => undefined);
    south.disconnect = disconnectMock;
    (south as unknown as Record<string, unknown>)['disconnecting'] = true;

    await south.connect();

    // Simulate a close event while disconnecting is true
    mockedEmitter.emit('close');
    await Promise.resolve();
    await Promise.resolve();

    // The close handler must be a no-op when disconnecting
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(socketMock.mock.calls.length, 1);
  });

  it('should properly reconnect on connect error when not disconnecting', async () => {
    const disconnectMock = mock.fn(async (): Promise<void> => undefined);
    south.disconnect = disconnectMock;

    utilsModbusExports.connectSocket = mock.fn(async (_socket: unknown, _settings: unknown): Promise<void> => {
      throw new Error('connect error');
    });

    // With disconnecting=false and connector.enabled=true, a retry timer should be set
    await south.connect();

    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    assert.ok(
      logger.error.mock.calls.some((c: { arguments: Array<unknown> }) =>
        (c.arguments[0] as string).includes('Modbus socket error: connect error')
      )
    );

    // Tick the retry interval — should trigger another connect attempt
    utilsModbusExports.connectSocket = mock.fn(async (_socket: unknown, _settings: unknown): Promise<void> => undefined);
    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(socketMock.mock.calls.length, 2);
  });

  it('should not set retry timer when disconnecting is true', async () => {
    const disconnectMock = mock.fn(async (): Promise<void> => undefined);
    south.disconnect = disconnectMock;
    (south as unknown as Record<string, unknown>)['disconnecting'] = true;

    utilsModbusExports.connectSocket = mock.fn(async (_socket: unknown, _settings: unknown): Promise<void> => {
      throw new Error('connect error');
    });

    await south.connect();

    assert.strictEqual(disconnectMock.mock.calls.length, 1);

    // No timer should have been set — ticking should NOT trigger another Socket creation
    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(socketMock.mock.calls.length, 1);
  });

  it('should properly disconnect without active socket or timeout', async () => {
    await south.disconnect();
    // nothing should throw, socket is null by default
  });

  it('should properly disconnect with active socket and timeout', async () => {
    // Set up a reconnect timeout and socket
    (south as unknown as Record<string, unknown>)['reconnectTimeout'] = setTimeout(() => null, 1000);
    const mockedSocket = { removeAllListeners: mock.fn(), destroy: mock.fn() };
    (south as unknown as Record<string, unknown>)['socket'] = mockedSocket;

    await south.disconnect();

    assert.strictEqual(mockedSocket.destroy.mock.calls.length, 1);
    assert.strictEqual(mockedSocket.removeAllListeners.mock.calls.length, 1);

    // Timer was cleared — ticking should not cause further side-effects
    mock.timers.tick(configuration.settings.retryInterval);
    // disconnect clears the timeout: after disconnect, reconnectTimeout should be null
    assert.strictEqual((south as unknown as Record<string, unknown>)['reconnectTimeout'], null);
  });

  it('should query items via directQuery with batched requests when batchQuery is true', async () => {
    // Test data addresses (addressOffset = 'modbus', offset = 0):
    //   id1: 0x4E80 = 20096  holding-register uint16 (1 word)
    //   id2: 20097            holding-register uint16 (1 word)  ← consecutive with id1
    //   id3: 0x3E81 = 16001  input-register   uint16 (1 word)
    //   id4: 0x1E82 = 7810   discrete-input
    //   id5: 0x0E83 = 3715   coil
    //   id6: 0x0E88 = 3720   holding-register bit    (1 word)
    //
    // Expected batches (sorted by address within each type):
    //   holding-register: [id6@3720,1word] + [id1@20096+id2@20097, 2words]  → 2 requests
    //   input-register:   [id3@16001, 1word]                                → 1 request
    //   discrete-input:   [id4@7810, count=1]                               → 1 request
    //   coil:             [id5@3715, count=1]                               → 1 request
    const readHoldingRegistersMock = mock.fn(async (_addr: number, count: number) => ({
      response: { body: { valuesAsBuffer: Buffer.alloc(count * 2) } }
    }));
    const readInputRegistersMock = mock.fn(async (_addr: number, count: number) => ({
      response: { body: { valuesAsBuffer: Buffer.alloc(count * 2) } }
    }));
    const readCoilsMock = mock.fn(async (_addr: number, count: number) => ({
      response: { body: { valuesAsArray: Array(count).fill(0) } }
    }));
    const readDiscreteInputsMock = mock.fn(async (_addr: number, count: number) => ({
      response: { body: { valuesAsArray: Array(count).fill(1) } }
    }));

    (south as unknown as Record<string, unknown>)['modbusClient'] = {
      readHoldingRegisters: readHoldingRegistersMock,
      readInputRegisters: readInputRegistersMock,
      readCoils: readCoilsMock,
      readDiscreteInputs: readDiscreteInputsMock
    };
    (south as unknown as Record<string, unknown>)['connector'] = {
      ...configuration,
      settings: { ...configuration.settings, batchQuery: true }
    };

    const disconnectMock = mock.fn(async (): Promise<void> => undefined);
    const addContentMock = mock.fn(
      async (_data: OIBusContent, _queryTime: Instant, _items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<void> =>
        undefined
    );
    south.disconnect = disconnectMock;
    south.addContent = addContentMock;

    await south.directQuery(configuration.items);

    // holding-register: 2 batches
    assert.strictEqual(readHoldingRegistersMock.mock.calls.length, 2);
    assert.deepStrictEqual(readHoldingRegistersMock.mock.calls[0].arguments, [3720, 1]); // id6 alone
    assert.deepStrictEqual(readHoldingRegistersMock.mock.calls[1].arguments, [20096, 2]); // id1 + id2 merged

    // input-register: 1 batch
    assert.strictEqual(readInputRegistersMock.mock.calls.length, 1);
    assert.deepStrictEqual(readInputRegistersMock.mock.calls[0].arguments, [16001, 1]);

    // coil: 1 batch
    assert.strictEqual(readCoilsMock.mock.calls.length, 1);
    assert.deepStrictEqual(readCoilsMock.mock.calls[0].arguments, [3715, 1]);

    // discrete-input: 1 batch
    assert.strictEqual(readDiscreteInputsMock.mock.calls.length, 1);
    assert.deepStrictEqual(readDiscreteInputsMock.mock.calls[0].arguments, [7810, 1]);

    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    assert.strictEqual(addContentMock.mock.calls.length, 1);
    // All 6 items produce one value each
    assert.strictEqual(addContentMock.mock.calls[0].arguments[0].content!.length, 6);
    // Single shared timestamp for the whole scan cycle
    assert.strictEqual(addContentMock.mock.calls[0].arguments[1], testData.constants.dates.FAKE_NOW);
    // Item order now follows the grouped-read order (caching-strategy filtering builds itemsToCache
    // alongside the values as they're produced), not the original items array order — compare as a set.
    const cachedItems = addContentMock.mock.calls[0].arguments[2] as Array<SouthConnectorItemEntity<SouthItemSettings>>;
    assert.deepStrictEqual(
      [...cachedItems].sort((a, b) => a.id.localeCompare(b.id)),
      [...configuration.items].sort((a, b) => a.id.localeCompare(b.id))
    );
  });

  it('should query each item individually when batchQuery is false', async () => {
    // configuration.settings.batchQuery is already false — individual mode is the default.
    // Each of the 6 items must produce exactly one util-function call, regardless of address proximity.
    utilsModbusExports.readHoldingRegister = mock.fn(async (): Promise<string> => '100');
    utilsModbusExports.readInputRegister = mock.fn(async (): Promise<string> => '200');
    utilsModbusExports.readCoil = mock.fn(async (): Promise<string> => '1');
    utilsModbusExports.readDiscreteInputRegister = mock.fn(async (): Promise<string> => '0');

    (south as unknown as Record<string, unknown>)['modbusClient'] = {};
    const addContentMock = mock.fn(
      async (_data: OIBusContent, _queryTime: Instant, _items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<void> =>
        undefined
    );
    south.addContent = addContentMock;

    await south.directQuery(configuration.items);

    // 3 holding-register items (id1, id2, id6) → 3 individual calls
    assert.strictEqual(utilsModbusExports.readHoldingRegister.mock.calls.length, 3);
    // 1 input-register (id3)
    assert.strictEqual(utilsModbusExports.readInputRegister.mock.calls.length, 1);
    // 1 coil (id5)
    assert.strictEqual(utilsModbusExports.readCoil.mock.calls.length, 1);
    // 1 discrete-input (id4)
    assert.strictEqual(utilsModbusExports.readDiscreteInputRegister.mock.calls.length, 1);

    assert.strictEqual(addContentMock.mock.calls.length, 1);
    // All 6 items produce a value
    assert.strictEqual(addContentMock.mock.calls[0].arguments[0].content!.length, 6);
    // All values share the single scan-cycle timestamp (modbusFunction's own timestamp is overridden)
    for (const v of addContentMock.mock.calls[0].arguments[0].content as Array<{ timestamp: string }>) {
      assert.strictEqual(v.timestamp, testData.constants.dates.FAKE_NOW);
    }
  });

  it('should apply jbus address offset (offset = -1)', async () => {
    utilsModbusExports.readHoldingRegister = mock.fn(async (): Promise<string> => '42');
    (south as unknown as Record<string, unknown>)['modbusClient'] = {};
    south.addContent = mock.fn(async (): Promise<void> => undefined);
    configuration.settings.addressOffset = 'jbus';

    await south.directQuery([configuration.items[0]]);

    assert.strictEqual(utilsModbusExports.readHoldingRegister.mock.calls.length, 1);
    configuration.settings.addressOffset = 'modbus'; // restore
  });

  it('should merge non-consecutive items into one request when groupingGap covers the gap', async () => {
    // Three holding-register uint16 items at addresses 1, 3, 5 (gap of 2 between each).
    // With groupingGap = 2 all three should be merged into readHoldingRegisters(1, 5).
    // With groupingGap = 0 each item is its own request.
    const makeItem = (id: string, address: string) => ({
      id,
      name: id,
      enabled: true,
      settings: { address, modbusType: 'holding-register' as const, data: { dataType: 'uint16' as const, multiplierCoefficient: 1 } },
      scanMode: testData.scanMode.list[0],
      group: null,
      syncWithGroup: false,
      maxReadInterval: null,
      readDelay: null,
      startTimeOffset: null,
      endTimeOffset: null,
      recoveryStrategy: null,
      cachingStrategy: 'allValues' as const,
      thresholdType: null,
      threshold: null,
      rangeLow: null,
      rangeHigh: null,
      maxCachingInterval: null,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    });
    const gapItems = [makeItem('var1', '0x0001'), makeItem('var2', '0x0003'), makeItem('var3', '0x0005')];

    const readHoldingRegistersMock = mock.fn(async (_addr: number, count: number) => ({
      response: { body: { valuesAsBuffer: Buffer.alloc(count * 2) } }
    }));
    (south as unknown as Record<string, unknown>)['modbusClient'] = { readHoldingRegisters: readHoldingRegistersMock };
    south.addContent = mock.fn(async (): Promise<void> => undefined);

    // groupingGap = 0: gap of 2 exceeds tolerance → 3 separate requests
    (south as unknown as Record<string, unknown>)['connector'] = {
      ...configuration,
      settings: { ...configuration.settings, batchQuery: true, groupingGap: 0 }
    };
    await south.directQuery(gapItems);
    assert.strictEqual(readHoldingRegistersMock.mock.calls.length, 3);
    assert.deepStrictEqual(readHoldingRegistersMock.mock.calls[0].arguments, [1, 1]);
    assert.deepStrictEqual(readHoldingRegistersMock.mock.calls[1].arguments, [3, 1]);
    assert.deepStrictEqual(readHoldingRegistersMock.mock.calls[2].arguments, [5, 1]);

    readHoldingRegistersMock.mock.resetCalls();

    // groupingGap = 2: gap of 2 is within tolerance → 1 merged request covering addresses 1–5
    (south as unknown as Record<string, unknown>)['connector'] = {
      ...configuration,
      settings: { ...configuration.settings, batchQuery: true, groupingGap: 2 }
    };
    await south.directQuery(gapItems);
    assert.strictEqual(readHoldingRegistersMock.mock.calls.length, 1);
    assert.deepStrictEqual(readHoldingRegistersMock.mock.calls[0].arguments, [1, 5]); // 5 words: addr 1..5
  });

  it('should handle directQuery error when disconnecting is true', async () => {
    // Use a single holding-register item to trigger readHoldingRegisters, which will throw
    const readHoldingRegistersMock = mock.fn(async (): Promise<never> => {
      throw new Error('modbus function error');
    });
    (south as unknown as Record<string, unknown>)['modbusClient'] = { readHoldingRegisters: readHoldingRegistersMock };
    (south as unknown as Record<string, unknown>)['connector'] = {
      ...configuration,
      settings: { ...configuration.settings, batchQuery: true }
    };
    (south as unknown as Record<string, unknown>)['disconnecting'] = true;
    const disconnectMock = mock.fn(async (): Promise<void> => undefined);
    south.disconnect = disconnectMock;
    south.addContent = mock.fn(async (): Promise<void> => undefined);

    await assert.rejects(south.directQuery([configuration.items[1]]), new Error('modbus function error'));
    assert.strictEqual(disconnectMock.mock.calls.length, 1);

    // No retry timer set when disconnecting
    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(socketMock.mock.calls.length, 0);
  });

  it('should handle directQuery error when not disconnecting', async () => {
    // Use a single holding-register item to trigger readHoldingRegisters, which will throw
    const readHoldingRegistersMock = mock.fn(async (): Promise<never> => {
      throw new Error('modbus function error');
    });
    (south as unknown as Record<string, unknown>)['modbusClient'] = { readHoldingRegisters: readHoldingRegistersMock };
    (south as unknown as Record<string, unknown>)['connector'] = {
      ...configuration,
      settings: { ...configuration.settings, batchQuery: true }
    };
    (south as unknown as Record<string, unknown>)['disconnecting'] = false;
    const disconnectMock = mock.fn(async (): Promise<void> => undefined);
    south.disconnect = disconnectMock;
    south.addContent = mock.fn(async (): Promise<void> => undefined);

    await assert.rejects(south.directQuery([configuration.items[1]]), new Error('modbus function error'));
    assert.strictEqual(disconnectMock.mock.calls.length, 1);

    // Retry timer should have been set — tick triggers a connect (net.Socket call)
    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(socketMock.mock.calls.length, 1);
  });

  it('should throw when directQuery is called without modbusClient', async () => {
    await assert.rejects(south.directQuery(configuration.items), new Error('Could not read address: Modbus client not set'));
  });

  // Shape of the rejection jsmodbus produces when the device answers with a Modbus exception response
  const modbusExceptionRejection = (code?: number, message?: string) => ({
    err: 'ModbusException',
    message: 'A Modbus Exception Occurred - See Response Body',
    response: code === undefined ? undefined : { body: { code, message } }
  });

  it('should keep the connection and the other values when the device rejects a batched register read', async () => {
    // holding-register batches: [id6@3720] and [id1@20096 + id2@20097]; the second one is rejected
    const readHoldingRegistersMock = mock.fn(async (addr: number, count: number) => {
      if (addr === 20096) throw modbusExceptionRejection(2, 'ILLEGAL DATA ADDRESS');
      return { response: { body: { valuesAsBuffer: Buffer.alloc(count * 2) } } };
    });
    const modbusClient = {
      readHoldingRegisters: readHoldingRegistersMock,
      readInputRegisters: mock.fn(async (_addr: number, count: number) => ({
        response: { body: { valuesAsBuffer: Buffer.alloc(count * 2) } }
      })),
      readCoils: mock.fn(async (_addr: number, count: number) => ({ response: { body: { valuesAsArray: Array(count).fill(0) } } })),
      readDiscreteInputs: mock.fn(async (_addr: number, count: number) => ({ response: { body: { valuesAsArray: Array(count).fill(1) } } }))
    };
    (south as unknown as Record<string, unknown>)['socket'] = mockedEmitter;
    (south as unknown as Record<string, unknown>)['modbusClient'] = modbusClient;
    (south as unknown as Record<string, unknown>)['connector'] = {
      ...configuration,
      settings: { ...configuration.settings, batchQuery: true }
    };
    const disconnectMock = mock.fn(async (): Promise<void> => undefined);
    const addContentMock = mock.fn(
      async (_data: OIBusContent, _queryTime: Instant, _items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<void> =>
        undefined
    );
    south.disconnect = disconnectMock;
    south.addContent = addContentMock;

    await assert.rejects(
      south.directQuery(configuration.items),
      new Error(
        '1 read(s) rejected by the device: Modbus exception 2 (ILLEGAL DATA ADDRESS) when reading 2 holding-register word(s) ' +
          'at protocol address 20096 for item(s) "HoldingRegister", "HoldingRegister"'
      )
    );

    // The 4 other items still produce their values
    assert.strictEqual(addContentMock.mock.calls.length, 1);
    assert.strictEqual(addContentMock.mock.calls[0].arguments[0].content!.length, 4);
    // The connection is kept and no reconnection is scheduled
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    assert.strictEqual((south as unknown as Record<string, unknown>)['modbusClient'], modbusClient);
    assert.strictEqual((south as unknown as Record<string, unknown>)['reconnectTimeout'], null);
    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(socketMock.mock.calls.length, 0);
  });

  it('should keep the connection when the device rejects a batched coil read without exception code', async () => {
    const modbusClient = {
      readCoils: mock.fn(async (): Promise<never> => {
        throw modbusExceptionRejection();
      })
    };
    (south as unknown as Record<string, unknown>)['modbusClient'] = modbusClient;
    (south as unknown as Record<string, unknown>)['connector'] = {
      ...configuration,
      settings: { ...configuration.settings, batchQuery: true }
    };
    const disconnectMock = mock.fn(async (): Promise<void> => undefined);
    const addContentMock = mock.fn(async (_data: OIBusContent): Promise<void> => undefined);
    south.disconnect = disconnectMock;
    south.addContent = addContentMock;

    await assert.rejects(
      south.directQuery([configuration.items[4]]),
      new Error(
        '1 read(s) rejected by the device: Modbus exception unknown code when reading 1 coil bit(s) at protocol address 3715 for item(s) "Coil"'
      )
    );
    assert.strictEqual(addContentMock.mock.calls[0].arguments[0].content!.length, 0);
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    assert.strictEqual((south as unknown as Record<string, unknown>)['modbusClient'], modbusClient);
  });

  it('should list only the first item names when a rejected batch holds many items', async () => {
    const makeItem = (index: number) => ({
      ...configuration.items[0],
      id: `var${index}`,
      name: `var${index}`,
      settings: { ...configuration.items[0].settings, address: `${100 + index}` }
    });
    const items = [1, 2, 3, 4, 5, 6, 7].map(makeItem);
    (south as unknown as Record<string, unknown>)['modbusClient'] = {
      readHoldingRegisters: mock.fn(async (): Promise<never> => {
        throw modbusExceptionRejection(6);
      })
    };
    (south as unknown as Record<string, unknown>)['connector'] = {
      ...configuration,
      settings: { ...configuration.settings, batchQuery: true }
    };
    south.disconnect = mock.fn(async (): Promise<void> => undefined);
    south.addContent = mock.fn(async (): Promise<void> => undefined);

    await assert.rejects(
      south.directQuery(items),
      new Error(
        '1 read(s) rejected by the device: Modbus exception 6 (unknown) when reading 7 holding-register word(s) at protocol address 101 ' +
          'for item(s) "var1", "var2", "var3", "var4", "var5" and 2 more'
      )
    );
  });

  it('should keep the connection and the other values when the device rejects an individual read', async () => {
    utilsModbusExports.readHoldingRegister = mock.fn(async (_client: unknown, address: number): Promise<string> => {
      if (address === 20096) throw modbusExceptionRejection(2, 'ILLEGAL DATA ADDRESS');
      return '100';
    }) as unknown as typeof utilsModbusExports.readHoldingRegister;
    utilsModbusExports.readInputRegister = mock.fn(async (): Promise<string> => '200');
    utilsModbusExports.readCoil = mock.fn(async (): Promise<string> => '1');
    utilsModbusExports.readDiscreteInputRegister = mock.fn(async (): Promise<string> => '0');
    const modbusClient = {};
    (south as unknown as Record<string, unknown>)['modbusClient'] = modbusClient;
    const disconnectMock = mock.fn(async (): Promise<void> => undefined);
    const addContentMock = mock.fn(async (_data: OIBusContent): Promise<void> => undefined);
    south.disconnect = disconnectMock;
    south.addContent = addContentMock;

    await assert.rejects(
      south.directQuery(configuration.items),
      new Error(
        '1 read(s) rejected by the device: Modbus exception 2 (ILLEGAL DATA ADDRESS) when reading 1 holding-register word(s) ' +
          'at protocol address 20096 for item(s) "HoldingRegister"'
      )
    );
    assert.strictEqual(addContentMock.mock.calls[0].arguments[0].content!.length, 5);
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    assert.strictEqual((south as unknown as Record<string, unknown>)['modbusClient'], modbusClient);
  });

  it('should leave the connection opened since when a query stop() did not wait for fails', async () => {
    (south as unknown as Record<string, unknown>)['socket'] = mockedEmitter;
    (south as unknown as Record<string, unknown>)['modbusClient'] = {
      readHoldingRegisters: mock.fn(async () => {
        throw new Error('modbus function error');
      })
    };
    (south as unknown as Record<string, unknown>)['connector'] = {
      ...configuration,
      settings: { ...configuration.settings, batchQuery: true }
    };
    const disconnectMock = mock.method(south, 'disconnect');
    await assert.rejects(
      south['runContext'].run({ items: [configuration.items[1]], cancelled: true, abandoned: true }, () =>
        south.directQuery([configuration.items[1]])
      ),
      new Error('modbus function error')
    );
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    assert.strictEqual((south as unknown as Record<string, unknown>)['reconnectTimeout'], null);
  });

  it('should not keep resetting the reconnect timer when directQuery keeps failing while disconnected', async () => {
    // Regression test: previously, every failed directQuery call unconditionally called disconnect()
    // (which clears any pending reconnectTimeout) and then re-armed a brand new timer. If the scan
    // mode interval is shorter than retryInterval, each subsequent scan tick — now failing fast with
    // "Modbus client not set" because the connector is already disconnected — kept cancelling and
    // recreating the timer, so connect() was never actually retried: the query failed forever at
    // scan-mode rate without ever reconnecting.
    const readHoldingRegistersMock = mock.fn(async (): Promise<never> => {
      throw new Error('modbus function error');
    });
    (south as unknown as Record<string, unknown>)['socket'] = mockedEmitter;
    (south as unknown as Record<string, unknown>)['modbusClient'] = { readHoldingRegisters: readHoldingRegistersMock };
    (south as unknown as Record<string, unknown>)['connector'] = {
      ...configuration,
      settings: { ...configuration.settings, batchQuery: true }
    };
    south.addContent = mock.fn(async (): Promise<void> => undefined);
    const disconnectSpy = mock.method(south, 'disconnect');

    // First failure: the connection was actually live (socket/modbusClient set), so disconnect()
    // runs for real and a reconnect timer is scheduled.
    await assert.rejects(south.directQuery([configuration.items[1]]), new Error('modbus function error'));
    assert.strictEqual(disconnectSpy.mock.calls.length, 1);
    assert.strictEqual((south as unknown as Record<string, unknown>)['modbusClient'], null);
    assert.notStrictEqual((south as unknown as Record<string, unknown>)['reconnectTimeout'], null);

    // Simulate more scan-mode ticks firing before retryInterval elapses. Each hits the
    // "Modbus client not set" fast-fail path since the connector is still disconnected/reconnecting —
    // this must NOT call disconnect() again nor reset the pending reconnect timer.
    mock.timers.tick(configuration.settings.retryInterval / 2);
    await assert.rejects(south.directQuery(configuration.items), new Error('Could not read address: Modbus client not set'));
    mock.timers.tick(configuration.settings.retryInterval / 2 - 1);
    await assert.rejects(south.directQuery(configuration.items), new Error('Could not read address: Modbus client not set'));

    assert.strictEqual(disconnectSpy.mock.calls.length, 1);
    // No reconnect attempt yet — the original timer must still be the one counting down
    assert.strictEqual(socketMock.mock.calls.length, 0);

    // Advance past the *original* retryInterval (started at the first failure): if failed queries had
    // kept resetting the timer, connect() would still not fire here.
    mock.timers.tick(2);
    assert.strictEqual(socketMock.mock.calls.length, 1);
  });

  it('should call readCoil method', async () => {
    const mockedClient = {} as unknown as ModbusTCPClient;
    utilsModbusExports.readCoil = mock.fn(async (): Promise<string | undefined> => '123');

    const values = await south.modbusFunction(mockedClient, configuration.items[4]);
    assert.strictEqual(utilsModbusExports.readCoil.mock.calls.length, 1);
    assert.deepStrictEqual(utilsModbusExports.readCoil.mock.calls[0].arguments, [mockedClient, 3715]);
    assert.deepStrictEqual(values, [
      {
        pointId: configuration.items[4].name,
        timestamp: testData.constants.dates.FAKE_NOW,
        data: { value: '123' }
      }
    ]);
  });

  it('should call readDiscreteInputRegister method', async () => {
    const mockedClient = {} as unknown as ModbusTCPClient;
    utilsModbusExports.readDiscreteInputRegister = mock.fn(async (): Promise<string | undefined> => '123');

    const values = await south.modbusFunction(mockedClient, configuration.items[3]);
    assert.strictEqual(utilsModbusExports.readDiscreteInputRegister.mock.calls.length, 1);
    assert.deepStrictEqual(utilsModbusExports.readDiscreteInputRegister.mock.calls[0].arguments, [mockedClient, 7810]);
    assert.deepStrictEqual(values, [
      {
        pointId: configuration.items[3].name,
        timestamp: testData.constants.dates.FAKE_NOW,
        data: { value: '123' }
      }
    ]);
  });

  it('should call readInputRegister method', async () => {
    const mockedClient = {} as unknown as ModbusTCPClient;
    utilsModbusExports.readInputRegister = mock.fn(async (): Promise<string | undefined> => '123');

    const values = await south.modbusFunction(mockedClient, configuration.items[2]);
    assert.strictEqual(utilsModbusExports.readInputRegister.mock.calls.length, 1);
    assert.deepStrictEqual(utilsModbusExports.readInputRegister.mock.calls[0].arguments, [
      mockedClient,
      16001,
      configuration.settings.swapWordsInDWords,
      configuration.settings.swapBytesInWords,
      configuration.settings.endianness,
      configuration.items[2].settings.data!.multiplierCoefficient,
      configuration.items[2].settings.data!.dataType,
      configuration.items[2].settings.data!.bitIndex
    ]);
    assert.deepStrictEqual(values, [
      {
        pointId: configuration.items[2].name,
        timestamp: testData.constants.dates.FAKE_NOW,
        data: { value: '123' }
      }
    ]);
  });

  it('should call readHoldingRegister method', async () => {
    const mockedClient = {} as unknown as ModbusTCPClient;
    utilsModbusExports.readHoldingRegister = mock.fn(async (): Promise<string | undefined> => '123');

    const values = await south.modbusFunction(mockedClient, configuration.items[1]);
    assert.strictEqual(utilsModbusExports.readHoldingRegister.mock.calls.length, 1);
    assert.deepStrictEqual(utilsModbusExports.readHoldingRegister.mock.calls[0].arguments, [
      mockedClient,
      20097,
      configuration.settings.swapWordsInDWords,
      configuration.settings.swapBytesInWords,
      configuration.settings.endianness,
      configuration.items[1].settings.data!.multiplierCoefficient,
      configuration.items[1].settings.data!.dataType,
      configuration.items[1].settings.data!.bitIndex
    ]);
    assert.deepStrictEqual(values, [
      {
        pointId: configuration.items[1].name,
        timestamp: testData.constants.dates.FAKE_NOW,
        data: { value: '123' }
      }
    ]);
  });

  it('should throw an error on wrong modbus type', async () => {
    const mockedClient = {} as unknown as ModbusTCPClient;
    south.addContent = mock.fn(async (): Promise<void> => undefined);
    configuration.settings.addressOffset = 'jbus';
    const item: SouthConnectorItemEntity<SouthModbusItemSettings> = {
      id: 'bad',
      enabled: true,
      name: 'Bad Item',
      scanMode: testData.scanMode.list[0],
      settings: {
        modbusType: 'bad type' as SouthModbusItemSettingsModbusType,
        address: '1010'
      },
      group: null,
      syncWithGroup: false,
      maxReadInterval: null,
      readDelay: null,
      startTimeOffset: null,
      endTimeOffset: null,
      recoveryStrategy: null,
      cachingStrategy: 'allValues' as const,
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
    await assert.rejects(
      south.modbusFunction(mockedClient, item),
      new Error(`Wrong Modbus type "${item.settings.modbusType}" for point "${item.name}"`)
    );
    configuration.settings.addressOffset = 'modbus'; // restore
  });

  it('should properly test connection', async () => {
    await assert.doesNotReject(south.testConnection());
    assert.strictEqual(utilsModbusExports.connectSocket.mock.calls.length, 1);
    assert.deepStrictEqual(utilsModbusExports.connectSocket.mock.calls[0].arguments[1], configuration.settings);
  });

  it('should properly manage error on test connection failure', async () => {
    const errorMessage = 'Error creating connection to socket';

    for (const code of Object.keys(ERROR_CODES) as Array<ErrorCodes>) {
      utilsModbusExports.connectSocket = mock.fn(async () => {
        throw new ModbusError(errorMessage, code);
      });
      await assert.rejects(south.testConnection(), new Error(`${ERROR_CODES[code]}: ${errorMessage}`));
    }
  });

  it('should properly test item', async () => {
    utilsModbusExports.connectSocket = mock.fn(async (_socket: unknown, _settings: unknown): Promise<void> => {
      mock.timers.tick(15);
    });
    utilsModbusExports.readHoldingRegister = mock.fn(async (): Promise<string | undefined> => {
      mock.timers.tick(25);
      return undefined;
    });

    const result = await south.testItem(configuration.items[0], testData.south.itemTestingSettings);
    assert.strictEqual(utilsModbusExports.connectSocket.mock.calls.length, 1);
    assert.strictEqual(socketMock.mock.calls.length, 1);
    assert.strictEqual(result.connectionDuration, 15);
    assert.strictEqual(result.queryDuration, 25);
  });

  it('should report the Modbus exception when the device rejects the tested item', async () => {
    utilsModbusExports.readHoldingRegister = mock.fn(async (): Promise<never> => {
      throw modbusExceptionRejection(2, 'ILLEGAL DATA ADDRESS');
    });
    // An earlier test leaves the shared configuration on the jbus offset: pin the modbus offset here
    (south as unknown as Record<string, unknown>)['connector'] = {
      ...configuration,
      settings: { ...configuration.settings, addressOffset: 'modbus' }
    };

    await assert.rejects(
      south.testItem(configuration.items[0], testData.south.itemTestingSettings),
      new Error(
        'Modbus exception 2 (ILLEGAL DATA ADDRESS) when reading 1 holding-register word(s) at protocol address 20096 for item(s) "HoldingRegister"'
      )
    );
  });

  it('should properly manage error on test item failure', async () => {
    const errorMessage = 'Error creating connection to socket';

    for (const code of Object.keys(ERROR_CODES) as Array<ErrorCodes>) {
      utilsModbusExports.connectSocket = mock.fn(async () => {
        throw new ModbusError(errorMessage, code);
      });
      await assert.rejects(
        south.testItem(configuration.items[0], testData.south.itemTestingSettings),
        new Error(`${ERROR_CODES[code]}: ${errorMessage}`)
      );
    }
  });

  it('should close its own local socket on test item success without touching the connector live socket', async () => {
    // Simulate a running connector with its own live socket/modbusClient
    const liveSocket = { removeAllListeners: mock.fn(), destroy: mock.fn() };
    const liveModbusClient = {};
    (south as unknown as Record<string, unknown>)['socket'] = liveSocket;
    (south as unknown as Record<string, unknown>)['modbusClient'] = liveModbusClient;
    const disconnectMock = mock.fn(async (): Promise<void> => undefined);
    south.disconnect = disconnectMock;
    const destroyMock = mock.method(mockedEmitter, 'destroy');

    await south.testItem(configuration.items[0], testData.south.itemTestingSettings);

    // testItem's own local socket (the mocked net.Socket instance) must be destroyed
    assert.strictEqual(destroyMock.mock.calls.length, 1);
    // The connector's own disconnect() must never be invoked by testItem
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    // The connector's live socket/modbusClient must be left untouched
    assert.strictEqual((south as unknown as Record<string, unknown>)['socket'], liveSocket);
    assert.strictEqual((south as unknown as Record<string, unknown>)['modbusClient'], liveModbusClient);
    assert.strictEqual(liveSocket.destroy.mock.calls.length, 0);
    assert.strictEqual(liveSocket.removeAllListeners.mock.calls.length, 0);
  });

  it('should close its own local socket on test item failure without touching the connector live socket', async () => {
    const liveSocket = { removeAllListeners: mock.fn(), destroy: mock.fn() };
    const liveModbusClient = {};
    (south as unknown as Record<string, unknown>)['socket'] = liveSocket;
    (south as unknown as Record<string, unknown>)['modbusClient'] = liveModbusClient;
    const disconnectMock = mock.fn(async (): Promise<void> => undefined);
    south.disconnect = disconnectMock;
    const destroyMock = mock.method(mockedEmitter, 'destroy');

    utilsModbusExports.connectSocket = mock.fn(async () => {
      throw new ModbusError('Error creating connection to socket', 'ECONNREFUSED');
    });

    await assert.rejects(south.testItem(configuration.items[0], testData.south.itemTestingSettings));

    assert.strictEqual(destroyMock.mock.calls.length, 1);
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    assert.strictEqual((south as unknown as Record<string, unknown>)['socket'], liveSocket);
    assert.strictEqual((south as unknown as Record<string, unknown>)['modbusClient'], liveModbusClient);
    assert.strictEqual(liveSocket.destroy.mock.calls.length, 0);
    assert.strictEqual(liveSocket.removeAllListeners.mock.calls.length, 0);
  });

  it('should return null from directQuery when no items are queried', async () => {
    (south as unknown as Record<string, unknown>)['modbusClient'] = {};
    (south as unknown as Record<string, unknown>)['connector'] = {
      ...configuration,
      settings: { ...configuration.settings, batchQuery: true }
    };
    south.addContent = mock.fn(async (): Promise<void> => undefined);

    const result = await south.directQuery([]);

    assert.strictEqual(result, null);
  });

  it('should merge consecutive coils into a single request and chunk within MAX_COIL_READ_COUNT', async () => {
    const makeBitItem = (id: string, address: string) => ({
      id,
      name: id,
      enabled: true,
      settings: { address, modbusType: 'coil' as const },
      scanMode: testData.scanMode.list[0],
      group: null,
      syncWithGroup: false,
      maxReadInterval: null,
      readDelay: null,
      startTimeOffset: null,
      endTimeOffset: null,
      recoveryStrategy: null,
      cachingStrategy: 'allValues' as const,
      thresholdType: null,
      threshold: null,
      rangeLow: null,
      rangeHigh: null,
      maxCachingInterval: null,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    });
    // Three consecutive coils (addresses 10, 11, 12) merge into one run (groupingGap = 0, gap of 1
    // is within tolerance) which is then chunked without exceeding MAX_COIL_READ_COUNT (2000).
    const bitItems = [makeBitItem('bit1', '10'), makeBitItem('bit2', '11'), makeBitItem('bit3', '12')];

    const readCoilsMock = mock.fn(async (_addr: number, count: number) => ({
      response: { body: { valuesAsArray: Array(count).fill(0) } }
    }));
    (south as unknown as Record<string, unknown>)['modbusClient'] = { readCoils: readCoilsMock };
    (south as unknown as Record<string, unknown>)['connector'] = {
      ...configuration,
      settings: { ...configuration.settings, batchQuery: true, groupingGap: 0, addressOffset: 'modbus' as const }
    };
    south.addContent = mock.fn(async (): Promise<void> => undefined);

    await south.directQuery(bitItems);

    assert.strictEqual(readCoilsMock.mock.calls.length, 1);
    assert.deepStrictEqual(readCoilsMock.mock.calls[0].arguments, [10, 3]);
  });

  it('should split a merged coil run into multiple requests when the span exceeds MAX_COIL_READ_COUNT', async () => {
    const makeBitItem = (id: string, address: string) => ({
      id,
      name: id,
      enabled: true,
      settings: { address, modbusType: 'coil' as const },
      scanMode: testData.scanMode.list[0],
      group: null,
      syncWithGroup: false,
      maxReadInterval: null,
      readDelay: null,
      startTimeOffset: null,
      endTimeOffset: null,
      recoveryStrategy: null,
      cachingStrategy: 'allValues' as const,
      thresholdType: null,
      threshold: null,
      rangeLow: null,
      rangeHigh: null,
      maxCachingInterval: null,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    });
    // With a large groupingGap the two coils (addresses 0 and 2500) are merged into a single run,
    // but the address span (2501) exceeds MAX_COIL_READ_COUNT (2000), forcing the chunking loop to
    // split them into two separate requests.
    const bitItems = [makeBitItem('bit1', '0'), makeBitItem('bit2', '2500')];

    const readCoilsMock = mock.fn(async (_addr: number, count: number) => ({
      response: { body: { valuesAsArray: Array(count).fill(0) } }
    }));
    (south as unknown as Record<string, unknown>)['modbusClient'] = { readCoils: readCoilsMock };
    (south as unknown as Record<string, unknown>)['connector'] = {
      ...configuration,
      settings: { ...configuration.settings, batchQuery: true, groupingGap: 3000, addressOffset: 'modbus' as const }
    };
    south.addContent = mock.fn(async (): Promise<void> => undefined);

    await south.directQuery(bitItems);

    assert.strictEqual(readCoilsMock.mock.calls.length, 2);
    assert.deepStrictEqual(readCoilsMock.mock.calls[0].arguments, [0, 1]);
    assert.deepStrictEqual(readCoilsMock.mock.calls[1].arguments, [2500, 1]);
  });

  it('should split a merged register run into multiple requests when the span exceeds MAX_REGISTER_WORD_COUNT', async () => {
    const makeItem = (id: string, address: string) => ({
      id,
      name: id,
      enabled: true,
      settings: { address, modbusType: 'holding-register' as const, data: { dataType: 'uint16' as const, multiplierCoefficient: 1 } },
      scanMode: testData.scanMode.list[0],
      group: null,
      syncWithGroup: false,
      maxReadInterval: null,
      readDelay: null,
      startTimeOffset: null,
      endTimeOffset: null,
      recoveryStrategy: null,
      cachingStrategy: 'allValues' as const,
      thresholdType: null,
      threshold: null,
      rangeLow: null,
      rangeHigh: null,
      maxCachingInterval: null,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    });
    // With a large groupingGap the two registers (addresses 0 and 200) are merged into a single run,
    // but the span (201 words) exceeds MAX_REGISTER_WORD_COUNT (125), forcing the chunking loop to
    // split them into two separate requests.
    const registerItems = [makeItem('reg1', '0'), makeItem('reg2', '200')];

    const readHoldingRegistersMock = mock.fn(async (_addr: number, count: number) => ({
      response: { body: { valuesAsBuffer: Buffer.alloc(count * 2) } }
    }));
    (south as unknown as Record<string, unknown>)['modbusClient'] = { readHoldingRegisters: readHoldingRegistersMock };
    (south as unknown as Record<string, unknown>)['connector'] = {
      ...configuration,
      settings: { ...configuration.settings, batchQuery: true, groupingGap: 300, addressOffset: 'modbus' as const }
    };
    south.addContent = mock.fn(async (): Promise<void> => undefined);

    await south.directQuery(registerItems);

    assert.strictEqual(readHoldingRegistersMock.mock.calls.length, 2);
    assert.deepStrictEqual(readHoldingRegistersMock.mock.calls[0].arguments, [0, 1]);
    assert.deepStrictEqual(readHoldingRegistersMock.mock.calls[1].arguments, [200, 1]);
  });

  describe('caching strategy filtering', () => {
    const buildItem = (
      id: string,
      name: string,
      overrides: Partial<SouthConnectorItemEntity<SouthModbusItemSettings>> = {}
    ): SouthConnectorItemEntity<SouthModbusItemSettings> => ({
      ...configuration.items[0],
      id,
      name,
      cachingStrategy: 'allValues',
      thresholdType: null,
      threshold: null,
      rangeLow: null,
      rangeHigh: null,
      maxCachingInterval: null,
      ...overrides
    });

    it('should suppress a no-change value under cachingStrategy=onChange', async () => {
      (south as unknown as Record<string, unknown>)['modbusClient'] = {};
      utilsModbusExports.readHoldingRegister = mock.fn(async (): Promise<string> => '42');
      const addContentMock = mock.fn(
        async (_data: OIBusContent, _queryTime: Instant, _items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<void> =>
          undefined
      );
      south.addContent = addContentMock;
      const item = buildItem('id1', 'Var1', { cachingStrategy: 'onChange' });
      (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(
        () =>
          new Map([
            [
              'id1',
              {
                itemId: 'id1',
                groupId: null,
                queryTime: '2021-01-01T00:00:00.000Z',
                value: '42',
                trackedInstant: '2021-01-01T00:00:00.000Z'
              }
            ]
          ])
      );

      await south.directQuery([item]);

      const content = addContentMock.mock.calls[0].arguments[0] as OIBusContent;
      assert.deepStrictEqual(content.content, []);
      assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[2], []);
      assert.deepStrictEqual(
        (southCacheRepository.saveItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.calls[0].arguments[1],
        []
      );
    });

    it('should cache a threshold-exceeding change', async () => {
      (south as unknown as Record<string, unknown>)['modbusClient'] = {};
      utilsModbusExports.readHoldingRegister = mock.fn(async (): Promise<string> => '42');
      const addContentMock = mock.fn(
        async (_data: OIBusContent, _queryTime: Instant, _items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<void> =>
          undefined
      );
      south.addContent = addContentMock;
      const item = buildItem('id1', 'Var1', { cachingStrategy: 'threshold', thresholdType: 'absolute', threshold: 5 });
      (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(
        () =>
          new Map([
            [
              'id1',
              {
                itemId: 'id1',
                groupId: null,
                queryTime: '2021-01-01T00:00:00.000Z',
                value: '30',
                trackedInstant: '2021-01-01T00:00:00.000Z'
              }
            ]
          ])
      );

      await south.directQuery([item]);

      const content = addContentMock.mock.calls[0].arguments[0] as OIBusContent;
      assert.deepStrictEqual(content.content, [{ pointId: 'Var1', timestamp: testData.constants.dates.FAKE_NOW, data: { value: '42' } }]);
      assert.deepStrictEqual(
        (southCacheRepository.saveItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.calls[0].arguments[1],
        [{ itemId: 'id1', value: '42', instant: testData.constants.dates.FAKE_NOW }]
      );
    });

    it('should compute a percentage-of-span threshold correctly, caching the value above it and suppressing the one below it', async () => {
      (south as unknown as Record<string, unknown>)['modbusClient'] = {};
      // rangeLow=0, rangeHigh=100 -> span=100; threshold=10% -> 10 absolute units
      utilsModbusExports.readHoldingRegister = mock.fn(async (): Promise<string> => '42'); // diff from 20 = 22 > 10
      utilsModbusExports.readInputRegister = mock.fn(async (): Promise<string> => '25'); // diff from 20 = 5 < 10
      const addContentMock = mock.fn(
        async (_data: OIBusContent, _queryTime: Instant, _items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<void> =>
          undefined
      );
      south.addContent = addContentMock;
      const overItem = buildItem('id1', 'Var1', {
        cachingStrategy: 'threshold',
        thresholdType: 'percentage',
        threshold: 10,
        rangeLow: 0,
        rangeHigh: 100
      });
      const underItem = buildItem('id2', 'Var2', {
        settings: { address: '0x3E81', modbusType: 'input-register', data: { dataType: 'uint16', multiplierCoefficient: 1 } },
        cachingStrategy: 'threshold',
        thresholdType: 'percentage',
        threshold: 10,
        rangeLow: 0,
        rangeHigh: 100
      });
      (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(
        () =>
          new Map([
            [
              'id1',
              {
                itemId: 'id1',
                groupId: null,
                queryTime: '2021-01-01T00:00:00.000Z',
                value: '20',
                trackedInstant: '2021-01-01T00:00:00.000Z'
              }
            ],
            [
              'id2',
              {
                itemId: 'id2',
                groupId: null,
                queryTime: '2021-01-01T00:00:00.000Z',
                value: '20',
                trackedInstant: '2021-01-01T00:00:00.000Z'
              }
            ]
          ])
      );

      await south.directQuery([overItem, underItem]);

      const content = addContentMock.mock.calls[0].arguments[0] as OIBusContent;
      assert.deepStrictEqual(content.content, [{ pointId: 'Var1', timestamp: testData.constants.dates.FAKE_NOW, data: { value: '42' } }]);
      assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[2], [overItem]);
    });

    it('should cache when maxCachingInterval elapses even without a qualifying change', async () => {
      (south as unknown as Record<string, unknown>)['modbusClient'] = {};
      utilsModbusExports.readHoldingRegister = mock.fn(async (): Promise<string> => '42');
      const addContentMock = mock.fn(
        async (_data: OIBusContent, _queryTime: Instant, _items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<void> =>
          undefined
      );
      south.addContent = addContentMock;
      const item = buildItem('id1', 'Var1', { cachingStrategy: 'onChange', maxCachingInterval: 1000 });
      // previous cached value is identical (no onChange-qualifying diff), but 2h have elapsed since trackedInstant
      (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(
        () =>
          new Map([
            [
              'id1',
              {
                itemId: 'id1',
                groupId: null,
                queryTime: '2021-01-01T22:00:00.000Z',
                value: '42',
                trackedInstant: '2021-01-01T22:00:00.000Z'
              }
            ]
          ])
      );

      await south.directQuery([item]);

      const content = addContentMock.mock.calls[0].arguments[0] as OIBusContent;
      assert.deepStrictEqual(content.content, [{ pointId: 'Var1', timestamp: testData.constants.dates.FAKE_NOW, data: { value: '42' } }]);
    });

    it('should always cache the very first read for an item regardless of strategy', async () => {
      (south as unknown as Record<string, unknown>)['modbusClient'] = {};
      utilsModbusExports.readHoldingRegister = mock.fn(async (): Promise<string> => '42');
      const addContentMock = mock.fn(
        async (_data: OIBusContent, _queryTime: Instant, _items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<void> =>
          undefined
      );
      south.addContent = addContentMock;
      const item = buildItem('id1', 'Var1', { cachingStrategy: 'onChange' });
      // getItemsLastValues default mock (set in beforeEach) returns an empty Map — no prior cached state

      await south.directQuery([item]);

      const content = addContentMock.mock.calls[0].arguments[0] as OIBusContent;
      assert.deepStrictEqual(content.content, [{ pointId: 'Var1', timestamp: testData.constants.dates.FAKE_NOW, data: { value: '42' } }]);
    });

    it('should call saveItemsLastValues with exactly the items actually cached in the cycle', async () => {
      (south as unknown as Record<string, unknown>)['modbusClient'] = {};
      utilsModbusExports.readHoldingRegister = mock.fn(async (): Promise<string> => '42'); // unchanged from previous -> suppressed
      utilsModbusExports.readInputRegister = mock.fn(async (): Promise<string> => '7'); // changed from previous -> cached
      const addContentMock = mock.fn(
        async (_data: OIBusContent, _queryTime: Instant, _items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<void> =>
          undefined
      );
      south.addContent = addContentMock;
      const suppressedItem = buildItem('id1', 'Var1', { cachingStrategy: 'onChange' });
      const cachedItem = buildItem('id2', 'Var2', {
        settings: { address: '0x3E81', modbusType: 'input-register', data: { dataType: 'uint16', multiplierCoefficient: 1 } },
        cachingStrategy: 'onChange'
      });
      (southCacheRepository.getItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.mockImplementation(
        () =>
          new Map([
            [
              'id1',
              {
                itemId: 'id1',
                groupId: null,
                queryTime: '2021-01-01T00:00:00.000Z',
                value: '42',
                trackedInstant: '2021-01-01T00:00:00.000Z'
              }
            ],
            [
              'id2',
              {
                itemId: 'id2',
                groupId: null,
                queryTime: '2021-01-01T00:00:00.000Z',
                value: '1',
                trackedInstant: '2021-01-01T00:00:00.000Z'
              }
            ]
          ])
      );

      await south.directQuery([suppressedItem, cachedItem]);

      assert.deepStrictEqual((southCacheRepository.saveItemsLastValues as unknown as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [
        'southId',
        [{ itemId: 'id2', value: '7', instant: testData.constants.dates.FAKE_NOW }]
      ]);
    });
  });
});
