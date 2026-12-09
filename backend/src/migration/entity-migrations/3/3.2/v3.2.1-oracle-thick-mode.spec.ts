import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';

import { buildSchemaBefore, createMigrationSchemaHarness } from '../../../../tests/utils/migration-test-utils';
import { down, up } from './v3.2.1-oracle-thick-mode';

const ENTITY_MIGRATIONS_ROOT = path.resolve(__dirname, '..', '..');

async function insertSouthConnector(db: Knex, id: string, type: string, settings: unknown) {
  await db('south_connectors').insert({
    id,
    name: `South ${id}`,
    type,
    enabled: true,
    settings: JSON.stringify(settings),
    history_max_instant_per_item: 1,
    history_max_read_interval: 3600,
    history_read_delay: 200
  });
}

async function insertHistoryQuery(db: Knex, id: string, southType: string, southSettings: unknown) {
  await db('history_queries').insert({
    id,
    name: `History ${id}`,
    start_time: '2026-01-01T00:00:00Z',
    end_time: '2026-01-02T00:00:00Z',
    south_type: southType,
    north_type: 'file-writer',
    south_settings: JSON.stringify(southSettings),
    north_settings: JSON.stringify({ outputFolder: 'output' }),
    history_max_instant_per_item: 1,
    history_max_read_interval: 3600,
    history_read_delay: 200,
    caching_scan_mode_id: 'scan-mode-1',
    caching_group_count: 1000,
    caching_retry_interval: 5000,
    caching_retry_count: 3,
    caching_max_send_count: 1000,
    caching_send_file_immediately: 1,
    caching_max_size: 30,
    archive_enabled: 0,
    archive_retention_duration: 720
  });
}

describe('Entity migration v3.2.1-oracle-thick-mode', () => {
  const harness = createMigrationSchemaHarness({
    buildSchema: db => buildSchemaBefore(ENTITY_MIGRATIONS_ROOT, 'v3.2.1-oracle-thick-mode.ts', db)
  });
  let db: Knex;

  before(() => harness.before());
  after(() => harness.after());

  beforeEach(async () => {
    await harness.beforeEach();
    db = harness.getDb();
    await db('scan_modes').insert({ id: 'scan-mode-1', name: 'Every 10s', cron: '*/10 * * * * *' });
  });
  afterEach(() => harness.afterEach());

  it('runs end-to-end on a realistic pre-3.2.1 schema', async () => {
    await up(db); // must not throw
  });

  describe('south oracle connector settings', () => {
    it('adds thickMode: false and an empty oracleClient to an oracle south connector', async () => {
      await insertSouthConnector(db, 'south-1', 'oracle', {
        host: 'oracle-host',
        port: 1521,
        connectionTimeout: 1000,
        database: 'orcl',
        username: 'user',
        password: 'pass'
      });

      await up(db);

      const row = await db('south_connectors').where('id', 'south-1').first();
      const settings = JSON.parse(row.settings);
      assert.strictEqual(settings.thickMode, false);
      assert.strictEqual(settings.oracleClient, '');
      assert.strictEqual(settings.host, 'oracle-host');
      assert.strictEqual(settings.port, 1521);
      assert.strictEqual(settings.username, 'user');
    });

    it('does not touch settings of south connectors of other types', async () => {
      await insertSouthConnector(db, 'south-2', 'mssql', { host: 'mssql-host', port: 1433 });

      await up(db);

      const row = await db('south_connectors').where('id', 'south-2').first();
      const settings = JSON.parse(row.settings);
      assert.strictEqual(settings.thickMode, undefined);
      assert.strictEqual(settings.host, 'mssql-host');
    });
  });

  describe('history query oracle south settings', () => {
    it('adds thickMode: false and an empty oracleClient for a history query with an oracle south', async () => {
      await insertHistoryQuery(db, 'history-1', 'oracle', {
        host: 'oracle-host',
        port: 1521,
        connectionTimeout: 1000,
        database: 'orcl',
        username: 'user',
        password: 'pass'
      });

      await up(db);

      const row = await db('history_queries').where('id', 'history-1').first();
      const southSettings = JSON.parse(row.south_settings);
      assert.strictEqual(southSettings.thickMode, false);
      assert.strictEqual(southSettings.oracleClient, '');
      assert.strictEqual(southSettings.database, 'orcl');
    });

    it('does not touch south_settings for a history query with a non-oracle south', async () => {
      await insertHistoryQuery(db, 'history-2', 'mssql', { host: 'mssql-host', port: 1433 });

      await up(db);

      const row = await db('history_queries').where('id', 'history-2').first();
      const southSettings = JSON.parse(row.south_settings);
      assert.strictEqual(southSettings.thickMode, undefined);
      assert.strictEqual(southSettings.host, 'mssql-host');
    });
  });

  it('down is a no-op', async () => {
    await insertSouthConnector(db, 'south-3', 'oracle', {
      host: 'oracle-host',
      port: 1521,
      connectionTimeout: 1000,
      database: 'orcl',
      username: 'user',
      password: 'pass'
    });
    await up(db);
    await down(db);

    const row = await db('south_connectors').where('id', 'south-3').first();
    const settings = JSON.parse(row.settings);
    assert.strictEqual(settings.thickMode, false, 'down does not revert the migration');
  });
});
