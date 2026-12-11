import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';

import { buildSchemaBefore, createMigrationFileCloneHarness } from '../../../../tests/utils/migration-test-utils';
import {
  addContentEndpointLimits,
  addCustomTransformerMaxInputSize,
  addMissingTransformerTimeouts,
  addNorthCacheQueueLimits,
  addTransformationLimits,
  addUserTheme,
  down,
  up
} from './v4.0.0_1';

const ENTITY_MIGRATIONS_ROOT = path.resolve(__dirname, '..', '..');
const ENGINE = {
  id: 'test-engine-id',
  name: 'Test Engine',
  port: 2223,
  auth_token_duration: '7d',
  log_console_level: 'silent',
  log_file_level: 'silent',
  log_file_max_file_size: 50,
  log_file_number_of_files: 5,
  log_database_level: 'silent',
  log_loki_level: 'silent',
  log_loki_interval: 60,
  log_oia_level: 'silent',
  log_oia_interval: 10,
  proxy_enabled: 0,
  proxy_port: 9000,
  oibus_version: '4.0.0-beta-0',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z'
};
const AUDIT = { created_by: 'admin', updated_by: 'admin', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };

async function columnNames(db: Knex, table: string): Promise<Array<string>> {
  return Object.keys(await db(table).columnInfo());
}

describe('Entity migration v4.0.0_1', () => {
  // File-based SQLite: the schema before this migration is built once, each test getting a copy of it
  const harness = createMigrationFileCloneHarness({ buildSchema: db => buildSchemaBefore(ENTITY_MIGRATIONS_ROOT, 'v4.0.0_1.ts', db) });
  let db: Knex;

  before(() => harness.before());
  after(() => harness.after());
  beforeEach(async () => {
    await harness.beforeEach();
    db = harness.getDb();

    await db('scan_modes').insert([
      { id: 'sm-item', name: 'Item scan mode', description: '', cron: '* * * * * *', ...AUDIT },
      { id: 'sm-group', name: 'Group scan mode', description: '', cron: '0 * * * * *', ...AUDIT }
    ]);
    await db('south_connectors').insert({
      id: 'south1',
      name: 'south',
      type: 'opcua',
      description: '',
      enabled: 1,
      settings: '{}',
      ...AUDIT
    });
    await db('south_item_groups').insert({
      id: 'group1',
      name: 'Group',
      south_id: 'south1',
      scan_mode_id: 'sm-group',
      max_read_interval: 3600,
      read_delay: 200,
      caching_strategy: 'onChange',
      ...AUDIT
    });
    const item = (id: string, syncWithGroup: number) => ({
      id,
      name: id,
      enabled: 1,
      connector_id: 'south1',
      scan_mode_id: 'sm-item',
      settings: '{}',
      sync_with_group: syncWithGroup,
      max_read_interval: 60,
      read_delay: 10,
      start_time_offset: -1000,
      end_time_offset: 0,
      recovery_strategy: 'newest',
      empty_interval_strategy: 'advance',
      caching_strategy: 'allValues',
      threshold_type: 'absolute',
      threshold: 2,
      ...AUDIT
    });
    await db('south_items').insert([item('synced', 1), item('not-synced', 0), item('no-group', 0)]);
    await db('group_items').insert([
      { group_id: 'group1', item_id: 'synced' },
      { group_id: 'group1', item_id: 'not-synced' }
    ]);
  });
  afterEach(() => harness.afterEach());

  const findItem = async (id: string) => db('south_items').where('id', id).first();

  it('keeps every item of a group in it, reading with its scan mode and settings, its own being emptied', async () => {
    await up(db);

    for (const id of ['synced', 'not-synced']) {
      const item = await findItem(id);
      assert.equal(item.scan_mode_id, 'sm-group');
      for (const column of [
        'max_read_interval',
        'read_delay',
        'start_time_offset',
        'end_time_offset',
        'recovery_strategy',
        'empty_interval_strategy',
        'caching_strategy',
        'threshold_type',
        'max_caching_interval'
      ]) {
        assert.equal(item[column], null, `${id}.${column}`);
      }
      // the same threshold as the group's: no longer overridden
      assert.equal(item.threshold, null);
      assert.equal('sync_with_group' in item, false);
    }
    assert.equal((await db('group_items').count({ count: '*' }).first())!.count, 2);
  });

  it('gives a group the caching settings most of its items have, its items overriding the threshold and range they differ in', async () => {
    await db('south_items').where('id', 'synced').update({ threshold: 5, range_low: 0, range_high: 100, max_caching_interval: 1000 });
    await db('south_items').insert({
      ...(await findItem('not-synced')),
      id: 'third',
      name: 'third',
      threshold_type: 'percentage',
      range_low: 0,
      max_caching_interval: 1000
    });
    await db('group_items').insert({ group_id: 'group1', item_id: 'third' });

    await up(db);

    const group = await db('south_item_groups').where('id', 'group1').first();
    assert.deepEqual(
      [group.caching_strategy, group.threshold_type, group.threshold, group.range_low, group.range_high, group.max_caching_interval],
      ['onChange', 'absolute', 2, 0, 100, 1000]
    );
    const overrides = async (id: string) => {
      const item = await findItem(id);
      return [item.threshold, item.range_low, item.range_high];
    };
    assert.deepEqual(await overrides('synced'), [5, null, null]);
    assert.deepEqual(await overrides('not-synced'), [null, null, null]);
    assert.deepEqual(await overrides('third'), [null, null, null]);
    const noGroup = await findItem('no-group');
    assert.deepEqual([noGroup.threshold_type, noGroup.threshold], ['absolute', 2]);
  });

  it('keeps the settings of an item without group', async () => {
    await up(db);

    const item = await findItem('no-group');
    assert.equal(item.scan_mode_id, 'sm-item');
    assert.equal(item.max_read_interval, 60);
    assert.equal(item.caching_strategy, 'allValues');
  });

  it('removes the flag from the mappings of the configuration workflows', async () => {
    const workflow = (id: string, mapping: Record<string, string>) => ({
      id,
      name: id,
      south_id: 'south1',
      discovery_scope: '{}',
      identity_key_fields: '[]',
      eligibility_filter: '[]',
      item_field_mapping: JSON.stringify(mapping),
      created_at: AUDIT.created_at,
      updated_at: AUDIT.updated_at
    });
    await db('configuration_workflows').insert([
      workflow('mapping-with-flag', { name: '{{name}}', groupId: 'group1', syncWithGroup: 'true' }),
      workflow('mapping-without-flag', { name: '{{name}}' })
    ]);

    await up(db);

    const mappings = await db('configuration_workflows').select('id', 'item_field_mapping').orderBy('id');
    assert.deepEqual(
      mappings.map(row => [row.id, JSON.parse(row.item_field_mapping)]),
      [
        ['mapping-with-flag', { name: '{{name}}', groupId: 'group1' }],
        ['mapping-without-flag', { name: '{{name}}' }]
      ]
    );
  });

  it('makes every item of a group sync with it again on down', async () => {
    await up(db);
    await down(db);

    assert.equal((await findItem('synced')).sync_with_group, 1);
    assert.equal((await findItem('not-synced')).sync_with_group, 1);
    assert.equal((await findItem('no-group')).sync_with_group, 0);
    assert.equal('threshold_type' in (await db('south_item_groups').where('id', 'group1').first()), false);
  });
  // The steps added to the 4.0 migration after 4.0.0-beta-0: the schema before this migration is the one of beta-0 for them
  describe('addUserTheme', () => {
    beforeEach(async () => {
      await db('users').insert([{ id: 'admin-id', login: 'admin', password: 'hash' }]);
    });

    it('should give the light theme to the existing users', async () => {
      await addUserTheme(db);

      assert.deepStrictEqual(await db('users').select('id', 'theme'), [{ id: 'admin-id', theme: 'light' }]);
    });

    it('should drop the column on down', async () => {
      await up(db);
      await down(db);

      assert.ok(!(await columnNames(db, 'users')).includes('theme'));
      assert.strictEqual((await db('users').select('id')).length, 1);
    });
  });

  describe('addMissingTransformerTimeouts', () => {
    beforeEach(async () => {
      await db('transformers').insert([
        {
          id: 'without-timeout',
          type: 'custom',
          input_type: 'any',
          output_type: 'any',
          name: 'a',
          custom_code: '',
          language: 'javascript'
        },
        {
          id: 'with-timeout',
          type: 'custom',
          input_type: 'any',
          output_type: 'any',
          name: 'b',
          custom_code: '',
          language: 'javascript',
          timeout: 5000
        }
      ]);
    });

    it('should give the default timeout to the custom transformers without one', async () => {
      await addMissingTransformerTimeouts(db);

      assert.deepStrictEqual(
        await db('transformers').whereIn('id', ['with-timeout', 'without-timeout']).select('id', 'timeout').orderBy('id'),
        [
          { id: 'with-timeout', timeout: 5000 },
          { id: 'without-timeout', timeout: 2000 }
        ]
      );
    });
  });

  describe('addContentEndpointLimits', () => {
    beforeEach(async () => {
      await db('engines').insert(ENGINE);
    });

    it('should give the content endpoints the limits they had: 1 GiB for a file, 20 MiB for a JSON body', async () => {
      await addContentEndpointLimits(db);

      assert.deepStrictEqual(
        await db('engines').where('id', 'test-engine-id').first('content_endpoint_max_file_size', 'content_endpoint_max_content_size'),
        { content_endpoint_max_file_size: 1024, content_endpoint_max_content_size: 20 }
      );
    });

    it('should drop the columns on down', async () => {
      await up(db);
      await down(db);

      const columns = await columnNames(db, 'engines');
      assert.ok(!columns.includes('content_endpoint_max_file_size'));
      assert.ok(!columns.includes('content_endpoint_max_content_size'));
    });
  });

  describe('addTransformationLimits', () => {
    beforeEach(async () => {
      await db('engines').insert(ENGINE);
    });

    it('should give the transformations the limits they had', async () => {
      await addTransformationLimits(db);

      assert.deepStrictEqual(
        await db('engines')
          .where('id', 'test-engine-id')
          .first(
            'transformation_large_file_size',
            'transformation_max_concurrent_large_files',
            'transformation_max_concurrent_custom_transformers',
            'transformation_custom_transformer_memory'
          ),
        {
          transformation_large_file_size: 16,
          transformation_max_concurrent_large_files: 2,
          transformation_max_concurrent_custom_transformers: 3,
          transformation_custom_transformer_memory: 256
        }
      );
    });

    it('should drop the columns on down', async () => {
      await up(db);
      await down(db);

      const columns = await columnNames(db, 'engines');
      assert.ok(!columns.some(column => column.startsWith('transformation_')));
    });
  });

  describe('addCustomTransformerMaxInputSize', () => {
    beforeEach(async () => {
      await db('transformers').insert([
        {
          id: 'custom',
          type: 'custom',
          input_type: 'any',
          output_type: 'any',
          name: 'a',
          custom_code: '',
          language: 'javascript',
          timeout: 2000
        },
        { id: 'standard', type: 'standard', input_type: 'any', output_type: 'any', function_name: 'any-to-any' }
      ]);
    });

    it('should give the custom transformers the largest content they accepted: 64 MiB', async () => {
      await addCustomTransformerMaxInputSize(db);

      assert.deepStrictEqual(await db('transformers').whereIn('id', ['custom', 'standard']).select('id', 'max_input_size').orderBy('id'), [
        { id: 'custom', max_input_size: 64 },
        { id: 'standard', max_input_size: null }
      ]);
    });

    it('should drop the column on down', async () => {
      await up(db);
      await down(db);

      assert.ok(!(await columnNames(db, 'transformers')).includes('max_input_size'));
    });
  });

  describe('addNorthCacheQueueLimits', () => {
    it('should give the queues of the norths the limits they had: 100 contents, 64 MiB', async () => {
      await addNorthCacheQueueLimits(db);

      const columns = await db('north_connectors').columnInfo();
      assert.strictEqual(columns.caching_throttling_max_queued_contents.defaultValue, "'100'");
      assert.strictEqual(columns.caching_throttling_max_queued_contents.nullable, false);
      assert.strictEqual(columns.caching_throttling_max_queued_content_size.defaultValue, "'64'");
      assert.strictEqual(columns.caching_throttling_max_queued_content_size.nullable, false);
    });

    it('should drop the columns on down', async () => {
      await up(db);
      await down(db);

      const columns = await columnNames(db, 'north_connectors');
      assert.ok(!columns.includes('caching_throttling_max_queued_contents'));
      assert.ok(!columns.includes('caching_throttling_max_queued_content_size'));
    });
  });
});
