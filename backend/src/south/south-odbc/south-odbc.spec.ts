import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type { SouthItemSettings, SouthODBCItemSettings, SouthODBCSettings } from '../../../shared/model/connector/south-settings.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type { ReqResponse } from '../../service/http-request.utils';
import type * as Utils from '../../service/utils';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { createMockResponse } from '../../tests/__mocks__/undici.mock';
import testData from '../../tests/utils/test-data';
import { createMock, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type SouthODBCClass from './south-odbc';

const nodeRequire = createRequire(import.meta.url);

const dateTimeFields: SouthODBCItemSettings['dateTimeFields'] = [
  { fieldName: 'anotherTimestamp', useAsReference: false, type: 'unix-epoch-ms' },
  {
    fieldName: 'timestamp',
    useAsReference: true,
    type: 'string',
    timezone: 'Europe/Paris',
    format: 'yyyy-MM-dd HH:mm:ss.SSS',
    locale: 'en-US'
  }
];

const buildItem = (
  id: string,
  query: string,
  itemDateTimeFields: SouthODBCItemSettings['dateTimeFields'],
  scanMode = testData.scanMode.list[0]
): SouthConnectorItemEntity<SouthODBCItemSettings> => ({
  id,
  name: id.replace('id', 'item'),
  enabled: true,
  settings: {
    query,
    dateTimeFields: itemDateTimeFields,
    serialization: {
      type: 'csv',
      filename: 'sql-@CurrentDate.csv',
      delimiter: 'COMMA',
      compression: true,
      outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
      outputTimezone: 'Europe/Paris'
    }
  },
  scanMode,
  group: null,
  syncWithGroup: false,
  maxReadInterval: 3600,
  readDelay: 0,
  startTimeOffset: 0,
  endTimeOffset: null,
  recoveryStrategy: null,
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

const buildConfiguration = (settings: Partial<SouthODBCSettings>): SouthConnectorEntity<SouthODBCSettings, SouthODBCItemSettings> => ({
  id: 'southId',
  name: 'south',
  type: 'odbc',
  description: 'my test connector',
  enabled: true,
  settings: {
    remoteAgent: false,
    connectionString: 'Driver={SQL Server};SERVER=127.0.0.1;TrustServerCertificate=yes',
    password: 'password',
    connectionTimeout: 1000,
    retryInterval: 1000,
    requestTimeout: 1000,
    ...settings
  },
  groups: [],
  items: [
    buildItem('id1', 'query1', dateTimeFields),
    buildItem('id2', 'query2', null),
    buildItem('id3', 'query3', dateTimeFields, testData.scanMode.list[1])
  ],
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: ''
});

describe('SouthODBC', () => {
  let SouthODBC: typeof SouthODBCClass;
  let south: SouthODBCClass;

  let logger: PinoLogger;
  let addContentCallback: Mock<
    (southId: string, data: OIBusContent, queryTime: string, items: Array<SouthConnectorItemEntity<SouthItemSettings>>) => Promise<void>
  >;
  let HTTPRequest: Mock<(url: URL | string, options?: unknown) => Promise<ReqResponse>>;
  // The odbc driver loaded by loadOdbc(), and the connection its connect() opens
  let odbcConnection: { query: Mock<(sql: string) => unknown>; close: Mock<() => void> };
  let odbc: { connect: Mock<(args: unknown) => unknown> };
  let loadOdbc: Mock<() => unknown>;

  const odbcLoaderExports: Record<string, unknown> = {};
  const httpRequestExports: Record<string, unknown> = { __esModule: true };

  const realUtils: typeof Utils = nodeRequire('../../service/utils');
  const createUtilsMocks = () => ({
    convertDateTimeToInstant: mock.fn((instant: unknown) => instant),
    convertDelimiter: mock.fn((delimiter: unknown) => delimiter),
    extractLastCsvRow: mock.fn((content: unknown) => (Array.isArray(content) && content.length > 0 ? content[content.length - 1] : null)),
    formatInstant: mock.fn((instant: unknown) => instant),
    generateCsvContent: mock.fn(() => ''),
    generateFilenameForSerialization: mock.fn(() => 'filename.csv'),
    logQuery: mock.fn(),
    persistResults: mock.fn(async (..._args: Array<unknown>) => undefined)
  });
  const utilsExports = { ...realUtils, ...createUtilsMocks() };

  before(() => {
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, './odbc-loader', odbcLoaderExports);
    mockModule(nodeRequire, '../../service/http-request.utils', httpRequestExports);
    mockModule(nodeRequire, '../../service/encryption.service', {
      __esModule: true,
      encryptionService: new EncryptionServiceMock('', '')
    });
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    SouthODBC = reloadModule<{ default: typeof SouthODBCClass }>(nodeRequire, './south-odbc').default;
  });

  beforeEach(() => {
    logger = new PinoLogger();
    addContentCallback = mock.fn(async () => undefined);
    HTTPRequest = mock.fn(async () => createMockResponse(200, {}));
    httpRequestExports.HTTPRequest = HTTPRequest;
    odbcConnection = { query: mock.fn(() => []), close: mock.fn() };
    odbc = { connect: mock.fn(() => odbcConnection) };
    loadOdbc = mock.fn(() => odbc);
    odbcLoaderExports.loadOdbc = loadOdbc;
    Object.assign(utilsExports, createUtilsMocks());
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  const createSouth = (configuration: SouthConnectorEntity<SouthODBCSettings, SouthODBCItemSettings>) =>
    new SouthODBC(configuration, addContentCallback, createMock<SouthCacheRepository>(), 'cacheFolder');

  describe('SouthODBC odbc driver with authentication', () => {
    const configuration = buildConfiguration({});

    beforeEach(() => {
      south = createSouth(configuration);
    });

    it('should analyze the time variables of the item query', () => {
      const usage = { usesStartTime: true, usesEndTime: false, hasInlineOffset: true };
      utilsExports.getSqlQueryTimeVariablesUsage = mock.fn((_query: string) => usage);

      assert.deepStrictEqual(south['getHistoryQueryTimeVariablesUsage'](configuration.items[0]), usage);
      assert.deepStrictEqual((utilsExports.getSqlQueryTimeVariablesUsage as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [
        configuration.items[0].settings.query
      ]);
    });

    it('should do nothing on connect and disconnect', async () => {
      await south.connect();
      await south.disconnect();
      assert.strictEqual(HTTPRequest.mock.calls.length, 0);
    });

    it('should not add ; if present', async () => {
      const settingsCopy = JSON.parse(JSON.stringify(south.connectorConfiguration.settings));
      settingsCopy.connectionString += ';';
      const result = await south.createConnectionConfig(settingsCopy);
      assert.deepStrictEqual(result, {
        connectionString: 'Driver={SQL Server};SERVER=127.0.0.1;TrustServerCertificate=yes;PWD=password;',
        connectionTimeout: 1000,
        loginTimeout: 1
      });
    });

    it('should properly run historyQuery', async () => {
      const startTime = testData.constants.dates.DATE_1;
      const mockReturnValue = {
        trackedInstant: '2020-03-01T00:00:00.000Z',
        value: { timestamp: '2020-02-01T00:00:00.000Z', anotherTimestamp: '2023-02-01T00:00:00.000Z', value: 123 }
      };
      const queryOdbcDataMock = mock.method(
        south,
        'queryOdbcData',
        mock.fn(async () => mockReturnValue)
      );

      const result = await south.historyQuery(configuration.items, startTime, testData.constants.dates.FAKE_NOW);
      assert.strictEqual(queryOdbcDataMock.mock.calls.length, 1);
      assert.deepStrictEqual(queryOdbcDataMock.mock.calls[0].arguments, [
        configuration.items[0],
        testData.constants.dates.DATE_1,
        testData.constants.dates.FAKE_NOW
      ]);
      assert.deepStrictEqual(result, mockReturnValue);
    });

    it('should get data from ODBC', async () => {
      odbcConnection.query.mock.mockImplementationOnce(() => [
        { value: 2, timestamp: '2020-03-01T00:00:00.000Z', anotherTimestamp: '2020-03-01T00:00:00.000Z' },
        { value: 1, timestamp: '2020-02-01T00:00:00.000Z', anotherTimestamp: '2020-02-01T00:00:00.000Z' }
      ]);

      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      const result = await south.queryOdbcData(configuration.items[0], startTime, endTime);

      assert.strictEqual(utilsExports.logQuery.mock.calls.length, 1);
      assert.deepStrictEqual(utilsExports.logQuery.mock.calls[0].arguments[0], configuration.items[0].settings.query);

      assert.strictEqual(odbc.connect.mock.calls.length, 1);
      assert.deepStrictEqual(odbc.connect.mock.calls[0].arguments[0], {
        connectionString: `${configuration.settings.connectionString};PWD=password;`,
        connectionTimeout: configuration.settings.connectionTimeout,
        loginTimeout: 1
      });
      assert.ok(
        logger.debug.mock.calls.some((c: { arguments: Array<unknown> }) =>
          (c.arguments[0] as string).includes(`Connecting with connection string ${configuration.settings.connectionString}PWD=<secret>;`)
        )
      );
      assert.strictEqual(odbcConnection.query.mock.calls.length, 1);
      assert.deepStrictEqual(odbcConnection.query.mock.calls[0].arguments[0], configuration.items[0].settings.query);
      assert.strictEqual(odbcConnection.close.mock.calls.length, 1);

      assert.deepStrictEqual(result, {
        trackedInstant: '2020-03-01T00:00:00.000Z',
        value: { value: 1, timestamp: '2020-02-01T00:00:00.000Z', anotherTimestamp: '2020-02-01T00:00:00.000Z' }
      });

      assert.strictEqual(utilsExports.persistResults.mock.calls.length, 1);
      assert.deepStrictEqual(utilsExports.persistResults.mock.calls[0].arguments[0], [
        { value: 2, timestamp: '2020-03-01T00:00:00.000Z', anotherTimestamp: '2020-03-01T00:00:00.000Z' },
        { value: 1, timestamp: '2020-02-01T00:00:00.000Z', anotherTimestamp: '2020-02-01T00:00:00.000Z' }
      ]);
      assert.deepStrictEqual(utilsExports.persistResults.mock.calls[0].arguments[1], configuration.items[0].settings.serialization);
      assert.strictEqual(utilsExports.persistResults.mock.calls[0].arguments[2], configuration.name);
      assert.deepStrictEqual(utilsExports.persistResults.mock.calls[0].arguments[3], configuration.items[0]);
      assert.strictEqual(utilsExports.persistResults.mock.calls[0].arguments[4], testData.constants.dates.FAKE_NOW);
      assert.strictEqual(utilsExports.persistResults.mock.calls[0].arguments[5], path.resolve('cacheFolder', 'tmp'));

      const noResult = await south.queryOdbcData(configuration.items[0], startTime, endTime);
      assert.ok(
        logger.debug.mock.calls.some(
          (c: { arguments: Array<unknown> }) => typeof c.arguments[1] === 'string' && c.arguments[1].includes('No result found')
        )
      );
      assert.deepStrictEqual(noResult, { trackedInstant: null, value: null });
    });

    it('should get data from ODBC without datetime reference', async () => {
      odbcConnection.query.mock.mockImplementation(() => [
        { value: 1, timestamp: '2020-02-01T00:00:00.000Z', anotherTimestamp: '2020-02-01T00:00:00.000Z' },
        { value: 2, timestamp: '2020-03-01T00:00:00.000Z', anotherTimestamp: '2020-03-01T00:00:00.000Z' }
      ]);

      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      const result = await south.queryOdbcData(configuration.items[1], startTime, endTime);

      assert.strictEqual(utilsExports.logQuery.mock.calls.length, 1);
      assert.deepStrictEqual(utilsExports.logQuery.mock.calls[0].arguments[0], configuration.items[1].settings.query);

      assert.deepStrictEqual(result, {
        trackedInstant: null,
        value: {
          anotherTimestamp: '2020-03-01T00:00:00.000Z',
          timestamp: '2020-03-01T00:00:00.000Z',
          value: 2
        }
      });
    });

    it('should manage query error', async () => {
      odbcConnection.query.mock.mockImplementation(() => {
        throw new Error('query error');
      });

      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      await assert.rejects(south.queryOdbcData(configuration.items[0], startTime, endTime), { message: 'query error' });
      assert.strictEqual(odbcConnection.query.mock.calls.length, 1);
      assert.deepStrictEqual(odbcConnection.query.mock.calls[0].arguments[0], configuration.items[0].settings.query);
      assert.strictEqual(odbcConnection.close.mock.calls.length, 1);
    });

    it('should manage odbc error', async () => {
      odbcConnection.query.mock.mockImplementation(() => {
        throw {
          message: 'odbc error',
          odbcErrors: [{ message: 'error1' }, { message: 'error2' }]
        };
      });

      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      await assert.rejects(south.queryOdbcData(configuration.items[0], startTime, endTime), { message: 'odbc error' });

      assert.ok(logger.error.mock.calls.some((c: { arguments: Array<unknown> }) => c.arguments[1] === 'Error from ODBC driver: error1'));
      assert.ok(logger.error.mock.calls.some((c: { arguments: Array<unknown> }) => c.arguments[1] === 'Error from ODBC driver: error2'));
    });

    it('queryOdbcData should throw error if ODBC library not loaded', async () => {
      loadOdbc.mock.mockImplementation(() => null);
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';
      await assert.rejects(south.queryOdbcData(configuration.items[0], startTime, endTime), {
        message: 'ODBC library not available: The specified module could not be found.'
      });
    });

    it('should test item with every row of the query', async () => {
      const rows = [{ timestamp: '2020-02-01T00:00:00.000Z' }, { timestamp: '2020-03-01T00:00:00.000Z' }];
      const queryDataMock = mock.method(
        south,
        'queryData',
        mock.fn(async () => {
          mock.timers.tick(25);
          return rows;
        })
      );

      const result = await south.testItem(configuration.items[1], testData.south.itemTestingSettings);
      assert.strictEqual(queryDataMock.mock.calls.length, 1);
      assert.deepStrictEqual(queryDataMock.mock.calls[0].arguments, [
        configuration.items[1],
        testData.south.itemTestingSettings.history!.startTime,
        testData.south.itemTestingSettings.history!.endTime
      ]);
      assert.strictEqual(utilsExports.convertDateTimeToInstant.mock.calls.length, 0);
      assert.strictEqual(utilsExports.formatInstant.mock.calls.length, 0);
      assert.deepStrictEqual(utilsExports.generateCsvContent.mock.calls[0].arguments, [
        rows,
        configuration.items[1].settings.serialization.delimiter
      ]);
      assert.strictEqual(result.queryDuration, 25);
      assert.strictEqual(result.connectionDuration, 0);
    });

    it('should test item with every row of the query and dateTimeFields', async () => {
      mock.method(
        south,
        'queryData',
        mock.fn(async () => [
          { timestamp: '2020-02-01 00:00:00.000', anotherTimestamp: '1580515200000' },
          { timestamp: '2020-03-01 00:00:00.000', anotherTimestamp: '1583020800000' }
        ])
      );

      await south.testItem(configuration.items[0], testData.south.itemTestingSettings);
      assert.ok(utilsExports.convertDateTimeToInstant.mock.calls.length > 0);
      assert.strictEqual((utilsExports.generateCsvContent.mock.calls[0].arguments as Array<Array<unknown>>)[0].length, 2);
    });

    it('QueryOdbcData in case of item test', async () => {
      odbcConnection.query.mock.mockImplementation(() => [
        { value: 1, timestamp: '2020-02-01T00:00:00.000Z', anotherTimestamp: '2020-02-01T00:00:00.000Z' },
        { value: 2, timestamp: '2020-03-01T00:00:00.000Z', anotherTimestamp: '2020-03-01T00:00:00.000Z' }
      ]);

      await south.testItem(configuration.items[0], testData.south.itemTestingSettings);

      assert.strictEqual(utilsExports.logQuery.mock.calls.length, 1);
      assert.strictEqual(odbc.connect.mock.calls.length, 1);
      assert.deepStrictEqual(odbc.connect.mock.calls[0].arguments[0], {
        connectionString: `${configuration.settings.connectionString};PWD=password;`,
        connectionTimeout: configuration.settings.connectionTimeout,
        loginTimeout: 1
      });
      assert.ok(
        logger.debug.mock.calls.some((c: { arguments: Array<unknown> }) =>
          (c.arguments[0] as string).includes(`Connecting with connection string ${configuration.settings.connectionString}PWD=<secret>;`)
        )
      );
      assert.deepStrictEqual(odbcConnection.query.mock.calls[0].arguments[0], configuration.items[0].settings.query);
      assert.strictEqual(odbcConnection.close.mock.calls.length, 1);
      // Every row is in the test result, and nothing is sent to the engine
      assert.strictEqual((utilsExports.generateCsvContent.mock.calls[0].arguments as Array<Array<unknown>>)[0].length, 2);
      assert.strictEqual(utilsExports.persistResults.mock.calls.length, 0);
    });

    describe('when the driver does not answer', () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';
      const flush = () => new Promise(resolve => setImmediate(resolve));

      const createConnection = () => ({
        query: mock.fn(async (_sql: string): Promise<Array<Record<string, string>>> => [{ value: '1' }]),
        close: mock.fn(async (): Promise<void> => undefined)
      });

      it('should give the login timeout to the driver in seconds, rounded up', async () => {
        const result = await south.createConnectionConfig({ ...configuration.settings, connectionTimeout: 1100 });
        assert.strictEqual(result.loginTimeout, 2);
      });

      it('should stop waiting for a connection, and close it if it is opened later', async () => {
        const lateConnection = createConnection();
        const connection = createConnection();
        const late = Promise.withResolvers<typeof lateConnection>();
        let connectCount = 0;
        const odbc = { connect: mock.fn((_args: unknown) => (connectCount++ === 0 ? late.promise : Promise.resolve(connection))) };
        odbcLoaderExports.loadOdbc = mock.fn((): OdbcMockInstance => odbc);

        const query = assert.rejects(south.queryData(configuration.items[1], startTime, endTime), {
          message: 'No answer from the ODBC driver after 61 s (connection)'
        });
        await flush();
        mock.timers.tick(61_000);
        await query;

        // The first call still uses a thread: no other one is made
        await assert.rejects(south.queryData(configuration.items[1], startTime, endTime), {
          message: 'The ODBC driver has still not answered a previous call that timed out'
        });
        assert.strictEqual(odbc.connect.mock.calls.length, 1);

        late.resolve(lateConnection);
        await flush();
        assert.strictEqual(lateConnection.query.mock.calls.length, 0);
        assert.strictEqual(lateConnection.close.mock.calls.length, 1);

        assert.deepStrictEqual(await south.queryData(configuration.items[1], startTime, endTime), [{ value: '1' }]);
        assert.strictEqual(connection.close.mock.calls.length, 1);
      });

      it('should ignore the late failure of a connection', async () => {
        const late = Promise.withResolvers<never>();
        const connection = createConnection();
        let connectCount = 0;
        const odbc = { connect: mock.fn((_args: unknown) => (connectCount++ === 0 ? late.promise : Promise.resolve(connection))) };
        odbcLoaderExports.loadOdbc = mock.fn((): OdbcMockInstance => odbc);

        const query = assert.rejects(south.queryData(configuration.items[1], startTime, endTime), /No answer from the ODBC driver/);
        await flush();
        mock.timers.tick(61_000);
        await query;
        late.reject(new Error('late error'));
        await flush();

        assert.deepStrictEqual(await south.queryData(configuration.items[1], startTime, endTime), [{ value: '1' }]);
      });

      it('should stop waiting for a query, and close its connection only once the driver has answered', async () => {
        const connection = createConnection();
        const late = Promise.withResolvers<Array<Record<string, string>>>();
        connection.query = mock.fn((_sql: string) => late.promise);
        connection.close = mock.fn(async () => {
          throw new Error('close error');
        });
        const odbc = { connect: mock.fn(async (_args: unknown) => connection) };
        odbcLoaderExports.loadOdbc = mock.fn((): OdbcMockInstance => odbc);

        const query = assert.rejects(south.queryData(configuration.items[1], startTime, endTime), {
          message: 'No answer from the ODBC driver after 3600 s (query)'
        });
        await flush();
        mock.timers.tick(3_599_999);
        await flush();
        assert.strictEqual(connection.close.mock.calls.length, 0);
        mock.timers.tick(1);
        await query;
        assert.strictEqual(connection.close.mock.calls.length, 0);

        // Neither the late failure of the query nor the one of the close is thrown
        late.reject(new Error('late error'));
        await flush();
        assert.strictEqual(connection.close.mock.calls.length, 1);
        assert.strictEqual(south['unansweredDriverCalls'], 0);
      });

      it('should keep the rows when the connection cannot be closed in time', async () => {
        const connection = createConnection();
        connection.close = mock.fn(() => new Promise<void>(() => undefined));
        const odbc = { connect: mock.fn(async (_args: unknown) => connection) };
        odbcLoaderExports.loadOdbc = mock.fn((): OdbcMockInstance => odbc);

        const query = south.queryData(configuration.items[1], startTime, endTime);
        await flush();
        mock.timers.tick(60_000);

        assert.deepStrictEqual(await query, [{ value: '1' }]);
        assert.strictEqual(
          (logger.warn as ReturnType<typeof mock.fn>).mock.calls[0].arguments[1],
          'No answer from the ODBC driver after 60 s (end of the connection)'
        );
      });

      it('should report the timeout when testing the connection', async () => {
        const odbc = { connect: mock.fn((_args: unknown) => new Promise<never>(() => undefined)) };
        odbcLoaderExports.loadOdbc = mock.fn((): OdbcMockInstance => odbc);

        const test = assert.rejects(south.testConnection(), { message: 'No answer from the ODBC driver after 61 s (connection)' });
        await flush();
        mock.timers.tick(61_000);
        await test;
      });
    });
  });

  describe('SouthODBC odbc driver without authentication', () => {
    const configuration = buildConfiguration({ password: null });

    beforeEach(() => {
      south = createSouth(configuration);
    });

    it('should get data from ODBC without auth', async () => {
      odbcConnection.query.mock.mockImplementation(() => [
        { timestamp: '2020-02-01T00:00:00.000Z' },
        { timestamp: '2020-03-01T00:00:00.000Z' }
      ]);

      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      const result = await south.queryOdbcData(configuration.items[0], startTime, endTime);

      assert.strictEqual(odbc.connect.mock.calls.length, 1);
      assert.deepStrictEqual(odbc.connect.mock.calls[0].arguments[0], {
        connectionString: configuration.settings.connectionString,
        connectionTimeout: configuration.settings.connectionTimeout,
        loginTimeout: 1
      });
      assert.ok(
        logger.debug.mock.calls.some((c: { arguments: Array<unknown> }) =>
          (c.arguments[0] as string).includes(`Connecting with connection string ${configuration.settings.connectionString}`)
        )
      );

      assert.deepStrictEqual(result, { trackedInstant: '2020-03-01T00:00:00.000Z', value: { timestamp: '2020-03-01T00:00:00.000Z' } });
      assert.strictEqual(utilsExports.persistResults.mock.calls.length, 1);
      assert.deepStrictEqual(utilsExports.persistResults.mock.calls[0].arguments[0], [
        { timestamp: '2020-02-01T00:00:00.000Z' },
        { timestamp: '2020-03-01T00:00:00.000Z' }
      ]);
      assert.deepStrictEqual(utilsExports.persistResults.mock.calls[0].arguments[1], configuration.items[0].settings.serialization);
      assert.strictEqual(utilsExports.persistResults.mock.calls[0].arguments[2], configuration.name);
      assert.deepStrictEqual(utilsExports.persistResults.mock.calls[0].arguments[3], configuration.items[0]);
      assert.strictEqual(utilsExports.persistResults.mock.calls[0].arguments[4], testData.constants.dates.FAKE_NOW);
      assert.strictEqual(utilsExports.persistResults.mock.calls[0].arguments[5], path.resolve('cacheFolder', 'tmp'));
    });

    it('should manage connection error', async () => {
      odbc.connect.mock.mockImplementation(() => {
        throw new Error('connection error');
      });

      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      await assert.rejects(south.queryOdbcData(configuration.items[0], startTime, endTime), new Error('connection error'));
      assert.strictEqual(odbc.connect.mock.calls.length, 1);
      assert.deepStrictEqual(odbc.connect.mock.calls[0].arguments[0], {
        connectionString: configuration.settings.connectionString,
        connectionTimeout: configuration.settings.connectionTimeout,
        loginTimeout: 1
      });
    });
  });

  describe('SouthODBC odbc driver test connection', () => {
    class NodeOdbcError extends Error {
      public odbcErrors: Array<{ code: number; message: string; state: string }>;
      constructor(message: string, odbcErrors: Array<{ code: number; message: string; state: string }> = []) {
        super();
        this.name = 'ODBCError';
        this.message = message;
        this.odbcErrors = odbcErrors;
      }
    }

    // Error types and the messages thrown by the test function
    const ERROR_TYPE = {
      HOST: 'Please check host and port',
      PORT: 'Please check host and port',
      CREDENTIALS: 'Please check username and password',
      DB_ACCESS: `User does not have access to database`,
      DEFAULT: 'Unable to connect to database'
    } as const;
    const connectionErrorMessage = 'Error creating connection';

    const createOdbcError = (expectedErrorMessage: string, message: string, code: number) => {
      const driverError = new NodeOdbcError(connectionErrorMessage, [{ code, message, state: '' }]);
      const expectedError = new Error(expectedErrorMessage);
      return { driverError, expectedError };
    };

    // Drivers with the errors they are throwing
    const DRIVER_ERRORS: Record<string, Array<{ driverError: NodeOdbcError; expectedError: Error }>> = {
      'SQL Server': [
        createOdbcError(ERROR_TYPE.HOST, 'Host unreachable', 17),
        createOdbcError(ERROR_TYPE.PORT, 'Host:port unreachable', 17),
        createOdbcError(ERROR_TYPE.CREDENTIALS, 'Bad username or password', 18456),
        createOdbcError(ERROR_TYPE.DB_ACCESS, 'Unreachable Database', 4060),
        createOdbcError(ERROR_TYPE.DEFAULT, 'Unexpected error', -1)
      ],
      PostgreSQL: [
        createOdbcError(ERROR_TYPE.HOST, 'Unknown host', 1),
        createOdbcError(ERROR_TYPE.PORT, 'Connection refused', 1),
        createOdbcError(ERROR_TYPE.CREDENTIALS, 'Bad username or password', 1),
        createOdbcError(ERROR_TYPE.DB_ACCESS, 'Unreachable Database', 1),
        createOdbcError(ERROR_TYPE.DEFAULT, 'Unexpected error', -1)
      ],
      Oracle: [createOdbcError(ERROR_TYPE.CREDENTIALS, 'Bad username or password', 1017)],
      MySQL: [
        createOdbcError(ERROR_TYPE.HOST, 'Unknown host', 2005),
        createOdbcError(ERROR_TYPE.PORT, 'Host:port unreachable', 2003),
        createOdbcError(ERROR_TYPE.CREDENTIALS, 'Bad username or password', 1045),
        createOdbcError(ERROR_TYPE.DB_ACCESS, 'Unreachable Database', 1044),
        createOdbcError(ERROR_TYPE.DEFAULT, 'Unexpected error', -1)
      ],
      myOdbcDriver: [
        createOdbcError(ERROR_TYPE.DEFAULT, 'Unknown host', 1),
        createOdbcError(ERROR_TYPE.DEFAULT, 'Host:port unreachable', 2),
        createOdbcError(ERROR_TYPE.DEFAULT, 'Bad username or password', 3),
        createOdbcError(ERROR_TYPE.DEFAULT, 'Unreachable Database', 4),
        createOdbcError(ERROR_TYPE.DEFAULT, 'Unexpected error', -1)
      ]
    };

    // Flattens the errors inside DRIVER_ERRORS, keeping the name of the driver
    const flattenedErrors = Object.entries(DRIVER_ERRORS).flatMap(([driver, errors]) => errors.map(error => ({ driver, error })));

    beforeEach(() => {
      south = createSouth(buildConfiguration({}));
    });

    it('Database is reachable and has tables', async () => {
      const result = await south.testConnection();

      assert.deepStrictEqual(result, { items: [] });
      assert.strictEqual(loadOdbc.mock.calls.length, 1);
      assert.strictEqual(odbc.connect.mock.calls.length, 1);
      // The password is appended to the connection string
      assert.deepStrictEqual(odbc.connect.mock.calls[0].arguments, [
        { connectionString: 'Driver={SQL Server};SERVER=127.0.0.1;TrustServerCertificate=yes;PWD=password;', connectionTimeout: 1000 }
      ]);
      assert.strictEqual(odbcConnection.close.mock.calls.length, 1);
    });

    for (const driverTest of flattenedErrors) {
      it(`Unable to create connection with ${driverTest.driver}, error code ${driverTest.error.driverError.odbcErrors[0].code}`, async () => {
        odbc.connect.mock.mockImplementation(() => {
          throw driverTest.error.driverError;
        });
        south = createSouth(buildConfiguration({ connectionString: `Driver=${driverTest.driver}` }));

        await assert.rejects(south.testConnection(), new Error(driverTest.error.expectedError.message));
      });
    }

    it('Could not load driver', async () => {
      odbc.connect.mock.mockImplementation(() => {
        throw new NodeOdbcError(connectionErrorMessage, [{ code: -1, message: 'Driver not found', state: 'IM002' }]);
      });
      south = createSouth(buildConfiguration({ connectionString: `Driver=Unknown driver` }));

      await assert.rejects(south.testConnection(), new Error(`Driver not found. Check connection string and driver`));
    });

    it('Could not load driver (no odbc)', async () => {
      loadOdbc.mock.mockImplementation(() => null);

      await assert.rejects(south.testConnection(), { message: 'ODBC library not available: The specified module could not be found.' });
    });

    it('Unable to connect to database without password', async () => {
      const errorMessage = 'Error connecting to database';
      odbc.connect.mock.mockImplementation(() => {
        throw new NodeOdbcError(errorMessage, [{ code: -1, message: errorMessage, state: '' }]);
      });
      south = createSouth(buildConfiguration({ connectionString: 'myOdbcDriver', password: '' }));

      await assert.rejects(south.testConnection(), new Error(`Unable to connect to database`));
    });
  });

  describe('SouthODBC odbc remote with authentication', () => {
    const configuration = buildConfiguration({ remoteAgent: true, agentUrl: 'http://localhost:2224' });

    beforeEach(() => {
      south = createSouth(configuration);
    });

    it('should properly connect to remote agent and disconnect', async () => {
      await south.connect();
      assert.strictEqual(HTTPRequest.mock.calls.length, 1);
      assert.ok(
        (HTTPRequest.mock.calls[0].arguments[0] as URL).href === `${configuration.settings.agentUrl}/api/odbc/${configuration.id}/connect`
      );
      assert.deepStrictEqual(HTTPRequest.mock.calls[0].arguments[1], {
        method: 'PUT',
        body: JSON.stringify({
          connectionString: configuration.settings.connectionString,
          connectionTimeout: configuration.settings.connectionTimeout
        }),
        headers: {
          'Content-Type': 'application/json'
        },
        timeout: 31_000
      });

      await south.disconnect();
      assert.strictEqual(HTTPRequest.mock.calls.length, 2);
      assert.ok(
        (HTTPRequest.mock.calls[1].arguments[0] as URL).href ===
          `${configuration.settings.agentUrl}/api/odbc/${configuration.id}/disconnect`
      );
      assert.deepStrictEqual(HTTPRequest.mock.calls[1].arguments[1], {
        method: 'DELETE'
      });
    });

    it('should properly reconnect to when connection fails', async () => {
      HTTPRequest.mock.mockImplementationOnce(async () => {
        throw new Error('connection failed');
      });

      await south.connect();
      assert.strictEqual(HTTPRequest.mock.calls.length, 1);
      assert.ok(
        (HTTPRequest.mock.calls[0].arguments[0] as URL).href === `${configuration.settings.agentUrl}/api/odbc/${configuration.id}/connect`
      );
      assert.deepStrictEqual(HTTPRequest.mock.calls[0].arguments[1], {
        method: 'PUT',
        body: JSON.stringify({
          connectionString: configuration.settings.connectionString,
          connectionTimeout: configuration.settings.connectionTimeout
        }),
        headers: {
          'Content-Type': 'application/json'
        },
        timeout: 31_000
      });

      mock.timers.tick(configuration.settings.retryInterval!);
      // Wait for the promise created by the setTimeout callback to settle
      await new Promise(resolve => setImmediate(resolve));
      assert.strictEqual(HTTPRequest.mock.calls.length, 2);
    });

    describe('when the agent answers with an error to the connection', () => {
      const requests = () =>
        httpRequestExports.HTTPRequest.mock.calls.map(
          call => `${(call.arguments[1] as { method: string }).method} ${(call.arguments[0] as URL).pathname.split('/').at(-1)}`
        );
      const flush = () => new Promise(resolve => setImmediate(resolve));
      const connected = mock.fn();

      beforeEach(() => {
        connected.mock.resetCalls();
        logger.error.mock.resetCalls();
        logger.info.mock.resetCalls();
        south.connectedEvent.on('connected', connected);
      });

      it('should not be connected, and retry', async () => {
        for (const [statusCode, body] of [
          [400, 'bad credentials'],
          [500, 'internal error']
        ] as Array<[number, string]>) {
          httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) => createMockResponse(statusCode, body));
          await south.connect();
          assert.strictEqual(connected.mock.calls.length, 0);
          assert.ok(!logger.info.mock.calls.some(c => String(c.arguments[0]).startsWith('Connected to')));
          assert.ok(
            logger.error.mock.calls.some(c =>
              String(c.arguments[0]).endsWith(
                `Error occurred when sending connect command to remote agent with status ${statusCode}: ${body}`
              )
            )
          );
          await south.disconnect();
        }
      });

      it('should connect once the agent accepts the connection', async () => {
        let statusCode = 400;
        httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) => createMockResponse(statusCode));
        await south.connect();
        mock.timers.tick(configuration.settings.retryInterval);
        await flush();
        assert.strictEqual(connected.mock.calls.length, 0);
        // The agent keeps a connection it could not open, with its connection string: a corrected one would be ignored
        await south.disconnect();
        assert.deepStrictEqual(requests(), ['PUT connect', 'PUT connect', 'DELETE disconnect']);

        httpRequestExports.HTTPRequest.mock.resetCalls();
        await south.connect();
        statusCode = 200;
        mock.timers.tick(configuration.settings.retryInterval);
        await flush();
        assert.strictEqual(connected.mock.calls.length, 1);
        mock.timers.tick(configuration.settings.retryInterval);
        await flush();
        assert.deepStrictEqual(requests(), ['PUT connect', 'PUT connect']);
      });

      it('should release the connection kept by the agent when stopped during a retry', async () => {
        for (const retry of [
          () => new Promise(() => undefined),
          async () => {
            throw new Error('timeout');
          }
        ]) {
          httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) => createMockResponse(400));
          await south.connect();
          httpRequestExports.HTTPRequest.mock.resetCalls();
          httpRequestExports.HTTPRequest.mock.mockImplementationOnce(retry as () => Promise<never>);
          mock.timers.tick(configuration.settings.retryInterval);
          await flush();
          await south.disconnect();
          assert.deepStrictEqual(requests(), ['PUT connect', 'DELETE disconnect']);
        }
      });

      it('should not retry when the connector was stopped in the meantime', async () => {
        let answer!: () => void;
        httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) => {
          if ((_options as { method: string }).method === 'DELETE') return createMockResponse(200);
          await new Promise<void>(resolve => (answer = resolve));
          return createMockResponse(400);
        });
        const connection = south.connect();
        await flush();
        await south.disconnect();
        answer();
        await connection;
        mock.timers.tick(configuration.settings.retryInterval);
        await flush();
        assert.deepStrictEqual(requests(), ['PUT connect', 'DELETE disconnect']);
      });
    });

    it('should properly clear reconnect timeout on disconnect', async () => {
      HTTPRequest.mock.mockImplementationOnce(async () => {
        throw new Error('connection failed');
      }, 0);
      HTTPRequest.mock.mockImplementationOnce(async () => {
        throw new Error('disconnection failed');
      }, 2);

      await south.connect();
      assert.strictEqual(HTTPRequest.mock.calls.length, 1);

      await south.connect();

      await south.disconnect();
      // After disconnect, advancing timer should not trigger another reconnect
      mock.timers.tick(configuration.settings.retryInterval!);
      await new Promise(resolve => setImmediate(resolve));
      assert.strictEqual(HTTPRequest.mock.calls.length, 3);

      assert.ok(
        logger.error.mock.calls.some((c: { arguments: Array<unknown> }) =>
          (c.arguments[0] as string).includes(
            `Error while sending connection HTTP request into agent. Reconnecting in ${configuration.settings.retryInterval} ms.`
          )
        )
      );
      assert.ok(
        logger.error.mock.calls.some((c: { arguments: Array<unknown> }) =>
          (c.arguments[0] as string).includes(`Error while sending disconnection HTTP request into agent:`)
        )
      );
    });

    it('should properly run historyQuery', async () => {
      const startTime = testData.constants.dates.DATE_1;
      const mockReturnValue = {
        trackedInstant: '2020-03-01T00:00:00.000Z',
        value: { timestamp: '2020-02-01T00:00:00.000Z', anotherTimestamp: '2023-02-01T00:00:00.000Z', value: 123 }
      };
      const queryRemoteAgentDataMock = mock.method(
        south,
        'queryRemoteAgentData',
        mock.fn(async () => mockReturnValue)
      );

      const result = await south.historyQuery(configuration.items, startTime, testData.constants.dates.FAKE_NOW);
      assert.strictEqual(queryRemoteAgentDataMock.mock.calls.length, 1);
      assert.deepStrictEqual(queryRemoteAgentDataMock.mock.calls[0].arguments, [
        configuration.items[0],
        testData.constants.dates.DATE_1,
        testData.constants.dates.FAKE_NOW
      ]);
      assert.deepStrictEqual(result, mockReturnValue);
    });

    it('should get data from Remote agent', async () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      HTTPRequest.mock.mockImplementation(async () =>
        createMockResponse(200, { recordCount: 0, content: [], maxInstant: '2020-03-01T00:00:00.000Z' })
      );
      HTTPRequest.mock.mockImplementationOnce(async () =>
        createMockResponse(200, {
          recordCount: 2,
          content: [{ timestamp: '2020-02-01T00:00:00.000Z' }, { timestamp: '2020-03-01T00:00:00.000Z' }],
          maxInstant: '2020-03-01T00:00:00.000Z'
        })
      );

      const result = await south.queryRemoteAgentData(configuration.items[0], startTime, endTime);

      assert.strictEqual(utilsExports.logQuery.mock.calls.length, 1);
      assert.deepStrictEqual(utilsExports.logQuery.mock.calls[0].arguments[0], configuration.items[0].settings.query);

      assert.strictEqual(HTTPRequest.mock.calls.length, 1);
      assert.ok(
        (HTTPRequest.mock.calls[0].arguments[0] as URL).href === `${configuration.settings.agentUrl}/api/odbc/${configuration.id}/read`
      );
      assert.deepStrictEqual(HTTPRequest.mock.calls[0].arguments[1], {
        method: 'PUT',
        body: JSON.stringify({
          connectionString: configuration.settings.connectionString,
          sql: configuration.items[0].settings.query,
          readTimeout: configuration.settings.requestTimeout,
          timeColumn: configuration.items[0].settings.dateTimeFields![1].fieldName,
          datasourceTimestampFormat: configuration.items[0].settings.dateTimeFields![1].format,
          datasourceTimezone: configuration.items[0].settings.dateTimeFields![1].timezone,
          delimiter: configuration.items[0].settings.serialization.delimiter,
          outputTimestampFormat: configuration.items[0].settings.serialization.outputTimestampFormat,
          outputTimezone: configuration.items[0].settings.serialization.outputTimezone
        }),
        headers: {
          'Content-Type': 'application/json'
        },
        headersTimeout: 300_000
      });

      assert.deepStrictEqual(result, {
        trackedInstant: '2020-03-01T00:00:00.000Z',
        value: { timestamp: '2020-03-01T00:00:00.000Z' }
      });
      assert.strictEqual(utilsExports.persistResults.mock.calls.length, 1);
      assert.deepStrictEqual(utilsExports.persistResults.mock.calls[0].arguments[0], [
        { timestamp: '2020-02-01T00:00:00.000Z' },
        { timestamp: '2020-03-01T00:00:00.000Z' }
      ]);
      assert.deepStrictEqual(utilsExports.persistResults.mock.calls[0].arguments[1], {
        type: 'file',
        filename: configuration.items[0].settings.serialization.filename,
        compression: configuration.items[0].settings.serialization.compression
      });
      assert.strictEqual(utilsExports.persistResults.mock.calls[0].arguments[2], configuration.name);
      assert.deepStrictEqual(utilsExports.persistResults.mock.calls[0].arguments[3], configuration.items[0]);
      assert.strictEqual(utilsExports.persistResults.mock.calls[0].arguments[4], testData.constants.dates.FAKE_NOW);
      assert.strictEqual(utilsExports.persistResults.mock.calls[0].arguments[5], path.resolve('cacheFolder', 'tmp'));

      await south.queryRemoteAgentData(configuration.items[0], startTime, endTime);
      assert.ok(
        logger.debug.mock.calls.some(
          (c: { arguments: Array<unknown> }) => typeof c.arguments[1] === 'string' && c.arguments[1].includes('No result found')
        )
      );
    });

    it('should get data from Remote agent without datetime reference', async () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      HTTPRequest.mock.mockImplementation(async () =>
        createMockResponse(200, {
          recordCount: 2,
          content: [{ timestamp: '2020-02-01T00:00:00.000Z' }, { timestamp: '2020-03-01T00:00:00.000Z' }],
          maxInstantRetrieved: startTime
        })
      );

      const result = await south.queryRemoteAgentData(configuration.items[1], startTime, endTime);

      assert.strictEqual(utilsExports.logQuery.mock.calls.length, 1);
      assert.deepStrictEqual(utilsExports.logQuery.mock.calls[0].arguments[0], configuration.items[1].settings.query);

      assert.strictEqual(HTTPRequest.mock.calls.length, 1);
      assert.deepStrictEqual(HTTPRequest.mock.calls[0].arguments[1], {
        method: 'PUT',
        body: JSON.stringify({
          connectionString: configuration.settings.connectionString,
          sql: configuration.items[1].settings.query,
          readTimeout: configuration.settings.requestTimeout,
          delimiter: configuration.items[1].settings.serialization.delimiter,
          outputTimestampFormat: configuration.items[1].settings.serialization.outputTimestampFormat,
          outputTimezone: configuration.items[1].settings.serialization.outputTimezone
        }),
        headers: {
          'Content-Type': 'application/json'
        },
        headersTimeout: 300_000
      });

      assert.deepStrictEqual(result, {
        trackedInstant: null,
        value: { timestamp: '2020-03-01T00:00:00.000Z' }
      });
    });

    it('should manage query error', async () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      HTTPRequest.mock.mockImplementation(async () => createMockResponse(500));
      HTTPRequest.mock.mockImplementationOnce(async () => createMockResponse(400, 'bad request'));

      await assert.rejects(south.queryRemoteAgentData(configuration.items[0], startTime, endTime), {
        message: `Error occurred when querying remote agent with status 400: bad request`
      });

      await assert.rejects(south.queryRemoteAgentData(configuration.items[0], startTime, endTime), {
        message: `Error occurred when querying remote agent with status 500`
      });
    });

    it('should wait for the rows as long as the timeouts given to the agent', async () => {
      const connector = { ...configuration, settings: { ...configuration.settings, connectionTimeout: 10_000, requestTimeout: 600_000 } };
      south = new SouthODBC(connector, addContentCallback, southCacheRepository, 'cacheFolder');
      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) =>
        createMockResponse(200, { recordCount: 0, content: '', maxInstant: '' })
      );

      await south.queryRemoteAgentData(configuration.items[0], '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z');

      const options = httpRequestExports.HTTPRequest.mock.calls[0].arguments[1] as { headersTimeout: number };
      assert.strictEqual(options.headersTimeout, 640_000);
    });

    it('should keep only the beginning of a long error answer of the agent', async () => {
      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) =>
        createMockResponse(400, 'a'.repeat(10_000))
      );

      await assert.rejects(
        south.queryRemoteAgentData(configuration.items[0], '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z'),
        new Error(`Error occurred when querying remote agent with status 400: ${'a'.repeat(4096)}... (truncated)`)
      );
    });

    it('should test item with queryRemoteAgentData', async () => {
      const queryRemoteAgentDataMock = mock.method(south, 'queryRemoteAgentData', async () => {
        mock.timers.tick(25);
        return { trackedInstant: null, value: 'timestamp,value\n2020-02-01,1\n2020-03-01,2' };
      });

      const result = await south.testItem(configuration.items[1], testData.south.itemTestingSettings);

      assert.strictEqual(queryRemoteAgentDataMock.mock.calls.length, 1);
      assert.deepStrictEqual(queryRemoteAgentDataMock.mock.calls[0].arguments, [
        configuration.items[1],
        testData.south.itemTestingSettings.history!.startTime,
        testData.south.itemTestingSettings.history!.endTime,
        true
      ]);
      // The remote agent already returns CSV content: it is not formatted again
      assert.strictEqual(utilsExports.generateCsvContent.mock.calls.length, 0);
      assert.deepStrictEqual(utilsExports.generateFilenameForSerialization.mock.calls[0].arguments, [
        south['tmpFolder'],
        configuration.items[1].settings.serialization.filename,
        configuration.name,
        configuration.items[1].name
      ]);
      assert.deepStrictEqual(result, {
        result: { type: 'any', filePath: 'filename.csv', content: 'timestamp,value\n2020-02-01,1\n2020-03-01,2' },
        connectionDuration: 0,
        queryDuration: 25
      });
    });

    it('QueryRemoteAgentData in case of item test', async () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';
      const content = 'timestamp,value\n2020-02-01,1\n2020-03-01,2';

      HTTPRequest.mock.mockImplementation(async () =>
        createMockResponse(200, { recordCount: 2, content, maxInstant: '2020-03-01T00:00:00.000Z' })
      );

      const result = await south.queryRemoteAgentData(configuration.items[0], startTime, endTime, true);

      assert.strictEqual(HTTPRequest.mock.calls.length, 1);
      assert.strictEqual(
        (HTTPRequest.mock.calls[0].arguments[0] as URL).href,
        `${configuration.settings.agentUrl}/api/odbc/${configuration.id}/read`
      );
      // A test returns the whole content, and neither persists it nor moves the tracked instant
      assert.deepStrictEqual(result, { trackedInstant: null, value: content });
      assert.strictEqual(utilsExports.persistResults.mock.calls.length, 0);
      assert.strictEqual(utilsExports.extractLastCsvRow.mock.calls.length, 0);
      assert.strictEqual(addContentCallback.mock.calls.length, 0);
    });
  });

  describe('SouthODBC odbc remote test connection', () => {
    beforeEach(() => {
      south = createSouth(buildConfiguration({ remoteAgent: true, agentUrl: 'http://localhost:2224' }));
    });

    it('should test connection successfully', async () => {
      await assert.doesNotReject(south.testConnection());
    });

    it('should test connection fail', async () => {
      HTTPRequest.mock.mockImplementation(async () => createMockResponse(500, 'another error'));
      HTTPRequest.mock.mockImplementationOnce(async () => createMockResponse(400, 'bad request'));

      await assert.rejects(
        south.testConnection(),
        new Error(`Error occurred when sending connect command to remote agent with status 400: bad request`)
      );

      await assert.rejects(
        south.testConnection(),
        new Error(`Error occurred when sending connect command to remote agent with status 500`)
      );
    });
  });
});
