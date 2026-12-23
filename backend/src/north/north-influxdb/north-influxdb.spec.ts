import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { NorthInfluxDBSettings, NorthInfluxDBSettingsConnectionSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type { OIBusError } from '../../model/engine.model';
import type CertificateService from '../../service/certificate.service';
import type * as HttpRequestUtils from '../../service/http-request.utils';
import { createCacheServiceMock } from '../../tests/__mocks__/service/cache/cache-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { createMockResponse } from '../../tests/__mocks__/undici.mock';
import { createTestCertificate } from '../../tests/utils/certificate-utils';
import testData from '../../tests/utils/test-data';
import { buildNorthEntity, createMock, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type NorthInfluxDBClass from './north-influxdb';

const nodeRequire = require;

const metadata: CacheMetadata = { contentFile: 'points.json', contentSize: 0, numberOfElement: 0, createdAt: '', contentType: 'influxdb' };
const v1: NorthInfluxDBSettingsConnectionSettings = {
  version: '1',
  certificateValidation: 'standard',
  host: 'influx',
  port: 8086,
  protocol: 'http',
  database: 'db',
  username: 'user',
  password: 'password'
};
const v2: NorthInfluxDBSettingsConnectionSettings = {
  version: '2',
  certificateValidation: 'standard',
  url: 'https://influx:8086/',
  token: 'token',
  organisation: 'org',
  bucket: 'my bucket'
};
const v3: NorthInfluxDBSettingsConnectionSettings = {
  version: '3',
  certificateValidation: 'standard',
  url: 'http://influx:8181/base',
  token: 'token',
  database: 'db'
};

const content = (count = 1) =>
  Readable.from(
    JSON.stringify(
      Array.from({ length: count }, () => ({ measurement: 'm', tags: { a: 'b' }, fields: { v: 1 }, timestamp: '2023-11-14T22:13:20.000Z' }))
    )
  );
const LINE = 'm,a=b v=1 1700000000000';

describe('NorthInfluxDB', () => {
  let NorthInfluxDB: typeof NorthInfluxDBClass;
  let north: NorthInfluxDBClass;
  let HTTPRequest: Mock<typeof HttpRequestUtils.HTTPRequest>;
  let certificateService: Mocked<CertificateService>;
  const httpRequestExports: typeof HttpRequestUtils = { ...nodeRequire('../../service/http-request.utils') };

  const createNorth = (connectionSettings: NorthInfluxDBSettingsConnectionSettings) => {
    north = new NorthInfluxDB(
      buildNorthEntity<NorthInfluxDBSettings>('influxdb', { connectionSettings, requestTimeout: 15000 }),
      createCacheServiceMock(),
      certificateService
    );
  };

  before(() => {
    mockModule(nodeRequire, '../../service/http-request.utils', httpRequestExports);
    // No transformation here: don't pay for loading every transformer
    mockModule(nodeRequire, '../../service/transformer.service', {});
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => new PinoLogger() },
      default: class {}
    });
    NorthInfluxDB = reloadModule<{ default: typeof NorthInfluxDBClass }>(nodeRequire, './north-influxdb').default;
  });

  beforeEach(() => {
    HTTPRequest = mock.fn(async () => createMockResponse(204));
    httpRequestExports.HTTPRequest = HTTPRequest;
    certificateService = createMock<CertificateService>();
    createNorth(v1);
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should only support the InfluxDB points', () => {
    assert.deepStrictEqual(north.supportedTypes(), ['influxdb']);
  });

  it('should write the points in a database of InfluxDB 1', async () => {
    await north.handleContent(content(), metadata);

    const [url, options] = HTTPRequest.mock.calls[0].arguments;
    assert.strictEqual(url, 'http://influx:8086/write');
    const { tls: _tls, ...request } = options!;
    assert.deepStrictEqual(request, {
      method: 'POST',
      body: LINE,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      query: { db: 'db', precision: 'ms' },
      auth: { type: 'basic', username: 'user', password: 'password' },
      timeout: 15000
    });
  });

  it('should write without credentials, on an IPv6 host', async () => {
    createNorth({ ...v1, host: '::1', username: null, password: null });
    await north.handleContent(content(), metadata);

    const [url, options] = HTTPRequest.mock.calls[0].arguments;
    assert.strictEqual(url, 'http://[::1]:8086/write');
    assert.strictEqual(options?.auth, undefined);
  });

  it('should write the points in a bucket of InfluxDB 2', async () => {
    createNorth(v2);
    await north.handleContent(content(), metadata);

    const [url, options] = HTTPRequest.mock.calls[0].arguments;
    assert.strictEqual(url, 'https://influx:8086/api/v2/write');
    assert.deepStrictEqual(options?.query, { org: 'org', bucket: 'my bucket', precision: 'ms' });
    assert.deepStrictEqual(options?.auth, { type: 'bearer', token: 'token' });
  });

  it('should write the points in a database of InfluxDB 3, without token when there is none', async () => {
    createNorth({ ...v3, token: null });
    await north.handleContent(content(), metadata);

    const [url, options] = HTTPRequest.mock.calls[0].arguments;
    assert.strictEqual(url, 'http://influx:8181/base/api/v2/write');
    assert.deepStrictEqual(options?.query, { bucket: 'db', precision: 'ms' });
    assert.strictEqual(options?.auth, undefined);
  });

  it('should send as many requests as needed, and none without point', async () => {
    await north.handleContent(content(0), metadata);
    assert.strictEqual(HTTPRequest.mock.callCount(), 0);

    await north.handleContent(content(10001), metadata);
    assert.strictEqual(HTTPRequest.mock.callCount(), 2);
    assert.strictEqual(HTTPRequest.mock.calls[1].arguments[1]?.body, LINE);
  });

  it('should keep the content until the server can be reached', async () => {
    HTTPRequest.mock.mockImplementation(async () => {
      throw new Error('connect ECONNREFUSED');
    });
    await assert.rejects(north.handleContent(content(), metadata), (error: OIBusError) => {
      assert.strictEqual(error.message, 'Failed to reach InfluxDB at http://influx:8086: connect ECONNREFUSED');
      assert.strictEqual(error.forceRetry, true);
      return true;
    });
  });

  it('should keep the content when the server can not write for now, and not when it refuses the points', async () => {
    for (const [statusCode, forceRetry] of [
      [401, true],
      [404, true],
      [429, true],
      [503, true],
      [400, false],
      [413, false],
      [422, false]
    ] as const) {
      HTTPRequest.mock.mockImplementation(async () => createMockResponse(statusCode, 'reason'));
      await assert.rejects(north.handleContent(content(), metadata), (error: OIBusError) => {
        assert.strictEqual(error.message, `InfluxDB refused the points with status code ${statusCode}: reason`);
        assert.strictEqual(error.forceRetry, forceRetry);
        return true;
      });
    }
  });

  it('should not send a content which is not made of points', async () => {
    await assert.rejects(north.handleContent(Readable.from('[{}]'), metadata), /the measurement is missing/);
    assert.strictEqual(HTTPRequest.mock.callCount(), 0);
  });

  it('should test the connection with an empty write', async () => {
    HTTPRequest.mock.mockImplementation(async () => createMockResponse(204, undefined, { 'x-influxdb-version': '1.8.10' }));
    assert.deepStrictEqual(await north.testConnection(), {
      items: [
        { key: 'Version', value: '1.8.10' },
        { key: 'URL', value: 'http://influx:8086' },
        { key: 'Database', value: 'db' }
      ]
    });
    assert.strictEqual(HTTPRequest.mock.calls[0].arguments[0], 'http://influx:8086/write');
    assert.strictEqual(HTTPRequest.mock.calls[0].arguments[1]?.body, '');

    createNorth(v2);
    assert.deepStrictEqual((await north.testConnection()).items.at(-1), { key: 'Bucket', value: 'my bucket' });
  });

  it('should test the connection to InfluxDB 3 without writing, which would create the database', async () => {
    createNorth(v3);
    HTTPRequest.mock.mockImplementation(async () => createMockResponse(200, {}));
    assert.deepStrictEqual(await north.testConnection(), {
      items: [
        { key: 'URL', value: 'http://influx:8181/base' },
        { key: 'Database', value: 'db' }
      ]
    });
    const [url, options] = HTTPRequest.mock.calls[0].arguments;
    assert.strictEqual(url, 'http://influx:8181/base/ping');
    assert.strictEqual(options?.method, 'GET');
  });

  it('should tell why the connection test fails', async () => {
    HTTPRequest.mock.mockImplementation(async () => createMockResponse(404, 'database not found'));
    await assert.rejects(north.testConnection(), {
      message: 'InfluxDB v1 at http://influx:8086 answered with status code 404: database not found'
    });
    HTTPRequest.mock.mockImplementation(async () => {
      throw new Error('timeout');
    });
    await assert.rejects(north.testConnection(), { message: 'Could not connect to InfluxDB v1 at http://influx:8086. timeout' });
  });

  it('should validate the certificate of the server against the trusted certificate of the store', async () => {
    const pem = (await createTestCertificate('CA', { ca: true })).certificate;
    certificateService.getTrustedCertificate.mock.mockImplementation(() => ({ ...testData.certificates.list[0], certificate: pem }));
    createNorth({ ...v2, certificateValidation: 'trusted', trustedCertificateId: 'trustedId' });

    await north.testConnection();

    assert.deepStrictEqual(HTTPRequest.mock.calls[0].arguments[1]?.tls?.ca, [pem]);
  });

  it('should keep the certificate of a server which does not validate as pending', async () => {
    createNorth(v2);
    const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
    HTTPRequest.mock.mockImplementation(async () => {
      throw new Error('fetch failed', { cause: Object.assign(new Error('expired'), { code: 'CERT_HAS_EXPIRED' }) });
    });
    mock.method(north['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);

    await assert.rejects(north.handleContent(content(), metadata), /The server presents the certificate AB:CD, which is not trusted/);
    assert.deepStrictEqual(north.getPendingServerIdentity(), { identity, status: 'unknown' });
    assert.deepStrictEqual(await north.retrieveServerIdentity(), identity);
    assert.strictEqual(north.getServerIdentityTrustStatus(identity), 'unknown');
  });
});
