import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { OIBusContent, OIBusRecordListContent } from '../../../shared/model/common/content.model';
import type { SouthItemSettings, SouthPIItemSettings, SouthPISettings } from '../../../shared/model/connector/south-settings.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { createMock, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type * as PiLoaderType from './pi-loader';
import type { AfNode, IPi, PiConnection, PiPoint, PiReadResult, PiServerInfo } from './pi-loader';
import type SouthPIClass from './south-pi';

const nodeRequire = require;

const INFO: PiServerInfo = { name: 'PISRV1', version: '3.4.445.688', uniqueId: 'b6f3a7c2' };

const buildItem = (
  id: string,
  settings: SouthPIItemSettings,
  scanMode = testData.scanMode.list[0]
): SouthConnectorItemEntity<SouthPIItemSettings> => ({
  id,
  name: id.replace('id', 'item'),
  description: null,
  enabled: true,
  settings,
  scanMode,
  group: null,
  maxReadInterval: 3600,
  readDelay: 0,
  startTimeOffset: 0,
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
});

const pointItem = buildItem('id1', { type: 'point-id', piPoint: 'SINUSOID', valueFilter: null });
const sameSourceItem = buildItem('id2', { type: 'point-id', piPoint: 'SINUSOID', valueFilter: '  ' });
const otherPointItem = buildItem('id3', { type: 'point-id', piPoint: 'CDT158', valueFilter: null });
const queryItem = buildItem('id4', { type: 'point-query', piQuery: 'tag:=BA*', valueFilter: null });
const missingSettingsItem = buildItem('id5', { type: 'point-id', valueFilter: null });
const filteredPointItem = buildItem('id7', { type: 'point-id', piPoint: 'SINUSOID', valueFilter: " 'SINUSOID' > 1 " });
const filteredQueryItem = buildItem('id8', { type: 'point-query', piQuery: 'tag:=BA*', valueFilter: "'BA:ACTIVE.1' = 1" });

const buildConfiguration = (settings: Partial<SouthPISettings> = {}): SouthConnectorEntity<SouthPISettings, SouthPIItemSettings> => ({
  id: 'southId',
  name: 'south',
  type: 'osisoft-pi',
  description: 'my test connector',
  enabled: true,
  settings: { serverName: null, retryInterval: 1000, afServerName: null, connectionTimeout: 20_000, readTimeout: 40_000, ...settings },
  groups: [],
  items: [pointItem, sameSourceItem, otherPointItem, queryItem],
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: ''
});
const configuration = buildConfiguration();

const START = '2026-01-01T00:00:00.000Z';
const END = '2026-01-01T01:00:00.000Z';

const emptyResult = (): PiReadResult => ({ points: [], notFound: [], pointsErrors: [], queries: [] });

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

describe('SouthPI', () => {
  let SouthPI: typeof SouthPIClass;
  let south: SouthPIClass;
  let logger: PinoLogger;
  let addContentCallback: Mock<
    (southId: string, data: OIBusContent, queryTime: string, items: Array<SouthConnectorItemEntity<SouthItemSettings>>) => Promise<void>
  >;
  // Every connection opened through the mocked package, in order
  let connections: Array<Mocked<PiConnection>>;
  // The result of the reads of the connections opened next
  let nextRead: () => Promise<PiReadResult>;

  const createConnection = () => {
    const connection = createMock<PiConnection>({
      info: INFO,
      recordedValues: async () => nextRead(),
      disconnect: async () => undefined
    });
    connections.push(connection);
    return connection;
  };
  const createPiMocks = () => ({
    PiConnection: {
      connect: mock.fn(async (_options?: { serverName?: string; connectionTimeout?: number; afServerName?: string }) => createConnection())
    }
  });
  const piExports = createPiMocks();
  const createLoaderMocks = () => ({
    ...nodeRequire('./pi-loader'),
    loadPi: mock.fn((): IPi | null => piExports)
  });
  const loaderExports: typeof PiLoaderType = createLoaderMocks();
  const latestConnection = () => connections.at(-1)!;

  before(() => {
    mockModule(nodeRequire, './pi-loader', loaderExports);
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    SouthPI = reloadModule<{ default: typeof SouthPIClass }>(nodeRequire, './south-pi').default;
  });

  const createSouth = (southConfiguration = configuration) =>
    new SouthPI(southConfiguration, addContentCallback, createMock<SouthCacheRepository>(), 'cacheFolder');

  beforeEach(() => {
    logger = new PinoLogger();
    connections = [];
    nextRead = async () => emptyResult();
    addContentCallback = mock.fn(async () => undefined);
    Object.assign(piExports, createPiMocks());
    Object.assign(loaderExports, createLoaderMocks());
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });
    south = createSouth();
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  describe('connection', () => {
    it('should connect to the default PI Data Archive, and disconnect', async () => {
      const connected = mock.fn();
      south.connectedEvent.on('connected', connected);

      await south.connect();

      assert.deepStrictEqual(piExports.PiConnection.connect.mock.calls[0].arguments, [
        { serverName: undefined, connectionTimeout: 20_000, afServerName: undefined }
      ]);
      assert.ok(logger.debug.mock.calls.some(c => c.arguments[0] === 'Connecting to the default PI Data Archive'));
      assert.ok(logger.info.mock.calls.some(c => c.arguments[0].includes('Connected to the PI Data Archive PISRV1 (version 3.4.445.688)')));
      assert.strictEqual(connected.mock.calls.length, 1);

      await south.disconnect();
      assert.strictEqual(latestConnection().disconnect.mock.calls.length, 1);
      assert.ok(logger.info.mock.calls.some(c => c.arguments[0].includes('Disconnected from the PI Data Archive')));
    });

    it('should connect to the named PI Data Archive', async () => {
      south = createSouth(buildConfiguration({ serverName: ' PISRV2 ' }));
      await south.connect();
      assert.deepStrictEqual(piExports.PiConnection.connect.mock.calls[0].arguments, [
        { serverName: 'PISRV2', connectionTimeout: 20_000, afServerName: undefined }
      ]);
      assert.ok(logger.debug.mock.calls.some(c => c.arguments[0] === 'Connecting to the PI Data Archive "PISRV2"'));
    });

    it('should not show an empty version in the connection log', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        const connection = createConnection();
        Object.assign(connection, { info: { ...INFO, version: '' } });
        return connection;
      });
      await south.connect();
      assert.ok(logger.info.mock.calls.some(c => /Connected to the PI Data Archive PISRV1 in \d+ ms/.test(c.arguments[0])));
    });

    it('should reconnect after the retry interval when the connection fails', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        throw new Error('[-10722] PINET: Timeout on PI RPC or System Call');
      });

      await south.connect();
      assert.strictEqual(piExports.PiConnection.connect.mock.calls.length, 1);
      assert.ok(
        logger.error.mock.calls.some(
          c =>
            c.arguments[0].includes('Error while connecting to the PI Data Archive. Reconnecting in 1000 ms.') &&
            c.arguments[0].includes('[-10722] PINET')
        )
      );

      mock.timers.tick(configuration.settings.retryInterval);
      await new Promise(resolve => setImmediate(resolve));
      assert.strictEqual(piExports.PiConnection.connect.mock.calls.length, 2);
    });

    it('should fail to connect when the PI library is not available', async () => {
      loaderExports.loadPi = mock.fn(() => null);

      await south.connect();

      assert.strictEqual(piExports.PiConnection.connect.mock.calls.length, 0);
      assert.ok(
        logger.error.mock.calls.some(c => c.arguments[0].includes('PI library not available: the PI south connector only runs on Windows'))
      );
      await south.disconnect();
    });

    it('should not reconnect when disconnecting', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        throw new Error('connection failed');
      });
      south['disconnecting'] = true;
      const disconnect = mock.method(south, 'disconnect', async () => undefined);

      await south.connect();

      assert.strictEqual(disconnect.mock.calls.length, 0);
      mock.timers.tick(configuration.settings.retryInterval);
      assert.strictEqual(piExports.PiConnection.connect.mock.calls.length, 1);
    });

    it('should not retry a connection which fails once the connector is stopped', async () => {
      const opening = createDeferred<never>();
      piExports.PiConnection.connect.mock.mockImplementation(() => opening.promise);

      const connection = south.connect();
      await south.disconnect();
      opening.reject(new Error('connection failed'));
      await connection;

      mock.timers.tick(configuration.settings.retryInterval);
      assert.strictEqual(piExports.PiConnection.connect.mock.calls.length, 1);
      assert.strictEqual(logger.error.mock.calls.length, 0);
    });

    it('should close a connection opened once the connector is stopped', async () => {
      const opening = createDeferred<ReturnType<typeof createConnection>>();
      piExports.PiConnection.connect.mock.mockImplementationOnce(() => opening.promise);
      const connected = mock.fn();
      south.connectedEvent.on('connected', connected);

      const connection = south.connect();
      await south.disconnect();
      opening.resolve(createConnection());
      await connection;

      assert.strictEqual(connections[0].disconnect.mock.calls.length, 1);
      assert.strictEqual(connected.mock.calls.length, 0);
      mock.timers.tick(configuration.settings.retryInterval);
      assert.strictEqual(piExports.PiConnection.connect.mock.calls.length, 1);

      await south.connect();
      assert.strictEqual(connected.mock.calls.length, 1);
      assert.strictEqual(connections[1].disconnect.mock.calls.length, 0);
    });

    it('should not schedule a second reconnection when one is pending', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        throw new Error('connection failed');
      });
      await south.connect();
      south['reconnectTimeout'] = setTimeout(() => undefined, 5000);
      const disconnect = mock.method(south, 'disconnect');

      // connect() clears the pending reconnection first: only the guard of a reconnection set in the meantime is checked
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        south['reconnectTimeout'] = setTimeout(() => undefined, 5000);
        throw new Error('connection failed');
      });
      await south.connect();
      assert.strictEqual(disconnect.mock.calls.length, 0);
    });

    it('should log an error when disconnecting fails', async () => {
      await south.connect();
      latestConnection().disconnect.mock.mockImplementation(async () => {
        throw new Error('helper gone');
      });

      await south.disconnect();

      assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'Error while disconnecting from the PI Data Archive: helper gone'));
      assert.strictEqual(south['connection'], null);
    });

    it('should clear a pending reconnection when disconnecting', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        throw new Error('connection failed');
      });
      await south.connect();
      assert.notStrictEqual(south['reconnectTimeout'], null);

      await south.disconnect();

      assert.strictEqual(south['reconnectTimeout'], null);
      mock.timers.tick(configuration.settings.retryInterval);
      assert.strictEqual(piExports.PiConnection.connect.mock.calls.length, 1);
    });
  });

  describe('testConnection', () => {
    it('should connect with a throwaway connection and return the server and its version', async () => {
      const result = await south.testConnection();

      assert.deepStrictEqual(result, {
        items: [
          { key: 'Server', value: 'PISRV1' },
          { key: 'Version', value: '3.4.445.688' }
        ]
      });
      assert.strictEqual(latestConnection().disconnect.mock.calls.length, 1);
      assert.strictEqual(south['connection'], null, 'the connector itself stays disconnected');
    });

    it('should leave out an empty version', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        const connection = createConnection();
        Object.assign(connection, { info: { ...INFO, version: '' } });
        return connection;
      });
      assert.deepStrictEqual(await south.testConnection(), { items: [{ key: 'Server', value: 'PISRV1' }] });
    });

    it('should reject when the connection fails', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        throw new Error('PI Data Archive "OTHER" is not in the known servers table of PI AF Client');
      });
      await assert.rejects(south.testConnection(), {
        message: 'PI Data Archive "OTHER" is not in the known servers table of PI AF Client'
      });
    });
  });

  describe('testItem', () => {
    const testingSettings = { history: { startTime: START, endTime: END } };

    it('should read the item with a throwaway connection and return its records', async () => {
      nextRead = async () => ({
        ...emptyResult(),
        points: [{ name: 'SINUSOID', point: 'SINUSOID', values: [{ timestamp: START, value: 1.5, good: true }] }]
      });

      const result = await south.testItem(pointItem, testingSettings);

      assert.deepStrictEqual(result.result, { type: 'record-list', content: [{ pointId: 'item1', timestamp: START, value: 1.5 }] });
      assert.strictEqual(typeof result.connectionDuration, 'number');
      assert.strictEqual(typeof result.queryDuration, 'number');
      assert.deepStrictEqual(latestConnection().recordedValues.mock.calls[0].arguments, [
        START,
        END,
        { points: [{ name: 'SINUSOID' }], queries: [] },
        { stallTimeout: 40_000 }
      ]);
      assert.strictEqual(latestConnection().disconnect.mock.calls.length, 1);
      assert.strictEqual(addContentCallback.mock.calls.length, 0);
    });

    it('should disconnect the throwaway connection when the read fails, and log a failing disconnection', async () => {
      nextRead = async () => {
        throw new Error('Read timed out after 1000 ms');
      };
      const connection = createConnection();
      connection.disconnect.mock.mockImplementation(async () => {
        throw new Error('helper gone');
      });
      piExports.PiConnection.connect.mock.mockImplementation(async () => connection);

      await assert.rejects(south.testItem(queryItem, testingSettings), { message: 'Read timed out after 1000 ms' });

      assert.strictEqual(connection.disconnect.mock.calls.length, 1);
      assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'Error while disconnecting the test connection: helper gone'));
    });

    it('should fail with the message of a point not found, instead of showing no values', async () => {
      nextRead = async () => ({ ...emptyResult(), notFound: ['SINUSOID'] });

      await assert.rejects(south.testItem(pointItem, testingSettings), { message: 'PI points not found: SINUSOID' });

      assert.strictEqual(latestConnection().disconnect.mock.calls.length, 1);
    });

    it('should fail with the message of a failed query', async () => {
      nextRead = async () => ({ ...emptyResult(), queries: [{ query: 'tag:=BA*', points: [], error: '[-12010] Bad query' }] });

      await assert.rejects(south.testItem(queryItem, testingSettings), {
        message: 'Error with the query of item item4. [-12010] Bad query'
      });
    });

    it('should fail when the query matches no point', async () => {
      nextRead = async () => ({ ...emptyResult(), queries: [{ query: 'tag:=BA*', points: [] }] });

      await assert.rejects(south.testItem(queryItem, testingSettings), {
        message: 'No PI point matches the query "tag:=BA*" of item item4'
      });
    });

    it('should return no records when the points of the query have no value in the time range', async () => {
      nextRead = async () => ({ ...emptyResult(), queries: [{ query: 'tag:=BA*', points: [{ point: 'BA:ACTIVE.1', values: [] }] }] });

      const result = await south.testItem(queryItem, testingSettings);

      assert.deepStrictEqual(result.result, { type: 'record-list', content: [] });
    });
  });

  describe('historyQuery', () => {
    beforeEach(async () => {
      await south.connect();
    });

    it('should fail when not connected', async () => {
      await south.disconnect();
      await assert.rejects(south.historyQuery([pointItem], START, END), { message: 'Not connected to the PI Data Archive' });
    });

    it('should read the point and query items in one call, and send their records', async () => {
      nextRead = async () => ({
        points: [
          {
            name: 'SINUSOID',
            point: 'SINUSOID',
            values: [
              { timestamp: '2026-01-01T00:10:00.000Z', value: 1.5, good: true },
              { timestamp: '2026-01-01T00:20:00.000Z', value: 'I/O Timeout', good: false }
            ]
          },
          { name: 'CDT158', point: 'CDT158', values: [{ timestamp: '2026-01-01T00:30:00.000Z', value: 12, good: true }] }
        ],
        notFound: [],
        pointsErrors: [],
        queries: [
          {
            query: 'tag:=BA*',
            points: [{ point: 'BA:ACTIVE.1', values: [{ timestamp: '2026-01-01T00:40:00.000Z', value: 'Active', good: true }] }]
          }
        ]
      });

      const result = await south.historyQuery([pointItem, sameSourceItem, otherPointItem, queryItem, missingSettingsItem], START, END);

      assert.deepStrictEqual(latestConnection().recordedValues.mock.calls[0].arguments, [
        START,
        END,
        { points: [{ name: 'SINUSOID' }, { name: 'CDT158' }], queries: [{ query: 'tag:=BA*' }] },
        { stallTimeout: 40_000 }
      ]);
      const records = [
        { pointId: 'item1', timestamp: '2026-01-01T00:10:00.000Z', value: 1.5 },
        { pointId: 'item1', timestamp: '2026-01-01T00:20:00.000Z', value: 'I/O Timeout' },
        { pointId: 'item2', timestamp: '2026-01-01T00:10:00.000Z', value: 1.5 },
        { pointId: 'item2', timestamp: '2026-01-01T00:20:00.000Z', value: 'I/O Timeout' },
        { pointId: 'item3', timestamp: '2026-01-01T00:30:00.000Z', value: 12 },
        { pointId: 'BA:ACTIVE.1', timestamp: '2026-01-01T00:40:00.000Z', value: 'Active' }
      ];
      assert.strictEqual(addContentCallback.mock.calls.length, 1);
      const [southId, content, queryTime] = addContentCallback.mock.calls[0].arguments;
      assert.strictEqual(southId, 'southId');
      assert.deepStrictEqual((content as OIBusRecordListContent).content, records);
      assert.strictEqual(queryTime, testData.constants.dates.FAKE_NOW);
      assert.deepStrictEqual(result, { trackedInstant: '2026-01-01T00:40:00.001Z', value: records.at(-1) });
      assert.strictEqual(logger.warn.mock.calls.length, 0);
    });

    it('should log the points not found and the failed reads, and keep the other values', async () => {
      nextRead = async () => ({
        points: [],
        notFound: ['SINUSOID', 'CDT158'],
        pointsErrors: [
          { names: ['SINUSOID', 'CDT158'], error: '[-11091] Event Not Found' },
          { names: ['SINUSOID'], filter: "'SINUSOID' > 1", error: '[-12012] Filter expression is not valid' }
        ],
        queries: [
          { query: 'tag:=BA*', points: [], error: '[-12010] Bad query' },
          { query: 'tag:=OTHER*', points: [{ point: 'OTHER', values: [{ timestamp: START, value: null, good: false }] }] },
          { query: 'tag:=NONE*', points: [] }
        ]
      });
      const otherQueryItem = buildItem('id6', { type: 'point-query', piQuery: 'tag:=OTHER*', valueFilter: null });
      const noMatchQueryItem = buildItem('id9', { type: 'point-query', piQuery: 'tag:=NONE*', valueFilter: null });

      const result = await south.historyQuery([pointItem, otherPointItem, queryItem, otherQueryItem, noMatchQueryItem], START, END);

      const warnings = logger.warn.mock.calls.map(c => c.arguments[1]);
      assert.deepStrictEqual(warnings, [
        'PI points not found: SINUSOID, CDT158',
        'Error with the query of 2 items. [-11091] Event Not Found',
        `Error with the query of 1 items filtered by "'SINUSOID' > 1". [-12012] Filter expression is not valid`,
        'Error with the query of item item4. [-12010] Bad query',
        'No PI point matches the query "tag:=NONE*" of item item9'
      ]);
      // The next query starts just after the last value, even one at the start of the time range
      assert.deepStrictEqual(result, {
        trackedInstant: '2026-01-01T00:00:00.001Z',
        value: { pointId: 'OTHER', timestamp: START, value: '' }
      });
    });

    it('should read the items of each value filter apart, and name their records after their own items', async () => {
      nextRead = async () => ({
        points: [
          { name: 'SINUSOID', point: 'SINUSOID', values: [{ timestamp: '2026-01-01T00:10:00.000Z', value: 0.5, good: true }] },
          {
            name: 'SINUSOID',
            point: 'SINUSOID',
            filter: "'SINUSOID' > 1",
            values: [{ timestamp: '2026-01-01T00:20:00.000Z', value: 1.5, good: true }]
          }
        ],
        notFound: [],
        pointsErrors: [],
        queries: [
          { query: 'tag:=BA*', points: [{ point: 'BA:ACTIVE.1', values: [] }] },
          { query: 'tag:=BA*', filter: "'BA:ACTIVE.1' = 1", points: [], error: '[-12012] Filter expression is not valid' }
        ]
      });

      const result = await south.historyQuery([pointItem, filteredPointItem, queryItem, filteredQueryItem], START, END);

      assert.deepStrictEqual(latestConnection().recordedValues.mock.calls[0].arguments, [
        START,
        END,
        {
          points: [{ name: 'SINUSOID' }, { name: 'SINUSOID', filter: "'SINUSOID' > 1" }],
          queries: [{ query: 'tag:=BA*' }, { query: 'tag:=BA*', filter: "'BA:ACTIVE.1' = 1" }]
        },
        { stallTimeout: 40_000 }
      ]);
      assert.deepStrictEqual((addContentCallback.mock.calls[0].arguments[1] as OIBusRecordListContent).content, [
        { pointId: 'item1', timestamp: '2026-01-01T00:10:00.000Z', value: 0.5 },
        { pointId: 'item7', timestamp: '2026-01-01T00:20:00.000Z', value: 1.5 }
      ]);
      assert.deepStrictEqual(
        logger.warn.mock.calls.map(c => c.arguments[1]),
        ['Error with the query of item item8. [-12012] Filter expression is not valid']
      );
      assert.strictEqual(result.trackedInstant, '2026-01-01T00:20:00.001Z');
    });

    it('should send nothing when no value is found', async () => {
      const result = await south.historyQuery([pointItem], START, END);

      assert.strictEqual(addContentCallback.mock.calls.length, 0);
      assert.deepStrictEqual(result, { trackedInstant: null, value: null });
      assert.ok(logger.debug.mock.calls.some(c => String(c.arguments[1]).startsWith('No result found')));
    });

    it('should send a boolean value as a string', async () => {
      nextRead = async () => ({
        ...emptyResult(),
        points: [{ name: 'SINUSOID', point: 'SINUSOID', values: [{ timestamp: END, value: true, good: true }] }]
      });

      const result = await south.historyQuery([pointItem], START, END);

      assert.deepStrictEqual(result.value, { pointId: 'item1', timestamp: END, value: 'true' });
    });

    for (const lost of [
      'Not connected',
      'Read timed out: PI did not give anything for 300000 ms',
      'PI helper exited unexpectedly (code 1, signal null)'
    ]) {
      it(`should connect again when a read finds the connection lost: ${lost}`, async () => {
        const lostConnection = latestConnection();
        nextRead = async () => {
          throw new Error(lost);
        };
        await assert.rejects(south.historyQuery([pointItem], START, END), { message: lost });
        assert.strictEqual(lostConnection.disconnect.mock.calls.length, 1);
        assert.strictEqual(connections.length, 2);

        nextRead = async () => emptyResult();
        await south.historyQuery([pointItem], START, END);
        assert.strictEqual(latestConnection().recordedValues.mock.calls.length, 1);
      });
    }

    it('should not connect again when the connector is stopped while a read runs', async () => {
      const reading = createDeferred<PiReadResult>();
      nextRead = () => reading.promise;
      const query = south.historyQuery([pointItem], START, END);
      await south.disconnect();
      reading.reject(new Error('PI helper process was stopped'));
      await assert.rejects(query, { message: 'PI helper process was stopped' });
      assert.strictEqual(connections.length, 1);
    });

    it('should not connect again when the connector is stopped while the lost connection is closed', async () => {
      const state = { items: [pointItem], cancelled: false, abandoned: false };
      nextRead = async () => {
        throw new Error('Not connected');
      };
      latestConnection().disconnect.mock.mockImplementation(async () => {
        state.cancelled = true;
      });
      await assert.rejects(
        south['runContext'].run(state, () => south.historyQuery([pointItem], START, END)),
        { message: 'Not connected' }
      );
      assert.strictEqual(connections.length, 1);
    });

    it('should not connect again a connector not enabled', async () => {
      south['connector'].enabled = false;
      nextRead = async () => {
        throw new Error('Not connected');
      };
      try {
        await assert.rejects(south.historyQuery([pointItem], START, END), { message: 'Not connected' });
      } finally {
        south['connector'].enabled = true;
      }
      assert.strictEqual(connections.length, 1);
    });

    it('should keep the connection when the PI Data Archive reports an error, the helper connecting it again', async () => {
      nextRead = async () => {
        throw new Error('[-10722] PINET: Timeout on PI RPC or System Call');
      };
      await assert.rejects(south.historyQuery([pointItem], START, END));
      assert.strictEqual(latestConnection().disconnect.mock.calls.length, 0);
      assert.strictEqual(connections.length, 1);
    });

    it('should reject when the whole read fails', async () => {
      nextRead = async () => {
        throw new Error('[-10734] PINET: Broken Connection');
      };
      await assert.rejects(south.historyQuery([pointItem], START, END), { message: '[-10734] PINET: Broken Connection' });
      assert.strictEqual(addContentCallback.mock.calls.length, 0);
    });
  });

  describe('explore and discovery', () => {
    const point = (name: string, pointsource: string, descriptor = '', engunits = ''): PiPoint => ({
      name,
      attributes: { descriptor, engunits, pointtype: 'Float32', pointsource }
    });
    // A point source with more points than an explore node lists: "A", "A000"..."A599" and "b1"
    const bigSource = [
      point('A', 'BIG'),
      ...Array.from({ length: 600 }, (_, i) => point(`A${String(i).padStart(3, '0')}`, 'BIG')),
      point('b1', 'BIG')
    ];
    const points: Array<PiPoint> = [
      point('SINUSOID', 'R', '12 Hour Sine Wave'),
      point('CDT158', 'R', 'Atmospheric Tower OH Vapor', 'DEG. C'),
      point('FIC101.PV', 'OPC', 'Pump 3 flow', 'm3/h'),
      point('FIC101.SP', 'opc'),
      ...bigSource
    ];
    const matches = (filter: string | undefined, value: string) =>
      new RegExp(
        `^${(filter || '*')
          .replace(/[.+^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '.*')
          .replace(/\?/g, '.')}$`,
        'i'
      ).test(value);
    // Finds `points` as the helper does: by names (not case-sensitive) or by filters, with the attributes asked only
    const fakeFindPoints: PiConnection['findPoints'] = async request =>
      points
        .filter(found =>
          request.names
            ? request.names.some(name => name.toUpperCase() === found.name.toUpperCase())
            : matches(request.nameFilter, found.name) && matches(request.sourceFilter, found.attributes.pointsource)
        )
        .map(found => ({
          name: found.name,
          attributes: Object.fromEntries((request.attributes ?? []).map(attribute => [attribute, found.attributes[attribute] ?? '']))
        }));

    const database: AfNode = { kind: 'database', name: 'Plant', path: '\\\\AFSRV\\Plant', description: 'Main plant', hasChildren: true };
    const site: AfNode = { kind: 'element', name: 'Site', path: '\\\\AFSRV\\Plant\\Site', hasChildren: true };
    const pump: AfNode = { kind: 'element', name: 'Pump 3', path: '\\\\AFSRV\\Plant\\Site\\Pump 3', template: 'Pump', hasChildren: true };
    const flow: AfNode = {
      kind: 'attribute',
      name: 'Flow',
      path: '\\\\AFSRV\\Plant\\Site\\Pump 3|Flow',
      description: 'Pump flow',
      hasChildren: false,
      unit: 'm3/h',
      valueType: 'Double',
      dataReference: 'PI Point',
      piPoint: { name: 'FIC101.PV', server: 'pisrv1' }
    };
    const power: AfNode = {
      kind: 'attribute',
      name: 'Power',
      path: '\\\\AFSRV\\Plant\\Site\\Pump 3|Power',
      hasChildren: false,
      valueType: 'Double'
    };
    const remote: AfNode = {
      kind: 'attribute',
      name: 'Remote',
      path: '\\\\AFSRV\\Plant\\Site\\Pump 3|Remote',
      hasChildren: false,
      dataReference: 'PI Point',
      piPoint: { name: 'OTHER.PV', server: 'PISRV2' }
    };
    const afTree: Record<string, Array<AfNode>> = {
      '': [database],
      [database.path]: [site],
      [site.path]: [pump],
      [pump.path]: [flow, power, remote]
    };
    // The attributes with a PI point under each path, as the helper walks them
    const fakeAfAttributes: PiConnection['afAttributes'] = async paths => {
      const known = paths.filter(path => path === '' || afTree[path] || path === flow.path);
      return {
        attributes: known.length > 0 ? [flow, remote] : [],
        unresolved: known.length > 0 ? ['\\\\AFSRV\\Plant\\Site\\Pump 3|Speed'] : [],
        errors: paths.filter(path => !known.includes(path)).map(path => ({ path, error: `"${path}" not found on the PI AF Server` }))
      };
    };
    let afServer: { name: string } | null;
    const connectWithBrowse = () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        const connection = createConnection();
        connection.findPoints.mock.mockImplementation(fakeFindPoints);
        connection.afServer.mock.mockImplementation(async () => afServer);
        connection.afChildren.mock.mockImplementation(async path => afTree[path ?? ''] ?? []);
        connection.afAttributes.mock.mockImplementation(fakeAfAttributes);
        return connection;
      });
    };
    const pointsNode = (source: string, prefix: string) => `pi-points:${JSON.stringify([source, prefix])}`;

    beforeEach(() => {
      afServer = { name: 'AFSRV' };
      connectWithBrowse();
    });

    it('should explore the PI Data Archive and the default PI AF Server with a connection of its own', async () => {
      await south.connect();
      const liveConnection = latestConnection();

      assert.deepStrictEqual(await south.explore(null), [
        { id: 'pi', name: 'PISRV1', metadata: { type: 'PI Data Archive', version: '3.4.445.688' }, hasChildren: true },
        { id: 'af', name: 'AFSRV', metadata: { type: 'PI AF Server' }, hasChildren: true }
      ]);
      assert.strictEqual(connections.length, 2);
      assert.strictEqual(liveConnection.afServer.mock.calls.length, 0);
      assert.strictEqual(connections[1].afServer.mock.calls.length, 1);
    });

    it('should explore the PI Data Archive alone when there is no PI AF Server', async () => {
      afServer = null;
      assert.deepStrictEqual(
        (await south.explore(null)).map(entry => entry.id),
        ['pi']
      );
    });

    it('should explore the PI Data Archive alone when the PI AF Server cannot be looked for', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        const connection = createConnection();
        connection.afServer.mock.mockImplementation(async () => {
          throw new Error('PI AF Client is too old');
        });
        return connection;
      });

      assert.deepStrictEqual(
        (await south.explore(null)).map(entry => entry.id),
        ['pi']
      );
      assert.ok(
        logger.warn.mock.calls.some(c => c.arguments[0] === 'Could not look for the default PI AF Server: PI AF Client is too old')
      );
    });

    it('should explore the PI AF Server set, even when it is not found, to tell why when browsing it', async () => {
      south = createSouth(buildConfiguration({ afServerName: ' AFSRV2 ' }));

      assert.deepStrictEqual((await south.explore(null))[1], {
        id: 'af',
        name: 'AFSRV2',
        metadata: { type: 'PI AF Server' },
        hasChildren: true
      });
      assert.deepStrictEqual(piExports.PiConnection.connect.mock.calls[0].arguments, [
        { serverName: undefined, connectionTimeout: 20_000, afServerName: 'AFSRV2' }
      ]);
      assert.strictEqual(latestConnection().afServer.mock.calls.length, 0);
    });

    it('should explore the point sources of the PI Data Archive with their number of points', async () => {
      assert.deepStrictEqual(await south.explore('pi'), [
        { id: pointsNode('BIG', ''), name: 'BIG', metadata: { type: 'Point source', points: 602 }, hasChildren: true },
        { id: pointsNode('opc', ''), name: 'opc', metadata: { type: 'Point source', points: 1 }, hasChildren: true },
        { id: pointsNode('OPC', ''), name: 'OPC', metadata: { type: 'Point source', points: 1 }, hasChildren: true },
        { id: pointsNode('R', ''), name: 'R', metadata: { type: 'Point source', points: 2 }, hasChildren: true }
      ]);
      assert.deepStrictEqual(latestConnection().findPoints.mock.calls[0].arguments, [
        { attributes: ['pointsource'] },
        { stallTimeout: 40_000 }
      ]);
    });

    it('should name a point source without name', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        const connection = createConnection();
        connection.findPoints.mock.mockImplementation(async () => [{ name: 'ORPHAN', attributes: {} }]);
        return connection;
      });
      assert.deepStrictEqual((await south.explore('pi'))[0].name, '(no point source)');
    });

    it('should explore the points of a point source', async () => {
      assert.deepStrictEqual(await south.explore(pointsNode('R', '')), [
        {
          id: 'pi-point:CDT158',
          name: 'CDT158',
          metadata: { type: 'PI point', description: 'Atmospheric Tower OH Vapor', unit: 'DEG. C', dataType: 'Float32', pointSource: 'R' },
          hasChildren: false
        },
        {
          id: 'pi-point:SINUSOID',
          name: 'SINUSOID',
          metadata: { type: 'PI point', description: '12 Hour Sine Wave', dataType: 'Float32', pointSource: 'R' },
          hasChildren: false
        }
      ]);
      assert.deepStrictEqual(
        latestConnection().findPoints.mock.calls.map(call => call.arguments[0]),
        [
          { nameFilter: '*', sourceFilter: 'R', attributes: ['pointsource'] },
          { names: ['SINUSOID', 'CDT158'], attributes: ['descriptor', 'engunits', 'pointtype', 'pointsource'] }
        ]
      );
    });

    it('should keep the points of the exact point source only', async () => {
      assert.deepStrictEqual(
        (await south.explore(pointsNode('OPC', ''))).map(entry => entry.id),
        ['pi-point:FIC101.PV']
      );
    });

    it('should group the points of a point source by the next character of their name when there are too many', async () => {
      assert.deepStrictEqual(await south.explore(pointsNode('BIG', '')), [
        { id: pointsNode('BIG', 'A'), name: 'A*', metadata: { type: 'Point group', points: 601 }, hasChildren: true },
        { id: pointsNode('BIG', 'B'), name: 'B*', metadata: { type: 'Point group', points: 1 }, hasChildren: true }
      ]);

      const group = await south.explore(pointsNode('BIG', 'A'));
      assert.deepStrictEqual(
        group.map(entry => entry.name),
        ['A', 'A0*', 'A1*', 'A2*', 'A3*', 'A4*', 'A5*']
      );
      assert.deepStrictEqual(latestConnection().findPoints.mock.calls.at(-2)!.arguments[0], {
        nameFilter: 'A*',
        sourceFilter: 'BIG',
        attributes: ['pointsource']
      });

      assert.strictEqual((await south.explore(pointsNode('BIG', 'A0'))).length, 100);
      // PI point names are not case-sensitive
      assert.deepStrictEqual(
        (await south.explore(pointsNode('BIG', 'B'))).map(entry => entry.id),
        ['pi-point:b1']
      );
    });

    it('should explore a point source PI cannot filter on from the listing of the point sources, while recent', async () => {
      points.push(point('ORPHAN1', ''), point('ORPHAN2', ''), point('STAR1', 'S*'));
      try {
        let now = 1_000_000;
        mock.method(Date, 'now', () => now);
        await south.explore('pi');
        const connection = latestConnection();

        assert.deepStrictEqual(
          (await south.explore(pointsNode('', ''))).map(entry => entry.id),
          ['pi-point:ORPHAN1', 'pi-point:ORPHAN2']
        );
        assert.deepStrictEqual(
          (await south.explore(pointsNode('S*', 'st'))).map(entry => entry.id),
          ['pi-point:STAR1']
        );
        // Only the points listed are found again, by name, for their attributes
        assert.deepStrictEqual(
          connection.findPoints.mock.calls.slice(1).map(call => call.arguments[0].names),
          [['ORPHAN1', 'ORPHAN2'], ['STAR1']]
        );

        // A point source not listed then is asked to PI
        assert.deepStrictEqual(await south.explore(pointsNode('X?', '')), []);
        assert.strictEqual(connection.findPoints.mock.calls.at(-1)!.arguments[0].sourceFilter, '*');

        now += 5 * 60_000 + 1;
        assert.strictEqual((await south.explore(pointsNode('', ''))).length, 2);
        assert.deepStrictEqual(connection.findPoints.mock.calls.at(-2)!.arguments[0], {
          nameFilter: '*',
          sourceFilter: '*',
          attributes: ['pointsource']
        });
        // A point source PI filters on is still asked to PI
        await south.explore(pointsNode('R', ''));
        assert.strictEqual(connection.findPoints.mock.calls.at(-2)!.arguments[0].sourceFilter, 'R');
      } finally {
        points.splice(points.length - 3, 3);
      }
    });

    it('should match a point source or a prefix with a wildcard itself', async () => {
      assert.deepStrictEqual(await south.explore(pointsNode('R*', 'S?')), []);
      assert.deepStrictEqual(latestConnection().findPoints.mock.calls[0].arguments[0], {
        nameFilter: '*',
        sourceFilter: '*',
        attributes: ['pointsource']
      });
    });

    it('should explore nothing under a point, and fail on an unknown node', async () => {
      assert.deepStrictEqual(await south.explore('pi-point:SINUSOID'), []);
      await assert.rejects(south.explore('unknown'), { message: 'Unknown node "unknown"' });
      await assert.rejects(south.explore('pi-points:["R"]'), { message: 'Unknown node "pi-points:["R"]"' });
      await assert.rejects(south.explore('pi-points:{'), { message: 'Unknown node "pi-points:{"' });
    });

    it('should explore the databases, elements and attributes of the PI AF Server', async () => {
      assert.deepStrictEqual(await south.explore('af'), [
        { id: `af:${database.path}`, name: 'Plant', metadata: { type: 'Database', description: 'Main plant' }, hasChildren: true }
      ]);
      assert.deepStrictEqual(await south.explore(`af:${site.path}`), [
        { id: `af:${pump.path}`, name: 'Pump 3', metadata: { type: 'Element', template: 'Pump' }, hasChildren: true }
      ]);
      assert.deepStrictEqual(await south.explore(`af:${pump.path}`), [
        {
          id: `af:${flow.path}`,
          name: 'Flow',
          metadata: {
            type: 'Attribute',
            description: 'Pump flow',
            unit: 'm3/h',
            dataType: 'Double',
            dataReference: 'PI Point',
            piPoint: 'FIC101.PV'
          },
          hasChildren: false
        },
        { id: `af:${power.path}`, name: 'Power', metadata: { type: 'Attribute', dataType: 'Double' }, hasChildren: false },
        {
          id: `af:${remote.path}`,
          name: 'Remote',
          metadata: { type: 'Attribute', dataReference: 'PI Point', piPoint: 'OTHER.PV' },
          hasChildren: false
        }
      ]);
      assert.deepStrictEqual(
        latestConnection().afChildren.mock.calls.map(call => call.arguments[0]),
        [null, site.path, pump.path]
      );
    });

    it('should explore with the connection of a connector connected to be explored', async () => {
      south = createSouth({ ...configuration, enabled: false });
      await south.connect();

      assert.strictEqual((await south.explore(null)).length, 2);
      assert.strictEqual(connections.length, 1);
    });

    it('should replace the connection of a connector connected to be explored once it is lost', async () => {
      south = createSouth({ ...configuration, enabled: false });
      await south.connect();
      const lostConnection = latestConnection();
      const [pointSources] = await south.explore(null);
      lostConnection.findPoints.mock.mockImplementation(async () => {
        throw new Error('Not connected');
      });

      await assert.rejects(south.explore(pointSources.id), { message: 'Not connected' });
      assert.strictEqual(lostConnection.disconnect.mock.calls.length, 1);

      assert.strictEqual((await south.explore(null)).length, 2);
      assert.strictEqual(connections.length, 2);
      await south.disconnect();
      assert.strictEqual(latestConnection().disconnect.mock.calls.length, 1);
    });

    it('should fail to connect a connector not enabled, without scheduling a reconnection', async () => {
      south = createSouth({ ...configuration, enabled: false });
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        throw new Error('[-10722] PINET: Timeout on PI RPC or System Call');
      });

      await assert.rejects(south.connect(), { message: '[-10722] PINET: Timeout on PI RPC or System Call' });

      mock.timers.tick(configuration.settings.retryInterval);
      assert.strictEqual(piExports.PiConnection.connect.mock.calls.length, 1);
      assert.strictEqual(logger.error.mock.calls.length, 0);
    });

    it('should explore with a connection of its own when the connector is not connected, closed with the connector', async () => {
      await south.explore(null);
      await south.explore('pi');
      assert.strictEqual(connections.length, 1);

      await south.disconnect();
      assert.strictEqual(latestConnection().disconnect.mock.calls.length, 1);
      assert.strictEqual(south['browseConnection'], null);
    });

    it('should open a single connection for browses started at once', async () => {
      await Promise.all([south.explore(null), south.explore('pi'), south.discover({ nodeIds: ['pi-point:SINUSOID'] })]);
      assert.strictEqual(connections.length, 1);
    });

    it('should tell a connection failure when exploring, and let a new browse retry', async () => {
      piExports.PiConnection.connect.mock.mockImplementationOnce(async () => {
        throw new Error('PI Data Archive "PISRV2" is not in the known servers table of PI AF Client');
      });

      await assert.rejects(south.explore(null), {
        message: 'PI Data Archive "PISRV2" is not in the known servers table of PI AF Client',
        kind: 'connection'
      });
      assert.strictEqual((await south.explore(null)).length, 2);
    });

    it('should tell the PI library is missing when exploring', async () => {
      Object.assign(loaderExports, { loadPi: mock.fn(() => null) });

      await assert.rejects(south.explore(null), {
        message: 'PI library not available: the PI south connector only runs on Windows',
        kind: 'connection'
      });
    });

    it('should keep the browse connection when a browse fails on what it asked', async () => {
      await south.explore(null);
      const connection = latestConnection();
      connection.afChildren.mock.mockImplementation(async () => {
        throw new Error('"\\\\AFSRV\\Plant\\Gone" not found on the PI AF Server');
      });

      await assert.rejects(south.explore('af:\\\\AFSRV\\Plant\\Gone'), {
        message: '"\\\\AFSRV\\Plant\\Gone" not found on the PI AF Server'
      });
      assert.strictEqual(connection.disconnect.mock.calls.length, 0);
      await south.explore('pi');
      assert.strictEqual(connections.length, 1);
    });

    for (const lost of [
      'Not connected',
      'Connection is closed',
      'PI helper exited unexpectedly (code 1, signal null)',
      'AF browse timed out after 10 ms'
    ]) {
      it(`should open a new connection after a browse finds the connection lost: ${lost}`, async () => {
        await south.explore(null);
        const failingConnection = latestConnection();
        failingConnection.afChildren.mock.mockImplementation(async () => {
          throw new Error(lost);
        });

        await assert.rejects(south.explore('af'), { message: lost });
        assert.strictEqual(failingConnection.disconnect.mock.calls.length, 1);

        assert.strictEqual((await south.explore('af')).length, 1);
        assert.strictEqual(connections.length, 2);
      });
    }

    it('should not open a browse connection while the connector disconnects', async () => {
      const disconnecting = south.disconnect();
      await assert.rejects(south.explore(null), { message: 'The connector is disconnecting' });
      await disconnecting;
      assert.strictEqual(connections.length, 0);

      await south.explore(null);
      assert.strictEqual(connections.length, 1);
    });

    it('should discover every point of the PI Data Archive and every attribute with a PI point of the PI AF Server', async () => {
      const records = await south.discover({});

      assert.strictEqual(records.length, points.length + 1);
      assert.deepStrictEqual(records[0], {
        id: 'SINUSOID',
        name: 'SINUSOID',
        piPoint: 'SINUSOID',
        description: '12 Hour Sine Wave',
        type: 'Float32',
        pointSource: 'R'
      });
      assert.deepStrictEqual(records.at(-1), {
        id: flow.path,
        name: 'Plant\\Site\\Pump 3|Flow',
        path: flow.path,
        piPoint: 'FIC101.PV',
        description: 'Pump flow',
        unit: 'm3/h',
        type: 'Double'
      });
      assert.deepStrictEqual(latestConnection().findPoints.mock.calls[0].arguments[0], {
        attributes: ['descriptor', 'engunits', 'pointtype', 'pointsource']
      });
      assert.deepStrictEqual(latestConnection().afAttributes.mock.calls[0].arguments[0], ['']);
      assert.ok(
        logger.warn.mock.calls.some(
          c => c.arguments[0] === 'AF attributes left out, their PI point not being found: \\\\AFSRV\\Plant\\Site\\Pump 3|Speed'
        )
      );
      assert.ok(
        logger.warn.mock.calls.some(
          c => c.arguments[0] === `AF attributes left out, their PI point being on another PI Data Archive than PISRV1: ${remote.path}`
        )
      );
    });

    it('should discover every point of the PI Data Archive when the PI AF Server cannot be browsed', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        const connection = createConnection();
        connection.findPoints.mock.mockImplementation(fakeFindPoints);
        connection.afServer.mock.mockImplementation(async () => afServer);
        connection.afAttributes.mock.mockImplementation(async () => {
          throw new Error('Connection to the PI AF Server timed out after 10 ms');
        });
        return connection;
      });

      assert.strictEqual((await south.discover({})).length, points.length);
      assert.ok(
        logger.warn.mock.calls.some(
          c =>
            c.arguments[0] ===
            'The PI AF Server could not be browsed, its attributes are left out: Connection to the PI AF Server timed out after 10 ms'
        )
      );
    });

    it('should discover what it can of the PI System when parts of the PI AF Server cannot be browsed', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        const connection = createConnection();
        connection.findPoints.mock.mockImplementation(fakeFindPoints);
        connection.afServer.mock.mockImplementation(async () => afServer);
        connection.afAttributes.mock.mockImplementation(async () => ({
          attributes: [flow],
          unresolved: [],
          errors: [
            { path: '', error: 'Access denied to the database Secret' },
            { path: '\\\\AFSRV\\Other', error: 'Access denied' }
          ]
        }));
        return connection;
      });

      assert.strictEqual((await south.discover({})).length, points.length + 1);
      assert.ok(
        logger.warn.mock.calls.some(
          c =>
            c.arguments[0] ===
            'Parts of the PI AF Server could not be browsed, their attributes are left out: Access denied to the database Secret\n\\\\AFSRV\\Other: Access denied'
        )
      );
    });

    it('should fail the discovery of picked AF nodes when the PI AF Server cannot be browsed', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        const connection = createConnection();
        connection.afAttributes.mock.mockImplementation(async () => {
          throw new Error('PI AF Server "AFSRV" is not in the known servers table of PI AF Client');
        });
        return connection;
      });

      await assert.rejects(south.discover({ rootNodeId: 'af' }), {
        message: 'PI AF Server "AFSRV" is not in the known servers table of PI AF Client'
      });
    });

    it('should name an AF attribute after its whole path when it has no server', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        const connection = createConnection();
        connection.afAttributes.mock.mockImplementation(async () => ({
          attributes: [{ ...flow, path: 'Pump 3|Flow' }],
          unresolved: [],
          errors: []
        }));
        return connection;
      });

      assert.deepStrictEqual(
        (await south.discover({ rootNodeId: 'af' })).map(record => record.name),
        ['Pump 3|Flow']
      );
    });

    it('should discover every point of the PI Data Archive when there is no PI AF Server', async () => {
      afServer = null;
      assert.strictEqual((await south.discover({})).length, points.length);
      assert.strictEqual(latestConnection().afAttributes.mock.calls.length, 0);
    });

    it('should discover the picked nodes, a point picked twice recorded once', async () => {
      const records = await south.discover({
        nodeIds: ['pi-point:SINUSOID', pointsNode('R', ''), pointsNode('BIG', 'B'), `af:${pump.path}`, `af:${flow.path}`, 42]
      });

      assert.deepStrictEqual(
        records.map(record => record.id),
        ['SINUSOID', 'CDT158', 'b1', flow.path]
      );
      assert.deepStrictEqual(latestConnection().afAttributes.mock.calls[0].arguments[0], [pump.path, flow.path]);
    });

    it('should discover the points under a root node', async () => {
      assert.deepStrictEqual(
        (await south.discover({ rootNodeId: 'pi' })).map(record => record.id),
        points.map(found => found.name)
      );
      assert.strictEqual(latestConnection().afAttributes.mock.calls.length, 0);
    });

    it('should discover the PI AF Server under its root node', async () => {
      assert.deepStrictEqual(
        (await south.discover({ rootNodeId: 'af' })).map(record => record.id),
        [flow.path]
      );
    });

    it('should log only the first of many AF attributes left out', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        const connection = createConnection();
        connection.afAttributes.mock.mockImplementation(async () => ({
          attributes: [],
          unresolved: Array.from({ length: 12 }, (_, i) => `A${i}`),
          errors: []
        }));
        return connection;
      });

      await south.discover({ rootNodeId: 'af' });
      assert.ok(
        logger.warn.mock.calls.some(
          c =>
            c.arguments[0] === 'AF attributes left out, their PI point not being found: A0, A1, A2, A3, A4, A5, A6, A7, A8, A9 and 2 more'
        )
      );
    });

    it('should discover nothing, without connecting, when no node is picked', async () => {
      assert.deepStrictEqual(await south.discover({ nodeIds: [] }), []);
      assert.strictEqual(connections.length, 0);
    });

    it('should fail the discovery of a picked point or AF object not found, or of an unknown node', async () => {
      await assert.rejects(south.discover({ nodeIds: ['pi-point:SINUSOID', 'pi-point:GONE'] }), { message: 'PI points not found: GONE' });
      await assert.rejects(south.discover({ nodeIds: ['af:\\\\AFSRV\\Plant\\Gone'] }), {
        message: '"\\\\AFSRV\\Plant\\Gone" not found on the PI AF Server'
      });
      await assert.rejects(south.discover({ nodeIds: ['unknown'] }), { message: 'Unknown node "unknown"' });
    });

    it('should tell which AF path failed when its error does not', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        const connection = createConnection();
        connection.afAttributes.mock.mockImplementation(async () => ({
          attributes: [],
          unresolved: [],
          errors: [{ path: '\\\\AFSRV\\Plant', error: 'Access denied' }]
        }));
        return connection;
      });

      await assert.rejects(south.discover({ rootNodeId: 'af' }), { message: '\\\\AFSRV\\Plant: Access denied' });
    });

    it('should leave out an AF attribute the helper gives without its PI point, and keep one with a point on an unnamed server', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        const connection = createConnection();
        connection.afAttributes.mock.mockImplementation(async () => ({
          attributes: [power, { ...flow, piPoint: { name: 'FIC101.PV' } }],
          unresolved: [],
          errors: []
        }));
        return connection;
      });

      assert.deepStrictEqual(
        (await south.discover({ rootNodeId: 'af' })).map(record => record.id),
        [flow.path]
      );
    });

    it('should not close a browse connection that failed to open when the connector disconnects', async () => {
      piExports.PiConnection.connect.mock.mockImplementation(async () => {
        throw new Error('connection failed');
      });
      const exploring = south.explore(null);
      await south.disconnect();

      await assert.rejects(exploring, { message: 'connection failed' });
      assert.strictEqual(logger.error.mock.calls.length, 0);
    });

    it('should log an error when disconnecting the browse connection fails', async () => {
      await south.explore(null);
      latestConnection().disconnect.mock.mockImplementation(async () => {
        throw new Error('helper gone');
      });

      await south.disconnect();
      assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'Error while disconnecting the browse connection: helper gone'));
    });
  });
});
