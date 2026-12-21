import assert from 'node:assert/strict';
import { constants as fsConstants, ReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type { CacheContentEntry, CacheContentUpdateCommand } from '../../../shared/model/domain/engine.model';
import { MAX_CACHE_SEARCH_RESULTS, MAX_CACHE_SEARCH_TOTAL } from '../../../shared/model/domain/engine.model';

import { migrateNorthCache } from '../../migration/migration-service';
import type { CacheMetadataSource, CacheSize } from '../../model/engine.model';
import { CONTENT_FOLDER } from '../../model/engine.model';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { createMock, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type LoggerService from '../logger/logger.service';
import type CacheServiceType from './cache.service';
import CacheMetadataStore, { CACHE_DATABASE_FILE } from './cache-metadata-store';

const nodeRequire = require;

const loggerServiceExports = { __esModule: true, loggerService: createMock<LoggerService>() };

let CacheService: typeof CacheServiceType;
let MAX_ERROR_REASON_LENGTH: number;

before(() => {
  mockModule(nodeRequire, '../logger/logger.service', loggerServiceExports);
  const cacheServiceModule = reloadModule<{ default: typeof CacheServiceType; MAX_ERROR_REASON_LENGTH: number }>(
    nodeRequire,
    './cache.service'
  );
  CacheService = cacheServiceModule.default;
  MAX_ERROR_REASON_LENGTH = cacheServiceModule.MAX_ERROR_REASON_LENGTH;
});

const emptyCommand = (): CacheContentUpdateCommand => ({
  cache: { remove: [], move: [] },
  error: { remove: [], move: [] },
  archive: { remove: [], move: [] }
});

const allEntries = { start: undefined, end: undefined, nameContains: undefined, maxNumberOfFilesReturned: 0 };

describe('CacheService', () => {
  let folder: string;
  let contentFolder: string;
  let logger: PinoLogger;
  let service: CacheServiceType;

  const values = (count: number, from = 0): Buffer =>
    Buffer.from(JSON.stringify(Array.from({ length: count }, (_, i) => ({ pointId: `point${from + i}`, value: from + i }))));

  // The clock is frozen: it moves 1 ms before each content added, so that entries sort in the order they are added
  const addContent = async (...args: Parameters<CacheServiceType['addCacheContent']>): Promise<void> => {
    mock.timers.tick(1);
    await service.addCacheContent(...args);
  };

  const addValues = async (count: number, from = 0, dataSource: { id: string; name: string } | null = null): Promise<void> =>
    addContent(values(count, from), { numberOfElement: count, contentType: 'time-values', dataSource });

  const search = async () => service.searchCacheContent(allEntries);

  const contentFiles = async (): Promise<Array<string>> => (await fs.readdir(contentFolder)).sort();

  /** Read the metadata.db of the north, as another process would */
  const readStore = <T>(read: (store: CacheMetadataStore) => T): T => {
    const store = new CacheMetadataStore(path.join(folder, CACHE_DATABASE_FILE));
    try {
      return read(store);
    } finally {
      store.close();
    }
  };

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-cache-'));
    contentFolder = path.join(folder, CONTENT_FOLDER);
    await fs.mkdir(contentFolder);
    await migrateNorthCache(path.join(folder, CACHE_DATABASE_FILE));
    logger = new PinoLogger();
    mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: new Date('2026-01-01T00:00:00.000Z') });
    service = new CacheService(logger, folder);
    await service.start();
    await service['sweepRun'];
  });

  afterEach(async () => {
    service.stop();
    mock.timers.reset();
    await fs.rm(folder, { recursive: true, force: true });
  });

  describe('start and stop', () => {
    it('should not open the database before it is used', async () => {
      const otherFolder = path.join(folder, 'other');
      const other = new CacheService(logger, otherFolder);
      assert.strictEqual(other.cacheFolder, otherFolder);
      // The folder does not exist yet: the database would fail to open
      other.stop();
    });

    it('should start an empty cache', () => {
      assert.ok(logger.debug.mock.calls.some(call => call.arguments[0] === 'No content in cache'));
      assert.deepStrictEqual(service.getCacheContentSizes(), { cache: 0, error: 0, archive: 0 });
      assert.deepStrictEqual(service.getQueueState(), { contents: 0, oldestCreatedAt: null, contentsToTransform: 0 });
      assert.strictEqual(service.cacheIsEmpty(), true);
    });

    it('should restore the queue and the sizes of the entries cached before a restart', async () => {
      await addValues(3);
      await addContent(Buffer.from('a,b'), { contentType: 'file', contentFilename: 'data.csv' });
      await addValues(2, 3);
      await addValues(1, 5);
      const [, , second, third] = (await search()).cache;
      await service.updateCacheContent({
        ...emptyCommand(),
        cache: {
          remove: [],
          move: [
            { filename: second.filename, to: 'error' },
            { filename: third.filename, to: 'archive' }
          ]
        }
      });
      const sizes = service.getCacheContentSizes();
      service.stop();

      const restarted = new CacheService(logger, folder);
      const sizeEvents: Array<CacheSize> = [];
      restarted.cacheSizeEventEmitter.on('cache-size', size => sizeEvents.push(size));
      await restarted.start();
      await restarted['sweepRun'];
      try {
        assert.deepStrictEqual(restarted.getCacheContentSizes(), sizes);
        assert.deepStrictEqual(sizeEvents, [sizes]);
        assert.strictEqual(restarted.getNumberOfElementsInQueue(), 3);
        assert.strictEqual(restarted.getNumberOfRawFilesInQueue(), 1);
        assert.strictEqual(restarted.getQueueState().contents, 2);
        assert.ok(logger.info.mock.calls.some(call => call.arguments[0] === '2 content in cache'));
        assert.ok(logger.warn.mock.calls.some(call => call.arguments[0] === '1 content errored'));
        assert.ok(logger.debug.mock.calls.some(call => call.arguments[0] === '1 content archived'));
      } finally {
        restarted.stop();
      }
    });

    it('should close the database on stop, and open it again when used', async () => {
      await addValues(1);
      service.stop();
      // Closed: the folder of a deleted north can be removed, even on Windows
      assert.strictEqual(service['_store'], null);

      assert.strictEqual((await search()).cache.length, 1);
      assert.notStrictEqual(service['_store'], null);
    });

    it('should load the totals when the database is opened, even when the cache is not started', async () => {
      await addValues(2);
      await addValues(1, 2);
      const [first] = (await search()).cache;
      await service.updateCacheContent({ ...emptyCommand(), cache: { remove: [], move: [{ filename: first.filename, to: 'error' }] } });
      const sizes = service.getCacheContentSizes();
      service.stop();

      // The cache of a history query that is not started: its retention still runs
      const notStarted = new CacheService(logger, folder);
      try {
        mock.timers.tick(1);
        await notStarted.removeExpiredContent('error', 1 / 3_600_000);
        assert.deepStrictEqual(notStarted.getCacheContentSizes(), { ...sizes, error: 0 });
        assert.strictEqual(notStarted.getQueueState().contents, 1);
      } finally {
        notStarted.stop();
      }
    });

    it('should never open the database again once the cache is disposed of', async () => {
      await addValues(1);
      service.dispose();
      assert.strictEqual(service['_store'], null);
      await assert.rejects(search(), { message: `The cache "${folder}" is deleted` });
      // A retention still running logs the error, and does not open the database
      await service.removeExpiredContent('error', 1);
      assert.strictEqual(service['_store'], null);
    });

    it('should sweep the content folder every hour', async () => {
      const sweep = mock.fn(async () => undefined);
      service['sweep'] = sweep;
      mock.timers.tick(3_600_000);
      assert.strictEqual(sweep.mock.callCount(), 1);
      service.stop();
      mock.timers.tick(3_600_000);
      assert.strictEqual(sweep.mock.callCount(), 1);
    });

    it('should refresh its logger', () => {
      const childLogger = new PinoLogger();
      loggerServiceExports.loggerService = createMock<LoggerService>({ createChildLogger: mock.fn(() => childLogger) });
      service.refreshLogger('north', 'northId', 'North');
      assert.deepStrictEqual(loggerServiceExports.loggerService.createChildLogger.mock.calls[0].arguments, ['north', 'northId', 'North']);
      assert.strictEqual(service['logger'], childLogger);
    });
  });

  describe('sweep', () => {
    const makeOld = async (filename: string): Promise<void> => {
      const old = new Date(Date.now() - 120_000);
      await fs.utimes(path.join(contentFolder, filename), old, old);
    };

    it('should remove the old content files that have no row', async () => {
      await addValues(2);
      await fs.writeFile(path.join(contentFolder, 'orphan'), 'lost content');
      await fs.writeFile(path.join(contentFolder, 'orphan.tmp'), 'interrupted write');
      await fs.writeFile(path.join(contentFolder, 'recent'), 'row not inserted yet');
      await fs.mkdir(path.join(contentFolder, 'folder'));
      await makeOld('orphan');
      await makeOld('orphan.tmp');
      const [first] = (await search()).cache;
      await makeOld(first.filename);

      await service['sweep']();

      const remaining = await contentFiles();
      assert.strictEqual(remaining.length, 3);
      assert.ok(remaining.includes('recent') && remaining.includes('folder') && remaining.includes(first.filename));
      assert.ok(
        logger.warn.mock.calls.some(call => call.arguments[0] === '2 content file(s) without metadata removed from the cache (0 MB)')
      );
    });

    it('should read the content folder by chunks, and stop when the cache is stopped', async () => {
      for (let i = 0; i < 2_500; i++) {
        await fs.writeFile(path.join(contentFolder, `orphan${i}`), '');
      }
      const old = new Date(Date.now() - 120_000);
      for (const filename of await contentFiles()) {
        await fs.utimes(path.join(contentFolder, filename), old, old);
      }
      const sweep = service['sweep']();
      service.stop();
      await sweep;
      // The first chunk of names was read before the stop, nothing was removed after it
      assert.strictEqual((await contentFiles()).length, 2_500);

      await service.start();
      await service['sweepRun'];
      assert.deepStrictEqual(await contentFiles(), []);
    });

    it('should not sweep a content folder holding content cached by a previous version', async () => {
      await fs.mkdir(path.join(folder, 'metadata'));
      await fs.writeFile(path.join(contentFolder, 'legacy.json'), '[]');
      await makeOld('legacy.json');

      await service['sweep']();

      assert.deepStrictEqual(await contentFiles(), ['legacy.json']);
      assert.ok(
        logger.warn.mock.calls.some(
          call => call.arguments[0] === `The content folder "${contentFolder}" is not swept: it holds content cached by a previous version`
        )
      );
    });

    it('should not remove the content of a stream being written, however long it pauses', async () => {
      const source = new PassThrough();
      const adding = addContent(source, { contentType: 'file', contentFilename: 'slow.csv' });
      source.write('first part,');
      // The write stream opens its file asynchronously: wait until it holds the first part (slower on Windows)
      let writing: string | undefined;
      while (!writing || (await fs.readFile(path.join(contentFolder, writing), 'utf-8')) !== 'first part,') {
        await new Promise(resolve => setImmediate(resolve));
        [writing] = await contentFiles();
      }
      await makeOld(writing);

      await service['sweep']();
      assert.deepStrictEqual(await contentFiles(), [writing]);

      source.end('last part');
      await adding;
      const [entry] = (await search()).cache;
      assert.strictEqual(entry.filename, writing);
      assert.strictEqual(await fs.readFile(path.join(contentFolder, writing), 'utf-8'), 'first part,last part');
    });

    it('should not open the database again when stopped before the sweep reads the folder', async () => {
      const sweep = service['sweep']();
      service.stop();
      await sweep;
      assert.strictEqual(service['_store'], null);
    });

    it('should sweep again when restarted during a sweep', async () => {
      const first = service['sweep']();
      service.stop();
      await service.start();
      const second = service['sweepRun'];
      assert.ok(second && second !== first);
      // The end of the first sweep does not forget the sweep running
      const running = Promise.resolve();
      service['sweepRun'] = running;
      await first;
      assert.strictEqual(service['sweepRun'], running);
      await second;
    });

    it('should not run two sweeps at once', () => {
      const first = service['sweep']();
      assert.strictEqual(service['sweep'](), first);
      return first;
    });

    it('should log when the content folder cannot be read', async () => {
      await fs.rm(contentFolder, { recursive: true });
      await service['sweep']();
      assert.ok(logger.warn.mock.calls.some(call => String(call.arguments[0]).startsWith('Could not sweep the content folder')));
    });

    it('should leave a file that cannot be removed to the next sweep', async () => {
      await fs.writeFile(path.join(contentFolder, 'orphan'), '');
      await makeOld('orphan');
      const rm = mock.method(fs, 'rm', async () => {
        throw new Error('locked');
      });
      await service['sweep']();
      rm.mock.restore();
      assert.deepStrictEqual(await contentFiles(), ['orphan']);
      assert.ok(logger.debug.mock.calls.some(call => String(call.arguments[0]).includes('without metadata: locked')));
    });
  });

  describe('addCacheContent', () => {
    it('should write the content, then its row', async () => {
      const sizeEvents: Array<CacheSize> = [];
      const contentSizeEvents: Array<number> = [];
      service.cacheSizeEventEmitter.on('cache-size', size => sizeEvents.push(size));
      service.cacheSizeEventEmitter.on('cache-content-size', size => contentSizeEvents.push(size));
      const content = values(3);

      await addContent(content, {
        numberOfElement: 3,
        contentType: 'time-values',
        dataSource: { id: 'southId', name: 'South' },
        transformerId: 'transformerId'
      });

      const [cached] = (await search()).cache;
      assert.strictEqual(cached.transformerId, 'transformerId');
      assert.strictEqual(cached.attempts, 0);
      assert.strictEqual(cached.lastAttemptAt, null);
      assert.strictEqual(cached.errorReason, null);
      assert.match(cached.filename, /^[0-9a-z]{9}[0-9a-zA-Z]{7}$/);
      assert.deepStrictEqual(cached.metadata, {
        contentFile: `${cached.filename}.json`,
        contentSize: content.length,
        numberOfElement: 3,
        createdAt: cached.metadata.createdAt,
        contentType: 'time-values',
        dataSource: { id: 'southId', name: 'South' }
      });
      assert.deepStrictEqual(await fs.readFile(path.join(contentFolder, cached.filename)), content);
      assert.deepStrictEqual(sizeEvents, [{ cache: content.length, error: 0, archive: 0 }]);
      assert.deepStrictEqual(contentSizeEvents, [content.length]);
      assert.strictEqual(service.getNumberOfElementsInQueue(), 3);
      assert.deepStrictEqual(service.getQueueState(), { contents: 1, oldestCreatedAt: cached.metadata.createdAt, contentsToTransform: 0 });
      assert.strictEqual(service.cacheIsEmpty(), false);
    });

    it('should write a stream and keep the name of a raw file', async () => {
      await addContent(Readable.from([Buffer.from('a,b\n'), Buffer.from('1,2\n')]), {
        contentType: 'file',
        contentFilename: 'data.csv'
      });

      const [cached] = (await search()).cache;
      assert.strictEqual(cached.metadata.contentFile, 'data.csv');
      assert.strictEqual(cached.metadata.contentSize, 8);
      assert.strictEqual(cached.metadata.numberOfElement, 0);
      assert.strictEqual(cached.metadata.dataSource, null);
      assert.strictEqual(cached.transformerId, null);
      assert.strictEqual(service.getNumberOfRawFilesInQueue(), 1);
      assert.strictEqual(service.getNumberOfElementsInQueue(), 0);
    });

    it('should normalize the name of a content, keeping its sub-folders', async () => {
      const names = [
        'sub/data.csv',
        'sub\\deeper\\data.csv',
        '../../etc/data.csv',
        '/absolute/./data.csv',
        '\\\\server\\share\\data.csv',
        'C:\\Windows\\..\\data.csv',
        'c:data.csv',
        'sub//data..csv',
        '..',
        '/'
      ];
      for (const contentFilename of names) {
        await addContent(Buffer.from('a,b'), { contentType: 'file', contentFilename });
      }

      const entries = (await search()).cache;
      assert.deepStrictEqual(
        entries.map(entry => entry.metadata.contentFile),
        [
          'sub/data.csv',
          'sub/deeper/data.csv',
          'etc/data.csv',
          'absolute/data.csv',
          'server/share/data.csv',
          'Windows/data.csv',
          // Not a drive: a valid name on Linux
          'c:data.csv',
          'sub/data..csv',
          `${entries[8].filename}.json`,
          `${entries[9].filename}.json`
        ]
      );
    });

    it('should leave nothing behind when the content cannot be written', async () => {
      const failing = new Readable({
        read() {
          this.push('partial');
          this.destroy(new Error('source failed'));
        }
      });
      await assert.rejects(addContent(failing, { contentType: 'file' }), /source failed/);

      assert.deepStrictEqual(await contentFiles(), []);
      assert.deepStrictEqual((await search()).cache, []);
      assert.deepStrictEqual(service.getCacheContentSizes(), { cache: 0, error: 0, archive: 0 });
    });

    it('should remove the content when its row cannot be inserted', async () => {
      mock.method(service['store'], 'replace', () => {
        throw new Error('disk full');
      });
      await assert.rejects(addValues(1), /disk full/);
      assert.deepStrictEqual(await contentFiles(), []);
      assert.strictEqual(service.cacheIsEmpty(), true);
    });

    it('should debounce the logs of the cache state', async () => {
      const cacheLogs = () => logger.debug.mock.calls.filter(call => String(call.arguments[1]).startsWith('Cache updated')).length;
      await addValues(1);
      await addValues(1);
      assert.strictEqual(cacheLogs(), 1);
      mock.timers.tick(10_000);
      await addValues(1);
      assert.strictEqual(cacheLogs(), 2);
    });
  });

  describe('getCacheContentToSend', () => {
    const read = async (stream: Readable): Promise<Buffer> => {
      const chunks: Array<Buffer> = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.from(chunk as Buffer));
      }
      return Buffer.concat(chunks);
    };

    it('should return nothing when the cache is empty', async () => {
      assert.strictEqual(await service.getCacheContentToSend(100), null);
    });

    it('should return a raw file alone, streamed from its content file', async () => {
      await addContent(Buffer.from('a,b'), { contentType: 'file', contentFilename: 'data.csv' });
      await addContent(Buffer.from('c,d'), { contentType: 'file', contentFilename: 'other.csv' });
      const [first] = (await search()).cache;

      const content = await service.getCacheContentToSend(100);

      assert.deepStrictEqual(content, { filenames: [first.filename], metadata: first.metadata });
      const stream = service.createContentStream(content!);
      assert.ok(stream instanceof ReadStream);
      assert.strictEqual((await read(stream)).toString(), 'a,b');
      assert.strictEqual((await search()).cache.length, 2);
    });

    it('should group the oldest entries of the same type and data source, without splitting one or rewriting a file', async () => {
      const south1 = { id: 'south1', name: 'South 1' };
      await addValues(2, 0, south1);
      await addValues(2, 10, { id: 'south2', name: 'South 2' });
      await addValues(3, 20, south1);
      await addValues(4, 30, south1);
      const [first, , third] = (await search()).cache;
      const files = await contentFiles();

      const content = await service.getCacheContentToSend(6);

      const sent = await read(service.createContentStream(content!));
      assert.deepStrictEqual(JSON.parse(sent.toString()), [
        ...JSON.parse(values(2, 0).toString()),
        ...JSON.parse(values(3, 20).toString())
      ]);
      assert.deepStrictEqual(content, {
        filenames: [first.filename, third.filename],
        // The elements of each array, without its brackets
        arrays: [
          { start: 1, end: values(2, 0).length - 2 },
          { start: 1, end: values(3, 20).length - 2 }
        ],
        metadata: {
          contentFile: first.metadata.contentFile,
          contentSize: sent.length,
          numberOfElement: 5,
          createdAt: first.metadata.createdAt,
          contentType: 'time-values',
          dataSource: south1
        }
      });
      // Nothing changes until the entries are sent
      assert.deepStrictEqual(await contentFiles(), files);
      assert.strictEqual((await search()).cache.length, 4);
      assert.strictEqual(service.getNumberOfElementsInQueue(), 11);
    });

    it('should group arrays with whitespace around their elements, and empty arrays', async () => {
      await addContent(Buffer.from(' \n[ {"a":1} ,\n {"a":2} ]\r\n'), { numberOfElement: 2, contentType: 'time-values' });
      await addContent(Buffer.from('[]'), { numberOfElement: 0, contentType: 'time-values' });
      await addContent(Buffer.from('[ \n ]'), { numberOfElement: 0, contentType: 'time-values' });
      await addContent(Buffer.from('[{"a":3}]'), { numberOfElement: 1, contentType: 'time-values' });

      const content = await service.getCacheContentToSend(100);

      assert.strictEqual(content!.filenames.length, 4);
      const sent = await read(service.createContentStream(content!));
      assert.deepStrictEqual(JSON.parse(sent.toString()), [{ a: 1 }, { a: 2 }, { a: 3 }]);
      assert.strictEqual(content!.metadata.contentSize, sent.length);
      assert.strictEqual(content!.metadata.numberOfElement, 3);
    });

    it('should not group an entry that fills a batch by itself', async () => {
      await addValues(5);
      await addValues(1, 5);
      const content = await service.getCacheContentToSend(5);
      assert.strictEqual(content!.filenames.length, 1);
      assert.strictEqual(content!.metadata.numberOfElement, 5);
    });

    it('should send alone a content that is not a whole JSON array, and stop a group before it', async () => {
      await addContent(Buffer.from('{"compact":true}'), { numberOfElement: 1, contentType: 'time-values' });
      await addValues(1);
      await addContent(Buffer.from('[{"a":1},'), { numberOfElement: 1, contentType: 'time-values' });
      await addValues(1, 1);
      const [compact, valid, truncated] = (await search()).cache;

      const content = await service.getCacheContentToSend(100);
      assert.deepStrictEqual(content!.filenames, [compact.filename]);
      assert.strictEqual((await read(service.createContentStream(content!))).toString(), '{"compact":true}');

      await service.updateCacheContent({ ...emptyCommand(), cache: { remove: [compact.filename], move: [] } });
      assert.deepStrictEqual((await service.getCacheContentToSend(100))!.filenames, [valid.filename]);

      await service.updateCacheContent({ ...emptyCommand(), cache: { remove: [valid.filename], move: [] } });
      assert.deepStrictEqual((await service.getCacheContentToSend(100))!.filenames, [truncated.filename]);
    });

    it('should group contents larger than the bytes read at their ends, up to one whose end was lost', async () => {
      await addValues(300);
      await addValues(300, 300);
      await addValues(300, 600);
      await addValues(1, 900);
      const [first, second, zeroed] = (await search()).cache;
      assert.ok(first.metadata.contentSize > 2 * 4_096);
      // Same size, its end never written (a power loss before the content was flushed to the disk)
      const content = await fs.readFile(path.join(contentFolder, zeroed.filename));
      content.fill(0, content.length - 100);
      await fs.writeFile(path.join(contentFolder, zeroed.filename), content);

      const sent = await service.getCacheContentToSend(1_000);

      assert.deepStrictEqual(sent!.filenames, [first.filename, second.filename]);
      assert.deepStrictEqual(JSON.parse((await read(service.createContentStream(sent!))).toString()), [
        ...JSON.parse(values(300).toString()),
        ...JSON.parse(values(300, 300).toString())
      ]);
    });

    it('should move to error a content altered, and remove an entry whose content is gone', async () => {
      await addValues(1);
      await addValues(1, 1);
      await addValues(1, 2);
      await addValues(1, 3);
      const [first, second, third, fourth] = (await search()).cache;
      await fs.writeFile(path.join(contentFolder, first.filename), values(1).subarray(0, -1));
      await fs.rm(path.join(contentFolder, second.filename));
      const onAltered = mock.fn();

      const content = await service.getCacheContentToSend(100, onAltered);

      assert.deepStrictEqual(content!.filenames, [third.filename, fourth.filename]);
      assert.deepStrictEqual(
        onAltered.mock.calls.map(call => call.arguments[0]),
        [first.metadata]
      );
      const result = await search();
      assert.strictEqual(result.cache.length, 2);
      assert.deepStrictEqual(
        result.error.map(entry => entry.filename),
        [first.filename]
      );
      assert.deepStrictEqual(service.getCacheContentSizes().error, first.metadata.contentSize);
      assert.strictEqual(service.getNumberOfElementsInQueue(), 2);
      const reason = `${first.metadata.contentSize - 1} bytes instead of ${first.metadata.contentSize}`;
      assert.ok(
        logger.error.mock.calls.some(
          call =>
            call.arguments[0] ===
            `Content of cache entry "${first.filename}" does not match its metadata (${reason}): moving it to the error folder`
        )
      );
      assert.ok(logger.error.mock.calls.some(call => String(call.arguments[0]).includes(`"${second.filename}"`)));
      assert.deepStrictEqual(
        readStore(store => store.get(first.filename)!.errorReason),
        `Content does not match its metadata (${reason})`
      );
    });

    it('should move to error a raw file of another size', async () => {
      await addContent(Buffer.from('a,b'), { contentType: 'file' });
      const [entry] = (await search()).cache;
      await fs.writeFile(path.join(contentFolder, entry.filename), 'a');

      assert.strictEqual(await service.getCacheContentToSend(100), null);
      assert.strictEqual(
        readStore(store => store.get(entry.filename)!.errorReason),
        'Content does not match its metadata (1 bytes instead of 3)'
      );
    });

    it('should remove an entry whose content file is gone, and return the next one', async () => {
      await addContent(Buffer.from('a'), { contentType: 'file' });
      await addContent(Buffer.from('b'), { contentType: 'file' });
      const [first, second] = (await search()).cache;
      await fs.rm(path.join(contentFolder, first.filename));

      const content = await service.getCacheContentToSend(100);

      assert.deepStrictEqual(content!.filenames, [second.filename]);
      assert.deepStrictEqual(
        (await search()).cache.map(entry => entry.filename),
        [second.filename]
      );
      assert.strictEqual(service.getNumberOfRawFilesInQueue(), 1);

      await fs.rm(path.join(contentFolder, second.filename));
      assert.strictEqual(await service.getCacheContentToSend(100), null);
      assert.strictEqual(service.cacheIsEmpty(), true);
    });

    it('should send alone an entry whose content cannot be checked for now', async () => {
      await addValues(1);
      await addValues(1, 1);
      const open = mock.method(fs, 'open', async () => {
        throw Object.assign(new Error('locked'), { code: 'EBUSY' });
      });
      const content = await service.getCacheContentToSend(100);
      open.mock.restore();
      assert.strictEqual(content!.filenames.length, 1);
      assert.ok(logger.debug.mock.calls.some(call => String(call.arguments[0]).endsWith(': locked')));
    });

    it('should check the entries of a large group in parallel, and keep their order', async () => {
      for (let i = 0; i < 40; i++) {
        if (i === 30) {
          await addContent(Buffer.from('{"compact":true}'), { numberOfElement: 1, contentType: 'time-values' });
        } else {
          await addValues(1, i);
        }
      }
      const entries = (await search()).cache;
      await fs.writeFile(path.join(contentFolder, entries[20].filename), values(1, 100));

      const content = await service.getCacheContentToSend(100);

      const expected = entries.slice(0, 30).filter((_, i) => i !== 20);
      assert.deepStrictEqual(
        content!.filenames,
        expected.map(entry => entry.filename)
      );
      assert.deepStrictEqual(
        JSON.parse((await read(service.createContentStream(content!))).toString()),
        expected.map(entry => JSON.parse(values(1, Number(entries.indexOf(entry))).toString())[0])
      );
      assert.deepStrictEqual(
        (await search()).error.map(entry => entry.filename),
        [entries[20].filename]
      );
    });

    it('should tell whether every entry of a content is still waiting to be sent', async () => {
      await addValues(1);
      await addValues(1, 1);
      const content = await service.getCacheContentToSend(100);
      assert.strictEqual(service.isStillCached(content!), true);

      await service.updateCacheContent({
        ...emptyCommand(),
        cache: { remove: [], move: [{ to: 'error', filename: content!.filenames[1] }] }
      });
      assert.strictEqual(service.isStillCached(content!), false);
      await service.updateCacheContent({ ...emptyCommand(), cache: { remove: [content!.filenames[0]], move: [] } });
      assert.strictEqual(service.isStillCached(content!), false);
    });
  });

  describe('recordSendFailure', () => {
    it('should count a failed send attempt of each entry still in cache, with its error, and return the most of them', async () => {
      await addValues(1);
      await addValues(1, 1);
      const content = (await service.getCacheContentToSend(100))!;
      const [first] = (await search()).cache;
      await service.updateCacheContent({ ...emptyCommand(), cache: { remove: [], move: [{ to: 'archive', filename: first.filename }] } });
      await service.recordSendFailure({ filenames: [content.filenames[1]], metadata: content.metadata }, 'first error');
      mock.timers.tick(1_000);

      assert.strictEqual(await service.recordSendFailure(content, 'second error'), 2);

      const result = await search();
      assert.deepStrictEqual(
        result.cache.map(({ attempts, lastAttemptAt, errorReason }) => ({ attempts, lastAttemptAt, errorReason })),
        [{ attempts: 2, lastAttemptAt: new Date(Date.now()).toISOString(), errorReason: 'second error' }]
      );
      assert.strictEqual(result.archive[0].attempts, 0);
    });

    it('should keep the beginning of a long error, and record an error not counted', async () => {
      await addValues(1);
      const content = (await service.getCacheContentToSend(100))!;

      assert.strictEqual(await service.recordSendFailure(content, 'x'.repeat(MAX_ERROR_REASON_LENGTH + 1), false), 0);

      const [cached] = (await search()).cache;
      assert.strictEqual(cached.attempts, 0);
      assert.strictEqual(cached.errorReason, `${'x'.repeat(MAX_ERROR_REASON_LENGTH)}…`);
    });
  });

  describe('updateCacheContent', () => {
    it('should remove and move entries between the cache, error and archive', async () => {
      await addValues(1);
      await addValues(2, 1);
      await addContent(Buffer.from('raw'), { contentType: 'file' });
      await addValues(4, 3);
      const [first, second, raw, fourth] = (await search()).cache;
      const sizeEvents: Array<CacheSize> = [];
      service.cacheSizeEventEmitter.on('cache-size', size => sizeEvents.push(size));

      await service.updateCacheContent({
        ...emptyCommand(),
        cache: {
          remove: [first.filename],
          move: [
            { filename: second.filename, to: 'error' },
            { filename: raw.filename, to: 'archive' }
          ]
        }
      });

      let result = await search();
      assert.deepStrictEqual(
        result.cache.map(entry => entry.filename),
        [fourth.filename]
      );
      assert.deepStrictEqual(
        result.error.map(entry => entry.filename),
        [second.filename]
      );
      assert.deepStrictEqual(
        result.archive.map(entry => entry.filename),
        [raw.filename]
      );
      assert.ok(!(await contentFiles()).includes(first.filename));
      assert.deepStrictEqual(service.getCacheContentSizes(), {
        cache: fourth.metadata.contentSize,
        error: second.metadata.contentSize,
        archive: 3
      });
      assert.strictEqual(service.getNumberOfElementsInQueue(), 4);
      assert.strictEqual(service.getNumberOfRawFilesInQueue(), 0);
      assert.deepStrictEqual(sizeEvents, [service.getCacheContentSizes()]);

      await service.updateCacheContent({
        cache: { remove: [], move: [] },
        error: { remove: [], move: [{ filename: second.filename, to: 'cache' }] },
        archive: { remove: [raw.filename], move: [] }
      });

      result = await search();
      // Sent again in creation order: before the entries created after it
      assert.deepStrictEqual(
        result.cache.map(entry => entry.filename),
        [second.filename, fourth.filename]
      );
      assert.deepStrictEqual(result.archive, []);
      assert.strictEqual(service.getNumberOfElementsInQueue(), 6);
      assert.deepStrictEqual(service.getCacheContentSizes().archive, 0);
    });

    it('should send a content edited in the error folder once it is moved back to the cache, with its new size', async () => {
      await addContent(Buffer.from('a,b'), { contentType: 'file' });
      await addContent(Buffer.from('c,d'), { contentType: 'file' });
      const [edited, gone] = (await search()).cache;
      await service.updateCacheContent({
        ...emptyCommand(),
        cache: {
          remove: [],
          move: [
            { filename: edited.filename, to: 'error' },
            { filename: gone.filename, to: 'error' }
          ]
        }
      });
      await fs.writeFile(path.join(contentFolder, edited.filename), 'a,b,fixed');
      await fs.rm(path.join(contentFolder, gone.filename));

      await service.updateCacheContent({
        ...emptyCommand(),
        error: {
          remove: [],
          move: [
            { filename: edited.filename, to: 'cache' },
            { filename: gone.filename, to: 'cache' }
          ]
        }
      });

      assert.deepStrictEqual(service.getCacheContentSizes(), { cache: 12, error: 0, archive: 0 });
      assert.strictEqual(
        readStore(store => store.get(gone.filename)!.contentSize),
        3
      );
      assert.ok(
        logger.debug.mock.calls.some(
          call => call.arguments[0] === `Content "${edited.filename}" moved to the cache with its new size: 9 bytes instead of 3`
        )
      );
      // Sent as it is now, instead of being moved back to the error folder
      assert.deepStrictEqual((await service.getCacheContentToSend(100))!.filenames, [edited.filename]);
    });

    it('should ignore the entries that are not in the folder named', async () => {
      await addValues(1);
      const [first] = (await search()).cache;
      await service.updateCacheContent({
        ...emptyCommand(),
        error: { remove: [first.filename, 'unknown'], move: [{ filename: first.filename, to: 'archive' }] }
      });
      assert.strictEqual((await search()).cache.length, 1);
      assert.ok(logger.debug.mock.calls.some(call => call.arguments[0] === 'Cache entry "unknown" not found in error'));
    });

    it('should remove the row even when the content file cannot be removed', async () => {
      await addValues(1);
      const [first] = (await search()).cache;
      const rm = mock.method(fs, 'rm', async () => {
        throw new Error('locked');
      });
      await service.updateCacheContent({ ...emptyCommand(), cache: { remove: [first.filename], move: [] } });
      rm.mock.restore();
      assert.deepStrictEqual((await search()).cache, []);
      assert.deepStrictEqual(await contentFiles(), [first.filename]);
      assert.ok(logger.debug.mock.calls.some(call => String(call.arguments[0]).includes('it will be removed by the next sweep')));
    });

    it('should release the lock when an update fails', async () => {
      await addValues(1);
      const [first] = (await search()).cache;
      mock.method(service['store'], 'remove', () => {
        throw new Error('database error');
      });
      await assert.rejects(
        service.updateCacheContent({ ...emptyCommand(), cache: { remove: [first.filename], move: [] } }),
        /database error/
      );
      assert.strictEqual(service['updateCache$'], null);
    });
  });

  describe('outputs and transformation inputs', () => {
    const southSource: CacheMetadataSource = {
      source: 'south',
      southId: 'southId',
      southName: 'South',
      queryTime: '2026-01-01T00:00:00.000Z',
      queryStartTime: null,
      queryEndTime: null,
      items: []
    };

    const keepRecords = async (count: number): Promise<CacheContentEntry> => {
      mock.timers.tick(1);
      await service.keepTransformationInput({ type: 'record-list', content: JSON.parse(values(count).toString()) }, southSource, {
        dataSource: { id: 'southId', name: 'South' },
        transformerId: 'transformerId',
        errorReason: 'Transformation failed: boom'
      });
      return (await search()).error.at(-1)!;
    };

    /** An input as the north read it, to replace it (see `readTransformationInput`) */
    const kept = (entry: CacheContentEntry) => ({
      id: entry.filename,
      stateChangedAt: readStore(store => store.get(entry.filename)!.stateChangedAt)
    });

    it('should insert written contents only once committed, and remove discarded ones', async () => {
      mock.timers.tick(1);
      const first = await service.writeCacheContent(values(1), { contentType: 'time-values', numberOfElement: 1 });
      mock.timers.tick(1);
      const second = await service.writeCacheContent(Readable.from([values(2)]), { contentType: 'time-values', numberOfElement: 2 });
      const discarded = await service.writeCacheContent(values(3), { contentType: 'time-values', numberOfElement: 3 });
      assert.strictEqual(service.cacheIsEmpty(), true);
      // Written, not inserted: kept by the sweep
      assert.ok(service['writing'].has(first.id));

      await service.commitCacheContents([first, second]);
      await service.discardCacheContents([discarded]);

      assert.deepStrictEqual(
        (await search()).cache.map(entry => entry.filename),
        [first.id, second.id]
      );
      assert.strictEqual(service.getNumberOfElementsInQueue(), 3);
      assert.deepStrictEqual(await contentFiles(), [first.id, second.id].sort());
      assert.strictEqual(service['writing'].size, 0);
    });

    it('should remove the written contents when they cannot be inserted', async () => {
      const entry = await service.writeCacheContent(values(1), { contentType: 'time-values', numberOfElement: 1 });
      mock.method(service['store'], 'replace', () => {
        throw new Error('disk full');
      });
      await assert.rejects(service.commitCacheContents([entry]), /disk full/);
      assert.deepStrictEqual(await contentFiles(), []);
      assert.strictEqual(service['writing'].size, 0);
    });

    it('should keep the input of a failed transformation in error, with its source', async () => {
      const input = await keepRecords(2);

      assert.strictEqual(input.transformationInput, true);
      assert.strictEqual(input.errorReason, 'Transformation failed: boom');
      assert.strictEqual(input.transformerId, 'transformerId');
      assert.deepStrictEqual(input.metadata, {
        contentFile: `${input.filename}.json`,
        contentSize: values(2).length,
        numberOfElement: 2,
        createdAt: input.metadata.createdAt,
        contentType: 'record-list',
        dataSource: { id: 'southId', name: 'South' }
      });
      assert.deepStrictEqual(service.getCacheContentSizes(), { cache: 0, error: values(2).length, archive: 0 });
      assert.strictEqual(service.cacheIsEmpty(), true);
      assert.deepStrictEqual(await service.readTransformationInput(input.filename), {
        data: { type: 'record-list', content: JSON.parse(values(2).toString()) },
        source: southSource,
        stateChangedAt: kept(input).stateChangedAt
      });
    });

    it('should keep a file input as it is, under its name', async () => {
      const filePath = path.join(folder, 'data.csv');
      await fs.writeFile(filePath, 'a,b');
      await service.keepTransformationInput({ type: 'file', filePath }, southSource, {
        dataSource: null,
        transformerId: null,
        errorReason: 'x'.repeat(MAX_ERROR_REASON_LENGTH + 1)
      });
      mock.timers.tick(1);
      await service.keepTransformationInput({ type: 'file', content: '{}', filename: 'payload.json' }, southSource, {
        dataSource: null,
        transformerId: null,
        errorReason: 'failed'
      });

      const [file, payload] = (await search()).error;
      assert.strictEqual(file.metadata.contentFile, 'data.csv');
      assert.strictEqual(file.errorReason, `${'x'.repeat(MAX_ERROR_REASON_LENGTH)}…`);
      assert.deepStrictEqual(await service.readTransformationInput(file.filename), {
        data: { type: 'file', filePath: path.join(contentFolder, file.filename), filename: 'data.csv' },
        source: southSource,
        stateChangedAt: kept(file).stateChangedAt
      });
      assert.strictEqual(await fs.readFile(path.join(contentFolder, payload.filename), 'utf-8'), '{}');
    });

    it('should write to disk a content waiting for its transformation, neither sent nor counted as to send', async () => {
      await addValues(2);
      const records = JSON.parse(values(3).toString());
      await service.queueInput({ type: 'record-list', content: records }, southSource, { id: 'southId', name: 'South' }, 1_000);
      const filePath = path.join(folder, 'queued.csv');
      await fs.writeFile(filePath, 'a,b');
      await service.queueInput({ type: 'file', filePath, filename: 'data.csv' }, southSource, null, 500);

      const result = await search();
      const [file, recordList] = result.cache.filter(entry => entry.transformationInput);
      assert.strictEqual(file.metadata.createdAt, new Date(500).toISOString());
      assert.strictEqual(file.metadata.contentFile, 'data.csv');
      assert.strictEqual(recordList.metadata.numberOfElement, 3);
      assert.strictEqual(recordList.errorReason, null);
      // A copy of its own: changing it does not change the file queued for the other norths
      assert.notStrictEqual((await fs.stat(path.join(contentFolder, file.filename))).ino, (await fs.stat(filePath)).ino);
      await fs.writeFile(path.join(contentFolder, file.filename), 'edited');
      assert.strictEqual(await fs.readFile(filePath, 'utf-8'), 'a,b');

      // In the size of the cache, not in what is sent
      assert.deepStrictEqual(service.getCacheContentSizes(), { cache: values(2).length + values(3).length + 3, error: 0, archive: 0 });
      assert.partialDeepStrictEqual(service.getQueueState(), { contents: 1, contentsToTransform: 2 });
      assert.strictEqual(service.getNumberOfElementsInQueue(), 2);
      assert.strictEqual(service.getNumberOfRawFilesInQueue(), 0);
      assert.strictEqual(service.hasPendingInputs(), true);
      assert.deepStrictEqual((await service.getCacheContentToSend(100))!.filenames.length, 1);

      // The oldest received first
      assert.strictEqual(service.nextInput(), file.filename);
      assert.deepStrictEqual(await service.readTransformationInput(recordList.filename), {
        data: { type: 'record-list', content: records },
        source: southSource,
        stateChangedAt: Date.now()
      });

      // Counted the same once the cache is opened again
      service.stop();
      await service.start();
      assert.strictEqual(service.hasPendingInputs(), true);
      assert.strictEqual(service.getQueueState().contents, 1);
    });

    it('should clone a file where the file system can, copy it elsewhere', async () => {
      const filePath = path.join(folder, 'queued.csv');
      await fs.writeFile(filePath, 'a,b');
      const copyFile = mock.method(fs, 'copyFile');
      await service.queueInput({ type: 'file', filePath }, southSource, null, 1);

      const [input] = (await search()).cache;
      // Node.js copies the file when it cannot clone it
      assert.deepStrictEqual(copyFile.mock.calls[0].arguments, [
        filePath,
        path.join(contentFolder, input.filename),
        fsConstants.COPYFILE_FICLONE
      ]);
      assert.strictEqual(await fs.readFile(path.join(contentFolder, input.filename), 'utf-8'), 'a,b');
      assert.strictEqual(input.metadata.contentSize, 3);
    });

    it('should replace a content written to disk with its outputs, and move to error one that cannot be transformed', async () => {
      await service.queueInput({ type: 'record-list', content: [] }, southSource, null, 1);
      await service.queueInput({ type: 'record-list', content: [] }, southSource, null, 2);
      const [transformed, failing] = (await search()).cache;
      const output = await service.writeCacheContent(values(1), { contentType: 'time-values', numberOfElement: 1 });

      assert.strictEqual(await service.commitCacheContents([output], kept(transformed)), true);
      await service.failInput(failing.filename, 'Transformation failed: boom');
      // Not a content written to disk any more: left as it is
      await service.failInput(output.id, 'Transformation failed: boom');

      const result = await search();
      assert.deepStrictEqual(
        result.cache.map(entry => entry.filename),
        [output.id]
      );
      assert.deepStrictEqual(
        result.error.map(entry => [entry.filename, entry.errorReason, entry.transformationInput]),
        [[failing.filename, 'Transformation failed: boom', true]]
      );
      assert.strictEqual(service.hasPendingInputs(), false);
      assert.strictEqual(service.nextInput(), null);
      assert.strictEqual(service.getQueueState().contents, 1);
      assert.deepStrictEqual(service.getCacheContentSizes(), { cache: values(1).length, error: 2, archive: 0 });
    });

    it('should not read an output or a missing entry as an input', async () => {
      await addValues(1);
      const [output] = (await search()).cache;
      assert.strictEqual(await service.readTransformationInput(output.filename), null);
      assert.strictEqual(await service.readTransformationInput('missing'), null);
    });

    it('should replace an input with its outputs at once', async () => {
      const input = await keepRecords(2);
      const output = await service.writeCacheContent(values(2), { contentType: 'time-values', numberOfElement: 2 });

      assert.strictEqual(await service.commitCacheContents([output], kept(input)), true);

      const result = await search();
      assert.deepStrictEqual(result.error, []);
      assert.deepStrictEqual(
        result.cache.map(entry => entry.filename),
        [output.id]
      );
      assert.deepStrictEqual(await contentFiles(), [output.id]);
      assert.deepStrictEqual(service.getCacheContentSizes(), { cache: values(2).length, error: 0, archive: 0 });
    });

    it('should not remove an output given as the input replaced', async () => {
      await addValues(1);
      const [existing] = (await search()).cache;
      const output = await service.writeCacheContent(values(2), { contentType: 'time-values', numberOfElement: 2 });

      assert.strictEqual(await service.commitCacheContents([output], kept(existing)), false);

      assert.deepStrictEqual(
        (await search()).cache.map(entry => entry.filename),
        [existing.filename]
      );
      assert.ok(!(await contentFiles()).includes(output.id));
    });

    it('should discard the outputs of an input moved or removed since it was read', async () => {
      const archived = await keepRecords(1);
      const removed = await keepRecords(1);
      const read = kept(archived);
      mock.timers.tick(1);
      await service.updateCacheContent({
        ...emptyCommand(),
        error: { remove: [removed.filename], move: [{ filename: archived.filename, to: 'archive' }] }
      });
      const first = await service.writeCacheContent(values(1), { contentType: 'time-values', numberOfElement: 1 });
      const second = await service.writeCacheContent(values(1), { contentType: 'time-values', numberOfElement: 1 });

      assert.strictEqual(await service.commitCacheContents([first], read), false);
      assert.strictEqual(await service.commitCacheContents([second], { id: removed.filename, stateChangedAt: 0 }), false);

      const result = await search();
      assert.deepStrictEqual(result.cache, []);
      assert.deepStrictEqual(
        result.archive.map(entry => entry.filename),
        [archived.filename]
      );
      assert.deepStrictEqual(await contentFiles(), [archived.filename]);
    });

    it('should record a new failure of an input, keeping it in error', async () => {
      const input = await keepRecords(1);
      service.recordTransformationFailure(input.filename, 'Transformation failed: again');
      const [kept] = (await search()).error;
      assert.strictEqual(kept.errorReason, 'Transformation failed: again');
      assert.strictEqual(kept.metadata.createdAt, input.metadata.createdAt);
    });

    it('should return the inputs moved to the cache instead of moving them, and move the others', async () => {
      const input = await keepRecords(1);
      await addValues(1);
      const [output] = (await search()).cache;
      await service.updateCacheContent({ ...emptyCommand(), cache: { remove: [], move: [{ filename: output.filename, to: 'error' }] } });

      const inputs = await service.updateCacheContent({
        ...emptyCommand(),
        error: {
          remove: [],
          move: [
            { filename: input.filename, to: 'cache' },
            { filename: output.filename, to: 'cache' }
          ]
        }
      });

      assert.deepStrictEqual(inputs, [input.filename]);
      const result = await search();
      assert.deepStrictEqual(
        result.error.map(entry => entry.filename),
        [input.filename]
      );
      assert.deepStrictEqual(
        result.cache.map(entry => entry.filename),
        [output.filename]
      );

      // Archived, then moved back to the cache: transformed again too
      await service.updateCacheContent({ ...emptyCommand(), error: { remove: [], move: [{ filename: input.filename, to: 'archive' }] } });
      assert.deepStrictEqual(
        await service.updateCacheContent({
          ...emptyCommand(),
          archive: { remove: [], move: [{ filename: input.filename, to: 'cache' }] }
        }),
        [input.filename]
      );
      assert.strictEqual((await search()).archive[0].filename, input.filename);
    });
  });

  describe('searchCacheContent and getFileFromCache', () => {
    it('should search the entries of each folder', async () => {
      await addValues(1);
      mock.timers.tick(60_000);
      await addValues(1, 1);
      mock.timers.tick(60_000);
      await addValues(1, 2);
      const [first, second, third] = (await search()).cache;
      await service.updateCacheContent({ ...emptyCommand(), cache: { remove: [], move: [{ filename: third.filename, to: 'archive' }] } });

      const result = await service.searchCacheContent({
        start: '2026-01-01T00:01:00.000Z',
        end: '2026-01-01T00:03:00.000Z',
        nameContains: undefined,
        maxNumberOfFilesReturned: 0
      });
      assert.strictEqual(result.searchDate, '2026-01-01T00:02:00.003Z');
      assert.deepStrictEqual(
        result.cache.map(entry => entry.filename),
        [second.filename]
      );
      assert.deepStrictEqual(
        result.archive.map(entry => entry.filename),
        [third.filename]
      );
      assert.strictEqual(first.metadata.createdAt, '2026-01-01T00:00:00.001Z');

      const byName = await service.searchCacheContent({ ...allEntries, nameContains: first.filename.slice(-7).toLowerCase() });
      assert.deepStrictEqual(
        byName.cache.map(entry => entry.filename),
        [first.filename]
      );
      const limited = await service.searchCacheContent({ ...allEntries, start: 'not a date', maxNumberOfFilesReturned: 1 });
      assert.deepStrictEqual(
        limited.cache.map(entry => entry.filename),
        [first.filename]
      );
      // The totals count the entries matched beyond the limit
      assert.deepStrictEqual(limited.totals, { cache: 2, error: 0, archive: 1 });
      assert.deepStrictEqual(result.totals, { cache: 1, error: 0, archive: 1 });
      assert.deepStrictEqual(byName.totals, { cache: 1, error: 0, archive: 0 });
    });

    it('should cap the number of entries returned per folder', async () => {
      const searchMock = mock.method(service['store'], 'search');
      for (const maxNumberOfFilesReturned of [0, Number.NaN, 50_000, 10_000, 5, 2.5]) {
        await service.searchCacheContent({ ...allEntries, maxNumberOfFilesReturned });
      }

      const limits = searchMock.mock.calls.filter((_, i) => i % 3 === 0).map(call => call.arguments[1].limit);
      assert.deepStrictEqual(limits, [10_000, 10_000, 10_000, 10_000, 5, 2]);
      assert.strictEqual(MAX_CACHE_SEARCH_RESULTS, 10_000);
    });

    it('should count the entries of each folder up to a maximum', async () => {
      const countMock = mock.method(service['store'], 'countSearch');
      await service.searchCacheContent(allEntries);

      assert.deepStrictEqual(
        countMock.mock.calls.map(call => [call.arguments[0], call.arguments[2]]),
        [
          ['cache', MAX_CACHE_SEARCH_TOTAL],
          ['error', MAX_CACHE_SEARCH_TOTAL],
          ['archive', MAX_CACHE_SEARCH_TOTAL]
        ]
      );
      assert.strictEqual(MAX_CACHE_SEARCH_TOTAL, 100_000);
    });

    it('should read the content of an entry', async () => {
      await addContent(Buffer.from('a,b\n1,2'), { contentType: 'file', contentFilename: 'data.csv' });
      const [cached] = (await search()).cache;

      assert.deepStrictEqual(await service.getFileFromCache('cache', cached.filename), {
        content: 'a,b\n1,2',
        contentFilename: 'data.csv',
        totalSize: 7,
        truncated: false,
        contentType: 'csv'
      });
    });

    it('should not read the content of an entry of another folder, nor another file', async () => {
      await addValues(1);
      const [cached] = (await search()).cache;
      await assert.rejects(service.getFileFromCache('error', cached.filename), /not found in error/);
      await assert.rejects(service.getFileFromCache('cache', `../${CACHE_DATABASE_FILE}`), /not found in cache/);
      await assert.rejects(service.getFileFromCache('cache', 'unknown'), /not found in cache/);
    });
  });

  describe('cacheIsFull', () => {
    it('should never be full without a maximum size', async () => {
      await addValues(10);
      assert.strictEqual(service.cacheIsFull(0), false);
    });

    it('should warn once a minute when the cache is full', async () => {
      await addContent(Buffer.alloc(2 * 1024 * 1024), { contentType: 'file' });
      const fullWarnings = () =>
        logger.warn.mock.calls.filter(call => String(call.arguments[0]).includes('exceeding the maximum allowed size')).length;

      assert.strictEqual(service.cacheIsFull(1), true);
      assert.strictEqual(service.cacheIsFull(1), true);
      assert.strictEqual(fullWarnings(), 1);
      mock.timers.tick(60_000);
      assert.strictEqual(service.cacheIsFull(1), true);
      assert.strictEqual(service.cacheIsFull(3), false);
      assert.strictEqual(fullWarnings(), 2);
    });
  });

  describe('cleanups', () => {
    const megabyte = (fill: string): Buffer => Buffer.alloc(1024 * 1024, fill);

    it('should keep the error folder under its maximum size, removing the entries moved there first', async () => {
      for (const fill of ['a', 'b', 'c', 'd']) {
        await addContent(megabyte(fill), { contentType: 'file' });
      }
      const cached = (await search()).cache;
      // Moved in another order than created
      for (const entry of [cached[2], cached[0], cached[3], cached[1]]) {
        mock.timers.tick(1_000);
        await service.updateCacheContent({ ...emptyCommand(), cache: { remove: [], move: [{ filename: entry.filename, to: 'error' }] } });
      }

      await service.enforceFolderMaxSize('error', 0);
      await service.enforceFolderMaxSize('error', 4);
      assert.strictEqual((await search()).error.length, 4);

      await service.enforceFolderMaxSize('error', 3);

      // Under 90% of 3 MB: the two first moved are removed
      assert.deepStrictEqual(
        (await search()).error.map(entry => entry.filename),
        [cached[1].filename, cached[3].filename]
      );
      assert.strictEqual(service.getCacheContentSizes().error, 2 * 1024 * 1024);
      assert.deepStrictEqual((await contentFiles()).length, 2);
      assert.ok(logger.warn.mock.calls.some(call => call.arguments[0] === '2 file(s) removed from the error folder to keep it under 3 MB'));
    });

    it('should log and release the lock when the error folder cannot be reduced', async () => {
      await addContent(megabyte('a'), { contentType: 'file' });
      const [first] = (await search()).cache;
      await service.updateCacheContent({ ...emptyCommand(), cache: { remove: [], move: [{ filename: first.filename, to: 'error' }] } });
      mock.method(service['store'], 'remove', () => {
        throw new Error('database error');
      });

      await service.enforceFolderMaxSize('error', 0.5);

      assert.ok(
        logger.error.mock.calls.some(call => call.arguments[0] === 'Could not reduce the size of the error folder: database error')
      );
      assert.strictEqual(service['updateCache$'], null);
    });

    it('should stop when the error folder has nothing left to remove', async () => {
      service['cacheSize'].error = 10 * 1024 * 1024;
      await service.enforceFolderMaxSize('error', 1);
      assert.strictEqual(service['updateCache$'], null);
    });

    it('should remove the entries errored or archived for longer than their retention duration', async () => {
      await addValues(1);
      await addValues(1, 1);
      await addValues(1, 2);
      const [first, second, third] = (await search()).cache;
      await service.updateCacheContent({
        ...emptyCommand(),
        cache: {
          remove: [],
          move: [
            { filename: first.filename, to: 'error' },
            { filename: second.filename, to: 'archive' }
          ]
        }
      });
      mock.timers.tick(3_600_000);
      await service.updateCacheContent({ ...emptyCommand(), cache: { remove: [], move: [{ filename: third.filename, to: 'error' }] } });
      mock.timers.tick(1);

      await service.removeExpiredContent('error', 0);
      assert.strictEqual((await search()).error.length, 2);

      await service.removeExpiredContent('error', 1);
      await service.removeExpiredContent('archive', 2);

      const result = await search();
      assert.deepStrictEqual(
        result.error.map(entry => entry.filename),
        [third.filename]
      );
      assert.strictEqual(result.archive.length, 1);
      assert.deepStrictEqual(await contentFiles(), [third.filename, second.filename].sort());
      assert.strictEqual(service.getCacheContentSizes().error, third.metadata.contentSize);
    });

    it('should log and release the lock when a cleanup fails', async () => {
      await addValues(1);
      const [first] = (await search()).cache;
      await service.updateCacheContent({ ...emptyCommand(), cache: { remove: [], move: [{ filename: first.filename, to: 'error' }] } });
      mock.method(service['store'], 'remove', () => {
        throw new Error('database error');
      });
      mock.timers.tick(1);
      await service.removeExpiredContent('error', 1 / 3_600_000);
      assert.ok(
        logger.error.mock.calls.some(call => call.arguments[0] === 'Could not remove the content of the error folder: database error')
      );
      assert.strictEqual(service['updateCache$'], null);
    });

    it('should remove every entry of the cache, error and archive folders', async () => {
      await addValues(1);
      await addValues(1, 1);
      await addValues(1, 2);
      const [first, second] = (await search()).cache;
      await service.updateCacheContent({
        ...emptyCommand(),
        cache: {
          remove: [],
          move: [
            { filename: first.filename, to: 'error' },
            { filename: second.filename, to: 'archive' }
          ]
        }
      });
      const sizeEvents: Array<CacheSize> = [];
      service.cacheSizeEventEmitter.on('cache-size', size => sizeEvents.push(size));

      await service.removeAllCacheContent();

      const result = await search();
      assert.deepStrictEqual([result.cache, result.error, result.archive], [[], [], []]);
      assert.deepStrictEqual(await contentFiles(), []);
      assert.deepStrictEqual(sizeEvents, [{ cache: 0, error: 0, archive: 0 }]);
      assert.strictEqual(service.cacheIsEmpty(), true);
      assert.strictEqual(service.getNumberOfElementsInQueue(), 0);
    });

    it('should keep the entries added while the cache is emptied', async () => {
      await addValues(1);
      const removeAll = service.removeAllCacheContent();
      mock.timers.tick(1);
      await addValues(1, 1);
      await removeAll;
      assert.strictEqual((await search()).cache.length, 1);
      assert.strictEqual(service.getQueueState().contents, 1);
    });
  });
});
