/** `"name"`, embedded quotes doubled - the ANSI SQL quoting of SQLite, PostgreSQL and Oracle. */
export function quoteAnsiIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

/** `[name]`, embedded closing brackets doubled - the quoting of SQL Server. */
export function quoteMSSQLIdentifier(identifier: string): string {
  return `[${identifier.replace(/]/g, ']]')}]`;
}

/** `` `name` ``, embedded backticks doubled - the quoting of MySQL and MariaDB. */
export function quoteMySQLIdentifier(identifier: string): string {
  return `\`${identifier.replace(/`/g, '``')}\``;
}

/** A `schema.table` explore entry id, split on its first dot (a schema name rarely holds one). */
export function splitSchemaTable(tableId: string): { schema: string; table: string } {
  const dotIndex = tableId.indexOf('.');
  return dotIndex === -1 ? { schema: '', table: tableId } : { schema: tableId.slice(0, dotIndex), table: tableId.slice(dotIndex + 1) };
}

/**
 * The text of a number without exponent, for the databases converting a text with an exponent to their floating-point types
 * only: SQL Server refuses 1.2e-7 in a decimal column, not 0.00000012.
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
