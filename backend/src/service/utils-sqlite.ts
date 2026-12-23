import fs from 'node:fs/promises';
import path from 'node:path';

import db from 'better-sqlite3';

import type { OIBusConnectionTestResult } from '../../shared/model/domain/engine.model';

import { assertNotOIBusFile, isReadOnlyOIBusFile } from './oibus-files';

/**
 * Get the path of the SQLite database of a connector, and refuse the files used by OIBus itself.
 * The path is trimmed because better-sqlite3 does it when it opens the file: the path checked must be the one opened.
 */
export const resolveSQLitePath = (databasePath: string): string => {
  const dbPath = path.resolve(databasePath).trim();
  assertNotOIBusFile(dbPath);
  return dbPath;
};

/** Reads the number of tables, the version and the size of a SQLite database, whose path `resolveSQLitePath` gives */
export const testSQLiteDatabase = async (dbPath: string): Promise<OIBusConnectionTestResult> => {
  try {
    await fs.access(dbPath, fs.constants.F_OK);
  } catch (error: unknown) {
    throw new Error(`Access error on "${dbPath}". ${(error as Error).message}`);
  }

  const database = db(dbPath, { readonly: isReadOnlyOIBusFile(dbPath) });
  let result;
  let table_count;
  try {
    result = database
      .prepare(
        `SELECT COUNT(*) AS table_count
         FROM sqlite_master
         WHERE type = 'table'`
      )
      .all() as Array<{ table_count: number }>;
    table_count = result[0]?.table_count ?? 0;
  } catch (error: unknown) {
    database.close();
    throw new Error(`Unable to query system table. ${(error as Error).message}`);
  }

  if (table_count === 0) {
    database.close();
    throw new Error(`Database "${dbPath}" has no tables`);
  }

  const items: Array<{ key: string; value: string }> = [{ key: 'Tables', value: String(table_count) }];

  try {
    const versionResult = database.prepare(`SELECT sqlite_version() AS version`).all() as Array<{ version: string }>;
    if (versionResult[0]?.version) {
      items.unshift({ key: 'SQLite Version', value: versionResult[0].version });
    }
  } catch {
    // Version info not available
  }

  database.close();

  try {
    const stat = await fs.stat(dbPath);
    items.push({ key: 'File Size', value: `${(stat.size / 1024).toFixed(1)} KB` });
  } catch {
    // File stat not critical
  }

  return { items };
};
