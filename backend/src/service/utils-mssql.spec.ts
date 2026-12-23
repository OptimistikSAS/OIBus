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

  let settings: UtilsMSSQL.MSSQLConnectionSettings;
  let connector: ServerTrustConnector;
  let refuse: Mock<ServerTrustConnector['serverIdentityVerifier']['refuse']>;
  let logger: PinoLogger;
  let connection: UtilsMSSQL.MSSQLConnection;

  let pool: Record<'on' | 'connect' | 'close', Mock<(...args: Array<unknown>) => unknown>>;
  let ConnectionPool: Mock<(config: { pool?: unknown }) => unknown>;
  const mssqlExports: Record<string, unknown> = { __esModule: true };
  mssqlExports.default = mssqlExports;

  before(() => {
    mockModule(nodeRequire, 'mssql', mssqlExports);
    mockModule(nodeRequire, './encryption.service', { __esModule: true, encryptionService: new EncryptionServiceMock() });
    ({ MSSQLConnection, checkServerCertificate } = reloadModule<typeof UtilsMSSQL>(nodeRequire, './utils-mssql'));
  });

  beforeEach(() => {
    pool = { on: mock.fn(), connect: mock.fn(async () => pool), close: mock.fn(async () => undefined) };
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
