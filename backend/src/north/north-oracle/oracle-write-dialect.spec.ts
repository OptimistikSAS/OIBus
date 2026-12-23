import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ORACLE_WRITE_DIALECT } from './oracle-write-dialect';

describe('Oracle write dialect', () => {
  it('should insert a row, in the table of another schema too', () => {
    assert.strictEqual(
      ORACLE_WRITE_DIALECT.insert('PLANT.MEASURES', ['ID', 'my value'], 2),
      'BEGIN INSERT INTO "PLANT"."MEASURES" ("ID", "my value") VALUES (:p1, :p2); END;'
    );
  });

  it('should update the row whose key exists, or insert it', () => {
    assert.strictEqual(
      ORACLE_WRITE_DIALECT.upsert('MEASURES', ['VALUE', 'ID', 'AT', 'UNIT'], ['ID', 'AT'], 2),
      'BEGIN UPDATE "MEASURES" SET "VALUE" = :p1, "UNIT" = :p4 WHERE "ID" = :p2 AND "AT" = :p3; ' +
        'IF SQL%ROWCOUNT = 0 THEN BEGIN INSERT INTO "MEASURES" ("VALUE", "ID", "AT", "UNIT") VALUES (:p1, :p2, :p3, :p4); ' +
        // The key added by another client meanwhile
        'EXCEPTION WHEN DUP_VAL_ON_INDEX THEN UPDATE "MEASURES" SET "VALUE" = :p1, "UNIT" = :p4 WHERE "ID" = :p2 AND "AT" = :p3; ' +
        'IF SQL%ROWCOUNT = 0 THEN RAISE; END IF; END; END IF; END;'
    );
  });

  it('should leave the row whose key exists when every column is a key', () => {
    assert.strictEqual(
      ORACLE_WRITE_DIALECT.upsert('MEASURES', ['ID'], ['ID'], 1),
      'BEGIN UPDATE "MEASURES" SET "ID" = "ID" WHERE "ID" = :p1; IF SQL%ROWCOUNT = 0 THEN BEGIN INSERT INTO "MEASURES" ("ID") VALUES (:p1); ' +
        'EXCEPTION WHEN DUP_VAL_ON_INDEX THEN UPDATE "MEASURES" SET "ID" = "ID" WHERE "ID" = :p1; IF SQL%ROWCOUNT = 0 THEN RAISE; END IF; END; END IF; END;'
    );
  });

  it('should send the values as texts', () => {
    assert.deepStrictEqual([null, 'a', true, false, 5, 1.2e-7].map(ORACLE_WRITE_DIALECT.toParameter!), [
      null,
      'a',
      '1',
      '0',
      '5',
      '0.00000012'
    ]);
  });
});
