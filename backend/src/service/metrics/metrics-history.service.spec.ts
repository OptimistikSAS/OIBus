import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import perfHooks from 'node:perf_hooks';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type DataStreamEngine from '../../engine/data-stream-engine';
import { HistoryQueryMetricsPeriod, NorthMetricsPeriod, SouthMetricsPeriod } from '../../model/metrics-history.model';
import type OIAnalyticsCommandRepository from '../../repository/config/oianalytics-command.repository';
import type OIAnalyticsMessageRepository from '../../repository/config/oianalytics-message.repository';
import type OIAnalyticsRegistrationRepository from '../../repository/config/oianalytics-registration.repository';
import type MetricsHistoryRepository from '../../repository/metrics/metrics-history.repository';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { createMock, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { LogCounts } from '../logger/logger.service';
import type OIAnalyticsClient from '../oia/oianalytics-client.service';
import type MetricsHistoryServiceType from './metrics-history.service';

const nodeRequire = createRequire(import.meta.url);

const logger = new PinoLogger();
const loggerService = { createChildLogger: () => logger, takeLogCounts: mock.fn((): Array<LogCounts> => []) };

let MetricsHistoryService: typeof MetricsHistoryServiceType;

const MB = 1024 * 1024;
const PATHS = {
  dataFolder: '/oibus/data',
  databases: {
    config: '/oibus/data/oibus.db',
    cache: '/oibus/data/cache/cache.db',
    logs: '/oibus/data/logs/logs.db',
    metrics: '/missing.db'
  }
};

describe('MetricsHistoryService', () => {
  let repository: Mocked<MetricsHistoryRepository>;
  let engine: Mocked<DataStreamEngine>;
  let registrationRepository: Mocked<OIAnalyticsRegistrationRepository>;
  let messageRepository: Mocked<OIAnalyticsMessageRepository>;
  let commandRepository: Mocked<OIAnalyticsCommandRepository>;
  let client: Mocked<OIAnalyticsClient>;
  let histogram: { enable: ReturnType<typeof mock.fn>; disable: ReturnType<typeof mock.fn>; reset: ReturnType<typeof mock.fn> } & Record<
    string,
    unknown
  >;
  let gcObserver: { callback: (list: { getEntries: () => Array<{ duration: number }> }) => void; observe: ReturnType<typeof mock.fn> };
  let gcDisconnect: ReturnType<typeof mock.fn>;
  let service: MetricsHistoryServiceType;

  before(() => {
    mockModule(nodeRequire, '../logger/logger.service', { loggerService });
    MetricsHistoryService = reloadModule<{ default: typeof MetricsHistoryServiceType }>(nodeRequire, './metrics-history.service').default;
  });

  beforeEach(() => {
    // 30 s before the end of the minute 00:09, itself the last minute of the 10 minutes starting at 00:00
    mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: new Date('2026-01-01T00:09:30.000Z') });
    Object.assign(logger, new PinoLogger());
    loggerService.takeLogCounts = mock.fn((): Array<LogCounts> => []);
    // The process uses half a core: 5 s of CPU time every 10 s
    let cpuTime = 0;
    mock.method(process, 'cpuUsage', () => {
      const usage = { user: cpuTime, system: 0 };
      cpuTime += 5_000_000;
      return usage;
    });
    let rss = 100 * MB;
    mock.method(process, 'memoryUsage', () => {
      rss += 10 * MB;
      return { rss, heapTotal: 50 * MB, heapUsed: 20 * MB, external: 0, arrayBuffers: 0 };
    });
    mock.method(process, 'uptime', () => 3600.4);
    mock.method(process, 'getActiveResourcesInfo', () => ['TCPWrap', 'Timeout']);
    // The machine is busy a quarter of the time
    let cpuTimes = 0;
    mock.method(os, 'cpus', () => {
      cpuTimes += 1000;
      return [{ model: '', speed: 0, times: { user: cpuTimes / 4, nice: 0, sys: 0, irq: 0, idle: (cpuTimes * 3) / 4 } }];
    });
    mock.method(os, 'loadavg', () => [1.5, 1, 0.5]);
    mock.method(os, 'freemem', () => 1000);
    mock.method(os, 'totalmem', () => 2000);
    mock.method(fs, 'statfsSync', () => ({ bavail: 10, blocks: 100, bsize: 4096 }));
    mock.method(fs, 'statSync', (filePath: string) => {
      if (filePath.startsWith('/missing')) return undefined;
      return { size: filePath.endsWith('-wal') ? 10 : 100 };
    });
    mock.method(perfHooks.performance, 'eventLoopUtilization', (reference?: unknown) => ({
      idle: 0,
      active: 0,
      utilization: reference ? 0.25 : 0
    }));
    histogram = {
      enable: mock.fn(),
      disable: mock.fn(),
      reset: mock.fn(),
      count: 5,
      max: 70e6,
      percentile: () => 30e6
    };
    mock.method(perfHooks, 'monitorEventLoopDelay', () => histogram);
    gcDisconnect = mock.fn();
    mock.method(
      perfHooks,
      'PerformanceObserver',
      function (this: Record<string, unknown>, callback: (list: { getEntries: () => Array<{ duration: number }> }) => void) {
        gcObserver = { callback, observe: mock.fn() };
        this.observe = gcObserver.observe;
        this.disconnect = gcDisconnect;
      }
    );

    repository = createMock<MetricsHistoryRepository>();
    engine = createMock<DataStreamEngine>({
      takeConnectorPeriodMetrics: (periodStart: string) => ({
        souths: [{ southId: 'south1', periodStart } as SouthMetricsPeriod],
        norths: [] as Array<NorthMetricsPeriod>,
        historyQueries: [{ historyQueryId: 'history1', periodStart } as HistoryQueryMetricsPeriod]
      })
    });
    registrationRepository = createMock<OIAnalyticsRegistrationRepository>({ get: () => testData.oIAnalytics.registration.completed });
    messageRepository = createMock<OIAnalyticsMessageRepository>({ countPending: () => 3 });
    commandRepository = createMock<OIAnalyticsCommandRepository>({ countPending: () => 1 });
    client = createMock<OIAnalyticsClient>({
      takeLinkStatistics: () => ({ requests: 60, failedRequests: 2, lastContact: '2026-01-01T00:09:00.000Z' })
    });
    service = new MetricsHistoryService(
      repository,
      engine,
      { registrationRepository, messageRepository, commandRepository, client },
      PATHS
    );
  });

  afterEach(() => {
    service.stop();
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should write each connector period when it ends, aligned on the clock', () => {
    service.start();

    mock.timers.tick(29_999);
    assert.strictEqual(repository.saveSouthMetrics.mock.calls.length, 0);

    mock.timers.tick(1);
    assert.deepStrictEqual(engine.takeConnectorPeriodMetrics.mock.calls[0].arguments, ['2026-01-01T00:09:00.000Z']);
    assert.deepStrictEqual(repository.saveSouthMetrics.mock.calls[0].arguments[0], [
      { southId: 'south1', periodStart: '2026-01-01T00:09:00.000Z' }
    ]);
    assert.deepStrictEqual(repository.saveNorthMetrics.mock.calls[0].arguments[0], []);
    assert.deepStrictEqual(repository.saveHistoryQueryMetrics.mock.calls[0].arguments[0], [
      { historyQueryId: 'history1', periodStart: '2026-01-01T00:09:00.000Z' }
    ]);

    mock.timers.tick(60_000);
    assert.deepStrictEqual(engine.takeConnectorPeriodMetrics.mock.calls[1].arguments, ['2026-01-01T00:10:00.000Z']);
  });

  it('should write the engine, host and OIAnalytics metrics and the log counts every 10 minutes', () => {
    loggerService.takeLogCounts = mock.fn((): Array<LogCounts> => [
      { scopeType: 'south', scopeId: 'south1', scopeName: 'South 1', warnCount: 1, errorCount: 2 }
    ]);
    service.start();
    gcObserver.callback({ getEntries: () => [{ duration: 1.5 }, { duration: 2.5 }] });

    // One tick per sample, for the clock to move between them
    mock.timers.tick(10_000);
    mock.timers.tick(10_000);
    mock.timers.tick(10_000);

    assert.deepStrictEqual(gcObserver.observe.mock.calls[0].arguments, [{ entryTypes: ['gc'] }]);
    assert.deepStrictEqual(repository.saveLogCounts.mock.calls[0].arguments[0], [
      {
        periodStart: '2026-01-01T00:00:00.000Z',
        scopeType: 'south',
        scopeId: 'south1',
        scopeName: 'South 1',
        warnCount: 1,
        errorCount: 2
      }
    ]);
    assert.deepStrictEqual(repository.saveEngineMetrics.mock.calls[0].arguments[0], {
      periodStart: '2026-01-01T00:00:00.000Z',
      samples: 3,
      cpuAverage: 0.5,
      cpuMax: 0.5,
      systemCpuAverage: 0.25,
      systemCpuMax: 0.25,
      loadAverage: process.platform === 'win32' ? null : 1.5,
      eventLoopUtilization: 0.25,
      eventLoopDelayP99: 10,
      eventLoopDelayMax: 50,
      gcCount: 2,
      gcDuration: 4,
      rssAverage: 120 * MB,
      rssMax: 130 * MB,
      heapTotalAverage: 50 * MB,
      heapTotalMax: 50 * MB,
      heapUsedAverage: 20 * MB,
      heapUsedMax: 20 * MB,
      freeMemory: 1000,
      totalMemory: 2000,
      diskFree: 40960,
      diskTotal: 409600,
      configDatabaseSize: 110,
      cacheDatabaseSize: 110,
      logsDatabaseSize: 110,
      metricsDatabaseSize: null,
      uptime: 3600,
      activeResources: 2,
      oiaLastContact: '2026-01-01T00:09:00.000Z',
      oiaRequests: 60,
      oiaFailedRequests: 2,
      oiaPendingMessages: 3,
      oiaPendingCommands: 1
    });
    assert.strictEqual(histogram.reset.mock.calls.length, 1);

    // The next engine period ends 10 minutes later, with the counters started again
    mock.timers.tick(9 * 60_000);
    assert.strictEqual(repository.saveEngineMetrics.mock.calls.length, 1);
    mock.timers.tick(60_000);
    assert.strictEqual(repository.saveEngineMetrics.mock.calls.length, 2);
    assert.partialDeepStrictEqual(repository.saveEngineMetrics.mock.calls[1].arguments[0], {
      periodStart: '2026-01-01T00:10:00.000Z',
      gcCount: 0,
      gcDuration: 0
    });
  });

  it('should not report the link with OIAnalytics when OIBus is not registered', () => {
    registrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.pending);
    service.start();

    service.stop();

    assert.partialDeepStrictEqual(repository.saveEngineMetrics.mock.calls[0].arguments[0], {
      oiaLastContact: null,
      oiaRequests: null,
      oiaFailedRequests: null,
      oiaPendingMessages: null,
      oiaPendingCommands: null
    });
    // The requests of a previous registration are not counted in the next one
    assert.strictEqual(client.takeLinkStatistics.mock.calls.length, 1);
    assert.strictEqual(messageRepository.countPending.mock.calls.length, 0);
  });

  it('should write the periods in progress on stop, with one sample when none was taken', () => {
    service.start();
    mock.timers.tick(5_000);

    service.stop();

    assert.deepStrictEqual(engine.takeConnectorPeriodMetrics.mock.calls[0].arguments, ['2026-01-01T00:09:00.000Z']);
    assert.strictEqual(repository.saveLogCounts.mock.calls.length, 0);
    const engineMetrics = repository.saveEngineMetrics.mock.calls[0].arguments[0];
    assert.strictEqual(engineMetrics.periodStart, '2026-01-01T00:00:00.000Z');
    assert.strictEqual(engineMetrics.samples, 1);
    assert.strictEqual(histogram.disable.mock.calls.length, 1);
    assert.strictEqual(gcDisconnect.mock.calls.length, 1);

    // Stopped: nothing more is written, even when stopped again
    mock.timers.tick(60_000);
    service.stop();
    assert.strictEqual(engine.takeConnectorPeriodMetrics.mock.calls.length, 1);
    assert.strictEqual(repository.saveEngineMetrics.mock.calls.length, 1);
  });

  it('should write the periods in progress when the process exits without stopping the history', () => {
    service.start();
    assert.ok(process.listeners('exit').includes(service['onExit']));

    process.emit('exit', 0);

    assert.strictEqual(engine.takeConnectorPeriodMetrics.mock.calls.length, 1);
    assert.strictEqual(repository.saveEngineMetrics.mock.calls.length, 1);
    assert.ok(!process.listeners('exit').includes(service['onExit']));
  });

  it('should leave the metrics which cannot be measured empty', () => {
    mock.method(fs, 'statfsSync', () => {
      throw new Error('statfs error');
    });
    mock.method(os, 'cpus', () => []);
    histogram.count = 0;
    service.start();

    service.stop();

    assert.partialDeepStrictEqual(repository.saveEngineMetrics.mock.calls[0].arguments[0], {
      diskFree: null,
      diskTotal: null,
      systemCpuAverage: null,
      systemCpuMax: null,
      eventLoopDelayP99: null,
      eventLoopDelayMax: null
    });
    assert.ok(logger.debug.mock.calls.some(call => String(call.arguments[0]).includes('statfs error')));
  });

  it('should have no load average on Windows', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      service.start();
      service.stop();
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }

    assert.strictEqual(repository.saveEngineMetrics.mock.calls[0].arguments[0].loadAverage, null);
  });

  it('should log the errors of the writes and keep going', () => {
    repository.saveSouthMetrics.mock.mockImplementation(() => {
      throw new Error('connector write error');
    });
    repository.saveEngineMetrics.mock.mockImplementation(() => {
      throw new Error('engine write error');
    });
    service.start();

    mock.timers.tick(30_000);
    mock.timers.tick(60_000);

    const errors = logger.error.mock.calls.map(call => String(call.arguments[0]));
    assert.ok(errors.includes('Could not write the connector metrics history: connector write error'));
    assert.ok(errors.includes('Could not write the engine metrics history: engine write error'));
    assert.strictEqual(engine.takeConnectorPeriodMetrics.mock.calls.length, 2);
  });

  it('should not write the same period twice when its timer fires early', () => {
    service.start();
    // Simulates a timer firing 1 ms before the end of the period
    service['connectorPeriodStart'] = service['connectorPeriodStart'].plus({ minutes: 1 });
    mock.timers.tick(30_000);

    assert.deepStrictEqual(engine.takeConnectorPeriodMetrics.mock.calls[0].arguments, ['2026-01-01T00:10:00.000Z']);
    assert.strictEqual(service['connectorPeriodStart'].toUTC().toISO(), '2026-01-01T00:11:00.000Z');
  });
});
