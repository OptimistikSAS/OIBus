import type { Knex } from 'knex';

import { CACHE_ENTRIES_TABLE } from './v4.0.0';

/**
 * Runs before the import of the previous caches (v4.0.0_1), like v4.0.0_0: a north whose import is interrupted starts with
 * every column, and sends what was imported. On a cache of 4.0.0-beta-0, where the import has run, it runs at the next start.
 * Adds to each cache entry:
 *  - its stage: `output` for a content produced by a transformer, to send, or `input` for a content kept because its
 *    transformation failed, to transform again. The entries cached before are outputs
 *  - the source of an input, as JSON (the south, its query and its items): what its transformation receives. Null for an
 *    output
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`ALTER TABLE ${CACHE_ENTRIES_TABLE} ADD COLUMN stage TEXT NOT NULL DEFAULT 'output'`);
  await knex.raw(`ALTER TABLE ${CACHE_ENTRIES_TABLE} ADD COLUMN source TEXT`);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`ALTER TABLE ${CACHE_ENTRIES_TABLE} DROP COLUMN source`);
  await knex.raw(`ALTER TABLE ${CACHE_ENTRIES_TABLE} DROP COLUMN stage`);
}
