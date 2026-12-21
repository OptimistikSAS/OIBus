import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';
import knex from 'knex';

import { up as createHistoryQueryMetricsHistory } from './v4.0.0_1-history-query-metrics-history';
import { up as compactMetricsHistory } from './v4.0.0_2-compact-metrics-history';
import { down, up } from './v4.0.0_3-north-contents-to-transform';
import { up as createMetricsHistory } from './v4.0.0-metrics-history';

describe('Metrics migration v4.0.0_3 north contents to transform', () => {
  let db: Knex;

  const columns = async (): Promise<Array<string>> =>
    (await db.raw(`PRAGMA table_info(north_metrics_history)`)).map((column: { name: string }) => column.name);

  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await createMetricsHistory(db);
    await createHistoryQueryMetricsHistory(db);
    await compactMetricsHistory(db);
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('should add the contents to transform to the north metrics history, none for the periods recorded before', async () => {
    await db('north_metrics_history').insert({
      north_id: 'n1',
      period_start: 0,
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
    });

    await up(db);

    assert.deepStrictEqual(await db('north_metrics_history').select('north_id', 'contents_to_transform'), [
      { north_id: 'n1', contents_to_transform: 0 }
    ]);
  });

  it('should drop the column on down', async () => {
    const before = await columns();
    await up(db);
    await down(db);
    assert.deepStrictEqual(await columns(), before);
  });
});
