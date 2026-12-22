import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { PeerCertificate } from 'node:tls';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { SouthRestItemSettings, SouthRestSettings } from '../../../shared/model/connector/south-settings.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import type * as HttpRequestUtils from '../../service/http-request.utils';
import type { ReqOptions, ReqResponse } from '../../service/http-request.utils';
import type * as Utils from '../../service/utils';
import { SERVER_REVOKED_ERROR_CODE } from '../../service/utils-server-identity';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { createMockResponse } from '../../tests/__mocks__/undici.mock';
import { createTestCertificate } from '../../tests/utils/certificate-utils';
import testData from '../../tests/utils/test-data';
import { assertContains, createMock, type Mocked, mockModule, reloadModule, seq } from '../../tests/utils/test-utils';
import type * as SouthRestModule from './south-rest';

const nodeRequire = require;

const { DATE_1, DATE_2 } = testData.constants.dates;

const createConfiguration = (): SouthConnectorEntity<SouthRestSettings, SouthRestItemSettings> => ({
  id: 'south-rest',
  name: 'REST',
  type: 'rest',
  description: 'Rest connector',
  enabled: true,
  settings: {
    host: 'https://api.example.com/',
    certificateValidation: 'standard',
    trustedCertificateId: null,
    authentication: {
      type: 'basic',
      username: 'rest-user',
      password: 'rest-password',
      token: 'bearer-token'
    },
    test: { endpoint: '/health', method: 'GET', successCode: 200 },
    timeout: 15,
    proxy: {
      enabled: false
    }
  },
  groups: [],
  items: [],
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: ''
});

const createItem = (overrides?: Partial<SouthRestItemSettings>): SouthConnectorItemEntity<SouthRestItemSettings> => ({
  id: 'item-1',
  name: 'Test Item',
  description: null,
  enabled: true,
  scanMode: testData.scanMode.list[0],
  group: null,
  maxReadInterval: 900,
  readDelay: 5,
  startTimeOffset: 10,
  endTimeOffset: null,
  recoveryStrategy: null,
  emptyIntervalStrategy: null,
  cachingStrategy: null,
  thresholdType: null,
  threshold: null,
  rangeLow: null,
  rangeHigh: null,
  maxCachingInterval: null,
  settings: {
    endpoint: '/data',
    method: 'GET',
    returnType: 'body',
    queryParams: [],
    headers: [],
    trackingInstant: { trackInstant: false },
    ...overrides
  },
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: ''
});

describe('SouthRestAPI connector', () => {
  let SouthRest: typeof SouthRestModule.default;
  let getContentDispositionFilename: typeof SouthRestModule.getContentDispositionFilename;
  let south: SouthRestModule.default;

  let logger: PinoLogger;
  let addContentCallback: Mock<ConstructorParameters<typeof SouthRestModule.default>[1]>;
  let HTTPRequest: Mock<(url: URL, options?: ReqOptions) => Promise<ReqResponse>>;
  let certificateService: Mocked<CertificateService>;
  // A real cache folder: the files downloaded by the connector are written in its tmp folder
  let cacheFolder: string;
  let tmpFolder: string;

  const httpRequestExports: Record<string, unknown> = {
    ...(nodeRequire('../../service/http-request.utils') as typeof HttpRequestUtils)
  };

  const realUtils: typeof Utils = nodeRequire('../../service/utils');
  const createUtilsMocks = () => ({
    convertDateTimeToInstant: mock.fn((value: unknown) => {
      if (value === '2024-01-01') return DATE_1;
      if (value === '2024-01-02') return DATE_2;
      return 0;
    }),
    formatInstant: mock.fn((instant: string) => instant),
    generateRandomId: mock.fn(() => 'random-id'),
    sanitizeFilename: mock.fn((name: string) => name)
  });
  const utilsExports = { ...realUtils, ...createUtilsMocks() };

  before(() => {
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, '../../service/http-request.utils', httpRequestExports);
    mockModule(nodeRequire, '../../service/encryption.service', {
      encryptionService: new EncryptionServiceMock()
    });
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    const southRestModule = reloadModule<typeof SouthRestModule>(nodeRequire, './south-rest');
    SouthRest = southRestModule.default;
    getContentDispositionFilename = southRestModule.getContentDispositionFilename;
  });

  beforeEach(async () => {
    cacheFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-south-rest-'));
    tmpFolder = path.join(cacheFolder, 'tmp');
    await fs.mkdir(tmpFolder);
    logger = new PinoLogger();
    addContentCallback = mock.fn(async () => undefined);
    certificateService = createMock<CertificateService>({ getRevocationList: () => ({ findRevoked: () => null }) });
    HTTPRequest = mock.fn(async () => createMockResponse(200));
    httpRequestExports.HTTPRequest = HTTPRequest;
    Object.assign(utilsExports, createUtilsMocks());
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });

    south = createSouth(createConfiguration());
  });

  afterEach(async () => {
    mock.timers.reset();
    mock.restoreAll();
    await fs.rm(cacheFolder, { recursive: true, force: true });
  });

  const createSouth = (configuration: SouthConnectorEntity<SouthRestSettings, SouthRestItemSettings>) =>
    new SouthRest(configuration, addContentCallback, createMock<SouthCacheRepository>(), cacheFolder, certificateService);

  // Recreates the connector with its settings edited by `edit`, and returns its configuration
  const configure = (edit: (settings: SouthRestSettings) => void) => {
    const configuration = createConfiguration();
    edit(configuration.settings);
    south = createSouth(configuration);
    return configuration;
  };

  const respondWith = (...args: Parameters<typeof createMockResponse>) =>
    HTTPRequest.mock.mockImplementation(async () => createMockResponse(...args));

  const getRequestOptions = (index = 0): ReqOptions => HTTPRequest.mock.calls[index].arguments[1]!;

  // Responds with these bytes, as the server sent them
  const respondWithBytes = (bytes: Buffer, headers: Record<string, string>) =>
    respondWith(200, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, headers);

  // --------------------------------------------------------------------------
  // 1. Connection Testing
  // --------------------------------------------------------------------------

  it('should test connection successfully', async () => {
    respondWith(200, 'OK');
    await assert.doesNotReject(south.testConnection());
  });

  it('should fail test connection on HTTP error', async () => {
    respondWith(500, 'Server Error');
    await assert.rejects(
      south.testConnection(),
      new Error('HTTP request failed with status code 500, expected 200. Message: Server Error')
    );
  });

  it('should fail test connection on fetch error', async () => {
    HTTPRequest.mock.mockImplementation(async () => {
      throw new Error('http error');
    });
    await assert.rejects(south.testConnection(), new Error('Fetch error: http error'));
  });

  describe('with the certificate of the server', () => {
    const certificationAuthority = async (): Promise<string> => (await createTestCertificate('CA', { ca: true })).certificate;
    const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };

    it('should validate the certificate of the server with the standard validation', async () => {
      respondWith(200, 'OK');

      await south.testConnection();

      // the standard checks of Node.js (the host name), and the certificates revoked in the store refused
      const tlsTrust = getRequestOptions().tls!;
      assert.deepStrictEqual(Object.keys(tlsTrust), ['checkServerIdentity']);
      const presented = { fingerprint256: 'AB:CD', subject: { CN: 'server' }, subjectaltname: 'DNS:server' } as PeerCertificate;
      assert.strictEqual(tlsTrust.checkServerIdentity!('server', presented), undefined);
      assert.ok(tlsTrust.checkServerIdentity!('other', presented) instanceof Error);
      const findRevoked = mock.fn((_fingerprint: string) => ({ name: 'revoked' }));
      certificateService.getRevocationList.mock.mockImplementation(() => ({ findRevoked }));
      assert.strictEqual((tlsTrust.checkServerIdentity!('server', presented) as { code?: string }).code, SERVER_REVOKED_ERROR_CODE);
    });

    it('should validate the certificate of the server against the trusted certificate of the store', async () => {
      const pem = await certificationAuthority();
      certificateService.getTrustedCertificate.mock.mockImplementation(() => ({ ...testData.certificates.list[0], certificate: pem }));
      configure(settings => {
        settings.certificateValidation = 'trusted';
        settings.trustedCertificateId = 'trustedId';
      });
      respondWith(200, 'OK');

      await south.testConnection();

      assert.deepStrictEqual(getRequestOptions().tls!.ca, [pem]);
      assert.deepStrictEqual(certificateService.getTrustedCertificate.mock.calls[0].arguments, ['trustedId']);
    });

    it('should keep the certificate of a server which does not validate as pending, and tell how to trust it', async () => {
      HTTPRequest.mock.mockImplementation(async () => {
        throw new Error('fetch failed', {
          cause: Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
        });
      });
      mock.method(south['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);

      await assert.rejects(
        south.testConnection(),
        new Error(
          'Fetch error: The server presents the certificate AB:CD, which is not trusted: test the connection to review its identity and trust it'
        )
      );
      assert.deepStrictEqual(south.getPendingServerIdentity(), { identity, status: 'unknown' });
    });

    it('should not read the certificate of a server without TLS', async () => {
      configure(settings => {
        settings.host = 'http://api.example.com/';
      });

      assert.strictEqual(await south.retrieveServerIdentity(), null);
    });
  });

  // The endpoint is appended to the host: even a full URL is a path of the host
  for (const { endpoint, expected } of [
    { endpoint: 'https://other.example.com/data', expected: 'https://api.example.com/https://other.example.com/data' },
    { endpoint: '//other.example.com/data', expected: 'https://api.example.com/other.example.com/data' },
    { endpoint: '\\\\other.example.com/data', expected: 'https://api.example.com///other.example.com/data' },
    { endpoint: '/\\other.example.com/data', expected: 'https://api.example.com//other.example.com/data' },
    { endpoint: '@other.example.com/data', expected: 'https://api.example.com/@other.example.com/data' },
    { endpoint: '\t//other.example.com/data', expected: 'https://api.example.com///other.example.com/data' }
  ]) {
    it(`should send the requests to the configured host with the endpoint ${JSON.stringify(endpoint)}`, async () => {
      configure(settings => {
        settings.test.endpoint = endpoint;
      });

      await south.testConnection();
      await south.queryData(createItem({ endpoint }), DATE_1, DATE_2);

      assert.deepStrictEqual(
        HTTPRequest.mock.calls.map(call => call.arguments[0].toString()),
        [expected, expected]
      );
    });
  }

  it('should handle API Key authentication in query params', async () => {
    configure(settings => {
      settings.authentication.type = 'api-key';
      settings.authentication.apiKey = 'api_key';
      settings.authentication.apiValue = 'secret';
      settings.authentication.addTo = 'query-params';
      settings.test.method = 'POST';
      settings.test.body = 'body';
    });
    respondWith(200, 'OK');

    await south.testConnection();

    const url = HTTPRequest.mock.calls[0].arguments[0];
    assert.strictEqual(url.search, '');
    assert.deepStrictEqual(getRequestOptions().query, { api_key: 'secret' });
  });

  it('should query with the API key added to the query params of the endpoint and of the item, without logging it', async () => {
    configure(settings => {
      settings.authentication.type = 'api-key';
      settings.authentication.apiKey = 'api_key';
      settings.authentication.apiValue = 'secret';
      settings.authentication.addTo = 'query-params';
    });
    respondWith(200, { data: [] });

    await south.queryData(createItem({ endpoint: '/data?site=b', queryParams: [{ key: 'tag', value: 'a' }] }), DATE_1, DATE_2);

    const url = HTTPRequest.mock.calls[0].arguments[0];
    assert.strictEqual(url.toString(), 'https://api.example.com/data');
    assert.deepStrictEqual(getRequestOptions().query, { tag: 'a', site: 'b', api_key: 'secret' });
    assert.strictEqual(logger.info.mock.calls.length, 1);
    assert.ok(!JSON.stringify(logger.info.mock.calls[0].arguments).includes('secret'));
  });

  // --------------------------------------------------------------------------
  // 2. Query Data Logic (queryData)
  // --------------------------------------------------------------------------

  it('should analyze the time variables of the query params, the headers and the body of a request with a body', () => {
    const usage = { usesStartTime: true, usesEndTime: false, hasInlineOffset: true };
    const getUsage = mock.fn((_text: string) => usage);
    utilsExports.getQueryTimeVariablesUsage = getUsage;
    const item = createItem({
      method: 'POST',
      queryParams: [{ key: 'start', value: '@StartTime', dateTimeInput: { type: 'iso-string' } }],
      headers: [{ key: 'X-Window', value: "@StartTime.add(-1, 'day')", dateTimeInput: { type: 'iso-string' } }],
      body: { content: '{"to": "@EndTime"}', dateTimeInput: { type: 'iso-string' } }
    });

    assert.deepStrictEqual(south['getHistoryQueryTimeVariablesUsage'](item), usage);
    assert.deepStrictEqual(getUsage.mock.calls[0].arguments, ['@StartTime\n@StartTime.add(-1, \'day\')\n{"to": "@EndTime"}']);
  });

  it('should not analyze the body of a request that does not send one', () => {
    const getUsage = mock.fn((_text: string) => ({
      usesStartTime: true,
      usesEndTime: true,
      hasInlineOffset: false
    }));
    utilsExports.getQueryTimeVariablesUsage = getUsage;
    const item = createItem({
      method: 'GET',
      queryParams: [{ key: 'start', value: '@StartTime', dateTimeInput: { type: 'iso-string' } }],
      body: { content: '{"to": "@EndTime"}', dateTimeInput: { type: 'iso-string' } }
    });

    south['getHistoryQueryTimeVariablesUsage'](item);

    assert.deepStrictEqual(getUsage.mock.calls[0].arguments, ['@StartTime']);
  });

  it('should replace @StartTime and @EndTime in Query Params', async () => {
    const item = createItem({
      queryParams: [
        { key: 'start', value: '@StartTime', dateTimeInput: { type: 'iso-string' } },
        { key: 'end', value: '@EndTime', dateTimeInput: { type: 'iso-string' } }
      ]
    });
    utilsExports.formatInstant.mock.mockImplementation(
      seq(
        () => DATE_1,
        () => DATE_2
      )
    );
    respondWith(200, { data: [] });

    await south.queryData(item, DATE_1, DATE_2);

    assert.deepStrictEqual(getRequestOptions().query, { start: DATE_1, end: DATE_2 });
  });

  it('should turn a repeated query param key into an array instead of overwriting it', async () => {
    const item = createItem({
      queryParams: [
        { key: 'tag', value: 'a' },
        { key: 'tag', value: 'b' },
        { key: 'other', value: 'x' }
      ]
    });
    respondWith(200, { data: [] });

    await south.queryData(item, DATE_1, DATE_2);

    assert.deepStrictEqual(getRequestOptions().query, { tag: ['a', 'b'], other: 'x' });
  });

  it('should push additional values onto an already-converted array query param', async () => {
    const item = createItem({
      queryParams: [
        { key: 'tag', value: 'a' },
        { key: 'tag', value: 'b' },
        { key: 'tag', value: 'c' }
      ]
    });
    respondWith(200, { data: [] });

    await south.queryData(item, DATE_1, DATE_2);

    assert.deepStrictEqual(getRequestOptions().query, { tag: ['a', 'b', 'c'] });
  });

  it('should turn a repeated key into an array of substituted @StartTime/@EndTime values', async () => {
    const item = createItem({
      queryParams: [
        { key: 'tag', value: '@StartTime', dateTimeInput: { type: 'iso-string' } },
        { key: 'tag', value: '@EndTime', dateTimeInput: { type: 'iso-string' } }
      ]
    });
    utilsExports.formatInstant.mock.mockImplementation(
      seq(
        () => DATE_1,
        () => DATE_2
      )
    );
    respondWith(200, { data: [] });

    await south.queryData(item, DATE_1, DATE_2);

    assert.deepStrictEqual(getRequestOptions().query, { tag: [DATE_1, DATE_2] });
  });

  it('should apply an inline add() offset to @StartTime and @EndTime in Query Params', async () => {
    const item = createItem({
      queryParams: [
        { key: 'start', value: "@StartTime.add(-1, 'day')", dateTimeInput: { type: 'iso-string' } },
        { key: 'end', value: "@EndTime.add(1, 'day')", dateTimeInput: { type: 'iso-string' } }
      ]
    });
    respondWith(200, { data: [] });

    await south.queryData(item, DATE_1, DATE_2);

    assert.deepStrictEqual(getRequestOptions().query, {
      start: '2020-03-14T00:00:00.000Z',
      end: '2020-03-21T00:00:00.000Z'
    });
  });

  it('should replace @StartTime and @EndTime, plain and with an add() offset, when combined in the same field', async () => {
    const item = createItem({
      queryParams: [
        {
          key: 'range',
          value: "@StartTime|@EndTime|@StartTime.add(-2, 'hour')|@EndTime.add(2, 'hour')",
          dateTimeInput: { type: 'iso-string' }
        }
      ]
    });
    respondWith(200, { data: [] });

    await south.queryData(item, DATE_1, DATE_2);

    assert.deepStrictEqual(getRequestOptions().query, {
      range: `${DATE_1}|${DATE_2}|2020-03-14T22:00:00.000Z|2020-03-20T02:00:00.000Z`
    });
  });

  it('should replace @StartTime and @EndTime in Headers', async () => {
    const item = createItem({
      headers: [
        { key: 'X-Time-From', value: 'From @StartTime', dateTimeInput: { type: 'iso-string' } },
        { key: 'X-Time-To', value: 'From @EndTime', dateTimeInput: { type: 'iso-string' } }
      ]
    });
    utilsExports.formatInstant.mock.mockImplementation(
      seq(
        () => '2024-01-01',
        () => '2025-01-01'
      )
    );
    respondWith(200, {});

    await south.queryData(item, DATE_1, DATE_2);

    assertContains(getRequestOptions().headers as object, {
      'X-Time-From': 'From 2024-01-01',
      'X-Time-To': 'From 2025-01-01'
    });
  });

  it('should apply an inline add() offset to @StartTime and @EndTime in Headers', async () => {
    const item = createItem({
      headers: [
        {
          key: 'X-Window',
          value: "From @StartTime.add(-30, 'minute') to @EndTime.add(30, 'minute')",
          dateTimeInput: { type: 'iso-string' }
        }
      ]
    });
    respondWith(200, {});

    await south.queryData(item, DATE_1, DATE_2);

    assertContains(getRequestOptions().headers as object, {
      'X-Window': 'From 2020-03-14T23:30:00.000Z to 2020-03-20T00:30:00.000Z'
    });
  });

  it('should replace @StartTime and @EndTime in Body for POST requests', async () => {
    const item = createItem({
      method: 'POST',
      body: {
        content: '{"from": "@StartTime", "to": "@EndTime"}',
        dateTimeInput: { type: 'iso-string' }
      }
    });
    utilsExports.formatInstant.mock.mockImplementation(
      seq(
        () => 'START',
        () => 'END'
      )
    );
    respondWith(200, {});

    await south.queryData(item, DATE_1, DATE_2);

    const options = getRequestOptions();
    assert.strictEqual(options.body, '{"from": "START", "to": "END"}');
    assertContains(options.headers as object, { 'Content-Type': 'application/json' });
  });

  it('should apply an inline add() offset to @StartTime and @EndTime in Body for POST requests', async () => {
    const item = createItem({
      method: 'POST',
      body: {
        content: `{"from": "@StartTime.add(-1, 'day')", "to": "@EndTime.add(1, 'day')"}`,
        dateTimeInput: { type: 'iso-string' }
      }
    });
    respondWith(200, {});

    await south.queryData(item, DATE_1, DATE_2);

    assert.strictEqual(getRequestOptions().body, '{"from": "2020-03-14T00:00:00.000Z", "to": "2020-03-21T00:00:00.000Z"}');
  });

  it('should not replace @StartTime and @EndTime in Body for POST requests', async () => {
    const item = createItem({
      method: 'POST',
      body: {
        content: '{"from": "StartTime", "to": "EndTime"}'
      }
    });
    respondWith(200, {});

    await south.queryData(item, DATE_1, DATE_2);

    const options = getRequestOptions();
    assert.strictEqual(utilsExports.formatInstant.mock.calls.length, 0);
    assert.strictEqual(options.body, '{"from": "StartTime", "to": "EndTime"}');
    assertContains(options.headers as object, { 'Content-Type': 'application/json' });
  });

  it('should handle XML response types', async () => {
    const xmlContent = '<root>data</root>';
    respondWith(200, xmlContent, { 'content-type': 'application/xml' });

    const result = await south.queryData(createItem({ returnType: 'body' }), DATE_1, DATE_2);
    assert.strictEqual(result.filename, 'REST-Test Item-random-id.xml');
    assert.strictEqual(readFileSync(result.filePath, 'utf8'), xmlContent);
  });

  it('should download a file to the tmp folder, named after the content disposition (returnType = file)', async () => {
    respondWith(200, 'file', { 'content-disposition': 'attachment; filename="report.pdf"' });

    const result = await south.queryData(createItem({ returnType: 'file' }), DATE_1, DATE_2);

    assert.deepStrictEqual(result, {
      filename: 'report.pdf',
      filePath: path.resolve(tmpFolder, 'random-id'),
      maxInstant: null
    });
    assert.strictEqual(readFileSync(result.filePath!, 'utf8'), 'file');
  });

  describe('file name of a download', () => {
    it('should take the filename parameter, quoted or not, whatever its case', () => {
      assert.strictEqual(getContentDispositionFilename('attachment; filename=report.pdf'), 'report.pdf');
      assert.strictEqual(getContentDispositionFilename('attachment; FileName = "report.pdf" '), 'report.pdf');
      assert.strictEqual(getContentDispositionFilename('filename=report.pdf'), 'report.pdf');
    });

    it('should take a quoted filename without its closing quote as is', () => {
      assert.strictEqual(getContentDispositionFilename('attachment; filename="report.pdf'), 'report.pdf');
    });

    it('should unescape a quoted filename, which may contain a semicolon', () => {
      assert.strictEqual(getContentDispositionFilename('attachment; filename="a;b \\"c\\".pdf"; size=12'), 'a;b "c".pdf');
    });

    it('should decode the filename* parameter alone', () => {
      assert.strictEqual(getContentDispositionFilename("attachment; filename*=UTF-8''report.pdf"), 'report.pdf');
      assert.strictEqual(getContentDispositionFilename("attachment; filename*=UTF-8''rapport%20%C3%A9t%C3%A9.pdf"), 'rapport été.pdf');
    });

    it('should decode the filename* parameter with its charset and language', () => {
      assert.strictEqual(getContentDispositionFilename("attachment; filename*=iso-8859-1'fr'r%E9sum%E9.txt"), 'résumé.txt');
    });

    it('should take the filename* parameter before the filename one, in any order', () => {
      assert.strictEqual(getContentDispositionFilename(`attachment; filename="fallback.pdf"; filename*=UTF-8''report.pdf`), 'report.pdf');
      assert.strictEqual(getContentDispositionFilename(`attachment; filename*=UTF-8''report.pdf; filename="fallback.pdf"`), 'report.pdf');
    });

    it('should fall back to the filename parameter when the filename* one is invalid', () => {
      // An invalid percent-encoding, bytes invalid in the charset, an unknown charset, no charset separator, an empty name
      for (const extended of ["UTF-8''bad%ZZ.pdf", "UTF-8''bad%C3%28.pdf", "unknown''report.pdf", 'report.pdf', "UTF-8''"]) {
        assert.strictEqual(getContentDispositionFilename(`attachment; filename="fallback.pdf"; filename*=${extended}`), 'fallback.pdf');
      }
      assert.strictEqual(getContentDispositionFilename("attachment; filename*=UTF-8''bad%2.pdf"), null);
    });

    it('should not find a name without filename parameter', () => {
      assert.strictEqual(getContentDispositionFilename('attachment; name="report.pdf"'), null);
      assert.strictEqual(getContentDispositionFilename('inline'), null);
    });

    it('should name a download after the decoded and sanitized filename* parameter (returnType = file)', async () => {
      Object.assign(utilsExports, { sanitizeFilename: mock.fn(realUtils.sanitizeFilename) });
      respondWith(200, 'file', {
        'content-disposition': `attachment; filename="fallback.pdf"; filename*=UTF-8''rapport%20%C3%A9t%C3%A9.pdf`
      });

      const result = await south.queryData(createItem({ returnType: 'file' }), DATE_1, DATE_2);

      // The decoded name is "rapport été.pdf": the real sanitizeFilename replaces its space and accented letters
      assert.strictEqual(result.filename, 'rapport--t-.pdf');
    });

    it('should name a download after the item when the filename* parameter is invalid and alone (returnType = file)', async () => {
      respondWith(200, 'file', { 'content-disposition': "attachment; filename*=UTF-8''bad%ZZ.pdf" });

      const result = await south.queryData(createItem({ returnType: 'file' }), DATE_1, DATE_2);

      assert.strictEqual(result.filename, 'REST-Test Item-random-id');
    });
  });

  it('should download a file named after the item when the content disposition has no filename (returnType = file)', async () => {
    respondWith(200, 'file', { 'content-disposition': 'attachment; file="report.pdf"' });

    const result = await south.queryData(createItem({ returnType: 'file' }), DATE_1, DATE_2);

    assert.strictEqual(result.filename, 'REST-Test Item-random-id');
    assert.strictEqual(result.filePath, path.resolve(tmpFolder, 'random-id'));
    assert.strictEqual(readFileSync(result.filePath!, 'utf8'), 'file');
  });

  it('should download a file named after the item without content disposition (returnType = file)', async () => {
    respondWith(200, 'file', {});

    const result = await south.queryData(createItem({ returnType: 'file' }), DATE_1, DATE_2);

    assert.strictEqual(result.filename, 'REST-Test Item-random-id');
    assert.strictEqual(readFileSync(result.filePath!, 'utf8'), 'file');
  });

  it('should remove the partially downloaded file when the download fails (returnType = file)', async () => {
    const response = createMockResponse(200, undefined, { 'content-disposition': 'attachment; filename="report.pdf"' });
    let sent = false;
    Object.assign(response, {
      body: new Readable({
        read() {
          if (!sent) {
            sent = true;
            this.push(Buffer.from('partial'));
          } else {
            this.destroy(new Error('connection reset'));
          }
        }
      })
    });
    HTTPRequest.mock.mockImplementation(async () => response);

    await assert.rejects(south.queryData(createItem({ returnType: 'file' }), DATE_1, DATE_2), new Error('connection reset'));

    assert.deepStrictEqual(await fs.readdir(tmpFolder), []);
  });

  it('should keep the path of the host in the request URL', async () => {
    const configuration = configure(settings => {
      settings.host = 'https://api.example.com/base/';
    });
    respondWith(200, 'OK');

    await south.queryData(createItem({ endpoint: '/data' }), DATE_1, DATE_2);
    await south.testConnection();

    const urls = HTTPRequest.mock.calls.map(call => call.arguments[0].href);
    assert.deepStrictEqual(urls, [
      'https://api.example.com/base/data',
      `https://api.example.com/base/${configuration.settings.test.endpoint.replace(/^\/+/, '')}`
    ]);
  });

  it('should parse JSON string response manually if content-type is missing/text', async () => {
    const jsonString = '{"manual": "parse"}';
    respondWith(200, jsonString, { 'content-type': 'text/plain' });

    const result = await south.queryData(createItem(), DATE_1, DATE_2);
    assert.strictEqual(readFileSync(result.filePath, 'utf8'), jsonString);
    assert.strictEqual(result.filename, 'REST-Test Item-random-id.json');
  });

  it('should parse string response manually if content-type is missing/text', async () => {
    respondWith(200, '1', { 'content-type': 'text/plain' });

    const result = await south.queryData(createItem(), DATE_1, DATE_2);
    assert.strictEqual(readFileSync(result.filePath, 'utf8'), '1');
    assert.strictEqual(result.filename, 'REST-Test Item-random-id.json');
  });

  it('should return raw content if parse fails', async () => {
    respondWith(200, '{]', { 'content-type': 'text/plain' });

    const result = await south.queryData(createItem(), DATE_1, DATE_2);
    assert.strictEqual(readFileSync(result.filePath, 'utf8'), '{]');
    assert.strictEqual(result.filename, 'REST-Test Item-random-id');
  });

  describe('body of the response (returnType = body)', () => {
    const trackedItem = () =>
      createItem({ trackingInstant: { trackInstant: true, jsonPath: '$.items[*].date', dateTimeInput: { type: 'iso-string' } } });

    it('should download a JSON response without reading it when no instant is tracked', async () => {
      respondWith(200, '{"id": 1}', { 'content-type': 'application/json' });
      const readFile = mock.method(fs, 'readFile');

      const result = await south.queryData(createItem(), DATE_1, DATE_2);

      assert.deepStrictEqual(result, {
        filename: 'REST-Test Item-random-id.json',
        filePath: path.resolve(tmpFolder, 'random-id'),
        maxInstant: null
      });
      assert.strictEqual(readFileSync(result.filePath, 'utf8'), '{"id": 1}');
      assert.strictEqual(readFile.mock.calls.length, 0);
    });

    it('should download an XML response without reading it', async () => {
      respondWith(200, '<root/>', { 'content-type': 'text/xml' });
      const readFile = mock.method(fs, 'readFile');

      await south.queryData(trackedItem(), DATE_1, DATE_2);

      assert.strictEqual(readFile.mock.calls.length, 0);
    });

    it('should cache a JSON response with a large integer unchanged, and save no value', async () => {
      const json = '{ "id": 12345678901234567890, "items": [{ "date": "2024-01-02" }] }';
      respondWith(200, json, { 'content-type': 'application/json' });
      let cached: string | undefined;
      addContentCallback.mock.mockImplementation(async (_southId, content) => {
        assert.ok(content.type === 'file');
        cached = readFileSync(content.filePath!, 'utf8');
      });

      const result = await south.historyQuery([trackedItem()], DATE_1, DATE_2);

      assert.strictEqual(cached, json);
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], {
        type: 'file',
        filePath: path.resolve(tmpFolder, 'random-id'),
        filename: 'REST-Test Item-random-id.json'
      });
      // The tracked instant only: the response is not the value saved in the South cache
      assert.deepStrictEqual(result, { trackedInstant: DATE_2, value: null });
      assert.deepStrictEqual(await fs.readdir(tmpFolder), []);
    });

    it('should cache a body in ISO-8859-1 byte for byte, and parse it with its charset', async () => {
      const latin1 = Buffer.from('{ "label": "résumé", "items": [{ "date": "2024-01-02" }] }', 'latin1');
      respondWithBytes(latin1, { 'content-type': 'application/json; charset=ISO-8859-1' });
      let cached: Buffer | undefined;
      addContentCallback.mock.mockImplementation(async (_southId, content) => {
        assert.ok(content.type === 'file');
        cached = readFileSync(content.filePath!);
      });

      const result = await south.historyQuery([trackedItem()], DATE_1, DATE_2);

      assert.deepStrictEqual(cached, latin1);
      assert.deepStrictEqual(result, { trackedInstant: DATE_2, value: null });
    });

    it('should cache an XML document in ISO-8859-1 byte for byte', async () => {
      const latin1 = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><label>résumé</label>', 'latin1');
      respondWithBytes(latin1, { 'content-type': 'application/xml' });

      const result = await south.queryData(createItem(), DATE_1, DATE_2);

      assert.strictEqual(result.filename, 'REST-Test Item-random-id.xml');
      assert.deepStrictEqual(readFileSync(result.filePath), latin1);
    });

    it('should parse a JSON response starting with a byte order mark', async () => {
      respondWithBytes(Buffer.from('\uFEFF{ "items": [{ "date": "2024-01-02" }] }'), {
        'content-type': 'application/json; charset="utf-8"'
      });

      const result = await south.queryData(trackedItem(), DATE_1, DATE_2);

      assert.strictEqual(result.maxInstant, DATE_2);
    });

    it('should parse a response of an unknown charset as UTF-8', async () => {
      respondWith(200, '{ "items": [{ "date": "2024-01-02" }] }', { 'content-type': 'text/plain; charset=unknown' });

      const result = await south.queryData(trackedItem(), DATE_1, DATE_2);

      assert.strictEqual(result.filename, 'REST-Test Item-random-id.json');
      assert.strictEqual(result.maxInstant, DATE_2);
    });

    it('should decode ISO-8859-1 without the charsets of ICU', async () => {
      // The binaries are built with a small ICU: TextDecoder may only know UTF-8 and UTF-16
      const RealTextDecoder = globalThis.TextDecoder;
      class SmallIcuTextDecoder extends RealTextDecoder {
        constructor(...[label, options]: ConstructorParameters<typeof TextDecoder>) {
          if (label && !/^utf-?(8|16)/i.test(label)) {
            throw new RangeError(`The "${label}" encoding is not supported`);
          }
          super(label, options);
        }
      }
      mock.property(globalThis, 'TextDecoder', SmallIcuTextDecoder);
      respondWithBytes(Buffer.from('{ "items": [{ "date": "2024-01-02", "label": "été" }] }', 'latin1'), {
        'content-type': 'text/plain; charset=latin1'
      });
      const parsed = mock.method(south, 'trackMaxInstant');

      const result = await south.queryData(trackedItem(), DATE_1, DATE_2);

      assert.strictEqual(result.maxInstant, DATE_2);
      assert.deepStrictEqual(parsed.mock.calls[0].arguments[2], { items: [{ date: '2024-01-02', label: 'été' }] });
      // Another charset is still unknown: the body is parsed as UTF-8
      respondWith(200, '{ "items": [] }', { 'content-type': 'text/plain; charset=windows-1250' });
      assert.strictEqual((await south.queryData(trackedItem(), DATE_1, DATE_2)).filename, 'REST-Test Item-random-id.json');
    });

    it('should not read a large body of another content type which cannot be JSON', async () => {
      const csv = `a;b\n${'1;2\n'.repeat(1000)}`;
      respondWith(200, csv, { 'content-type': 'text/csv' });
      const readFile = mock.method(fs, 'readFile');

      const result = await south.queryData(trackedItem(), DATE_1, DATE_2);

      assert.deepStrictEqual(result, {
        filename: 'REST-Test Item-random-id',
        filePath: path.resolve(tmpFolder, 'random-id'),
        maxInstant: null
      });
      assert.strictEqual(readFileSync(result.filePath, 'utf8'), csv);
      assert.strictEqual(readFile.mock.calls.length, 0);
    });

    it('should read a large body of another content type which starts as JSON', async () => {
      const json = `\uFEFF  { "items": [{ "date": "2024-01-02" }], "padding": "${'a'.repeat(2000)}" }`;
      respondWith(200, json, { 'content-type': 'text/plain' });

      const result = await south.queryData(trackedItem(), DATE_1, DATE_2);

      assert.strictEqual(result.filename, 'REST-Test Item-random-id.json');
      assert.strictEqual(result.maxInstant, DATE_2);
    });

    it('should not cache an empty JSON response when an instant is tracked', async () => {
      respondWith(200, '', { 'content-type': 'application/json' });

      const result = await south.historyQuery([trackedItem()], DATE_1, DATE_2);

      assert.deepStrictEqual(result, { trackedInstant: null, value: null });
      assert.strictEqual(addContentCallback.mock.calls.length, 0);
      assert.deepStrictEqual(await fs.readdir(tmpFolder), []);
    });

    it('should not track the max instant of a primitive JSON response', async () => {
      respondWith(200, '"2024-01-02"', { 'content-type': 'application/json' });

      const result = await south.queryData(trackedItem(), DATE_1, DATE_2);

      assert.deepStrictEqual(result.maxInstant, null);
    });

    it('should fail a query whose JSON response is invalid when an instant is tracked, and remove the downloaded file', async () => {
      respondWith(200, '{ "items": [', { 'content-type': 'application/json' });

      await assert.rejects(south.queryData(trackedItem(), DATE_1, DATE_2), SyntaxError);

      assert.deepStrictEqual(await fs.readdir(tmpFolder), []);
    });

    it('should show a body decoded with the charset of its content type or of its XML declaration', async () => {
      const testing = { history: { startTime: DATE_1, endTime: DATE_2 } };
      respondWithBytes(Buffer.from('résumé', 'latin1'), { 'content-type': 'text/plain; charset=iso-8859-1' });
      assert.deepStrictEqual((await south.testItem(createItem(), testing)).result, {
        type: 'file',
        filename: 'REST-Test Item-random-id',
        content: 'résumé'
      });

      const xml = '<?xml version="1.0" encoding="ISO-8859-1"?><label>résumé</label>';
      respondWithBytes(Buffer.from(xml, 'latin1'), { 'content-type': 'application/xml' });
      assert.deepStrictEqual((await south.testItem(createItem(), testing)).result, {
        type: 'file',
        filename: 'REST-Test Item-random-id.xml',
        content: xml
      });
    });

    it('should show a text body which is not UTF-8 and has no charset as UTF-8', async () => {
      respondWithBytes(Buffer.from('nom;ville\nRené;Orléans', 'latin1'), { 'content-type': 'text/csv' });

      const result = await south.testItem(createItem(), { history: { startTime: DATE_1, endTime: DATE_2 } });

      assert.deepStrictEqual(result.result, {
        type: 'file',
        filename: 'REST-Test Item-random-id',
        content: 'nom;ville\nRen\uFFFD;Orl\uFFFDans'
      });
    });

    it('should show a body of an unknown charset as UTF-8', async () => {
      respondWith(200, '[1, 2]', { 'content-type': 'text/plain; charset=unknown' });

      const result = await south.testItem(createItem(), { history: { startTime: DATE_1, endTime: DATE_2 } });

      assert.deepStrictEqual(result.result, { type: 'file', filename: 'REST-Test Item-random-id.json', content: '[1, 2]' });
    });

    it('should show the size of a binary body only', async () => {
      respondWithBytes(Buffer.from([0xff, 0xfe, 0x00, 0x80]), { 'content-type': 'application/octet-stream' });

      const result = await south.testItem(createItem(), { history: { startTime: DATE_1, endTime: DATE_2 } });

      assert.deepStrictEqual(result.result, {
        type: 'file',
        filename: 'REST-Test Item-random-id',
        content: 'Binary content (4 bytes), not shown'
      });
    });
  });

  it('should read only the start of a large error response for its message', async () => {
    const response = createMockResponse(500, 'e'.repeat(10_000));
    HTTPRequest.mock.mockImplementation(async () => response);

    await assert.rejects(
      south.queryData(createItem(), DATE_1, DATE_2),
      new Error(`HTTP request failed with status code 500 and message: ${'e'.repeat(4096)}... (truncated)`)
    );
    assert.strictEqual(response.body.destroyed, true);

    respondWith(500, 'e'.repeat(10_000));
    await assert.rejects(
      south.testConnection(),
      new Error(`HTTP request failed with status code 500, expected 200. Message: ${'e'.repeat(4096)}... (truncated)`)
    );
  });

  it('should throw error if queryData response is not OK', async () => {
    respondWith(404, 'Not Found');

    await assert.rejects(
      south.queryData(createItem(), DATE_1, DATE_2),
      new Error('HTTP request failed with status code 404 and message: Not Found')
    );
  });

  it('should give the status of an error response whose body cannot be read', async () => {
    HTTPRequest.mock.mockImplementation(async () => {
      const response = createMockResponse(503);
      response.body.destroy(new Error('connection lost'));
      return response;
    });

    await assert.rejects(
      south.queryData(createItem(), DATE_1, DATE_2),
      /^Error: HTTP request failed with status code 503 and message: \.\.\. \(the rest of the response could not be read: connection lost\)$/
    );
  });

  // --------------------------------------------------------------------------
  // 3. Max Instant Tracking
  // --------------------------------------------------------------------------

  describe('max instant tracking', () => {
    const trackedItem = (jsonPath: string) =>
      createItem({ trackingInstant: { trackInstant: true, jsonPath, dateTimeInput: { type: 'iso-string' } } });
    const untrackedItem = () => createItem({ trackingInstant: { trackInstant: false } });

    it('should track max instant from JSON response', async () => {
      respondWith(200, { items: [{ date: '2024-01-01' }, { date: '2024-01-02' }] }, { 'content-type': 'application/json' });

      const result = await south.queryData(trackedItem('$.items[*].date'), DATE_1, DATE_2);

      assert.strictEqual(result.maxInstant, DATE_2);
    });

    it('should return null max instant if json path finds nothing', async () => {
      respondWith(200, { data: [] }, { 'content-type': 'application/json' });
      const result = await south.queryData(trackedItem('$.missing'), DATE_1, DATE_2);
      assert.strictEqual(result.maxInstant, null);
    });

    it('should return null max instant if not tracking instant with json result', async () => {
      respondWith(200, { data: [] }, { 'content-type': 'application/json' });
      const result = await south.queryData(untrackedItem(), DATE_1, DATE_2);
      assert.strictEqual(result.maxInstant, null);
    });

    it('should track max instant from text response', async () => {
      const responseData = JSON.stringify({
        items: [{ date: '2024-01-01' }, { date: '2024-01-02' }, { date: null }, { date: '2024-01-01' }]
      });
      respondWith(200, responseData, { 'content-type': 'application/text' });

      const result = await south.queryData(trackedItem('$.items[*].date'), DATE_1, DATE_2);

      assert.strictEqual(result.maxInstant, DATE_2);
    });

    it('should return null max instant if json path finds nothing from text', async () => {
      respondWith(200, { data: [] }, { 'content-type': 'application/text' });
      const result = await south.queryData(trackedItem('$.missing'), DATE_1, DATE_2);
      assert.strictEqual(result.maxInstant, null);
    });

    it('should return null max instant if not tracking instant with text result', async () => {
      respondWith(200, { data: [] }, { 'content-type': 'application/text' });
      const result = await south.queryData(untrackedItem(), DATE_1, DATE_2);
      assert.strictEqual(result.maxInstant, null);
    });
  });

  // --------------------------------------------------------------------------
  // 4. History Query & File Handling
  // --------------------------------------------------------------------------

  it('should execute historyQuery and cache the body downloaded', async () => {
    respondWith(200, 'content', { 'content-type': 'text/plain' });

    const result = await south.historyQuery([createItem({ endpoint: '/item1' })], DATE_1, DATE_2);

    assert.strictEqual(addContentCallback.mock.calls.length, 1);
    const [southId, content] = addContentCallback.mock.calls[0].arguments;
    assert.strictEqual(southId, 'south-rest');
    assert.deepStrictEqual(content, { type: 'file', filePath: path.resolve(tmpFolder, 'random-id'), filename: 'REST-Test Item-random-id' });
    assert.deepStrictEqual(result, { trackedInstant: null, value: null });
    assert.deepStrictEqual(await fs.readdir(tmpFolder), []);
    assert.ok(logger.info.mock.calls.some(c => (c.arguments[1] as string).includes('Downloaded file (7 bytes)')));
  });

  it('should cache a binary file byte for byte and remove the downloaded file', async () => {
    const binary = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
    respondWith(200, binary.buffer.slice(binary.byteOffset, binary.byteOffset + binary.byteLength) as ArrayBuffer, {
      'content-disposition': 'attachment; filename=report.pdf',
      'content-type': 'application/pdf'
    });
    let cached: Buffer | undefined;
    addContentCallback.mock.mockImplementation(async (_southId, content) => {
      assert.ok(content.type === 'file');
      cached = readFileSync(content.filePath!);
    });

    const result = await south.historyQuery([createItem({ returnType: 'file' })], DATE_1, DATE_2);

    assert.strictEqual(addContentCallback.mock.calls.length, 1);
    const filePath = path.resolve(tmpFolder, 'random-id');
    assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], { type: 'file', filePath, filename: 'report.pdf' });
    assert.deepStrictEqual(cached, binary);
    assert.strictEqual(existsSync(filePath), false);
    assert.deepStrictEqual(result, { trackedInstant: null, value: null });
    assert.ok(logger.info.mock.calls.some(c => (c.arguments[1] as string).includes('Downloaded file (256 bytes)')));
  });

  it('should remove the downloaded file when it cannot be cached', async () => {
    respondWith(200, 'file', { 'content-disposition': 'attachment; filename=report.pdf' });
    addContentCallback.mock.mockImplementation(async () => {
      throw new Error('cache error');
    });

    await assert.rejects(south.historyQuery([createItem({ returnType: 'file' })], DATE_1, DATE_2), new Error('cache error'));

    assert.deepStrictEqual(await fs.readdir(tmpFolder), []);
  });

  it('should not cache an empty downloaded file, and remove it', async () => {
    respondWith(200, '', { 'content-disposition': 'attachment; filename=report.pdf' });

    await south.historyQuery([createItem({ returnType: 'file' })], DATE_1, DATE_2);

    assert.strictEqual(addContentCallback.mock.calls.length, 0);
    assert.deepStrictEqual(await fs.readdir(tmpFolder), []);
    assert.ok(logger.debug.mock.calls.some(c => (c.arguments[1] as string).includes('Empty file downloaded')));
  });

  it('should log the error when the downloaded file cannot be removed', async () => {
    respondWith(200, 'file', { 'content-disposition': 'attachment; filename=report.pdf' });
    mock.method(fs, 'rm', async () => {
      throw new Error('rm error');
    });

    await south.historyQuery([createItem({ returnType: 'file' })], DATE_1, DATE_2);

    assert.strictEqual(addContentCallback.mock.calls.length, 1);
    assert.ok(
      logger.error.mock.calls.some(c => c.arguments[1] === `Error while removing file "${path.resolve(tmpFolder, 'random-id')}": rm error`)
    );
  });

  it('should return the max instant tracked by the query of the first item in historyQuery', async () => {
    const item = createItem({
      trackingInstant: { trackInstant: true, jsonPath: '$.items[*].date', dateTimeInput: { type: 'iso-string' } }
    });
    respondWith(200, { items: [{ date: '2024-01-01' }] }, { 'content-type': 'application/json' });

    const result = await south.historyQuery([item, item], DATE_1, DATE_2);

    assert.strictEqual(HTTPRequest.mock.calls.length, 1);
    assert.deepStrictEqual(result, { trackedInstant: DATE_1, value: null });
  });

  it('should not add content if the response is empty, and remove the downloaded file', async () => {
    respondWith(200, '', { 'content-type': 'text/plain' });

    await south.historyQuery([createItem()], DATE_1, DATE_2);

    assert.strictEqual(addContentCallback.mock.calls.length, 0);
    assert.deepStrictEqual(await fs.readdir(tmpFolder), []);
    assert.ok(logger.debug.mock.calls.some(c => (c.arguments[1] as string).includes('Empty file downloaded')));
  });

  // --------------------------------------------------------------------------
  // 5. Test Item (Single Item Test)
  // --------------------------------------------------------------------------

  it('should test a single item', async () => {
    HTTPRequest.mock.mockImplementation(async () => {
      mock.timers.tick(25);
      return createMockResponse(200, { test: 'ok' }, { 'content-type': 'application/json' });
    });

    const result = await south.testItem(createItem(), { history: { startTime: DATE_1, endTime: DATE_2 } });

    assert.ok(result.result.type === 'file');
    assert.strictEqual(result.result.content, JSON.stringify({ test: 'ok' }));
    assert.strictEqual(result.result.filename, 'REST-Test Item-random-id.json');
    assert.strictEqual(result.result.filePath, undefined);
    assert.strictEqual(result.connectionDuration, 0);
    assert.strictEqual(result.queryDuration, 25);
  });

  it('should keep the generated name when the content disposition has an empty filename (returnType = file)', async () => {
    Object.assign(utilsExports, { sanitizeFilename: mock.fn(realUtils.sanitizeFilename) });
    respondWith(200, 'file', { 'content-disposition': 'attachment; filename=""' });

    const result = await south.queryData(createItem({ returnType: 'file' }), DATE_1, DATE_2);

    // The real sanitizeFilename also replaces the space of the generated name
    assert.strictEqual(result.filename, 'REST-Test-Item-random-id');
  });

  it('should test an item downloading a text file, without writing it on disk', async () => {
    respondWith(200, 'a;b\n1;2', { 'content-disposition': 'attachment; filename=data.csv' });

    const result = await south.testItem(createItem({ returnType: 'file' }), { history: { startTime: DATE_1, endTime: DATE_2 } });

    assert.deepStrictEqual(result.result, { type: 'file', filename: 'data.csv', content: 'a;b\n1;2' });
    assert.deepStrictEqual(await fs.readdir(tmpFolder), []);
  });

  it('should test an item downloading a file when the connector has no tmp folder (not saved yet)', async () => {
    await fs.rm(tmpFolder, { recursive: true });
    respondWith(200, 'data', { 'content-disposition': 'attachment; filename=data.txt' });

    const result = await south.testItem(createItem({ returnType: 'file' }), { history: { startTime: DATE_1, endTime: DATE_2 } });

    assert.deepStrictEqual(result.result, { type: 'file', filename: 'data.txt', content: 'data' });
  });

  it('should test an item downloading a binary file, showing its size only', async () => {
    const binary = Buffer.from([0x25, 0x50, 0x44, 0x46, 0xff, 0xfe, 0x00, 0x80]);
    respondWith(200, binary.buffer.slice(binary.byteOffset, binary.byteOffset + binary.byteLength) as ArrayBuffer, {
      'content-disposition': 'attachment; filename=report.pdf'
    });

    const result = await south.testItem(createItem({ returnType: 'file' }), { history: { startTime: DATE_1, endTime: DATE_2 } });

    assert.deepStrictEqual(result.result, { type: 'file', filename: 'report.pdf', content: 'Binary content (8 bytes), not shown' });
    assert.deepStrictEqual(await fs.readdir(tmpFolder), []);
  });

  describe('test of an item downloading a large response', () => {
    const LIMIT = realUtils.MAX_DISPLAYED_FILE_SIZE;
    const testing = { history: { startTime: DATE_1, endTime: DATE_2 } };
    // Responds with these bytes, and returns the body of the response
    const respondWithLarge = (bytes: Buffer, headers: Record<string, string>) => {
      const response = createMockResponse(
        200,
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        headers
      );
      HTTPRequest.mock.mockImplementation(async () => response);
      return response.body;
    };

    it('should show the start of a large file, of the size of its Content-Length, and stop its download', async () => {
      const size = 3 * LIMIT;
      const body = respondWithLarge(Buffer.alloc(size, 'a'), {
        'content-disposition': 'attachment; filename=large.csv',
        'content-length': `${size}`
      });

      const result = await south.testItem(createItem({ returnType: 'file' }), testing);

      assert.deepStrictEqual(result.result, { type: 'file', filename: 'large.csv', content: 'a'.repeat(LIMIT) });
      assert.deepStrictEqual(result.truncated, { size: LIMIT, totalSize: size });
      assert.strictEqual(body.destroyed, true);
    });

    it('should show a file of the limit size whole', async () => {
      respondWithLarge(Buffer.alloc(LIMIT, 'a'), { 'content-disposition': 'attachment; filename=data.csv' });

      const result = await south.testItem(createItem({ returnType: 'file' }), testing);

      assert.deepStrictEqual(result.result, { type: 'file', filename: 'data.csv', content: 'a'.repeat(LIMIT) });
      assert.strictEqual(result.truncated, undefined);
    });

    it('should show the start of a large UTF-8 text without the character its end cuts', async () => {
      // é (2 bytes) is cut by the limit
      respondWithLarge(Buffer.from(`${'a'.repeat(LIMIT - 1)}é and more`), { 'content-type': 'text/plain; charset=utf-8' });

      const result = await south.testItem(createItem(), testing);

      assert.ok(result.result.type === 'file');
      assert.strictEqual(result.result.content, 'a'.repeat(LIMIT - 1));
      assert.deepStrictEqual(result.truncated, { size: LIMIT - 1, totalSize: null });
    });

    it('should show the start of a large text of another charset', async () => {
      respondWithLarge(Buffer.from(`${'a'.repeat(LIMIT - 1)}éé`, 'latin1'), { 'content-type': 'text/plain; charset=iso-8859-1' });

      const result = await south.testItem(createItem(), testing);

      assert.ok(result.result.type === 'file');
      assert.strictEqual(result.result.content, `${'a'.repeat(LIMIT - 1)}é`);
      assert.deepStrictEqual(result.truncated, { size: LIMIT, totalSize: null });
    });

    it('should name a large JSON body after its content type', async () => {
      respondWithLarge(Buffer.from(`[${'1,'.repeat(LIMIT)}1]`), { 'content-type': 'application/json' });

      const result = await south.testItem(createItem(), testing);

      assert.ok(result.result.type === 'file');
      assert.strictEqual(result.result.filename, 'REST-Test Item-random-id.json');
      assert.strictEqual(result.truncated?.size, LIMIT);
    });

    it('should show the size of a large binary file only', async () => {
      const binary = Buffer.alloc(2 * LIMIT, 0xff);
      respondWithLarge(binary, { 'content-length': `${binary.length}` });
      assert.deepStrictEqual((await south.testItem(createItem({ returnType: 'file' }), testing)).result, {
        type: 'file',
        filename: 'REST-Test Item-random-id',
        content: `Binary content (${binary.length} bytes), not shown`
      });

      // Without Content-Length, or an invalid one
      for (const headers of [{}, { 'content-length': 'invalid' }] as Array<Record<string, string>>) {
        respondWithLarge(binary, headers);
        const result = await south.testItem(createItem({ returnType: 'file' }), testing);
        assert.ok(result.result.type === 'file');
        assert.strictEqual(result.result.content, `Binary content (more than ${LIMIT} bytes), not shown`);
        assert.deepStrictEqual(result.truncated, { size: LIMIT, totalSize: null });
      }
    });
  });

  // --------------------------------------------------------------------------
  // 6. Test Proxy options and authorizations
  // --------------------------------------------------------------------------

  it('should not get proxy if proxy url is not specified', () => {
    configure(settings => {
      settings.proxy.enabled = true;
    });
    assert.throws(() => south['getProxyOptions'](), new Error('Proxy URL not specified'));
  });

  it('should get proxy', () => {
    configure(settings => {
      settings.proxy.enabled = true;
      settings.proxy.url = 'http://localhost:8080/';
    });
    assert.deepStrictEqual(south['getProxyOptions'](), { url: 'http://localhost:8080/' });
  });

  it('should get proxy with auth', () => {
    configure(settings => {
      settings.proxy.enabled = true;
      settings.proxy.url = 'http://localhost:8080/';
      settings.proxy.username = 'username';
      settings.proxy.password = 'password';
    });
    assert.deepStrictEqual(south['getProxyOptions'](), {
      url: 'http://localhost:8080/',
      auth: { type: 'url', username: 'username', password: 'password' }
    });
  });

  it('should get basic auth', async () => {
    configure(settings => {
      settings.authentication.type = 'basic';
      settings.authentication.username = 'username';
      settings.authentication.password = 'password';
    });
    assert.deepStrictEqual(await south['getAuthorizationOptions'](), {
      type: 'basic',
      username: 'username',
      password: 'password'
    });
  });

  it('should not get basic auth if no username', async () => {
    configure(settings => {
      settings.authentication.type = 'basic';
      settings.authentication.username = '';
    });
    assert.strictEqual(await south['getAuthorizationOptions'](), undefined);
  });

  it('should get bearer auth', async () => {
    configure(settings => {
      settings.authentication.type = 'bearer';
      settings.authentication.token = 'token';
    });
    assert.deepStrictEqual(await south['getAuthorizationOptions'](), {
      type: 'bearer',
      token: 'token'
    });
  });

  it('should not get bearer auth if no token', async () => {
    configure(settings => {
      settings.authentication.type = 'bearer';
      settings.authentication.token = '';
    });
    assert.strictEqual(await south['getAuthorizationOptions'](), undefined);
  });

  it('should not get auth if api-key', async () => {
    configure(settings => {
      settings.authentication.type = 'api-key';
    });
    assert.strictEqual(await south['getAuthorizationOptions'](), undefined);
  });

  it('should not get auth if none', async () => {
    configure(settings => {
      settings.authentication.type = 'none';
    });
    assert.strictEqual(await south['getAuthorizationOptions'](), undefined);
  });

  it('should add API key to HEADERS when configured', async () => {
    configure(settings => {
      settings.authentication.type = 'api-key';
      settings.authentication.apiKey = 'X-Custom-Auth';
      settings.authentication.apiValue = 'secret-value';
      settings.authentication.addTo = 'header';
    });
    const options: ReqOptions = { method: 'GET' };
    const url = new URL('https://api.example.com/data');

    await south['handleApiKeyAuth'](options, url);

    assert.notStrictEqual(options.headers, undefined);
    assert.strictEqual((options.headers as Record<string, string>)['X-Custom-Auth'], 'secret-value');
    assert.strictEqual(url.searchParams.has('X-Custom-Auth'), false);
  });

  it('should add API key to QUERY PARAMS when configured', async () => {
    configure(settings => {
      settings.authentication.type = 'api-key';
      settings.authentication.apiKey = 'api_key';
      settings.authentication.apiValue = 'secret-value';
      settings.authentication.addTo = 'query-params';
    });
    const options: ReqOptions = { method: 'GET' };
    const url = new URL('https://api.example.com/data?existing=true');

    await south['handleApiKeyAuth'](options, url);

    assert.strictEqual(url.toString(), 'https://api.example.com/data');
    assert.deepStrictEqual(options.query, { existing: 'true', api_key: 'secret-value' });
    assert.strictEqual(options.headers, undefined);
  });

  it('should NOT modify options or url if authentication is NOT api-key', async () => {
    configure(settings => {
      settings.authentication.type = 'basic';
      settings.authentication.apiKey = 'should-ignore';
      settings.authentication.apiValue = 'should-ignore';
    });
    const options: ReqOptions = { method: 'GET' };
    const url = new URL('https://api.example.com/data');

    await south['handleApiKeyAuth'](options, url);

    assert.strictEqual(options.headers, undefined);
    assert.strictEqual(url.searchParams.toString(), '');
  });

  it('should NOT modify options or url if apiKey or apiValue are missing', async () => {
    const configuration = configure(settings => {
      settings.authentication.type = 'api-key';
      settings.authentication.addTo = 'header';
    });
    const options: ReqOptions = { method: 'GET' };
    const url = new URL('https://api.example.com/data');

    configuration.settings.authentication.apiKey = '';
    configuration.settings.authentication.apiValue = 'some-value';
    await south['handleApiKeyAuth'](options, url);
    assert.strictEqual(options.headers, undefined);

    configuration.settings.authentication.apiKey = 'some-key';
    configuration.settings.authentication.apiValue = '';
    await south['handleApiKeyAuth'](options, url);
    assert.strictEqual(options.headers, undefined);
  });

  it('should append to existing headers object if it already exists', async () => {
    configure(settings => {
      settings.authentication.type = 'api-key';
      settings.authentication.apiKey = 'X-Auth';
      settings.authentication.apiValue = 'secret-value';
      settings.authentication.addTo = 'header';
    });
    const options: ReqOptions = {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' }
    };
    const url = new URL('https://api.example.com/data');

    await south['handleApiKeyAuth'](options, url);

    assertContains(options.headers as object, {
      'Content-Type': 'application/json',
      'X-Auth': 'secret-value'
    });
  });
});
