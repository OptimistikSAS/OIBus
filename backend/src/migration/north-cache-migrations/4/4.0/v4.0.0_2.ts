import fs from 'node:fs/promises';
import path from 'node:path';

import type { Knex } from 'knex';

import { CACHE_ENTRIES_TABLE } from './v4.0.0';

const CONTENT_HASH_COLUMN = 'content_hash';
const CONTENT_FOLDER = 'content';

/**
 * Drops the hash of the content of each entry, kept by 4.0.0-beta-0 only: the cache now checks the size of a content before
 * sending it. The caches created since never had it.
 *
 * The entries 4.0.0-beta-0 imported from the previous versions have no hash, and the size their metadata recorded, which may
 * not be the size of their file: it is set to the size of the file, so that the check does not move them to the error state.
 * An entry whose file is gone keeps its size: the cache removes it when it is about to be sent.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn(CACHE_ENTRIES_TABLE, CONTENT_HASH_COLUMN))) {
    return;
  }
  const databasePath = (knex.client.config.connection as { filename: string }).filename;
  const contentFolder = path.join(path.dirname(path.resolve(databasePath)), CONTENT_FOLDER);
  const imported: Array<{ id: string; content_size: number }> = await knex(CACHE_ENTRIES_TABLE)
    .select('id', 'content_size')
    .whereNull(CONTENT_HASH_COLUMN);
  for (const entry of imported) {
    const size = await fs
      .stat(path.join(contentFolder, entry.id))
      .then(stat => stat.size)
      .catch(() => null);
    if (size !== null && size !== entry.content_size) {
      await knex(CACHE_ENTRIES_TABLE).where('id', entry.id).update({ content_size: size });
    }
  }
  await knex.raw(`ALTER TABLE ${CACHE_ENTRIES_TABLE} DROP COLUMN ${CONTENT_HASH_COLUMN}`);
}

export async function down(_knex: Knex): Promise<void> {
  // The hashes dropped cannot be restored
}
