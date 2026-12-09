import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';
import knex from 'knex';

import { down, up } from './v4.0.0-metrics-history';

const TABLES = [
  'metrics_history_sequence',
  'engine_metrics_history',
  'log_counts_history',
  'south_metrics_history',
  'north_metrics_history'
];

describe('Metrics migration v4.0.0 metrics history', () => {
  let db: Knex;

  beforeEach(() => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('should create the metrics history tables', async () => {
    await up(db);

    for (const table of TABLES.slice(1)) {
      assert.ok(await db.schema.hasTable(table), `${table} should exist`);
      assert.ok(await db.schema.hasColumn(table, 'seq'), `${table} should have a seq column`);
      assert.ok(await db.schema.hasColumn(table, 'period_start'), `${table} should have a period_start column`);
    }
  });

  it('should start the metrics history sequence at 0', async () => {
    await up(db);

    assert.deepStrictEqual(await db('metrics_history_sequence').select('id', 'value'), [{ id: 1, value: 0 }]);
  });

  it('should key the connector rows by connector and period', async () => {
    await up(db);
    await db('south_metrics_history').insert({
      south_id: 's1',
      period_start: '2026-01-01T00:00:00.000Z',
      seq: 1,
      values_retrieved: 1,
      files_retrieved: 0,
      run_count: 1,
      run_failures: 0,
      disconnections: 0,
      connected_duration: 0
    });

    await assert.rejects(
      db('south_metrics_history').insert({
        south_id: 's1',
        period_start: '2026-01-01T00:00:00.000Z',
        seq: 2,
        values_retrieved: 1,
        files_retrieved: 0,
        run_count: 1,
        run_failures: 0,
        disconnections: 0,
        connected_duration: 0
      })
    );
  });

  it('should drop the metrics history tables on down', async () => {
    await up(db);
    await down(db);

    for (const table of TABLES) {
      assert.ok(!(await db.schema.hasTable(table)), `${table} should be dropped`);
    }
  });
});
