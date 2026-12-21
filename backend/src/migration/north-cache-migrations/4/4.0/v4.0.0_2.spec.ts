import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import Database from 'better-sqlite3';
import type { Knex } from 'knex';
import knex from 'knex';

import { CACHE_ENTRIES_TABLE, createCacheEntriesTable } from './v4.0.0';
import { up as addStage } from './v4.0.0_0_1';
import { down, up } from './v4.0.0_2';

describe('North cache migration v4.0.0_2', () => {
  let folder: string;
  let database: Knex;

  const columns = async (): Promise<Array<string>> =>
    (await database.raw(`PRAGMA table_info(${CACHE_ENTRIES_TABLE})`)).map((column: { name: string }) => column.name);
  const indexes = async (): Promise<Array<string>> =>
    (await database.raw(`PRAGMA index_list(${CACHE_ENTRIES_TABLE})`)).map((index: { name: string }) => index.name).sort();

  /** How SQLite runs a query: the index it reads (knex returns no row for EXPLAIN) */
  const plan = (query: string): string => {
    const connection = new Database(path.join(folder, 'metadata.db'), { readonly: true });
    try {
      return (connection.prepare(`EXPLAIN QUERY PLAN ${query}`).all() as Array<{ detail: string }>).map(step => step.detail).join('\n');
    } finally {
      connection.close();
    }
  };

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-north-cache-migration-'));
    database = knex({ client: 'better-sqlite3', connection: { filename: path.join(folder, 'metadata.db') }, useNullAsDefault: true });
    await createCacheEntriesTable(database);
    await addStage(database);
  });

  afterEach(async () => {
    await database.destroy();
    await fs.rm(folder, { recursive: true, force: true });
  });

  it('should drop the content hash of a 4.0.0-beta-0 cache, keeping its entries', async () => {
    await database.raw(`ALTER TABLE ${CACHE_ENTRIES_TABLE} ADD COLUMN content_hash TEXT`);
    await database(CACHE_ENTRIES_TABLE).insert({
      id: 'entry',
      state: 'cache',
      content_file: 'entry.json',
      content_size: 2,
      content_hash: 'sha256:abc',
      content_type: 'record-list',
      number_of_element: 0,
      created_at: 1,
      state_changed_at: 1
    });

    await up(database);

    assert.strictEqual((await columns()).includes('content_hash'), false);
    assert.deepStrictEqual(await database(CACHE_ENTRIES_TABLE).first('id', 'content_size'), { id: 'entry', content_size: 2 });
  });

  it('should set the size of the entries imported from the previous versions to the size of their file', async () => {
    await database.raw(`ALTER TABLE ${CACHE_ENTRIES_TABLE} ADD COLUMN content_hash TEXT`);
    await fs.mkdir(path.join(folder, 'content'));
    await fs.writeFile(path.join(folder, 'content', 'imported'), '[1,2,3]');
    await fs.writeFile(path.join(folder, 'content', 'hashed'), '[1,2,3]');
    const row = { content_file: 'file.json', content_type: 'record-list', number_of_element: 0, created_at: 1, state_changed_at: 1 };
    await database(CACHE_ENTRIES_TABLE).insert([
      { ...row, id: 'imported', state: 'cache', content_size: 100, content_hash: null },
      { ...row, id: 'gone', state: 'error', content_size: 100, content_hash: null },
      // Cached by 4.0.0-beta-0: its size is the one written, a different size is a damaged content
      { ...row, id: 'hashed', state: 'cache', content_size: 100, content_hash: 'sha256:abc' }
    ]);

    await up(database);

    assert.deepStrictEqual(await database(CACHE_ENTRIES_TABLE).select('id', 'content_size').orderBy('id'), [
      { id: 'gone', content_size: 100 },
      { id: 'hashed', content_size: 100 },
      { id: 'imported', content_size: 7 }
    ]);
  });

  it('should index the stage, to find the oldest output to send and the oldest input to transform', async () => {
    await up(database);

    assert.ok((await indexes()).includes('cache_entries_stage'));
    for (const stage of ['output', 'input']) {
      assert.match(
        plan(`SELECT * FROM ${CACHE_ENTRIES_TABLE} WHERE state = 'cache' AND stage = '${stage}' ORDER BY created_at, id LIMIT 1`),
        /cache_entries_stage \(state=\? AND stage=\?\)/
      );
    }
  });

  it('should remove the index on down', async () => {
    const before = await indexes();
    await up(database);
    await down(database);
    assert.deepStrictEqual(await indexes(), before);
  });

  it('should keep a cache created without it', async () => {
    const before = await columns();

    await up(database);

    assert.deepStrictEqual(await columns(), before);
  });
});
