import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { quoteAnsiIdentifier, quoteMSSQLIdentifier, splitSchemaTable } from './utils-sql';

describe('SQL utils', () => {
  it('should quote ANSI identifiers, doubling embedded quotes', () => {
    assert.strictEqual(quoteAnsiIdentifier('my "table"'), '"my ""table"""');
  });

  it('should quote SQL Server identifiers, doubling embedded closing brackets', () => {
    assert.strictEqual(quoteMSSQLIdentifier('my [table]'), '[my [table]]]');
  });

  it('should split a schema-qualified table id on its first dot', () => {
    assert.deepStrictEqual(splitSchemaTable('dbo.my.table'), { schema: 'dbo', table: 'my.table' });
    assert.deepStrictEqual(splitSchemaTable('table'), { schema: '', table: 'table' });
  });
});
