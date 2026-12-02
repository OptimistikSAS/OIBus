import { Database, Statement } from 'better-sqlite3';

import {
  EngineMetricsPeriod,
  HistoryQueryMetricsPeriod,
  LogCountsPeriod,
  NorthMetricsPeriod,
  SouthMetricsPeriod
} from '../../model/metrics-history.model';

export const METRICS_HISTORY_SEQUENCE_TABLE = 'metrics_history_sequence';
export const ENGINE_METRICS_HISTORY_TABLE = 'engine_metrics_history';
export const LOG_COUNTS_HISTORY_TABLE = 'log_counts_history';
export const SOUTH_METRICS_HISTORY_TABLE = 'south_metrics_history';
export const NORTH_METRICS_HISTORY_TABLE = 'north_metrics_history';
export const HISTORY_QUERY_METRICS_HISTORY_TABLE = 'history_query_metrics_history';

/** The tables of the metrics history and their primary key, by which the pruning deletes (most have no rowid) */
const HISTORY_TABLES: Array<{ table: string; key: Array<string> }> = [
  { table: ENGINE_METRICS_HISTORY_TABLE, key: ['period_start'] },
  { table: LOG_COUNTS_HISTORY_TABLE, key: ['period_start', 'scope_type', 'scope_id'] },
  { table: SOUTH_METRICS_HISTORY_TABLE, key: ['period_start', 'south_id'] },
  { table: NORTH_METRICS_HISTORY_TABLE, key: ['period_start', 'north_id'] },
  { table: HISTORY_QUERY_METRICS_HISTORY_TABLE, key: ['period_start', 'history_query_id'] }
];

/**
 * How a column of a period written again (OIBus stopped and restarted during it) is merged with the row already written:
 * - `key`: part of the primary key
 * - `add`: the counters are added
 * - `max`: the largest value is kept (null when both are)
 * - `replace`: the new value replaces the previous one (a gauge at the end of the period)
 * - `known`: the new value replaces the previous one, unless it is null
 * - `{ weightedBy }`: averages weighted by the number of samples or contents of each write
 */
type Merge = 'key' | 'add' | 'max' | 'replace' | 'known' | { weightedBy: string };
/** `instant`: an ISO instant of the model, stored as epoch milliseconds (see v4.0.0_2-compact-metrics-history) */
type Columns<T> = Array<[column: string, field: keyof T, merge: Merge, kind?: 'instant']>;

const ENGINE_COLUMNS: Columns<EngineMetricsPeriod> = [
  ['period_start', 'periodStart', 'key', 'instant'],
  ['samples', 'samples', 'add'],
  ['cpu_average', 'cpuAverage', { weightedBy: 'samples' }],
  ['cpu_max', 'cpuMax', 'max'],
  ['system_cpu_average', 'systemCpuAverage', { weightedBy: 'samples' }],
  ['system_cpu_max', 'systemCpuMax', 'max'],
  ['load_average', 'loadAverage', 'known'],
  ['event_loop_utilization', 'eventLoopUtilization', { weightedBy: 'samples' }],
  ['event_loop_delay_p99', 'eventLoopDelayP99', 'max'],
  ['event_loop_delay_max', 'eventLoopDelayMax', 'max'],
  ['gc_count', 'gcCount', 'add'],
  ['gc_duration', 'gcDuration', 'add'],
  ['rss_average', 'rssAverage', { weightedBy: 'samples' }],
  ['rss_max', 'rssMax', 'max'],
  ['heap_total_average', 'heapTotalAverage', { weightedBy: 'samples' }],
  ['heap_total_max', 'heapTotalMax', 'max'],
  ['heap_used_average', 'heapUsedAverage', { weightedBy: 'samples' }],
  ['heap_used_max', 'heapUsedMax', 'max'],
  ['free_memory', 'freeMemory', 'replace'],
  ['total_memory', 'totalMemory', 'replace'],
  ['disk_free', 'diskFree', 'known'],
  ['disk_total', 'diskTotal', 'known'],
  ['config_database_size', 'configDatabaseSize', 'known'],
  ['cache_database_size', 'cacheDatabaseSize', 'known'],
  ['logs_database_size', 'logsDatabaseSize', 'known'],
  ['metrics_database_size', 'metricsDatabaseSize', 'known'],
  ['uptime', 'uptime', 'replace'],
  ['active_resources', 'activeResources', 'replace'],
  ['oia_last_contact', 'oiaLastContact', 'max', 'instant'],
  ['oia_requests', 'oiaRequests', 'add'],
  ['oia_failed_requests', 'oiaFailedRequests', 'add'],
  ['oia_pending_messages', 'oiaPendingMessages', 'known'],
  ['oia_pending_commands', 'oiaPendingCommands', 'known']
];

const LOG_COUNTS_COLUMNS: Columns<LogCountsPeriod> = [
  ['period_start', 'periodStart', 'key', 'instant'],
  ['scope_type', 'scopeType', 'key'],
  ['scope_id', 'scopeId', 'key'],
  ['scope_name', 'scopeName', 'known'],
  ['warn_count', 'warnCount', 'add'],
  ['error_count', 'errorCount', 'add']
];

const SOUTH_COLUMNS: Columns<SouthMetricsPeriod> = [
  ['south_id', 'southId', 'key'],
  ['period_start', 'periodStart', 'key', 'instant'],
  ['values_retrieved', 'valuesRetrieved', 'add'],
  ['files_retrieved', 'filesRetrieved', 'add'],
  ['run_count', 'runCount', 'add'],
  ['run_failures', 'runFailures', 'add'],
  ['run_duration_max', 'runDurationMax', 'max'],
  ['last_retrieval', 'lastRetrieval', 'max', 'instant'],
  ['newest_value_timestamp', 'newestValueTimestamp', 'max', 'instant'],
  ['disconnections', 'disconnections', 'add'],
  ['connected_duration', 'connectedDuration', 'add']
];

const NORTH_COLUMNS: Columns<NorthMetricsPeriod> = [
  ['north_id', 'northId', 'key'],
  ['period_start', 'periodStart', 'key', 'instant'],
  ['run_count', 'runCount', 'add'],
  ['run_duration_max', 'runDurationMax', 'max'],
  ['contents_sent', 'contentsSent', 'add'],
  ['elements_sent', 'elementsSent', 'add'],
  ['bytes_sent', 'bytesSent', 'add'],
  ['send_failures', 'sendFailures', 'add'],
  ['contents_archived', 'contentsArchived', 'add'],
  ['delivery_delay_count', 'deliveryDelayCount', 'add'],
  ['delivery_delay_average', 'deliveryDelayAverage', { weightedBy: 'delivery_delay_count' }],
  ['delivery_delay_max', 'deliveryDelayMax', 'max'],
  ['disconnections', 'disconnections', 'add'],
  ['connected_duration', 'connectedDuration', 'add'],
  ['contents_waiting', 'contentsWaiting', 'replace'],
  ['oldest_content_age', 'oldestContentAge', 'replace'],
  ['cache_size', 'cacheSize', 'replace'],
  ['error_size', 'errorSize', 'replace'],
  ['archive_size', 'archiveSize', 'replace']
];

const HISTORY_QUERY_COLUMNS: Columns<HistoryQueryMetricsPeriod> = [
  ['history_query_id', 'historyQueryId', 'key'],
  ['period_start', 'periodStart', 'key', 'instant'],
  ['status', 'status', 'replace'],
  ['running', 'running', 'max'],
  ['progress', 'progress', 'known'],
  ['values_retrieved', 'valuesRetrieved', 'add'],
  ['files_retrieved', 'filesRetrieved', 'add'],
  ['newest_value_timestamp', 'newestValueTimestamp', 'max', 'instant'],
  ['south_disconnections', 'southDisconnections', 'add'],
  ['north_disconnections', 'northDisconnections', 'add'],
  ['north_run_count', 'northRunCount', 'add'],
  ['north_run_duration_max', 'northRunDurationMax', 'max'],
  ['contents_sent', 'contentsSent', 'add'],
  ['elements_sent', 'elementsSent', 'add'],
  ['bytes_sent', 'bytesSent', 'add'],
  ['send_failures', 'sendFailures', 'add'],
  ['contents_archived', 'contentsArchived', 'add'],
  ['delivery_delay_count', 'deliveryDelayCount', 'add'],
  ['delivery_delay_average', 'deliveryDelayAverage', { weightedBy: 'delivery_delay_count' }],
  ['delivery_delay_max', 'deliveryDelayMax', 'max'],
  ['contents_waiting', 'contentsWaiting', 'replace'],
  ['oldest_content_age', 'oldestContentAge', 'replace'],
  ['cache_size', 'cacheSize', 'replace'],
  ['error_size', 'errorSize', 'replace'],
  ['archive_size', 'archiveSize', 'replace']
];

/** An instant as epoch milliseconds, null when it is not a valid date */
const toMillis = (instant: string): number | null => {
  const millis = Date.parse(instant);
  return Number.isNaN(millis) ? null : millis;
};

/** The value bound to SQLite: booleans as 0 or 1 (SQLite has none), instants as epoch milliseconds */
const toSqlite = (value: unknown, kind?: 'instant'): unknown => {
  if (typeof value === 'boolean') return +value;
  if (kind === 'instant' && typeof value === 'string') return toMillis(value);
  return value;
};

const mergeExpression = (column: string, merge: Exclude<Merge, 'key'>): string => {
  if (merge === 'add') return `${column} + excluded.${column}`;
  if (merge === 'max') return `CASE WHEN ${column} IS NULL OR excluded.${column} > ${column} THEN excluded.${column} ELSE ${column} END`;
  if (merge === 'replace') return `excluded.${column}`;
  if (merge === 'known') return `COALESCE(excluded.${column}, ${column})`;
  // In the SET clause, the columns hold their value before the update, the weights included
  const weight = merge.weightedBy;
  return (
    `CASE WHEN ${column} IS NULL THEN excluded.${column} WHEN excluded.${column} IS NULL THEN ${column} ` +
    `ELSE COALESCE((${column} * 1.0 * ${weight} + excluded.${column} * excluded.${weight}) / NULLIF(${weight} + excluded.${weight}, 0), excluded.${column}) END`
  );
};

/** An insert of a period, merged with the row already written for it, if any (see Merge). Its last parameter is `seq` */
const upsertQuery = <T>(table: string, columns: Columns<T>): string => {
  const keys = columns.filter(([, , merge]) => merge === 'key').map(([column]) => column);
  const updates = columns
    .filter(([, , merge]) => merge !== 'key')
    .map(([column, , merge]) => `${column} = ${mergeExpression(column, merge as Exclude<Merge, 'key'>)}`);
  return (
    `INSERT INTO ${table} (${columns.map(([column]) => column).join(', ')}, seq) VALUES (${columns.map(() => '?').join(', ')}, ?) ` +
    `ON CONFLICT (${keys.join(', ')}) DO UPDATE SET ${updates.join(', ')}, seq = excluded.seq;`
  );
};

/**
 * Repository of the metrics history of metrics.db.
 *
 * A period is written once, when it ends. It is written again when OIBus stops and restarts during the same period (the
 * part before the stop is written by the stop): the columns are then merged as their `Merge` says. Each write gives the
 * row the next value of the metrics history sequence as `seq`.
 */
export default class MetricsHistoryRepository {
  private readonly nextSeqStatement: Statement;
  private readonly engineStatement: Statement;
  private readonly logCountsStatement: Statement;
  private readonly southStatement: Statement;
  private readonly northStatement: Statement;
  private readonly historyQueryStatement: Statement;
  private readonly deleteStatements: Array<Statement>;

  constructor(private readonly database: Database) {
    this.nextSeqStatement = database.prepare(
      `UPDATE ${METRICS_HISTORY_SEQUENCE_TABLE} SET value = value + 1 WHERE id = 1 RETURNING value;`
    );
    this.engineStatement = database.prepare(upsertQuery(ENGINE_METRICS_HISTORY_TABLE, ENGINE_COLUMNS));
    this.logCountsStatement = database.prepare(upsertQuery(LOG_COUNTS_HISTORY_TABLE, LOG_COUNTS_COLUMNS));
    this.southStatement = database.prepare(upsertQuery(SOUTH_METRICS_HISTORY_TABLE, SOUTH_COLUMNS));
    this.northStatement = database.prepare(upsertQuery(NORTH_METRICS_HISTORY_TABLE, NORTH_COLUMNS));
    this.historyQueryStatement = database.prepare(upsertQuery(HISTORY_QUERY_METRICS_HISTORY_TABLE, HISTORY_QUERY_COLUMNS));
    this.deleteStatements = HISTORY_TABLES.map(({ table, key }) =>
      database.prepare(
        `DELETE FROM ${table} WHERE (${key.join(', ')}) IN (SELECT ${key.join(', ')} FROM ${table} WHERE period_start < ? LIMIT ?);`
      )
    );
  }

  saveEngineMetrics(metrics: EngineMetricsPeriod): void {
    this.save(this.engineStatement, ENGINE_COLUMNS, [metrics]);
  }

  saveLogCounts(counts: Array<LogCountsPeriod>): void {
    this.save(this.logCountsStatement, LOG_COUNTS_COLUMNS, counts);
  }

  saveSouthMetrics(metricsList: Array<SouthMetricsPeriod>): void {
    this.save(this.southStatement, SOUTH_COLUMNS, metricsList);
  }

  saveNorthMetrics(metricsList: Array<NorthMetricsPeriod>): void {
    this.save(this.northStatement, NORTH_COLUMNS, metricsList);
  }

  saveHistoryQueryMetrics(metricsList: Array<HistoryQueryMetricsPeriod>): void {
    this.save(this.historyQueryStatement, HISTORY_QUERY_COLUMNS, metricsList);
  }

  private save<T>(statement: Statement, columns: Columns<T>, rows: Array<T>): void {
    this.database.transaction(() => {
      for (const row of rows) {
        const seq = (this.nextSeqStatement.get() as { value: number }).value;
        statement.run(...columns.map(([, field, , kind]) => toSqlite(row[field], kind)), seq);
      }
    })();
  }

  /**
   * Deletes, from each table of the metrics history, at most `limit` periods starting before the cutoff. The caller
   * calls it again while it deletes rows, letting other work run in between.
   * @returns the number of rows deleted
   */
  deleteOlderThan(cutoff: string, limit: number): number {
    const cutoffMillis = toMillis(cutoff);
    if (cutoffMillis === null) return 0;
    let deleted = 0;
    for (const statement of this.deleteStatements) {
      deleted += statement.run(cutoffMillis, limit).changes;
    }
    return deleted;
  }
}
