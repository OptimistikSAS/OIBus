import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';
import knex from 'knex';

import { down, up } from './v4.0.0_1-history-query-metrics-history';

describe('Metrics migration v4.0.0_1 history query metrics history', () => {
  let db: Knex;

  beforeEach(() => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('should create the history query metrics history table, keyed by history query and period', async () => {
    await up(db);

    assert.ok(await db.schema.hasTable('history_query_metrics_history'));
    const row = {
      history_query_id: 'h1',
      period_start: '2026-01-01T00:00:00.000Z',
      seq: 1,
      status: 'RUNNING',
      running: true,
      values_retrieved: 0,
      files_retrieved: 0,
      south_disconnections: 0,
      north_disconnections: 0,
      north_run_count: 0,
      contents_sent: 0,
      elements_sent: 0,
      bytes_sent: 0,
      send_failures: 0,
      contents_archived: 0,
      delivery_delay_count: 0,
      contents_waiting: 0,
      cache_size: 0,
      error_size: 0,
      archive_size: 0
    };
    await db('history_query_metrics_history').insert(row);
    await assert.rejects(db('history_query_metrics_history').insert({ ...row, seq: 2 }));
  });

  it('should drop the table on down', async () => {
    await up(db);
    await down(db);

    assert.ok(!(await db.schema.hasTable('history_query_metrics_history')));
  });
});
