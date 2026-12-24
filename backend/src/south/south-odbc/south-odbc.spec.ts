import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type { OIBusCodeAttribute, OIBusObjectAttribute } from '../../../shared/model/connector/form.model';
import type { SouthItemSettings, SouthODBCItemSettings, SouthODBCSettings } from '../../../shared/model/connector/south-settings.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type * as Utils from '../../service/utils';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { createMock, flushPromises, mockModule, reloadModule } from '../../tests/utils/test-utils';
import manifest from './manifest';
import type SouthODBCClass from './south-odbc';

const nodeRequire = require;

const trackingInstant: SouthODBCItemSettings['trackingInstant'] = {
  trackInstant: true,
  fieldName: 'timestamp',
  dateTimeInput: { type: 'string', timezone: 'Europe/Paris', format: 'yyyy-MM-dd HH:mm:ss.SSS', locale: 'en-US' }
};

const buildItem = (
  id: string,
  query: string,
  itemTrackingInstant: SouthODBCItemSettings['trackingInstant'],
  scanMode = testData.scanMode.list[0]
): SouthConnectorItemEntity<SouthODBCItemSettings> => ({
  id,
  name: id.replace('id', 'item'),
  description: null,
  enabled: true,
  settings: { query, trackingInstant: itemTrackingInstant },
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

const buildConfiguration = (settings: Partial<SouthODBCSettings>): SouthConnectorEntity<SouthODBCSettings, SouthODBCItemSettings> => ({
  id: 'southId',
  name: 'south',
  type: 'odbc',
  description: 'my test connector',
  enabled: true,
  settings: {
    connectionString: 'Driver={SQL Server};SERVER=127.0.0.1;TrustServerCertificate=yes',
    password: 'password',
    connectionTimeout: 1000,
    maxParallelRun: 1,
    ...settings
  },
  groups: [],
  items: [
    buildItem('id1', 'SELECT * FROM logs WHERE timestamp > @StartTime AND timestamp <= @EndTime', trackingInstant),
    buildItem('id2', 'query2', null),
    buildItem('id3', 'query3', trackingInstant, testData.scanMode.list[1])
  ],
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: ''
});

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

describe('SouthODBC', () => {
  let SouthODBC: typeof SouthODBCClass;
  let south: SouthODBCClass;

  let logger: PinoLogger;
  let addContentCallback: Mock<
    (southId: string, data: OIBusContent, queryTime: string, items: Array<SouthConnectorItemEntity<SouthItemSettings>>) => Promise<void>
  >;
  // The odbc driver loaded by loadOdbc(), and the connection its connect() opens
  let odbcConnection: { query: Mock<(sql: string) => unknown>; close: Mock<() => void> };
  let odbc: { connect: Mock<(args: unknown) => unknown> };
  let loadOdbc: Mock<() => unknown>;

  const odbcLoaderExports: Record<string, unknown> = {};
  // What loadOdbc() does when the odbc native module cannot be loaded
  const odbcNotAvailable = () => {
    throw new Error('ODBC library not available: The specified module could not be found.');
  };

  const realUtils: typeof Utils = nodeRequire('../../service/utils');
  const createUtilsMocks = () => ({
    convertDateTimeToInstant: mock.fn((instant: unknown, _options: unknown) => instant),
    formatInstant: mock.fn((instant: unknown, _options: unknown) => `formatted ${instant}`),
    logQuery: mock.fn()
  });
  const utilsExports = { ...realUtils, ...createUtilsMocks() };

  before(() => {
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, './odbc-loader', odbcLoaderExports);
    mockModule(nodeRequire, '../../service/encryption.service', {
      __esModule: true,
      encryptionService: new EncryptionServiceMock()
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

  it('should quote the time variables in the default query, since they are written in the query as text', () => {
    const settings = manifest.items.rootAttribute.attributes.find(attribute => attribute.key === 'settings') as OIBusObjectAttribute;
    const query = settings.attributes.find(attribute => attribute.key === 'query') as OIBusCodeAttribute;
    assert.ok(query.defaultValue!.endsWith("timestamp > '@StartTime' AND timestamp <= '@EndTime'"), query.defaultValue!);
  });

  describe('SouthODBC odbc driver with authentication', () => {
    const configuration = buildConfiguration({});

    beforeEach(() => {
      south = createSouth(configuration);
    });

    it('should analyze the time variables of the item query', () => {
      const usage = { usesStartTime: true, usesEndTime: false, hasInlineOffset: true };
      const getUsage = mock.fn((_query: string) => usage);
      utilsExports.getSqlQueryTimeVariablesUsage = getUsage;

      assert.deepStrictEqual(south['getHistoryQueryTimeVariablesUsage'](configuration.items[0]), usage);
      assert.deepStrictEqual(getUsage.mock.calls[0].arguments, [configuration.items[0].settings.query]);
    });

    it('should not add ; if present', async () => {
      const settingsCopy = JSON.parse(JSON.stringify(south.connectorConfiguration.settings));
      settingsCopy.connectionString += ';';
      const result = south.createConnectionConfig(settingsCopy);
      assert.deepStrictEqual(result, {
        connectionString: 'Driver={SQL Server};SERVER=127.0.0.1;TrustServerCertificate=yes;PWD=password;',
        connectionTimeout: 1000,
        loginTimeout: 1
      });
    });

    it('should send the records of historyQuery and track the max instant', async () => {
      const records = [
        { value: 1, timestamp: '2020-02-01T00:00:00.000Z' },
        { value: 2, timestamp: '2020-03-01T00:00:00.000Z' },
        { value: 3, timestamp: null }
      ];
      const queryDataMock = mock.method(south, 'queryData', async () => records);

      const result = await south.historyQuery([configuration.items[0]], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW);

      assert.deepStrictEqual(queryDataMock.mock.calls[0].arguments, [
        configuration.items[0],
        testData.constants.dates.DATE_1,
        testData.constants.dates.FAKE_NOW
      ]);
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments.slice(0, 4), [
        'southId',
        { type: 'record-list', content: records },
        testData.constants.dates.FAKE_NOW,
        [configuration.items[0]]
      ]);
      assert.deepStrictEqual(utilsExports.convertDateTimeToInstant.mock.calls[0].arguments, [
        '2020-02-01T00:00:00.000Z',
        trackingInstant!.dateTimeInput
      ]);
      assert.deepStrictEqual(result, { trackedInstant: '2020-03-01T00:00:00.000Z', value: records[2] });
    });

    it('should not track an instant without tracking field', async () => {
      mock.method(south, 'queryData', async () => [{ value: 1 }]);

      const result = await south.historyQuery([configuration.items[1]], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW);

      assert.deepStrictEqual(result, { trackedInstant: null, value: { value: 1 } });
      assert.strictEqual(utilsExports.convertDateTimeToInstant.mock.calls.length, 0);
    });

    it('should not send anything when there is no result', async () => {
      mock.method(south, 'queryData', async () => []);

      const result = await south.historyQuery([configuration.items[0]], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW);

      assert.deepStrictEqual(result, { trackedInstant: null, value: null });
      assert.strictEqual(addContentCallback.mock.calls.length, 0);
      assert.ok(
        logger.debug.mock.calls.some(
          (c: { arguments: Array<unknown> }) => typeof c.arguments[1] === 'string' && c.arguments[1].includes('No result found')
        )
      );
    });

    it('should get data from ODBC', async () => {
      const rows = Object.assign([{ value: 1, timestamp: '2020-02-01 00:00:00.000' }], { count: 1, columns: [] });
      odbcConnection.query.mock.mockImplementationOnce(() => rows);
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      const result = await south.queryData(configuration.items[0], startTime, endTime);

      const adaptedQuery = `SELECT * FROM logs WHERE timestamp > formatted ${startTime} AND timestamp <= formatted ${endTime}`;
      assert.deepStrictEqual(utilsExports.formatInstant.mock.calls[0].arguments, [startTime, trackingInstant!.dateTimeInput]);
      assert.deepStrictEqual(utilsExports.logQuery.mock.calls[0].arguments.slice(0, 3), [
        adaptedQuery,
        `formatted ${startTime}`,
        `formatted ${endTime}`
      ]);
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
      assert.deepStrictEqual(odbcConnection.query.mock.calls[0].arguments[0], adaptedQuery);
      assert.strictEqual(odbcConnection.close.mock.calls.length, 1);
      // Only the rows are kept, not the statement metadata the driver adds to the array
      assert.deepStrictEqual(result, [{ value: 1, timestamp: '2020-02-01 00:00:00.000' }]);
    });

    it('should not format the query times without tracking field', async () => {
      await south.queryData(configuration.items[1], '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z');

      assert.strictEqual(utilsExports.formatInstant.mock.calls.length, 0);
      assert.deepStrictEqual(odbcConnection.query.mock.calls[0].arguments[0], 'query2');
    });

    it('should manage query error', async () => {
      odbcConnection.query.mock.mockImplementation(() => {
        throw new Error('query error');
      });

      await assert.rejects(south.queryData(configuration.items[1], '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z'), {
        message: 'query error'
      });
      assert.strictEqual(odbcConnection.close.mock.calls.length, 1);
    });

    it('should manage odbc error', async () => {
      odbcConnection.query.mock.mockImplementation(() => {
        throw {
          message: 'odbc error',
          odbcErrors: [{ message: 'error1' }, { message: 'error2' }]
        };
      });

      await assert.rejects(south.queryData(configuration.items[1], '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z'), {
        message: 'odbc error'
      });

      assert.ok(logger.error.mock.calls.some((c: { arguments: Array<unknown> }) => c.arguments[1] === 'Error from ODBC driver: error1'));
      assert.ok(logger.error.mock.calls.some((c: { arguments: Array<unknown> }) => c.arguments[1] === 'Error from ODBC driver: error2'));
    });

    it('should throw an error if the ODBC library is not loaded', async () => {
      loadOdbc.mock.mockImplementation(odbcNotAvailable);

      await assert.rejects(south.queryData(configuration.items[1], '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z'), {
        message: 'ODBC library not available: The specified module could not be found.'
      });
    });

    it('should test an item', async () => {
      const records = [{ value: 1, timestamp: '2020-02-01 00:00:00.000' }];
      const queryDataMock = mock.method(south, 'queryData', async () => {
        mock.timers.tick(25);
        return records;
      });

      const result = await south.testItem(configuration.items[0], testData.south.itemTestingSettings);

      assert.deepStrictEqual(queryDataMock.mock.calls[0].arguments, [
        configuration.items[0],
        testData.south.itemTestingSettings.history!.startTime,
        testData.south.itemTestingSettings.history!.endTime
      ]);
      assert.deepStrictEqual(result, { result: { type: 'record-list', content: records }, connectionDuration: 0, queryDuration: 25 });
      assert.strictEqual(addContentCallback.mock.calls.length, 0);
    });

    describe('when the driver does not answer', () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      const createConnection = () => ({
        query: mock.fn(async (_sql: string): Promise<Array<Record<string, string>>> => [{ value: '1' }]),
        close: mock.fn(async (): Promise<void> => undefined)
      });

      it('should give the login timeout to the driver in seconds, rounded up', () => {
        const result = south.createConnectionConfig({ ...configuration.settings, connectionTimeout: 1100 });
        assert.strictEqual(result.loginTimeout, 2);
      });

      it('should stop waiting for a connection, and close it if it is opened later', async () => {
        const lateConnection = createConnection();
        const connection = createConnection();
        const late = createDeferred<typeof lateConnection>();
        let connectCount = 0;
        odbc.connect = mock.fn((_args: unknown) => (connectCount++ === 0 ? late.promise : Promise.resolve(connection)));

        const query = assert.rejects(south.queryData(configuration.items[1], startTime, endTime), {
          message: 'No answer from the ODBC driver after 61 s (connection)'
        });
        await flushPromises();
        mock.timers.tick(61_000);
        await query;

        // The first call still uses a thread: no other one is made
        await assert.rejects(south.queryData(configuration.items[1], startTime, endTime), {
          message: 'The ODBC driver has still not answered a previous call that timed out'
        });
        assert.strictEqual(odbc.connect.mock.calls.length, 1);

        late.resolve(lateConnection);
        await flushPromises();
        assert.strictEqual(lateConnection.query.mock.calls.length, 0);
        assert.strictEqual(lateConnection.close.mock.calls.length, 1);

        assert.deepStrictEqual(await south.queryData(configuration.items[1], startTime, endTime), [{ value: '1' }]);
        assert.strictEqual(connection.close.mock.calls.length, 1);
      });

      it('should ignore the late failure of a connection', async () => {
        const late = createDeferred<never>();
        const connection = createConnection();
        let connectCount = 0;
        odbc.connect = mock.fn((_args: unknown) => (connectCount++ === 0 ? late.promise : Promise.resolve(connection)));

        const query = assert.rejects(south.queryData(configuration.items[1], startTime, endTime), /No answer from the ODBC driver/);
        await flushPromises();
        mock.timers.tick(61_000);
        await query;
        late.reject(new Error('late error'));
        await flushPromises();

        assert.deepStrictEqual(await south.queryData(configuration.items[1], startTime, endTime), [{ value: '1' }]);
      });

      it('should stop waiting for a query, and close its connection only once the driver has answered', async () => {
        const connection = createConnection();
        const late = createDeferred<Array<Record<string, string>>>();
        connection.query = mock.fn((_sql: string) => late.promise);
        connection.close = mock.fn(async () => {
          throw new Error('close error');
        });
        odbc.connect = mock.fn(async (_args: unknown) => connection);

        const query = assert.rejects(south.queryData(configuration.items[1], startTime, endTime), {
          message: 'No answer from the ODBC driver after 3600 s (query)'
        });
        await flushPromises();
        mock.timers.tick(3_599_999);
        await flushPromises();
        assert.strictEqual(connection.close.mock.calls.length, 0);
        mock.timers.tick(1);
        await query;
        assert.strictEqual(connection.close.mock.calls.length, 0);

        // Neither the late failure of the query nor the one of the close is thrown
        late.reject(new Error('late error'));
        await flushPromises();
        assert.strictEqual(connection.close.mock.calls.length, 1);
        assert.strictEqual(south['unansweredDriverCalls'], 0);
      });

      it('should keep the rows when the connection cannot be closed in time', async () => {
        const connection = createConnection();
        connection.close = mock.fn(() => new Promise<void>(() => undefined));
        odbc.connect = mock.fn(async (_args: unknown) => connection);

        const query = south.queryData(configuration.items[1], startTime, endTime);
        await flushPromises();
        mock.timers.tick(60_000);

        assert.deepStrictEqual(await query, [{ value: '1' }]);
        assert.strictEqual(logger.warn.mock.calls[0].arguments[1], 'No answer from the ODBC driver after 60 s (end of the connection)');
      });

      it('should report the timeout when testing the connection', async () => {
        odbc.connect = mock.fn((_args: unknown) => new Promise<never>(() => undefined));

        const test = assert.rejects(south.testConnection(), { message: 'No answer from the ODBC driver after 61 s (connection)' });
        await flushPromises();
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
      await south.queryData(configuration.items[1], '2020-01-01T00:00:00.000Z', '2022-01-01T00:00:00.000Z');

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
    });

    it('should manage connection error', async () => {
      odbc.connect.mock.mockImplementation(() => {
        throw new Error('connection error');
      });

      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      await assert.rejects(south.queryData(configuration.items[0], startTime, endTime), new Error('connection error'));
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
      const expectedError = new Error(`${expectedErrorMessage}. ${message}`);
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
        {
          connectionString: 'Driver={SQL Server};SERVER=127.0.0.1;TrustServerCertificate=yes;PWD=password;',
          connectionTimeout: 1000,
          loginTimeout: 1
        }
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

      await assert.rejects(south.testConnection(), new Error(`Driver not found. Check connection string and driver. Driver not found`));
    });

    it('Unable to connect without the errors of the ODBC driver', async () => {
      odbc.connect.mock.mockImplementation(() => {
        throw new Error('Connection reset');
      });

      await assert.rejects(south.testConnection(), new Error('Unable to connect to database. Connection reset'));
    });

    it('Could not load driver (no odbc)', async () => {
      loadOdbc.mock.mockImplementation(odbcNotAvailable);

      await assert.rejects(south.testConnection(), { message: 'ODBC library not available: The specified module could not be found.' });
    });

    it('Unable to connect to database without password', async () => {
      const errorMessage = 'Error connecting to database';
      odbc.connect.mock.mockImplementation(() => {
        throw new NodeOdbcError(errorMessage, [{ code: -1, message: errorMessage, state: '' }]);
      });
      south = createSouth(buildConfiguration({ connectionString: 'myOdbcDriver', password: '' }));

      await assert.rejects(south.testConnection(), new Error(`Unable to connect to database. ${errorMessage}`));
    });
  });

  describe('SouthODBC parallel runs', () => {
    it('should run up to maxParallelRun work-units in parallel, within the ceiling of the manifest', () => {
      for (const [maxParallelRun, expected] of [
        [1, 1],
        [4, 4],
        [50, 8],
        [0, 1]
      ]) {
        const south = createSouth(buildConfiguration({ maxParallelRun }));
        assert.strictEqual(south['getMaxParallelRun'](), expected);
      }
    });

    it('should open its own ODBC connection for each query running at the same time', async () => {
      const south = createSouth(buildConfiguration({ maxParallelRun: 2 }));
      const resolvers: Array<() => void> = [];
      odbcConnection.query.mock.mockImplementation(() => new Promise(resolve => resolvers.push(() => resolve([{ value: 1 }]))));

      const runs = Promise.all([
        south.queryData(south.connectorConfiguration.items[0], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW),
        south.queryData(south.connectorConfiguration.items[1], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW)
      ]);
      await flushPromises();
      assert.strictEqual(odbc.connect.mock.calls.length, 2);
      assert.strictEqual(odbcConnection.close.mock.calls.length, 0);

      resolvers.forEach(resolve => resolve());
      assert.deepStrictEqual(await runs, [[{ value: 1 }], [{ value: 1 }]]);
      assert.strictEqual(odbcConnection.close.mock.calls.length, 2);
    });
  });
});
