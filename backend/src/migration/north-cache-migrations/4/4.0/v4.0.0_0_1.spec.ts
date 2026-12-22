import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';
import knex from 'knex';

import { migrateNorthCache, specFilteredMigrationSource } from '../../../migration-service';
import { CACHE_ENTRIES_TABLE, createCacheEntriesTable } from './v4.0.0';
import { down, up } from './v4.0.0_0_1';

describe('North cache migration v4.0.0_0_1', () => {
  let folder: string;
  let database: Knex;

  const columns = async (): Promise<Array<string>> =>
    (await database.raw(`PRAGMA table_info(${CACHE_ENTRIES_TABLE})`)).map((column: { name: string }) => column.name);

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-north-cache-migration-'));
    database = knex({ client: 'better-sqlite3', connection: { filename: path.join(folder, 'metadata.db') }, useNullAsDefault: true });
    await createCacheEntriesTable(database);
    await database(CACHE_ENTRIES_TABLE).insert({
      id: 'entry',
      state: 'cache',
      content_file: 'entry.json',
      content_size: 2,
      content_type: 'time-values',
      number_of_element: 0,
      created_at: 1,
      state_changed_at: 1
    });
  });

  afterEach(async () => {
    await database.destroy();
    await fs.rm(folder, { recursive: true, force: true });
  });

  it('should add the stage and the source of the entries, the existing ones being outputs', async () => {
    await up(database);

    assert.deepStrictEqual((await columns()).slice(-2), ['stage', 'source']);
    assert.deepStrictEqual(await database(CACHE_ENTRIES_TABLE).first('id', 'stage', 'source'), {
      id: 'entry',
      stage: 'output',
      source: null
    });
  });

  it('should run on a cache of 4.0.0-beta-0, whose later migrations have run', async () => {
    await database.destroy();
    const databasePath = path.join(folder, 'beta.db');
    const migrationsFolder = path.resolve(__dirname, '../../..', 'north-cache-migrations');
    const allMigrations = specFilteredMigrationSource(migrationsFolder);
    // The migrations of 4.0.0-beta-0, without this one
    const beta = knex({
      client: 'better-sqlite3',
      connection: { filename: databasePath },
      useNullAsDefault: true,
      migrations: {
        tableName: 'migrations',
        migrationSource: {
          ...allMigrations,
          getMigrations: async extensions =>
            (await allMigrations.getMigrations(extensions)).filter(migration =>
              ['v4.0.0.ts', 'v4.0.0_0.ts', 'v4.0.0_1.ts'].includes(migration.file)
            )
        }
      }
    });
    await beta.migrate.latest();
    await beta.destroy();

    await migrateNorthCache(databasePath);

    database = knex({ client: 'better-sqlite3', connection: { filename: databasePath }, useNullAsDefault: true });
    // The source is then moved to its own table (v4.0.0_0_2)
    assert.deepStrictEqual((await columns()).slice(-1), ['stage']);
  });

  it('should remove them on down', async () => {
    await up(database);
    await down(database);

    assert.strictEqual((await columns()).includes('stage'), false);
    assert.strictEqual((await columns()).includes('source'), false);
    assert.strictEqual((await database(CACHE_ENTRIES_TABLE).count({ count: '*' }))[0].count, 1);
  });
});
