import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { quoteAnsiIdentifier, quoteMSSQLIdentifier, quoteMySQLIdentifier, splitSchemaTable, toDecimalText } from './utils-sql';

describe('SQL utils', () => {
  it('should quote ANSI identifiers, doubling embedded quotes', () => {
    assert.strictEqual(quoteAnsiIdentifier('my "table"'), '"my ""table"""');
  });

  it('should quote SQL Server identifiers, doubling embedded closing brackets', () => {
    assert.strictEqual(quoteMSSQLIdentifier('my [table]'), '[my [table]]]');
  });

  it('should quote MySQL identifiers, doubling embedded backticks', () => {
    assert.strictEqual(quoteMySQLIdentifier('my `table`'), '`my ``table```');
  });

  it('should split a schema-qualified table id on its first dot', () => {
    assert.deepStrictEqual(splitSchemaTable('dbo.my.table'), { schema: 'dbo', table: 'my.table' });
    assert.deepStrictEqual(splitSchemaTable('table'), { schema: '', table: 'table' });
  });

  it('should write the numbers without exponent', () => {
    const numbers: Array<[number, string]> = [
      [0, '0'],
      [-12.5, '-12.5'],
      // 1e999 in a JSON file: refused by SQL Server
      [Infinity, 'Infinity'],
      [1.2e-7, '0.00000012'],
      [-1e-7, '-0.0000001'],
      [1e21, '1000000000000000000000'],
      [-1.25e22, '-12500000000000000000000']
    ];
    for (const [value, text] of numbers) {
      assert.strictEqual(toDecimalText(value), text);
      assert.strictEqual(Number(text), value);
    }
  });
});
