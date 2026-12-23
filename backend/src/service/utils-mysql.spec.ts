import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type mysql from 'mysql2/promise';

import EncryptionServiceMock from '../tests/__mocks__/service/encryption-service.mock';
import { createMock, type Mocked, mockModule, reloadModule } from '../tests/utils/test-utils';
import type CertificateService from './certificate.service';
import type { ServerTrustConnector } from './server-trust.utils';
import type * as UtilsMySQL from './utils-mysql';

const nodeRequire = require;

describe('MySQLConnection', () => {
  let MySQLConnection: typeof UtilsMySQL.MySQLConnection;
  let isTransientMySQLError: typeof UtilsMySQL.isTransientMySQLError;

  let settings: UtilsMySQL.MySQLConnectionSettings;
  let connection: UtilsMySQL.MySQLConnection;
  let client: Mocked<mysql.PoolConnection>;
  let pool: Mocked<mysql.Pool>;
  let createConnection: Mock<(options: mysql.ConnectionOptions) => Promise<mysql.Connection>>;
  let createPool: Mock<(options: mysql.PoolOptions) => mysql.Pool>;
  const mysqlExports: Record<string, unknown> = { __esModule: true };
  mysqlExports.default = mysqlExports;

  const statements = () => client.query.mock.calls.map(({ arguments: args }) => args[0] as unknown as mysql.QueryOptions);

  before(() => {
    mockModule(nodeRequire, 'mysql2/promise', mysqlExports);
    mockModule(nodeRequire, './encryption.service', { __esModule: true, encryptionService: new EncryptionServiceMock() });
    ({ MySQLConnection, isTransientMySQLError } = reloadModule<typeof UtilsMySQL>(nodeRequire, './utils-mysql'));
  });

  beforeEach(() => {
    client = createMock<mysql.PoolConnection>();
    pool = createMock<mysql.Pool>({ getConnection: async () => client });
    createConnection = mock.fn(async () => client);
    createPool = mock.fn(() => pool);
    Object.assign(mysqlExports, { createConnection, createPool });
    settings = {
      host: 'localhost',
      port: 3306,
      sslMode: false,
      database: 'db',
      connectionTimeout: 1000,
      username: 'username',
      password: 'password',
      idleTimeout: 30000
    };
    connection = new MySQLConnection(
      () => settings,
      () => 3,
      () => null,
      createMock<CertificateService>(),
      createMock<ServerTrustConnector>()
    );
  });

  it('should read the settings at each connection', async () => {
    await connection.withConnection(async () => undefined);
    settings = { ...settings, host: 'other', username: null, password: null };
    await connection.withConnection(async () => undefined);
    assert.deepStrictEqual(
      createConnection.mock.calls.map(({ arguments: [{ host, user, password }] }) => ({ host, user, password })),
      [
        { host: 'localhost', user: 'username', password: 'password' },
        { host: 'other', user: undefined, password: undefined }
      ]
    );
  });

  it('should share one pool, sized by the connector, only while it is open', async () => {
    connection.open();
    await connection.withConnection(async () => undefined);
    await connection.withConnection(async () => undefined);
    assert.strictEqual(createPool.mock.callCount(), 1);
    assert.strictEqual(createPool.mock.calls[0].arguments[0].connectionLimit, 3);
    assert.strictEqual(client.release.mock.callCount(), 2);

    await connection.close();
    await connection.close();
    assert.strictEqual(pool.end.mock.callCount(), 1);
    await connection.withConnection(async () => undefined);
    assert.strictEqual(createConnection.mock.callCount(), 1);
    assert.strictEqual(client.end.mock.callCount(), 1);
  });

  it('should give the error of the query, not the one of closing its connection', async () => {
    client.end.mock.mockImplementation(() => Promise.reject(new Error('closed')));
    await assert.rejects(
      connection.withConnection(() => Promise.reject(new Error('refused'))),
      { message: 'refused' }
    );
  });

  it('should commit a transaction, which waits for a lock no longer than its queries', async () => {
    connection.open();
    assert.strictEqual(await connection.withTransaction(1500, async () => 'done'), 'done');
    const [session, ...others] = statements();
    assert.match(session.sql, /innodb_lock_wait_timeout = 2, lock_wait_timeout = 2$/);
    assert.deepStrictEqual(others, [
      { sql: 'START TRANSACTION', timeout: 1500 },
      { sql: 'COMMIT', timeout: 1500 }
    ]);
    assert.strictEqual(client.destroy.mock.callCount(), 0);
  });

  it('should close the connection of a failed transaction', async () => {
    connection.open();
    await assert.rejects(
      connection.withTransaction(100, () => Promise.reject(new Error('refused'))),
      { message: 'refused' }
    );
    assert.strictEqual(client.destroy.mock.callCount(), 1);
    assert.ok(statements().every(({ sql }) => sql !== 'COMMIT'));
  });

  it('should tell the errors which may not happen again from the statements refused', () => {
    const serverError = (errno: number, sqlState: string) => Object.assign(new Error('failure'), { errno, sqlState });
    // Server stopped, deadlock, statement interrupted, lock timeout, disk full, server read-only, table just changed, too many prepared statements
    for (const [errno, state] of [
      [1053, '08S01'],
      [1213, '40001'],
      [1317, '70100'],
      [1205, 'HY000'],
      [1021, 'HY000'],
      [1290, 'HY000'],
      [1412, 'HY000'],
      [1615, 'HY000'],
      [1461, '42000']
    ] as Array<[number, string]>) {
      assert.strictEqual(isTransientMySQLError(serverError(errno, state)), true, String(errno));
    }
    // The errors of the client: a timeout, a connection lost
    assert.strictEqual(isTransientMySQLError(Object.assign(new Error('timeout'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' })), true);
    assert.strictEqual(isTransientMySQLError(Object.assign(new Error('read'), { code: 'ECONNRESET', errno: -54 })), true);
    // A duplicate key, an invalid number, an unknown table, a permission denied, a statement too big
    for (const [errno, state] of [
      [1062, '23000'],
      [1366, 'HY000'],
      [1146, '42S02'],
      [1142, '42000'],
      [1153, '08S01']
    ] as Array<[number, string]>) {
      assert.strictEqual(isTransientMySQLError(serverError(errno, state)), false, String(errno));
    }
  });
});
