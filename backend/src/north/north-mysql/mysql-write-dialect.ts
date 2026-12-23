import { quoteMySQLIdentifier, splitSchemaTable, toDecimalText } from '../../service/utils-sql';
import type { SQLWriteDialect } from '../sql-writer';

// From this number, MySQL writes the integers it receives as numbers with an exponent in a text column
const MAX_INTEGER = 1e15;

/** The number of the error of an update which would change another row than the one of its key (see `upsert`) */
export const OTHER_ROW_ERROR = 1242;

/** The name of a table, with the one of its database if needed: `database.table` */
export function quoteMySQLTable(name: string): string {
  const { schema, table } = splitSchemaTable(name);
  return schema ? `${quoteMySQLIdentifier(schema)}.${quoteMySQLIdentifier(table)}` : quoteMySQLIdentifier(table);
}

const insert = (table: string, columns: Array<string>, rowCount: number): string => {
  const row = `(${columns.map(() => '?').join(', ')})`;
  return `INSERT INTO ${quoteMySQLTable(table)} (${columns.map(quoteMySQLIdentifier).join(', ')}) VALUES ${Array(rowCount).fill(row).join(', ')}`;
};

export const MYSQL_WRITE_DIALECT: SQLWriteDialect = {
  // The number of parameters is sent on two bytes
  maxParameters: 65_535,
  // At most 3 MB, below the smallest default of max_allowed_packet (4 MB before MySQL 8)
  maxValuesLength: 1_000_000,
  // A decimal number is sent as a text not to lose digits. Not an integer: a BIT column would receive the code of its digits
  toParameter: value =>
    typeof value === 'number' && !(Number.isInteger(value) && Math.abs(value) < MAX_INTEGER) ? toDecimalText(value) : value,
  insert,
  /**
   * The rows of a statement are written one after the other: the last one of a key is kept, even when its rows are only the same
   * once converted to the type of the column. VALUES() is deprecated by MySQL, but MariaDB does not support what replaces it.
   */
  upsert: (table, columns, keyColumns, rowCount) => {
    // MySQL updates the row having the same value in any unique index, which may be another one than the row of the key: the
    // subquery then fails (see OTHER_ROW_ERROR), as MySQL has no other way to refuse a row here
    const keys = keyColumns
      .map(quoteMySQLIdentifier)
      .map(column => `${column} = IF(${column} = VALUES(${column}), ${column}, (SELECT 1 UNION SELECT 2))`);
    const updates = columns
      .filter(column => !keyColumns.includes(column))
      .map(quoteMySQLIdentifier)
      .map(column => `${column} = VALUES(${column})`);
    return `${insert(table, columns, rowCount)} ON DUPLICATE KEY UPDATE ${[...keys, ...updates].join(', ')}`;
  }
};
