import type { Knex } from 'knex';

const REGISTRATIONS_TABLE = 'registrations';

/**
 * OIBus gets its access tokens from OIAnalytics with a signing key instead of a refresh token. No released OIAnalytics issued
 * refresh tokens, so there is none to convert: a registration keeps its long-lived token, and OIBus creates its signing key
 * when it exchanges this token (a token without expiration date).
 */
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable(REGISTRATIONS_TABLE, table => {
    table.text('signing_public_key').nullable();
    table.text('signing_private_key').nullable();
  });
  await knex(REGISTRATIONS_TABLE).update({ token_expiration_date: null });
  await dropColumns(knex, ['refresh_token', 'refresh_token_expiration_date']);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable(REGISTRATIONS_TABLE, table => {
    table.text('refresh_token').nullable();
    table.string('refresh_token_expiration_date').nullable();
  });
  await dropColumns(knex, ['signing_public_key', 'signing_private_key']);
}

/** Without knex, which creates the table again to drop a column, deleting the rows which reference it */
async function dropColumns(knex: Knex, columns: Array<string>): Promise<void> {
  for (const column of columns) {
    await knex.raw(`ALTER TABLE ${REGISTRATIONS_TABLE} DROP COLUMN ${column}`);
  }
}
