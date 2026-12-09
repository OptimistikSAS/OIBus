import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import type HistoryQueryMetricsRepository from '../../repository/metrics/history-query-metrics.repository';
import HistoryQueryMock from '../../tests/__mocks__/history-query.mock';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createMock } from '../../tests/utils/test-utils';
import HistoryQueryMetricsService from './history-query-metrics.service';

let historyQueryMetricsRepository: Mocked<HistoryQueryMetricsRepository>;
let historyQueryMock: HistoryQueryMock;
let service: HistoryQueryMetricsService;

describe('HistoryMetricsService', () => {
  beforeEach(() => {
    historyQueryMetricsRepository = createMock<HistoryQueryMetricsRepository>();
    historyQueryMock = new HistoryQueryMock(testData.historyQueries.list[0]);
    mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });
    // The repository returns the persisted subset (no north current* sizes) — mirror that in the mock.
    const { currentCacheSize: _c, currentErrorSize: _e, currentArchiveSize: _a, ...northPersisted } = testData.historyQueries.metrics.north;
    historyQueryMetricsRepository.getMetrics.mock.mockImplementation(() =>
      JSON.parse(JSON.stringify({ ...testData.historyQueries.metrics, north: northPersisted }))
    );
    service = new HistoryQueryMetricsService(historyQueryMock, historyQueryMetricsRepository);
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should be properly initialised', () => {
    service.initMetrics();
    assert.deepStrictEqual(historyQueryMetricsRepository.initMetrics.mock.calls[0].arguments, [testData.historyQueries.list[0].id]);
    assert.deepStrictEqual(service.metrics, testData.historyQueries.metrics);
  });

  it('should update in-memory metrics synchronously and coalesce DB writes', () => {
    // Fire the full sequence of events in a single tick. In-memory metrics
    // must update synchronously after each emit, but the DB write is debounced
    // — we expect exactly one repository.updateMetrics call after the timer.
    // North current sizes are pulled live from the cache service (getNorthCacheSizes), not
    // carried by the event payload — so we drive them through the mock; the 'north-cache-size'
    // event only acts as a flush trigger.
    historyQueryMock.getNorthCacheSizes.mock.mockImplementation(() => ({ cache: 999, error: 888, archive: 777 }));
    historyQueryMock.metricsEvent.emit('north-cache-size', { cache: 999, error: 888, archive: 777 });
    assert.strictEqual(service.metrics.north.currentCacheSize, 999);
    assert.strictEqual(service.metrics.north.currentErrorSize, 888);
    assert.strictEqual(service.metrics.north.currentArchiveSize, 777);

    historyQueryMock.metricsEvent.emit('north-connect', { lastConnection: testData.constants.dates.DATE_1 });
    assert.strictEqual(service.metrics.north.lastConnection, testData.constants.dates.DATE_1);

    historyQueryMock.metricsEvent.emit('north-run-start', { lastRunStart: testData.constants.dates.DATE_2 });
    assert.strictEqual(service.metrics.north.lastRunStart, testData.constants.dates.DATE_2);

    historyQueryMock.metricsEvent.emit('north-run-end', {
      lastRunDuration: 888,
      metadata: { contentSize: 10, contentFile: 'file.csv' },
      action: 'sent'
    });
    historyQueryMock.metricsEvent.emit('north-run-end', {
      lastRunDuration: 888,
      metadata: { contentSize: 10, contentFile: 'file.csv' },
      action: 'archived'
    });
    historyQueryMock.metricsEvent.emit('north-run-end', {
      lastRunDuration: 888,
      metadata: { contentSize: 10, contentFile: 'file.csv' },
      action: 'errored'
    });
    historyQueryMock.metricsEvent.emit('north-cache-content-size', 123);

    historyQueryMock.metricsEvent.emit('south-connect', { lastConnection: testData.constants.dates.DATE_1 });
    historyQueryMock.metricsEvent.emit('south-run-start', { lastRunStart: testData.constants.dates.DATE_2 });
    historyQueryMock.metricsEvent.emit('south-run-end', { lastRunDuration: 999 });
    historyQueryMock.metricsEvent.emit('south-add-values', { numberOfValuesRetrieved: 10, lastValueRetrieved: {} });
    historyQueryMock.metricsEvent.emit('south-add-file', { lastFileRetrieved: 'last file retrieved' });
    historyQueryMock.metricsEvent.emit('south-history-query-start', { running: true });
    historyQueryMock.metricsEvent.emit('south-history-query-interval', {
      running: true,
      intervalProgress: 25,
      currentIntervalStart: testData.constants.dates.DATE_1,
      currentIntervalEnd: testData.constants.dates.DATE_3,
      currentIntervalNumber: 2,
      numberOfIntervals: 10,
      itemName: 'item1',
      currentItemNumber: 1,
      numberOfItems: 3,
      itemIntervalProgress: 0.5,
      itemIntervalNumber: 2,
      itemNumberOfIntervals: 10
    });
    const itemsStatus = [
      {
        itemId: 'id1',
        itemName: 'item1',
        status: 'running' as const,
        lastValueTimestamp: testData.constants.dates.DATE_1,
        recordsCount: 5
      },
      { itemId: 'id2', itemName: 'item2', status: 'pending' as const, lastValueTimestamp: null, recordsCount: 0 }
    ];
    historyQueryMock.metricsEvent.emit('south-history-query-item', {
      itemName: 'item1',
      currentItemNumber: 1,
      numberOfItems: 3,
      itemsStatus
    });
    historyQueryMock.metricsEvent.emit('south-history-query-stop', { running: false });

    assert.deepStrictEqual(service.metrics.historyMetrics.itemsStatus, itemsStatus);
    assert.strictEqual(service.metrics.historyMetrics.itemName, 'item1');
    assert.strictEqual(service.metrics.historyMetrics.currentItemNumber, 1);
    assert.strictEqual(service.metrics.historyMetrics.numberOfItems, 3);
    assert.strictEqual(service.metrics.historyMetrics.itemIntervalProgress, 0.5);
    assert.strictEqual(service.metrics.historyMetrics.itemIntervalNumber, 2);
    assert.strictEqual(service.metrics.historyMetrics.itemNumberOfIntervals, 10);

    // Still no DB write — debounce timer hasn't fired.
    assert.strictEqual(historyQueryMetricsRepository.updateMetrics.mock.calls.length, 0);

    // Advance past the flush interval; one coalesced write with the final
    // cumulative state.
    mock.timers.tick(1000);
    assert.strictEqual(historyQueryMetricsRepository.updateMetrics.mock.calls.length, 1);
    // updateMetrics persists only the persisted subset — north current* sizes are not written (read live).
    const { currentCacheSize: _c, currentErrorSize: _e, currentArchiveSize: _a, ...northBase } = testData.historyQueries.metrics.north;
    assert.deepStrictEqual(historyQueryMetricsRepository.updateMetrics.mock.calls[0].arguments, [
      testData.historyQueries.list[0].id,
      {
        ...testData.historyQueries.metrics,
        north: {
          ...northBase,
          lastConnection: testData.constants.dates.DATE_1,
          lastRunStart: testData.constants.dates.DATE_2,
          lastRunDuration: 888,
          contentCachedSize: testData.historyQueries.metrics.north.contentCachedSize + 123,
          contentSentSize: testData.historyQueries.metrics.north.contentSentSize + 20,
          contentArchivedSize: testData.historyQueries.metrics.north.contentArchivedSize + 10,
          contentErroredSize: testData.historyQueries.metrics.north.contentErroredSize + 10,
          lastContentSent: 'file.csv'
        },
        south: {
          ...testData.historyQueries.metrics.south,
          lastConnection: testData.constants.dates.DATE_1,
          lastRunStart: testData.constants.dates.DATE_2,
          lastRunDuration: 999,
          numberOfValuesRetrieved: testData.historyQueries.metrics.south.numberOfValuesRetrieved + 10,
          lastValueRetrieved: {},
          lastFileRetrieved: 'last file retrieved',
          numberOfFilesRetrieved: testData.historyQueries.metrics.south.numberOfFilesRetrieved + 1
        },
        historyMetrics: {
          ...testData.historyQueries.metrics.historyMetrics,
          running: false,
          intervalProgress: 25,
          currentIntervalStart: testData.constants.dates.DATE_1,
          currentIntervalEnd: testData.constants.dates.DATE_3,
          currentIntervalNumber: 2,
          numberOfIntervals: 10,
          itemName: 'item1',
          currentItemNumber: 1,
          numberOfItems: 3,
          itemIntervalProgress: 0.5,
          itemIntervalNumber: 2,
          itemNumberOfIntervals: 10,
          itemsStatus
        }
      }
    ]);
  });

  it('should flush pending metrics on destroy so the last state survives shutdown', () => {
    historyQueryMock.metricsEvent.emit('north-cache-content-size', 99);
    assert.strictEqual(historyQueryMetricsRepository.updateMetrics.mock.calls.length, 0);
    service.destroy();
    assert.strictEqual(historyQueryMetricsRepository.updateMetrics.mock.calls.length, 1);
  });

  it('should cancel a pending flush on resetMetrics so it cannot race the re-init', () => {
    historyQueryMock.metricsEvent.emit('north-cache-content-size', 99);
    service.resetMetrics();
    mock.timers.tick(1000);
    assert.strictEqual(historyQueryMetricsRepository.updateMetrics.mock.calls.length, 0);
  });

  it('should reset metrics', () => {
    service.resetMetrics();
    assert.ok(historyQueryMetricsRepository.removeMetrics.mock.calls.length > 0);
    assert.ok(historyQueryMetricsRepository.initMetrics.mock.calls.length > 0);
  });

  it('should properly clean up listeners on destroy', () => {
    const metricsEventOffSpy = mock.method(historyQueryMock.metricsEvent, 'off');

    service.destroy();

    const offEvents = metricsEventOffSpy.mock.calls.map(c => c.arguments[0]);
    assert.ok(offEvents.includes('north-connect'));
    assert.ok(offEvents.includes('north-run-start'));
    assert.ok(offEvents.includes('north-run-end'));
    assert.ok(offEvents.includes('north-cache-size'));
    assert.ok(offEvents.includes('north-cache-content-size'));
    assert.ok(offEvents.includes('south-connect'));
    assert.ok(offEvents.includes('south-run-start'));
    assert.ok(offEvents.includes('south-run-end'));
    assert.ok(offEvents.includes('south-history-query-start'));
    assert.ok(offEvents.includes('south-history-query-interval'));
    assert.ok(offEvents.includes('south-history-query-item'));
    assert.ok(offEvents.includes('south-history-query-stop'));
    assert.ok(offEvents.includes('south-add-values'));
    assert.ok(offEvents.includes('south-add-file'));
  });

  it('should count what happened during the period and start again once taken', () => {
    historyQueryMock.metricsEvent.emit('south-connect', { lastConnection: testData.constants.dates.FAKE_NOW });
    historyQueryMock.metricsEvent.emit('north-connect', { lastConnection: testData.constants.dates.FAKE_NOW });
    historyQueryMock.metricsEvent.emit('south-history-query-start', { running: true });
    historyQueryMock.metricsEvent.emit('south-history-query-interval', {
      running: true,
      intervalProgress: 0.4,
      currentIntervalStart: testData.constants.dates.DATE_1,
      currentIntervalEnd: testData.constants.dates.DATE_2,
      currentIntervalNumber: 2,
      numberOfIntervals: 5
    });
    historyQueryMock.metricsEvent.emit('south-add-values', {
      numberOfValuesRetrieved: 10,
      lastValueRetrieved: null,
      newestValueTimestamp: '2020-06-01T00:00:00.000Z'
    });
    historyQueryMock.metricsEvent.emit('south-add-values', {
      numberOfValuesRetrieved: 5,
      lastValueRetrieved: null,
      newestValueTimestamp: null
    });
    historyQueryMock.metricsEvent.emit('south-add-file', { lastFileRetrieved: 'file.csv' });
    historyQueryMock.metricsEvent.emit('north-run-end', {
      lastRunDuration: 30,
      metadata: { contentSize: 100, contentFile: 'file.csv', numberOfElement: 15, createdAt: '2021-01-01T23:59:58.000Z' },
      action: 'sent'
    });
    // The North loses its connection, the South stops as the query is done
    historyQueryMock.metricsEvent.emit('north-disconnect', { expected: false });
    historyQueryMock.metricsEvent.emit('south-history-query-stop', { running: false });
    historyQueryMock.metricsEvent.emit('south-disconnect', { expected: true });

    assert.deepStrictEqual(service.takePeriodCounters(), {
      running: true,
      progress: 0.4,
      valuesRetrieved: 15,
      filesRetrieved: 1,
      newestValueTimestamp: '2020-06-01T00:00:00.000Z',
      southDisconnections: 0,
      northDisconnections: 1,
      northRunCount: 1,
      northRunDurationMax: 30,
      contentsSent: 1,
      elementsSent: 15,
      bytesSent: 100,
      sendFailures: 0,
      contentsArchived: 0,
      deliveryDelayCount: 1,
      deliveryDelayAverage: 2000,
      deliveryDelayMax: 2000
    });
    // Not running anymore: the next period has nothing to report but the progress reached
    assert.deepStrictEqual(service.takePeriodCounters(), {
      running: false,
      progress: 0.4,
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
    });
  });

  it('should not report as running a history query whose persisted metrics say so, without a run in this process', () => {
    // Persisted after a crash during a run
    service['_metrics'].historyMetrics = { ...service['_metrics'].historyMetrics, running: true };

    assert.strictEqual(service.takePeriodCounters().running, false);

    historyQueryMock.metricsEvent.emit('south-history-query-start', { running: true });
    service.takePeriodCounters();
    // Still querying in the next period
    assert.strictEqual(service.takePeriodCounters().running, true);
  });

  it('should have no progress before the first interval', () => {
    service['_metrics'].historyMetrics = { ...service['_metrics'].historyMetrics, numberOfIntervals: 0 };

    assert.partialDeepStrictEqual(service.takePeriodCounters(), { progress: null });
  });

  it('should give the north cache queue and sizes', () => {
    historyQueryMock.getNorthCacheQueue.mock.mockImplementation(() => ({ contents: 3, oldestCreatedAt: testData.constants.dates.DATE_1 }));

    assert.deepStrictEqual(service.getNorthCacheQueue(), { contents: 3, oldestCreatedAt: testData.constants.dates.DATE_1 });
    assert.deepStrictEqual(service.getNorthCacheSizes(), { cache: 10, error: 20, archive: 30 });
  });
});
