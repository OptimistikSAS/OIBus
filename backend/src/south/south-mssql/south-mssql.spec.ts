import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type tls from 'node:tls';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { Connection } from 'mssql';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type {
  SouthItemSettings,
  SouthMSSQLItemSettings,
  SouthMSSQLSettings,
  SouthMSSQLSettingsConnectionSettings
} from '../../../shared/model/connector/south-settings.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import type * as Utils from '../../service/utils';
import { SERVER_REVOKED_ERROR_CODE } from '../../service/utils-server-identity';
import { TLS_NOT_ACCEPTED_ERROR_CODE } from '../../service/utils-tls';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { createTestCertificate } from '../../tests/utils/certificate-utils';
import testData from '../../tests/utils/test-data';
import { createMock, flushPromises, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type * as SouthMSSQLModule from './south-mssql';

type SouthMSSQLClass = SouthMSSQLModule.default;

const nodeRequire = require;

// Error codes handled by the test function
const ERROR_CODES = {
  ETIMEOUT: 'Please check host and port.',
  ESOCKET: 'Please check host and port.',
  ELOGIN: 'Please check username, password and database name.',
  DEFAULT: 'Unable to connect to database.'
} as const;
type ErrorCodes = keyof typeof ERROR_CODES;

class MSSQLError extends Error {
  private code: string;

  constructor(message: string, code: string) {
    super();
    this.code = code;
    this.name = 'MSSQLError';
    this.message = message;
    this.code = code;
  }
}

const trackedItemSettings = (query: string): SouthMSSQLItemSettings => ({
  query,
  requestTimeout: 1000,
  trackingInstant: {
    trackInstant: true,
    fieldName: 'timestamp',
    dateTimeInput: {
      type: 'string',
      timezone: 'Europe/Paris',
      format: 'yyyy-MM-dd HH:mm:ss.SSS',
      locale: 'en-US'
    }
  }
});

const buildItem = (
  id: string,
  settings: SouthMSSQLItemSettings,
  scanMode = testData.scanMode.list[0]
): SouthConnectorItemEntity<SouthMSSQLItemSettings> => ({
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

const buildConfiguration = (
  connectionSettings: Partial<SouthMSSQLSettingsConnectionSettings>,
  items: Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>,
  maxParallelRun = 1
): SouthConnectorEntity<SouthMSSQLSettings, SouthMSSQLItemSettings> => ({
  id: 'southId',
  name: 'south',
  type: 'mssql',
  description: 'my test connector',
  enabled: true,
  settings: {
    connectionSettings: {
      host: 'localhost',
      port: 1433,
      database: 'db',
      username: 'username',
      password: 'password',
      domain: 'domain',
      encryption: false,
      certificateValidation: 'standard',
      trustedCertificateId: null,
      connectionTimeout: 1000,
      idleTimeout: 30000,
      ...connectionSettings
    },
    maxParallelRun
  },
  groups: [],
  items,
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: ''
});

const items = [
  buildItem('id1', trackedItemSettings('SELECT * FROM table WHERE timestamp > @StartTime AND timestamp < @EndTime')),
  buildItem('id2', { query: 'query2', requestTimeout: 2000, trackingInstant: { trackInstant: false } }),
  buildItem('id3', trackedItemSettings('query3'), testData.scanMode.list[1])
];

describe('SouthMSSQL', () => {
  let SouthMSSQL: typeof SouthMSSQLModule.default;
  let checkServerCertificate: typeof SouthMSSQLModule.checkServerCertificate;

  let logger: PinoLogger;
  let addContentCallback: Mock<
    (southId: string, data: OIBusContent, queryTime: string, items: Array<SouthConnectorItemEntity<SouthItemSettings>>) => Promise<void>
  >;
  let query: Mock<(sql?: unknown) => unknown>;
  let request: Mock<(overrides?: { requestTimeout?: number }) => unknown>;
  let input: Mock<(...args: Array<unknown>) => void>;
  let close: Mock<() => void>;
  let connect: Mock<() => unknown>;
  let connectionPool: Mock<(config: unknown) => unknown>;

  const mssqlExports: Record<string, unknown> = { __esModule: true };
  mssqlExports.default = mssqlExports;

  const realUtils: typeof Utils = nodeRequire('../../service/utils');
  const createUtilsMocks = () => ({
    convertDateTimeToInstant: mock.fn((instant: unknown) => instant),
    formatInstant: mock.fn((instant: unknown) => instant),
    logQuery: mock.fn(),
    extractDiscoveryQuery: mock.fn(realUtils.extractDiscoveryQuery)
  });
  const utilsExports = { ...realUtils, ...createUtilsMocks() };

  before(() => {
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, 'mssql', mssqlExports);
    mockModule(nodeRequire, '../../service/encryption.service', {
      __esModule: true,
      encryptionService: new EncryptionServiceMock()
    });
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    ({ default: SouthMSSQL, checkServerCertificate } = reloadModule<typeof SouthMSSQLModule>(nodeRequire, './south-mssql'));
  });

  beforeEach(() => {
    logger = new PinoLogger();
    addContentCallback = mock.fn(async () => undefined);
    query = mock.fn(() => ({
      recordsets: [[{ timestamp: '2020-02-01T00:00:00.000Z' }, { timestamp: '2020-03-01T00:00:00.000Z' }]]
    }));
    input = mock.fn();
    close = mock.fn();
    request = mock.fn(() => ({ input, query }));
    connect = mock.fn(() => Promise.resolve({ request, close }));
    connectionPool = mock.fn(function () {
      return { connect };
    });
    mssqlExports.ConnectionPool = connectionPool;
    Object.assign(utilsExports, createUtilsMocks());
    mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  describe('SouthMSSQL with authentication', () => {
    let south: SouthMSSQLClass;
    const configuration = buildConfiguration({}, items);

    beforeEach(() => {
      south = new SouthMSSQL(
        configuration,
        addContentCallback,
        createMock<SouthCacheRepository>(),
        'cacheFolder',
        createMock<CertificateService>()
      );
    });

    it('should analyze the time variables of the item query', () => {
      const usage = { usesStartTime: true, usesEndTime: false, hasInlineOffset: true };
      const getUsage = mock.fn((_query: string) => usage);
      utilsExports.getSqlQueryTimeVariablesUsage = getUsage;

      assert.deepStrictEqual(south['getHistoryQueryTimeVariablesUsage'](configuration.items[0]), usage);
      assert.deepStrictEqual(getUsage.mock.calls[0].arguments, [configuration.items[0].settings.query]);
    });

    it('should properly run historyQuery', async () => {
      const startTime = testData.constants.dates.DATE_1;
      const queryDataMock = mock.method(
        south,
        'queryData',
        mock.fn(async () => [
          { timestamp: '2020-03-01T00:00:00.000Z', anotherTimestamp: '2023-02-01T00:00:00.000Z', value: 456 },
          { timestamp: '2020-02-01T00:00:00.000Z', anotherTimestamp: '2023-02-01T00:00:00.000Z', value: 123 }
        ])
      );
      utilsExports.formatInstant.mock.mockImplementation(() => '2020-02-01 00:00:00.000');

      const result = await south.historyQuery([configuration.items[0]], startTime, testData.constants.dates.FAKE_NOW);
      assert.strictEqual(addContentCallback.mock.calls.length, 1);
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], {
        type: 'record-list',
        content: [
          { timestamp: '2020-03-01T00:00:00.000Z', anotherTimestamp: '2023-02-01T00:00:00.000Z', value: 456 },
          { timestamp: '2020-02-01T00:00:00.000Z', anotherTimestamp: '2023-02-01T00:00:00.000Z', value: 123 }
        ]
      });
      assert.strictEqual(queryDataMock.mock.calls.length, 1);
      assert.deepStrictEqual(queryDataMock.mock.calls[0].arguments, [
        configuration.items[0],
        testData.constants.dates.DATE_1,
        testData.constants.dates.FAKE_NOW
      ]);
      assert.deepStrictEqual(result, {
        trackedInstant: '2020-03-01T00:00:00.000Z',
        value: { timestamp: '2020-02-01T00:00:00.000Z', anotherTimestamp: '2023-02-01T00:00:00.000Z', value: 123 }
      });
      const foundLog = logger.info.mock.calls.find(
        (c: { arguments: Array<unknown> }) => typeof c.arguments[1] === 'string' && c.arguments[1].includes('Found 2 results')
      );
      assert.ok(foundLog);
      assert.deepStrictEqual(foundLog.arguments[0], { itemId: configuration.items[0].id, itemName: configuration.items[0].name });
    });

    it('should properly run historyQuery without result', async () => {
      const startTime = testData.constants.dates.DATE_1;
      const queryDataMock = mock.method(
        south,
        'queryData',
        mock.fn(async () => [])
      );

      const result = await south.historyQuery([configuration.items[0]], startTime, testData.constants.dates.FAKE_NOW);
      assert.strictEqual(addContentCallback.mock.calls.length, 0);
      assert.strictEqual(queryDataMock.mock.calls.length, 1);
      assert.deepStrictEqual(queryDataMock.mock.calls[0].arguments, [
        configuration.items[0],
        testData.constants.dates.DATE_1,
        testData.constants.dates.FAKE_NOW
      ]);
      assert.deepStrictEqual(result, { trackedInstant: null, value: null });
      const noResultLog = logger.debug.mock.calls.find(
        (c: { arguments: Array<unknown> }) => typeof c.arguments[1] === 'string' && c.arguments[1].includes('No result found')
      );
      assert.ok(noResultLog);
      assert.deepStrictEqual(noResultLog.arguments[0], { itemId: configuration.items[0].id, itemName: configuration.items[0].name });
    });

    it('should get data from MSSQL', async () => {
      const startTime = testData.constants.dates.DATE_1;
      const endTime = '2022-01-01T00:00:00.000Z';

      let formatCallCount = 0;
      utilsExports.formatInstant.mock.mockImplementation(() => {
        formatCallCount++;
        if (formatCallCount === 1) return '2020-01-01 00:00:00.000';
        if (formatCallCount === 2) return '2022-01-01 00:00:00.000';
        return startTime;
      });

      const result = await south.queryData(configuration.items[0], startTime, endTime);

      assert.strictEqual(utilsExports.formatInstant.mock.calls.length, 2);
      assert.strictEqual(utilsExports.logQuery.mock.calls.length, 1);
      assert.deepStrictEqual(utilsExports.logQuery.mock.calls[0].arguments[0], configuration.items[0].settings.query);

      assert.strictEqual(connectionPool.mock.calls.length, 1);
      assert.deepStrictEqual(connectionPool.mock.calls[0].arguments[0], {
        user: configuration.settings.connectionSettings.username,
        password: 'password',
        server: configuration.settings.connectionSettings.host,
        port: configuration.settings.connectionSettings.port,
        database: configuration.settings.connectionSettings.database,
        connectionTimeout: configuration.settings.connectionSettings.connectionTimeout,
        requestTimeout: 15_000,
        // without encryption, no certificate to validate
        options: { encrypt: false, trustServerCertificate: false, cryptoCredentialsDetails: {}, useUTC: true },
        domain: configuration.settings.connectionSettings.domain
      });
      assert.ok(input.mock.calls.some(c => c.arguments[0] === 'StartTime' && c.arguments[1] === '2020-01-01 00:00:00.000'));
      assert.ok(input.mock.calls.some(c => c.arguments[0] === 'EndTime' && c.arguments[1] === '2022-01-01 00:00:00.000'));
      assert.ok(query.mock.calls.some(c => c.arguments[0] === configuration.items[0].settings.query));
      // The timeout of the item overrides the one of the pool
      assert.deepStrictEqual(request.mock.calls[0].arguments, [{ requestTimeout: configuration.items[0].settings.requestTimeout }]);
      assert.strictEqual(close.mock.calls.length, 1);
      assert.deepStrictEqual(result, [{ timestamp: '2020-02-01T00:00:00.000Z' }, { timestamp: '2020-03-01T00:00:00.000Z' }]);
    });

    it('should test item', async () => {
      const formattedInstant = testData.constants.dates.DATE_1;
      const queryDataMock = mock.method(
        south,
        'queryData',
        mock.fn(async () => {
          mock.timers.tick(25);
          return [
            { timestamp: '2020-02-01T00:00:00.000Z', anotherTimestamp: '2023-02-01T00:00:00.000Z', value: 123 },
            { timestamp: '2020-03-01T00:00:00.000Z', anotherTimestamp: '2023-02-01T00:00:00.000Z', value: 456 }
          ];
        })
      );
      utilsExports.formatInstant.mock.mockImplementation(() => formattedInstant);

      const result = await south.testItem(configuration.items[0], testData.south.itemTestingSettings);
      const { startTime, endTime } = testData.south.itemTestingSettings.history!;
      assert.deepStrictEqual(queryDataMock.mock.calls[0].arguments, [configuration.items[0], startTime, endTime]);
      assert.strictEqual(result.queryDuration, 25);
      assert.strictEqual(result.connectionDuration, 0);
    });

    it("should discover a Configuration Workflow's dedicated metadata query, with no @StartTime/@EndTime substitution", async () => {
      query.mock.mockImplementationOnce(() => ({
        recordsets: [[{ column_name: 'temp', description: 'Temperature' }]]
      }));

      const result = await south.discover({ query: 'SELECT column_name, description FROM my_metadata_table' });

      assert.deepStrictEqual(utilsExports.extractDiscoveryQuery.mock.calls[0].arguments[0], {
        query: 'SELECT column_name, description FROM my_metadata_table'
      });
      assert.ok(query.mock.calls.some(c => c.arguments[0] === 'SELECT column_name, description FROM my_metadata_table'));
      // No time-range params - a metadata query is independent of any item's own data query.
      assert.strictEqual(input.mock.calls.length, 0);
      assert.strictEqual(close.mock.calls.length, 1);
      assert.deepStrictEqual(result, [{ column_name: 'temp', description: 'Temperature' }]);
    });

    it('should discover the item of each table checked in the explore modal, quoted and tracked as MSSQL reads them', async () => {
      mock.method(south, 'explore', async (parentId: string | null) =>
        parentId === null
          ? [{ id: 'dbo.production', name: 'dbo.production', metadata: { columns: 3 }, hasChildren: true }]
          : [
              { id: `${parentId}.id`, name: 'id', metadata: { type: 'int' }, hasChildren: false },
              { id: `${parentId}.value`, name: 'value', metadata: { type: 'float' }, hasChildren: false },
              { id: `${parentId}.produced_at`, name: 'produced_at', metadata: { type: 'datetime2' }, hasChildren: false }
            ]
      );

      const records = await south.discover({ nodeIds: ['dbo.production.value'] });

      assert.deepStrictEqual(records, [
        {
          id: 'dbo.production',
          name: 'dbo.production',
          query: 'SELECT [produced_at], [value] FROM [dbo].[production] WHERE [produced_at] > @StartTime AND [produced_at] <= @EndTime',
          plainQuery: 'SELECT [produced_at], [value] FROM [dbo].[production]',
          trackInstant: true,
          timeColumn: 'produced_at',
          dateTimeType: 'date-time-2'
        }
      ]);
    });

    it('should close the connection and rethrow when the discovery query fails', async () => {
      const queryError = new Error('bad query');
      query.mock.mockImplementationOnce(() => {
        throw queryError;
      });

      await assert.rejects(south.discover({ query: 'SELECT 1' }), queryError);
      assert.strictEqual(close.mock.calls.length, 1);
    });

    it('should list every table, schema-qualified, with its column and row counts when exploring the root', async () => {
      query.mock.mockImplementationOnce(() => ({
        recordsets: [
          [
            { tableSchema: 'dbo', tableName: 'Reactor', columnCount: 3, rowCount: 120 },
            { tableSchema: 'dbo', tableName: 'Empty', columnCount: 2, rowCount: 0 }
          ]
        ]
      }));

      const result = await south.explore(null);

      assert.ok(String(query.mock.calls[0].arguments[0]).includes('sys.tables'));
      // No bind params at the root level - only expanding a table needs @tableSchema/@tableName.
      assert.strictEqual(input.mock.calls.length, 0);
      assert.strictEqual(close.mock.calls.length, 1);
      assert.deepStrictEqual(result, [
        {
          id: 'dbo.Reactor',
          name: 'dbo.Reactor',
          metadata: { columns: 3, rows: 120, select: 'SELECT * FROM [dbo].[Reactor]' },
          hasChildren: true
        },
        { id: 'dbo.Empty', name: 'dbo.Empty', metadata: { columns: 2, rows: 0, select: 'SELECT * FROM [dbo].[Empty]' }, hasChildren: true }
      ]);
    });

    it('should close the connection and rethrow when exploring the root fails', async () => {
      const queryError = new Error('bad query');
      query.mock.mockImplementationOnce(() => {
        throw queryError;
      });

      await assert.rejects(south.explore(null), queryError);
      assert.strictEqual(close.mock.calls.length, 1);
    });

    it("should list a table's columns, with type/nullability/primary-key/default, when expanding it", async () => {
      query.mock.mockImplementationOnce(() => ({
        recordsets: [
          [
            { name: 'id', type: 'int', nullable: 'NO', columnDefault: null, isPrimaryKey: 1 },
            { name: 'value', type: 'float', nullable: 'YES', columnDefault: '0', isPrimaryKey: 0 }
          ]
        ]
      }));

      const result = await south.explore('dbo.Reactor');

      assert.ok(input.mock.calls.some(c => c.arguments[0] === 'tableSchema' && c.arguments[1] === 'dbo'));
      assert.ok(input.mock.calls.some(c => c.arguments[0] === 'tableName' && c.arguments[1] === 'Reactor'));
      assert.strictEqual(close.mock.calls.length, 1);
      assert.deepStrictEqual(result, [
        { id: 'dbo.Reactor.id', name: 'id', metadata: { type: 'int', nullable: 'no', primaryKey: 'yes' }, hasChildren: false },
        { id: 'dbo.Reactor.value', name: 'value', metadata: { type: 'float', nullable: 'yes', default: '0' }, hasChildren: false }
      ]);
    });

    it("should close the connection and rethrow when exploring a table's columns fails", async () => {
      const queryError = new Error('bad query');
      query.mock.mockImplementationOnce(() => {
        throw queryError;
      });

      await assert.rejects(south.explore('dbo.Reactor'), queryError);
      assert.strictEqual(close.mock.calls.length, 1);
    });

    it('should test item without datetimeFields', async () => {
      const formattedInstant = testData.constants.dates.DATE_1;
      const queryDataMock = mock.method(
        south,
        'queryData',
        mock.fn(async () => {
          mock.timers.tick(25);
          return [
            { timestamp: '2020-02-01T00:00:00.000Z', anotherTimestamp: '2023-02-01T00:00:00.000Z', value: 123 },
            { timestamp: '2020-03-01T00:00:00.000Z', anotherTimestamp: '2023-02-01T00:00:00.000Z', value: 456 }
          ];
        })
      );
      utilsExports.formatInstant.mock.mockImplementation(() => formattedInstant);

      const result = await south.testItem(configuration.items[1], testData.south.itemTestingSettings);
      const { startTime, endTime } = testData.south.itemTestingSettings.history!;
      assert.deepStrictEqual(queryDataMock.mock.calls[0].arguments, [configuration.items[1], startTime, endTime]);
      assert.strictEqual(result.queryDuration, 25);
      assert.strictEqual(result.connectionDuration, 0);
    });
  });

  describe('SouthMSSQL without authentication', () => {
    let south: SouthMSSQLClass;
    const configuration = buildConfiguration({ username: null, password: null, domain: null }, items);

    beforeEach(() => {
      south = new SouthMSSQL(
        configuration,
        addContentCallback,
        createMock<SouthCacheRepository>(),
        'cacheFolder',
        createMock<CertificateService>()
      );
    });

    it('should manage query error', async () => {
      const startTime = testData.constants.dates.DATE_1;
      const endTime = '2022-01-01T00:00:00.000Z';

      query.mock.mockImplementationOnce(() => {
        throw new Error('query error');
      });

      await assert.rejects(south.queryData(configuration.items[1], startTime, endTime), new Error('query error'));
      assert.deepStrictEqual(connectionPool.mock.calls[0].arguments[0], {
        user: undefined,
        password: undefined,
        server: configuration.settings.connectionSettings.host,
        port: configuration.settings.connectionSettings.port,
        database: configuration.settings.connectionSettings.database,
        connectionTimeout: configuration.settings.connectionSettings.connectionTimeout,
        requestTimeout: 15_000,
        options: { encrypt: false, trustServerCertificate: false, cryptoCredentialsDetails: {}, useUTC: true }
      });
      assert.ok(query.mock.calls.some(c => c.arguments[0] === configuration.items[1].settings.query));
      assert.strictEqual(input.mock.calls.length, 0);
      assert.strictEqual(close.mock.calls.length, 1);
    });
  });

  describe('SouthMSSQL test connection', () => {
    let south: SouthMSSQLClass;
    const configuration = buildConfiguration({}, []);

    beforeEach(() => {
      south = new SouthMSSQL(
        configuration,
        addContentCallback,
        createMock<SouthCacheRepository>(),
        'cacheFolder',
        createMock<CertificateService>()
      );
    });

    it('Database is reachable and has tables', async () => {
      let queryCallCount = 0;
      query.mock.mockImplementation(() => {
        queryCallCount++;
        if (queryCallCount === 1) return { recordsets: [[{ table_count: 21 }]] };
        return { recordsets: [[{ version: 'Microsoft SQL Server 2019\n(RTM)' }]] };
      });

      const testResult = await south.testConnection();
      assert.deepStrictEqual(testResult, {
        items: [
          { key: 'Version', value: 'Microsoft SQL Server 2019' },
          { key: 'Tables', value: '21' }
        ]
      });
      assert.ok(close.mock.calls.length > 0);
    });

    it('Database is reachable but version is unavailable', async () => {
      let queryCallCount = 0;
      query.mock.mockImplementation(() => {
        queryCallCount++;
        if (queryCallCount === 1) return { recordsets: [[{ table_count: 5 }]] };
        return { recordsets: [[{}]] };
      });

      const testResult = await south.testConnection();
      assert.deepStrictEqual(testResult, { items: [{ key: 'Tables', value: '5' }] });
      assert.ok(close.mock.calls.length > 0);
    });

    it('Unable to create connection pool', async () => {
      const errorMessage = 'Error creating connection pool';
      for (const code of Object.keys(ERROR_CODES) as Array<ErrorCodes>) {
        connectionPool.mock.mockImplementation(function () {
          throw new MSSQLError(errorMessage, code);
        });
        await assert.rejects(south.testConnection(), new Error(`${ERROR_CODES[code]} ${errorMessage}`));
      }
    });

    it('System table unreachable', async () => {
      const errorMessage = 'INFORMATION_SCHEMA.TABLES does not exist';
      query.mock.mockImplementation(() => {
        throw new Error(errorMessage);
      });
      await assert.rejects(
        south.testConnection(),
        new Error(`Unable to read tables in database "${configuration.settings.connectionSettings.database}". ${errorMessage}`)
      );
      assert.ok(close.mock.calls.length > 0);
    });

    it('Database has no tables', async () => {
      query.mock.mockImplementation(() => ({ recordsets: [[{ table_count: 0 }]] }));
      await assert.rejects(
        south.testConnection(),
        new Error(`Database "${configuration.settings.connectionSettings.database}" has no tables`)
      );
      assert.ok(close.mock.calls.length > 0);
    });

    it('Database does not return count of tables', async () => {
      query.mock.mockImplementation(() => ({ recordsets: [[]] }));
      await assert.rejects(
        south.testConnection(),
        new Error(`Database "${configuration.settings.connectionSettings.database}" has no tables`)
      );
      assert.ok(close.mock.calls.length > 0);
    });

    it('Unable to connect to database without password', async () => {
      const errorMessage = 'Error connecting to database';
      for (const code of Object.keys(ERROR_CODES) as Array<ErrorCodes>) {
        connect.mock.mockImplementationOnce(() => {
          throw new MSSQLError(errorMessage, code);
        });
        await assert.rejects(south.testConnection(), new Error(`${ERROR_CODES[code]} ${errorMessage}`));
      }
    });
  });

  describe('SouthMSSQL parallel runs', () => {
    it('should run up to maxParallelRun work-units in parallel, within the ceiling of the manifest', () => {
      for (const [maxParallelRun, expected] of [
        [1, 1],
        [4, 4],
        [50, 8],
        [0, 1]
      ]) {
        const south = new SouthMSSQL(
          buildConfiguration({}, items, maxParallelRun),
          addContentCallback,
          createMock<SouthCacheRepository>(),
          'cacheFolder',
          createMock<CertificateService>()
        );
        assert.strictEqual(south['getMaxParallelRun'](), expected);
      }
    });

    it('should open its own connection pool for each query running at the same time when the connector is not running', async () => {
      const south = new SouthMSSQL(
        buildConfiguration({}, items, 2),
        addContentCallback,
        createMock<SouthCacheRepository>(),
        'cacheFolder',
        createMock<CertificateService>()
      );
      const resolvers: Array<() => void> = [];
      query.mock.mockImplementation(() => new Promise(resolve => resolvers.push(() => resolve({ recordsets: [[{ value: 1 }]] }))));

      const runs = Promise.all([
        south.queryData(items[0], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW),
        south.queryData(items[1], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW)
      ]);
      await flushPromises();
      assert.strictEqual(connectionPool.mock.calls.length, 2);
      assert.strictEqual(close.mock.calls.length, 0);

      resolvers.forEach(resolve => resolve());
      assert.deepStrictEqual(await runs, [[{ value: 1 }], [{ value: 1 }]]);
      assert.strictEqual(close.mock.calls.length, 2);
    });
    it('should share one connection pool between the queries while running, and close it on disconnect', async () => {
      const on = mock.fn((_event: string, _listener: (error: Error) => void) => undefined);
      connectionPool.mock.mockImplementation(function () {
        return { connect, on };
      });
      const south = new SouthMSSQL(
        buildConfiguration({}, items, 2),
        addContentCallback,
        createMock<SouthCacheRepository>(),
        'cacheFolder',
        createMock<CertificateService>()
      );
      await south.connect();

      await south.queryData(items[0], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW);
      await south.queryData(items[1], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW);
      assert.strictEqual(connectionPool.mock.calls.length, 1);
      assert.deepStrictEqual((connectionPool.mock.calls[0].arguments[0] as { pool: unknown }).pool, {
        min: 0,
        max: 2,
        idleTimeoutMillis: 30000
      });
      assert.strictEqual(connect.mock.calls.length, 1);
      assert.strictEqual(close.mock.calls.length, 0);

      // A connection error raised outside a query is logged rather than crashing the process
      on.mock.calls[0].arguments[1](new Error('connection lost'));
      assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'MSSQL connection pool error: connection lost'));

      await south.disconnect();
      assert.strictEqual(close.mock.calls.length, 1);
    });

    it('should connect the pool again on the next query after a failed connection', async () => {
      connectionPool.mock.mockImplementation(function () {
        return { connect, on: mock.fn() };
      });
      connect.mock.mockImplementationOnce(() => Promise.reject(new Error('unreachable')));
      const south = new SouthMSSQL(
        buildConfiguration({}, items, 2),
        addContentCallback,
        createMock<SouthCacheRepository>(),
        'cacheFolder',
        createMock<CertificateService>()
      );
      await south.connect();

      await assert.rejects(south.queryData(items[0], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW), {
        message: 'unreachable'
      });
      await south.queryData(items[0], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW);
      assert.strictEqual(connectionPool.mock.calls.length, 2);
    });

    it('should disconnect while the pool fails to connect', async () => {
      connectionPool.mock.mockImplementation(function () {
        return { connect, on: mock.fn() };
      });
      connect.mock.mockImplementationOnce(() => Promise.reject(new Error('unreachable')));
      const south = new SouthMSSQL(
        buildConfiguration({}, items, 2),
        addContentCallback,
        createMock<SouthCacheRepository>(),
        'cacheFolder',
        createMock<CertificateService>()
      );
      await south.connect();

      const query = south.queryData(items[0], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW);
      await south.disconnect();
      await assert.rejects(query, { message: 'unreachable' });
      assert.strictEqual(close.mock.calls.length, 0);
    });
  });

  describe('certificate of the server', () => {
    const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
    // as mssql wraps the error of tedious, which wraps the error of Node.js
    const certificateError = () =>
      Object.assign(new MSSQLError('Failed to connect to localhost:1433 - self-signed certificate', 'ESOCKET'), {
        originalError: new Error('Failed to connect', {
          cause: Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
        })
      });
    let certificateService: Mocked<CertificateService>;
    const build = (connectionSettings: Partial<SouthMSSQLSettingsConnectionSettings>) =>
      new SouthMSSQL(
        buildConfiguration(connectionSettings, items),
        addContentCallback,
        createMock<SouthCacheRepository>(),
        'cacheFolder',
        certificateService
      );
    /** The `secure` listener the connections get before they connect (see `checkServerCertificate`) */
    const secureListenerOf = (south: SouthMSSQLClass): ((socket: tls.TLSSocket) => void) => {
      const connection = createMock<Connection>();
      south.createConnectionOptions().beforeConnect!(connection);
      const [event, listener] = connection.on.mock.calls[0].arguments;
      assert.strictEqual(event, 'secure');
      return listener as (socket: tls.TLSSocket) => void;
    };
    /** A TLS socket once its handshake is done, the server presenting a certificate for this host name */
    const tlsSocket = (authorizationError: string | null, fingerprint256 = 'AB:CD', hostname = 'other') => ({
      authorized: !authorizationError,
      authorizationError,
      getPeerCertificate: mock.fn(() => ({ fingerprint256, subject: { CN: hostname }, subjectaltname: `DNS:${hostname}` })),
      destroy: mock.fn((_error?: Error) => undefined)
    });
    const destroyError = (socket: ReturnType<typeof tlsSocket>) => socket.destroy.mock.calls[0].arguments[0] as NodeJS.ErrnoException;

    beforeEach(() => {
      certificateService = createMock<CertificateService>({ getRevocationList: () => ({ findRevoked: () => null }) });
    });

    it('should connect without encryption, reading no certificate', async () => {
      const south = build({ encryption: false });

      const options = south.createConnectionOptions();
      assert.deepStrictEqual(options.options, {
        encrypt: false,
        trustServerCertificate: false,
        cryptoCredentialsDetails: {},
        useUTC: true
      });
      assert.strictEqual(options.beforeConnect, undefined);
      assert.strictEqual(await south.retrieveServerIdentity(), null);
    });

    it('should accept any certificate without validation, reading none', async () => {
      const south = build({ encryption: true, certificateValidation: 'none' });

      const options = south.createConnectionOptions();
      assert.deepStrictEqual(options.options, { encrypt: true, trustServerCertificate: true, cryptoCredentialsDetails: {}, useUTC: true });
      assert.strictEqual(options.beforeConnect, undefined);
      assert.strictEqual(await south.retrieveServerIdentity(), null);
    });

    it('should validate the certificate of the server with the standard validation, once the TLS handshake is done', async () => {
      const south = build({ encryption: true, certificateValidation: 'standard' });

      const options = south.createConnectionOptions();
      // checked by the secure listener instead of tedious
      assert.deepStrictEqual(options.options, { encrypt: true, trustServerCertificate: true, cryptoCredentialsDetails: {}, useUTC: true });
      const listener = secureListenerOf(south);

      const valid = tlsSocket(null, 'AB:CD', 'localhost');
      listener(valid as unknown as tls.TLSSocket);
      await flushPromises();
      assert.strictEqual(valid.destroy.mock.calls.length, 0);

      const otherHost = tlsSocket(null);
      listener(otherHost as unknown as tls.TLSSocket);
      await flushPromises();
      assert.strictEqual(destroyError(otherHost).code, 'ERR_TLS_CERT_ALTNAME_INVALID');

      const selfSigned = tlsSocket('DEPTH_ZERO_SELF_SIGNED_CERT');
      listener(selfSigned as unknown as tls.TLSSocket);
      // destroyed once tedious is done with the event
      assert.strictEqual(selfSigned.destroy.mock.calls.length, 0);
      await flushPromises();
      assert.strictEqual(destroyError(selfSigned).code, 'DEPTH_ZERO_SELF_SIGNED_CERT');
      assert.strictEqual(destroyError(selfSigned).message, 'The certificate of the server does not validate: DEPTH_ZERO_SELF_SIGNED_CERT');
    });

    it('should validate the certificate of the server against a trusted certification authority of the store', async () => {
      const pem = (await createTestCertificate('CA', { ca: true })).certificate;
      certificateService.getTrustedCertificate.mock.mockImplementation(() => ({ ...testData.certificates.list[0], certificate: pem }));
      const south = build({ encryption: true, certificateValidation: 'trusted', trustedCertificateId: 'trustedId' });

      assert.deepStrictEqual(south.createConnectionOptions().options!.cryptoCredentialsDetails, { ca: [pem] });
      assert.deepStrictEqual(certificateService.getTrustedCertificate.mock.calls[0].arguments, ['trustedId']);
    });

    it('should trust the certificate of the server itself whatever its host name', async () => {
      const certificate = await createTestCertificate('server', { dnsNames: ['server.local'] });
      const fingerprint = new crypto.X509Certificate(certificate.certificate).fingerprint256;
      certificateService.getTrustedCertificate.mock.mockImplementation(() => ({
        ...testData.certificates.list[0],
        certificate: certificate.certificate
      }));
      const south = build({ encryption: true, certificateValidation: 'trusted', trustedCertificateId: 'trustedId' });

      assert.deepStrictEqual(south.createConnectionOptions().options!.cryptoCredentialsDetails, {
        ca: [certificate.certificate],
        allowPartialTrustChain: true
      });
      const listener = secureListenerOf(south);
      // validated against the trusted certificate, but for another host name
      const trusted = tlsSocket('ERR_TLS_CERT_ALTNAME_INVALID', fingerprint);
      listener(trusted as unknown as tls.TLSSocket);
      await flushPromises();
      assert.strictEqual(trusted.destroy.mock.calls.length, 0);

      const another = tlsSocket('ERR_TLS_CERT_ALTNAME_INVALID', 'EF:01');
      listener(another as unknown as tls.TLSSocket);
      await flushPromises();
      assert.strictEqual(destroyError(another).code, 'ERR_OIBUS_CERTIFICATE_NOT_TRUSTED');
    });

    it('should refuse every certificate while no trusted certificate is selected', () => {
      const south = build({ encryption: true, certificateValidation: 'trusted', trustedCertificateId: null });

      assert.deepStrictEqual(south.createConnectionOptions().options!.cryptoCredentialsDetails, { ca: [] });
    });

    it('should check the host name with the server name of a named instance', async () => {
      const listener = secureListenerOf(build({ encryption: true, host: 'server\\INSTANCE' }));
      const named = tlsSocket(null, 'AB:CD', 'server');
      listener(named as unknown as tls.TLSSocket);
      await flushPromises();
      assert.strictEqual(named.destroy.mock.calls.length, 0);
    });

    it('should check the certificate with the default host name check without checkServerIdentity', async () => {
      const socket = tlsSocket(null);
      checkServerCertificate(socket as unknown as tls.TLSSocket, 'localhost', {});
      await flushPromises();
      assert.strictEqual(destroyError(socket).code, 'ERR_TLS_CERT_ALTNAME_INVALID');
    });

    it('should keep the certificate refused at a test as pending, and tell how to trust it', async () => {
      connect.mock.mockImplementation(async () => {
        throw certificateError();
      });
      const south = build({ encryption: true });
      mock.method(south['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);

      await assert.rejects(south.testConnection(), /which is not trusted: test the connection to review its identity/);
      assert.deepStrictEqual(south.getPendingServerIdentity(), { identity, status: 'unknown' });
      assert.strictEqual(south.getServerIdentityTrustStatus(identity), 'unknown');
    });

    it('should keep the certificate refused by a query as pending', async () => {
      connect.mock.mockImplementation(async () => {
        throw certificateError();
      });
      const south = build({ encryption: true });
      mock.method(south['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);

      await assert.rejects(
        south.queryData(items[0], '2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z'),
        /which is not trusted: test the connection/
      );
      assert.deepStrictEqual(south.getPendingServerIdentity(), { identity, status: 'unknown' });
    });

    it('should keep the certificate refused by the pool of the running connector as pending', async () => {
      connectionPool.mock.mockImplementation(function () {
        return { connect, on: mock.fn() };
      });
      connect.mock.mockImplementation(async () => {
        throw certificateError();
      });
      const south = build({ encryption: true });
      mock.method(south['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);
      await south.connect();

      await assert.rejects(
        south.queryData(items[0], '2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z'),
        /which is not trusted: test the connection/
      );
      assert.deepStrictEqual(south.getPendingServerIdentity(), { identity, status: 'unknown' });
      await south.disconnect();
    });

    it('should keep the certificate refused by a later connection of the pool as pending, read once for the waiting queries', async () => {
      connectionPool.mock.mockImplementation(function () {
        return { connect, on: mock.fn() };
      });
      query.mock.mockImplementation(() => {
        throw certificateError();
      });
      const south = build({ encryption: true });
      const retrieve = mock.method(south['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);
      await south.connect();

      await assert.rejects(
        south.queryData(items[0], '2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z'),
        /which is not trusted: test the connection/
      );
      assert.deepStrictEqual(south.getPendingServerIdentity(), { identity, status: 'unknown' });
      await south.disconnect();

      // the pool failing to connect: its error is read once for the queries waiting for it
      connect.mock.mockImplementation(async () => {
        throw certificateError();
      });
      retrieve.mock.resetCalls();
      await south.connect();
      const results = await Promise.allSettled([
        south.queryData(items[0], '2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z'),
        south.queryData(items[0], '2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z')
      ]);
      assert.deepStrictEqual(
        results.map(result => result.status),
        ['rejected', 'rejected']
      );
      assert.strictEqual(retrieve.mock.calls.length, 1);
      await south.disconnect();
    });

    it('should check the certificate of the server SQL Server routed the connection to', async () => {
      const south = build({ encryption: true, certificateValidation: 'standard' });
      const connection = Object.assign(createMock<Connection>(), { routingData: { server: 'worker.database.windows.net', port: 11000 } });
      south.createConnectionOptions().beforeConnect!(connection);
      const listener = connection.on.mock.calls[0].arguments[1] as (socket: tls.TLSSocket) => void;

      const worker = tlsSocket(null, 'AB:CD', 'worker.database.windows.net');
      listener(worker as unknown as tls.TLSSocket);
      const gateway = tlsSocket(null, 'AB:CD', 'localhost');
      listener(gateway as unknown as tls.TLSSocket);
      await flushPromises();
      assert.strictEqual(worker.destroy.mock.calls.length, 0);
      assert.strictEqual(destroyError(gateway).code, 'ERR_TLS_CERT_ALTNAME_INVALID');
    });

    it('should close a connection whose TLS connection tedious did not report, its certificate not checked', () => {
      const south = build({ encryption: true });
      const listenersOf = () => {
        const connection = createMock<Connection>();
        south.createConnectionOptions().beforeConnect!(connection);
        const [event, connected] = connection.once.mock.calls[0].arguments;
        assert.strictEqual(event, 'connect');
        return {
          connection,
          secure: connection.on.mock.calls[0].arguments[1] as (socket: tls.TLSSocket) => void,
          connected: connected as (error?: Error) => void
        };
      };

      const unchecked = listenersOf();
      unchecked.connected();
      assert.strictEqual(unchecked.connection.close.mock.calls.length, 1);
      assert.ok(
        logger.error.mock.calls.some(
          call =>
            call.arguments[0] ===
            'MSSQL connection closed: its TLS connection was not reported, the certificate of the server was not checked'
        )
      );

      const checked = listenersOf();
      checked.secure(tlsSocket(null, 'AB:CD', 'localhost') as unknown as tls.TLSSocket);
      checked.connected();
      const failed = listenersOf();
      failed.connected(new Error('Login failed'));
      assert.strictEqual(checked.connection.close.mock.calls.length, 0);
      assert.strictEqual(failed.connection.close.mock.calls.length, 0);
    });

    it('should tell what to check when the certificate of the server cannot be read', async () => {
      const south = build({ encryption: true });
      const failWith = (code: string, message: string) =>
        mock.method(south['tlsServerTrust'], 'retrieveServerIdentity', async () => {
          throw Object.assign(new Error(message), { code });
        });

      failWith('ECONNREFUSED', 'connect ECONNREFUSED');
      await assert.rejects(south.retrieveServerIdentity(), { message: 'Please check host and port. connect ECONNREFUSED' });
      failWith(TLS_NOT_ACCEPTED_ERROR_CODE, 'The server h:1433 does not accept TLS connections');
      await assert.rejects(south.retrieveServerIdentity(), {
        message:
          'The server does not accept encrypted connections: configure encryption on the server, or turn encryption off. The server h:1433 does not accept TLS connections'
      });
      failWith(SERVER_REVOKED_ERROR_CODE, 'revoked');
      await assert.rejects(south.retrieveServerIdentity(), { message: 'revoked', code: SERVER_REVOKED_ERROR_CODE });
    });

    it('should read the certificate of the server after its PRELOGIN message', () => {
      assert.deepStrictEqual(build({ encryption: true, host: '::1', port: 1434 })['tlsServerTrust']['getProbeTarget'](), {
        url: 'mssql://[::1]:1434',
        defaultPort: 1433,
        proxy: null,
        timeoutMs: 1000,
        startTls: 'tds'
      });
      // the port of a named instance is the one the SQL Server Browser gives
      assert.strictEqual(build({ encryption: true, host: 'server\\INSTANCE' })['tlsServerTrust']['getProbeTarget'](), null);
    });
  });
});
