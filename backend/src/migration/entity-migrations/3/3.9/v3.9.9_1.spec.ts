import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';

import { buildSchemaBefore, createMigrationSchemaHarness } from '../../../../tests/utils/migration-test-utils';
import { down, up } from './v3.9.9_1';

const ENTITY_MIGRATIONS_ROOT = path.resolve(__dirname, '..', '..');

describe('Entity migration v3.9.9_1', () => {
  const harness = createMigrationSchemaHarness({
    buildSchema: db => buildSchemaBefore(ENTITY_MIGRATIONS_ROOT, 'v3.9.9_1.ts', db)
  });
  let db: Knex;

  before(() => harness.before());
  after(() => harness.after());

  beforeEach(async () => {
    await harness.beforeEach();
    db = harness.getDb();
    await db('scan_modes').insert({
      id: 'scan-mode-1',
      name: 'Every second',
      description: '',
      cron: '* * * * * *',
      created_by: 'admin',
      updated_by: 'admin',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z'
    });
  });
  afterEach(() => harness.afterEach());

  async function insertSouthWithGroup(southId: string, type: string) {
    await db('south_connectors').insert({
      id: southId,
      name: southId,
      type,
      description: '',
      enabled: 1,
      settings: '{}',
      created_by: 'admin',
      updated_by: 'admin',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z'
    });
    await db('south_item_groups').insert({
      id: `${southId}-group`,
      name: 'every_second',
      south_id: southId,
      scan_mode_id: 'scan-mode-1',
      created_by: 'admin',
      updated_by: 'admin',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z'
    });
  }

  async function insertItem(id: string, southId: string, syncWithGroup: number, inGroup: boolean) {
    await db('south_items').insert({
      id,
      name: id,
      enabled: 1,
      connector_id: southId,
      scan_mode_id: 'scan-mode-1',
      settings: '{}',
      sync_with_group: syncWithGroup,
      created_by: 'admin',
      updated_by: 'admin',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z'
    });
    if (inGroup) {
      await db('group_items').insert({ group_id: `${southId}-group`, item_id: id });
    }
  }

  async function syncWithGroupOf(id: string): Promise<number> {
    return (await db('south_items').where('id', id).first()).sync_with_group;
  }

  describe('up', () => {
    it('synchronizes the items of a group of the connectors without history', async () => {
      await insertSouthWithGroup('south-ads', 'ads');
      await insertSouthWithGroup('south-modbus', 'modbus');
      await insertItem('ads-item', 'south-ads', 0, true);
      await insertItem('modbus-item', 'south-modbus', 0, true);

      await up(db);

      assert.strictEqual(await syncWithGroupOf('ads-item'), 1);
      assert.strictEqual(await syncWithGroupOf('modbus-item'), 1);
    });

    it('keeps the items without group of the connectors without history unsynchronized', async () => {
      await insertSouthWithGroup('south-ads', 'ads');
      await insertItem('ads-item', 'south-ads', 0, false);

      await up(db);

      assert.strictEqual(await syncWithGroupOf('ads-item'), 0);
    });

    it('keeps the unsynchronized items of a group of the connectors with history', async () => {
      await insertSouthWithGroup('south-opcua', 'opcua');
      await insertItem('opcua-item', 'south-opcua', 0, true);

      await up(db);

      assert.strictEqual(await syncWithGroupOf('opcua-item'), 0);
    });

    it('does nothing once the migrations of 4.0 have dropped the column', async () => {
      await db.raw('ALTER TABLE south_items DROP COLUMN sync_with_group');

      await assert.doesNotReject(up(db));
    });
  });

  describe('down', () => {
    it('is a no-op that resolves without throwing', async () => {
      await assert.doesNotReject(down(db));
    });
  });
});
