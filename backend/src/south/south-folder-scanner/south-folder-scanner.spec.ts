import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import { DateTime } from 'luxon';

import type { SouthFolderScannerItemSettings, SouthFolderScannerSettings } from '../../../shared/model/connector/south-settings.model';
import type { SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import type { SouthConnectorEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import SouthCacheRepositoryMock from '../../tests/__mocks__/repository/cache/south-cache-repository.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { mockModule, reloadModule } from '../../tests/utils/test-utils';
import type SouthFolderScannerClass from './south-folder-scanner';

const nodeRequire = createRequire(import.meta.url);

describe('SouthFolderScanner', () => {
  let SouthFolderScanner: typeof SouthFolderScannerClass;
  let south: SouthFolderScannerClass;

  const logger = new PinoLogger();
  const addContentCallback = mock.fn(async (_southId: string, _data: unknown, _queryTime: string, _items: unknown) => undefined);
  // Recreated fresh in beforeEach (not a shared const) — some tests reassign its methods
  // (e.g. getItemLastValue), which must not bleed into later tests.
  let southCacheRepository: SouthCacheRepository;

  const utilsExports = {
    checkAge: mock.fn(() => true),
    compress: mock.fn(async () => undefined),
    delay: mock.fn(async () => undefined),
    generateIntervals: mock.fn(() => []),
    groupItemsByGroup: mock.fn(() => []),
    validateCronExpression: mock.fn(() => ({ expression: '' })),
    getErrorMessage: mock.fn((error: unknown) => {
      if (error instanceof Error) return error.message;
      if (typeof error === 'string') return error;
      if (error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
        return (error as { message: string }).message;
      }
      return String(error);
    }),
    // Mirrors the real implementation in service/utils.ts — kept in sync manually since it's a
    // handful of lines and some tests assert the exact { itemId/itemName } / { groupId/groupName } shape.
    workUnitLogCtx: mock.fn((items: Array<{ id: string; name: string; group?: { id: string; name: string } | null }>) => {
      if (items.length === 0) return {};
      if (items.length === 1) return { itemId: items[0].id, itemName: items[0].name };
      const lead = items[0];
      return lead.group ? { groupId: lead.group.id, groupName: lead.group.name } : {};
    }),
    sanitizeCommandError: mock.fn((error: unknown, secret: string) => {
      const message = (error as Error)?.message ?? 'Unknown error';
      return new Error(secret ? message.split(secret).join('********') : message);
    })
  };

  before(() => {
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => logger) },
      default: class {}
    });

    SouthFolderScanner = reloadModule<{ default: typeof SouthFolderScannerClass }>(nodeRequire, './south-folder-scanner').default;
  });

  let configuration: SouthConnectorEntity<SouthFolderScannerSettings, SouthFolderScannerItemSettings>;

  beforeEach(() => {
    southCacheRepository = new SouthCacheRepositoryMock() as unknown as SouthCacheRepository;
    utilsExports.checkAge = mock.fn(() => true);
    utilsExports.compress = mock.fn(async () => undefined);
    addContentCallback.mock.resetCalls();

    configuration = {
      id: 'southId',
      name: 'south',
      type: 'folder-scanner',
      description: 'my test connector',
      enabled: true,
      settings: {
        inputFolder: 'inputFolder',
        compression: false
      },
      groups: [],
      items: [
        {
          id: 'id1',
          name: 'item1',
          enabled: true,
          settings: {
            regex: '.*\\.csv',
            preserveFiles: false,
            ignoreModifiedDate: false,
            minAge: 1000,
            maxFiles: 0,
            maxSize: 0,
            recursive: false
          },
          scanMode: testData.scanMode.list[0],
          group: null,
          syncWithGroup: false,
          maxReadInterval: null,
          readDelay: null,
          startTimeOffset: null,
          endTimeOffset: null,
          recoveryStrategy: 'oldest',
          cachingStrategy: null,
          thresholdType: null,
          threshold: null,
          rangeLow: null,
          rangeHigh: null,
          maxCachingInterval: null,
          createdBy: '',
          updatedBy: '',
          createdAt: '',
          updatedAt: ''
        }
      ],
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };

    south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
  });

  afterEach(() => {
    mock.restoreAll();
  });

  describe('testConnection', () => {
    it('should pass testConnection if folder exists, is readable, and is a directory', async () => {
      const accessMock = mock.method(
        fs,
        'access',
        mock.fn(async () => undefined)
      );
      mock.method(
        fs,
        'stat',
        mock.fn(async () => ({ isDirectory: () => true, mtimeMs: 1600000000000, size: 1024 }))
      );

      const result = await south.testConnection();
      assert.deepStrictEqual(result, { items: [{ key: 'Folder', value: path.resolve('inputFolder') }] });
      assert.ok(accessMock.mock.calls.some(c => String(c.arguments[0]).includes('inputFolder') && c.arguments[1] === fs.constants.F_OK));
      assert.ok(accessMock.mock.calls.some(c => String(c.arguments[0]).includes('inputFolder') && c.arguments[1] === fs.constants.R_OK));
    });

    it('should throw if folder does not exist', async () => {
      mock.method(
        fs,
        'access',
        mock.fn(async () => {
          throw new Error('ENOENT');
        })
      );

      await assert.rejects(south.testConnection(), /Folder ".*inputFolder" does not exist: ENOENT/);
    });

    it('should throw if folder is not readable', async () => {
      let accessCallCount = 0;
      mock.method(
        fs,
        'access',
        mock.fn(async () => {
          accessCallCount++;
          if (accessCallCount === 2) throw new Error('EACCES');
        })
      );

      await assert.rejects(south.testConnection(), /Read access error on ".*inputFolder": EACCES/);
    });

    it('should throw if folder is a file, not a directory', async () => {
      mock.method(
        fs,
        'access',
        mock.fn(async () => undefined)
      );
      mock.method(
        fs,
        'stat',
        mock.fn(async () => ({ isDirectory: () => false }))
      );

      await assert.rejects(south.testConnection(), /is not a directory/);
    });
  });

  describe('testItem', () => {
    it('should return matched files as time values', async () => {
      mock.method(
        fs,
        'access',
        mock.fn(async () => undefined)
      );
      mock.method(
        fs,
        'stat',
        mock.fn(async (_p: string) => ({ isDirectory: () => true, mtimeMs: 1600000000000, size: 512 }))
      );
      mock.method(
        fs,
        'readdir',
        mock.fn(async () => ['file1.csv', 'file2.csv', 'other.txt'])
      );
      utilsExports.checkAge = mock.fn(() => true);

      const result = await south.testItem(configuration.items[0], { history: undefined } satisfies SouthConnectorItemTestingSettings);
      assert.strictEqual(result.result.type, 'time-values');
      assert.strictEqual((result.result as { type: string; content: Array<unknown> }).content.length, 2);
      assert.strictEqual(typeof result.connectionDuration, 'number');
      assert.strictEqual(typeof result.queryDuration, 'number');
    });

    it('should return empty time values when no files match the regex', async () => {
      mock.method(
        fs,
        'access',
        mock.fn(async () => undefined)
      );
      mock.method(
        fs,
        'stat',
        mock.fn(async () => ({ isDirectory: () => true, mtimeMs: 1600000000000, size: 512 }))
      );
      mock.method(
        fs,
        'readdir',
        mock.fn(async () => ['other.txt', 'another.log'])
      );
      utilsExports.checkAge = mock.fn(() => true);

      const result = await south.testItem(configuration.items[0], { history: undefined } satisfies SouthConnectorItemTestingSettings);
      assert.strictEqual(result.result.type, 'time-values');
      assert.strictEqual((result.result as { type: string; content: Array<unknown> }).content.length, 0);
    });
  });

  describe('listFilesRecursively', () => {
    it('should list files directly in the base dir without recursion', async () => {
      const mockDirents = [
        { name: 'file1.csv', isDirectory: () => false, isFile: () => true },
        { name: 'subfolder', isDirectory: () => true, isFile: () => false }
      ];
      mock.method(
        fs,
        'readdir',
        mock.fn(async () => mockDirents)
      );

      const files = await (south as unknown as Record<string, (...args: Array<unknown>) => Promise<Array<string>>>)['listFilesRecursively'](
        '/base',
        '',
        configuration.items[0],
        new OIBusFiles()
      );
      assert.deepStrictEqual(files, ['file1.csv']);
    });

    it('should list files recursively if enabled in settings', async () => {
      configuration.items[0].settings.recursive = true;

      const rootDirents = [
        { name: 'file1.csv', isDirectory: () => false, isFile: () => true },
        { name: 'subfolder', isDirectory: () => true, isFile: () => false }
      ];
      const subDirents = [{ name: 'file2.csv', isDirectory: () => false, isFile: () => true }];

      let readdirCallCount = 0;
      mock.method(
        fs,
        'readdir',
        mock.fn(async () => {
          readdirCallCount++;
          return readdirCallCount === 1 ? rootDirents : subDirents;
        })
      );

      const files = await (south as unknown as Record<string, (...args: Array<unknown>) => Promise<Array<string>>>)['listFilesRecursively'](
        '/base',
        '',
        configuration.items[0],
        new OIBusFiles()
      );
      assert.strictEqual(files.length, 2);
      assert.ok(files.includes('file1.csv'));
      assert.ok(files.includes(path.join('subfolder', 'file2.csv')));
    });
  });

  describe('directQuery', () => {
    let sendFileMock: ReturnType<typeof mock.fn>;

    beforeEach(() => {
      (south as unknown as Record<string, unknown>)['listFilesRecursively'] = mock.fn(async () => ['file1.csv', 'file2.csv', 'ignore.txt']);
      sendFileMock = mock.method(
        south,
        'sendFile',
        mock.fn(async () => undefined)
      );
      mock.method(
        fs,
        'stat',
        mock.fn(async () => ({ mtimeMs: 1600000000000, size: 1024 }))
      );
      mock.method(
        fs,
        'unlink',
        mock.fn(async () => undefined)
      );
    });

    it('should process matched files, call sendFile, and unlink files if preserveFiles is false', async () => {
      await south.directQuery(configuration.items);

      assert.strictEqual(sendFileMock.mock.calls.length, 2);
    });

    it('should skip the remaining files when the connector stops', async () => {
      const run = { items: configuration.items, cancelled: false, abandoned: false };
      sendFileMock.mock.mockImplementation(async () => {
        run.cancelled = true;
      });
      await south['runContext'].run(run, () => south.directQuery(configuration.items));

      assert.strictEqual(sendFileMock.mock.calls.length, 1);
      // The file which is sent is removed, so that it is not sent again at the next start
      assert.strictEqual((fs.unlink as unknown as { mock: { calls: Array<unknown> } }).mock.calls.length, 1);
    });

    it('should preserve files and return their updated modify times if preserveFiles is true', async () => {
      configuration.items[0].settings.preserveFiles = true;
      southCacheRepository.getItemLastValue = mock.fn(() => ({
        itemId: 'id1',
        groupId: null,
        queryTime: null,
        trackedInstant: null,
        value: [{ filename: 'file1.csv', modifiedTime: 1000 }]
      }));

      const result = await south.directQuery(configuration.items);

      const unlinkMock = fs.unlink as unknown as { mock: { calls: Array<unknown> } };
      assert.strictEqual(unlinkMock.mock.calls.length, 0);
      assert.strictEqual(result.length, 2);
      assert.strictEqual(result.find((f: { filename: string }) => f.filename === 'file1.csv')?.modifiedTime, 1600000000000);
      assert.strictEqual(result.find((f: { filename: string }) => f.filename === 'file2.csv')?.modifiedTime, 1600000000000);
    });

    describe('with preserved files', () => {
      const setStoredFiles = (...filenames: Array<string>) => {
        southCacheRepository.getItemLastValue = mock.fn(() => ({
          itemId: 'id1',
          groupId: null,
          queryTime: null,
          trackedInstant: null,
          value: filenames.map(filename => ({ filename, modifiedTime: 1000 }))
        }));
      };

      beforeEach(() => {
        configuration.items[0].settings.preserveFiles = true;
        utilsExports.checkAge = mock.fn(() => false);
        setStoredFiles('file1.csv', 'ignore.txt', 'deleted.csv', path.join('sub', 'file.csv'));
      });

      it('should forget the files which are no longer in the folder', async () => {
        configuration.items[0].settings.recursive = true;
        // A file which does not match the regex anymore is still in the folder
        assert.deepStrictEqual(await south.directQuery(configuration.items), [
          { filename: 'file1.csv', modifiedTime: 1000 },
          { filename: 'ignore.txt', modifiedTime: 1000 }
        ]);
      });

      it('should not forget the files of the sub-folders when they are not scanned', async () => {
        const result = await south.directQuery(configuration.items);
        assert.deepStrictEqual(
          result.map(file => file.filename),
          ['file1.csv', 'ignore.txt', path.join('sub', 'file.csv')]
        );
      });

      it('should not forget the files when the folder is empty or cannot be listed', async () => {
        const listFiles = mock.fn(async (): Promise<Array<string>> => []);
        (south as unknown as Record<string, unknown>)['listFilesRecursively'] = listFiles;
        assert.strictEqual((await south.directQuery(configuration.items)).length, 4);

        listFiles.mock.mockImplementation(async () => {
          throw new Error('ETIMEDOUT');
        });
        // Nothing is returned, so the stored list does not change
        await assert.rejects(south.directQuery(configuration.items), /ETIMEDOUT/);
      });
    });

    it('should safely log and ignore unlink errors', async () => {
      mock.method(
        fs,
        'unlink',
        mock.fn(async () => {
          throw new Error('Cannot delete');
        })
      );

      await south.directQuery(configuration.items);

      assert.ok(logger.error.mock.calls.some(c => typeof c.arguments[1] === 'string' && c.arguments[1].includes('Error while removing')));
    });

    it('should stop processing if maxFiles limit is reached', async () => {
      configuration.items[0].settings.maxFiles = 1;

      await south.directQuery(configuration.items);

      assert.strictEqual(sendFileMock.mock.calls.length, 1);
      assert.ok(
        logger.debug.mock.calls.some(c => typeof c.arguments[1] === 'string' && c.arguments[1].includes('Max files limit (1) reached'))
      );
    });

    it('should stop processing if maxSize limit is reached', async () => {
      configuration.items[0].settings.maxSize = 1;

      mock.method(
        fs,
        'stat',
        mock.fn(async () => ({ mtimeMs: 1600000000000, size: 600 * 1024 }))
      );

      await south.directQuery(configuration.items);

      assert.strictEqual(sendFileMock.mock.calls.length, 1);
      assert.ok(
        logger.debug.mock.calls.some(c => typeof c.arguments[1] === 'string' && c.arguments[1].includes('Max size limit (1 MB) reached'))
      );
    });

    it('should process a single file bigger than maxSize', async () => {
      configuration.items[0].settings.maxSize = 1;

      mock.method(
        fs,
        'stat',
        mock.fn(async () => ({ mtimeMs: 1600000000000, size: 2 * 1024 * 1024 }))
      );

      await south.directQuery(configuration.items);

      assert.strictEqual(sendFileMock.mock.calls.length, 1);
    });
  });

  describe('sendFile', () => {
    const mockQueryTime = DateTime.now().toUTC().toISO()!;
    let addContentMock: ReturnType<typeof mock.fn>;

    beforeEach(() => {
      addContentMock = mock.method(
        south,
        'addContent',
        mock.fn(async () => undefined)
      );
    });

    it('should send the raw file if compression is disabled', async () => {
      await south.sendFile(configuration.items[0], 'file1.csv', mockQueryTime);

      assert.strictEqual(addContentMock.mock.calls.length, 1);
      assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[0], {
        type: 'any',
        filePath: path.resolve('inputFolder', 'file1.csv'),
        filename: 'file1.csv'
      });
      assert.strictEqual(addContentMock.mock.calls[0].arguments[1], mockQueryTime);
      assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[2], [configuration.items[0]]);
    });

    it('should compress the file and send the gzipped version if compression is enabled', async () => {
      configuration.settings.compression = true;
      mock.method(
        fs,
        'unlink',
        mock.fn(async () => undefined)
      );

      await south.sendFile(configuration.items[0], path.join('sub', 'file1.csv'), mockQueryTime);

      const safeFilename = 'sub_file1.csv'.replace(/\//g, '_').replace(/\\/g, '_');
      const expectedGzipPath = path.resolve('cacheFolder', 'tmp', `${safeFilename}.gz`);

      assert.strictEqual(utilsExports.compress.mock.calls.length, 1);
      assert.deepStrictEqual(utilsExports.compress.mock.calls[0].arguments, [
        path.resolve('inputFolder', 'sub', 'file1.csv'),
        expectedGzipPath
      ]);
      assert.strictEqual(addContentMock.mock.calls.length, 1);
      assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[0], {
        type: 'any',
        filePath: expectedGzipPath,
        filename: path.join('sub', 'file1.csv') + '.gz'
      });
      const unlinkMock = fs.unlink as unknown as { mock: { calls: Array<{ arguments: Array<unknown> }> } };
      assert.ok(unlinkMock.mock.calls.some(c => c.arguments[0] === expectedGzipPath));
    });

    it('should fallback to sending the raw file if compression fails', async () => {
      configuration.settings.compression = true;
      utilsExports.compress = mock.fn(async () => {
        throw new Error('Zip failure');
      });

      await south.sendFile(configuration.items[0], 'file1.csv', mockQueryTime);

      assert.ok(logger.error.mock.calls.some(c => typeof c.arguments[1] === 'string' && c.arguments[1].includes('Error compressing file')));
      assert.deepStrictEqual(addContentMock.mock.calls[0].arguments[0], {
        type: 'any',
        filePath: path.resolve('inputFolder', 'file1.csv'),
        filename: 'file1.csv'
      });
    });

    it('should safely log and ignore unlink errors after compressing', async () => {
      configuration.settings.compression = true;
      mock.method(
        fs,
        'unlink',
        mock.fn(async () => {
          throw new Error('Cannot delete zip');
        })
      );

      await south.sendFile(configuration.items[0], 'file1.csv', mockQueryTime);

      assert.ok(
        logger.error.mock.calls.some(
          c => typeof c.arguments[1] === 'string' && c.arguments[1].includes('Error while removing compressed file')
        )
      );
    });
  });

  describe('connect and disconnect', () => {
    afterEach(() => {
      logger.trace.mock.resetCalls();
    });

    describe('non-Windows SMB session handling', () => {
      let originalPlatform: PropertyDescriptor | undefined;

      beforeEach(() => {
        // These tests assert the "not on Windows" branch specifically, so force the platform
        // instead of relying on the ambient OS running the test (which is win32 on Windows CI).
        originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
        Object.defineProperty(process, 'platform', { value: 'linux' });
      });

      afterEach(() => {
        if (originalPlatform) {
          Object.defineProperty(process, 'platform', originalPlatform);
        }
      });

      it('should log trace and skip SMB session authentication on non-Windows platforms', async () => {
        configuration.settings.username = 'user';
        configuration.settings.inputFolder = '\\\\server\\share\\data';
        south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
        logger.trace.mock.resetCalls();
        type Private = Record<string, (...args: Array<unknown>) => Promise<void>>;
        await (south as unknown as Private)['mountNetworkShare']('\\\\server\\share\\data');
        assert.ok(logger.trace.mock.calls.some(c => (c.arguments[0] as string).includes('Skipping SMB session authentication')));
      });

      it('should log trace and skip SMB session removal on non-Windows platforms', async () => {
        configuration.settings.username = 'user';
        configuration.settings.inputFolder = '\\\\server\\share\\data';
        south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
        logger.trace.mock.resetCalls();
        type Private = Record<string, (...args: Array<unknown>) => Promise<void>>;
        await (south as unknown as Private)['unmountNetworkShare']('\\\\server\\share\\data');
        assert.ok(logger.trace.mock.calls.some(c => (c.arguments[0] as string).includes('Skipping SMB session removal')));
      });

      it('should return without logging when username is empty on non-Windows platforms (mount)', async () => {
        configuration.settings.username = null;
        configuration.settings.inputFolder = '\\\\server\\share\\data';
        south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
        logger.trace.mock.resetCalls();
        type Private = Record<string, (...args: Array<unknown>) => Promise<void>>;
        await (south as unknown as Private)['mountNetworkShare']('\\\\server\\share\\data');
        assert.strictEqual(logger.trace.mock.calls.length, 0);
      });

      it('should return without logging when username is empty on non-Windows platforms (unmount)', async () => {
        configuration.settings.username = null;
        configuration.settings.inputFolder = '\\\\server\\share\\data';
        south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
        logger.trace.mock.resetCalls();
        type Private = Record<string, (...args: Array<unknown>) => Promise<void>>;
        await (south as unknown as Private)['unmountNetworkShare']('\\\\server\\share\\data');
        assert.strictEqual(logger.trace.mock.calls.length, 0);
      });
    });

    it('should skip SMB mount when username is empty', async () => {
      configuration.settings.username = null;
      configuration.settings.inputFolder = '\\\\server\\share\\data';
      await assert.doesNotReject(south.connect());
    });

    it('should skip SMB mount when inputFolder is not a UNC path', async () => {
      configuration.settings.username = 'user';
      configuration.settings.password = 'pass';
      configuration.settings.inputFolder = 'C:\\local\\folder';
      await assert.doesNotReject(south.connect());
    });

    describe(
      'windows SMB session handling',
      {
        // These tests simulate win32 and rely on `net` (as invoked here) being ABSENT so execFile
        // rejects with ENOENT — on an actual Windows runner `net` is a real command, so skip there
        // instead of shelling out to it for real (slow/non-deterministic, and can leak into other tests).
        skip: process.platform === 'win32' ? '`net` is a real command on Windows; nothing to simulate here' : false
      },
      () => {
        let originalPlatform: PropertyDescriptor | undefined;

        beforeEach(() => {
          originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
          Object.defineProperty(process, 'platform', { value: 'win32' });
        });

        afterEach(() => {
          if (originalPlatform) {
            Object.defineProperty(process, 'platform', originalPlatform);
          }
        });

        it('should log error and rethrow when authenticating the SMB session fails on Windows', async () => {
          configuration.settings.username = 'user';
          configuration.settings.password = '';
          configuration.settings.inputFolder = '\\\\server\\share\\data';
          south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
          type Private = Record<string, (...args: Array<unknown>) => Promise<void>>;
          // `net` does not exist on the test runner platform, so execFile rejects and the
          // catch branch (log + rethrow) is exercised.
          await assert.rejects((south as unknown as Private)['mountNetworkShare']('\\\\server\\share\\data'));
          assert.ok(
            logger.error.mock.calls.some(
              c => typeof c.arguments[0] === 'string' && c.arguments[0].includes('Failed to authenticate SMB session')
            )
          );
        });

        it('should skip SMB mount on Windows when inputFolder is not a UNC path', async () => {
          configuration.settings.username = 'user';
          configuration.settings.inputFolder = 'C:\\local\\folder';
          south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
          type Private = Record<string, (...args: Array<unknown>) => Promise<void>>;
          await assert.doesNotReject((south as unknown as Private)['mountNetworkShare']('C:\\local\\folder'));
        });

        it('should use the domain-qualified username when a domain is configured', async () => {
          configuration.settings.username = 'user';
          configuration.settings.domain = 'MYDOMAIN';
          configuration.settings.password = '';
          configuration.settings.inputFolder = '\\\\server\\share\\data';
          south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
          type Private = Record<string, (...args: Array<unknown>) => Promise<void>>;
          // net use does not exist on the test runner platform, so execFile rejects and the
          // catch branch (log + rethrow) is exercised — this still exercises the domain-qualified
          // username ternary branch before the failure.
          await assert.rejects((south as unknown as Private)['mountNetworkShare']('\\\\server\\share\\data'));
          assert.ok(
            logger.error.mock.calls.some(
              c => typeof c.arguments[0] === 'string' && c.arguments[0].includes('Failed to authenticate SMB session')
            )
          );
        });

        it('should skip SMB mount on Windows when username is empty', async () => {
          configuration.settings.username = null;
          configuration.settings.inputFolder = '\\\\server\\share\\data';
          south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
          type Private = Record<string, (...args: Array<unknown>) => Promise<void>>;
          await assert.doesNotReject((south as unknown as Private)['mountNetworkShare']('\\\\server\\share\\data'));
        });

        it('should skip SMB unmount on Windows when username is empty', async () => {
          configuration.settings.username = null;
          configuration.settings.inputFolder = '\\\\server\\share\\data';
          south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
          type Private = Record<string, (...args: Array<unknown>) => Promise<void>>;
          await assert.doesNotReject((south as unknown as Private)['unmountNetworkShare']('\\\\server\\share\\data'));
        });

        it('should skip SMB unmount on Windows when inputFolder is not a UNC path', async () => {
          configuration.settings.username = 'user';
          configuration.settings.inputFolder = 'C:\\local\\folder';
          south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
          type Private = Record<string, (...args: Array<unknown>) => Promise<void>>;
          await assert.doesNotReject((south as unknown as Private)['unmountNetworkShare']('C:\\local\\folder'));
        });

        // Windows refuses to add a session for a server that already has one under a different
        // identity (system error 1219). Clearing any existing session first, unconditionally,
        // before adding the new one makes mounting self-healing regardless of what left a
        // previous session dangling (unclean shutdown, a prior failed attempt, a leftover test).
        it('should clear any existing session before authenticating a new one', async () => {
          configuration.settings.username = 'user';
          configuration.settings.inputFolder = '\\\\server\\share\\data';
          south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
          type Private = Record<string, (...args: Array<unknown>) => Promise<unknown>>;
          const deleteSpy = mock.method(south as unknown as Private, 'deleteNetworkSession', async () => undefined);

          // `net` is missing on the test runner, so the add still rejects with ENOENT — that's
          // enough to confirm deleteNetworkSession always runs first, before the add is attempted.
          await assert.rejects(async () => (south as unknown as Private)['mountNetworkShare']('\\\\server\\share\\data'));
          assert.strictEqual(deleteSpy.mock.calls.length, 1);
          assert.deepStrictEqual(deleteSpy.mock.calls[0].arguments, ['\\\\server\\share']);
        });

        // testConnection() must NOT tear the SMB session down afterwards: it's a single shared
        // OS-level resource per share, not something testConnection() owns exclusively. If the
        // connector is already connected and actively running, unmounting here would rip the
        // session out from under it — breaking every read until the next connect/reconnect —
        // which is exactly what happened when this was tried (see commit history).
        it('should not tear down the SMB session after a successful testConnection', async () => {
          configuration.settings.username = 'user';
          configuration.settings.inputFolder = '\\\\server\\share\\data';
          south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
          type Private = Record<string, (...args: Array<unknown>) => Promise<unknown>>;
          mock.method(south as unknown as Private, 'mountNetworkShare', async () => undefined);
          const unmountSpy = mock.method(south as unknown as Private, 'unmountNetworkShare', async () => undefined);
          mock.method(fs, 'access', async () => undefined);
          mock.method(fs, 'stat', async () => ({ isDirectory: () => true }));
          mock.method(fs, 'readdir', async () => [] as unknown as Array<string>);

          await south.testConnection();

          assert.strictEqual(unmountSpy.mock.calls.length, 0);
        });

        it('should not tear down the SMB session after a failed testConnection', async () => {
          configuration.settings.username = 'user';
          configuration.settings.inputFolder = '\\\\server\\share\\data';
          south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
          type Private = Record<string, (...args: Array<unknown>) => Promise<unknown>>;
          mock.method(south as unknown as Private, 'mountNetworkShare', async () => undefined);
          const unmountSpy = mock.method(south as unknown as Private, 'unmountNetworkShare', async () => undefined);
          mock.method(fs, 'access', async () => {
            throw new Error('ENOENT');
          });

          await assert.rejects(async () => south.testConnection());

          assert.strictEqual(unmountSpy.mock.calls.length, 0);
        });

        // testItem() calls testConnection() internally for its validation logic, and neither of
        // them should tear the session down — same reasoning as above, since testItem() is just
        // as capable of running against an already-connected, actively-running connector.
        it('should not tear down the SMB session during testItem', async () => {
          configuration.settings.username = 'user';
          configuration.settings.inputFolder = '\\\\server\\share\\data';
          south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
          type Private = Record<string, (...args: Array<unknown>) => Promise<unknown>>;
          const mountSpy = mock.method(south as unknown as Private, 'mountNetworkShare', async () => undefined);
          const unmountSpy = mock.method(south as unknown as Private, 'unmountNetworkShare', async () => undefined);
          mock.method(fs, 'access', async () => undefined);
          mock.method(fs, 'stat', async () => ({ isDirectory: () => true, mtimeMs: 1600000000000, size: 512 }));
          mock.method(fs, 'readdir', async () => ['file1.csv']);
          utilsExports.checkAge = mock.fn(() => true);

          await south.testItem(configuration.items[0], { history: undefined } satisfies SouthConnectorItemTestingSettings);

          assert.strictEqual(mountSpy.mock.calls.length, 1);
          assert.strictEqual(unmountSpy.mock.calls.length, 0);
        });

        // Re-authenticating before every scan (rather than relying solely on the mount from
        // connect()) self-heals a session that dropped or was replaced in the meantime, instead
        // of failing every scan until the connector fully reconnects.
        it('should re-authenticate the SMB session before every scan in directQuery', async () => {
          configuration.settings.username = 'user';
          configuration.settings.inputFolder = '\\\\server\\share\\data';
          south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
          type Private = Record<string, (...args: Array<unknown>) => Promise<unknown>>;
          const mountSpy = mock.method(south as unknown as Private, 'mountNetworkShare', async () => undefined);
          (south as unknown as Record<string, unknown>)['listFilesRecursively'] = mock.fn(async () => []);

          await south.directQuery(configuration.items);

          assert.strictEqual(mountSpy.mock.calls.length, 1);
        });

        it('should silently ignore SMB session removal failures on Windows', async () => {
          configuration.settings.username = 'user';
          configuration.settings.inputFolder = '\\\\server\\share\\data';
          south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
          type Private = Record<string, (...args: Array<unknown>) => Promise<void>>;
          // `net` does not exist on the test runner platform, so execFile rejects, but the
          // catch block swallows the error (session may already be removed).
          await assert.doesNotReject((south as unknown as Private)['unmountNetworkShare']('\\\\server\\share\\data'));
        });
      }
    );
  });

  describe('explore', () => {
    const CTIME_MS = 1700000000000;
    const CTIME_ISO = DateTime.fromMillis(CTIME_MS).toUTC().toISO()!;
    const MTIME_MS = 1650000000000;
    const MTIME_ISO = DateTime.fromMillis(MTIME_MS).toUTC().toISO()!;

    it('should list folders and files at the root, with ctime for both, mtime for files only, and a file count for folders', async () => {
      const mockDirents = [
        { name: 'subfolder', isDirectory: () => true, isFile: () => false },
        { name: 'file1.csv', isDirectory: () => false, isFile: () => true },
        { name: 'socket', isDirectory: () => false, isFile: () => false }
      ];
      const readdirMock = mock.method(
        fs,
        'readdir',
        mock.fn(async (dir: unknown) => {
          // The top-level listing and the subfolder's own file-count listing share this mock — only the
          // top-level call is for the root, everything else is the nested per-folder readdir.
          if (String(dir) === path.resolve('inputFolder')) return mockDirents;
          return [
            { name: 'nested1.csv', isDirectory: () => false, isFile: () => true },
            { name: 'nested2.csv', isDirectory: () => false, isFile: () => true },
            { name: 'nested-subdir', isDirectory: () => true, isFile: () => false }
          ];
        })
      );
      mock.method(
        fs,
        'stat',
        mock.fn(async () => ({ ctimeMs: CTIME_MS, mtimeMs: MTIME_MS, size: 512 }))
      );

      const entries = await south.explore(null);

      assert.strictEqual(String(readdirMock.mock.calls[0].arguments[0]), path.resolve('inputFolder'));
      assert.deepStrictEqual(entries, [
        {
          id: 'subfolder',
          name: 'subfolder',
          metadata: { type: 'folder', ctime: CTIME_ISO, files: 2 },
          metadataKinds: { ctime: 'instant' },
          hasChildren: true
        },
        {
          id: 'file1.csv',
          name: 'file1.csv',
          metadata: { type: 'file', ctime: CTIME_ISO, size: 512, mtime: MTIME_ISO },
          metadataKinds: { ctime: 'instant', size: 'size', mtime: 'instant' },
          hasChildren: false
        }
      ]);
    });

    it('should browse a sub-folder relative to the input folder', async () => {
      const mockDirents = [{ name: 'nested.csv', isDirectory: () => false, isFile: () => true }];
      const readdirMock = mock.method(
        fs,
        'readdir',
        mock.fn(async () => mockDirents)
      );
      mock.method(
        fs,
        'stat',
        mock.fn(async () => ({ ctimeMs: CTIME_MS, mtimeMs: MTIME_MS, size: 42 }))
      );

      const entries = await south.explore('subfolder');

      assert.strictEqual(String(readdirMock.mock.calls[0].arguments[0]), path.resolve('inputFolder', 'subfolder'));
      assert.deepStrictEqual(entries, [
        {
          id: path.join('subfolder', 'nested.csv'),
          name: 'nested.csv',
          metadata: { type: 'file', ctime: CTIME_ISO, size: 42, mtime: MTIME_ISO },
          metadataKinds: { ctime: 'instant', size: 'size', mtime: 'instant' },
          hasChildren: false
        }
      ]);
    });

    it('should still list a file with whatever stat fields resolved before a later one throws (e.g. an unexpectedly malformed Stats object)', async () => {
      mock.method(
        fs,
        'readdir',
        mock.fn(async () => [{ name: 'odd.csv', isDirectory: () => false, isFile: () => true }])
      );
      // ctime/size are read before mtime — if mtimeMs is ever missing (never happens with a real
      // fs.Stats, but worth pinning down), the earlier fields already assigned to `metadata` must
      // survive rather than being silently discarded along with the one that failed.
      mock.method(
        fs,
        'stat',
        mock.fn(async () => ({ ctimeMs: CTIME_MS, size: 7 }))
      );

      const entries = await south.explore(null);

      assert.deepStrictEqual(entries, [
        {
          id: 'odd.csv',
          name: 'odd.csv',
          metadata: { type: 'file', ctime: CTIME_ISO, size: 7 },
          metadataKinds: { ctime: 'instant', size: 'size' },
          hasChildren: false
        }
      ]);
    });

    it('should reject a path outside of the input folder', async () => {
      await assert.rejects(() => south.explore('../../etc'), /path is outside of the input folder/);
    });

    it('should still list an entry when stat fails, just without ctime/size', async () => {
      mock.method(
        fs,
        'readdir',
        mock.fn(async () => [{ name: 'locked.csv', isDirectory: () => false, isFile: () => true }])
      );
      mock.method(
        fs,
        'stat',
        mock.fn(async () => {
          throw new Error('EACCES: permission denied');
        })
      );

      const entries = await south.explore(null);

      assert.deepStrictEqual(entries, [
        { id: 'locked.csv', name: 'locked.csv', metadata: { type: 'file' }, metadataKinds: {}, hasChildren: false }
      ]);
    });

    it('should still list a folder without a file count when it cannot be listed (readable enough to stat, not to browse)', async () => {
      let readdirCallCount = 0;
      mock.method(
        fs,
        'readdir',
        mock.fn(async () => {
          readdirCallCount++;
          if (readdirCallCount === 1) return [{ name: 'restricted', isDirectory: () => true, isFile: () => false }];
          throw new Error('EACCES: permission denied');
        })
      );
      mock.method(
        fs,
        'stat',
        mock.fn(async () => ({ ctimeMs: CTIME_MS }))
      );

      const entries = await south.explore(null);

      assert.deepStrictEqual(entries, [
        {
          id: 'restricted',
          name: 'restricted',
          metadata: { type: 'folder', ctime: CTIME_ISO },
          metadataKinds: { ctime: 'instant' },
          hasChildren: true
        }
      ]);
    });
  });
});
