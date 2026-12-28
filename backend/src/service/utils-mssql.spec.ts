import assert from 'node:assert/strict';
import type tls from 'node:tls';
import { before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';

import EncryptionServiceMock from '../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import { createMock, flushPromises, mockModule, reloadModule } from '../tests/utils/test-utils';
import type CertificateService from './certificate.service';
import type { ServerTrustConnector } from './server-trust.utils';
import type * as UtilsMSSQL from './utils-mssql';

const nodeRequire = require;

const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };

describe('utils-mssql', () => {
  let MSSQLConnection: typeof UtilsMSSQL.MSSQLConnection;
  let checkServerCertificate: typeof UtilsMSSQL.checkServerCertificate;
  let isTransientMSSQLError: typeof UtilsMSSQL.isTransientMSSQLError;

  let settings: UtilsMSSQL.MSSQLConnectionSettings;
  let connector: ServerTrustConnector;
  let refuse: Mock<ServerTrustConnector['serverIdentityVerifier']['refuse']>;
  let logger: PinoLogger;
  let connection: UtilsMSSQL.MSSQLConnection;

  let transaction: Record<'begin' | 'commit' | 'rollback', Mock<(...args: Array<unknown>) => unknown>>;
  let pool: Record<'on' | 'connect' | 'close' | 'transaction', Mock<(...args: Array<unknown>) => unknown>>;
  let ConnectionPool: Mock<(config: { pool?: unknown }) => unknown>;
  const mssqlExports: Record<string, unknown> = { __esModule: true };
  mssqlExports.default = mssqlExports;

  before(() => {
    mockModule(nodeRequire, 'mssql', mssqlExports);
    mockModule(nodeRequire, './encryption.service', { __esModule: true, encryptionService: new EncryptionServiceMock() });
    ({ MSSQLConnection, checkServerCertificate, isTransientMSSQLError } = reloadModule<typeof UtilsMSSQL>(nodeRequire, './utils-mssql'));
  });

  beforeEach(() => {
    transaction = {
      begin: mock.fn(async () => undefined),
      commit: mock.fn(async () => undefined),
      rollback: mock.fn(async () => undefined)
    };
    pool = {
      on: mock.fn(),
      connect: mock.fn(async () => pool),
      close: mock.fn(async () => undefined),
      transaction: mock.fn(() => transaction)
    };
    ConnectionPool = mock.fn(function () {
      return pool;
    });
    mssqlExports.ConnectionPool = ConnectionPool;
    settings = {
      host: 'localhost',
      port: 1433,
      connectionTimeout: 1000,
      database: 'db',
      encryption: true,
      certificateValidation: 'standard',
      trustedCertificateId: null,
      username: 'username',
      password: 'password',
      domain: null,
      idleTimeout: 30000
    };
    logger = new PinoLogger();
    refuse = mock.fn();
    connector = {
      serverIdentityVerifier: { refuse },
      isServerNotTrusted: () => refuse.mock.callCount() > 0,
      getPendingServerIdentity: () => (refuse.mock.callCount() > 0 ? { identity, status: 'unknown' } : null)
    };
    connection = new MSSQLConnection(
      () => settings,
      () => 3,
      () => null,
      createMock<CertificateService>({ getRevocationList: () => ({ findRevoked: () => null }) }),
      connector,
      () => logger
    );
  });

  it('should read the settings at each connection, checking the certificate only when it is validated', () => {
    assert.strictEqual(typeof connection.createConnectionOptions().beforeConnect, 'function');
    settings = { ...settings, host: 'other', certificateValidation: 'none', domain: 'domain' };
    const { server, domain, beforeConnect } = connection.createConnectionOptions();
    assert.deepStrictEqual({ server, domain, beforeConnect }, { server: 'other', domain: 'domain', beforeConnect: undefined });
  });

  it('should share one pool, sized by the connector, only while it is open', async () => {
    assert.strictEqual(await connection.withPool(async () => 'own pool'), 'own pool');
    assert.strictEqual(ConnectionPool.mock.calls[0].arguments[0].pool, undefined);
    assert.strictEqual(pool.close.mock.callCount(), 1);

    connection.open();
    await connection.withPool(async () => undefined);
    await connection.withPool(async () => undefined);
    assert.strictEqual(ConnectionPool.mock.callCount(), 2);
    assert.deepStrictEqual(ConnectionPool.mock.calls[1].arguments[0].pool, { min: 0, max: 3, idleTimeoutMillis: 30000 });

    await connection.close();
    await connection.close();
    assert.strictEqual(pool.close.mock.callCount(), 2);
  });

  it('should commit a transaction, keeping the pool', async () => {
    connection.open();
    assert.strictEqual(await connection.withTransaction(2000, async () => 'done'), 'done');
    assert.deepStrictEqual(pool.transaction.mock.calls[0].arguments, [{ requestTimeout: 2000 }]);
    assert.strictEqual(transaction.commit.mock.callCount(), 1);
    assert.strictEqual(transaction.rollback.mock.callCount(), 0);
    assert.strictEqual(pool.close.mock.callCount(), 0);
  });

  it('should roll back a transaction which failed, keeping the pool', async () => {
    connection.open();
    const fail = () => connection.withTransaction(2000, () => Promise.reject(new Error('refused')));
    await assert.rejects(fail(), /refused/);
    assert.strictEqual(transaction.commit.mock.callCount(), 0);
    assert.strictEqual(transaction.rollback.mock.callCount(), 1);

    // The error of the statement is kept when the transaction can't be ended
    transaction.rollback.mock.mockImplementation(() => Promise.reject(new Error('already ended')));
    await assert.rejects(fail(), /refused/);
    assert.strictEqual(transaction.rollback.mock.callCount(), 2);

    transaction.commit.mock.mockImplementation(() => Promise.reject(new Error('Timeout')));
    await assert.rejects(
      connection.withTransaction(2000, async () => undefined),
      /Timeout/
    );
    assert.strictEqual(transaction.rollback.mock.callCount(), 3);

    // mssql closes the connections whose transaction could not be ended: the pool stays the same
    assert.strictEqual(ConnectionPool.mock.callCount(), 1);
    assert.strictEqual(pool.close.mock.callCount(), 0);
  });

  it('should tell the errors which may not happen again from the statements refused', () => {
    const serverError = (number: number, severity: number) => Object.assign(new Error('failure'), { number, class: severity });
    // A deadlock, a read-only database, a full log, a throttled Azure SQL, its limits reached, a conflict on a memory-optimized table
    for (const error of [
      serverError(1205, 13),
      serverError(3906, 16),
      serverError(9002, 17),
      serverError(40501, 20),
      serverError(10928, 16),
      serverError(41302, 16)
    ]) {
      assert.strictEqual(isTransientMSSQLError(error), true, String(error.number));
    }
    // The errors of the client: a timeout, a login refused
    assert.strictEqual(isTransientMSSQLError(Object.assign(new Error('Timeout'), { code: 'ETIMEOUT', number: undefined })), true);
    assert.strictEqual(isTransientMSSQLError(Object.assign(new Error('Login failed'), { code: 'ELOGIN' })), true);
    // A duplicate key, an invalid number, an unknown table, a permission denied
    for (const error of [serverError(2627, 14), serverError(8114, 16), serverError(208, 16), serverError(229, 14)]) {
      assert.strictEqual(isTransientMSSQLError(error), false, String(error.number));
    }
    assert.strictEqual(isTransientMSSQLError(Object.assign(new Error('failure'), { number: 208 })), false);
  });

  it('should log the errors of the pool raised outside a query', async () => {
    connection.open();
    await connection.withPool(async () => undefined);
    const [event, listener] = pool.on.mock.calls[0].arguments;
    assert.strictEqual(event, 'error');
    (listener as (error: Error) => void)(new Error('connection lost'));
    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['MSSQL connection pool error: connection lost']);
  });

  it('should give the certificate refused to the connector, and tell how to trust it', async () => {
    const refused = Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    mock.method(connection.tlsServerTrust, 'retrieveServerIdentity', async () => identity);
    pool.connect.mock.mockImplementation(() => Promise.reject(refused));
    connection.open();
    await assert.rejects(
      connection.withPool(async () => undefined),
      /which is not trusted: test the connection to review its identity/
    );
    assert.deepStrictEqual(refuse.mock.calls[0].arguments, [identity, 'unknown']);
  });

  it('should check the certificate with the default host name check without checkServerIdentity', async () => {
    const certificate = createMock<tls.DetailedPeerCertificate>({ fingerprint256: 'AB:CD', subjectaltname: 'DNS:other' });
    const socket = createMock<tls.TLSSocket>({ authorizationError: undefined, getPeerCertificate: () => certificate });
    checkServerCertificate(socket, 'localhost', {});
    await flushPromises();
    assert.strictEqual((socket.destroy.mock.calls[0].arguments[0] as NodeJS.ErrnoException).code, 'ERR_TLS_CERT_ALTNAME_INVALID');
  });
});
