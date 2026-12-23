import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type oracledb from 'oracledb';

import EncryptionServiceMock from '../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import { createMock, type Mocked, mockModule, reloadModule } from '../tests/utils/test-utils';
import type CertificateService from './certificate.service';
import type { ServerTrustConnector } from './server-trust.utils';
import type * as UtilsOracle from './utils-oracle';

const nodeRequire = require;

describe('OracleConnection', () => {
  let OracleConnection: typeof UtilsOracle.OracleConnection;
  let isTransientOracleError: typeof UtilsOracle.isTransientOracleError;
  let connection: UtilsOracle.OracleConnection;
  let client: Mocked<oracledb.Connection>;
  let pool: Mocked<oracledb.Pool>;
  let createPool: Mock<(attributes: oracledb.PoolAttributes) => Promise<oracledb.Pool>>;
  const oracledbExports: Record<string, unknown> = { __esModule: true, thin: true };
  oracledbExports.default = oracledbExports;

  before(() => {
    mockModule(nodeRequire, 'oracledb', oracledbExports);
    mockModule(nodeRequire, './oracle-tls', {});
    mockModule(nodeRequire, './encryption.service', { __esModule: true, encryptionService: new EncryptionServiceMock() });
    ({ OracleConnection, isTransientOracleError } = reloadModule<typeof UtilsOracle>(nodeRequire, './utils-oracle'));
  });

  beforeEach(() => {
    client = createMock<oracledb.Connection>();
    pool = createMock<oracledb.Pool>({ getConnection: async () => client });
    createPool = mock.fn(async () => pool);
    Object.assign(oracledbExports, { createPool, getConnection: mock.fn(async () => client) });
    connection = new OracleConnection(
      () => ({
        thickMode: false,
        host: 'localhost',
        port: 1521,
        sslMode: false,
        database: 'db',
        connectionTimeout: 1000,
        username: 'username',
        password: 'password',
        idleTimeout: 30000
      }),
      () => 3,
      () => null,
      createMock<CertificateService>(),
      createMock<ServerTrustConnector>(),
      () => new PinoLogger()
    );
  });

  it('should share one pool, sized by the connector, only while it is open', async () => {
    connection.open();
    await connection.withConnection(async () => undefined);
    await connection.withConnection(async () => undefined);
    assert.strictEqual(createPool.mock.callCount(), 1);
    assert.strictEqual(createPool.mock.calls[0].arguments[0].poolMax, 3);
    await connection.close();
    await connection.close();
    assert.strictEqual(pool.close.mock.callCount(), 1);
    await connection.withConnection(async () => undefined);
    assert.strictEqual((oracledbExports.getConnection as Mock<() => unknown>).mock.callCount(), 1);
  });

  it('should give the result or the error of the query, not the error of closing its connection', async () => {
    client.close.mock.mockImplementation(() => Promise.reject(new Error('closed')));
    assert.strictEqual(await connection.withConnection(async () => 'done'), 'done');
    await assert.rejects(
      connection.withConnection(() => Promise.reject(new Error('refused'))),
      { message: 'refused' }
    );
  });

  it('should commit a transaction, or close the connection of a failed one', async () => {
    connection.open();
    assert.strictEqual(await connection.withTransaction(1500, async () => 'done'), 'done');
    assert.strictEqual(client.commit.mock.callCount(), 1);
    assert.strictEqual(client.callTimeout, 1500);
    await assert.rejects(
      connection.withTransaction(1500, () => Promise.reject(new Error('refused'))),
      { message: 'refused' }
    );
    assert.strictEqual(client.commit.mock.callCount(), 1);
    assert.deepStrictEqual(
      client.close.mock.calls.map(({ arguments: args }) => args),
      [[{ drop: false }], [{ drop: true }]]
    );
  });

  it('should tell the errors which may not happen again from the statements refused', () => {
    const errorOf = (code?: string) => Object.assign(new Error('failure'), { code });
    // Deadlock, resource busy, server starting, space full (table, partition of an index, undo), package compiled again, failover,
    // listener error, then the errors of the driver
    const transientCodes = ['ORA-00060', 'ORA-00054', 'ORA-01033', 'ORA-01653', 'ORA-01683', 'ORA-30036', 'ORA-04068', 'ORA-25402'];
    for (const code of [...transientCodes, 'ORA-12514', 'NJS-123', 'NJS-500', undefined]) {
      assert.strictEqual(isTransientOracleError(errorOf(code)), true, code);
    }
    // Duplicate key, unknown table, empty value, invalid number, value too large, invalid block, permission denied
    for (const code of ['ORA-00001', 'ORA-00942', 'ORA-01400', 'ORA-01722', 'ORA-12899', 'ORA-06550', 'ORA-01031']) {
      assert.strictEqual(isTransientOracleError(errorOf(code)), false, code);
    }
  });
});
