import type { Knex } from 'knex';

const HISTORY_QUERY_METRICS_HISTORY_TABLE = 'history_query_metrics_history';

/**
 * Adds the metrics history of the history queries: one row per minute (aligned on the clock) for each history query
 * started (RUNNING status, even when it makes no progress) or sending during it, with what its South retrieved, what its North sent and the state of its cache. Like the
 * other tables of the metrics history (see v4.0.0-metrics-history), its rows take their `seq` from
 * `metrics_history_sequence`.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(HISTORY_QUERY_METRICS_HISTORY_TABLE, table => {
    table.string('history_query_id').notNullable();
    table.string('period_start').notNullable();
    table.integer('seq').notNullable();
    table.string('status').notNullable();
    table.boolean('running').notNullable();
    table.double('progress').nullable();
    table.integer('values_retrieved').notNullable();
    table.integer('files_retrieved').notNullable();
    table.string('newest_value_timestamp').nullable();
    table.integer('south_disconnections').notNullable();
    table.integer('north_disconnections').notNullable();
    table.integer('north_run_count').notNullable();
    table.integer('north_run_duration_max').nullable();
    table.integer('contents_sent').notNullable();
    table.integer('elements_sent').notNullable();
    table.integer('bytes_sent').notNullable();
    table.integer('send_failures').notNullable();
    table.integer('contents_archived').notNullable();
    table.integer('delivery_delay_count').notNullable();
    table.double('delivery_delay_average').nullable();
    table.integer('delivery_delay_max').nullable();
    table.integer('contents_waiting').notNullable();
    table.integer('oldest_content_age').nullable();
    table.integer('cache_size').notNullable();
    table.integer('error_size').notNullable();
    table.integer('archive_size').notNullable();
    table.primary(['history_query_id', 'period_start']);
    table.index(['period_start']);
    table.index(['seq']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(HISTORY_QUERY_METRICS_HISTORY_TABLE);
}
