import type { OIBusSQLValue, OIBusSQLWrite } from '../transformers/connector-types.model';

// A bigger write is split in several statements, all in the same transaction
const MAX_ROWS_PER_STATEMENT = 1_000;

/** How a database writes several rows in one statement, each value being a parameter, numbered row by row */
export interface SQLWriteDialect {
  /** The most parameters a statement takes */
  maxParameters: number;
  /** The length of the values from which a statement takes no more rows, for the databases refusing the big ones */
  maxValuesLength?: number;
  insert(table: string, columns: Array<string>, rowCount: number): string;
  /** Add the rows, or update the ones whose key columns are already in the table. Never given the same key twice. */
  upsert(table: string, columns: Array<string>, keyColumns: Array<string>, rowCount: number): string;
  /** The value sent to the database, when it can't store every one */
  toParameter?(value: OIBusSQLValue): OIBusSQLValue;
}

export interface SQLStatement {
  text: string;
  table: string;
  columns: Array<string>;
  /** The values of the columns of each row, row by row */
  values: Array<OIBusSQLValue>;
}

/**
 * The writes of a content, checked: a custom transformer may give anything. They are all checked before any is sent, as the
 * rows of a content are written together or not at all.
 */
export function parseSQLWrites(content: string): Array<OIBusSQLWrite> {
  const writes: unknown = JSON.parse(content);
  if (!Array.isArray(writes)) {
    throw new Error('Invalid SQL content: it must be an array of writes');
  }
  writes.forEach((write: unknown, index) => {
    const error = findError(write);
    if (error) {
      throw new Error(`Invalid SQL content: ${error} (write ${index + 1} of ${writes.length})`);
    }
  });
  return writes as Array<OIBusSQLWrite>;
}

function findError(write: unknown): string | null {
  if (typeof write !== 'object' || write === null) {
    return 'a write must be an object';
  }
  const { table, mode, columns, keyColumns, rows } = write as Record<keyof OIBusSQLWrite, unknown>;
  if (typeof table !== 'string' || !table) {
    return 'the table is missing';
  }
  if (mode !== 'insert' && mode !== 'upsert') {
    return 'the mode must be "insert" or "upsert"';
  }
  if (!isNames(columns) || columns.length === 0) {
    return 'the columns must be a list of distinct names';
  }
  if (mode === 'upsert') {
    if (!isNames(keyColumns) || keyColumns.length === 0) {
      return 'the key columns must be a list of distinct names';
    }
    const unknownKey = keyColumns.find(column => !columns.includes(column));
    if (unknownKey !== undefined) {
      return `the key column "${unknownKey}" is not one of the columns`;
    }
  }
  if (!Array.isArray(rows) || !rows.every(row => Array.isArray(row) && row.length === columns.length && row.every(isSQLValue))) {
    return `each row must have a text, number, boolean or null value for each of the ${columns.length} column(s)`;
  }
  return null;
}

const isNames = (value: unknown): value is Array<string> =>
  Array.isArray(value) && value.every(name => typeof name === 'string' && name) && new Set(value).size === value.length;

const isSQLValue = (value: unknown): value is OIBusSQLValue => value === null || ['string', 'number', 'boolean'].includes(typeof value);

/**
 * The statements writing the rows, in the order of the writes. The writes following each other in the same columns of a
 * table share their statements: a content often groups many small ones.
 *
 * For an upsert, a row with an empty key column can't be found again: it is left out, and counted in `skippedRows`. Only the
 * last row of each key is written, as the databases refuse to update a row twice in a statement. The keys are compared as
 * text: the ones written differently may still be the same for the database, once converted to the type of their column (two
 * date times in a date column). Writing them needs `maxRowsPerUpsert` to be 1.
 */
export function buildSQLStatements(
  writes: ReadonlyArray<OIBusSQLWrite>,
  dialect: SQLWriteDialect,
  maxRowsPerUpsert = MAX_ROWS_PER_STATEMENT
): { statements: Array<SQLStatement>; skippedRows: number } {
  const toParameter = dialect.toParameter ?? (value => value);
  const statements: Array<SQLStatement> = [];
  let skippedRows = 0;
  for (const { table, mode, columns, keyColumns, rows: allRows } of mergeWrites(writes)) {
    let rows = allRows;
    if (mode === 'upsert') {
      const keyIndexes = keyColumns.map(column => columns.indexOf(column));
      const rowsWithKey = rows.filter(row => keyIndexes.every(index => row[index] !== null));
      skippedRows += rows.length - rowsWithKey.length;
      const lastRows = new Map<string, Array<OIBusSQLValue>>();
      for (const row of rowsWithKey) {
        // Compared as text, as the values are sent to the database: 1 and "1" are the same key
        const key = JSON.stringify(keyIndexes.map(index => String(row[index])));
        // Moved to the end: the row must be written after the ones received before it
        lastRows.delete(key);
        lastRows.set(key, row);
      }
      rows = [...lastRows.values()];
    }
    const maxRows = mode === 'upsert' ? maxRowsPerUpsert : MAX_ROWS_PER_STATEMENT;
    const rowsPerStatement = Math.max(1, Math.min(maxRows, Math.floor(dialect.maxParameters / columns.length)));
    for (const statementRows of splitRows(rows, rowsPerStatement, dialect.maxValuesLength ?? Infinity)) {
      statements.push({
        text:
          mode === 'upsert'
            ? dialect.upsert(table, columns, keyColumns, statementRows.length)
            : dialect.insert(table, columns, statementRows.length),
        table,
        columns,
        values: statementRows.flat().map(toParameter)
      });
    }
  }
  return { statements, skippedRows };
}

/** The rows of each statement: at least one, whatever its length */
function splitRows(rows: Array<Array<OIBusSQLValue>>, maxRows: number, maxLength: number): Array<Array<Array<OIBusSQLValue>>> {
  const statements: Array<Array<Array<OIBusSQLValue>>> = [];
  let length = 0;
  for (const row of rows) {
    const rowLength = row.reduce<number>((sum, value) => sum + String(value).length, 0);
    const last = statements.at(-1);
    if (!last || last.length === maxRows || length + rowLength > maxLength) {
      statements.push([row]);
      length = rowLength;
    } else {
      last.push(row);
      length += rowLength;
    }
  }
  return statements;
}

function mergeWrites(writes: ReadonlyArray<OIBusSQLWrite>): Array<OIBusSQLWrite> {
  const merged: Array<OIBusSQLWrite> = [];
  let lastTarget: string | null = null;
  for (const write of writes) {
    const target = JSON.stringify([write.table, write.mode, write.columns, write.mode === 'upsert' ? write.keyColumns : null]);
    if (target === lastTarget) {
      const last = merged[merged.length - 1];
      for (const row of write.rows) {
        last.rows.push(row);
      }
    } else {
      merged.push({ ...write, rows: [...write.rows] });
      lastTarget = target;
    }
  }
  return merged;
}
