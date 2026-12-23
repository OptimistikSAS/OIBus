import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { OIBusSQLWrite } from '../transformers/connector-types.model';
import type { SQLWriteDialect } from './sql-writer';
import { buildSQLStatements, parseSQLWrites } from './sql-writer';

const write = (overrides: Partial<OIBusSQLWrite> = {}): OIBusSQLWrite => ({
  table: 'measures',
  mode: 'insert',
  columns: ['id', 'value'],
  keyColumns: [],
  rows: [[1, 'a']],
  ...overrides
});

/** Describes what it is asked for */
const dialect = (maxParameters = 100): SQLWriteDialect => ({
  maxParameters,
  insert: (table, columns, rowCount) => `insert ${rowCount} in ${table}(${columns})`,
  upsert: (table, columns, keyColumns, rowCount) => `upsert ${rowCount} in ${table}(${columns}) by ${keyColumns}`
});

describe('SQL writer', () => {
  describe('parseSQLWrites', () => {
    it('should return the writes of a content', () => {
      const writes = [
        write({ rows: [[1, null]] }),
        write({ mode: 'upsert', keyColumns: ['id'], rows: [[true, 'a']] }),
        write({ rows: [] })
      ];
      assert.deepStrictEqual(parseSQLWrites(JSON.stringify(writes)), writes);
      assert.deepStrictEqual(parseSQLWrites('[]'), []);
    });

    it('should refuse a content which is not a list', () => {
      assert.throws(() => parseSQLWrites('{}'), new Error('Invalid SQL content: it must be an array of writes'));
    });

    const names = 'must be a list of distinct names';
    const values = 'each row must have a text, number, boolean or null value for each of the 2 column(s)';
    const upsert = { ...write(), mode: 'upsert' };
    const invalidWrites: Array<[string, unknown, string]> = [
      ['null', null, 'a write must be an object'],
      ['without table', { ...write(), table: '' }, 'the table is missing'],
      ['with another mode', { ...write(), mode: 'delete' }, 'the mode must be "insert" or "upsert"'],
      ['without column', { ...write(), columns: [] }, `the columns ${names}`],
      ['with a column twice', { ...write(), columns: ['id', 'id'] }, `the columns ${names}`],
      ['with a column without name', { ...write(), columns: ['id', ''] }, `the columns ${names}`],
      ['updating without key', { ...upsert, keyColumns: [] }, `the key columns ${names}`],
      ['updating without list of keys', { ...upsert, keyColumns: undefined }, `the key columns ${names}`],
      ['updating with an unknown key', { ...upsert, keyColumns: ['other'] }, 'the key column "other" is not one of the columns'],
      ['without rows', { ...write(), rows: undefined }, values],
      ['with a row too short', { ...write(), rows: [[1]] }, values],
      ['with a row which is not a list', { ...write(), rows: [{ id: 1 }] }, values],
      ['with an object as value', { ...write(), rows: [[1, {}]] }, values]
    ];
    for (const [label, invalid, message] of invalidWrites) {
      it(`should refuse a write ${label}`, () => {
        assert.throws(
          () => parseSQLWrites(JSON.stringify([write(), invalid])),
          new Error(`Invalid SQL content: ${message} (write 2 of 2)`)
        );
      });
    }
  });

  describe('buildSQLStatements', () => {
    it('should write in one statement the rows following each other in the same columns', () => {
      const writes = [write(), write({ rows: [[2, 'b']] }), write({ table: 'other' }), write({ rows: [[3, 'c']] })];
      assert.deepStrictEqual(buildSQLStatements(writes, dialect()), {
        statements: [
          { text: 'insert 2 in measures(id,value)', table: 'measures', columns: ['id', 'value'], values: [1, 'a', 2, 'b'] },
          { text: 'insert 1 in other(id,value)', table: 'other', columns: ['id', 'value'], values: [1, 'a'] },
          { text: 'insert 1 in measures(id,value)', table: 'measures', columns: ['id', 'value'], values: [3, 'c'] }
        ],
        skippedRows: 0
      });
      // The writes given are not changed: the content may be sent again
      assert.deepStrictEqual(writes[0], write());
    });

    it('should split the rows not to go over the parameters of a statement', () => {
      const rows = [1, 2, 3, 4, 5].map(id => [id, 'a']);
      const { statements } = buildSQLStatements([write({ rows })], dialect(5));
      assert.deepStrictEqual(
        statements.map(({ values }) => values),
        [
          [1, 'a', 2, 'a'],
          [3, 'a', 4, 'a'],
          [5, 'a']
        ]
      );
    });

    it('should write at most 1000 rows in a statement', () => {
      const rows = Array.from({ length: 1001 }, (_, id) => [id, 'a']);
      const { statements } = buildSQLStatements([write({ rows })], dialect(65_535));
      assert.deepStrictEqual(
        statements.map(({ values }) => values.length),
        [2000, 2]
      );
    });

    it('should start another statement before the values are too long, with at least one row in each', () => {
      const rows = ['aa', 'bb', 'cccccccc', 'd'].map(value => [1, value]);
      const { statements } = buildSQLStatements([write({ rows })], { ...dialect(), maxValuesLength: 6 });
      assert.deepStrictEqual(
        statements.map(({ values }) => values),
        [
          [1, 'aa', 1, 'bb'],
          [1, 'cccccccc'],
          [1, 'd']
        ]
      );
    });

    it('should update each key once, with its last row, and skip the rows without key', () => {
      const upsert = (rows: OIBusSQLWrite['rows']) => write({ mode: 'upsert', columns: ['a', 'b', 'value'], keyColumns: ['b', 'a'], rows });
      const writes = [
        upsert([
          [1, 'x', 'first'],
          [1, 'y', 'other key'],
          [null, 'x', 'no key']
        ]),
        upsert([['1', 'x', 'last']])
      ];
      assert.deepStrictEqual(buildSQLStatements(writes, dialect()), {
        statements: [
          {
            text: 'upsert 2 in measures(a,b,value) by b,a',
            table: 'measures',
            columns: ['a', 'b', 'value'],
            values: [1, 'y', 'other key', '1', 'x', 'last']
          }
        ],
        skippedRows: 1
      });
    });

    it('should limit the rows of the updates only, when asked to', () => {
      const rows = [
        [1, 'a'],
        [2, 'b'],
        [1, 'c']
      ];
      const writes = [write({ mode: 'upsert', keyColumns: ['id'], rows }), write({ rows })];
      assert.deepStrictEqual(buildSQLStatements(writes, dialect(), 1).statements, [
        { text: 'upsert 1 in measures(id,value) by id', table: 'measures', columns: ['id', 'value'], values: [2, 'b'] },
        { text: 'upsert 1 in measures(id,value) by id', table: 'measures', columns: ['id', 'value'], values: [1, 'c'] },
        { text: 'insert 3 in measures(id,value)', table: 'measures', columns: ['id', 'value'], values: rows.flat() }
      ]);
    });

    it('should send the values as the database takes them', () => {
      const { statements } = buildSQLStatements([write()], { ...dialect(), toParameter: value => `<${value}>` });
      assert.deepStrictEqual(statements[0].values, ['<1>', '<a>']);
    });

    it('should have nothing to run without rows', () => {
      const writes = [write({ rows: [] }), write({ mode: 'upsert', keyColumns: ['id'], rows: [[null, 'a']] })];
      assert.deepStrictEqual(buildSQLStatements(writes, dialect()), { statements: [], skippedRows: 1 });
    });
  });
});
