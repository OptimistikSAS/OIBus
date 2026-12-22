import type { Knex } from 'knex';

const SOUTH_CONNECTORS_TABLE = 'south_connectors';
const SOUTH_ITEMS_TABLE = 'south_items';
const GROUP_ITEMS_TABLE = 'group_items';

/** The south connector types without history, as of v3.9.9 (their manifest has `modes.history: false`). */
const SOUTH_TYPES_WITHOUT_HISTORY = ['ads', 'folder-scanner', 'ftp', 'modbus', 'mqtt', 'sftp'];

/**
 * An item can be unsynchronized from its group only to read with its own history settings: the connectors without
 * history offer no way to do it. Yet moving items to a group from the south edit page, or loading items from a CSV
 * file or an OIAnalytics command without syncWithGroup, put their items in a group without synchronizing them with it,
 * so that they were read one by one instead of with their group. Synchronize them.
 *
 * A 4.0 beta installed before this migration existed runs it after the ones of 4.0, which drop the column.
 */
export async function up(knex: Knex): Promise<void> {
  if (!(await knex.schema.hasColumn(SOUTH_ITEMS_TABLE, 'sync_with_group'))) return;

  await knex(SOUTH_ITEMS_TABLE)
    .update({ sync_with_group: 1 })
    .where('sync_with_group', 0)
    .whereIn('id', knex(GROUP_ITEMS_TABLE).select('item_id'))
    .whereIn('connector_id', knex(SOUTH_CONNECTORS_TABLE).select('id').whereIn('type', SOUTH_TYPES_WITHOUT_HISTORY));
}

export async function down(_knex: Knex): Promise<void> {
  return;
}
