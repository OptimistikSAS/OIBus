import { quoteAnsiIdentifier } from '../../service/utils-sql';
import type { SQLWriteDialect } from '../sql-writer';

const insert = (table: string, columns: Array<string>, rowCount: number): string => {
  const row = `(${columns.map(() => '?').join(', ')})`;
  return `INSERT INTO ${quoteAnsiIdentifier(table)} (${columns.map(quoteAnsiIdentifier).join(', ')}) VALUES ${Array(rowCount).fill(row).join(', ')}`;
};

export const SQLITE_WRITE_DIALECT: SQLWriteDialect = {
  // SQLITE_MAX_VARIABLE_NUMBER
  maxParameters: 32_766,
  // SQLite has no boolean
  toParameter: value => (typeof value === 'boolean' ? Number(value) : value),
  insert,
  // The rows are written one after the other: the last one of a key is kept, even when they are only the same once converted
  upsert: (table, columns, keyColumns, rowCount) => {
    const updates = columns
      .filter(column => !keyColumns.includes(column))
      .map(quoteAnsiIdentifier)
      .map(column => `${column} = excluded.${column}`);
    const action = updates.length > 0 ? `DO UPDATE SET ${updates.join(', ')}` : 'DO NOTHING';
    return `${insert(table, columns, rowCount)} ON CONFLICT (${keyColumns.map(quoteAnsiIdentifier).join(', ')}) ${action}`;
  }
};
