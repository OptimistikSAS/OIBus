import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { POSTGRESQL_WRITE_DIALECT } from './postgresql-write-dialect';

describe('PostgreSQL write dialect', () => {
  it('should insert rows, the names being quoted', () => {
    assert.strictEqual(
      POSTGRESQL_WRITE_DIALECT.insert('plant.My "table"', ['id', 'Value'], 2),
      'INSERT INTO "plant"."My ""table""" ("id", "Value") VALUES ($1, $2), ($3, $4)'
    );
  });

  it('should update the columns which are not the key of the rows already there', () => {
    assert.strictEqual(
      POSTGRESQL_WRITE_DIALECT.upsert('measures', ['id', 'time', 'value', 'unit'], ['id', 'time'], 1),
      'INSERT INTO "measures" ("id", "time", "value", "unit") VALUES ($1, $2, $3, $4) ' +
        'ON CONFLICT ("id", "time") DO UPDATE SET "value" = EXCLUDED."value", "unit" = EXCLUDED."unit"'
    );
  });

  it('should leave the rows already there when every column is a key', () => {
    assert.strictEqual(
      POSTGRESQL_WRITE_DIALECT.upsert('tags', ['id'], ['id'], 1),
      'INSERT INTO "tags" ("id") VALUES ($1) ON CONFLICT ("id") DO NOTHING'
    );
  });

  it('should remove the NUL characters of the texts only', () => {
    assert.deepStrictEqual(['a\0b\0', 1, true, null].map(POSTGRESQL_WRITE_DIALECT.toParameter!), ['ab', 1, true, null]);
  });
});
