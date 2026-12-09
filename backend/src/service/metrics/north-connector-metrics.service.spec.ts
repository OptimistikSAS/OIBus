import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import type NorthConnectorMetricsRepository from '../../repository/metrics/north-connector-metrics.repository';
import NorthConnectorMock from '../../tests/__mocks__/north-connector.mock';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createMock } from '../../tests/utils/test-utils';
import NorthConnectorMetricsService from './north-connector-metrics.service';

let northConnectorMetricsRepository: Mocked<NorthConnectorMetricsRepository>;
let northMock: NorthConnectorMock;
let service: NorthConnectorMetricsService;

describe('NorthConnectorMetricsService', () => {
  beforeEach(() => {
    northConnectorMetricsRepository = createMock<NorthConnectorMetricsRepository>();
    northMock = new NorthConnectorMock(testData.north.list[0]);
    mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });
    // The repository returns the persisted subset (no current* sizes) — mirror that in the mock.
    const { currentCacheSize: _c, currentErrorSize: _e, currentArchiveSize: _a, ...persisted } = testData.north.metrics;
    northConnectorMetricsRepository.getMetrics.mock.mockImplementation(() => JSON.parse(JSON.stringify(persisted)));
    service = new NorthConnectorMetricsService(northMock, northConnectorMetricsRepository);
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should be properly initialised', () => {
    assert.deepStrictEqual(northConnectorMetricsRepository.initMetrics.mock.calls[0].arguments, [testData.north.list[0].id]);
    assert.deepStrictEqual(service.metrics, testData.north.metrics);
  });

  it('should update in-memory metrics synchronously and coalesce DB writes', () => {
    // Fire the full sequence of events in a single tick. In-memory metrics
    // update synchronously after each event, while the DB write is debounced —
    // we expect exactly one repository.updateMetrics call after the timer.
    // Current sizes are pulled live from the cache service (getCacheSizes), not carried
    // by the event payload — so we drive them through the mock and the 'cache-size' event
    // only acts as a flush trigger.
    northMock.getCacheSizes.mock.mockImplementation(() => ({ cache: 999, error: 888, archive: 777 }));
    northMock.metricsEvent.emit('cache-size', { cache: 999, error: 888, archive: 777 });
    assert.strictEqual(service.metrics.currentCacheSize, 999);
    assert.strictEqual(service.metrics.currentErrorSize, 888);
    assert.strictEqual(service.metrics.currentArchiveSize, 777);

    northMock.metricsEvent.emit('connect', { lastConnection: testData.constants.dates.DATE_1 });
    assert.strictEqual(service.metrics.lastConnection, testData.constants.dates.DATE_1);

    northMock.metricsEvent.emit('run-start', { lastRunStart: testData.constants.dates.DATE_2 });
    assert.strictEqual(service.metrics.lastRunStart, testData.constants.dates.DATE_2);

    northMock.metricsEvent.emit('run-end', {
      lastRunDuration: 888,
      metadata: { contentSize: 10, contentFile: 'file.csv' },
      action: 'sent'
    });
    northMock.metricsEvent.emit('run-end', {
      lastRunDuration: 888,
      metadata: { contentSize: 10, contentFile: 'file.csv' },
      action: 'archived'
    });
    northMock.metricsEvent.emit('run-end', {
      lastRunDuration: 888,
      metadata: { contentSize: 10, contentFile: 'file.csv' },
      action: 'errored'
    });
    northMock.metricsEvent.emit('cache-content-size', 123);

    // Still no DB write — debounce timer hasn't fired.
    assert.strictEqual(northConnectorMetricsRepository.updateMetrics.mock.calls.length, 0);

    // Advance past the flush interval; one coalesced write with the
    // final cumulative state.
    mock.timers.tick(1000);
    assert.strictEqual(northConnectorMetricsRepository.updateMetrics.mock.calls.length, 1);
    // updateMetrics persists only the persisted subset — current* sizes are not written (read live).
    const { currentCacheSize: _c, currentErrorSize: _e, currentArchiveSize: _a, ...persistedBase } = testData.north.metrics;
    assert.deepStrictEqual(northConnectorMetricsRepository.updateMetrics.mock.calls[0].arguments, [
      testData.north.list[0].id,
      {
        ...persistedBase,
        lastConnection: testData.constants.dates.DATE_1,
        lastRunStart: testData.constants.dates.DATE_2,
        lastRunDuration: 888,
        contentCachedSize: testData.north.metrics.contentCachedSize + 123,
        contentSentSize: testData.north.metrics.contentSentSize + 20,
        contentArchivedSize: testData.north.metrics.contentArchivedSize + 10,
        contentErroredSize: testData.north.metrics.contentErroredSize + 10,
        lastContentSent: 'file.csv'
      }
    ]);
  });

  it('should flush pending metrics on destroy so the last state survives shutdown', () => {
    northMock.metricsEvent.emit('cache-content-size', 50);
    assert.strictEqual(northConnectorMetricsRepository.updateMetrics.mock.calls.length, 0);
    service.destroy();
    assert.strictEqual(northConnectorMetricsRepository.updateMetrics.mock.calls.length, 1);
  });

  it('should cancel a pending flush on resetMetrics so it cannot race the re-init', () => {
    northMock.metricsEvent.emit('cache-content-size', 50);
    service.resetMetrics();
    mock.timers.tick(1000);
    assert.strictEqual(northConnectorMetricsRepository.updateMetrics.mock.calls.length, 0);
  });

  it('should reset metrics', () => {
    service.resetMetrics();
    assert.ok(northConnectorMetricsRepository.removeMetrics.mock.calls.length > 0);
    assert.deepStrictEqual(northConnectorMetricsRepository.initMetrics.mock.calls[0].arguments, [testData.north.list[0].id]);
  });

  it('should properly clean up listeners on destroy', () => {
    const metricsEventOffSpy = mock.method(northMock.metricsEvent, 'off');

    service.destroy();

    const offEvents = metricsEventOffSpy.mock.calls.map(c => c.arguments[0]);
    assert.ok(offEvents.includes('cache-size'));
    assert.ok(offEvents.includes('cache-content-size'));
    assert.ok(offEvents.includes('connect'));
    assert.ok(offEvents.includes('run-start'));
    assert.ok(offEvents.includes('run-end'));
  });

  it('should count what happened during the period and start again once taken', () => {
    // The contents were cached 1 and 3 seconds ago
    northMock.metricsEvent.emit('run-end', {
      lastRunDuration: 200,
      metadata: { contentSize: 10, contentFile: 'file.csv', numberOfElement: 5, createdAt: '2021-01-01T23:59:59.000Z' },
      action: 'sent'
    });
    northMock.metricsEvent.emit('run-end', {
      lastRunDuration: 500,
      metadata: { contentSize: 20, contentFile: 'file.csv', numberOfElement: 0, createdAt: '2021-01-01T23:59:57.000Z' },
      action: 'archived'
    });
    // Without a valid creation time, a content has no delivery delay
    northMock.metricsEvent.emit('run-end', {
      lastRunDuration: 50,
      metadata: { contentSize: 5, contentFile: 'file.csv', numberOfElement: 1, createdAt: 'invalid' },
      action: 'sent'
    });
    northMock.metricsEvent.emit('run-end', {
      lastRunDuration: 100,
      metadata: { contentSize: 30, contentFile: 'file.csv', numberOfElement: 7, createdAt: '2021-01-01T23:00:00.000Z' },
      action: 'errored'
    });
    service.resetMetrics();

    assert.deepStrictEqual(service.takePeriodCounters(), {
      runCount: 4,
      runDurationMax: 500,
      contentsSent: 3,
      elementsSent: 6,
      bytesSent: 35,
      sendFailures: 1,
      contentsArchived: 1,
      deliveryDelayCount: 2,
      deliveryDelayAverage: 2000,
      deliveryDelayMax: 3000,
      disconnections: 0,
      connectedDuration: 0
    });
    assert.deepStrictEqual(service.takePeriodCounters(), {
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
    });
  });

  it('should follow the connection of the connector during the period', () => {
    northMock.metricsEvent.emit('connect', { lastConnection: testData.constants.dates.FAKE_NOW });
    mock.timers.tick(10_000);
    northMock.metricsEvent.emit('disconnect', { expected: false });
    mock.timers.tick(10_000);

    assert.partialDeepStrictEqual(service.takePeriodCounters(), { disconnections: 1, connectedDuration: 10_000 });
  });

  it('should give the cache queue', () => {
    mock.method(northMock, 'getCacheQueue', () => ({ contents: 2, oldestCreatedAt: testData.constants.dates.DATE_1 }));

    assert.deepStrictEqual(service.getCacheQueue(), { contents: 2, oldestCreatedAt: testData.constants.dates.DATE_1 });
  });

  it('should give the current cache sizes', () => {
    northMock.getCacheSizes.mock.mockImplementation(() => ({ cache: 1, error: 2, archive: 3 }));

    assert.deepStrictEqual(service.getCacheSizes(), { cache: 1, error: 2, archive: 3 });
  });
});
