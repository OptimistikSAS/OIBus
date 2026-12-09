import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import type SouthConnectorMetricsRepository from '../../repository/metrics/south-connector-metrics.repository';
import SouthConnectorMock from '../../tests/__mocks__/south-connector.mock';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createMock } from '../../tests/utils/test-utils';
import SouthConnectorMetricsService from './south-connector-metrics.service';

let southConnectorMetricsRepository: Mocked<SouthConnectorMetricsRepository>;
let southMock: SouthConnectorMock;
let service: SouthConnectorMetricsService;

describe('SouthConnectorMetricsService', () => {
  beforeEach(() => {
    southConnectorMetricsRepository = createMock<SouthConnectorMetricsRepository>();
    southMock = new SouthConnectorMock(testData.south.list[0]);
    mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });
    southConnectorMetricsRepository.getMetrics.mock.mockImplementation(() => JSON.parse(JSON.stringify(testData.south.metrics)));
    service = new SouthConnectorMetricsService(southMock, southConnectorMetricsRepository);
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should be properly initialised', () => {
    service.initMetrics();
    assert.deepStrictEqual(southConnectorMetricsRepository.initMetrics.mock.calls[0].arguments, [testData.south.list[0].id]);
    assert.deepStrictEqual(service.metrics, testData.south.metrics);
  });

  it('should update in-memory metrics synchronously and coalesce DB writes', () => {
    // Five events fired in the same tick. In-memory metrics must update
    // synchronously after each, but the DB write is debounced so we expect
    // exactly one repository.updateMetrics call after the timer fires.
    southMock.metricsEvent.emit('connect', { lastConnection: testData.constants.dates.DATE_1 });
    assert.strictEqual(service.metrics.lastConnection, testData.constants.dates.DATE_1);

    southMock.metricsEvent.emit('run-start', { lastRunStart: testData.constants.dates.DATE_2 });
    assert.strictEqual(service.metrics.lastRunStart, testData.constants.dates.DATE_2);

    southMock.metricsEvent.emit('run-end', { lastRunDuration: 999 });
    assert.strictEqual(service.metrics.lastRunDuration, 999);

    southMock.metricsEvent.emit('add-values', { numberOfValuesRetrieved: 10, lastValueRetrieved: {} });
    assert.strictEqual(service.metrics.numberOfValuesRetrieved, testData.south.metrics.numberOfValuesRetrieved + 10);
    assert.deepStrictEqual(service.metrics.lastValueRetrieved, {});

    southMock.metricsEvent.emit('add-file', { lastFileRetrieved: 'last file retrieved' });
    assert.strictEqual(service.metrics.lastFileRetrieved, 'last file retrieved');

    // No DB write yet — the debounce timer hasn't fired.
    assert.strictEqual(southConnectorMetricsRepository.updateMetrics.mock.calls.length, 0);

    // Advance past the flush interval; one coalesced write should land.
    mock.timers.tick(1000);
    assert.strictEqual(southConnectorMetricsRepository.updateMetrics.mock.calls.length, 1);
    assert.deepStrictEqual(southConnectorMetricsRepository.updateMetrics.mock.calls[0].arguments, [
      testData.south.list[0].id,
      {
        ...testData.south.metrics,
        lastConnection: testData.constants.dates.DATE_1,
        lastRunStart: testData.constants.dates.DATE_2,
        lastRunDuration: 999,
        numberOfValuesRetrieved: testData.south.metrics.numberOfValuesRetrieved + 10,
        lastValueRetrieved: {},
        lastFileRetrieved: 'last file retrieved',
        numberOfFilesRetrieved: testData.south.metrics.numberOfValuesRetrieved + 1
      }
    ]);
  });

  it('should flush pending metrics on destroy so the last state survives shutdown', () => {
    // Emit one event but don't advance timers — flush is pending.
    southMock.metricsEvent.emit('add-values', { numberOfValuesRetrieved: 5, lastValueRetrieved: {} });
    assert.strictEqual(southConnectorMetricsRepository.updateMetrics.mock.calls.length, 0);

    service.destroy();
    // destroy() must drain the pending flush — exactly one DB write.
    assert.strictEqual(southConnectorMetricsRepository.updateMetrics.mock.calls.length, 1);
  });

  it('should cancel a pending flush on resetMetrics so it cannot race the re-init', () => {
    southMock.metricsEvent.emit('add-values', { numberOfValuesRetrieved: 1, lastValueRetrieved: {} });
    service.resetMetrics();
    mock.timers.tick(1000);
    // reset cleared the timer → no updateMetrics call against the old state.
    assert.strictEqual(southConnectorMetricsRepository.updateMetrics.mock.calls.length, 0);
  });

  it('should reset metrics', () => {
    service.resetMetrics();
    assert.ok(southConnectorMetricsRepository.removeMetrics.mock.calls.length > 0);
    assert.deepStrictEqual(southConnectorMetricsRepository.initMetrics.mock.calls[0].arguments, [testData.south.list[0].id]);
  });

  it('should expose the live in-memory metrics without waiting for the DB flush', () => {
    southMock.metricsEvent.emit('add-values', { numberOfValuesRetrieved: 3, lastValueRetrieved: null });

    assert.strictEqual(service.metrics.numberOfValuesRetrieved, testData.south.metrics.numberOfValuesRetrieved + 3);
    assert.strictEqual(southConnectorMetricsRepository.updateMetrics.mock.calls.length, 0);
  });

  it('should properly clean up listeners on destroy', () => {
    const metricsEventOffSpy = mock.method(southMock.metricsEvent, 'off');

    service.destroy();

    const offEvents = metricsEventOffSpy.mock.calls.map(c => c.arguments[0]);
    assert.ok(offEvents.includes('connect'));
    assert.ok(offEvents.includes('run-start'));
    assert.ok(offEvents.includes('run-end'));
    assert.ok(offEvents.includes('add-values'));
    assert.ok(offEvents.includes('add-file'));
  });

  it('should count what happened during the period and start again once taken', () => {
    southMock.metricsEvent.emit('add-values', {
      numberOfValuesRetrieved: 3,
      lastValueRetrieved: null,
      newestValueTimestamp: '2021-01-01T23:00:00.000Z'
    });
    southMock.metricsEvent.emit('add-values', { numberOfValuesRetrieved: 4, lastValueRetrieved: null, newestValueTimestamp: null });
    southMock.metricsEvent.emit('add-values', {
      numberOfValuesRetrieved: 1,
      lastValueRetrieved: null,
      newestValueTimestamp: '2021-01-01T22:00:00.000Z'
    });
    southMock.metricsEvent.emit('add-file', { lastFileRetrieved: 'file.csv' });
    southMock.metricsEvent.emit('run-complete', { runDuration: 300, failed: false });
    southMock.metricsEvent.emit('run-complete', { runDuration: 100, failed: true });
    // run-end only follows the most recent run, the history counts every run
    southMock.metricsEvent.emit('run-end', { lastRunDuration: 100 });
    service.resetMetrics();

    assert.deepStrictEqual(service.takePeriodCounters(), {
      valuesRetrieved: 8,
      filesRetrieved: 1,
      runCount: 2,
      runFailures: 1,
      runDurationMax: 300,
      newestValueTimestamp: '2021-01-01T23:00:00.000Z',
      lastRetrieval: testData.constants.dates.FAKE_NOW,
      disconnections: 0,
      connectedDuration: 0
    });
    // The last retrieval is kept from one period to the next
    assert.deepStrictEqual(service.takePeriodCounters(), {
      valuesRetrieved: 0,
      filesRetrieved: 0,
      runCount: 0,
      runFailures: 0,
      runDurationMax: null,
      newestValueTimestamp: null,
      lastRetrieval: testData.constants.dates.FAKE_NOW,
      disconnections: 0,
      connectedDuration: 0
    });
  });

  it('should follow the connection of the connector during the period', () => {
    southMock.metricsEvent.emit('connect', { lastConnection: testData.constants.dates.FAKE_NOW });
    mock.timers.tick(10_000);
    // A lost connection
    southMock.metricsEvent.emit('disconnect', { expected: false });
    mock.timers.tick(5_000);
    // A failed connection attempt is not a lost connection
    southMock.metricsEvent.emit('disconnect', { expected: false });
    southMock.metricsEvent.emit('connect', { lastConnection: testData.constants.dates.FAKE_NOW });
    mock.timers.tick(20_000);

    assert.partialDeepStrictEqual(service.takePeriodCounters(), { disconnections: 1, connectedDuration: 30_000 });

    mock.timers.tick(15_000);
    // A stop is not a lost connection
    southMock.metricsEvent.emit('disconnect', { expected: true });
    mock.timers.tick(15_000);

    assert.partialDeepStrictEqual(service.takePeriodCounters(), { disconnections: 0, connectedDuration: 15_000 });
    assert.partialDeepStrictEqual(service.takePeriodCounters(), { disconnections: 0, connectedDuration: 0 });
  });
});
