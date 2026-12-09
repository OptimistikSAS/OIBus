import fs from 'node:fs/promises';
import path from 'node:path';

import Database, { Database as DatabaseType, Statement } from 'better-sqlite3';

import { generateRandomId } from '../utils';

/**
 * PROTOTYPE, not used by OIBus yet: the metadata of the cache entries of one north, kept in its own SQLite database
 * (`metadata.db`) instead of one metadata file per entry. Content stays in files, in one content folder per north.
 * A row is what makes an entry exist: its content file is written before the row is inserted, and removed after the row is
 * deleted. A content file without a row is left over by a crash, and removed by a sweep.
 */
export type CacheEntryState = 'cache' | 'error' | 'archive';

export interface CacheEntry {
  id: string;
  state: CacheEntryState;
  contentFile: string;
  contentSize: number;
  contentHash: string | null;
  contentType: string;
  numberOfElement: number;
  createdAt: number;
  stateChangedAt: number;
  dataSourceId: string | null;
  dataSourceName: string | null;
  errorReason: string | null;
}

export interface CacheStateTotals {
  count: number;
  elements: number;
  size: number;
}

interface CacheEntryRow {
  id: string;
  state: CacheEntryState;
  content_file: string;
  content_size: number;
  content_hash: string | null;
  content_type: string;
  number_of_element: number;
  created_at: number;
  state_changed_at: number;
  data_source_id: string | null;
  data_source_name: string | null;
  error_reason: string | null;
}

const CACHE_ENTRY_STATES: ReadonlyArray<CacheEntryState> = ['cache', 'error', 'archive'];
// Rows read at once when building a batch: enough for most batches, small enough to stop early
const BATCH_CANDIDATES_PAGE = 500;
// SQLite limits the number of bound parameters of a statement (32766 by default): ids are updated or deleted by chunks
const IDS_PER_STATEMENT = 1_000;

const toEntry = (row: CacheEntryRow): CacheEntry => ({
  id: row.id,
  state: row.state,
  contentFile: row.content_file,
  contentSize: row.content_size,
  contentHash: row.content_hash,
  contentType: row.content_type,
  numberOfElement: row.number_of_element,
  createdAt: row.created_at,
  stateChangedAt: row.state_changed_at,
  dataSourceId: row.data_source_id,
  dataSourceName: row.data_source_name,
  errorReason: row.error_reason
});

/**
 * Id of a new cache entry, also the name of its content file: the creation time in base 36, then random characters. Ids
 * sort in creation order, so rows inserted and removed together sit on the same pages of the table: with random ids, removing
 * 1,000 rows wrote about 1,000 pages and blocked the event loop for tens of milliseconds.
 */
export const generateCacheEntryId = (): string => `${Date.now().toString(36).padStart(9, '0')}${generateRandomId(7)}`;

const yieldToEventLoop = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

export default class CacheMetadataStore {
  private readonly database: DatabaseType;
  private readonly insertStatement: Statement;
  private readonly totalsStatement: Statement<[], { state: CacheEntryState; count: number; elements: number; size: number }>;
  private readonly oldestStatement: Statement<[CacheEntryState], CacheEntryRow>;
  private readonly candidatesStatement: Statement<[string, string | null, number, number], CacheEntryRow>;
  private readonly existsStatement: Statement<[string], { found: number }>;
  private readonly oldestChangedStatement: Statement<[CacheEntryState, number], { id: string; content_size: number }>;

  constructor(databasePath: string) {
    this.database = new Database(databasePath);
    // Same settings as logs.db and metrics.db: a process crash loses nothing, a power cut may lose the last transactions
    this.database.pragma('journal_mode = WAL');
    this.database.pragma('synchronous = NORMAL');
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS cache_entries (
        id TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        content_file TEXT NOT NULL,
        content_size INTEGER NOT NULL,
        content_hash TEXT,
        content_type TEXT NOT NULL,
        number_of_element INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        state_changed_at INTEGER NOT NULL,
        data_source_id TEXT,
        data_source_name TEXT,
        error_reason TEXT
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS cache_entries_queue ON cache_entries (state, created_at);
      CREATE INDEX IF NOT EXISTS cache_entries_retention ON cache_entries (state, state_changed_at);
    `);
    this.insertStatement = this.database.prepare(
      `INSERT INTO cache_entries (id, state, content_file, content_size, content_hash, content_type, number_of_element, created_at,
         state_changed_at, data_source_id, data_source_name, error_reason)
       VALUES (@id, @state, @contentFile, @contentSize, @contentHash, @contentType, @numberOfElement, @createdAt, @stateChangedAt,
         @dataSourceId, @dataSourceName, @errorReason)`
    );
    this.totalsStatement = this.database.prepare(
      `SELECT state, COUNT(*) AS count, COALESCE(SUM(number_of_element), 0) AS elements, COALESCE(SUM(content_size), 0) AS size
       FROM cache_entries GROUP BY state`
    );
    this.oldestStatement = this.database.prepare(`SELECT * FROM cache_entries WHERE state = ? ORDER BY created_at, id LIMIT 1`);
    this.candidatesStatement = this.database.prepare(
      `SELECT * FROM cache_entries WHERE state = 'cache' AND content_type = ? AND data_source_id IS ?
       ORDER BY created_at, id LIMIT ? OFFSET ?`
    );
    this.existsStatement = this.database.prepare(`SELECT 1 AS found FROM cache_entries WHERE id = ?`);
    this.oldestChangedStatement = this.database.prepare(
      `SELECT id, content_size FROM cache_entries WHERE state = ? ORDER BY state_changed_at, id LIMIT ?`
    );
  }

  insert(entry: CacheEntry): void {
    this.insertStatement.run(entry);
  }

  insertMany(entries: ReadonlyArray<CacheEntry>): void {
    this.database.transaction((rows: ReadonlyArray<CacheEntry>) => {
      for (const row of rows) {
        this.insertStatement.run(row);
      }
    })(entries);
  }

  /** Count, elements and size of the entries of each state: what the startup scan of the metadata files computed. */
  totals(): Record<CacheEntryState, CacheStateTotals> {
    const totals = Object.fromEntries(CACHE_ENTRY_STATES.map(state => [state, { count: 0, elements: 0, size: 0 }])) as Record<
      CacheEntryState,
      CacheStateTotals
    >;
    for (const row of this.totalsStatement.all()) {
      totals[row.state] = { count: row.count, elements: row.elements, size: row.size };
    }
    return totals;
  }

  exists(id: string): boolean {
    return this.existsStatement.get(id) !== undefined;
  }

  /**
   * The next entries to send as one batch: the oldest entry in cache, with the following entries of the same content type
   * and data source while their elements add up to at most `maxElements` (0: no limit). Raw files are sent alone, and so is an
   * entry that fills a batch by itself. An entry is never split across two batches.
   */
  nextBatch(maxElements: number): Array<CacheEntry> {
    const head = this.oldestStatement.get('cache');
    if (!head) {
      return [];
    }
    if (head.content_type === 'file' || (maxElements > 0 && head.number_of_element >= maxElements)) {
      return [toEntry(head)];
    }
    const batch: Array<CacheEntry> = [];
    let elements = 0;
    for (let offset = 0; ; offset += BATCH_CANDIDATES_PAGE) {
      const candidates = this.candidatesStatement.all(head.content_type, head.data_source_id, BATCH_CANDIDATES_PAGE, offset);
      for (const candidate of candidates) {
        if (maxElements > 0 && elements + candidate.number_of_element > maxElements) {
          return batch;
        }
        batch.push(toEntry(candidate));
        elements += candidate.number_of_element;
      }
      if (candidates.length < BATCH_CANDIDATES_PAGE) {
        return batch;
      }
    }
  }

  /** Move entries to another state in one transaction. */
  moveTo(ids: ReadonlyArray<string>, state: CacheEntryState, now: number, errorReason: string | null = null): void {
    this.database.transaction(() => {
      for (let i = 0; i < ids.length; i += IDS_PER_STATEMENT) {
        const chunk = ids.slice(i, i + IDS_PER_STATEMENT);
        this.database
          .prepare(
            `UPDATE cache_entries SET state = ?, state_changed_at = ?, error_reason = ? WHERE id IN (${chunk.map(() => '?').join(',')})`
          )
          .run(state, now, errorReason, ...chunk);
      }
    })();
  }

  /** Delete the rows of entries in one transaction. Their content files are removed by the caller, after. */
  remove(ids: ReadonlyArray<string>): void {
    this.database.transaction(() => {
      for (let i = 0; i < ids.length; i += IDS_PER_STATEMENT) {
        const chunk = ids.slice(i, i + IDS_PER_STATEMENT);
        this.database.prepare(`DELETE FROM cache_entries WHERE id IN (${chunk.map(() => '?').join(',')})`).run(...chunk);
      }
    })();
  }

  /**
   * Remove the entries of a state that changed state first, until `bytesToFree` bytes are freed. Rows are deleted by chunks
   * of `chunkSize`, and the event loop runs between two chunks. `onRemoved` removes the content files of each chunk.
   */
  async removeOldest(
    state: CacheEntryState,
    bytesToFree: number,
    chunkSize: number,
    onRemoved: (ids: Array<string>) => Promise<void>
  ): Promise<{ count: number; size: number }> {
    let count = 0;
    let size = 0;
    while (size < bytesToFree) {
      const rows = this.oldestChangedStatement.all(state, chunkSize);
      if (rows.length === 0) {
        break;
      }
      const ids: Array<string> = [];
      for (const row of rows) {
        if (size >= bytesToFree) {
          break;
        }
        ids.push(row.id);
        size += row.content_size;
      }
      this.remove(ids);
      count += ids.length;
      await onRemoved(ids);
      await yieldToEventLoop();
    }
    return { count, size };
  }

  /**
   * Content files without a row, left over by a crash or by a removal that failed: read from the content folder by chunks
   * of `chunkSize` names, with the event loop running in between. Listing a folder of a million files at once blocks it.
   * Files younger than `minAgeMs` are skipped: their row may not be inserted yet.
   */
  async findOrphanContent(contentFolder: string, chunkSize: number, minAgeMs: number): Promise<Array<string>> {
    const orphans: Array<string> = [];
    const candidates: Array<string> = [];
    const directory = await fs.opendir(contentFolder, { bufferSize: chunkSize });
    for await (const entry of directory) {
      if (!entry.isFile() || entry.name.endsWith('.tmp')) {
        continue;
      }
      candidates.push(entry.name);
      if (candidates.length >= chunkSize) {
        orphans.push(...(await this.keepOldWithoutRow(contentFolder, candidates.splice(0), minAgeMs)));
      }
    }
    orphans.push(...(await this.keepOldWithoutRow(contentFolder, candidates, minAgeMs)));
    return orphans;
  }

  private async keepOldWithoutRow(contentFolder: string, filenames: Array<string>, minAgeMs: number): Promise<Array<string>> {
    const withoutRow = filenames.filter(filename => !this.exists(filename));
    const now = Date.now();
    const orphans: Array<string> = [];
    for (const filename of withoutRow) {
      try {
        const stats = await fs.stat(path.join(contentFolder, filename));
        if (now - stats.mtimeMs >= minAgeMs) {
          orphans.push(filename);
        }
      } catch {
        // Removed in between: nothing to sweep
      }
    }
    await yieldToEventLoop();
    return orphans;
  }

  close(): void {
    this.database.close();
  }
}
