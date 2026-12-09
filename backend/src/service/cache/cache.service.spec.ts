import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import { CacheContentUpdateCommand, CacheMetadata, DataFolderType } from '../../../shared/model/domain/engine.model';

import { CONTENT_FOLDER, METADATA_FOLDER } from '../../model/engine.model';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { createMock, mockBaseFolders, mockModule, reloadModule, seq } from '../../tests/utils/test-utils';
import DeferredPromise from '../deferred-promise';
import type LoggerService from '../logger/logger.service';
import type * as Utils from '../utils';
import type CacheServiceType from './cache.service';

const nodeRequire = createRequire(import.meta.url);

const sha256 = (content: string): string => `sha256:${createHash('sha256').update(content).digest('hex')}`;

// Mocked module exports: the same objects for the whole file, their functions are replaced before each test
const realUtils: typeof Utils = nodeRequire('../utils');
const createUtilsMocks = () => ({
  determineContentTypeFromFilename: mock.fn<typeof Utils.determineContentTypeFromFilename>(),
  generateRandomId: mock.fn<typeof Utils.generateRandomId>(),
  processCacheFileContent: mock.fn<typeof Utils.processCacheFileContent>()
});
const utilsExports = { ...realUtils, ...createUtilsMocks() };
const loggerServiceExports = { __esModule: true, loggerService: createMock<LoggerService>() };

let CacheService: typeof CacheServiceType;

before(() => {
  mockModule(nodeRequire, '../utils', utilsExports);
  mockModule(nodeRequire, '../logger/logger.service', loggerServiceExports);
  CacheService = reloadModule<{ default: typeof CacheServiceType }>(nodeRequire, './cache.service').default;
});

const fileList: Array<{ filename: string; metadata: CacheMetadata }> = [
  {
    filename: 'file1.json',
    metadata: {
      contentFile: 'file1-123456.json',
      contentSize: 100,
      numberOfElement: 3,
      createdAt: testData.constants.dates.DATE_1,
      contentType: 'record-list'
    }
  },
  {
    filename: 'file2.json',
    metadata: {
      contentFile: 'file2-123456.json',
      contentSize: 100,
      numberOfElement: 4,
      createdAt: testData.constants.dates.DATE_2,
      contentType: 'record-list'
    }
  },
  {
    filename: 'file3.json',
    metadata: {
      contentFile: 'file3-123456.csv',
      contentSize: 100,
      numberOfElement: 0,
      createdAt: testData.constants.dates.DATE_3,
      contentType: 'file'
    }
  },
  {
    filename: 'file4.json',
    metadata: {
      contentFile: 'file4-123456.json',
      contentSize: 100,
      numberOfElement: 6,
      createdAt: testData.constants.dates.FAKE_NOW,
      contentType: 'record-list'
    }
  },
  {
    filename: 'file5.json',
    metadata: {
      contentFile: 'file5-123456.csv',
      contentSize: 100,
      numberOfElement: 0,
      createdAt: testData.constants.dates.FAKE_NOW,
      contentType: 'file'
    }
  },
  {
    filename: 'file6.json',
    metadata: {
      contentFile: 'file6-123456.json',
      contentSize: 100,
      numberOfElement: 9,
      createdAt: testData.constants.dates.FAKE_NOW,
      contentType: 'record-list'
    }
  }
];

describe('CacheService', () => {
  let service: CacheServiceType;
  let logger: PinoLogger;

  let readFileMock: ReturnType<typeof mock.fn>;
  let readdirMock: ReturnType<typeof mock.fn>;
  let writeFileMock: ReturnType<typeof mock.fn>;
  let statMock: ReturnType<typeof mock.fn>;
  let renameMock: ReturnType<typeof mock.fn>;
  let rmMock: ReturnType<typeof mock.fn>;

  beforeEach(() => {
    Object.assign(utilsExports, createUtilsMocks());
    loggerServiceExports.loggerService = createMock<LoggerService>();

    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW).getTime() });

    logger = new PinoLogger();
    const folders = mockBaseFolders('northId');
    service = new CacheService(logger, folders.cache, folders.error, folders.archive);

    readFileMock = mock.method(fs, 'readFile', mock.fn());
    readdirMock = mock.method(fs, 'readdir', mock.fn());
    writeFileMock = mock.method(fs, 'writeFile', mock.fn());
    statMock = mock.method(fs, 'stat', mock.fn());
    renameMock = mock.method(fs, 'rename', mock.fn());
    rmMock = mock.method(fs, 'rm', mock.fn());
  });

  afterEach(() => {
    service.cacheSizeEventEmitter.removeAllListeners();
    mock.restoreAll();
    mock.timers.reset();
  });

  /** Await a promise whose code waits on the mocked setTimeout (rename retries), moving the clock until it settles. */
  const runWithTimers = async <T>(promise: Promise<T>): Promise<T> => {
    let settled = false;
    const tracked = promise.finally(() => {
      settled = true;
    });
    // Also settled when rejected: the caller asserts on the rejection
    tracked.catch(() => undefined);
    while (!settled) {
      await new Promise(resolve => setImmediate(resolve));
      mock.timers.tick(100);
    }
    return tracked;
  };

  it('should be properly initialized with files in cache', async () => {
    const emitEventMock = mock.method(service.cacheSizeEventEmitter, 'emit', mock.fn());
    const files: Record<string, Record<string, CacheMetadata | null>> = {
      [service.cacheFolder]: { file1: fileList[0].metadata, file2: fileList[1].metadata, bad: null },
      [service.errorFolder]: { file3: fileList[2].metadata, file4: fileList[3].metadata, bad: null },
      [service.archiveFolder]: { file5: fileList[4].metadata, file6: fileList[5].metadata, bad: null }
    };
    // Every content file has its metadata: nothing to remove
    readdirMock.mock.mockImplementation(async (folder: string) => Object.keys(files[path.dirname(folder)]));
    readFileMock.mock.mockImplementation(async (filePath: string) => {
      const metadata = files[path.dirname(path.dirname(filePath))][path.basename(filePath)];
      if (!metadata) {
        throw new Error('read error');
      }
      return JSON.stringify(metadata);
    });

    await service.start();

    assert.strictEqual(rmMock.mock.calls.length, 0);

    // Check initial queue sort based on date
    const expectedQueueLength = 2; // Only valid files in 'cache' folder
    assert.strictEqual(service['queue'].length, expectedQueueLength);
    assert.ok(service.getCacheContentSizes().cache > 0);
    // The freshly-scanned folder sizes must be published so the metrics services
    // reflect pre-existing backlog immediately after startup.
    const startEmit = emitEventMock.mock.calls.find(c => c.arguments[0] === 'cache-size');
    assert.ok(startEmit, 'cache-size must be emitted after the initial folder scan');
    assert.deepStrictEqual(startEmit!.arguments[1], service['cacheSize']);

    assert.ok(logger.error.mock.calls.some(c => String(c.arguments[0]).includes('Error while reading cache file')));
    assert.ok(logger.error.mock.calls.some(c => String(c.arguments[0]).includes('Error while reading errored file')));
    assert.ok(logger.error.mock.calls.some(c => String(c.arguments[0]).includes('Error while reading archived file')));
    assert.ok(logger.info.mock.calls.some(c => c.arguments[0] === `${expectedQueueLength} content in cache`));
    assert.ok(logger.warn.mock.calls.some(c => c.arguments[0] === '3 content errored'));
    assert.ok(logger.debug.mock.calls.some(c => c.arguments[0] === '3 content archived'));
  });

  it('should refresh logger', () => {
    const newLogger = new PinoLogger();
    const createChildLoggerMock = loggerServiceExports.loggerService.createChildLogger;
    createChildLoggerMock.mock.mockImplementation(() => newLogger);
    service.refreshLogger('north', 'id', 'name');
    assert.strictEqual(createChildLoggerMock.mock.calls[0].arguments[0], 'north');
    assert.strictEqual(createChildLoggerMock.mock.calls[0].arguments[1], 'id');
    assert.strictEqual(createChildLoggerMock.mock.calls[0].arguments[2], 'name');
    assert.strictEqual(service['logger'], newLogger);
  });

  it('should not clear timeouts, reset flags, and remove listeners when stopping', () => {
    const clearTimeoutMock = mock.method(global, 'clearTimeout', mock.fn());

    service['cacheSizeWarningDebounceTimeout'] = null;
    service['cacheLogDebounceTimeout'] = null;
    service['cacheSizeWarningDebounceFlag'] = true;
    service['cacheLogDebounceFlag'] = true;

    const removeAllListenersMock = mock.method(service.cacheSizeEventEmitter, 'removeAllListeners', mock.fn());

    service.stop();

    assert.strictEqual(clearTimeoutMock.mock.calls.length, 0);

    assert.strictEqual(service['cacheSizeWarningDebounceTimeout'], null);
    assert.strictEqual(service['cacheLogDebounceTimeout'], null);
    assert.strictEqual(service['cacheSizeWarningDebounceFlag'], false);
    assert.strictEqual(service['cacheLogDebounceFlag'], false);
    assert.ok(removeAllListenersMock.mock.calls.length > 0);
  });

  it('should clear timeouts, reset flags, and remove listeners', () => {
    const clearTimeoutMock = mock.method(global, 'clearTimeout', mock.fn());

    const mockSizeTimeout = setTimeout(() => {
      // Do nothing
    }, 10000);
    const mockLogTimeout = setTimeout(() => {
      // Do nothing
    }, 10000);

    service['cacheSizeWarningDebounceTimeout'] = mockSizeTimeout;
    service['cacheLogDebounceTimeout'] = mockLogTimeout;
    service['cacheSizeWarningDebounceFlag'] = true;
    service['cacheLogDebounceFlag'] = true;

    const removeAllListenersMock = mock.method(service.cacheSizeEventEmitter, 'removeAllListeners', mock.fn());

    service.stop();

    assert.ok(clearTimeoutMock.mock.calls.some(c => c.arguments[0] === mockSizeTimeout));
    assert.ok(clearTimeoutMock.mock.calls.some(c => c.arguments[0] === mockLogTimeout));

    assert.strictEqual(service['cacheSizeWarningDebounceTimeout'], null);
    assert.strictEqual(service['cacheLogDebounceTimeout'], null);
    assert.strictEqual(service['cacheSizeWarningDebounceFlag'], false);
    assert.strictEqual(service['cacheLogDebounceFlag'], false);
    assert.ok(removeAllListenersMock.mock.calls.length > 0);
  });

  it('should wait for pending updateCache$ and compactQueue$ tasks to resolve', async () => {
    let resolveUpdate: (value: void | PromiseLike<void>) => void;
    const updatePromise = new Promise<void>(resolve => {
      resolveUpdate = resolve;
    });

    service['updateCache$'] = { promise: updatePromise } as DeferredPromise;

    let isFinished = false;
    const waitCall = service['waitCacheUpdateTasks']().then(() => {
      isFinished = true;
    });

    assert.strictEqual(isFinished, false);
    resolveUpdate!();
    await waitCall;
    assert.strictEqual(isFinished, true);
  });

  it('should resolve immediately if no tasks are pending', async () => {
    // Setup: Ensure properties are null
    service['updateCache$'] = null;

    // Execute
    await assert.doesNotReject(service['waitCacheUpdateTasks']());
  });

  it('should wait for tasks and return null if queue is empty', async () => {
    const waitCacheUpdateTasks = mock.fn(async () => undefined);
    service['waitCacheUpdateTasks'] = waitCacheUpdateTasks;
    service['queue'] = [];

    const result = await service.getCacheContentToSend(100);

    assert.ok(waitCacheUpdateTasks.mock.calls.length > 0);
    assert.strictEqual(result, null);
  });

  it('should return item directly if content type is "file"', async () => {
    const item = { filename: 'file1.txt', metadata: { contentType: 'file' } as CacheMetadata };
    service['queue'] = [item];
    const waitCacheUpdateTasks = mock.fn(async () => undefined);
    service['waitCacheUpdateTasks'] = waitCacheUpdateTasks;
    const compactQueue = mock.method(service, 'compactQueue', () => undefined);

    const result = await service.getCacheContentToSend(100);

    assert.ok(waitCacheUpdateTasks.mock.calls.length > 0);
    assert.strictEqual(compactQueue.mock.calls.length, 0);
    assert.deepStrictEqual(result, item);
  });

  it('should compact queue and return item if content type is not "file"', async () => {
    const item = { filename: 'data.json', metadata: { contentType: 'record-list' } as CacheMetadata };
    service['queue'] = [item];

    const waitCacheUpdateTasks = mock.fn(async () => undefined);
    service['waitCacheUpdateTasks'] = waitCacheUpdateTasks;
    const compactQueue = mock.method(service, 'compactQueue', () => undefined);

    const maxGroupCount = 50;
    const result = await service.getCacheContentToSend(maxGroupCount);

    assert.ok(waitCacheUpdateTasks.mock.calls.length > 0);
    assert.deepStrictEqual(compactQueue.mock.calls[0].arguments, [maxGroupCount, 'record-list', null]);
    assert.deepStrictEqual(result, item);
  });

  it('should test if cache is empty', () => {
    assert.strictEqual(service.cacheIsEmpty(), true);
  });

  it('should test if cache is full ', () => {
    assert.strictEqual(service.cacheIsFull(0), false);

    // Only the cache folder counts: the error and archive folders have their own limits
    service['cacheSize'] = { cache: 1024 * 1024, error: 1024 * 1024 * 10, archive: 1024 * 1024 * 10 };
    assert.strictEqual(service.cacheIsFull(2), false);
    assert.strictEqual(service['cacheSizeWarningDebounceTimeout'], null);
    service['cacheSize'] = { cache: 1024 * 1024 * 3, error: 0, archive: 0 };
    assert.strictEqual(service.cacheIsFull(2), true);
    assert.notStrictEqual(service['cacheSizeWarningDebounceTimeout'], null);
    assert.strictEqual(service.cacheIsFull(2), true);
    assert.notStrictEqual(service['cacheSizeWarningDebounceTimeout'], null);
    assert.ok(service['cacheSizeWarningDebounceFlag']);
    mock.timers.tick(60_000);
    assert.ok(!service['cacheSizeWarningDebounceFlag']);
  });

  it('should not scan a folder under its max size', async () => {
    service['cacheSize'] = { cache: 0, error: 1024 * 1024, archive: 0 };
    const readMetadata = mock.fn(async () => []);
    service['readCacheMetadataFiles'] = readMetadata;
    await service.enforceFolderMaxSize('error', 0);
    await service.enforceFolderMaxSize('error', 2);
    assert.strictEqual(readMetadata.mock.calls.length, 0);
  });

  it('should remove the oldest files of a folder over its max size, down to 90% of it', async () => {
    service['cacheSize'] = { cache: 0, error: 0, archive: 1024 * 1024 * 3 };
    const files = [
      { filename: 'newest', metadata: { createdAt: '2020-01-03T00:00:00.000Z', contentSize: 1024 * 1024 } },
      { filename: 'oldest', metadata: { createdAt: '2020-01-01T00:00:00.000Z', contentSize: 1024 * 1024 } },
      { filename: 'middle', metadata: { createdAt: '2020-01-02T00:00:00.000Z', contentSize: 1024 * 1024 } }
    ];
    service['readCacheMetadataFiles'] = mock.fn(async () => files as Array<{ filename: string; metadata: CacheMetadata }>);
    const removed: Array<string> = [];
    service['removeContent'] = mock.fn(async (folder: DataFolderType, filename: string) => {
      removed.push(filename);
      service['cacheSize'][folder] -= 1024 * 1024;
    });

    // 3 MB over a 2 MB limit: removing the oldest file is enough to reach the limit, but the folder is reduced to 90%
    // of it (1.8 MB) so that it isn't rescanned on the next file moved into it
    await service.enforceFolderMaxSize('archive', 2);

    assert.deepStrictEqual(removed, ['oldest', 'middle']);
    assert.strictEqual(service['cacheSize'].archive, 1024 * 1024);
    assert.strictEqual(service['updateCache$'], null);
  });

  it('should be properly initialized without files in cache', async () => {
    readdirMock.mock.mockImplementation(async () => []);

    await service.start();

    assert.ok(logger.debug.mock.calls.some(c => c.arguments[0] === 'No content in cache'));
    assert.ok(logger.debug.mock.calls.some(c => c.arguments[0] === 'No content errored'));
    assert.ok(logger.debug.mock.calls.some(c => c.arguments[0] === 'No content archived'));
  });

  it('should remove the content files without metadata at startup', async () => {
    const now = Date.now();
    const contentFiles: Record<string, Record<string, { mtimeMs: number; size: number }>> = {
      [service.cacheFolder]: {
        file1: { mtimeMs: now - 3_600_000, size: 100 },
        orphan1: { mtimeMs: now - 3_600_000, size: 1024 * 1024 },
        // Its metadata may still be being written
        recent: { mtimeMs: now - 1_000, size: 50 },
        locked: { mtimeMs: now - 3_600_000, size: 200 }
      },
      [service.errorFolder]: { orphan2: { mtimeMs: now - 3_600_000, size: 1024 * 1024 } },
      [service.archiveFolder]: {}
    };
    readdirMock.mock.mockImplementation(async (folder: string) => {
      if (path.basename(folder) === CONTENT_FOLDER) {
        return Object.keys(contentFiles[path.dirname(folder)]);
      }
      return folder === path.join(service.cacheFolder, METADATA_FOLDER) ? ['file1'] : [];
    });
    readFileMock.mock.mockImplementation(async () => JSON.stringify(fileList[0].metadata));
    statMock.mock.mockImplementation(
      async (filePath: string) => contentFiles[path.dirname(path.dirname(filePath))][path.basename(filePath)]
    );
    rmMock.mock.mockImplementation(async (filePath: string) => {
      if (path.basename(filePath) === 'locked') {
        throw new Error('EBUSY');
      }
    });

    await service.start();

    assert.deepStrictEqual(
      rmMock.mock.calls.map(c => c.arguments[0]),
      [
        path.join(service.cacheFolder, CONTENT_FOLDER, 'orphan1'),
        path.join(service.cacheFolder, CONTENT_FOLDER, 'locked'),
        path.join(service.errorFolder, CONTENT_FOLDER, 'orphan2')
      ]
    );
    assert.deepStrictEqual(rmMock.mock.calls[0].arguments[1], { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    assert.deepStrictEqual(
      logger.warn.mock.calls.map(c => c.arguments[0]),
      [
        `Could not remove content file "${path.join(service.cacheFolder, CONTENT_FOLDER, 'locked')}" without metadata: EBUSY`,
        '1 content file(s) without metadata removed from cache folder (1 MB)',
        '1 content file(s) without metadata removed from error folder (1 MB)'
      ]
    );
    // The orphans are not part of the cache
    assert.strictEqual(service['queue'].length, 1);
    assert.deepStrictEqual(service.getCacheContentSizes(), { cache: 100, error: 0, archive: 0 });
  });

  it('should remove at startup the temporary files of interrupted writes, without taking them for entries', async () => {
    const now = Date.now();
    const cacheFiles: Record<string, Array<string>> = {
      [CONTENT_FOLDER]: ['file1', 'file2.tmp', 'recent.tmp'],
      [METADATA_FOLDER]: ['file1', 'file3.tmp']
    };
    readdirMock.mock.mockImplementation(async (folder: string) =>
      path.dirname(folder) === service.cacheFolder ? cacheFiles[path.basename(folder)] : []
    );
    readFileMock.mock.mockImplementation(async () => JSON.stringify(fileList[0].metadata));
    statMock.mock.mockImplementation(async (filePath: string) => ({
      // A write may still be running on a recent one
      mtimeMs: path.basename(filePath) === 'recent.tmp' ? now - 1_000 : now - 3_600_000,
      size: 100
    }));
    rmMock.mock.mockImplementation(async () => undefined);

    await service.start();

    assert.deepStrictEqual(
      rmMock.mock.calls.map(c => c.arguments[0]),
      [path.join(service.cacheFolder, CONTENT_FOLDER, 'file2.tmp'), path.join(service.cacheFolder, METADATA_FOLDER, 'file3.tmp')]
    );
    assert.deepStrictEqual(
      logger.warn.mock.calls.map(c => c.arguments[0]),
      [
        `1 temporary file(s) of interrupted writes removed from "${path.join(service.cacheFolder, CONTENT_FOLDER)}"`,
        `1 temporary file(s) of interrupted writes removed from "${path.join(service.cacheFolder, METADATA_FOLDER)}"`
      ]
    );
    assert.deepStrictEqual(
      service['queue'].map(element => element.filename),
      ['file1']
    );
    assert.deepStrictEqual(service.getCacheContentSizes(), { cache: 100, error: 0, archive: 0 });
  });

  /** Mock a disk where each folder (cache, error, archive) holds the given metadata files, with their content. */
  const mockDisk = (files: Record<string, Record<string, CacheMetadata | null>>) => {
    readdirMock.mock.mockImplementation(async (folder: string) => Object.keys(files[path.dirname(folder)] ?? {}));
    readFileMock.mock.mockImplementation(async (filePath: string) => {
      const metadata = files[path.dirname(path.dirname(filePath))][path.basename(filePath)];
      if (!metadata) {
        throw new Error('read error');
      }
      return JSON.stringify(metadata);
    });
  };

  it('should sort the queue by creation date at startup, unparsable dates first', async () => {
    mockDisk({
      [service.cacheFolder]: {
        file4: fileList[3].metadata,
        file2: fileList[1].metadata,
        invalid: { ...fileList[0].metadata, createdAt: 'not a date' },
        file1: fileList[0].metadata
      },
      [service.errorFolder]: {},
      [service.archiveFolder]: {}
    });

    await service.start();

    assert.deepStrictEqual(
      service['queue'].map(element => element.filename),
      ['invalid', 'file1', 'file2', 'file4']
    );
  });

  it('should not queue again at startup an entry already removed whose files are still locked', async () => {
    mockDisk({
      [service.cacheFolder]: { file1: fileList[0].metadata, sent: fileList[1].metadata },
      [service.errorFolder]: {},
      [service.archiveFolder]: {}
    });
    service['pendingRemovals'] = {
      cache: new Map([
        ['sent', fileList[1].metadata.contentSize],
        // Its metadata is already gone: nothing left to remove or count
        ['gone', 100]
      ]),
      error: new Map(),
      archive: new Map()
    };
    rmMock.mock.mockImplementation(async () => {
      throw new Error('EBUSY');
    });

    await service.start();

    assert.deepStrictEqual(
      service['queue'].map(element => element.filename),
      ['file1']
    );
    assert.deepStrictEqual([...service['pendingRemovals'].cache.keys()], ['sent']);
    // Still on disk: still counted
    assert.deepStrictEqual(service.getCacheContentSizes(), { cache: 200, error: 0, archive: 0 });
    assert.deepStrictEqual(
      rmMock.mock.calls.map(c => c.arguments[0]),
      [path.join(service.cacheFolder, METADATA_FOLDER, 'sent')]
    );
  });

  it('should remove the metadata files without content at startup', async () => {
    const metadataFiles: Record<string, Array<string>> = {
      // "added" got its content and metadata written between the two listings: it is not an orphan
      [service.cacheFolder]: ['file1', 'orphan1', 'locked', 'added'],
      [service.errorFolder]: ['orphan2'],
      [service.archiveFolder]: []
    };
    readdirMock.mock.mockImplementation(async (folder: string) =>
      path.basename(folder) === CONTENT_FOLDER
        ? path.dirname(folder) === service.cacheFolder
          ? ['file1']
          : []
        : metadataFiles[path.dirname(folder)]
    );
    readFileMock.mock.mockImplementation(async () => JSON.stringify(fileList[0].metadata));
    statMock.mock.mockImplementation(async (filePath: string) => {
      if (path.basename(filePath) !== 'added') {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      return { mtimeMs: Date.now(), size: 100 };
    });
    rmMock.mock.mockImplementation(async (filePath: string) => {
      if (path.basename(filePath) === 'locked') {
        throw new Error('EBUSY');
      }
    });

    await service.start();

    assert.deepStrictEqual(
      rmMock.mock.calls.map(c => c.arguments[0]),
      [
        path.join(service.cacheFolder, METADATA_FOLDER, 'orphan1'),
        path.join(service.cacheFolder, METADATA_FOLDER, 'locked'),
        path.join(service.errorFolder, METADATA_FOLDER, 'orphan2')
      ]
    );
    assert.deepStrictEqual(
      logger.warn.mock.calls.map(c => c.arguments[0]),
      [
        `Could not remove metadata file "${path.join(service.cacheFolder, METADATA_FOLDER, 'locked')}" without content: EBUSY`,
        '1 metadata file(s) without content removed from cache folder',
        '1 metadata file(s) without content removed from error folder'
      ]
    );
    // Entries without content are never queued, even when their metadata could not be removed
    assert.deepStrictEqual(
      service['queue'].map(element => element.filename),
      ['file1', 'added']
    );
    assert.deepStrictEqual(service.getCacheContentSizes(), { cache: 200, error: 0, archive: 0 });
  });

  it('should queue the content added while the cache folder is scanned', async () => {
    utilsExports.generateRandomId.mock.mockImplementation(() => 'added');
    writeFileMock.mock.mockImplementation(async () => undefined);
    readdirMock.mock.mockImplementation(async (folder: string) =>
      folder === path.join(service.cacheFolder, METADATA_FOLDER) || folder === path.join(service.cacheFolder, CONTENT_FOLDER)
        ? ['file1']
        : []
    );
    // A south keeps sending data while the north restarts: content is added once the folders are listed
    readFileMock.mock.mockImplementation(async () => {
      await service.addCacheContent(Buffer.from('abc'), { contentType: 'file' });
      return JSON.stringify(fileList[0].metadata);
    });

    await service.start();

    // Missing from the scan, it used to stay in the cache folder, never sent nor removed
    assert.deepStrictEqual(
      service['queue'].map(element => element.filename),
      ['file1', 'added']
    );
    assert.deepStrictEqual(service.getCacheContentSizes(), { cache: 103, error: 0, archive: 0 });
    assert.strictEqual(service.getNumberOfRawFilesInQueue(), 1);
    assert.strictEqual(service['addedWhileRebuilding'], null);
  });

  it('should wait for the end of the scan before updating the cache content', async () => {
    readdirMock.mock.mockImplementation(async () => []);
    const startPromise = service.start();
    const order: Array<string> = [];
    const updatePromise = service
      .updateCacheContent({ cache: { remove: [], move: [] }, error: { remove: [], move: [] }, archive: { remove: [], move: [] } })
      .then(() => order.push('update'));
    await startPromise.then(() => order.push('start'));
    await updatePromise;

    assert.deepStrictEqual(order, ['start', 'update']);
  });

  it('should drop the queued entries whose content is missing instead of sending them', async () => {
    const missing1 = { filename: 'missing1', metadata: { ...fileList[2].metadata, contentSize: 10 } };
    const missing2 = { filename: 'missing2', metadata: { ...fileList[4].metadata, contentSize: 20 } };
    const present = { filename: 'present', metadata: fileList[2].metadata };
    service['queue'] = [missing1, missing2, present];
    service['recomputeQueueCounters']();
    service['cacheSize'] = { cache: 130, error: 0, archive: 0 };
    statMock.mock.mockImplementation(async (filePath: string) => {
      if (path.basename(filePath).startsWith('missing')) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      if (path.basename(filePath) === 'present') {
        throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      }
      return {};
    });
    const emitMock = mock.method(service.cacheSizeEventEmitter, 'emit', mock.fn());

    // A locked content file is left to the send, which reports and retries it
    assert.deepStrictEqual(await service.getCacheContentToSend(100), present);

    assert.deepStrictEqual(
      rmMock.mock.calls.map(c => c.arguments[0]),
      [
        path.join(service.cacheFolder, METADATA_FOLDER, 'missing1'),
        path.join(service.cacheFolder, CONTENT_FOLDER, 'missing1'),
        path.join(service.cacheFolder, METADATA_FOLDER, 'missing2'),
        path.join(service.cacheFolder, CONTENT_FOLDER, 'missing2')
      ]
    );
    assert.ok(
      logger.error.mock.calls.some(
        c =>
          c.arguments[0] ===
          `Content file of cache entry "missing1" (${missing1.metadata.contentFile}) not found: removing it from the cache`
      )
    );
    assert.deepStrictEqual(service['queue'], [present]);
    assert.deepStrictEqual(service.getCacheContentSizes(), { cache: 100, error: 0, archive: 0 });
    assert.strictEqual(service.getNumberOfRawFilesInQueue(), 1);
    assert.ok(emitMock.mock.calls.some(c => c.arguments[0] === 'cache-size'));

    // Once every entry is dropped, there is nothing to send
    service['queue'] = [missing1];
    assert.strictEqual(await service.getCacheContentToSend(100), null);
  });

  it('should search the cache folder in the queue once started, oldest first', async () => {
    mockDisk({
      [service.cacheFolder]: {
        file4: fileList[3].metadata,
        file2: fileList[1].metadata,
        other: fileList[1].metadata,
        file1: fileList[0].metadata
      },
      [service.errorFolder]: { file3: fileList[2].metadata, bad: null },
      [service.archiveFolder]: { file5: fileList[4].metadata }
    });
    await service.start();
    readFileMock.mock.resetCalls();

    const result = await service.searchCacheContent({
      start: testData.constants.dates.DATE_1,
      end: testData.constants.dates.DATE_3,
      nameContains: 'FILE',
      maxNumberOfFilesReturned: 1000
    });

    assert.deepStrictEqual(
      result.cache,
      [fileList[0], fileList[1]].map(({ metadata }, i) => ({ filename: `file${i + 1}`, metadata }))
    );
    assert.deepStrictEqual(result.error, [{ filename: 'file3', metadata: fileList[2].metadata }]);
    assert.deepStrictEqual(result.archive, []);
    // The cache folder is not read again: only the error and archive metadata files matching the name are
    assert.deepStrictEqual(readFileMock.mock.calls.map(c => path.basename(String(c.arguments[0]))).sort(), ['file3', 'file5']);

    const limited = await service.searchCacheContent({
      start: undefined,
      end: undefined,
      nameContains: undefined,
      maxNumberOfFilesReturned: 2
    });
    assert.deepStrictEqual(
      limited.cache.map(element => element.filename),
      ['file1', 'file2']
    );
  });

  it('should search the cache folder on disk when not started', async () => {
    mockDisk({
      [service.cacheFolder]: { file1: fileList[0].metadata, file2: fileList[1].metadata, 'bad-file': null },
      [service.errorFolder]: {},
      [service.archiveFolder]: {}
    });

    const result = await service.searchCacheContent({
      start: testData.constants.dates.DATE_1,
      end: testData.constants.dates.DATE_1,
      nameContains: 'file',
      maxNumberOfFilesReturned: 1000
    });

    assert.ok(logger.error.mock.calls.some(c => String(c.arguments[0]).includes('Error while reading file')));
    assert.deepStrictEqual(result.cache, [{ filename: 'file1', metadata: fileList[0].metadata }]);

    const unfiltered = await service.searchCacheContent({
      nameContains: undefined,
      start: undefined,
      end: undefined,
      maxNumberOfFilesReturned: 0
    });
    assert.deepStrictEqual(
      unfiltered.cache.map(element => element.filename),
      ['file1', 'file2']
    );
  });

  it('should stop reading metadata files once enough of them match', async () => {
    const archived: Record<string, CacheMetadata> = {};
    for (let i = 0; i < 2_500; i++) {
      archived[`file${i}`] = fileList[4].metadata;
    }
    mockDisk({ [service.cacheFolder]: {}, [service.errorFolder]: {}, [service.archiveFolder]: archived });

    const result = await service.searchCacheContent({
      nameContains: undefined,
      start: undefined,
      end: undefined,
      maxNumberOfFilesReturned: 10
    });

    assert.deepStrictEqual(
      result.archive.map(element => element.filename),
      Array.from({ length: 10 }, (_, i) => `file${i}`)
    );
    // Only the first chunk of metadata files is read
    assert.strictEqual(readFileMock.mock.calls.length, 1_000);
  });

  it('should get cache content file stream', async () => {
    // Use nodeRequire to get the CJS-style fs module where createReadStream is configurable
    const fsSync = nodeRequire('node:fs');
    mock.method(
      fsSync,
      'createReadStream',
      mock.fn(() => null)
    );
    readFileMock.mock.mockImplementation(async () => JSON.stringify(fileList[0].metadata));
    utilsExports.determineContentTypeFromFilename.mock.mockImplementation(() => 'json');
    const cacheFileContentResult = { content: 'content', truncated: false, contentFilename: 'file1-123456.json' };
    utilsExports.processCacheFileContent.mock.mockImplementation(
      seq(
        async () => cacheFileContentResult,
        async () => {
          throw new Error('should not be called twice');
        }
      )
    );
    const result = await service.getFileFromCache('cache', 'test');
    assert.deepStrictEqual(result, { ...cacheFileContentResult, totalSize: 100, contentType: 'json' });

    // Test error case
    readFileMock.mock.mockImplementation(
      seq(async () => {
        throw new Error('read error');
      })
    );
    await assert.rejects(service.getFileFromCache('cache', 'test'), /Error while reading file/);
  });

  it('should not get cache content file stream if bad full path', async () => {
    readFileMock.mock.mockImplementation(async () => {
      throw new Error('Invalid file path');
    });
    await assert.rejects(service.getFileFromCache('error', path.join('..', 'test')));
  });

  it('should properly add cache content from a stream, computing size via the counting transform', async () => {
    const { Writable, Readable } = await import('node:stream');
    const fsSync = nodeRequire('node:fs');
    const written: Array<Buffer> = [];
    const writeStream = new Writable({
      write(chunk: Buffer, _enc, cb) {
        written.push(chunk);
        cb();
      }
    });
    mock.method(
      fsSync,
      'createWriteStream',
      mock.fn(() => writeStream)
    );
    writeFileMock.mock.mockImplementation(async () => undefined);
    utilsExports.generateRandomId.mock.mockImplementation(() => 'random-stream');
    const emitEventMock = mock.method(service.cacheSizeEventEmitter, 'emit', mock.fn());

    const input = Readable.from([Buffer.from('hello '), Buffer.from('world')]);

    await service.addCacheContent(input, { contentType: 'file' });

    const expectedSize = Buffer.from('hello world').length;
    assert.strictEqual(Buffer.concat(written).length, expectedSize);
    // Hashed while written, like the size
    assert.strictEqual(JSON.parse(String(writeFileMock.mock.calls[0].arguments[1])).contentHash, sha256('hello world'));
    const contentSizeCall = emitEventMock.mock.calls.find(c => c.arguments[0] === 'cache-content-size');
    assert.ok(contentSizeCall, 'cache-content-size must be emitted when content is cached from a stream');
    assert.strictEqual(contentSizeCall!.arguments[1], expectedSize);
  });

  it('should return a snapshot copy of the current cache content sizes', () => {
    const sizes = service.getCacheContentSizes();
    assert.deepStrictEqual(sizes, service['cacheSize']);
    assert.notStrictEqual(sizes, service['cacheSize']);
  });

  it('should properly add cache content and log state', async () => {
    const output = Buffer.from('some content');
    writeFileMock.mock.mockImplementation(async () => undefined);
    statMock.mock.mockImplementation(async () => ({ size: 1024, ctimeMs: Date.now() }));
    utilsExports.generateRandomId.mock.mockImplementation(() => 'random');
    const emitEventMock = mock.method(service.cacheSizeEventEmitter, 'emit', mock.fn());

    await service.addCacheContent(output, { contentType: 'file' });

    assert.strictEqual(writeFileMock.mock.calls.length, 2); // Content + Metadata
    assert.strictEqual(JSON.parse(String(writeFileMock.mock.calls[1].arguments[1])).contentHash, sha256('some content'));
    assert.ok(logger.trace.mock.calls.some(c => String(c.arguments[0]).includes('added to cache')));
    // Verify debounced logging
    assert.ok(logger.debug.mock.calls.some(c => c.arguments.length > 1 && String(c.arguments[1]).includes('Cache updated')));
    // Both the current-folder size and the cumulative content-size deltas must be emitted,
    // so currentCacheSize and contentCachedSize stay correct in the metrics services.
    assert.ok(emitEventMock.mock.calls.some(c => c.arguments[0] === 'cache-size'));
    const contentSizeCall = emitEventMock.mock.calls.find(c => c.arguments[0] === 'cache-content-size');
    assert.ok(contentSizeCall, 'cache-content-size must be emitted when content is cached');
    assert.strictEqual(contentSizeCall!.arguments[1], output.length);
  });

  it('should remove the written content when the metadata cannot be written', async () => {
    utilsExports.generateRandomId.mock.mockImplementation(() => 'random');
    writeFileMock.mock.mockImplementation(
      seq(
        async () => undefined,
        async () => {
          throw new Error('ENOSPC');
        }
      )
    );
    const emitEventMock = mock.method(service.cacheSizeEventEmitter, 'emit', mock.fn());

    await assert.rejects(service.addCacheContent(Buffer.from('some content'), { contentType: 'file' }), { message: 'ENOSPC' });

    assert.deepStrictEqual(
      rmMock.mock.calls.map(c => c.arguments[0]),
      [
        path.join(service.cacheFolder, METADATA_FOLDER, 'random.tmp'),
        path.join(service.cacheFolder, METADATA_FOLDER, 'random'),
        path.join(service.cacheFolder, CONTENT_FOLDER, 'random')
      ]
    );
    assert.strictEqual(renameMock.mock.calls.length, 0, 'an incomplete metadata file never replaces its target');
    assert.strictEqual(service.cacheIsEmpty(), true);
    assert.deepStrictEqual(service.getCacheContentSizes(), { cache: 0, error: 0, archive: 0 });
    assert.strictEqual(emitEventMock.mock.calls.length, 0);
  });

  it('should write the metadata aside then rename it over its target', async () => {
    utilsExports.generateRandomId.mock.mockImplementation(() => 'random');
    writeFileMock.mock.mockImplementation(async () => undefined);

    await service.addCacheContent(Buffer.from('some content'), { contentType: 'file' });

    const metadataPath = path.join(service.cacheFolder, METADATA_FOLDER, 'random');
    assert.deepStrictEqual(
      writeFileMock.mock.calls.map(c => c.arguments[0]),
      [path.join(service.cacheFolder, CONTENT_FOLDER, 'random'), `${metadataPath}.tmp`]
    );
    assert.deepStrictEqual(
      renameMock.mock.calls.map(c => c.arguments),
      [[`${metadataPath}.tmp`, metadataPath]]
    );
    assert.strictEqual(service['queue'].length, 1);
  });

  it('should retry renaming a temporary file locked for a moment', async () => {
    utilsExports.generateRandomId.mock.mockImplementation(() => 'random');
    writeFileMock.mock.mockImplementation(async () => undefined);
    renameMock.mock.mockImplementation(
      seq(
        async () => {
          throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
        },
        async () => {
          throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
        },
        async () => undefined
      )
    );

    await runWithTimers(service.addCacheContent(Buffer.from('some content'), { contentType: 'file' }));

    assert.strictEqual(renameMock.mock.calls.length, 3);
    assert.strictEqual(rmMock.mock.calls.length, 0);
    assert.strictEqual(service['queue'].length, 1);
  });

  it('should give up renaming a temporary file still locked after the retries, and remove it', async () => {
    utilsExports.generateRandomId.mock.mockImplementation(() => 'random');
    writeFileMock.mock.mockImplementation(async () => undefined);
    renameMock.mock.mockImplementation(async () => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    });

    await assert.rejects(runWithTimers(service.addCacheContent(Buffer.from('some content'), { contentType: 'file' })), {
      message: 'EPERM'
    });

    // First attempt and its 5 retries
    assert.strictEqual(renameMock.mock.calls.length, 6);
    assert.strictEqual(rmMock.mock.calls[0].arguments[0], path.join(service.cacheFolder, METADATA_FOLDER, 'random.tmp'));
    assert.strictEqual(service.cacheIsEmpty(), true);
  });

  it('should not retry a rename failing for another reason than a lock', async () => {
    utilsExports.generateRandomId.mock.mockImplementation(() => 'random');
    writeFileMock.mock.mockImplementation(async () => undefined);
    renameMock.mock.mockImplementation(async () => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    });

    await assert.rejects(service.addCacheContent(Buffer.from('some content'), { contentType: 'file' }), { message: 'ENOENT' });

    assert.strictEqual(renameMock.mock.calls.length, 1);
  });

  it('should remove the partial content when the source stream fails', async () => {
    // Write on a real disk, to check that no partial file is left behind
    mock.restoreAll();
    utilsExports.generateRandomId.mock.mockImplementation(() => 'random');
    const tmpFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-cache-'));
    try {
      await fs.mkdir(path.join(tmpFolder, CONTENT_FOLDER));
      await fs.mkdir(path.join(tmpFolder, METADATA_FOLDER));
      service = new CacheService(logger, tmpFolder, tmpFolder, tmpFolder);
      const source = new Readable({
        read() {
          this.push(Buffer.alloc(1024));
          this.destroy(new Error('source error'));
        }
      });

      await assert.rejects(service.addCacheContent(source, { contentType: 'file', contentFilename: 'file.csv' }), {
        message: 'source error'
      });

      assert.deepStrictEqual(await fs.readdir(path.join(tmpFolder, CONTENT_FOLDER)), []);
      assert.deepStrictEqual(await fs.readdir(path.join(tmpFolder, METADATA_FOLDER)), []);
      assert.strictEqual(service.cacheIsEmpty(), true);
    } finally {
      await fs.rm(tmpFolder, { recursive: true, force: true });
    }
  });

  it('should not delete an entry whose metadata cannot be read when reading it', async () => {
    readFileMock.mock.mockImplementation(async () => '{"contentFile":');

    assert.strictEqual(await service['readCacheMetadataFile']('error', 'file'), null);

    assert.strictEqual(rmMock.mock.calls.length, 0);
    assert.ok(logger.error.mock.calls.some(c => String(c.arguments[0]).startsWith('Error while reading file')));
  });

  describe('entries whose metadata cannot be read at startup', () => {
    let baseFolder: string;
    let folders: Record<DataFolderType, string>;

    beforeEach(async () => {
      // On a real disk: the rebuild reads, writes and moves files
      mock.restoreAll();
      baseFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-cache-'));
      folders = { cache: path.join(baseFolder, 'cache'), error: path.join(baseFolder, 'error'), archive: path.join(baseFolder, 'archive') };
      for (const folder of Object.values(folders)) {
        await fs.mkdir(path.join(folder, CONTENT_FOLDER), { recursive: true });
        await fs.mkdir(path.join(folder, METADATA_FOLDER), { recursive: true });
      }
      service = new CacheService(logger, folders.cache, folders.error, folders.archive);
    });

    afterEach(async () => {
      await fs.rm(baseFolder, { recursive: true, force: true });
    });

    const writeEntry = async (folder: DataFolderType, filename: string, metadata: string, content: string) => {
      await fs.writeFile(path.join(folders[folder], METADATA_FOLDER, filename), metadata);
      await fs.writeFile(path.join(folders[folder], CONTENT_FOLDER, filename), content);
    };
    const writeReadableEntry = (folder: DataFolderType, filename: string, contentType: string) => {
      const content = JSON.stringify([{ id: filename }]);
      return writeEntry(folder, filename, JSON.stringify({ ...fileList[0].metadata, contentSize: content.length, contentType }), content);
    };
    const listFolder = async (folder: DataFolderType) => ({
      metadata: (await fs.readdir(path.join(folders[folder], METADATA_FOLDER))).sort(),
      content: (await fs.readdir(path.join(folders[folder], CONTENT_FOLDER))).sort()
    });
    const readMetadata = async (folder: DataFolderType, filename: string) =>
      JSON.parse(await fs.readFile(path.join(folders[folder], METADATA_FOLDER, filename), 'utf8'));
    const modificationTime = async (folder: DataFolderType, filename: string) =>
      new Date((await fs.stat(path.join(folders[folder], CONTENT_FOLDER, filename))).mtimeMs).toISOString();

    it('should rebuild a cache entry of values as the value type of the north, and move it to the error folder', async () => {
      const content = JSON.stringify([{ id: 1 }, { id: 2 }]);
      await writeReadableEntry('cache', 'readable', 'oianalytics');
      await writeReadableEntry('archive', 'sent-file', 'file');
      await writeEntry('cache', 'broken', '', content);
      const createdAt = await modificationTime('cache', 'broken');

      await service.start();

      assert.deepStrictEqual(await listFolder('cache'), { metadata: ['readable'], content: ['readable'] });
      assert.deepStrictEqual(await listFolder('error'), { metadata: ['broken'], content: ['broken'] });
      assert.deepStrictEqual(await readMetadata('error', 'broken'), {
        contentFile: 'broken.json',
        contentSize: content.length,
        contentHash: sha256(content),
        numberOfElement: 2,
        createdAt,
        contentType: 'oianalytics',
        dataSource: null
      });
      // Not sent before it is checked: only the readable entry is queued
      assert.deepStrictEqual(
        service['queue'].map(entry => entry.filename),
        ['readable']
      );
      assert.strictEqual(service.getCacheContentSizes().error, content.length);
      assert.ok(
        logger.warn.mock.calls.some(
          c =>
            c.arguments[0] ===
            'Metadata of cache entry "broken" cannot be read: rebuilt from its content as oianalytics, and moved to the error folder'
        )
      );
    });

    it('should rebuild in place, as a raw file, an archived content that is not JSON', async () => {
      await writeReadableEntry('cache', 'readable', 'oianalytics');
      await writeEntry('archive', 'raw', '{"contentFile":', 'a;b\n1;2');

      await service.start();

      assert.deepStrictEqual(await listFolder('archive'), { metadata: ['raw'], content: ['raw'] });
      const metadata = await readMetadata('archive', 'raw');
      assert.strictEqual(metadata.contentFile, 'raw');
      assert.strictEqual(metadata.contentType, 'file');
      assert.strictEqual(metadata.numberOfElement, 0);
      assert.strictEqual(service.getCacheContentSizes().archive, 'a;b\n1;2'.length);
      assert.ok(
        logger.warn.mock.calls.some(
          c => c.arguments[0] === 'Metadata of archive entry "raw" cannot be read: rebuilt from its content as file'
        )
      );
    });

    it('should rebuild values as a raw file when the north caches several value types, or none', async () => {
      await writeReadableEntry('cache', 'values', 'oianalytics');
      await writeReadableEntry('cache', 'messages', 'mqtt');
      // JSON, but not cache metadata
      await writeEntry('cache', 'broken', '[]', JSON.stringify([{ id: 1 }]));

      await service.start();

      const metadata = await readMetadata('error', 'broken');
      assert.strictEqual(metadata.contentType, 'file');
      assert.strictEqual(metadata.contentFile, 'broken.json');
      assert.strictEqual(metadata.numberOfElement, 0);
    });

    it('should remove an entry whose metadata cannot be read and whose content is empty', async () => {
      await writeEntry('error', 'empty', '', '');

      await service.start();

      assert.deepStrictEqual(await listFolder('error'), { metadata: [], content: [] });
      assert.ok(
        logger.warn.mock.calls.some(
          c => c.arguments[0] === 'Metadata of error entry "empty" cannot be read and its content is empty: removed'
        )
      );
    });

    it('should remove instead of rebuilding an entry already being removed', async () => {
      await writeEntry('cache', 'removed', '', JSON.stringify([{ id: 1 }]));
      await fs.writeFile(
        path.join(folders.cache, 'pending-removals.json'),
        JSON.stringify({ cache: [['removed', 0]], error: [], archive: [] })
      );

      await service.start();

      assert.deepStrictEqual(await listFolder('cache'), { metadata: [], content: [] });
      assert.deepStrictEqual(await listFolder('error'), { metadata: [], content: [] });
    });

    it('should leave for the next startup an entry whose metadata cannot be read for now', async () => {
      await writeEntry('cache', 'locked', JSON.stringify(fileList[0].metadata), 'content');
      const realReadFile = fs.readFile;
      mock.method(fs, 'readFile', async (filePath: string, options: unknown) => {
        if (filePath === path.join(folders.cache, METADATA_FOLDER, 'locked')) {
          throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
        }
        return realReadFile(filePath, options as BufferEncoding);
      });

      await service.start();

      assert.deepStrictEqual(await listFolder('cache'), { metadata: ['locked'], content: ['locked'] });
      assert.deepStrictEqual(await listFolder('error'), { metadata: [], content: [] });
      assert.strictEqual(service.cacheIsEmpty(), true);
    });
  });

  it('should not send again after a restart an entry removed whose files could not be deleted', async () => {
    // On a real disk: the removal to retry must survive a new instance of the service
    mock.restoreAll();
    utilsExports.generateRandomId.mock.mockImplementation(() => 'locked');
    const baseFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-cache-'));
    const [tmpFolder, errorFolder, archiveFolder] = ['cache', 'error', 'archive'].map(folder => path.join(baseFolder, folder));
    try {
      for (const folder of [tmpFolder, errorFolder, archiveFolder]) {
        await fs.mkdir(path.join(folder, CONTENT_FOLDER), { recursive: true });
        await fs.mkdir(path.join(folder, METADATA_FOLDER), { recursive: true });
      }
      service = new CacheService(logger, tmpFolder, errorFolder, archiveFolder);
      await service.start();
      await service.addCacheContent(Buffer.from('[1]'), { contentType: 'any' });

      // Sent, but its metadata is locked (by an antivirus...) until OIBus restarts
      const realRm = fs.rm;
      const lockedMetadata = path.join(tmpFolder, METADATA_FOLDER, 'locked');
      const lockedRm = mock.method(fs, 'rm', async (filePath: string, options: Parameters<typeof fs.rm>[1]) => {
        if (filePath === lockedMetadata) {
          throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
        }
        return realRm(filePath, options);
      });
      await service.updateCacheContent({
        cache: { remove: ['locked'], move: [] },
        error: { remove: [], move: [] },
        archive: { remove: [], move: [] }
      });
      assert.deepStrictEqual(JSON.parse(await fs.readFile(path.join(tmpFolder, 'pending-removals.json'), { encoding: 'utf8' })), {
        cache: [['locked', 3]],
        error: [],
        archive: []
      });
      service.stop();
      lockedRm.mock.restore();

      const restarted = new CacheService(logger, tmpFolder, errorFolder, archiveFolder);
      await restarted.start();

      // Not queued again: removed at startup instead
      assert.strictEqual(await restarted.getCacheContentToSend(100), null);
      assert.strictEqual(restarted.cacheIsEmpty(), true);
      assert.deepStrictEqual(restarted.getCacheContentSizes(), { cache: 0, error: 0, archive: 0 });
      assert.deepStrictEqual(await fs.readdir(path.join(tmpFolder, METADATA_FOLDER)), []);
      assert.deepStrictEqual(await fs.readdir(path.join(tmpFolder, CONTENT_FOLDER)), []);
      assert.deepStrictEqual((await fs.readdir(tmpFolder)).sort(), [CONTENT_FOLDER, METADATA_FOLDER].sort());
      restarted.stop();
    } finally {
      await fs.rm(baseFolder, { recursive: true, force: true });
    }
  });

  it('should not leave the temporary file of the removals to retry behind', async () => {
    renameMock.mock.mockImplementation(async () => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    });
    rmMock.mock.mockImplementation(async (filePath: string) => {
      if (!filePath.endsWith('.tmp')) {
        throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      }
    });

    await runWithTimers(service['deleteCacheEntry']('cache', 'file', 0));

    assert.ok(logger.warn.mock.calls.some(c => String(c.arguments[0]).startsWith('Could not save the removals to retry into')));
    assert.ok(rmMock.mock.calls.some(c => c.arguments[0] === path.join(service.cacheFolder, 'pending-removals.json.tmp')));
  });

  it('should start even when the removals to retry cannot be read or saved', async () => {
    readdirMock.mock.mockImplementation(async () => []);
    readFileMock.mock.mockImplementation(async () => 'not json');

    await service.start();

    assert.ok(
      logger.warn.mock.calls.some(c => String(c.arguments[0]).startsWith('Could not parse the removals to retry from')),
      'a corrupted file is reported'
    );
    assert.strictEqual(service.cacheIsEmpty(), true);

    // A failing save does not fail the removal
    writeFileMock.mock.mockImplementation(async () => {
      throw new Error('ENOSPC');
    });
    rmMock.mock.mockImplementation(async () => {
      throw new Error('EBUSY');
    });
    assert.strictEqual(await service['deleteCacheEntry']('cache', 'file', 0), false);
    assert.ok(logger.warn.mock.calls.some(c => String(c.arguments[0]).startsWith('Could not save the removals to retry into')));
  });

  describe('Debounce Logging', () => {
    it('should debounce cache logs', () => {
      const metadata = fileList[0].metadata;

      // First log
      service['logCacheState'](metadata);
      assert.strictEqual(logger.debug.mock.calls.length, 1);
      assert.strictEqual(service['cacheLogDebounceFlag'], true);

      // Second log immediately (should be skipped)
      service['logCacheState'](metadata);
      assert.strictEqual(logger.debug.mock.calls.length, 1);

      // Advance timer
      mock.timers.tick(10000); // DEBOUNCED_LOG_S
      assert.strictEqual(service['cacheLogDebounceFlag'], false);

      // Third log (should go through)
      service['logCacheState'](metadata);
      assert.strictEqual(logger.debug.mock.calls.length, 2);
    });
  });

  it('should check if cache is full and log warning with debounce', () => {
    service['cacheSize'] = { cache: 1024 * 1024 * 100, error: 0, archive: 0 }; // 100MB
    const maxSize = 50; // 50MB

    // First check
    assert.strictEqual(service.cacheIsFull(maxSize), true);
    assert.ok(logger.warn.mock.calls.some(c => String(c.arguments[0]).includes('exceeding the maximum allowed size')));
    assert.strictEqual(service['cacheSizeWarningDebounceFlag'], true);

    // Second check immediately (should return true but NOT log)
    assert.strictEqual(service.cacheIsFull(maxSize), true);
    assert.strictEqual(logger.warn.mock.calls.length, 1);

    // Advance timer
    mock.timers.tick(60000); // DEBOUNCED_SIZE_WARNING_S
    assert.strictEqual(service['cacheSizeWarningDebounceFlag'], false);

    // Third check (should log again)
    assert.strictEqual(service.cacheIsFull(maxSize), true);
    assert.strictEqual(logger.warn.mock.calls.length, 2);
  });

  it('should update cache content (move/remove)', async () => {
    const removeContent = mock.fn(async () => undefined);
    service['removeContent'] = removeContent;
    const moveContent = mock.fn(async (_from: DataFolderType, _to: DataFolderType, _filename: string) => undefined);
    service['moveContent'] = moveContent;
    const emitEventMock = mock.method(service.cacheSizeEventEmitter, 'emit', mock.fn());

    const updateCommand = {
      cache: { remove: ['file1'], move: [{ to: 'archive', filename: 'file2' }] },
      error: { remove: ['file3'], move: [{ to: 'archive', filename: 'file4' }] },
      archive: { remove: ['file5'], move: [{ to: 'cache', filename: 'file6' }] }
    } as CacheContentUpdateCommand;

    await service.updateCacheContent(updateCommand);

    assert.strictEqual(removeContent.mock.calls.length, 3);
    assert.strictEqual(moveContent.mock.calls.length, 3);
    assert.ok(emitEventMock.mock.calls.length > 0);
  });

  it('should get number of raw files', () => {
    service['queue'] = [
      { filename: 'f1.json', metadata: { ...fileList[0].metadata, contentType: 'file', numberOfElement: 0 } },
      // A file made of elements (e.g. time values transformed into CSV) is still counted as a file
      { filename: 'f2.json', metadata: { ...fileList[1].metadata, contentType: 'file', numberOfElement: 3 } },
      { filename: 'f3.json', metadata: { ...fileList[2].metadata, contentType: 'record-list', numberOfElement: 1 } }
    ];
    service['recomputeQueueCounters']();
    assert.strictEqual(service.getNumberOfRawFilesInQueue(), 2);
    assert.strictEqual(service.getNumberOfElementsInQueue(), 1);
  });

  it('should give the number of contents waiting and the creation time of the oldest one', () => {
    assert.deepStrictEqual(service.getQueueState(), { contents: 0, oldestCreatedAt: null });

    service['queue'] = [
      { filename: 'f1.json', metadata: { ...fileList[0].metadata, createdAt: testData.constants.dates.DATE_1 } },
      { filename: 'f2.json', metadata: { ...fileList[1].metadata, createdAt: testData.constants.dates.DATE_2 } }
    ];
    assert.deepStrictEqual(service.getQueueState(), { contents: 2, oldestCreatedAt: testData.constants.dates.DATE_1 });
  });

  it('should get number of elements', () => {
    service['queue'] = [
      { filename: 'f1.json', metadata: { ...fileList[0].metadata, contentType: 'record-list', numberOfElement: 5 } },
      { filename: 'f2.json', metadata: { ...fileList[1].metadata, contentType: 'file', numberOfElement: 0 } },
      { filename: 'f3.json', metadata: { ...fileList[2].metadata, contentType: 'record-list', numberOfElement: 7 } }
    ];
    service['recomputeQueueCounters']();
    assert.strictEqual(service.getNumberOfElementsInQueue(), 12);
  });

  it('should maintain queue counters incrementally as content is added and removed', async () => {
    writeFileMock.mock.mockImplementation(async () => undefined);
    utilsExports.generateRandomId.mock.mockImplementation(() => 'counter-test');

    // Initial state: empty queue → both counters zero.
    assert.strictEqual(service.getNumberOfElementsInQueue(), 0);
    assert.strictEqual(service.getNumberOfRawFilesInQueue(), 0);

    // Add a 10-element batch → numberOfElement bumps, rawFiles stays put.
    await service.addCacheContent(Buffer.from('payload-1'), { contentType: 'record-list', numberOfElement: 10 });
    assert.strictEqual(service.getNumberOfElementsInQueue(), 10);
    assert.strictEqual(service.getNumberOfRawFilesInQueue(), 0);

    // Add a raw file (numberOfElement omitted/zero) → rawFiles bumps.
    utilsExports.generateRandomId.mock.mockImplementationOnce(() => 'counter-test-2');
    await service.addCacheContent(Buffer.from('payload-2'), { contentType: 'file' });
    assert.strictEqual(service.getNumberOfElementsInQueue(), 10);
    assert.strictEqual(service.getNumberOfRawFilesInQueue(), 1);

    // Remove the raw file from the queue → rawFiles decrements.
    service.removeCacheContentFromQueue('counter-test-2');
    assert.strictEqual(service.getNumberOfRawFilesInQueue(), 0);
    assert.strictEqual(service.getNumberOfElementsInQueue(), 10);
  });

  it('should properly filter files', () => {
    assert.deepStrictEqual(
      service['filterFile'](
        [
          { filename: 'f1.json', metadata: { ...fileList[0].metadata, numberOfElement: 0 } },
          { filename: 'f2.json', metadata: { ...fileList[1].metadata, numberOfElement: 0 } },
          { filename: 'f3.json', metadata: { ...fileList[2].metadata, numberOfElement: 1 } }
        ],
        { start: testData.constants.dates.DATE_2, end: testData.constants.dates.DATE_2, nameContains: '2', maxNumberOfFilesReturned: 0 }
      ),
      [{ filename: 'f2.json', metadata: { ...fileList[1].metadata, numberOfElement: 0 } }]
    );

    assert.deepStrictEqual(
      service['filterFile'](
        [
          { filename: 'f1.json', metadata: { ...fileList[0].metadata, numberOfElement: 0 } },
          { filename: 'f2.json', metadata: { ...fileList[1].metadata, numberOfElement: 0 } },
          { filename: 'f3.json', metadata: { ...fileList[2].metadata, numberOfElement: 1 } }
        ],
        { start: undefined, end: undefined, nameContains: undefined, maxNumberOfFilesReturned: 0 }
      ),
      [
        { filename: 'f1.json', metadata: { ...fileList[0].metadata, numberOfElement: 0 } },
        { filename: 'f2.json', metadata: { ...fileList[1].metadata, numberOfElement: 0 } },
        { filename: 'f3.json', metadata: { ...fileList[2].metadata, numberOfElement: 1 } }
      ]
    );
  });

  describe('checkCacheContent', () => {
    const content = JSON.stringify([{ id: 1 }]);
    const metadata = { ...fileList[0].metadata, contentSize: content.length, contentHash: sha256(content) };

    /** Serve `onDisk` as the content file, through fs.stat and fs.createReadStream. */
    const mockContentFile = (onDisk: string) => {
      statMock.mock.mockImplementation(async () => ({ size: Buffer.byteLength(onDisk) }));
      return mock.method(nodeRequire('node:fs'), 'createReadStream', () => Readable.from([Buffer.from(onDisk)]));
    };

    it('should not check content cached without a hash', async () => {
      assert.strictEqual(await service.checkCacheContent('file', { ...fileList[0].metadata }), null);
      assert.strictEqual(statMock.mock.calls.length, 0);
    });

    it('should accept content matching its size and hash', async () => {
      mockContentFile(content);

      assert.strictEqual(await service.checkCacheContent('file', metadata), null);
      assert.strictEqual(statMock.mock.calls[0].arguments[0], path.join(service.cacheFolder, CONTENT_FOLDER, 'file'));
    });

    it('should report a truncated content without reading it', async () => {
      const createReadStreamMock = mockContentFile(content.slice(0, 5));

      assert.strictEqual(await service.checkCacheContent('file', metadata), `5 bytes instead of ${content.length}`);
      assert.strictEqual(createReadStreamMock.mock.calls.length, 0);
    });

    it('should report a content of the same size whose bytes changed', async () => {
      const altered = JSON.stringify([{ id: 2 }]);
      mockContentFile(altered);

      assert.strictEqual(await service.checkCacheContent('file', metadata), `hash ${sha256(altered)} instead of ${metadata.contentHash}`);
    });

    it('should leave to the send a content that cannot be read', async () => {
      statMock.mock.mockImplementation(async () => {
        throw new Error('EBUSY');
      });

      assert.strictEqual(await service.checkCacheContent('file', metadata), null);
      assert.ok(logger.debug.mock.calls.some(c => String(c.arguments[0]) === 'Could not check the content of cache entry "file": EBUSY'));
    });
  });

  describe('accumulateContent', () => {
    it('should accumulate all content when maxGroupCount is 0', async () => {
      const queueItems = [
        { filename: 'f1.json', metadata: { ...fileList[0].metadata } },
        { filename: 'f2.json', metadata: { ...fileList[1].metadata } }
      ];

      readFileMock.mock.mockImplementation(
        seq(
          async () => JSON.stringify([{ id: 1 }]),
          async () => JSON.stringify([{ id: 2 }, { id: 3 }])
        )
      );

      const result = await service['accumulateContent'](queueItems, 0);

      assert.deepStrictEqual(result.newListOfContent, [{ id: 1 }, { id: 2 }, { id: 3 }]);
      assert.deepStrictEqual(result.remainder, []);
      assert.strictEqual(result.compactedFiles.length, 2);
    });

    it('should split content into main list and remainder when limit is reached', async () => {
      // Setup: Limit 3. File 1 has 2 items, File 2 has 2 items.
      const maxGroupCount = 3;
      const queueItems = [
        { filename: 'f1.json', metadata: { ...fileList[0].metadata } },
        { filename: 'f2.json', metadata: { ...fileList[1].metadata } }
      ];

      readFileMock.mock.mockImplementation(
        seq(
          async () => JSON.stringify([{ id: 1 }, { id: 2 }]),
          async () => JSON.stringify([{ id: 3 }, { id: 4 }])
        )
      );

      const result = await service['accumulateContent'](queueItems, maxGroupCount);

      assert.deepStrictEqual(result.newListOfContent, [{ id: 1 }, { id: 2 }, { id: 3 }]); // First 3
      assert.deepStrictEqual(result.remainder, [{ id: 4 }]); // The 4th item
      assert.strictEqual(result.compactedFiles.length, 2);
    });

    it('should stop reading files once limit is reached', async () => {
      // Setup: Limit 1. File 1 has 2 items. File 2 should NOT be read.
      const maxGroupCount = 1;
      const queueItems = [
        { filename: 'f1.json', metadata: { ...fileList[0].metadata } },
        { filename: 'f2.json', metadata: { ...fileList[1].metadata } }
      ];

      readFileMock.mock.mockImplementation(seq(async () => JSON.stringify([{ id: 1 }, { id: 2 }])));

      const result = await service['accumulateContent'](queueItems, maxGroupCount);

      assert.deepStrictEqual(result.newListOfContent, [{ id: 1 }]);
      assert.deepStrictEqual(result.remainder, [{ id: 2 }]);
      assert.strictEqual(result.compactedFiles.length, 1); // Only f1 was processed
      assert.strictEqual(readFileMock.mock.calls.length, 1); // f2 was ignored
    });

    it('should move unreadable content to the error folder instead of deleting it, and continue', async () => {
      // Setup: File 1 valid, File 2 corrupt, File 3 valid
      const queueItems = [
        { filename: 'f1.json', metadata: { ...fileList[0].metadata } },
        { filename: 'bad.json', metadata: { ...fileList[1].metadata } },
        { filename: 'f3.json', metadata: { ...fileList[2].metadata } }
      ];
      service['queue'] = [...queueItems];

      readFileMock.mock.mockImplementation(
        seq(
          async () => JSON.stringify([{ id: 1 }]),
          async () => '[{"id": 2',
          async () => JSON.stringify([{ id: 3 }])
        )
      );
      const moveContent = mock.fn(async (_from: DataFolderType, _to: DataFolderType, _filename: string) => undefined);
      service['moveContent'] = moveContent;
      const deleteCacheEntry = mock.fn(async () => true);
      service['deleteCacheEntry'] = deleteCacheEntry;

      const result = await service['accumulateContent'](queueItems, 0);

      assert.deepStrictEqual(result.newListOfContent, [{ id: 1 }, { id: 3 }]);
      assert.deepStrictEqual(
        result.compactedFiles.map(file => file.filename),
        ['f1.json', 'f3.json']
      );
      assert.ok(logger.error.mock.calls.some(c => String(c.arguments[0]).startsWith('Error while reading file "bad.json"')));
      assert.deepStrictEqual(moveContent.mock.calls[0].arguments, ['cache', 'error', 'bad.json']);
      assert.strictEqual(deleteCacheEntry.mock.calls.length, 0);
    });

    it('should drop the entry of a content file that no longer exists', async () => {
      const queueItems = [{ filename: 'missing.json', metadata: { ...fileList[1].metadata } }];
      service['queue'] = [...queueItems];
      service['cacheSize'] = { cache: 1000, error: 0, archive: 0 };
      readFileMock.mock.mockImplementation(async () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      });
      const moveContent = mock.fn(async (_from: DataFolderType, _to: DataFolderType, _filename: string) => undefined);
      service['moveContent'] = moveContent;
      const deleteCacheEntry = mock.fn(async () => true);
      service['deleteCacheEntry'] = deleteCacheEntry;

      const result = await service['accumulateContent'](queueItems, 0);

      assert.deepStrictEqual(result.compactedFiles, []);
      assert.strictEqual(moveContent.mock.calls.length, 0);
      assert.deepStrictEqual(deleteCacheEntry.mock.calls[0].arguments, ['cache', 'missing.json', fileList[1].metadata.contentSize]);
      assert.strictEqual(
        service['queue'].find(f => f.filename === 'missing.json'),
        undefined
      );
      assert.strictEqual(service['cacheSize'].cache, 1000 - fileList[1].metadata.contentSize);
    });

    it('should merge content matching its hash, and move to the error folder content that does not', async () => {
      const valid = JSON.stringify([{ id: 1 }]);
      const altered = JSON.stringify([{ id: 9 }]);
      const queueItems = [
        { filename: 'valid', metadata: { ...fileList[0].metadata, contentSize: valid.length, contentHash: sha256(valid) } },
        // Same size, other bytes: only the hash tells
        { filename: 'altered', metadata: { ...fileList[1].metadata, contentSize: altered.length, contentHash: sha256('[{"id":2}]') } },
        { filename: 'truncated', metadata: { ...fileList[2].metadata, contentSize: 100, contentHash: sha256('whatever') } }
      ];
      service['queue'] = [...queueItems];
      readFileMock.mock.mockImplementation(
        seq(
          async () => Buffer.from(valid),
          async () => Buffer.from(altered),
          async () => Buffer.from('[{"id"')
        )
      );
      const moveContent = mock.fn(async (_from: DataFolderType, _to: DataFolderType, _filename: string) => undefined);
      service['moveContent'] = moveContent;

      const result = await service['accumulateContent'](queueItems, 0);

      assert.deepStrictEqual(result.newListOfContent, [{ id: 1 }]);
      assert.deepStrictEqual(
        moveContent.mock.calls.map(c => c.arguments[2]),
        ['altered', 'truncated']
      );
      assert.ok(
        logger.error.mock.calls.some(c =>
          String(c.arguments[0]).includes(
            `content does not match its metadata (hash ${sha256(altered)} instead of ${sha256('[{"id":2}]')})`
          )
        )
      );
      assert.ok(
        logger.error.mock.calls.some(c => String(c.arguments[0]).includes('content does not match its metadata (6 bytes instead of 100)'))
      );
    });

    it('should stop at content that is not an array without deleting it', async () => {
      const queueItems = [
        { filename: 'f1.json', metadata: { ...fileList[0].metadata } },
        { filename: 'compact.json', metadata: { ...fileList[1].metadata } },
        { filename: 'f3.json', metadata: { ...fileList[2].metadata } }
      ];
      service['queue'] = [...queueItems];
      readFileMock.mock.mockImplementation(
        seq(
          async () => JSON.stringify([{ id: 1 }]),
          async () => JSON.stringify({ timestamps: ['t'], values: [[1]], references: ['p'] })
        )
      );
      const deleteCacheEntry = mock.fn(async () => true);
      service['deleteCacheEntry'] = deleteCacheEntry;

      const result = await service['accumulateContent'](queueItems, 0);

      assert.deepStrictEqual(result, { newListOfContent: [{ id: 1 }], remainder: [], compactedFiles: [queueItems[0]] });
      // f3 is not merged before the compact content, to keep the sending order
      assert.strictEqual(readFileMock.mock.calls.length, 2);
      assert.strictEqual(deleteCacheEntry.mock.calls.length, 0);
      assert.deepStrictEqual(service['queue'], queueItems);
      assert.strictEqual(logger.error.mock.calls.length, 0);
    });
  });

  describe('overwriteCacheFile', () => {
    it('should write content and update metadata in memory', async () => {
      const fileData = {
        filename: 'test.json',
        metadata: { contentSize: 100, numberOfElement: 1, createdAt: '', contentType: 'file', contentFile: 'orig' }
      };
      const newContent = [{ id: 'new' }];
      const newSize = 500;

      service['queue'] = [fileData]; // Put in queue to check in-memory update
      writeFileMock.mock.mockImplementation(async () => undefined);
      statMock.mock.mockImplementation(async () => ({ size: newSize }));

      const writtenSize = await service['overwriteCacheFile'](fileData, newContent);

      assert.strictEqual(writtenSize, newSize);
      const contentPath = path.join(service.cacheFolder, CONTENT_FOLDER, 'test.json');
      const metadataPath = path.join(service.cacheFolder, METADATA_FOLDER, 'test.json');
      // Never rewritten in place: a crash in the middle of the write would lose the values the file already held
      assert.deepStrictEqual(
        writeFileMock.mock.calls.map(c => c.arguments[0]),
        [`${contentPath}.tmp`, `${metadataPath}.tmp`]
      );
      assert.deepStrictEqual(
        renameMock.mock.calls.map(c => c.arguments),
        [
          [`${contentPath}.tmp`, contentPath],
          [`${metadataPath}.tmp`, metadataPath]
        ]
      );

      assert.ok(
        writeFileMock.mock.calls.some(
          c =>
            String(c.arguments[0]).includes(path.join('metadata', 'test.json')) &&
            String(c.arguments[1]).includes(`"contentSize":${newSize}`)
        )
      );

      assert.strictEqual(fileData.metadata.contentSize, newSize);
      assert.strictEqual(fileData.metadata.numberOfElement, 1);
      // The hash of the rewritten content replaces the one of the content it was before
      assert.strictEqual(JSON.parse(String(writeFileMock.mock.calls[1].arguments[1])).contentHash, sha256(JSON.stringify(newContent)));
    });

    it('should write content and not update metadata in memory if file not found in queue', async () => {
      const fileData = {
        filename: 'test.json',
        metadata: { contentSize: 100, numberOfElement: 1, createdAt: '', contentType: 'file', contentFile: 'orig' }
      };
      const newContent = [{ id: 'new' }];
      const newSize = 500;

      service['queue'] = [{ filename: 'another_file.json', metadata: fileData.metadata }]; // Put in queue a wrong filename
      writeFileMock.mock.mockImplementation(async () => undefined);
      statMock.mock.mockImplementation(async () => ({ size: newSize }));

      await service['overwriteCacheFile'](fileData, newContent);

      assert.strictEqual(writeFileMock.mock.calls.length, 2);
      assert.deepStrictEqual(service['queue'], [{ filename: 'another_file.json', metadata: fileData.metadata }]);
    });

    it('should keep the file untouched when its new content cannot be written', async () => {
      const fileData = {
        filename: 'test.json',
        metadata: { contentSize: 100, numberOfElement: 1, createdAt: '', contentType: 'file', contentFile: 'orig' }
      };
      service['queue'] = [fileData];
      writeFileMock.mock.mockImplementation(async () => {
        throw new Error('ENOSPC');
      });

      await assert.rejects(service['overwriteCacheFile'](fileData, [{ id: 'new' }]), { message: 'ENOSPC' });

      assert.strictEqual(renameMock.mock.calls.length, 0);
      assert.deepStrictEqual(
        rmMock.mock.calls.map(c => c.arguments[0]),
        [path.join(service.cacheFolder, CONTENT_FOLDER, 'test.json.tmp')]
      );
      assert.strictEqual(fileData.metadata.contentSize, 100);
    });

    it('should handled missing queue element', async () => {
      const fileData = {
        filename: 'test.json',
        metadata: { contentSize: 100, numberOfElement: 1, createdAt: '', contentType: 'file', contentFile: 'orig' }
      };
      const newContent = [{ id: 'new' }];

      service['queue'] = []; // Empty queue
      writeFileMock.mock.mockImplementation(async () => undefined);
      statMock.mock.mockImplementation(async () => ({ size: 500 }));

      await assert.doesNotReject(service['overwriteCacheFile'](fileData, newContent));
    });
  });

  describe('compactQueue', () => {
    it('should return existing promise if compact is ongoing', async () => {
      let resolveCompact: (value: void | PromiseLike<void>) => void;
      const compactPromise = new Promise<void>(resolve => {
        resolveCompact = resolve;
      });

      service['updateCache$'] = { promise: compactPromise } as DeferredPromise;

      let isFinished = false;
      const waitCall = service['compactQueue'](1, 'record-list').then(() => {
        isFinished = true;
      });

      assert.strictEqual(isFinished, false);
      resolveCompact!();
      await waitCall;
      assert.strictEqual(isFinished, true);
    });

    it('should only compact the files of the requested data source', async () => {
      const south1 = { id: 'south1', name: 'South 1' };
      const south2 = { id: 'south2', name: 'South 2' };
      const item1 = { filename: '1.json', metadata: { contentType: 'typeA', contentSize: 10, dataSource: south1 } as CacheMetadata };
      const item2 = { filename: '2.json', metadata: { contentType: 'typeA', contentSize: 10, dataSource: south2 } as CacheMetadata };
      const item3 = { filename: '3.json', metadata: { contentType: 'typeA', contentSize: 10, dataSource: south1 } as CacheMetadata };
      const item4 = { filename: '4.json', metadata: { contentType: 'typeA', contentSize: 10 } as CacheMetadata };
      service['queue'] = [item1, item2, item3, item4];
      const accumulateContent = mock.fn(async () => ({ newListOfContent: [], remainder: [], compactedFiles: [] }));
      service['accumulateContent'] = accumulateContent;

      await service.compactQueue(100, 'typeA', 'south1');
      assert.deepStrictEqual((accumulateContent.mock.calls[0].arguments as Array<unknown>)[0], [item1, item3]);

      // Content without data source (e.g. from OIAnalytics setpoints) is only merged together
      await service.compactQueue(100, 'typeA', null);
      assert.strictEqual(accumulateContent.mock.calls.length, 1); // a single file: nothing to compact
    });

    it('should orchestrate accumulation, writing, and cleanup', async () => {
      // Setup: 2 items in queue, merge them into 1
      const item1 = { filename: '1.json', metadata: { contentType: 'typeA', contentSize: 10 } as CacheMetadata };
      const item2 = { filename: '2.json', metadata: { contentType: 'typeA', contentSize: 12 } as CacheMetadata };
      service['queue'] = [item1, item2];
      service['cacheSize'] = { cache: 22, error: 0, archive: 0 };
      const cacheSizeListener = mock.fn();
      service.cacheSizeEventEmitter.on('cache-size', cacheSizeListener);

      // Mocks for helper methods
      const accumulateContent = mock.fn(async () => ({
        newListOfContent: [{ a: 1 }, { b: 2 }],
        remainder: [],
        compactedFiles: [item1, item2] // Both processed
      }));
      service['accumulateContent'] = accumulateContent;
      // Merged file is smaller than the sum of its parts: one pair of JSON brackets is gone
      const overwriteCacheFile = mock.fn<CacheServiceType['overwriteCacheFile']>(async () => 21);
      service['overwriteCacheFile'] = overwriteCacheFile;
      const deleteCacheEntry = mock.fn<CacheServiceType['deleteCacheEntry']>(async () => true);
      service['deleteCacheEntry'] = deleteCacheEntry;

      await service.compactQueue(100, 'typeB'); // nothing to do on this type
      assert.strictEqual(overwriteCacheFile.mock.calls.length, 0);
      assert.strictEqual(deleteCacheEntry.mock.calls.length, 0);

      await service.compactQueue(100, 'typeA');

      // Verify Flow
      // 1. Accumulate called
      assert.ok(accumulateContent.mock.calls.length > 0);

      // 2. Write Main called with FIRST element (item1)
      assert.deepStrictEqual(overwriteCacheFile.mock.calls[0].arguments, [item1, [{ a: 1 }, { b: 2 }]]);

      // 3. Write Remainder NOT called (remainder empty)
      assert.strictEqual(overwriteCacheFile.mock.calls.length, 1);

      // 4. Delete intermediate called for BOTH (logic says we clean up intermediate files)
      assert.ok(deleteCacheEntry.mock.calls.some(c => c.arguments[0] === 'cache' && c.arguments[1] === '2.json'));

      // 5. Queue updated: should remove '2.json' (intermediate) but keep '1.json' (reused)
      assert.strictEqual(service['queue'].length, 1);
      assert.strictEqual(service['queue'][0], item1);

      // 6. Cache size resynced with what is now on disk
      assert.strictEqual(service['cacheSize'].cache, 21);
      assert.strictEqual(cacheSizeListener.mock.calls.length, 1);
    });

    it('should leave OIAnalytics compact content untouched', async () => {
      const queueItems = ['1.json', '2.json', '3.json'].map(filename => ({
        filename,
        metadata: { contentType: 'oianalytics', contentSize: 10, numberOfElement: 1 } as CacheMetadata
      }));
      service['queue'] = [...queueItems];
      service['cacheSize'] = { cache: 30, error: 0, archive: 0 };
      readFileMock.mock.mockImplementation(async () => JSON.stringify({ timestamps: ['t'], values: [[1]], references: ['p'] }));

      assert.strictEqual(await service.getCacheContentToSend(10_000), queueItems[0]);

      assert.strictEqual(writeFileMock.mock.calls.length, 0);
      assert.strictEqual(rmMock.mock.calls.length, 0);
      assert.deepStrictEqual(service['queue'], queueItems);
      assert.strictEqual(service['cacheSize'].cache, 30);
      assert.strictEqual(logger.error.mock.calls.length, 0);
    });

    it('should keep counting a merged file that cannot be deleted yet, and retry its removal', async () => {
      const item1 = { filename: '1.json', metadata: { contentType: 'typeA', contentSize: 10 } as CacheMetadata };
      const item2 = { filename: '2.json', metadata: { contentType: 'typeA', contentSize: 12 } as CacheMetadata };
      service['queue'] = [item1, item2];
      service['cacheSize'] = { cache: 22, error: 0, archive: 0 };
      service['accumulateContent'] = mock.fn(async () => ({
        newListOfContent: [{ a: 1 }, { b: 2 }],
        remainder: [],
        compactedFiles: [item1, item2]
      }));
      service['overwriteCacheFile'] = mock.fn(async () => 21);
      // The merged file is locked: its metadata is removed, not its content
      rmMock.mock.mockImplementation(async (filePath: string) => {
        if (filePath === path.join(service.cacheFolder, CONTENT_FOLDER, '2.json')) {
          throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
        }
      });

      await service.compactQueue(100, 'typeA');

      // Out of the queue (its elements are in 1.json), but still on disk: counted until removed, so a history query
      // does not finish with it left behind
      assert.deepStrictEqual(service['queue'], [item1]);
      assert.strictEqual(service['cacheSize'].cache, 33);
      assert.strictEqual(service.cacheIsEmpty(), false);

      // Removed at the next send
      rmMock.mock.mockImplementation(async () => undefined);
      service['queue'] = [];
      assert.strictEqual(await service.getCacheContentToSend(100), null);
      assert.strictEqual(service['cacheSize'].cache, 21);
      assert.strictEqual(service.cacheIsEmpty(), true);
    });

    it('should save the removals to retry once per compaction', async () => {
      const items = ['1.json', '2.json', '3.json', '4.json'].map(filename => ({
        filename,
        metadata: { contentType: 'typeA', contentSize: 10 } as CacheMetadata
      }));
      service['queue'] = [...items];
      service['cacheSize'] = { cache: 40, error: 0, archive: 0 };
      service['accumulateContent'] = mock.fn(async () => ({ newListOfContent: [{ a: 1 }], remainder: [], compactedFiles: [...items] }));
      service['overwriteCacheFile'] = mock.fn(async () => 10);
      // Every merged file is locked
      rmMock.mock.mockImplementation(async () => {
        throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      });

      await service.compactQueue(100, 'typeA');

      assert.strictEqual(service['pendingRemovals'].cache.size, 3);
      // Not once per locked file
      assert.strictEqual(writeFileMock.mock.calls.length, 1);
      assert.strictEqual(renameMock.mock.calls.length, 1);
    });

    it('should handle remainder by writing to last file', async () => {
      const item1 = { filename: '1.json', metadata: { contentType: 'typeA', contentSize: 10 } as CacheMetadata };
      const item2 = { filename: '2.json', metadata: { contentType: 'typeA', contentSize: 12 } as CacheMetadata };
      service['queue'] = [item1, item2];
      service['cacheSize'] = { cache: 22, error: 0, archive: 0 };
      const cacheSizeListener = mock.fn();
      service.cacheSizeEventEmitter.on('cache-size', cacheSizeListener);

      service['accumulateContent'] = mock.fn(async () => ({
        newListOfContent: [{ a: 1 }],
        remainder: [{ b: 2 }],
        compactedFiles: [item1, item2]
      }));
      const overwriteCacheFile = mock.fn<CacheServiceType['overwriteCacheFile']>(
        seq(
          async () => 11,
          async () => 11
        )
      );
      service['overwriteCacheFile'] = overwriteCacheFile;
      service['deleteCacheEntry'] = mock.fn(async () => true);

      await service.compactQueue(1, 'typeA');

      // Verify two writes
      assert.deepStrictEqual(overwriteCacheFile.mock.calls[0].arguments, [item1, [{ a: 1 }]]); // Main batch -> First file
      assert.deepStrictEqual(overwriteCacheFile.mock.calls[1].arguments, [item2, [{ b: 2 }]]); // Remainder -> Last file

      // Queue update: Both should remain in queue because shift() removed item1 and pop() removed item2 from the list to delete
      assert.strictEqual(service['queue'].length, 2);
      // Same bytes, split differently: size unchanged, no event
      assert.strictEqual(service['cacheSize'].cache, 22);
      assert.strictEqual(cacheSizeListener.mock.calls.length, 0);
    });

    it('should orchestrate accumulation with no file compacted', async () => {
      // Setup: 2 items in queue, merge them into 1
      const item1 = { filename: '1.json', metadata: { contentType: 'typeA' } as CacheMetadata };
      const item2 = { filename: '2.json', metadata: { contentType: 'typeA' } as CacheMetadata };
      service['queue'] = [item1, item2];

      // Mocks for helper methods
      const accumulateContent = mock.fn(async () => ({
        newListOfContent: [],
        remainder: [],
        compactedFiles: []
      }));
      service['accumulateContent'] = accumulateContent;
      const overwriteCacheFile = mock.fn(async () => 0);
      service['overwriteCacheFile'] = overwriteCacheFile;
      const deleteCacheEntry = mock.fn(async () => true);
      service['deleteCacheEntry'] = deleteCacheEntry;

      await service.compactQueue(100, 'typeA');

      assert.ok(accumulateContent.mock.calls.length > 0);
      assert.strictEqual(overwriteCacheFile.mock.calls.length, 0);
      assert.strictEqual(deleteCacheEntry.mock.calls.length, 0);

      assert.strictEqual(service['queue'].length, 2);
      assert.strictEqual(service['queue'][0], item1);
      assert.strictEqual(service['queue'][1], item2);
    });
  });

  describe('moveContent', () => {
    it('should move content and metadata files and update cache size', async () => {
      // Setup
      const filename = 'file1.json';
      const metadata = { contentSize: 100, numberOfElement: 1, createdAt: '', contentType: 'file', contentFile: 'file' };

      // Inject initial state
      service['queue'] = [{ filename, metadata }];
      service['cacheSize'] = { cache: 100, error: 0, archive: 0 };

      service['readCacheMetadataFile'] = mock.fn(async () => metadata);
      const removeCacheContentFromQueue = mock.method(service, 'removeCacheContentFromQueue', () => undefined);
      renameMock.mock.mockImplementation(async () => undefined);

      await service['moveContent']('cache', 'archive', filename);

      assert.strictEqual(renameMock.mock.calls.length, 2); // Content + Metadata
      assert.ok(
        renameMock.mock.calls.some(
          c =>
            String(c.arguments[0]).includes(path.join('cache', 'northId', 'content', filename)) &&
            String(c.arguments[1]).includes(path.join('archive', 'northId', 'content', filename))
        )
      );

      assert.ok(removeCacheContentFromQueue.mock.calls.some(c => c.arguments[0] === filename));
      assert.strictEqual(service['cacheSize'].cache, 0);
      assert.strictEqual(service['cacheSize'].archive, 100);
      assert.ok(logger.trace.mock.calls.some(c => String(c.arguments[0]).includes('moved from cache to archive')));
    });

    it('should add to queue if moving TO cache', async () => {
      const filename = 'file2.json';
      const metadata = { contentSize: 50 } as CacheMetadata;
      service['cacheSize'] = { cache: 0, error: 50, archive: 0 };

      service['readCacheMetadataFile'] = mock.fn(async () => metadata);
      renameMock.mock.mockImplementation(async () => undefined);

      await service['moveContent']('error', 'cache', filename);

      const queue = service['queue'] as Array<{ filename: string }>;
      assert.strictEqual(queue.length, 1);
      assert.strictEqual(queue[0].filename, filename);
      assert.strictEqual(service['cacheSize'].cache, 50);
    });

    it('should handle errors during move', async () => {
      const filename = 'bad-file.json';
      const metadata = { contentSize: 200 } as CacheMetadata;
      service['readCacheMetadataFile'] = mock.fn(async () => metadata);
      renameMock.mock.mockImplementation(async () => {
        throw new Error('Read Error');
      });

      await service['moveContent']('cache', 'error', filename);

      assert.ok(logger.error.mock.calls.some(c => String(c.arguments[0]).includes('Error while moving files')));
    });

    it('should handle empty metadata', async () => {
      const filename = 'file.json';

      service['readCacheMetadataFile'] = mock.fn(async () => null);

      await service['moveContent']('cache', 'error', filename);

      assert.strictEqual(renameMock.mock.calls.length, 0);
    });
  });

  describe('removeContent', () => {
    it('should remove content and metadata files and update cache size', async () => {
      // Setup
      const filename = 'file1.json';
      const metadata = { contentSize: 200 } as CacheMetadata;

      // Inject initial state
      service['queue'] = [{ filename, metadata }];
      service['cacheSize'] = { cache: 200, error: 0, archive: 0 };

      service['readCacheMetadataFile'] = mock.fn(async () => metadata);
      const removeCacheContentFromQueue = mock.method(service, 'removeCacheContentFromQueue', () => undefined);

      // Execute: Remove from 'cache'
      await service['removeContent']('cache', filename);

      // Verify FS operations
      assert.strictEqual(rmMock.mock.calls.length, 2); // Content + Metadata
      assert.ok(
        rmMock.mock.calls.some(
          c =>
            String(c.arguments[0]).includes(path.join('cache', 'northId', 'content', filename)) &&
            (c.arguments[1] as { force: boolean; recursive: boolean })?.force === true &&
            (c.arguments[1] as { force: boolean; recursive: boolean })?.recursive === true
        )
      );

      // Verify State Updates
      assert.ok(removeCacheContentFromQueue.mock.calls.some(c => c.arguments[0] === filename));
      assert.strictEqual(service['cacheSize'].cache, 0);
      assert.ok(logger.trace.mock.calls.some(c => String(c.arguments[0]).includes('removed from cache')));
    });

    it('should remove the metadata before the content', async () => {
      service['readCacheMetadataFile'] = mock.fn(async () => ({ contentSize: 100 }) as CacheMetadata);

      await service['removeContent']('cache', 'file.json');

      const rmOptions = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };
      assert.deepStrictEqual(
        rmMock.mock.calls.map(c => c.arguments),
        [
          [path.join(service.cacheFolder, METADATA_FOLDER, 'file.json'), rmOptions],
          [path.join(service.cacheFolder, CONTENT_FOLDER, 'file.json'), rmOptions]
        ]
      );
    });

    it('should keep a removed entry out of the queue and retry deleting its files when they are locked', async () => {
      const filename = 'file.json';
      const metadata = { ...fileList[2].metadata, contentSize: 100 };
      service['queue'] = [{ filename, metadata }];
      service['recomputeQueueCounters']();
      service['cacheSize'] = { cache: 100, error: 0, archive: 0 };
      readFileMock.mock.mockImplementation(async () => JSON.stringify(metadata));
      // The content file is locked (antivirus...) on the first attempt only
      let contentLocked = true;
      rmMock.mock.mockImplementation(async (filePath: string) => {
        if (filePath.includes(CONTENT_FOLDER) && contentLocked) {
          contentLocked = false;
          throw new Error('EBUSY');
        }
      });

      await service.updateCacheContent({
        cache: { remove: [filename], move: [] },
        error: { remove: [], move: [] },
        archive: { remove: [], move: [] }
      });

      // Never sent again, but not forgotten: its size is still counted and the cache is not empty
      assert.strictEqual(service['queue'].length, 0);
      assert.strictEqual(service.getNumberOfRawFilesInQueue(), 0);
      assert.strictEqual(service.getCacheContentSizes().cache, 100);
      assert.strictEqual(service.cacheIsEmpty(), false);
      assert.deepStrictEqual(
        logger.warn.mock.calls.map(c => c.arguments[0]),
        [
          `Could not remove file "${path.join(service.cacheFolder, CONTENT_FOLDER, filename)}" from cache, the removal will be retried: EBUSY`
        ]
      );

      // The next send retries the removal
      assert.strictEqual(await service.getCacheContentToSend(100), null);

      assert.strictEqual(service.getCacheContentSizes().cache, 0);
      assert.strictEqual(service.cacheIsEmpty(), true);
      assert.strictEqual(service['pendingRemovals'].cache.size, 0);
      assert.ok(logger.info.mock.calls.some(c => c.arguments[0] === '1 file(s) that previously could not be removed are now removed'));
    });

    it('should log the failed retries of a removal as trace', async () => {
      service['pendingRemovals'] = { cache: new Map(), error: new Map([['file.json', 100]]), archive: new Map() };
      service['cacheSize'] = { cache: 0, error: 100, archive: 0 };
      rmMock.mock.mockImplementation(async () => {
        throw new Error('EPERM');
      });

      await service['retryPendingRemovals']();

      assert.strictEqual(logger.warn.mock.calls.length, 0);
      assert.ok(logger.trace.mock.calls.some(c => String(c.arguments[0]).includes('the removal will be retried: EPERM')));
      assert.deepStrictEqual(service.getCacheContentSizes(), { cache: 0, error: 100, archive: 0 });
      // A removal pending in the error folder leaves nothing to send or clean in the cache folder
      assert.strictEqual(service.cacheIsEmpty(), true);
    });

    it('should not retry the removals while a retry is already running', async () => {
      service['pendingRemovals'] = { cache: new Map([['file.json', 100]]), error: new Map(), archive: new Map() };
      service['retryingRemovals'] = true;

      await service['retryPendingRemovals']();

      assert.strictEqual(rmMock.mock.calls.length, 0);
    });

    it('should handle empty metadata', async () => {
      const filename = 'file.json';

      service['readCacheMetadataFile'] = mock.fn(async () => null);

      await service['removeContent']('archive', filename);

      // Removed as requested, even without readable metadata
      assert.deepStrictEqual(
        rmMock.mock.calls.map(c => c.arguments[0]),
        [path.join(service.archiveFolder, METADATA_FOLDER, filename), path.join(service.archiveFolder, CONTENT_FOLDER, filename)]
      );
    });
  });

  it('should delete cache entry metadata before its content', async () => {
    const deleted = await service['deleteCacheEntry']('error', 'file', 10);

    const rmOptions = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };
    assert.strictEqual(deleted, true);
    assert.deepStrictEqual(
      rmMock.mock.calls.map(c => c.arguments),
      [
        [path.join(service.errorFolder, METADATA_FOLDER, 'file'), rmOptions],
        [path.join(service.errorFolder, CONTENT_FOLDER, 'file'), rmOptions]
      ]
    );
    assert.strictEqual(logger.warn.mock.calls.length, 0);
    assert.strictEqual(service['pendingRemovals'].error.size, 0);
  });

  it('should retry deleting a cache entry whose files cannot be deleted yet', async () => {
    service['cacheSize'] = { cache: 10, error: 0, archive: 0 };
    rmMock.mock.mockImplementation(async () => {
      throw new Error('EBUSY');
    });

    const deleted = await service['deleteCacheEntry']('cache', 'file', 10);

    assert.strictEqual(deleted, false);
    assert.deepStrictEqual(
      logger.warn.mock.calls.map(c => c.arguments[0]),
      [`Could not remove file "${path.join(service.cacheFolder, METADATA_FOLDER, 'file')}" from cache, the removal will be retried: EBUSY`]
    );
    // Still counted, and keeps the cache from being reported empty, until removed
    assert.deepStrictEqual([...service['pendingRemovals'].cache], [['file', 10]]);
    assert.strictEqual(service.cacheIsEmpty(), false);

    rmMock.mock.mockImplementation(async () => undefined);
    assert.strictEqual(await service.getCacheContentToSend(100), null);
    assert.strictEqual(service.cacheIsEmpty(), true);
    assert.deepStrictEqual(service.getCacheContentSizes(), { cache: 0, error: 0, archive: 0 });
  });

  it('should empty cache', async () => {
    const emitEventMock = mock.method(service.cacheSizeEventEmitter, 'emit', mock.fn());
    readdirMock.mock.mockImplementation(
      seq(
        async () => ['file1', 'file2', 'bad'], // Cache folder (metadata)
        async () => ['file1', 'file2', 'bad'], // Cache folder (content)
        async () => ['file3', 'file4', 'bad'], // Error folder (metadata)
        async () => ['file3', 'file4', 'bad'], // Error folder (content)
        async () => ['file5', 'file6', 'bad'], // Archive folder (metadata)
        async () => ['file5', 'file6', 'bad'] // Archive folder (content)
      )
    );

    rmMock.mock.mockImplementation(async (file: string) => {
      if (file.includes('bad')) throw new Error('rm error');
    });
    await service.removeAllCacheContent();

    assert.strictEqual(readdirMock.mock.calls.length, 6);
    // Metadata then content of each listed entry; the locked ones stop at their metadata
    assert.strictEqual(rmMock.mock.calls.length, 15);
    assert.strictEqual(logger.warn.mock.calls.length, 3);
    // The locked ones are retried instead of being left on disk, and sent again once scanned after a restart
    assert.deepStrictEqual(
      (['cache', 'error', 'archive'] as const).map(folder => [...service['pendingRemovals'][folder]]),
      [[['bad', 0]], [['bad', 0]], [['bad', 0]]]
    );
    assert.strictEqual(service.cacheIsEmpty(), false);
    assert.deepStrictEqual(
      renameMock.mock.calls.map(c => c.arguments[1]),
      [path.join(service.cacheFolder, 'pending-removals.json')]
    );
    assert.deepStrictEqual(service.getCacheContentSizes(), { cache: 0, error: 0, archive: 0 });
    assert.ok(emitEventMock.mock.calls.some(c => c.arguments[0] === 'cache-size'));
  });

  it('should keep the content added while the cache is emptied', async () => {
    utilsExports.generateRandomId.mock.mockImplementation(
      seq(
        () => 'listed',
        () => 'added'
      )
    );
    writeFileMock.mock.mockImplementation(async () => undefined);
    rmMock.mock.mockImplementation(async () => undefined);
    // A south keeps sending data during the reset: one entry is listed (so removed), one is added after
    readdirMock.mock.mockImplementation(async (folder: string) => {
      if (folder === path.join(service.cacheFolder, METADATA_FOLDER)) {
        await service.addCacheContent(Buffer.from('ab'), { contentType: 'any' });
        return ['listed'];
      }
      if (folder === path.join(service.cacheFolder, CONTENT_FOLDER)) {
        await service.addCacheContent(Buffer.from('abc'), { contentType: 'any' });
        return ['listed'];
      }
      return [];
    });

    await service.removeAllCacheContent();

    // Not removed: it used to be dropped from the queue but left on disk, never sent nor removed
    assert.deepStrictEqual(
      service['queue'].map(element => element.filename),
      ['added']
    );
    assert.deepStrictEqual(service.getCacheContentSizes(), { cache: 3, error: 0, archive: 0 });
    assert.strictEqual(service['addedWhileRebuilding'], null);
  });

  it('should release the update lock when emptying the cache fails', async () => {
    readdirMock.mock.mockImplementation(async () => {
      throw new Error('readdir error');
    });

    await assert.rejects(service.removeAllCacheContent(), /readdir error/);

    assert.strictEqual(service['updateCache$'], null);
    // The next send is not blocked behind the failed reset
    service['queue'] = [];
    assert.strictEqual(await service.getCacheContentToSend(100), null);
  });

  it('should release the update lock when a cache update fails', async () => {
    service['removeContent'] = mock.fn(async () => {
      throw new Error('remove error');
    });

    await assert.rejects(
      service.updateCacheContent({
        cache: { remove: ['file1'], move: [] },
        error: { remove: [], move: [] },
        archive: { remove: [], move: [] }
      }),
      /remove error/
    );

    assert.strictEqual(service['updateCache$'], null);
    service['queue'] = [];
    assert.strictEqual(await service.getCacheContentToSend(100), null);
  });
});
