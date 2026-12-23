import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';

import { buildSchemaBefore, createMigrationSchemaHarness } from '../../../../tests/utils/migration-test-utils';
import { down, up } from './v4.0.0_3';

const ENTITY_MIGRATIONS_ROOT = path.resolve(__dirname, '..', '..');

const OPC_SETTINGS = { retryInterval: 1000, host: 'localhost', serverName: 'Matrikon.OPC.Simulation', mode: 'hda' };
const PI_SETTINGS = { serverName: null, retryInterval: 1000, afServerName: null };
const OLEDB_SETTINGS = { connectionTimeout: 1000, retryInterval: 1000, requestTimeout: 1000 };
const TIMEOUTS = { connectionTimeout: 120_000, readTimeout: 300_000 };

describe('Entity migration v4.0.0_3', () => {
  const harness = createMigrationSchemaHarness({ buildSchema: db => buildSchemaBefore(ENTITY_MIGRATIONS_ROOT, 'v4.0.0_3.ts', db) });
  let db: Knex;

  const settingsOf = async () => {
    const souths = await db('south_connectors').select('type', 'settings').whereIn('id', ['opc', 'osisoft-pi', 'oledb']);
    const historyQueries = await db('history_queries').select('south_type as type', 'south_settings as settings');
    return {
      souths: Object.fromEntries(souths.map(({ type, settings }) => [type, JSON.parse(settings)])),
      historyQueries: Object.fromEntries(historyQueries.map(({ type, settings }) => [type, JSON.parse(settings)]))
    };
  };

  before(() => harness.before());
  after(() => harness.after());
  beforeEach(async () => {
    await harness.beforeEach();
    db = harness.getDb();
    await db('scan_modes').insert({ id: 'sm1', name: 'Every minute', description: '', cron: '0 * * * * *' });
    for (const [type, settings] of Object.entries({ opc: OPC_SETTINGS, 'osisoft-pi': PI_SETTINGS, oledb: OLEDB_SETTINGS })) {
      await db('south_connectors').insert({ id: type, name: type, type, enabled: true, settings: JSON.stringify(settings) });
      await db('history_queries').insert({
        id: type,
        name: type,
        start_time: '2026-01-01T00:00:00.000Z',
        end_time: '2026-01-02T00:00:00.000Z',
        south_type: type,
        north_type: 'console',
        south_settings: JSON.stringify(settings),
        north_settings: '{}',
        caching_trigger_schedule: 'sm1',
        caching_trigger_number_of_elements: 1000,
        caching_trigger_number_of_files: 1,
        caching_throttling_cache_max_size: 0,
        caching_throttling_max_number_of_elements: 10000,
        caching_error_retry_interval: 1000,
        caching_error_retry_count: 3,
        caching_archive_enabled: 0,
        caching_archive_retention_duration: 72
      });
    }
  });
  afterEach(() => harness.afterEach());

  it('should add the timeouts to the OPC and PI connectors and history queries only, and remove them', async () => {
    const before = { opc: OPC_SETTINGS, 'osisoft-pi': PI_SETTINGS, oledb: OLEDB_SETTINGS };
    const migrated = { opc: { ...OPC_SETTINGS, ...TIMEOUTS }, 'osisoft-pi': { ...PI_SETTINGS, ...TIMEOUTS }, oledb: OLEDB_SETTINGS };

    await up(db);
    assert.deepStrictEqual(await settingsOf(), { souths: migrated, historyQueries: migrated });

    await down(db);
    assert.deepStrictEqual(await settingsOf(), { souths: before, historyQueries: before });
  });
});
