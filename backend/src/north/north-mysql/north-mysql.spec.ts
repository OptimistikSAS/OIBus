import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type mysql from 'mysql2/promise';

import type { NorthMySQLSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type CertificateService from '../../service/certificate.service';
import { createCacheServiceMock } from '../../tests/__mocks__/service/cache/cache-service.mock';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { buildNorthEntity, createMock, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { OIBusSQLWrite } from '../../transformers/connector-types.model';
import type NorthMySQLClass from './north-mysql';

const nodeRequire = require;

const metadata: CacheMetadata = {
  contentFile: 'rows.json',
  contentSize: 100,
  numberOfElement: 2,
  createdAt: '2020-02-02T02:02:02.222Z',
  contentType: 'sql'
};
const settings: NorthMySQLSettings = {
  connectionSettings: {
    host: 'localhost',
    port: 3306,
    connectionTimeout: 1000,
    database: 'db',
    sslMode: false,
    username: 'username',
    password: 'password',
    idleTimeout: 30000
  },
  requestTimeout: 5000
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

describe('NorthMySQL', () => {
  let NorthMySQL: typeof NorthMySQLClass;
  let north: NorthMySQLClass;
  let logger: PinoLogger;
  let connection: Mocked<mysql.PoolConnection>;
  let pool: Mocked<mysql.Pool>;
  let indexes: Array<object>;
  /** The statements run, prepared or not */
  let statements: Array<string>;
  // What the server answers to a prepared statement
  let answer: () => object;
  const mysqlExports: Record<string, unknown> = { __esModule: true };
  mysqlExports.default = mysqlExports;

  const index = (name: string, column: string | null, options: { nonUnique?: number; prefixLength?: number } = {}) => ({
    Key_name: name,
    Non_unique: options.nonUnique ?? 0,
    Column_name: column,
    Sub_part: options.prefixLength ?? null
  });
  const mysqlError = (message: string, errno: number, sqlState: string) => Object.assign(new Error(message), { errno, sqlState });

  before(() => {
    mockModule(nodeRequire, 'mysql2/promise', mysqlExports);
    mockModule(nodeRequire, '../../service/encryption.service', { __esModule: true, encryptionService: new EncryptionServiceMock() });
    // No transformation here: don't pay for loading every transformer
    mockModule(nodeRequire, '../../service/transformer.service', {});
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });
    reloadModule(nodeRequire, '../../service/utils-mysql');
    NorthMySQL = reloadModule<{ default: typeof NorthMySQLClass }>(nodeRequire, './north-mysql').default;
  });

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] });
    logger = new PinoLogger();
    statements = [];
    indexes = [index('PRIMARY', 'ID')];
    answer = () => [{ affectedRows: 1 }];
    connection = createMock<mysql.PoolConnection>();
    connection.query.mock.mockImplementation((async ({ sql }: mysql.QueryOptions) => {
      statements.push(sql);
      return [sql.startsWith('SHOW INDEX') ? indexes : {}];
    }) as never);
    connection.execute.mock.mockImplementation((async ({ sql }: mysql.QueryOptions) => {
      statements.push(sql);
      return answer();
    }) as never);
    pool = createMock<mysql.Pool>({ getConnection: async () => connection });
    mysqlExports.createPool = mock.fn(() => pool);
    north = new NorthMySQL(
      buildNorthEntity<NorthMySQLSettings>('mysql', settings),
      createCacheServiceMock(),
      createMock<CertificateService>({ getRevocationList: () => createMock({ findRevoked: () => null }) })
    );
  });

  afterEach(async () => {
    await north.disconnect();
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should accept SQL writes only', () => {
    assert.deepStrictEqual(north.supportedTypes(), ['sql']);
  });

  it('should write the rows of a content in one transaction', async () => {
    await north.connect();
    await north.handleContent(
      contentOf([
        write,
        {
          ...write,
          mode: 'upsert',
          rows: [
            [3, 1.5],
            [null, 'b']
          ]
        }
      ]),
      metadata
    );
    const insert = 'INSERT INTO `measures` (`id`, `value`) VALUES (?, ?), (?, ?)';
    const upsert =
      'INSERT INTO `measures` (`id`, `value`) VALUES (?, ?) ' +
      'ON DUPLICATE KEY UPDATE `id` = IF(`id` = VALUES(`id`), `id`, (SELECT 1 UNION SELECT 2)), `value` = VALUES(`value`)';
    assert.match(statements[0], /^SET SESSION sql_mode = .*STRICT_ALL_TABLES/);
    assert.deepStrictEqual(statements.slice(1), ['START TRANSACTION', 'SHOW INDEX FROM `measures`', insert, upsert, 'COMMIT']);
    assert.deepStrictEqual(
      connection.execute.mock.calls.map(({ arguments: args }) => args[0]),
      [
        { sql: insert, values: [1, 'a', 2, null], timeout: 5000 },
        { sql: upsert, values: [3, '1.5'], timeout: 5000 }
      ]
    );
    assert.deepStrictEqual(
      connection.unprepare.mock.calls.map(({ arguments: args }) => args[0]),
      [insert, upsert]
    );
    assert.strictEqual(connection.release.mock.callCount(), 1);
    assert.strictEqual(connection.destroy.mock.callCount(), 0);
    assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, ['1 row(s) to update have an empty key column: they are not written']);
  });

  it('should not connect without rows to write', async () => {
    await north.connect();
    await north.handleContent(contentOf([]), metadata);
    assert.deepStrictEqual(statements, []);
  });

  it('should refuse an invalid content without connecting', async () => {
    await north.connect();
    await assert.rejects(north.handleContent(contentOf([{ ...write, table: '' }]), metadata), /the table is missing/);
    assert.deepStrictEqual(statements, []);
  });

  it('should only update rows by the columns of a unique index, which MySQL does not check', async () => {
    const upsert = contentOf.bind(null, [
      { ...write, mode: 'upsert', columns: ['id', 'at', 'value'], keyColumns: ['at', 'id'], rows: [[1, 2, 3]] }
    ]);
    await north.connect();
    for (const refused of [
      [],
      [index('PRIMARY', 'id')],
      [index('PRIMARY', 'id'), index('PRIMARY', 'at'), index('PRIMARY', 'other')],
      [index('key', 'id', { nonUnique: 1 }), index('key', 'at', { nonUnique: 1 })],
      [index('key', 'id'), index('key', 'at', { prefixLength: 10 })],
      [index('key', 'id'), index('key', null)]
    ]) {
      indexes = refused;
      await assert.rejects(north.handleContent(upsert(), metadata), {
        message: `Rows can't be updated in table "measures": its key (at, id) must be its primary key or have a unique index`,
        forceRetry: false
      });
    }
    assert.strictEqual(connection.execute.mock.callCount(), 0);
    indexes = [index('PRIMARY', 'other'), index('key', 'id'), index('key', 'at')];
    await north.handleContent(upsert(), metadata);
    assert.strictEqual(connection.execute.mock.callCount(), 1);
  });

  it('should give up at some point on the rows the server refuses, but not when it can not write them for now', async () => {
    await north.connect();
    const failWith = (error: Error) => {
      answer = () => {
        throw error;
      };
    };
    failWith(mysqlError("Duplicate entry '1' for key 'PRIMARY'", 1062, '23000'));
    await assert.rejects(north.handleContent(contentOf([write]), metadata), {
      message: "Duplicate entry '1' for key 'PRIMARY'",
      forceRetry: false
    });
    assert.ok(!statements.includes('COMMIT'));
    assert.strictEqual(connection.destroy.mock.callCount(), 1);
    failWith(mysqlError('Subquery returns more than 1 row', 1242, '21000'));
    await assert.rejects(north.handleContent(contentOf([write]), metadata), {
      message: 'A row to update has the same value as another row in another unique index of the table',
      forceRetry: false
    });
    failWith(mysqlError('Lock wait timeout exceeded', 1205, 'HY000'));
    await assert.rejects(north.handleContent(contentOf([write]), metadata), { message: 'Lock wait timeout exceeded', forceRetry: true });
    // Refused at the connection: the settings are to fix, not the rows
    pool.getConnection.mock.mockImplementation(() => Promise.reject(mysqlError('Access denied', 1045, '28000')));
    await assert.rejects(north.handleContent(contentOf([write]), metadata), { message: 'Access denied', forceRetry: true });
  });

  it('should close its connections when it stops', async () => {
    await north.connect();
    await north.handleContent(contentOf([write]), metadata);
    await north.disconnect();
    assert.strictEqual(pool.end.mock.callCount(), 1);
  });

  it('should test the connection and check the certificate of the server', async () => {
    const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
    mysqlExports.createConnection = async () => ({
      ping: async () => undefined,
      execute: async (sql: string) => [[sql.includes('VERSION') ? { version: '8.4.0' } : { table_count: 2 }]],
      end: async () => undefined
    });
    assert.deepStrictEqual(await north.testConnection(), {
      items: [
        { key: 'Version', value: '8.4.0' },
        { key: 'Tables', value: '2' }
      ]
    });
    assert.strictEqual(north.getServerIdentityTrustStatus(identity), 'unknown');
    // Without TLS, the server presents no certificate
    assert.strictEqual(await north.retrieveServerIdentity(), null);
  });
});
