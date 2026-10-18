import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import { DateTime } from 'luxon';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type {
  SouthItemSettings,
  SouthPostgreSQLItemSettings,
  SouthPostgreSQLSettings
} from '../../../shared/model/connector/south-settings.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import SouthCacheRepositoryMock from '../../tests/__mocks__/repository/cache/south-cache-repository.mock';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { mockModule, reloadModule } from '../../tests/utils/test-utils';
import type SouthPostgreSQLClass from './south-postgresql';

const nodeRequire = createRequire(import.meta.url);
// Loaded before pg is mocked
const { Client: RealClient } = nodeRequire('pg') as typeof pg;

// Error messages handled by the test function
// With the expected error messages to throw
// Note: The PostgreSQL connect function throws errors with no codes,
//       so messages are used to distinguish the cases
const ERROR_MESSAGES = {
  'timeout expired': 'Please check host and port.',
  'connect ECONNREFUSED ::1:1234': 'Please check host and port.',
  'password authentication failed for user "username"': 'Please check username and password.',
  'database "db" does not exist': `Database "db" does not exist.`,
  DEFAULT: 'Unexpected error.'
} as const;

type ErrorMessages = keyof typeof ERROR_MESSAGES;

class PGError extends Error {
  constructor(message: ErrorMessages) {
    super();
    this.name = 'PGError';
    this.message = message;
  }
}

describe('SouthPostgreSQL', () => {
  let SouthPostgreSQL: typeof SouthPostgreSQLClass;

  const logger = new PinoLogger();
  const addContentCallback = mock.fn(
    async (_southId: string, _data: OIBusContent, _queryTime: string, _items: Array<SouthConnectorItemEntity<SouthItemSettings>>) =>
      undefined
  );
  const southCacheRepository = new SouthCacheRepositoryMock() as unknown as SouthCacheRepository;

  const clientConnect = mock.fn(async () => undefined);
  const clientQuery = mock.fn(async (_query?: unknown): Promise<unknown> => ({
    rows: [{ timestamp: '2020-02-01T00:00:00.000Z' }, { timestamp: '2020-03-01T00:00:00.000Z' }]
  }));
  const clientEnd = mock.fn(async () => undefined);
  const clientOn = mock.fn((_event: string, _listener: (error: Error) => void) => undefined);

  const pgExports: Record<string, unknown> = {
    __esModule: true,
    Client: mock.fn(function () {
      return { on: clientOn, connect: clientConnect, query: clientQuery, end: clientEnd };
    })
  };
  pgExports.default = pgExports;

  const utilsExports = {
    groupItemsByGroup: mock.fn((_type: unknown, items: Array<unknown>) => [items]),
    convertDateTimeToInstant: mock.fn((instant: unknown) => instant),
    formatInstant: mock.fn((instant: unknown) => instant),
    generateReplacementParameters: mock.fn((): unknown => []),
    logQuery: mock.fn(),
    extractDiscoveryQuery: mock.fn((scope: Record<string, unknown>) => scope.query as string),
    getSqlQueryTimeVariablesUsage: mock.fn((_query: string) => ({ usesStartTime: true, usesEndTime: true, hasInlineOffset: false })),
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
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, 'pg', pgExports);
    mockModule(nodeRequire, '../../service/encryption.service', {
      __esModule: true,
      encryptionService: new EncryptionServiceMock('', '')
    });
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => logger) },
      default: class {}
    });

    SouthPostgreSQL = reloadModule<{ default: typeof SouthPostgreSQLClass }>(nodeRequire, './south-postgresql').default;
  });

  beforeEach(() => {
    clientConnect.mock.resetCalls();
    clientQuery.mock.resetCalls();
    clientEnd.mock.resetCalls();
    clientOn.mock.resetCalls();
    logger.error.mock.resetCalls();
    logger.warn.mock.resetCalls();
    addContentCallback.mock.resetCalls();
    pgExports.Client = mock.fn(function () {
      return { on: clientOn, connect: clientConnect, query: clientQuery, end: clientEnd };
    });
    utilsExports.convertDateTimeToInstant = mock.fn((instant: unknown) => instant);
    utilsExports.formatInstant = mock.fn((instant: unknown) => instant);
    utilsExports.generateReplacementParameters = mock.fn(() => []);
    utilsExports.logQuery = mock.fn();
    mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  describe('SouthPostgreSQL with authentication', () => {
    let south: SouthPostgreSQLClass;
    const configuration: SouthConnectorEntity<SouthPostgreSQLSettings, SouthPostgreSQLItemSettings> = {
      id: 'southId',
      name: 'south',
      type: 'postgresql',
      description: 'my test connector',
      enabled: true,
      settings: {
        host: 'localhost',
        port: 5432,
        database: 'db',
        sslMode: true,
        username: 'username',
        password: 'password',
        connectionTimeout: 1000,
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
            trackingInstant: {
              trackInstant: false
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
      south = new SouthPostgreSQL(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
    });

    it('should analyze the time variables of the item query', () => {
      const usage = { usesStartTime: true, usesEndTime: false, hasInlineOffset: true };
      utilsExports.getSqlQueryTimeVariablesUsage = mock.fn((_query: string) => usage);

      assert.deepStrictEqual(south['getHistoryQueryTimeVariablesUsage'](configuration.items[0]), usage);
      assert.deepStrictEqual((utilsExports.getSqlQueryTimeVariablesUsage as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [
        configuration.items[0].settings.query
      ]);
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
      utilsExports.formatInstant = mock.fn(() => '2020-02-01 00:00:00.000');
      utilsExports.convertDateTimeToInstant = mock.fn((instant: unknown) => instant);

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

    it('should get data from PostgreSQL', async () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      const formattedStartTime = DateTime.fromISO(startTime).toFormat('yyyy-MM-dd HH:mm:ss.SSS');
      const formattedEndTime = DateTime.fromISO(endTime).toFormat('yyyy-MM-dd HH:mm:ss.SSS');

      const replacementParams = { startTime: formattedStartTime, endTime: formattedEndTime };
      utilsExports.generateReplacementParameters = mock.fn(() => replacementParams);

      let formatCallCount = 0;
      utilsExports.formatInstant = mock.fn(() => {
        formatCallCount++;
        if (formatCallCount === 1) return formattedStartTime;
        if (formatCallCount === 2) return formattedEndTime;
        return startTime;
      });

      const result = await south.queryData(configuration.items[0], startTime, endTime);

      assert.strictEqual((utilsExports.logQuery as ReturnType<typeof mock.fn>).mock.calls.length, 1);
      assert.deepStrictEqual(
        (utilsExports.logQuery as ReturnType<typeof mock.fn>).mock.calls[0].arguments[0],
        configuration.items[0].settings.query
      );

      assert.strictEqual((pgExports.Client as ReturnType<typeof mock.fn>).mock.calls.length, 1);
      assert.deepStrictEqual((pgExports.Client as ReturnType<typeof mock.fn>).mock.calls[0].arguments[0], {
        host: configuration.settings.host,
        port: configuration.settings.port,
        user: configuration.settings.username,
        password: configuration.settings.password,
        database: configuration.settings.database,
        connectionTimeoutMillis: configuration.settings.connectionTimeout,
        query_timeout: configuration.settings.requestTimeout,
        ssl: true
      });

      assert.strictEqual(clientConnect.mock.calls.length, 1);

      assert.deepStrictEqual(clientQuery.mock.calls[0].arguments, [
        configuration.items[0].settings.query.replace(/@StartTime/g, '$1').replace(/@EndTime/g, '$2'),
        replacementParams
      ]);

      assert.strictEqual(clientEnd.mock.calls.length, 1);

      assert.deepStrictEqual((utilsExports.generateReplacementParameters as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [
        configuration.items[0].settings.query,
        formattedStartTime,
        formattedEndTime
      ]);

      assert.deepStrictEqual(result, [{ timestamp: '2020-02-01T00:00:00.000Z' }, { timestamp: '2020-03-01T00:00:00.000Z' }]);
    });

    it('should get data from PostgreSQL without reference', async () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      const result = await south.queryData(configuration.items[1], startTime, endTime);

      assert.strictEqual((utilsExports.formatInstant as ReturnType<typeof mock.fn>).mock.calls.length, 0);
      assert.deepStrictEqual(
        (utilsExports.logQuery as ReturnType<typeof mock.fn>).mock.calls[0].arguments[0],
        configuration.items[1].settings.query
      );

      assert.deepStrictEqual(result, [{ timestamp: '2020-02-01T00:00:00.000Z' }, { timestamp: '2020-03-01T00:00:00.000Z' }]);
    });

    it('should manage query error', async () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      utilsExports.generateReplacementParameters = mock.fn(() => ({ startTime, endTime }));
      clientQuery.mock.resetCalls();
      clientQuery.mock.mockImplementationOnce(() => {
        throw new Error('query error');
      });

      await assert.rejects(south.queryData(configuration.items[0], startTime, endTime), new Error('query error'));

      assert.strictEqual(clientConnect.mock.calls.length, 1);
      assert.strictEqual(clientEnd.mock.calls.length, 1);
    });

    it('should return the query error when closing the connection fails', async () => {
      clientQuery.mock.mockImplementationOnce(async () => {
        throw new Error('query error');
      });
      clientEnd.mock.mockImplementationOnce(async () => {
        throw new Error('end error');
      });

      await assert.rejects(south.queryData(configuration.items[0], '', ''), new Error('query error'));
      assert.strictEqual(clientEnd.mock.calls.length, 1);
      assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, ['Error while closing the PostgreSQL connection: end error']);
    });

    it('should return the rows when closing the connection fails', async () => {
      clientQuery.mock.mockImplementationOnce(async () => ({ rows: [{ value: 1 }] }));
      clientEnd.mock.mockImplementationOnce(async () => {
        throw new Error('end error');
      });

      assert.deepStrictEqual(await south.queryData(configuration.items[0], '', ''), [{ value: 1 }]);
      assert.strictEqual(clientEnd.mock.calls.length, 1);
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
      utilsExports.formatInstant = mock.fn(() => testData.constants.dates.DATE_1);
      utilsExports.convertDateTimeToInstant = mock.fn((instant: unknown) => instant);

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
      utilsExports.formatInstant = mock.fn(() => testData.constants.dates.DATE_1);
      utilsExports.convertDateTimeToInstant = mock.fn((instant: unknown) => instant);

      const result = await south.testItem(configuration.items[1], testData.south.itemTestingSettings);
      const { startTime, endTime } = testData.south.itemTestingSettings.history!;
      assert.deepStrictEqual(queryDataMock.mock.calls[0].arguments, [configuration.items[1], startTime, endTime]);
      assert.strictEqual(result.queryDuration, 25);
      assert.strictEqual(result.connectionDuration, 0);
    });

    it("should discover a Configuration Workflow's dedicated metadata query, with no @StartTime/@EndTime substitution", async () => {
      clientQuery.mock.mockImplementationOnce(async () => ({ rows: [{ column_name: 'temp', description: 'Temperature' }] }));

      const result = await south.discover({ query: 'SELECT column_name, description FROM my_metadata_table' });

      assert.deepStrictEqual((utilsExports.extractDiscoveryQuery as ReturnType<typeof mock.fn>).mock.calls[0].arguments[0], {
        query: 'SELECT column_name, description FROM my_metadata_table'
      });
      assert.strictEqual(clientConnect.mock.calls.length, 1);
      assert.strictEqual(clientQuery.mock.calls[0].arguments[0], 'SELECT column_name, description FROM my_metadata_table');
      assert.strictEqual(clientEnd.mock.calls.length, 1);
      assert.deepStrictEqual(result, [{ column_name: 'temp', description: 'Temperature' }]);
    });

    it('should explore the tables of the database, schema-qualified, then the columns of a table', async () => {
      clientQuery.mock.mockImplementation(async (query?: unknown) =>
        String(query).includes('information_schema.tables')
          ? { rows: [{ tableSchema: 'public', tableName: 'production', columnCount: 2, rowCount: '1200' }] }
          : {
              rows: [
                { name: 'id', type: 'integer', nullable: 'NO', columnDefault: null, primaryKey: true },
                { name: 'produced_at', type: 'timestamp with time zone', nullable: 'YES', columnDefault: 'now()', primaryKey: false }
              ]
            }
      );
      clientEnd.mock.resetCalls();

      assert.deepStrictEqual(await south.explore(null), [
        { id: 'public.production', name: 'public.production', metadata: { columns: 2, rows: 1200 }, hasChildren: true }
      ]);
      assert.deepStrictEqual(await south.explore('public.production'), [
        { id: 'public.production.id', name: 'id', metadata: { nullable: 'no', type: 'integer', primaryKey: 'yes' }, hasChildren: false },
        {
          id: 'public.production.produced_at',
          name: 'produced_at',
          metadata: { nullable: 'yes', type: 'timestamp with time zone', default: 'now()' },
          hasChildren: false
        }
      ]);
      assert.deepStrictEqual((clientQuery.mock.calls.at(-1)!.arguments as Array<unknown>)[1], ['public', 'production']);
      assert.strictEqual(clientEnd.mock.calls.length, 2);
    });

    it('should discover the item of each table checked in the explore modal, quoted and tracked as PostgreSQL reads them', async () => {
      mock.method(south, 'explore', async (parentId: string | null) =>
        parentId === null
          ? [{ id: 'public.production', name: 'public.production', metadata: { columns: 3 }, hasChildren: true }]
          : [
              { id: `${parentId}.id`, name: 'id', metadata: { type: 'int' }, hasChildren: false },
              { id: `${parentId}.value`, name: 'value', metadata: { type: 'float' }, hasChildren: false },
              { id: `${parentId}.produced_at`, name: 'produced_at', metadata: { type: 'timestamp with time zone' }, hasChildren: false }
            ]
      );

      const records = await south.discover({ nodeIds: ['public.production.value'] });

      assert.deepStrictEqual(records, [
        {
          id: 'public.production',
          name: 'public.production',
          query: 'SELECT "produced_at", "value" FROM "public"."production" WHERE "produced_at" > @StartTime AND "produced_at" <= @EndTime',
          trackInstant: true,
          timeColumn: 'produced_at',
          dateTimeType: 'timestamptz'
        }
      ]);
    });

    it('should close the connection and rethrow when the discovery query fails', async () => {
      const queryError = new Error('bad query');
      clientQuery.mock.mockImplementationOnce(async () => {
        throw queryError;
      });

      await assert.rejects(south.discover({ query: 'SELECT 1' }), queryError);
      assert.strictEqual(clientEnd.mock.calls.length, 1);
    });
  });

  describe('SouthPostgreSQL without authentication', () => {
    let south: SouthPostgreSQLClass;
    const configuration: SouthConnectorEntity<SouthPostgreSQLSettings, SouthPostgreSQLItemSettings> = {
      id: 'southId',
      name: 'south',
      type: 'postgresql',
      description: 'my test connector',
      enabled: true,
      settings: {
        host: 'localhost',
        port: 1521,
        database: 'db',
        sslMode: false,
        username: '',
        password: '',
        connectionTimeout: 1000,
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
            trackingInstant: {
              trackInstant: false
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
      south = new SouthPostgreSQL(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
    });

    it('should manage connection error', async () => {
      const startTime = '2020-01-01T00:00:00.000Z';
      const endTime = '2022-01-01T00:00:00.000Z';

      utilsExports.generateReplacementParameters = mock.fn(() => ({ startTime, endTime }));
      pgExports.Client = mock.fn(function () {
        throw new Error('connection error');
      });

      await assert.rejects(south.queryData(configuration.items[0], startTime, endTime), new Error('connection error'));
    });
  });

  describe('SouthPostgreSQL test connection', () => {
    let south: SouthPostgreSQLClass;
    const configuration: SouthConnectorEntity<SouthPostgreSQLSettings, SouthPostgreSQLItemSettings> = {
      id: 'southId',
      name: 'south',
      type: 'postgresql',
      description: 'my test connector',
      enabled: true,
      settings: {
        host: 'localhost',
        port: 5432,
        database: 'db',
        sslMode: false,
        username: 'username',
        password: 'password',
        connectionTimeout: 1000,
        requestTimeout: 1000
      },
      groups: [],
      items: [],
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };

    beforeEach(() => {
      south = new SouthPostgreSQL(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
    });

    it('Database is reachable and has tables', async () => {
      let queryCallCount = 0;
      clientQuery.mock.resetCalls();
      clientQuery.mock.mockImplementation(async () => {
        queryCallCount++;
        if (queryCallCount === 1) return { rows: [{ table_count: 21 }] };
        return { rows: [{ version: 'PostgreSQL 14.5 on x86_64-pc-linux-gnu' }] };
      });

      const testResult = await south.testConnection();
      assert.deepStrictEqual(testResult, {
        items: [
          { key: 'Version', value: 'PostgreSQL 14.5 on x86_64-pc-linux-gnu' },
          { key: 'Tables', value: '21' }
        ]
      });
      assert.ok(clientEnd.mock.calls.length > 0);
    });

    it('Database is reachable but version is unavailable', async () => {
      let queryCallCount = 0;
      clientQuery.mock.resetCalls();
      clientQuery.mock.mockImplementation(async () => {
        queryCallCount++;
        if (queryCallCount === 1) return { rows: [{ table_count: 5 }] };
        return { rows: [{}] };
      });

      const testResult = await south.testConnection();
      assert.deepStrictEqual(testResult, { items: [{ key: 'Tables', value: '5' }] });
      assert.ok(clientEnd.mock.calls.length > 0);
    });

    it('Unable to create connection', async () => {
      for (const errorMessage of Object.keys(ERROR_MESSAGES) as Array<ErrorMessages>) {
        clientConnect.mock.resetCalls();
        clientEnd.mock.resetCalls();
        pgExports.Client = mock.fn(function () {
          throw new PGError(errorMessage);
        });
        await assert.rejects(south.testConnection(), new Error(`${ERROR_MESSAGES[errorMessage]} ${errorMessage}`));
      }
    });

    it('should return the connection error when closing the connection fails', async () => {
      clientConnect.mock.mockImplementationOnce(async () => {
        throw new Error('connect ECONNREFUSED ::1:1234');
      });
      clientEnd.mock.mockImplementationOnce(async () => {
        throw new Error('end error');
      });

      await assert.rejects(south.testConnection(), new Error('Please check host and port. connect ECONNREFUSED ::1:1234'));
      assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, ['Error while closing the PostgreSQL connection: end error']);
    });

    it('System table unreachable', async () => {
      const errorMessage = 'information_schema.TABLES does not exist';
      clientQuery.mock.resetCalls();
      clientQuery.mock.mockImplementationOnce(async () => {
        throw new Error(errorMessage);
      });

      await assert.rejects(
        south.testConnection(),
        new Error(`Unable to read tables in database "${configuration.settings.database}". ${errorMessage}`)
      );
      assert.ok(clientEnd.mock.calls.length > 0);
    });

    it('Database has no tables', async () => {
      clientQuery.mock.resetCalls();
      clientQuery.mock.mockImplementation(async () => ({ rows: [{ table_count: 0 }] }));

      await assert.rejects(south.testConnection(), new Error(`Database "${configuration.settings.database}" has no tables`));
      assert.ok(clientEnd.mock.calls.length > 0);
    });

    it('Database does not return count of tables', async () => {
      clientQuery.mock.resetCalls();
      clientQuery.mock.mockImplementation(async () => ({ rows: [] }));

      await assert.rejects(south.testConnection(), new Error(`Database "${configuration.settings.database}" has no tables`));
      assert.ok(clientEnd.mock.calls.length > 0);
    });

    it('Unable to connect to database without password', async () => {
      for (const errorMessage of Object.keys(ERROR_MESSAGES) as Array<ErrorMessages>) {
        clientConnect.mock.resetCalls();
        clientEnd.mock.resetCalls();
        clientConnect.mock.mockImplementationOnce(async () => {
          throw new PGError(errorMessage);
        });
        await assert.rejects(south.testConnection(), new Error(`${ERROR_MESSAGES[errorMessage]} ${errorMessage}`));
      }
    });
  });

  // Real driver and sockets: a lost connection must never raise an unhandled error, which stops OIBus (the test runner reports
  // it as a failure of the test)
  describe('SouthPostgreSQL losing its connection', () => {
    const AUTHENTICATED = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0]); // AuthenticationOk
    const READY = Buffer.from([0x5a, 0, 0, 0, 5, 0x49]); // ReadyForQuery, idle

    let server: net.Server;
    let south: SouthPostgreSQLClass;
    /** The connection of the client, on the server side */
    let serverSocket: net.Socket;
    /** What the server does with the connection when it receives a query */
    let onQuery: (socket: net.Socket) => void;

    beforeEach(async () => {
      onQuery = () => undefined;
      server = net.createServer(socket => {
        serverSocket = socket;
        socket.on('error', () => undefined);
        socket.once('data', () => {
          socket.write(Buffer.concat([AUTHENTICATED, READY]));
          socket.once('data', () => onQuery(socket));
        });
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      pgExports.Client = RealClient;

      south = new SouthPostgreSQL(
        {
          id: 'southId',
          name: 'south',
          type: 'postgresql',
          description: '',
          enabled: true,
          settings: {
            host: '127.0.0.1',
            port: (server.address() as net.AddressInfo).port,
            database: 'db',
            sslMode: false,
            username: 'username',
            password: 'password',
            connectionTimeout: 1000,
            requestTimeout: 1000
          },
          groups: [],
          items: [],
          createdBy: '',
          updatedBy: '',
          createdAt: '',
          updatedAt: ''
        },
        addContentCallback,
        southCacheRepository,
        'cacheFolder'
      );
    });

    afterEach(() => {
      server.close();
    });

    const item = {
      id: 'id1',
      name: 'item1',
      settings: { query: 'SELECT 1', dateTimeFields: null }
    } as unknown as SouthConnectorItemEntity<SouthPostgreSQLItemSettings>;

    it('should reject a query whose connection is reset', async () => {
      onQuery = socket => socket.resetAndDestroy();
      await assert.rejects(south.queryData(item, '', ''), /read ECONNRESET/);
      assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['PostgreSQL connection error: read ECONNRESET']);
    });

    it('should reject a query whose connection is closed by the server', async () => {
      onQuery = socket => socket.end();
      await assert.rejects(south.queryData(item, '', ''), /Connection terminated unexpectedly/);
    });

    it('should reject a connection test whose connection is reset', async () => {
      onQuery = socket => socket.resetAndDestroy();
      await assert.rejects(south.testConnection(), /Unable to read tables in database "db"\. read ECONNRESET/);
      assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['PostgreSQL connection error: read ECONNRESET']);
    });

    it('should log the loss of a connection without a pending query', async () => {
      const client = south['createClient'](await south.createConnectionOptions());
      // Reset only once the client is connected: Windows discards what the client has not read yet
      await client.connect();
      // not once(): it would handle the error of the client
      const ended = new Promise<void>(resolve => client.once('end', () => resolve()));
      serverSocket.resetAndDestroy();
      await ended;
      await south['closeClient'](client);

      assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['PostgreSQL connection error: read ECONNRESET']);
    });
  });
});
