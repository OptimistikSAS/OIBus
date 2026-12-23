import { quoteAnsiIdentifier, splitSchemaTable, toDecimalText } from '../../service/utils-sql';
import type { SQLWriteDialect } from '../sql-writer';

/** The name of a table, with the one of its schema if needed: `schema.table` */
const quoteTable = (name: string): string => {
  const { schema, table } = splitSchemaTable(name);
  return schema ? `${quoteAnsiIdentifier(schema)}.${quoteAnsiIdentifier(table)}` : quoteAnsiIdentifier(table);
};

const insert = (table: string, columns: Array<string>): string =>
  `INSERT INTO ${quoteTable(table)} (${columns.map(quoteAnsiIdentifier).join(', ')}) VALUES (${columns.map((_, index) => `:p${index + 1}`).join(', ')});`;

/**
 * The statements write one row, the value of the nth column being `:pn`: Oracle runs them for each row of a batch. They are PL/SQL
 * blocks because a text of any length can only be sent to them, whatever the type of its column.
 */
export const ORACLE_WRITE_DIALECT: SQLWriteDialect = {
  // Each row has its own
  maxParameters: Infinity,
  // The memory a batch takes in the driver and the server
  maxValuesLength: 10_000_000,
  // Everything is sent as a text, which Oracle converts to the type of the column: the values of a column may have several types
  toParameter: value => {
    if (typeof value === 'boolean') {
      return value ? '1' : '0';
    }
    return typeof value === 'number' ? toDecimalText(value) : value;
  },
  insert: (table, columns) => `BEGIN ${insert(table, columns)} END;`,
  // The rows are written one after the other: the last one of a key is kept, even when they are only the same once converted.
  // Another client may add the key between the update and the insert, which then waits for its transaction and fails: the row is
  // there to update. When it is not, the row has the same value as another one in another unique index: the error is kept
  upsert: (table, columns, keyColumns) => {
    const toEquality = (column: string) => `${quoteAnsiIdentifier(column)} = :p${columns.indexOf(column) + 1}`;
    const updated = columns.filter(column => !keyColumns.includes(column));
    // Every column is a key: the row is left as it is
    const updates =
      updated.length > 0 ? updated.map(toEquality) : [`${quoteAnsiIdentifier(keyColumns[0])} = ${quoteAnsiIdentifier(keyColumns[0])}`];
    const update = `UPDATE ${quoteTable(table)} SET ${updates.join(', ')} WHERE ${keyColumns.map(toEquality).join(' AND ')};`;
    return (
      `BEGIN ${update} IF SQL%ROWCOUNT = 0 THEN BEGIN ${insert(table, columns)} ` +
      `EXCEPTION WHEN DUP_VAL_ON_INDEX THEN ${update} IF SQL%ROWCOUNT = 0 THEN RAISE; END IF; END; END IF; END;`
    );
  }
};
