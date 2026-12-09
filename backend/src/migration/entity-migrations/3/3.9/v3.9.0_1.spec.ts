import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';

import { buildSchemaBefore, createMigrationSchemaHarness } from '../../../../tests/utils/migration-test-utils';
import { down, up } from './v3.9.0_1';

const ENTITY_MIGRATIONS_ROOT = path.resolve(__dirname, '..', '..');

async function columnNames(db: Knex, table: string): Promise<Array<string>> {
  const cols = (await db.raw(`PRAGMA table_info(${table})`)) as Array<{ name: string }>;
  return cols.map(c => c.name);
}

describe('Entity migration v3.9.0_1', () => {
  const harness = createMigrationSchemaHarness({
    buildSchema: db => buildSchemaBefore(ENTITY_MIGRATIONS_ROOT, 'v3.9.0_1.ts', db)
  });
  let db: Knex;

  before(() => harness.before());
  after(() => harness.after());

  beforeEach(async () => {
    await harness.beforeEach();
    db = harness.getDb();
    await db('engines').insert({
      id: 'test-engine-id',
      name: 'Test Engine',
      port: 2223,
      log_console_level: 'silent',
      log_file_level: 'silent',
      log_file_max_file_size: 50,
      log_file_number_of_files: 5,
      log_database_level: 'silent',
      log_database_max_number_of_logs: 100000,
      log_loki_level: 'silent',
      log_loki_interval: 60,
      log_oia_level: 'silent',
      log_oia_interval: 10,
      proxy_enabled: 0,
      proxy_port: 9000,
      oibus_version: '3.9.0',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z'
    });
  });
  afterEach(() => harness.afterEach());

  describe('up', () => {
    it('adds the auth_token_duration and forward_proxy_enabled columns to engines', async () => {
      await up(db);
      const cols = await columnNames(db, 'engines');
      assert.ok(cols.includes('auth_token_duration'), 'engines.auth_token_duration added');
      assert.ok(cols.includes('forward_proxy_enabled'), 'engines.forward_proxy_enabled added');
    });

    it("defaults auth_token_duration to '7d' (matching the previously hardcoded '7d' JWT expiresIn)", async () => {
      await up(db);
      const row = await db('engines').where('id', 'test-engine-id').first();
      assert.strictEqual(row.auth_token_duration, '7d');
    });

    it('backfills forward_proxy_enabled to false when forward_proxy_url is null', async () => {
      await up(db);
      const row = await db('engines').where('id', 'test-engine-id').first();
      assert.strictEqual(row.forward_proxy_enabled, 0);
    });

    it('backfills forward_proxy_enabled to true when forward_proxy_url was already set', async () => {
      await db('engines').where('id', 'test-engine-id').update({ forward_proxy_url: 'http://forward-proxy:3128' });

      await up(db);

      const row = await db('engines').where('id', 'test-engine-id').first();
      assert.strictEqual(row.forward_proxy_enabled, 1);
    });
  });

  describe('down', () => {
    it('drops the auth_token_duration and forward_proxy_enabled columns', async () => {
      await up(db);
      await down(db);
      const cols = await columnNames(db, 'engines');
      assert.ok(!cols.includes('auth_token_duration'), 'engines.auth_token_duration removed');
      assert.ok(!cols.includes('forward_proxy_enabled'), 'engines.forward_proxy_enabled removed');
    });
  });

  it('is reversible: up → down → up produces the columns with the default values', async () => {
    await up(db);
    await down(db);
    await up(db);

    const row = await db('engines').where('id', 'test-engine-id').first();
    assert.strictEqual(row.auth_token_duration, '7d');
    assert.strictEqual(row.forward_proxy_enabled, 0);
  });

  describe('opcua maxParallelRun', () => {
    async function insertSouthConnector(type: string, settings: object, id = 'south-1') {
      await db('south_connectors').insert({
        id,
        name: `Test ${type}`,
        type,
        description: '',
        enabled: 1,
        settings: JSON.stringify(settings),
        created_by: 'admin',
        updated_by: 'admin',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z'
      });
    }

    async function insertHistoryQuery(southType: string, southSettings: object, id = 'history-1') {
      await db('scan_modes').insert({
        id: 'scan-mode-1',
        name: 'Every 10s',
        description: '',
        cron: '*/10 * * * * *',
        created_by: 'admin',
        updated_by: 'admin',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z'
      });
      await db('history_queries').insert({
        id,
        status: 'PENDING',
        name: `Test ${id}`,
        description: '',
        start_time: '2026-01-01T00:00:00Z',
        end_time: '2026-01-02T00:00:00Z',
        south_type: southType,
        north_type: 'file-writer',
        south_settings: JSON.stringify(southSettings),
        north_settings: '{}',
        caching_trigger_schedule: 'scan-mode-1',
        caching_trigger_number_of_elements: 1000,
        caching_trigger_number_of_files: 1,
        caching_throttling_cache_max_size: 0,
        caching_throttling_max_number_of_elements: 10000,
        caching_error_retry_interval: 1000,
        caching_error_retry_count: 3,
        caching_archive_enabled: 0,
        caching_archive_retention_duration: 0,
        created_by: 'admin',
        updated_by: 'admin',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z'
      });
    }

    it('backfills maxParallelRun to 1 on an opcua south connector', async () => {
      await insertSouthConnector('opcua', { url: 'opc.tcp://localhost:4840', keepSessionAlive: false });

      await up(db);

      const row = await db('south_connectors').where('id', 'south-1').first();
      const settings = JSON.parse(row.settings);
      assert.strictEqual(settings.maxParallelRun, 1);
      assert.strictEqual(settings.url, 'opc.tcp://localhost:4840', 'existing settings are preserved');
    });

    it('does not touch south connectors of a different type', async () => {
      await insertSouthConnector('mssql', { host: 'localhost' });

      await up(db);

      const row = await db('south_connectors').where('id', 'south-1').first();
      const settings = JSON.parse(row.settings);
      assert.strictEqual(settings.maxParallelRun, undefined);
      assert.strictEqual(settings.host, 'localhost');
    });

    it('backfills maxParallelRun to 1 on an opcua history query south settings', async () => {
      await insertHistoryQuery('opcua', { url: 'opc.tcp://localhost:4840', keepSessionAlive: false });

      await up(db);

      const row = await db('history_queries').where('id', 'history-1').first();
      const southSettings = JSON.parse(row.south_settings);
      assert.strictEqual(southSettings.maxParallelRun, 1);
      assert.strictEqual(southSettings.url, 'opc.tcp://localhost:4840', 'existing settings are preserved');
    });

    it('does not touch history queries with a different south type', async () => {
      await insertHistoryQuery('mssql', { host: 'localhost' });

      await up(db);

      const row = await db('history_queries').where('id', 'history-1').first();
      const southSettings = JSON.parse(row.south_settings);
      assert.strictEqual(southSettings.maxParallelRun, undefined);
      assert.strictEqual(southSettings.host, 'localhost');
    });

    it('down rejects when an opcua south connector has corrupted (non-JSON) settings', async () => {
      // removeOpcuaMaxParallelRun does JSON.parse(southConnector.settings) with no guard: a corrupted
      // settings column (e.g. partial write, disk corruption) must surface as a rejected migration
      // rather than being silently swallowed.
      await insertSouthConnector('opcua', {});
      await db('south_connectors').where('id', 'south-1').update({ settings: 'not-valid-json' });

      await assert.rejects(() => down(db));
    });

    it('is reversible: up then down removes maxParallelRun again', async () => {
      await insertSouthConnector('opcua', { url: 'opc.tcp://localhost:4840' });
      await insertHistoryQuery('opcua', { url: 'opc.tcp://localhost:4840' });

      await up(db);
      await down(db);

      const southRow = await db('south_connectors').where('id', 'south-1').first();
      assert.strictEqual(JSON.parse(southRow.settings).maxParallelRun, undefined);
      const historyRow = await db('history_queries').where('id', 'history-1').first();
      assert.strictEqual(JSON.parse(historyRow.south_settings).maxParallelRun, undefined);
    });
  });
});
