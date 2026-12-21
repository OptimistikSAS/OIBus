import type { Knex } from 'knex';

const NORTH_METRICS_HISTORY_TABLE = 'north_metrics_history';
const CONTENTS_TO_TRANSFORM_COLUMN = 'contents_to_transform';

/**
 * Adds to the metrics history of the North connectors the contents written to disk waiting for their transformation (when
 * the queue of the North is full, or when OIBus stops), apart from the contents waiting to be sent. The periods recorded
 * before have none.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(NORTH_METRICS_HISTORY_TABLE, table => {
    table.integer(CONTENTS_TO_TRANSFORM_COLUMN).notNullable().defaultTo(0);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`ALTER TABLE ${NORTH_METRICS_HISTORY_TABLE} DROP COLUMN ${CONTENTS_TO_TRANSFORM_COLUMN}`);
}
