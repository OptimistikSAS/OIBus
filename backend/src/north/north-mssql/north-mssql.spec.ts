import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type * as mssql from 'mssql';

import type { NorthMSSQLSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type CertificateService from '../../service/certificate.service';
import { createCacheServiceMock } from '../../tests/__mocks__/service/cache/cache-service.mock';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { buildNorthEntity, createMock, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { OIBusSQLWrite } from '../../transformers/connector-types.model';
import type NorthMSSQLClass from './north-mssql';

const nodeRequire = require;

const metadata: CacheMetadata = {
  contentFile: 'rows.json',
  contentSize: 100,
  numberOfElement: 2,
  createdAt: '2020-02-02T02:02:02.222Z',
  contentType: 'sql'
};
const settings: NorthMSSQLSettings = {
  connectionSettings: {
    host: 'localhost',
    port: 1433,
    connectionTimeout: 1000,
    database: 'db',
    encryption: false,
    username: 'username',
    password: 'password',
    domain: null,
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

describe('NorthMSSQL', () => {
  let NorthMSSQL: typeof NorthMSSQLClass;
  let north: NorthMSSQLClass;
  let logger: PinoLogger;
  let pool: Mocked<mssql.ConnectionPool>;
  let transaction: Mocked<mssql.Transaction>;
  /** The queries run, with their parameters: their name, type and value */
  let queries: Array<{ text: string; inputs: Array<Array<unknown>> }>;
  // What the server answers to a query
  let answer: (text: string) => object;
  const mssqlExports: Record<string, unknown> = { __esModule: true, MAX: 'max', NVarChar: (length: unknown) => `nvarchar(${length})` };
  mssqlExports.default = mssqlExports;

  before(() => {
    mockModule(nodeRequire, 'mssql', mssqlExports);
    mockModule(nodeRequire, '../../service/encryption.service', { __esModule: true, encryptionService: new EncryptionServiceMock() });
    // No transformation here: don't pay for loading every transformer
    mockModule(nodeRequire, '../../service/transformer.service', {});
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });
    reloadModule(nodeRequire, '../../service/utils-mssql');
    NorthMSSQL = reloadModule<{ default: typeof NorthMSSQLClass }>(nodeRequire, './north-mssql').default;
  });

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] });
    logger = new PinoLogger();
    queries = [];
    answer = () => ({ recordsets: [[]] });
    const createRequest = () => {
      const inputs: Array<Array<unknown>> = [];
      return createMock<mssql.Request>({
        input: mock.fn((...args: Array<unknown>) => inputs.push(args)),
        query: mock.fn(async (text: string) => {
          queries.push({ text, inputs });
          return answer(text);
        })
      });
    };
    transaction = createMock<mssql.Transaction>({ request: createRequest });
    pool = createMock<mssql.ConnectionPool>({ connect: async () => pool, request: createRequest, transaction: mock.fn(() => transaction) });
    mssqlExports.ConnectionPool = mock.fn(function () {
      return pool;
    });
    north = new NorthMSSQL(
      buildNorthEntity<NorthMSSQLSettings>('mssql', settings),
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
    const long = 'x'.repeat(4001);
    await north.connect();
    await north.handleContent(
      contentOf([
        write,
        {
          ...write,
          mode: 'upsert',
          rows: [
            [3, long],
            [null, 'b']
          ]
        }
      ]),
      metadata
    );
    assert.deepStrictEqual(pool.transaction.mock.calls[0].arguments, [{ requestTimeout: 5000 }]);
    assert.strictEqual(transaction.begin.mock.callCount(), 1);
    assert.strictEqual(queries.length, 2);
    assert.deepStrictEqual(queries[0], {
      text: 'INSERT INTO [measures] ([id], [value]) VALUES (@p1, @p2), (@p3, @p4)',
      inputs: [
        ['p1', 'nvarchar(4000)', '1'],
        ['p2', 'nvarchar(4000)', 'a'],
        ['p3', 'nvarchar(4000)', '2'],
        ['p4', 'nvarchar(4000)', null]
      ]
    });
    assert.match(queries[1].text, /UPDATE target SET \[value\]/);
    assert.deepStrictEqual(queries[1].inputs, [
      ['p1', 'nvarchar(4000)', '3'],
      ['p2', 'nvarchar(max)', long]
    ]);
    assert.strictEqual(transaction.commit.mock.callCount(), 1);
    assert.strictEqual(transaction.rollback.mock.callCount(), 0);
    assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, ['1 row(s) to update have an empty key column: they are not written']);
  });

  it('should not connect without rows to write', async () => {
    await north.connect();
    await north.handleContent(contentOf([]), metadata);
    assert.strictEqual(pool.transaction.mock.callCount(), 0);
  });

  it('should refuse an invalid content without connecting', async () => {
    await north.connect();
    await assert.rejects(north.handleContent(contentOf([{ ...write, table: '' }]), metadata), /the table is missing/);
    assert.strictEqual(pool.transaction.mock.callCount(), 0);
  });

  it('should give up at some point on the rows the server refuses, but not when it can not write them for now', async () => {
    await north.connect();
    const failWith = (error: Error) => {
      answer = () => {
        throw error;
      };
    };
    failWith(Object.assign(new Error('Violation of PRIMARY KEY constraint'), { number: 2627, class: 14 }));
    await assert.rejects(north.handleContent(contentOf([write]), metadata), {
      message: 'Violation of PRIMARY KEY constraint',
      forceRetry: false
    });
    assert.strictEqual(transaction.commit.mock.callCount(), 0);
    assert.strictEqual(transaction.rollback.mock.callCount(), 1);
    failWith(Object.assign(new Error('Timeout'), { code: 'ETIMEOUT' }));
    await assert.rejects(north.handleContent(contentOf([write]), metadata), { message: 'Timeout', forceRetry: true });
  });

  it('should close its connections when it stops', async () => {
    await north.connect();
    await north.handleContent(contentOf([write]), metadata);
    await north.disconnect();
    assert.strictEqual(pool.close.mock.callCount(), 1);
  });

  it('should test the connection and check the certificate of the server', async () => {
    const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
    answer = text => ({ recordsets: [[text.includes('@@VERSION') ? { version: 'SQL Server 2022' } : { table_count: 2 }]] });
    assert.deepStrictEqual(await north.testConnection(), {
      items: [
        { key: 'Version', value: 'SQL Server 2022' },
        { key: 'Tables', value: '2' }
      ]
    });
    assert.strictEqual(north.getServerIdentityTrustStatus(identity), 'unknown');
    // Without encryption, the server presents no certificate
    assert.strictEqual(await north.retrieveServerIdentity(), null);
  });
});
