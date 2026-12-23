import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SQLITE_WRITE_DIALECT } from './sqlite-write-dialect';

describe('SQLite write dialect', () => {
  it('should insert rows', () => {
    assert.strictEqual(
      SQLITE_WRITE_DIALECT.insert('my "table"', ['id', 'value'], 2),
      'INSERT INTO "my ""table""" ("id", "value") VALUES (?, ?), (?, ?)'
    );
  });

  it('should update the rows whose key exists', () => {
    assert.strictEqual(
      SQLITE_WRITE_DIALECT.upsert('measures', ['id', 'at', 'value'], ['id', 'at'], 1),
      'INSERT INTO "measures" ("id", "at", "value") VALUES (?, ?, ?) ON CONFLICT ("id", "at") DO UPDATE SET "value" = excluded."value"'
    );
  });

  it('should leave the rows whose key exists when every column is a key', () => {
    assert.strictEqual(
      SQLITE_WRITE_DIALECT.upsert('measures', ['id'], ['id'], 1),
      'INSERT INTO "measures" ("id") VALUES (?) ON CONFLICT ("id") DO NOTHING'
    );
  });

  it('should send the booleans as numbers', () => {
    assert.deepStrictEqual([null, 'a', true, false, 1.5].map(SQLITE_WRITE_DIALECT.toParameter!), [null, 'a', 1, 0, 1.5]);
  });
});
