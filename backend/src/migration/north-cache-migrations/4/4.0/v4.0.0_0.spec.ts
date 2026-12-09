import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';
import knex from 'knex';

import { CACHE_ENTRIES_TABLE, createCacheEntriesTable } from './v4.0.0';
import { down, up } from './v4.0.0_0';

describe('North cache migration v4.0.0_0', () => {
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
      content_type: 'record-list',
      number_of_element: 0,
      created_at: 1,
      state_changed_at: 1
    });
  });

  afterEach(async () => {
    await database.destroy();
    await fs.rm(folder, { recursive: true, force: true });
  });

  it('should add the attempts and the transformer of the entries, keeping the existing ones', async () => {
    await up(database);

    assert.deepStrictEqual((await columns()).slice(-3), ['attempts', 'last_attempt_at', 'transformer_id']);
    assert.deepStrictEqual(await database(CACHE_ENTRIES_TABLE).first('id', 'attempts', 'last_attempt_at', 'transformer_id'), {
      id: 'entry',
      attempts: 0,
      last_attempt_at: null,
      transformer_id: null
    });
  });

  it('should remove them on down', async () => {
    await up(database);
    await down(database);

    assert.strictEqual((await columns()).includes('attempts'), false);
    assert.strictEqual((await columns()).includes('transformer_id'), false);
    assert.strictEqual((await database(CACHE_ENTRIES_TABLE).count({ count: '*' }))[0].count, 1);
  });
});
