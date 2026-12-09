import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import type { Knex } from 'knex';
import knex from 'knex';

import { down, up } from './v3.5.0-history-query-metrics';

describe('Logs migration v3.5.0 (history-query-metrics)', () => {
  let db: Knex;

  before(() => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
  });

  after(async () => {
    await db.destroy();
  });

  it('up is a no-op and does not throw', async () => {
    await assert.doesNotReject(() => up(db));
  });

  it('down is a no-op and does not throw', async () => {
    await assert.doesNotReject(() => down());
  });

  it('down resolves to undefined and can be called multiple times', async () => {
    const result1 = await down();
    const result2 = await down();
    assert.strictEqual(result1, undefined);
    assert.strictEqual(result2, undefined);
  });
});
