import type { Knex } from 'knex';

import { CACHE_ENTRIES_TABLE } from './v4.0.0';

export const CACHE_INPUT_SOURCES_TABLE = 'cache_input_sources';

/**
 * Moves the source of the inputs (see v4.0.0_0_1) to its own table, by entry id. It holds every item of the south, up to
 * several MB, and the entries are stored in the rows of their primary key (WITHOUT ROWID): SQLite read the sources to look for
 * any entry, so that a few inputs slowed down the whole cache.
 *
 * Runs before the import of the previous caches (v4.0.0_1), like v4.0.0_0_1: a north whose import is interrupted opens its
 * cache with this table. The sources kept by a build between v4.0.0_0_1 and this migration are moved.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`CREATE TABLE ${CACHE_INPUT_SOURCES_TABLE} (id TEXT PRIMARY KEY, source TEXT NOT NULL)`);
  await knex.raw(
    `INSERT INTO ${CACHE_INPUT_SOURCES_TABLE} (id, source) SELECT id, source FROM ${CACHE_ENTRIES_TABLE} WHERE source IS NOT NULL`
  );
  await knex.raw(`ALTER TABLE ${CACHE_ENTRIES_TABLE} DROP COLUMN source`);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`ALTER TABLE ${CACHE_ENTRIES_TABLE} ADD COLUMN source TEXT`);
  await knex.raw(
    `UPDATE ${CACHE_ENTRIES_TABLE} SET source = (SELECT source FROM ${CACHE_INPUT_SOURCES_TABLE} s WHERE s.id = ${CACHE_ENTRIES_TABLE}.id)`
  );
  await knex.raw(`DROP TABLE ${CACHE_INPUT_SOURCES_TABLE}`);
}
