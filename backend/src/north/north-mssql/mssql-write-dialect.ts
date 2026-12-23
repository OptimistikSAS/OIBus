import { quoteMSSQLIdentifier, splitSchemaTable } from '../../service/utils-sql';
import type { SQLWriteDialect } from '../sql-writer';

// The order of the rows in the temporary table of an upsert
const ROW_COLUMN = quoteMSSQLIdentifier('oibus row');

function quoteTable(name: string): string {
  const { schema, table } = splitSchemaTable(name);
  return schema ? `${quoteMSSQLIdentifier(schema)}.${quoteMSSQLIdentifier(table)}` : quoteMSSQLIdentifier(table);
}

const quoteColumns = (columns: Array<string>): string => columns.map(quoteMSSQLIdentifier).join(', ');

/** The parameters of the rows: `(@p1, @p2), (@p3, @p4)` */
const toRows = (columnCount: number, rowCount: number, numbered: boolean): string =>
  Array.from({ length: rowCount }, (_, row) => {
    const values = Array.from({ length: columnCount }, (_column, index) => `@p${row * columnCount + index + 1}`);
    return `(${(numbered ? [...values, row] : values).join(', ')})`;
  }).join(', ');

/**
 * A number without exponent, which SQL Server only converts from a text to its floating-point types: 1.2e-7 is refused by a
 * decimal column, 0.00000012 is not.
 */
export function toDecimalText(value: number): string {
  const match = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(String(value));
  if (!match) {
    return String(value);
  }
  const [, sign, integer, fraction = '', exponentText] = match;
  const exponent = Number(exponentText);
  const digits = integer + fraction;
  return exponent < 0 ? `${sign}0.${'0'.repeat(-exponent - 1)}${digits}` : `${sign}${digits.padEnd(exponent + 1, '0')}`;
}

export const MSSQL_WRITE_DIALECT: SQLWriteDialect = {
  // 2100, two of them being the statement and the declaration of its parameters
  maxParameters: 2_098,
  // Every value is sent as a text, converted by SQL Server to the type of its column. With values of several types, it would
  // first convert the ones of all the rows to a single type
  toParameter: value => {
    if (value === null) {
      return null;
    }
    return typeof value === 'number' ? toDecimalText(value) : String(value);
  },
  insert: (table, columns, rowCount) =>
    `INSERT INTO ${quoteTable(table)} (${quoteColumns(columns)}) VALUES ${toRows(columns.length, rowCount, false)}`,
  /**
   * The rows go through a temporary table with the columns of the table, dropped at the end of the statement: their values have
   * the types of the columns, so that the keys are compared as the table does, and only the last row of each is kept. Not a
   * MERGE, which needs the same lock not to fail when another client adds a key at the same time, and does no more here.
   */
  upsert: (table, columns, keyColumns, rowCount) => {
    const target = quoteTable(table);
    const names = quoteColumns(columns);
    const sameKey = keyColumns
      .map(quoteMSSQLIdentifier)
      .map(column => `target.${column} = source.${column}`)
      .join(' AND ');
    const updates = columns
      .filter(column => !keyColumns.includes(column))
      .map(quoteMSSQLIdentifier)
      .map(column => `${column} = source.${column}`);
    // Kept until the end of the transaction: no other client adds the same keys meanwhile
    const lock = 'WITH (UPDLOCK, SERIALIZABLE)';
    return [
      // Stops at the first error: the next statements would fail for the missing #rows, hiding it
      'SET NOCOUNT, XACT_ABORT ON',
      // UNION ALL: the identity property of a column is not copied, its values could not be given
      `SELECT TOP (0) ${names}, 0 AS ${ROW_COLUMN} INTO #rows FROM ${target} UNION ALL SELECT TOP (0) ${names}, 0 FROM ${target}`,
      `INSERT INTO #rows (${names}, ${ROW_COLUMN}) VALUES ${toRows(columns.length, rowCount, true)}`,
      `WITH ranked AS (SELECT ROW_NUMBER() OVER (PARTITION BY ${quoteColumns(keyColumns)} ORDER BY ${ROW_COLUMN} DESC) AS position FROM #rows) ` +
        'DELETE FROM ranked WHERE position > 1',
      ...(updates.length > 0
        ? [`UPDATE target SET ${updates.join(', ')} FROM ${target} AS target ${lock} INNER JOIN #rows AS source ON ${sameKey}`]
        : []),
      `INSERT INTO ${target} (${names}) SELECT ${names} FROM #rows AS source ` +
        `WHERE NOT EXISTS (SELECT 1 FROM ${target} AS target ${lock} WHERE ${sameKey})`
    ].join(';\n');
  }
};
