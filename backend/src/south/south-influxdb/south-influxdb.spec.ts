import assert from 'node:assert/strict';
import https from 'node:https';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import { credentials as grpcCredentials } from '@grpc/grpc-js';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type {
  SouthInfluxDBItemSettings,
  SouthInfluxDBSettings,
  SouthInfluxDBSettingsConnectionSettings,
  SouthItemSettings
} from '../../../shared/model/connector/south-settings.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { createTestCertificate } from '../../tests/utils/certificate-utils';
import testData from '../../tests/utils/test-data';
import { createMock, flushPromises, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type SouthInfluxDBClass from './south-influxdb';

const nodeRequire = require;

type Row = Record<string, unknown>;
interface QueryRowsObserver {
  next: (row: Array<unknown>, meta: { toObject: (row: Array<unknown>) => Row }) => void;
  error: (error: Error) => void;
  complete: () => void;
}

// v2 queryRows() implementations: stream the given rows, or fail
const streamRows =
  (...rows: Array<Row>) =>
  (_query: string, { next, complete }: QueryRowsObserver) => {
    for (const row of rows) next([], { toObject: () => row });
    complete();
  };
const failRows = (message: string) => (_query: string, observer: QueryRowsObserver) => observer.error(new Error(message));

// v3 query() implementations: yield the given rows, or fail while iterating
const yieldRows =
  (...rows: Array<Row>) =>
  (_query: string, _database?: string): AsyncGenerator<Row> =>
    (async function* () {
      yield* rows;
    })();
const failYield =
  (message: string) =>
  (_query: string, _database?: string): AsyncGenerator<Row> =>
    (async function* () {
      throw new Error(message);
    })();

const baseItem: SouthConnectorItemEntity<SouthInfluxDBItemSettings> = {
  id: 'id1',
  name: 'item1',
  description: null,
  enabled: true,
  settings: {
    query: "SELECT * FROM measurement WHERE time > '@StartTime' AND time <= '@EndTime'",
    requestTimeout: 15000
  },
  scanMode: testData.scanMode.list[0],
  group: null,
  maxReadInterval: 3600,
  readDelay: 0,
  startTimeOffset: 0,
  endTimeOffset: null,
  recoveryStrategy: 'oldest',
  emptyIntervalStrategy: 'keep',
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

const buildConfiguration = (
  connectionSettings: Omit<SouthInfluxDBSettingsConnectionSettings, 'certificateValidation'> &
    Partial<Pick<SouthInfluxDBSettingsConnectionSettings, 'certificateValidation'>>,
  maxParallelRun = 1
): SouthConnectorEntity<SouthInfluxDBSettings, SouthInfluxDBItemSettings> => ({
  id: 'southId',
  name: 'south',
  type: 'influxdb',
  description: `my influxdb v${connectionSettings.version} connector`,
  enabled: true,
  settings: { connectionSettings: { certificateValidation: 'standard', ...connectionSettings }, maxParallelRun },
  groups: [],
  items: [baseItem],
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: ''
});

describe('SouthInfluxDB', () => {
  let SouthInfluxDB: typeof SouthInfluxDBClass;

  let logger: PinoLogger;
  let addContentCallback: Mock<
    (southId: string, data: OIBusContent, queryTime: string, items: Array<SouthConnectorItemEntity<SouthItemSettings>>) => Promise<void>
  >;

  let certificateService: Mocked<CertificateService>;
  // Clients returned by the mocked SDK constructors (a plain function, since mock.fn() cannot be used with `new`)
  let influxV1: { query: Mock<(query: string) => Promise<unknown>>; ping: Mock<() => Promise<unknown>> };
  let influxV2: { queryRows: Mock<(query: string, observer: QueryRowsObserver) => void> };
  let influxV3: { query: Mock<(query: string, database?: string) => AsyncGenerator<Row>>; close: Mock<() => Promise<void>> };
  // The options each client was built with, and the gRPC credentials the v3 client would create for an https:// server
  let clientOptions: Array<Record<string, unknown>>;
  let v3Credentials: Array<unknown>;
  // whether the v3 client creates its TLS credentials while it is built (as @influxdata/influxdb3-client does)
  let v3CreatesCredentials: boolean;

  before(() => {
    mockModule(nodeRequire, 'influx', {
      InfluxDB: function (options: Record<string, unknown>) {
        clientOptions.push(options);
        return influxV1;
      }
    });
    mockModule(nodeRequire, '@influxdata/influxdb-client', {
      InfluxDB: function (options: Record<string, unknown>) {
        clientOptions.push(options);
        return { getQueryApi: () => influxV2 };
      }
    });
    mockModule(nodeRequire, '@influxdata/influxdb3-client', {
      InfluxDBClient: function (options: Record<string, unknown>) {
        clientOptions.push(options);
        if (v3CreatesCredentials) v3Credentials.push(grpcCredentials.createSsl());
        return influxV3;
      }
    });
    mockModule(nodeRequire, '../../service/encryption.service', {
      __esModule: true,
      encryptionService: new EncryptionServiceMock()
    });
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });
    SouthInfluxDB = reloadModule<{ default: typeof SouthInfluxDBClass }>(nodeRequire, './south-influxdb').default;
  });

  beforeEach(() => {
    logger = new PinoLogger();
    certificateService = createMock<CertificateService>();
    clientOptions = [];
    v3Credentials = [];
    v3CreatesCredentials = true;
    addContentCallback = mock.fn(async () => undefined);
    influxV1 = {
      query: mock.fn(async () => [{ time: '2020-02-01T00:00:00Z', value: 1 }]),
      ping: mock.fn(async () => [{ online: true, version: '1.8.10', url: 'http://localhost:8086' }])
    };
    influxV2 = { queryRows: mock.fn(streamRows({ _time: '2020-02-01T00:00:00Z', _value: '1', name: 'b' })) };
    influxV3 = { query: mock.fn(yieldRows({ time: '2020-02-01T00:00:00Z', value: 1 })), close: mock.fn(async () => undefined) };

    mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  const createSouth = (configuration: SouthConnectorEntity<SouthInfluxDBSettings, SouthInfluxDBItemSettings>) =>
    new SouthInfluxDB(configuration, addContentCallback, createMock<SouthCacheRepository>(), 'cacheFolder', certificateService);

  // ——————————————————————————————————————————————————
  // InfluxDB v1
  // ——————————————————————————————————————————————————
  describe('InfluxDB v1', () => {
    let south: SouthInfluxDBClass;
    const configV1 = buildConfiguration({
      version: '1',
      host: 'localhost',
      port: 8086,
      protocol: 'http',
      database: 'mydb',
      username: 'admin',
      password: 'pass'
    });
    const minimalConfigV1 = buildConfiguration({ version: '1', host: 'localhost', port: 8086, database: 'mydb' });

    beforeEach(() => {
      south = createSouth(configV1);
    });

    it('should analyze the time variables of the item query', () => {
      const item = {
        ...configV1.items[0],
        settings: { ...configV1.items[0].settings, query: 'SELECT * FROM measurement WHERE time > @StartTime - 1h' }
      };

      assert.deepStrictEqual(south['getHistoryQueryTimeVariablesUsage'](item), {
        usesStartTime: true,
        usesEndTime: false,
        hasInlineOffset: true
      });
    });

    it('should test connection successfully', async () => {
      const result = await south.testConnection();
      assert.ok(result.items.some(i => i.key === 'Version'));
      assert.equal(result.items.find(i => i.key === 'Version')?.value, '1.8.10');
    });

    it('should test connection without version info in ping result', async () => {
      influxV1.ping.mock.mockImplementation(async () => [{ online: true }]);
      const result = await south.testConnection();
      assert.ok(!result.items.some(i => i.key === 'Version'));
      assert.ok(result.items.some(i => i.key === 'Host'));
    });

    it('should test connection with no password, no username and default protocol', async () => {
      const result = await createSouth(minimalConfigV1).testConnection();
      assert.ok(result.items.some(i => i.key === 'Version'));
    });

    it('should throw when ping fails', async () => {
      influxV1.ping.mock.mockImplementation(async () => {
        throw new Error('Connection refused');
      });
      await assert.rejects(south.testConnection(), /Could not connect to InfluxDB v1/);
    });

    it('should throw when no host is online', async () => {
      influxV1.ping.mock.mockImplementation(async () => [{ online: false }]);
      await assert.rejects(south.testConnection(), /is not responding/);
    });

    it('should run historyQuery and send the results as JSON content', async () => {
      const rows = [
        { time: '2020-02-01T00:00:00Z', value: 1 },
        { time: '2020-02-02T00:00:00Z', value: 2 }
      ];
      const queryDataMock = mock.method(south, 'queryData', async () => rows);

      const result = await south.historyQuery([baseItem], testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);

      assert.strictEqual(queryDataMock.mock.calls.length, 1);
      assert.deepStrictEqual(queryDataMock.mock.calls[0].arguments, [
        baseItem,
        testData.constants.dates.DATE_1,
        testData.constants.dates.DATE_2
      ]);
      assert.strictEqual(addContentCallback.mock.calls.length, 1);
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments, [
        'southId',
        { type: 'record-list', content: rows },
        testData.constants.dates.FAKE_NOW,
        [baseItem],
        null, // not run by a history query interval
        null
      ]);
      assert.deepStrictEqual(result, { trackedInstant: '2020-02-02T00:00:00.000Z', value: rows[1] });
    });

    it('should not call addContent when no results', async () => {
      mock.method(south, 'queryData', async () => []);
      const result = await south.historyQuery([baseItem], testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
      assert.equal(addContentCallback.mock.calls.length, 0);
      assert.equal(result.trackedInstant, null);
      assert.equal(result.value, null);
    });

    it('should track max instant automatically from the time field', async () => {
      mock.method(south, 'queryData', async () => [{ time: testData.constants.dates.DATE_2, value: 1 }]);
      const result = await south.historyQuery([baseItem], testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
      assert.equal(result.trackedInstant, testData.constants.dates.DATE_2);
    });

    it('should return the rows in testItem', async () => {
      mock.method(south, 'queryData', async () => {
        mock.timers.tick(25);
        return [{ time: '2020-02-01T00:00:00Z', value: 1 }];
      });
      const result = await south.testItem(baseItem, {
        history: { startTime: testData.constants.dates.DATE_1, endTime: testData.constants.dates.DATE_2 }
      });
      assert.deepStrictEqual(result.result, { type: 'record-list', content: [{ time: '2020-02-01T00:00:00Z', value: 1 }] });
      assert.strictEqual(result.queryDuration, 25);
      assert.strictEqual(result.connectionDuration, 0);
    });

    it('should execute v1 query via queryData', async () => {
      const result = await south.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
      assert.ok(Array.isArray(result));
    });

    it('should substitute @StartTime and @EndTime in query', async () => {
      influxV1.query.mock.mockImplementation(async () => []);
      await south.queryData(baseItem, '2020-01-01T00:00:00.000Z', '2020-02-01T00:00:00.000Z');
      const capturedQuery = influxV1.query.mock.calls[0].arguments[0];
      assert.ok(!capturedQuery.includes('@StartTime'), 'Query should not contain @StartTime');
      assert.ok(!capturedQuery.includes('@EndTime'), 'Query should not contain @EndTime');
    });

    it('should convert Date objects in v1 results to ISO strings', async () => {
      influxV1.query.mock.mockImplementation(async () => [{ time: new Date('2021-01-01T00:00:00.000Z'), value: 23.5 }]);
      const result = await south.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
      assert.equal(result[0].time, '2021-01-01T00:00:00.000Z');
      assert.equal(result[0].value, 23.5);
    });

    it('should run v1 queryData without password, username or protocol', async () => {
      influxV1.query.mock.mockImplementation(async () => []);
      const result = await createSouth(minimalConfigV1).queryData(
        baseItem,
        testData.constants.dates.DATE_1,
        testData.constants.dates.DATE_2
      );
      assert.equal(result.length, 0);
    });

    it('should throw for unsupported version', async () => {
      const southBadVersion = createSouth({
        ...configV1,
        settings: { ...configV1.settings, connectionSettings: { ...configV1.settings.connectionSettings, version: 'invalid' as '1' } }
      });
      await assert.rejects(southBadVersion.testConnection(), /Unsupported InfluxDB version/);
      await assert.rejects(
        southBadVersion.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2),
        /Unsupported InfluxDB version/
      );
    });
  });

  // ——————————————————————————————————————————————————
  // InfluxDB v2
  // ——————————————————————————————————————————————————
  describe('InfluxDB v2', () => {
    let south: SouthInfluxDBClass;
    const configV2 = buildConfiguration({
      version: '2',
      url: 'http://localhost:8086',
      token: 'my-token',
      organisation: 'my-org',
      bucket: 'my-bucket'
    });

    beforeEach(() => {
      south = createSouth(configV2);
    });

    it('should test connection and return bucket count', async () => {
      influxV2.queryRows.mock.mockImplementation(streamRows({ name: 'my-bucket' }, { name: 'bucket2' }));
      const result = await south.testConnection();
      assert.equal(result.items.find(i => i.key === 'Buckets')?.value, '2');
    });

    it('should fail the connection test when the token cannot read the bucket of the settings', async () => {
      influxV2.queryRows.mock.mockImplementation(streamRows({ name: 'bucket1' }, { name: 'bucket2' }));
      await assert.rejects(
        south.testConnection(),
        new Error('Bucket "my-bucket" not found in organisation "my-org", or the token does not have read access to it')
      );
    });

    it('should apply the request timeout of the item to the v2 query', async () => {
      const item = { ...baseItem, settings: { ...baseItem.settings, requestTimeout: 45_000 } };
      await south.queryData(item, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
      assert.strictEqual(clientOptions[0].timeout, 45_000);
    });

    it('should throw when v2 query fails on connection test', async () => {
      influxV2.queryRows.mock.mockImplementation(failRows('Unauthorized'));
      await assert.rejects(south.testConnection(), /Could not connect to InfluxDB v2/);
    });

    it('should run v2 query and return rows', async () => {
      influxV2.queryRows.mock.mockImplementation(streamRows({ _time: '2020-02-01T00:00:00Z', _value: '42' }));
      const result = await south.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
      assert.equal(result.length, 1);
    });

    it('should throw when v2 data query fails', async () => {
      influxV2.queryRows.mock.mockImplementation(failRows('Query failed'));
      await assert.rejects(south.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2), /Query failed/);
    });

    it('should test connection and run queryData without token', async () => {
      const southNoToken = createSouth({
        ...configV2,
        settings: { ...configV2.settings, connectionSettings: { ...configV2.settings.connectionSettings, token: null } }
      });
      influxV2.queryRows.mock.mockImplementation(streamRows({ name: 'my-bucket' }));
      const connResult = await southNoToken.testConnection();
      assert.equal(connResult.items.find(i => i.key === 'Buckets')?.value, '1');

      const itemNoTracking = { ...baseItem, settings: { ...baseItem.settings, trackingInstant: { trackInstant: false } } };
      influxV2.queryRows.mock.mockImplementation(streamRows({ _time: '2020-02-01T00:00:00Z' }));
      const queryResult = await southNoToken.queryData(itemNoTracking, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
      assert.equal(queryResult.length, 1);
    });

    it('should track max instant from the _time field on v2', async () => {
      mock.method(south, 'queryData', async () => [{ _time: testData.constants.dates.DATE_2, _value: 1 }]);
      const result = await south.historyQuery([baseItem], testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
      assert.equal(result.trackedInstant, testData.constants.dates.DATE_2);
    });

    it('should return a null trackedInstant when the time field is missing on v2', async () => {
      mock.method(south, 'queryData', async () => [{ _value: 1 }]);
      const result = await south.historyQuery([baseItem], testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
      assert.equal(result.trackedInstant, null);
    });

    it('should normalize the RFC 3339 _time of v2 to a UTC instant with milliseconds, rounded up', async () => {
      const cases: Array<[string, string]> = [
        ['2020-02-02T00:00:00Z', '2020-02-02T00:00:00.000Z'],
        ['2020-02-02T00:00:00.5Z', '2020-02-02T00:00:00.500Z'],
        ['2020-02-02T00:00:00.123456789Z', '2020-02-02T00:00:00.124Z'],
        ['2020-02-02T00:00:00.123000000Z', '2020-02-02T00:00:00.123Z'],
        ['2020-02-02T00:00:00.999000001Z', '2020-02-02T00:00:01.000Z'],
        ['2020-02-02T02:00:00.123+02:00', '2020-02-02T00:00:00.123Z']
      ];
      for (const [time, expected] of cases) {
        mock.method(south, 'queryData', async () => [{ _time: time, _value: 1 }]);
        const result = await south.historyQuery([baseItem], testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
        assert.equal(result.trackedInstant, expected, time);
      }
    });

    it('should return a null trackedInstant when the _time of v2 is not a date', async () => {
      mock.method(south, 'queryData', async () => [{ _time: 'not a date', _value: 1 }]);
      const result = await south.historyQuery([baseItem], testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
      assert.equal(result.trackedInstant, null);
    });
  });

  // ——————————————————————————————————————————————————
  // InfluxDB v3
  // ——————————————————————————————————————————————————
  describe('InfluxDB v3', () => {
    let south: SouthInfluxDBClass;
    const configV3 = buildConfiguration({
      version: '3',
      url: 'https://eu-central-1-1.aws.cloud3.influxdata.com',
      token: 'my-token-v3',
      database: 'mydb'
    });

    beforeEach(() => {
      south = createSouth(configV3);
    });

    it('should test connection successfully', async () => {
      influxV3.query.mock.mockImplementation(yieldRows({ name: 'measurement1' }));
      const result = await south.testConnection();
      assert.ok(result.items.some(i => i.key === 'Database'));
      assert.equal(result.items.find(i => i.key === 'Connected')?.value, 'true');
    });

    it('should throw and always close client when v3 connection test fails', async () => {
      influxV3.query.mock.mockImplementation(failYield('Forbidden'));
      await assert.rejects(south.testConnection(), /Could not connect to InfluxDB v3/);
      assert.ok(influxV3.close.mock.callCount() > 0, 'close() should be called even after error');
    });

    it('should run v3 query and return rows', async () => {
      influxV3.query.mock.mockImplementation(yieldRows({ time: '2020-02-01T00:00:00Z', value: 99 }));
      const result = await south.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
      assert.equal(result.length, 1);
    });

    it('should track the max instant from the epoch milliseconds of the v3 time field, rounded up', async () => {
      // Apache Arrow returns the timestamps as epoch milliseconds, with a fraction for the sub-millisecond part
      const cases: Array<[number, string]> = [
        [1580601600123, '2020-02-02T00:00:00.123Z'],
        [1580601600123.4568, '2020-02-02T00:00:00.124Z']
      ];
      for (const [time, expected] of cases) {
        mock.method(south, 'queryData', async () => [{ time, value: 1 }]);
        const result = await south.historyQuery([baseItem], testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
        assert.equal(result.trackedInstant, expected, String(time));
      }
    });

    it('should always close client even when v3 query throws', async () => {
      influxV3.query.mock.mockImplementation(failYield('Query error'));
      await assert.rejects(south.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2));
      assert.ok(influxV3.close.mock.callCount() > 0, 'close() should be called even after query error');
    });

    it('should test connection and run queryData without token', async () => {
      const southNoToken = createSouth({
        ...configV3,
        settings: { ...configV3.settings, connectionSettings: { ...configV3.settings.connectionSettings, token: null } }
      });
      influxV3.query.mock.mockImplementation(yieldRows({ name: 'measurement1' }));
      const connResult = await southNoToken.testConnection();
      assert.equal(connResult.items.find(i => i.key === 'Connected')?.value, 'true');

      influxV3.query.mock.mockImplementation(yieldRows({ time: '2020-02-01T00:00:00Z', value: 42 }));
      const queryResult = await southNoToken.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
      assert.equal(queryResult.length, 1);
    });

    it('should handle empty results for both testConnection and queryData', async () => {
      // empty — for await loop body never entered
      influxV3.query.mock.mockImplementation(yieldRows());
      const connResult = await south.testConnection();
      assert.equal(connResult.items.find(i => i.key === 'Connected')?.value, 'true');

      const queryResult = await south.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
      assert.equal(queryResult.length, 0);
    });
  });

  describe('parallel runs', () => {
    const configV3 = (maxParallelRun: number) =>
      buildConfiguration({ version: '3', url: 'http://localhost:8181', token: 'token', database: 'mydb' }, maxParallelRun);

    it('should run up to maxParallelRun work-units in parallel, within the ceiling of the manifest', () => {
      for (const [maxParallelRun, expected] of [
        [1, 1],
        [4, 4],
        [50, 8],
        [0, 1]
      ]) {
        assert.strictEqual(createSouth(configV3(maxParallelRun))['getMaxParallelRun'](), expected);
      }
    });

    it('should create its own client for each query running at the same time when the connector is not running', async () => {
      const south = createSouth(configV3(2));
      const resolvers: Array<() => void> = [];
      influxV3.query.mock.mockImplementation(async function* () {
        await new Promise<void>(resolve => resolvers.push(resolve));
        yield { time: '2020-02-01T00:00:00Z', value: 1 };
      });

      const runs = Promise.all([
        south.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW),
        south.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW)
      ]);
      await flushPromises();
      assert.strictEqual(influxV3.query.mock.calls.length, 2);
      assert.strictEqual(influxV3.close.mock.calls.length, 0);

      resolvers.forEach(resolve => resolve());
      assert.deepStrictEqual(await runs, [[{ time: '2020-02-01T00:00:00Z', value: 1 }], [{ time: '2020-02-01T00:00:00Z', value: 1 }]]);
      assert.strictEqual(influxV3.close.mock.calls.length, 2);
    });

    it('should share the v3 client between the queries while running, and close it on disconnect', async () => {
      const south = createSouth(configV3(2));
      await south.connect();

      await south.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW);
      await south.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW);
      assert.strictEqual(influxV3.query.mock.calls.length, 2);
      assert.deepStrictEqual(influxV3.query.mock.calls[0].arguments.slice(1), ['mydb', { timeout: baseItem.settings.requestTimeout }]);
      assert.strictEqual(influxV3.close.mock.calls.length, 0);

      await south.disconnect();
      assert.strictEqual(influxV3.close.mock.calls.length, 1);
    });

    it('should not close any client on disconnect when no v3 query ran', async () => {
      const south = createSouth(configV3(2));
      await south.connect();
      await south.disconnect();
      assert.strictEqual(influxV3.close.mock.calls.length, 0);
    });
  });

  // ——————————————————————————————————————————————————
  // Validation of the certificate of an https:// server
  // ——————————————————————————————————————————————————
  describe('certificate of the server', () => {
    const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
    const certificateError = () => Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    // gRPC reports a connection refused for its certificate as an unavailable server
    const unavailableError = () => Object.assign(new Error('No connection established'), { code: 'UNAVAILABLE' });
    const v1 = (protocol: 'http' | 'https', settings: Partial<SouthInfluxDBSettingsConnectionSettings> = {}) =>
      createSouth(buildConfiguration({ version: '1', host: 'influxdb', port: 8086, protocol, database: 'mydb', ...settings }));
    const v2 = (url: string, settings: Partial<SouthInfluxDBSettingsConnectionSettings> = {}) =>
      createSouth(buildConfiguration({ version: '2', url, token: 'token', organisation: 'org', bucket: 'b', ...settings }));
    const v3 = (url: string, settings: Partial<SouthInfluxDBSettingsConnectionSettings> = {}) =>
      createSouth(buildConfiguration({ version: '3', url, token: 'token', database: 'mydb', ...settings }));
    const agentOf = (options: unknown) => (options as { agent?: https.Agent } | undefined)?.agent;

    it('should read the certificate of an https:// server only', () => {
      const probeTarget = (south: SouthInfluxDBClass) => south['tlsServerTrust']['getProbeTarget']();

      assert.strictEqual(probeTarget(v1('http')), null);
      assert.deepStrictEqual(probeTarget(v1('https')), { url: 'https://influxdb:8086', defaultPort: 443, proxy: null, timeoutMs: 5000 });
      assert.deepStrictEqual(probeTarget(v1('https', { host: '::1' }))?.url, 'https://[::1]:8086');
      assert.strictEqual(probeTarget(v2('http://influxdb:8086')), null);
      assert.strictEqual(probeTarget(v2('HTTPS://influxdb:8086'))?.url, 'HTTPS://influxdb:8086');
      assert.strictEqual(probeTarget(v3('https://influxdb:8181'))?.url, 'https://influxdb:8181');
    });

    it('should give the v1 and v2 clients an agent validating the certificate of an https:// server with the trust', async () => {
      const pem = (await createTestCertificate('CA', { ca: true })).certificate;
      certificateService.getTrustedCertificate.mock.mockImplementation(() => ({ ...testData.certificates.list[0], certificate: pem }));
      const trusted = { certificateValidation: 'trusted', trustedCertificateId: 'trustedId' } as const;

      await v1('https', trusted).testConnection();
      await v1('https', trusted).queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
      await v2('https://influxdb:8086', trusted).testConnection();
      await v2('https://influxdb:8086', trusted).queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);

      assert.strictEqual(clientOptions.length, 4);
      for (const agent of [
        ...clientOptions.slice(0, 2).map(o => agentOf(o.options)),
        ...clientOptions.slice(2).map(o => agentOf(o.transportOptions))
      ]) {
        assert.ok(agent instanceof https.Agent);
        assert.deepStrictEqual(agent.options.ca, [pem]);
        assert.strictEqual(typeof agent.options.checkServerIdentity, 'function');
        // a resumed session would not be validated again
        assert.strictEqual(agent.options.maxCachedSessions, 0);
      }
      assert.deepStrictEqual(certificateService.getTrustedCertificate.mock.calls[0].arguments, ['trustedId']);
    });

    it('should give no agent to the v1 and v2 clients of an http:// server', async () => {
      await v1('http').testConnection();
      await v2('http://influxdb:8086').testConnection();

      assert.strictEqual(clientOptions[0].options, undefined);
      assert.strictEqual(clientOptions[1].transportOptions, undefined);
    });

    it('should build the v3 client of an https:// server with gRPC credentials validating with the trust', async () => {
      const createFromSecureContext = mock.method(grpcCredentials, 'createFromSecureContext');
      const createSsl = grpcCredentials.createSsl;

      await v3('https://influxdb:8181').testConnection();

      assert.strictEqual(createFromSecureContext.mock.callCount(), 1);
      assert.strictEqual(v3Credentials[0], createFromSecureContext.mock.calls[0].result);
      const verifyOptions = createFromSecureContext.mock.calls[0].arguments[1] as { checkServerIdentity: unknown };
      assert.strictEqual(typeof verifyOptions.checkServerIdentity, 'function');
      // restored once the client is built
      assert.strictEqual(grpcCredentials.createSsl, createSsl);
    });

    it('should build the v3 client of an http:// server as it is', async () => {
      const createFromSecureContext = mock.method(grpcCredentials, 'createFromSecureContext');

      await v3('http://influxdb:8181').testConnection();

      assert.strictEqual(createFromSecureContext.mock.callCount(), 0);
    });

    it('should restore the gRPC credentials when the v3 client cannot be built', () => {
      const createSsl = grpcCredentials.createSsl;
      const south = v3('https://influxdb:8181');
      clientOptions = null as unknown as Array<Record<string, unknown>>;

      assert.throws(() => south['createV3Client']());
      assert.strictEqual(grpcCredentials.createSsl, createSsl);
    });

    it('should refuse to build a v3 client of an https:// server that did not create its credentials with the trust', () => {
      const createSsl = grpcCredentials.createSsl;
      const south = v3('https://influxdb:8181');
      // another copy of @grpc/grpc-js, or credentials created later: the swapped createSsl is not called
      mock.method(grpcCredentials, 'createFromSecureContext');
      v3CreatesCredentials = false;

      assert.throws(() => south['createV3Client'](), /did not create its TLS credentials as expected/);
      assert.strictEqual(grpcCredentials.createSsl, createSsl);
    });

    it('should probe the certificate of a v3 server reported unavailable at most once a minute', async () => {
      influxV3.query.mock.mockImplementation(async function* () {
        yield* [];
        throw unavailableError();
      });
      const south = v3('https://influxdb:8181');
      const probe = mock.method(south['tlsServerTrust'], 'refuseIfServerNotTrusted', async () => false);
      const query = () => south.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);
      const now = mock.method(Date, 'now', () => 1_000_000);

      await assert.rejects(query(), { code: 'UNAVAILABLE' });
      await assert.rejects(query(), { code: 'UNAVAILABLE' });
      assert.strictEqual(probe.mock.callCount(), 1);

      now.mock.mockImplementation(() => 1_060_000);
      await assert.rejects(query(), { code: 'UNAVAILABLE' });
      assert.strictEqual(probe.mock.callCount(), 2);
    });

    it('should keep the certificate refused by a v1 or v2 request as pending, and tell how to trust it', async () => {
      influxV1.query.mock.mockImplementation(async () => {
        throw certificateError();
      });
      influxV2.queryRows.mock.mockImplementation((_query: string, observer: QueryRowsObserver) => observer.error(certificateError()));
      for (const south of [v1('https'), v2('https://influxdb:8086')]) {
        mock.method(south['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);

        await assert.rejects(
          south.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2),
          /which is not trusted: test the connection to review its identity/
        );
        assert.deepStrictEqual(south.getPendingServerIdentity(), { identity, status: 'unknown' });
        assert.strictEqual(south.getServerIdentityTrustStatus(identity), 'unknown');
      }
    });

    it('should keep the certificate refused at a v2 connection test as pending', async () => {
      influxV2.queryRows.mock.mockImplementation((_query: string, observer: QueryRowsObserver) => observer.error(certificateError()));
      const south = v2('https://influxdb:8086');
      mock.method(south['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);

      await assert.rejects(south.testConnection(), /Could not connect to InfluxDB v2 at https:\/\/influxdb:8086\. The server presents/);
      assert.deepStrictEqual(south.getPendingServerIdentity(), { identity, status: 'unknown' });
    });

    it('should read the certificate of the server when gRPC reports it unavailable, refusing it when it does not validate', async () => {
      influxV3.query.mock.mockImplementation(async function* () {
        yield* [];
        throw unavailableError();
      });
      const south = v3('https://influxdb:8181');
      const probe = mock.method(south['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);

      await assert.rejects(south.testConnection(), /Could not connect to InfluxDB v3 at https:\/\/influxdb:8181\. The server presents/);
      assert.deepStrictEqual(south.getPendingServerIdentity(), { identity, status: 'unknown' });

      assert.strictEqual(probe.mock.callCount(), 1);
    });

    it('should keep the error of a v3 server reported unavailable whose certificate validates', async () => {
      influxV3.query.mock.mockImplementation(async function* () {
        yield* [];
        throw unavailableError();
      });
      const south = v3('https://influxdb:8181');
      mock.method(south['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);
      mock.method(south['tlsServerTrust'], 'status', () => 'trusted');

      await assert.rejects(south.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2), {
        message: 'No connection established',
        code: 'UNAVAILABLE'
      });
      assert.strictEqual(south.getPendingServerIdentity(), null);
    });

    it('should not read the certificate of an http:// server reported unavailable', async () => {
      influxV3.query.mock.mockImplementation(async function* () {
        yield* [];
        throw unavailableError();
      });
      const south = v3('http://influxdb:8181');
      const probe = mock.method(south['tlsServerTrust'], 'refuseIfServerNotTrusted');

      await assert.rejects(south.queryData(baseItem, testData.constants.dates.DATE_1, testData.constants.dates.DATE_2), {
        code: 'UNAVAILABLE'
      });
      assert.strictEqual(probe.mock.callCount(), 0);
    });

    it('should read the certificate of an https:// v1 server the ping reports offline', async () => {
      influxV1.ping.mock.mockImplementation(async () => [{ online: false }]);
      const south = v1('https');
      mock.method(south['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);

      await assert.rejects(south.testConnection(), /The server presents the certificate AB:CD, which is not trusted/);
      assert.deepStrictEqual(south.getPendingServerIdentity(), { identity, status: 'unknown' });
    });

    it('should report an http:// v1 server the ping reports offline as not responding', async () => {
      influxV1.ping.mock.mockImplementation(async () => [{ online: false }]);

      await assert.rejects(v1('http').testConnection(), { message: 'InfluxDB v1 at influxdb:8086 is not responding' });
    });

    it('should read the certificate of the server through its trust', async () => {
      const south = v2('https://influxdb:8086');
      mock.method(south['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);

      assert.deepStrictEqual(await south.retrieveServerIdentity(), identity);
    });
  });
});
