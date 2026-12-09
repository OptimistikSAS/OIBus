import type { Knex } from 'knex';

import { CACHE_ENTRIES_TABLE } from './v4.0.0';

/**
 * Runs before the import of the previous caches (v4.0.0_1): a north whose import is interrupted starts with every column,
 * and the next start goes on with the import. Adds to each cache entry:
 *  - its failed send attempts since it was cached (or moved back to the cache), and the time of the last one: the retries
 *    of a content that keeps failing are counted across restarts, and the cache explorer shows them. The error of the last
 *    attempt is its `error_reason`
 *  - the transformer that produced its content, shown in the cache explorer. Null for content cached before
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`ALTER TABLE ${CACHE_ENTRIES_TABLE} ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0`);
  await knex.raw(`ALTER TABLE ${CACHE_ENTRIES_TABLE} ADD COLUMN last_attempt_at INTEGER`);
  await knex.raw(`ALTER TABLE ${CACHE_ENTRIES_TABLE} ADD COLUMN transformer_id TEXT`);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`ALTER TABLE ${CACHE_ENTRIES_TABLE} DROP COLUMN transformer_id`);
  await knex.raw(`ALTER TABLE ${CACHE_ENTRIES_TABLE} DROP COLUMN last_attempt_at`);
  await knex.raw(`ALTER TABLE ${CACHE_ENTRIES_TABLE} DROP COLUMN attempts`);
}
