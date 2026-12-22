import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { setImmediate } from 'node:timers/promises';
import tls from 'node:tls';
import { afterEach, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { AllowedDestination, WebServerHttpsSettings } from '../../shared/model/domain/engine.model';
import { EVERY_DESTINATION } from '../../shared/model/domain/engine.model';

import type { EngineSettings } from '../model/engine.model';
import type { TrustStore } from '../service/utils-tls';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import type { Mocked } from '../tests/utils/test-utils';
import { createMock, flushPromises, mockModule, reloadModule } from '../tests/utils/test-utils';
import { DestinationAllowList, LoopbackDestinationError } from './proxy-destinations';
import type ProxyServerClass from './proxy-server';
import { SERVER_TLS_OPTIONS } from './server-tls';

const nodeRequire = require;

// These objects stay the same for the whole file (the SUT keeps them): their functions are replaced in beforeEach
// argon2.verify treats the stored password as plain text
const argon2Exports = { __esModule: true, default: { verify: mock.fn<(hash: string, plain: string) => Promise<boolean>>() } };
// The forward proxy password is decrypted as a pass-through
const encryptionExports = { __esModule: true, encryptionService: { decryptText: (pass: string | null | undefined) => pass ?? '' } };
let logger: PinoLogger;

mockModule(nodeRequire, '../service/logger/logger.service', { loggerService: { createChildLogger: () => logger }, default: class {} });
mockModule(nodeRequire, 'argon2', argon2Exports);
mockModule(nodeRequire, '../service/encryption.service', encryptionExports);
// Tells whether the certificate served is self-signed
const utilsCertificateExports = {
  ...nodeRequire('../service/utils-certificate'),
  isSelfSignedCertificate: mock.fn((_pem: string) => false)
};
mockModule(nodeRequire, '../service/utils-certificate', utilsCertificateExports);
const {
  default: ProxyServer,
  testUpstreamProxyConnection,
  toUpstreamProxyProbeTarget,
  withoutHopByHopHeaders,
  readProxyCredentials
} = reloadModule<typeof import('./proxy-server')>(nodeRequire, './proxy-server');

const baseProxySettings: EngineSettings['proxyServer'] = {
  enabled: true,
  port: 9000,
  https: { enabled: false, certificateId: null },
  forward: { enabled: false, url: null, certificateValidation: 'standard', trustedCertificateId: null, username: null, password: null },
  username: null,
  password: null,
  allowedAddresses: [],
  allowedDestinations: [EVERY_DESTINATION]
};
const withForward = (url: string, username: string | null = null, password: string | null = null): EngineSettings['proxyServer'] => ({
  ...baseProxySettings,
  forward: { enabled: true, url, certificateValidation: 'standard', trustedCertificateId: null, username, password }
});
const withAuth: EngineSettings['proxyServer'] = { ...baseProxySettings, username: 'admin', password: 'secret' };
const basicAuth = (credentials: string) => ({ 'proxy-authorization': `Basic ${Buffer.from(credentials).toString('base64')}` });
const PROXY_AUTH_REQUIRED = 'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="OIBus Proxy"\r\n\r\n';

const buildRequest = (
  method: string,
  url: string,
  { remoteAddress = '127.0.0.1', headers = {} }: { remoteAddress?: string | null; headers?: http.IncomingHttpHeaders } = {}
) =>
  createMock<http.IncomingMessage>({
    method,
    url,
    headers,
    httpVersion: '1.1',
    socket: createMock<net.Socket>({ remoteAddress: remoteAddress ?? undefined, destroyed: false })
  });

const buildSocket = () => createMock<net.Socket>({ pipe: destination => destination, destroyed: false });

/** A promise, and the function that resolves it */
const withResolvers = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(resolvePromise => (resolve = resolvePromise));
  return { promise, resolve };
};

/** The listener registered with `on(event, …)` on a mocked emitter. */
const listener = (emitter: { on: Mock<(...args: Array<never>) => unknown> }, event: string) =>
  emitter.on.mock.calls.find(call => call.arguments[0] === event)!.arguments[1] as (...args: Array<unknown>) => void;

/** The options of a connection, without the lookup guarding the loopback destinations */
const withoutLookup = (options: unknown) => {
  const { lookup: _lookup, ...connectOptions } = options as net.TcpNetConnectOpts;
  return connectOptions;
};

/** Mocks net.createConnection to return `socket`; `connected()` runs the connection listener given by the SUT. */
const mockCreateConnection = (socket: Mocked<net.Socket>) => {
  const createConnection = mock.method(net, 'createConnection', (_options: net.NetConnectOpts, _listener: () => void) => socket);
  return { createConnection, connected: () => (createConnection.mock.calls[0].arguments[1] as () => void)() };
};

describe('ProxyServer', () => {
  let proxyServer: ProxyServerClass;
  let webServer: Mocked<http.Server>;
  let listen: Mock<(port: number, callback: () => void) => http.Server>;
  let createServer: Mock<() => unknown>;
  let getCredentials: Mock<(https: WebServerHttpsSettings) => { cert: string; key: string }>;
  let trustStore: Mocked<TrustStore>;

  beforeEach(() => {
    getCredentials = mock.fn(() => ({ cert: 'cert', key: 'key' }));
    utilsCertificateExports.isSelfSignedCertificate = mock.fn((_pem: string) => false);
    trustStore = createMock<TrustStore>({
      getRevocationList: () => ({ findRevoked: () => null })
    });
    logger = new PinoLogger();
    argon2Exports.default.verify = mock.fn(async (hash: string, plain: string) => hash === plain);

    webServer = createMock<http.Server>();
    listen = mock.fn((_port: number, callback: () => void) => {
      callback();
      return webServer;
    });
    createServer = mock.method(http, 'createServer', () => ({ listen }));

    proxyServer = new ProxyServer(false, getCredentials, trustStore);
    proxyServer['settings'] = { ...baseProxySettings };
    proxyServer['destinations'] = new DestinationAllowList(baseProxySettings.allowedDestinations);
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should only allow local connections before it starts', () => {
    assert.strictEqual(proxyServer['allowList'].allows('127.0.0.1'), true);
    assert.strictEqual(proxyServer['allowList'].allows('192.168.0.1'), false);
  });

  it('should allow the addresses of its settings once started', () => {
    proxyServer.start({ ...baseProxySettings, allowedAddresses: [{ address: '192.168.0.0/24', description: 'Devices' }] });
    assert.strictEqual(proxyServer['allowList'].allows('192.168.0.1'), true);
    assert.strictEqual(proxyServer['allowList'].allows('10.0.0.1'), false);
  });

  it('should initialize the webserver on start', () => {
    proxyServer.start({ ...baseProxySettings, port: 9000 });

    assert.strictEqual(createServer.mock.calls.length, 1);
    assert.strictEqual(listen.mock.calls.length, 1);
    assert.deepStrictEqual(listen.mock.calls[0].arguments[0], 9000);
    assert.strictEqual(logger.info.mock.calls.length, 1);
    assert.deepStrictEqual(logger.info.mock.calls[0].arguments, ['Start proxy server on port 9000 (HTTP).']);
  });

  it('should not initialize the webserver when disabled', () => {
    proxyServer.start({ ...baseProxySettings, enabled: false });

    assert.strictEqual(createServer.mock.calls.length, 0);
  });

  it('should serve HTTPS with the certificate of the store when HTTPS is enabled', () => {
    const createHttpsServer = mock.method(https, 'createServer', () => ({ listen }));
    const httpsSettings = { enabled: true, certificateId: 'certificate-id' };

    proxyServer.start({ ...baseProxySettings, https: httpsSettings });

    assert.deepStrictEqual(getCredentials.mock.calls[0].arguments, [httpsSettings]);
    assert.deepStrictEqual(createHttpsServer.mock.calls[0].arguments, [{ cert: 'cert', key: 'key', ...SERVER_TLS_OPTIONS }]);
    assert.strictEqual(createServer.mock.calls.length, 0);
    assert.deepStrictEqual(logger.info.mock.calls[0].arguments, ['Start proxy server on port 9000 (HTTPS).']);
  });

  it('should tell what it serves once it listens, and nothing once stopped', () => {
    assert.strictEqual(proxyServer.served, null);
    proxyServer.start({ ...baseProxySettings });
    assert.deepStrictEqual(proxyServer.served, { protocol: 'http' });

    mock.method(https, 'createServer', () => ({ listen }));
    utilsCertificateExports.isSelfSignedCertificate.mock.mockImplementation(() => true);
    proxyServer.start({ ...baseProxySettings, https: { enabled: true, certificateId: 'certificate-id' } });
    assert.deepStrictEqual(proxyServer.served, { protocol: 'https', certificateId: 'certificate-id', selfSigned: true });

    proxyServer.stop();
    assert.strictEqual(proxyServer.served, null);
  });

  it('should tell nothing of a server stopped before it listens', () => {
    listen.mock.mockImplementation((_port: number, _callback: () => void) => webServer);
    proxyServer.start({ ...baseProxySettings, username: 'user', password: 'pass' });
    proxyServer.stop();
    // the server listens once stopped
    listen.mock.calls[0].arguments[1]();

    assert.strictEqual(proxyServer.served, null);
    assert.strictEqual(logger.info.mock.calls.length, 0);
    assert.strictEqual(logger.warn.mock.calls.length, 0);
  });

  it('should warn at start while it serves HTTP, or HTTPS with a self-signed certificate', () => {
    const credentials = { username: 'user', password: 'pass' };
    proxyServer.start({ ...baseProxySettings, ...credentials });
    assert.deepStrictEqual(
      logger.warn.mock.calls.map(call => call.arguments),
      [['The proxy server serves HTTP: its clients send their credentials in clear. Enable HTTPS in the proxy server settings']]
    );

    mock.method(https, 'createServer', () => ({ listen }));
    logger.warn.mock.resetCalls();
    proxyServer.start({ ...baseProxySettings, ...credentials, https: { enabled: true, certificateId: 'certificate-id' } });
    assert.strictEqual(logger.warn.mock.calls.length, 0);

    utilsCertificateExports.isSelfSignedCertificate.mock.mockImplementation(() => true);
    proxyServer.start({ ...baseProxySettings, ...credentials, https: { enabled: true, certificateId: 'certificate-id' } });
    assert.deepStrictEqual(utilsCertificateExports.isSelfSignedCertificate.mock.calls.at(-1)?.arguments, ['cert']);
    assert.deepStrictEqual(
      logger.warn.mock.calls.map(call => call.arguments),
      [
        [
          'The proxy server serves HTTPS with a self-signed certificate: its clients cannot validate it unless they trust it ' +
            'explicitly. Import a certificate issued by a certification authority they trust, with its private key, and select ' +
            'it in the proxy server settings'
        ]
      ]
    );
  });

  it('should not start when its certificate cannot serve HTTPS', () => {
    const createHttpsServer = mock.method(https, 'createServer', () => ({ listen }));
    getCredentials.mock.mockImplementation(() => {
      throw new Error('Certificate "certificate-id" not found');
    });

    proxyServer.start({ ...baseProxySettings, https: { enabled: true, certificateId: 'certificate-id' } });

    assert.strictEqual(createHttpsServer.mock.calls.length, 0);
    assert.strictEqual(listen.mock.calls.length, 0);
    assert.strictEqual(proxyServer['webServer'], null);
    assert.strictEqual(proxyServer.served, null);
    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, [
      'Proxy server not started: cannot serve HTTPS with its certificate: Certificate "certificate-id" not found'
    ]);
  });

  it('should store settings on start', () => {
    const settings: EngineSettings['proxyServer'] = { ...baseProxySettings, username: 'user', password: 'pass' };
    proxyServer.start(settings);
    assert.deepStrictEqual(proxyServer['settings'], settings);
  });

  it('should stop the webserver', () => {
    proxyServer['webServer'] = webServer;

    proxyServer.stop();

    assert.strictEqual(webServer.close.mock.calls.length, 1);
  });

  it("should not stop if webserver wasn't started", () => {
    proxyServer.start({ ...baseProxySettings, enabled: false });

    proxyServer.stop();

    assert.strictEqual(proxyServer['webServer'], null);
    assert.strictEqual(webServer.close.mock.calls.length, 0);
  });

  it('should forward http requests from allowed addresses to their target', async () => {
    const targetRequest = createMock<http.ClientRequest>();
    const request = mock.method(http, 'request', (_url: URL, _options: http.RequestOptions) => targetRequest);
    const mockReq = buildRequest('GET', 'http://example.com:8080/a/b?x=1', { headers: { host: 'example.com:8080', accept: 'text/html' } });
    const mockRes = createMock<http.ServerResponse>();

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.strictEqual(request.mock.calls.length, 1);
    const [url, options] = request.mock.calls[0].arguments;
    assert.strictEqual(String(url), 'http://example.com:8080/a/b?x=1');
    const { lookup, ...requestOptions } = options;
    assert.deepStrictEqual(requestOptions, { method: 'GET', headers: { host: 'example.com:8080', accept: 'text/html' } });
    assert.strictEqual(typeof lookup, 'function');
    assert.strictEqual(mockReq.pipe.mock.calls[0].arguments[0], targetRequest);

    // the response, without the headers of the connection of the target
    const targetResponse = createMock<http.IncomingMessage>({
      statusCode: 404,
      statusMessage: 'Nothing Here',
      headers: { 'content-type': 'text/plain', connection: 'keep-alive', 'keep-alive': 'timeout=5', 'transfer-encoding': 'chunked' }
    });
    listener(targetRequest, 'response')(targetResponse);
    assert.strictEqual(mockRes.statusMessage, 'Nothing Here');
    assert.deepStrictEqual(mockRes.writeHead.mock.calls[0].arguments, [404, { 'content-type': 'text/plain' }]);
    assert.strictEqual(targetResponse.pipe.mock.calls[0].arguments[0], mockRes);
  });

  it('should keep the status text of the response when the target sends none', async () => {
    const targetRequest = createMock<http.ClientRequest>();
    mock.method(http, 'request', () => targetRequest);
    const mockRes = createMock<http.ServerResponse>({ statusMessage: 'OK' });

    await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com/'), mockRes);
    listener(targetRequest, 'response')(createMock<http.IncomingMessage>({ statusCode: 200, statusMessage: '', headers: {} }));

    assert.strictEqual(mockRes.statusMessage, 'OK');
  });

  it('should stop the request to the target when the client leaves before the end', async () => {
    const targetRequest = createMock<http.ClientRequest>();
    mock.method(http, 'request', () => targetRequest);
    const mockRes = createMock<http.ServerResponse>({ writableFinished: false });

    await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com/'), mockRes);
    const targetResponse = createMock<http.IncomingMessage>({ statusCode: 200, statusMessage: 'OK', headers: {} });
    listener(targetRequest, 'response')(targetResponse);
    listener(mockRes, 'close')();

    assert.strictEqual(targetRequest.destroy.mock.calls.length, 1);
    // the errors of the stopped request are expected
    listener(targetResponse, 'error')(new Error('aborted'));
    listener(targetRequest, 'error')(new Error('socket hang up'));
    assert.strictEqual(logger.error.mock.calls.length, 0);
    assert.strictEqual(mockRes.destroy.mock.calls.length, 0);
    assert.strictEqual(mockRes.end.mock.calls.length, 0);
  });

  it('should not stop the request to the target once the response is sent', async () => {
    const targetRequest = createMock<http.ClientRequest>();
    mock.method(http, 'request', () => targetRequest);
    const mockRes = createMock<http.ServerResponse>({ writableFinished: true });

    await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com/'), mockRes);
    listener(mockRes, 'close')();

    assert.strictEqual(targetRequest.destroy.mock.calls.length, 0);
  });

  it('should cut the response when the target fails in the middle of its body', async () => {
    const targetRequest = createMock<http.ClientRequest>();
    mock.method(http, 'request', () => targetRequest);
    const mockRes = createMock<http.ServerResponse>();

    await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com/'), mockRes);
    const targetResponse = createMock<http.IncomingMessage>({ statusCode: 200, statusMessage: 'OK', headers: {} });
    listener(targetRequest, 'response')(targetResponse);
    listener(targetResponse, 'error')(new Error('aborted'));

    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['Proxy server error: aborted']);
    assert.strictEqual(mockRes.destroy.mock.calls.length, 1);
  });

  it('should leave out the headers that describe one connection, and those the Connection header names', () => {
    assert.deepStrictEqual(
      withoutHopByHopHeaders({
        accept: 'text/html',
        connection: 'Keep-Alive, X-Hop',
        'keep-alive': 'timeout=5',
        'x-hop': 'value',
        te: 'trailers',
        trailer: 'expires',
        upgrade: 'websocket',
        'proxy-authorization': 'Basic abc',
        'proxy-authenticate': 'Basic',
        'proxy-connection': 'keep-alive',
        'transfer-encoding': 'chunked'
      }),
      { accept: 'text/html' }
    );
    assert.deepStrictEqual(withoutHopByHopHeaders({ accept: 'text/html' }), { accept: 'text/html' });
    // The headers a message cannot be read without are kept, whatever Connection names
    const required = { host: 'example.com', 'content-length': '3' };
    assert.deepStrictEqual(withoutHopByHopHeaders({ ...required, connection: 'Host, Content-Length' }), required);
  });

  it('should not forward the headers meant for the proxy', async () => {
    proxyServer['settings'] = withAuth;
    const request = mock.method(http, 'request', (_url: URL, _options: http.RequestOptions) => createMock<http.ClientRequest>());

    await proxyServer['handleHttpRequest'](
      buildRequest('GET', 'http://example.com/', { headers: { ...basicAuth('admin:secret'), 'proxy-connection': 'keep-alive' } }),
      createMock<http.ServerResponse>()
    );

    assert.deepStrictEqual(request.mock.calls[0].arguments[1].headers, { host: 'example.com' });
  });

  it('should forward https:// URLs over TLS', async () => {
    const request = mock.method(https, 'request', (_url: URL, _options: http.RequestOptions) => createMock<http.ClientRequest>());

    await proxyServer['handleHttpRequest'](buildRequest('GET', 'https://example.com/'), createMock<http.ServerResponse>());

    assert.strictEqual(String(request.mock.calls[0].arguments[0]), 'https://example.com/');
  });

  it('should reject http requests whose URL is not an absolute http one', async () => {
    const request = mock.method(http, 'request', () => createMock<http.ClientRequest>());
    for (const url of ['/relative', 'ftp://example.com/']) {
      const mockRes = createMock<http.ServerResponse>();

      await proxyServer['handleHttpRequest'](buildRequest('GET', url), mockRes);

      assert.deepStrictEqual(mockRes.writeHead.mock.calls[0].arguments, [400, { 'Content-Type': 'text/plain' }]);
      assert.deepStrictEqual(mockRes.end.mock.calls[0].arguments, ['Bad Request']);
    }
    assert.strictEqual(request.mock.calls.length, 0);
  });

  it('should block http requests from addresses not allowed', async () => {
    const mockReq = buildRequest('GET', 'http://example.com', { remoteAddress: '192.168.0.1' });
    const mockRes = createMock<http.ServerResponse>();

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.deepStrictEqual(mockRes.writeHead.mock.calls[0].arguments, [403, { 'Content-Type': 'text/plain' }]);
    assert.deepStrictEqual(mockRes.end.mock.calls[0].arguments, ['Forbidden']);
  });

  it('should block http requests if remote address is not provided', async () => {
    const mockRes = createMock<http.ServerResponse>();

    await proxyServer['handleHttpRequest'](buildRequest('GET', 'example.com', { remoteAddress: null }), mockRes);

    assert.deepStrictEqual(mockRes.writeHead.mock.calls[0].arguments, [403, { 'Content-Type': 'text/plain' }]);
    assert.deepStrictEqual(mockRes.end.mock.calls[0].arguments, ['Forbidden']);
  });

  it('should allow https requests from allowed addresses', async () => {
    const clientSocket = buildSocket();
    const targetSocket = buildSocket();
    const { createConnection, connected } = mockCreateConnection(targetSocket);

    await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'example.com:443'), clientSocket, Buffer.from(''));
    connected();

    assert.strictEqual(createConnection.mock.calls.length, 1);
    assert.deepStrictEqual(withoutLookup(createConnection.mock.calls[0].arguments[0]), { host: 'example.com', port: 443 });
    assert.deepStrictEqual(targetSocket.write.mock.calls[0].arguments[0], Buffer.from(''));
    assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 200 Connection established\r\n\r\n');
    assert.strictEqual(clientSocket.pipe.mock.calls[0].arguments[0], targetSocket);
    assert.strictEqual(targetSocket.pipe.mock.calls[0].arguments[0], clientSocket);
    assert.strictEqual(targetSocket.on.mock.calls[0].arguments[0], 'error');
    assert.strictEqual(clientSocket.on.mock.calls[0].arguments[0], 'error');
  });

  it('should block https requests from addresses not allowed', async () => {
    const mockReq = buildRequest('CONNECT', 'example.com:443', { remoteAddress: '192.168.0.1' });
    const clientSocket = buildSocket();

    await proxyServer['handleHttpsRequest'](mockReq, clientSocket, Buffer.from(''));

    assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 403 Forbidden\r\n\r\n');
    assert.strictEqual(clientSocket.end.mock.calls.length, 1);
  });

  it('should handle webserver errors', () => {
    proxyServer.start({ ...baseProxySettings, port: 9000 });

    listener(webServer, 'error')(new Error('proxy error'));

    assert.strictEqual(logger.error.mock.calls.length, 1);
    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['proxy error']);
  });

  it('should answer 502 when the target of an http request cannot be reached', async () => {
    const targetRequest = createMock<http.ClientRequest>();
    mock.method(http, 'request', () => targetRequest);
    const mockRes = createMock<http.ServerResponse>({ headersSent: false });

    await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com/'), mockRes);
    listener(targetRequest, 'error')(new Error('connect ECONNREFUSED'));

    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['Proxy server error: connect ECONNREFUSED']);
    assert.deepStrictEqual(mockRes.writeHead.mock.calls[0].arguments, [502]);
    assert.strictEqual(mockRes.end.mock.calls.length, 1);
  });

  it('should cut the response when the request to the target fails after answering', async () => {
    const targetRequest = createMock<http.ClientRequest>();
    mock.method(http, 'request', () => targetRequest);
    const mockRes = createMock<http.ServerResponse>({ headersSent: true });

    await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com/'), mockRes);
    listener(targetRequest, 'error')(new Error('socket hang up'));

    assert.strictEqual(mockRes.writeHead.mock.calls.length, 0);
    assert.strictEqual(mockRes.end.mock.calls.length, 0);
    assert.strictEqual(mockRes.destroy.mock.calls.length, 1);
  });

  it('should handle https socket errors', async () => {
    const error = new Error('error');
    const mockReq = buildRequest('CONNECT', 'example.com:443');
    const clientSocket = buildSocket();
    const targetSocket = buildSocket();
    const { createConnection, connected } = mockCreateConnection(targetSocket);

    await proxyServer['handleHttpsRequest'](mockReq, clientSocket, Buffer.from(''));
    connected();

    assert.strictEqual(createConnection.mock.calls.length, 1);
    assert.deepStrictEqual(withoutLookup(createConnection.mock.calls[0].arguments[0]), { host: 'example.com', port: 443 });
    assert.deepStrictEqual(targetSocket.write.mock.calls[0].arguments[0], Buffer.from(''));
    assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 200 Connection established\r\n\r\n');
    assert.strictEqual(clientSocket.pipe.mock.calls[0].arguments[0], targetSocket);
    assert.strictEqual(targetSocket.pipe.mock.calls[0].arguments[0], clientSocket);
    assert.strictEqual(targetSocket.on.mock.calls[0].arguments[0], 'error');
    assert.strictEqual(clientSocket.on.mock.calls[0].arguments[0], 'error');

    // target socket error triggers logger and client socket cleanup
    listener(targetSocket, 'error')(error);
    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, [`Proxy server error on target socket: ${error.message}`]);
    assert.deepStrictEqual(clientSocket.write.mock.calls[1].arguments[0], `HTTP/${mockReq.httpVersion} 500 Connection error\r\n\r\n`);
    assert.strictEqual(clientSocket.end.mock.calls.length, 1);

    // client socket error triggers logger and target socket cleanup
    listener(clientSocket, 'error')(error);
    assert.deepStrictEqual(logger.error.mock.calls[1].arguments, [`Proxy server error on client socket: ${error.message}`]);
    assert.strictEqual(targetSocket.end.mock.calls.length, 1);
  });

  it('should allow bad ip if ignoreIpFilter is set to true', async () => {
    proxyServer = new ProxyServer(true, getCredentials, trustStore);
    proxyServer['settings'] = { ...baseProxySettings };
    proxyServer['destinations'] = new DestinationAllowList(baseProxySettings.allowedDestinations);
    const clientSocket = buildSocket();
    const targetSocket = buildSocket();
    const { createConnection, connected } = mockCreateConnection(targetSocket);

    await proxyServer['handleHttpsRequest'](
      buildRequest('CONNECT', 'example.com:443', { remoteAddress: null }),
      clientSocket,
      Buffer.from('')
    );
    connected();

    assert.strictEqual(createConnection.mock.calls.length, 1);
    assert.deepStrictEqual(withoutLookup(createConnection.mock.calls[0].arguments[0]), { host: 'example.com', port: 443 });
    assert.deepStrictEqual(targetSocket.write.mock.calls[0].arguments[0], Buffer.from(''));
    assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 200 Connection established\r\n\r\n');
  });

  it('should catch error on connection error', async () => {
    proxyServer = new ProxyServer(true, getCredentials, trustStore);
    proxyServer['settings'] = { ...baseProxySettings };
    proxyServer['destinations'] = new DestinationAllowList(baseProxySettings.allowedDestinations);
    const createConnection = mock.method(net, 'createConnection', () => {
      throw new Error('connection error');
    });

    await proxyServer['handleHttpsRequest'](
      buildRequest('CONNECT', 'example.com:443', { remoteAddress: null }),
      buildSocket(),
      Buffer.from('')
    );

    assert.strictEqual(createConnection.mock.calls.length, 1);
    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['Proxy server error: connection error']);
  });

  describe('with an upstream proxy', () => {
    let upstreamRequest: Mocked<http.ClientRequest>;
    let request: Mock<(options: http.RequestOptions, callback?: (res: unknown) => void) => http.ClientRequest>;

    beforeEach(() => {
      upstreamRequest = createMock<http.ClientRequest>();
      request = mock.method(http, 'request', (_options: http.RequestOptions, _callback?: (res: unknown) => void) => upstreamRequest);
    });

    it('should forward http requests to upstream proxy', async () => {
      proxyServer['settings'] = withForward('http://upstream-proxy:3128');
      // the credentials of the client are for this proxy, not the upstream one
      const mockReq = buildRequest('GET', 'http://example.com/', { headers: { host: 'example.com', 'proxy-authorization': 'Basic abc' } });
      const mockRes = createMock<http.ServerResponse>();

      await proxyServer['handleHttpRequest'](mockReq, mockRes);

      assert.strictEqual(request.mock.calls.length, 1);
      const opts = request.mock.calls[0].arguments[0];
      assert.strictEqual(opts.host, 'upstream-proxy');
      assert.strictEqual(opts.port, 3128);
      assert.strictEqual(opts.method, 'GET');
      assert.strictEqual(opts.path, 'http://example.com/');
      assert.deepStrictEqual(opts.headers, { host: 'example.com' });
      assert.strictEqual(mockReq.pipe.mock.calls[0].arguments[0], upstreamRequest);

      const upstreamResponse = createMock<http.IncomingMessage>({
        statusCode: 200,
        statusMessage: 'OK',
        headers: { 'content-type': 'text/html' }
      });
      listener(upstreamRequest, 'response')(upstreamResponse);
      assert.deepStrictEqual(mockRes.writeHead.mock.calls[0].arguments, [200, { 'content-type': 'text/html' }]);
      assert.strictEqual(upstreamResponse.pipe.mock.calls[0].arguments[0], mockRes);
    });

    it('should forward http requests to upstream proxy with credentials', async () => {
      proxyServer['settings'] = withForward('http://upstream-proxy:3128', 'user', 'pass');

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com/'), createMock<http.ServerResponse>());

      const opts = request.mock.calls[0].arguments[0];
      const expectedCred = Buffer.from('user:pass').toString('base64');
      assert.strictEqual((opts.headers as Record<string, string>)['Proxy-Authorization'], `Basic ${expectedCred}`);
    });

    it('should handle upstream proxy http error', async () => {
      proxyServer['settings'] = withForward('http://upstream-proxy:3128');
      const mockRes = createMock<http.ServerResponse>({ headersSent: false });

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com/'), mockRes);
      listener(upstreamRequest, 'error')(new Error('upstream failed'));

      assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['Upstream proxy error: upstream failed']);
      assert.deepStrictEqual(mockRes.writeHead.mock.calls[0].arguments, [502]);
      assert.strictEqual(mockRes.end.mock.calls.length, 1);
    });

    it('should handle malformed upstream proxy URL for http forwarding', async () => {
      proxyServer['settings'] = withForward('not-a-valid-url');
      const mockRes = createMock<http.ServerResponse>();

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com/'), mockRes);

      assert.deepStrictEqual(logger.error.mock.calls[0].arguments, [
        'Proxy server error: Upstream proxy URL "not-a-valid-url" must start with http:// or https://'
      ]);
      assert.deepStrictEqual(mockRes.writeHead.mock.calls[0].arguments, [500]);
      assert.strictEqual(mockRes.end.mock.calls.length, 1);
    });

    it('should default upstream http proxy port to 80 when not specified', async () => {
      proxyServer['settings'] = withForward('http://upstream-proxy');

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com/'), createMock<http.ServerResponse>());

      assert.strictEqual(request.mock.calls[0].arguments[0].port, 80);
    });

    it('should forward https CONNECT to upstream proxy and pipe on 200', async () => {
      proxyServer['settings'] = withForward('http://upstream-proxy:3128');
      const clientSocket = buildSocket();
      const upstreamSocket = buildSocket();
      const { createConnection, connected } = mockCreateConnection(upstreamSocket);

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'example.com:443'), clientSocket, Buffer.from(''));

      assert.deepStrictEqual(createConnection.mock.calls[0].arguments[0], { host: 'upstream-proxy', port: 3128 });
      connected();
      assert.deepStrictEqual(
        upstreamSocket.write.mock.calls[0].arguments[0],
        'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n'
      );

      listener(upstreamSocket, 'data')(Buffer.from('HTTP/1.1 200 Connection established\r\n\r\n'));

      assert.ok(upstreamSocket.removeListener.mock.calls.length > 0);
      assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 200 Connection established\r\n\r\n');
      assert.strictEqual(clientSocket.pipe.mock.calls[0].arguments[0], upstreamSocket);
      assert.strictEqual(upstreamSocket.pipe.mock.calls[0].arguments[0], clientSocket);
    });

    it('should handle upstream proxy rejection of CONNECT', async () => {
      proxyServer['settings'] = withForward('http://upstream-proxy:3128');
      const clientSocket = buildSocket();
      const upstreamSocket = buildSocket();
      const { connected } = mockCreateConnection(upstreamSocket);

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'example.com:443'), clientSocket, Buffer.from(''));
      connected();
      listener(upstreamSocket, 'data')(Buffer.from('HTTP/1.1 407 Proxy Auth Required\r\n\r\n'));

      assert.strictEqual(logger.error.mock.calls.length, 1);
      assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 502 Bad Gateway\r\n\r\n');
      assert.strictEqual(clientSocket.end.mock.calls.length, 1);
      assert.strictEqual(upstreamSocket.end.mock.calls.length, 1);
    });

    it('should handle upstream proxy socket error on HTTPS CONNECT', async () => {
      proxyServer['settings'] = withForward('http://upstream-proxy:3128');
      const clientSocket = buildSocket();
      const upstreamSocket = buildSocket();
      mockCreateConnection(upstreamSocket);

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'example.com:443'), clientSocket, Buffer.from(''));
      listener(upstreamSocket, 'error')(new Error('upstream socket failed'));

      assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['Upstream proxy error: upstream socket failed']);
      assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 502 Bad Gateway\r\n\r\n');
      assert.strictEqual(clientSocket.end.mock.calls.length, 1);
      assert.ok(upstreamSocket.removeListener.mock.calls.length > 0);
    });

    it('should answer the client when the upstream proxy URL is malformed for https CONNECT forwarding', async () => {
      proxyServer['settings'] = withForward('not-a-valid-url');
      const clientSocket = buildSocket();

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'example.com:443'), clientSocket, Buffer.from(''));

      assert.deepStrictEqual(logger.error.mock.calls[0].arguments, [
        'Upstream proxy error: Upstream proxy URL "not-a-valid-url" must start with http:// or https://'
      ]);
      assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 502 Bad Gateway\r\n\r\n');
      assert.strictEqual(clientSocket.end.mock.calls.length, 1);
    });

    it('should answer the client when the certificate the https upstream proxy is validated against cannot be read', async () => {
      proxyServer['settings'] = {
        ...baseProxySettings,
        forward: {
          enabled: true,
          url: 'https://upstream-proxy:8443',
          certificateValidation: 'trusted',
          trustedCertificateId: 'revoked-certificate',
          username: null,
          password: null
        }
      };
      trustStore.getTrustedCertificate = mock.fn(() => {
        throw new Error('Certificate "Upstream proxy" is revoked');
      });
      const tlsConnect = mock.method(tls, 'connect', () => buildSocket());
      const clientSocket = buildSocket();

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'example.com:443'), clientSocket, Buffer.from(''));

      assert.strictEqual(tlsConnect.mock.calls.length, 0);
      assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['Upstream proxy error: Certificate "Upstream proxy" is revoked']);
      assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 502 Bad Gateway\r\n\r\n');
      assert.strictEqual(clientSocket.end.mock.calls.length, 1);
    });

    it('should default upstream https proxy port to 80 when not specified and add credentials', async () => {
      proxyServer['settings'] = withForward('http://upstream-proxy', 'user', 'pass');
      const upstreamSocket = buildSocket();
      const { createConnection, connected } = mockCreateConnection(upstreamSocket);

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'example.com:443'), buildSocket(), Buffer.from(''));
      connected();

      assert.strictEqual((createConnection.mock.calls[0].arguments[0] as net.TcpNetConnectOpts).port, 80);
      const expectedCred = Buffer.from('user:pass').toString('base64');
      assert.deepStrictEqual(
        upstreamSocket.write.mock.calls[0].arguments[0],
        ['CONNECT example.com:443 HTTP/1.1', 'Host: example.com:443', `Proxy-Authorization: Basic ${expectedCred}`, '', ''].join('\r\n')
      );
    });

    it('should buffer partial header chunks before evaluating upstream CONNECT response', async () => {
      proxyServer['settings'] = withForward('http://upstream-proxy:3128');
      const clientSocket = buildSocket();
      const upstreamSocket = buildSocket();
      mockCreateConnection(upstreamSocket);

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'example.com:443'), clientSocket, Buffer.from(''));
      const onData = listener(upstreamSocket, 'data');

      // First partial chunk without a full header terminator: should be buffered, not acted upon
      onData(Buffer.from('HTTP/1.1 200 Connection'));
      assert.strictEqual(upstreamSocket.removeListener.mock.calls.length, 0);
      assert.strictEqual(clientSocket.write.mock.calls.length, 0);

      // Second chunk completes the header
      onData(Buffer.from(' established\r\n\r\n'));
      assert.strictEqual(upstreamSocket.removeListener.mock.calls.length, 1);
      assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 200 Connection established\r\n\r\n');
    });

    it('should end upstream socket when the client socket errors during https forwarding', async () => {
      proxyServer['settings'] = withForward('http://upstream-proxy:3128');
      const clientSocket = buildSocket();
      const upstreamSocket = buildSocket();
      mockCreateConnection(upstreamSocket);

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'example.com:443'), clientSocket, Buffer.from(''));
      listener(clientSocket, 'error')(new Error('client socket failed'));

      assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['Proxy server error on client socket: client socket failed']);
      assert.strictEqual(upstreamSocket.end.mock.calls.length, 1);
    });
  });

  describe('with an https upstream proxy', () => {
    it('should forward http requests over TLS, validating its certificate', async () => {
      const upstreamRequest = createMock<http.ClientRequest>();
      const request = mock.method(https, 'request', (_options: https.RequestOptions) => upstreamRequest);
      proxyServer['settings'] = withForward('https://upstream-proxy');

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com/'), createMock<http.ServerResponse>());

      const options = request.mock.calls[0].arguments[0] as https.RequestOptions;
      assert.strictEqual(options.host, 'upstream-proxy');
      assert.strictEqual(options.port, 443);
      assert.strictEqual(options.servername, 'upstream-proxy');
      assert.strictEqual(typeof options.checkServerIdentity, 'function');
    });

    it('should open the CONNECT tunnel over TLS, without server name for an IP address', async () => {
      proxyServer['settings'] = withForward('https://10.0.0.1:8443');
      const upstreamSocket = buildSocket();
      const connect = mock.method(tls, 'connect', (_options: tls.ConnectionOptions, _listener: () => void) => upstreamSocket);

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'example.com:443'), buildSocket(), Buffer.from(''));
      (connect.mock.calls[0].arguments[1] as () => void)();

      const options = connect.mock.calls[0].arguments[0] as tls.ConnectionOptions;
      assert.strictEqual(options.host, '10.0.0.1');
      assert.strictEqual(options.port, 8443);
      assert.strictEqual(options.servername, undefined);
      assert.deepStrictEqual(
        upstreamSocket.write.mock.calls[0].arguments[0],
        'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n'
      );
    });

    it('should tell how to trust the certificate of the upstream proxy when it does not validate', async () => {
      proxyServer['settings'] = withForward('https://upstream-proxy');
      const upstreamSocket = buildSocket();
      mock.method(tls, 'connect', () => upstreamSocket);

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'example.com:443'), buildSocket(), Buffer.from(''));
      listener(upstreamSocket, 'error')(Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }));

      assert.deepStrictEqual(logger.error.mock.calls[0].arguments, [
        'The certificate of the upstream proxy https://upstream-proxy does not validate (self-signed certificate): test the forward ' +
          'proxy in the proxy server settings to review its certificate and trust it'
      ]);
    });
  });

  describe('upstream proxy test', () => {
    it('should read the certificate of an https upstream proxy only', () => {
      assert.deepStrictEqual(toUpstreamProxyProbeTarget('https://upstream-proxy:8443'), {
        url: 'https://upstream-proxy:8443',
        defaultPort: 443,
        proxy: null,
        timeoutMs: 10_000
      });
      assert.strictEqual(toUpstreamProxyProbeTarget('http://upstream-proxy:3128'), null);
      assert.strictEqual(toUpstreamProxyProbeTarget(null), null);
    });

    it('should succeed once connected to the upstream proxy', async () => {
      const socket = buildSocket();
      const { createConnection, connected } = mockCreateConnection(socket);

      const result = testUpstreamProxyConnection('http://upstream-proxy:3128', {});
      connected();
      await result;

      assert.deepStrictEqual(createConnection.mock.calls[0].arguments[0], { host: 'upstream-proxy', port: 3128 });
      assert.strictEqual(socket.end.mock.calls.length, 1);
    });

    it('should refuse an upstream proxy URL which is not an http:// or https:// one', async () => {
      await assert.rejects(
        testUpstreamProxyConnection('socks5://upstream-proxy:1080', {}),
        new Error('Upstream proxy URL "socks5://upstream-proxy:1080" must start with http:// or https://')
      );
      await assert.rejects(testUpstreamProxyConnection('', {}), new Error('Upstream proxy URL not specified'));
    });

    it('should fail when the connection fails', async () => {
      const socket = buildSocket();
      mockCreateConnection(socket);

      const result = testUpstreamProxyConnection('http://upstream-proxy:3128', {});
      listener(socket, 'error')(new Error('ECONNREFUSED'));

      await assert.rejects(result, new Error('ECONNREFUSED'));
    });

    it('should fail when the connection times out', async () => {
      const socket = buildSocket();
      mockCreateConnection(socket);

      const result = testUpstreamProxyConnection('http://upstream-proxy:3128', {});
      (socket.setTimeout.mock.calls[0].arguments[1] as () => void)();

      await assert.rejects(result, new Error('Connection to the upstream proxy http://upstream-proxy:3128 timed out after 10000 ms'));
      assert.strictEqual(socket.destroy.mock.calls.length, 1);
    });
  });

  describe('allowed destinations', () => {
    const restrictTo = (...hosts: Array<string>) => {
      proxyServer['destinations'] = new DestinationAllowList(hosts.map(host => ({ host, port: 443 })));
    };

    it('should allow the destinations of its settings once started', () => {
      proxyServer.start({ ...baseProxySettings, allowedDestinations: [{ host: '*.example.com', port: 443, description: 'Cloud' }] });

      assert.strictEqual(proxyServer['destinations'].allows('api.example.com', 443), true);
      assert.strictEqual(proxyServer['destinations'].allows('api.example.com', 80), false);
    });

    it('should refuse the http requests to a destination not allowed, and log it', async () => {
      restrictTo('*.example.com');
      const request = mock.method(http, 'request', () => createMock<http.ClientRequest>());
      const mockRes = createMock<http.ServerResponse>();

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'https://internal.plant.local/secret?token=abc'), mockRes);

      assert.strictEqual(request.mock.calls.length, 0);
      assert.deepStrictEqual(mockRes.writeHead.mock.calls[0].arguments, [403, { 'Content-Type': 'text/plain' }]);
      assert.deepStrictEqual(mockRes.end.mock.calls[0].arguments, ['Forbidden']);
      assert.deepStrictEqual(logger.trace.mock.calls[0].arguments, [
        'Proxy server: GET internal.plant.local:443 from 127.0.0.1 (anonymous) refused: destination not allowed'
      ]);
    });

    it('should refuse the CONNECT requests to a destination not allowed, and log it', async () => {
      restrictTo('*.example.com');
      const createConnection = mock.method(net, 'createConnection', () => buildSocket());
      const clientSocket = buildSocket();

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'internal.plant.local:443'), clientSocket, Buffer.from(''));

      assert.strictEqual(createConnection.mock.calls.length, 0);
      assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 403 Forbidden\r\n\r\n');
      assert.strictEqual(clientSocket.end.mock.calls.length, 1);
      assert.deepStrictEqual(logger.trace.mock.calls[0].arguments, [
        'Proxy server: CONNECT internal.plant.local:443 from 127.0.0.1 (anonymous) refused: destination not allowed'
      ]);
    });

    it('should refuse the requests to a destination not allowed before forwarding them to the upstream proxy', async () => {
      proxyServer['settings'] = withForward('http://upstream-proxy:3128');
      restrictTo('*.example.com');
      const request = mock.method(http, 'request', () => createMock<http.ClientRequest>());
      const createConnection = mock.method(net, 'createConnection', () => buildSocket());
      const clientSocket = buildSocket();

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://internal.plant.local/'), createMock<http.ServerResponse>());
      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'internal.plant.local:443'), clientSocket, Buffer.from(''));

      assert.strictEqual(request.mock.calls.length, 0);
      assert.strictEqual(createConnection.mock.calls.length, 0);
      assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 403 Forbidden\r\n\r\n');
    });

    it('should refuse the loopback destinations, even with every destination allowed', async () => {
      const clientSocket = buildSocket();

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', '127.0.0.1:2223'), clientSocket, Buffer.from(''));

      assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 403 Forbidden\r\n\r\n');
      assert.deepStrictEqual(logger.trace.mock.calls[0].arguments, [
        'Proxy server: CONNECT 127.0.0.1:2223 from 127.0.0.1 (anonymous) refused: destination not allowed'
      ]);
    });

    it('should refuse a CONNECT request to a host name resolving to a loopback address', async () => {
      const clientSocket = buildSocket();
      const targetSocket = buildSocket();
      mockCreateConnection(targetSocket);

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'loop.example.com:443'), clientSocket, Buffer.from(''));
      const error = new LoopbackDestinationError('loop.example.com', '127.0.0.1');
      listener(targetSocket, 'error')(error);

      assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 403 Forbidden\r\n\r\n');
      assert.strictEqual(clientSocket.end.mock.calls.length, 1);
      assert.strictEqual(logger.error.mock.calls.length, 0);
      assert.deepStrictEqual(logger.trace.mock.calls[1].arguments, [
        `Proxy server: CONNECT loop.example.com:443 from 127.0.0.1 (anonymous) refused: ${error.message}`
      ]);
    });

    it('should refuse an http request to a host name resolving to a loopback address', async () => {
      const targetRequest = createMock<http.ClientRequest>();
      mock.method(http, 'request', () => targetRequest);
      const mockRes = createMock<http.ServerResponse>({ headersSent: false });

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://loop.example.com/'), mockRes);
      const error = new LoopbackDestinationError('loop.example.com', '127.0.0.1');
      listener(targetRequest, 'error')(error);

      assert.deepStrictEqual(mockRes.writeHead.mock.calls[0].arguments, [403]);
      assert.strictEqual(logger.error.mock.calls.length, 0);
      assert.deepStrictEqual(logger.trace.mock.calls[1].arguments, [
        `Proxy server: GET loop.example.com:80 from 127.0.0.1 (anonymous) refused: ${error.message}`
      ]);
    });

    it('should refuse the CONNECT requests without a host and a port', async () => {
      const clientSocket = buildSocket();

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'example.com'), clientSocket, Buffer.from(''));

      assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 400 Bad Request\r\n\r\n');
      assert.deepStrictEqual(logger.trace.mock.calls[0].arguments, [
        'Proxy server: CONNECT an invalid target from 127.0.0.1 (anonymous) refused: invalid target'
      ]);
    });
  });

  describe('connection logs', () => {
    it('should log the requests allowed with the user, never the credentials nor the path', async () => {
      proxyServer['settings'] = withAuth;
      mock.method(http, 'request', () => createMock<http.ClientRequest>());
      mockCreateConnection(buildSocket());

      await proxyServer['handleHttpRequest'](
        buildRequest('GET', 'http://user:pass@example.com:8080/path?token=abc', {
          remoteAddress: '::ffff:127.0.0.1',
          headers: basicAuth('admin:secret')
        }),
        createMock<http.ServerResponse>()
      );
      await proxyServer['handleHttpsRequest'](
        buildRequest('CONNECT', '[2001:db8::1]:443', { headers: basicAuth('admin:secret') }),
        buildSocket(),
        Buffer.from('')
      );

      assert.deepStrictEqual(
        logger.trace.mock.calls.map(call => call.arguments[0]),
        [
          'Proxy server: GET example.com:8080 from ::ffff:127.0.0.1 (user "admin") allowed',
          'Proxy server: CONNECT [2001:db8::1]:443 from 127.0.0.1 (user "admin") allowed'
        ]
      );
    });

    it('should log the requests forwarded to the upstream proxy', async () => {
      proxyServer['settings'] = withForward('http://upstream-proxy:3128');
      mock.method(http, 'request', () => createMock<http.ClientRequest>());

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com/'), createMock<http.ServerResponse>());

      assert.deepStrictEqual(logger.trace.mock.calls[0].arguments, [
        'Proxy server: GET example.com:80 from 127.0.0.1 (anonymous) allowed, forwarded to the upstream proxy'
      ]);
    });

    it('should log the requests refused, with the user claimed and why', async () => {
      proxyServer['settings'] = { ...withAuth, allowedAddresses: [] };

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com/'), createMock<http.ServerResponse>());
      await proxyServer['handleHttpRequest'](
        buildRequest('GET', 'http://example.com/', { headers: basicAuth('admin:badpass') }),
        createMock<http.ServerResponse>()
      );
      await proxyServer['handleHttpRequest'](
        buildRequest('GET', 'http://example.com/', { remoteAddress: '192.168.0.1', headers: basicAuth('admin:secret') }),
        createMock<http.ServerResponse>()
      );

      const messages = logger.trace.mock.calls.map(call => String(call.arguments[0]));
      assert.deepStrictEqual(messages, [
        'Proxy server: GET example.com:80 from 127.0.0.1 (anonymous) refused: authentication required',
        'Proxy server: GET example.com:80 from 127.0.0.1 (user "admin") refused: wrong credentials',
        'Proxy server: GET example.com:80 from 192.168.0.1 (user "admin") refused: address not allowed'
      ]);
      assert.ok(messages.every(message => !message.includes('secret') && !message.includes('badpass')));
    });

    it('should log the user claimed on one line, cut', async () => {
      proxyServer['settings'] = { ...withAuth };

      await proxyServer['handleHttpRequest'](
        buildRequest('GET', 'http://example.com/', { headers: basicAuth(`admin\nProxy server - forged "line"${'x'.repeat(80)}:badpass`) }),
        createMock<http.ServerResponse>()
      );

      assert.deepStrictEqual(logger.trace.mock.calls[0].arguments, [
        `Proxy server: GET example.com:80 from 127.0.0.1 (user "admin\\nProxy server - forged \\"line\\"${'x'.repeat(30)}…") refused: wrong credentials`
      ]);
    });

    it('should log a client without authentication as anonymous, whatever credentials it sends', async () => {
      mock.method(http, 'request', () => createMock<http.ClientRequest>());

      await proxyServer['handleHttpRequest'](
        buildRequest('GET', 'http://example.com/', { headers: basicAuth('someone:secret') }),
        createMock<http.ServerResponse>()
      );

      assert.deepStrictEqual(logger.trace.mock.calls[0].arguments, ['Proxy server: GET example.com:80 from 127.0.0.1 (anonymous) allowed']);
    });

    it('should warn at start when clients are not authenticated', () => {
      proxyServer.start({ ...baseProxySettings });

      assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, [
        'The proxy server accepts clients without authentication: set a username and a password in its settings'
      ]);
    });

    it('should not warn at start when clients are authenticated', () => {
      mock.method(https, 'createServer', () => ({ listen }));
      proxyServer.start({ ...withAuth, https: { enabled: true, certificateId: 'certificate-id' } });

      assert.strictEqual(logger.warn.mock.calls.length, 0);
    });
  });

  describe('proxy authentication', () => {
    it('should allow http request when proxy auth is not configured', async () => {
      // proxyServer.username is null by default — no auth check
      const request = mock.method(http, 'request', () => createMock<http.ClientRequest>());
      const mockRes = createMock<http.ServerResponse>();

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com'), mockRes);

      assert.strictEqual(request.mock.calls.length, 1);
      assert.strictEqual(mockRes.writeHead.mock.calls.length, 0);
    });

    it('should allow http request with valid proxy credentials', async () => {
      proxyServer['settings'] = withAuth;
      const request = mock.method(http, 'request', () => createMock<http.ClientRequest>());
      const mockRes = createMock<http.ServerResponse>();

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com', { headers: basicAuth('admin:secret') }), mockRes);

      assert.strictEqual(request.mock.calls.length, 1);
      assert.strictEqual(mockRes.writeHead.mock.calls.length, 0);
    });

    it('should block http request with missing Proxy-Authorization header', async () => {
      proxyServer['settings'] = withAuth;
      const mockRes = createMock<http.ServerResponse>();

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com'), mockRes);

      assert.deepStrictEqual(mockRes.writeHead.mock.calls[0].arguments, [
        407,
        { 'Content-Type': 'text/plain', 'Proxy-Authenticate': 'Basic realm="OIBus Proxy"' }
      ]);
      assert.deepStrictEqual(mockRes.end.mock.calls[0].arguments, ['Proxy Authentication Required']);
    });

    it('should block http request with wrong proxy credentials', async () => {
      proxyServer['settings'] = withAuth;
      const mockRes = createMock<http.ServerResponse>();

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com', { headers: basicAuth('admin:wrong') }), mockRes);

      assert.deepStrictEqual(mockRes.writeHead.mock.calls[0].arguments, [
        407,
        { 'Content-Type': 'text/plain', 'Proxy-Authenticate': 'Basic realm="OIBus Proxy"' }
      ]);
      assert.deepStrictEqual(mockRes.end.mock.calls[0].arguments, ['Proxy Authentication Required']);
    });

    it('should allow https CONNECT when proxy auth is not configured', async () => {
      const clientSocket = buildSocket();
      const { connected } = mockCreateConnection(buildSocket());

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'example.com:443'), clientSocket, Buffer.from(''));
      connected();

      assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 200 Connection established\r\n\r\n');
    });

    it('should allow https CONNECT with valid proxy credentials', async () => {
      proxyServer['settings'] = withAuth;
      const clientSocket = buildSocket();
      const { connected } = mockCreateConnection(buildSocket());

      await proxyServer['handleHttpsRequest'](
        buildRequest('CONNECT', 'example.com:443', { headers: basicAuth('admin:secret') }),
        clientSocket,
        Buffer.from('')
      );
      connected();

      assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], 'HTTP/1.1 200 Connection established\r\n\r\n');
    });

    it('should block https CONNECT with missing Proxy-Authorization header', async () => {
      proxyServer['settings'] = withAuth;
      const clientSocket = buildSocket();

      await proxyServer['handleHttpsRequest'](buildRequest('CONNECT', 'example.com:443'), clientSocket, Buffer.from(''));

      assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], PROXY_AUTH_REQUIRED);
      assert.strictEqual(clientSocket.end.mock.calls.length, 1);
    });

    it('should block https CONNECT with wrong proxy credentials', async () => {
      proxyServer['settings'] = withAuth;
      const clientSocket = buildSocket();

      await proxyServer['handleHttpsRequest'](
        buildRequest('CONNECT', 'example.com:443', { headers: basicAuth('admin:wrong') }),
        clientSocket,
        Buffer.from('')
      );

      assert.deepStrictEqual(clientSocket.write.mock.calls[0].arguments[0], PROXY_AUTH_REQUIRED);
      assert.strictEqual(clientSocket.end.mock.calls.length, 1);
    });

    it('should reject proxy authorization header without a colon separator', async () => {
      proxyServer['settings'] = withAuth;
      const mockRes = createMock<http.ServerResponse>();

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com', { headers: basicAuth('nocolonhere') }), mockRes);

      assert.deepStrictEqual(mockRes.writeHead.mock.calls[0].arguments, [
        407,
        { 'Content-Type': 'text/plain', 'Proxy-Authenticate': 'Basic realm="OIBus Proxy"' }
      ]);
      assert.deepStrictEqual(mockRes.end.mock.calls[0].arguments, ['Proxy Authentication Required']);
      assert.strictEqual(argon2Exports.default.verify.mock.calls.length, 0);
    });

    it('should reject proxy authorization with a mismatched username', async () => {
      proxyServer['settings'] = withAuth;
      const mockRes = createMock<http.ServerResponse>();

      await proxyServer['handleHttpRequest'](
        buildRequest('GET', 'http://example.com', { headers: basicAuth('someoneelse:secret') }),
        mockRes
      );

      assert.deepStrictEqual(mockRes.writeHead.mock.calls[0].arguments, [
        407,
        { 'Content-Type': 'text/plain', 'Proxy-Authenticate': 'Basic realm="OIBus Proxy"' }
      ]);
      // A password is verified too, not to tell which username is the right one
      assert.strictEqual(argon2Exports.default.verify.mock.calls.length, 1);
    });

    it('should treat proxy authorization as invalid when argon2 verification throws', async () => {
      proxyServer['settings'] = withAuth;
      argon2Exports.default.verify.mock.mockImplementationOnce(async () => {
        throw new Error('verify failure');
      });
      const mockRes = createMock<http.ServerResponse>();

      await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com', { headers: basicAuth('admin:secret') }), mockRes);

      assert.deepStrictEqual(mockRes.writeHead.mock.calls[0].arguments, [
        407,
        { 'Content-Type': 'text/plain', 'Proxy-Authenticate': 'Basic realm="OIBus Proxy"' }
      ]);
    });
  });

  describe('verification of the password', () => {
    const settings: EngineSettings['proxyServer'] = { ...withAuth, enabled: false };
    const attempt = (credentials: string, remoteAddress = '10.0.0.1') => {
      const req = buildRequest('GET', 'http://example.com/', { remoteAddress, headers: basicAuth(credentials) });
      return proxyServer['authenticate'](req, readProxyCredentials(req)!);
    };
    const authenticate = async (credentials: string) => (await attempt(credentials)).authenticated;
    const verifications = () => argon2Exports.default.verify.mock.calls.length;

    beforeEach(() => {
      mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-01T00:00:00.000Z') });
      proxyServer.start(settings);
    });

    afterEach(() => {
      mock.timers.reset();
    });

    it('should not verify again a password verified less than a minute ago', async () => {
      assert.strictEqual(await authenticate('admin:secret'), true);
      mock.timers.tick(59_999);
      assert.strictEqual(await authenticate('admin:secret'), true);
      assert.strictEqual(verifications(), 1);

      // used or not in the meantime, it expires one minute after its verification
      mock.timers.tick(1);
      assert.strictEqual(await authenticate('admin:secret'), true);
      assert.strictEqual(verifications(), 2);
    });

    it('should verify each wrong password, and refuse it even after the right one', async () => {
      assert.strictEqual(await authenticate('admin:wrong'), false);
      assert.strictEqual(await authenticate('admin:wrong'), false);
      assert.strictEqual(verifications(), 2);

      assert.strictEqual(await authenticate('admin:secret'), true);
      assert.strictEqual(await authenticate('admin:wrong'), false);
      assert.strictEqual(verifications(), 4);

      // a wrong password does not replace the verified one
      assert.strictEqual(await authenticate('admin:secret'), true);
      assert.strictEqual(verifications(), 4);
    });

    it('should refuse another username with a verified password', async () => {
      assert.strictEqual(await authenticate('admin:secret'), true);
      assert.strictEqual(await authenticate('other:secret'), false);
    });

    it('should verify a password for a wrong username too, even one verified recently', async () => {
      await authenticate('admin:secret');
      await authenticate('other:secret');
      await authenticate('other:wrong');
      assert.deepStrictEqual(
        argon2Exports.default.verify.mock.calls.map(call => call.arguments),
        [
          ['secret', 'secret'],
          ['secret', 'secret'],
          ['secret', 'wrong']
        ]
      );
    });

    it('should block only the address with too many failures, until the settings change', async () => {
      await attempt('admin:secret');
      for (let i = 0; i < 10; i++) {
        assert.deepStrictEqual(await attempt('admin:wrong'), { authenticated: false, retryAfter: 0 });
      }
      // Accepting the verified password from the blocked address would let this address go on guessing
      const { authenticated, retryAfter } = await attempt('admin:secret');
      assert.strictEqual(authenticated, false);
      assert.ok(retryAfter > 890 && retryAfter <= 900);
      assert.deepStrictEqual(await attempt('admin:secret', '10.0.0.2'), { authenticated: true, retryAfter: 0 });

      proxyServer.start(settings);
      assert.deepStrictEqual(await attempt('admin:secret'), { authenticated: true, retryAfter: 0 });
    });

    it('should not count as failures the requests without credentials and the checks which fail with an error', async () => {
      proxyServer = new ProxyServer(true, getCredentials, trustStore);
      proxyServer.start(settings);
      argon2Exports.default.verify.mock.mockImplementation(async () => {
        throw new Error('invalid hash');
      });
      for (let i = 0; i < 20; i++) {
        await attempt('admin:secret');
        for (const headers of [basicAuth('no colon'), {}]) {
          const res = createMock<http.ServerResponse>();
          await proxyServer['handleHttpRequest'](buildRequest('GET', 'http://example.com/', { remoteAddress: '10.0.0.1', headers }), res);
          assert.strictEqual(res.writeHead.mock.calls[0].arguments[0], 407);
        }
      }
      argon2Exports.default.verify.mock.mockImplementation(async () => true);
      assert.deepStrictEqual(await attempt('admin:secret'), { authenticated: true, retryAfter: 0 });
    });

    it('should not remember a password whose verification fails with an error', async () => {
      argon2Exports.default.verify.mock.mockImplementation(async () => {
        throw new Error('invalid hash');
      });
      assert.strictEqual(await authenticate('admin:secret'), false);
      assert.strictEqual(await authenticate('admin:secret'), false);
      assert.strictEqual(verifications(), 2);
    });

    it('should not keep the password in clear', async () => {
      await authenticate('admin:secret');
      const { digest } = proxyServer['verifiedPassword']!;
      assert.strictEqual(digest.length, 32);
      assert.ok(!digest.includes('secret'));
    });

    it('should forget the verified password when the settings change or the server stops', async () => {
      await authenticate('admin:secret');
      proxyServer.start({ ...settings, password: 'changed' });
      assert.strictEqual(proxyServer['verifiedPassword'], null);
      assert.strictEqual(await authenticate('admin:secret'), false);
      assert.strictEqual(await authenticate('admin:changed'), true);

      proxyServer.stop();
      assert.strictEqual(proxyServer['verifiedPassword'], null);
    });

    it('should not accept a password whose verification ends after the settings changed', async () => {
      const verification = withResolvers<boolean>();
      argon2Exports.default.verify.mock.mockImplementationOnce(() => verification.promise);
      const pending = authenticate('admin:secret');
      await setImmediate();
      assert.strictEqual(verifications(), 1);
      proxyServer.start({ ...settings, password: 'changed' });
      verification.resolve(true);
      await pending;

      assert.strictEqual(await authenticate('admin:secret'), false);
    });
  });

  it('should log unhandled rejection from the connect event handler', async () => {
    proxyServer.start({ ...baseProxySettings });
    proxyServer['handleHttpsRequest'] = () => Promise.reject(new Error('https failure'));

    listener(webServer, 'connect')({ method: 'CONNECT' }, {}, Buffer.from(''));
    await flushPromises();

    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['https failure']);
  });

  it('should log unhandled rejection from the request event handler', async () => {
    proxyServer.start({ ...baseProxySettings });
    proxyServer['handleHttpRequest'] = () => Promise.reject(new Error('http failure'));

    listener(webServer, 'request')({ method: 'GET' }, {});
    await flushPromises();

    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['http failure']);
  });
});

// Real sockets: a client or an upstream proxy dropping its connection must never raise an unhandled error, which stops OIBus
// (the test runner reports it as a failure of the test)
describe('ProxyServer with real sockets', () => {
  const LOCAL_DESTINATION: AllowedDestination = { host: '127.0.0.1', port: null, description: 'Servers of the tests' };
  const credentials = Buffer.from('admin:wrong').toString('base64');
  const CONNECT_REQUEST = 'CONNECT 127.0.0.1:9 HTTP/1.1\r\nHost: 127.0.0.1:9\r\n';

  const buildProxyServer = () => new ProxyServer(false, () => ({ cert: 'cert', key: 'key' }), createMock<TrustStore>());

  let proxyServer: ProxyServerClass;
  let client: net.Socket;
  let upstream: net.Server | null;

  /** Starts the proxy server and connects a client to it. Resolves with the socket of the client on the server side. */
  const connectClient = async (settings: Partial<EngineSettings['proxyServer']>): Promise<net.Socket> => {
    proxyServer.start({ ...baseProxySettings, port: 0, allowedDestinations: [LOCAL_DESTINATION], ...settings });
    const webServer = proxyServer['webServer']!;
    await once(webServer, 'listening');
    const connection = once(webServer, 'connection');
    client = net.connect((webServer.address() as net.AddressInfo).port, '127.0.0.1');
    client.on('error', () => undefined);
    const [serverSocket] = (await connection) as [net.Socket];
    return serverSocket;
  };

  /** Starts an upstream proxy that calls `onData` when it receives a request */
  const startUpstream = async (onData: (socket: net.Socket) => void): Promise<EngineSettings['proxyServer']['forward']> => {
    upstream = net.createServer(socket => {
      socket.on('error', () => undefined);
      socket.once('data', () => onData(socket));
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    return withForward(`http://127.0.0.1:${(upstream.address() as net.AddressInfo).port}`).forward;
  };

  const closed = async (socket: net.Socket): Promise<void> => {
    if (!socket.closed) {
      // not once(): it would reject on the error of the socket, and handle it
      await new Promise<void>(resolve => socket.on('close', () => resolve()));
    }
    await setImmediate();
  };

  const errorLogs = () => logger.error.mock.calls.map(call => call.arguments[0] as string);

  beforeEach(() => {
    logger = new PinoLogger();
    argon2Exports.default.verify = mock.fn(async (hash: string, plain: string) => hash === plain);
    upstream = null;
    proxyServer = buildProxyServer();
  });

  afterEach(() => {
    client.destroy();
    upstream?.close();
    proxyServer.stop();
    mock.restoreAll();
  });

  for (const authenticated of [false, true]) {
    it(`should survive a client resetting a CONNECT during a credentials check that ${authenticated ? 'succeeds' : 'fails'}`, async () => {
      const verification = withResolvers<boolean>();
      const verifying = withResolvers<void>();
      argon2Exports.default.verify.mock.mockImplementation(() => {
        verifying.resolve();
        return verification.promise;
      });
      const createConnection = mock.method(net, 'createConnection');

      const serverSocket = await connectClient({ username: 'admin', password: 'secret' });
      client.write(`${CONNECT_REQUEST}Proxy-Authorization: Basic ${credentials}\r\n\r\n`);
      await verifying.promise;
      client.resetAndDestroy();
      await closed(serverSocket);
      verification.resolve(authenticated);
      await setImmediate();

      assert.strictEqual(serverSocket.bytesWritten, 0);
      assert.strictEqual(createConnection.mock.calls.length, 0);
      assert.deepStrictEqual(errorLogs(), ['Proxy server error on client socket: read ECONNRESET']);
    });
  }

  it('should survive a client resetting a CONNECT refused without credentials', async () => {
    const serverSocket = await connectClient({ username: 'admin', password: 'secret' });
    client.write(`${CONNECT_REQUEST}\r\n`);
    const [answer] = (await once(client, 'data')) as [Buffer];
    client.resetAndDestroy();
    await closed(serverSocket);

    assert.ok(answer.toString().startsWith('HTTP/1.1 407 '));
    assert.deepStrictEqual(errorLogs(), ['Proxy server error on client socket: read ECONNRESET']);
  });

  it('should survive a client resetting a CONNECT refused for its address', async () => {
    proxyServer['isIpAddressAllowed'] = () => false;
    const serverSocket = await connectClient({});
    client.write(`${CONNECT_REQUEST}\r\n`);
    const [answer] = (await once(client, 'data')) as [Buffer];
    client.resetAndDestroy();
    await closed(serverSocket);

    assert.ok(answer.toString().startsWith('HTTP/1.1 403 '));
    assert.deepStrictEqual(errorLogs(), ['Proxy server error on client socket: read ECONNRESET']);
  });

  it('should log once a client resetting a CONNECT sent to the upstream proxy, and end the upstream connection', async () => {
    const received = withResolvers<net.Socket>();
    const forward = await startUpstream(received.resolve);
    const serverSocket = await connectClient({ forward });
    client.write(`${CONNECT_REQUEST}\r\n`);
    const upstreamSocket = await received.promise;
    const upstreamEnded = once(upstreamSocket, 'end');
    client.resetAndDestroy();
    await closed(serverSocket);
    await upstreamEnded;

    assert.deepStrictEqual(errorLogs(), ['Proxy server error on client socket: read ECONNRESET']);
  });

  it('should survive a client resetting an HTTP request during the credentials check', async () => {
    const verification = withResolvers<boolean>();
    const verifying = withResolvers<void>();
    argon2Exports.default.verify.mock.mockImplementation(() => {
      verifying.resolve();
      return verification.promise;
    });
    const serverSocket = await connectClient({ username: 'admin', password: 'secret' });
    client.write(
      `POST http://127.0.0.1:9/ HTTP/1.1\r\nHost: 127.0.0.1:9\r\nContent-Length: 10\r\nProxy-Authorization: Basic ${credentials}\r\n\r\nabc`
    );
    await verifying.promise;
    client.resetAndDestroy();
    await closed(serverSocket);
    verification.resolve(false);
    await setImmediate();

    assert.deepStrictEqual(errorLogs(), []);
  });

  for (const viaUpstreamProxy of [false, true]) {
    const path = viaUpstreamProxy ? 'the upstream proxy' : 'the target';

    /** Sends a request through the proxy server to a server calling `onRequest`, and resolves with the beginning of the answer */
    const request = async (headers: string, onRequest: (socket: net.Socket, request: string) => void, method = 'POST'): Promise<string> => {
      upstream = net.createServer(socket => {
        socket.on('error', () => undefined);
        socket.once('data', data => onRequest(socket, data.toString()));
      });
      upstream.listen(0, '127.0.0.1');
      await once(upstream, 'listening');
      const url = `http://127.0.0.1:${(upstream.address() as net.AddressInfo).port}`;
      await connectClient({
        username: 'admin',
        password: 'secret',
        forward: viaUpstreamProxy ? withForward(url).forward : baseProxySettings.forward
      });
      const authorization = `Proxy-Authorization: Basic ${Buffer.from('admin:secret').toString('base64')}`;
      client.write(`${method} ${url}/ HTTP/1.1\r\nHost: example.com\r\n${authorization}\r\n${headers}\r\n`);
      const [answer] = (await once(client, 'data')) as [Buffer];
      return answer.toString();
    };

    it(`should answer 502 to an invalid status of ${path}`, async () => {
      const answer = await request('Content-Length: 0\r\n', socket => socket.write('HTTP/1.1 099 Low\r\nContent-Length: 10\r\n\r\nabc'));
      assert.ok(answer.startsWith('HTTP/1.1 502 '), answer);
      const source = viaUpstreamProxy ? 'Upstream proxy' : 'Proxy server';
      assert.deepStrictEqual(errorLogs(), [`${source} error: invalid status 99 in the response`]);
    });

    it(`should relay a response of ${path} without the control characters of its reason`, async () => {
      const answer = await request('Content-Length: 0\r\n', socket => socket.write('HTTP/1.1 200 O\x01K\r\nContent-Length: 0\r\n\r\n'));
      assert.ok(answer.startsWith('HTTP/1.1 200 OK\r\n'), answer);
      assert.deepStrictEqual(errorLogs(), []);
    });

    it(`should not send the headers meant for the proxy server to ${path}`, async () => {
      const received = withResolvers<string>();
      const answer = await request(
        'Proxy-Connection: keep-alive\r\nKeep-Alive: timeout=5\r\nTE: trailers\r\nX-Hop: 1\r\nX-Kept: 1\r\n' +
          'Connection: close, X-Hop, Content-Length\r\nContent-Length: 0\r\n',
        (socket, data) => {
          received.resolve(data.toLowerCase());
          socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n');
        }
      );
      const names = (await received.promise)
        .split('\r\n')
        .slice(1)
        .filter(line => line)
        .map(line => line.split(':')[0]);
      assert.ok(answer.startsWith('HTTP/1.1 200 '));
      // Content-Length delimits the request: it is kept, whatever Connection names
      assert.deepStrictEqual(names.sort(), ['connection', 'content-length', 'host', 'x-kept']);
    });

    for (const method of ['POST', 'DELETE']) {
      it(`should keep the body of a chunked ${method} request sent to ${path}`, async () => {
        const received = withResolvers<string>();
        await request(
          'Transfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n',
          (socket, data) => {
            let all = data;
            const answerWhenComplete = () => {
              if (all.endsWith('0\r\n\r\n')) {
                received.resolve(all);
                socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n');
              }
            };
            socket.on('data', chunk => {
              all += chunk.toString();
              answerWhenComplete();
            });
            answerWhenComplete();
          },
          method
        );
        assert.match(await received.promise, /transfer-encoding: chunked[^]*\r\n\r\n3\r\nabc\r\n0\r\n\r\n$/i);
      });
    }
  }

  it('should close the socket of a client which sent data and left before its CONNECT is refused', async () => {
    const verification = withResolvers<boolean>();
    argon2Exports.default.verify.mock.mockImplementation(() => verification.promise);
    const serverSocket = await connectClient({ username: 'admin', password: 'secret' });
    client.write(`${CONNECT_REQUEST}Proxy-Authorization: Basic ${credentials}\r\n\r\n`);
    await once(proxyServer['webServer']!, 'connect');
    client.end('hello');
    while (serverSocket.readableLength === 0) {
      await setImmediate();
    }
    verification.resolve(false);
    await closed(serverSocket);

    assert.deepStrictEqual(errorLogs(), []);
  });

  describe('failed authentications', () => {
    const settings = { username: 'admin', password: 'secret' };
    let clients: Array<net.Socket>;
    let targetUrl: string;

    beforeEach(async () => {
      clients = [];
      // Answers the HTTP requests, and what is sent in a tunnel
      const { url } = await startUpstream(socket => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n'));
      targetUrl = url!;
      await connectClient(settings);
      logger.warn.mock.resetCalls();
    });

    afterEach(() => {
      clients.forEach(socket => socket.destroy());
    });

    const openRequest = (method: 'CONNECT' | 'GET', userAndPassword: string): net.Socket => {
      const socket = net.connect((proxyServer['webServer']!.address() as net.AddressInfo).port, '127.0.0.1');
      socket.on('error', () => undefined);
      const host = targetUrl.replace('http://', '');
      const authorization = `Proxy-Authorization: Basic ${Buffer.from(userAndPassword).toString('base64')}`;
      socket.write(`${method} ${method === 'GET' ? `${targetUrl}/` : host} HTTP/1.1\r\nHost: ${host}\r\n${authorization}\r\n\r\n`);
      clients.push(socket);
      return socket;
    };
    const send = async (method: 'CONNECT' | 'GET', userAndPassword: string): Promise<string> => {
      const socket = openRequest(method, userAndPassword);
      const [answer] = (await once(socket, 'data')) as [Buffer];
      if (method === 'CONNECT' && answer.toString().startsWith('HTTP/1.1 200 ')) {
        // Uses the tunnel, that the target then closes
        const closing = closed(socket);
        socket.write('hello');
        await once(socket, 'data');
        await closing;
      }
      return answer.toString();
    };
    const sendAll = (method: 'CONNECT' | 'GET', count: number, userAndPassword: (index: number) => string) =>
      Promise.all(Array.from({ length: count }, (_, i) => send(method, userAndPassword(i))));
    const withStatus = (answers: Array<string>, status: number) => answers.filter(answer => answer.startsWith(`HTTP/1.1 ${status} `));

    for (const method of ['CONNECT', 'GET'] as const) {
      it(`should refuse the ${method} requests after 10 failures sent in parallel, and log it once`, async () => {
        const answers = await sendAll(method, 60, i => `admin:wrong${i}`);
        const refused = withStatus(answers, 429);
        assert.strictEqual(argon2Exports.default.verify.mock.calls.length, 10);
        assert.strictEqual(withStatus(answers, 407).length, 10);
        assert.strictEqual(refused.length, 50);
        for (const answer of refused) {
          const retryAfter = Number(/\r\nRetry-After: (\d+)\r\n/.exec(answer)?.[1]);
          assert.ok(retryAfter > 800 && retryAfter <= 900, answer);
        }
        assert.ok((await send(method, 'admin:secret')).startsWith('HTTP/1.1 429 '));
        assert.strictEqual(logger.warn.mock.calls.length, 1);
        assert.match(logger.warn.mock.calls[0].arguments[0] as string, /IP \S*127\.0\.0\.1\. Next attempts refused for \d+ seconds$/);
        assert.deepStrictEqual(errorLogs(), []);
      });

      it(`should limit the ${method} requests with wrong usernames`, async () => {
        const answers = await sendAll(method, 100, i => `user${i}:secret`);
        assert.strictEqual(argon2Exports.default.verify.mock.calls.length, 50);
        assert.strictEqual(withStatus(answers, 407).length, 50);
        assert.strictEqual(withStatus(answers, 429).length, 50);
      });

      it(`should accept all the parallel ${method} requests of a valid client, even with a single failure left`, async () => {
        await sendAll(method, 9, () => 'admin:wrong');
        assert.strictEqual(withStatus(await sendAll(method, 100, () => 'admin:secret'), 200).length, 100);
        // The next ones waited for the first check, and used the password it verified
        assert.strictEqual(argon2Exports.default.verify.mock.calls.length, 10);
        assert.strictEqual(logger.warn.mock.calls.length, 0);
      });

      it(`should not check the credentials of a client leaving while its ${method} request waits`, async () => {
        const verification = withResolvers<boolean>();
        const verifying = withResolvers<void>();
        argon2Exports.default.verify.mock.mockImplementation(() => {
          if (argon2Exports.default.verify.mock.calls.length === 9) {
            verifying.resolve();
          }
          return verification.promise;
        });
        const pending = sendAll(method, 10, () => 'admin:wrong');
        await verifying.promise;

        const connection = once(proxyServer['webServer']!, 'connection');
        const received = once(proxyServer['webServer']!, method === 'GET' ? 'request' : 'connect');
        const waiting = openRequest(method, 'admin:secret');
        const [serverSocket] = (await connection) as [net.Socket];
        await received;
        waiting.resetAndDestroy();
        await closed(serverSocket);
        verification.resolve(true);

        assert.strictEqual(withStatus(await pending, 200).length, 10);
        await setImmediate();
        assert.strictEqual(argon2Exports.default.verify.mock.calls.length, 10);
        assert.strictEqual(serverSocket.bytesWritten, 0);
        assert.deepStrictEqual(errorLogs(), method === 'GET' ? [] : ['Proxy server error on client socket: read ECONNRESET']);
        assert.ok((await send(method, 'admin:secret')).startsWith('HTTP/1.1 200 '));
      });
    }
  });

  it('should survive an upstream proxy resetting in the middle of an HTTP response', async () => {
    const received = withResolvers<net.Socket>();
    const forward = await startUpstream(received.resolve);
    const serverSocket = await connectClient({ forward });
    client.write('GET http://127.0.0.1:9/ HTTP/1.1\r\nHost: 127.0.0.1:9\r\n\r\n');
    const upstreamSocket = await received.promise;
    upstreamSocket.write('HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc');
    await once(client, 'data');
    upstreamSocket.resetAndDestroy();
    await closed(serverSocket);

    assert.deepStrictEqual(errorLogs(), ['Upstream proxy error: read ECONNRESET']);
  });
});
