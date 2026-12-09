import { createHash, type Hash } from 'node:crypto';
import type { ReadStream } from 'node:fs';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { DateTime } from 'luxon';

import type { Instant } from '../../../shared/model/common/types';
import type {
  CacheContentEntry,
  CacheContentUpdateCommand,
  CacheMetadata,
  CacheMetadataDataSource,
  CacheSearchParam,
  CacheSearchResult,
  DataFolderType,
  FileCacheContent
} from '../../../shared/model/domain/engine.model';
import { MAX_CACHE_SEARCH_RESULTS, MAX_CACHE_SEARCH_TOTAL } from '../../../shared/model/domain/engine.model';
import type { ScopeType } from '../../../shared/model/domain/logs.model';

import type { CacheContentToSend, CacheSizeEvents } from '../../model/cache.service.model';
import type { CacheSize } from '../../model/engine.model';
import { CONTENT_FOLDER, METADATA_FOLDER } from '../../model/engine.model';
import type { ILogger } from '../../model/logger.model';
import DeferredPromise from '../deferred-promise';
import { loggerService } from '../logger/logger.service';
import TypedEventEmitter from '../typed-event-emitter';
import { determineContentTypeFromFilename, processCacheFileContent } from '../utils';
import type { CacheEntry } from './cache-metadata-store';
import CacheMetadataStore, { CACHE_DATABASE_FILE, generateCacheEntryId } from './cache-metadata-store';

const DEBOUNCED_LOG_S = 10_000;
const DEBOUNCED_SIZE_WARNING_S = 60_000;
// Content files without a row younger than this are kept by the sweep: their row may not be inserted yet
const ORPHAN_CONTENT_MIN_AGE_MS = 60_000;
// The sweep of the content files without a row runs at startup, then every hour
const SWEEP_INTERVAL_MS = 3_600_000;
// Size of the content of the entries sent together, whatever their number of elements: most norths read it in memory
const MAX_BATCH_CONTENT_SIZE = 32 * 1024 * 1024;
// Characters of a send error kept with each entry
export const MAX_ERROR_REASON_LENGTH = 1_000;
// Bytes read at the start and at the end of a content file to find the brackets of its JSON array
const ARRAY_BOUNDS_READ_SIZE = 4_096;
// Entries checked in parallel before a send
const CHECK_CONCURRENCY = 16;
// Retry the removals failing because a file is briefly locked (EBUSY, EPERM...), typically by an antivirus on Windows
const RM_OPTIONS = { force: true, maxRetries: 5, retryDelay: 100 };
// Entries removed at once by a cleanup (maximum size, retention, reset), and names of the content folder checked at once by the
// sweep: the event loop runs between two chunks. Larger chunks blocked it for more than 50 ms on a cache of a million entries
const REMOVAL_CHUNK_SIZE = 1_000;
const SWEEP_CHUNK_SIZE = 2_000;
// Content files removed in parallel
const FILE_REMOVAL_CONCURRENCY = 32;
const DATA_FOLDERS: ReadonlyArray<DataFolderType> = ['cache', 'error', 'archive'];
/** Share of its maximum size a full error or archive folder is reduced to (see `CacheService.enforceFolderMaxSize`) */
const FOLDER_CLEANUP_TARGET_RATIO = 0.9;

// Hash of the content kept in its metadata, to detect a content altered since it was cached (disk error, truncation after a
// power loss, manual edit)
const CONTENT_HASH_ALGORITHM = 'sha256';

const formatContentHash = (hash: Hash): string => `${CONTENT_HASH_ALGORITHM}:${hash.digest('hex')}`;

/**
 * Why a content does not match its metadata, or null when it does. The size is compared first: a truncated content is
 * detected without hashing it. Content cached without a hash (by an older version) is not checked: its size may not be exact.
 */
const findContentMismatch = async (
  metadata: CacheMetadata,
  size: number,
  computeHash: () => string | Promise<string>
): Promise<string | null> => {
  if (!metadata.contentHash) {
    return null;
  }
  if (size !== metadata.contentSize) {
    return `${size} bytes instead of ${metadata.contentSize}`;
  }
  const contentHash = await computeHash();
  return contentHash === metadata.contentHash ? null : `hash ${contentHash} instead of ${metadata.contentHash}`;
};

const toMetadata = (entry: CacheEntry): CacheMetadata => ({
  contentFile: entry.contentFile,
  contentSize: entry.contentSize,
  ...(entry.contentHash ? { contentHash: entry.contentHash } : {}),
  numberOfElement: entry.numberOfElement,
  createdAt: new Date(entry.createdAt).toISOString(),
  contentType: entry.contentType,
  dataSource: entry.dataSourceId !== null ? { id: entry.dataSourceId, name: entry.dataSourceName ?? '' } : null
});

const toCacheContent = (entry: CacheEntry): CacheContentEntry => ({
  filename: entry.id,
  metadata: toMetadata(entry),
  attempts: entry.attempts,
  lastAttemptAt: entry.lastAttemptAt !== null ? new Date(entry.lastAttemptAt).toISOString() : null,
  errorReason: entry.errorReason,
  transformerId: entry.transformerId
});

const parseInstant = (instant: Instant | undefined): number | null => {
  if (!instant) {
    return null;
  }
  const millis = Date.parse(instant);
  return Number.isNaN(millis) ? null : millis;
};

/**
 * The name of a cached content as a relative path that stays inside any folder it is put in (the object keys of the Amazon S3 and
 * Azure Blob norths): without `.` and `..` segments, a drive letter or a leading separator. Its sub-folders are kept (the folder
 * scanner and the file transformers keep those of the files they read), separated by `/` whatever the platform: `\` is a
 * separator on every platform, so that the same file gets the same key from Windows and Linux. Empty when nothing is left.
 */
export const normalizeContentFilename = (name: string): string =>
  name
    .replace(/^[a-zA-Z]:(?=[\\/])/, '')
    .split(/[\\/]/)
    .filter(segment => segment !== '' && segment !== '.' && segment !== '..')
    .join('/');

const yieldToEventLoop = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

/** Where the elements of a JSON array content are, from its first to its last byte (inclusive): `end < start` when empty */
interface ArrayBounds {
  start: number;
  end: number;
}

type EntryCheck = { status: 'ok'; bounds: ArrayBounds | null } | { status: 'missing' } | { status: 'altered'; reason: string };

const isWhitespace = (byte: number): boolean => byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09;

const isJsonArray = (content: Buffer): boolean => {
  try {
    return Array.isArray(JSON.parse(content.toString('utf-8')));
  } catch {
    return false;
  }
};

/**
 * The elements of a JSON array content, from its first bytes (`head`) and its last (`tail`, from `tailOffset`): between its
 * brackets, without the whitespace around them. Null when the content does not start with `[` and end with `]`, or has more
 * whitespace inside its brackets than was read.
 */
const findArrayBounds = (head: Buffer, tailOffset: number, tail: Buffer): ArrayBounds | null => {
  let open = 0;
  while (open < head.length && isWhitespace(head[open])) {
    open++;
  }
  let close = tail.length - 1;
  while (close >= 0 && isWhitespace(tail[close])) {
    close--;
  }
  if (open >= head.length || head[open] !== 0x5b || close < 0 || tail[close] !== 0x5d || tailOffset + close <= open) {
    return null;
  }
  const closeAt = tailOffset + close;
  let start = open + 1;
  while (start < head.length && start < closeAt && isWhitespace(head[start])) {
    start++;
  }
  if (start === closeAt) {
    return { start, end: start - 1 };
  }
  let end = close - 1;
  while (end >= 0 && isWhitespace(tail[end])) {
    end--;
  }
  // Whitespace beyond what was read: never in content written by OIBus
  if (start >= head.length || end < 0) {
    return null;
  }
  return { start, end: tailOffset + end };
};

/**
 * Read a content file once: its size, its hash, and its first and last bytes (where the brackets of a JSON array are)
 */
const readContent = async (filePath: string): Promise<{ size: number; hash: string; head: Buffer; tail: Buffer }> => {
  const hash = createHash(CONTENT_HASH_ALGORITHM);
  const headChunks: Array<Buffer> = [];
  let headLength = 0;
  let tail: Buffer = Buffer.alloc(0);
  let size = 0;
  for await (const chunk of createReadStream(filePath)) {
    const buffer = chunk as Buffer;
    hash.update(buffer);
    size += buffer.length;
    if (headLength < ARRAY_BOUNDS_READ_SIZE) {
      const part = buffer.subarray(0, ARRAY_BOUNDS_READ_SIZE - headLength);
      headChunks.push(part);
      headLength += part.length;
    }
    tail =
      buffer.length >= ARRAY_BOUNDS_READ_SIZE
        ? buffer.subarray(buffer.length - ARRAY_BOUNDS_READ_SIZE)
        : Buffer.concat([tail, buffer]).subarray(-ARRAY_BOUNDS_READ_SIZE);
  }
  return { size, hash: formatContentHash(hash), head: Buffer.concat(headChunks), tail };
};

/**
 * The content sent for a group of entries: their metadata for a single one, otherwise the sums of their elements and of the
 * size of the JSON array streamed, the other metadata of the oldest one
 */
const toContentToSend = (batch: ReadonlyArray<{ entry: CacheEntry; bounds: ArrayBounds | null }>): CacheContentToSend => {
  const filenames = batch.map(({ entry }) => entry.id);
  const head = toMetadata(batch[0].entry);
  if (batch.length === 1) {
    return { filenames, metadata: head };
  }
  const arrays = batch.map(({ bounds }) => bounds!);
  const parts = arrays.map(({ start, end }) => end - start + 1).filter(length => length > 0);
  const { contentHash: _contentHash, ...metadata } = head;
  return {
    filenames,
    arrays,
    metadata: {
      ...metadata,
      contentSize: 2 + parts.reduce((size, length) => size + length, 0) + Math.max(0, parts.length - 1),
      numberOfElement: batch.reduce((elements, { entry }) => elements + entry.numberOfElement, 0)
    }
  };
};

/**
 * Files (whatever they contain, even values transformed into a CSV file) are counted by the number of files trigger,
 * every other content type by the number of elements trigger.
 */
const isRawFile = (entry: CacheEntry): boolean => entry.contentType === 'file';

/**
 * The cache of a north: the content to send, and the content in error or archived. Each entry is a content file in the
 * content folder, and a row in the `metadata.db` database of the north, which holds its metadata and its state (cache, error
 * or archive). The row is what makes an entry exist: the content file is written before the row is inserted, and removed after
 * the row is deleted. A content file without a row (left over by a crash, or a removal that failed) is removed by a sweep.
 */
export default class CacheService {
  private logger: ILogger;
  private readonly _cacheFolder: string;
  private readonly contentFolder: string;
  private _store: CacheMetadataStore | null = null;
  // Set once the cache is deleted: its database must not be opened again
  private disposed = false;
  // The content files being written, whose row is not inserted yet: the sweep must not remove them, however old they are
  private readonly writing = new Set<string>();

  private updateCache$: DeferredPromise | null = null;
  private sweepInterval: NodeJS.Timeout | null = null;
  // The sweep running, if any: never two at once
  private sweepRun: Promise<void> | null = null;

  // Kept up to date with every change, instead of read from the database: computing them reads every row
  private queue = { count: 0, elements: 0, rawFiles: 0 };
  private entryCount: Record<DataFolderType, number> = { cache: 0, error: 0, archive: 0 };
  private cacheSize: CacheSize = { cache: 0, error: 0, archive: 0 };
  private _cacheSizeEventEmitter: TypedEventEmitter<CacheSizeEvents> = new TypedEventEmitter<CacheSizeEvents>();

  private cacheSizeWarningDebounceFlag = false;
  private cacheSizeWarningDebounceTimeout: NodeJS.Timeout | null = null;
  private cacheLogDebounceFlag = false;
  private cacheLogDebounceTimeout: NodeJS.Timeout | null = null;

  constructor(logger: ILogger, baseCacheFolder: string) {
    this.logger = logger;
    this._cacheFolder = path.resolve(baseCacheFolder);
    this.contentFolder = path.join(this._cacheFolder, CONTENT_FOLDER);
  }

  refreshLogger(scopeType: ScopeType, id: string, name: string): void {
    this.logger = loggerService.createChildLogger(scopeType, id, name);
  }

  get cacheFolder(): string {
    return this._cacheFolder;
  }

  /**
   * The database, opened on first use and closed by stop(). Not opened by the constructor: the cache folder is created
   * after the cache service, and a cache service built to test a connection is never used. Opened again after stop(): the
   * cache of a stopped connector is still searched, and its retention applied. Never opened again once the cache is deleted.
   */
  private get store(): CacheMetadataStore {
    if (this.disposed) {
      throw new Error(`The cache "${this._cacheFolder}" is deleted`);
    }
    if (!this._store) {
      this._store = new CacheMetadataStore(path.join(this._cacheFolder, CACHE_DATABASE_FILE));
      // Loaded on opening, not by start(): the retention also removes the content of a history query that is not started
      this.loadTotals(this._store);
    }
    return this._store;
  }

  async start(): Promise<void> {
    const lock = await this.acquireCacheLock();
    try {
      // Opens the database and loads the totals, unless already open: they are then kept up to date
      void this.store;
    } finally {
      this.releaseCacheLock(lock);
    }
    if (this.entryCount.error > 0) {
      this.logger.warn(`${this.entryCount.error} content errored`);
    }
    if (this.entryCount.archive > 0) {
      this.logger.debug(`${this.entryCount.archive} content archived`);
    }
    if (this.queue.count > 0) {
      this.logger.info(`${this.queue.count} content in cache`);
    } else {
      this.logger.debug('No content in cache');
    }
    // Publish the sizes so the metrics services pick up any pre-existing backlog
    this.cacheSizeEventEmitter.emit('cache-size', this.cacheSize);

    if (this.sweepInterval) {
      clearInterval(this.sweepInterval);
    }
    this.sweepInterval = setInterval(() => this.sweep(), SWEEP_INTERVAL_MS);
    // Not awaited: on a cache of a million entries, it takes seconds that the north does not need to wait for
    this.sweep();
  }

  stop(): void {
    this.cacheSizeWarningDebounceFlag = false;
    if (this.cacheSizeWarningDebounceTimeout) {
      clearTimeout(this.cacheSizeWarningDebounceTimeout);
      this.cacheSizeWarningDebounceTimeout = null;
    }
    this.cacheLogDebounceFlag = false;
    if (this.cacheLogDebounceTimeout) {
      clearTimeout(this.cacheLogDebounceTimeout);
      this.cacheLogDebounceTimeout = null;
    }
    if (this.sweepInterval) {
      clearInterval(this.sweepInterval);
      this.sweepInterval = null;
    }
    // A sweep still running stops at its next chunk: the next start sweeps again, without waiting for it
    this.sweepRun = null;
    this.cacheSizeEventEmitter.removeAllListeners();
    // Closed so that the folder of a deleted north can be removed (an open database cannot be removed on Windows)
    if (this._store) {
      this._store.close();
      this._store = null;
    }
  }

  /**
   * Stop the cache and never open its database again, before its folder is removed: an open database cannot be removed on
   * Windows, and a removal or search still running would open it again.
   */
  dispose(): void {
    this.stop();
    this.disposed = true;
  }

  private loadTotals(store: CacheMetadataStore): void {
    const totals = store.totals();
    this.queue = { count: totals.cache.count, elements: totals.cache.elements, rawFiles: totals.cache.rawFiles };
    this.cacheSize = { cache: totals.cache.size, error: totals.error.size, archive: totals.archive.size };
    this.entryCount = { cache: totals.cache.count, error: totals.error.count, archive: totals.archive.count };
  }

  /**
   * Remove the content files that have no row, left over by a write interrupted before its row was inserted (crash, failing
   * source stream, full disk) or by a removal whose file could not be deleted (file locked by an antivirus...). Nothing tracks
   * them: they are never sent nor counted in the cache size. Recent files are kept: their row may not be inserted yet.
   */
  private sweep(): Promise<void> {
    if (!this.sweepRun) {
      const run: Promise<void> = this.sweepContentFolder().finally(() => {
        // A restart may have started another sweep in between
        if (this.sweepRun === run) {
          this.sweepRun = null;
        }
      });
      this.sweepRun = run;
    }
    return this.sweepRun;
  }

  private async sweepContentFolder(): Promise<void> {
    let removedFiles = 0;
    let removedSize = 0;
    try {
      // Taken before any await: a stop in between must end the sweep, not open the database again
      const store = this.store;
      // Content cached by a previous version has its metadata in files of the cache folder, not in the database: until it is
      // converted, none of its content files has a row, and the sweep would remove all of them
      if (await this.legacyMetadataFolderExists()) {
        this.logger.warn(`The content folder "${this.contentFolder}" is not swept: it holds content cached by a previous version`);
        return;
      }
      if (this._store !== store) {
        return;
      }
      const directory = await fs.opendir(this.contentFolder, { bufferSize: SWEEP_CHUNK_SIZE });
      let names: Array<string> = [];
      const sweepChunk = async (): Promise<boolean> => {
        // Stopped in between: the database is closed, the next start sweeps again
        if (this._store !== store) {
          return false;
        }
        const withoutRow = names.filter(name => !this.writing.has(name) && !store.exists(name));
        names = [];
        const minModificationTime = Date.now() - ORPHAN_CONTENT_MIN_AGE_MS;
        for (const name of withoutRow) {
          const filePath = path.join(this.contentFolder, name);
          try {
            const fileStat = await fs.stat(filePath);
            // Checked again after the await: the write of this file may have started, or ended with its row, in between
            if (fileStat.mtimeMs > minModificationTime || this.writing.has(name) || this._store !== store || store.exists(name)) {
              continue;
            }
            await fs.rm(filePath, RM_OPTIONS);
            removedFiles++;
            removedSize += fileStat.size;
          } catch (error: unknown) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
              this.logger.debug(`Could not remove content file "${filePath}" without metadata: ${(error as Error).message}`);
            }
          }
        }
        await yieldToEventLoop();
        return true;
      };
      for await (const dirent of directory) {
        if (!dirent.isFile()) {
          continue;
        }
        names.push(dirent.name);
        // Leaving the loop closes the directory
        if (names.length >= SWEEP_CHUNK_SIZE && !(await sweepChunk())) {
          return;
        }
      }
      await sweepChunk();
    } catch (error: unknown) {
      this.logger.warn(`Could not sweep the content folder "${this.contentFolder}": ${(error as Error).message}`);
    }
    if (removedFiles > 0) {
      const removedSizeMB = Math.floor((removedSize / 1024 / 1024) * 100) / 100;
      this.logger.warn(`${removedFiles} content file(s) without metadata removed from the cache (${removedSizeMB} MB)`);
    }
  }

  private async legacyMetadataFolderExists(): Promise<boolean> {
    try {
      return (await fs.stat(path.join(this._cacheFolder, METADATA_FOLDER))).isDirectory();
    } catch {
      return false;
    }
  }

  private async waitCacheUpdateTasks(): Promise<void> {
    while (this.updateCache$) {
      await this.updateCache$.promise;
    }
  }

  /**
   * Wait for the cache update in progress, if any, and take the lock. The lock is taken right after checking it is free,
   * with no await in between: waiting then taking it in two steps let several callers wake up together and all run.
   */
  private async acquireCacheLock(): Promise<DeferredPromise> {
    while (this.updateCache$) {
      await this.updateCache$.promise;
    }
    this.updateCache$ = new DeferredPromise();
    return this.updateCache$;
  }

  private releaseCacheLock(lock: DeferredPromise): void {
    if (this.updateCache$ === lock) {
      this.updateCache$ = null;
    }
    lock.resolve();
  }

  /**
   * The next content to send, oldest first: the oldest entry in cache, grouped with the following entries of the same content
   * type and data source, up to `maxGroupCount` elements (0: no limit). A raw file, and content that is not a JSON array (the
   * OIAnalytics compact format...), is sent alone; an entry is never split across two sends. No file is rewritten: the content
   * of the entries is streamed as one JSON array by `createContentStream`.
   *
   * Each entry is checked first, outside the cache lock (a large file takes time to hash): an entry whose content file is gone
   * is removed, a content altered since it was cached (disk error, truncation after a power loss, manual edit) is moved to the
   * error state, kept for inspection, and passed to `onAltered`.
   */
  async getCacheContentToSend(
    maxGroupCount: number,
    onAltered: (metadata: CacheMetadata) => void = () => undefined
  ): Promise<CacheContentToSend | null> {
    while (true) {
      const candidates = await this.withCacheLock(() => this.store.nextBatch(maxGroupCount, MAX_BATCH_CONTENT_SIZE));
      if (candidates.length === 0) {
        return null;
      }
      const grouped = candidates.length > 1;
      const batch: Array<{ entry: CacheEntry; bounds: ArrayBounds | null }> = [];
      let complete = false;
      for (let i = 0; i < candidates.length && !complete; i += CHECK_CONCURRENCY) {
        const entries = candidates.slice(i, i + CHECK_CONCURRENCY);
        // Checked in parallel, used in order: the checks of the entries after one that ends the group are lost
        const checks = await Promise.all(entries.map(entry => this.checkEntry(entry, grouped)));
        for (let j = 0; j < entries.length; j++) {
          const entry = entries[j];
          const check = checks[j];
          if (check.status === 'missing') {
            await this.removeMissingEntry(entry);
          } else if (check.status === 'altered') {
            await this.moveAlteredEntry(entry, check.reason);
            onAltered(toMetadata(entry));
          } else if (check.bounds === null) {
            // Cannot be grouped: sent alone when first, otherwise next, to keep the sending order
            if (batch.length === 0) {
              batch.push({ entry, bounds: null });
            }
            complete = true;
            break;
          } else {
            batch.push({ entry, bounds: check.bounds });
          }
        }
      }
      if (batch.length > 0) {
        return toContentToSend(batch);
      }
    }
  }

  /**
   * Whether every entry of a content is still waiting to be sent. Checked before sending it again: an entry removed or moved
   * since (from the cache explorer...) would fail every send of its group.
   */
  isStillCached(content: CacheContentToSend): boolean {
    return content.filenames.every(filename => this.store.get(filename)?.state === 'cache');
  }

  /**
   * Record a failed send of a content, with its error, on each of its entries still in cache, and return the most attempts
   * of them. Counted as an attempt unless `counted` is false, in the database: the retries of a content that keeps failing
   * go on across restarts. The error is kept to its first {@link MAX_ERROR_REASON_LENGTH} characters: some carry a whole
   * response, and it is stored on every entry sent.
   */
  recordSendFailure(content: CacheContentToSend, error: string, counted = true): Promise<number> {
    const reason = error.length > MAX_ERROR_REASON_LENGTH ? `${error.slice(0, MAX_ERROR_REASON_LENGTH)}…` : error;
    return this.withCacheLock(() => this.store.recordAttempt(content.filenames, Date.now(), reason, counted));
  }

  /** Sending a missing content file fails like a network error: it would be retried forever, blocking the queue */
  private async removeMissingEntry(entry: CacheEntry): Promise<void> {
    this.logger.error(`Content file of cache entry "${entry.id}" (${entry.contentFile}) not found: removing it from the cache`);
    await this.withCacheLock(() => {
      const entries = this.entriesIn('cache', [entry.id]);
      this.store.remove(entries.map(({ id }) => id));
      this.countRemoved(entries);
    });
    this.cacheSizeEventEmitter.emit('cache-size', this.cacheSize);
  }

  /** Sending it would deliver wrong data, and retrying it would not help: kept in the error state for inspection */
  private async moveAlteredEntry(entry: CacheEntry, reason: string): Promise<void> {
    this.logger.error(`Content of cache entry "${entry.id}" does not match its metadata (${reason}): moving it to the error folder`);
    await this.withCacheLock(() => {
      const entries = this.entriesIn('cache', [entry.id]);
      this.store.moveTo(
        entries.map(({ id }) => id),
        'error',
        Date.now(),
        `Content does not match its metadata (${reason})`
      );
      this.countMoved(entries, 'error');
    });
    this.cacheSizeEventEmitter.emit('cache-size', this.cacheSize);
  }

  /**
   * The content to send, as one stream: the content file of a single entry, or the JSON arrays of several entries as one:
   * `[`, the elements of each array, separated by commas, `]`.
   */
  createContentStream(content: CacheContentToSend): Readable {
    if (content.filenames.length === 1) {
      return createReadStream(path.join(this.contentFolder, content.filenames[0]));
    }
    return Readable.from(this.streamArrays(content), { objectMode: false });
  }

  private async *streamArrays(content: CacheContentToSend): AsyncGenerator<Buffer> {
    yield Buffer.from('[');
    let separator = false;
    for (let i = 0; i < content.filenames.length; i++) {
      // Where the elements are, found when the entry was checked: content files are never rewritten
      const bounds = content.arrays![i];
      if (bounds.end < bounds.start) {
        continue;
      }
      if (separator) {
        yield Buffer.from(',');
      }
      for await (const chunk of createReadStream(path.join(this.contentFolder, content.filenames[i]), bounds)) {
        yield chunk as Buffer;
      }
      separator = true;
    }
    yield Buffer.from(']');
  }

  /**
   * Check an entry about to be sent, reading its content file once: whether it is there and matches its metadata (size, then
   * hash), and, for an entry to group with others, where the elements of its JSON array are (null when it cannot be grouped).
   * A content that cannot be read for now (locked...) is sent alone: the send reports and retries the error.
   */
  private async checkEntry(entry: CacheEntry, grouped: boolean): Promise<EntryCheck> {
    const contentPath = path.join(this.contentFolder, entry.id);
    const groupable = grouped && !isRawFile(entry);
    try {
      if (!entry.contentHash) {
        if (!groupable) {
          await fs.stat(contentPath);
          return { status: 'ok', bounds: null };
        }
        // Without a hash (cached by a previous version), only a content that parses is grouped: a truncated one would make
        // the whole group invalid. Its size is bounded by the size of a group
        const content = await fs.readFile(contentPath);
        return { status: 'ok', bounds: isJsonArray(content) ? findArrayBounds(content, 0, content) : null };
      }
      const { size, hash, head, tail } = await readContent(contentPath);
      const mismatch = await findContentMismatch(toMetadata(entry), size, () => hash);
      if (mismatch) {
        return { status: 'altered', reason: mismatch };
      }
      return { status: 'ok', bounds: groupable ? findArrayBounds(head, size - tail.length, tail) : null };
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { status: 'missing' };
      }
      this.logger.debug(`Could not check the content of cache entry "${entry.id}": ${(error as Error).message}`);
      return { status: 'ok', bounds: null };
    }
  }

  private async withCacheLock<T>(run: () => T): Promise<T> {
    const lock = await this.acquireCacheLock();
    try {
      return run();
    } finally {
      this.releaseCacheLock(lock);
    }
  }

  /** The number of contents waiting to be sent, and the creation time of the oldest one */
  getQueueState(): { contents: number; oldestCreatedAt: Instant | null } {
    if (this.queue.count === 0) {
      return { contents: 0, oldestCreatedAt: null };
    }
    const oldest = this.store.oldest('cache');
    return { contents: this.queue.count, oldestCreatedAt: oldest ? new Date(oldest.createdAt).toISOString() : null };
  }

  getNumberOfElementsInQueue(): number {
    return this.queue.elements;
  }

  getNumberOfRawFilesInQueue(): number {
    return this.queue.rawFiles;
  }

  /** Empty once nothing is left to send (a finished history query stops its north). */
  cacheIsEmpty(): boolean {
    return this.queue.count === 0;
  }

  cacheIsFull(maxSize: number): boolean {
    if (maxSize === 0) {
      return false;
    }
    // Only the cache counts: the error and archive have their own limits (see enforceFolderMaxSize)
    const totalSize = this.cacheSize.cache;
    const full = totalSize >= maxSize * 1024 * 1024;
    if (full && !this.cacheSizeWarningDebounceFlag) {
      const sizeMB = Math.floor((totalSize / 1024 / 1024) * 100) / 100;
      this.logger.warn(
        `North cache is exceeding the maximum allowed size (${sizeMB} MB >= ${maxSize} MB). Values will be discarded until cache is emptied.`
      );
      this.cacheSizeWarningDebounceFlag = true;
      if (this.cacheSizeWarningDebounceTimeout) {
        clearTimeout(this.cacheSizeWarningDebounceTimeout);
        this.cacheSizeWarningDebounceTimeout = null;
      }
      this.cacheSizeWarningDebounceTimeout = setTimeout(() => {
        this.cacheSizeWarningDebounceFlag = false;
      }, DEBOUNCED_SIZE_WARNING_S);
    }
    return full;
  }

  async searchCacheContent(searchParams: CacheSearchParam): Promise<Omit<CacheSearchResult, 'metrics'>> {
    await this.waitCacheUpdateTasks();
    const requested = searchParams.maxNumberOfFilesReturned;
    const search = {
      nameContains: searchParams.nameContains || null,
      createdFrom: parseInstant(searchParams.start),
      createdTo: parseInstant(searchParams.end),
      // Capped whatever the request asks: the rows are read synchronously, and sent and shown at once
      limit: requested > 0 ? Math.min(Math.floor(requested), MAX_CACHE_SEARCH_RESULTS) : MAX_CACHE_SEARCH_RESULTS
    };
    return {
      searchDate: DateTime.now().toUTC().toISO(),
      cache: this.store.search('cache', search).map(toCacheContent),
      error: this.store.search('error', search).map(toCacheContent),
      archive: this.store.search('archive', search).map(toCacheContent),
      totals: {
        cache: this.store.countSearch('cache', search, MAX_CACHE_SEARCH_TOTAL),
        error: this.store.countSearch('error', search, MAX_CACHE_SEARCH_TOTAL),
        archive: this.store.countSearch('archive', search, MAX_CACHE_SEARCH_TOTAL)
      }
    };
  }

  async getFileFromCache(folder: DataFolderType, filename: string): Promise<FileCacheContent> {
    const contentPath = path.resolve(this.contentFolder, filename);
    try {
      // The filename comes from the API: it must name an entry of this cache, never another file
      const entry = path.dirname(contentPath) === this.contentFolder ? this.store.get(filename) : null;
      if (!entry || entry.state !== folder) {
        throw new Error(`not found in ${folder}`);
      }
      const result = await processCacheFileContent(createReadStream(contentPath));
      return {
        content: result.content,
        contentFilename: entry.contentFile,
        totalSize: entry.contentSize,
        truncated: result.truncated,
        contentType: determineContentTypeFromFilename(entry.contentFile)
      };
    } catch (error: unknown) {
      throw new Error(`Error while reading file "${contentPath}": ${(error as Error).message}`);
    }
  }

  async updateCacheContent(updateCommand: CacheContentUpdateCommand): Promise<void> {
    const lock = await this.acquireCacheLock();
    try {
      for (const folder of DATA_FOLDERS) {
        await this.removeEntries(this.entriesIn(folder, updateCommand[folder].remove));
      }
      for (const folder of DATA_FOLDERS) {
        for (const to of DATA_FOLDERS) {
          const filenames = updateCommand[folder].move.filter(operation => operation.to === to).map(operation => operation.filename);
          this.moveEntries(this.entriesIn(folder, filenames), to);
        }
      }
    } finally {
      // Always release: an unreleased lock blocks getCacheContentToSend forever and the north stops sending
      this.releaseCacheLock(lock);
    }
    this.cacheSizeEventEmitter.emit('cache-size', this.cacheSize);
  }

  /** The entries with these ids that are in a state. Others are logged and ignored. */
  private entriesIn(state: DataFolderType, ids: ReadonlyArray<string>): Array<CacheEntry> {
    const entries: Array<CacheEntry> = [];
    for (const id of ids) {
      const entry = this.store.get(id);
      if (entry?.state === state) {
        entries.push(entry);
      } else {
        this.logger.debug(`Cache entry "${id}" not found in ${state}`);
      }
    }
    return entries;
  }

  private moveEntries(entries: Array<CacheEntry>, to: DataFolderType): void {
    if (entries.length === 0) {
      return;
    }
    this.store.moveTo(
      entries.map(entry => entry.id),
      to,
      Date.now()
    );
    this.countMoved(entries, to);
    for (const entry of entries) {
      this.logger.trace(`File "${entry.id}" moved from ${entry.state} to ${to}`);
    }
  }

  private async removeEntries(entries: Array<CacheEntry>): Promise<void> {
    if (entries.length === 0) {
      return;
    }
    this.store.remove(entries.map(entry => entry.id));
    this.countRemoved(entries);
    await this.removeContentFiles(entries.map(entry => entry.id));
    for (const entry of entries) {
      this.logger.trace(`File "${entry.id}" removed from ${entry.state}`);
    }
  }

  /**
   * Remove the content files of entries whose rows are deleted. A file that cannot be removed (locked by an antivirus...) is
   * left to the sweep: without its row, it is never sent again.
   */
  private async removeContentFiles(ids: ReadonlyArray<string>): Promise<void> {
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < ids.length) {
        const filePath = path.join(this.contentFolder, ids[next++]);
        try {
          await fs.rm(filePath, RM_OPTIONS);
        } catch (error: unknown) {
          this.logger.debug(`Could not remove file "${filePath}", it will be removed by the next sweep: ${(error as Error).message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(FILE_REMOVAL_CONCURRENCY, ids.length) }, worker));
  }

  async addCacheContent(
    output: Buffer | ReadStream | Readable,
    details: {
      contentFilename?: string;
      numberOfElement?: number;
      contentType: string;
      dataSource?: CacheMetadataDataSource | null;
      // The transformer that produced the content
      transformerId?: string | null;
    }
  ): Promise<void> {
    const id = generateCacheEntryId();
    const contentPath = path.join(this.contentFolder, id);

    // Size and hash computed while writing: no second read of the content
    let contentSize: number;
    const hash = createHash(CONTENT_HASH_ALGORITHM);
    let entry: CacheEntry;
    // A stream may pause for longer than the sweep waits before removing a file without a row
    this.writing.add(id);
    try {
      if (Buffer.isBuffer(output)) {
        await fs.writeFile(contentPath, output, { flag: 'w' });
        contentSize = output.length;
        hash.update(output);
      } else {
        let bytes = 0;
        const counter = new Transform({
          transform(chunk: Buffer, _enc, cb) {
            bytes += chunk.length;
            hash.update(chunk);
            cb(null, chunk);
          }
        });
        await pipeline(output, counter, createWriteStream(contentPath, { flags: 'w' }));
        contentSize = bytes;
      }

      const now = Date.now();
      entry = {
        id,
        state: 'cache',
        contentFile: normalizeContentFilename(details.contentFilename ?? '') || `${id}.json`,
        contentSize,
        contentHash: formatContentHash(hash),
        contentType: details.contentType,
        numberOfElement: details.numberOfElement || 0,
        createdAt: now,
        stateChangedAt: now,
        dataSourceId: details.dataSource?.id ?? null,
        dataSourceName: details.dataSource?.name ?? null,
        errorReason: null,
        attempts: 0,
        lastAttemptAt: null,
        transformerId: details.transformerId ?? null
      };
      // The row is what makes the entry exist: inserted last, once the content is complete
      this.store.insert(entry);
    } catch (error: unknown) {
      // Do not leave a partial content file behind: without its row, nothing would ever send it
      await fs.rm(contentPath, RM_OPTIONS).catch(() => undefined);
      throw error;
    } finally {
      this.writing.delete(id);
    }
    this.countAdded(entry);
    this.cacheSizeEventEmitter.emit('cache-size', this.cacheSize);
    // Cumulative counter of all content ever cached — the delta is this file's size.
    this.cacheSizeEventEmitter.emit('cache-content-size', contentSize);
    this.logger.trace(`File "${id}" added to cache`);
    this.logCacheState(entry);
  }

  /**
   * When the error or archive folder exceeds `maxSize` (in MB, 0 means no limit), remove the entries moved there first until
   * it is back under {@link FOLDER_CLEANUP_TARGET_RATIO} of the limit. Freeing more than strictly needed avoids a cleanup on
   * every entry moved into a full folder.
   */
  async enforceFolderMaxSize(folder: 'error' | 'archive', maxSize: number): Promise<void> {
    if (maxSize <= 0 || this.cacheSize[folder] <= maxSize * 1024 * 1024) {
      return;
    }
    const target = maxSize * 1024 * 1024 * FOLDER_CLEANUP_TARGET_RATIO;
    const lock = await this.acquireCacheLock();
    let removed = 0;
    try {
      while (this.cacheSize[folder] > target) {
        const entries: Array<CacheEntry> = [];
        let size = this.cacheSize[folder];
        for (const entry of this.store.oldestChanged(folder, Number.MAX_SAFE_INTEGER, REMOVAL_CHUNK_SIZE)) {
          if (size <= target) {
            break;
          }
          entries.push(entry);
          size -= entry.contentSize;
        }
        if (entries.length === 0) {
          break;
        }
        await this.removeEntries(entries);
        removed += entries.length;
        await yieldToEventLoop();
      }
    } catch (error: unknown) {
      // Called after a content is sent or moved: a failing cleanup must not fail it
      this.logger.error(`Could not reduce the size of the ${folder} folder: ${(error as Error).message}`);
    } finally {
      this.releaseCacheLock(lock);
    }
    if (removed > 0) {
      this.logger.warn(`${removed} file(s) removed from the ${folder} folder to keep it under ${maxSize} MB`);
      this.cacheSizeEventEmitter.emit('cache-size', this.cacheSize);
    }
  }

  /** Remove the entries moved to the error or archive folder more than `retentionDuration` hours ago (0: kept forever). */
  async removeExpiredContent(folder: 'error' | 'archive', retentionDuration: number): Promise<void> {
    if (retentionDuration <= 0) {
      return;
    }
    const expiredBefore = Date.now() - retentionDuration * 3_600_000;
    const removed = await this.removeByChunks(folder, () => this.store.oldestChanged(folder, expiredBefore, REMOVAL_CHUNK_SIZE));
    if (removed > 0) {
      this.logger.debug(`${removed} file(s) removed from the ${folder} folder after ${retentionDuration} hour(s)`);
      this.cacheSizeEventEmitter.emit('cache-size', this.cacheSize);
    }
  }

  /** Empty the cache, the error and the archive folders. Entries added while it runs are kept. */
  async removeAllCacheContent(): Promise<void> {
    const createdBefore = Date.now();
    for (const folder of DATA_FOLDERS) {
      await this.removeByChunks(folder, () => this.store.oldestCreated(folder, createdBefore, REMOVAL_CHUNK_SIZE));
    }
    this.cacheSizeEventEmitter.emit('cache-size', this.cacheSize);
  }

  /** Remove the entries `select` returns, chunk by chunk until it returns none, and return how many were removed. */
  private async removeByChunks(state: DataFolderType, select: () => Array<CacheEntry>): Promise<number> {
    const lock = await this.acquireCacheLock();
    let removed = 0;
    try {
      for (let entries = select(); entries.length > 0; entries = select()) {
        await this.removeEntries(entries);
        removed += entries.length;
        await yieldToEventLoop();
      }
    } catch (error: unknown) {
      this.logger.error(`Could not remove the content of the ${state} folder: ${(error as Error).message}`);
    } finally {
      this.releaseCacheLock(lock);
    }
    return removed;
  }

  get cacheSizeEventEmitter(): TypedEventEmitter<CacheSizeEvents> {
    return this._cacheSizeEventEmitter;
  }

  /** Snapshot of the current cache/error/archive sizes — the authoritative gauge source. */
  getCacheContentSizes(): CacheSize {
    return { ...this.cacheSize };
  }

  private countAdded(entry: CacheEntry): void {
    this.cacheSize[entry.state] += entry.contentSize;
    this.entryCount[entry.state]++;
    if (entry.state === 'cache') {
      this.queue.count++;
      if (isRawFile(entry)) {
        this.queue.rawFiles++;
      } else {
        this.queue.elements += entry.numberOfElement;
      }
    }
  }

  private countRemoved(entries: ReadonlyArray<CacheEntry>): void {
    for (const entry of entries) {
      this.cacheSize[entry.state] -= entry.contentSize;
      this.entryCount[entry.state]--;
      if (entry.state === 'cache') {
        this.queue.count--;
        if (isRawFile(entry)) {
          this.queue.rawFiles--;
        } else {
          this.queue.elements -= entry.numberOfElement;
        }
      }
    }
  }

  private countMoved(entries: ReadonlyArray<CacheEntry>, to: DataFolderType): void {
    this.countRemoved(entries);
    for (const entry of entries) {
      this.countAdded({ ...entry, state: to });
    }
  }

  private logCacheState(entry: CacheEntry): void {
    // Debounce logging to prevent verbose output during heavy data loads
    if (this.cacheLogDebounceFlag) {
      return;
    }

    const cacheSnapshot = {
      cacheSizeBytes: this.cacheSize.cache,
      errorSizeBytes: this.cacheSize.error,
      archiveSizeBytes: this.cacheSize.archive,
      queuedElements: this.getNumberOfElementsInQueue(),
      queuedRawFiles: this.getNumberOfRawFilesInQueue()
    };

    const cacheSizeMB = Math.floor((cacheSnapshot.cacheSizeBytes / 1024 / 1024) * 100) / 100;
    const errorSizeMB = Math.floor((cacheSnapshot.errorSizeBytes / 1024 / 1024) * 100) / 100;
    const archiveSizeMB = Math.floor((cacheSnapshot.archiveSizeBytes / 1024 / 1024) * 100) / 100;

    this.logger.debug(
      {
        cacheState: {
          ...cacheSnapshot,
          cacheSizeMB,
          errorSizeMB,
          archiveSizeMB
        },
        lastAddedContent: {
          contentType: entry.contentType,
          numberOfElement: entry.numberOfElement,
          contentSize: entry.contentSize
        }
      },
      `Cache updated: ${cacheSnapshot.queuedElements} element(s) and ${cacheSnapshot.queuedRawFiles} raw file(s) in queue. ` +
        `Cache: ${cacheSizeMB} MB, Error: ${errorSizeMB} MB, Archive: ${archiveSizeMB} MB`
    );

    // Set debounce flag and reset after 10 seconds
    this.cacheLogDebounceFlag = true;
    if (this.cacheLogDebounceTimeout) {
      clearTimeout(this.cacheLogDebounceTimeout);
    }
    this.cacheLogDebounceTimeout = setTimeout(() => {
      this.cacheLogDebounceFlag = false;
    }, DEBOUNCED_LOG_S);
  }
}
