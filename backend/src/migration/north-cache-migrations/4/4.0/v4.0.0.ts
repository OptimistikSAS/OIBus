import type { Knex } from 'knex';

export const CACHE_ENTRIES_TABLE = 'cache_entries';

export async function up(knex: Knex): Promise<void> {
  await createCacheEntriesTable(knex);
}

/**
 * The cache entries of a north: one row per content file of its content folder, its state (cache, error or archive) being
 * a column. WITHOUT ROWID: the rows are stored in the order of their id, which is time-ordered, so that rows inserted and
 * removed together sit on the same pages. The indexes give:
 *  - the queue: state, then creation order
 *  - the entries to remove after their retention duration: state, then time of their last move
 *  - the entries to send with the oldest one: those in cache of its content type and data source, in creation order. Partial:
 *    the errored and archived entries, which can be millions, are not in it. Its state column makes SQLite choose it without
 *    statistics. About 60 bytes per entry in cache with data source ids of 16 characters, more with longer ones
 *
 * Keeps the table and the indexes that exist: the builds before this migration created the table themselves, with the same
 * schema, and the indexes they lacked are added.
 */
export async function createCacheEntriesTable(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE IF NOT EXISTS ${CACHE_ENTRIES_TABLE} (
      id TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      content_file TEXT NOT NULL,
      content_size INTEGER NOT NULL,
      content_hash TEXT,
      content_type TEXT NOT NULL,
      number_of_element INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      state_changed_at INTEGER NOT NULL,
      data_source_id TEXT,
      data_source_name TEXT,
      error_reason TEXT
    ) WITHOUT ROWID
  `);
  await knex.raw(`CREATE INDEX IF NOT EXISTS cache_entries_queue ON ${CACHE_ENTRIES_TABLE} (state, created_at)`);
  await knex.raw(`CREATE INDEX IF NOT EXISTS cache_entries_retention ON ${CACHE_ENTRIES_TABLE} (state, state_changed_at)`);
  await knex.raw(
    `CREATE INDEX IF NOT EXISTS cache_entries_batch ON ${CACHE_ENTRIES_TABLE} (state, content_type, data_source_id, created_at, id)
     WHERE state = 'cache'`
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(CACHE_ENTRIES_TABLE);
}
