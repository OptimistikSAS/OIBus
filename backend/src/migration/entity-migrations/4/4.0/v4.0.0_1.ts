import type { Knex } from 'knex';

const SOUTH_ITEMS_TABLE = 'south_items';
const GROUP_ITEMS_TABLE = 'group_items';
const SOUTH_ITEM_GROUPS_TABLE = 'south_item_groups';
const CONFIGURATION_WORKFLOWS_TABLE = 'configuration_workflows';

/** The settings of an item of a group which are the ones of the group, the item's own being emptied */
const GROUP_ITEM_COLUMNS = [
  'max_read_interval',
  'read_delay',
  'start_time_offset',
  'end_time_offset',
  'recovery_strategy',
  'empty_interval_strategy',
  'caching_strategy'
];

const GROUP_SCAN_MODE = `(SELECT g.scan_mode_id FROM ${GROUP_ITEMS_TABLE} gi JOIN ${SOUTH_ITEM_GROUPS_TABLE} g ON g.id = gi.group_id WHERE gi.item_id = ${SOUTH_ITEMS_TABLE}.id)`;

/**
 * The items of a group are read with its scan mode, history settings and caching strategy: the "sync with group" flag of
 * the items is removed. An item which did not sync with its group stays in it, and reads its data with the settings of the
 * group from now on (it already had its scan mode). The settings of their own the items of a group had are emptied, and
 * their scan mode is the one of their group, the scan mode they are scheduled with.
 *
 * The mappings of the configuration workflows no longer map the flag either.
 */
export async function up(knex: Knex): Promise<void> {
  const groupItemIds = knex(GROUP_ITEMS_TABLE).select('item_id');
  await knex(SOUTH_ITEMS_TABLE)
    .whereIn('id', groupItemIds)
    .update({
      ...Object.fromEntries(GROUP_ITEM_COLUMNS.map(column => [column, null])),
      scan_mode_id: knex.raw(GROUP_SCAN_MODE)
    });
  await knex.raw(`ALTER TABLE "${SOUTH_ITEMS_TABLE}" DROP COLUMN "sync_with_group"`);

  const workflows = await knex(CONFIGURATION_WORKFLOWS_TABLE)
    .select<Array<{ id: string; item_field_mapping: string }>>('id', 'item_field_mapping')
    .whereNotNull('item_field_mapping');
  for (const workflow of workflows) {
    const mapping = JSON.parse(workflow.item_field_mapping) as Record<string, unknown>;
    if (!('syncWithGroup' in mapping)) continue;
    delete mapping.syncWithGroup;
    await knex(CONFIGURATION_WORKFLOWS_TABLE)
      .where('id', workflow.id)
      .update({ item_field_mapping: JSON.stringify(mapping) });
  }
}

/** Every item of a group syncs with it again. Their own settings, emptied, are not restored */
export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(SOUTH_ITEMS_TABLE, table => {
    table.integer('sync_with_group').notNullable().defaultTo(0);
  });
  await knex(SOUTH_ITEMS_TABLE).whereIn('id', knex(GROUP_ITEMS_TABLE).select('item_id')).update({ sync_with_group: 1 });
}
