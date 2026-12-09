import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';
import knex from 'knex';

import { CACHE_ENTRIES_TABLE, createCacheEntriesTable, down, up } from './v4.0.0';

describe('North cache migration v4.0.0', () => {
  let folder: string;
  let database: Knex;

  const tableSql = async (): Promise<string | undefined> =>
    (await database('sqlite_master').where({ type: 'table', name: CACHE_ENTRIES_TABLE }).first('sql'))?.sql;
  const indexes = async (): Promise<Array<string>> =>
    (await database('sqlite_master').where({ type: 'index', tbl_name: CACHE_ENTRIES_TABLE }).whereNotNull('sql').select('name'))
      .map(row => row.name)
      .sort();

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-north-cache-migration-'));
    database = knex({ client: 'better-sqlite3', connection: { filename: path.join(folder, 'metadata.db') }, useNullAsDefault: true });
  });

  afterEach(async () => {
    await database.destroy();
    await fs.rm(folder, { recursive: true, force: true });
  });

  it('should create the table of the cache entries and its indexes', async () => {
    await up(database);

    assert.match((await tableSql())!, /WITHOUT ROWID/);
    assert.deepStrictEqual(await indexes(), ['cache_entries_batch', 'cache_entries_queue', 'cache_entries_retention']);
    const columns = await database.raw(`PRAGMA table_info(${CACHE_ENTRIES_TABLE})`);
    assert.deepStrictEqual(
      columns.map((column: { name: string }) => column.name),
      [
        'id',
        'state',
        'content_file',
        'content_size',
        'content_hash',
        'content_type',
        'number_of_element',
        'created_at',
        'state_changed_at',
        'data_source_id',
        'data_source_name',
        'error_reason'
      ]
    );
  });

  it('should keep the table created before the migration existed, and its rows, adding the missing index', async () => {
    await createCacheEntriesTable(database);
    await database.raw('DROP INDEX cache_entries_batch');
    await database(CACHE_ENTRIES_TABLE).insert({
      id: 'a',
      state: 'cache',
      content_file: 'a.json',
      content_size: 1,
      content_type: 'record-list',
      number_of_element: 1,
      created_at: 1,
      state_changed_at: 1
    });

    await up(database);

    assert.strictEqual((await database(CACHE_ENTRIES_TABLE).count({ count: '*' }))[0].count, 1);
    assert.deepStrictEqual(await indexes(), ['cache_entries_batch', 'cache_entries_queue', 'cache_entries_retention']);
  });

  it('should drop the table on down', async () => {
    await up(database);
    await down(database);
    assert.strictEqual(await tableSql(), undefined);
  });
});
