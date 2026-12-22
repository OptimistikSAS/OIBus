import type { Database as DatabaseType, Statement } from 'better-sqlite3';
import Database from 'better-sqlite3';

import type { DataFolderType } from '../../../shared/model/domain/engine.model';

import { generateRandomId } from '../utils';

/**
 * A cache entry of a north, as stored in its `metadata.db`. Its content is the file named after its id, in the content
 * folder of the north. Its state is the folder it used to be in: cache (to send), error or archive.
 */
export interface CacheEntry {
  id: string;
  state: DataFolderType;
  contentFile: string;
  contentSize: number;
  contentType: string;
  numberOfElement: number;
  // Milliseconds since the epoch: the queue is sent in creation order
  createdAt: number;
  // Milliseconds since the epoch: errored and archived entries are kept for a retention duration from their move
  stateChangedAt: number;
  dataSourceId: string | null;
  dataSourceName: string | null;
  // Why the entry is in error, or the error of its last send attempt
  errorReason: string | null;
  // Failed send attempts since the entry was cached, or moved back to the cache
  attempts: number;
  // Milliseconds since the epoch, null before the first failed attempt
  lastAttemptAt: number | null;
  // The transformer that produced the content (whose transformation failed, for an input), null for content cached by a
  // previous version
  transformerId: string | null;
  // `output`: a content produced by a transformer, to send. `input`: a content whose transformation failed, kept to be
  // transformed again
  stage: CacheEntryStage;
}

export type CacheEntryStage = 'input' | 'output';

/**
 * What the entries of one state hold. Raw files are counted apart from the elements of the other content types. The inputs
 * (see `CacheEntryStage`) are in the count and the size, and counted apart: they hold no element to send.
 */
export interface CacheStateTotals {
  count: number;
  size: number;
  elements: number;
  rawFiles: number;
  inputs: number;
}

export interface CacheEntrySearch {
  nameContains: string | null;
  createdFrom: number | null;
  createdTo: number | null;
  // 0: no limit
  limit: number;
}

type SearchParameters = [
  DataFolderType,
  string | null,
  string | null,
  string | null,
  number | null,
  number | null,
  number | null,
  number | null
];
// The name searched is the one the cache explorer shows (the content file), or the id of the entry
const SEARCH_CONDITION = `state = ? AND (? IS NULL OR instr(upper(content_file), upper(?)) > 0 OR instr(upper(id), upper(?)) > 0)
         AND (? IS NULL OR created_at >= ?) AND (? IS NULL OR created_at <= ?)`;

interface CacheEntryRow {
  id: string;
  state: DataFolderType;
  content_file: string;
  content_size: number;
  content_type: string;
  number_of_element: number;
  created_at: number;
  state_changed_at: number;
  data_source_id: string | null;
  data_source_name: string | null;
  error_reason: string | null;
  attempts: number;
  last_attempt_at: number | null;
  transformer_id: string | null;
  stage: CacheEntryStage;
}

export const CACHE_DATABASE_FILE = 'metadata.db';
const DATA_FOLDERS: ReadonlyArray<DataFolderType> = ['cache', 'error', 'archive'];
// Rows read at once when building a batch: enough for most batches, small enough to stop early. Each page goes on from the
// last row of the previous one (keyset): with OFFSET, each page read again every row before it
const BATCH_CANDIDATES_PAGE = 500;
// SQLite limits the number of parameters of a statement: ids are updated or deleted by chunks
const IDS_PER_STATEMENT = 500;

const searchParameters = (state: DataFolderType, search: CacheEntrySearch): SearchParameters => [
  state,
  search.nameContains,
  search.nameContains,
  search.nameContains,
  search.createdFrom,
  search.createdFrom,
  search.createdTo,
  search.createdTo
];

const toEntry = (row: CacheEntryRow): CacheEntry => ({
  id: row.id,
  state: row.state,
  contentFile: row.content_file,
  contentSize: row.content_size,
  contentType: row.content_type,
  numberOfElement: row.number_of_element,
  createdAt: row.created_at,
  stateChangedAt: row.state_changed_at,
  dataSourceId: row.data_source_id,
  dataSourceName: row.data_source_name,
  errorReason: row.error_reason,
  attempts: row.attempts,
  lastAttemptAt: row.last_attempt_at,
  transformerId: row.transformer_id,
  stage: row.stage
});

/**
 * Id of a new cache entry, also the name of its content file: the creation time in base 36, then random characters. Ids
 * sort in creation order, so rows inserted and removed together sit on the same pages of the table: with random ids, removing
 * 1,000 rows wrote about 1,000 pages and blocked the event loop for tens of milliseconds.
 */
export const generateCacheEntryId = (): string => `${Date.now().toString(36).padStart(9, '0')}${generateRandomId(7)}`;

/**
 * The metadata of the cache entries of one north, in its own SQLite database. A row is what makes an entry exist: its
 * content file is written before the row is inserted, and removed after the row is deleted. Every method is synchronous:
 * callers working on many rows go by chunks, and let the event loop run in between.
 */
export default class CacheMetadataStore {
  private readonly database: DatabaseType;
  private readonly insertStatement: Statement<[CacheEntry]>;
  private readonly insertSourceStatement: Statement<[string, string]>;
  private readonly getStatement: Statement<[string], CacheEntryRow>;
  private readonly getSourceStatement: Statement<[string], { source: string }>;
  private readonly totalsStatement: Statement<
    [],
    { state: DataFolderType; stage: CacheEntryStage; raw: number; count: number; size: number; elements: number }
  >;
  private readonly oldestStatement: Statement<[CacheEntryStage], CacheEntryRow>;
  private readonly candidatesStatement: Statement<[string, string | null, number, string, number], CacheEntryRow>;
  private readonly oldestChangedStatement: Statement<[DataFolderType, number, number], CacheEntryRow>;
  private readonly oldestCreatedStatement: Statement<[DataFolderType, number, number], CacheEntryRow>;
  private readonly searchStatement: Statement<[...SearchParameters, number], CacheEntryRow>;
  private readonly searchCountStatement: Statement<[...SearchParameters, number], { count: number }>;

  /** Opens the database of a north, created by its migrations (see `migrateNorthCache`) */
  constructor(databasePath: string) {
    this.database = new Database(databasePath, { fileMustExist: true });
    // Same settings as logs.db and metrics.db: a process crash loses nothing, a power cut may lose the last transactions
    this.database.pragma('journal_mode = WAL');
    this.database.pragma('synchronous = NORMAL');
    this.insertStatement = this.database.prepare(
      `INSERT INTO cache_entries (id, state, content_file, content_size, content_type, number_of_element, created_at, state_changed_at,
         data_source_id, data_source_name, error_reason, attempts, last_attempt_at, transformer_id, stage)
       VALUES (@id, @state, @contentFile, @contentSize, @contentType, @numberOfElement, @createdAt, @stateChangedAt, @dataSourceId,
         @dataSourceName, @errorReason, @attempts, @lastAttemptAt, @transformerId, @stage)`
    );
    this.insertSourceStatement = this.database.prepare(`INSERT INTO cache_input_sources (id, source) VALUES (?, ?)`);
    this.getSourceStatement = this.database.prepare(`SELECT source FROM cache_input_sources WHERE id = ?`);
    this.getStatement = this.database.prepare(`SELECT * FROM cache_entries WHERE id = ?`);
    this.totalsStatement = this.database.prepare(
      `SELECT state, stage, content_type = 'file' AS raw, COUNT(*) AS count, COALESCE(SUM(content_size), 0) AS size,
         COALESCE(SUM(number_of_element), 0) AS elements
       FROM cache_entries GROUP BY state, stage, raw`
    );
    // Reads the index cache_entries_stage
    this.oldestStatement = this.database.prepare(
      `SELECT * FROM cache_entries WHERE state = 'cache' AND stage = ? ORDER BY created_at, id LIMIT 1`
    );
    // Reads the index cache_entries_batch: the entries of the other content types and data sources are not scanned
    this.candidatesStatement = this.database.prepare(
      `SELECT * FROM cache_entries WHERE state = 'cache' AND content_type = ? AND data_source_id IS ? AND (created_at, id) > (?, ?)
         AND stage = 'output'
       ORDER BY created_at, id LIMIT ?`
    );
    this.oldestChangedStatement = this.database.prepare(
      `SELECT * FROM cache_entries WHERE state = ? AND state_changed_at <= ? ORDER BY state_changed_at, id LIMIT ?`
    );
    this.oldestCreatedStatement = this.database.prepare(
      `SELECT * FROM cache_entries WHERE state = ? AND created_at <= ? ORDER BY created_at, id LIMIT ?`
    );
    this.searchStatement = this.database.prepare(`SELECT * FROM cache_entries WHERE ${SEARCH_CONDITION} ORDER BY created_at, id LIMIT ?`);
    this.searchCountStatement = this.database.prepare(
      `SELECT COUNT(*) AS count FROM (SELECT 1 FROM cache_entries WHERE ${SEARCH_CONDITION} LIMIT ?)`
    );
  }

  insert(entry: CacheEntry): void {
    this.insertStatement.run(entry);
  }

  /**
   * Insert an input (see `CacheEntryStage`) with its source, as JSON (see CacheMetadataSource): what its transformation
   * receives. The source holds every item of the south, up to several MB: kept in its own table, for the lookups of the
   * entries not to read it.
   */
  insertInput(entry: CacheEntry, source: string): void {
    this.database.transaction(() => {
      this.insertStatement.run(entry);
      this.insertSourceStatement.run(entry.id, source);
    })();
  }

  /** The source of an input (see `insertInput`), null for an output */
  getSource(id: string): string | null {
    return this.getSourceStatement.get(id)?.source ?? null;
  }

  /**
   * Insert entries and delete others in one transaction: the outputs of a transformation and the input they replace appear
   * and disappear together. The content files of the deleted entries are removed by the caller, after.
   */
  replace(entries: ReadonlyArray<CacheEntry>, removedIds: ReadonlyArray<string>): void {
    this.database.transaction(() => {
      for (const entry of entries) {
        this.insertStatement.run(entry);
      }
      this.deleteIds(removedIds);
    })();
  }

  /** Set why an entry in error is there, keeping when it was moved there */
  setErrorReason(id: string, errorReason: string): void {
    this.database.prepare(`UPDATE cache_entries SET error_reason = ? WHERE id = ? AND state = 'error'`).run(errorReason, id);
  }

  get(id: string): CacheEntry | null {
    const row = this.getStatement.get(id);
    return row ? toEntry(row) : null;
  }

  exists(id: string): boolean {
    return this.getStatement.get(id) !== undefined;
  }

  /** What the entries of each state hold. Reads every row: called once at startup, the cache service keeps them up to date. */
  totals(): Record<DataFolderType, CacheStateTotals> {
    const totals = {} as Record<DataFolderType, CacheStateTotals>;
    for (const state of DATA_FOLDERS) {
      totals[state] = { count: 0, size: 0, elements: 0, rawFiles: 0, inputs: 0 };
    }
    for (const row of this.totalsStatement.all()) {
      const stateTotals = totals[row.state];
      stateTotals.count += row.count;
      stateTotals.size += row.size;
      if (row.stage === 'input') {
        stateTotals.inputs += row.count;
      } else if (row.raw) {
        stateTotals.rawFiles += row.count;
      } else {
        stateTotals.elements += row.elements;
      }
    }
    return totals;
  }

  /**
   * The entry in cache of a stage created first: the next output to send, or the next input to transform (see
   * `CacheEntryStage`).
   */
  oldest(stage: CacheEntryStage): CacheEntry | null {
    const row = this.oldestStatement.get(stage);
    return row ? toEntry(row) : null;
  }

  /**
   * The next entries to send as one batch: the oldest entry in cache, with the following entries of the same content type
   * and data source while their elements add up to at most `maxElements` (0: no limit) and their content to at most `maxSize`
   * bytes. Raw files are sent alone, and so is an entry that fills a batch by itself. An entry is never split across two batches.
   */
  nextBatch(maxElements: number, maxSize: number): Array<CacheEntry> {
    const head = this.oldestStatement.get('output');
    if (!head) {
      return [];
    }
    if (head.content_type === 'file' || (maxElements > 0 && head.number_of_element >= maxElements)) {
      return [toEntry(head)];
    }
    // The head is in the batch even when bigger than maxSize: an entry is never split
    const batch: Array<CacheEntry> = [toEntry(head)];
    let elements = head.number_of_element;
    let size = head.content_size;
    let last = head;
    while (true) {
      const candidates = this.candidatesStatement.all(
        head.content_type,
        head.data_source_id,
        last.created_at,
        last.id,
        BATCH_CANDIDATES_PAGE
      );
      for (const candidate of candidates) {
        if ((maxElements > 0 && elements + candidate.number_of_element > maxElements) || size + candidate.content_size > maxSize) {
          return batch;
        }
        batch.push(toEntry(candidate));
        elements += candidate.number_of_element;
        size += candidate.content_size;
      }
      if (candidates.length < BATCH_CANDIDATES_PAGE) {
        return batch;
      }
      last = candidates[candidates.length - 1];
    }
  }

  /**
   * Move entries to another state in one transaction. Moved to error, an entry keeps the error of its last send attempt
   * unless `errorReason` is given; moved elsewhere, it has no error. Moved back to the cache, it is sent again from scratch:
   * its attempts start over.
   */
  moveTo(ids: ReadonlyArray<string>, state: DataFolderType, now: number, errorReason: string | null = null): void {
    const assignments =
      state === 'error'
        ? 'error_reason = COALESCE(?, error_reason)'
        : `error_reason = ?${state === 'cache' ? ', attempts = 0, last_attempt_at = NULL' : ''}`;
    this.database.transaction(() => {
      for (let i = 0; i < ids.length; i += IDS_PER_STATEMENT) {
        const chunk = ids.slice(i, i + IDS_PER_STATEMENT);
        this.database
          .prepare(
            `UPDATE cache_entries SET state = ?, state_changed_at = ?, ${assignments} WHERE id IN (${chunk.map(() => '?').join(',')})`
          )
          .run(state, now, state === 'error' ? errorReason : null, ...chunk);
      }
    })();
  }

  /**
   * Record a failed send of entries in cache, with its error, in one transaction: counted as an attempt unless `counted` is
   * false. Returns the most attempts of these entries: those sent together fail together, but some may have failed before
   * with other entries.
   */
  recordAttempt(ids: ReadonlyArray<string>, now: number, error: string, counted = true): number {
    return this.database.transaction(() => {
      let attempts = 0;
      for (let i = 0; i < ids.length; i += IDS_PER_STATEMENT) {
        const chunk = ids.slice(i, i + IDS_PER_STATEMENT);
        const placeholders = chunk.map(() => '?').join(',');
        this.database
          .prepare(
            `UPDATE cache_entries SET attempts = attempts + ?, last_attempt_at = ?, error_reason = ?
             WHERE state = 'cache' AND id IN (${placeholders})`
          )
          .run(counted ? 1 : 0, now, error, ...chunk);
        const row = this.database
          .prepare(`SELECT MAX(attempts) AS attempts FROM cache_entries WHERE state = 'cache' AND id IN (${placeholders})`)
          .get(...chunk) as { attempts: number | null };
        attempts = Math.max(attempts, row.attempts ?? 0);
      }
      return attempts;
    })();
  }

  /** Set the size of the content of entries, in one transaction */
  setContentSizes(sizes: ReadonlyArray<{ id: string; size: number }>): void {
    const statement = this.database.prepare(`UPDATE cache_entries SET content_size = ? WHERE id = ?`);
    this.database.transaction(() => {
      for (const { id, size } of sizes) {
        statement.run(size, id);
      }
    })();
  }

  /** Delete the rows of entries in one transaction. Their content files are removed by the caller, after. */
  remove(ids: ReadonlyArray<string>): void {
    this.database.transaction(() => this.deleteIds(ids))();
  }

  /** At most `limit` entries of a state that changed state at or before `changedBefore`, the first changed first. */
  oldestChanged(state: DataFolderType, changedBefore: number, limit: number): Array<CacheEntry> {
    return this.oldestChangedStatement.all(state, changedBefore, limit).map(toEntry);
  }

  /** At most `limit` entries of a state created at or before `createdBefore`, the first created first. */
  oldestCreated(state: DataFolderType, createdBefore: number, limit: number): Array<CacheEntry> {
    return this.oldestCreatedStatement.all(state, createdBefore, limit).map(toEntry);
  }

  /** Entries of a state whose id contains a text (case ignored) and created in a range, the first created first. */
  search(state: DataFolderType, search: CacheEntrySearch): Array<CacheEntry> {
    return this.searchStatement.all(...searchParameters(state, search), search.limit > 0 ? search.limit : -1).map(toEntry);
  }

  /**
   * The number of entries of a state a search matches, whatever its limit, counted up to `max`: the count reads every row it
   * counts, synchronously.
   */
  countSearch(state: DataFolderType, search: CacheEntrySearch, max: number): number {
    return this.searchCountStatement.get(...searchParameters(state, search), max)!.count;
  }

  close(): void {
    this.database.close();
  }

  private deleteIds(ids: ReadonlyArray<string>): void {
    for (let i = 0; i < ids.length; i += IDS_PER_STATEMENT) {
      const chunk = ids.slice(i, i + IDS_PER_STATEMENT);
      const placeholders = chunk.map(() => '?').join(',');
      this.database.prepare(`DELETE FROM cache_entries WHERE id IN (${placeholders})`).run(...chunk);
      this.database.prepare(`DELETE FROM cache_input_sources WHERE id IN (${placeholders})`).run(...chunk);
    }
  }
}
