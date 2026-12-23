import type { Readable } from 'node:stream';
import { setImmediate, setTimeout } from 'node:timers/promises';

import db from 'better-sqlite3';
import { DateTime } from 'luxon';

import type { NorthSQLiteSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';

import { OIBusError } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import { isReadOnlyOIBusFile } from '../../service/oibus-files';
import { getErrorMessage, streamToString } from '../../service/utils';
import { resolveSQLitePath, testSQLiteDatabase } from '../../service/utils-sqlite';
import type { OIBusSQLValue } from '../../transformers/connector-types.model';
import NorthConnector from '../north-connector';
import type { SQLStatement } from '../sql-writer';
import { buildSQLStatements, parseSQLWrites } from '../sql-writer';
import { SQLITE_WRITE_DIALECT } from './sqlite-write-dialect';

// The errors which may not happen again (the codes of SQLite may be longer: SQLITE_BUSY_SNAPSHOT...): database locked, file which
// can't be opened, read or written for now, disk full, out of memory
const TRANSIENT_ERRORS = ['BUSY', 'LOCKED', 'CANTOPEN', 'IOERR', 'READONLY', 'PERM', 'PROTOCOL', 'FULL', 'NOMEM'];
// Time between two attempts to lock the database, in ms
const LOCK_RETRY_INTERVAL = 50;

const hasCode = (error: unknown, codes: Array<string>): boolean =>
  error instanceof db.SqliteError && codes.some(code => error.code === `SQLITE_${code}` || error.code.startsWith(`SQLITE_${code}_`));

/** An integer is bound as such: SQLite would write 1 as 1.0 in a column without type or a text one */
const toBinding = (value: OIBusSQLValue): OIBusSQLValue | bigint => (Number.isSafeInteger(value) ? BigInt(value as number) : value);

/**
 * Class NorthSQLite - Write rows in the tables of a SQLite database
 */
export default class NorthSQLite extends NorthConnector<NorthSQLiteSettings> {
  constructor(connector: NorthConnectorEntity<NorthSQLiteSettings>, cacheService: CacheService) {
    super(connector, cacheService);
  }

  supportedTypes(): Array<string> {
    return ['sql'];
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    return await testSQLiteDatabase(this.getDatabasePath());
  }

  /**
   * Write the rows of the content in one transaction, all of them or none. As long as the database can't be opened, or is
   * locked by another application, the content is kept and sent again; rows it refuses are retried as many times as configured.
   */
  async handleContent(contentStream: Readable, _cacheMetadata: CacheMetadata): Promise<void> {
    const { statements, skippedRows } = buildSQLStatements(parseSQLWrites(await streamToString(contentStream)), SQLITE_WRITE_DIALECT);
    if (skippedRows > 0) {
      this.logger.warn(`${skippedRows} row(s) to update have an empty key column: they are not written`);
    }
    if (statements.length === 0) {
      return;
    }

    let database: db.Database;
    try {
      // Opened for each content, so that other applications can move or replace the file. Never created. SQLite would block OIBus
      // while it waits for a lock: see `whenUnlocked`
      database = db(this.getDatabasePath(), { fileMustExist: true, timeout: 0 });
    } catch (error: unknown) {
      throw new OIBusError(getErrorMessage(error), true);
    }
    try {
      await this.write(database, statements);
    } catch (error: unknown) {
      throw new OIBusError(getErrorMessage(error), hasCode(error, TRANSIENT_ERRORS));
    } finally {
      // Cancels the transaction when it is not committed
      database.close();
    }
  }

  private async write(database: db.Database, statements: Array<SQLStatement>): Promise<void> {
    await this.whenUnlocked(() => database.exec('BEGIN IMMEDIATE'));
    for (const { text, values } of statements) {
      database.prepare(text).run(values.map(toBinding));
      // SQLite writes synchronously: lets the other connectors run between two statements
      await setImmediate();
    }
    // The applications reading the database may still have to finish
    await this.whenUnlocked(() => database.exec('COMMIT'));
  }

  /** Runs `fn`, again until the database is no longer locked by another application, at most during the lock timeout */
  private async whenUnlocked(fn: () => void): Promise<void> {
    const deadline = DateTime.now().toMillis() + this.connector.settings.lockTimeout;
    for (;;) {
      try {
        return fn();
      } catch (error: unknown) {
        if (!hasCode(error, ['BUSY']) || DateTime.now().toMillis() >= deadline) {
          throw error;
        }
      }
      await setTimeout(LOCK_RETRY_INTERVAL);
    }
  }

  private getDatabasePath(): string {
    const dbPath = resolveSQLitePath(this.connector.settings.databasePath);
    if (isReadOnlyOIBusFile(dbPath)) {
      throw new Error(`"${dbPath}" is used by OIBus itself and cannot be written by a SQLite connector`);
    }
    return dbPath;
  }
}
