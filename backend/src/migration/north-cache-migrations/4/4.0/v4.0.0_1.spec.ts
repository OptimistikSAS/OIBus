import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import knex from 'knex';

import type { CacheEntry } from '../../../../service/cache/cache-metadata-store';
import CacheMetadataStore from '../../../../service/cache/cache-metadata-store';
import { migrateNorthCache } from '../../../migration-service';
import { CACHE_ENTRIES_TABLE, createCacheEntriesTable } from './v4.0.0';
import { down } from './v4.0.0_1';

describe('North cache migration v4.0.0_1', () => {
  let tmpRoot: string;
  let info: ReturnType<typeof mock.method>;
  let error: ReturnType<typeof mock.method>;
  let warn: ReturnType<typeof mock.method>;

  const createdAt = '2026-01-01T00:00:00.000Z';
  const createdAtMs = Date.parse(createdAt);
  const timeId = (millis: number) => millis.toString(36).padStart(9, '0');
  const movedAt = new Date('2026-02-01T00:00:00.000Z');

  const folderOf = (state: string, name: string) => path.join(tmpRoot, state, ...name.split('/'));

  /** Writes an entry as cached by the previous versions: a content file and a metadata file */
  const writeEntry = async (
    state: string,
    name: string,
    filename: string,
    content: string,
    metadata: Record<string, unknown> | string | null = {}
  ): Promise<void> => {
    const folder = folderOf(state, name);
    await fs.mkdir(path.join(folder, 'metadata'), { recursive: true });
    await fs.mkdir(path.join(folder, 'content'), { recursive: true });
    await fs.writeFile(path.join(folder, 'content', filename), content);
    if (metadata === null) {
      return;
    }
    await fs.writeFile(
      path.join(folder, 'metadata', filename),
      typeof metadata === 'string'
        ? metadata
        : JSON.stringify({
            contentFile: `${filename}.json`,
            contentSize: content.length,
            numberOfElement: 2,
            createdAt,
            contentType: 'record-list',
            dataSource: null,
            ...metadata
          })
    );
    await fs.utimes(path.join(folder, 'metadata', filename), movedAt, movedAt);
  };

  const databaseOf = (name: string) => path.join(folderOf('cache', name), 'metadata.db');
  /** Runs the migrations of a cache, as the start of its north does */
  const migrate = async (name: string): Promise<void> => {
    await fs.mkdir(folderOf('cache', name), { recursive: true });
    await migrateNorthCache(databaseOf(name));
  };

  /** The entries of a cache, read as OIBus reads them once its migrations have run */
  const readEntries = async (name: string): Promise<Array<CacheEntry>> => {
    const databasePath = databaseOf(name);
    const store = new CacheMetadataStore(databasePath);
    try {
      return ['cache', 'error', 'archive'].flatMap(state => store.search(state as CacheEntry['state'], allEntries));
    } finally {
      store.close();
    }
  };
  const allEntries = { nameContains: null, createdFrom: null, createdTo: null, limit: 0 };

  const exists = async (filePath: string): Promise<boolean> =>
    fs.stat(filePath).then(
      () => true,
      () => false
    );

  before(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-mig-v4001-'));
  });

  after(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  beforeEach(async () => {
    info = mock.method(console, 'info', () => undefined);
    error = mock.method(console, 'error', () => undefined);
    warn = mock.method(console, 'warn', () => undefined);
    for (const root of ['cache', 'error', 'archive']) {
      await fs.rm(path.join(tmpRoot, root), { recursive: true, force: true });
    }
  });

  afterEach(() => {
    info.mock.restore();
    error.mock.restore();
    warn.mock.restore();
  });

  it('should import the cached, errored and archived entries of a north into its metadata.db, and its single content folder', async () => {
    await writeEntry('cache', 'north-n1', 'cached000001', '[1,2]', {
      dataSource: { id: 'south1', name: 'South 1' }
    });
    // Its name is normalized, as for the content cached since
    await writeEntry('error', 'north-n1', 'errored00001', 'a,b', {
      contentType: 'file',
      contentFile: '../../sub/data.csv',
      numberOfElement: 0
    });
    // Nothing left of its name: named after its id
    await writeEntry('archive', 'north-n1', 'archived0001', '[3,4]', { contentFile: '..' });
    // Never sent: no metadata
    await writeEntry('error', 'north-n1', 'orphan000001', 'lost', null);

    await migrate('north-n1');

    const cacheFolder = folderOf('cache', 'north-n1');
    assert.deepStrictEqual(await readEntries('north-n1'), [
      {
        id: `${timeId(createdAtMs)}cached000001`,
        state: 'cache',
        contentFile: 'cached000001.json',
        contentSize: 5,
        contentType: 'record-list',
        numberOfElement: 2,
        createdAt: createdAtMs,
        stateChangedAt: createdAtMs,
        dataSourceId: 'south1',
        dataSourceName: 'South 1',
        errorReason: null,
        attempts: 0,
        lastAttemptAt: null,
        transformerId: null,
        stage: 'output',
        source: null
      },
      {
        id: `${timeId(createdAtMs)}errored00001`,
        state: 'error',
        contentFile: 'sub/data.csv',
        contentSize: 3,
        contentType: 'file',
        numberOfElement: 0,
        createdAt: createdAtMs,
        // When it was moved to the error folder: its retention starts there
        stateChangedAt: movedAt.getTime(),
        dataSourceId: null,
        dataSourceName: null,
        errorReason: null,
        attempts: 0,
        lastAttemptAt: null,
        transformerId: null,
        stage: 'output',
        source: null
      },
      {
        id: `${timeId(createdAtMs)}archived0001`,
        state: 'archive',
        contentFile: `${timeId(createdAtMs)}archived0001.json`,
        contentSize: 5,
        contentType: 'record-list',
        numberOfElement: 2,
        createdAt: createdAtMs,
        stateChangedAt: movedAt.getTime(),
        dataSourceId: null,
        dataSourceName: null,
        errorReason: null,
        attempts: 0,
        lastAttemptAt: null,
        transformerId: null,
        stage: 'output',
        source: null
      }
    ]);
    assert.deepStrictEqual((await fs.readdir(path.join(cacheFolder, 'content'))).sort(), [
      `${timeId(createdAtMs)}archived0001`,
      `${timeId(createdAtMs)}cached000001`,
      `${timeId(createdAtMs)}errored00001`
    ]);
    assert.strictEqual(await fs.readFile(path.join(cacheFolder, 'content', `${timeId(createdAtMs)}errored00001`), 'utf-8'), 'a,b');
    assert.strictEqual(await exists(path.join(cacheFolder, 'metadata')), false);
    assert.strictEqual(await exists(folderOf('error', 'north-n1')), false);
    assert.strictEqual(await exists(folderOf('archive', 'north-n1')), false);
    assert.deepStrictEqual(
      info.mock.calls.map(call => call.arguments[0]),
      [
        `Cache "${cacheFolder}" imported into its metadata.db: 3 entries, of which 0 rebuilt from their content; 0 without content and 0 pending removals removed`
      ]
    );
  });

  it('should record the size of the content file, not the one of its metadata', async () => {
    await writeEntry('cache', 'north-n1', 'inexact00001', '[1,2]', { contentSize: 100 });
    await writeEntry('cache', 'north-n1', 'nosize000001', '[1,2,3]', { contentSize: undefined });

    await migrate('north-n1');

    assert.deepStrictEqual(
      (await readEntries('north-n1')).map(entry => [entry.id, entry.contentSize]),
      [
        [`${timeId(createdAtMs)}inexact00001`, 5],
        [`${timeId(createdAtMs)}nosize000001`, 7]
      ]
    );
  });

  it('should import the cache of the north of a history query, even with only errored content', async () => {
    await writeEntry('error', 'history-h1/north', 'errored00001', '[1]');

    await migrate('history-h1/north');

    const [entry] = await readEntries('history-h1/north');
    assert.strictEqual(entry.state, 'error');
    assert.ok(await exists(path.join(folderOf('cache', 'history-h1/north'), 'content', entry.id)));
    assert.strictEqual(await exists(path.join(tmpRoot, 'error', 'history-h1')), false);
  });

  it('should remove the entries that could not be removed before, instead of importing them', async () => {
    await writeEntry('cache', 'north-n1', 'removed00001', '[1]');
    await writeEntry('archive', 'north-n1', 'removed00002', '[2]');
    await writeEntry('cache', 'north-n1', 'kept00000001', '[3]');
    await fs.writeFile(
      path.join(folderOf('cache', 'north-n1'), 'pending-removals.json'),
      JSON.stringify({
        cache: [['removed00001', 3]],
        error: [],
        archive: [['removed00002', 3]]
      })
    );

    await migrate('north-n1');

    assert.deepStrictEqual(
      (await readEntries('north-n1')).map(entry => entry.id),
      [`${timeId(createdAtMs)}kept00000001`]
    );
    assert.deepStrictEqual(await fs.readdir(path.join(folderOf('cache', 'north-n1'), 'content')), [`${timeId(createdAtMs)}kept00000001`]);
    assert.strictEqual(await exists(path.join(folderOf('cache', 'north-n1'), 'pending-removals.json')), false);
    assert.match(String(info.mock.calls[0].arguments[0]), /1 entries.* 2 pending removals removed/);
  });

  it('should import the entries when the pending removals cannot be parsed', async () => {
    await writeEntry('cache', 'north-n1', 'kept00000001', '[3]');
    await fs.writeFile(path.join(folderOf('cache', 'north-n1'), 'pending-removals.json'), '{not json');

    await migrate('north-n1');

    assert.strictEqual((await readEntries('north-n1')).length, 1);
    assert.match(String(warn.mock.calls[0].arguments[0]), /^Could not parse the removals to retry from/);
  });

  it('should rebuild the entries whose metadata cannot be read, and remove those without content', async () => {
    await writeEntry('cache', 'north-n1', 'readable0001', '[1,2]');
    await writeEntry('cache', 'north-n1', 'values000001', '[1,2,3]', '{truncated');
    await writeEntry('archive', 'north-n1', 'notjson00001', 'a,b', '{"contentType": 1}');
    await writeEntry('cache', 'north-n1', 'empty0000001', '', '');
    await writeEntry('cache', 'north-n1', 'nocontent001', '[1]');
    await fs.rm(path.join(folderOf('cache', 'north-n1'), 'content', 'nocontent001'));
    // Left by interrupted writes of a metadata file and of the pending removals
    await fs.writeFile(path.join(folderOf('cache', 'north-n1'), 'metadata', 'readable0001.tmp'), '{');
    await fs.writeFile(path.join(folderOf('cache', 'north-n1'), 'pending-removals.json.tmp'), '{');

    await migrate('north-n1');

    // In the order of their state (cache, error, archive), then of their creation
    const entries = await readEntries('north-n1');
    const contentTime = (filename: string) => entries.find(entry => entry.id.endsWith(filename))!.createdAt;
    assert.deepStrictEqual(
      entries.map(({ id, state, contentFile, contentType, numberOfElement }) => ({
        id,
        state,
        contentFile,
        contentType,
        numberOfElement
      })),
      [
        {
          id: `${timeId(createdAtMs)}readable0001`,
          state: 'cache',
          contentFile: 'readable0001.json',
          contentType: 'record-list',
          numberOfElement: 2
        },
        {
          id: `${timeId(contentTime('values000001'))}values000001`,
          state: 'error',
          contentFile: 'values000001.json',
          contentType: 'record-list',
          numberOfElement: 3
        },
        {
          id: `${timeId(contentTime('notjson00001'))}notjson00001`,
          // Archived: sent already, it must not be retried as an error
          state: 'archive',
          contentFile: 'notjson00001',
          contentType: 'file',
          numberOfElement: 0
        }
      ]
    );
    assert.match(
      entries.find(entry => entry.id.endsWith('values000001'))!.errorReason!,
      /^Metadata could not be read, rebuilt from the content: /
    );
    assert.strictEqual(
      entries.find(entry => entry.id.endsWith('notjson00001'))!.errorReason,
      'Metadata could not be read, rebuilt from the content: no content type or content file'
    );
    assert.strictEqual((await fs.readdir(path.join(folderOf('cache', 'north-n1'), 'content'))).length, 3);
    assert.strictEqual(await exists(path.join(folderOf('cache', 'north-n1'), 'pending-removals.json.tmp')), false);
    assert.match(String(info.mock.calls[0].arguments[0]), /3 entries, of which 2 rebuilt .*; 2 without content/);
  });

  it('should import the entries left by an interrupted run once, with their content already moved', async () => {
    await writeEntry('cache', 'north-n1', 'moved0000001', '[1]');
    await writeEntry('cache', 'north-n1', 'unreadable01', '[2]', '{');
    await writeEntry('cache', 'north-n1', 'inserted0001', '[3]');
    const contentFolder = path.join(folderOf('cache', 'north-n1'), 'content');
    const contentTime = new Date('2026-03-01T00:00:00.000Z');
    await fs.utimes(path.join(contentFolder, 'unreadable01'), contentTime, contentTime);
    // Moved, then interrupted before their rows were inserted
    await fs.rename(path.join(contentFolder, 'moved0000001'), path.join(contentFolder, `${timeId(createdAtMs)}moved0000001`));
    await fs.rename(path.join(contentFolder, 'unreadable01'), path.join(contentFolder, `${timeId(contentTime.getTime())}unreadable01`));
    // Interrupted after its row was inserted, before its metadata file was removed
    await fs.rename(path.join(contentFolder, 'inserted0001'), path.join(contentFolder, `${timeId(createdAtMs)}inserted0001`));
    const database = knex({ client: 'better-sqlite3', connection: { filename: databaseOf('north-n1') }, useNullAsDefault: true });
    try {
      await createCacheEntriesTable(database);
      await database(CACHE_ENTRIES_TABLE).insert({
        id: `${timeId(createdAtMs)}inserted0001`,
        state: 'cache',
        content_file: 'inserted0001.json',
        content_size: 3,
        content_type: 'record-list',
        number_of_element: 2,
        created_at: createdAtMs,
        state_changed_at: createdAtMs
      });
    } finally {
      await database.destroy();
    }

    await migrate('north-n1');

    assert.deepStrictEqual(
      (await readEntries('north-n1')).map(entry => [entry.id, entry.state]),
      [
        [`${timeId(createdAtMs)}inserted0001`, 'cache'],
        [`${timeId(createdAtMs)}moved0000001`, 'cache'],
        [`${timeId(contentTime.getTime())}unreadable01`, 'error']
      ]
    );
    assert.strictEqual(await exists(path.join(folderOf('cache', 'north-n1'), 'metadata')), false);
  });

  it('should leave the entries it cannot import, and import them at the next start', async () => {
    await writeEntry('cache', 'north-n1', 'cached000001', '[1]');
    await writeEntry('error', 'north-n1', 'locked000001', '[2]');
    const rename = fs.rename;
    const renameMock = mock.method(fs, 'rename', async (source: string, destination: string) => {
      if (source.endsWith('locked000001')) {
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      }
      return rename(source, destination);
    });

    await assert.rejects(migrate('north-n1'), /1 entries of the cache ".*north-n1" could not be imported, the next start imports them/);
    // Imported meanwhile: the north sends it
    assert.deepStrictEqual(
      (await readEntries('north-n1')).map(entry => entry.id),
      [`${timeId(createdAtMs)}cached000001`]
    );
    assert.ok(await exists(path.join(folderOf('error', 'north-n1'), 'metadata', 'locked000001')));
    assert.ok(renameMock.mock.callCount() >= 6);

    renameMock.mock.restore();
    await migrate('north-n1');

    assert.deepStrictEqual(
      (await readEntries('north-n1')).map(entry => entry.id),
      [`${timeId(createdAtMs)}cached000001`, `${timeId(createdAtMs)}locked000001`]
    );
    assert.strictEqual(await exists(folderOf('error', 'north-n1')), false);
  });

  it('should leave the caches already in the new structure untouched', async () => {
    await fs.mkdir(path.join(folderOf('cache', 'north-n1'), 'content'), { recursive: true });
    await fs.writeFile(path.join(folderOf('cache', 'north-n1'), 'content', 'new-entry'), '[]');
    await fs.mkdir(path.join(tmpRoot, 'cache', 'south-s1'), { recursive: true });

    await migrate('north-n1');

    assert.deepStrictEqual(await fs.readdir(path.join(folderOf('cache', 'north-n1'), 'content')), ['new-entry']);
    assert.strictEqual(await exists(path.join(folderOf('cache', 'north-n1'), 'metadata')), false);
    assert.strictEqual(info.mock.callCount(), 0);
  });

  it('should import nothing for a database outside of a north cache folder', async () => {
    const folder = path.join(tmpRoot, 'elsewhere');
    await fs.mkdir(path.join(folder, 'metadata'), { recursive: true });
    await migrateNorthCache(path.join(folder, 'metadata.db'));
    assert.ok(await exists(path.join(folder, 'metadata')));
    assert.strictEqual(info.mock.callCount(), 0);
  });

  it('should do nothing on down', async () => {
    await down();
  });
});
