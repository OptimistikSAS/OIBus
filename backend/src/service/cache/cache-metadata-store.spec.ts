import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { migrateNorthCache } from '../../migration/migration-service';
import type { CacheEntry } from './cache-metadata-store';
import CacheMetadataStore, { CACHE_DATABASE_FILE, generateCacheEntryId } from './cache-metadata-store';

const entry = (id: string, overrides: Partial<CacheEntry> = {}): CacheEntry => ({
  id,
  state: 'cache',
  contentFile: `${id}.json`,
  contentSize: 100,
  contentType: 'time-values',
  numberOfElement: 10,
  createdAt: 1_000,
  stateChangedAt: 1_000,
  dataSourceId: null,
  dataSourceName: null,
  errorReason: null,
  attempts: 0,
  lastAttemptAt: null,
  transformerId: null,
  stage: 'output',
  ...overrides
});

const ids = (entries: Array<CacheEntry>): Array<string> => entries.map(e => e.id);

describe('CacheMetadataStore', () => {
  let folder: string;
  let store: CacheMetadataStore;

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-cache-store-'));
    await migrateNorthCache(path.join(folder, CACHE_DATABASE_FILE));
    store = new CacheMetadataStore(path.join(folder, CACHE_DATABASE_FILE));
  });

  it('should not create a database that its migrations did not create', () => {
    assert.throws(() => new CacheMetadataStore(path.join(folder, 'missing.db')), /unable to open database file/);
  });

  afterEach(async () => {
    store.close();
    await fs.rm(folder, { recursive: true, force: true });
  });

  it('should keep its rows when the database is opened again', () => {
    store.insert(entry('a', { dataSourceId: 'south1', dataSourceName: 'South 1', errorReason: null }));
    store.close();
    store = new CacheMetadataStore(path.join(folder, CACHE_DATABASE_FILE));

    assert.deepStrictEqual(store.get('a'), entry('a', { dataSourceId: 'south1', dataSourceName: 'South 1' }));
    assert.strictEqual(store.exists('a'), true);
    assert.strictEqual(store.get('unknown'), null);
    assert.strictEqual(store.exists('unknown'), false);
  });

  it('should refuse two entries with the same id', () => {
    store.insert(entry('a'));
    assert.throws(() => store.insert(entry('a')), /UNIQUE constraint failed/);
  });

  it('should compute the totals of each state, raw files and inputs apart', () => {
    assert.deepStrictEqual(store.totals(), {
      cache: { count: 0, size: 0, elements: 0, rawFiles: 0, inputs: 0 },
      error: { count: 0, size: 0, elements: 0, rawFiles: 0, inputs: 0 },
      archive: { count: 0, size: 0, elements: 0, rawFiles: 0, inputs: 0 }
    });

    store.insert(entry('a', { contentSize: 10, numberOfElement: 3 }));
    store.insert(entry('b', { contentSize: 20, numberOfElement: 4 }));
    store.insert(entry('c', { contentSize: 30, contentType: 'file', numberOfElement: 0 }));
    store.insert(entry('d', { state: 'error', contentSize: 40, numberOfElement: 5 }));
    store.insert(entry('e', { state: 'archive', contentSize: 50, contentType: 'file', numberOfElement: 0 }));
    store.insertInput(entry('f', { contentSize: 5, contentType: 'record-list', numberOfElement: 9, stage: 'input' }), '{}');
    store.insertInput(entry('g', { contentSize: 6, contentType: 'file', stage: 'input' }), '{}');

    assert.deepStrictEqual(store.totals(), {
      cache: { count: 5, size: 71, elements: 7, rawFiles: 1, inputs: 2 },
      error: { count: 1, size: 40, elements: 5, rawFiles: 0, inputs: 0 },
      archive: { count: 1, size: 50, elements: 0, rawFiles: 1, inputs: 0 }
    });
  });

  it('should return the oldest output and the oldest input in cache, by creation time then id', () => {
    assert.strictEqual(store.oldest('output'), null);
    store.insert(entry('b', { createdAt: 2 }));
    store.insert(entry('c', { createdAt: 1 }));
    store.insert(entry('a', { createdAt: 1 }));
    store.insert(entry('z', { createdAt: 0, state: 'error' }));
    store.insertInput(entry('i2', { createdAt: 0, stage: 'input' }), '{}');
    store.insertInput(entry('i1', { createdAt: 0, stage: 'input' }), '{}');
    store.insertInput(entry('i0', { createdAt: 0, state: 'error', stage: 'input' }), '{}');

    assert.strictEqual(store.oldest('output')!.id, 'a');
    assert.strictEqual(store.oldest('input')!.id, 'i1');
  });

  describe('nextBatch', () => {
    const NO_SIZE_LIMIT = Number.MAX_SAFE_INTEGER;

    it('should return nothing when the cache is empty', () => {
      store.insert(entry('a', { state: 'error' }));
      assert.deepStrictEqual(store.nextBatch(100, NO_SIZE_LIMIT), []);
    });

    it('should return a raw file alone', () => {
      store.insert(entry('a', { contentType: 'file', numberOfElement: 0, createdAt: 1 }));
      store.insert(entry('b', { contentType: 'file', numberOfElement: 0, createdAt: 2 }));
      assert.deepStrictEqual(ids(store.nextBatch(100, NO_SIZE_LIMIT)), ['a']);
    });

    it('should return alone an entry that fills a batch', () => {
      store.insert(entry('a', { numberOfElement: 100, createdAt: 1 }));
      store.insert(entry('b', { numberOfElement: 1, createdAt: 2 }));
      assert.deepStrictEqual(ids(store.nextBatch(100, NO_SIZE_LIMIT)), ['a']);
    });

    it('should group the entries of the same type and data source, up to the maximum, without splitting one', () => {
      store.insert(entry('a', { numberOfElement: 40, createdAt: 1, dataSourceId: 's1' }));
      store.insert(entry('b', { numberOfElement: 40, createdAt: 2, dataSourceId: 's2' }));
      store.insert(entry('c', { numberOfElement: 40, createdAt: 3, dataSourceId: 's1' }));
      store.insert(entry('d', { numberOfElement: 10, createdAt: 4, dataSourceId: 's1', contentType: 'other' }));
      store.insert(entry('e', { numberOfElement: 30, createdAt: 5, dataSourceId: 's1' }));
      store.insert(entry('f', { numberOfElement: 1, createdAt: 6, dataSourceId: 's1', state: 'error' }));

      assert.deepStrictEqual(ids(store.nextBatch(100, NO_SIZE_LIMIT)), ['a', 'c']);
      assert.deepStrictEqual(ids(store.nextBatch(110, NO_SIZE_LIMIT)), ['a', 'c', 'e']);
    });

    it('should never send an input waiting for its transformation', () => {
      store.insertInput(entry('input1', { createdAt: 1, stage: 'input' }), '{}');
      store.insert(entry('a', { createdAt: 2 }));
      store.insertInput(entry('input2', { createdAt: 3, stage: 'input' }), '{}');
      store.insert(entry('b', { createdAt: 4 }));
      assert.deepStrictEqual(ids(store.nextBatch(100, NO_SIZE_LIMIT)), ['a', 'b']);
    });

    it('should group entries without a data source together', () => {
      store.insert(entry('a', { createdAt: 1 }));
      store.insert(entry('b', { createdAt: 2, dataSourceId: 's1' }));
      store.insert(entry('c', { createdAt: 3 }));
      assert.deepStrictEqual(ids(store.nextBatch(100, NO_SIZE_LIMIT)), ['a', 'c']);
    });

    it('should group every entry of the same type without a maximum, over several pages of candidates', () => {
      for (let i = 0; i < 1_200; i++) {
        store.insert(entry(`id${String(i).padStart(5, '0')}`, { numberOfElement: 1, createdAt: i }));
      }
      assert.strictEqual(store.nextBatch(0, NO_SIZE_LIMIT).length, 1_200);
      assert.strictEqual(store.nextBatch(700, NO_SIZE_LIMIT).length, 700);
    });

    it('should go on from the last entry of a page, in creation order then id, skipping the other data sources', () => {
      // Created at the same time across the pages: the order of the ids breaks the tie
      const expected: Array<string> = [];
      for (let i = 0; i < 1_200; i++) {
        const id = `id${String(i).padStart(5, '0')}`;
        const dataSourceId = i % 3 === 0 ? 's2' : 's1';
        store.insert(entry(id, { numberOfElement: 1, createdAt: Math.floor(i / 600), dataSourceId }));
        if (dataSourceId === 's1' && id !== 'id00700') expected.push(id);
      }
      // The oldest entry, of s2, and an entry of s1 are not in cache anymore
      store.moveTo(['id00000', 'id00700'], 'archive', 1);

      assert.deepStrictEqual(ids(store.nextBatch(0, NO_SIZE_LIMIT)), expected);
    });

    it('should read the candidates of a batch through the index of the entries in cache', () => {
      const candidates = store['candidatesStatement'];
      const plan = store['database'].prepare(`EXPLAIN QUERY PLAN ${candidates.source}`).all('time-values', null, 0, '', 1) as Array<{
        detail: string;
      }>;
      assert.match(plan.map(row => row.detail).join('\n'), /USING INDEX cache_entries_batch/);
    });

    it('should group entries up to a total content size, and return alone an entry bigger than it', () => {
      store.insert(entry('a', { contentSize: 40, createdAt: 1 }));
      store.insert(entry('b', { contentSize: 40, createdAt: 2 }));
      store.insert(entry('c', { contentSize: 40, createdAt: 3 }));
      assert.deepStrictEqual(ids(store.nextBatch(0, 100)), ['a', 'b']);
      assert.deepStrictEqual(ids(store.nextBatch(0, 30)), ['a']);
    });
  });

  it('should move entries to another state, by chunks', () => {
    const allIds = Array.from({ length: 1_100 }, (_, i) => `id${i}`);
    for (const id of allIds) {
      store.insert(entry(id));
    }
    store.moveTo(allIds, 'error', 5_000, 'failed');

    assert.strictEqual(store.totals().error.count, 1_100);
    assert.deepStrictEqual(store.get('id1099'), entry('id1099', { state: 'error', stateChangedAt: 5_000, errorReason: 'failed' }));

    store.moveTo(['id0'], 'cache', 6_000);
    assert.deepStrictEqual(store.get('id0'), entry('id0', { state: 'cache', stateChangedAt: 6_000, errorReason: null }));
  });

  it('should count the failed send attempts of entries in cache, by chunks, and return the most of them', () => {
    const allIds = Array.from({ length: 1_100 }, (_, i) => `id${i}`);
    for (const id of allIds) {
      store.insert(entry(id));
    }
    store.insert(entry('archived', { state: 'archive' }));
    assert.strictEqual(store.recordAttempt(['id1099'], 4_000, 'first'), 1);

    assert.strictEqual(store.recordAttempt([...allIds, 'archived', 'missing'], 5_000, 'second'), 2);

    assert.deepStrictEqual(store.get('id0'), entry('id0', { attempts: 1, lastAttemptAt: 5_000, errorReason: 'second' }));
    assert.deepStrictEqual(store.get('id1099'), entry('id1099', { attempts: 2, lastAttemptAt: 5_000, errorReason: 'second' }));
    assert.deepStrictEqual(store.get('archived'), entry('archived', { state: 'archive' }));
    assert.strictEqual(store.recordAttempt(['archived', 'missing'], 6_000, 'third'), 0);
    // Recorded without being counted
    assert.strictEqual(store.recordAttempt(['id0'], 7_000, 'retried without end', false), 1);
    assert.deepStrictEqual(store.get('id0'), entry('id0', { attempts: 1, lastAttemptAt: 7_000, errorReason: 'retried without end' }));
  });

  it('should keep the attempts of entries moved to error, and start them over when moved back to the cache', () => {
    store.insert(entry('a'));
    store.insert(entry('b'));
    store.recordAttempt(['a', 'b'], 4_000, 'send error');

    store.moveTo(['a'], 'error', 5_000);
    store.moveTo(['b'], 'error', 5_000, 'altered');
    assert.deepStrictEqual(
      store.get('a'),
      entry('a', { state: 'error', stateChangedAt: 5_000, attempts: 1, lastAttemptAt: 4_000, errorReason: 'send error' })
    );
    assert.deepStrictEqual(
      store.get('b'),
      entry('b', { state: 'error', stateChangedAt: 5_000, attempts: 1, lastAttemptAt: 4_000, errorReason: 'altered' })
    );

    store.moveTo(['a'], 'archive', 6_000);
    assert.deepStrictEqual(store.get('a'), entry('a', { state: 'archive', stateChangedAt: 6_000, attempts: 1, lastAttemptAt: 4_000 }));
    store.moveTo(['a', 'b'], 'cache', 7_000);
    assert.deepStrictEqual(store.get('a'), entry('a', { stateChangedAt: 7_000 }));
    assert.deepStrictEqual(store.get('b'), entry('b', { stateChangedAt: 7_000 }));
  });

  it('should set the size of the content of entries', () => {
    store.insert(entry('a'));
    store.insert(entry('b'));
    store.setContentSizes([{ id: 'a', size: 42 }]);
    assert.strictEqual(store.get('a')!.contentSize, 42);
    assert.deepStrictEqual(store.get('b'), entry('b'));
  });

  it('should insert entries and delete others in one transaction', () => {
    const input = entry('input', { state: 'error', stage: 'input', errorReason: 'failed' });
    store.insertInput(input, '{"source":"south"}');
    assert.deepStrictEqual(store.get('input'), input);
    assert.strictEqual(store.getSource('input'), '{"source":"south"}');

    store.replace([entry('a'), entry('b')], ['input']);
    assert.strictEqual(store.get('input'), null);
    assert.strictEqual(store.getSource('input'), null);
    assert.strictEqual(store.getSource('a'), null);
    assert.deepStrictEqual(
      store.search('cache', { nameContains: null, createdFrom: null, createdTo: null, limit: 0 }).map(e => e.id),
      ['a', 'b']
    );

    // A failing insert keeps everything as it was
    assert.throws(() => store.replace([entry('c'), entry('a')], ['b']), /UNIQUE/);
    assert.strictEqual(store.get('c'), null);
    assert.notStrictEqual(store.get('b'), null);
  });

  it('should not insert an input without its source', () => {
    store.insertInput(entry('a', { stage: 'input' }), '{}');
    assert.throws(() => store.insertInput(entry('a', { stage: 'input' }), '{}'), /UNIQUE/);
    store.remove(['a']);
    // The source is removed with its entry: the same id can be inserted again
    store.insertInput(entry('a', { stage: 'input' }), '{"source":"other"}');
    assert.strictEqual(store.getSource('a'), '{"source":"other"}');

    store['database'].exec(`INSERT INTO cache_input_sources (id, source) VALUES ('b', '{}')`);
    assert.throws(() => store.insertInput(entry('b', { stage: 'input' }), '{}'), /UNIQUE/);
    assert.strictEqual(store.get('b'), null);
  });

  it('should set the error reason of an entry in error only', () => {
    store.insert(entry('errored', { state: 'error', stateChangedAt: 2_000, errorReason: 'first' }));
    store.insert(entry('cached'));
    store.setErrorReason('errored', 'second');
    store.setErrorReason('cached', 'second');
    assert.deepStrictEqual(store.get('errored'), entry('errored', { state: 'error', stateChangedAt: 2_000, errorReason: 'second' }));
    assert.deepStrictEqual(store.get('cached'), entry('cached'));
  });

  it('should remove entries, by chunks', () => {
    const allIds = Array.from({ length: 1_100 }, (_, i) => `id${i}`);
    for (const id of allIds) {
      store.insert(entry(id));
    }
    store.remove(allIds.slice(1));
    assert.deepStrictEqual(ids(store.search('cache', { nameContains: null, createdFrom: null, createdTo: null, limit: 0 })), ['id0']);
  });

  it('should list the entries of a state changed first', () => {
    store.insert(entry('a', { state: 'error', stateChangedAt: 3 }));
    store.insert(entry('b', { state: 'error', stateChangedAt: 1 }));
    store.insert(entry('c', { state: 'error', stateChangedAt: 2 }));
    store.insert(entry('d', { state: 'archive', stateChangedAt: 0 }));

    assert.deepStrictEqual(ids(store.oldestChanged('error', 10, 2)), ['b', 'c']);
    assert.deepStrictEqual(ids(store.oldestChanged('error', 2, 10)), ['b', 'c']);
  });

  it('should list the entries of a state created first', () => {
    store.insert(entry('a', { createdAt: 3 }));
    store.insert(entry('b', { createdAt: 1 }));
    store.insert(entry('c', { createdAt: 2, state: 'archive' }));

    assert.deepStrictEqual(ids(store.oldestCreated('cache', 10, 10)), ['b', 'a']);
    assert.deepStrictEqual(ids(store.oldestCreated('cache', 2, 10)), ['b']);
    assert.deepStrictEqual(ids(store.oldestCreated('cache', 10, 1)), ['b']);
  });

  it('should search the entries of a state by name and creation time', () => {
    store.insert(entry('abcDEF', { createdAt: 1 }));
    store.insert(entry('xyz', { createdAt: 2 }));
    store.insert(entry('defghi', { createdAt: 3 }));
    store.insert(entry('defzzz', { createdAt: 4, state: 'error' }));
    const all = { nameContains: null, createdFrom: null, createdTo: null, limit: 0 };

    assert.deepStrictEqual(ids(store.search('cache', all)), ['abcDEF', 'xyz', 'defghi']);
    assert.deepStrictEqual(ids(store.search('cache', { ...all, nameContains: 'Def' })), ['abcDEF', 'defghi']);
    assert.deepStrictEqual(ids(store.search('cache', { ...all, createdFrom: 2 })), ['xyz', 'defghi']);
    assert.deepStrictEqual(ids(store.search('cache', { ...all, createdTo: 2 })), ['abcDEF', 'xyz']);
    assert.deepStrictEqual(ids(store.search('cache', { ...all, limit: 1 })), ['abcDEF']);
    assert.deepStrictEqual(ids(store.search('error', { ...all, nameContains: 'def' })), ['defzzz']);
  });

  it('should count the entries of a state a search matches, whatever its limit', () => {
    store.insert(entry('abcDEF', { createdAt: 1 }));
    store.insert(entry('xyz', { createdAt: 2 }));
    store.insert(entry('defghi', { createdAt: 3 }));
    store.insert(entry('defzzz', { createdAt: 4, state: 'error' }));
    const all = { nameContains: null, createdFrom: null, createdTo: null, limit: 1 };

    assert.strictEqual(store.countSearch('cache', all, 10), 3);
    assert.strictEqual(store.countSearch('cache', { ...all, nameContains: 'Def' }, 10), 2);
    assert.strictEqual(store.countSearch('cache', { ...all, createdFrom: 2, createdTo: 2 }, 10), 1);
    assert.strictEqual(store.countSearch('error', all, 10), 1);
    assert.strictEqual(store.countSearch('archive', all, 10), 0);
    // Counted up to a maximum
    assert.strictEqual(store.countSearch('cache', all, 2), 2);
  });

  it('should search the entries by the name of their content file', () => {
    store.insert(entry('id1', { contentFile: 'sub/Data.csv', createdAt: 1 }));
    store.insert(entry('id2', { contentFile: 'other.csv', createdAt: 2 }));
    const search = { nameContains: 'data', createdFrom: null, createdTo: null, limit: 0 };

    assert.deepStrictEqual(ids(store.search('cache', search)), ['id1']);
    assert.strictEqual(store.countSearch('cache', search, 10), 1);
  });

  it('should generate ids that sort in creation order', () => {
    mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    try {
      const first = generateCacheEntryId();
      mock.timers.tick(1);
      const second = generateCacheEntryId();
      assert.match(first, /^[0-9a-z]{9}[0-9a-zA-Z]{7}$/);
      assert.ok(first < second);
      assert.notStrictEqual(generateCacheEntryId(), generateCacheEntryId());
    } finally {
      mock.timers.reset();
    }
  });
});
