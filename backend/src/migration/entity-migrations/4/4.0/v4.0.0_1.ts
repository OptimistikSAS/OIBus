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
  'caching_strategy',
  'threshold_type',
  'max_caching_interval'
];

/** The caching settings a group gains, taken from its items */
const GROUP_CACHING_COLUMNS = ['threshold_type', 'threshold', 'range_low', 'range_high', 'max_caching_interval'] as const;

/** The caching settings in which an item of a group overrides its group, when they differ */
const ITEM_OVERRIDE_COLUMNS = ['threshold', 'range_low', 'range_high'] as const;

const GROUP_SCAN_MODE = `(SELECT g.scan_mode_id FROM ${GROUP_ITEMS_TABLE} gi JOIN ${SOUTH_ITEM_GROUPS_TABLE} g ON g.id = gi.group_id WHERE gi.item_id = ${SOUTH_ITEMS_TABLE}.id)`;

/**
 * The items of a group are read with its scan mode, history settings and caching strategy: the "sync with group" flag of
 * the items is removed. An item which did not sync with its group stays in it, and reads its data with the settings of the
 * group from now on (it already had its scan mode). The settings of their own the items of a group had are emptied, and
 * their scan mode is the one of their group, the scan mode they are scheduled with.
 *
 * A group gains the caching settings of the threshold caching strategy and the max caching interval, which were the items'
 * own: it takes, for each one, the value most of its items have. The items of a group keep their threshold, range low and
 * range high where they differ from the group's, overriding them.
 *
 * The mappings of the configuration workflows no longer map the flag either.
 */
export async function up(knex: Knex): Promise<void> {
  await moveCachingSettingsToGroups(knex);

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

async function moveCachingSettingsToGroups(knex: Knex): Promise<void> {
  await knex.schema.alterTable(SOUTH_ITEM_GROUPS_TABLE, table => {
    table.string('threshold_type').nullable();
    table.float('threshold').nullable();
    table.float('range_low').nullable();
    table.float('range_high').nullable();
    table.integer('max_caching_interval').nullable();
  });

  const rows = await knex(GROUP_ITEMS_TABLE)
    .join(SOUTH_ITEMS_TABLE, `${SOUTH_ITEMS_TABLE}.id`, `${GROUP_ITEMS_TABLE}.item_id`)
    .select<Array<Record<string, string | number | null>>>(
      `${GROUP_ITEMS_TABLE}.group_id`,
      `${SOUTH_ITEMS_TABLE}.id`,
      ...GROUP_CACHING_COLUMNS.map(column => `${SOUTH_ITEMS_TABLE}.${column}`)
    )
    .orderBy(`${SOUTH_ITEMS_TABLE}.id`);
  const rowsByGroup = new Map<string, Array<Record<string, string | number | null>>>();
  for (const row of rows) {
    rowsByGroup.set(row.group_id as string, [...(rowsByGroup.get(row.group_id as string) ?? []), row]);
  }

  for (const [groupId, items] of rowsByGroup) {
    const groupSettings = Object.fromEntries(
      GROUP_CACHING_COLUMNS.map(column => [column, mostCommonValue(items.map(item => item[column]))])
    );
    await knex(SOUTH_ITEM_GROUPS_TABLE).where('id', groupId).update(groupSettings);
    for (const item of items) {
      const sameAsGroup = ITEM_OVERRIDE_COLUMNS.filter(column => item[column] !== null && item[column] === groupSettings[column]);
      if (sameAsGroup.length > 0) {
        await knex(SOUTH_ITEMS_TABLE)
          .where('id', item.id)
          .update(Object.fromEntries(sameAsGroup.map(column => [column, null])));
      }
    }
  }
}

/** The value most of the given ones are, the first of them on a tie; null when none is set */
function mostCommonValue(values: Array<string | number | null>): string | number | null {
  const counts = new Map<string | number, number>();
  for (const value of values) {
    if (value !== null) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  let result: string | number | null = null;
  for (const [value, count] of counts) {
    if (result === null || count > counts.get(result)!) result = value;
  }
  return result;
}

/**
 * Every item of a group syncs with it again. Their own settings, emptied, are not restored. The groups lose their caching
 * settings but the caching strategy
 */
export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(SOUTH_ITEM_GROUPS_TABLE, table => {
    table.dropColumns(...GROUP_CACHING_COLUMNS);
  });
  await knex.schema.alterTable(SOUTH_ITEMS_TABLE, table => {
    table.integer('sync_with_group').notNullable().defaultTo(0);
  });
  await knex(SOUTH_ITEMS_TABLE).whereIn('id', knex(GROUP_ITEMS_TABLE).select('item_id')).update({ sync_with_group: 1 });
}
