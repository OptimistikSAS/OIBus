import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import { DateTime } from 'luxon';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type {
  SouthFolderScannerItemSettings,
  SouthFolderScannerSettings,
  SouthItemSettings
} from '../../../shared/model/connector/south-settings.model';

import FileNotKeptError from '../../engine/file-not-kept-error';
import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import { OIBusFiles } from '../../service/oibus-files';
import type * as Utils from '../../service/utils';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { createMock, type Mocked, mockModule, reloadModule, seq } from '../../tests/utils/test-utils';
import type SouthFolderScannerClass from './south-folder-scanner';

const nodeRequire = require;

const SHARE_FOLDER = '\\\\server\\share\\data';
const LOCAL_FOLDER = 'C:\\local\\folder';

const buildConfiguration = (
  settings: Partial<SouthFolderScannerSettings> = {}
): SouthConnectorEntity<SouthFolderScannerSettings, SouthFolderScannerItemSettings> => ({
  id: 'southId',
  name: 'south',
  type: 'folder-scanner',
  description: 'my test connector',
  enabled: true,
  settings: {
    inputFolder: 'inputFolder',
    ...settings
  },
  groups: [],
  items: [
    {
      id: 'id1',
      name: 'item1',
      description: null,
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
      maxReadInterval: null,
      readDelay: null,
      startTimeOffset: null,
      endTimeOffset: null,
      recoveryStrategy: 'oldest',
      emptyIntervalStrategy: 'keep',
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
});

const fileDirent = (name: string) => ({ name, isDirectory: () => false, isFile: () => true });
const folderDirent = (name: string) => ({ name, isDirectory: () => true, isFile: () => false });

// Forces `process.platform` for the tests of the enclosing describe
const simulatePlatform = (platform: NodeJS.Platform) => {
  let originalPlatform: PropertyDescriptor | undefined;
  beforeEach(() => {
    originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: platform });
  });
  afterEach(() => {
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform);
    }
  });
};

describe('SouthFolderScanner', () => {
  let SouthFolderScanner: typeof SouthFolderScannerClass;
  let south: SouthFolderScannerClass;
  let configuration: SouthConnectorEntity<SouthFolderScannerSettings, SouthFolderScannerItemSettings>;

  let logger: PinoLogger;
  let addContentCallback: Mock<
    (southId: string, data: OIBusContent, queryTime: string, items: Array<SouthConnectorItemEntity<SouthItemSettings>>) => Promise<void>
  >;
  let southCacheRepository: Mocked<SouthCacheRepository>;

  const realUtils: typeof Utils = nodeRequire('../../service/utils');
  const createUtilsMocks = () => ({
    checkAge: mock.fn((..._args: Parameters<typeof Utils.checkAge>) => true)
  });
  const utilsExports = { ...realUtils, ...createUtilsMocks() };

  before(() => {
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    SouthFolderScanner = reloadModule<{ default: typeof SouthFolderScannerClass }>(nodeRequire, './south-folder-scanner').default;
  });

  // Rebuilds the connector (and its configuration) with the given settings
  const createSouth = (settings: Partial<SouthFolderScannerSettings> = {}) => {
    configuration = buildConfiguration(settings);
    south = new SouthFolderScanner(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
    return south;
  };

  beforeEach(() => {
    logger = new PinoLogger();
    addContentCallback = mock.fn(async () => undefined);
    southCacheRepository = createMock<SouthCacheRepository>();
    Object.assign(utilsExports, createUtilsMocks());
    createSouth();
  });

  afterEach(() => {
    mock.restoreAll();
  });

  describe('testConnection', () => {
    it('should pass testConnection if folder exists, is readable, and is a directory', async () => {
      const accessMock = mock.method(fs, 'access', async () => undefined);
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
      mock.method(fs, 'access', async () => {
        throw new Error('ENOENT');
      });

      await assert.rejects(south.testConnection(), /Folder ".*inputFolder" does not exist: ENOENT/);
    });

    it('should throw if folder is not readable', async () => {
      const accessMock = mock.method(fs, 'access', async () => {
        if (accessMock.mock.callCount() === 1) throw new Error('EACCES');
      });

      await assert.rejects(south.testConnection(), /Read access error on ".*inputFolder": EACCES/);
    });

    it('should throw if folder is a file, not a directory', async () => {
      mock.method(fs, 'access', async () => undefined);
      mock.method(
        fs,
        'stat',
        mock.fn(async () => ({ isDirectory: () => false }))
      );

      await assert.rejects(south.testConnection(), /is not a directory/);
    });
  });

  describe('testItem', () => {
    beforeEach(() => {
      mock.method(fs, 'access', async () => undefined);
      mock.method(
        fs,
        'stat',
        mock.fn(async () => ({ isDirectory: () => true, mtimeMs: 1600000000000, size: 512 }))
      );
    });

    it('should return matched files as time values', async () => {
      mock.method(fs, 'readdir', async () => ['file1.csv', 'file2.csv', 'other.txt']);

      const result = await south.testItem(configuration.items[0], { history: undefined });
      assert.ok(result.result.type === 'record-list');
      assert.strictEqual(result.result.content.length, 2);
      assert.strictEqual(typeof result.connectionDuration, 'number');
      assert.strictEqual(typeof result.queryDuration, 'number');
    });

    it('should return empty time values when no files match the regex', async () => {
      mock.method(fs, 'readdir', async () => ['other.txt', 'another.log']);

      const result = await south.testItem(configuration.items[0], { history: undefined });
      assert.ok(result.result.type === 'record-list');
      assert.strictEqual(result.result.content.length, 0);
    });

    it('should return the content of the most recent matching file to transform', async () => {
      mock.method(fs, 'readdir', async () => ['file1.csv', 'file2.csv', 'other.txt']);
      mock.method(fs, 'stat', async (filePath: string) => ({
        isDirectory: () => true,
        mtimeMs: filePath.endsWith('file2.csv') ? 1600000000000 : 1500000000000,
        size: 512
      }));
      const open = mock.method(fs, 'open', async () => ({ createReadStream: () => Readable.from([Buffer.from('a;b')]) }));

      const result = await south.testItem(configuration.items[0], {
        history: undefined,
        transformer: { transformerId: 'transformerId', options: {} }
      });

      assert.deepStrictEqual(result.result, { type: 'file', filePath: 'file2.csv', filename: 'file2.csv', content: 'a;b' });
      assert.strictEqual(result.truncated, undefined);
      assert.deepStrictEqual(open.mock.calls[0].arguments, [path.join(path.resolve(configuration.settings.inputFolder), 'file2.csv')]);
    });

    it('should return the start of a large file to transform, and stop reading it', async () => {
      const size = 3 * realUtils.MAX_DISPLAYED_FILE_SIZE;
      mock.method(fs, 'readdir', async () => ['file1.csv']);
      // The input folder is checked with stat too
      mock.method(fs, 'stat', async () => ({ isDirectory: () => true, mtimeMs: 1600000000000, size }));
      const stream = Readable.from(
        (function* () {
          for (let read = 0; read < size; read += 64 * 1024) {
            yield Buffer.alloc(64 * 1024, 'a');
          }
        })()
      );
      mock.method(fs, 'open', async () => ({ createReadStream: () => stream }));

      const result = await south.testItem(configuration.items[0], {
        history: undefined,
        transformer: { transformerId: 'transformerId', options: {} }
      });

      assert.ok(result.result.type === 'file');
      assert.strictEqual(result.result.content, 'a'.repeat(realUtils.MAX_DISPLAYED_FILE_SIZE));
      assert.deepStrictEqual(result.truncated, { size: realUtils.MAX_DISPLAYED_FILE_SIZE, totalSize: size });
      assert.strictEqual(stream.destroyed, true);
    });

    it('should throw when no file matches the regex to transform', async () => {
      mock.method(fs, 'readdir', async () => ['other.txt']);

      await assert.rejects(
        south.testItem(configuration.items[0], { history: undefined, transformer: { transformerId: 'transformerId', options: {} } }),
        /No file matching .* to transform/
      );
    });
  });

  describe('listFilesRecursively', () => {
    it('should list files directly in the base dir without recursion', async () => {
      mock.method(
        fs,
        'readdir',
        mock.fn(async () => [fileDirent('file1.csv'), folderDirent('subfolder')])
      );

      const files = await south['listFilesRecursively']('/base', '', configuration.items[0], new OIBusFiles());
      assert.deepStrictEqual(files, ['file1.csv']);
    });

    it('should list files recursively if enabled in settings', async () => {
      configuration.items[0].settings.recursive = true;
      mock.method(
        fs,
        'readdir',
        mock.fn(
          seq(
            async () => [fileDirent('file1.csv'), folderDirent('subfolder')],
            async () => [fileDirent('file2.csv')]
          )
        )
      );

      const files = await south['listFilesRecursively']('/base', '', configuration.items[0], new OIBusFiles());
      assert.strictEqual(files.length, 2);
      assert.ok(files.includes('file1.csv'));
      assert.ok(files.includes(path.join('subfolder', 'file2.csv')));
    });
  });

  describe('directQuery', () => {
    let sendFile: Mock<SouthFolderScannerClass['sendFile']>;
    let unlink: Mock<typeof fs.unlink>;
    let fileSize: number;

    beforeEach(() => {
      south['listFilesRecursively'] = mock.fn(async () => ['file1.csv', 'file2.csv', 'ignore.txt']);
      sendFile = mock.method(south, 'sendFile', async () => undefined);
      fileSize = 1024;
      mock.method(
        fs,
        'stat',
        mock.fn(async () => ({ mtimeMs: 1600000000000, size: fileSize }))
      );
      unlink = mock.method(fs, 'unlink', async () => undefined);
    });

    it('should process matched files, call sendFile, and unlink files if preserveFiles is false', async () => {
      await south.directQuery(configuration.items);

      assert.strictEqual(sendFile.mock.calls.length, 2);
    });

    it('should skip the remaining files when the connector stops', async () => {
      const run = { items: configuration.items, cancelled: false, abandoned: false };
      sendFile.mock.mockImplementation(async () => {
        run.cancelled = true;
      });
      await south['runContext'].run(run, () => south.directQuery(configuration.items));

      assert.strictEqual(sendFile.mock.calls.length, 1);
      // The file which is sent is removed, so that it is not sent again at the next start
      assert.strictEqual(unlink.mock.calls.length, 1);
    });

    it('should preserve files and return their updated modify times if preserveFiles is true', async () => {
      configuration.items[0].settings.preserveFiles = true;
      southCacheRepository.getItemLastValue.mock.mockImplementation(() => ({
        itemId: 'id1',
        groupId: null,
        queryTime: null,
        trackedInstant: null,
        value: [{ filename: 'file1.csv', modifiedTime: 1000 }]
      }));

      const result = await south.directQuery(configuration.items);

      assert.strictEqual(unlink.mock.calls.length, 0);
      assert.strictEqual(result.length, 2);
      assert.strictEqual(result.find(f => f.filename === 'file1.csv')?.modifiedTime, 1600000000000);
      assert.strictEqual(result.find(f => f.filename === 'file2.csv')?.modifiedTime, 1600000000000);
    });

    describe('with preserved files', () => {
      const setStoredFiles = (...filenames: Array<string>) => {
        southCacheRepository.getItemLastValue.mock.mockImplementation(() => ({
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
        south['listFilesRecursively'] = listFiles;
        assert.strictEqual((await south.directQuery(configuration.items)).length, 4);

        listFiles.mock.mockImplementation(async () => {
          throw new Error('ETIMEDOUT');
        });
        // Nothing is returned, so the stored list does not change
        await assert.rejects(south.directQuery(configuration.items), /ETIMEDOUT/);
      });
    });

    describe('when a file cannot be removed or sent', () => {
      const MTIME = 1600000000000;
      let storedValue: unknown;
      let mtimeMs: number;

      // Same as a scan of the connector, which stores the returned value if the query does not fail
      const scan = async () => {
        storedValue = JSON.parse(JSON.stringify(await south.directQuery(configuration.items)));
        return storedValue;
      };
      const sentFiles = () => sendFile.mock.calls.map(call => call.arguments[1]);

      beforeEach(() => {
        storedValue = null;
        mtimeMs = MTIME;
        mock.method(
          fs,
          'stat',
          mock.fn(async () => ({ mtimeMs, size: fileSize }))
        );
        southCacheRepository.getItemLastValue.mock.mockImplementation(() => ({
          itemId: 'id1',
          groupId: null,
          queryTime: null,
          trackedInstant: null,
          value: storedValue
        }));
        southCacheRepository.saveItemLastValue.mock.mockImplementation((_connectorId, command) => {
          storedValue = JSON.parse(JSON.stringify(command.value));
        });
      });

      it('should not send again a file which could not be removed, and only retry to remove it', async () => {
        unlink.mock.mockImplementation(async filePath => {
          if (String(filePath).endsWith('file1.csv')) throw new Error('EPERM');
        });
        assert.deepStrictEqual(await scan(), [{ filename: 'file1.csv', modifiedTime: MTIME, unremovedSize: 1024 }]);
        south['listFilesRecursively'] = mock.fn(async () => ['file1.csv']);
        await scan();
        assert.deepStrictEqual(sentFiles(), ['file1.csv', 'file2.csv']);
        assert.strictEqual(unlink.mock.calls.length, 3);

        unlink.mock.mockImplementation(async () => undefined);
        assert.deepStrictEqual(await scan(), []);
        assert.strictEqual(unlink.mock.calls.length, 4);
        assert.strictEqual(sendFile.mock.calls.length, 2);
      });

      it('should send again a file which could not be removed once it has changed', async () => {
        south['listFilesRecursively'] = mock.fn(async () => ['file1.csv']);
        unlink.mock.mockImplementation(async () => {
          throw new Error('EPERM');
        });
        await scan();
        mtimeMs = MTIME + 1000;
        await scan();
        await scan();
        assert.strictEqual(sendFile.mock.calls.length, 2);
      });

      it('should not remove a file which has changed since the folder was listed', async () => {
        south['listFilesRecursively'] = mock.fn(async () => ['file1.csv']);
        // Changed while it is sent
        sendFile.mock.mockImplementationOnce(async () => {
          mtimeMs = MTIME + 1000;
        });
        assert.deepStrictEqual(await scan(), []);
        assert.strictEqual(unlink.mock.calls.length, 0);

        // Changed between the listing and the new attempt to remove it
        storedValue = [{ filename: 'file1.csv', modifiedTime: MTIME, unremovedSize: 1024 }];
        const dates = [MTIME, MTIME + 1000];
        mock.method(fs, 'stat', async (filePath: string) => ({
          mtimeMs: (path.basename(filePath) === 'file1.csv' && dates.shift()) || MTIME + 1000,
          size: fileSize
        }));
        await scan();
        assert.strictEqual(unlink.mock.calls.length, 0);

        await scan();
        assert.strictEqual(sendFile.mock.calls.length, 2);
        assert.strictEqual(unlink.mock.calls.length, 1);
      });

      it('should not remove a file no North could cache, and remember the ones sent before it', async () => {
        configuration.items[0].settings.preserveFiles = true;
        sendFile.mock.mockImplementation(async (_item, filename) => {
          if (filename === 'file2.csv') throw new Error('cache is full');
        });
        await assert.rejects(scan(), /cache is full/);
        assert.deepStrictEqual(storedValue, [{ filename: 'file1.csv', modifiedTime: MTIME }]);

        configuration.items[0].settings.preserveFiles = false;
        await assert.rejects(scan(), /cache is full/);
        assert.deepStrictEqual(
          unlink.mock.calls.map(call => path.basename(String(call.arguments[0]))),
          ['file1.csv']
        );
      });

      it('should leave a file which cannot be read, and send the others', async () => {
        configuration.items[0].settings.maxFiles = 1;
        sendFile.mock.mockImplementation(async (_item, filename) => {
          if (filename === 'file1.csv') throw new FileNotKeptError(filename, 'EACCES');
        });

        assert.deepStrictEqual(await scan(), []);

        assert.deepStrictEqual(sentFiles(), ['file1.csv', 'file2.csv']);
        assert.deepStrictEqual(
          unlink.mock.calls.map(call => path.basename(String(call.arguments[0]))),
          ['file2.csv']
        );
        assert.strictEqual(logger.error.mock.calls.length, 1);
      });

      it('should keep the files already sent when the connector stops during a failure', async () => {
        configuration.items[0].settings.preserveFiles = true;
        const run = { items: configuration.items, cancelled: false, abandoned: false };
        sendFile.mock.mockImplementation(async (_item, filename) => {
          if (filename === 'file1.csv') return;
          run.abandoned = true;
          throw new Error('stopped');
        });

        const result = await south['runContext'].run(run, () => south.directQuery(configuration.items));

        assert.deepStrictEqual(result, [{ filename: 'file1.csv', modifiedTime: MTIME }]);
        assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 0);
      });
    });

    it('should safely log and ignore unlink errors', async () => {
      unlink.mock.mockImplementation(async () => {
        throw new Error('Cannot delete');
      });

      await south.directQuery(configuration.items);

      assert.ok(logger.error.mock.calls.some(c => typeof c.arguments[1] === 'string' && c.arguments[1].includes('Error while removing')));
    });

    it('should stop processing if maxFiles limit is reached', async () => {
      configuration.items[0].settings.maxFiles = 1;

      await south.directQuery(configuration.items);

      assert.strictEqual(sendFile.mock.calls.length, 1);
      assert.ok(
        logger.debug.mock.calls.some(c => typeof c.arguments[1] === 'string' && c.arguments[1].includes('Max files limit (1) reached'))
      );
    });

    it('should stop processing if maxSize limit is reached', async () => {
      configuration.items[0].settings.maxSize = 1;
      fileSize = 600 * 1024;

      await south.directQuery(configuration.items);

      assert.strictEqual(sendFile.mock.calls.length, 1);
      assert.ok(
        logger.debug.mock.calls.some(c => typeof c.arguments[1] === 'string' && c.arguments[1].includes('Max size limit (1 MB) reached'))
      );
    });

    it('should process a single file bigger than maxSize', async () => {
      configuration.items[0].settings.maxSize = 1;
      fileSize = 2 * 1024 * 1024;

      await south.directQuery(configuration.items);

      assert.strictEqual(sendFile.mock.calls.length, 1);
    });
  });

  describe('sendFile', () => {
    const mockQueryTime = DateTime.now().toUTC().toISO()!;
    let addContent: Mock<SouthFolderScannerClass['addContent']>;

    beforeEach(() => {
      addContent = mock.method(south, 'addContent', async () => undefined);
    });

    it('should send the raw file', async () => {
      await south.sendFile(configuration.items[0], 'file1.csv', mockQueryTime);

      assert.strictEqual(addContent.mock.calls.length, 1);
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[0], {
        type: 'file',
        filePath: path.resolve('inputFolder', 'file1.csv'),
        filename: 'file1.csv'
      });
      assert.strictEqual(addContent.mock.calls[0].arguments[1], mockQueryTime);
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], [configuration.items[0]]);
    });

    it('should keep the relative path of a file found in a sub-folder as its name', async () => {
      await south.sendFile(configuration.items[0], path.join('sub', 'file1.csv'), mockQueryTime);

      assert.deepStrictEqual(addContent.mock.calls[0].arguments[0], {
        type: 'file',
        filePath: path.resolve('inputFolder', 'sub', 'file1.csv'),
        filename: path.join('sub', 'file1.csv')
      });
    });
  });

  describe('connect and disconnect', () => {
    describe('non-Windows SMB session handling', () => {
      // These tests assert the "not on Windows" branch specifically, so force the platform
      // instead of relying on the ambient OS running the test (which is win32 on Windows CI).
      simulatePlatform('linux');

      it('should log trace and skip SMB session authentication on non-Windows platforms', async () => {
        createSouth({ username: 'user', inputFolder: SHARE_FOLDER });
        await south['mountNetworkShare'](SHARE_FOLDER);
        assert.ok(logger.trace.mock.calls.some(c => (c.arguments[0] as string).includes('Skipping SMB session authentication')));
      });

      it('should log trace and skip SMB session removal on non-Windows platforms', async () => {
        createSouth({ username: 'user', inputFolder: SHARE_FOLDER });
        await south['unmountNetworkShare'](SHARE_FOLDER);
        assert.ok(logger.trace.mock.calls.some(c => (c.arguments[0] as string).includes('Skipping SMB session removal')));
      });

      it('should return without logging when username is empty on non-Windows platforms (mount)', async () => {
        createSouth({ username: null, inputFolder: SHARE_FOLDER });
        await south['mountNetworkShare'](SHARE_FOLDER);
        assert.strictEqual(logger.trace.mock.calls.length, 0);
      });

      it('should return without logging when username is empty on non-Windows platforms (unmount)', async () => {
        createSouth({ username: null, inputFolder: SHARE_FOLDER });
        await south['unmountNetworkShare'](SHARE_FOLDER);
        assert.strictEqual(logger.trace.mock.calls.length, 0);
      });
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
        simulatePlatform('win32');

        // A spy replacing a private method of the connector
        const spyOn = (method: 'mountNetworkShare' | 'unmountNetworkShare' | 'deleteNetworkSession') => {
          const spy = mock.fn(async (_folderPath: string) => undefined);
          Object.assign(south, { [method]: spy });
          return spy;
        };

        it('should log error and rethrow when authenticating the SMB session fails on Windows', async () => {
          createSouth({ username: 'user', password: '', inputFolder: SHARE_FOLDER });
          // `net` does not exist on the test runner platform, so execFile rejects and the
          // catch branch (log + rethrow) is exercised.
          await assert.rejects(south['mountNetworkShare'](SHARE_FOLDER));
          assert.ok(
            logger.error.mock.calls.some(
              c => typeof c.arguments[0] === 'string' && c.arguments[0].includes('Failed to authenticate SMB session')
            )
          );
        });

        it('should skip SMB mount on Windows when inputFolder is not a UNC path', async () => {
          createSouth({ username: 'user', password: 'pass', inputFolder: LOCAL_FOLDER });
          const deleteSpy = spyOn('deleteNetworkSession');

          await south.connect();

          assert.strictEqual(deleteSpy.mock.calls.length, 0);
          assert.strictEqual(logger.error.mock.calls.length, 0);
        });

        it('should use the domain-qualified username when a domain is configured', async () => {
          createSouth({ username: 'user', domain: 'MYDOMAIN', password: '', inputFolder: SHARE_FOLDER });
          // net use does not exist on the test runner platform, so execFile rejects and the
          // catch branch (log + rethrow) is exercised — this still exercises the domain-qualified
          // username ternary branch before the failure.
          await assert.rejects(south['mountNetworkShare'](SHARE_FOLDER));
          assert.ok(
            logger.error.mock.calls.some(
              c => typeof c.arguments[0] === 'string' && c.arguments[0].includes('Failed to authenticate SMB session')
            )
          );
        });

        it('should skip SMB mount on Windows when username is empty', async () => {
          createSouth({ username: null, inputFolder: SHARE_FOLDER });
          const deleteSpy = spyOn('deleteNetworkSession');

          await south.connect();

          assert.strictEqual(deleteSpy.mock.calls.length, 0);
          assert.strictEqual(logger.error.mock.calls.length, 0);
        });

        it('should skip SMB unmount on Windows when username is empty', async () => {
          createSouth({ username: null, inputFolder: SHARE_FOLDER });
          const deleteSpy = spyOn('deleteNetworkSession');

          await south['unmountNetworkShare'](SHARE_FOLDER);

          assert.strictEqual(deleteSpy.mock.calls.length, 0);
        });

        it('should skip SMB unmount on Windows when inputFolder is not a UNC path', async () => {
          createSouth({ username: 'user', inputFolder: LOCAL_FOLDER });
          const deleteSpy = spyOn('deleteNetworkSession');

          await south['unmountNetworkShare'](LOCAL_FOLDER);

          assert.strictEqual(deleteSpy.mock.calls.length, 0);
        });

        // Windows refuses to add a session for a server that already has one under a different
        // identity (system error 1219). Clearing any existing session first, unconditionally,
        // before adding the new one makes mounting self-healing regardless of what left a
        // previous session dangling (unclean shutdown, a prior failed attempt, a leftover test).
        it('should clear any existing session before authenticating a new one', async () => {
          createSouth({ username: 'user', inputFolder: SHARE_FOLDER });
          const deleteSpy = spyOn('deleteNetworkSession');

          // `net` is missing on the test runner, so the add still rejects with ENOENT — that's
          // enough to confirm deleteNetworkSession always runs first, before the add is attempted.
          await assert.rejects(async () => south['mountNetworkShare'](SHARE_FOLDER));
          assert.strictEqual(deleteSpy.mock.calls.length, 1);
          assert.deepStrictEqual(deleteSpy.mock.calls[0].arguments, ['\\\\server\\share']);
        });

        // testConnection() must NOT tear the SMB session down afterwards: it's a single shared
        // OS-level resource per share, not something testConnection() owns exclusively. If the
        // connector is already connected and actively running, unmounting here would rip the
        // session out from under it — breaking every read until the next connect/reconnect —
        // which is exactly what happened when this was tried (see commit history).
        it('should not tear down the SMB session after a successful testConnection', async () => {
          createSouth({ username: 'user', inputFolder: SHARE_FOLDER });
          spyOn('mountNetworkShare');
          const unmountSpy = spyOn('unmountNetworkShare');
          mock.method(fs, 'access', async () => undefined);
          mock.method(
            fs,
            'stat',
            mock.fn(async () => ({ isDirectory: () => true }))
          );
          mock.method(fs, 'readdir', async () => []);

          await south.testConnection();

          assert.strictEqual(unmountSpy.mock.calls.length, 0);
        });

        it('should not tear down the SMB session after a failed testConnection', async () => {
          createSouth({ username: 'user', inputFolder: SHARE_FOLDER });
          spyOn('mountNetworkShare');
          const unmountSpy = spyOn('unmountNetworkShare');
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
          createSouth({ username: 'user', inputFolder: SHARE_FOLDER });
          const mountSpy = spyOn('mountNetworkShare');
          const unmountSpy = spyOn('unmountNetworkShare');
          mock.method(fs, 'access', async () => undefined);
          mock.method(
            fs,
            'stat',
            mock.fn(async () => ({ isDirectory: () => true, mtimeMs: 1600000000000, size: 512 }))
          );
          mock.method(fs, 'readdir', async () => ['file1.csv']);

          await south.testItem(configuration.items[0], { history: undefined });

          assert.strictEqual(mountSpy.mock.calls.length, 1);
          assert.strictEqual(unmountSpy.mock.calls.length, 0);
        });

        // Re-authenticating before every scan (rather than relying solely on the mount from
        // connect()) self-heals a session that dropped or was replaced in the meantime, instead
        // of failing every scan until the connector fully reconnects.
        it('should re-authenticate the SMB session before every scan in directQuery', async () => {
          createSouth({ username: 'user', inputFolder: SHARE_FOLDER });
          const mountSpy = spyOn('mountNetworkShare');
          south['listFilesRecursively'] = mock.fn(async () => []);

          await south.directQuery(configuration.items);

          assert.strictEqual(mountSpy.mock.calls.length, 1);
        });

        it('should silently ignore SMB session removal failures on Windows', async () => {
          createSouth({ username: 'user', inputFolder: SHARE_FOLDER });
          // `net` does not exist on the test runner platform, so execFile rejects, but the
          // catch block swallows the error (session may already be removed).
          await assert.doesNotReject(south['unmountNetworkShare'](SHARE_FOLDER));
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
      const readdirMock = mock.method(
        fs,
        'readdir',
        mock.fn(async (dir: unknown) => {
          // The top-level listing and the subfolder's own file-count listing share this mock — only the
          // top-level call is for the root, everything else is the nested per-folder readdir.
          if (String(dir) === path.resolve('inputFolder')) {
            return [folderDirent('subfolder'), fileDirent('file1.csv'), { name: 'socket', isDirectory: () => false, isFile: () => false }];
          }
          return [fileDirent('nested1.csv'), fileDirent('nested2.csv'), folderDirent('nested-subdir')];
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
      const readdirMock = mock.method(
        fs,
        'readdir',
        mock.fn(async () => [fileDirent('nested.csv')])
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
        mock.fn(async () => [fileDirent('odd.csv')])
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
        mock.fn(async () => [fileDirent('locked.csv')])
      );
      mock.method(fs, 'stat', async () => {
        throw new Error('EACCES: permission denied');
      });

      const entries = await south.explore(null);

      assert.deepStrictEqual(entries, [
        { id: 'locked.csv', name: 'locked.csv', metadata: { type: 'file' }, metadataKinds: {}, hasChildren: false }
      ]);
    });

    it('should still list a folder without a file count when it cannot be listed (readable enough to stat, not to browse)', async () => {
      mock.method(
        fs,
        'readdir',
        mock.fn(
          seq(
            async () => [folderDirent('restricted')],
            async () => {
              throw new Error('EACCES: permission denied');
            }
          )
        )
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
