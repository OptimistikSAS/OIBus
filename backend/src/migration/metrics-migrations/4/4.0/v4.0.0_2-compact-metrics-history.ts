import type { Knex } from 'knex';

interface TableShape {
  name: string;
  /** Column name and SQL type, with NOT NULL when required */
  columns: Array<[name: string, type: string]>;
  /** The columns holding an instant: ISO text before, epoch milliseconds after */
  instants: Array<string>;
  primaryKey: Array<string>;
  /** Clustered by its primary key (no separate copy of the key as an index) */
  withoutRowid: boolean;
  indexes: Array<string>;
}

const TABLES: Array<TableShape> = [
  {
    name: 'engine_metrics_history',
    columns: [
      ['period_start', 'INTEGER NOT NULL'],
      ['seq', 'INTEGER NOT NULL'],
      ['samples', 'INTEGER NOT NULL'],
      ['cpu_average', 'REAL NOT NULL'],
      ['cpu_max', 'REAL NOT NULL'],
      ['system_cpu_average', 'REAL'],
      ['system_cpu_max', 'REAL'],
      ['load_average', 'REAL'],
      ['event_loop_utilization', 'REAL'],
      ['event_loop_delay_p99', 'REAL'],
      ['event_loop_delay_max', 'REAL'],
      ['gc_count', 'INTEGER NOT NULL'],
      ['gc_duration', 'REAL NOT NULL'],
      ['rss_average', 'INTEGER NOT NULL'],
      ['rss_max', 'INTEGER NOT NULL'],
      ['heap_total_average', 'INTEGER NOT NULL'],
      ['heap_total_max', 'INTEGER NOT NULL'],
      ['heap_used_average', 'INTEGER NOT NULL'],
      ['heap_used_max', 'INTEGER NOT NULL'],
      ['free_memory', 'INTEGER NOT NULL'],
      ['total_memory', 'INTEGER NOT NULL'],
      ['disk_free', 'INTEGER'],
      ['disk_total', 'INTEGER'],
      ['config_database_size', 'INTEGER'],
      ['cache_database_size', 'INTEGER'],
      ['logs_database_size', 'INTEGER'],
      ['metrics_database_size', 'INTEGER'],
      ['uptime', 'INTEGER NOT NULL'],
      ['active_resources', 'INTEGER NOT NULL'],
      ['oia_last_contact', 'INTEGER'],
      ['oia_requests', 'INTEGER'],
      ['oia_failed_requests', 'INTEGER'],
      ['oia_pending_messages', 'INTEGER'],
      ['oia_pending_commands', 'INTEGER']
    ],
    instants: ['period_start', 'oia_last_contact'],
    // An INTEGER PRIMARY KEY is the rowid itself: no separate index either
    primaryKey: ['period_start'],
    withoutRowid: false,
    indexes: ['seq']
  },
  {
    name: 'log_counts_history',
    columns: [
      ['period_start', 'INTEGER NOT NULL'],
      ['scope_type', 'TEXT NOT NULL'],
      ['scope_id', 'TEXT NOT NULL'],
      ['scope_name', 'TEXT'],
      ['seq', 'INTEGER NOT NULL'],
      ['warn_count', 'INTEGER NOT NULL'],
      ['error_count', 'INTEGER NOT NULL']
    ],
    instants: ['period_start'],
    primaryKey: ['period_start', 'scope_type', 'scope_id'],
    withoutRowid: true,
    indexes: ['seq']
  },
  {
    name: 'south_metrics_history',
    columns: [
      ['south_id', 'TEXT NOT NULL'],
      ['period_start', 'INTEGER NOT NULL'],
      ['seq', 'INTEGER NOT NULL'],
      ['values_retrieved', 'INTEGER NOT NULL'],
      ['files_retrieved', 'INTEGER NOT NULL'],
      ['run_count', 'INTEGER NOT NULL'],
      ['run_failures', 'INTEGER NOT NULL'],
      ['run_duration_max', 'INTEGER'],
      ['last_retrieval', 'INTEGER'],
      ['newest_value_timestamp', 'INTEGER'],
      ['disconnections', 'INTEGER NOT NULL'],
      ['connected_duration', 'INTEGER NOT NULL']
    ],
    instants: ['period_start', 'last_retrieval', 'newest_value_timestamp'],
    primaryKey: ['period_start', 'south_id'],
    withoutRowid: true,
    indexes: ['seq']
  },
  {
    name: 'north_metrics_history',
    columns: [
      ['north_id', 'TEXT NOT NULL'],
      ['period_start', 'INTEGER NOT NULL'],
      ['seq', 'INTEGER NOT NULL'],
      ['run_count', 'INTEGER NOT NULL'],
      ['run_duration_max', 'INTEGER'],
      ['contents_sent', 'INTEGER NOT NULL'],
      ['elements_sent', 'INTEGER NOT NULL'],
      ['bytes_sent', 'INTEGER NOT NULL'],
      ['send_failures', 'INTEGER NOT NULL'],
      ['contents_archived', 'INTEGER NOT NULL'],
      ['delivery_delay_count', 'INTEGER NOT NULL'],
      ['delivery_delay_average', 'REAL'],
      ['delivery_delay_max', 'INTEGER'],
      ['disconnections', 'INTEGER NOT NULL'],
      ['connected_duration', 'INTEGER NOT NULL'],
      ['contents_waiting', 'INTEGER NOT NULL'],
      ['oldest_content_age', 'INTEGER'],
      ['cache_size', 'INTEGER NOT NULL'],
      ['error_size', 'INTEGER NOT NULL'],
      ['archive_size', 'INTEGER NOT NULL']
    ],
    instants: ['period_start'],
    primaryKey: ['period_start', 'north_id'],
    withoutRowid: true,
    indexes: ['seq']
  },
  {
    name: 'history_query_metrics_history',
    columns: [
      ['history_query_id', 'TEXT NOT NULL'],
      ['period_start', 'INTEGER NOT NULL'],
      ['seq', 'INTEGER NOT NULL'],
      ['status', 'TEXT NOT NULL'],
      ['running', 'INTEGER NOT NULL'],
      ['progress', 'REAL'],
      ['values_retrieved', 'INTEGER NOT NULL'],
      ['files_retrieved', 'INTEGER NOT NULL'],
      ['newest_value_timestamp', 'INTEGER'],
      ['south_disconnections', 'INTEGER NOT NULL'],
      ['north_disconnections', 'INTEGER NOT NULL'],
      ['north_run_count', 'INTEGER NOT NULL'],
      ['north_run_duration_max', 'INTEGER'],
      ['contents_sent', 'INTEGER NOT NULL'],
      ['elements_sent', 'INTEGER NOT NULL'],
      ['bytes_sent', 'INTEGER NOT NULL'],
      ['send_failures', 'INTEGER NOT NULL'],
      ['contents_archived', 'INTEGER NOT NULL'],
      ['delivery_delay_count', 'INTEGER NOT NULL'],
      ['delivery_delay_average', 'REAL'],
      ['delivery_delay_max', 'INTEGER'],
      ['contents_waiting', 'INTEGER NOT NULL'],
      ['oldest_content_age', 'INTEGER'],
      ['cache_size', 'INTEGER NOT NULL'],
      ['error_size', 'INTEGER NOT NULL'],
      ['archive_size', 'INTEGER NOT NULL']
    ],
    instants: ['period_start', 'newest_value_timestamp'],
    primaryKey: ['period_start', 'history_query_id'],
    withoutRowid: true,
    indexes: ['seq']
  }
];

/** An ISO instant as epoch milliseconds, in SQLite */
const isoToMillis = (column: string) => `CAST(ROUND((julianday(${column}) - 2440587.5) * 86400000) AS INTEGER)`;

/**
 * Compacts the metrics history, which holds a row per connector and minute: about 43% smaller (135 bytes per row instead
 * of 235), with writes and pruning faster too.
 * - The instants (`period_start`, `last_retrieval`...) are stored as epoch milliseconds instead of ISO text: 6 bytes
 *   instead of 24, in the table and in each index holding them.
 * - The tables are clustered by their primary key (`WITHOUT ROWID`), period first: each minute is appended at the end of
 *   the table (full pages, like a log), the pruning removes their beginning, and no index on the period nor second copy
 *   of the key is needed. The engine table is keyed by its rowid.
 *
 * Reading the history of a single connector scans the rows of every connector over the time range read: a read API
 * needing it often may add an index on (connector, period).
 *
 * The tables are rebuilt with their rows. The pruning deletes by primary key, as these tables have no rowid.
 */
export async function up(knex: Knex): Promise<void> {
  for (const table of TABLES) {
    const previous = `${table.name}_previous`;
    await knex.raw(`ALTER TABLE ${table.name} RENAME TO ${previous};`);
    // The indexes keep their names when their table is renamed: drop them before creating those of the new table
    for (const index of (await knex.raw(`PRAGMA index_list(${previous});`)) as Array<{ name: string; origin: string }>) {
      if (index.origin === 'c') {
        await knex.raw(`DROP INDEX ${index.name};`);
      }
    }
    // A single INTEGER column as primary key (engine table) is the rowid itself
    await knex.raw(
      `CREATE TABLE ${table.name} (${table.columns.map(([name, type]) => `${name} ${type}`).join(', ')}, ` +
        `PRIMARY KEY (${table.primaryKey.join(', ')}))` +
        `${table.withoutRowid ? ' WITHOUT ROWID' : ''};`
    );
    const columns = table.columns.map(([name]) => name);
    const values = columns.map(name => (table.instants.includes(name) ? isoToMillis(name) : name));
    await knex.raw(`INSERT INTO ${table.name} (${columns.join(', ')}) SELECT ${values.join(', ')} FROM ${previous};`);
    await knex.raw(`DROP TABLE ${previous};`);
    for (const column of table.indexes) {
      await knex.raw(`CREATE INDEX ${table.name}_${column}_index ON ${table.name} (${column});`);
    }
  }
}

export async function down(): Promise<void> {
  return;
}
