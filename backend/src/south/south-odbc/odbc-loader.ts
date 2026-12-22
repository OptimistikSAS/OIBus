export interface IOdbcConnection {
  query(sql: string): Promise<Array<Record<string, string>>>;
  close(): Promise<void>;
}

export interface IOdbc {
  connect(args: { connectionString: string; connectionTimeout?: number; loginTimeout?: number }): Promise<IOdbcConnection>;
}

let odbc: IOdbc | null = null;

/**
 * Load the odbc native module, once. Throw with the reason of the failure (missing DLL, module built for another
 * platform…) when it cannot be loaded: a failed load is tried again at the next call.
 */
export function loadOdbc(): IOdbc {
  if (odbc) {
    return odbc;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    odbc = require('odbc') as IOdbc;
  } catch (error: unknown) {
    throw new Error(`ODBC library not available: ${(error as Error).message}`, { cause: error });
  }
  return odbc;
}
