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
        'caching_strategy'
      ]) {
        assert.equal(item[column], null, `${id}.${column}`);
      }
      // the caching params stay the item's own
      assert.equal(item.threshold_type, 'absolute');
      assert.equal(item.threshold, 2);
      assert.equal('sync_with_group' in item, false);
    }
    assert.equal((await db('group_items').count({ count: '*' }).first())!.count, 2);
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
  });
});
