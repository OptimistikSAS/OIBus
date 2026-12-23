import { quoteAnsiIdentifier, splitSchemaTable } from '../../service/utils-sql';
import type { SQLWriteDialect } from '../sql-writer';

function quoteTable(name: string): string {
  const { schema, table } = splitSchemaTable(name);
  return schema ? `${quoteAnsiIdentifier(schema)}.${quoteAnsiIdentifier(table)}` : quoteAnsiIdentifier(table);
}

const insert = (table: string, columns: Array<string>, rowCount: number): string => {
  const rows = Array.from(
    { length: rowCount },
    (_, row) => `(${columns.map((_column, index) => `$${row * columns.length + index + 1}`).join(', ')})`
  );
  return `INSERT INTO ${quoteTable(table)} (${columns.map(quoteAnsiIdentifier).join(', ')}) VALUES ${rows.join(', ')}`;
};

export const POSTGRESQL_WRITE_DIALECT: SQLWriteDialect = {
  // The number of parameters is sent on two bytes
  maxParameters: 65_535,
  insert,
  // A text can't hold a NUL character, which pads the texts of some devices: the whole statement would be refused
  toParameter: value => (typeof value === 'string' ? value.replaceAll('\0', '') : value),
  upsert: (table, columns, keyColumns, rowCount) => {
    const updates = columns
      .filter(column => !keyColumns.includes(column))
      .map(quoteAnsiIdentifier)
      .map(column => `${column} = EXCLUDED.${column}`);
    const action = updates.length > 0 ? `DO UPDATE SET ${updates.join(', ')}` : 'DO NOTHING';
    return `${insert(table, columns, rowCount)} ON CONFLICT (${keyColumns.map(quoteAnsiIdentifier).join(', ')}) ${action}`;
  }
};
