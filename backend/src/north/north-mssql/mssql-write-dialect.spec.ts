import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MSSQL_WRITE_DIALECT, toDecimalText } from './mssql-write-dialect';

describe('SQL Server write dialect', () => {
  it('should insert rows, the names being quoted', () => {
    assert.strictEqual(
      MSSQL_WRITE_DIALECT.insert('plant.My [table]', ['id', 'Value'], 2),
      'INSERT INTO [plant].[My [table]]] ([id], [Value]) VALUES (@p1, @p2), (@p3, @p4)'
    );
  });

  it('should update the rows already there and add the others, from rows having the types of the table', () => {
    const statements = MSSQL_WRITE_DIALECT.upsert('measures', ['id', 'day', 'value', 'unit'], ['id', 'day'], 2).split(';\n');
    assert.deepStrictEqual(statements, [
      'SET NOCOUNT, XACT_ABORT ON',
      'SELECT TOP (0) [id], [day], [value], [unit], 0 AS [oibus row] INTO #rows FROM [measures] ' +
        'UNION ALL SELECT TOP (0) [id], [day], [value], [unit], 0 FROM [measures]',
      'INSERT INTO #rows ([id], [day], [value], [unit], [oibus row]) VALUES (@p1, @p2, @p3, @p4, 0), (@p5, @p6, @p7, @p8, 1)',
      'WITH ranked AS (SELECT ROW_NUMBER() OVER (PARTITION BY [id], [day] ORDER BY [oibus row] DESC) AS position FROM #rows) ' +
        'DELETE FROM ranked WHERE position > 1',
      'UPDATE target SET [value] = source.[value], [unit] = source.[unit] FROM [measures] AS target WITH (UPDLOCK, SERIALIZABLE) ' +
        'INNER JOIN #rows AS source ON target.[id] = source.[id] AND target.[day] = source.[day]',
      'INSERT INTO [measures] ([id], [day], [value], [unit]) SELECT [id], [day], [value], [unit] FROM #rows AS source WHERE NOT EXISTS ' +
        '(SELECT 1 FROM [measures] AS target WITH (UPDLOCK, SERIALIZABLE) WHERE target.[id] = source.[id] AND target.[day] = source.[day])'
    ]);
  });

  it('should leave the rows already there when every column is a key', () => {
    assert.doesNotMatch(MSSQL_WRITE_DIALECT.upsert('tags', ['id'], ['id'], 1), /UPDATE target/);
  });

  it('should send every value as a text', () => {
    assert.deepStrictEqual([null, 'a', '', true, false, 1.5].map(MSSQL_WRITE_DIALECT.toParameter!), [
      null,
      'a',
      '',
      'true',
      'false',
      '1.5'
    ]);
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
