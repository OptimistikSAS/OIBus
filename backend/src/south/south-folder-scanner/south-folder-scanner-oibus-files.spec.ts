import { describe, it, before, beforeEach, after, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import testData from '../../tests/utils/test-data';
import { mockModule, reloadModule, buildSouthEntity } from '../../tests/utils/test-utils';
import SouthCacheRepositoryMock from '../../tests/__mocks__/repository/cache/south-cache-repository.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type SouthFolderScannerClass from './south-folder-scanner';
import type { SouthFolderScannerItemSettings, SouthFolderScannerSettings } from '../../../shared/model/south-settings.model';
import type { OIBusContent, OIBusTimeValue } from '../../../shared/model/engine.model';

const nodeRequire = createRequire(import.meta.url);
const REFUSED_FOLDER = /is used by OIBus itself and cannot be scanned/;
const PRIVATE_FILES = [
  'oibus.db',
  'oibus.db-wal',
  'crypto.db',
  'oibus.init.json',
  'logs/logs.db',
  'logs/metrics.db',
  'certs/private.pem',
  'cache/cache.db',
  'cache/north-1/content/file.csv'
];
const LOG_FILES = ['logs/journal.log', 'logs/journal.12.log'];
const USER_FILES = ['user.csv', 'logs/user.log', 'input/user.csv', 'input/oibus.db', 'input/cache/user.csv'];

// These specs run against real files, in a throwaway data folder used as working directory
describe('SouthFolderScanner with OIBus own files', () => {
  const initialFolder = process.cwd();
  const logger = new PinoLogger();
  let SouthFolderScanner: typeof SouthFolderScannerClass;
  let testFolder: string;
  let dataFolder: string;
  let sentFiles: Array<string>;

  const createFile = (file: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'content');
    fs.utimesSync(file, 1_600_000_000, 1_600_000_000);
  };

  const buildSouth = (inputFolder: string, itemSettings: Partial<SouthFolderScannerItemSettings> = {}) =>
    new SouthFolderScanner(
      buildSouthEntity<SouthFolderScannerSettings, SouthFolderScannerItemSettings>('folder-scanner', { inputFolder, compression: false }, [
        {
          regex: '.*',
          preserveFiles: false,
          ignoreModifiedDate: false,
          minAge: 1000,
          maxFiles: 0,
          maxSize: 0,
          recursive: true,
          ...itemSettings
        }
      ]),
      mock.fn(async (_southId: string, data: OIBusContent) => {
        sentFiles.push(path.relative(dataFolder, (data as { filePath: string }).filePath).replaceAll(path.sep, '/'));
      }),
      new SouthCacheRepositoryMock() as unknown as SouthCacheRepository,
      'cache/south-1'
    );

  const scan = (south: SouthFolderScannerClass) => south.directQuery(south['connector'].items);

  const assertExist = (files: Array<string>, expected = true) => {
    for (const file of files) {
      assert.strictEqual(fs.existsSync(path.join(dataFolder, file)), expected, file);
    }
  };

  before(() => {
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => logger) },
      default: class {}
    });
    SouthFolderScanner = reloadModule<{ default: typeof SouthFolderScannerClass }>(nodeRequire, './south-folder-scanner').default;
  });

  beforeEach(() => {
    // The temporary folder is a symbolic link on macOS
    testFolder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oibus-south-folder-scanner-')));
    dataFolder = path.join(testFolder, 'data');
    for (const file of [...PRIVATE_FILES, ...LOG_FILES, ...USER_FILES]) {
      createFile(path.join(dataFolder, file));
    }
    process.chdir(dataFolder);
    sentFiles = [];
    logger.warn.mock.resetCalls();
  });

  afterEach(() => {
    process.chdir(initialFolder);
    fs.rmSync(testFolder, { recursive: true, force: true });
  });

  after(() => {
    mock.restoreAll();
  });

  it('should send and delete only the files of the user when scanning the data folder', async () => {
    await scan(buildSouth('./'));

    assert.deepStrictEqual([...sentFiles].sort(), [...USER_FILES].sort());
    assertExist([...PRIVATE_FILES, ...LOG_FILES]);
    assertExist(USER_FILES, false);
    assert.strictEqual(logger.warn.mock.calls.length, 1);
    assert.match(logger.warn.mock.calls[0].arguments[1] as string, /neither sent nor deleted: .*crypto\.db/);
  });

  it('should send the log files only when they are preserved', async () => {
    await scan(buildSouth('./logs'));
    assert.deepStrictEqual(sentFiles, ['logs/user.log']);
    assertExist(LOG_FILES);

    sentFiles = [];
    await scan(buildSouth('./logs', { preserveFiles: true }));
    assert.deepStrictEqual([...sentFiles].sort(), [...LOG_FILES].sort());
    assertExist([...LOG_FILES, 'logs/logs.db']);
  });

  it('should protect the data folder when it is reached from its parent folder or a link', async () => {
    fs.symlinkSync(dataFolder, path.join(testFolder, 'alias'), 'junction');
    for (const inputFolder of [testFolder, path.join(testFolder, 'alias')]) {
      await scan(buildSouth(inputFolder, { preserveFiles: true }));
    }
    assert.strictEqual(sentFiles.length, 2 * (USER_FILES.length + LOG_FILES.length));
    assert.ok(!sentFiles.some(file => PRIVATE_FILES.some(privateFile => file.endsWith(`data/${privateFile}`) || file === privateFile)));
  });

  it('should refuse the private folders and what they contain', async () => {
    fs.symlinkSync(path.join(dataFolder, 'cache'), path.join(testFolder, 'link'), 'junction');
    for (const inputFolder of ['cache', './certs/', 'input/../cache/north-1/content', path.join(testFolder, 'link'), 'cache/missing']) {
      const south = buildSouth(inputFolder);
      await assert.rejects(south.testConnection(), REFUSED_FOLDER, inputFolder);
      await assert.rejects(south.testItem(south['connector'].items[0], testData.south.itemTestingSettings), REFUSED_FOLDER, inputFolder);
      await assert.rejects(scan(south), REFUSED_FOLDER, inputFolder);
    }
    assert.deepStrictEqual(sentFiles, []);
    assertExist(PRIVATE_FILES);
  });

  it('should accept the default folder, with files named as the ones of OIBus', async () => {
    const south = buildSouth('./input/');
    assert.ok((await south.testConnection()).items.length > 0);
    await scan(south);
    assert.deepStrictEqual([...sentFiles].sort(), ['input/cache/user.csv', 'input/oibus.db', 'input/user.csv']);
  });

  it('should not list the files of OIBus when testing an item', async () => {
    const list = async (inputFolder: string, regex: string, preserveFiles = false) => {
      const south = buildSouth(inputFolder, { regex, preserveFiles });
      const { result } = await south.testItem(south['connector'].items[0], testData.south.itemTestingSettings);
      return (result as { content: Array<OIBusTimeValue> }).content.map(value => value.data.value);
    };
    assert.deepStrictEqual(await list('./', '\\.(db|csv|json)$'), ['user.csv']);
    assert.deepStrictEqual(await list('./logs', '\\.log$'), ['user.log']);
    assert.strictEqual((await list('./logs', '\\.log$', true)).length, 3);
  });

  it('should not let a file of OIBus use the limits of the scan', async () => {
    fs.truncateSync('crypto.db', 3 * 1024 * 1024);
    fs.utimesSync('crypto.db', 1_600_000_000, 1_600_000_000);
    await scan(buildSouth('./', { recursive: false, maxFiles: 1, maxSize: 1 }));
    assert.deepStrictEqual(sentFiles, ['user.csv']);
  });
});
