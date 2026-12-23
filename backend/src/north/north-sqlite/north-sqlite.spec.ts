import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import db from 'better-sqlite3';

import type { NorthSQLiteSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata } from '../../../shared/model/domain/engine.model';

import { createCacheServiceMock } from '../../tests/__mocks__/service/cache/cache-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { buildNorthEntity, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { OIBusSQLWrite } from '../../transformers/connector-types.model';
import type NorthSQLiteClass from './north-sqlite';

const nodeRequire = require;

const metadata: CacheMetadata = {
  contentFile: 'rows.json',
  contentSize: 100,
  numberOfElement: 2,
  createdAt: '2020-02-02T02:02:02.222Z',
  contentType: 'sql'
};
const write: OIBusSQLWrite = {
  table: 'measures',
  mode: 'insert',
  columns: ['id', 'value'],
  keyColumns: ['id'],
  rows: [
    [1, 'a'],
    [2, null]
  ]
};
const contentOf = (writes: unknown) => Readable.from(JSON.stringify(writes));

// With a real database: the data folder, which is the working directory of OIBus, is a temporary one
describe('NorthSQLite', () => {
  const initialFolder = process.cwd();
  let NorthSQLite: typeof NorthSQLiteClass;
  let logger: PinoLogger;
  let dataFolder: string;
  let database: db.Database;

  const build = (settings: Partial<NorthSQLiteSettings> = {}) => {
    const north = new NorthSQLite(
      buildNorthEntity<NorthSQLiteSettings>('sqlite', { databasePath: 'plant.db', lockTimeout: 0, ...settings }),
      createCacheServiceMock()
    );
    north['logger'] = logger;
    return north;
  };
  const readRows = () => database.prepare('SELECT * FROM measures ORDER BY id').all();

  before(() => {
    // No transformation here: don't pay for loading every transformer
    mockModule(nodeRequire, '../../service/transformer.service', {});
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });
    NorthSQLite = reloadModule<{ default: typeof NorthSQLiteClass }>(nodeRequire, './north-sqlite').default;
  });

  beforeEach(() => {
    logger = new PinoLogger();
    dataFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'north-sqlite-'));
    process.chdir(dataFolder);
    database = db('plant.db', { timeout: 0 });
    database.exec('CREATE TABLE measures (id INTEGER PRIMARY KEY, value)');
  });

  afterEach(() => {
    database.close();
    process.chdir(initialFolder);
    fs.rmSync(dataFolder, { recursive: true, force: true });
  });

  after(() => {
    process.chdir(initialFolder);
  });

  it('should accept SQL writes only', () => {
    assert.deepStrictEqual(build().supportedTypes(), ['sql']);
  });

  it('should write the rows of a content, the integers and the booleans as integers', async () => {
    const upsert = {
      ...write,
      mode: 'upsert',
      rows: [
        [2, true],
        [3, 1.5],
        [4, 7],
        [null, 'b']
      ]
    };
    await build().handleContent(contentOf([write, upsert]), metadata);
    assert.deepStrictEqual(database.prepare('SELECT id, value, typeof(value) AS type FROM measures ORDER BY id').all(), [
      { id: 1, value: 'a', type: 'text' },
      { id: 2, value: 1, type: 'integer' },
      { id: 3, value: 1.5, type: 'real' },
      { id: 4, value: 7, type: 'integer' }
    ]);
    assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, ['1 row(s) to update have an empty key column: they are not written']);
  });

  it('should write all the rows of a content or none, and give up at some point on the ones the database refuses', async () => {
    const refused = { ...write, table: 'missing' };
    await assert.rejects(build().handleContent(contentOf([write, refused]), metadata), {
      message: 'no such table: missing',
      forceRetry: false
    });
    assert.deepStrictEqual(readRows(), []);
    // The key of the rows to update is not the one of the table
    const otherKey = { ...write, mode: 'upsert', keyColumns: ['value'] };
    await assert.rejects(build().handleContent(contentOf([otherKey]), metadata), /ON CONFLICT clause does not match/);
  });

  it('should have nothing to write without rows, and refuse an invalid content, without opening the database', async () => {
    const north = build({ databasePath: 'missing.db' });
    await north.handleContent(contentOf([]), metadata);
    await assert.rejects(north.handleContent(contentOf([{ ...write, table: '' }]), metadata), /the table is missing/);
  });

  it('should keep the content as long as the database is missing, without creating it', async () => {
    await assert.rejects(build({ databasePath: 'missing.db' }).handleContent(contentOf([write]), metadata), { forceRetry: true });
    assert.strictEqual(fs.existsSync('missing.db'), false);
  });

  it('should wait until the database is no longer locked, at most during the lock timeout', async () => {
    database.exec('BEGIN IMMEDIATE');
    await assert.rejects(build().handleContent(contentOf([write]), metadata), { message: 'database is locked', forceRetry: true });

    const writing = build({ lockTimeout: 10_000 }).handleContent(contentOf([write]), metadata);
    setTimeout(() => database.exec('COMMIT'), 80);
    await writing;
    assert.strictEqual(readRows().length, 2);
  });

  it('should wait for the applications reading the database before the end of the transaction', async () => {
    database.exec('INSERT INTO measures VALUES (9, 9); BEGIN; SELECT * FROM measures');
    database.prepare('SELECT * FROM measures').all();
    const writing = build({ lockTimeout: 10_000 }).handleContent(contentOf([write]), metadata);
    setTimeout(() => database.exec('COMMIT'), 80);
    await writing;
    assert.strictEqual(readRows().length, 3);
  });

  it('should not write in the files of OIBus, even the ones a South can read', async () => {
    fs.mkdirSync('logs');
    for (const file of ['oibus.db', 'logs/logs.db', 'logs/metrics.db']) {
      db(file).exec('CREATE TABLE measures (id INTEGER PRIMARY KEY, value)').close();
      const north = build({ databasePath: file });
      await assert.rejects(north.handleContent(contentOf([write]), metadata), /is used by OIBus itself/);
      await assert.rejects(north.testConnection(), /is used by OIBus itself/);
      const written = db(file, { readonly: true });
      assert.deepStrictEqual(written.prepare('SELECT * FROM measures').all(), []);
      written.close();
    }
  });

  it('should test the database', async () => {
    const { items } = await build().testConnection();
    assert.deepStrictEqual(
      items.map(({ key }) => key),
      ['SQLite Version', 'Tables', 'File Size']
    );
    await assert.rejects(build({ databasePath: 'missing.db' }).testConnection());
  });
});
