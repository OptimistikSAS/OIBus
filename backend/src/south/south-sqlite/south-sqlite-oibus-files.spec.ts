import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import db from 'better-sqlite3';

import type { SouthSQLiteItemSettings, SouthSQLiteSettings } from '../../../shared/model/connector/south-settings.model';

import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import { removeIgnoredWindowsCharacters } from '../../service/oibus-files';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { buildSouthEntity, createMock, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type SouthSQLiteClass from './south-sqlite';

const nodeRequire = require;
const isCaseInsensitive = process.platform === 'win32' || process.platform === 'darwin';
const REFUSED = /is used by OIBus itself and cannot be opened by a SQLite connector/;

// These specs run against real SQLite files, in a throwaway data folder used as working directory
describe('SouthSQLite with OIBus own files', () => {
  const initialFolder = process.cwd();
  let SouthSQLite: typeof SouthSQLiteClass;
  let testFolder: string;
  let dataFolder: string;

  const createDatabase = (file: string) => {
    const database = db(file);
    database.exec(`CREATE TABLE content (value TEXT); INSERT INTO content VALUES ('value of ${path.basename(file)}');`);
    database.close();
  };

  const buildSouth = (databasePath: string, query = 'SELECT value FROM content') =>
    new SouthSQLite(
      buildSouthEntity<SouthSQLiteSettings, SouthSQLiteItemSettings>('sqlite', { databasePath }, [
        { query, trackingInstant: { trackInstant: false } }
      ]),
      mock.fn(async () => undefined),
      createMock<SouthCacheRepository>(),
      'cacheFolder'
    );

  const query = (south: SouthSQLiteClass) =>
    south.queryData(south['connector'].items[0], testData.constants.dates.DATE_1, testData.constants.dates.DATE_2);

  const assertRefused = async (databasePath: string) => {
    const south = buildSouth(databasePath);
    await assert.rejects(south.testConnection(), REFUSED, `connection test of ${databasePath}`);
    await assert.rejects(
      south.testItem(south['connector'].items[0], testData.south.itemTestingSettings),
      REFUSED,
      `item test of ${databasePath}`
    );
    assert.throws(() => query(south), REFUSED, `query of ${databasePath}`);
    await assert.rejects(south.explore(null), REFUSED, `exploration of ${databasePath}`);
    await assert.rejects(south.discover({ query: 'SELECT value FROM content' }), REFUSED, `discovery of ${databasePath}`);
  };

  before(() => {
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => new PinoLogger()) },
      default: class {}
    });
    SouthSQLite = reloadModule<{ default: typeof SouthSQLiteClass }>(nodeRequire, './south-sqlite').default;
  });

  beforeEach(() => {
    testFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'oibus-south-sqlite-'));
    dataFolder = path.join(testFolder, 'data');
    for (const folder of ['cache/south-1/tmp', 'logs', 'certs', 'helpers', 'user']) {
      fs.mkdirSync(path.join(dataFolder, folder), { recursive: true });
    }
    for (const file of ['oibus.db', 'crypto.db', 'logs/logs.db', 'logs/metrics.db', 'cache/cache.db', 'cache/south-1/other.db']) {
      createDatabase(path.join(dataFolder, file));
    }
    for (const file of ['test.db', 'user/oibus.db', 'my-cache.db']) {
      createDatabase(path.join(dataFolder, file));
    }
    process.chdir(dataFolder);
  });

  afterEach(() => {
    process.chdir(initialFolder);
    fs.rmSync(testFolder, { recursive: true, force: true });
  });

  after(() => {
    mock.restoreAll();
  });

  for (const databasePath of [
    './oibus.db',
    'crypto.db',
    'cache/cache.db',
    'cache/south-1/other.db',
    'user/../crypto.db',
    '../data/crypto.db'
  ]) {
    it(`should refuse ${databasePath}`, async () => {
      await assertRefused(databasePath);
    });
  }

  it('should refuse an absolute path', async () => {
    await assertRefused(path.join(dataFolder, 'crypto.db'));
  });

  it('should refuse the files SQLite keeps next to a database', async () => {
    for (const suffix of ['-wal', '-shm', '-journal']) {
      // Whether the file already exists or not
      assert.throws(() => query(buildSouth(`crypto.db${suffix}`)), REFUSED);
      assert.strictEqual(fs.existsSync(`crypto.db${suffix}`), false);
      fs.writeFileSync(`crypto.db${suffix}`, '');
      await assertRefused(`crypto.db${suffix}`);
    }
  });

  it('should refuse a path that is trimmed or cut before it is opened', async () => {
    await assertRefused('crypto.db ');
    await assertRefused('crypto.db\t\n');
    assert.throws(() => query(buildSouth('crypto.db\0.txt')), /contains a null character/);
    await assert.rejects(buildSouth('crypto.db\0.txt').testConnection(), /contains a null character/);
  });

  it('should refuse a link to an OIBus file or folder', async () => {
    fs.linkSync('crypto.db', 'user/hard-link.db');
    await assertRefused('user/hard-link.db');

    // Creating symbolic links requires specific rights on Windows, except for junctions
    fs.symlinkSync(path.join(dataFolder, 'cache'), 'user/folder-link', 'junction');
    await assertRefused('user/folder-link/cache.db');
    if (process.platform !== 'win32') {
      fs.symlinkSync(path.join(dataFolder, 'crypto.db'), 'user/link.db');
      await assertRefused('user/link.db');
    }
  });

  it('should refuse a link to an OIBus file that does not exist', { skip: process.platform === 'win32' }, async () => {
    fs.symlinkSync(path.join(dataFolder, 'cache', 'new.db'), 'user/absolute.db');
    fs.symlinkSync('../cache/new.db', 'user/relative.db');
    fs.symlinkSync('relative.db', 'user/chained.db');
    fs.symlinkSync('../crypto.db-wal', 'user/wal.db');
    for (const databasePath of ['user/absolute.db', 'user/relative.db', 'user/chained.db', 'user/wal.db']) {
      await assertRefused(databasePath);
    }
    assert.strictEqual(fs.existsSync('cache/new.db'), false);

    // A loop or a link to another missing file is not an OIBus file
    fs.symlinkSync('loop.db', 'user/loop.db');
    assert.throws(() => query(buildSouth('user/loop.db')), /unable to open database file/);
    fs.symlinkSync('missing.db', 'user/other.db');
    assert.throws(() => query(buildSouth('user/other.db')), /no such table/);
  });

  it('should refuse the paths Windows considers identical', { skip: process.platform !== 'win32' }, async () => {
    for (const databasePath of ['crypto.db.', 'crypto.db. .', 'crypto.db::$DATA', 'cache.\\cache.db']) {
      await assertRefused(databasePath);
    }
  });

  it('should refuse an OIBus folder that is itself a link', async () => {
    fs.renameSync('cache', path.join(testFolder, 'moved-cache'));
    fs.symlinkSync(path.join(testFolder, 'moved-cache'), 'cache', 'junction');
    await assertRefused('cache/south-1/other.db');
    await assertRefused(path.join(testFolder, 'moved-cache', 'south-1', 'other.db'));
  });

  it('should refuse another letter case', { skip: !isCaseInsensitive }, async () => {
    await assertRefused('CRYPTO.DB');
    await assertRefused('Cache/South-1/OTHER.db');
    assert.throws(() => query(buildSouth('Crypto.db-WAL')), REFUSED);
    assert.throws(() => query(buildSouth('CACHE/new.db')), REFUSED);
  });

  it('should refuse to create a database in an OIBus folder', () => {
    for (const databasePath of ['cache/new.db', 'cache/south-1/new.db', 'certs/new.db', 'helpers/new.db']) {
      assert.throws(() => query(buildSouth(databasePath)), REFUSED);
      assert.strictEqual(fs.existsSync(databasePath), false);
    }
  });

  it('should still read the other databases, in the data folder or not', async () => {
    createDatabase(path.join(testFolder, 'crypto.db'));
    for (const databasePath of ['./test.db', 'user/oibus.db', 'my-cache.db', '../crypto.db', path.join(dataFolder, 'test.db')]) {
      const south = buildSouth(databasePath);
      assert.deepStrictEqual(query(south), [{ value: `value of ${path.basename(databasePath)}` }]);
      const result = await south.testConnection();
      assert.deepStrictEqual(
        result.items.find(item => item.key === 'Tables'),
        { key: 'Tables', value: '1' }
      );
      assert.ok((await south.testItem(south['connector'].items[0], testData.south.itemTestingSettings)).result);
    }
  });

  it('should read the logs and metrics databases', async () => {
    for (const databasePath of ['logs/logs.db', path.join(dataFolder, 'logs', 'metrics.db')]) {
      const south = buildSouth(databasePath);
      assert.deepStrictEqual(query(south), [{ value: `value of ${path.basename(databasePath)}` }]);
      assert.ok((await south.testConnection()).items.length > 0);
      assert.ok((await south.testItem(south['connector'].items[0], testData.south.itemTestingSettings)).result);
    }
    assert.throws(() => query(buildSouth('logs/../crypto.db')), REFUSED);
  });

  it('should not change the logs and metrics databases', async () => {
    for (const databasePath of ['logs/logs.db', 'logs/metrics.db']) {
      const database = db(databasePath);
      // OIBus keeps its own connection open, in WAL mode
      database.pragma('journal_mode = WAL');
      assert.throws(() => query(buildSouth(databasePath, 'DELETE FROM content RETURNING value')), /readonly database/);
      await assert.rejects(buildSouth(databasePath).discover({ query: 'DELETE FROM content RETURNING value' }), /readonly database/);
      assert.strictEqual(query(buildSouth(databasePath)).length, 1);
      assert.deepStrictEqual(
        (await buildSouth(databasePath).explore(null)).map(entry => entry.name),
        ['content']
      );
      database.close();
      assert.strictEqual(query(buildSouth(databasePath)).length, 1);
    }

    fs.linkSync('logs/logs.db', 'user/logs-link.db');
    assert.throws(() => query(buildSouth('user/logs-link.db', 'DELETE FROM content RETURNING value')), /readonly database/);

    // The other databases of the folder are not used by OIBus
    createDatabase('logs/user.db');
    assert.strictEqual(query(buildSouth('logs/user.db', 'DELETE FROM content RETURNING value')).length, 1);
  });

  it('should not write in the files SQLite keeps next to the logs database', () => {
    for (const suffix of ['-wal', '-shm', '-journal']) {
      fs.writeFileSync(`logs/logs.db${suffix}`, '');
      try {
        query(buildSouth(`logs/logs.db${suffix}`, 'PRAGMA journal_mode = WAL'));
      } catch {
        // Whether it fails or not, the file must not change
      }
      assert.strictEqual(fs.statSync(`logs/logs.db${suffix}`).size, 0);
      fs.rmSync(`logs/logs.db${suffix}`);
    }
  });

  it('should refuse the copy of the data folder made by the launcher during an update', async () => {
    const execPath = process.execPath;
    fs.mkdirSync(path.join(testFolder, 'backup', 'data-folder'), { recursive: true });
    createDatabase(path.join(testFolder, 'backup', 'data-folder', 'crypto.db'));
    createDatabase(path.join(testFolder, 'backup', 'user.db'));
    process.execPath = path.join(testFolder, 'binaries', 'oibus');
    try {
      await assertRefused(path.join(testFolder, 'backup', 'data-folder', 'crypto.db'));
      assert.strictEqual(query(buildSouth(path.join(testFolder, 'backup', 'user.db'))).length, 1);
    } finally {
      process.execPath = execPath;
    }
  });

  it('should still read a database in WAL mode and run a query that writes', () => {
    const database = db('test.db');
    database.pragma('journal_mode = WAL');
    database.exec(`INSERT INTO content VALUES ('second')`);
    assert.strictEqual(query(buildSouth('test.db')).length, 2);
    database.close();
    assert.deepStrictEqual(query(buildSouth('test.db', `UPDATE content SET value = 'new' WHERE value = 'second' RETURNING value`)), [
      { value: 'new' }
    ]);
  });

  it('should not reach another database from the query', () => {
    const target = path.join(dataFolder, 'crypto.db');
    assert.throws(() => query(buildSouth('test.db', `ATTACH '${target}' AS other`)), /does not return data/);
    assert.throws(
      () => query(buildSouth('test.db', `ATTACH '${target}' AS other; SELECT * FROM other.content`)),
      /more than one statement/
    );
    assert.throws(() => query(buildSouth('test.db', `VACUUM INTO '${path.join(dataFolder, 'copy.db')}'`)), /does not return data/);
    assert.strictEqual(fs.existsSync('copy.db'), false);
  });

  it('should refuse a database whose folder does not exist only when it is an OIBus one', () => {
    fs.rmSync('certs', { recursive: true });
    assert.throws(() => query(buildSouth('certs/new.db')), REFUSED);
    // Same folder with another path, as with the short names of Windows
    fs.symlinkSync(dataFolder, path.join(testFolder, 'alias'), 'junction');
    assert.throws(() => query(buildSouth(path.join(testFolder, 'alias', 'certs', 'new.db'))), REFUSED);
    assert.throws(() => query(buildSouth(path.join(testFolder, 'alias', 'certs', 'missing', 'new.db'))), REFUSED);
    assert.throws(() => query(buildSouth('missing/new.db')), /directory does not exist/);
  });

  it('should remove what Windows ignores in a path', () => {
    for (const [entryPath, expected] of [
      ['C:\\data\\crypto.db', 'C:\\data\\crypto.db'],
      ['C:\\data\\crypto.db. .', 'C:\\data\\crypto.db'],
      ['C:\\data\\cache.\\south 1\\my.data.db', 'C:\\data\\cache\\south 1\\my.data.db'],
      ['C:\\data\\crypto.db::$DATA', 'C:\\data\\crypto.db'],
      ['\\\\?\\C:\\data\\crypto.db.', '\\\\?\\C:\\data\\crypto.db'],
      ['\\\\server\\share\\test.db', '\\\\server\\share\\test.db']
    ]) {
      assert.strictEqual(removeIgnoredWindowsCharacters(entryPath), expected);
    }
  });
});
