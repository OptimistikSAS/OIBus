import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { Database } from 'better-sqlite3';

import type {
  EngineMetricsPeriod,
  HistoryQueryMetricsPeriod,
  NorthMetricsPeriod,
  SouthMetricsPeriod
} from '../../model/metrics-history.model';
import { emptyDatabase, initDatabase } from '../../tests/utils/database-utils';
import MetricsHistoryRepository, {
  ENGINE_METRICS_HISTORY_TABLE,
  HISTORY_QUERY_METRICS_HISTORY_TABLE,
  LOG_COUNTS_HISTORY_TABLE,
  METRICS_HISTORY_SEQUENCE_TABLE,
  NORTH_METRICS_HISTORY_TABLE,
  SOUTH_METRICS_HISTORY_TABLE
} from './metrics-history.repository';

const TEST_DB_PATH = 'src/tests/test-metrics-history.db';
const PERIOD_1 = '2026-01-01T00:00:00.000Z';
const PERIOD_2 = '2026-01-01T00:01:00.000Z';
/** The instants are stored as epoch milliseconds */
const ms = (instant: string) => Date.parse(instant);

const engineMetrics: EngineMetricsPeriod = {
  periodStart: PERIOD_1,
  samples: 2,
  cpuAverage: 0.1,
  cpuMax: 0.2,
  systemCpuAverage: 0.3,
  systemCpuMax: 0.6,
  loadAverage: 1.5,
  eventLoopUtilization: 0.2,
  eventLoopDelayP99: 12,
  eventLoopDelayMax: 30,
  gcCount: 4,
  gcDuration: 12.5,
  rssAverage: 100,
  rssMax: 150,
  heapTotalAverage: 80,
  heapTotalMax: 90,
  heapUsedAverage: 40,
  heapUsedMax: 60,
  freeMemory: 1000,
  totalMemory: 2000,
  diskFree: 500,
  diskTotal: 5000,
  configDatabaseSize: 10,
  cacheDatabaseSize: 20,
  logsDatabaseSize: 30,
  metricsDatabaseSize: 40,
  uptime: 600,
  activeResources: 12,
  oiaLastContact: '2026-01-01T00:05:00.000Z',
  oiaRequests: 60,
  oiaFailedRequests: 1,
  oiaPendingMessages: 0,
  oiaPendingCommands: 2
};

const southMetrics: SouthMetricsPeriod = {
  southId: 'south1',
  periodStart: PERIOD_1,
  valuesRetrieved: 10,
  filesRetrieved: 1,
  runCount: 2,
  runFailures: 1,
  runDurationMax: 100,
  lastRetrieval: '2026-01-01T00:00:30.000Z',
  newestValueTimestamp: '2026-01-01T00:00:20.000Z',
  disconnections: 1,
  connectedDuration: 30_000
};

const northMetrics: NorthMetricsPeriod = {
  northId: 'north1',
  periodStart: PERIOD_1,
  runCount: 1,
  runDurationMax: null,
  contentsSent: 2,
  elementsSent: 20,
  bytesSent: 2048,
  sendFailures: 1,
  contentsArchived: 0,
  deliveryDelayCount: 2,
  deliveryDelayAverage: 100,
  deliveryDelayMax: 150,
  disconnections: 0,
  connectedDuration: 60_000,
  contentsWaiting: 3,
  oldestContentAge: 5000,
  contentsToTransform: 4,
  cacheSize: 10,
  errorSize: 20,
  archiveSize: 30
};

const historyQueryMetrics: HistoryQueryMetricsPeriod = {
  historyQueryId: 'history1',
  periodStart: PERIOD_1,
  status: 'RUNNING',
  running: true,
  progress: 0.25,
  valuesRetrieved: 100,
  filesRetrieved: 0,
  newestValueTimestamp: '2025-06-01T00:00:00.000Z',
  southDisconnections: 0,
  northDisconnections: 1,
  northRunCount: 2,
  northRunDurationMax: 40,
  contentsSent: 2,
  elementsSent: 100,
  bytesSent: 4096,
  sendFailures: 0,
  contentsArchived: 0,
  deliveryDelayCount: 2,
  deliveryDelayAverage: 1000,
  deliveryDelayMax: 1500,
  contentsWaiting: 5,
  oldestContentAge: 3000,
  cacheSize: 10,
  errorSize: 0,
  archiveSize: 0
};

let database: Database;

describe('MetricsHistoryRepository', () => {
  let repository: MetricsHistoryRepository;

  before(async () => {
    database = await initDatabase('metrics', false, TEST_DB_PATH);
  });

  after(async () => {
    database.close();
    await emptyDatabase('metrics', TEST_DB_PATH);
  });

  beforeEach(() => {
    for (const table of [
      ENGINE_METRICS_HISTORY_TABLE,
      LOG_COUNTS_HISTORY_TABLE,
      SOUTH_METRICS_HISTORY_TABLE,
      NORTH_METRICS_HISTORY_TABLE,
      HISTORY_QUERY_METRICS_HISTORY_TABLE
    ]) {
      database.prepare(`DELETE FROM ${table};`).run();
    }
    database.prepare(`UPDATE ${METRICS_HISTORY_SEQUENCE_TABLE} SET value = 0;`).run();
    repository = new MetricsHistoryRepository(database);
  });

  const rows = (table: string) => database.prepare(`SELECT * FROM ${table} ORDER BY seq;`).all() as Array<Record<string, unknown>>;

  it('should save the engine metrics and merge a period written twice', () => {
    repository.saveEngineMetrics(engineMetrics);
    repository.saveEngineMetrics({
      ...engineMetrics,
      samples: 1,
      cpuAverage: 0.4,
      cpuMax: 0.5,
      systemCpuAverage: null,
      systemCpuMax: null,
      loadAverage: null,
      rssAverage: 400,
      rssMax: 100,
      freeMemory: 900,
      diskFree: null,
      eventLoopDelayP99: 5,
      eventLoopDelayMax: 50,
      gcCount: 1,
      gcDuration: 2.5,
      uptime: 5,
      oiaLastContact: null,
      oiaRequests: 6,
      oiaPendingCommands: 0
    });

    const [row] = rows(ENGINE_METRICS_HISTORY_TABLE);
    assert.strictEqual(row.seq, 2);
    assert.strictEqual(row.samples, 3);
    assert.ok(Math.abs((row.cpu_average as number) - 0.2) < 1e-9); // (0.1 * 2 + 0.4) / 3
    assert.strictEqual(row.cpu_max, 0.5);
    assert.strictEqual(row.system_cpu_average, 0.3); // unmeasured on the second write
    assert.strictEqual(row.system_cpu_max, 0.6);
    assert.strictEqual(row.load_average, 1.5);
    assert.strictEqual(row.rss_average, 200); // (100 * 2 + 400) / 3
    assert.strictEqual(row.rss_max, 150);
    assert.strictEqual(row.free_memory, 900);
    assert.strictEqual(row.disk_free, 500); // an unreadable disk keeps the previous value
    assert.strictEqual(row.event_loop_delay_p99, 12);
    assert.strictEqual(row.event_loop_delay_max, 50);
    assert.strictEqual(row.gc_count, 5);
    assert.strictEqual(row.gc_duration, 15);
    assert.strictEqual(row.uptime, 5);
    assert.strictEqual(row.oia_last_contact, ms('2026-01-01T00:05:00.000Z'));
    assert.strictEqual(row.oia_requests, 66);
    assert.strictEqual(row.oia_pending_commands, 0);
  });

  it('should save the log counts and add the counts of a period written twice', () => {
    repository.saveLogCounts([
      { periodStart: PERIOD_1, scopeType: 'south', scopeId: 'south1', scopeName: 'South 1', warnCount: 2, errorCount: 1 },
      { periodStart: PERIOD_1, scopeType: 'internal', scopeId: '', scopeName: null, warnCount: 0, errorCount: 3 }
    ]);
    repository.saveLogCounts([
      { periodStart: PERIOD_1, scopeType: 'south', scopeId: 'south1', scopeName: null, warnCount: 1, errorCount: 1 }
    ]);

    assert.deepStrictEqual(rows(LOG_COUNTS_HISTORY_TABLE), [
      { period_start: ms(PERIOD_1), scope_type: 'internal', scope_id: '', scope_name: null, seq: 2, warn_count: 0, error_count: 3 },
      { period_start: ms(PERIOD_1), scope_type: 'south', scope_id: 'south1', scope_name: 'South 1', seq: 3, warn_count: 3, error_count: 2 }
    ]);
  });

  it('should save the south metrics and add the counters of a period written twice', () => {
    repository.saveSouthMetrics([southMetrics, { ...southMetrics, periodStart: PERIOD_2 }]);
    repository.saveSouthMetrics([
      {
        ...southMetrics,
        valuesRetrieved: 5,
        filesRetrieved: 0,
        runCount: 1,
        runFailures: 0,
        runDurationMax: 300,
        lastRetrieval: null,
        newestValueTimestamp: '2026-01-01T00:00:50.000Z',
        disconnections: 0,
        connectedDuration: 10_000
      }
    ]);

    assert.deepStrictEqual(rows(SOUTH_METRICS_HISTORY_TABLE), [
      {
        south_id: 'south1',
        period_start: ms(PERIOD_2),
        seq: 2,
        values_retrieved: 10,
        files_retrieved: 1,
        run_count: 2,
        run_failures: 1,
        run_duration_max: 100,
        last_retrieval: ms('2026-01-01T00:00:30.000Z'),
        newest_value_timestamp: ms('2026-01-01T00:00:20.000Z'),
        disconnections: 1,
        connected_duration: 30_000
      },
      {
        south_id: 'south1',
        period_start: ms(PERIOD_1),
        seq: 3,
        values_retrieved: 15,
        files_retrieved: 1,
        run_count: 3,
        run_failures: 1,
        run_duration_max: 300,
        last_retrieval: ms('2026-01-01T00:00:30.000Z'),
        newest_value_timestamp: ms('2026-01-01T00:00:50.000Z'),
        disconnections: 1,
        connected_duration: 40_000
      }
    ]);
  });

  it('should save the north metrics, add the counters and replace the cache state of a period written twice', () => {
    repository.saveNorthMetrics([northMetrics]);
    repository.saveNorthMetrics([
      {
        ...northMetrics,
        runDurationMax: 50,
        contentsSent: 7,
        deliveryDelayCount: 6,
        deliveryDelayAverage: 200,
        deliveryDelayMax: 400,
        contentsWaiting: 0,
        oldestContentAge: null,
        contentsToTransform: 1,
        cacheSize: 1,
        errorSize: 2,
        archiveSize: 3
      }
    ]);

    assert.deepStrictEqual(rows(NORTH_METRICS_HISTORY_TABLE), [
      {
        north_id: 'north1',
        period_start: ms(PERIOD_1),
        seq: 2,
        run_count: 2,
        run_duration_max: 50,
        contents_sent: 9,
        elements_sent: 40,
        bytes_sent: 4096,
        send_failures: 2,
        contents_archived: 0,
        delivery_delay_count: 8,
        delivery_delay_average: 175, // (100 * 2 + 200 * 6) / 8, weighted by the contents measured
        delivery_delay_max: 400,
        disconnections: 0,
        connected_duration: 120_000,
        contents_waiting: 0,
        oldest_content_age: null,
        contents_to_transform: 1,
        cache_size: 1,
        error_size: 2,
        archive_size: 3
      }
    ]);
  });

  it('should save the history query metrics and merge a period written twice', () => {
    repository.saveHistoryQueryMetrics([historyQueryMetrics]);
    repository.saveHistoryQueryMetrics([
      {
        ...historyQueryMetrics,
        status: 'FINISHED',
        running: false,
        progress: 0.5,
        valuesRetrieved: 50,
        newestValueTimestamp: '2025-07-01T00:00:00.000Z',
        northRunCount: 1,
        contentsSent: 1,
        deliveryDelayCount: 1,
        deliveryDelayAverage: 2500,
        deliveryDelayMax: 2500,
        contentsWaiting: 2,
        oldestContentAge: 500
      }
    ]);

    assert.deepStrictEqual(rows(HISTORY_QUERY_METRICS_HISTORY_TABLE), [
      {
        history_query_id: 'history1',
        period_start: ms(PERIOD_1),
        seq: 2,
        status: 'FINISHED',
        running: 1, // running at some point of the period
        progress: 0.5,
        values_retrieved: 150,
        files_retrieved: 0,
        newest_value_timestamp: ms('2025-07-01T00:00:00.000Z'),
        south_disconnections: 0,
        north_disconnections: 2,
        north_run_count: 3,
        north_run_duration_max: 40,
        contents_sent: 3,
        elements_sent: 200,
        bytes_sent: 8192,
        send_failures: 0,
        contents_archived: 0,
        delivery_delay_count: 3,
        delivery_delay_average: 1500, // (1000 * 2 + 2500) / 3
        delivery_delay_max: 2500,
        contents_waiting: 2,
        oldest_content_age: 500,
        cache_size: 10,
        error_size: 0,
        archive_size: 0
      }
    ]);
  });

  it('should store an invalid instant as null', () => {
    repository.saveSouthMetrics([{ ...southMetrics, lastRetrieval: 'not a date', newestValueTimestamp: null }]);

    assert.partialDeepStrictEqual(rows(SOUTH_METRICS_HISTORY_TABLE)[0], { last_retrieval: null, newest_value_timestamp: null });
  });

  it('should not delete anything with an invalid cutoff', () => {
    repository.saveSouthMetrics([southMetrics]);

    assert.strictEqual(repository.deleteOlderThan('not a date', 10), 0);
  });

  it('should keep the sequence growing when the pruning empties the tables', () => {
    repository.saveSouthMetrics([southMetrics]);
    repository.deleteOlderThan(PERIOD_2, 100);
    repository.saveSouthMetrics([{ ...southMetrics, periodStart: PERIOD_2 }]);

    assert.deepStrictEqual(
      rows(SOUTH_METRICS_HISTORY_TABLE).map(row => row.seq),
      [2]
    );
  });

  it('should delete at most a chunk of the periods older than the cutoff from every table', () => {
    repository.saveEngineMetrics(engineMetrics);
    repository.saveEngineMetrics({ ...engineMetrics, periodStart: PERIOD_2 });
    repository.saveLogCounts([{ periodStart: PERIOD_1, scopeType: 'internal', scopeId: '', scopeName: null, warnCount: 1, errorCount: 0 }]);
    repository.saveSouthMetrics([
      { ...southMetrics, southId: 'south1' },
      { ...southMetrics, southId: 'south2' },
      { ...southMetrics, periodStart: PERIOD_2 }
    ]);
    repository.saveNorthMetrics([northMetrics]);

    repository.saveHistoryQueryMetrics([historyQueryMetrics]);

    assert.strictEqual(repository.deleteOlderThan(PERIOD_2, 1), 5);
    assert.deepStrictEqual(
      rows(SOUTH_METRICS_HISTORY_TABLE).map(row => row.period_start),
      [ms(PERIOD_1), ms(PERIOD_2)]
    );

    assert.strictEqual(repository.deleteOlderThan(PERIOD_2, 1), 1);
    assert.strictEqual(repository.deleteOlderThan(PERIOD_2, 1), 0);
    assert.strictEqual(rows(ENGINE_METRICS_HISTORY_TABLE).length, 1);
    assert.strictEqual(rows(LOG_COUNTS_HISTORY_TABLE).length, 0);
    assert.deepStrictEqual(
      rows(SOUTH_METRICS_HISTORY_TABLE).map(row => row.period_start),
      [ms(PERIOD_2)]
    );
    assert.strictEqual(rows(NORTH_METRICS_HISTORY_TABLE).length, 0);
    assert.strictEqual(rows(HISTORY_QUERY_METRICS_HISTORY_TABLE).length, 0);
  });

  describe('read', () => {
    const MINUTE = 60_000;
    const at = (minutes: number) => new Date(ms(PERIOD_1) + minutes * MINUTE).toISOString();
    const search = (start: string, end: string, bucketMinutes: number, ids: Array<string> = []) => ({
      start,
      end,
      bucketDuration: bucketMinutes * MINUTE,
      ids
    });

    it('should group the engine metrics into buckets of the range', () => {
      repository.saveEngineMetrics({ ...engineMetrics, periodStart: at(-10) }); // before the range
      repository.saveEngineMetrics(engineMetrics);
      repository.saveEngineMetrics({
        ...engineMetrics,
        periodStart: at(10),
        samples: 6,
        cpuAverage: 0.5,
        cpuMax: 0.9,
        systemCpuAverage: null,
        systemCpuMax: null,
        freeMemory: 800,
        diskFree: null,
        uptime: 1200,
        oiaLastContact: '2026-01-01T00:15:00.000Z',
        oiaRequests: 40
      });
      repository.saveEngineMetrics({ ...engineMetrics, periodStart: at(20) });
      repository.saveEngineMetrics({ ...engineMetrics, periodStart: at(40) }); // after the range

      assert.deepStrictEqual(repository.findEngineMetrics(search(PERIOD_1, at(40), 20)), [
        {
          ...engineMetrics,
          samples: 8,
          cpuAverage: (0.1 * 2 + 0.5 * 6) / 8,
          cpuMax: 0.9,
          systemCpuAverage: 0.3, // the periods without a value do not weigh in
          systemCpuMax: 0.6,
          eventLoopUtilization: 0.2,
          eventLoopDelayP99: 12,
          gcCount: 8,
          gcDuration: 25,
          rssAverage: 100,
          heapTotalAverage: 80,
          heapUsedAverage: 40,
          freeMemory: 800, // the gauges are those at the end of the bucket
          diskFree: null,
          uptime: 1200,
          oiaLastContact: '2026-01-01T00:15:00.000Z',
          oiaRequests: 100,
          oiaFailedRequests: 2
        },
        { ...engineMetrics, periodStart: at(20) }
      ]);
    });

    it('should group the south metrics of the connectors asked by connector', () => {
      repository.saveSouthMetrics([
        southMetrics,
        { ...southMetrics, southId: 'south2' },
        { ...southMetrics, southId: 'south3' },
        { ...southMetrics, periodStart: PERIOD_2, valuesRetrieved: 5, runDurationMax: null, lastRetrieval: '2026-01-01T00:01:30.000Z' }
      ]);

      assert.deepStrictEqual(repository.findSouthMetrics(search(PERIOD_1, at(5), 5, ['south1', 'south2'])), [
        {
          ...southMetrics,
          valuesRetrieved: 15,
          filesRetrieved: 2,
          runCount: 4,
          runFailures: 2,
          lastRetrieval: '2026-01-01T00:01:30.000Z',
          disconnections: 2,
          connectedDuration: 60_000
        },
        { ...southMetrics, southId: 'south2' }
      ]);
      assert.strictEqual(repository.findSouthMetrics(search(PERIOD_1, at(5), 5)).length, 3);
    });

    it('should weight the delivery delay of the north metrics and keep the cache state at the end of the bucket', () => {
      repository.saveNorthMetrics([
        northMetrics,
        {
          ...northMetrics,
          periodStart: PERIOD_2,
          deliveryDelayCount: 0,
          deliveryDelayAverage: null,
          deliveryDelayMax: null,
          contentsWaiting: 0,
          oldestContentAge: null,
          cacheSize: 0
        },
        { ...northMetrics, periodStart: at(2), deliveryDelayCount: 6, deliveryDelayAverage: 200, contentsWaiting: 1, cacheSize: 5 }
      ]);

      const [period] = repository.findNorthMetrics(search(PERIOD_1, at(10), 10, ['north1']));
      assert.partialDeepStrictEqual(period, {
        periodStart: PERIOD_1,
        contentsSent: 6,
        deliveryDelayCount: 8,
        deliveryDelayAverage: 175,
        deliveryDelayMax: 150,
        contentsWaiting: 1,
        oldestContentAge: 5000,
        cacheSize: 5
      });
    });

    it('should read the history query metrics with their status and running flag', () => {
      repository.saveHistoryQueryMetrics([
        historyQueryMetrics,
        { ...historyQueryMetrics, periodStart: PERIOD_2, status: 'FINISHED', running: false, progress: 1 }
      ]);

      assert.partialDeepStrictEqual(repository.findHistoryQueryMetrics(search(PERIOD_1, at(2), 1)), [
        { periodStart: PERIOD_1, status: 'RUNNING', running: true, progress: 0.25 },
        { periodStart: PERIOD_2, status: 'FINISHED', running: false, progress: 1 }
      ]);
      assert.partialDeepStrictEqual(repository.findHistoryQueryMetrics(search(PERIOD_1, at(2), 2)), [
        { periodStart: PERIOD_1, status: 'FINISHED', running: true, progress: 1, valuesRetrieved: 200 }
      ]);
    });

    it('should group the log counts by scope, of the scopes asked', () => {
      repository.saveLogCounts([
        { periodStart: PERIOD_1, scopeType: 'south', scopeId: 'south1', scopeName: 'South 1', warnCount: 2, errorCount: 1 },
        { periodStart: PERIOD_1, scopeType: 'internal', scopeId: '', scopeName: null, warnCount: 0, errorCount: 3 },
        { periodStart: at(10), scopeType: 'south', scopeId: 'south1', scopeName: 'South one', warnCount: 1, errorCount: 0 }
      ]);

      assert.deepStrictEqual(repository.findLogCounts(search(PERIOD_1, at(20), 20)), [
        { periodStart: PERIOD_1, scopeType: 'internal', scopeId: '', scopeName: null, warnCount: 0, errorCount: 3 },
        { periodStart: PERIOD_1, scopeType: 'south', scopeId: 'south1', scopeName: 'South one', warnCount: 3, errorCount: 1 }
      ]);
      assert.deepStrictEqual(
        repository.findLogCounts(search(PERIOD_1, at(20), 10, ['south1'])).map(period => period.warnCount),
        [2, 1]
      );
    });

    it('should not read anything with an invalid range', () => {
      repository.saveSouthMetrics([southMetrics]);

      assert.deepStrictEqual(repository.findSouthMetrics(search('not a date', at(5), 5)), []);
      assert.deepStrictEqual(repository.findSouthMetrics(search(PERIOD_1, at(5), 0)), []);
    });
  });
});
