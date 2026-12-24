import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import { DateTime } from 'luxon';

import type { SouthOPCItemSettings, SouthOPCSettings } from '../../../shared/model/connector/south-settings.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { createMock, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type * as OpcClassicLoaderType from './opc-classic-loader';
import type {
  IOpcClassic,
  OpcConnection,
  OpcConnectOptions,
  OpcHdaReadOptions,
  OpcNode,
  OpcRawValue,
  OpcServerInfo
} from './opc-classic-loader';
import type SouthOpcClass from './south-opc';

const nodeRequire = require;

const SERVER_INFO: OpcServerInfo = { vendorInfo: 'Matrikon Inc', productVersion: '1.9.8629', serverState: 'running' };

const buildItem = (
  id: string,
  name: string,
  settings: SouthOPCItemSettings,
  overrides: Partial<SouthConnectorItemEntity<SouthOPCItemSettings>> = {}
): SouthConnectorItemEntity<SouthOPCItemSettings> => ({
  id,
  name,
  description: null,
  enabled: true,
  settings,
  scanMode: testData.scanMode.list[0],
  group: null,
  maxReadInterval: 3600,
  readDelay: 0,
  startTimeOffset: 0,
  endTimeOffset: null,
  recoveryStrategy: null,
  emptyIntervalStrategy: null,
  cachingStrategy: 'allValues',
  thresholdType: null,
  threshold: null,
  rangeLow: null,
  rangeHigh: null,
  maxCachingInterval: null,
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: '',
  ...overrides
});

const buildConfiguration = (
  items: Array<SouthConnectorItemEntity<SouthOPCItemSettings>>
): SouthConnectorEntity<SouthOPCSettings, SouthOPCItemSettings> => ({
  id: 'southId',
  name: 'south',
  type: 'opc',
  description: 'my test connector',
  enabled: true,
  settings: {
    retryInterval: 1000,
    connectionTimeout: 20_000,
    readTimeout: 40_000,
    host: 'localhost',
    serverName: 'Matrikon.OPC.Simulation',
    mode: 'hda'
  },
  groups: [],
  items,
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: ''
});

const configuration = buildConfiguration([
  buildItem('id1', 'item1', { nodeId: 'Random.Int1', aggregate: 'raw', resampling: 'none' }),
  buildItem('id2', 'item2', { nodeId: 'Random.Int2', aggregate: 'raw' }),
  buildItem('id3', 'item3', { nodeId: 'Triangle.Real8', aggregate: 'average', resampling: '10s' }, { scanMode: testData.scanMode.list[1] })
]);

const rawValue = (nodeId: string, timestamp: string, value: string): OpcRawValue => ({ nodeId, timestamp, value, quality: '0xC0' });

/** A promise settled by the test */
const createDeferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
};

describe('South OPC', () => {
  let SouthOpc: typeof SouthOpcClass;
  let south: SouthOpcClass;
  let logger: PinoLogger;
  let southCacheRepository: Mocked<SouthCacheRepository>;
  // Every connection opened through the mocked package, in order: the live one and the isolated test ones
  let connections: Array<Mocked<OpcConnection>>;

  const createConnection = (read: (...args: Array<unknown>) => Promise<Array<OpcRawValue>> = async () => []) => {
    const connection = createMock<OpcConnection>({
      serverInfo: SERVER_INFO,
      read: read as (
        startTime: string,
        endTime: string,
        nodeIds: Array<string>,
        options?: OpcHdaReadOptions
      ) => Promise<Array<OpcRawValue>>,
      disconnect: async () => undefined
    });
    connections.push(connection);
    return connection;
  };
  const createOpcClassicMocks = () => ({
    OpcConnection: {
      connect: mock.fn(async (_host: string, _serverName: string, _mode: string, _options?: OpcConnectOptions) => createConnection())
    }
  });
  const opcClassicExports = createOpcClassicMocks();
  const createLoaderMocks = () => ({
    ...nodeRequire('./opc-classic-loader'),
    loadOpcClassic: mock.fn((): IOpcClassic | null => opcClassicExports)
  });
  const loaderExports: typeof OpcClassicLoaderType = createLoaderMocks();
  const latestConnection = () => connections.at(-1)!;

  before(() => {
    mockModule(nodeRequire, './opc-classic-loader', loaderExports);
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    SouthOpc = reloadModule<{ default: typeof SouthOpcClass }>(nodeRequire, './south-opc').default;
  });

  const createSouth = (southConfiguration = configuration) =>
    new SouthOpc(
      southConfiguration,
      mock.fn(async () => undefined),
      southCacheRepository,
      'cacheFolder'
    );

  beforeEach(() => {
    logger = new PinoLogger();
    connections = [];
    southCacheRepository = createMock<SouthCacheRepository>({ getItemsLastValues: () => new Map() });
    Object.assign(opcClassicExports, createOpcClassicMocks());
    Object.assign(loaderExports, createLoaderMocks());
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });
    south = createSouth();
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should connect to the OPC server and disconnect', async () => {
    await south.connect();
    assert.deepStrictEqual(opcClassicExports.OpcConnection.connect.mock.calls[0].arguments, [
      'localhost',
      'Matrikon.OPC.Simulation',
      'hda',
      { connectionTimeout: 20_000 }
    ]);
    assert.ok(logger.info.mock.calls.some(c => c.arguments[0].includes('Connected to the OPC server Matrikon Inc (v1.9.8629)')));

    await south.disconnect();
    assert.strictEqual(latestConnection().disconnect.mock.calls.length, 1);
  });

  it('should reconnect after the retry interval when the connection fails', async () => {
    opcClassicExports.OpcConnection.connect.mock.mockImplementation(async () => {
      throw new Error('connection failed');
    });

    await south.connect();
    assert.strictEqual(opcClassicExports.OpcConnection.connect.mock.calls.length, 1);
    assert.ok(
      logger.error.mock.calls.some(
        c =>
          c.arguments[0].includes('Error while connecting to the OPC server') &&
          c.arguments[0].includes(`${configuration.settings.retryInterval} ms`)
      )
    );

    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(opcClassicExports.OpcConnection.connect.mock.calls.length, 2);
  });

  it('should not reconnect when disconnecting', async () => {
    opcClassicExports.OpcConnection.connect.mock.mockImplementation(async () => {
      throw new Error('connection failed');
    });
    south['disconnecting'] = true;
    const disconnect = mock.method(south, 'disconnect', async () => undefined);

    await south.connect();

    assert.strictEqual(disconnect.mock.calls.length, 0);
    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(opcClassicExports.OpcConnection.connect.mock.calls.length, 1);
  });

  it('should not retry a connection which fails once the connector is stopped', async () => {
    const opening = createDeferred<never>();
    opcClassicExports.OpcConnection.connect.mock.mockImplementation(() => opening.promise);

    const connection = south.connect();
    await south.disconnect();
    opening.reject(new Error('connection failed'));
    await connection;

    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(opcClassicExports.OpcConnection.connect.mock.calls.length, 1);
    assert.strictEqual(logger.error.mock.calls.length, 0);
  });

  it('should close a connection opened once the connector is stopped', async () => {
    const opening = createDeferred<ReturnType<typeof createConnection>>();
    opcClassicExports.OpcConnection.connect.mock.mockImplementationOnce(() => opening.promise);
    const connected = mock.fn();
    south.connectedEvent.on('connected', connected);

    const connection = south.connect();
    await south.disconnect();
    opening.resolve(createConnection());
    await connection;

    assert.strictEqual(connections[0].disconnect.mock.calls.length, 1);
    assert.strictEqual(connected.mock.calls.length, 0);
    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(opcClassicExports.OpcConnection.connect.mock.calls.length, 1);

    await south.connect();
    assert.strictEqual(connected.mock.calls.length, 1);
    assert.strictEqual(connections[1].disconnect.mock.calls.length, 0);
  });

  it('should clear the reconnect timeout on disconnect when not connected', async () => {
    opcClassicExports.OpcConnection.connect.mock.mockImplementation(async () => {
      throw new Error('connection failed');
    });

    await south.connect();
    await south.disconnect();

    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(opcClassicExports.OpcConnection.connect.mock.calls.length, 1);
  });

  it('should log a disconnection failure without scheduling a reconnection', async () => {
    await south.connect();
    latestConnection().disconnect.mock.mockImplementation(async () => {
      throw new Error('disconnection failed');
    });

    await south.disconnect();

    mock.timers.tick(configuration.settings.retryInterval);
    assert.strictEqual(opcClassicExports.OpcConnection.connect.mock.calls.length, 1);
    assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'Error while disconnecting from the OPC server: disconnection failed'));
  });

  it('should test the connection with an isolated connection and return the server info', async () => {
    await south.connect();
    const liveConnection = latestConnection();

    const result = await south.testConnection();

    assert.deepStrictEqual(result, {
      items: [
        { key: 'Vendor', value: 'Matrikon Inc' },
        { key: 'Version', value: '1.9.8629' },
        { key: 'State', value: 'running' }
      ]
    });
    assert.strictEqual(south['connection'], liveConnection);
    assert.strictEqual(liveConnection.disconnect.mock.calls.length, 0);
    assert.strictEqual(connections.length, 2);
    assert.strictEqual(connections[1].disconnect.mock.calls.length, 1);
  });

  it('should propagate a connection failure from testConnection', async () => {
    opcClassicExports.OpcConnection.connect.mock.mockImplementation(async () => {
      throw new Error('Class not registered');
    });
    await assert.rejects(south.testConnection(), new Error('Class not registered'));
  });

  it('should reject testConnection when the OPC Classic library is not available', async () => {
    Object.assign(loaderExports, { loadOpcClassic: mock.fn(() => null) });
    await assert.rejects(
      south.testConnection(),
      new Error('OPC Classic library not available: the OPC south connector only runs on Windows')
    );
  });

  it('should schedule a reconnection when the OPC Classic library is not available', async () => {
    Object.assign(loaderExports, { loadOpcClassic: mock.fn(() => null) });
    await south.connect();
    assert.ok(
      logger.error.mock.calls.some(c => String(c.arguments[0]).includes('OPC Classic library not available')),
      'the missing library is logged'
    );
    assert.strictEqual(opcClassicExports.OpcConnection.connect.mock.calls.length, 0);
  });

  it('should throw from historyQuery when not connected', async () => {
    await assert.rejects(
      south.historyQuery(configuration.items, '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z'),
      new Error('OPC server is not connected')
    );
  });

  it('should not connect again when the connector is stopped while the failed connection is closed', async () => {
    await south.connect();
    const state = { items: configuration.items, cancelled: false, abandoned: false };
    latestConnection().read.mock.mockImplementation(async () => {
      throw new Error('read failed');
    });
    latestConnection().disconnect.mock.mockImplementation(async () => {
      state.cancelled = true;
    });
    await assert.rejects(
      south['runContext'].run(state, () => south.historyQuery(configuration.items, '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z')),
      { message: 'read failed' }
    );
    assert.strictEqual(opcClassicExports.OpcConnection.connect.mock.calls.length, 1);
  });

  it('should read a node once and give its values to each item reading it', async () => {
    const items = [
      buildItem('id1', 'item1', { nodeId: 'Random.Int1', aggregate: 'raw', resampling: 'none' }),
      buildItem('id2', 'item2', { nodeId: 'Random.Int1', aggregate: 'raw', resampling: 'none' })
    ];
    south = createSouth(buildConfiguration(items));
    await south.connect();
    latestConnection().read.mock.mockImplementation(async () => [rawValue('Random.Int1', '2020-02-01T00:00:00.000Z', '1')]);
    const addContent = mock.method(south, 'addContent', async () => undefined);

    await south.historyQuery(items, '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z');

    assert.deepStrictEqual(latestConnection().read.mock.calls[0].arguments[2], ['Random.Int1']);
    assert.deepStrictEqual(addContent.mock.calls[0].arguments[0], {
      type: 'record-list',
      content: ['item1', 'item2'].map(pointId => ({ pointId, timestamp: '2020-02-01T00:00:00.000Z', value: '1', quality: '0xC0' }))
    });
  });

  it('should read the items grouped by aggregate and resampling, tracking the max instant of all groups', async () => {
    const startTime = '2020-01-01T00:00:00.000Z';
    const endTime = '2022-01-01T00:00:00.000Z';
    await south.connect();
    const connection = latestConnection();
    connection.read.mock.mockImplementationOnce(
      async () => [rawValue('Random.Int1', '2020-02-01T00:00:00.000Z', '1'), rawValue('Random.Int2', '2020-03-01T00:00:00.000Z', '2')],
      0
    );
    // A later timestamp in the second group: the tracked instant is the max of all groups
    connection.read.mock.mockImplementationOnce(async () => [rawValue('Triangle.Real8', '2020-04-01T00:00:00.000Z', '3')], 1);
    const addContent = mock.method(south, 'addContent', async () => undefined);

    const result = await south.historyQuery(configuration.items, startTime, endTime);

    assert.deepStrictEqual(
      connection.read.mock.calls.map(c => c.arguments),
      [
        [
          startTime,
          endTime,
          ['Random.Int1', 'Random.Int2'],
          { aggregate: 'raw', resampling: 'none', maxReadValues: 3600, intervalReadDelay: 200, timeout: 40_000 }
        ],
        [
          startTime,
          endTime,
          ['Triangle.Real8'],
          { aggregate: 'average', resampling: '10s', maxReadValues: 3600, intervalReadDelay: 200, timeout: 40_000 }
        ]
      ]
    );
    assert.deepStrictEqual(result, {
      trackedInstant: '2020-04-01T00:00:00.001Z',
      value: { pointId: 'item3', timestamp: '2020-04-01T00:00:00.000Z', value: '3', quality: '0xC0' }
    });
    assert.deepStrictEqual(
      addContent.mock.calls.map(c => c.arguments),
      [
        [
          {
            type: 'record-list',
            content: [
              { pointId: 'item1', timestamp: '2020-02-01T00:00:00.000Z', value: '1', quality: '0xC0' },
              { pointId: 'item2', timestamp: '2020-03-01T00:00:00.000Z', value: '2', quality: '0xC0' }
            ]
          },
          testData.constants.dates.FAKE_NOW,
          [configuration.items[0], configuration.items[1]]
        ],
        [
          { type: 'record-list', content: [{ pointId: 'item3', timestamp: '2020-04-01T00:00:00.000Z', value: '3', quality: '0xC0' }] },
          testData.constants.dates.FAKE_NOW,
          [configuration.items[2]]
        ]
      ]
    );
  });

  it('should read the current values once in DA mode, whatever the window to catch up', async () => {
    const windowStart = '2020-01-01T00:00:00.000Z';
    const windowEnd = '2020-01-01T10:00:00.000Z';
    for (const { mode, reads } of [
      { mode: 'da', reads: [[windowStart, windowEnd]] },
      {
        mode: 'hda',
        reads: Array.from({ length: 10 }, (_, hour) => [
          DateTime.fromISO(windowStart).plus({ hours: hour }).toUTC().toISO(),
          DateTime.fromISO(windowStart)
            .plus({ hours: hour + 1 })
            .toUTC()
            .toISO()
        ])
      }
    ] as const) {
      mock.timers.reset();
      south = createSouth({ ...configuration, settings: { ...configuration.settings, mode } });
      await south.connect();

      await south.historyQueryHandler([configuration.items[0]], windowStart, windowEnd);

      assert.deepStrictEqual(
        latestConnection().read.mock.calls.map(call => call.arguments.slice(0, 2)),
        reads
      );
      assert.strictEqual(logger.warn.mock.calls.length, 0);
    }
  });

  it('should return a null tracked instant when no value is found', async () => {
    await south.connect();
    const addContent = mock.method(south, 'addContent', async () => undefined);

    const result = await south.historyQuery(configuration.items, '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z');

    assert.deepStrictEqual(result, { trackedInstant: null, value: null });
    assert.strictEqual(addContent.mock.calls.length, 0);
    assert.ok(logger.debug.mock.calls.some(c => c.arguments[1] === 'No result found. Request done in 0 ms'));
  });

  describe('caching strategy filtering', () => {
    const buildCachedItem = (id: string, name: string, overrides: Partial<SouthConnectorItemEntity<SouthOPCItemSettings>>) =>
      buildItem(id, name, { nodeId: `node-${id}`, aggregate: 'raw', resampling: 'none' }, overrides);

    /** What SouthCacheRepository.getItemsLastValues returns for items cached at 2020-01-01T00:00:00.000Z with the given values. */
    const lastValues = (...entries: Array<[itemId: string, value: unknown]>) =>
      new Map(entries.map(([itemId, value]) => [itemId, { value, trackedInstant: '2020-01-01T00:00:00.000Z' }]));

    const connectWith = async (items: Array<SouthConnectorItemEntity<SouthOPCItemSettings>>, ...values: Array<OpcRawValue>) => {
      south = createSouth(buildConfiguration(items));
      await south.connect();
      latestConnection().read.mock.mockImplementation(async () => values);
      return mock.method(south, 'addContent', async () => undefined);
    };

    it('suppresses a no-change value under the onChange strategy', async () => {
      const item = buildCachedItem('id1', 'item1', { cachingStrategy: 'onChange' });
      southCacheRepository.getItemsLastValues.mock.mockImplementationOnce(() => lastValues(['id1', '10']));
      const addContent = await connectWith([item], rawValue('node-id1', '2020-01-01T00:01:00.000Z', '10'));

      await south.historyQuery([item], '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z');

      assert.deepStrictEqual(addContent.mock.calls[0].arguments[0], { type: 'record-list', content: [] });
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], []);
      assert.deepStrictEqual(southCacheRepository.saveItemsLastValues.mock.calls[0].arguments[1], []);
    });

    it('caches a threshold-exceeding change under the threshold (absolute) strategy', async () => {
      const item = buildCachedItem('id1', 'item1', { cachingStrategy: 'threshold', thresholdType: 'absolute', threshold: 5 });
      southCacheRepository.getItemsLastValues.mock.mockImplementationOnce(() => lastValues(['id1', '10']));
      // |20 - 10| = 10 > 5 → cached
      const addContent = await connectWith([item], rawValue('node-id1', '2020-01-01T00:01:00.000Z', '20'));

      await south.historyQuery([item], '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z');

      assert.deepStrictEqual(addContent.mock.calls[0].arguments[0], {
        type: 'record-list',
        content: [{ pointId: 'item1', timestamp: '2020-01-01T00:01:00.000Z', value: '20', quality: '0xC0' }]
      });
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], [item]);
      assert.deepStrictEqual(southCacheRepository.saveItemsLastValues.mock.calls[0].arguments[1], [
        { itemId: 'id1', value: '20', instant: '2020-01-01T00:01:00.000Z' }
      ]);
    });

    it('caches on maxCachingInterval heartbeat even without a qualifying change', async () => {
      const item = buildCachedItem('id1', 'item1', { cachingStrategy: 'onChange', maxCachingInterval: 1000 });
      // Same value as previous, but 2000ms have elapsed (> maxCachingInterval of 1000ms)
      southCacheRepository.getItemsLastValues.mock.mockImplementationOnce(() => lastValues(['id1', '10']));
      const addContent = await connectWith([item], rawValue('node-id1', '2020-01-01T00:00:02.000Z', '10'));

      await south.historyQuery([item], '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z');

      assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], [item]);
      assert.deepStrictEqual(southCacheRepository.saveItemsLastValues.mock.calls[0].arguments[1], [
        { itemId: 'id1', value: '10', instant: '2020-01-01T00:00:02.000Z' }
      ]);
    });

    it('always caches the very first read for an item, regardless of strategy', async () => {
      const item = buildCachedItem('id1', 'item1', { cachingStrategy: 'onChange' });
      const addContent = await connectWith([item], rawValue('node-id1', '2020-01-01T00:00:00.000Z', '10'));

      await south.historyQuery([item], '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z');

      assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], [item]);
    });

    it('calls saveItemsLastValues with exactly the cached subset, excluding suppressed items', async () => {
      const cachedItem = buildCachedItem('id1', 'item1', { cachingStrategy: 'onChange' });
      const suppressedItem = buildCachedItem('id2', 'item2', { cachingStrategy: 'onChange' });
      southCacheRepository.getItemsLastValues.mock.mockImplementationOnce(() => lastValues(['id1', '1'], ['id2', '2']));
      const addContent = await connectWith(
        [cachedItem, suppressedItem],
        rawValue('node-id1', '2020-01-01T00:01:00.000Z', '99'), // changed → cached
        rawValue('node-id2', '2020-01-01T00:01:00.000Z', '2') // unchanged → suppressed
      );

      await south.historyQuery([cachedItem, suppressedItem], '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z');

      assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], [cachedItem]);
      assert.deepStrictEqual(southCacheRepository.saveItemsLastValues.mock.calls[0].arguments[1], [
        { itemId: 'id1', value: '99', instant: '2020-01-01T00:01:00.000Z' }
      ]);
    });
  });

  it('should log, reconnect and rethrow on a query error', async () => {
    await south.connect();
    latestConnection().read.mock.mockImplementation(async () => {
      throw new Error('OPC RPC broken');
    });
    const disconnect = mock.method(south, 'disconnect', async () => undefined);
    const connect = mock.method(south, 'connect', async () => undefined);

    await assert.rejects(
      south.historyQuery(configuration.items, '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z'),
      new Error('OPC RPC broken')
    );

    assert.strictEqual(disconnect.mock.calls.length, 1);
    assert.strictEqual(connect.mock.calls.length, 1);
    assert.ok(logger.error.mock.calls.some(c => c.arguments[1] === 'Error while querying the OPC server: OPC RPC broken'));
  });

  it('should leave the connection opened since when a query stop() did not wait for fails', async () => {
    await south.connect();
    latestConnection().read.mock.mockImplementation(async () => {
      throw new Error('OPC RPC broken');
    });
    const disconnect = mock.method(south, 'disconnect', async () => undefined);
    const connect = mock.method(south, 'connect', async () => undefined);

    await assert.rejects(
      south['runContext'].run({ items: configuration.items, cancelled: true, abandoned: true }, () =>
        south.historyQuery(configuration.items, '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z')
      ),
      new Error('OPC RPC broken')
    );

    assert.strictEqual(disconnect.mock.calls.length, 0);
    assert.strictEqual(connect.mock.calls.length, 0);
  });

  it('should not reconnect after a query error while disconnecting', async () => {
    await south.connect();
    latestConnection().read.mock.mockImplementation(async () => {
      throw new Error('OPC RPC broken');
    });
    mock.method(south, 'disconnect', async () => undefined);
    const connect = mock.method(south, 'connect', async () => undefined);
    south['disconnecting'] = true;

    await assert.rejects(
      south.historyQuery(configuration.items, '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z'),
      new Error('OPC RPC broken')
    );

    assert.strictEqual(connect.mock.calls.length, 0);
  });

  it('should test an item with an isolated connection, measuring the connection and the query separately', async () => {
    const { startTime, endTime } = testData.south.itemTestingSettings.history!;
    opcClassicExports.OpcConnection.connect.mock.mockImplementation(async () => {
      mock.timers.tick(10);
      return createConnection(async () => {
        mock.timers.tick(25);
        return [rawValue('Random.Int1', '2020-02-01T00:00:00.000Z', '1')];
      });
    });

    const result = await south.testItem(configuration.items[0], testData.south.itemTestingSettings);

    const connection = latestConnection();
    assert.deepStrictEqual(connection.read.mock.calls[0].arguments, [
      startTime,
      endTime,
      ['Random.Int1'],
      { aggregate: 'raw', resampling: 'none', maxReadValues: 3600, intervalReadDelay: 200, timeout: 40_000 }
    ]);
    assert.strictEqual(connection.disconnect.mock.calls.length, 1);
    assert.deepStrictEqual(result, {
      result: { type: 'record-list', content: [{ pointId: 'item1', timestamp: '2020-02-01T00:00:00.000Z', value: '1', quality: '0xC0' }] },
      connectionDuration: 10,
      queryDuration: 25
    });
  });

  it('should disconnect the isolated connection when testing an item fails', async () => {
    opcClassicExports.OpcConnection.connect.mock.mockImplementation(async () =>
      createConnection(async () => {
        throw new Error('bad node id');
      })
    );

    await assert.rejects(south.testItem(configuration.items[0], testData.south.itemTestingSettings), new Error('bad node id'));
    assert.strictEqual(latestConnection().disconnect.mock.calls.length, 1);
  });

  it('should leave the live connection untouched when testing an item', async () => {
    await south.connect();
    const liveConnection = latestConnection();

    await south.testItem(configuration.items[0], testData.south.itemTestingSettings);

    assert.strictEqual(south['connection'], liveConnection);
    assert.strictEqual(liveConnection.read.mock.calls.length, 0);
    assert.strictEqual(liveConnection.disconnect.mock.calls.length, 0);
  });

  describe('explore and discovery', () => {
    const node = (name: string, nodeId: string, nodes: Array<OpcNode> = [], isItem = nodes.length === 0): OpcNode => ({
      name,
      nodeId,
      isItem,
      hasChildren: nodes.length > 0,
      nodes
    });
    // Matrikon's HDA server ends its branch ids with "¥"
    const tree: Array<OpcNode> = [
      node('Simulation Items', 'Simulation Items¥', [
        node('Random', 'Random', [node('Int4', 'Random.Int4'), node('Real8', 'Random.Real8')]),
        node('Triangle', 'Triangle', [node('Real8', 'Triangle.Real8')])
      ]),
      node('Alarm', 'Alarm', [node('Level', 'Alarm.Level')], true),
      node('@ClientCount', '@ClientCount')
    ];
    // Browses `tree` as the helper does: the children of a node, with their own descendants when recursive
    const fakeBrowse = async (nodeId: string, recursive: boolean): Promise<Array<OpcNode>> => {
      const find = (nodes: Array<OpcNode>): OpcNode | undefined =>
        nodes.map(child => (child.nodeId === nodeId ? child : find(child.nodes))).find(found => found);
      const children = nodeId === '' ? tree : (find(tree)?.nodes ?? []);
      return recursive ? children : children.map(child => ({ ...child, nodes: [] }));
    };
    const connectWithBrowse = () => {
      opcClassicExports.OpcConnection.connect.mock.mockImplementation(async () => {
        const connection = createConnection();
        connection.browse.mock.mockImplementation(fakeBrowse);
        return connection;
      });
    };

    beforeEach(() => {
      connectWithBrowse();
    });

    it('should explore a running connector one level at a time with a connection of its own', async () => {
      await south.connect();
      const liveConnection = latestConnection();

      assert.deepStrictEqual(await south.explore(null), [
        { id: 'Simulation Items¥', name: 'Simulation Items', metadata: { nodeId: 'Simulation Items¥', type: 'Branch' }, hasChildren: true },
        { id: 'Alarm', name: 'Alarm', metadata: { nodeId: 'Alarm', type: 'Item' }, hasChildren: true },
        { id: '@ClientCount', name: '@ClientCount', metadata: { nodeId: '@ClientCount', type: 'Item' }, hasChildren: false }
      ]);
      assert.deepStrictEqual(
        (await south.explore('Simulation Items¥')).map(entry => entry.id),
        ['Random', 'Triangle']
      );
      assert.strictEqual(connections.length, 2);
      assert.strictEqual(liveConnection.browse.mock.calls.length, 0);
      assert.deepStrictEqual(
        connections[1].browse.mock.calls.map(call => call.arguments),
        [
          ['', false, { timeout: 40_000 }],
          ['Simulation Items¥', false, { timeout: 40_000 }]
        ]
      );
    });

    it('should explore with the connection of a connector connected to be explored', async () => {
      south = createSouth({ ...configuration, enabled: false });
      await south.connect();

      assert.strictEqual((await south.explore(null)).length, 3);
      assert.strictEqual(connections.length, 1);
      assert.strictEqual(latestConnection().browse.mock.calls.length, 1);
    });

    it('should replace the connection of a connector connected to be explored once a browse fails', async () => {
      south = createSouth({ ...configuration, enabled: false });
      await south.connect();
      const lostConnection = latestConnection();
      lostConnection.browse.mock.mockImplementation(async () => {
        throw new Error('Not connected');
      });

      await assert.rejects(south.explore(null), { message: 'Not connected' });
      assert.strictEqual(lostConnection.disconnect.mock.calls.length, 1);

      assert.strictEqual((await south.explore(null)).length, 3);
      assert.strictEqual(connections.length, 2);
      await south.disconnect();
      assert.strictEqual(latestConnection().disconnect.mock.calls.length, 1);
    });

    it('should fail to connect a connector not enabled, without scheduling a reconnection', async () => {
      south = createSouth({ ...configuration, enabled: false });
      opcClassicExports.OpcConnection.connect.mock.mockImplementation(async () => {
        throw new Error('Server is unknown or unavailable');
      });

      await assert.rejects(south.connect(), { message: 'Server is unknown or unavailable' });

      mock.timers.tick(configuration.settings.retryInterval);
      assert.strictEqual(opcClassicExports.OpcConnection.connect.mock.calls.length, 1);
      assert.strictEqual(logger.error.mock.calls.length, 0);
    });

    it('should explore with a connection of its own when the connector is not connected, closed with the connector', async () => {
      await south.explore(null);
      await south.explore('Random');
      assert.strictEqual(connections.length, 1);
      assert.strictEqual(latestConnection().browse.mock.calls.length, 2);

      await south.disconnect();
      assert.strictEqual(latestConnection().disconnect.mock.calls.length, 1);
      assert.strictEqual(south['browseConnection'], null);
    });

    it('should open a single connection for browses started at once', async () => {
      const results = await Promise.all([south.explore(null), south.explore('Random'), south.discover({})]);

      assert.deepStrictEqual(
        results.map(result => result.length),
        [3, 2, 6]
      );
      assert.strictEqual(connections.length, 1);
      assert.strictEqual(latestConnection().browse.mock.calls.length, 3);
    });

    it('should let a new browse retry a connection that failed to open', async () => {
      opcClassicExports.OpcConnection.connect.mock.mockImplementationOnce(async () => {
        throw new Error('Server is unknown or unavailable');
      });

      await assert.rejects(south.explore(null), { message: 'Server is unknown or unavailable', kind: 'connection' });
      assert.strictEqual((await south.explore(null)).length, 3);
    });

    it('should close a browse connection still opening when the connector disconnects', async () => {
      const exploring = south.explore(null);
      await south.disconnect();

      assert.strictEqual((await exploring).length, 3);
      assert.strictEqual(latestConnection().disconnect.mock.calls.length, 1);
      assert.strictEqual(south['browseConnection'], null);
    });

    it('should tell a connection failure when exploring', async () => {
      opcClassicExports.OpcConnection.connect.mock.mockImplementation(async () => {
        throw new Error('Server is unknown or unavailable');
      });

      await assert.rejects(south.explore(null), { message: 'Server is unknown or unavailable', kind: 'connection' });
    });

    it('should tell the OPC Classic library is missing when exploring', async () => {
      Object.assign(loaderExports, { loadOpcClassic: mock.fn(() => null) });

      await assert.rejects(south.explore(null), {
        message: 'OPC Classic library not available: the OPC south connector only runs on Windows',
        kind: 'connection'
      });
    });

    it('should open a new connection after a browse fails', async () => {
      await south.explore(null);
      const failingConnection = latestConnection();
      failingConnection.browse.mock.mockImplementation(async () => {
        throw new Error('Not connected');
      });

      await assert.rejects(south.explore('Random'), { message: 'Not connected' });
      assert.strictEqual(failingConnection.disconnect.mock.calls.length, 1);

      assert.strictEqual((await south.explore('Random')).length, 2);
      assert.strictEqual(connections.length, 2);
    });

    it('should discover every item of the address space with its path', async () => {
      assert.deepStrictEqual(await south.discover({}), [
        { id: 'Random.Int4', name: 'Int4', path: 'Simulation Items/Random/Int4', nodeId: 'Random.Int4' },
        { id: 'Random.Real8', name: 'Real8', path: 'Simulation Items/Random/Real8', nodeId: 'Random.Real8' },
        { id: 'Triangle.Real8', name: 'Real8', path: 'Simulation Items/Triangle/Real8', nodeId: 'Triangle.Real8' },
        { id: 'Alarm', name: 'Alarm', path: 'Alarm', nodeId: 'Alarm' },
        { id: 'Alarm.Level', name: 'Level', path: 'Alarm/Level', nodeId: 'Alarm.Level' },
        { id: '@ClientCount', name: '@ClientCount', path: '@ClientCount', nodeId: '@ClientCount' }
      ]);
      assert.deepStrictEqual(latestConnection().browse.mock.calls[0].arguments, ['', true, { timeout: 40_000 }]);
    });

    it('should discover the items under a root node', async () => {
      assert.deepStrictEqual(
        (await south.discover({ rootNodeId: 'Random' })).map(record => record.path),
        ['Simulation Items/Random/Int4', 'Simulation Items/Random/Real8']
      );
    });

    it('should discover the picked nodes: a picked item itself, a picked branch walked, an item picked twice recorded once', async () => {
      assert.deepStrictEqual(
        (await south.discover({ nodeIds: ['Triangle.Real8', 'Simulation Items¥', 'Alarm', 42] })).map(record => record.id),
        ['Triangle.Real8', 'Random.Int4', 'Random.Real8', 'Alarm', 'Alarm.Level']
      );
    });

    it('should discover nothing, without browsing, when no node is picked', async () => {
      assert.deepStrictEqual(await south.discover({ nodeIds: [] }), []);
      assert.strictEqual(connections.length, 0);
    });

    it('should fail the discovery of a picked node not found', async () => {
      await assert.rejects(south.discover({ nodeIds: ['Random.Int4', 'Unknown.Item'] }), {
        message: 'Node "Unknown.Item" not found on the OPC server'
      });
    });
  });
});
