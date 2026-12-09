import { setImmediate } from 'node:timers/promises';

import Database from 'better-sqlite3';
import build from 'pino-abstract-transport';

import type { LogRetention } from '../../../shared/model/domain/logs.model';
import { LOG_RETENTION_LEVELS } from '../../../shared/model/domain/logs.model';

import type { PinoLog } from '../../model/logs.model';
import LogRepository from '../../repository/logs/log.repository';

// The logs are kept for their retention, but never more than this number: a burst of logs (e.g. trace logs kept a day)
// must not fill the disk
export const MAX_NUMBER_OF_LOGS = 2_000_000;
const BATCH_TEMPO = 700; // Store logs in the database every x ms
// Logs deleted by statement when rotating or pruning: a single statement deleting a fifth of a large database (400,000
// logs with the maximum) holds the write lock for seconds, failing the deletions of the main thread (busy timeout)
const ROTATION_CHUNK_SIZE = 10_000;
// The expired logs are removed when the transport starts (OIBus starts, or its logging settings change), then every hour
const PRUNE_INTERVAL = 3_600_000;
const DAY = 86_400_000;

interface SqliteOptions {
  filename: string;
  retention: LogRetention;
}

/**
 * Class to support logging to sqlite as a custom Pino Transport module
 */
class SqliteTransport {
  private readonly repository: LogRepository;
  private storeLogsInterval: NodeJS.Timeout | null = null;
  private batchLogs: Array<PinoLog> = [];
  private numberOfLogs = 0;
  private rotating = false;
  private pruning = false;
  private closed = false;
  private pruneTimeout: NodeJS.Timeout | null = null;
  private readonly logsDatabase;

  private readonly options: SqliteOptions;

  constructor(options: SqliteOptions) {
    this.options = options;
    this.logsDatabase = Database(this.options.filename);
    // WAL + 2s busy timeout: this DB is opened by two threads (the main thread
    // for UI search + the logger worker for writes).
    this.logsDatabase.pragma('journal_mode = WAL');
    this.logsDatabase.pragma('busy_timeout = 2000');
    // NORMAL (vs the default FULL) drops the per-commit fsync to once per
    // checkpoint. For a logs database — append-only, append-fast, can tolerate
    // losing the last few seconds on crash — this is the recommended pairing
    // with WAL and meaningfully cuts I/O wait on the writer thread.
    this.logsDatabase.pragma('synchronous = NORMAL');
    this.repository = new LogRepository(this.logsDatabase);

    try {
      this.numberOfLogs = this.repository.count();
      console.info(`${this.numberOfLogs} logs in database`);
      if (this.numberOfLogs >= MAX_NUMBER_OF_LOGS) {
        void this.deleteOldLogsIfDatabaseTooLarge();
      }
      // No vacuum logic here — the v3.8.0 migration switches the DB to
      // `auto_vacuum = FULL`, so SQLite reclaims free pages itself as part
      // of every transaction that frees them. On DBs too large to be switched,
      // freed pages are reused by new logs, so the file does not grow either.
    } catch (error: unknown) {
      console.error(`Error while preparing logs database: ${(error as Error).message}`);
    }
    this.storeLogsInterval = setTimeout(this.writeLogs.bind(this), BATCH_TEMPO);
    this.pruneTimeout = setTimeout(this.pruneExpiredLogs, 0);
  }

  writeLogs = (ending = false): void => {
    if (this.storeLogsInterval) {
      clearTimeout(this.storeLogsInterval);
      this.storeLogsInterval = null;
    }
    try {
      if (this.batchLogs.length > 0) {
        const logsToStore = this.batchLogs;
        this.batchLogs = [];
        this.repository.saveAll(logsToStore);
        this.numberOfLogs += logsToStore.length;
        if (this.numberOfLogs >= MAX_NUMBER_OF_LOGS) {
          void this.deleteOldLogsIfDatabaseTooLarge();
        }
      }
    } catch (error: unknown) {
      console.error(`Error while writing logs: ${(error as Error).message}`);
    }
    if (!ending) {
      this.storeLogsInterval = setTimeout(this.writeLogs.bind(this), BATCH_TEMPO);
    }
  };

  log = (payload: PinoLog): void => {
    this.batchLogs.push(payload);
  };

  /**
   * Removes the logs older than the retention of their level, by chunks (see `deleteOldLogsIfDatabaseTooLarge`), then
   * schedules the next pruning.
   */
  pruneExpiredLogs = async (): Promise<void> => {
    this.pruneTimeout = null;
    if (this.pruning || this.closed) return;
    this.pruning = true;
    try {
      const now = Date.now();
      for (const [key, levels] of Object.entries(LOG_RETENTION_LEVELS) as Array<[keyof LogRetention, typeof LOG_RETENTION_LEVELS.error]>) {
        const before = new Date(now - this.options.retention[key] * DAY).toISOString();
        let deleted: number;
        do {
          deleted = this.repository.deleteOlderThan(levels, before, ROTATION_CHUNK_SIZE);
          this.numberOfLogs -= deleted;
          await setImmediate();
        } while (deleted === ROTATION_CHUNK_SIZE && !this.closed);
      }
    } catch (error: unknown) {
      console.error(`Error while removing expired logs: ${(error as Error).message}`);
    } finally {
      this.pruning = false;
      if (!this.closed) {
        this.pruneTimeout = setTimeout(this.pruneExpiredLogs, PRUNE_INTERVAL);
      }
    }
  };

  /**
   * Removes the excess of logs and one fifth of the max allowed size, by chunks: each chunk is its own transaction, so
   * the other connections (searches and deletions of the main thread) get the database in between, and new logs are
   * stored meanwhile.
   */
  deleteOldLogsIfDatabaseTooLarge = async (): Promise<void> => {
    if (this.rotating) return;
    this.rotating = true;
    try {
      let numberOfRecordToDelete = Math.ceil(this.numberOfLogs - MAX_NUMBER_OF_LOGS + MAX_NUMBER_OF_LOGS / 5);
      console.info(`Removing ${numberOfRecordToDelete} rows from logs table`);
      while (numberOfRecordToDelete > 0 && !this.closed) {
        const deleted = this.repository.delete(Math.min(numberOfRecordToDelete, ROTATION_CHUNK_SIZE));
        this.numberOfLogs -= deleted;
        numberOfRecordToDelete -= deleted;
        if (deleted === 0 || numberOfRecordToDelete <= 0) break;
        await setImmediate();
      }
    } catch (error: unknown) {
      console.error(`Error while removing old logs: ${(error as Error).message}`);
    } finally {
      this.rotating = false;
    }
  };

  /**
   * Make sure the logs are stored before closing the repository
   */
  end = () => {
    this.writeLogs(true);
    this.closed = true;
    if (this.pruneTimeout) {
      clearTimeout(this.pruneTimeout);
      this.pruneTimeout = null;
    }
    this.logsDatabase.close();
  };
}

const createTransport = (opts: SqliteOptions) => {
  const sqliteTransport = new SqliteTransport(opts);
  return build(
    async source => {
      for await (const log of source) {
        sqliteTransport.log(log);
      }
    },
    {
      close: async () => {
        await sqliteTransport.end();
      }
    }
  );
};

export default createTransport;
