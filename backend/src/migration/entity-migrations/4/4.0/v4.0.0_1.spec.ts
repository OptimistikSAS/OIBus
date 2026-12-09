import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';

import { buildSchemaBefore, createMigrationFileCloneHarness } from '../../../../tests/utils/migration-test-utils';
import { down, up } from './v4.0.0_1';

const ENTITY_MIGRATIONS_ROOT = path.resolve(__dirname, '..', '..');
const AUDIT = { created_by: 'admin', updated_by: 'admin', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };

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

  describe('API tokens', () => {
    const token = (id: string, name: string) => ({
      id,
      name,
      user_id: 'user1',
      prefix: 'oibus_abcdef',
      secret_hash: `hash-${id}`,
      scopes: '["read"]',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z'
    });

    beforeEach(async () => {
      await db('users').insert({ id: 'user1', login: 'user1', password: 'hash', language: 'en', timezone: 'Europe/Paris' });
    });

    it('creates the api tokens, deleted with their user', async () => {
      await up(db);
      await db('api_tokens').insert(token('token1', 'script'));

      assert.deepEqual(await db('api_tokens').pluck('id'), ['token1']);
      await db('users').where('id', 'user1').delete();
      assert.deepEqual(await db('api_tokens').pluck('id'), []);
    });

    it('refuses two tokens of the same name for a user', async () => {
      await up(db);
      await db('api_tokens').insert(token('token1', 'script'));

      await assert.rejects(db('api_tokens').insert(token('token2', 'script')), /UNIQUE constraint failed/);
    });

    it('records the api token of the audit logs', async () => {
      await up(db);

      assert.ok('api_token_name' in (await db('audit_logs').columnInfo()));
    });

    it('drops the table and the column on down', async () => {
      await up(db);
      await down(db);

      assert.equal(await db.schema.hasTable('api_tokens'), false);
      assert.equal('api_token_name' in (await db('audit_logs').columnInfo()), false);
    });
  });
});
