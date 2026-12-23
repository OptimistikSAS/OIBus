import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type {
  SouthItemSettings,
  SouthOracleItemSettings,
  SouthOracleSettings,
  SouthOracleSettingsConnectionSettings
} from '../../../shared/model/connector/south-settings.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import type * as Utils from '../../service/utils';
import { SERVER_REVOKED_ERROR_CODE } from '../../service/utils-server-identity';
import type { TlsTrust } from '../../service/utils-tls';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { createTestCertificate } from '../../tests/utils/certificate-utils';
import testData from '../../tests/utils/test-data';
import { createMock, flushPromises, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type SouthOracleClass from './south-oracle';

const nodeRequire = require;

// Error codes handled by the test connection function
const ERROR_CODES = {
  'NJS-515': 'Please check host and port.',
  'NJS-503': 'Please check host and port.',
  'ORA-01017': 'Please check username and password.',
  'NJS-518': `Cannot connect to database "db". Service is not registered.`,
  'NJS-506': 'Please check that the port is the TCPS port of the listener (2484 usually), or turn SSL off.',
  DEFAULT: 'Unexpected error.'
} as const;
type ErrorCodes = keyof typeof ERROR_CODES;

class OracleDBError extends Error {
  private code: string;

  constructor(message: string, code: string) {
    super();
    this.code = code;
    this.name = 'SouthOracleError';
    this.message = message;
    this.code = code;
  }
}

const trackedItemSettings = (query: string): SouthOracleItemSettings => ({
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
  settings: SouthOracleItemSettings,
  scanMode = testData.scanMode.list[0]
): SouthConnectorItemEntity<SouthOracleItemSettings> => ({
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
  connectionSettings: Partial<SouthOracleSettingsConnectionSettings>,
  items: Array<SouthConnectorItemEntity<SouthOracleItemSettings>>,
  maxParallelRun = 1
): SouthConnectorEntity<SouthOracleSettings, SouthOracleItemSettings> => ({
  id: 'southId',
  name: 'south',
  type: 'oracle',
  description: 'my test connector',
  enabled: true,
  settings: {
    connectionSettings: {
      host: 'localhost',
      port: 1521,
      database: 'db',
      username: 'username',
      password: 'password',
      connectionTimeout: 1000,
      thickMode: false,
      idleTimeout: 30000,
      sslMode: false,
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
  buildItem('id1', trackedItemSettings('query1')),
  buildItem('id2', { query: 'query2', requestTimeout: 1000, trackingInstant: { trackInstant: false } })
];

describe('SouthOracle', () => {
  let SouthOracle: typeof SouthOracleClass;

  let logger: PinoLogger;
  let addContentCallback: Mock<
    (southId: string, data: OIBusContent, queryTime: string, items: Array<SouthConnectorItemEntity<SouthItemSettings>>) => Promise<void>
  >;
  let ping: Mock<() => void>;
  let close: Mock<() => void>;
  let execute: Mock<(sql: string, params?: unknown) => Promise<unknown>>;
  let getConnection: Mock<(config: unknown) => Promise<unknown>>;
  let initOracleClient: Mock<(options: unknown) => void>;

  const oracledbExports: Record<string, unknown> = {
    __esModule: true,
    outFormat: 0,
    OUT_FORMAT_OBJECT: 4001
  };
  oracledbExports.default = oracledbExports;
  const oracleTlsExports = {
    withOracleTlsTrust: mock.fn(async (_trust: TlsTrust, _host: string, open: () => Promise<unknown>) => await open())
  };

  const realUtils: typeof Utils = nodeRequire('../../service/utils');
  const createUtilsMocks = () => ({
    convertDateTimeToInstant: mock.fn((instant: unknown) => instant),
    formatInstant: mock.fn((instant: unknown) => instant),
    generateReplacementParameters: mock.fn((): unknown => []),
    logQuery: mock.fn(),
    extractDiscoveryQuery: mock.fn(realUtils.extractDiscoveryQuery)
  });
  const utilsExports = { ...realUtils, ...createUtilsMocks() };

  before(() => {
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, 'oracledb', oracledbExports);
    mockModule(nodeRequire, '../../service/oracle-tls', oracleTlsExports);
    mockModule(nodeRequire, '../../service/encryption.service', {
      __esModule: true,
      encryptionService: new EncryptionServiceMock()
    });
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    reloadModule(nodeRequire, '../../service/utils-oracle');
    SouthOracle = reloadModule<{ default: typeof SouthOracleClass }>(nodeRequire, './south-oracle').default;
  });

  beforeEach(() => {
    logger = new PinoLogger();
    addContentCallback = mock.fn(async () => undefined);
    ping = mock.fn();
    close = mock.fn();
    execute = mock.fn(async () => ({ rows: [{ timestamp: '2020-02-01T00:00:00.000Z' }, { timestamp: '2020-03-01T00:00:00.000Z' }] }));
    getConnection = mock.fn(async () => ({ ping, close, execute, callTimeout: 0 }));
    initOracleClient = mock.fn();
    Object.assign(oracledbExports, { getConnection, initOracleClient, oracleClientVersion: undefined, thin: true });
    oracleTlsExports.withOracleTlsTrust = mock.fn(async (_trust: TlsTrust, _host: string, open: () => Promise<unknown>) => await open());
    Object.assign(utilsExports, createUtilsMocks());
    mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  describe('SouthOracle with authentication', () => {
    let south: SouthOracleClass;
    const configuration = buildConfiguration({ thickMode: true }, [
      ...items,
      buildItem('id3', trackedItemSettings('query3'), testData.scanMode.list[1])
    ]);

    beforeEach(() => {
      south = new SouthOracle(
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

    it('should get data from Oracle', async () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      const formattedStart = '2020-01-01 00:00:00.000';
      const formattedEnd = '2022-01-01 00:00:00.000';

      let formatCallCount = 0;
      utilsExports.formatInstant.mock.mockImplementation(() => {
        formatCallCount++;
        if (formatCallCount === 1) return formattedStart;
        if (formatCallCount === 2) return formattedEnd;
        return startTime;
      });

      const replacementParams = { startTime: formattedStart, endTime: formattedEnd };
      utilsExports.generateReplacementParameters.mock.mockImplementation(() => replacementParams);

      const result = await south.queryData(configuration.items[0], startTime, endTime);

      assert.strictEqual(utilsExports.formatInstant.mock.calls.length, 2);
      assert.strictEqual(utilsExports.logQuery.mock.calls.length, 1);
      assert.deepStrictEqual(utilsExports.logQuery.mock.calls[0].arguments[0], configuration.items[0].settings.query);

      assert.strictEqual(getConnection.mock.calls.length, 1);
      assert.deepStrictEqual(getConnection.mock.calls[0].arguments[0], {
        user: configuration.settings.connectionSettings.username,
        password: 'password',
        connectString: `${configuration.settings.connectionSettings.host}:${configuration.settings.connectionSettings.port}/${configuration.settings.connectionSettings.database}?connect_timeout=${configuration.settings.connectionSettings.connectionTimeout}ms`
      });

      assert.strictEqual(utilsExports.generateReplacementParameters.mock.calls.length, 1);
      assert.deepStrictEqual(utilsExports.generateReplacementParameters.mock.calls[0].arguments, [
        configuration.items[0].settings.query,
        formattedStart,
        formattedEnd
      ]);

      assert.strictEqual(execute.mock.calls.length, 1);
      assert.deepStrictEqual(
        execute.mock.calls[0].arguments[0],
        configuration.items[0].settings.query.replace(/@StartTime/g, ':date1').replace(/@EndTime/g, ':date2')
      );
      assert.deepStrictEqual(execute.mock.calls[0].arguments[1], replacementParams);

      assert.strictEqual(close.mock.calls.length, 1);
      assert.deepStrictEqual(result, [{ timestamp: '2020-02-01T00:00:00.000Z' }, { timestamp: '2020-03-01T00:00:00.000Z' }]);
    });

    it('should get data from Oracle when rows is null', async () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      execute.mock.mockImplementation(async () => ({ rows: null }));

      const result = await south.queryData(configuration.items[0], startTime, endTime);
      assert.deepStrictEqual(result, []);
      assert.strictEqual(close.mock.calls.length, 1);
    });

    it('should get data from Oracle without datetime reference', async () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      const result = await south.queryData(configuration.items[1], startTime, endTime);

      assert.strictEqual(utilsExports.formatInstant.mock.calls.length, 0);
      assert.strictEqual(utilsExports.logQuery.mock.calls.length, 1);
      assert.deepStrictEqual(utilsExports.logQuery.mock.calls[0].arguments[0], configuration.items[1].settings.query);
      assert.deepStrictEqual(result, [{ timestamp: '2020-02-01T00:00:00.000Z' }, { timestamp: '2020-03-01T00:00:00.000Z' }]);
    });

    it('should manage query error', async () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      const replacementParams = { startTime, endTime };
      utilsExports.generateReplacementParameters.mock.mockImplementation(() => replacementParams);
      execute.mock.mockImplementation(async () => {
        throw new Error('query error');
      });

      await assert.rejects(south.queryData(configuration.items[0], startTime, endTime), new Error('query error'));

      assert.strictEqual(execute.mock.calls.length, 1);
      assert.deepStrictEqual(
        execute.mock.calls[0].arguments[0],
        configuration.items[0].settings.query.replace(/@StartTime/g, ':date1').replace(/@EndTime/g, ':date2')
      );
      assert.deepStrictEqual(execute.mock.calls[0].arguments[1], replacementParams);
      assert.strictEqual(close.mock.calls.length, 1);
    });

    it('should test item', async () => {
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

      const result = await south.testItem(configuration.items[0], testData.south.itemTestingSettings);
      const { startTime, endTime } = testData.south.itemTestingSettings.history!;
      assert.deepStrictEqual(queryDataMock.mock.calls[0].arguments, [configuration.items[0], startTime, endTime]);
      assert.strictEqual(result.queryDuration, 25);
      assert.strictEqual(result.connectionDuration, 0);
    });

    it('should test item without datetimeFields', async () => {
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

      const result = await south.testItem(configuration.items[1], testData.south.itemTestingSettings);
      const { startTime, endTime } = testData.south.itemTestingSettings.history!;
      assert.deepStrictEqual(queryDataMock.mock.calls[0].arguments, [configuration.items[1], startTime, endTime]);
      assert.strictEqual(result.queryDuration, 25);
      assert.strictEqual(result.connectionDuration, 0);
    });

    it("should discover a Configuration Workflow's dedicated metadata query, with no @StartTime/@EndTime substitution", async () => {
      execute.mock.mockImplementation(async () => ({ rows: [{ column_name: 'temp', description: 'Temperature' }] }));

      const result = await south.discover({ query: 'SELECT column_name, description FROM my_metadata_table' });

      assert.deepStrictEqual(utilsExports.extractDiscoveryQuery.mock.calls[0].arguments[0], {
        query: 'SELECT column_name, description FROM my_metadata_table'
      });
      assert.strictEqual(execute.mock.calls.length, 1);
      assert.strictEqual(execute.mock.calls[0].arguments[0], 'SELECT column_name, description FROM my_metadata_table');
      assert.strictEqual(close.mock.calls.length, 1);
      assert.deepStrictEqual(result, [{ column_name: 'temp', description: 'Temperature' }]);
    });

    it('should discover as an empty array when the metadata query returns no rows', async () => {
      execute.mock.mockImplementation(async () => ({ rows: null }));

      const result = await south.discover({ query: 'SELECT 1' });

      assert.deepStrictEqual(result, []);
    });

    it('should explore the tables of the schema of the user, then the columns of a table', async () => {
      execute.mock.mockImplementation(async query =>
        query.includes('USER_TABLES')
          ? { rows: [{ tableName: 'PRODUCTION', rowCount: 1200, columnCount: 2 }] }
          : {
              rows: [
                { name: 'ID', type: 'NUMBER', nullable: 'N', primaryKey: 1 },
                { name: 'PRODUCED_AT', type: 'TIMESTAMP(6)', nullable: 'Y', primaryKey: 0 }
              ]
            }
      );

      assert.deepStrictEqual(await south.explore(null), [
        {
          id: 'PRODUCTION',
          name: 'PRODUCTION',
          metadata: { columns: 2, rows: 1200, select: 'SELECT * FROM "PRODUCTION"' },
          hasChildren: true
        }
      ]);
      assert.deepStrictEqual(await south.explore('PRODUCTION'), [
        { id: 'PRODUCTION.ID', name: 'ID', metadata: { nullable: 'no', type: 'NUMBER', primaryKey: 'yes' }, hasChildren: false },
        { id: 'PRODUCTION.PRODUCED_AT', name: 'PRODUCED_AT', metadata: { nullable: 'yes', type: 'TIMESTAMP(6)' }, hasChildren: false }
      ]);
      assert.deepStrictEqual(execute.mock.calls[1].arguments[1], { tableName: 'PRODUCTION' });
      assert.strictEqual(close.mock.calls.length, 2);
    });

    it('should discover the item of each table checked in the explore modal, quoted and tracked as Oracle reads them', async () => {
      mock.method(south, 'explore', async (parentId: string | null) =>
        parentId === null
          ? [{ id: 'PRODUCTION', name: 'PRODUCTION', metadata: { columns: 3 }, hasChildren: true }]
          : [
              { id: `${parentId}.id`, name: 'id', metadata: { type: 'int' }, hasChildren: false },
              { id: `${parentId}.value`, name: 'value', metadata: { type: 'float' }, hasChildren: false },
              { id: `${parentId}.produced_at`, name: 'produced_at', metadata: { type: 'TIMESTAMP(6)' }, hasChildren: false }
            ]
      );

      const records = await south.discover({ nodeIds: ['PRODUCTION.value'] });

      assert.deepStrictEqual(records, [
        {
          id: 'PRODUCTION',
          name: 'PRODUCTION',
          query: 'SELECT "produced_at", "value" FROM "PRODUCTION" WHERE "produced_at" > @StartTime AND "produced_at" <= @EndTime',
          plainQuery: 'SELECT "produced_at", "value" FROM "PRODUCTION"',
          trackInstant: true,
          timeColumn: 'produced_at',
          dateTimeType: 'date-time'
        }
      ]);
    });

    it('should close the connection and rethrow when the discovery query fails', async () => {
      const queryError = new Error('bad query');
      execute.mock.mockImplementation(async () => {
        throw queryError;
      });

      await assert.rejects(south.discover({ query: 'SELECT 1' }), queryError);
      assert.strictEqual(close.mock.calls.length, 1);
    });
  });

  describe('SouthOracle without authentication but with thick mode', () => {
    let south: SouthOracleClass;
    const configuration = buildConfiguration(
      { username: null, password: null, connectionTimeout: 0, thickMode: true, oracleClient: 'path' },
      items
    );

    beforeEach(() => {
      south = new SouthOracle(
        configuration,
        addContentCallback,
        createMock<SouthCacheRepository>(),
        'cacheFolder',
        createMock<CertificateService>()
      );
    });

    it('should call initOracleClient when thick mode is enabled and oracleClientVersion is not set', () => {
      assert.strictEqual(initOracleClient.mock.calls.length, 1);
      assert.deepStrictEqual(initOracleClient.mock.calls[0].arguments[0], {
        libDir: path.resolve(configuration.settings.connectionSettings.oracleClient!)
      });
    });

    it('should manage connection error', async () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      getConnection.mock.mockImplementation(() => {
        throw new Error('connection error');
      });

      await assert.rejects(south.queryData(configuration.items[0], startTime, endTime), new Error('connection error'));

      assert.strictEqual(getConnection.mock.calls.length, 1);
      assert.deepStrictEqual(getConnection.mock.calls[0].arguments[0], {
        user: undefined,
        password: undefined,
        connectString: `${configuration.settings.connectionSettings.host}:${configuration.settings.connectionSettings.port}/${configuration.settings.connectionSettings.database}`
      });
    });
  });

  describe('SouthOracle thick mode initialization failure', () => {
    it('should log an error and fall back to thin mode when initOracleClient throws', () => {
      initOracleClient.mock.mockImplementation(() => {
        throw new Error('thick mode init error');
      });
      const south = new SouthOracle(
        buildConfiguration({ username: null, password: null, connectionTimeout: 0, thickMode: true, oracleClient: 'path' }, []),
        addContentCallback,
        createMock<SouthCacheRepository>(),
        'cacheFolder',
        createMock<CertificateService>()
      );
      assert.ok(south);
      assert.ok(
        logger.error.mock.calls.some(
          c =>
            (c.arguments[0] as string).includes('FATAL: Failed to initialize Oracle Thick mode') &&
            (c.arguments[0] as string).includes('thick mode init error')
        )
      );
    });
  });

  describe('SouthOracle test connection', () => {
    let south: SouthOracleClass;
    const configuration = buildConfiguration({}, []);

    beforeEach(() => {
      south = new SouthOracle(
        configuration,
        addContentCallback,
        createMock<SouthCacheRepository>(),
        'cacheFolder',
        createMock<CertificateService>()
      );
    });

    it('Database is reachable and has tables', async () => {
      execute.mock.mockImplementation(async () => ({ rows: [{ TABLE_COUNT: 21 }] }));

      const result = await south.testConnection();

      assert.deepStrictEqual(result, { items: [] });
      assert.deepStrictEqual(getConnection.mock.calls[0].arguments, [
        { user: 'username', password: 'password', connectString: 'localhost:1521/db?connect_timeout=1000ms' }
      ]);
      assert.strictEqual(ping.mock.calls.length, 1);
      assert.strictEqual(execute.mock.calls.length, 1);
      assert.strictEqual(close.mock.calls.length, 1);
    });

    it('Database is reachable but returns no tables', async () => {
      execute.mock.mockImplementation(async () => ({ rows: [{ TABLE_COUNT: 0 }] }));

      await assert.rejects(
        south.testConnection(),
        new Error(`No tables in the "${configuration.settings.connectionSettings.username}" schema`)
      );
      assert.ok(close.mock.calls.length > 0);
    });

    it('Unable to create connection', async () => {
      const errorMessage = 'Error creating connection';

      for (const code of Object.keys(ERROR_CODES) as Array<ErrorCodes>) {
        getConnection.mock.mockImplementation(() => {
          throw new OracleDBError(errorMessage, code);
        });
        await assert.rejects(south.testConnection(), new Error(`${ERROR_CODES[code]} ${errorMessage}`));
      }
    });

    it('Unable to ping database', async () => {
      const errorMessage = 'Error pinging database';

      for (const [index, code] of (Object.keys(ERROR_CODES) as Array<ErrorCodes>).entries()) {
        ping.mock.mockImplementation(() => {
          throw new OracleDBError(errorMessage, code);
        });
        await assert.rejects(south.testConnection(), new Error(`${ERROR_CODES[code]} ${errorMessage}`));
        assert.strictEqual(close.mock.calls.length, index + 1);
      }
    });

    it('System table unreachable', async () => {
      const errorMessage = 'ALL_TABLES does not exist';
      execute.mock.mockImplementation(async () => {
        throw new Error(errorMessage);
      });

      await assert.rejects(
        south.testConnection(),
        new Error(`Unable to read tables in database "${configuration.settings.connectionSettings.database}": ${errorMessage}`)
      );
      assert.ok(close.mock.calls.length > 0);
    });

    it('Database does not return count of tables', async () => {
      execute.mock.mockImplementation(async () => ({ rows: [] }));

      await assert.rejects(
        south.testConnection(),
        new Error(`No tables in the "${configuration.settings.connectionSettings.username}" schema`)
      );
      assert.ok(close.mock.calls.length > 0);
    });

    it('Unable to ping database without password', async () => {
      south = new SouthOracle(
        buildConfiguration({ username: '', password: '' }, []),
        addContentCallback,
        createMock<SouthCacheRepository>(),
        'cacheFolder',
        createMock<CertificateService>()
      );
      const errorMessage = 'Error pinging database';

      for (const [index, code] of (Object.keys(ERROR_CODES) as Array<ErrorCodes>).entries()) {
        ping.mock.mockImplementation(() => {
          throw new OracleDBError(errorMessage, code);
        });
        await assert.rejects(south.testConnection(), new Error(`${ERROR_CODES[code]} ${errorMessage}`));
        // An empty username and password are not sent to the driver
        assert.deepStrictEqual(getConnection.mock.calls[index].arguments, [
          { user: undefined, password: undefined, connectString: 'localhost:1521/db?connect_timeout=1000ms' }
        ]);
        assert.strictEqual(close.mock.calls.length, index + 1);
      }
    });
  });

  describe('SouthOracle parallel runs', () => {
    it('should run up to maxParallelRun work-units in parallel, within the ceiling of the manifest', () => {
      for (const [maxParallelRun, expected] of [
        [1, 1],
        [4, 4],
        [50, 8],
        [0, 1]
      ]) {
        const south = new SouthOracle(
          buildConfiguration({}, items, maxParallelRun),
          addContentCallback,
          createMock<SouthCacheRepository>(),
          'cacheFolder',
          createMock<CertificateService>()
        );
        assert.strictEqual(south['getMaxParallelRun'](), expected);
      }
    });

    it('should open its own connection for each query running at the same time when the connector is not running', async () => {
      const south = new SouthOracle(
        buildConfiguration({}, items, 2),
        addContentCallback,
        createMock<SouthCacheRepository>(),
        'cacheFolder',
        createMock<CertificateService>()
      );
      const resolvers: Array<() => void> = [];
      execute.mock.mockImplementation(() => new Promise(resolve => resolvers.push(() => resolve({ rows: [{ value: 1 }] }))));

      const runs = Promise.all([
        south.queryData(items[0], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW),
        south.queryData(items[1], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW)
      ]);
      await flushPromises();
      assert.strictEqual(getConnection.mock.calls.length, 2);
      assert.strictEqual(close.mock.calls.length, 0);

      resolvers.forEach(resolve => resolve());
      assert.deepStrictEqual(await runs, [[{ value: 1 }], [{ value: 1 }]]);
      assert.strictEqual(close.mock.calls.length, 2);
    });
    it('should share one connection pool between the queries while running, and close it on disconnect', async () => {
      const poolClose = mock.fn(async (_drainTime: number) => undefined);
      const connection = { execute, close, callTimeout: 0 };
      const createPool = mock.fn(async (_attributes: Record<string, unknown>) => ({
        getConnection: async () => connection,
        close: poolClose
      }));
      oracledbExports.createPool = createPool;
      const south = new SouthOracle(
        buildConfiguration({}, items, 2),
        addContentCallback,
        createMock<SouthCacheRepository>(),
        'cacheFolder',
        createMock<CertificateService>()
      );
      await south.connect();

      await south.queryData(items[0], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW);
      await south.queryData(items[1], testData.constants.dates.DATE_1, testData.constants.dates.FAKE_NOW);
      assert.strictEqual(createPool.mock.calls.length, 1);
      const { poolMin, poolMax, poolIncrement, poolTimeout } = createPool.mock.calls[0].arguments[0];
      assert.deepStrictEqual(
        { poolMin, poolMax, poolIncrement, poolTimeout },
        { poolMin: 0, poolMax: 2, poolIncrement: 1, poolTimeout: 30 }
      );
      assert.strictEqual(connection.callTimeout, items[1].settings.requestTimeout);
      // Each connection goes back to the pool
      assert.strictEqual(close.mock.calls.length, 2);
      assert.strictEqual(getConnection.mock.calls.length, 0);

      await south.disconnect();
      assert.deepStrictEqual(
        poolClose.mock.calls.map(c => c.arguments),
        [[10]]
      );
    });

    it('should create the pool again on the next query after a failed creation', async () => {
      const createPool = mock.fn(async () => ({ getConnection: async () => ({ execute, close, callTimeout: 0 }), close: mock.fn() }));
      createPool.mock.mockImplementationOnce(() => Promise.reject(new Error('unreachable')));
      oracledbExports.createPool = createPool;
      const south = new SouthOracle(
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
      assert.strictEqual(createPool.mock.calls.length, 2);
    });

    it('should disconnect while the pool fails to be created', async () => {
      oracledbExports.createPool = mock.fn(() => Promise.reject(new Error('unreachable')));
      const south = new SouthOracle(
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
    });
  });

  describe('certificate of the server', () => {
    const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
    // oracledb keeps the message of the TLS error, the error itself kept as its cause (see withOracleTlsTrust)
    const tlsError = (code: string) =>
      Object.assign(new Error('NJS-506: unable to initiate TLS connection', { cause: Object.assign(new Error('refused'), { code }) }), {
        code: 'NJS-506'
      });
    let certificateService: Mocked<CertificateService>;
    const build = (connectionSettings: Partial<SouthOracleSettingsConnectionSettings>) =>
      new SouthOracle(
        buildConfiguration(connectionSettings, items),
        addContentCallback,
        createMock<SouthCacheRepository>(),
        'cacheFolder',
        certificateService
      );
    const refuseConnections = (error: Error) => {
      oracledbExports.getConnection = mock.fn(async () => {
        throw error;
      });
    };

    beforeEach(() => {
      certificateService = createMock<CertificateService>();
    });

    it('should connect without TLS, reading no certificate', async () => {
      const south = build({ sslMode: false });

      await south.testConnection().catch(() => undefined);

      assert.strictEqual(
        (getConnection.mock.calls[0].arguments[0] as { connectString: string }).connectString,
        'localhost:1521/db?connect_timeout=1000ms'
      );
      assert.strictEqual(oracleTlsExports.withOracleTlsTrust.mock.calls.length, 0);
      assert.strictEqual(await south.retrieveServerIdentity(), null);
    });

    it('should connect with TCPS, validating the certificate of the server with the standard validation', async () => {
      const south = build({ sslMode: true });

      await south.testConnection().catch(() => undefined);

      assert.strictEqual(
        (getConnection.mock.calls[0].arguments[0] as { connectString: string }).connectString,
        'tcps://localhost:1521/db?connect_timeout=1000ms'
      );
      const [trust, host] = oracleTlsExports.withOracleTlsTrust.mock.calls[0].arguments;
      assert.strictEqual(trust.ca, undefined);
      assert.ok(trust.checkServerIdentity);
      assert.strictEqual(host, 'localhost');
    });

    it('should validate the certificate of the server against the trusted certificate of the store', async () => {
      const pem = (await createTestCertificate('CA', { ca: true })).certificate;
      certificateService.getTrustedCertificate.mock.mockImplementation(() => ({ ...testData.certificates.list[0], certificate: pem }));
      const south = build({ sslMode: true, certificateValidation: 'trusted', trustedCertificateId: 'trustedId' });

      await south.queryData(items[1], '2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z');

      assert.deepStrictEqual(oracleTlsExports.withOracleTlsTrust.mock.calls[0].arguments[0].ca, [pem]);
      assert.deepStrictEqual(certificateService.getTrustedCertificate.mock.calls[0].arguments, ['trustedId']);
    });

    it('should keep the certificate refused at a test as pending, and tell how to trust it', async () => {
      refuseConnections(tlsError('DEPTH_ZERO_SELF_SIGNED_CERT'));
      const south = build({ sslMode: true });
      mock.method(south['connection'].tlsServerTrust, 'retrieveServerIdentity', async () => identity);

      await assert.rejects(south.testConnection(), /which is not trusted: test the connection to review its identity/);
      assert.deepStrictEqual(south.getPendingServerIdentity(), { identity, status: 'unknown' });
      assert.strictEqual(south.getServerIdentityTrustStatus(identity), 'unknown');
    });

    it('should report a certificate revoked in the store at a test', async () => {
      const revoked = tlsError(SERVER_REVOKED_ERROR_CODE);
      refuseConnections(revoked);
      const south = build({ sslMode: true });

      await assert.rejects(south.testConnection(), revoked);
      assert.strictEqual(south.getPendingServerIdentity(), null);
    });

    it('should keep the certificate refused by a query as pending', async () => {
      refuseConnections(tlsError('DEPTH_ZERO_SELF_SIGNED_CERT'));
      const south = build({ sslMode: true });
      mock.method(south['connection'].tlsServerTrust, 'retrieveServerIdentity', async () => identity);

      await assert.rejects(
        south.queryData(items[0], '2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z'),
        /which is not trusted: test the connection/
      );
      assert.deepStrictEqual(south.getPendingServerIdentity(), { identity, status: 'unknown' });
    });

    it('should open the connections of the pool with the trust of the connector', async () => {
      const createPool = mock.fn(async () => ({
        getConnection: async () => {
          throw tlsError('DEPTH_ZERO_SELF_SIGNED_CERT');
        },
        close: mock.fn()
      }));
      oracledbExports.createPool = createPool;
      const south = build({ sslMode: true });
      mock.method(south['connection'].tlsServerTrust, 'retrieveServerIdentity', async () => identity);
      await south.connect();

      await assert.rejects(
        south.queryData(items[0], '2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z'),
        /which is not trusted: test the connection/
      );
      // the pool created in the trust of the connector, then each of its connections
      assert.strictEqual(oracleTlsExports.withOracleTlsTrust.mock.calls.length, 2);
      assert.strictEqual(createPool.mock.calls.length, 1);
      assert.deepStrictEqual(south.getPendingServerIdentity(), { identity, status: 'unknown' });
      await south.disconnect();
    });

    it('should tell what to check when the certificate of the server cannot be read', async () => {
      const south = build({ sslMode: true });
      const failWith = (code: string, message: string) =>
        mock.method(south['connection'].tlsServerTrust, 'retrieveServerIdentity', async () => {
          throw Object.assign(new Error(message), { code });
        });

      failWith('ECONNREFUSED', 'connect ECONNREFUSED');
      await assert.rejects(south.retrieveServerIdentity(), { message: 'Please check host and port. connect ECONNREFUSED' });
      for (const code of ['ECONNRESET', 'EPROTO', 'ERR_SSL_WRONG_VERSION_NUMBER']) {
        failWith(code, 'no handshake');
        await assert.rejects(south.retrieveServerIdentity(), {
          message: 'Please check that the port is the TCPS port of the listener (2484 usually), or turn SSL off. no handshake'
        });
      }
      failWith(SERVER_REVOKED_ERROR_CODE, 'revoked');
      await assert.rejects(south.retrieveServerIdentity(), { message: 'revoked', code: SERVER_REVOKED_ERROR_CODE });
    });

    it('should tell once that the validation of the connector does not apply in thick mode', async () => {
      oracledbExports.thin = false;
      const south = build({ sslMode: true, certificateValidation: 'trusted', trustedCertificateId: 'trustedId' });

      await south.queryData(items[1], '2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z');
      await south.queryData(items[1], '2020-01-01T00:00:00.000Z', '2020-01-02T00:00:00.000Z');

      assert.strictEqual(oracleTlsExports.withOracleTlsTrust.mock.calls.length, 0);
      assert.strictEqual(certificateService.getTrustedCertificate.mock.calls.length, 0);
      assert.deepStrictEqual(
        logger.warn.mock.calls.map(call => call.arguments[0]),
        [
          'In thick mode, the Oracle Client validates the certificate of the server with its own wallet: the server certificate validation of the connector does not apply'
        ]
      );
    });

    it('should read the certificate of the server with TCPS, in thin mode only', () => {
      assert.deepStrictEqual(build({ sslMode: true, host: '::1', port: 2484 })['connection'].tlsServerTrust['getProbeTarget'](), {
        url: 'tcps://[::1]:2484',
        defaultPort: 2484,
        proxy: null,
        timeoutMs: 1000
      });
      assert.strictEqual(
        build({ sslMode: true, connectionTimeout: 0 })['connection'].tlsServerTrust['getProbeTarget']()!.timeoutMs,
        15_000
      );

      // the Oracle Client validates the certificate in thick mode, with its own wallet
      oracledbExports.thin = false;
      assert.strictEqual(build({ sslMode: true })['connection'].tlsServerTrust['getProbeTarget'](), null);
    });
  });
});
