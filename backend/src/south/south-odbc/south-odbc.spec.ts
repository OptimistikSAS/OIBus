import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import testData from '../../tests/utils/test-data';
import { mockModule, reloadModule } from '../../tests/utils/test-utils';
import SouthCacheRepositoryMock from '../../tests/__mocks__/repository/cache/south-cache-repository.mock';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { createMockResponse } from '../../tests/__mocks__/undici.mock';
import type { SouthConnectorEntity } from '../../model/south-connector.model';
import type {
  SouthODBCItemSettings,
  SouthODBCItemSettingsDateTimeFields,
  SouthODBCSettings
} from '../../../shared/model/south-settings.model';
import type SouthODBCClass from './south-odbc';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import { readErrorBody } from '../../service/http-request.utils';

// Mock odbc modules returned by loadOdbc
interface OdbcMockInstance {
  connect: (args: unknown) => unknown;
}

const odbcNotAvailable = (): OdbcMockInstance => {
  throw new Error('ODBC library not available: The specified module could not be found.');
};

const nodeRequire = createRequire(import.meta.url);

describe('SouthODBC', () => {
  let SouthODBC: typeof SouthODBCClass;

  const logger = new PinoLogger();
  const addContentCallback = mock.fn(async (_southId: string, _data: unknown, _queryTime: string, _items: unknown) => undefined);
  const southCacheRepository = new SouthCacheRepositoryMock() as unknown as SouthCacheRepository;

  const utilsExports = {
    groupItemsByGroup: mock.fn((_type: unknown, items: Array<unknown>) => [items]),
    convertDateTimeToInstant: mock.fn((instant: unknown) => instant),
    convertDelimiter: mock.fn((d: unknown) => d),
    extractLastCsvRow: mock.fn((content: unknown) => (Array.isArray(content) && content.length > 0 ? content[content.length - 1] : null)),
    formatInstant: mock.fn((instant: unknown) => instant),
    generateCsvContent: mock.fn(() => ''),
    generateFilenameForSerialization: mock.fn(() => 'filename.csv'),
    generateReplacementParameters: mock.fn(() => []),
    logQuery: mock.fn(),
    getSqlQueryTimeVariablesUsage: mock.fn((_query: string) => ({ usesStartTime: true, usesEndTime: true, hasInlineOffset: false })),
    persistResults: mock.fn(
      async (_data: unknown, _serialization: unknown, _name: string, _item: unknown, _instant: unknown, _folder: string) => undefined
    ),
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

  const odbcLoaderExports = {
    loadOdbc: mock.fn(odbcNotAvailable)
  };

  const httpRequestExports = {
    __esModule: true,
    readErrorBody,
    HTTPRequest: mock.fn(async (_url: URL | string, _options?: unknown) => createMockResponse(200, {}))
  };

  before(() => {
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, './odbc-loader', odbcLoaderExports);
    mockModule(nodeRequire, '../../service/http-request.utils', httpRequestExports);
    mockModule(nodeRequire, '../../service/encryption.service', {
      __esModule: true,
      encryptionService: new EncryptionServiceMock('', '')
    });
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => logger) },
      default: class {}
    });

    SouthODBC = reloadModule<{ default: typeof SouthODBCClass }>(nodeRequire, './south-odbc').default;
  });

  beforeEach(() => {
    addContentCallback.mock.resetCalls();

    // Reset utils mocks
    utilsExports.convertDateTimeToInstant = mock.fn((instant: unknown) => instant);
    utilsExports.convertDelimiter = mock.fn((d: unknown) => d);
    utilsExports.extractLastCsvRow = mock.fn((content: unknown) =>
      Array.isArray(content) && content.length > 0 ? content[content.length - 1] : null
    );
    utilsExports.formatInstant = mock.fn((instant: unknown) => instant);
    utilsExports.generateCsvContent = mock.fn(() => '');
    utilsExports.generateFilenameForSerialization = mock.fn(() => 'filename.csv');
    utilsExports.logQuery = mock.fn();
    utilsExports.persistResults = mock.fn(
      async (_data: unknown, _serialization: unknown, _name: string, _item: unknown, _instant: unknown, _folder: string) => undefined
    );

    // Reset other mocks
    odbcLoaderExports.loadOdbc = mock.fn(odbcNotAvailable);
    httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) => createMockResponse(200, {}));

    // Reset logger mocks
    for (const fn of [logger.trace, logger.debug, logger.info, logger.warn, logger.error]) {
      fn.mock.resetCalls();
    }

    mock.method(console, 'info', () => null);
    mock.method(console, 'error', () => null);

    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  // Shared configuration for "with authentication" describe blocks
  const configurationWithAuth: SouthConnectorEntity<SouthODBCSettings, SouthODBCItemSettings> = {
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
      requestTimeout: 1000
    },
    groups: [],
    items: [
      {
        id: 'id1',
        name: 'item1',
        enabled: true,
        settings: {
          query: 'query1',
          dateTimeFields: [
            {
              fieldName: 'anotherTimestamp',
              useAsReference: false,
              type: 'unix-epoch-ms',
              timezone: null,
              format: null,
              locale: null
            } as unknown as SouthODBCItemSettingsDateTimeFields,
            {
              fieldName: 'timestamp',
              useAsReference: true,
              type: 'string',
              timezone: 'Europe/Paris',
              format: 'yyyy-MM-dd HH:mm:ss.SSS',
              locale: 'en-US'
            }
          ],
          serialization: {
            type: 'csv',
            filename: 'sql-@CurrentDate.csv',
            delimiter: 'COMMA',
            compression: true,
            outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
            outputTimezone: 'Europe/Paris'
          }
        },
        scanMode: testData.scanMode.list[0],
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
      },
      {
        id: 'id2',
        name: 'item2',
        enabled: true,
        settings: {
          query: 'query2',
          dateTimeFields: null,
          serialization: {
            type: 'csv',
            filename: 'sql-@CurrentDate.csv',
            delimiter: 'COMMA',
            compression: true,
            outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
            outputTimezone: 'Europe/Paris'
          }
        },
        scanMode: testData.scanMode.list[0],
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
      },
      {
        id: 'id3',
        name: 'item3',
        enabled: true,
        settings: {
          query: 'query3',
          dateTimeFields: [
            {
              fieldName: 'anotherTimestamp',
              useAsReference: false,
              type: 'unix-epoch-ms',
              timezone: null,
              format: null,
              locale: null
            } as unknown as SouthODBCItemSettingsDateTimeFields,
            {
              fieldName: 'timestamp',
              useAsReference: true,
              type: 'string',
              timezone: 'Europe/Paris',
              format: 'yyyy-MM-dd HH:mm:ss.SSS',
              locale: 'en-US'
            }
          ],
          serialization: {
            type: 'csv',
            filename: 'sql-@CurrentDate.csv',
            delimiter: 'COMMA',
            compression: true,
            outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
            outputTimezone: 'Europe/Paris'
          }
        },
        scanMode: testData.scanMode.list[1],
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
      }
    ],
    createdBy: '',
    updatedBy: '',
    createdAt: '',
    updatedAt: ''
  };

  describe('SouthODBC odbc driver with authentication', () => {
    let south: SouthODBCClass;

    const configuration: SouthConnectorEntity<SouthODBCSettings, SouthODBCItemSettings> = JSON.parse(JSON.stringify(configurationWithAuth));

    beforeEach(() => {
      south = new SouthODBC(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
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
      assert.strictEqual(httpRequestExports.HTTPRequest.mock.calls.length, 0);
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
      const odbcConnection = {
        close: mock.fn(),
        query: mock.fn((_sql: string): Array<Record<string, unknown>> => [])
      };
      let queryCallCount = 0;
      odbcConnection.query.mock.mockImplementation((_sql: string) => {
        queryCallCount++;
        if (queryCallCount === 1) {
          return [
            { value: 2, timestamp: '2020-03-01T00:00:00.000Z', anotherTimestamp: '2020-03-01T00:00:00.000Z' },
            { value: 1, timestamp: '2020-02-01T00:00:00.000Z', anotherTimestamp: '2020-02-01T00:00:00.000Z' }
          ];
        }
        return [];
      });

      const odbc = {
        connect: mock.fn((_args: unknown): typeof odbcConnection => odbcConnection)
      };
      odbcLoaderExports.loadOdbc = mock.fn((): OdbcMockInstance => odbc);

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
        (logger.debug as ReturnType<typeof mock.fn>).mock.calls.some((c: { arguments: Array<unknown> }) =>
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

      // Reset for second call
      odbcConnection.close.mock.resetCalls();
      const noResult = await south.queryOdbcData(configuration.items[0], startTime, endTime);
      assert.ok(
        (logger.debug as ReturnType<typeof mock.fn>).mock.calls.some(
          (c: { arguments: Array<unknown> }) => typeof c.arguments[1] === 'string' && c.arguments[1].includes('No result found')
        )
      );
      assert.deepStrictEqual(noResult, { trackedInstant: null, value: null });
    });

    it('should get data from ODBC without datetime reference', async () => {
      const odbcConnection = {
        close: mock.fn(),
        query: mock.fn(() => [
          { value: 1, timestamp: '2020-02-01T00:00:00.000Z', anotherTimestamp: '2020-02-01T00:00:00.000Z' },
          { value: 2, timestamp: '2020-03-01T00:00:00.000Z', anotherTimestamp: '2020-03-01T00:00:00.000Z' }
        ])
      };
      const odbc = { connect: mock.fn(() => odbcConnection) };
      odbcLoaderExports.loadOdbc = mock.fn(() => odbc);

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
      const odbcConnection = {
        close: mock.fn(),
        query: mock.fn((_sql: string): never => {
          throw new Error('query error');
        })
      };
      const odbc = { connect: mock.fn((_args: unknown): typeof odbcConnection => odbcConnection) };
      odbcLoaderExports.loadOdbc = mock.fn((): OdbcMockInstance => odbc);

      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      await assert.rejects(south.queryOdbcData(configuration.items[0], startTime, endTime), { message: 'query error' });
      assert.strictEqual(odbcConnection.query.mock.calls.length, 1);
      assert.deepStrictEqual(odbcConnection.query.mock.calls[0].arguments[0], configuration.items[0].settings.query);
      assert.strictEqual(odbcConnection.close.mock.calls.length, 1);
    });

    it('should manage odbc error', async () => {
      const odbcConnection = {
        close: mock.fn(),
        query: mock.fn((_sql: string): never => {
          throw {
            message: 'odbc error',
            odbcErrors: [{ message: 'error1' }, { message: 'error2' }]
          };
        })
      };
      const odbc = { connect: mock.fn((_args: unknown): typeof odbcConnection => odbcConnection) };
      odbcLoaderExports.loadOdbc = mock.fn((): OdbcMockInstance => odbc);

      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      await assert.rejects(south.queryOdbcData(configuration.items[0], startTime, endTime), { message: 'odbc error' });

      assert.ok(
        (logger.error as ReturnType<typeof mock.fn>).mock.calls.some(
          (c: { arguments: Array<unknown> }) => c.arguments[1] === 'Error from ODBC driver: error1'
        )
      );
      assert.ok(
        (logger.error as ReturnType<typeof mock.fn>).mock.calls.some(
          (c: { arguments: Array<unknown> }) => c.arguments[1] === 'Error from ODBC driver: error2'
        )
      );
    });

    it('queryOdbcData should throw error if ODBC library not loaded', async () => {
      odbcLoaderExports.loadOdbc = mock.fn(odbcNotAvailable);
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

    it('should test item through the odbc connection without sending the results', async () => {
      const odbcConnection = {
        close: mock.fn(),
        query: mock.fn((_sql: string) => [
          { value: 1, timestamp: '2020-02-01T00:00:00.000Z', anotherTimestamp: '2020-02-01T00:00:00.000Z' },
          { value: 2, timestamp: '2020-03-01T00:00:00.000Z', anotherTimestamp: '2020-03-01T00:00:00.000Z' }
        ])
      };
      const odbc = { connect: mock.fn((_args: unknown): typeof odbcConnection => odbcConnection) };
      odbcLoaderExports.loadOdbc = mock.fn((): OdbcMockInstance => odbc);

      await south.testItem(configuration.items[0], testData.south.itemTestingSettings);

      assert.strictEqual(utilsExports.logQuery.mock.calls.length, 1);
      assert.strictEqual(odbc.connect.mock.calls.length, 1);
      assert.deepStrictEqual(odbc.connect.mock.calls[0].arguments[0], {
        connectionString: `${configuration.settings.connectionString};PWD=password;`,
        connectionTimeout: configuration.settings.connectionTimeout,
        loginTimeout: 1
      });
      assert.ok(
        (logger.debug as ReturnType<typeof mock.fn>).mock.calls.some((c: { arguments: Array<unknown> }) =>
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
    let south: SouthODBCClass;

    const configuration: SouthConnectorEntity<SouthODBCSettings, SouthODBCItemSettings> = {
      id: 'southId',
      name: 'south',
      type: 'odbc',
      description: 'my test connector',
      enabled: true,
      settings: {
        remoteAgent: false,
        connectionString: 'Driver={SQL Server};SERVER=127.0.0.1;TrustServerCertificate=yes',
        password: null,
        connectionTimeout: 1000,
        retryInterval: 1000,
        requestTimeout: 1000
      },
      groups: [],
      items: [
        {
          id: 'id1',
          name: 'item1',
          enabled: true,
          settings: {
            query: 'query1',
            dateTimeFields: [
              {
                fieldName: 'anotherTimestamp',
                useAsReference: false,
                type: 'unix-epoch-ms',
                timezone: null,
                format: null,
                locale: null
              } as unknown as SouthODBCItemSettingsDateTimeFields,
              {
                fieldName: 'timestamp',
                useAsReference: true,
                type: 'string',
                timezone: 'Europe/Paris',
                format: 'yyyy-MM-dd HH:mm:ss.SSS',
                locale: 'en-US'
              }
            ],
            serialization: {
              type: 'csv',
              filename: 'sql-@CurrentDate.csv',
              delimiter: 'COMMA',
              compression: true,
              outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
              outputTimezone: 'Europe/Paris'
            }
          },
          scanMode: testData.scanMode.list[0],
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
        },
        {
          id: 'id2',
          name: 'item2',
          enabled: true,
          settings: {
            query: 'query2',
            dateTimeFields: null,
            serialization: {
              type: 'csv',
              filename: 'sql-@CurrentDate.csv',
              delimiter: 'COMMA',
              compression: true,
              outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
              outputTimezone: 'Europe/Paris'
            }
          },
          scanMode: testData.scanMode.list[0],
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
        },
        {
          id: 'id3',
          name: 'item3',
          enabled: true,
          settings: {
            query: 'query3',
            dateTimeFields: [
              {
                fieldName: 'anotherTimestamp',
                useAsReference: false,
                type: 'unix-epoch-ms',
                timezone: null,
                format: null,
                locale: null
              } as unknown as SouthODBCItemSettingsDateTimeFields,
              {
                fieldName: 'timestamp',
                useAsReference: true,
                type: 'string',
                timezone: 'Europe/Paris',
                format: 'yyyy-MM-dd HH:mm:ss.SSS',
                locale: 'en-US'
              }
            ],
            serialization: {
              type: 'csv',
              filename: 'sql-@CurrentDate.csv',
              delimiter: 'COMMA',
              compression: true,
              outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
              outputTimezone: 'Europe/Paris'
            }
          },
          scanMode: testData.scanMode.list[1],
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
        }
      ],
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };

    beforeEach(() => {
      south = new SouthODBC(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
    });

    it('should get data from ODBC without auth', async () => {
      const odbcConnection = {
        close: mock.fn(),
        query: mock.fn((_sql: string) => [{ timestamp: '2020-02-01T00:00:00.000Z' }, { timestamp: '2020-03-01T00:00:00.000Z' }])
      };
      const odbc = { connect: mock.fn((_args: unknown): typeof odbcConnection => odbcConnection) };
      odbcLoaderExports.loadOdbc = mock.fn((): OdbcMockInstance => odbc);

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
        (logger.debug as ReturnType<typeof mock.fn>).mock.calls.some((c: { arguments: Array<unknown> }) =>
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
      const odbc = {
        connect: mock.fn((_args: unknown): never => {
          throw new Error('connection error');
        })
      };
      odbcLoaderExports.loadOdbc = mock.fn((): OdbcMockInstance => odbc);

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
    let south: SouthODBCClass;

    const configuration: SouthConnectorEntity<SouthODBCSettings, SouthODBCItemSettings> = {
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
        requestTimeout: 1000
      },
      groups: [],
      items: [
        {
          id: 'id1',
          name: 'item1',
          enabled: true,
          settings: {
            query: 'query1',
            dateTimeFields: [
              {
                fieldName: 'anotherTimestamp',
                useAsReference: false,
                type: 'unix-epoch-ms',
                timezone: null,
                format: null,
                locale: null
              } as unknown as SouthODBCItemSettingsDateTimeFields,
              {
                fieldName: 'timestamp',
                useAsReference: true,
                type: 'string',
                timezone: 'Europe/Paris',
                format: 'yyyy-MM-dd HH:mm:ss.SSS',
                locale: 'en-US'
              }
            ],
            serialization: {
              type: 'csv',
              filename: 'sql-@CurrentDate.csv',
              delimiter: 'COMMA',
              compression: true,
              outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
              outputTimezone: 'Europe/Paris'
            }
          },
          scanMode: testData.scanMode.list[0],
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
        },
        {
          id: 'id2',
          name: 'item2',
          enabled: true,
          settings: {
            query: 'query2',
            dateTimeFields: null,
            serialization: {
              type: 'csv',
              filename: 'sql-@CurrentDate.csv',
              delimiter: 'COMMA',
              compression: true,
              outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
              outputTimezone: 'Europe/Paris'
            }
          },
          scanMode: testData.scanMode.list[0],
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
        },
        {
          id: 'id3',
          name: 'item3',
          enabled: true,
          settings: {
            query: 'query3',
            dateTimeFields: [
              {
                fieldName: 'anotherTimestamp',
                useAsReference: false,
                type: 'unix-epoch-ms',
                timezone: null,
                format: null,
                locale: null
              } as unknown as SouthODBCItemSettingsDateTimeFields,
              {
                fieldName: 'timestamp',
                useAsReference: true,
                type: 'string',
                timezone: 'Europe/Paris',
                format: 'yyyy-MM-dd HH:mm:ss.SSS',
                locale: 'en-US'
              }
            ],
            serialization: {
              type: 'csv',
              filename: 'sql-@CurrentDate.csv',
              delimiter: 'COMMA',
              compression: true,
              outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
              outputTimezone: 'Europe/Paris'
            }
          },
          scanMode: testData.scanMode.list[1],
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
        }
      ],
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };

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
      south = new SouthODBC(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
    });

    it('Database is reachable and has tables', async () => {
      const tablesResult = [{ TABLE_NAME: 'logs' }];
      const columnsResult = [
        { COLUMN_NAME: 'data', TYPE_NAME: 'INTEGER' },
        { COLUMN_NAME: 'timestamp', TYPE_NAME: 'datetime' }
      ];
      const odbcConnection = {
        close: mock.fn(),
        tables: mock.fn(() => tablesResult),
        columns: mock.fn(() => columnsResult)
      };
      const odbc = { connect: mock.fn(() => odbcConnection) };
      odbcLoaderExports.loadOdbc = mock.fn(() => odbc);

      await assert.doesNotReject(south.testConnection());
      assert.ok(odbcConnection.close.mock.calls.length > 0);
    });

    for (const driverTest of flattenedErrors) {
      it(`Unable to create connection with ${driverTest.driver}, error code ${driverTest.error.driverError.odbcErrors[0].code}`, async () => {
        const odbc = {
          connect: mock.fn(() => {
            throw driverTest.error.driverError;
          })
        };
        odbcLoaderExports.loadOdbc = mock.fn(() => odbc);

        configuration.settings.connectionString = `Driver=${driverTest.driver}`;

        await assert.rejects(south.testConnection(), new Error(driverTest.error.expectedError.message));
      });
    }

    it('Could not load driver', async () => {
      const error = new NodeOdbcError(connectionErrorMessage, [{ code: -1, message: 'Driver not found', state: 'IM002' }]);
      const odbc = {
        connect: mock.fn(() => {
          throw error;
        })
      };
      odbcLoaderExports.loadOdbc = mock.fn(() => odbc);
      configuration.settings.connectionString = `Driver=Unknown driver`;

      await assert.rejects(south.testConnection(), new Error(`Driver not found. Check connection string and driver`));
    });

    it('Could not load driver (no odbc)', async () => {
      odbcLoaderExports.loadOdbc = mock.fn(odbcNotAvailable);

      await assert.rejects(south.testConnection(), { message: 'ODBC library not available: The specified module could not be found.' });
    });

    it('Unable to connect to database without password', async () => {
      const errorMessage = 'Error connecting to database';
      configuration.settings.connectionString = 'myOdbcDriver';
      configuration.settings.password = '';
      const odbc = {
        connect: mock.fn(() => {
          throw new NodeOdbcError(errorMessage, [{ code: -1, message: errorMessage, state: '' }]);
        })
      };
      odbcLoaderExports.loadOdbc = mock.fn(() => odbc);

      await assert.rejects(south.testConnection(), new Error(`Unable to connect to database`));
    });
  });

  describe('SouthODBC odbc remote with authentication', () => {
    let south: SouthODBCClass;

    const configuration: SouthConnectorEntity<SouthODBCSettings, SouthODBCItemSettings> = {
      id: 'southId',
      name: 'south',
      type: 'odbc',
      description: 'my test connector',
      enabled: true,
      settings: {
        remoteAgent: true,
        agentUrl: 'http://localhost:2224',
        connectionString: 'Driver={SQL Server};SERVER=127.0.0.1;TrustServerCertificate=yes',
        password: 'password',
        connectionTimeout: 1000,
        retryInterval: 1000,
        requestTimeout: 1000
      },
      groups: [],
      items: [
        {
          id: 'id1',
          name: 'item1',
          enabled: true,
          settings: {
            query: 'query1',
            dateTimeFields: [
              {
                fieldName: 'anotherTimestamp',
                useAsReference: false,
                type: 'unix-epoch-ms',
                timezone: null,
                format: null,
                locale: null
              } as unknown as SouthODBCItemSettingsDateTimeFields,
              {
                fieldName: 'timestamp',
                useAsReference: true,
                type: 'string',
                timezone: 'Europe/Paris',
                format: 'yyyy-MM-dd HH:mm:ss.SSS',
                locale: 'en-US'
              }
            ],
            serialization: {
              type: 'csv',
              filename: 'sql-@CurrentDate.csv',
              delimiter: 'COMMA',
              compression: true,
              outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
              outputTimezone: 'Europe/Paris'
            }
          },
          scanMode: testData.scanMode.list[0],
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
        },
        {
          id: 'id2',
          name: 'item2',
          enabled: true,
          settings: {
            query: 'query2',
            dateTimeFields: null,
            serialization: {
              type: 'csv',
              filename: 'sql-@CurrentDate.csv',
              delimiter: 'COMMA',
              compression: true,
              outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
              outputTimezone: 'Europe/Paris'
            }
          },
          scanMode: testData.scanMode.list[0],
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
        },
        {
          id: 'id3',
          name: 'item3',
          enabled: true,
          settings: {
            query: 'query3',
            dateTimeFields: [
              {
                fieldName: 'anotherTimestamp',
                useAsReference: false,
                type: 'unix-epoch-ms',
                timezone: null,
                format: null,
                locale: null
              } as unknown as SouthODBCItemSettingsDateTimeFields,
              {
                fieldName: 'timestamp',
                useAsReference: true,
                type: 'string',
                timezone: 'Europe/Paris',
                format: 'yyyy-MM-dd HH:mm:ss.SSS',
                locale: 'en-US'
              }
            ],
            serialization: {
              type: 'csv',
              filename: 'sql-@CurrentDate.csv',
              delimiter: 'COMMA',
              compression: true,
              outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
              outputTimezone: 'Europe/Paris'
            }
          },
          scanMode: testData.scanMode.list[1],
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
        }
      ],
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };

    beforeEach(() => {
      south = new SouthODBC(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
    });

    it('should properly connect to remote agent and disconnect', async () => {
      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) => createMockResponse(200, {}));

      await south.connect();
      assert.strictEqual(httpRequestExports.HTTPRequest.mock.calls.length, 1);
      assert.ok(
        (httpRequestExports.HTTPRequest.mock.calls[0].arguments[0] as URL).href ===
          `${configuration.settings.agentUrl}/api/odbc/${configuration.id}/connect`
      );
      assert.deepStrictEqual(httpRequestExports.HTTPRequest.mock.calls[0].arguments[1], {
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
      assert.strictEqual(httpRequestExports.HTTPRequest.mock.calls.length, 2);
      assert.ok(
        (httpRequestExports.HTTPRequest.mock.calls[1].arguments[0] as URL).href ===
          `${configuration.settings.agentUrl}/api/odbc/${configuration.id}/disconnect`
      );
      assert.deepStrictEqual(httpRequestExports.HTTPRequest.mock.calls[1].arguments[1], {
        method: 'DELETE',
        timeout: 30_000
      });
    });

    it('should properly reconnect to when connection fails', async () => {
      let httpCallCount = 0;
      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) => {
        httpCallCount++;
        if (httpCallCount === 1) throw new Error('connection failed');
        return createMockResponse(200, {});
      });

      await south.connect();
      assert.strictEqual(httpRequestExports.HTTPRequest.mock.calls.length, 1);
      assert.ok(
        (httpRequestExports.HTTPRequest.mock.calls[0].arguments[0] as URL).href ===
          `${configuration.settings.agentUrl}/api/odbc/${configuration.id}/connect`
      );
      assert.deepStrictEqual(httpRequestExports.HTTPRequest.mock.calls[0].arguments[1], {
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

      assert.strictEqual(httpRequestExports.HTTPRequest.mock.calls.length, 1);
      mock.timers.tick(configuration.settings.retryInterval!);
      // Wait for the promise created by the setTimeout callback to settle
      await new Promise(resolve => setImmediate(resolve));
      assert.strictEqual(httpRequestExports.HTTPRequest.mock.calls.length, 2);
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
      let httpCallCount = 0;
      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) => {
        httpCallCount++;
        if (httpCallCount === 1) throw new Error('connection failed');
        if (httpCallCount === 2) return createMockResponse(200, {});
        if (httpCallCount === 3) throw new Error('disconnection failed');
        return createMockResponse(200, {});
      });

      await south.connect();
      assert.strictEqual(httpRequestExports.HTTPRequest.mock.calls.length, 1);

      await south.connect();

      await south.disconnect();
      // After disconnect, advancing timer should not trigger another reconnect
      mock.timers.tick(configuration.settings.retryInterval!);
      await new Promise(resolve => setImmediate(resolve));
      assert.strictEqual(httpRequestExports.HTTPRequest.mock.calls.length, 3);

      assert.ok(
        (logger.error as ReturnType<typeof mock.fn>).mock.calls.some((c: { arguments: Array<unknown> }) =>
          (c.arguments[0] as string).includes(
            `Error while sending connection HTTP request into agent. Reconnecting in ${configuration.settings.retryInterval} ms.`
          )
        )
      );
      assert.ok(
        (logger.error as ReturnType<typeof mock.fn>).mock.calls.some((c: { arguments: Array<unknown> }) =>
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

      let httpCallCount = 0;
      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) => {
        httpCallCount++;
        if (httpCallCount === 1) {
          return createMockResponse(200, {
            recordCount: 2,
            content: [{ timestamp: '2020-02-01T00:00:00.000Z' }, { timestamp: '2020-03-01T00:00:00.000Z' }],
            maxInstant: '2020-03-01T00:00:00.000Z'
          });
        }
        return createMockResponse(200, {
          recordCount: 0,
          content: [],
          maxInstant: '2020-03-01T00:00:00.000Z'
        });
      });

      const result = await south.queryRemoteAgentData(configuration.items[0], startTime, endTime);

      assert.strictEqual(utilsExports.logQuery.mock.calls.length, 1);
      assert.deepStrictEqual(utilsExports.logQuery.mock.calls[0].arguments[0], configuration.items[0].settings.query);

      assert.strictEqual(httpRequestExports.HTTPRequest.mock.calls.length, 1);
      assert.ok(
        (httpRequestExports.HTTPRequest.mock.calls[0].arguments[0] as URL).href ===
          `${configuration.settings.agentUrl}/api/odbc/${configuration.id}/read`
      );
      assert.deepStrictEqual(httpRequestExports.HTTPRequest.mock.calls[0].arguments[1], {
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
        (logger.debug as ReturnType<typeof mock.fn>).mock.calls.some(
          (c: { arguments: Array<unknown> }) => typeof c.arguments[1] === 'string' && c.arguments[1].includes('No result found')
        )
      );
    });

    it('should get data from Remote agent without datetime reference', async () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) =>
        createMockResponse(200, {
          recordCount: 2,
          content: [{ timestamp: '2020-02-01T00:00:00.000Z' }, { timestamp: '2020-03-01T00:00:00.000Z' }],
          maxInstantRetrieved: startTime
        })
      );

      const result = await south.queryRemoteAgentData(configuration.items[1], startTime, endTime);

      assert.strictEqual(utilsExports.logQuery.mock.calls.length, 1);
      assert.deepStrictEqual(utilsExports.logQuery.mock.calls[0].arguments[0], configuration.items[1].settings.query);

      assert.strictEqual(httpRequestExports.HTTPRequest.mock.calls.length, 1);
      assert.deepStrictEqual(httpRequestExports.HTTPRequest.mock.calls[0].arguments[1], {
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

      let httpCallCount = 0;
      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) => {
        httpCallCount++;
        if (httpCallCount === 1) return createMockResponse(400, 'bad request');
        return createMockResponse(500);
      });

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
      const mockReturnValue = [
        [
          {
            timestamp: '2020-02-01T00:00:00.000Z',
            table_count: 2
          },
          { timestamp: '2020-03-01T00:00:00.000Z' }
        ]
      ];
      const queryRemoteAgentDataMock = mock.method(
        south,
        'queryRemoteAgentData',
        mock.fn(async () => {
          mock.timers.tick(25);
          return mockReturnValue;
        })
      );

      const result = await south.testItem(configuration.items[1], testData.south.itemTestingSettings);
      assert.ok(queryRemoteAgentDataMock.mock.calls.length > 0);
      assert.strictEqual(result.queryDuration, 25);
      assert.strictEqual(result.connectionDuration, 0);
    });

    it('QueryRemoteAgentData in case of item test', async () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) =>
        createMockResponse(200, {
          recordCount: 0,
          content: [],
          maxInstantRetrieved: '2020-03-01T00:00:00.000Z'
        })
      );

      await south.queryRemoteAgentData(configuration.items[0], startTime, endTime, true);
      assert.ok(httpRequestExports.HTTPRequest.mock.calls.length > 0);
    });
  });

  describe('SouthODBC odbc remote test connection', () => {
    let south: SouthODBCClass;

    const configuration: SouthConnectorEntity<SouthODBCSettings, SouthODBCItemSettings> = {
      id: 'southId',
      name: 'south',
      type: 'odbc',
      description: 'my test connector',
      enabled: true,
      settings: {
        remoteAgent: true,
        agentUrl: 'http://localhost:2224',
        connectionString: 'Driver={SQL Server};SERVER=127.0.0.1;TrustServerCertificate=yes',
        password: 'password',
        connectionTimeout: 1000,
        retryInterval: 1000,
        requestTimeout: 1000
      },
      groups: [],
      items: [
        {
          id: 'id1',
          name: 'item1',
          enabled: true,
          settings: {
            query: 'query1',
            dateTimeFields: [
              {
                fieldName: 'anotherTimestamp',
                useAsReference: false,
                type: 'unix-epoch-ms',
                timezone: null,
                format: null,
                locale: null
              } as unknown as SouthODBCItemSettingsDateTimeFields,
              {
                fieldName: 'timestamp',
                useAsReference: true,
                type: 'string',
                timezone: 'Europe/Paris',
                format: 'yyyy-MM-dd HH:mm:ss.SSS',
                locale: 'en-US'
              }
            ],
            serialization: {
              type: 'csv',
              filename: 'sql-@CurrentDate.csv',
              delimiter: 'COMMA',
              compression: true,
              outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
              outputTimezone: 'Europe/Paris'
            }
          },
          scanMode: testData.scanMode.list[0],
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
        },
        {
          id: 'id2',
          name: 'item2',
          enabled: true,
          settings: {
            query: 'query2',
            dateTimeFields: null,
            serialization: {
              type: 'csv',
              filename: 'sql-@CurrentDate.csv',
              delimiter: 'COMMA',
              compression: true,
              outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
              outputTimezone: 'Europe/Paris'
            }
          },
          scanMode: testData.scanMode.list[0],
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
        },
        {
          id: 'id3',
          name: 'item3',
          enabled: true,
          settings: {
            query: 'query3',
            dateTimeFields: [
              {
                fieldName: 'anotherTimestamp',
                useAsReference: false,
                type: 'unix-epoch-ms',
                timezone: null,
                format: null,
                locale: null
              } as unknown as SouthODBCItemSettingsDateTimeFields,
              {
                fieldName: 'timestamp',
                useAsReference: true,
                type: 'string',
                timezone: 'Europe/Paris',
                format: 'yyyy-MM-dd HH:mm:ss.SSS',
                locale: 'en-US'
              }
            ],
            serialization: {
              type: 'csv',
              filename: 'sql-@CurrentDate.csv',
              delimiter: 'COMMA',
              compression: true,
              outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
              outputTimezone: 'Europe/Paris'
            }
          },
          scanMode: testData.scanMode.list[1],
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
        }
      ],
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };

    beforeEach(() => {
      south = new SouthODBC(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
    });

    it('should test connection successfully', async () => {
      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) => createMockResponse(200, 'bad request'));
      await assert.doesNotReject(south.testConnection());
    });

    it('should test connection fail', async () => {
      let httpCallCount = 0;
      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL | string, _options?: unknown) => {
        httpCallCount++;
        if (httpCallCount === 1) return createMockResponse(400, 'bad request');
        return createMockResponse(500, 'another error');
      });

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
