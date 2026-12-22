import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';
import knex from 'knex';

import { migrateNorthCache, specFilteredMigrationSource } from '../../../migration-service';
import { CACHE_ENTRIES_TABLE, createCacheEntriesTable } from './v4.0.0';
import { up as addStageAndSource } from './v4.0.0_0_1';
import { CACHE_INPUT_SOURCES_TABLE, down, up } from './v4.0.0_0_2';

describe('North cache migration v4.0.0_0_2', () => {
  let folder: string;
  let database: Knex;

  const row = {
    state: 'cache',
    content_file: 'entry.json',
    content_size: 2,
    content_type: 'record-list',
    number_of_element: 0,
    created_at: 1,
    state_changed_at: 1
  };

  const open = (databasePath: string): Knex =>
    knex({ client: 'better-sqlite3', connection: { filename: databasePath }, useNullAsDefault: true });

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-north-cache-migration-'));
    database = open(path.join(folder, 'metadata.db'));
    await createCacheEntriesTable(database);
    await addStageAndSource(database);
    await database(CACHE_ENTRIES_TABLE).insert([
      { ...row, id: 'input', stage: 'input', source: '{"source":"south"}' },
      { ...row, id: 'output', stage: 'output', source: null }
    ]);
  });

  afterEach(async () => {
    await database.destroy();
    await fs.rm(folder, { recursive: true, force: true });
  });

  it('should move the source of the inputs to its own table', async () => {
    await up(database);

    assert.strictEqual(await database.schema.hasColumn(CACHE_ENTRIES_TABLE, 'source'), false);
    assert.deepStrictEqual(await database(CACHE_INPUT_SOURCES_TABLE).select(), [{ id: 'input', source: '{"source":"south"}' }]);
    assert.deepStrictEqual(await database(CACHE_ENTRIES_TABLE).select('id', 'stage').orderBy('id'), [
      { id: 'input', stage: 'input' },
      { id: 'output', stage: 'output' }
    ]);
  });

  it('should put them back on down', async () => {
    await up(database);
    await down(database);

    assert.strictEqual(await database.schema.hasTable(CACHE_INPUT_SOURCES_TABLE), false);
    assert.deepStrictEqual(await database(CACHE_ENTRIES_TABLE).select('id', 'source').orderBy('id'), [
      { id: 'input', source: '{"source":"south"}' },
      { id: 'output', source: null }
    ]);
  });

  it('should run on a cache whose later migrations have run', async () => {
    const databasePath = path.join(folder, 'previous.db');
    const allMigrations = specFilteredMigrationSource(path.resolve(__dirname, '../../..', 'north-cache-migrations'));
    const previous = knex({
      client: 'better-sqlite3',
      connection: { filename: databasePath },
      useNullAsDefault: true,
      migrations: {
        tableName: 'migrations',
        migrationSource: {
          ...allMigrations,
          getMigrations: async extensions =>
            (await allMigrations.getMigrations(extensions)).filter(migration => migration.file !== 'v4.0.0_0_2.ts')
        }
      }
    });
    await previous.migrate.latest();
    await previous(CACHE_ENTRIES_TABLE).insert({ ...row, id: 'input', stage: 'input', source: '{}' });
    await previous.destroy();

    await migrateNorthCache(databasePath);

    await database.destroy();
    database = open(databasePath);
    assert.deepStrictEqual(await database(CACHE_INPUT_SOURCES_TABLE).select(), [{ id: 'input', source: '{}' }]);
  });
});
