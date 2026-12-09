import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import type { LogCountsPeriod, SouthMetricsPeriod } from '../model/metrics-history.model';
import { OIBusValidationError } from '../model/types';
import type MetricsHistoryRepository from '../repository/metrics/metrics-history.repository';
import type { Mocked } from '../tests/utils/test-utils';
import { createMock } from '../tests/utils/test-utils';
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

  it('should read the last day by default, from the start of its first bucket, a day at a time', async () => {
    assert.deepStrictEqual(await service.getSouthMetrics(undefined, undefined, ['south1']), {
      start: '2026-01-01T00:05:00.000Z',
      end: '2026-01-02T00:07:30.000Z',
      bucketDuration: 5 * MINUTE,
      periods: [southPeriod, southPeriod]
    });
    assert.deepStrictEqual(
      repository.findSouthMetrics.mock.calls.map(call => call.arguments),
      [
        [{ start: '2026-01-01T00:05:00.000Z', end: '2026-01-02T00:05:00.000Z', bucketDuration: 5 * MINUTE, ids: ['south1'] }],
        [{ start: '2026-01-02T00:05:00.000Z', end: '2026-01-02T00:07:30.000Z', bucketDuration: 5 * MINUTE, ids: ['south1'] }]
      ]
    );
  });

  it('should read a long range in chunks of whole buckets, letting the event loop run between them', async () => {
    const events: Array<string> = [];
    repository.findSouthMetrics.mock.mockImplementation(searchParams => {
      events.push(`read ${searchParams.start}`);
      setImmediate(() => events.push('event loop'));
      return [];
    });

    const history = await service.getSouthMetrics('2026-01-01T00:00:00.000Z', '2026-01-31T00:00:00.000Z', []);

    assert.strictEqual(history.bucketDuration, 2 * HOUR);
    assert.strictEqual(repository.findSouthMetrics.mock.callCount(), 30);
    assert.deepStrictEqual(events.slice(0, 4), [
      'read 2026-01-01T00:00:00.000Z',
      'event loop',
      'read 2026-01-02T00:00:00.000Z',
      'event loop'
    ]);
    // a bucket longer than a day is read alone
    await service.getEngineMetrics('2026-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z');
    const chunks = repository.findEngineMetrics.mock.calls.map(call => call.arguments[0]);
    assert.strictEqual(chunks[0].bucketDuration, 7 * DAY);
    assert.strictEqual(Date.parse(chunks[1].start) - Date.parse(chunks[0].start), 7 * DAY);
  });

  it('should let the reads of the requests take turns, a single one per turn of the event loop', async () => {
    const events: Array<string> = [];
    repository.findSouthMetrics.mock.mockImplementation(searchParams => {
      events.push(`${searchParams.ids[0]} ${searchParams.start.slice(0, 10)}`);
      setImmediate(() => events.push('event loop'));
      return [];
    });

    await Promise.all([
      service.getSouthMetrics('2026-01-01T00:00:00.000Z', '2026-01-03T00:00:00.000Z', ['south1']),
      service.getSouthMetrics('2026-01-01T00:00:00.000Z', '2026-01-03T00:00:00.000Z', ['south2'])
    ]);

    assert.deepStrictEqual(events.slice(0, 7), [
      'south1 2026-01-01',
      'event loop',
      'south2 2026-01-01',
      'event loop',
      'south1 2026-01-02',
      'event loop',
      'south2 2026-01-02'
    ]);
  });

  it('should stop reading when the request is aborted', async () => {
    const abortController = new AbortController();
    repository.findSouthMetrics.mock.mockImplementation(() => {
      abortController.abort();
      return [southPeriod];
    });

    const history = await service.getSouthMetrics('2026-01-01T00:00:00.000Z', '2026-01-31T00:00:00.000Z', [], abortController.signal);

    assert.strictEqual(repository.findSouthMetrics.mock.callCount(), 1);
    assert.deepStrictEqual(history.periods, [southPeriod]);
  });

  it('should round down a start before the epoch', async () => {
    const history = await service.getSouthMetrics('1969-12-31T23:58:00.000Z', '1970-01-02T00:00:00.000Z', []);

    assert.strictEqual(history.bucketDuration, 5 * MINUTE);
    assert.strictEqual(history.start, '1969-12-31T23:55:00.000Z');
  });

  it('should read the range given, grouped by periods of 10 minutes at least for the engine and the logs', async () => {
    const logCounts: LogCountsPeriod = {
      periodStart: '2026-01-01T00:00:00.000Z',
      scopeType: 'internal',
      scopeId: '',
      scopeName: null,
      warnCount: 1,
      errorCount: 2
    };
    repository.findLogCounts.mock.mockImplementation(() => [logCounts]);

    assert.deepStrictEqual(await service.getLogCounts('2026-01-01T00:00:00.000Z', '2026-01-01T02:00:00+01:00', ['south1']), {
      start: '2026-01-01T00:00:00.000Z',
      end: '2026-01-01T01:00:00.000Z',
      bucketDuration: 10 * MINUTE,
      periods: [logCounts]
    });
    await service.getEngineMetrics('2026-01-01T00:00:00.000Z', '2026-01-01T06:00:00.000Z');
    assert.deepStrictEqual(repository.findEngineMetrics.mock.calls[0].arguments, [
      { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T06:00:00.000Z', bucketDuration: 10 * MINUTE, ids: [] }
    ]);
  });

  it('should read the north and history query metrics of the connectors asked', async () => {
    await service.getNorthMetrics('2026-01-01T00:00:00.000Z', '2026-01-01T01:00:00.000Z', ['north1']);
    await service.getHistoryQueryMetrics('2026-01-01T00:00:00.000Z', '2026-01-01T01:00:00.000Z', []);

    assert.deepStrictEqual(repository.findNorthMetrics.mock.calls[0].arguments, [
      { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T01:00:00.000Z', bucketDuration: MINUTE, ids: ['north1'] }
    ]);
    assert.deepStrictEqual(repository.findHistoryQueryMetrics.mock.calls[0].arguments, [
      { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T01:00:00.000Z', bucketDuration: MINUTE, ids: [] }
    ]);
  });

  it('should reject an invalid range', async () => {
    await assert.rejects(
      service.getSouthMetrics('not a date', undefined, []),
      new OIBusValidationError('Invalid time range: "not a date" to "undefined"')
    );
    await assert.rejects(
      service.getSouthMetrics('2026-01-01T01:00:00.000Z', '2026-01-01T00:00:00.000Z', []),
      new OIBusValidationError('The start of the time range (2026-01-01T01:00:00.000Z) must be before its end (2026-01-01T00:00:00.000Z)')
    );
    assert.strictEqual(repository.findSouthMetrics.mock.callCount(), 0);
  });
});
