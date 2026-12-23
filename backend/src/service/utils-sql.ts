/** `"name"`, embedded quotes doubled - the ANSI SQL quoting of SQLite, PostgreSQL and Oracle. */
export function quoteAnsiIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

/** `[name]`, embedded closing brackets doubled - the quoting of SQL Server. */
export function quoteMSSQLIdentifier(identifier: string): string {
  return `[${identifier.replace(/]/g, ']]')}]`;
}

/** A `schema.table` explore entry id, split on its first dot (a schema name rarely holds one). */
export function splitSchemaTable(tableId: string): { schema: string; table: string } {
  const dotIndex = tableId.indexOf('.');
  return dotIndex === -1 ? { schema: '', table: tableId } : { schema: tableId.slice(0, dotIndex), table: tableId.slice(dotIndex + 1) };
}
