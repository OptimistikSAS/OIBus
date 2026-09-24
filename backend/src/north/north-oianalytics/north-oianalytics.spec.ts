import { describe, it, before, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { ReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { PassThrough } from 'node:stream';
import testData from '../../tests/utils/test-data';
import { mockModule, reloadModule, buildNorthEntity, assertContains } from '../../tests/utils/test-utils';
import CacheServiceMock from '../../tests/__mocks__/service/cache/cache-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import CertificateRepositoryMock from '../../tests/__mocks__/repository/config/certificate-repository.mock';
import OIAnalyticsRegistrationRepositoryMock from '../../tests/__mocks__/repository/config/oianalytics-registration-repository.mock';
import { createMockResponse } from '../../tests/__mocks__/undici.mock';
import type { ReqOptions } from '../../service/http-request.utils';
import type { NorthOIAnalyticsSettings } from '../../../shared/model/north-settings.model';
import type NorthOIAnalyticsClass from './north-oianalytics';
import type CertificateRepository from '../../repository/config/certificate.repository';
import type OIAnalyticsRegistrationRepository from '../../repository/config/oianalytics-registration.repository';
import { readErrorBody } from '../../service/http-request.utils';

const nodeRequire = createRequire(import.meta.url);

describe('NorthOIAnalytics', () => {
  let NorthOIAnalytics: typeof NorthOIAnalyticsClass;
  let north: NorthOIAnalyticsClass;

  const logger = new PinoLogger();
  const cacheService = new CacheServiceMock();
  const certificateRepository = new CertificateRepositoryMock() as unknown as CertificateRepository;
  const oIAnalyticsRegistrationRepository = new OIAnalyticsRegistrationRepositoryMock() as unknown as OIAnalyticsRegistrationRepository;

  // Real streams — gzipStream() now wires the source into the gzip Transform via
  // pipeline(), which needs genuine stream objects (not plain fake objects with a mocked
  // .pipe()) to work. Fresh instances are created per test in beforeEach() since pipeline()
  // actually attaches listeners/consumes these, so they can't safely be reused across tests.
  let mockGzipStream: PassThrough;
  let mockReadStream: ReadStream;

  const httpRequestMock = mock.fn(async (_url: URL, _options: ReqOptions) => createMockResponse(200));

  const buildHttpOptionsMock = mock.fn(async () => ({
    headers: { 'custom-header': 'val' },
    auth: { type: 'basic' },
    timeout: 30000
  }));
  const getHostMock = mock.fn(() => 'https://mock-host');
  const getUrlMock = mock.fn((endpoint: string, host: string) => new URL(endpoint, host));
  const testOIAnalyticsConnectionMock = mock.fn(async () => undefined);

  const createGzipMock = mock.fn(() => mockGzipStream);
  const gzipSyncMock = mock.fn(() => Buffer.from('gzipped-content'));

  const httpRequestExports = {
    __esModule: true,
    readErrorBody,
    HTTPRequest: httpRequestMock,
    retryableHttpStatusCodes: [429, 500, 502, 503, 504]
  };

  const utilsOIAnalyticsExports = {
    __esModule: true,
    buildHttpOptions: buildHttpOptionsMock,
    getHost: getHostMock,
    getUrl: getUrlMock,
    testOIAnalyticsConnection: testOIAnalyticsConnectionMock
  };

  let configuration: ReturnType<typeof buildNorthEntity<NorthOIAnalyticsSettings>>;

  before(() => {
    mockModule(nodeRequire, '../../service/http-request.utils', httpRequestExports);
    mockModule(nodeRequire, '../../service/utils-oianalytics', utilsOIAnalyticsExports);
    mockModule(nodeRequire, 'node:fs', { __esModule: true });
    mockModule(nodeRequire, '../../service/cache/cache.service', {
      __esModule: true,
      default: function () {
        return cacheService;
      }
    });
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => logger) },
      default: class {}
    });

    NorthOIAnalytics = reloadModule<{ default: typeof NorthOIAnalyticsClass }>(nodeRequire, './north-oianalytics').default;
  });

  beforeEach(() => {
    logger.trace.mock.resetCalls();
    logger.debug.mock.resetCalls();
    logger.info.mock.resetCalls();
    logger.warn.mock.resetCalls();
    logger.error.mock.resetCalls();
    httpRequestMock.mock.resetCalls();
    buildHttpOptionsMock.mock.resetCalls();
    getHostMock.mock.resetCalls();
    getUrlMock.mock.resetCalls();
    testOIAnalyticsConnectionMock.mock.resetCalls();
    createGzipMock.mock.resetCalls();
    gzipSyncMock.mock.resetCalls();
    (oIAnalyticsRegistrationRepository as unknown as OIAnalyticsRegistrationRepositoryMock).get.mock.resetCalls();

    mockGzipStream = new PassThrough();
    mockReadStream = new PassThrough() as unknown as ReadStream;

    // node:zlib is a built-in module and cannot be patched via mockModule; use mock.method instead
    mock.method(zlib, 'createGzip', createGzipMock as unknown as typeof zlib.createGzip);
    mock.method(zlib, 'gzipSync', gzipSyncMock as unknown as typeof zlib.gzipSync);

    buildHttpOptionsMock.mock.mockImplementation(async () => ({
      headers: { 'custom-header': 'val' },
      auth: { type: 'basic' },
      timeout: 30000
    }));
    getHostMock.mock.mockImplementation(() => 'https://mock-host');
    getUrlMock.mock.mockImplementation((endpoint: string, host: string) => new URL(endpoint, host));
    httpRequestMock.mock.mockImplementation(async (_url: URL, _options: ReqOptions) => createMockResponse(200));
    (oIAnalyticsRegistrationRepository as unknown as OIAnalyticsRegistrationRepositoryMock).get.mock.mockImplementation(
      () => testData.oIAnalytics.registration.completed
    );

    configuration = buildNorthEntity<NorthOIAnalyticsSettings>('oianalytics', {
      useOiaModule: false,
      timeout: 30,
      compress: false,
      specificSettings: {
        host: 'https://mock-host',
        acceptUnauthorized: true,
        authentication: 'basic',
        accessKey: 'user',
        secretKey: 'pass',
        useProxy: false
      }
    });

    north = new NorthOIAnalytics(configuration, cacheService, certificateRepository, oIAnalyticsRegistrationRepository);
  });

  afterEach(() => {
    mock.restoreAll();
    cacheService.cacheSizeEventEmitter.removeAllListeners();
  });

  it('should properly call test utils function', async () => {
    await north.testConnection();

    assert.strictEqual(testOIAnalyticsConnectionMock.mock.calls.length, 1);
    assert.deepStrictEqual(testOIAnalyticsConnectionMock.mock.calls[0].arguments, [
      configuration.settings.useOiaModule,
      testData.oIAnalytics.registration.completed,
      configuration.settings.specificSettings,
      configuration.settings.timeout * 1000,
      certificateRepository,
      false
    ]);
  });

  it('should return correct types', () => {
    assert.deepStrictEqual(north.supportedTypes(), ['any', 'time-values', 'oianalytics']);
  });

  describe('handleValues (time-values/oianalytics)', () => {
    const timeValuesMetadata = {
      contentFile: 'file.json',
      contentSize: 100,
      numberOfElement: 2,
      createdAt: '2020-02-02T02:02:02.222Z',
      contentType: 'time-values'
    };
    const oianalyticsMetadata = { ...timeValuesMetadata, contentType: 'oianalytics' };
    const timeValues = [
      { pointId: 'ref1', timestamp: '2020-01-01T00:00:00.000Z', data: { value: 1.5, quality: 'good' } },
      { pointId: 'ref2', timestamp: '2020-01-01T00:01:00.000Z', data: { value: null } }
    ];
    const compactTimeValues = {
      timestamps: ['2020-01-01T00:00:00.000Z', '2020-01-01T00:01:00.000Z'],
      values: [1.5, null],
      references: ['ref1', 'ref2']
    };

    const fileStreamOf = (content: string): ReadStream => Readable.from([Buffer.from(content)]) as unknown as ReadStream;
    const readBody = async (body: unknown): Promise<string> => {
      const chunks: Array<Buffer> = [];
      for await (const chunk of body as AsyncIterable<Buffer>) {
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks).toString('utf8');
    };

    it('should convert time values into the compact format and send them without compression', async () => {
      await north.handleContent(fileStreamOf(JSON.stringify(timeValues)), timeValuesMetadata);

      assert.strictEqual(createGzipMock.mock.calls.length, 0);

      assert.strictEqual(httpRequestMock.mock.calls.length, 1);
      const [url, options] = httpRequestMock.mock.calls[0].arguments as [URL, ReqOptions];
      assert.strictEqual(url.pathname, '/api/oianalytics/oibus/time-values/compact');
      assert.deepStrictEqual(JSON.parse(await readBody(options.body)), compactTimeValues);
      assertContains(options.headers as Record<string, unknown>, { 'Content-Type': 'application/json' });
      assert.strictEqual(options.query, undefined);
    });

    it('should stream compact oianalytics content as is', async () => {
      const content = `  ${JSON.stringify(compactTimeValues)}`;
      const fileStream = fileStreamOf(content);

      await north.handleContent(fileStream, oianalyticsMetadata);

      const [url, options] = httpRequestMock.mock.calls[0].arguments as [URL, ReqOptions];
      assert.strictEqual(url.pathname, '/api/oianalytics/oibus/time-values/compact');
      // The file stream itself is sent (not buffered), and the peeked chunk is not lost
      assert.strictEqual(options.body, fileStream);
      assert.strictEqual(await readBody(options.body), content);
    });

    it('should convert legacy array oianalytics content into the compact format', async () => {
      const legacy = timeValues.map(timeValue => ({
        pointId: timeValue.pointId,
        timestamp: timeValue.timestamp,
        data: { value: timeValue.data.value }
      }));

      await north.handleContent(fileStreamOf(`\n${JSON.stringify(legacy)}`), oianalyticsMetadata);

      const [, options] = httpRequestMock.mock.calls[0].arguments as [URL, ReqOptions];
      assert.deepStrictEqual(JSON.parse(await readBody(options.body)), compactTimeValues);
    });

    it('should stream empty oianalytics content as is', async () => {
      const fileStream = fileStreamOf('');
      await north.handleContent(fileStream, oianalyticsMetadata);

      const [, options] = httpRequestMock.mock.calls[0].arguments as [URL, ReqOptions];
      assert.strictEqual(options.body, fileStream);
    });

    it('should reject when the oianalytics content cannot be read', async () => {
      const fileStream = new PassThrough() as unknown as ReadStream;
      const promise = north.handleContent(fileStream, oianalyticsMetadata);
      fileStream.destroy(new Error('read error'));

      await assert.rejects(promise, /read error/);
      assert.strictEqual(httpRequestMock.mock.calls.length, 0);
    });

    it('should wait for data before peeking oianalytics content', async () => {
      const fileStream = new PassThrough() as unknown as ReadStream;
      const promise = north.handleContent(fileStream, oianalyticsMetadata);
      // Let the peek subscribe before any data is available
      await new Promise(resolve => setImmediate(resolve));
      (fileStream as unknown as PassThrough).end(JSON.stringify(compactTimeValues));
      await promise;

      const [, options] = httpRequestMock.mock.calls[0].arguments as [URL, ReqOptions];
      assert.deepStrictEqual(JSON.parse(await readBody(options.body)), compactTimeValues);
    });

    it('should send values with compression if enabled', async () => {
      north['connector'].settings.compress = true;

      await north.handleContent(fileStreamOf(JSON.stringify(timeValues)), timeValuesMetadata);

      // the body is piped through createGzip — no synchronous gzip
      assert.strictEqual(createGzipMock.mock.calls.length, 1);
      assert.strictEqual(gzipSyncMock.mock.calls.length, 0);

      assert.strictEqual(httpRequestMock.mock.calls.length, 1);
      const [url, options] = httpRequestMock.mock.calls[0].arguments as [URL, ReqOptions];
      assert.strictEqual(url.pathname, '/api/oianalytics/oibus/time-values/compact/compressed');
      assertContains(options, { body: mockGzipStream });
      assert.deepStrictEqual(JSON.parse(await readBody(mockGzipStream)), compactTimeValues);
    });

    it('should throw an error when time values content is not valid JSON', async () => {
      await assert.rejects(async () => north.handleContent(fileStreamOf('not json'), timeValuesMetadata), SyntaxError);
      assert.strictEqual(httpRequestMock.mock.calls.length, 0);
    });

    it('should throw OIBusError on fetch failure', async () => {
      httpRequestMock.mock.mockImplementation(async (_url: URL, _options: ReqOptions) => {
        throw new Error('Network Error');
      });
      await assert.rejects(
        async () => north.handleContent(fileStreamOf(JSON.stringify(timeValues)), timeValuesMetadata),
        /Fail to reach values endpoint/
      );
    });

    it('should throw OIBusError on non-ok response', async () => {
      httpRequestMock.mock.mockImplementation(async (_url: URL, _options: ReqOptions) => createMockResponse(500, 'Internal Server Error'));
      await assert.rejects(
        async () => north.handleContent(fileStreamOf(JSON.stringify(timeValues)), timeValuesMetadata),
        /Error 500: Internal Server Error/
      );
    });
  });

  it('should resolve without doing anything for an unsupported content type', async () => {
    await north.handleContent(mockReadStream, {
      contentFile: 'file.bin',
      contentSize: 10,
      numberOfElement: 1,
      createdAt: '2020-02-02T02:02:02.222Z',
      contentType: 'opcua'
    });

    assert.strictEqual(httpRequestMock.mock.calls.length, 0);
  });

  describe('handleFile (any)', () => {
    const metadata = {
      contentFile: 'test-file.txt',
      contentSize: 100,
      numberOfElement: 1,
      createdAt: 'date',
      contentType: 'any'
    };

    it('should upload file using multipart stream', async () => {
      mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });

      await north.handleContent(mockReadStream, metadata);

      assert.strictEqual(httpRequestMock.mock.calls.length, 1);
      const [url, options] = httpRequestMock.mock.calls[0].arguments as [URL, ReqOptions];
      assert.strictEqual(url.pathname, '/api/oianalytics/oibus/file');
      assert.strictEqual(options.query, undefined);
      assert.ok((options.headers as Record<string, string>)['content-type'].startsWith('multipart/form-data; boundary=OIBusBoundary'));

      mock.timers.reset();
    });

    it('should compress file if enabled and not .gz', async () => {
      north['connector'].settings.compress = true;

      await north.handleContent(mockReadStream, metadata);

      assert.strictEqual(createGzipMock.mock.calls.length, 1);
      assert.deepStrictEqual(createGzipMock.mock.calls[0].arguments, [{ level: 9 }]);

      assert.strictEqual(httpRequestMock.mock.calls.length, 1);
      const [url, options] = httpRequestMock.mock.calls[0].arguments as [URL, ReqOptions];
      assert.strictEqual(url.pathname, '/api/oianalytics/oibus/file');
      assert.ok((options.headers as Record<string, string>)['content-type'].startsWith('multipart/form-data; boundary=OIBusBoundary'));
    });

    it('should NOT compress file if enabled but already .gz', async () => {
      north['connector'].settings.compress = true;
      const gzMetadata = { ...metadata, contentFile: 'archive.tar.gz' };

      await north.handleContent(mockReadStream, gzMetadata);

      assert.strictEqual(createGzipMock.mock.calls.length, 0);

      assert.strictEqual(httpRequestMock.mock.calls.length, 1);
      const [url] = httpRequestMock.mock.calls[0].arguments as [URL, ReqOptions];
      assert.strictEqual(url.pathname, '/api/oianalytics/oibus/file');
    });

    it('should throw OIBusError on fetch failure', async () => {
      httpRequestMock.mock.mockImplementation(async (_url: URL, _options: ReqOptions) => {
        throw new Error('Network Error');
      });
      await assert.rejects(async () => north.handleContent(mockReadStream, metadata), /Fail to reach file endpoint/);
    });

    it('should throw OIBusError on non-ok response', async () => {
      httpRequestMock.mock.mockImplementation(async (_url: URL, _options: ReqOptions) => createMockResponse(400, 'Bad Request'));
      await assert.rejects(async () => north.handleContent(mockReadStream, metadata), /Error 400: Bad Request/);
    });

    it('should actually stream the file content through the multipart generator', async () => {
      // mockReadStream never gets iterated by the mocked HTTPRequest, so the multipart
      // async-generator body is never driven. Use a real async-iterable stream here and
      // manually drain the resulting body to force the generator to run to completion.
      const realFileStream = Readable.from([Buffer.from('chunk-a'), Buffer.from('chunk-b')]) as unknown as ReadStream;

      await north.handleContent(realFileStream, { ...metadata, contentFile: 'real-file.txt' });

      assert.strictEqual(httpRequestMock.mock.calls.length, 1);
      const [, options] = httpRequestMock.mock.calls[0].arguments as [URL, ReqOptions];
      const chunks: Array<Buffer> = [];
      for await (const chunk of options.body as AsyncIterable<Buffer>) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const full = Buffer.concat(chunks).toString();
      assert.ok(full.includes('chunk-a'));
      assert.ok(full.includes('chunk-b'));
    });

    it('should produce a valid multipart body even for an empty file stream', async () => {
      const emptyFileStream = Readable.from([]) as unknown as ReadStream;

      await north.handleContent(emptyFileStream, { ...metadata, contentFile: 'empty-file.txt' });

      const [, options] = httpRequestMock.mock.calls[0].arguments as [URL, ReqOptions];
      const chunks: Array<Buffer> = [];
      for await (const chunk of options.body as AsyncIterable<Buffer>) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const full = Buffer.concat(chunks).toString();
      assert.ok(full.includes('Content-Disposition'));
      assert.ok(full.includes('--\r\n'));
    });
  });
});
