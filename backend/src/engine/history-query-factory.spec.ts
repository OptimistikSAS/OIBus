import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs/promises';
import testData from '../tests/utils/test-data';
import { mockModule, reloadModule, assertContains } from '../tests/utils/test-utils';
import { CONTENT_FOLDER, METADATA_FOLDER } from '../model/engine.model';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import type SouthCacheRepository from '../repository/cache/south-cache.repository';
import type CertificateRepository from '../repository/config/certificate.repository';
import type OIAnalyticsRegistrationRepository from '../repository/config/oianalytics-registration.repository';
import type CacheServiceType from '../service/cache/cache.service';
import type { NorthFileWriterSettings, NorthSettings } from '../../shared/model/north-settings.model';
import type { SouthItemSettings, SouthModbusSettings, SouthSettings } from '../../shared/model/south-settings.model';
import type { OIBusContent } from '../../shared/model/engine.model';
import type { Instant } from '../../shared/model/types';
import type { HistoryQueryItemEntity } from '../model/histor-query.model';
import type { HistoryQueryEntity } from '../model/histor-query.model';
import type { Transformer } from '../model/transformer.model';
import type {
  buildHistoryQuery as BuildHistoryQueryFn,
  initHistoryQueryCache as InitHistoryQueryCacheFn,
  createHistoryQueryOrchestrator as CreateHistoryQueryOrchestratorFn,
  deleteHistoryQueryCache as DeleteHistoryQueryCacheFn
} from './history-query-factory';

const nodeRequire = createRequire(import.meta.url);

describe('HistoryQueryFactory', () => {
  // Type-only placeholders — passed to mocked factory functions that are never actually invoked
  const mockLogger = new PinoLogger();
  const mockSouthCacheRepository = {} as SouthCacheRepository;
  const mockCertificateRepository = {} as CertificateRepository;
  const mockOIAnalyticsRegistrationRepository = {} as OIAnalyticsRegistrationRepository;
  const mockOrchestrator = {} as CacheServiceType;
  const baseFolder = '/tmp/oibus';

  let buildHistoryQuery: typeof BuildHistoryQueryFn;
  let initHistoryQueryCache: typeof InitHistoryQueryCacheFn;
  let createHistoryQueryOrchestrator: typeof CreateHistoryQueryOrchestratorFn;
  let deleteHistoryQueryCache: typeof DeleteHistoryQueryCacheFn;

  // Mutable exports objects — SUT holds references to these objects, so property mutation is picked up
  const utilsExports = { createFolder: mock.fn(async (_path: string) => undefined) };
  const northFactoryExports: Record<string, unknown> = {
    buildNorth: mock.fn(() => null),
    initNorthCache: mock.fn(async () => undefined),
    deleteNorthCache: mock.fn(async () => undefined),
    createNorthOrchestrator: mock.fn(() => null)
  };
  const southFactoryExports: Record<string, unknown> = {
    buildSouth: mock.fn(() => null),
    initSouthCache: mock.fn(async () => undefined),
    deleteSouthCache: mock.fn(async () => undefined)
  };

  // Constructor tracking for CacheService and HistoryQuery
  let cacheServiceCtorArgs: Array<unknown> | null = null;
  let historyQueryCtorCalls: Array<Array<unknown>> = [];
  let historyQueryCacheContentCalls: Array<Array<unknown>> = [];
  let MockHistoryQuery: new (...args: Array<unknown>) => object;

  before(() => {
    mockModule(nodeRequire, '../service/utils', utilsExports);

    const cacheServiceExports = {
      __esModule: true,
      default: function MockCacheService(...args: Array<unknown>) {
        cacheServiceCtorArgs = [...args];
      }
    };
    mockModule(nodeRequire, '../service/cache/cache.service', cacheServiceExports);

    MockHistoryQuery = class {
      private readonly north: { cacheContent: (...args: Array<unknown>) => Promise<void> };
      constructor(...args: Array<unknown>) {
        historyQueryCtorCalls.push([...args]);
        this.north = args[1] as { cacheContent: (...args: Array<unknown>) => Promise<void> };
      }

      // The real one waits for cache space first
      async cacheContent(...args: Array<unknown>): Promise<void> {
        historyQueryCacheContentCalls.push(args);
        await this.north.cacheContent(...args);
      }
    };
    mockModule(nodeRequire, './history-query', { __esModule: true, default: MockHistoryQuery });
    mockModule(nodeRequire, '../north/north-connector-factory', northFactoryExports);
    mockModule(nodeRequire, '../south/south-connector-factory', southFactoryExports);
    mockModule(nodeRequire, '../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => mockLogger) },
      default: class {}
    });

    const factory = reloadModule<{
      buildHistoryQuery: typeof BuildHistoryQueryFn;
      initHistoryQueryCache: typeof InitHistoryQueryCacheFn;
      createHistoryQueryOrchestrator: typeof CreateHistoryQueryOrchestratorFn;
      deleteHistoryQueryCache: typeof DeleteHistoryQueryCacheFn;
    }>(nodeRequire, './history-query-factory');
    buildHistoryQuery = factory.buildHistoryQuery;
    initHistoryQueryCache = factory.initHistoryQueryCache;
    createHistoryQueryOrchestrator = factory.createHistoryQueryOrchestrator;
    deleteHistoryQueryCache = factory.deleteHistoryQueryCache;
  });

  beforeEach(() => {
    cacheServiceCtorArgs = null;
    historyQueryCtorCalls = [];
    historyQueryCacheContentCalls = [];
    utilsExports.createFolder.mock.resetCalls();
    (northFactoryExports.buildNorth as { mock: { resetCalls(): void } }).mock.resetCalls();
    (northFactoryExports.initNorthCache as { mock: { resetCalls(): void } }).mock.resetCalls();
    (northFactoryExports.deleteNorthCache as { mock: { resetCalls(): void } }).mock.resetCalls();
    (southFactoryExports.buildSouth as { mock: { resetCalls(): void } }).mock.resetCalls();
    (southFactoryExports.initSouthCache as { mock: { resetCalls(): void } }).mock.resetCalls();
    (southFactoryExports.deleteSouthCache as { mock: { resetCalls(): void } }).mock.resetCalls();
  });

  afterEach(() => {
    mock.restoreAll();
  });

  describe('buildHistoryQuery', () => {
    const mockSettings = {
      id: 'hq-1',
      name: 'History Query 1',
      description: 'Test HQ',
      status: 'RUNNING',
      queryTimeRange: {
        startTime: testData.constants.dates.DATE_1,
        endTime: testData.constants.dates.DATE_2,
        maxReadInterval: 3600,
        readDelay: 200
      },
      southType: 'modbus',
      southSettings: { someSouthSetting: true } as unknown as SouthModbusSettings,
      northType: 'file-writer',
      northSettings: { someNorthSetting: true } as unknown as NorthFileWriterSettings,
      throttling: { maxReadInterval: 0, readDelay: 0 },
      caching: {
        trigger: {
          scanMode: { id: 'manual', name: 'Manual', description: '', cron: '' },
          numberOfElements: 100,
          numberOfFiles: 10
        },
        throttling: { runMinDelay: 1000, maxSize: 1000, maxNumberOfElements: 1000 },
        error: { retryInterval: 5000, retryCount: 3, retentionDuration: 86400 },
        archive: { enabled: true, retentionDuration: 604800 }
      },
      items: [],
      northTransformers: [{ id: 't1', transformer: {} as Transformer, options: {}, inputType: 'time-values', items: [] }]
    } as unknown as HistoryQueryEntity<SouthSettings, NorthSettings, SouthItemSettings>;

    const mockNorthConnector = { cacheContent: mock.fn() };
    const mockSouthConnector = {};

    beforeEach(() => {
      northFactoryExports.buildNorth = mock.fn(() => mockNorthConnector);
      southFactoryExports.buildSouth = mock.fn(() => mockSouthConnector);
      mockNorthConnector.cacheContent = mock.fn();
    });

    it('should build north and south connectors and return HistoryQuery instance', () => {
      const mockAddContent = mock.fn(
        async (
          _southId: string,
          _data: OIBusContent,
          _queryTime: Instant,
          _items: Array<HistoryQueryItemEntity<SouthItemSettings>>
        ): Promise<void> => undefined
      );
      const result = buildHistoryQuery(
        mockSettings,
        mockAddContent,
        baseFolder,
        mockSouthCacheRepository,
        mockCertificateRepository,
        mockOIAnalyticsRegistrationRepository,
        mockOrchestrator
      );

      // Verify buildNorth args
      const buildNorthMock = northFactoryExports.buildNorth as { mock: { calls: Array<{ arguments: Array<unknown> }> } };
      assert.strictEqual(buildNorthMock.mock.calls.length, 1);
      const northArg = buildNorthMock.mock.calls[0].arguments[0] as Record<string, unknown>;
      assertContains(northArg, {
        id: mockSettings.id,
        name: mockSettings.name,
        enabled: true,
        type: mockSettings.northType,
        settings: mockSettings.northSettings,
        caching: mockSettings.caching
      });
      assert.ok(
        (northArg.transformers as Array<{ id: string }>).some(t => t.id === 't1'),
        'transformers should contain entry with id "t1"'
      );
      assert.strictEqual(buildNorthMock.mock.calls[0].arguments[1], mockCertificateRepository);
      assert.strictEqual(buildNorthMock.mock.calls[0].arguments[2], mockOIAnalyticsRegistrationRepository);
      assert.strictEqual(buildNorthMock.mock.calls[0].arguments[3], mockOrchestrator);

      // Verify buildSouth args
      const buildSouthMock = southFactoryExports.buildSouth as { mock: { calls: Array<{ arguments: Array<unknown> }> } };
      assert.strictEqual(buildSouthMock.mock.calls.length, 1);
      const southArg = buildSouthMock.mock.calls[0].arguments[0] as Record<string, unknown>;
      assertContains(southArg, {
        id: mockSettings.id,
        name: mockSettings.name,
        enabled: true,
        type: mockSettings.southType,
        settings: mockSettings.southSettings,
        items: []
      });
      assert.strictEqual(
        typeof buildSouthMock.mock.calls[0].arguments[1],
        'function',
        'second arg to buildSouth should be addContent callback'
      );
      assert.deepStrictEqual(
        buildSouthMock.mock.calls[0].arguments[2],
        path.join(baseFolder, 'cache', `history-${mockSettings.id}`, 'south')
      );
      assert.strictEqual(buildSouthMock.mock.calls[0].arguments[3], mockSouthCacheRepository);
      assert.strictEqual(buildSouthMock.mock.calls[0].arguments[4], mockCertificateRepository);
      assert.strictEqual(buildSouthMock.mock.calls[0].arguments[5], mockOIAnalyticsRegistrationRepository);

      // Verify HistoryQuery constructor call and result type
      assert.strictEqual(historyQueryCtorCalls.length, 1);
      assert.deepStrictEqual(historyQueryCtorCalls[0], [mockSettings, mockNorthConnector, mockSouthConnector]);
      assert.ok(result instanceof MockHistoryQuery);
    });

    it('should handle north caching callback inside south connector', async () => {
      const mockAddContent = mock.fn(
        async (
          _southId: string,
          _data: OIBusContent,
          _queryTime: Instant,
          _items: Array<HistoryQueryItemEntity<SouthItemSettings>>
        ): Promise<void> => undefined
      );
      buildHistoryQuery(
        mockSettings,
        mockAddContent,
        baseFolder,
        mockSouthCacheRepository,
        mockCertificateRepository,
        mockOIAnalyticsRegistrationRepository,
        mockOrchestrator
      );

      const buildSouthMock = southFactoryExports.buildSouth as { mock: { calls: Array<{ arguments: Array<unknown> }> } };
      const southCallback = buildSouthMock.mock.calls[0].arguments[1] as (
        southId: string,
        data: unknown,
        queryTime: string,
        itemIds: Array<unknown>
      ) => Promise<void>;
      assert.strictEqual(typeof southCallback, 'function');

      const mockData = { type: 'data' };
      const mockQueryTime = '2023-01-01';
      const mockItemIds = ['item1'];

      await southCallback('southId', mockData, mockQueryTime, mockItemIds);

      // Through the history query, which waits for cache space instead of letting the north drop the content
      assert.strictEqual(historyQueryCacheContentCalls.length, 1);
      assert.strictEqual(mockNorthConnector.cacheContent.mock.calls.length, 1);
      assert.deepStrictEqual(mockNorthConnector.cacheContent.mock.calls[0].arguments, [
        mockData,
        {
          source: 'south',
          southId: mockSettings.id,
          southName: mockSettings.name,
          queryTime: mockQueryTime,
          queryStartTime: undefined,
          queryEndTime: undefined,
          items: mockItemIds
        }
      ]);
    });

    it('should forward the queried interval bounds to the north caching callback', async () => {
      const mockAddContent = mock.fn(
        async (
          _southId: string,
          _data: OIBusContent,
          _queryTime: Instant,
          _items: Array<HistoryQueryItemEntity<SouthItemSettings>>
        ): Promise<void> => undefined
      );
      buildHistoryQuery(
        mockSettings,
        mockAddContent,
        baseFolder,
        mockSouthCacheRepository,
        mockCertificateRepository,
        mockOIAnalyticsRegistrationRepository,
        mockOrchestrator
      );

      const buildSouthMock = southFactoryExports.buildSouth as { mock: { calls: Array<{ arguments: Array<unknown> }> } };
      const southCallback = buildSouthMock.mock.calls[0].arguments[1] as (
        southId: string,
        data: unknown,
        queryTime: string,
        items: Array<unknown>,
        queryStartTime?: string | null,
        queryEndTime?: string | null
      ) => Promise<void>;

      const mockData = { type: 'data' };
      const mockQueryTime = '2023-01-01';
      const mockItemIds = ['item1'];

      await southCallback('southId', mockData, mockQueryTime, mockItemIds, '2023-01-01T00:00:00.000Z', '2023-01-01T01:00:00.000Z');

      assert.deepStrictEqual(mockNorthConnector.cacheContent.mock.calls[0].arguments, [
        mockData,
        {
          source: 'south',
          southId: mockSettings.id,
          southName: mockSettings.name,
          queryTime: mockQueryTime,
          queryStartTime: '2023-01-01T00:00:00.000Z',
          queryEndTime: '2023-01-01T01:00:00.000Z',
          items: mockItemIds
        }
      ]);
    });
  });

  describe('initHistoryQueryCache', () => {
    const id = 'hq-1';
    let rmMock: ReturnType<typeof mock.fn>;

    beforeEach(() => {
      rmMock = mock.method(
        fs,
        'rm',
        mock.fn(async () => undefined)
      );
    });

    afterEach(() => {
      rmMock.mock.restore();
    });

    it('should empty the south tmp folder, left with the files of an interrupted run', async () => {
      await initHistoryQueryCache(id, 'file-writer', 'modbus', baseFolder);

      const tmpFolder = path.join(baseFolder, 'cache', `history-${id}`, 'south', 'tmp');
      assert.deepStrictEqual(
        rmMock.mock.calls.map(c => c.arguments),
        [[tmpFolder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }]]
      );
      assert.ok(utilsExports.createFolder.mock.calls.some(c => c.arguments[0] === tmpFolder));
    });

    it('should create the folders even when the south tmp folder cannot be emptied', async () => {
      rmMock.mock.mockImplementation(async () => {
        throw new Error('EBUSY');
      });

      await initHistoryQueryCache(id, 'file-writer', 'modbus', baseFolder);

      assert.ok(
        utilsExports.createFolder.mock.calls.some(c => c.arguments[0] === path.join(baseFolder, 'cache', `history-${id}`, 'south', 'tmp'))
      );
    });

    it('should create all necessary folders for standard types', async () => {
      await initHistoryQueryCache(id, 'file-writer', 'modbus', baseFolder);

      const historyPath = `history-${id}`;
      const calledPaths = utilsExports.createFolder.mock.calls.map(c => c.arguments[0] as string);

      // North cache folders
      assert.ok(calledPaths.includes(path.join(baseFolder, 'cache', historyPath, 'north')));
      assert.ok(calledPaths.includes(path.join(baseFolder, 'cache', historyPath, 'north', METADATA_FOLDER)));
      assert.ok(calledPaths.includes(path.join(baseFolder, 'cache', historyPath, 'north', CONTENT_FOLDER)));
      assert.ok(calledPaths.includes(path.join(baseFolder, 'cache', historyPath, 'north', 'tmp')));

      // North error folders
      assert.ok(calledPaths.includes(path.join(baseFolder, 'error', historyPath, 'north')));
      assert.ok(calledPaths.includes(path.join(baseFolder, 'error', historyPath, 'north', METADATA_FOLDER)));
      assert.ok(calledPaths.includes(path.join(baseFolder, 'error', historyPath, 'north', CONTENT_FOLDER)));

      // North archive folders
      assert.ok(calledPaths.includes(path.join(baseFolder, 'archive', historyPath, 'north')));
      assert.ok(calledPaths.includes(path.join(baseFolder, 'archive', historyPath, 'north', METADATA_FOLDER)));
      assert.ok(calledPaths.includes(path.join(baseFolder, 'archive', historyPath, 'north', CONTENT_FOLDER)));

      // South cache folders
      assert.ok(calledPaths.includes(path.join(baseFolder, 'cache', historyPath, 'south')));
      assert.ok(calledPaths.includes(path.join(baseFolder, 'cache', historyPath, 'south', 'tmp')));

      // OPCUA-specific folders must NOT be created for non-opcua types
      assert.ok(!calledPaths.includes(path.join(baseFolder, 'cache', historyPath, 'north', 'opcua')));
      assert.ok(!calledPaths.includes(path.join(baseFolder, 'cache', historyPath, 'south', 'opcua')));
    });

    it('should create opcua specific folders if types are opcua', async () => {
      await initHistoryQueryCache(id, 'opcua', 'opcua', baseFolder);

      const historyPath = `history-${id}`;
      const calledPaths = utilsExports.createFolder.mock.calls.map(c => c.arguments[0] as string);

      assert.ok(calledPaths.includes(path.join(baseFolder, 'cache', historyPath, 'north', 'opcua')));
      assert.ok(calledPaths.includes(path.join(baseFolder, 'cache', historyPath, 'south', 'opcua')));
    });
  });

  describe('createHistoryQueryOrchestrator', () => {
    it('should instantiate CacheService with correct paths', () => {
      const id = 'hq-1';
      createHistoryQueryOrchestrator(baseFolder, id, 'test-name');

      const historyPath = `history-${id}`;
      assert.ok(cacheServiceCtorArgs !== null, 'CacheService constructor should have been called');
      const [, cachePath, errorPath, archivePath] = cacheServiceCtorArgs!;
      assert.strictEqual(cachePath, path.join(baseFolder, 'cache', historyPath, 'north'));
      assert.strictEqual(errorPath, path.join(baseFolder, 'error', historyPath, 'north'));
      assert.strictEqual(archivePath, path.join(baseFolder, 'archive', historyPath, 'north'));
    });
  });

  describe('deleteHistoryQueryCache', () => {
    it('should remove all history cache folders', async () => {
      const rmMock = mock.method(
        fs,
        'rm',
        mock.fn(async () => undefined)
      );
      const id = 'hq-1';
      await deleteHistoryQueryCache(id, baseFolder);

      const historyPath = `history-${id}`;
      assert.strictEqual(rmMock.mock.calls.length, 3);
      assert.deepStrictEqual(
        rmMock.mock.calls.map(c => [c.arguments[0], c.arguments[1]]),
        [
          [path.join(baseFolder, 'cache', historyPath), { recursive: true, force: true }],
          [path.join(baseFolder, 'error', historyPath), { recursive: true, force: true }],
          [path.join(baseFolder, 'archive', historyPath), { recursive: true, force: true }]
        ]
      );
    });
  });
});
