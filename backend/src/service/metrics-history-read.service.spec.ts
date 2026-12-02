import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { LogCountsPeriod, SouthMetricsPeriod } from '../model/metrics-history.model';
import { OIBusValidationError } from '../model/types';
import type MetricsHistoryRepository from '../repository/metrics/metrics-history.repository';
import { createMock, Mocked } from '../tests/utils/test-utils';
import MetricsHistoryReadService, { bucketDurationFor, MAX_POINTS } from './metrics-history-read.service';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const southPeriod: SouthMetricsPeriod = {
  southId: 'south1',
  periodStart: '2026-01-01T00:00:00.000Z',
  valuesRetrieved: 10,
  filesRetrieved: 0,
  runCount: 1,
  runFailures: 0,
  runDurationMax: 10,
  lastRetrieval: '2026-01-01T00:00:30.000Z',
  newestValueTimestamp: null,
  disconnections: 0,
  connectedDuration: 60_000
};

describe('bucketDurationFor', () => {
  it('should keep the recorded period while the range fits', () => {
    assert.strictEqual(bucketDurationFor(HOUR, MINUTE), MINUTE);
    assert.strictEqual(bucketDurationFor(DAY, 10 * MINUTE), 10 * MINUTE);
  });

  it('should choose the shortest bucket keeping the range under the maximum number of points', () => {
    assert.strictEqual(bucketDurationFor(DAY, MINUTE), 5 * MINUTE);
    assert.strictEqual(bucketDurationFor(7 * DAY, MINUTE), 30 * MINUTE);
    assert.strictEqual(bucketDurationFor(30 * DAY, MINUTE), 2 * HOUR);
    assert.strictEqual(bucketDurationFor(365 * DAY, 10 * MINUTE), DAY);
    for (const range of [HOUR, DAY, 7 * DAY, 30 * DAY, 365 * DAY, 10_000 * DAY]) {
      assert.ok(Math.ceil(range / bucketDurationFor(range, MINUTE)) < MAX_POINTS);
    }
  });

  it('should use whole days beyond the longest bucket', () => {
    assert.strictEqual(bucketDurationFor(10_000 * DAY, MINUTE), 21 * DAY);
  });
});

describe('MetricsHistoryReadService', () => {
  let repository: Mocked<MetricsHistoryRepository>;
  let service: MetricsHistoryReadService;

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-02T00:07:30.000Z') });
    repository = createMock<MetricsHistoryRepository>({
      findEngineMetrics: mock.fn(() => []),
      findLogCounts: mock.fn(() => []),
      findSouthMetrics: mock.fn(() => [southPeriod]),
      findNorthMetrics: mock.fn(() => []),
      findHistoryQueryMetrics: mock.fn(() => [])
    });
    service = new MetricsHistoryReadService(repository);
  });

  afterEach(() => {
    mock.timers.reset();
  });

  it('should read the last day by default, from the start of its first bucket', () => {
    assert.deepStrictEqual(service.getSouthMetrics(undefined, undefined, ['south1']), {
      start: '2026-01-01T00:05:00.000Z',
      end: '2026-01-02T00:07:30.000Z',
      bucketDuration: 5 * MINUTE,
      periods: [southPeriod]
    });
    assert.deepStrictEqual(repository.findSouthMetrics.mock.calls[0].arguments, [
      { start: '2026-01-01T00:05:00.000Z', end: '2026-01-02T00:07:30.000Z', bucketDuration: 5 * MINUTE, ids: ['south1'] }
    ]);
  });

  it('should read the range given, grouped by periods of 10 minutes at least for the engine and the logs', () => {
    const logCounts: LogCountsPeriod = {
      periodStart: '2026-01-01T00:00:00.000Z',
      scopeType: 'internal',
      scopeId: '',
      scopeName: null,
      warnCount: 1,
      errorCount: 2
    };
    repository.findLogCounts.mock.mockImplementation(() => [logCounts]);

    assert.deepStrictEqual(service.getLogCounts('2026-01-01T00:00:00.000Z', '2026-01-01T02:00:00+01:00', ['south1']), {
      start: '2026-01-01T00:00:00.000Z',
      end: '2026-01-01T01:00:00.000Z',
      bucketDuration: 10 * MINUTE,
      periods: [logCounts]
    });
    service.getEngineMetrics('2026-01-01T00:00:00.000Z', '2026-01-01T06:00:00.000Z');
    assert.deepStrictEqual(repository.findEngineMetrics.mock.calls[0].arguments, [
      { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T06:00:00.000Z', bucketDuration: 10 * MINUTE, ids: [] }
    ]);
  });

  it('should read the north and history query metrics of the connectors asked', () => {
    service.getNorthMetrics('2026-01-01T00:00:00.000Z', '2026-01-01T01:00:00.000Z', ['north1']);
    service.getHistoryQueryMetrics('2026-01-01T00:00:00.000Z', '2026-01-01T01:00:00.000Z', []);

    assert.deepStrictEqual(repository.findNorthMetrics.mock.calls[0].arguments, [
      { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T01:00:00.000Z', bucketDuration: MINUTE, ids: ['north1'] }
    ]);
    assert.deepStrictEqual(repository.findHistoryQueryMetrics.mock.calls[0].arguments, [
      { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T01:00:00.000Z', bucketDuration: MINUTE, ids: [] }
    ]);
  });

  it('should reject an invalid range', () => {
    assert.throws(
      () => service.getSouthMetrics('not a date', undefined, []),
      new OIBusValidationError('Invalid time range: "not a date" to "undefined"')
    );
    assert.throws(
      () => service.getSouthMetrics('2026-01-01T01:00:00.000Z', '2026-01-01T00:00:00.000Z', []),
      new OIBusValidationError('The start of the time range (2026-01-01T01:00:00.000Z) must be before its end (2026-01-01T00:00:00.000Z)')
    );
    assert.strictEqual(repository.findSouthMetrics.mock.callCount(), 0);
  });
});
