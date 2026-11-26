import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, it, type Mock, mock } from 'node:test';

import { version } from '../../package.json';
import { createMockResponse } from '../tests/__mocks__/undici.mock';
import { encryptionService } from './encryption.service';
import { clearProxyAgentCache, HTTPRequest, ReqOptions, retryableHttpStatusCodes } from './http-request.utils';

const nodeRequire = createRequire(import.meta.url);
const undiciModule = nodeRequire('undici');

interface UndiciRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  dispatcher?: { isMockProxyAgent?: boolean; isMockAgent?: boolean };
}

describe('retryableHttpStatusCodes', () => {
  it('should include all expected retryable status codes', () => {
    assert.ok(retryableHttpStatusCodes.includes(401));
    assert.ok(retryableHttpStatusCodes.includes(403));
    assert.ok(retryableHttpStatusCodes.includes(404));
    assert.ok(retryableHttpStatusCodes.includes(407));
    assert.ok(retryableHttpStatusCodes.includes(408));
    assert.ok(retryableHttpStatusCodes.includes(429));
    assert.ok(retryableHttpStatusCodes.includes(500));
    assert.ok(retryableHttpStatusCodes.includes(502));
    assert.ok(retryableHttpStatusCodes.includes(503));
    assert.ok(retryableHttpStatusCodes.includes(504));
    assert.ok(retryableHttpStatusCodes.includes(511));
  });
});

describe('getEndpointUrl', () => {
  const host = 'https://api.example.com/';

  for (const { endpoint, expected } of [
    { endpoint: '/data?site=a', expected: 'https://api.example.com/data?site=a' },
    { endpoint: 'data', expected: 'https://api.example.com/data' },
    { endpoint: '', expected: 'https://api.example.com/' },
    { endpoint: '/redirect?to=https://other.example.com/', expected: 'https://api.example.com/redirect?to=https://other.example.com/' },
    { endpoint: 'https://api.example.com/data', expected: 'https://api.example.com/data' },
    { endpoint: 'HTTPS://API.example.com:443/data', expected: 'https://api.example.com/data' },
    { endpoint: '//api.example.com/data', expected: 'https://api.example.com/data' }
  ]) {
    it(`should accept the endpoint "${endpoint}"`, () => {
      assert.strictEqual(getEndpointUrl(endpoint, host).toString(), expected);
    });
  }

  for (const { endpoint, origin } of [
    { endpoint: 'https://other.example.com/data', origin: 'https://other.example.com' },
    { endpoint: '//other.example.com/data', origin: 'https://other.example.com' },
    { endpoint: '\\\\other.example.com/data', origin: 'https://other.example.com' },
    { endpoint: '/\\other.example.com/data', origin: 'https://other.example.com' },
    { endpoint: ' https://other.example.com/data', origin: 'https://other.example.com' },
    { endpoint: 'https://api.example.com@other.example.com/data', origin: 'https://other.example.com' },
    { endpoint: 'https://api.example.com:8443/data', origin: 'https://api.example.com:8443' },
    { endpoint: 'http://api.example.com/data', origin: 'http://api.example.com' }
  ]) {
    it(`should refuse the endpoint "${endpoint}"`, () => {
      assert.throws(
        () => getEndpointUrl(endpoint, host),
        (error: OIBusError) => {
          assert.strictEqual(
            error.message,
            `The endpoint leads to "${origin}" instead of the configured host "https://api.example.com": the request has not been sent`
          );
          // A north keeps its content until the endpoint is fixed
          assert.strictEqual(error.forceRetry, true);
          return true;
        }
      );
    });
  }

  it('should not write the secrets of the endpoint in the error', () => {
    assert.throws(
      () => getEndpointUrl('https://user:secret@other.example.com/data?key=secret', host),
      (error: Error) => !error.message.includes('secret')
    );
  });
});

describe('HTTPRequest Service', () => {
  const testUrl = 'http://example.com/api';
  const testProxyUrl = 'http://proxy.example.com:8080';
  const mockAbortSignal = new AbortController().signal;

  let proxyAgentInstances: Array<{ isMockProxyAgent: boolean; options?: unknown }>;
  let agentInstances: Array<{ isMockAgent: boolean; options?: unknown }>;
  let decryptTextMock: ReturnType<typeof mock.fn>;
  let abortSignalTimeoutMock: ReturnType<typeof mock.fn>;
  let requestMock: Mock<(url: string | URL, options?: UndiciRequestOptions) => Promise<unknown>>;

  beforeEach(() => {
    clearProxyAgentCache();
    proxyAgentInstances = [];
    agentInstances = [];

    decryptTextMock = mock.method(encryptionService, 'decryptText', (text: unknown) => (text ? `${text}-decrypted` : ''));
    abortSignalTimeoutMock = mock.method(AbortSignal, 'timeout', (_ms: number) => mockAbortSignal);

    requestMock = mock.method(undiciModule, 'request', async () => createMockResponse(200, { success: true })) as typeof requestMock;

    const instances = proxyAgentInstances;
    mock.method(
      undiciModule,
      'ProxyAgent',
      function (this: { isMockProxyAgent: boolean; options?: unknown; destroy: () => void }, options: unknown) {
        this.isMockProxyAgent = true;
        this.options = options;
        this.destroy = () => undefined;
        instances.push(this);
      }
    );

    const agentInst = agentInstances;
    mock.method(undiciModule, 'Agent', function (this: { isMockAgent: boolean; options?: unknown; destroy: () => void }, options: unknown) {
      this.isMockAgent = true;
      this.options = options;
      this.destroy = () => undefined;
      agentInst.push(this);
    });
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should make a basic request without options', async () => {
    const response = await HTTPRequest(testUrl);

    assert.strictEqual(requestMock.mock.calls.length, 1);
    assert.deepStrictEqual(requestMock.mock.calls[0].arguments, [
      testUrl,
      {
        headers: {
          'User-Agent': `OIBus/${version} (https://oibus.optimistik.com/)`
        }
      }
    ]);
    assert.strictEqual(response.statusCode, 200);
    assert.strictEqual(response.ok, true);
    assert.strictEqual(decryptTextMock.mock.calls.length, 0);
    assert.strictEqual(proxyAgentInstances.length, 0);
    assert.strictEqual(agentInstances.length, 0);
    assert.strictEqual(abortSignalTimeoutMock.mock.calls.length, 0);
  });

  it('should make a request with custom headers', async () => {
    const options: ReqOptions = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Custom-Header': 'value123'
      },
      body: JSON.stringify({ data: 'test' })
    };
    const response = await HTTPRequest(testUrl, options);

    assert.strictEqual(requestMock.mock.calls.length, 1);
    assert.deepStrictEqual(requestMock.mock.calls[0].arguments, [testUrl, options]);
    assert.strictEqual(response.ok, true);
  });

  it('should make a request with accept unauthorized', async () => {
    const options: ReqOptions = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'a custom user agent',
        'X-Custom-Header': 'value123'
      },
      body: JSON.stringify({ data: 'test' }),
      acceptUnauthorized: true
    };
    const response = await HTTPRequest(testUrl, options);

    assert.strictEqual(agentInstances.length, 1);
    assert.deepStrictEqual((undiciModule.Agent as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [
      {
        connect: {
          rejectUnauthorized: false
        }
      }
    ]);
    assert.strictEqual(requestMock.mock.calls.length, 1);
    const calledWith = requestMock.mock.calls[0].arguments[1];
    assert.ok(calledWith);
    assert.deepStrictEqual(calledWith.method, 'POST');
    assert.deepStrictEqual(calledWith.headers, {
      'Content-Type': 'application/json',
      'X-Custom-Header': 'value123',
      'User-Agent': 'a custom user agent'
    });
    assert.ok(calledWith.dispatcher?.isMockAgent);
    assert.strictEqual(response.ok, true);
  });

  it('should reuse Agent instance for repeated acceptUnauthorized requests', async () => {
    const options: ReqOptions = { acceptUnauthorized: true };

    await HTTPRequest(testUrl, options);
    await HTTPRequest(testUrl, { acceptUnauthorized: true });

    assert.strictEqual(agentInstances.length, 1);
    assert.strictEqual((undiciModule.Agent as ReturnType<typeof mock.fn>).mock.calls.length, 1);
    assert.strictEqual(requestMock.mock.calls.length, 2);
  });

  it('should validate the certificate of the server with the TLS options given, reusing their agent', async () => {
    const tls = { ca: ['trusted certificate'], allowPartialTrustChain: true, checkServerIdentity: () => undefined };

    await HTTPRequest(testUrl, { tls });
    await HTTPRequest(testUrl, { tls: { ...tls, checkServerIdentity: () => undefined } });
    await HTTPRequest(testUrl, { tls: { ca: ['another certificate'] } });

    assert.strictEqual(agentInstances.length, 2);
    assert.deepStrictEqual((undiciModule.Agent as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [{ connect: tls }]);
    const calledWith = requestMock.mock.calls[0].arguments[1]!;
    assert.ok(calledWith.dispatcher?.isMockAgent);
    assert.ok(!('tls' in calledWith));
  });

  it('should use the standard validation with empty TLS options', async () => {
    await HTTPRequest(testUrl, { tls: {} });

    assert.strictEqual(agentInstances.length, 0);
    assert.strictEqual(requestMock.mock.calls[0].arguments[1]?.dispatcher, undefined);
  });

  it('should handle non 2xx status codes and set ok to false', async () => {
    requestMock.mock.mockImplementation(async () => createMockResponse(404, { error: 'Not Found' }));
    const response = await HTTPRequest(testUrl);

    assert.strictEqual(response.statusCode, 404);
    assert.strictEqual(response.ok, false);
  });

  it('should set AbortSignal for timeout', async () => {
    const options: ReqOptions = { timeout: 5000 };
    await HTTPRequest(testUrl, options);

    assert.strictEqual(abortSignalTimeoutMock.mock.calls.length, 1);
    assert.deepStrictEqual(abortSignalTimeoutMock.mock.calls[0].arguments, [5000]);
    assert.deepStrictEqual(requestMock.mock.calls[0].arguments, [
      testUrl,
      {
        headers: {
          'User-Agent': `OIBus/${version} (https://oibus.optimistik.com/)`
        },
        signal: mockAbortSignal
      }
    ]);
  });

  describe('Authorization', () => {
    it('should handle Basic Auth', async () => {
      const options: ReqOptions = {
        auth: {
          type: 'basic',
          username: 'user',
          password: 'encrypted-pass'
        },
        headers: { 'X-Other': 'value', 'user-agent': 'a user agent' }
      };
      const expectedToken = 'Basic ' + Buffer.from('user:encrypted-pass-decrypted').toString('base64');

      await HTTPRequest(testUrl, options);

      assert.strictEqual(decryptTextMock.mock.calls.length, 1);
      assert.deepStrictEqual(decryptTextMock.mock.calls[0].arguments, ['encrypted-pass']);
      assert.deepStrictEqual(requestMock.mock.calls[0].arguments, [
        testUrl,
        {
          headers: {
            'User-Agent': `OIBus/${version} (https://oibus.optimistik.com/)`,
            'X-Other': 'value',
            Authorization: expectedToken
          }
        }
      ]);
    });

    it('should handle Basic Auth with null/undefined password', async () => {
      const options: ReqOptions = {
        auth: {
          type: 'basic',
          username: 'user',
          password: null
        }
      };
      const expectedToken = 'Basic ' + Buffer.from('user:').toString('base64');

      await HTTPRequest(testUrl, options);

      assert.strictEqual(decryptTextMock.mock.calls.length, 1);
      assert.deepStrictEqual(decryptTextMock.mock.calls[0].arguments, [null]);
      assert.deepStrictEqual(requestMock.mock.calls[0].arguments, [
        testUrl,
        {
          headers: {
            'User-Agent': `OIBus/${version} (https://oibus.optimistik.com/)`,
            Authorization: expectedToken
          }
        }
      ]);
    });

    it('should handle Bearer Auth (adding Bearer prefix)', async () => {
      const options: ReqOptions = {
        auth: {
          type: 'bearer',
          token: 'encrypted-token'
        }
      };
      const expectedToken = 'Bearer encrypted-token-decrypted';

      await HTTPRequest(testUrl, options);

      assert.strictEqual(decryptTextMock.mock.calls.length, 1);
      assert.deepStrictEqual(decryptTextMock.mock.calls[0].arguments, ['encrypted-token']);
      assert.deepStrictEqual(requestMock.mock.calls[0].arguments, [
        testUrl,
        {
          headers: {
            'User-Agent': `OIBus/${version} (https://oibus.optimistik.com/)`,
            Authorization: expectedToken
          }
        }
      ]);
    });

    it('should handle Bearer Auth (with existing Bearer prefix)', async () => {
      const encryptedTokenWithPrefix = 'Bearer encrypted-token';
      const options: ReqOptions = {
        auth: {
          type: 'bearer',
          token: encryptedTokenWithPrefix
        }
      };
      const expectedToken = `${encryptedTokenWithPrefix}-decrypted`;

      await HTTPRequest(testUrl, options);

      assert.strictEqual(decryptTextMock.mock.calls.length, 1);
      assert.deepStrictEqual(decryptTextMock.mock.calls[0].arguments, [encryptedTokenWithPrefix]);
      assert.deepStrictEqual(requestMock.mock.calls[0].arguments, [
        testUrl,
        {
          headers: {
            'User-Agent': `OIBus/${version} (https://oibus.optimistik.com/)`,
            Authorization: expectedToken
          }
        }
      ]);
    });

    it('should handle URL Auth', async () => {
      const originalUrl = 'http://example.com/path';
      const options: ReqOptions = {
        auth: {
          type: 'url',
          username: 'urluser',
          password: 'encrypted-urlpass'
        }
      };
      const expectedUrl = 'http://urluser:encrypted-urlpass-decrypted@example.com/path';

      await HTTPRequest(originalUrl, options);

      assert.strictEqual(decryptTextMock.mock.calls.length, 1);
      assert.deepStrictEqual(decryptTextMock.mock.calls[0].arguments, ['encrypted-urlpass']);
      assert.deepStrictEqual(requestMock.mock.calls[0].arguments, [
        expectedUrl,
        {
          headers: {
            'User-Agent': `OIBus/${version} (https://oibus.optimistik.com/)`
          }
        }
      ]);
      const actualHeaders = requestMock.mock.calls[0].arguments[1]?.headers ?? {};
      assert.ok(!('Authorization' in actualHeaders));
    });

    it('should handle URL Auth with null/undefined password', async () => {
      const originalUrl = 'http://example.com/path';
      const options: ReqOptions = {
        auth: {
          type: 'url',
          username: 'urluser',
          password: null
        }
      };
      const expectedUrl = `http://urluser@example.com/path`;

      await HTTPRequest(originalUrl, options);

      assert.strictEqual(decryptTextMock.mock.calls.length, 1);
      assert.deepStrictEqual(decryptTextMock.mock.calls[0].arguments, [null]);
      assert.deepStrictEqual(requestMock.mock.calls[0].arguments, [
        expectedUrl,
        {
          headers: {
            'User-Agent': `OIBus/${version} (https://oibus.optimistik.com/)`
          }
        }
      ]);
      const actualHeaders = requestMock.mock.calls[0].arguments[1]?.headers ?? {};
      assert.ok(!('Authorization' in actualHeaders));
    });

    it('should prioritize options.auth over lowercase authorization header', async () => {
      const options: ReqOptions = {
        auth: {
          type: 'basic',
          username: 'user',
          password: 'encrypted-pass'
        },
        headers: {
          authorization: 'some-other-token'
        }
      };
      const expectedToken = 'Basic ' + Buffer.from('user:encrypted-pass-decrypted').toString('base64');

      await HTTPRequest(testUrl, options);

      const actualHeaders = requestMock.mock.calls[0].arguments[1]?.headers ?? {};
      assert.ok(!('authorization' in actualHeaders));
      assert.strictEqual(actualHeaders.Authorization, expectedToken);
    });

    it('should keep existing uppercase Authorization header if no options.auth provided', async () => {
      const options: ReqOptions = {
        headers: {
          Authorization: 'Bearer existing-token'
        }
      };

      await HTTPRequest(testUrl, options);

      assert.strictEqual(decryptTextMock.mock.calls.length, 0);
      assert.deepStrictEqual(requestMock.mock.calls[0].arguments, [
        testUrl,
        {
          headers: {
            'User-Agent': `OIBus/${version} (https://oibus.optimistik.com/)`,
            Authorization: 'Bearer existing-token'
          }
        }
      ]);
    });
  });

  describe('Proxy', () => {
    it('should configure ProxyAgent without auth', async () => {
      const options: ReqOptions = {
        proxy: {
          url: testProxyUrl
        }
      };

      await HTTPRequest(testUrl, options);

      assert.strictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls.length, 1);
      assert.deepStrictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [{ uri: testProxyUrl }]);
      const dispatcher = requestMock.mock.calls[0].arguments[1]?.dispatcher;
      assert.ok(dispatcher?.isMockProxyAgent);
      assert.deepStrictEqual(requestMock.mock.calls[0].arguments, [
        testUrl,
        {
          headers: {
            'User-Agent': `OIBus/${version} (https://oibus.optimistik.com/)`
          },
          dispatcher
        }
      ]);
      assert.strictEqual(decryptTextMock.mock.calls.length, 0);
    });

    it('should configure ProxyAgent without auth and accept unauthorized', async () => {
      const options: ReqOptions = {
        proxy: {
          url: testProxyUrl
        },
        acceptUnauthorized: true
      };

      await HTTPRequest(testUrl, options);

      assert.strictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls.length, 1);
      assert.deepStrictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [
        {
          uri: testProxyUrl,
          requestTls: {
            rejectUnauthorized: false
          }
        }
      ]);
      const dispatcher = requestMock.mock.calls[0].arguments[1]?.dispatcher;
      assert.ok(dispatcher?.isMockProxyAgent);
      assert.strictEqual(decryptTextMock.mock.calls.length, 0);
    });

    it('should validate the certificate of the server through the proxy with the TLS options given', async () => {
      const tls = { ca: ['trusted certificate'] };

      await HTTPRequest(testUrl, { proxy: { url: testProxyUrl }, tls });

      assert.deepStrictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [
        { uri: testProxyUrl, requestTls: tls }
      ]);
    });

    it('should configure ProxyAgent with Basic auth', async () => {
      const options: ReqOptions = {
        proxy: {
          url: testProxyUrl,
          auth: {
            type: 'basic',
            username: 'proxyuser',
            password: 'encrypted-proxypass'
          }
        }
      };
      const expectedToken = 'Basic ' + Buffer.from('proxyuser:encrypted-proxypass-decrypted').toString('base64');

      await HTTPRequest(testUrl, options);

      assert.strictEqual(decryptTextMock.mock.calls.length, 1);
      assert.deepStrictEqual(decryptTextMock.mock.calls[0].arguments, ['encrypted-proxypass']);
      assert.strictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls.length, 1);
      assert.deepStrictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [
        { uri: testProxyUrl, token: expectedToken }
      ]);
      const dispatcher = requestMock.mock.calls[0].arguments[1]?.dispatcher;
      assert.ok(dispatcher?.isMockProxyAgent);
    });

    it('should configure ProxyAgent with Bearer auth', async () => {
      const options: ReqOptions = {
        proxy: {
          url: testProxyUrl,
          auth: {
            type: 'bearer',
            token: 'encrypted-proxytoken'
          }
        }
      };
      const expectedToken = 'Bearer encrypted-proxytoken-decrypted';

      await HTTPRequest(testUrl, options);

      assert.strictEqual(decryptTextMock.mock.calls.length, 1);
      assert.deepStrictEqual(decryptTextMock.mock.calls[0].arguments, ['encrypted-proxytoken']);
      assert.strictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls.length, 1);
      assert.deepStrictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [
        { uri: testProxyUrl, token: expectedToken }
      ]);
      const dispatcher = requestMock.mock.calls[0].arguments[1]?.dispatcher;
      assert.ok(dispatcher?.isMockProxyAgent);
    });

    it('should configure ProxyAgent with URL auth', async () => {
      const options: ReqOptions = {
        proxy: {
          url: 'http://proxy.internal:9090',
          auth: {
            type: 'url',
            username: 'proxyurluser',
            password: 'encrypted-proxyurlpass'
          }
        }
      };

      const expectedProxyAgentUri = 'http://proxyurluser:encrypted-proxyurlpass-decrypted@proxy.internal:9090/';

      await HTTPRequest(testUrl, options);

      assert.strictEqual(decryptTextMock.mock.calls.length, 1);
      assert.deepStrictEqual(decryptTextMock.mock.calls[0].arguments, ['encrypted-proxyurlpass']);
      assert.strictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls.length, 1);
      assert.deepStrictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [
        { uri: expectedProxyAgentUri, token: undefined }
      ]);
    });

    it('should reuse ProxyAgent instance for the same proxy config', async () => {
      const options: ReqOptions = { proxy: { url: testProxyUrl } };

      await HTTPRequest(testUrl, options);
      await HTTPRequest(testUrl, options);

      assert.strictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls.length, 1);
      assert.strictEqual(requestMock.mock.calls.length, 2);
    });

    it('should actually hit the proxy agent cache on a second call (fresh options object, since options.proxy is deleted in-place)', async () => {
      // HTTPRequest deletes `options.proxy` after use, so reusing the very same `options` object across
      // calls (as above) never truly exercises the "cached" branch on the second call - it just skips
      // the proxy branch entirely. Passing a brand new options object with the same proxy URL each time
      // is required to genuinely hit the `if (cached) return cached;` true branch.
      await HTTPRequest(testUrl, { proxy: { url: testProxyUrl } });
      await HTTPRequest(testUrl, { proxy: { url: testProxyUrl } });

      assert.strictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls.length, 1);
      assert.strictEqual(requestMock.mock.calls.length, 2);
      const firstDispatcher = requestMock.mock.calls[0].arguments[1]?.dispatcher;
      const secondDispatcher = requestMock.mock.calls[1].arguments[1]?.dispatcher;
      assert.strictEqual(firstDispatcher, secondDispatcher);
    });

    it('should create separate ProxyAgent instances for different proxy configs', async () => {
      const optionsA: ReqOptions = { proxy: { url: testProxyUrl } };
      const optionsB: ReqOptions = { proxy: { url: 'http://other-proxy.example.com:3128' } };

      await HTTPRequest(testUrl, optionsA);
      await HTTPRequest(testUrl, optionsB);

      assert.strictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls.length, 2);
    });

    it('should configure ProxyAgent with URL auth even if URL has auth', async () => {
      const options: ReqOptions = {
        proxy: {
          url: 'http://user:pass@proxy.internal:9090',
          auth: {
            type: 'url',
            username: 'proxyurluser',
            password: 'encrypted-proxyurlpass'
          }
        }
      };

      const expectedProxyAgentUri = 'http://proxyurluser:encrypted-proxyurlpass-decrypted@proxy.internal:9090/';

      await HTTPRequest(testUrl, options);

      assert.strictEqual(decryptTextMock.mock.calls.length, 1);
      assert.deepStrictEqual(decryptTextMock.mock.calls[0].arguments, ['encrypted-proxyurlpass']);
      assert.strictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls.length, 1);
      assert.deepStrictEqual((undiciModule.ProxyAgent as ReturnType<typeof mock.fn>).mock.calls[0].arguments, [
        { uri: expectedProxyAgentUri, token: undefined }
      ]);
    });
  });
});

describe('HTTPRequest with a local server', () => {
  let server: http.Server;
  let url: string;
  let handler: http.RequestListener;

  beforeEach(async () => {
    server = http.createServer((req, res) => handler(req, res));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });

  describe('with a query string in the URL', () => {
    const auths: Array<{ name: string; auth: ReqOptions['auth'] }> = [
      { name: 'no', auth: undefined },
      { name: 'basic', auth: { type: 'basic', username: 'user', password: 'pass' } },
      { name: 'bearer', auth: { type: 'bearer', token: 'token' } },
      { name: 'url', auth: { type: 'url', username: 'user', password: 'pass' } }
    ];
    let requestedUrl: string | undefined;

    beforeEach(() => {
      mock.method(encryptionService, 'decryptText', async (text: string) => text);
      requestedUrl = undefined;
      handler = (req, res) => {
        requestedUrl = req.url;
        res.end();
      };
    });

    afterEach(() => {
      mock.restoreAll();
    });

    for (const { name, auth } of auths) {
      it(`should also send the query option with ${name} authentication`, async () => {
        const requestUrl = new URL('/data?site=a%20b&all', url);

        const response = await HTTPRequest(requestUrl, { auth, query: { from: '2020-01-01T00:00:00.000Z', id: ['1', '2'] } });

        assert.strictEqual(response.statusCode, 200);
        assert.strictEqual(requestedUrl, '/data?site=a%20b&all&from=2020-01-01T00%3A00%3A00.000Z&id=1&id=2');
        // The URL of the caller is written in its logs and error messages
        assert.strictEqual(requestUrl.search, '?site=a%20b&all');
      });
    }

    it('should not change the query string when the query option is empty', async () => {
      await HTTPRequest(`${url}/data?site=a%20b&all`, { query: {} });
      assert.strictEqual(requestedUrl, '/data?site=a%20b&all');
    });

    it('should send the query option when the URL has no query string', async () => {
      await HTTPRequest(`${url}/data`, { query: { site: 'a' } });
      assert.strictEqual(requestedUrl, '/data?site=a');
    });
  });

  it('should read the whole body of a short error', async () => {
    handler = (_req, res) => {
      res.statusCode = 400;
      res.end('é'.repeat(2048));
    };

    const response = await HTTPRequest(url);

    assert.strictEqual(await readErrorBody(response), 'é'.repeat(2048));
  });

  it('should read an empty error body', async () => {
    handler = (_req, res) => {
      res.statusCode = 500;
      res.end();
    };

    assert.strictEqual(await readErrorBody(await HTTPRequest(url)), '');
  });

  it('should read only the beginning of an endless error body and close the connection', { timeout: 10_000 }, async () => {
    let connectionClosed: Promise<void> | undefined;
    handler = (_req, res) => {
      res.statusCode = 500;
      connectionClosed = new Promise(resolve => res.on('close', resolve));
      const write = () => {
        while (!res.destroyed && res.write(`a${'é'.repeat(5000)}`));
      };
      res.on('drain', write);
      write();
    };

    const response = await HTTPRequest(url);

    // The character cut by the limit is left out
    assert.strictEqual(await readErrorBody(response), `a${'é'.repeat(2047)}... (truncated)`);
    assert.strictEqual(response.statusCode, 500);
    await connectionClosed;
  });

  it('should not throw when the connection is lost while reading the error body', async () => {
    handler = (_req, res) => {
      res.writeHead(503, { 'Content-Length': '100' });
      res.write('unavailable', () => setTimeout(() => res.destroy(), 50));
    };

    const response = await HTTPRequest(url);

    assert.match(await readErrorBody(response), /^unavailable\.\.\. \(the rest of the response could not be read: .+\)$/);
  });

  it('should not throw when the request times out while reading the error body', async () => {
    handler = (_req, res) => {
      res.writeHead(503, { 'Content-Length': '100' });
      res.write('unavailable');
    };

    const response = await HTTPRequest(url, { timeout: 300 });

    assert.match(await readErrorBody(response), /^unavailable\.\.\. \(the rest of the response could not be read: .+\)$/);
  });
});
