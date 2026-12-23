import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type * as pg from 'pg';

import type { NorthPostgreSQLSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type CertificateService from '../../service/certificate.service';
import { createCacheServiceMock } from '../../tests/__mocks__/service/cache/cache-service.mock';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { buildNorthEntity, createMock, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { OIBusSQLWrite } from '../../transformers/connector-types.model';
import type NorthPostgreSQLClass from './north-postgresql';

const nodeRequire = require;

const metadata: CacheMetadata = {
  contentFile: 'rows.json',
  contentSize: 100,
  numberOfElement: 2,
  createdAt: '2020-02-02T02:02:02.222Z',
  contentType: 'sql'
};
const settings: NorthPostgreSQLSettings = {
  connectionSettings: {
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
  },
  requestTimeout: 5000
};
const write: OIBusSQLWrite = {
  table: 'measures',
  mode: 'upsert',
  columns: ['id', 'value'],
  keyColumns: ['id'],
  rows: [
    [1, 'a'],
    [null, 'b']
  ]
};
const contentOf = (writes: unknown) => Readable.from(JSON.stringify(writes));

describe('NorthPostgreSQL', () => {
  let NorthPostgreSQL: typeof NorthPostgreSQLClass;
  let north: NorthPostgreSQLClass;
  let logger: PinoLogger;
  let client: Mocked<pg.PoolClient>;
  let pool: Mocked<pg.Pool>;
  // What the server answers to a query, given as a text or with its options
  let answer: (text: string) => { rows: Array<object> };
  // `import * as pg` copies the keys present when the module loads: they must exist from the start
  const pgExports: Record<string, unknown> = { __esModule: true, Client: undefined, Pool: undefined };

  before(() => {
    mockModule(nodeRequire, 'pg', pgExports);
    mockModule(nodeRequire, '../../service/encryption.service', { __esModule: true, encryptionService: new EncryptionServiceMock() });
    // No transformation here: don't pay for loading every transformer
    mockModule(nodeRequire, '../../service/transformer.service', {});
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });
    reloadModule(nodeRequire, '../../service/utils-postgresql');
    NorthPostgreSQL = reloadModule<{ default: typeof NorthPostgreSQLClass }>(nodeRequire, './north-postgresql').default;
  });

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] });
    logger = new PinoLogger();
    answer = () => ({ rows: [] });
    client = createMock<pg.PoolClient>({
      query: async (...args: Array<unknown>) => answer(typeof args[0] === 'string' ? args[0] : (args[0] as pg.QueryConfig).text)
    });
    pool = createMock<pg.Pool>({ connect: async () => client });
    pgExports.Pool = mock.fn(function () {
      return pool;
    });
    north = new NorthPostgreSQL(
      buildNorthEntity<NorthPostgreSQLSettings>('postgresql', settings),
      createCacheServiceMock(),
      createMock<CertificateService>({ getRevocationList: () => createMock({ findRevoked: () => null }) })
    );
  });

  afterEach(async () => {
    await north.disconnect();
    mock.timers.reset();
    mock.restoreAll();
  });

  /** The queries run, without their options */
  const queries = () => client.query.mock.calls.map(call => (call.arguments as unknown as [pg.QueryConfig])[0]);
  const failQuery = (start: string, error: Error) => {
    answer = text => {
      if (text.startsWith(start)) throw error;
      return { rows: [] };
    };
  };

  it('should accept SQL writes only', () => {
    assert.deepStrictEqual(north.supportedTypes(), ['sql']);
  });

  it('should write the rows of a content in one transaction', async () => {
    await north.connect();
    await north.handleContent(contentOf([write, { ...write, mode: 'insert', rows: [[2, null]] }]), metadata);
    assert.deepStrictEqual(queries(), [
      { text: 'BEGIN', values: [], query_timeout: 5000 },
      { text: "SELECT set_config('statement_timeout', $1, true)", values: ['5000'], query_timeout: 5000 },
      {
        text: 'INSERT INTO "measures" ("id", "value") VALUES ($1, $2) ON CONFLICT ("id") DO UPDATE SET "value" = EXCLUDED."value"',
        values: [1, 'a'],
        query_timeout: 5000
      },
      { text: 'INSERT INTO "measures" ("id", "value") VALUES ($1, $2)', values: [2, null], query_timeout: 5000 },
      { text: 'COMMIT', values: [], query_timeout: 5000 }
    ]);
    assert.deepStrictEqual(client.release.mock.calls[0].arguments, [undefined]);
    assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, ['1 row(s) to update have an empty key column: they are not written']);
  });

  it('should not connect without rows to write', async () => {
    await north.connect();
    await north.handleContent(contentOf([]), metadata);
    assert.strictEqual(pool.connect.mock.callCount(), 0);
  });

  it('should close the connection, cancelling the transaction, and give up at some point on the rows the server refuses', async () => {
    const refused = Object.assign(new Error('duplicate key value'), { severity: 'ERROR', code: '23505' });
    failQuery('INSERT', refused);
    await north.connect();
    await assert.rejects(north.handleContent(contentOf([write]), metadata), { message: 'duplicate key value', forceRetry: false });
    assert.deepStrictEqual(client.release.mock.calls[0].arguments, [refused]);
    assert.ok(!queries().some(({ text }) => text === 'COMMIT'));
  });

  it('should write one by one the rows whose keys are the same for the server only', async () => {
    const rows = [
      ['2025-07-01T10:00:00Z', 1],
      ['2025-07-01T11:00:00Z', 2]
    ];
    answer = text => {
      if (text.includes('$4')) throw Object.assign(new Error('cannot affect row a second time'), { severity: 'ERROR', code: '21000' });
      return { rows: [] };
    };
    await north.connect();
    await north.handleContent(contentOf([{ ...write, rows }]), metadata);
    assert.deepStrictEqual(
      queries().map(({ text, values }) => [text.split(' ')[0], values]),
      [
        ['BEGIN', []],
        ['SELECT', ['5000']],
        ['INSERT', rows.flat()],
        ['ROLLBACK', []],
        ['BEGIN', []],
        ['SELECT', ['5000']],
        ...rows.map(row => ['INSERT', row]),
        ['COMMIT', []]
      ]
    );
    assert.deepStrictEqual(client.release.mock.calls[0].arguments, [undefined]);
  });

  it('should send the content again until the server can write it', async () => {
    await north.connect();
    failQuery('COMMIT', new Error('Query read timeout'));
    await assert.rejects(north.handleContent(contentOf([write]), metadata), { message: 'Query read timeout', forceRetry: true });
    // Refused by the server, but not because of the rows
    pool.connect.mock.mockImplementation(async () => {
      throw Object.assign(new Error('password authentication failed'), { severity: 'FATAL', code: '28P01' });
    });
    await assert.rejects(north.handleContent(contentOf([write]), metadata), {
      message: 'password authentication failed',
      forceRetry: true
    });
  });

  it('should refuse an invalid content without connecting', async () => {
    await north.connect();
    await assert.rejects(north.handleContent(contentOf([{ ...write, table: '' }]), metadata), /the table is missing/);
    assert.strictEqual(pool.connect.mock.callCount(), 0);
  });

  it('should close its connections when it stops', async () => {
    await north.connect();
    await north.handleContent(contentOf([write]), metadata);
    await north.disconnect();
    assert.strictEqual(pool.end.mock.callCount(), 1);
  });

  it('should test the connection and check the certificate of the server', async () => {
    const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
    answer = text => ({ rows: [text.includes('version()') ? { version: 'PostgreSQL 17' } : { table_count: 2 }] });
    pgExports.Client = mock.fn(function () {
      return client;
    });
    assert.deepStrictEqual(await north.testConnection(), {
      items: [
        { key: 'Version', value: 'PostgreSQL 17' },
        { key: 'Tables', value: '2' }
      ]
    });
    assert.strictEqual(north.getServerIdentityTrustStatus(identity), 'unknown');
  });
});
