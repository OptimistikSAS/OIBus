import assert from 'node:assert/strict';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import { DateTime } from 'luxon';

import type { OIBusContent } from '../../shared/model/common/content.model';
import type { NorthSettings } from '../../shared/model/connector/north-settings.model';
import type { SouthItemSettings, SouthSettings } from '../../shared/model/connector/south-settings.model';
import type { CacheContentUpdateCommand, CacheSearchParam, HistoryQueryMetrics } from '../../shared/model/domain/engine.model';

import type { ConfigurationWorkflowEntity } from '../model/configuration-workflow.model';
import type { HistoryQueryEntity, HistoryQueryEntityLight } from '../model/histor-query.model';
import type { HistoryQueryPeriodCounters, NorthPeriodCounters, SouthPeriodCounters } from '../model/metrics-history.model';
import type { NorthConnectorEntity, NorthConnectorEntityLight } from '../model/north-connector.model';
import type { ScanMode } from '../model/scan-mode.model';
import type { SouthConnectorEntity, SouthConnectorEntityLight } from '../model/south-connector.model';
import type { QueuedContent } from '../north/north-connector';
import type SouthCacheRepository from '../repository/cache/south-cache.repository';
import type ConfigurationWorkflowRepository from '../repository/config/configuration-workflow.repository';
import type HistoryQueryRepository from '../repository/config/history-query.repository';
import type NorthConnectorRepository from '../repository/config/north-connector.repository';
import type OIAnalyticsRegistrationRepository from '../repository/config/oianalytics-registration.repository';
import type ScanModeRepository from '../repository/config/scan-mode.repository';
import type SouthConnectorRepository from '../repository/config/south-connector.repository';
import type HistoryQueryMetricsRepository from '../repository/metrics/history-query-metrics.repository';
import type NorthConnectorMetricsRepository from '../repository/metrics/north-connector-metrics.repository';
import type SouthConnectorMetricsRepository from '../repository/metrics/south-connector-metrics.repository';
import type CacheService from '../service/cache/cache.service';
import type CertificateService from '../service/certificate.service';
import type HistoryQueryMetricsService from '../service/metrics/history-query-metrics.service';
import type NorthConnectorMetricsService from '../service/metrics/north-connector-metrics.service';
import type SouthConnectorMetricsService from '../service/metrics/south-connector-metrics.service';
import type OIAnalyticsMessageService from '../service/oia/oianalytics-message.service';
import HistoryQueryMock from '../tests/__mocks__/history-query.mock';
import NorthConnectorMock from '../tests/__mocks__/north-connector.mock';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import SouthConnectorMock from '../tests/__mocks__/south-connector.mock';
import testData from '../tests/utils/test-data';
import { createMock, flushPromises, type Mocked, mockModule, reloadModule } from '../tests/utils/test-utils';
import type * as ContentQueue from './content-queue';
import type DataStreamEngineType from './data-stream-engine';

const nodeRequire = require;

// Fresh per test: the module mocks below return them through closures
let logger: PinoLogger;
let cronJob: { stop: ReturnType<typeof mock.fn> };
let northConnectorMetricsService: Mocked<NorthConnectorMetricsService>;
let southConnectorMetricsService: Mocked<SouthConnectorMetricsService>;
let historyQueryMetricsService: Mocked<HistoryQueryMetricsService>;
let mockedNorth1: NorthConnectorMock;
let mockedNorth2: NorthConnectorMock;
let mockedSouth1: SouthConnectorMock;
let mockedSouth2: SouthConnectorMock;
let mockedHistoryQuery1: HistoryQueryMock;
let mockedHistoryQuery2: HistoryQueryMock;

/** The mock built for the entity of the given id, or null when the id is unknown */
const byId = <T>(id: string, entities: Array<{ id: string }>, mocks: Array<T>): T | null =>
  mocks[entities.findIndex(entity => entity.id === id)] ?? null;

// The SUT keeps references to these exports objects: their functions are replaced in place in beforeEach
const createModuleMocks = () => ({
  north: {
    buildNorth: mock.fn((conf: { id: string }) => byId(conf.id, testData.north.list, [mockedNorth1, mockedNorth2])),
    createNorthOrchestrator: mock.fn(() => ({})),
    deleteNorthCache: mock.fn(),
    initNorthCache: mock.fn(async (..._args: Array<unknown>): Promise<void> => undefined)
  },
  south: {
    buildSouth: mock.fn((conf: { id: string }) => byId(conf.id, testData.south.list, [mockedSouth1, mockedSouth2])),
    deleteSouthCache: mock.fn(),
    initSouthCache: mock.fn()
  },
  history: {
    buildHistoryQuery: mock.fn((conf: { id: string }) =>
      byId(conf.id, testData.historyQueries.list, [mockedHistoryQuery1, mockedHistoryQuery2])
    ),
    createHistoryQueryOrchestrator: mock.fn(() => ({})),
    deleteHistoryQueryCache: mock.fn(),
    initHistoryQueryCache: mock.fn(async (..._args: Array<unknown>): Promise<void> => undefined)
  },
  // The folder of the queued files is never touched
  contentQueue: {
    ...(nodeRequire('./content-queue') as typeof ContentQueue),
    initContentQueueFolder: mock.fn(async (_folder: string, _logger: unknown): Promise<void> => undefined),
    keepQueuedFile: mock.fn(async (_filePath: string, _folder: string) => ({ path: '/data/cache/queue/kept-file.csv', size: 1234 })),
    releaseQueuedFileAfter: mock.fn((_keptFile: string, _count: number, _logger: unknown) => releaseQueuedFile)
  },
  // Scan-mode crons never start a real timer
  cron: {
    CronJob: mock.fn(function (_cron: string, _onTick: () => void) {
      return cronJob;
    })
  }
});
let releaseQueuedFile: ReturnType<typeof mock.fn<() => void>>;
const mocks = createModuleMocks();

let northConnectorRepository: Mocked<NorthConnectorRepository>;
let southConnectorRepository: Mocked<SouthConnectorRepository>;
let historyQueryRepository: Mocked<HistoryQueryRepository>;
let oianalyticsMessageService: Mocked<OIAnalyticsMessageService>;
let certificateService: Mocked<CertificateService>;
let scanModeRepository: Mocked<ScanModeRepository>;
let configurationWorkflowRepository: Mocked<ConfigurationWorkflowRepository>;

let DataStreamEngine: typeof DataStreamEngineType;
let engine: DataStreamEngineType;

const northList: Array<NorthConnectorEntityLight> = testData.north.list;
const southList: Array<SouthConnectorEntityLight> = testData.south.list.slice(0, 2);
const historyList: Array<HistoryQueryEntityLight> = testData.historyQueries.listLight;

const idleSouthCounters: SouthPeriodCounters = {
  valuesRetrieved: 0,
  filesRetrieved: 0,
  runCount: 0,
  runFailures: 0,
  runDurationMax: null,
  lastRetrieval: null,
  newestValueTimestamp: null,
  disconnections: 0,
  connectedDuration: 0
};
const idleNorthCounters: NorthPeriodCounters = {
  runCount: 0,
  runDurationMax: null,
  contentsSent: 0,
  elementsSent: 0,
  bytesSent: 0,
  sendFailures: 0,
  contentsArchived: 0,
  deliveryDelayCount: 0,
  deliveryDelayAverage: null,
  deliveryDelayMax: null,
  disconnections: 0,
  connectedDuration: 0
};

const idleHistoryQueryCounters: HistoryQueryPeriodCounters = {
  running: false,
  progress: null,
  valuesRetrieved: 0,
  filesRetrieved: 0,
  newestValueTimestamp: null,
  southDisconnections: 0,
  northDisconnections: 0,
  northRunCount: 0,
  northRunDurationMax: null,
  contentsSent: 0,
  elementsSent: 0,
  bytesSent: 0,
  sendFailures: 0,
  contentsArchived: 0,
  deliveryDelayCount: 0,
  deliveryDelayAverage: null,
  deliveryDelayMax: null
};

const loggedError = (text: string) => logger.error.mock.calls.some(c => String(c.arguments[0]).includes(text));
const givenScanModes = (...scanModes: Array<ScanMode>) => scanModeRepository.findAll.mock.mockImplementation(() => scanModes);
const fireCron = () => mocks.cron.CronJob.mock.calls[0].arguments[1]();

before(() => {
  mockModule(nodeRequire, 'cron', mocks.cron);
  mockModule(nodeRequire, '../service/http-request.utils', { clearProxyAgentCache: mock.fn(), resetDefaultAgents: mock.fn() });
  mockModule(nodeRequire, '../service/metrics/north-connector-metrics.service', {
    __esModule: true,
    default: function () {
      return northConnectorMetricsService;
    }
  });
  mockModule(nodeRequire, '../service/metrics/south-connector-metrics.service', {
    __esModule: true,
    default: function () {
      return southConnectorMetricsService;
    }
  });
  mockModule(nodeRequire, '../service/metrics/history-query-metrics.service', {
    __esModule: true,
    default: function () {
      return historyQueryMetricsService;
    }
  });
  mockModule(nodeRequire, '../north/north-connector-factory', mocks.north);
  mockModule(nodeRequire, '../south/south-connector-factory', mocks.south);
  mockModule(nodeRequire, './history-query-factory', mocks.history);
  mockModule(nodeRequire, './content-queue', mocks.contentQueue);
  mockModule(nodeRequire, '../service/logger/logger.service', {
    loggerService: { createChildLogger: () => logger },
    default: class {}
  });

  DataStreamEngine = reloadModule<{ default: typeof DataStreamEngineType }>(nodeRequire, './data-stream-engine').default;
});

describe('DataStreamEngine', () => {
  beforeEach(() => {
    mock.timers.enable({ apis: ['Date', 'setInterval'], now: new Date(testData.constants.dates.FAKE_NOW) });

    logger = new PinoLogger();
    cronJob = { stop: mock.fn() };
    releaseQueuedFile = mock.fn<() => void>();
    const fresh = createModuleMocks();
    Object.assign(mocks.north, fresh.north);
    Object.assign(mocks.south, fresh.south);
    Object.assign(mocks.history, fresh.history);
    Object.assign(mocks.cron, fresh.cron);
    Object.assign(mocks.contentQueue, fresh.contentQueue);

    northConnectorMetricsService = createMock<NorthConnectorMetricsService>({ takePeriodCounters: () => idleNorthCounters });
    southConnectorMetricsService = createMock<SouthConnectorMetricsService>({ takePeriodCounters: () => idleSouthCounters });
    historyQueryMetricsService = createMock<HistoryQueryMetricsService>({
      metrics: { north: {} } as HistoryQueryMetrics,
      takePeriodCounters: () => idleHistoryQueryCounters
    });

    mockedNorth1 = new NorthConnectorMock(testData.north.list[0]);
    mockedNorth2 = new NorthConnectorMock(testData.north.list[1]);
    mockedSouth1 = new SouthConnectorMock(testData.south.list[0]);
    mockedSouth2 = new SouthConnectorMock(testData.south.list[1]);
    mockedHistoryQuery1 = new HistoryQueryMock(testData.historyQueries.list[0]);
    mockedHistoryQuery2 = new HistoryQueryMock(testData.historyQueries.list[1]);

    northConnectorRepository = createMock<NorthConnectorRepository>({
      findNorthById: id => testData.north.list.find(el => el.id === id) ?? null
    });
    southConnectorRepository = createMock<SouthConnectorRepository>({
      findSouthById: id => testData.south.list.find(el => el.id === id) ?? null
    });
    historyQueryRepository = createMock<HistoryQueryRepository>({
      findHistoryById: id => testData.historyQueries.list.find(el => el.id === id) ?? null
    });
    oianalyticsMessageService = createMock<OIAnalyticsMessageService>();
    certificateService = createMock<CertificateService>();
    scanModeRepository = createMock<ScanModeRepository>({ findAll: () => [] });
    configurationWorkflowRepository = createMock<ConfigurationWorkflowRepository>({ findBySouthId: () => [] });

    engine = new DataStreamEngine(
      northConnectorRepository,
      createMock<NorthConnectorMetricsRepository>(),
      southConnectorRepository,
      createMock<SouthConnectorMetricsRepository>(),
      historyQueryRepository,
      createMock<HistoryQueryMetricsRepository>(),
      createMock<SouthCacheRepository>(),
      certificateService,
      createMock<OIAnalyticsRegistrationRepository>(),
      oianalyticsMessageService,
      scanModeRepository,
      configurationWorkflowRepository
    );
  });

  afterEach(() => {
    mock.timers.reset();
  });

  describe('Lifecycle (Start/Stop)', () => {
    it('should empty the folder of the queued files at startup', async () => {
      await engine.start([], [], []);

      assert.deepStrictEqual(mocks.contentQueue.initContentQueueFolder.mock.calls[0].arguments, [
        path.join(path.resolve('./'), 'cache', 'queue'),
        logger
      ]);
    });

    it('should start even when the folder of the queued files cannot be prepared', async () => {
      mocks.contentQueue.initContentQueueFolder.mock.mockImplementation(async () => {
        throw new Error('permission denied');
      });

      await engine.start([], [], []);

      assert.ok(loggedError('Could not prepare the folder of the files waiting to be cached: permission denied'));
      assert.ok(logger.info.mock.calls.some(c => c.arguments[0] === 'OIBus engine started'));
    });

    it('should cache the queued content while the Souths stop, then stop the Norths', async () => {
      await engine.start(northList, southList, []);
      const events: Array<string> = [];
      let stopSouth!: () => void;
      mockedSouth1.stop.mock.mockImplementation(
        () =>
          new Promise<void>(resolve => {
            stopSouth = () => {
              events.push('south stopped');
              resolve();
            };
          })
      );
      const flush = mock.method(mockedNorth1, 'flushCacheQueue', async (timeout: number) => {
        events.push(`queue flushed within ${timeout} ms`);
      });
      mockedNorth1.stop.mock.mockImplementation(async () => {
        events.push('north stopped');
      });

      const stopping = engine.stop();
      await flushPromises();
      // Flushed while the South stops, the Norths not stopped yet
      assert.deepStrictEqual(events, ['queue flushed within 5000 ms']);

      mock.timers.tick(2000);
      stopSouth();
      await stopping;

      // Then what the South queued while stopping, within what is left of the 5 s
      assert.deepStrictEqual(events, ['queue flushed within 5000 ms', 'south stopped', 'queue flushed within 3000 ms', 'north stopped']);
      assert.strictEqual(flush.mock.calls.length, 2);
    });

    it('should start and stop successfully', async () => {
      // Replace engine methods to inject errors the first time
      engine.createNorth = mock.fn(async () => {
        throw new Error('north creation error');
      });
      engine.createSouth = mock.fn(async () => {
        throw new Error('south creation error');
      });
      engine.createHistoryQuery = mock.fn(async () => {
        throw new Error('history creation error');
      });

      await engine.start([northList[0]], [southList[0]], [historyList[0]]);

      assert.ok(
        loggedError(
          `Error while creating North connector "${northList[0].name}" of type "${northList[0].type}" (${northList[0].id}): north creation error`
        )
      );
      assert.ok(
        loggedError(
          `Error while creating South connector "${southList[0].name}" of type "${southList[0].type}" (${southList[0].id}): south creation error`
        )
      );
      assert.ok(
        loggedError(
          `Error while creating History query "${historyList[0].name}" of South type "${historyList[0].southType}" and North type "${historyList[0].northType}" (${historyList[0].id}): history creation error`
        )
      );

      // Manually inject connectors so stop() has something to stop
      engine['northConnectors'].set(northList[0].id, { north: mockedNorth1, metrics: northConnectorMetricsService });
      engine['southConnectors'].set(southList[0].id, { south: mockedSouth1, metrics: southConnectorMetricsService });
      engine['historyQueries'].set(historyList[0].id, { historyQuery: mockedHistoryQuery1, metrics: historyQueryMetricsService });

      engine.stopSouth = mock.fn(async () => {
        throw new Error('south stop error');
      });
      engine.stopNorth = mock.fn(async () => {
        throw new Error('north stop error');
      });
      engine.stopHistoryQuery = mock.fn(async () => {
        throw new Error('history stop error');
      });

      await engine.stop();

      assert.ok(loggedError(`Error while stopping North "${northList[0].id}": north stop error`));
      assert.ok(loggedError(`Error while stopping South "${southList[0].id}": south stop error`));
      assert.ok(loggedError(`Error while stopping History query "${historyList[0].id}": history stop error`));
    });

    it('should properly manage entity creation errors', async () => {
      // Connectors 2 fail to start
      mockedNorth2.start = mock.fn(async () => {
        throw new Error('North error');
      });
      mockedSouth2.start = mock.fn(async () => {
        throw new Error('South error');
      });
      mockedHistoryQuery2.start = mock.fn(async () => {
        throw new Error('History error');
      });

      await engine.start(northList, southList, historyList);

      assert.ok(logger.info.mock.calls.some(c => c.arguments[0] === 'OIBus engine started'));
      assert.strictEqual(logger.error.mock.calls.length, 3); // 3 start failures

      assert.strictEqual(mocks.north.initNorthCache.mock.calls.length, 2);
      assert.strictEqual(mocks.south.initSouthCache.mock.calls.length, 2);
      assert.strictEqual(mocks.history.initHistoryQueryCache.mock.calls.length, 2);

      await engine.stop();

      assert.strictEqual(mockedNorth1.stop.mock.calls.length, 1);
      assert.strictEqual(mockedSouth1.stop.mock.calls.length, 1);
      assert.strictEqual(mockedHistoryQuery1.stop.mock.calls.length, 1);
    });
  });

  describe('Connectors Creation', () => {
    it('should create OPCUA connectors and history queries', async () => {
      const northConfig: NorthConnectorEntity<NorthSettings> = { ...testData.north.list[0], type: 'opcua' };
      const southConfig: SouthConnectorEntity<SouthSettings, SouthItemSettings> = { ...testData.south.list[0], type: 'opcua' };
      const historyConfig: HistoryQueryEntity<SouthSettings, NorthSettings, SouthItemSettings> = {
        ...testData.historyQueries.list[0],
        southType: 'opcua',
        northType: 'opcua'
      };
      northConnectorRepository.findNorthById.mock.mockImplementation(() => northConfig);
      southConnectorRepository.findSouthById.mock.mockImplementation(() => southConfig);
      historyQueryRepository.findHistoryById.mock.mockImplementation(() => historyConfig);

      await engine.createNorth(northConfig.id);
      await engine.createSouth(southConfig.id);
      await engine.createHistoryQuery(historyConfig.id);

      assert.strictEqual(mocks.north.initNorthCache.mock.calls.length, 1);
      assert.strictEqual(mocks.north.initNorthCache.mock.calls[0].arguments[0], northConfig.id);
      assert.strictEqual(mocks.north.initNorthCache.mock.calls[0].arguments[1], 'opcua');

      assert.strictEqual(mocks.south.initSouthCache.mock.calls.length, 1);
      assert.strictEqual(mocks.south.initSouthCache.mock.calls[0].arguments[0], southConfig.id);
      assert.strictEqual(mocks.south.initSouthCache.mock.calls[0].arguments[1], 'opcua');

      assert.strictEqual(mocks.history.initHistoryQueryCache.mock.calls.length, 1);
      assert.strictEqual(mocks.history.initHistoryQueryCache.mock.calls[0].arguments[0], historyConfig.id);
      assert.strictEqual(mocks.history.initHistoryQueryCache.mock.calls[0].arguments[1], 'opcua');
      assert.strictEqual(mocks.history.initHistoryQueryCache.mock.calls[0].arguments[2], 'opcua');
    });

    it('should register the connectors whose cache cannot be prepared, so that they can still be managed', async () => {
      const north = testData.north.list[0];
      const history = testData.historyQueries.list[0];
      northConnectorRepository.findNorthById.mock.mockImplementation(() => north);
      historyQueryRepository.findHistoryById.mock.mockImplementation(() => history);
      mocks.north.initNorthCache.mock.mockImplementation(async () => {
        throw new Error('database disk image is malformed');
      });
      mocks.history.initHistoryQueryCache.mock.mockImplementation(async () => {
        throw new Error('database disk image is malformed');
      });

      await engine.createNorth(north.id);
      await engine.createHistoryQuery(history.id);

      assert.strictEqual(engine.getNorth(north.id).north, mockedNorth1);
      assert.strictEqual(engine.getHistoryQuery(history.id).historyQuery, mockedHistoryQuery1);
      assert.deepStrictEqual(
        logger.error.mock.calls.map(call => call.arguments[0]),
        [
          `Could not prepare the cache of North "${north.name}" (${north.id}): database disk image is malformed`,
          `Could not prepare the cache of History query "${history.name}" (${history.id}): database disk image is malformed`
        ]
      );
    });

    it('should clean up old metrics when recreating connectors', async () => {
      // Create first time
      await engine.createNorth(testData.north.list[0].id);
      await engine.createSouth(testData.south.list[0].id);
      await engine.createHistoryQuery(testData.historyQueries.list[0].id);

      assert.strictEqual(northConnectorMetricsService.destroy.mock.calls.length, 0);

      // Create second time (should destroy old metrics)
      await engine.createNorth(testData.north.list[0].id);
      await engine.createSouth(testData.south.list[0].id);
      await engine.createHistoryQuery(testData.historyQueries.list[0].id);

      assert.strictEqual(northConnectorMetricsService.destroy.mock.calls.length, 1);
      assert.strictEqual(southConnectorMetricsService.destroy.mock.calls.length, 1);
      assert.strictEqual(historyQueryMetricsService.destroy.mock.calls.length, 1);
    });
  });

  describe('North Connector Management', () => {
    beforeEach(async () => {
      await engine.start(northList, [], []);
    });

    it('should get all north metrics', () => {
      const metrics = engine.getAllNorthMetrics();
      assert.ok(testData.north.list[0].id in metrics);
      assert.ok(testData.north.list[1].id in metrics);
    });

    it('should reload north connector', async () => {
      const northEntity = testData.north.list[0];
      const spyStop = mock.method(engine, 'stopNorth');
      const spyStart = mock.method(engine, 'startNorth');

      await engine.reloadNorth(northEntity);

      assert.strictEqual(spyStop.mock.calls.length, 1);
      assert.deepStrictEqual(spyStop.mock.calls[0].arguments, [northEntity.id]);
      assert.strictEqual(spyStart.mock.calls.length, 1);
      assert.deepStrictEqual(spyStart.mock.calls[0].arguments, [northEntity.id]);
      assert.strictEqual(mockedNorth1.refreshLogger.mock.calls.length, 1);
    });

    it('should delete north connector', async () => {
      const spyStop = mock.method(engine, 'stopNorth');
      await engine.deleteNorth(testData.north.list[0]);

      assert.strictEqual(spyStop.mock.calls.length, 1);
      // Nothing queued is cached any more, and its cache is closed for good, before its folder is removed
      assert.strictEqual(
        mockedNorth1.queueContent({
          data: { type: 'record-list', content: [] },
          source: { source: 'test' },
          size: 0,
          fileSize: 0,
          done: () => undefined
        }),
        false
      );
      assert.strictEqual(mockedNorth1.disposeCache.mock.calls.length, 1);
      assert.strictEqual(mocks.north.deleteNorthCache.mock.calls.length, 1);
      assert.strictEqual(northConnectorMetricsService.destroy.mock.calls.length, 1);
      assert.throws(() => engine.getNorth(testData.north.list[0].id));
    });

    it('should reset north metrics', () => {
      engine.resetNorthMetrics(testData.north.list[0].id);
      assert.strictEqual(northConnectorMetricsService.resetMetrics.mock.calls.length, 1);
    });

    it('should add external content (API)', async () => {
      mockedNorth1.isEnabled.mock.mockImplementation(() => true);
      const mockContent: OIBusContent = { type: 'file', filePath: 'file' };
      await engine.addExternalContent(testData.north.list[0].id, 'dataSourceId', mockContent);

      assert.strictEqual(mockedNorth1.cacheContent.mock.calls.length, 1);
      assert.deepStrictEqual(mockedNorth1.cacheContent.mock.calls[0].arguments, [
        mockContent,
        { source: 'oibus-api', dataSourceId: 'dataSourceId' }
      ]);
    });

    it('should not add external content (API) when disabled', async () => {
      mockedNorth1.isEnabled.mock.mockImplementation(() => false);
      const mockContent: OIBusContent = { type: 'file', filePath: 'file' };
      await engine.addExternalContent(testData.north.list[0].id, 'dataSourceId', mockContent);

      assert.strictEqual(mockedNorth1.cacheContent.mock.calls.length, 0);
    });

    it('should update north configuration', () => {
      const updatedConfiguration = { ...testData.north.list[0], name: 'updated north' };
      northConnectorRepository.findNorthById.mock.mockImplementation(() => updatedConfiguration);
      // start() in beforeEach already looked both norths up: only count the calls made from here
      const callsBefore = northConnectorRepository.findNorthById.mock.callCount();

      engine.updateNorthConfiguration(testData.north.list[0].id);

      const calls = northConnectorRepository.findNorthById.mock.calls.slice(callsBefore);
      assert.strictEqual(calls.length, 1);
      assert.deepStrictEqual(calls[0].arguments, [testData.north.list[0].id]);
      assert.strictEqual(mockedNorth1.connectorConfiguration, updatedConfiguration);
    });

    it('should update north transformer by south id', () => {
      const northConfig = {
        ...testData.north.list[0],
        transformers: [{ source: { type: 'south', south: { id: 'south-1' } } }]
      } as NorthConnectorEntity<NorthSettings>;
      northConnectorRepository.findNorthById.mock.mockImplementation(() => northConfig);
      mockedNorth1.connectorConfiguration = northConfig;
      // start() in beforeEach already looked both norths up: only count the calls made from here
      const callsBefore = northConnectorRepository.findNorthById.mock.callCount();

      engine.updateNorthTransformerBySouth('south-1');

      const calls = northConnectorRepository.findNorthById.mock.calls.slice(callsBefore);
      assert.strictEqual(calls.length, 1);
      assert.deepStrictEqual(calls[0].arguments, [northConfig.id]);
    });
  });

  describe('South Connector Management', () => {
    beforeEach(async () => {
      await engine.start([], southList, []);
    });

    it('should get all south metrics', () => {
      const metrics = engine.getAllSouthMetrics();
      assert.ok(testData.south.list[0].id in metrics);
    });

    it('should get south metrics', () => {
      Object.assign(southConnectorMetricsService, { metrics: testData.south.metrics });

      assert.strictEqual(engine.getSouthMetrics(testData.south.list[0].id), testData.south.metrics);
      assert.throws(() => engine.getSouthMetrics('not-registered'), new Error('Could not find South "not-registered" in engine'));
    });

    it('should report whether a south connector is present in the engine', () => {
      assert.strictEqual(engine.hasSouth(testData.south.list[0].id), true);
      assert.strictEqual(engine.hasSouth('not-registered'), false);
    });

    it('should reload south connector and update cache/cron/subs', async () => {
      Object.assign(mockedSouth1, {
        hasHistoryQuery: mock.fn(() => true),
        hasDirectQuery: mock.fn(() => true),
        hasSubscription: mock.fn(() => true)
      });
      mockedSouth1.isEnabled.mock.mockImplementation(() => true);
      const spyStop = mock.method(engine, 'stopSouth');
      const spyStart = mock.method(engine, 'startSouth');

      await engine.reloadSouth(testData.south.list[0]);

      assert.strictEqual(spyStop.mock.calls.length, 1);
      assert.strictEqual(spyStart.mock.calls.length, 1);
      assert.strictEqual(mockedSouth1.refreshLogger.mock.calls.length, 1);
    });

    it('should reload south connector and not update cache history', async () => {
      Object.assign(mockedSouth1, { hasHistoryQuery: mock.fn(() => false) });
      const spyStop = mock.method(engine, 'stopSouth');
      const spyStart = mock.method(engine, 'startSouth');

      await engine.reloadSouth(testData.south.list[0]);

      assert.strictEqual(spyStop.mock.calls.length, 1);
      assert.strictEqual(spyStart.mock.calls.length, 1);
    });

    it('should manage south connect event', async () => {
      let hasSubscriptionCall = 0;
      const hasSubscriptionMock = mock.fn(() => {
        hasSubscriptionCall++;
        return hasSubscriptionCall % 2 === 0; // false on 1st call, true on 2nd
      });
      Object.assign(mockedSouth1, { hasSubscription: hasSubscriptionMock });

      await engine.startSouth(testData.south.list[0].id);

      mockedSouth1.connectedEvent.emit('connected');
      assert.strictEqual(mockedSouth1.updateSubscriptions.mock.calls.length, 0);

      mockedSouth1.connectedEvent.emit('connected');
      assert.strictEqual(mockedSouth1.updateSubscriptions.mock.calls.length, 1);

      assert.strictEqual(hasSubscriptionMock.mock.calls.length, 2);
    });

    it('should reload south items', async () => {
      Object.assign(mockedSouth1, { hasSubscription: mock.fn(() => true) });
      mockedSouth1.isEnabled.mock.mockImplementation(() => true);

      await engine.reloadSouthItems(testData.south.list[0]);

      assert.strictEqual(mockedSouth1.updateSubscriptions.mock.calls.length, 1);
    });

    it('should reload south items and manage connector type', async () => {
      Object.assign(mockedSouth1, { hasSubscription: mock.fn(() => false) });
      mockedSouth1.isEnabled.mock.mockImplementation(() => true);

      await engine.reloadSouthItems(testData.south.list[0]);

      assert.strictEqual(mockedSouth1.updateSubscriptions.mock.calls.length, 0);
    });

    it('should reload south items when not enabled', async () => {
      mockedSouth1.isEnabled.mock.mockImplementation(() => false);

      await engine.reloadSouthItems(testData.south.list[0]);

      assert.strictEqual(mockedSouth1.updateSubscriptions.mock.calls.length, 0);
    });

    it('should delete south connector', async () => {
      const spyStop = mock.method(engine, 'stopSouth');
      const south = engine.getSouth(testData.south.list[0].id).south;
      const markAsDeleted = mock.method(south, 'markAsDeleted');
      await engine.deleteSouth(testData.south.list[0]);

      assert.strictEqual(spyStop.mock.calls.length, 1);
      assert.strictEqual(markAsDeleted.mock.calls.length, 1);
      assert.strictEqual(mocks.south.deleteSouthCache.mock.calls.length, 1);
      assert.strictEqual(southConnectorMetricsService.destroy.mock.calls.length, 1);
      assert.throws(() => engine.getSouth(testData.south.list[0].id));
    });

    it('should reset south metrics', () => {
      engine.resetSouthMetrics(testData.south.list[0].id);
      assert.strictEqual(southConnectorMetricsService.resetMetrics.mock.calls.length, 1);
    });

    it('should queue the content of a South for every enabled North', async () => {
      await engine.start(northList, southList, []);
      mockedNorth1.isEnabled.mock.mockImplementation(() => true);
      const queueContent1 = mock.method(mockedNorth1, 'queueContent', (_content: QueuedContent) => true);
      const queueContent2 = mock.method(mockedNorth2, 'queueContent', (_content: QueuedContent) => true);
      const records = [{ pointId: 'point', timestamp: '2023-01-01T00:00:00.000Z', value: 1 }];

      await engine.addContent(southList[0].id, { type: 'record-list', content: records }, '2023-01-01', [], null, '2023-01-02');

      assert.strictEqual(queueContent2.mock.calls.length, 0);
      assert.strictEqual(queueContent1.mock.calls.length, 1);
      const queued = queueContent1.mock.calls[0].arguments[0];
      assert.deepStrictEqual(queued.data, { type: 'record-list', content: records });
      assert.deepStrictEqual(queued.source, {
        source: 'south',
        southId: southList[0].id,
        southName: southList[0].name,
        queryTime: '2023-01-01',
        queryStartTime: null,
        queryEndTime: '2023-01-02',
        items: []
      });
      assert.strictEqual(queued.size, JSON.stringify(records[0]).length);
      assert.strictEqual(mocks.contentQueue.keepQueuedFile.mock.calls.length, 0);
    });

    it('should do nothing without enabled North', async () => {
      await engine.start(northList, [], []);

      await engine.addContent('south-1', { type: 'file', filePath: '/input/file.csv' }, '2023-01-01', []);

      assert.strictEqual(mocks.contentQueue.keepQueuedFile.mock.calls.length, 0);
    });

    it('should not wait for a North whose caching hangs, nor delay the other Norths', async () => {
      await engine.start(northList, [], []);
      mockedNorth1.isEnabled.mock.mockImplementation(() => true);
      mockedNorth2.isEnabled.mock.mockImplementation(() => true);
      // North1 never ends caching
      mockedNorth1.cacheContent.mock.mockImplementation(() => new Promise<void>(() => undefined));

      const mockData: OIBusContent = { type: 'record-list', content: [] };
      await engine.addContent('south-1', mockData, '2023-01-01', []);
      await engine.addContent('south-1', mockData, '2023-01-02', []);
      await flushPromises();

      assert.strictEqual(mockedNorth1.cacheContent.mock.calls.length, 1);
      assert.strictEqual(mockedNorth1.queuedContents.count, 1);
      assert.strictEqual(mockedNorth2.cacheContent.mock.calls.length, 2);
      assert.strictEqual(mockedNorth2.queuedContents.count, 0);
    });

    it('should log the error of a North failing to cache without affecting the others', async () => {
      await engine.start(northList, [], []);
      mockedNorth1.isEnabled.mock.mockImplementation(() => true);
      mockedNorth2.isEnabled.mock.mockImplementation(() => true);
      mockedNorth1.cacheContent.mock.mockImplementationOnce(() => Promise.reject(new Error('North1 boom')));
      mockedNorth1['logger'] = logger;

      await engine.addContent('south-1', { type: 'record-list', content: [] }, '2023-01-01', []);
      await flushPromises();

      assert.strictEqual(mockedNorth2.cacheContent.mock.calls.length, 1);
      assert.ok(loggedError('Error while caching content: North1 boom'));
    });

    it('should keep a file on disk until every North has cached it', async () => {
      await engine.start(northList, [], []);
      for (const north of [mockedNorth1, mockedNorth2]) {
        north.isEnabled.mock.mockImplementation(() => true);
        // The Norths check their cache size before queuing a file
        north['cacheService'] = createMock<CacheService>({ getCacheContentSizes: () => ({ cache: 0, error: 0, archive: 0 }) });
      }

      await engine.addContent('south-1', { type: 'file', filePath: '/input/sub/file.csv' }, '2023-01-01', []);

      assert.deepStrictEqual(mocks.contentQueue.keepQueuedFile.mock.calls[0].arguments, [
        '/input/sub/file.csv',
        path.join(path.resolve('./'), 'cache', 'queue')
      ]);
      assert.deepStrictEqual(mocks.contentQueue.releaseQueuedFileAfter.mock.calls[0].arguments, [
        '/data/cache/queue/kept-file.csv',
        2,
        logger
      ]);
      // Each North caches the kept file under the name of the file of the South
      await flushPromises();
      for (const north of [mockedNorth1, mockedNorth2]) {
        assert.deepStrictEqual(north.cacheContent.mock.calls[0].arguments[0], {
          type: 'file',
          filePath: '/data/cache/queue/kept-file.csv',
          filename: 'file.csv'
        });
      }
      assert.strictEqual(releaseQueuedFile.mock.calls.length, 2);
    });

    it('should keep the logical filename given by the South', async () => {
      await engine.start(northList, [], []);
      mockedNorth1.isEnabled.mock.mockImplementation(() => true);
      const queueContent = mock.method(mockedNorth1, 'queueContent', (_content: QueuedContent) => true);

      await engine.addContent('south-1', { type: 'file', filePath: '/input/sub/file.csv', filename: 'sub/file.csv' }, '2023-01-01', []);

      assert.deepStrictEqual(queueContent.mock.calls[0].arguments[0].data, {
        type: 'file',
        filePath: '/data/cache/queue/kept-file.csv',
        filename: 'sub/file.csv'
      });
      // Counted by the North against its maximum storage size, unlike the memory it holds
      assert.strictEqual(queueContent.mock.calls[0].arguments[0].fileSize, 1234);
      assert.strictEqual(queueContent.mock.calls[0].arguments[0].size, 0);
    });

    it('should queue a file held in memory as it is', async () => {
      await engine.start(northList, [], []);
      mockedNorth1.isEnabled.mock.mockImplementation(() => true);
      const queueContent = mock.method(mockedNorth1, 'queueContent', (_content: QueuedContent) => true);

      await engine.addContent('south-1', { type: 'file', content: '[1,2]' }, '2023-01-01', []);

      assert.strictEqual(mocks.contentQueue.keepQueuedFile.mock.calls.length, 0);
      assert.deepStrictEqual(queueContent.mock.calls[0].arguments[0].data, { type: 'file', content: '[1,2]' });
      assert.strictEqual(queueContent.mock.calls[0].arguments[0].size, 5);
      assert.strictEqual(queueContent.mock.calls[0].arguments[0].fileSize, 0);
    });

    it('should tell the South, and queue nothing, when a file cannot be kept', async () => {
      await engine.start(northList, [], []);
      mockedNorth1.isEnabled.mock.mockImplementation(() => true);
      const queueContent = mock.method(mockedNorth1, 'queueContent', (_content: QueuedContent) => true);
      mocks.contentQueue.keepQueuedFile.mock.mockImplementation(async () => {
        throw new Error('no space left');
      });

      await assert.rejects(
        engine.addContent('south-1', { type: 'file', filePath: '/input/file.csv' }, '2023-01-01', []),
        new Error('no space left')
      );

      assert.strictEqual(queueContent.mock.calls.length, 0);
    });

    it('should tell the South when the cache of every North using its file is too full', async () => {
      await engine.start(northList, [], []);
      const usesContentOf = [mockedNorth1, mockedNorth2].map(north => mock.method(north, 'usesContentOf', () => true));
      const maxSize = 1000 * 1024 * 1024 * 1024;
      const cacheSizes = [maxSize, maxSize];
      [mockedNorth1, mockedNorth2].forEach((north, index) => {
        north.isEnabled.mock.mockImplementation(() => true);
        north['logger'] = logger;
        north['cacheService'] = createMock<CacheService>({
          getCacheContentSizes: () => ({ cache: cacheSizes[index], error: 0, archive: 0 })
        });
        const { caching } = north['connector'];
        north['connector'] = {
          ...north['connector'],
          caching: { ...caching, throttling: { ...caching.throttling, maxSize: 1 } }
        };
      });
      const file: OIBusContent = { type: 'file', filePath: '/input/file.csv' };

      await assert.rejects(
        engine.addContent('south-1', file, '2023-01-01', []),
        new Error('No North connector can cache the file "file.csv": their cache is full')
      );
      // The kept file is released by both
      assert.strictEqual(releaseQueuedFile.mock.calls.length, 2);

      // Taken by the second one: the South must not send it again
      cacheSizes[1] = 0;
      await engine.addContent('south-1', file, '2023-01-01', []);
      await flushPromises();
      assert.strictEqual(mockedNorth1.cacheContent.mock.calls.length, 0);
      assert.strictEqual(mockedNorth2.cacheContent.mock.calls.length, 1);

      // The second one takes it too, but has no transformer for it
      usesContentOf[1].mock.mockImplementation(() => false);
      await assert.rejects(engine.addContent('south-1', file, '2023-01-01', []), /their cache is full/);

      // No North uses it: nothing to wait for
      usesContentOf[0].mock.mockImplementation(() => false);
      await engine.addContent('south-1', file, '2023-01-01', []);
    });
  });

  describe('Certificate revocation', () => {
    beforeEach(async () => {
      await engine.start(northList, southList, historyList);
    });

    it('should restart the connectors and history queries using a certificate renewed', async () => {
      const reloadSouth = mock.method(engine, 'reloadSouth', async () => undefined);
      const reloadNorth = mock.method(engine, 'reloadNorth', async () => undefined);
      const reloadHistoryQuery = mock.method(engine, 'reloadHistoryQuery', async () => undefined);

      await engine.restartCertificateUsers(
        [
          { type: 'south', id: testData.south.list[0].id, name: 'South', purpose: 'client-authentication' },
          { type: 'north', id: testData.north.list[0].id, name: 'North', purpose: 'trust' },
          { type: 'history-query', id: testData.historyQueries.list[0].id, name: 'History', purpose: 'trust' },
          // read at each use
          { type: 'registration', id: null, name: 'https://oia', purpose: 'trust' },
          // not in the engine
          { type: 'south', id: 'unknown', name: 'Unknown', purpose: 'trust' }
        ],
        'renewed'
      );

      assert.deepStrictEqual(
        reloadSouth.mock.calls.map(call => call.arguments[0]?.id),
        [testData.south.list[0].id]
      );
      assert.deepStrictEqual(
        reloadNorth.mock.calls.map(call => call.arguments[0]?.id),
        [testData.north.list[0].id]
      );
      assert.deepStrictEqual(
        reloadHistoryQuery.mock.calls.map(call => call.arguments),
        [[testData.historyQueries.list[0], false]]
      );
    });

    it('should go on restarting when one of them fails', async () => {
      mock.method(engine, 'reloadSouth', async () => {
        throw new Error('restart failed');
      });
      const reloadNorth = mock.method(engine, 'reloadNorth', async () => undefined);

      await engine.restartCertificateUsers(
        [
          { type: 'south', id: testData.south.list[0].id, name: 'South', purpose: 'client-authentication' },
          { type: 'north', id: testData.north.list[0].id, name: 'North', purpose: 'trust' }
        ],
        'reinstated'
      );

      assert.strictEqual(reloadNorth.mock.callCount(), 1);
      assert.ok(loggedError('after the reinstatement of a certificate: restart failed'));
    });

    it('should also reconnect what checks the identity of its server after a revocation, closing the HTTP connections', async () => {
      const reloadSouth = mock.method(engine, 'reloadSouth', async () => undefined);
      const reloadNorth = mock.method(engine, 'reloadNorth', async () => undefined);
      const reloadHistoryQuery = mock.method(engine, 'reloadHistoryQuery', async () => undefined);
      mockedSouth1.connectorConfiguration = { ...mockedSouth1.connectorConfiguration, type: 'folder-scanner', enabled: true };
      mockedSouth2.connectorConfiguration = { ...mockedSouth2.connectorConfiguration, type: 'opcua', enabled: true };
      mockedNorth1.connectorConfiguration = { ...mockedNorth1.connectorConfiguration, type: 'rest', enabled: true };
      // stopped: no connection to close
      mockedNorth2.connectorConfiguration = { ...mockedNorth2.connectorConfiguration, type: 'sftp', enabled: false };
      historyQueryRepository.findHistoryById.mock.mockImplementation(id =>
        id === testData.historyQueries.list[0].id
          ? { ...testData.historyQueries.list[0], status: 'RUNNING', southType: 'mqtt' }
          : { ...testData.historyQueries.list[1], status: 'PENDING', southType: 'opcua' }
      );
      const clearProxyAgentCache = (nodeRequire('../service/http-request.utils') as { clearProxyAgentCache: Mock<() => void> })
        .clearProxyAgentCache;
      clearProxyAgentCache.mock.resetCalls();

      await engine.restartCertificateUsers(
        // a user of the certificate is restarted once
        [{ type: 'north', id: testData.north.list[0].id, name: 'North', purpose: 'trust' }],
        'revoked'
      );

      assert.strictEqual(clearProxyAgentCache.mock.callCount(), 1);
      assert.deepStrictEqual(
        reloadSouth.mock.calls.map(call => call.arguments[0]?.id),
        [testData.south.list[1].id]
      );
      assert.deepStrictEqual(
        reloadNorth.mock.calls.map(call => call.arguments[0]?.id),
        [testData.north.list[0].id]
      );
      assert.deepStrictEqual(
        reloadHistoryQuery.mock.calls.map(call => call.arguments[0]?.id),
        [testData.historyQueries.list[0].id]
      );
    });

    it('should also reconnect the clients of the standard validation after a certification authority is revoked or reinstated', async () => {
      const reloadNorth = mock.method(engine, 'reloadNorth', async () => undefined);
      mock.method(engine, 'reloadSouth', async () => undefined);
      mockedSouth1.connectorConfiguration = { ...mockedSouth1.connectorConfiguration, type: 'folder-scanner', enabled: true };
      mockedSouth2.connectorConfiguration = { ...mockedSouth2.connectorConfiguration, type: 'folder-scanner', enabled: true };
      mockedNorth1.connectorConfiguration = { ...mockedNorth1.connectorConfiguration, type: 'file-writer', enabled: true };
      mockedNorth2.connectorConfiguration = { ...mockedNorth2.connectorConfiguration, type: 'aws-s3', enabled: true };
      historyQueryRepository.findHistoryById.mock.mockImplementation(id => ({
        ...testData.historyQueries.list.find(history => history.id === id)!,
        status: 'PENDING'
      }));
      const httpRequestUtils = nodeRequire('../service/http-request.utils') as {
        clearProxyAgentCache: Mock<() => void>;
        resetDefaultAgents: Mock<() => void>;
      };
      httpRequestUtils.clearProxyAgentCache.mock.resetCalls();
      httpRequestUtils.resetDefaultAgents.mock.resetCalls();

      // a certificate of a server: the SDKs of the standard validation check no revocation, so they keep their connections
      await engine.restartCertificateUsers([], 'revoked');
      assert.strictEqual(httpRequestUtils.resetDefaultAgents.mock.callCount(), 0);
      assert.strictEqual(reloadNorth.mock.callCount(), 0);

      // a certification authority reinstated: trusted again by the standard validation
      await engine.restartCertificateUsers([], 'reinstated', true);
      assert.strictEqual(httpRequestUtils.clearProxyAgentCache.mock.callCount(), 2);
      assert.strictEqual(httpRequestUtils.resetDefaultAgents.mock.callCount(), 1);
      assert.deepStrictEqual(
        reloadNorth.mock.calls.map(call => call.arguments[0]?.id),
        [testData.north.list[1].id]
      );
    });

    it('should reconnect what checks the identity of its server when a certification authority is revoked', async () => {
      const reloadSouth = mock.method(engine, 'reloadSouth', async () => {
        throw new Error('restart failed');
      });
      const reloadNorth = mock.method(engine, 'reloadNorth', async () => undefined);
      mockedSouth1.connectorConfiguration = { ...mockedSouth1.connectorConfiguration, type: 'mqtt', enabled: true };
      mockedSouth2.connectorConfiguration = { ...mockedSouth2.connectorConfiguration, type: 'folder-scanner', enabled: true };
      mockedNorth1.connectorConfiguration = { ...mockedNorth1.connectorConfiguration, type: 'rest', enabled: true };
      // validates its server with the standard validation only, its SDK keeping its own connections
      mockedNorth2.connectorConfiguration = { ...mockedNorth2.connectorConfiguration, type: 'aws-s3', enabled: true };
      historyQueryRepository.findHistoryById.mock.mockImplementation(id => ({
        ...testData.historyQueries.list.find(history => history.id === id)!,
        status: 'PENDING'
      }));
      const httpRequestUtils = nodeRequire('../service/http-request.utils') as {
        clearProxyAgentCache: Mock<() => void>;
        resetDefaultAgents: Mock<() => void>;
      };
      httpRequestUtils.clearProxyAgentCache.mock.resetCalls();
      httpRequestUtils.resetDefaultAgents.mock.resetCalls();

      await engine.restartCertificateUsers([], 'revoked', true);

      assert.strictEqual(httpRequestUtils.clearProxyAgentCache.mock.callCount(), 1);
      assert.strictEqual(httpRequestUtils.resetDefaultAgents.mock.callCount(), 1);
      assert.deepStrictEqual(
        reloadSouth.mock.calls.map(call => call.arguments[0]?.id),
        [testData.south.list[0].id]
      );
      // the failure of a connector is logged, the others restart
      assert.deepStrictEqual(
        reloadNorth.mock.calls.map(call => call.arguments[0]?.id),
        [testData.north.list[0].id, testData.north.list[1].id]
      );
      assert.ok(loggedError('after the revocation of a certificate: restart failed'));
    });
  });

  describe('History Query Management', () => {
    beforeEach(async () => {
      await engine.start([], [], historyList);
    });

    it('should handle history finish event', async () => {
      mockedHistoryQuery1.finishEvent.emit('finished');

      // Async inside the handler — drain the microtask queue
      await flushPromises();

      assert.strictEqual(historyQueryRepository.updateHistoryStatus.mock.calls.length, 1);
      assert.deepStrictEqual(historyQueryRepository.updateHistoryStatus.mock.calls[0].arguments, [
        testData.historyQueries.list[0].id,
        'FINISHED'
      ]);
      assert.strictEqual(oianalyticsMessageService.createFullHistoryQueriesMessageIfNotPending.mock.calls.length, 1);
    });

    it('should reload history query', async () => {
      const config = testData.historyQueries.list[0];
      const spyStop = mock.method(engine, 'stopHistoryQuery');
      const spyStart = mock.method(engine, 'startHistoryQuery');
      const spyReset = mock.method(engine, 'resetHistoryQueryCache');

      await engine.reloadHistoryQuery(config, true);

      assert.strictEqual(spyStop.mock.calls.length, 1);
      assert.strictEqual(spyReset.mock.calls.length, 1);
      assert.strictEqual(spyStart.mock.calls.length, 1);
      assert.strictEqual(mockedHistoryQuery1.refreshLogger.mock.calls.length, 1);
    });

    it('should reload history query without reset cache', async () => {
      const config = testData.historyQueries.list[0];
      const spyStop = mock.method(engine, 'stopHistoryQuery');
      const spyStart = mock.method(engine, 'startHistoryQuery');
      const spyReset = mock.method(engine, 'resetHistoryQueryCache');

      await engine.reloadHistoryQuery(config, false);

      assert.strictEqual(spyStop.mock.calls.length, 1);
      assert.strictEqual(spyReset.mock.calls.length, 0);
      assert.strictEqual(spyStart.mock.calls.length, 1);
    });

    it('should delete history query', async () => {
      const config = testData.historyQueries.list[0];
      const spyStop = mock.method(engine, 'stopHistoryQuery');

      await engine.deleteHistoryQuery(config);

      assert.strictEqual(spyStop.mock.calls.length, 1);
      // Closed for good before its folder is removed
      assert.strictEqual(mockedHistoryQuery1.disposeCache.mock.calls.length, 1);
      assert.strictEqual(mocks.history.deleteHistoryQueryCache.mock.calls.length, 1);
      assert.strictEqual(historyQueryMetricsService.destroy.mock.calls.length, 1);
      assert.throws(() => engine.getHistoryQuery(config.id));
    });

    it('should get metrics', () => {
      Object.assign(historyQueryMetricsService, { metrics: testData.historyQueries.metrics });

      assert.strictEqual(engine.getHistoryMetrics(testData.historyQueries.list[0].id), testData.historyQueries.metrics);
    });
  });

  describe('Transformer Reload Management', () => {
    const transformerId = testData.north.list[0].transformers[0].transformer.id;

    beforeEach(() => {
      engine['northConnectors'].set(northList[0].id, { north: mockedNorth1, metrics: northConnectorMetricsService });
      engine['historyQueries'].set(historyList[0].id, { historyQuery: mockedHistoryQuery1, metrics: historyQueryMetricsService });
    });

    describe('reloadTransformer', () => {
      it('should reload north connector configuration when transformer is in use', async () => {
        mock.method(engine, 'reloadHistoryQuery', async () => undefined);

        await engine.reloadTransformer(transformerId);

        assert.ok(logger.debug.mock.calls.some(c => String(c.arguments[0]).includes(testData.north.list[0].name)));
        assert.strictEqual(northConnectorRepository.findNorthById.mock.calls.length, 1);
        assert.deepStrictEqual(northConnectorRepository.findNorthById.mock.calls[0].arguments, [testData.north.list[0].id]);
      });

      it('should reload history query when transformer is in use', async () => {
        const spyReloadHistoryQuery = mock.method(engine, 'reloadHistoryQuery', async () => undefined);

        await engine.reloadTransformer(transformerId);

        assert.ok(logger.debug.mock.calls.some(c => String(c.arguments[0]).includes(testData.historyQueries.list[0].name)));
        assert.strictEqual(spyReloadHistoryQuery.mock.calls.length, 1);
        assert.deepStrictEqual(spyReloadHistoryQuery.mock.calls[0].arguments, [testData.historyQueries.list[0], false]);
      });

      it('should do nothing when transformer is not used', async () => {
        const spyReloadHistoryQuery = mock.method(engine, 'reloadHistoryQuery', async () => undefined);

        await engine.reloadTransformer('non-existent-transformer-id');

        assert.strictEqual(logger.warn.mock.calls.length, 0);
        assert.strictEqual(spyReloadHistoryQuery.mock.calls.length, 0);
      });
    });

    describe('removeAndReloadTransformer', () => {
      it('should log warning and reload affected north connectors and history queries', async () => {
        const spyReloadHistoryQuery = mock.method(engine, 'reloadHistoryQuery', async () => undefined);
        const spyUpdateNorthConfig = mock.method(engine, 'updateNorthConfiguration');

        await engine.removeAndReloadTransformer(transformerId, 'user1');

        assert.ok(logger.debug.mock.calls.some(c => String(c.arguments[0]).includes(transformerId)));
        assert.strictEqual(northConnectorRepository.removeTransformersByTransformerId.mock.calls.length, 1);
        assert.deepStrictEqual(northConnectorRepository.removeTransformersByTransformerId.mock.calls[0].arguments, [
          transformerId,
          'user1'
        ]);
        assert.strictEqual(historyQueryRepository.removeTransformersByTransformerId.mock.calls.length, 1);
        assert.deepStrictEqual(historyQueryRepository.removeTransformersByTransformerId.mock.calls[0].arguments, [transformerId, 'user1']);
        assert.strictEqual(spyUpdateNorthConfig.mock.calls.length, 1);
        assert.deepStrictEqual(spyUpdateNorthConfig.mock.calls[0].arguments, [testData.north.list[0].id]);
        assert.strictEqual(spyReloadHistoryQuery.mock.calls.length, 1);
        assert.deepStrictEqual(spyReloadHistoryQuery.mock.calls[0].arguments, [testData.historyQueries.list[0], false]);
      });

      it('should not warn or reload when transformer is not used', async () => {
        const spyReloadHistoryQuery = mock.method(engine, 'reloadHistoryQuery', async () => undefined);
        const spyUpdateNorthConfig = mock.method(engine, 'updateNorthConfiguration');

        await engine.removeAndReloadTransformer('non-existent-transformer-id', 'user1');

        assert.strictEqual(logger.debug.mock.calls.length, 0);
        assert.strictEqual(northConnectorRepository.removeTransformersByTransformerId.mock.calls.length, 1);
        assert.deepStrictEqual(northConnectorRepository.removeTransformersByTransformerId.mock.calls[0].arguments, [
          'non-existent-transformer-id',
          'user1'
        ]);
        assert.strictEqual(historyQueryRepository.removeTransformersByTransformerId.mock.calls.length, 1);
        assert.deepStrictEqual(historyQueryRepository.removeTransformersByTransformerId.mock.calls[0].arguments, [
          'non-existent-transformer-id',
          'user1'
        ]);
        assert.strictEqual(spyUpdateNorthConfig.mock.calls.length, 0);
        assert.strictEqual(spyReloadHistoryQuery.mock.calls.length, 0);
      });
    });
  });

  describe('Metrics history', () => {
    const period = testData.constants.dates.DATE_1;

    it('should take the period metrics of the enabled connectors and of the disabled ones which did something', () => {
      const activeSouthCounters = { ...idleSouthCounters, valuesRetrieved: 3 };
      const northCounters = { ...idleNorthCounters, runCount: 1, runDurationMax: 10, contentsSent: 1, elementsSent: 2, bytesSent: 3 };
      const enabledNorth = createMock<NorthConnectorMetricsService>({
        takePeriodCounters: () => northCounters,
        getCacheSizes: () => ({ cache: 1, error: 2, archive: 3 }),
        // cached one minute before now
        getCacheQueue: () => ({ contents: 4, oldestCreatedAt: '2021-01-01T23:59:00.000Z', contentsToTransform: 5 })
      });
      const idleDisabledNorth = createMock<NorthConnectorMetricsService>({ takePeriodCounters: () => idleNorthCounters });
      const idleDisabledSouth = createMock<SouthConnectorMetricsService>({ takePeriodCounters: () => idleSouthCounters });
      engine['southConnectors'].set('s1', {
        south: new SouthConnectorMock({ ...testData.south.list[0], enabled: true }),
        metrics: createMock<SouthConnectorMetricsService>({ takePeriodCounters: () => idleSouthCounters })
      });
      engine['southConnectors'].set('s2', {
        south: new SouthConnectorMock({ ...testData.south.list[0], enabled: false }),
        metrics: createMock<SouthConnectorMetricsService>({ takePeriodCounters: () => activeSouthCounters })
      });
      engine['southConnectors'].set('s3', {
        south: new SouthConnectorMock({ ...testData.south.list[0], enabled: false }),
        metrics: idleDisabledSouth
      });
      engine['northConnectors'].set('n1', {
        north: new NorthConnectorMock({ ...testData.north.list[0], enabled: true }),
        metrics: enabledNorth
      });
      engine['northConnectors'].set('n2', {
        north: new NorthConnectorMock({ ...testData.north.list[0], enabled: false }),
        metrics: idleDisabledNorth
      });
      historyQueryRepository.findAllStatuses.mock.mockImplementation(() => [
        { id: 'h1', status: 'RUNNING' },
        { id: 'h2', status: 'PAUSED' },
        { id: 'h3', status: 'RUNNING' }
      ]);
      const runningCounters = { ...idleHistoryQueryCounters, running: true, progress: 0.5, valuesRetrieved: 10 };
      engine['historyQueries'].set('h1', {
        historyQuery: mockedHistoryQuery1,
        metrics: createMock<HistoryQueryMetricsService>({
          takePeriodCounters: () => runningCounters,
          getNorthCacheSizes: () => ({ cache: 4, error: 5, archive: 6 }),
          getNorthCacheQueue: () => ({ contents: 1, oldestCreatedAt: '2021-01-01T23:59:30.000Z' })
        })
      });
      const idleHistoryQuery = createMock<HistoryQueryMetricsService>({ takePeriodCounters: () => idleHistoryQueryCounters });
      engine['historyQueries'].set('h2', { historyQuery: mockedHistoryQuery2, metrics: idleHistoryQuery });
      // Started but stuck (its South cannot connect): kept, with its progress frozen
      const stuckCounters = { ...idleHistoryQueryCounters, progress: 0.2 };
      engine['historyQueries'].set('h3', {
        historyQuery: mockedHistoryQuery2,
        metrics: createMock<HistoryQueryMetricsService>({
          takePeriodCounters: () => stuckCounters,
          getNorthCacheSizes: () => ({ cache: 0, error: 0, archive: 0 }),
          getNorthCacheQueue: () => ({ contents: 0, oldestCreatedAt: null })
        })
      });

      assert.deepStrictEqual(engine.takeConnectorPeriodMetrics(period), {
        souths: [
          { southId: 's1', periodStart: period, ...idleSouthCounters },
          { southId: 's2', periodStart: period, ...activeSouthCounters }
        ],
        norths: [
          {
            northId: 'n1',
            periodStart: period,
            ...northCounters,
            contentsWaiting: 4,
            oldestContentAge: 60_000,
            contentsToTransform: 5,
            cacheSize: 1,
            errorSize: 2,
            archiveSize: 3
          }
        ],
        historyQueries: [
          {
            historyQueryId: 'h1',
            periodStart: period,
            status: 'RUNNING',
            ...runningCounters,
            contentsWaiting: 1,
            oldestContentAge: 30_000,
            cacheSize: 4,
            errorSize: 5,
            archiveSize: 6
          },
          {
            historyQueryId: 'h3',
            periodStart: period,
            status: 'RUNNING',
            ...stuckCounters,
            contentsWaiting: 0,
            oldestContentAge: null,
            cacheSize: 0,
            errorSize: 0,
            archiveSize: 0
          }
        ]
      });
      assert.strictEqual(idleHistoryQuery.takePeriodCounters.mock.calls.length, 1);
      assert.strictEqual(idleHistoryQuery.getNorthCacheSizes.mock.calls.length, 0);
      assert.strictEqual(idleDisabledSouth.takePeriodCounters.mock.calls.length, 1);
      assert.strictEqual(idleDisabledNorth.takePeriodCounters.mock.calls.length, 1);
      assert.strictEqual(idleDisabledNorth.getCacheSizes.mock.calls.length, 0);
    });

    it('should keep what the deleted connectors and history queries did during the period', async () => {
      await engine.start(northList.slice(0, 1), southList.slice(0, 1), historyList.slice(0, 1));
      const southCounters = { ...idleSouthCounters, valuesRetrieved: 5 };
      const northCounters = { ...idleNorthCounters, runCount: 2, contentsSent: 2 };
      const historyQueryCounters = { ...idleHistoryQueryCounters, running: true, progress: 1 };
      southConnectorMetricsService.takePeriodCounters.mock.mockImplementationOnce(() => southCounters);
      northConnectorMetricsService.takePeriodCounters.mock.mockImplementationOnce(() => northCounters);
      historyQueryMetricsService.takePeriodCounters.mock.mockImplementationOnce(() => historyQueryCounters);

      await engine.deleteSouth(testData.south.list[0]);
      await engine.deleteNorth(testData.north.list[0]);
      await engine.deleteHistoryQuery(testData.historyQueries.list[0]);

      assert.deepStrictEqual(engine.takeConnectorPeriodMetrics(period), {
        souths: [{ southId: testData.south.list[0].id, periodStart: period, ...southCounters }],
        norths: [
          {
            northId: testData.north.list[0].id,
            periodStart: period,
            ...northCounters,
            contentsWaiting: 0,
            oldestContentAge: null,
            contentsToTransform: 0,
            cacheSize: 0,
            errorSize: 0,
            archiveSize: 0
          }
        ],
        historyQueries: [
          {
            historyQueryId: testData.historyQueries.list[0].id,
            periodStart: period,
            status: testData.historyQueries.list[0].status,
            ...historyQueryCounters,
            contentsWaiting: 0,
            oldestContentAge: null,
            cacheSize: 0,
            errorSize: 0,
            archiveSize: 0
          }
        ]
      });
      assert.deepStrictEqual(engine.takeConnectorPeriodMetrics(period), { souths: [], norths: [], historyQueries: [] });
    });

    it('should not keep the deleted connectors and history queries which did nothing during the period', async () => {
      await engine.start(northList.slice(0, 1), southList.slice(0, 1), historyList.slice(0, 1));

      await engine.deleteSouth(testData.south.list[0]);
      await engine.deleteNorth(testData.north.list[0]);
      // Paused: a deleted RUNNING history query keeps its last period, even without activity
      await engine.deleteHistoryQuery({ ...testData.historyQueries.list[0], status: 'PAUSED' });

      assert.deepStrictEqual(engine.takeConnectorPeriodMetrics(period), { souths: [], norths: [], historyQueries: [] });
    });
  });

  describe('Engine Wide Operations', () => {
    const cmd: CacheContentUpdateCommand = {
      cache: { remove: [], move: [] },
      error: { remove: [], move: [] },
      archive: { remove: [], move: [] }
    };

    beforeEach(async () => {
      await engine.start(northList, southList, historyList);
    });

    it('should replace only the affected scan-mode cron on update', async () => {
      const scanMode = testData.scanMode.list[0];
      // No scan modes existed at startup (scanModeRepository.findAll() defaults to []), so this is
      // a fresh cron, not a replace of a pre-existing one.
      await engine.updateScanMode(scanMode);

      assert.strictEqual(mocks.cron.CronJob.mock.calls.length, 1);
      assert.strictEqual(mocks.cron.CronJob.mock.calls[0].arguments[0], scanMode.cron);
      assert.strictEqual(engine['cronByScanModeId'].size, 1);
      assert.ok(engine['cronByScanModeId'].has(scanMode.id));

      // Updating again replaces the same entry — the old job is stopped, exactly one job remains
      await engine.updateScanMode(scanMode);
      assert.strictEqual(cronJob.stop.mock.calls.length, 1);
      assert.strictEqual(engine['cronByScanModeId'].size, 1);
    });

    it('should search cache content (North)', async () => {
      const params = { start: 'now' } as CacheSearchParam;
      const searchResult = {
        searchDate: testData.constants.dates.FAKE_NOW,
        cache: [],
        error: [],
        archive: [],
        totals: { cache: 0, error: 0, archive: 0 }
      };
      mockedNorth1.searchCacheContent.mock.mockImplementation(async () => searchResult);
      Object.assign(northConnectorMetricsService, { metrics: testData.north.metrics });

      const result = await engine.searchCacheContent('north', testData.north.list[0].id, params);

      assert.strictEqual(mockedNorth1.searchCacheContent.mock.calls.length, 1);
      assert.deepStrictEqual(mockedNorth1.searchCacheContent.mock.calls[0].arguments, [params]);
      assert.deepStrictEqual(result, { metrics: testData.north.metrics, ...searchResult });
    });

    it('should search cache content (History)', async () => {
      const params = { start: 'now' } as CacheSearchParam;

      const result = await engine.searchCacheContent('history', testData.historyQueries.list[0].id, params);

      assert.strictEqual(mockedHistoryQuery1.searchCacheContent.mock.calls.length, 1);
      assert.deepStrictEqual(mockedHistoryQuery1.searchCacheContent.mock.calls[0].arguments, [params]);
      assert.deepStrictEqual(result.metrics, {});
    });

    it('should get file from cache (North)', async () => {
      await engine.getFileFromCache('north', testData.north.list[0].id, 'cache', 'file.json');
      assert.strictEqual(mockedNorth1.getFileFromCache.mock.calls.length, 1);
      assert.deepStrictEqual(mockedNorth1.getFileFromCache.mock.calls[0].arguments, ['cache', 'file.json']);
    });

    it('should get file from cache (History)', async () => {
      await engine.getFileFromCache('history', testData.historyQueries.list[0].id, 'cache', 'file.json');
      assert.strictEqual(mockedHistoryQuery1.getFileFromCache.mock.calls.length, 1);
      assert.deepStrictEqual(mockedHistoryQuery1.getFileFromCache.mock.calls[0].arguments, ['cache', 'file.json']);
    });

    it('should update cache content (North)', async () => {
      await engine.updateCacheContent('north', testData.north.list[0].id, cmd);
      assert.strictEqual(mockedNorth1.updateCacheContent.mock.calls.length, 1);
      assert.deepStrictEqual(mockedNorth1.updateCacheContent.mock.calls[0].arguments, [cmd]);
    });

    it('should update cache content (History)', async () => {
      await engine.updateCacheContent('history', testData.historyQueries.list[0].id, cmd);
      assert.strictEqual(mockedHistoryQuery1.updateCacheContent.mock.calls.length, 1);
      assert.deepStrictEqual(mockedHistoryQuery1.updateCacheContent.mock.calls[0].arguments, [cmd]);
    });

    it('should remove the expired cache content (North)', async () => {
      await engine.removeExpiredCacheContent('north', testData.north.list[0].id, 1, 2);
      assert.deepStrictEqual(
        mockedNorth1.removeExpiredCacheContent.mock.calls.map(c => c.arguments),
        [[1, 2]]
      );
    });

    it('should remove the expired cache content (History)', async () => {
      await engine.removeExpiredCacheContent('history', testData.historyQueries.list[0].id, 3, 4);
      assert.deepStrictEqual(
        mockedHistoryQuery1.removeExpiredCacheContent.mock.calls.map(c => c.arguments),
        [[3, 4]]
      );
    });
  });

  describe('Scan mode intervals', () => {
    const intervalScanMode = (): ScanMode => ({
      ...testData.scanMode.list[0],
      id: 'intervalScanModeId',
      type: 'interval',
      cron: '',
      interval: { value: 30, unit: 's' }
    });

    it('should schedule an interval scan mode without creating a cron', async () => {
      const scanMode = intervalScanMode();
      givenScanModes(scanMode);

      await engine.start(northList, southList, historyList);

      assert.strictEqual(mocks.cron.CronJob.mock.calls.length, 0);
      assert.strictEqual(engine['cronByScanModeId'].size, 0);
      assert.strictEqual(engine['intervalByScanModeId'].size, 1);
      assert.ok(engine['intervalByScanModeId'].has(scanMode.id));
    });

    it('should remember when the timer of an interval scan mode started, until it is unscheduled', async () => {
      const scanMode = intervalScanMode();
      givenScanModes(scanMode);
      await engine.start(northList, southList, historyList);

      assert.ok(engine.getIntervalOrigin(scanMode.id));
      assert.strictEqual(engine.getIntervalOrigin('unknown'), null);

      engine.deleteScanMode(scanMode.id);
      assert.strictEqual(engine.getIntervalOrigin(scanMode.id), null);
    });

    it('should fan out on each interval tick', async () => {
      givenScanModes(intervalScanMode());
      await engine.start(northList, southList, historyList);

      mock.timers.tick(30_000);
      assert.strictEqual(mockedSouth1.trigger.mock.calls.length, 1);
      assert.strictEqual(mockedNorth1.trigger.mock.calls.length, 1);
      assert.strictEqual(mockedHistoryQuery1.triggerNorth.mock.calls.length, 1);

      mock.timers.tick(60_000);
      assert.strictEqual(mockedSouth1.trigger.mock.calls.length, 3);
    });

    it('should switch a scan mode between cron and interval without leaking a timer', async () => {
      const scanMode = intervalScanMode();
      givenScanModes(scanMode);
      await engine.start(northList, southList, historyList);
      assert.strictEqual(engine['intervalByScanModeId'].size, 1);

      // interval -> cron
      await engine.updateScanMode({ ...scanMode, type: 'cron', cron: '0 * * * * *', interval: null });
      assert.strictEqual(engine['intervalByScanModeId'].size, 0);
      assert.strictEqual(engine['cronByScanModeId'].size, 1);

      // cron -> interval again
      await engine.updateScanMode(scanMode);
      assert.strictEqual(cronJob.stop.mock.calls.length, 1);
      assert.strictEqual(engine['cronByScanModeId'].size, 0);
      assert.strictEqual(engine['intervalByScanModeId'].size, 1);
    });

    it('should stop ticking once the scan mode is deleted', async () => {
      const scanMode = intervalScanMode();
      givenScanModes(scanMode);
      await engine.start(northList, southList, historyList);

      engine.deleteScanMode(scanMode.id);
      mock.timers.tick(120_000);

      assert.strictEqual(engine['intervalByScanModeId'].size, 0);
      assert.strictEqual(mockedSouth1.trigger.mock.calls.length, 0);
    });

    it('should refuse an interval outside the accepted bounds', async () => {
      givenScanModes(
        { ...intervalScanMode(), id: 'tooShort', interval: { value: 5, unit: 'ms' } },
        // Past 2^31-1 ms Node would wrap the delay back to 1 ms, turning this into a hot loop.
        { ...intervalScanMode(), id: 'tooLong', interval: { value: 1000, unit: 'hour' } }
      );

      await engine.start(northList, southList, historyList);

      assert.strictEqual(engine['intervalByScanModeId'].size, 0);
    });

    it('should refuse an interval scan mode with no interval configured', async () => {
      givenScanModes({ ...intervalScanMode(), interval: null });

      await engine.start(northList, southList, historyList);

      // No interval set means periodMs falls back to 0, which is below MIN_INTERVAL_MS.
      assert.strictEqual(engine['intervalByScanModeId'].size, 0);
    });

    it('should clear both cron and interval maps on stop', async () => {
      givenScanModes(testData.scanMode.list[0], intervalScanMode());
      await engine.start(northList, southList, historyList);
      assert.strictEqual(engine['cronByScanModeId'].size, 1);
      assert.strictEqual(engine['intervalByScanModeId'].size, 1);

      await engine.stop();

      assert.strictEqual(engine['cronByScanModeId'].size, 0);
      assert.strictEqual(engine['intervalByScanModeId'].size, 0);
    });
  });

  describe('Scan mode activation window', () => {
    // FAKE_NOW drives DateTime.utc() through mock.timers, so the gate is deterministic.
    const fakeNow = DateTime.fromISO(testData.constants.dates.FAKE_NOW, { zone: 'utc' });

    const withWindow = (activationWindow: ScanMode['activationWindow']): ScanMode => ({
      ...testData.scanMode.list[0],
      activationWindow
    });

    it('should fan out when the tick falls inside the window', async () => {
      givenScanModes(withWindow({ dateRange: { start: fakeNow.minus({ days: 1 }).toISO(), end: fakeNow.plus({ days: 1 }).toISO() } }));
      await engine.start(northList, southList, historyList);

      fireCron();

      assert.strictEqual(mockedSouth1.trigger.mock.calls.length, 1);
    });

    it('should silently skip a tick outside the window, recording no run anywhere', async () => {
      givenScanModes(withWindow({ dateRange: { end: fakeNow.minus({ days: 1 }).toISO() } }));
      await engine.start(northList, southList, historyList);

      fireCron();

      assert.strictEqual(mockedSouth1.trigger.mock.calls.length, 0);
      assert.strictEqual(mockedSouth2.trigger.mock.calls.length, 0);
      assert.strictEqual(mockedNorth1.trigger.mock.calls.length, 0);
      assert.strictEqual(mockedHistoryQuery1.triggerNorth.mock.calls.length, 0);
    });

    it('should gate interval scan modes the same way', async () => {
      givenScanModes({
        ...withWindow({ dateRange: { end: fakeNow.minus({ days: 1 }).toISO() } }),
        type: 'interval',
        cron: '',
        interval: { value: 1, unit: 's' }
      });
      await engine.start(northList, southList, historyList);

      mock.timers.tick(5_000);

      assert.strictEqual(mockedSouth1.trigger.mock.calls.length, 0);
    });

    it('should still install a schedule for a window that can never fire again', async () => {
      givenScanModes(withWindow({ recurring: { timezone: 'Europe/Paris', timeOfDay: { start: '08:00', end: '08:00' } } }));

      await engine.start(northList, southList, historyList);

      assert.strictEqual(engine['cronByScanModeId'].size, 1);
      fireCron();
      assert.strictEqual(mockedSouth1.trigger.mock.calls.length, 0);
    });
  });

  describe('Scan mode crons', () => {
    const buildWorkflow = (overrides: Partial<ConfigurationWorkflowEntity> = {}): ConfigurationWorkflowEntity => ({
      id: 'workflowId1',
      name: 'Reactor discovery',
      description: null,
      southId: testData.south.list[0].id,
      discoveryScope: {},
      identityKeyFields: [],
      fieldProcesses: [],
      addedFields: [],
      eligibilityFilter: [],
      itemFieldMapping: { name: '{{name}}' },
      pushToOIAnalytics: false,
      pushedFields: [],
      scanMode: testData.scanMode.list[0],
      enabled: true,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: '',
      ...overrides
    });
    /** The first south connector has these workflows, the others none */
    const givenSouth1Workflows = (...workflows: Array<ConfigurationWorkflowEntity>) =>
      configurationWorkflowRepository.findBySouthId.mock.mockImplementation(southId =>
        southId === testData.south.list[0].id ? workflows : []
      );

    it('should create one shared cron per scan mode at startup, excluding the subscription sentinel', async () => {
      givenScanModes(testData.scanMode.list[0], testData.scanMode.list[1], {
        ...testData.scanMode.list[0],
        id: 'subscription',
        name: 'Subscription',
        cron: ''
      });

      await engine.start(northList, southList, historyList);

      assert.strictEqual(mocks.cron.CronJob.mock.calls.length, 2);
      assert.strictEqual(engine['cronByScanModeId'].size, 2);
      assert.ok(engine['cronByScanModeId'].has(testData.scanMode.list[0].id));
      assert.ok(engine['cronByScanModeId'].has(testData.scanMode.list[1].id));
      assert.ok(!engine['cronByScanModeId'].has('subscription'));
    });

    it('should fan out a scan-mode tick to every south and north connector', async () => {
      givenScanModes(testData.scanMode.list[0]);
      await engine.start(northList, southList, historyList);

      fireCron();

      assert.strictEqual(mockedSouth1.trigger.mock.calls.length, 1);
      assert.deepStrictEqual(mockedSouth1.trigger.mock.calls[0].arguments, [testData.scanMode.list[0]]);
      assert.strictEqual(mockedSouth2.trigger.mock.calls.length, 1);
      assert.strictEqual(mockedNorth1.trigger.mock.calls.length, 1);
      assert.deepStrictEqual(mockedNorth1.trigger.mock.calls[0].arguments, [testData.scanMode.list[0]]);
      assert.strictEqual(mockedNorth2.trigger.mock.calls.length, 1);
      // History query norths take part in the same fan-out: their caching trigger scan mode used to
      // be configurable but was never actually fired.
      assert.strictEqual(mockedHistoryQuery1.triggerNorth.mock.calls.length, 1);
      assert.deepStrictEqual(mockedHistoryQuery1.triggerNorth.mock.calls[0].arguments, [testData.scanMode.list[0]]);
    });

    it('should fan out a scan-mode tick to a scheduled configuration workflow via the wired run callback', async () => {
      givenSouth1Workflows(buildWorkflow({ identityKeyFields: ['nodeId'] }));
      givenScanModes(testData.scanMode.list[0]);
      await engine.start(northList, southList, historyList);

      const callback = mock.fn(async () => undefined);
      engine.setWorkflowRunCallback(callback);

      fireCron();

      assert.strictEqual(callback.mock.calls.length, 1);
      assert.deepStrictEqual(callback.mock.calls[0].arguments, [testData.south.list[0].id, 'workflowId1']);
    });

    it('should not fan out to a workflow with no scan mode (manual-only) or a disabled workflow', async () => {
      givenSouth1Workflows(
        buildWorkflow({ name: 'Manual only', scanMode: null }),
        buildWorkflow({ id: 'workflowId2', name: 'Manual only', enabled: false })
      );
      givenScanModes(testData.scanMode.list[0]);
      await engine.start(northList, southList, historyList);

      const callback = mock.fn(async () => undefined);
      engine.setWorkflowRunCallback(callback);

      fireCron();

      assert.strictEqual(callback.mock.calls.length, 0);
    });

    it('should log rather than throw when the wired run callback rejects', async () => {
      givenSouth1Workflows(buildWorkflow());
      givenScanModes(testData.scanMode.list[0]);
      await engine.start(northList, southList, historyList);
      engine.setWorkflowRunCallback(
        mock.fn(async () => {
          throw new Error('south not running');
        })
      );

      assert.doesNotThrow(() => fireCron());
      await flushPromises();

      assert.ok(loggedError('Error running scheduled configuration workflow "Reactor discovery"'));
    });

    it('should be a silent no-op when no run callback has been wired yet', async () => {
      givenSouth1Workflows(buildWorkflow());
      givenScanModes(testData.scanMode.list[0]);
      await engine.start(northList, southList, historyList);

      assert.doesNotThrow(() => fireCron());
    });

    it("reloadWorkflows should replace only the calling south connector's contribution to the schedule", async () => {
      await engine.start(northList, southList, historyList);
      assert.strictEqual(engine['workflowsByScanModeId'].size, 0);

      const workflowForSouth1 = buildWorkflow({ name: 'South 1 workflow' });
      givenSouth1Workflows(workflowForSouth1);

      engine.reloadWorkflows(testData.south.list[0].id);
      assert.deepStrictEqual(engine['workflowsByScanModeId'].get(testData.scanMode.list[0].id), [workflowForSouth1]);

      // Reloading again with an empty list for that south removes its contribution entirely,
      // without needing to touch any other south's entries in the same scan-mode bucket.
      givenSouth1Workflows();
      engine.reloadWorkflows(testData.south.list[0].id);
      assert.strictEqual(engine['workflowsByScanModeId'].has(testData.scanMode.list[0].id), false);
    });

    it('createScanMode should add a new cron', async () => {
      await engine.start(northList, southList, historyList);
      const scanMode = testData.scanMode.list[0];

      await engine.createScanMode(scanMode);

      assert.strictEqual(mocks.cron.CronJob.mock.calls.length, 1);
      assert.ok(engine['cronByScanModeId'].has(scanMode.id));
    });

    it('deleteScanMode should stop and remove the cron', async () => {
      const scanMode = testData.scanMode.list[0];
      givenScanModes(scanMode);
      await engine.start(northList, southList, historyList);
      assert.ok(engine['cronByScanModeId'].has(scanMode.id));

      engine.deleteScanMode(scanMode.id);

      assert.strictEqual(cronJob.stop.mock.calls.length, 1);
      assert.ok(!engine['cronByScanModeId'].has(scanMode.id));
    });

    it('deleteScanMode should no-op for a scan mode with no cron', () => {
      assert.doesNotThrow(() => engine.deleteScanMode('never-had-a-cron'));
      assert.strictEqual(cronJob.stop.mock.calls.length, 0);
    });

    it('should tear down every scan-mode cron on stop()', async () => {
      givenScanModes(testData.scanMode.list[0], testData.scanMode.list[1]);
      await engine.start(northList, southList, historyList);
      assert.strictEqual(engine['cronByScanModeId'].size, 2);

      await engine.stop();

      assert.strictEqual(engine['cronByScanModeId'].size, 0);
      assert.strictEqual(cronJob.stop.mock.calls.length, 2);
    });
  });
});
