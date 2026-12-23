import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';

import EncryptionServiceMock from '../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import { createMock, mockModule, reloadModule } from '../tests/utils/test-utils';
import type CertificateService from './certificate.service';
import type { ServerTrustConnector } from './server-trust.utils';
import type * as UtilsPostgreSQL from './utils-postgresql';

const nodeRequire = require;

const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };

describe('PostgreSQLConnection', () => {
  let PostgreSQLConnection: typeof UtilsPostgreSQL.PostgreSQLConnection;
  let isTransientPostgreSQLError: typeof UtilsPostgreSQL.isTransientPostgreSQLError;
  let isRepeatedKeyPostgreSQLError: typeof UtilsPostgreSQL.isRepeatedKeyPostgreSQLError;

  let settings: UtilsPostgreSQL.PostgreSQLConnectionSettings;
  let connector: ServerTrustConnector;
  let refuse: Mock<ServerTrustConnector['serverIdentityVerifier']['refuse']>;
  let logger: PinoLogger;
  let connection: UtilsPostgreSQL.PostgreSQLConnection;

  let client: Record<'on' | 'off' | 'connect' | 'query' | 'end' | 'release', Mock<(...args: Array<unknown>) => unknown>>;
  let pool: Record<'on' | 'connect' | 'end', Mock<(...args: Array<unknown>) => unknown>>;
  // `import * as pg` copies the keys present when the module loads: they must exist from the start
  const pgExports: Record<string, unknown> = { __esModule: true, Client: undefined, Pool: undefined };
  pgExports.default = pgExports;

  before(() => {
    mockModule(nodeRequire, 'pg', pgExports);
    mockModule(nodeRequire, './encryption.service', { __esModule: true, encryptionService: new EncryptionServiceMock() });
    ({ PostgreSQLConnection, isRepeatedKeyPostgreSQLError, isTransientPostgreSQLError } = reloadModule<typeof UtilsPostgreSQL>(
      nodeRequire,
      './utils-postgresql'
    ));
  });

  beforeEach(() => {
    client = {
      on: mock.fn(),
      off: mock.fn(),
      connect: mock.fn(async () => undefined),
      query: mock.fn(async () => ({ rows: [] })),
      end: mock.fn(async () => undefined),
      release: mock.fn()
    };
    pool = { on: mock.fn(), connect: mock.fn(async () => client), end: mock.fn(async () => undefined) };
    pgExports.Client = mock.fn(function () {
      return client;
    });
    pgExports.Pool = mock.fn(function () {
      return pool;
    });
    settings = {
      host: 'localhost',
      port: 5432,
      sslMode: true,
      certificateValidation: 'standard',
      trustedCertificateId: null,
      database: 'db',
      connectionTimeout: 1000,
      username: 'username',
      password: 'password',
      idleTimeout: 30000
    };
    logger = new PinoLogger();
    refuse = mock.fn();
    connector = {
      serverIdentityVerifier: { refuse },
      isServerNotTrusted: () => refuse.mock.callCount() > 0,
      getPendingServerIdentity: () => (refuse.mock.callCount() > 0 ? { identity, status: 'unknown' } : null)
    };
    connection = new PostgreSQLConnection(
      () => settings,
      () => 3,
      () => null,
      createMock<CertificateService>({ getRevocationList: () => ({ findRevoked: () => null }) }),
      connector,
      () => logger
    );
  });

  it('should read the settings at each connection', () => {
    assert.strictEqual(connection.createConnectionOptions().host, 'localhost');
    settings = { ...settings, host: 'other', sslMode: false, username: null, password: null };
    const { host, user, password, ssl } = connection.createConnectionOptions();
    assert.deepStrictEqual({ host, user, password, ssl }, { host: 'other', user: undefined, password: undefined, ssl: false });
  });

  it('should share one pool, sized by the connector, only while it is open', async () => {
    const Pool = pgExports.Pool as Mock<(config: { max: number; idleTimeoutMillis: number }) => unknown>;
    const Client = pgExports.Client as Mock<() => unknown>;
    assert.strictEqual(await connection.withClient(async () => 'own client'), 'own client');
    assert.strictEqual(Client.mock.callCount(), 1);
    assert.strictEqual(client.end.mock.callCount(), 1);

    connection.open();
    await connection.withClient(async () => undefined);
    await connection.withClient(async () => undefined);
    assert.strictEqual(Pool.mock.callCount(), 1);
    const { max, idleTimeoutMillis } = Pool.mock.calls[0].arguments[0];
    assert.deepStrictEqual({ max, idleTimeoutMillis }, { max: 3, idleTimeoutMillis: 30000 });
    assert.strictEqual(client.release.mock.callCount(), 2);

    await connection.close();
    await connection.close();
    assert.strictEqual(pool.end.mock.callCount(), 1);
    await connection.withClient(async () => undefined);
    assert.strictEqual(Client.mock.callCount(), 2);
  });

  it('should log the errors of the idle clients of the pool', async () => {
    connection.open();
    await connection.withClient(async () => undefined);
    const [event, listener] = pool.on.mock.calls[0].arguments;
    assert.strictEqual(event, 'error');
    (listener as (error: Error) => void)(new Error('terminating connection'));
    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['PostgreSQL connection pool error: terminating connection']);
  });

  it('should close the client of a query failing with anything but an error', async () => {
    connection.open();
    await assert.rejects(
      connection.withClient(() => Promise.reject('failure')),
      error => error === 'failure'
    );
    assert.deepStrictEqual(client.release.mock.calls[0].arguments, [new Error('failure')]);
  });

  it('should give the certificate refused to the connector, and tell how to trust it', async () => {
    const refused = Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    mock.method(connection.tlsServerTrust, 'retrieveServerIdentity', async () => identity);
    pool.connect.mock.mockImplementation(() => Promise.reject(refused));
    connection.open();
    await assert.rejects(
      connection.withClient(async () => undefined),
      /which is not trusted: test the connection to review its identity/
    );
    assert.deepStrictEqual(refuse.mock.calls[0].arguments, [identity, 'unknown']);
  });

  it('should tell the errors which may not happen again from the statements refused', () => {
    const serverError = (code: string) => Object.assign(new Error('failure'), { severity: 'ERROR', code });
    for (const code of ['08006', '40P01', '40001', '53300', '57P01', '57014', '58030', '55P03', '25006']) {
      assert.strictEqual(isTransientPostgreSQLError(serverError(code)), true, code);
    }
    // The errors of the client: a timeout, a connection lost
    assert.strictEqual(isTransientPostgreSQLError(new Error('Query read timeout')), true);
    assert.strictEqual(isTransientPostgreSQLError(Object.assign(new Error('read'), { code: 'ECONNRESET' })), true);
    // A duplicate key, an empty value refused, an invalid text, an unknown table, a permission denied
    for (const code of ['23505', '23502', '22P02', '42P01', '42501']) {
      assert.strictEqual(isTransientPostgreSQLError(serverError(code)), false, code);
    }
  });

  it('should tell the rows of a statement updating the same one', () => {
    assert.strictEqual(isRepeatedKeyPostgreSQLError(Object.assign(new Error('failure'), { severity: 'ERROR', code: '21000' })), true);
    assert.strictEqual(isRepeatedKeyPostgreSQLError(Object.assign(new Error('failure'), { severity: 'ERROR', code: '23505' })), false);
    assert.strictEqual(isRepeatedKeyPostgreSQLError(new Error('failure')), false);
  });
});
