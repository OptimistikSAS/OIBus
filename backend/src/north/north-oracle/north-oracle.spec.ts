import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type oracledb from 'oracledb';

import type { NorthOracleSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type CertificateService from '../../service/certificate.service';
import { createCacheServiceMock } from '../../tests/__mocks__/service/cache/cache-service.mock';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { buildNorthEntity, createMock, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { OIBusSQLWrite } from '../../transformers/connector-types.model';
import type NorthOracleClass from './north-oracle';

const nodeRequire = require;

const metadata: CacheMetadata = {
  contentFile: 'rows.json',
  contentSize: 100,
  numberOfElement: 2,
  createdAt: '2020-02-02T02:02:02.222Z',
  contentType: 'sql'
};
const settings: NorthOracleSettings = {
  connectionSettings: {
    host: 'localhost',
    port: 1521,
    connectionTimeout: 1000,
    database: 'db',
    sslMode: false,
    thickMode: false,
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

describe('NorthOracle', () => {
  let NorthOracle: typeof NorthOracleClass;
  let north: NorthOracleClass;
  let logger: PinoLogger;
  let connection: Mocked<oracledb.Connection>;
  let pool: Mocked<oracledb.Pool>;
  const oracledbExports: Record<string, unknown> = {
    __esModule: true,
    STRING: 'string',
    DB_TYPE_NVARCHAR: 'nvarchar',
    DB_TYPE_NCLOB: 'nclob',
    thin: true
  };
  oracledbExports.default = oracledbExports;

  before(() => {
    mockModule(nodeRequire, 'oracledb', oracledbExports);
    mockModule(nodeRequire, '../../service/oracle-tls', {});
    mockModule(nodeRequire, '../../service/encryption.service', { __esModule: true, encryptionService: new EncryptionServiceMock() });
    // No transformation here: don't pay for loading every transformer
    mockModule(nodeRequire, '../../service/transformer.service', {});
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });
    reloadModule(nodeRequire, '../../service/utils-oracle');
    NorthOracle = reloadModule<{ default: typeof NorthOracleClass }>(nodeRequire, './north-oracle').default;
  });

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] });
    logger = new PinoLogger();
    connection = createMock<oracledb.Connection>({ execute: async () => ({ rows: [] }) });
    pool = createMock<oracledb.Pool>({ getConnection: async () => connection });
    oracledbExports.createPool = mock.fn(async () => pool);
    oracledbExports.getConnection = mock.fn(async () => connection);
    north = new NorthOracle(
      buildNorthEntity<NorthOracleSettings>('oracle', settings),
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

  it('should write the rows of a content in one transaction, their values as texts', async () => {
    await north.connect();
    await north.handleContent(
      contentOf([
        write,
        {
          ...write,
          mode: 'upsert',
          rows: [
            [3, 'été'],
            [4, true],
            [null, 'b'],
            ['', 'c']
          ]
        }
      ]),
      metadata
    );
    const sessionStatements = connection.execute.mock.calls.map(({ arguments: args }) => String(args[0]));
    assert.match(sessionStatements[0], /NLS_DATE_FORMAT = 'YYYY-MM-DD HH24:MI:SS' /);
    assert.match(sessionStatements[1], /TIME_ZONE = '\+00:00'/);
    const calls = connection.executeMany.mock.calls.map(({ arguments: args }) => args as unknown as Array<unknown>);
    assert.deepStrictEqual(calls[0], [
      'BEGIN INSERT INTO "measures" ("id", "value") VALUES (:p1, :p2); END;',
      [
        { p1: '1', p2: 'a' },
        { p1: '2', p2: null }
      ],
      { bindDefs: { p1: { type: 'string', maxSize: 1 }, p2: { type: 'string', maxSize: 1 } } }
    ]);
    assert.match(String(calls[1][0]), /^BEGIN UPDATE "measures" SET "value" = :p2 WHERE "id" = :p1; IF SQL%ROWCOUNT = 0 THEN BEGIN INSERT/);
    // The sizes are in bytes
    assert.deepStrictEqual(calls[1].slice(1), [
      [
        { p1: '3', p2: 'été' },
        { p1: '4', p2: '1' }
      ],
      { bindDefs: { p1: { type: 'string', maxSize: 1 }, p2: { type: 'string', maxSize: 5 } } }
    ]);
    assert.strictEqual(connection.commit.mock.callCount(), 1);
    assert.strictEqual(connection.callTimeout, 5000);
    assert.deepStrictEqual(connection.close.mock.calls[0].arguments, [{ drop: false }]);
    // An empty text is an empty value for Oracle
    assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, ['2 row(s) to update have an empty key column: they are not written']);
  });

  it('should write the rows of a big content in several requests, in the same transaction', async () => {
    await north.connect();
    const rows = Array.from({ length: 2500 }, (_, index) => [index, 'a']);
    await north.handleContent(contentOf([{ ...write, rows }]), metadata);
    assert.deepStrictEqual(
      connection.executeMany.mock.calls.map(({ arguments: args }) => (args as unknown as [string, Array<unknown>])[1].length),
      [1000, 1000, 500]
    );
    assert.strictEqual(connection.commit.mock.callCount(), 1);
  });

  it('should keep the characters the database does not have in its national columns', async () => {
    connection.execute.mock.mockImplementation(async () => ({ rows: [{ COLUMN_NAME: 'value' }] }));
    const bindDefinitions = () =>
      connection.executeMany.mock.calls.map(
        ({ arguments: args }) => (args as unknown as [string, unknown, { bindDefs: unknown }])[2].bindDefs
      );
    await north.connect();
    // Read once for each table, and only when a text needs it
    await north.handleContent(contentOf([write]), metadata);
    assert.strictEqual(connection.execute.mock.callCount(), 2);
    const inSchema = { ...write, table: 'PLANT.measures' };
    await north.handleContent(
      contentOf([
        { ...inSchema, rows: [['é', '温度']] },
        { ...inSchema, mode: 'upsert', rows: [[1, '温'.repeat(3000)]] }
      ]),
      metadata
    );
    assert.strictEqual(connection.execute.mock.callCount(), 5);
    const [query, binds] = connection.execute.mock.calls[4].arguments as unknown as [string, Array<unknown>];
    assert.match(query, /FROM ALL_TAB_COLUMNS/);
    assert.deepStrictEqual(binds, ['PLANT', 'measures']);
    assert.deepStrictEqual(bindDefinitions(), [
      { p1: { type: 'string', maxSize: 1 }, p2: { type: 'string', maxSize: 1 } },
      { p1: { type: 'string', maxSize: 2 }, p2: { type: 'nvarchar', maxSize: 6 } },
      { p1: { type: 'string', maxSize: 1 }, p2: { type: 'nclob' } }
    ]);
  });

  it('should not connect without rows to write', async () => {
    await north.connect();
    await north.handleContent(contentOf([]), metadata);
    assert.strictEqual(pool.getConnection.mock.callCount(), 0);
  });

  it('should refuse an invalid content without connecting', async () => {
    await north.connect();
    await assert.rejects(north.handleContent(contentOf([{ ...write, table: '' }]), metadata), /the table is missing/);
    assert.strictEqual(pool.getConnection.mock.callCount(), 0);
  });

  it('should give up at some point on the rows the server refuses, but not when it can not write them for now', async () => {
    await north.connect();
    const failWith = (code: string) => {
      const error = Object.assign(new Error(`${code}: failure`), { code });
      connection.executeMany.mock.mockImplementation(() => Promise.reject(error));
    };
    failWith('ORA-00001');
    await assert.rejects(north.handleContent(contentOf([write]), metadata), { message: 'ORA-00001: failure', forceRetry: false });
    assert.strictEqual(connection.commit.mock.callCount(), 0);
    // Its transaction is cancelled
    assert.deepStrictEqual(connection.close.mock.calls[0].arguments, [{ drop: true }]);
    failWith('NJS-123');
    await assert.rejects(north.handleContent(contentOf([write]), metadata), { message: 'NJS-123: failure', forceRetry: true });
    // Refused at the connection: the settings are to fix, not the rows
    pool.getConnection.mock.mockImplementation(() => Promise.reject(Object.assign(new Error('refused'), { code: 'ORA-01017' })));
    await assert.rejects(north.handleContent(contentOf([write]), metadata), { message: 'refused', forceRetry: true });
  });

  it('should close its connections when it stops', async () => {
    await north.connect();
    await north.handleContent(contentOf([write]), metadata);
    await north.disconnect();
    assert.strictEqual(pool.close.mock.callCount(), 1);
  });

  it('should test the connection, whatever the tables of its user, and check the certificate of the server', async () => {
    const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
    assert.deepStrictEqual(await north.testConnection(), { items: [] });
    assert.strictEqual(connection.ping.mock.callCount(), 1);
    assert.strictEqual(connection.close.mock.callCount(), 1);
    assert.strictEqual(north.getServerIdentityTrustStatus(identity), 'unknown');
    // Without TLS, the server presents no certificate
    assert.strictEqual(await north.retrieveServerIdentity(), null);
  });
});
