import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';

import { buildSchemaBefore, createMigrationSchemaHarness } from '../../../../tests/utils/migration-test-utils';
import { down, up } from './v4.0.0_4';

const ENTITY_MIGRATIONS_ROOT = path.resolve(__dirname, '..', '..');

describe('Entity migration v4.0.0_4', () => {
  const harness = createMigrationSchemaHarness({ buildSchema: db => buildSchemaBefore(ENTITY_MIGRATIONS_ROOT, 'v4.0.0_4.ts', db) });
  let db: Knex;

  before(() => harness.before());
  after(() => harness.after());
  beforeEach(async () => {
    await harness.beforeEach();
    db = harness.getDb();
    await db('registrations').delete();
    await db('registrations').insert({
      id: 'registration',
      host: 'http://localhost:4200',
      status: 'REGISTERED',
      token: 'token',
      token_expiration_date: '2026-12-01T00:00:00.000Z',
      private_key: 'private key'
    });
    await db('registration_command_permissions').insert({ registration_id: 'registration', command_type: 'restart-engine', allowed: 1 });
  });
  afterEach(() => harness.afterEach());

  it('should replace the refresh token columns by the signing key ones, and put them back', async () => {
    await up(db);

    const registration = await db('registrations').first();
    assert.strictEqual(registration.token, 'token');
    assert.strictEqual(registration.private_key, 'private key');
    // the token is exchanged at the next start
    assert.strictEqual(registration.token_expiration_date, null);
    assert.strictEqual(registration.signing_public_key, null);
    assert.strictEqual(registration.signing_private_key, null);
    assert.ok(!('refresh_token' in registration));
    assert.ok(!('refresh_token_expiration_date' in registration));
    assert.strictEqual((await db('registration_command_permissions')).length, 1);

    await down(db);

    const restored = await db('registrations').first();
    assert.strictEqual(restored.token, 'token');
    assert.strictEqual(restored.refresh_token, null);
    assert.strictEqual(restored.refresh_token_expiration_date, null);
    assert.ok(!('signing_public_key' in restored));
    assert.ok(!('signing_private_key' in restored));
    assert.strictEqual((await db('registration_command_permissions')).length, 1);
  });
});
