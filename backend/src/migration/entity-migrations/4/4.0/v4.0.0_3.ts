import type { Knex } from 'knex';

import {
  SOUTH_TYPES_WITH_NEW_TIMEOUTS,
  withConnectionAndReadTimeouts
} from '../../../../service/config-transfer/config-upgrades/4.0/v4.0.0';

const TARGETS = [
  { table: 'south_connectors', typeColumn: 'type', settingsColumn: 'settings' },
  { table: 'history_queries', typeColumn: 'south_type', settingsColumn: 'south_settings' }
];

/** See `withConnectionAndReadTimeouts`, for the OPC Classic and PI connectors and history queries */
export async function up(knex: Knex): Promise<void> {
  await updateSettings(knex, withConnectionAndReadTimeouts);
}

export async function down(knex: Knex): Promise<void> {
  await updateSettings(knex, ({ connectionTimeout: _connectionTimeout, readTimeout: _readTimeout, ...settings }) => settings);
}

async function updateSettings(knex: Knex, convert: (settings: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
  for (const { table, typeColumn, settingsColumn } of TARGETS) {
    const rows = await knex(table)
      .select<Array<{ id: string; settings: string }>>('id', `${settingsColumn} as settings`)
      .whereIn(typeColumn, SOUTH_TYPES_WITH_NEW_TIMEOUTS);
    for (const { id, settings } of rows) {
      await knex(table)
        .where('id', id)
        .update({ [settingsColumn]: JSON.stringify(convert(JSON.parse(settings))) });
    }
  }
}
