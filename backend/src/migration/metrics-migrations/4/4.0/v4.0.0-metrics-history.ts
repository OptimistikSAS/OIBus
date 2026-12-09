import type { Knex } from 'knex';

const METRICS_HISTORY_SEQUENCE_TABLE = 'metrics_history_sequence';
const ENGINE_METRICS_HISTORY_TABLE = 'engine_metrics_history';
const LOG_COUNTS_HISTORY_TABLE = 'log_counts_history';
const SOUTH_METRICS_HISTORY_TABLE = 'south_metrics_history';
const NORTH_METRICS_HISTORY_TABLE = 'north_metrics_history';

/**
 * Adds the metrics history: one row per period (aligned on the clock) for the engine (10 minutes), the warnings and
 * errors logged by each scope (10 minutes), and each South and North connector (1 minute).
 *
 * Counters hold what happened during the period (not running totals), gauges their value at its end. Every insert or
 * update of a row gives it the next value of the single row of `metrics_history_sequence` as `seq`, so the rows written
 * since a given `seq` can be sent to OIAnalytics. The sequence never goes back, even when the pruning empties a table.
 * Every table is indexed by `period_start` for the pruning and the time-ranged reads.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(METRICS_HISTORY_SEQUENCE_TABLE, table => {
    table.integer('id').primary();
    table.integer('value').notNullable();
  });
  await knex(METRICS_HISTORY_SEQUENCE_TABLE).insert({ id: 1, value: 0 });

  await knex.schema.createTable(ENGINE_METRICS_HISTORY_TABLE, table => {
    table.string('period_start').primary();
    table.integer('seq').notNullable();
    table.integer('samples').notNullable();
    table.double('cpu_average').notNullable();
    table.double('cpu_max').notNullable();
    table.double('system_cpu_average').nullable();
    table.double('system_cpu_max').nullable();
    table.double('load_average').nullable();
    table.double('event_loop_utilization').nullable();
    table.double('event_loop_delay_p99').nullable();
    table.double('event_loop_delay_max').nullable();
    table.integer('gc_count').notNullable();
    table.double('gc_duration').notNullable();
    table.integer('rss_average').notNullable();
    table.integer('rss_max').notNullable();
    table.integer('heap_total_average').notNullable();
    table.integer('heap_total_max').notNullable();
    table.integer('heap_used_average').notNullable();
    table.integer('heap_used_max').notNullable();
    table.integer('free_memory').notNullable();
    table.integer('total_memory').notNullable();
    table.integer('disk_free').nullable();
    table.integer('disk_total').nullable();
    table.integer('config_database_size').nullable();
    table.integer('cache_database_size').nullable();
    table.integer('logs_database_size').nullable();
    table.integer('metrics_database_size').nullable();
    table.integer('uptime').notNullable();
    table.integer('active_resources').notNullable();
    table.string('oia_last_contact').nullable();
    table.integer('oia_requests').nullable();
    table.integer('oia_failed_requests').nullable();
    table.integer('oia_pending_messages').nullable();
    table.integer('oia_pending_commands').nullable();
    table.index(['seq']);
  });

  await knex.schema.createTable(LOG_COUNTS_HISTORY_TABLE, table => {
    table.string('period_start').notNullable();
    table.string('scope_type').notNullable();
    table.string('scope_id').notNullable();
    table.string('scope_name').nullable();
    table.integer('seq').notNullable();
    table.integer('warn_count').notNullable();
    table.integer('error_count').notNullable();
    table.primary(['period_start', 'scope_type', 'scope_id']);
    table.index(['seq']);
  });

  await knex.schema.createTable(SOUTH_METRICS_HISTORY_TABLE, table => {
    table.string('south_id').notNullable();
    table.string('period_start').notNullable();
    table.integer('seq').notNullable();
    table.integer('values_retrieved').notNullable();
    table.integer('files_retrieved').notNullable();
    table.integer('run_count').notNullable();
    table.integer('run_failures').notNullable();
    table.integer('run_duration_max').nullable();
    table.string('last_retrieval').nullable();
    table.string('newest_value_timestamp').nullable();
    table.integer('disconnections').notNullable();
    table.integer('connected_duration').notNullable();
    table.primary(['south_id', 'period_start']);
    table.index(['period_start']);
    table.index(['seq']);
  });

  await knex.schema.createTable(NORTH_METRICS_HISTORY_TABLE, table => {
    table.string('north_id').notNullable();
    table.string('period_start').notNullable();
    table.integer('seq').notNullable();
    table.integer('run_count').notNullable();
    table.integer('run_duration_max').nullable();
    table.integer('contents_sent').notNullable();
    table.integer('elements_sent').notNullable();
    table.integer('bytes_sent').notNullable();
    table.integer('send_failures').notNullable();
    table.integer('contents_archived').notNullable();
    table.integer('delivery_delay_count').notNullable();
    table.double('delivery_delay_average').nullable();
    table.integer('delivery_delay_max').nullable();
    table.integer('disconnections').notNullable();
    table.integer('connected_duration').notNullable();
    table.integer('contents_waiting').notNullable();
    table.integer('oldest_content_age').nullable();
    table.integer('cache_size').notNullable();
    table.integer('error_size').notNullable();
    table.integer('archive_size').notNullable();
    table.primary(['north_id', 'period_start']);
    table.index(['period_start']);
    table.index(['seq']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(NORTH_METRICS_HISTORY_TABLE);
  await knex.schema.dropTableIfExists(SOUTH_METRICS_HISTORY_TABLE);
  await knex.schema.dropTableIfExists(LOG_COUNTS_HISTORY_TABLE);
  await knex.schema.dropTableIfExists(ENGINE_METRICS_HISTORY_TABLE);
  await knex.schema.dropTableIfExists(METRICS_HISTORY_SEQUENCE_TABLE);
}
