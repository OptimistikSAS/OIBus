import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';
import knex from 'knex';

import { up as addHistoryQueryMetricsHistory } from './v4.0.0_1-history-query-metrics-history';
import { down, up } from './v4.0.0_2-compact-metrics-history';
import { up as addMetricsHistory } from './v4.0.0-metrics-history';

const PERIOD = '2026-01-01T00:01:00.000Z';
const PERIOD_MS = Date.parse(PERIOD);

describe('Metrics migration v4.0.0_2 compact metrics history', () => {
  let db: Knex;

  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await addMetricsHistory(db);
    await addHistoryQueryMetricsHistory(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  const tableSql = async (table: string) =>
    ((await db('sqlite_master').where({ type: 'table', name: table }).first('sql')) as { sql: string }).sql;
  const indexNames = async (table: string) =>
    ((await db('sqlite_master').where({ type: 'index', tbl_name: table }).select('name')) as Array<{ name: string }>)
      .map(index => index.name)
      .sort();

  it('should store the instants as epoch milliseconds, keeping the rows', async () => {
    await db('south_metrics_history').insert({
      south_id: 's1',
      period_start: PERIOD,
      seq: 1,
      values_retrieved: 5,
      files_retrieved: 0,
      run_count: 1,
      run_failures: 0,
      last_retrieval: '2026-01-01T00:01:30.500Z',
      newest_value_timestamp: null,
      disconnections: 0,
      connected_duration: 60_000
    });
    await db('engine_metrics_history').insert({
      period_start: PERIOD,
      seq: 2,
      samples: 1,
      cpu_average: 0.5,
      cpu_max: 0.5,
      gc_count: 0,
      gc_duration: 0,
      rss_average: 1,
      rss_max: 1,
      heap_total_average: 1,
      heap_total_max: 1,
      heap_used_average: 1,
      heap_used_max: 1,
      free_memory: 1,
      total_memory: 1,
      uptime: 1,
      active_resources: 1,
      oia_last_contact: '2026-01-01T00:00:59.000Z'
    });

    await up(db);

    assert.partialDeepStrictEqual(await db('south_metrics_history').first(), {
      south_id: 's1',
      period_start: PERIOD_MS,
      values_retrieved: 5,
      last_retrieval: Date.parse('2026-01-01T00:01:30.500Z'),
      newest_value_timestamp: null
    });
    assert.partialDeepStrictEqual(await db('engine_metrics_history').first(), {
      period_start: PERIOD_MS,
      seq: 2,
      oia_last_contact: Date.parse('2026-01-01T00:00:59.000Z')
    });
  });

  it('should cluster the tables by their primary key, without a second copy of it', async () => {
    await up(db);

    for (const table of ['log_counts_history', 'south_metrics_history', 'north_metrics_history', 'history_query_metrics_history']) {
      assert.match(await tableSql(table), /WITHOUT ROWID$/, table);
    }
    // The engine table is keyed by its rowid
    assert.doesNotMatch(await tableSql('engine_metrics_history'), /WITHOUT ROWID/);
    assert.deepStrictEqual(await indexNames('engine_metrics_history'), ['engine_metrics_history_seq_index']);
    // Clustered by period first: no index on the period either
    for (const table of ['log_counts_history', 'south_metrics_history', 'north_metrics_history', 'history_query_metrics_history']) {
      assert.deepStrictEqual(await indexNames(table), [`${table}_seq_index`], table);
    }
    assert.ok(!(await db.schema.hasTable('south_metrics_history_previous')));
  });

  it('should keep the primary keys', async () => {
    await up(db);
    const row = {
      north_id: 'n1',
      period_start: PERIOD_MS,
      seq: 1,
      run_count: 0,
      contents_sent: 0,
      elements_sent: 0,
      bytes_sent: 0,
      send_failures: 0,
      contents_archived: 0,
      delivery_delay_count: 0,
      disconnections: 0,
      connected_duration: 0,
      contents_waiting: 0,
      cache_size: 0,
      error_size: 0,
      archive_size: 0
    };
    await db('north_metrics_history').insert(row);

    await assert.rejects(db('north_metrics_history').insert({ ...row, seq: 2 }));
  });

  it('down is a no-op', async () => {
    await assert.doesNotReject(() => down());
  });
});
