import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import testData from '../tests/utils/test-data';
import { mockModule, reloadModule, flushPromises } from '../tests/utils/test-utils';
import NorthConnectorMock from '../tests/__mocks__/north-connector.mock';
import SouthConnectorMock from '../tests/__mocks__/south-connector.mock';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import type NorthConnector from '../north/north-connector';
import type { NorthSettings } from '../../shared/model/north-settings.model';
import type SouthConnector from '../south/south-connector';
import type { SouthItemSettings, SouthSettings } from '../../shared/model/south-settings.model';
import type { CacheContentUpdateCommand, CacheMetadataSource, OIBusContent } from '../../shared/model/engine.model';
import type HistoryQueryClass from './history-query';
import HistoryQueryStoppedError from './history-query-stopped-error';

const nodeRequire = createRequire(import.meta.url);

describe('HistoryQuery enabled', () => {
  let HistoryQuery: typeof HistoryQueryClass;
  let historyQuery: HistoryQueryClass;

  // Separate mock-typed references so we can access .mock properties without casts
  let mockedNorth1Mock: NorthConnectorMock;
  let mockedSouth1Mock: SouthConnectorMock;

  // Real-typed references for passing to constructors and HistoryQuery internals
  let mockedNorth1: NorthConnector<NorthSettings>;
  let mockedSouth1: SouthConnector<SouthSettings, SouthItemSettings>;

  const logger = new PinoLogger();

  const utilsExports = {
    delay: mock.fn(async () => undefined),
    createFolder: mock.fn(async () => undefined),
    generateIntervals: mock.fn(
      (_startTime: unknown, _endTime: unknown, _maxReadInterval?: unknown) =>
        [] as Array<{
          start: string;
          end: string;
        }>
    )
  };

  before(() => {
    // Mock service/utils to prevent real delays and folder creation
    mockModule(nodeRequire, '../service/utils', utilsExports);
    mockModule(nodeRequire, '../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => logger) },
      default: class {}
    });

    HistoryQuery = reloadModule<{ default: typeof HistoryQueryClass }>(nodeRequire, './history-query').default;
  });

  beforeEach(async () => {
    mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });
    utilsExports.generateIntervals = mock.fn(() => []);
    for (const fn of [logger.trace, logger.debug, logger.info, logger.warn, logger.error]) {
      fn.mock.resetCalls();
    }

    mockedNorth1Mock = new NorthConnectorMock(testData.north.list[0]);
    mockedSouth1Mock = new SouthConnectorMock(testData.south.list[0]);
    // structural mocks — satisfy connector interfaces at injection boundaries
    mockedNorth1 = mockedNorth1Mock as unknown as NorthConnector<NorthSettings>;
    mockedSouth1 = mockedSouth1Mock as unknown as SouthConnector<SouthSettings, SouthItemSettings>;

    historyQuery = new HistoryQuery(testData.historyQueries.list[0], mockedNorth1, mockedSouth1);
  });

  afterEach(async () => {
    await historyQuery.stop();
    mock.timers.reset();
    mock.restoreAll();
    mockedSouth1Mock.connectedEvent.removeAllListeners();
    mockedSouth1Mock.metricsEvent.removeAllListeners();
    mockedNorth1Mock.metricsEvent.removeAllListeners();
  });

  it('should be properly initialized', async () => {
    await historyQuery.start();

    assert.strictEqual(mockedNorth1Mock.start.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1Mock.start.mock.calls.length, 1);
    assert.deepStrictEqual(historyQuery.historyQueryConfiguration, testData.historyQueries.list[0]);
  });

  it('should start south connector', async () => {
    const clearIntervalMock = mock.method(globalThis, 'clearInterval');
    mockedSouth1Mock.historyQueryHandler = mock.fn(async () => undefined);

    await historyQuery.start();
    mockedSouth1Mock.connectedEvent.emit('connected');

    assert.strictEqual(mockedSouth1Mock.start.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1Mock.historyQueryHandler.mock.calls.length, 1);
    assert.deepStrictEqual(
      mockedSouth1Mock.historyQueryHandler.mock.calls[0].arguments[0],
      testData.historyQueries.list[0].items.map(item => ({
        ...item,
        scanMode: {
          type: 'cron',
          cron: '',
          interval: null,
          activationWindow: null,
          description: '',
          id: 'history',
          name: 'history',
          createdBy: '',
          updatedBy: '',
          createdAt: '',
          updatedAt: ''
        },
        group: null,
        syncWithGroup: false,
        maxReadInterval: 3600,
        readDelay: 200,
        startTimeOffset: null,
        endTimeOffset: null,
        recoveryStrategy: null
      }))
    );
    assert.deepStrictEqual(
      mockedSouth1Mock.historyQueryHandler.mock.calls[0].arguments[1],
      testData.historyQueries.list[0].queryTimeRange.startTime
    );
    assert.deepStrictEqual(
      mockedSouth1Mock.historyQueryHandler.mock.calls[0].arguments[2],
      testData.historyQueries.list[0].queryTimeRange.endTime
    );
    assert.strictEqual(clearIntervalMock.mock.calls.length, 0);

    mockedSouth1Mock.connectedEvent.emit('connected');
    assert.strictEqual(clearIntervalMock.mock.calls.length, 1);
  });

  it('should start south connector with error', async () => {
    let handlerCallCount = 0;
    mockedSouth1Mock.historyQueryHandler = mock.fn(async () => {
      handlerCallCount++;
      if (handlerCallCount <= 2) throw 'error';
    });

    await historyQuery.start();
    assert.strictEqual(mockedSouth1Mock.start.mock.calls.length, 1);
    assert.strictEqual(mockedNorth1Mock.start.mock.calls.length, 1);

    mockedSouth1Mock.connectedEvent.emit('connected');

    await flushPromises();
    assert.strictEqual(mockedSouth1Mock.historyQueryHandler.mock.calls.length, 1);
    assert.deepStrictEqual(
      mockedSouth1Mock.historyQueryHandler.mock.calls[0].arguments[0],
      testData.historyQueries.list[0].items.map(item => ({
        ...item,
        scanMode: {
          type: 'cron',
          cron: '',
          interval: null,
          activationWindow: null,
          description: '',
          id: 'history',
          name: 'history',
          createdBy: '',
          updatedBy: '',
          createdAt: '',
          updatedAt: ''
        },
        group: null,
        syncWithGroup: false,
        maxReadInterval: 3600,
        readDelay: 200,
        startTimeOffset: null,
        endTimeOffset: null,
        recoveryStrategy: null
      }))
    );

    assert.strictEqual(mockedSouth1Mock.start.mock.calls.length, 2);
    assert.strictEqual(mockedSouth1Mock.stop.mock.calls.length, 1);

    historyQuery.historyQueryConfiguration = { ...testData.historyQueries.list[0], status: 'PENDING' };
    mockedSouth1Mock.connectedEvent.emit('connected');
    await flushPromises();

    assert.strictEqual(mockedSouth1Mock.start.mock.calls.length, 2);
    assert.strictEqual(mockedSouth1Mock.stop.mock.calls.length, 1);
  });

  it('should cache the content of the south once the north cache has space', async () => {
    await historyQuery.start();
    let releaseSpace!: () => void;
    mockedNorth1Mock.waitForCacheSpace = mock.fn(() => new Promise<void>(resolve => (releaseSpace = resolve)));
    const content = { type: 'time-values', content: [] } as OIBusContent;
    const source = { source: 'south', southId: 'id', queryTime: '', items: [] } as unknown as CacheMetadataSource;

    const caching = historyQuery.cacheContent(content, source);
    await flushPromises();
    // Held back while the cache is full, instead of being dropped by the north
    assert.strictEqual(mockedNorth1Mock.cacheContent.mock.calls.length, 0);

    releaseSpace();
    await caching;
    assert.deepStrictEqual(mockedNorth1Mock.cacheContent.mock.calls[0].arguments, [content, source]);
  });

  it('should stop waiting for cache space when stopping, before waiting for the south', async () => {
    await historyQuery.start();
    let signal!: AbortSignal;
    mockedNorth1Mock.waitForCacheSpace = mock.fn(async (waitSignal: AbortSignal) => {
      signal = waitSignal;
    });
    await historyQuery.cacheContent(
      { type: 'time-values', content: [] } as OIBusContent,
      {
        source: 'south'
      } as unknown as CacheMetadataSource
    );
    // The south waits for its run, itself waiting for a cache that may never empty
    mockedSouth1Mock.stop = mock.fn(async () => {
      assert.strictEqual(signal.aborted, true);
    });

    await historyQuery.stop();

    assert.strictEqual(mockedSouth1Mock.stop.mock.calls.length, 1);
    // Recognised by the souths that go on reading after a cache error (OPC UA HA)
    assert.ok(signal.reason instanceof HistoryQueryStoppedError);

    // A restart waits again
    await historyQuery.start();
    await historyQuery.cacheContent(
      { type: 'time-values', content: [] } as OIBusContent,
      {
        source: 'south'
      } as unknown as CacheMetadataSource
    );
    assert.strictEqual(signal.aborted, false);
  });

  it('should not report as an error a run interrupted by a stop', async () => {
    let failRun!: (error: Error) => void;
    mockedSouth1Mock.historyQueryHandler = mock.fn(() => new Promise<void>((_resolve, reject) => (failRun = reject)));
    await historyQuery.start();
    mockedSouth1Mock.connectedEvent.emit('connected');

    const metricsListener = mock.fn();
    historyQuery.metricsEvent.on('south-history-query-stop', metricsListener);
    await historyQuery.stop();
    failRun(new HistoryQueryStoppedError());
    await flushPromises();

    assert.strictEqual(logger.error.mock.calls.length, 0);
    assert.ok(logger.debug.mock.calls.some(c => String(c.arguments[0]).startsWith('History query interrupted by a stop')));
    assert.strictEqual(mockedSouth1Mock.start.mock.calls.length, 1);
    // No longer shown as running
    assert.deepStrictEqual(
      metricsListener.mock.calls.map(c => c.arguments[0]),
      [{ running: false }]
    );
  });

  it('should not report a run interrupted by a stop as stopped once restarted', async () => {
    let failRun!: (error: Error) => void;
    mockedSouth1Mock.historyQueryHandler = mock.fn(() => new Promise<void>((_resolve, reject) => (failRun = reject)));
    await historyQuery.start();
    mockedSouth1Mock.connectedEvent.emit('connected');
    const failFirstRun = failRun;
    const metricsListener = mock.fn();
    historyQuery.metricsEvent.on('south-history-query-stop', metricsListener);

    // The first run outlives the stop (source not answering) and fails after the restart
    await historyQuery.stop();
    await historyQuery.start();
    failFirstRun(new HistoryQueryStoppedError());
    await flushPromises();

    // The run of the restart is the one running now
    assert.strictEqual(metricsListener.mock.calls.length, 0);
  });

  it('should not retry a failed run once the history query was stopped, even if restarted since', async () => {
    let releaseDelay!: () => void;
    utilsExports.delay = mock.fn(() => new Promise<undefined>(resolve => (releaseDelay = () => resolve(undefined))));
    mockedSouth1Mock.historyQueryHandler = mock.fn(async () => {
      throw new Error('error');
    });

    await historyQuery.start();
    mockedSouth1Mock.connectedEvent.emit('connected');
    await flushPromises();

    // Stopped and restarted (settings updated) while the failed run waits before its retry
    await historyQuery.stop();
    await historyQuery.start();
    assert.strictEqual(mockedSouth1Mock.stop.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1Mock.start.mock.calls.length, 2);

    releaseDelay();
    await flushPromises();

    // The restart already queries again: restarting the south once more would run a second history query alongside it
    assert.strictEqual(mockedSouth1Mock.stop.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1Mock.start.mock.calls.length, 2);
    utilsExports.delay = mock.fn(async () => undefined);
  });

  it('should properly stop', async () => {
    const clearIntervalMock = mock.method(globalThis, 'clearInterval');
    // historyQueryHandler must return a promise so the connected event handler can set up setInterval
    mockedSouth1Mock.historyQueryHandler = mock.fn(async () => undefined);

    let southConnectedEventRemoved!: number;
    let southStopCalled!: number;
    let southMetricsEventRemoved!: number;
    let northStopCalled!: number;
    let northMetricsEventRemoved!: number;

    // @ts-expect-error overriding EventEmitter method to capture timestamp
    mockedSouth1Mock.connectedEvent.removeAllListeners = () => {
      southConnectedEventRemoved = performance.now();
    };
    mockedSouth1Mock.stop = mock.fn(async () => {
      southStopCalled = performance.now();
    });
    // @ts-expect-error overriding EventEmitter method to capture timestamp
    mockedSouth1Mock.metricsEvent.removeAllListeners = () => {
      southMetricsEventRemoved = performance.now();
    };

    mockedNorth1Mock.stop = mock.fn(async () => {
      northStopCalled = performance.now();
    });
    // @ts-expect-error overriding EventEmitter method to capture timestamp
    mockedNorth1Mock.metricsEvent.removeAllListeners = () => {
      northMetricsEventRemoved = performance.now();
    };

    await historyQuery.start();
    mockedSouth1Mock.connectedEvent.emit('connected');
    await historyQuery.stop();

    // Verify call ordering via performance.now() timestamps
    const expectedOrder = [
      southConnectedEventRemoved,
      southStopCalled,
      southMetricsEventRemoved,
      northStopCalled,
      northMetricsEventRemoved
    ];
    assert.deepStrictEqual(
      expectedOrder,
      expectedOrder.slice().sort((a, b) => a - b)
    );

    // Safety check: if performance.now() were accidentally mocked to return 0, all values would be 0
    assert.notStrictEqual(
      expectedOrder.reduce((sum, val) => sum + val, 0),
      0
    );

    assert.strictEqual(clearIntervalMock.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1Mock.stop.mock.calls.length, 1);
    assert.strictEqual(mockedNorth1Mock.stop.mock.calls.length, 1);
    assert.strictEqual(mockedNorth1Mock.resetCache.mock.calls.length, 0);
    assert.strictEqual(mockedSouth1Mock.resetCache.mock.calls.length, 0);

    // Reset to verify idempotent second stop()
    mockedSouth1Mock.stop.mock.resetCalls();
    mockedNorth1Mock.stop.mock.resetCalls();
    await historyQuery.stop();
    assert.strictEqual(logger.debug.mock.calls.length, 0);

    await historyQuery.resetCache();
    assert.strictEqual(mockedNorth1Mock.resetCache.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1Mock.resetCache.mock.calls.length, 1);
  });

  it('should properly finish and not stop', async () => {
    const stopMock = mock.method(
      historyQuery,
      'stop',
      mock.fn(async () => undefined)
    );
    mockedSouth1.historyIsRunning = true;
    mockedNorth1Mock.isCacheEmpty = mock.fn(() => {
      // first call returns false, subsequent calls return true
      const callCount = mockedNorth1Mock.isCacheEmpty.mock.calls.length;
      return callCount > 1;
    });

    await historyQuery.start();
    await historyQuery.finish();

    assert.ok(logger.trace.mock.calls.some(c => (c.arguments[0] as string).includes('is still running')));
    assert.strictEqual(stopMock.mock.calls.length, 0);

    await historyQuery.finish();
    assert.strictEqual(logger.trace.mock.calls.length, 2);

    mockedSouth1.historyIsRunning = false;
    await historyQuery.finish();
    assert.ok(
      logger.info.mock.calls.some(c =>
        (c.arguments[0] as string).includes(`Finish History query "${testData.historyQueries.list[0].name}"`)
      )
    );
  });

  it('should properly refresh logger', async () => {
    mock.method(
      historyQuery,
      'stop',
      mock.fn(async () => undefined)
    );
    // isCacheEmpty must return true so finish() takes the info branch
    mockedNorth1Mock.isCacheEmpty = mock.fn(() => true);
    const callsBefore = logger.info.mock.calls.length;
    historyQuery.refreshLogger();
    await historyQuery.finish();
    assert.strictEqual(logger.info.mock.calls.length, callsBefore + 1);
  });

  it('should listen on metrics', async () => {
    const emitMock = mock.method(historyQuery.metricsEvent, 'emit');
    mockedSouth1Mock.historyQueryHandler = mock.fn(async () => undefined);

    await historyQuery.start();

    mockedNorth1Mock.metricsEvent.emit('connect', {});
    assert.ok(emitMock.mock.calls.some(c => c.arguments[0] === 'north-connect'));

    mockedNorth1Mock.metricsEvent.emit('run-start', {});
    assert.ok(emitMock.mock.calls.some(c => c.arguments[0] === 'north-run-start'));

    mockedNorth1Mock.metricsEvent.emit('run-end', {});
    assert.ok(emitMock.mock.calls.some(c => c.arguments[0] === 'north-run-end'));

    mockedNorth1Mock.metricsEvent.emit('cache-size', {});
    assert.ok(emitMock.mock.calls.some(c => c.arguments[0] === 'north-cache-size'));

    mockedNorth1Mock.metricsEvent.emit('cache-content-size', 123);
    assert.ok(emitMock.mock.calls.some(c => c.arguments[0] === 'north-cache-content-size' && c.arguments[1] === 123));

    mockedSouth1Mock.metricsEvent.emit('connect', {});
    assert.ok(emitMock.mock.calls.some(c => c.arguments[0] === 'south-connect'));

    mockedSouth1Mock.metricsEvent.emit('run-start', {});
    assert.ok(emitMock.mock.calls.some(c => c.arguments[0] === 'south-run-start'));

    mockedSouth1Mock.metricsEvent.emit('run-end', {});
    assert.ok(emitMock.mock.calls.some(c => c.arguments[0] === 'south-run-end'));

    mockedSouth1Mock.metricsEvent.emit('history-query-interval', {
      currentIntervalStart: testData.constants.dates.DATE_1,
      currentIntervalEnd: testData.constants.dates.DATE_2
    });
    assert.ok(emitMock.mock.calls.some(c => c.arguments[0] === 'south-history-query-interval'));

    // 'south-history-query-start'/'south-history-query-stop' are emitted directly by HistoryQuery
    // itself (not forwarded from a south metricsEvent) around the historyQueryHandler run.
    mockedSouth1Mock.connectedEvent.emit('connected');
    assert.ok(emitMock.mock.calls.some(c => c.arguments[0] === 'south-history-query-start'));
    await flushPromises();
    assert.ok(emitMock.mock.calls.some(c => c.arguments[0] === 'south-history-query-stop'));

    mockedSouth1Mock.metricsEvent.emit('add-values', {});
    assert.ok(emitMock.mock.calls.some(c => c.arguments[0] === 'south-add-values'));

    mockedSouth1Mock.metricsEvent.emit('add-file', {});
    assert.ok(emitMock.mock.calls.some(c => c.arguments[0] === 'south-add-file'));
  });

  it('should compute interval progress against the full, fixed interval list', async () => {
    // Four fixed hour-long slots spanning the whole configured history range, independent of
    // whatever sub-intervals the south connector queries in a given run.
    const fixedIntervals = [
      { start: '2020-03-15T00:00:00.000Z', end: '2020-03-15T01:00:00.000Z' },
      { start: '2020-03-15T01:00:00.000Z', end: '2020-03-15T02:00:00.000Z' },
      { start: '2020-03-15T02:00:00.000Z', end: '2020-03-15T03:00:00.000Z' },
      { start: '2020-03-15T03:00:00.000Z', end: '2020-03-15T04:00:00.000Z' }
    ];
    utilsExports.generateIntervals = mock.fn(() => fixedIntervals);
    const progressHistoryQuery = new HistoryQuery(testData.historyQueries.list[0], mockedNorth1, mockedSouth1);
    const emitMock = mock.method(progressHistoryQuery.metricsEvent, 'emit');
    mockedSouth1Mock.historyQueryHandler = mock.fn(async () => undefined);

    await progressHistoryQuery.start();

    // Reports mid-way through the first slot: not yet fully covered, so 0 of 4 slots done.
    mockedSouth1Mock.metricsEvent.emit('history-query-interval', {
      currentIntervalStart: '2020-03-15T00:00:00.000Z',
      currentIntervalEnd: '2020-03-15T00:30:00.000Z'
    });
    let call = emitMock.mock.calls.find(c => c.arguments[0] === 'south-history-query-interval')!;
    assert.deepStrictEqual(call.arguments[1], {
      running: true,
      intervalProgress: 0,
      currentIntervalStart: '2020-03-15T00:00:00.000Z',
      currentIntervalEnd: '2020-03-15T00:30:00.000Z',
      currentIntervalNumber: 0,
      numberOfIntervals: 4
    });

    // Exactly covers the first two slots: 2 of 4 done, 50% progress.
    emitMock.mock.resetCalls();
    mockedSouth1Mock.metricsEvent.emit('history-query-interval', {
      currentIntervalStart: '2020-03-15T00:00:00.000Z',
      currentIntervalEnd: '2020-03-15T02:00:00.000Z'
    });
    call = emitMock.mock.calls.find(c => c.arguments[0] === 'south-history-query-interval')!;
    assert.deepStrictEqual(call.arguments[1], {
      running: true,
      intervalProgress: 0.5,
      currentIntervalStart: '2020-03-15T00:00:00.000Z',
      currentIntervalEnd: '2020-03-15T02:00:00.000Z',
      currentIntervalNumber: 2,
      numberOfIntervals: 4
    });

    // Covers the whole range: 4 of 4 done, 100% progress.
    emitMock.mock.resetCalls();
    mockedSouth1Mock.metricsEvent.emit('history-query-interval', {
      currentIntervalStart: '2020-03-15T03:00:00.000Z',
      currentIntervalEnd: '2020-03-15T04:00:00.000Z'
    });
    call = emitMock.mock.calls.find(c => c.arguments[0] === 'south-history-query-interval')!;
    assert.deepStrictEqual(call.arguments[1], {
      running: true,
      intervalProgress: 1,
      currentIntervalStart: '2020-03-15T03:00:00.000Z',
      currentIntervalEnd: '2020-03-15T04:00:00.000Z',
      currentIntervalNumber: 4,
      numberOfIntervals: 4
    });

    await progressHistoryQuery.stop();
  });

  it('should report the progress of each interval, from oldest to newest and from newest to oldest', async () => {
    for (const numberOfIntervals of [0, 1, 2, 7, 24]) {
      const instant = (index: number) => new Date(Date.UTC(2020, 2, 15) + index * 1_800_000).toISOString();
      // One-hour slots: instant(2 * i) is a bound and instant(2 * i + 1) is in the middle of a slot
      const fixedIntervals = Array.from({ length: numberOfIntervals }, (_, i) => ({ start: instant(2 * i), end: instant(2 * i + 2) }));
      utilsExports.generateIntervals = mock.fn(() => fixedIntervals);
      const progressHistoryQuery = new HistoryQuery(testData.historyQueries.list[0], mockedNorth1, mockedSouth1);
      const emitMock = mock.method(progressHistoryQuery.metricsEvent, 'emit');
      mockedSouth1Mock.historyQueryHandler = mock.fn(async () => undefined);
      await progressHistoryQuery.start();

      const oldestFirst = Array.from({ length: 2 * numberOfIntervals + 3 }, (_, i) => instant(i - 1));
      for (const currentIntervalEnd of [...oldestFirst, ...oldestFirst.toReversed()]) {
        emitMock.mock.resetCalls();
        mockedSouth1Mock.metricsEvent.emit('history-query-interval', { currentIntervalStart: instant(0), currentIntervalEnd });
        const call = emitMock.mock.calls.find(c => c.arguments[0] === 'south-history-query-interval')!;
        const expected = fixedIntervals.filter(interval => interval.end <= currentIntervalEnd).length;
        assert.deepStrictEqual(call.arguments[1], {
          running: true,
          intervalProgress: expected / (numberOfIntervals || 1),
          currentIntervalStart: instant(0),
          currentIntervalEnd,
          currentIntervalNumber: expected,
          numberOfIntervals: numberOfIntervals || 1
        });
      }
      await progressHistoryQuery.stop();
    }
  });

  it('should get north cache sizes', async () => {
    const cacheSizes = historyQuery.getNorthCacheSizes();
    assert.strictEqual(mockedNorth1Mock.getCacheSizes.mock.calls.length, 1);
    assert.deepStrictEqual(cacheSizes, { cache: 10, error: 20, archive: 30 });
  });

  it('should search cache', async () => {
    const searchParams = {
      start: testData.constants.dates.DATE_1,
      end: testData.constants.dates.DATE_2,
      nameContains: 'file',
      maxNumberOfFilesReturned: 1000
    };
    await historyQuery.searchCacheContent(searchParams);
    assert.strictEqual(mockedNorth1Mock.searchCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(mockedNorth1Mock.searchCacheContent.mock.calls[0].arguments[0], searchParams);
  });

  it('should get file from cache', async () => {
    await historyQuery.getFileFromCache('cache', 'file');
    assert.strictEqual(mockedNorth1Mock.getFileFromCache.mock.calls.length, 1);
    assert.deepStrictEqual(mockedNorth1Mock.getFileFromCache.mock.calls[0].arguments, ['cache', 'file']);
  });

  it('should update cache', async () => {
    const updateCommand: CacheContentUpdateCommand = {
      cache: { remove: [], move: [] },
      archive: { remove: [], move: [] },
      error: { remove: [], move: [] }
    };
    await historyQuery.updateCacheContent(updateCommand);
    assert.strictEqual(mockedNorth1Mock.updateCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(mockedNorth1Mock.updateCacheContent.mock.calls[0].arguments[0], updateCommand);
  });
});
