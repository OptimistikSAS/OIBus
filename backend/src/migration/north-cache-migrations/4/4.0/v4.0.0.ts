import type { Knex } from 'knex';

export const CACHE_ENTRIES_TABLE = 'cache_entries';

export async function up(knex: Knex): Promise<void> {
  await createCacheEntriesTable(knex);
}

/**
 * The cache entries of a north: one row per content file of its content folder, its state (cache, error or archive) being
 * a column. WITHOUT ROWID: the rows are stored in the order of their id, which is time-ordered, so that rows inserted and
 * removed together sit on the same pages. The indexes give the queue (state, then creation order), and the entries to
 * remove after their retention duration (state, then time of their last move).
 *
 * Also used by the data folder migration v4.0.0_1, which imports the content cached by a previous version. Does nothing
 * when the table exists: the builds before this migration created it themselves, with the same schema.
 */
export async function createCacheEntriesTable(knex: Knex): Promise<void> {
  if (await knex.schema.hasTable(CACHE_ENTRIES_TABLE)) return;
  await knex.raw(`
    CREATE TABLE ${CACHE_ENTRIES_TABLE} (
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
  await knex.raw(`CREATE INDEX cache_entries_queue ON ${CACHE_ENTRIES_TABLE} (state, created_at)`);
  await knex.raw(`CREATE INDEX cache_entries_retention ON ${CACHE_ENTRIES_TABLE} (state, state_changed_at)`);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(CACHE_ENTRIES_TABLE);
}
