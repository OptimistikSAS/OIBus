import fs from 'node:fs/promises';
import path from 'node:path';

import type { Knex } from 'knex';

import { CACHE_ENTRIES_TABLE } from './v4.0.0';

const STATES = ['cache', 'error', 'archive'] as const;
type State = (typeof STATES)[number];

const METADATA_FOLDER = 'metadata';
const CONTENT_FOLDER = 'content';
const PENDING_REMOVALS_FILE = 'pending-removals.json';
const TEMPORARY_FILE_SUFFIX = '.tmp';
// Metadata files read at once, their rows inserted in one transaction
const CHUNK_SIZE = 1_000;
// Files read, moved or removed in parallel
const CONCURRENCY = 32;
// SQLite limits the number of rows of a compound select
const ROWS_PER_INSERT = 50;
// Content read to rebuild an entry whose metadata cannot be read: a larger one is rebuilt as a raw file
const REBUILD_PARSE_MAX_SIZE = 32 * 1024 * 1024;
// Length of the creation time in base 36 that starts each id
const TIME_ID_LENGTH = 9;
// A file briefly locked (by an antivirus on Windows) is moved again after a delay
const MOVE_RETRIES = 5;
const MOVE_RETRY_DELAY_MS = 100;
const RM_OPTIONS = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };

/**
 * Files are moved and rows inserted chunk by chunk, committed as they go: in a transaction, a failure would roll back the
 * rows of files already moved
 */
export const config = { transaction: false };

/** The cache of a north, or of the north of a history query, in the three folders of the previous versions */
interface NorthCache {
  folders: Record<State, string>;
  // The error/<name> and archive/<name> folders, error/history-<id> as a whole for a history query
  legacyRoots: Array<string>;
}

interface LegacyMetadata {
  contentFile: string;
  contentSize?: number;
  contentHash?: string;
  numberOfElement?: number;
  createdAt?: string;
  contentType: string;
  dataSource?: { id: string; name: string } | null;
}

interface CacheEntryRow {
  id: string;
  state: State;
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

interface ImportResult {
  imported: number;
  rebuilt: number;
  withoutContent: number;
  removed: number;
  failures: Array<string>;
}

/**
 * Imports the content cached by the previous versions into this metadata.db, and moves it into the single content folder of
 * the cache:
 *  - before, each content had a metadata file, and the cached, errored and archived content were in three folders:
 *    `cache/<name>/`, `error/<name>/` and `archive/<name>/`, each with a `metadata` and a `content` folder
 *  - now, the metadata of the three states are rows of `cache/<name>/metadata.db`, the content files being in
 *    `cache/<name>/content/`
 *
 * The entries that could not be removed before (`pending-removals.json`) are removed. An entry whose metadata cannot be read
 * is rebuilt from its content, kept for inspection: in the error state when it was in the cache (to be checked before it is
 * sent again), in its state otherwise. Metadata without content is removed. The `metadata` folder and the `error/<name>` and
 * `archive/<name>` folders are removed once imported: their content files without metadata were never sent, and the cache
 * removes those left in its content folder.
 *
 * Each entry gets a new id, also the name of its content file: its creation time in base 36, then its previous id. Like the
 * ids of the new entries, they sort in creation order.
 *
 * An entry that cannot be imported (a file locked, a full disk) is left where it is, with the previous structure: the
 * migration fails, and is not recorded. It runs again at the next start of the north, and imports what is left: a content
 * file already moved is found under its new id, and a row already inserted is kept. In between, the north sends what is
 * imported.
 */
export async function up(knex: Knex): Promise<void> {
  const cache = northCacheOf((knex.client.config.connection as { filename: string }).filename);
  if (!cache) {
    return;
  }
  const result = await importNorthCache(knex, cache);
  if (!result) {
    return;
  }
  console.info(
    `Cache "${cache.folders.cache}" imported into its metadata.db: ${result.imported} entries, of which ${result.rebuilt} rebuilt ` +
      `from their content; ${result.withoutContent} without content and ${result.removed} pending removals removed`
  );
  if (result.failures.length > 0) {
    throw new Error(
      `${result.failures.length} entries of the cache "${cache.folders.cache}" could not be imported, the next start imports them ` +
        `(first error: ${result.failures[0]})`
    );
  }
}

export async function down(): Promise<void> {
  return;
}

/**
 * The folders of the previous versions for the cache holding this database: `<data>/cache/north-<id>/metadata.db`, or
 * `<data>/cache/history-<id>/north/metadata.db`. Null for a database elsewhere: nothing to import.
 */
function northCacheOf(databasePath: string): NorthCache | null {
  const cacheFolder = path.dirname(path.resolve(databasePath));
  const parent = path.dirname(cacheFolder);
  let parts: Array<string>;
  let cacheRoot: string;
  if (path.basename(cacheFolder) === 'north' && path.basename(parent).startsWith('history-')) {
    parts = [path.basename(parent), 'north'];
    cacheRoot = path.dirname(parent);
  } else if (path.basename(cacheFolder).startsWith('north-')) {
    parts = [path.basename(cacheFolder)];
    cacheRoot = parent;
  } else {
    return null;
  }
  if (path.basename(cacheRoot) !== 'cache') {
    return null;
  }
  const dataFolder = path.dirname(cacheRoot);
  return {
    folders: {
      cache: cacheFolder,
      error: path.join(dataFolder, 'error', ...parts),
      archive: path.join(dataFolder, 'archive', ...parts)
    },
    legacyRoots: [path.join(dataFolder, 'error', parts[0]), path.join(dataFolder, 'archive', parts[0])]
  };
}

/** Imports the cache, or returns null when it holds nothing of a previous version */
async function importNorthCache(knex: Knex, cache: NorthCache): Promise<ImportResult | null> {
  const target = cache.folders.cache;
  const pendingRemovalsPath = path.join(target, PENDING_REMOVALS_FILE);
  const legacyFolders = [path.join(target, METADATA_FOLDER), cache.folders.error, cache.folders.archive];
  if (!(await anyExists([...legacyFolders, pendingRemovalsPath]))) {
    return null;
  }

  await fs.mkdir(path.join(target, CONTENT_FOLDER), { recursive: true });
  const pendingRemovals = await readPendingRemovals(pendingRemovalsPath);
  const movedContent = new MovedContent(path.join(target, CONTENT_FOLDER));
  const result: ImportResult = { imported: 0, rebuilt: 0, withoutContent: 0, removed: 0, failures: [] };
  const unreadable: Array<{ state: State; filename: string; reason: string }> = [];
  const valueTypes = new Set<string>();
  // An entry that cannot be imported is left as it is, to be imported by the next run
  const importEntry = async <T>(folder: string, filename: string, run: () => Promise<T | null>): Promise<T | null> => {
    try {
      return await run();
    } catch (error: unknown) {
      result.failures.push(`${path.join(folder, METADATA_FOLDER, filename)}: ${(error as Error).message}`);
      return null;
    }
  };

  for (const state of STATES) {
    const folder = cache.folders[state];
    const filenames = await readFolder(path.join(folder, METADATA_FOLDER));
    for (let i = 0; i < filenames.length; i += CHUNK_SIZE) {
      const rows = await mapConcurrently(filenames.slice(i, i + CHUNK_SIZE), filename =>
        importEntry(folder, filename, async () => {
          const entry = await readEntry(folder, filename);
          if (entry.kind === 'skipped') {
            return null;
          }
          if (pendingRemovals[state].has(filename)) {
            await removeEntryFiles(folder, filename);
            result.removed++;
            return null;
          }
          if (entry.kind === 'unreadable') {
            unreadable.push({ state, filename, reason: entry.reason });
            return null;
          }
          const row = await moveEntry(folder, target, state, filename, entry.metadata, entry.metadataChangedAt, movedContent);
          if (!row) {
            result.withoutContent++;
            return null;
          }
          if (row.content_type !== 'file') {
            valueTypes.add(row.content_type);
          }
          return row;
        })
      );
      result.imported += await insertRows(knex, cache.folders, rows, result.failures);
    }
  }

  // Rebuilt last: the type of their content is guessed from the other entries of the cache
  const valueType = valueTypes.size === 1 ? [...valueTypes][0] : null;
  for (let i = 0; i < unreadable.length; i += CHUNK_SIZE) {
    const rows = await mapConcurrently(unreadable.slice(i, i + CHUNK_SIZE), ({ state, filename, reason }) =>
      importEntry(cache.folders[state], filename, async () => {
        const row = await rebuildEntry(cache.folders[state], target, state, filename, reason, valueType, movedContent);
        if (!row) {
          result.withoutContent++;
        }
        return row;
      })
    );
    const inserted = await insertRows(knex, cache.folders, rows, result.failures);
    result.imported += inserted;
    result.rebuilt += inserted;
  }

  if (result.failures.length === 0) {
    // Imported: what is left of the previous structure was never sent
    for (const leftover of [
      path.join(target, METADATA_FOLDER),
      pendingRemovalsPath,
      `${pendingRemovalsPath}${TEMPORARY_FILE_SUFFIX}`,
      ...cache.legacyRoots
    ]) {
      await fs.rm(leftover, RM_OPTIONS);
    }
  }
  return result;
}

type ReadEntryResult =
  { kind: 'readable'; metadata: LegacyMetadata; metadataChangedAt: number } | { kind: 'unreadable'; reason: string } | { kind: 'skipped' };

async function readEntry(folder: string, filename: string): Promise<ReadEntryResult> {
  const metadataPath = path.join(folder, METADATA_FOLDER, filename);
  // Left by a write interrupted by a crash: the metadata it was replacing, if any, is the one to keep
  if (filename.endsWith(TEMPORARY_FILE_SUFFIX)) {
    await fs.rm(metadataPath, { force: true });
    return { kind: 'skipped' };
  }
  const metadataStat = await fs.stat(metadataPath);
  if (!metadataStat.isFile()) {
    return { kind: 'skipped' };
  }
  try {
    const metadata = JSON.parse(await fs.readFile(metadataPath, 'utf-8')) as LegacyMetadata;
    if (typeof metadata?.contentType !== 'string' || typeof metadata.contentFile !== 'string') {
      return { kind: 'unreadable', reason: 'no content type or content file' };
    }
    return { kind: 'readable', metadata, metadataChangedAt: metadataStat.mtimeMs };
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      return { kind: 'unreadable', reason: error.message };
    }
    throw error;
  }
}

/**
 * The name of a content as the cache service normalizes it since this version (`normalizeContentFilename`), kept here as it is
 * now: without `.` and `..` segments, a drive letter or a leading separator, its sub-folders separated by `/`. A name from a
 * previous version reaches the object keys of the Amazon S3 and Azure Blob norths too.
 */
function normalizeContentFile(name: string): string {
  return name
    .replace(/^[a-zA-Z]:(?=[\\/])/, '')
    .split(/[\\/]/)
    .filter(segment => segment !== '' && segment !== '.' && segment !== '..')
    .join('/');
}

/** Moves the content of an entry into the content folder of the cache, and returns its row, or null without content */
async function moveEntry(
  folder: string,
  target: string,
  state: State,
  filename: string,
  metadata: LegacyMetadata,
  metadataChangedAt: number,
  movedContent: MovedContent
): Promise<CacheEntryRow | null> {
  const parsedCreatedAt = metadata.createdAt ? Date.parse(metadata.createdAt) : Number.NaN;
  const createdAt = Number.isNaN(parsedCreatedAt) ? Math.floor(metadataChangedAt) : parsedCreatedAt;
  const moved = await moveContent(folder, target, filename, entryId(createdAt, filename), movedContent);
  if (!moved) {
    await fs.rm(path.join(folder, METADATA_FOLDER, filename), { force: true });
    return null;
  }
  return {
    id: moved.id,
    state,
    content_file: normalizeContentFile(metadata.contentFile) || `${moved.id}.json`,
    content_size: typeof metadata.contentSize === 'number' ? metadata.contentSize : moved.size,
    content_hash: metadata.contentHash ?? null,
    content_type: metadata.contentType,
    number_of_element: typeof metadata.numberOfElement === 'number' ? metadata.numberOfElement : 0,
    created_at: createdAt,
    // The metadata of an errored or archived entry was written when it was moved there
    state_changed_at: state === 'cache' ? createdAt : Math.floor(metadataChangedAt),
    data_source_id: metadata.dataSource?.id ?? null,
    data_source_name: metadata.dataSource ? (metadata.dataSource.name ?? '') : null,
    error_reason: null
  };
}

/**
 * Rebuilds an entry whose metadata cannot be read from its content: a JSON array as the content type of the other entries
 * when they all have the same, anything else as a raw file. An entry of the cache goes to the error state, to be checked
 * before it is sent again; an errored or archived entry stays in its state (an archived content was sent: retried as an
 * error, it would be sent twice). Its hash is left out: what the content lost before cannot be detected. Returns null when
 * there is no content left to recover.
 */
async function rebuildEntry(
  folder: string,
  target: string,
  state: State,
  filename: string,
  reason: string,
  valueType: string | null,
  movedContent: MovedContent
): Promise<CacheEntryRow | null> {
  // Already moved by an interrupted run: found under its new id
  const contentPath = (await exists(path.join(folder, CONTENT_FOLDER, filename)))
    ? path.join(folder, CONTENT_FOLDER, filename)
    : await movedContent.find(filename);
  if (!contentPath) {
    await fs.rm(path.join(folder, METADATA_FOLDER, filename), { force: true });
    return null;
  }
  const contentStat = await fs.stat(contentPath);
  if (contentStat.size === 0) {
    // Created but never written
    await fs.rm(contentPath, { force: true });
    await fs.rm(path.join(folder, METADATA_FOLDER, filename), { force: true });
    return null;
  }
  let content: unknown;
  if (contentStat.size <= REBUILD_PARSE_MAX_SIZE) {
    try {
      content = JSON.parse(await fs.readFile(contentPath, 'utf-8'));
    } catch {
      content = undefined;
    }
  }
  const isValues = Array.isArray(content) && valueType !== null;
  // The modification time is kept by the move: the same id on the next run
  const createdAt = Math.floor(contentStat.mtimeMs);
  const moved = await moveContent(folder, target, filename, entryId(createdAt, filename), movedContent);
  if (!moved) {
    await fs.rm(path.join(folder, METADATA_FOLDER, filename), { force: true });
    return null;
  }
  return {
    id: moved.id,
    state: state === 'cache' ? 'error' : state,
    content_file: content === undefined ? filename : `${filename}.json`,
    content_size: contentStat.size,
    content_hash: null,
    content_type: isValues ? valueType! : 'file',
    number_of_element: isValues ? (content as Array<unknown>).length : 0,
    created_at: createdAt,
    state_changed_at: Date.now(),
    data_source_id: null,
    data_source_name: null,
    error_reason: `Metadata could not be read, rebuilt from the content: ${reason}`
  };
}

/**
 * The content files already moved into the content folder of the cache, by their previous id: read once, when a run
 * interrupted after moving a content file looks for it
 */
class MovedContent {
  private readonly contentFolder: string;
  private byLegacyId: Promise<Map<string, string>> | null = null;

  constructor(contentFolder: string) {
    this.contentFolder = contentFolder;
  }

  async find(legacyId: string): Promise<string | null> {
    this.byLegacyId ??= readFolder(this.contentFolder).then(
      names => new Map(names.filter(name => name.length > TIME_ID_LENGTH).map(name => [name.slice(TIME_ID_LENGTH), name]))
    );
    const name = (await this.byLegacyId).get(legacyId);
    return name ? path.join(this.contentFolder, name) : null;
  }
}

/**
 * Moves a content file under its new id, and returns its id and size, or null when it is gone. One moved by an interrupted
 * run is found under its new id.
 */
async function moveContent(
  folder: string,
  target: string,
  filename: string,
  id: string,
  movedContent: MovedContent
): Promise<{ id: string; size: number } | null> {
  const source = path.join(folder, CONTENT_FOLDER, filename);
  const destination = path.join(target, CONTENT_FOLDER, id);
  if (source !== destination) {
    for (let attempt = 1; ; attempt++) {
      try {
        await fs.rename(source, destination);
        break;
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
          break;
        }
        if ((code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') || attempt >= MOVE_RETRIES) {
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, MOVE_RETRY_DELAY_MS));
      }
    }
  }
  if (await exists(destination)) {
    return { id, size: (await fs.stat(destination)).size };
  }
  const moved = await movedContent.find(filename);
  return moved ? { id: path.basename(moved), size: (await fs.stat(moved)).size } : null;
}

/**
 * Inserts the rows of a chunk in one transaction, then removes their metadata files, and returns how many were inserted. A
 * metadata file that cannot be removed is imported again by the next run: its row is kept.
 */
async function insertRows(
  knex: Knex,
  folders: Record<State, string>,
  rows: Array<CacheEntryRow | null>,
  failures: Array<string>
): Promise<number> {
  const inserted = rows.filter((row): row is CacheEntryRow => row !== null);
  if (inserted.length === 0) {
    return 0;
  }
  await knex.transaction(async transaction => {
    for (let i = 0; i < inserted.length; i += ROWS_PER_INSERT) {
      // Already inserted by an interrupted run
      await transaction(CACHE_ENTRIES_TABLE)
        .insert(inserted.slice(i, i + ROWS_PER_INSERT))
        .onConflict('id')
        .ignore();
    }
  });
  await mapConcurrently(inserted, async row => {
    const legacyId = row.id.slice(TIME_ID_LENGTH);
    // The metadata of a rebuilt entry may be in another folder than its state
    for (const state of STATES) {
      const metadataPath = path.join(folders[state], METADATA_FOLDER, legacyId);
      try {
        await fs.rm(metadataPath, { force: true, maxRetries: 5, retryDelay: 100 });
      } catch (error: unknown) {
        failures.push(`${metadataPath}: ${(error as Error).message}`);
      }
    }
  });
  return inserted.length;
}

/** The creation time in base 36, as in the ids of the new entries, then the previous id */
function entryId(createdAt: number, legacyId: string): string {
  return `${Math.max(0, createdAt).toString(36).padStart(TIME_ID_LENGTH, '0')}${legacyId}`;
}

async function removeEntryFiles(folder: string, filename: string): Promise<void> {
  await fs.rm(path.join(folder, CONTENT_FOLDER, filename), { force: true, maxRetries: 5, retryDelay: 100 });
  await fs.rm(path.join(folder, METADATA_FOLDER, filename), { force: true, maxRetries: 5, retryDelay: 100 });
}

async function readPendingRemovals(filePath: string): Promise<Record<State, Set<string>>> {
  const pending: Record<State, Set<string>> = { cache: new Set(), error: new Set(), archive: new Set() };
  let fileContent: string;
  try {
    fileContent = await fs.readFile(filePath, 'utf-8');
  } catch {
    return pending;
  }
  try {
    const saved = JSON.parse(fileContent) as Partial<Record<State, Array<[string, number]>>>;
    for (const state of STATES) {
      for (const [filename] of saved[state] ?? []) {
        pending[state].add(filename);
      }
    }
  } catch (error: unknown) {
    console.warn(`Could not parse the removals to retry from "${filePath}": ${(error as Error).message}`);
  }
  return pending;
}

async function readFolder(folder: string): Promise<Array<string>> {
  try {
    return (await fs.readdir(folder)).sort();
  } catch {
    return [];
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function anyExists(paths: Array<string>): Promise<boolean> {
  for (const filePath of paths) {
    if (await exists(filePath)) {
      return true;
    }
  }
  return false;
}

async function mapConcurrently<T, R>(items: Array<T>, map: (item: T) => Promise<R>): Promise<Array<R>> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await map(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
  return results;
}
