import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import type http from 'node:http';
import type net from 'node:net';
import type httpProxy from 'http-proxy';
import { mockModule, reloadModule, flushPromises } from '../tests/utils/test-utils';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import type { EngineSettings } from '../model/engine.model';

const nodeRequire = createRequire(import.meta.url);
const realCreateServer = (nodeRequire('node:http') as typeof http).createServer;

// Shared mock fns for node:http — patched via mock.method in beforeEach
const httpListenMock = mock.fn((_port: number, callback: () => void) => {
  callback();
  return { on: mock.fn() };
});
const httpCreateServerMock = mock.fn(() => ({ listen: httpListenMock }));

const testIPOnFilterMock = mock.fn(() => true);
const utilsExports = { testIPOnFilter: testIPOnFilterMock };

// http-proxy is a third-party module and can be mocked via mockModule. The specs with real sockets use the real one.
const realHttpProxy = nodeRequire('http-proxy') as typeof httpProxy;
const proxyOnMock = mock.fn();
const proxyWebMock = mock.fn();
const proxyWsMock = mock.fn();
const createProxyServerMock = mock.fn(() => ({ on: proxyOnMock, web: proxyWebMock, ws: proxyWsMock }));
mockModule(nodeRequire, 'http-proxy', {
  __esModule: true,
  default: { createProxyServer: createProxyServerMock }
});

mockModule(nodeRequire, '../service/utils', utilsExports);
const loggerMock = new PinoLogger();
mockModule(nodeRequire, '../service/logger/logger.service', {
  loggerService: { createChildLogger: mock.fn(() => loggerMock) },
  default: class {}
});

// argon2 verify mock: treats stored password as plain text for test simplicity
const argon2VerifyMock = mock.fn(async (hash: string, plain: string) => hash === plain);
mockModule(nodeRequire, 'argon2', {
  __esModule: true,
  default: { verify: argon2VerifyMock }
});

// encryptionService.decryptText is used to decrypt the forward proxy password — treated as a pass-through for tests
const decryptTextMock = mock.fn((pass: string | null | undefined) => pass ?? '');
mockModule(nodeRequire, '../service/encryption.service', {
  __esModule: true,
  encryptionService: { decryptText: decryptTextMock }
});

import type ProxyServerClass from './proxy-server';
const { default: ProxyServer } = reloadModule<{ default: typeof ProxyServerClass }>(nodeRequire, './proxy-server');

const disabledForward: EngineSettings['proxyServer']['forward'] = { enabled: false, url: null, username: null, password: null };
const baseProxySettings: EngineSettings['proxyServer'] = {
  enabled: true,
  port: 9000,
  forward: disabledForward,
  username: null,
  password: null
};

describe('ProxyServer', () => {
  let proxyServer: ProxyServerClass;

  beforeEach(() => {
    testIPOnFilterMock.mock.resetCalls();
    testIPOnFilterMock.mock.mockImplementation(() => true);
    argon2VerifyMock.mock.resetCalls();
    argon2VerifyMock.mock.mockImplementation(async (hash: string, plain: string) => hash === plain);
    decryptTextMock.mock.resetCalls();
    decryptTextMock.mock.mockImplementation((pass: string | null | undefined) => pass ?? '');

    proxyOnMock.mock.resetCalls();
    proxyWebMock.mock.resetCalls();
    proxyWsMock.mock.resetCalls();
    createProxyServerMock.mock.resetCalls();

    httpListenMock.mock.resetCalls();
    httpListenMock.mock.mockImplementation((_port: number, callback: () => void) => {
      callback();
      return { on: proxyOnMock };
    });
    httpCreateServerMock.mock.resetCalls();
    httpCreateServerMock.mock.mockImplementation(() => ({ listen: httpListenMock }));

    loggerMock.trace.mock.resetCalls();
    loggerMock.debug.mock.resetCalls();
    loggerMock.info.mock.resetCalls();
    loggerMock.warn.mock.resetCalls();
    loggerMock.error.mock.resetCalls();

    // Patch built-in node:http createServer via mock.method
    mock.method(nodeRequire('node:http'), 'createServer', httpCreateServerMock);

    proxyServer = new ProxyServer(false);
    proxyServer['settings'] = { ...baseProxySettings };
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should initialize with default IP filters', () => {
    assert.deepStrictEqual(proxyServer['ipFilters'], []);
  });

  it('should update IP filters', () => {
    proxyServer.refreshIpFilters(['192.168.0.1', '10.0.0.1']);
    assert.deepStrictEqual(proxyServer['ipFilters'], ['192.168.0.1', '10.0.0.1']);
  });

  it('should initialize HTTP proxy and webserver on start', () => {
    proxyServer.start({ ...baseProxySettings, port: 9000 });

    assert.strictEqual(createProxyServerMock.mock.calls.length, 1);
    assert.strictEqual(httpCreateServerMock.mock.calls.length, 1);
    assert.strictEqual(httpListenMock.mock.calls.length, 1);
    assert.deepStrictEqual(httpListenMock.mock.calls[0].arguments[0], 9000);
    assert.strictEqual(loggerMock.info.mock.calls.length, 1);
    assert.deepStrictEqual(loggerMock.info.mock.calls[0].arguments, ['Start proxy server on port 9000.']);
  });

  it('should not initialize HTTP proxy and webserver when disabled', () => {
    proxyServer.start({ ...baseProxySettings, enabled: false });

    assert.strictEqual(createProxyServerMock.mock.calls.length, 0);
    assert.strictEqual(httpCreateServerMock.mock.calls.length, 0);
  });

  it('should store settings on start', () => {
    const settings: EngineSettings['proxyServer'] = { ...baseProxySettings, username: 'user', password: 'pass' };
    proxyServer.start(settings);
    assert.deepStrictEqual(proxyServer['settings'], settings);
  });

  it('should stop the webserver', () => {
    const mockClose = mock.fn();
    proxyServer['webServer'] = { close: mockClose } as unknown as http.Server;

    proxyServer.stop();

    assert.strictEqual(mockClose.mock.calls.length, 1);
  });

  it("should not stop if webserver wasn't started", () => {
    const mockClose = mock.fn();
    proxyServer.stop();
    assert.strictEqual(mockClose.mock.calls.length, 0);
  });

  it('should allow http requests from whitelisted IPs', async () => {
    const mockWriteHead = mock.fn();
    const mockEnd = mock.fn();
    const mockReq = {
      method: 'GET',
      url: 'http://example.com',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' }
    } as unknown as http.IncomingMessage;

    const mockRes = {
      writeHead: mockWriteHead,
      end: mockEnd
    } as unknown as http.ServerResponse;

    const mockWeb = mock.fn();
    proxyServer['httpProxy'] = { web: mockWeb } as unknown as httpProxy;

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.strictEqual(mockWriteHead.mock.calls.length, 0);
    assert.strictEqual(mockEnd.mock.calls.length, 0);
    assert.strictEqual(mockWeb.mock.calls.length, 1);
    assert.strictEqual(mockWeb.mock.calls[0].arguments[0], mockReq);
    assert.strictEqual(mockWeb.mock.calls[0].arguments[1], mockRes);
    assert.deepStrictEqual(mockWeb.mock.calls[0].arguments[2], { target: 'http://example.com' });
    assert.strictEqual(typeof mockWeb.mock.calls[0].arguments[3], 'function');
  });

  it('should block http requests from non-whitelisted IPs', async () => {
    testIPOnFilterMock.mock.mockImplementationOnce(() => false);
    proxyServer.refreshIpFilters(['*.*.*.*']);

    const mockWriteHead = mock.fn();
    const mockEnd = mock.fn();
    const mockReq = {
      method: 'GET',
      url: 'http://example.com',
      socket: { remoteAddress: '192.168.0.1' }
    } as unknown as http.IncomingMessage;

    const mockRes = {
      writeHead: mockWriteHead,
      end: mockEnd
    } as unknown as http.ServerResponse;

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.strictEqual(testIPOnFilterMock.mock.calls.length, 1);
    assert.deepStrictEqual(testIPOnFilterMock.mock.calls[0].arguments, [['*.*.*.*'], mockReq.socket.remoteAddress]);
    assert.deepStrictEqual(mockWriteHead.mock.calls[0].arguments, [403, { 'Content-Type': 'text/plain' }]);
    assert.deepStrictEqual(mockEnd.mock.calls[0].arguments, ['Forbidden']);
  });

  it('should block http requests if remote address is not provided', async () => {
    const mockWriteHead = mock.fn();
    const mockEnd = mock.fn();
    const mockReq = {
      method: 'GET',
      url: 'example.com',
      socket: { remoteAddress: null }
    } as unknown as http.IncomingMessage;

    const mockRes = {
      writeHead: mockWriteHead,
      end: mockEnd
    } as unknown as http.ServerResponse;

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.deepStrictEqual(mockWriteHead.mock.calls[0].arguments, [403, { 'Content-Type': 'text/plain' }]);
    assert.deepStrictEqual(mockEnd.mock.calls[0].arguments, ['Forbidden']);
  });

  it('should allow https requests from whitelisted IPs', async () => {
    const mockClientWrite = mock.fn();
    const mockClientPipe = mock.fn((destStream: unknown) => destStream);
    const mockClientOn = mock.fn();
    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      socket: { remoteAddress: '127.0.0.1' },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;

    const mockClientSocket = {
      write: mockClientWrite,
      pipe: mockClientPipe,
      on: mockClientOn
    } as unknown as net.Socket;

    const mockTargetWrite = mock.fn();
    const mockTargetPipe = mock.fn((destStream: unknown) => destStream);
    const mockTargetOn = mock.fn();
    const mockTargetSocket = {
      write: mockTargetWrite,
      pipe: mockTargetPipe,
      on: mockTargetOn
    };

    let connectionCallback: (() => void) | undefined;
    mock.method(nodeRequire('node:net'), 'createConnection', (_opts: unknown, cb: () => void) => {
      connectionCallback = cb;
      return mockTargetSocket;
    });

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));

    connectionCallback!();

    assert.strictEqual(nodeRequire('node:net').createConnection.mock.calls.length, 1);
    assert.deepStrictEqual(nodeRequire('node:net').createConnection.mock.calls[0].arguments[0], {
      host: 'example.com',
      port: 443
    });
    assert.deepStrictEqual(mockTargetWrite.mock.calls[0].arguments[0], Buffer.from(''));
    assert.deepStrictEqual(mockClientWrite.mock.calls[0].arguments[0], 'HTTP/1.1 200 Connection established\r\n\r\n');
    assert.strictEqual(mockClientPipe.mock.calls[0].arguments[0], mockTargetSocket);
    assert.strictEqual(mockTargetPipe.mock.calls[0].arguments[0], mockClientSocket);
    assert.strictEqual(mockTargetOn.mock.calls[0].arguments[0], 'error');
    assert.strictEqual(mockClientOn.mock.calls[0].arguments[0], 'error');
  });

  it('should block https requests from non-whitelisted IPs', async () => {
    testIPOnFilterMock.mock.mockImplementationOnce(() => false);

    const mockClientWrite = mock.fn();
    const mockClientEnd = mock.fn();
    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      socket: { remoteAddress: '192.168.0.1' },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;

    const mockClientSocket = {
      write: mockClientWrite,
      end: mockClientEnd,
      resume: mock.fn(),
      on: mock.fn()
    } as unknown as net.Socket;

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));

    assert.strictEqual(testIPOnFilterMock.mock.calls.length, 1);
    assert.deepStrictEqual(testIPOnFilterMock.mock.calls[0].arguments, [[], mockReq.socket.remoteAddress]);
    assert.deepStrictEqual(mockClientWrite.mock.calls[0].arguments[0], 'HTTP/1.1 403 Forbidden\r\n\r\n');
    assert.strictEqual(mockClientEnd.mock.calls.length, 1);
  });

  it('should handle webserver errors', () => {
    let errorCallback: ((error: Error) => void) | undefined;

    // Intercept the 'error' listener registration on the webServer
    const originalCreateServer = nodeRequire('node:http').createServer;
    mock.method(nodeRequire('node:http'), 'createServer', () => {
      const serverOn = mock.fn((event: string, callback: (error: Error) => void) => {
        if (event === 'error') errorCallback = callback;
      });
      return {
        listen: (_port: number, cb: () => void) => {
          cb();
          return { on: serverOn };
        }
      };
    });

    proxyServer.start({ ...baseProxySettings, port: 9000 });

    const error = new Error('proxy error');
    errorCallback!(error);

    assert.strictEqual(loggerMock.error.mock.calls.length, 1);
    assert.deepStrictEqual(loggerMock.error.mock.calls[0].arguments, ['proxy error']);

    void originalCreateServer;
  });

  it('should handle httpProxy errors', async () => {
    const mockReq = {
      method: 'GET',
      url: 'example.com:443',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' }
    } as unknown as http.IncomingMessage;

    const mockRes = {
      writeHead: mock.fn(),
      end: mock.fn()
    } as unknown as http.ServerResponse;

    const error = new Error();
    const mockWeb = mock.fn((_req: unknown, _res: unknown, _opts: unknown, callback: (err: Error) => void) => {
      callback(error);
    });
    proxyServer['httpProxy'] = { web: mockWeb } as unknown as httpProxy;

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.strictEqual(loggerMock.error.mock.calls.length, 1);
    assert.deepStrictEqual(loggerMock.error.mock.calls[0].arguments, [`Proxy server error ${error}`]);
  });

  it('should only call httpProxy if the proxy server has been started', async () => {
    const mockReq = {
      method: 'GET',
      url: 'example.com:443',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' }
    } as unknown as http.IncomingMessage;

    const mockRes = {
      writeHead: mock.fn(),
      end: mock.fn()
    } as unknown as http.ServerResponse;
    const mockWeb = mock.fn();

    // httpProxy is null (not started), so web should never be called
    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.strictEqual(mockWeb.mock.calls.length, 0);
  });

  it('should handle https socket errors', async () => {
    const error = new Error('error');

    const mockClientWrite = mock.fn();
    const mockClientPipe = mock.fn((destStream: unknown) => destStream);
    let clientErrorCallback: ((err: Error) => void) | undefined;
    const mockClientOn = mock.fn((_event: string, callback: (err: Error) => void) => {
      clientErrorCallback = callback;
    });
    const mockClientEnd = mock.fn();
    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      socket: { remoteAddress: '127.0.0.1' },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;

    const mockClientSocket = {
      write: mockClientWrite,
      pipe: mockClientPipe,
      on: mockClientOn,
      end: mockClientEnd
    } as unknown as net.Socket;

    const mockTargetWrite = mock.fn();
    const mockTargetPipe = mock.fn((destStream: unknown) => destStream);
    let targetErrorCallback: ((err: Error) => void) | undefined;
    const mockTargetOn = mock.fn((_event: string, callback: (err: Error) => void) => {
      targetErrorCallback = callback;
    });
    const mockTargetEnd = mock.fn();
    const mockTargetSocket = {
      write: mockTargetWrite,
      pipe: mockTargetPipe,
      on: mockTargetOn,
      end: mockTargetEnd
    };

    let connectionCallback: (() => void) | undefined;
    mock.method(nodeRequire('node:net'), 'createConnection', (_opts: unknown, cb: () => void) => {
      connectionCallback = cb;
      return mockTargetSocket;
    });

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));

    connectionCallback!();

    assert.strictEqual(nodeRequire('node:net').createConnection.mock.calls.length, 1);
    assert.deepStrictEqual(nodeRequire('node:net').createConnection.mock.calls[0].arguments[0], {
      host: 'example.com',
      port: 443
    });
    assert.deepStrictEqual(mockTargetWrite.mock.calls[0].arguments[0], Buffer.from(''));
    assert.deepStrictEqual(mockClientWrite.mock.calls[0].arguments[0], 'HTTP/1.1 200 Connection established\r\n\r\n');
    assert.strictEqual(mockClientPipe.mock.calls[0].arguments[0], mockTargetSocket);
    assert.strictEqual(mockTargetPipe.mock.calls[0].arguments[0], mockClientSocket);
    assert.strictEqual(mockTargetOn.mock.calls[0].arguments[0], 'error');
    assert.strictEqual(mockClientOn.mock.calls[0].arguments[0], 'error');

    // fire error handlers manually after successful connection
    targetErrorCallback!(error);

    // target socket error triggers logger and client socket cleanup
    assert.deepStrictEqual(loggerMock.error.mock.calls[0].arguments, [`Proxy server error on target socket: ${error.message}`]);
    assert.deepStrictEqual(mockClientWrite.mock.calls[1].arguments[0], `HTTP/${mockReq.httpVersion} 500 Connection error\r\n\r\n`);
    assert.strictEqual(mockClientEnd.mock.calls.length, 1);

    clientErrorCallback!(error);

    // client socket error triggers logger and target socket cleanup
    assert.deepStrictEqual(loggerMock.error.mock.calls[1].arguments, [`Proxy server error on client socket: ${error.message}`]);
    assert.strictEqual(mockTargetEnd.mock.calls.length, 1);
  });

  it('should allow bad ip if ignoreIpFilter is set to true', async () => {
    proxyServer = new ProxyServer(true);
    proxyServer['settings'] = { ...baseProxySettings };

    const mockClientWrite = mock.fn();
    const mockClientPipe = mock.fn((destStream: unknown) => destStream);
    const mockClientOn = mock.fn();
    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      socket: { remoteAddress: null },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;

    const mockClientSocket = {
      write: mockClientWrite,
      pipe: mockClientPipe,
      on: mockClientOn
    } as unknown as net.Socket;

    const mockTargetWrite = mock.fn();
    const mockTargetPipe = mock.fn((destStream: unknown) => destStream);
    const mockTargetOn = mock.fn();
    const mockTargetSocket = {
      write: mockTargetWrite,
      pipe: mockTargetPipe,
      on: mockTargetOn
    };

    let connectionCallback: (() => void) | undefined;
    mock.method(nodeRequire('node:net'), 'createConnection', (_opts: unknown, cb: () => void) => {
      connectionCallback = cb;
      return mockTargetSocket;
    });

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));

    connectionCallback!();

    assert.strictEqual(nodeRequire('node:net').createConnection.mock.calls.length, 1);
    assert.deepStrictEqual(nodeRequire('node:net').createConnection.mock.calls[0].arguments[0], {
      host: 'example.com',
      port: 443
    });
    assert.deepStrictEqual(mockTargetWrite.mock.calls[0].arguments[0], Buffer.from(''));
    assert.deepStrictEqual(mockClientWrite.mock.calls[0].arguments[0], 'HTTP/1.1 200 Connection established\r\n\r\n');
  });

  it('should catch error on connection error', async () => {
    proxyServer = new ProxyServer(true);
    proxyServer['settings'] = { ...baseProxySettings };

    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      socket: { remoteAddress: null },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;

    const mockClientSocket = {
      write: mock.fn(),
      pipe: mock.fn((destStream: unknown) => destStream),
      on: mock.fn()
    } as unknown as net.Socket;

    mock.method(nodeRequire('node:net'), 'createConnection', () => {
      throw new Error('connection error');
    });

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));

    assert.strictEqual(nodeRequire('node:net').createConnection.mock.calls.length, 1);
    assert.deepStrictEqual(loggerMock.error.mock.calls[0].arguments, ['Proxy server error: connection error']);
  });

  it('should forward http requests to upstream proxy', async () => {
    proxyServer['settings'] = {
      ...baseProxySettings,
      forward: { enabled: true, url: 'http://upstream-proxy:3128', username: null, password: null }
    };

    const mockWriteHead = mock.fn();
    const mockReqPipe = mock.fn();
    const mockReq = {
      method: 'GET',
      url: 'http://example.com/',
      headers: { host: 'example.com' },
      socket: { remoteAddress: '127.0.0.1' },
      pipe: mockReqPipe
    } as unknown as http.IncomingMessage;
    const mockRes = { writeHead: mockWriteHead } as unknown as http.ServerResponse;

    let httpRequestCallback: ((res: unknown) => void) | undefined;
    const mockUpstreamReqOn = mock.fn();
    const mockUpstreamReq = { on: mockUpstreamReqOn };
    mock.method(nodeRequire('node:http'), 'request', (_opts: unknown, cb: (res: unknown) => void) => {
      httpRequestCallback = cb;
      return mockUpstreamReq;
    });

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.strictEqual(nodeRequire('node:http').request.mock.calls.length, 1);
    const opts = nodeRequire('node:http').request.mock.calls[0].arguments[0] as http.RequestOptions;
    assert.strictEqual(opts.host, 'upstream-proxy');
    assert.strictEqual(opts.port, 3128);
    assert.strictEqual(opts.method, 'GET');
    assert.strictEqual(opts.path, 'http://example.com/');
    assert.strictEqual((opts.headers as Record<string, string>)['Proxy-Authorization'], undefined);
    assert.strictEqual(mockReqPipe.mock.calls[0].arguments[0], mockUpstreamReq);

    const mockUpstreamResPipe = mock.fn();
    const mockUpstreamRes = { statusCode: 200, headers: { 'content-type': 'text/html' }, pipe: mockUpstreamResPipe };
    httpRequestCallback!(mockUpstreamRes);
    assert.deepStrictEqual(mockWriteHead.mock.calls[0].arguments, [200, { 'content-type': 'text/html' }]);
    assert.strictEqual(mockUpstreamResPipe.mock.calls[0].arguments[0], mockRes);
  });

  it('should forward http requests to upstream proxy with credentials', async () => {
    proxyServer['settings'] = {
      ...baseProxySettings,
      forward: { enabled: true, url: 'http://upstream-proxy:3128', username: 'user', password: 'pass' }
    };

    const mockReqPipe = mock.fn();
    const mockReq = {
      method: 'GET',
      url: 'http://example.com/',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' },
      pipe: mockReqPipe
    } as unknown as http.IncomingMessage;
    const mockRes = { writeHead: mock.fn() } as unknown as http.ServerResponse;

    const mockUpstreamReq = { on: mock.fn() };
    mock.method(nodeRequire('node:http'), 'request', (_opts: unknown, _cb: unknown) => mockUpstreamReq);

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    const opts = nodeRequire('node:http').request.mock.calls[0].arguments[0] as http.RequestOptions;
    const expectedCred = Buffer.from('user:pass').toString('base64');
    assert.strictEqual((opts.headers as Record<string, string>)['Proxy-Authorization'], `Basic ${expectedCred}`);
  });

  it('should handle upstream proxy http error', async () => {
    proxyServer['settings'] = {
      ...baseProxySettings,
      forward: { enabled: true, url: 'http://upstream-proxy:3128', username: null, password: null }
    };

    const mockWriteHead = mock.fn();
    const mockEnd = mock.fn();
    const mockReq = {
      method: 'GET',
      url: 'http://example.com/',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' },
      pipe: mock.fn()
    } as unknown as http.IncomingMessage;
    const mockRes = { writeHead: mockWriteHead, end: mockEnd } as unknown as http.ServerResponse;

    let upstreamErrorCallback: ((err: Error) => void) | undefined;
    const mockUpstreamReqOn = mock.fn((_event: string, cb: (err: Error) => void) => {
      upstreamErrorCallback = cb;
    });
    const mockUpstreamReq = { on: mockUpstreamReqOn };
    mock.method(nodeRequire('node:http'), 'request', (_opts: unknown, _cb: unknown) => mockUpstreamReq);

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    upstreamErrorCallback!(new Error('upstream failed'));

    assert.deepStrictEqual(loggerMock.error.mock.calls[0].arguments, ['Upstream proxy error: upstream failed']);
    assert.deepStrictEqual(mockWriteHead.mock.calls[0].arguments, [502]);
    assert.strictEqual(mockEnd.mock.calls.length, 1);
  });

  it('should forward https CONNECT to upstream proxy and pipe on 200', async () => {
    proxyServer['settings'] = {
      ...baseProxySettings,
      forward: { enabled: true, url: 'http://upstream-proxy:3128', username: null, password: null }
    };

    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      socket: { remoteAddress: '127.0.0.1' },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;

    const mockClientWrite = mock.fn();
    const mockClientPipe = mock.fn((dest: unknown) => dest);
    const mockClientOn = mock.fn();
    const mockClientSocket = {
      write: mockClientWrite,
      pipe: mockClientPipe,
      on: mockClientOn
    } as unknown as net.Socket;

    let upstreamConnectCallback: (() => void) | undefined;
    let upstreamDataCallback: ((chunk: Buffer) => void) | undefined;
    const mockUpstreamWrite = mock.fn();
    const mockUpstreamPipe = mock.fn((dest: unknown) => dest);
    const mockUpstreamRemoveListener = mock.fn();
    const mockUpstreamOn = mock.fn((_event: string, cb: unknown) => {
      if (_event === 'data') upstreamDataCallback = cb as (chunk: Buffer) => void;
    });
    const mockUpstreamSocket = {
      write: mockUpstreamWrite,
      pipe: mockUpstreamPipe,
      on: mockUpstreamOn,
      removeListener: mockUpstreamRemoveListener,
      end: mock.fn()
    };

    mock.method(nodeRequire('node:net'), 'createConnection', (_opts: unknown, cb: () => void) => {
      upstreamConnectCallback = cb;
      return mockUpstreamSocket;
    });

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));

    assert.deepStrictEqual(nodeRequire('node:net').createConnection.mock.calls[0].arguments[0], {
      host: 'upstream-proxy',
      port: 3128
    });

    upstreamConnectCallback!();
    assert.deepStrictEqual(
      mockUpstreamWrite.mock.calls[0].arguments[0],
      'CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n'
    );

    upstreamDataCallback!(Buffer.from('HTTP/1.1 200 Connection established\r\n\r\n'));

    assert.ok(mockUpstreamRemoveListener.mock.calls.length > 0);
    assert.deepStrictEqual(mockClientWrite.mock.calls[0].arguments[0], 'HTTP/1.1 200 Connection established\r\n\r\n');
    assert.strictEqual(mockClientPipe.mock.calls[0].arguments[0], mockUpstreamSocket);
    assert.strictEqual(mockUpstreamPipe.mock.calls[0].arguments[0], mockClientSocket);
  });

  it('should handle upstream proxy rejection of CONNECT', async () => {
    proxyServer['settings'] = {
      ...baseProxySettings,
      forward: { enabled: true, url: 'http://upstream-proxy:3128', username: null, password: null }
    };

    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      socket: { remoteAddress: '127.0.0.1' },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;

    const mockClientWrite = mock.fn();
    const mockClientEnd = mock.fn();
    const mockClientOn = mock.fn();
    const mockClientSocket = {
      write: mockClientWrite,
      end: mockClientEnd,
      on: mockClientOn
    } as unknown as net.Socket;

    let upstreamConnectCallback: (() => void) | undefined;
    let upstreamDataCallback: ((chunk: Buffer) => void) | undefined;
    const mockUpstreamEnd = mock.fn();
    const mockUpstreamRemoveListener = mock.fn();
    const mockUpstreamOn = mock.fn((_event: string, cb: unknown) => {
      if (_event === 'data') upstreamDataCallback = cb as (chunk: Buffer) => void;
    });
    const mockUpstreamSocket = {
      write: mock.fn(),
      on: mockUpstreamOn,
      removeListener: mockUpstreamRemoveListener,
      end: mockUpstreamEnd,
      pipe: mock.fn((dest: unknown) => dest)
    };

    mock.method(nodeRequire('node:net'), 'createConnection', (_opts: unknown, cb: () => void) => {
      upstreamConnectCallback = cb;
      return mockUpstreamSocket;
    });

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));

    upstreamConnectCallback!();
    upstreamDataCallback!(Buffer.from('HTTP/1.1 407 Proxy Auth Required\r\n\r\n'));

    assert.strictEqual(loggerMock.error.mock.calls.length, 1);
    assert.deepStrictEqual(mockClientWrite.mock.calls[0].arguments[0], 'HTTP/1.1 502 Bad Gateway\r\n\r\n');
    assert.strictEqual(mockClientEnd.mock.calls.length, 1);
    assert.strictEqual(mockUpstreamEnd.mock.calls.length, 1);
  });

  it('should allow http request when proxy auth is not configured', async () => {
    // proxyServer.username is null by default — no auth check
    const mockWeb = mock.fn();
    proxyServer['httpProxy'] = { web: mockWeb } as unknown as httpProxy;

    const mockReq = {
      method: 'GET',
      url: 'http://example.com',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' }
    } as unknown as http.IncomingMessage;
    const mockRes = { writeHead: mock.fn(), end: mock.fn() } as unknown as http.ServerResponse;

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.strictEqual(mockWeb.mock.calls.length, 1);
    assert.strictEqual((mockRes.writeHead as unknown as ReturnType<typeof mock.fn>).mock.calls.length, 0);
  });

  it('should allow http request with valid proxy credentials', async () => {
    proxyServer['settings'] = { ...baseProxySettings, username: 'admin', password: 'secret' };
    const validCred = Buffer.from('admin:secret').toString('base64');

    const mockWeb = mock.fn();
    proxyServer['httpProxy'] = { web: mockWeb } as unknown as httpProxy;

    const mockReq = {
      method: 'GET',
      url: 'http://example.com',
      headers: { 'proxy-authorization': `Basic ${validCred}` },
      socket: { remoteAddress: '127.0.0.1' }
    } as unknown as http.IncomingMessage;
    const mockRes = { writeHead: mock.fn(), end: mock.fn() } as unknown as http.ServerResponse;

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.strictEqual(mockWeb.mock.calls.length, 1);
    assert.strictEqual((mockRes.writeHead as unknown as ReturnType<typeof mock.fn>).mock.calls.length, 0);
  });

  it('should block http request with missing Proxy-Authorization header', async () => {
    proxyServer['settings'] = { ...baseProxySettings, username: 'admin', password: 'secret' };

    const mockWriteHead = mock.fn();
    const mockEnd = mock.fn();
    const mockReq = {
      method: 'GET',
      url: 'http://example.com',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' }
    } as unknown as http.IncomingMessage;
    const mockRes = { writeHead: mockWriteHead, end: mockEnd } as unknown as http.ServerResponse;

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.deepStrictEqual(mockWriteHead.mock.calls[0].arguments, [407, { 'Proxy-Authenticate': 'Basic realm="OIBus Proxy"' }]);
    assert.deepStrictEqual(mockEnd.mock.calls[0].arguments, ['Proxy Authentication Required']);
  });

  it('should block http request with wrong proxy credentials', async () => {
    proxyServer['settings'] = { ...baseProxySettings, username: 'admin', password: 'secret' };
    const wrongCred = Buffer.from('admin:wrong').toString('base64');

    const mockWriteHead = mock.fn();
    const mockEnd = mock.fn();
    const mockReq = {
      method: 'GET',
      url: 'http://example.com',
      headers: { 'proxy-authorization': `Basic ${wrongCred}` },
      socket: { remoteAddress: '127.0.0.1' }
    } as unknown as http.IncomingMessage;
    const mockRes = { writeHead: mockWriteHead, end: mockEnd } as unknown as http.ServerResponse;

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.deepStrictEqual(mockWriteHead.mock.calls[0].arguments, [407, { 'Proxy-Authenticate': 'Basic realm="OIBus Proxy"' }]);
    assert.deepStrictEqual(mockEnd.mock.calls[0].arguments, ['Proxy Authentication Required']);
  });

  it('should allow https CONNECT when proxy auth is not configured', async () => {
    const mockClientWrite = mock.fn();
    const mockClientPipe = mock.fn((dest: unknown) => dest);
    const mockClientOn = mock.fn();
    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;
    const mockClientSocket = {
      write: mockClientWrite,
      pipe: mockClientPipe,
      on: mockClientOn,
      end: mock.fn()
    } as unknown as net.Socket;

    const mockTargetSocket = {
      write: mock.fn(),
      pipe: mock.fn((dest: unknown) => dest),
      on: mock.fn()
    };
    let connectionCallback: (() => void) | undefined;
    mock.method(nodeRequire('node:net'), 'createConnection', (_opts: unknown, cb: () => void) => {
      connectionCallback = cb;
      return mockTargetSocket;
    });

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));
    connectionCallback!();

    assert.deepStrictEqual(mockClientWrite.mock.calls[0].arguments[0], 'HTTP/1.1 200 Connection established\r\n\r\n');
  });

  it('should allow https CONNECT with valid proxy credentials', async () => {
    proxyServer['settings'] = { ...baseProxySettings, username: 'admin', password: 'secret' };
    const validCred = Buffer.from('admin:secret').toString('base64');

    const mockClientWrite = mock.fn();
    const mockClientPipe = mock.fn((dest: unknown) => dest);
    const mockClientOn = mock.fn();
    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      headers: { 'proxy-authorization': `Basic ${validCred}` },
      socket: { remoteAddress: '127.0.0.1' },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;
    const mockClientSocket = {
      write: mockClientWrite,
      pipe: mockClientPipe,
      on: mockClientOn,
      end: mock.fn()
    } as unknown as net.Socket;

    const mockTargetSocket = {
      write: mock.fn(),
      pipe: mock.fn((dest: unknown) => dest),
      on: mock.fn()
    };
    let connectionCallback: (() => void) | undefined;
    mock.method(nodeRequire('node:net'), 'createConnection', (_opts: unknown, cb: () => void) => {
      connectionCallback = cb;
      return mockTargetSocket;
    });

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));
    connectionCallback!();

    assert.deepStrictEqual(mockClientWrite.mock.calls[0].arguments[0], 'HTTP/1.1 200 Connection established\r\n\r\n');
  });

  it('should block https CONNECT with missing Proxy-Authorization header', async () => {
    proxyServer['settings'] = { ...baseProxySettings, username: 'admin', password: 'secret' };

    const mockClientWrite = mock.fn();
    const mockClientEnd = mock.fn();
    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;
    const mockClientSocket = {
      write: mockClientWrite,
      end: mockClientEnd,
      resume: mock.fn(),
      on: mock.fn()
    } as unknown as net.Socket;

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));

    assert.deepStrictEqual(
      mockClientWrite.mock.calls[0].arguments[0],
      'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="OIBus Proxy"\r\n\r\n'
    );
    assert.strictEqual(mockClientEnd.mock.calls.length, 1);
  });

  it('should block https CONNECT with wrong proxy credentials', async () => {
    proxyServer['settings'] = { ...baseProxySettings, username: 'admin', password: 'secret' };
    const wrongCred = Buffer.from('admin:wrong').toString('base64');

    const mockClientWrite = mock.fn();
    const mockClientEnd = mock.fn();
    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      headers: { 'proxy-authorization': `Basic ${wrongCred}` },
      socket: { remoteAddress: '127.0.0.1' },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;
    const mockClientSocket = {
      write: mockClientWrite,
      end: mockClientEnd,
      resume: mock.fn(),
      on: mock.fn()
    } as unknown as net.Socket;

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));

    assert.deepStrictEqual(
      mockClientWrite.mock.calls[0].arguments[0],
      'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="OIBus Proxy"\r\n\r\n'
    );
    assert.strictEqual(mockClientEnd.mock.calls.length, 1);
  });

  describe('verification of the password', () => {
    const settings: EngineSettings['proxyServer'] = { ...baseProxySettings, enabled: false, username: 'admin', password: 'secret' };
    const attempt = (credentials: string, remoteAddress = '10.0.0.1') =>
      proxyServer['authenticateClient']({
        headers: { 'proxy-authorization': `Basic ${Buffer.from(credentials).toString('base64')}` },
        socket: { remoteAddress }
      } as unknown as http.IncomingMessage);
    const authenticate = async (credentials: string) => (await attempt(credentials)).authenticated;
    const verifications = () => argon2VerifyMock.mock.calls.length;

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
        argon2VerifyMock.mock.calls.map(call => call.arguments),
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
      argon2VerifyMock.mock.mockImplementation(async () => {
        throw new Error('invalid hash');
      });
      for (let i = 0; i < 20; i++) {
        await attempt('admin:secret');
        await attempt('no colon');
        await proxyServer['authenticateClient']({ headers: {}, socket: {} } as unknown as http.IncomingMessage);
      }
      argon2VerifyMock.mock.mockImplementation(async () => true);
      assert.deepStrictEqual(await attempt('admin:secret'), { authenticated: true, retryAfter: 0 });
    });

    it('should not remember a password whose verification fails with an error', async () => {
      argon2VerifyMock.mock.mockImplementation(async () => {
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
      const verification = Promise.withResolvers<boolean>();
      argon2VerifyMock.mock.mockImplementationOnce(() => verification.promise);
      const pending = authenticate('admin:secret');
      await setImmediate();
      assert.strictEqual(verifications(), 1);
      proxyServer.start({ ...settings, password: 'changed' });
      verification.resolve(true);
      await pending;

      assert.strictEqual(await authenticate('admin:secret'), false);
    });
  });

  it('should handle upstream proxy socket error on HTTPS CONNECT', async () => {
    proxyServer['settings'] = {
      ...baseProxySettings,
      forward: { enabled: true, url: 'http://upstream-proxy:3128', username: null, password: null }
    };

    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      socket: { remoteAddress: '127.0.0.1' },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;

    const mockClientWrite = mock.fn();
    const mockClientEnd = mock.fn();
    const mockClientOn = mock.fn();
    const mockClientSocket = {
      write: mockClientWrite,
      end: mockClientEnd,
      on: mockClientOn
    } as unknown as net.Socket;

    let upstreamErrorCallback: ((err: Error) => void) | undefined;
    const mockUpstreamRemoveListener = mock.fn();
    const mockUpstreamOn = mock.fn((_event: string, cb: unknown) => {
      if (_event === 'error') upstreamErrorCallback = cb as (err: Error) => void;
    });
    const mockUpstreamSocket = {
      write: mock.fn(),
      on: mockUpstreamOn,
      removeListener: mockUpstreamRemoveListener,
      end: mock.fn(),
      pipe: mock.fn((dest: unknown) => dest)
    };

    mock.method(nodeRequire('node:net'), 'createConnection', (_opts: unknown, _cb: () => void) => mockUpstreamSocket);

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));

    upstreamErrorCallback!(new Error('upstream socket failed'));

    assert.deepStrictEqual(loggerMock.error.mock.calls[0].arguments, ['Upstream proxy socket error: upstream socket failed']);
    assert.deepStrictEqual(mockClientWrite.mock.calls[0].arguments[0], 'HTTP/1.1 502 Bad Gateway\r\n\r\n');
    assert.strictEqual(mockClientEnd.mock.calls.length, 1);
    assert.ok(mockUpstreamRemoveListener.mock.calls.length > 0);
  });

  it('should log unhandled rejection from the connect event handler', async () => {
    let connectHandler: ((req: unknown, socket: unknown, head: unknown) => void) | undefined;
    const serverOnMock = mock.fn((event: string, cb: (...args: Array<unknown>) => void) => {
      if (event === 'connect') connectHandler = cb;
    });
    httpListenMock.mock.mockImplementationOnce((_port: number, cb: () => void) => {
      cb();
      return { on: serverOnMock };
    });

    proxyServer.start({ ...baseProxySettings });

    const error = new Error('https failure');
    mock.method(proxyServer as unknown as { handleHttpsRequest: () => Promise<void> }, 'handleHttpsRequest', () => Promise.reject(error));

    connectHandler!({ method: 'CONNECT' }, {}, Buffer.from(''));
    await flushPromises();

    assert.deepStrictEqual(loggerMock.error.mock.calls[0].arguments, ['https failure']);
  });

  it('should log unhandled rejection from the request event handler', async () => {
    let requestHandler: ((req: unknown, res: unknown) => void) | undefined;
    const serverOnMock = mock.fn((event: string, cb: (...args: Array<unknown>) => void) => {
      if (event === 'request') requestHandler = cb;
    });
    httpListenMock.mock.mockImplementationOnce((_port: number, cb: () => void) => {
      cb();
      return { on: serverOnMock };
    });

    proxyServer.start({ ...baseProxySettings });

    const error = new Error('http failure');
    mock.method(proxyServer as unknown as { handleHttpRequest: () => Promise<void> }, 'handleHttpRequest', () => Promise.reject(error));

    requestHandler!({ method: 'GET' }, {});
    await flushPromises();

    assert.deepStrictEqual(loggerMock.error.mock.calls[0].arguments, ['http failure']);
  });

  it('should handle malformed upstream proxy URL for http forwarding', async () => {
    proxyServer['settings'] = {
      ...baseProxySettings,
      forward: { enabled: true, url: 'not-a-valid-url', username: null, password: null }
    };

    const mockWriteHead = mock.fn();
    const mockEnd = mock.fn();
    const mockReq = {
      method: 'GET',
      url: 'http://example.com/',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' },
      pipe: mock.fn()
    } as unknown as http.IncomingMessage;
    const mockRes = { writeHead: mockWriteHead, end: mockEnd } as unknown as http.ServerResponse;

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.deepStrictEqual(loggerMock.error.mock.calls[0].arguments, ['Proxy server error: Invalid URL']);
    assert.deepStrictEqual(mockWriteHead.mock.calls[0].arguments, [500]);
    assert.strictEqual(mockEnd.mock.calls.length, 1);
  });

  it('should default upstream http proxy port to 80 when not specified', async () => {
    proxyServer['settings'] = {
      ...baseProxySettings,
      forward: { enabled: true, url: 'http://upstream-proxy', username: null, password: null }
    };

    const mockReq = {
      method: 'GET',
      url: 'http://example.com/',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' },
      pipe: mock.fn()
    } as unknown as http.IncomingMessage;
    const mockRes = { writeHead: mock.fn() } as unknown as http.ServerResponse;

    mock.method(nodeRequire('node:http'), 'request', (_opts: unknown, _cb: unknown) => ({ on: mock.fn() }));

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    const opts = nodeRequire('node:http').request.mock.calls[0].arguments[0] as http.RequestOptions;
    assert.strictEqual(opts.port, 80);
  });

  it('should handle malformed upstream proxy URL for https CONNECT forwarding', async () => {
    proxyServer['settings'] = {
      ...baseProxySettings,
      forward: { enabled: true, url: 'not-a-valid-url', username: null, password: null }
    };

    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      socket: { remoteAddress: '127.0.0.1' },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;
    const mockClientSocket = { write: mock.fn(), end: mock.fn(), on: mock.fn() } as unknown as net.Socket;

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));

    assert.deepStrictEqual(loggerMock.error.mock.calls[0].arguments, ['Proxy server error: Invalid URL']);
  });

  it('should default upstream https proxy port to 80 when not specified and add credentials', async () => {
    proxyServer['settings'] = {
      ...baseProxySettings,
      forward: { enabled: true, url: 'http://upstream-proxy', username: 'user', password: 'pass' }
    };

    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      socket: { remoteAddress: '127.0.0.1' },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;

    const mockClientWrite = mock.fn();
    const mockClientOn = mock.fn();
    const mockClientSocket = { write: mockClientWrite, on: mockClientOn, end: mock.fn() } as unknown as net.Socket;

    let upstreamConnectCallback: (() => void) | undefined;
    const mockUpstreamWrite = mock.fn();
    const mockUpstreamOn = mock.fn();
    const mockUpstreamSocket = {
      write: mockUpstreamWrite,
      on: mockUpstreamOn,
      removeListener: mock.fn(),
      end: mock.fn(),
      pipe: mock.fn((dest: unknown) => dest)
    };

    mock.method(nodeRequire('node:net'), 'createConnection', (opts: { host: string; port: number }, cb: () => void) => {
      assert.strictEqual(opts.port, 80);
      upstreamConnectCallback = cb;
      return mockUpstreamSocket;
    });

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));
    upstreamConnectCallback!();

    const expectedCred = Buffer.from('user:pass').toString('base64');
    assert.deepStrictEqual(
      mockUpstreamWrite.mock.calls[0].arguments[0],
      ['CONNECT example.com:443 HTTP/1.1', 'Host: example.com:443', `Proxy-Authorization: Basic ${expectedCred}`, '', ''].join('\r\n')
    );
  });

  it('should buffer partial header chunks before evaluating upstream CONNECT response', async () => {
    proxyServer['settings'] = {
      ...baseProxySettings,
      forward: { enabled: true, url: 'http://upstream-proxy:3128', username: null, password: null }
    };

    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      socket: { remoteAddress: '127.0.0.1' },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;

    const mockClientWrite = mock.fn();
    const mockClientPipe = mock.fn((dest: unknown) => dest);
    const mockClientSocket = { write: mockClientWrite, pipe: mockClientPipe, on: mock.fn(), end: mock.fn() } as unknown as net.Socket;

    let upstreamDataCallback: ((chunk: Buffer) => void) | undefined;
    const mockUpstreamRemoveListener = mock.fn();
    const mockUpstreamOn = mock.fn((event: string, cb: unknown) => {
      if (event === 'data') upstreamDataCallback = cb as (chunk: Buffer) => void;
    });
    const mockUpstreamSocket = {
      write: mock.fn(),
      on: mockUpstreamOn,
      removeListener: mockUpstreamRemoveListener,
      end: mock.fn(),
      pipe: mock.fn((dest: unknown) => dest)
    };

    mock.method(nodeRequire('node:net'), 'createConnection', (_opts: unknown, _cb: () => void) => mockUpstreamSocket);

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));

    // First partial chunk without a full header terminator: should be buffered, not acted upon
    upstreamDataCallback!(Buffer.from('HTTP/1.1 200 Connection'));
    assert.strictEqual(mockUpstreamRemoveListener.mock.calls.length, 0);
    assert.strictEqual(mockClientWrite.mock.calls.length, 0);

    // Second chunk completes the header
    upstreamDataCallback!(Buffer.from(' established\r\n\r\n'));
    assert.strictEqual(mockUpstreamRemoveListener.mock.calls.length, 1);
    assert.deepStrictEqual(mockClientWrite.mock.calls[0].arguments[0], 'HTTP/1.1 200 Connection established\r\n\r\n');
  });

  it('should end upstream socket when the client socket errors during https forwarding', async () => {
    proxyServer['settings'] = {
      ...baseProxySettings,
      forward: { enabled: true, url: 'http://upstream-proxy:3128', username: null, password: null }
    };

    const mockReq = {
      method: 'CONNECT',
      url: 'example.com:443',
      socket: { remoteAddress: '127.0.0.1' },
      httpVersion: '1.1'
    } as unknown as http.IncomingMessage;

    let clientErrorCallback: ((err: Error) => void) | undefined;
    const mockClientOn = mock.fn((event: string, cb: unknown) => {
      if (event === 'error') clientErrorCallback = cb as (err: Error) => void;
    });
    const mockClientSocket = { write: mock.fn(), on: mockClientOn, end: mock.fn() } as unknown as net.Socket;

    const mockUpstreamEnd = mock.fn();
    const mockUpstreamSocket = {
      write: mock.fn(),
      on: mock.fn(),
      removeListener: mock.fn(),
      end: mockUpstreamEnd,
      pipe: mock.fn((dest: unknown) => dest)
    };

    mock.method(nodeRequire('node:net'), 'createConnection', (_opts: unknown, _cb: () => void) => mockUpstreamSocket);

    await proxyServer['handleHttpsRequest'](mockReq, mockClientSocket, Buffer.from(''));

    clientErrorCallback!(new Error('client socket failed'));

    assert.deepStrictEqual(loggerMock.error.mock.calls[0].arguments, ['Proxy server error on client socket: client socket failed']);
    assert.strictEqual(mockUpstreamEnd.mock.calls.length, 1);
  });

  it('should reject proxy authorization header without a colon separator', async () => {
    proxyServer['settings'] = { ...baseProxySettings, username: 'admin', password: 'secret' };
    const malformedCred = Buffer.from('nocolonhere').toString('base64');

    const mockWriteHead = mock.fn();
    const mockEnd = mock.fn();
    const mockReq = {
      method: 'GET',
      url: 'http://example.com',
      headers: { 'proxy-authorization': `Basic ${malformedCred}` },
      socket: { remoteAddress: '127.0.0.1' }
    } as unknown as http.IncomingMessage;
    const mockRes = { writeHead: mockWriteHead, end: mockEnd } as unknown as http.ServerResponse;

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.deepStrictEqual(mockWriteHead.mock.calls[0].arguments, [407, { 'Proxy-Authenticate': 'Basic realm="OIBus Proxy"' }]);
    assert.deepStrictEqual(mockEnd.mock.calls[0].arguments, ['Proxy Authentication Required']);
    assert.strictEqual(argon2VerifyMock.mock.calls.length, 0);
  });

  it('should reject proxy authorization with a mismatched username', async () => {
    proxyServer['settings'] = { ...baseProxySettings, username: 'admin', password: 'secret' };
    const wrongUserCred = Buffer.from('someoneelse:secret').toString('base64');

    const mockWriteHead = mock.fn();
    const mockEnd = mock.fn();
    const mockReq = {
      method: 'GET',
      url: 'http://example.com',
      headers: { 'proxy-authorization': `Basic ${wrongUserCred}` },
      socket: { remoteAddress: '127.0.0.1' }
    } as unknown as http.IncomingMessage;
    const mockRes = { writeHead: mockWriteHead, end: mockEnd } as unknown as http.ServerResponse;

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.deepStrictEqual(mockWriteHead.mock.calls[0].arguments, [407, { 'Proxy-Authenticate': 'Basic realm="OIBus Proxy"' }]);
    assert.strictEqual(argon2VerifyMock.mock.calls.length, 0);
  });

  it('should treat proxy authorization as invalid when argon2 verification throws', async () => {
    proxyServer['settings'] = { ...baseProxySettings, username: 'admin', password: 'secret' };
    const cred = Buffer.from('admin:secret').toString('base64');
    argon2VerifyMock.mock.mockImplementationOnce(async () => {
      throw new Error('verify failure');
    });

    const mockWriteHead = mock.fn();
    const mockEnd = mock.fn();
    const mockReq = {
      method: 'GET',
      url: 'http://example.com',
      headers: { 'proxy-authorization': `Basic ${cred}` },
      socket: { remoteAddress: '127.0.0.1' }
    } as unknown as http.IncomingMessage;
    const mockRes = { writeHead: mockWriteHead, end: mockEnd } as unknown as http.ServerResponse;

    await proxyServer['handleHttpRequest'](mockReq, mockRes);

    assert.deepStrictEqual(mockWriteHead.mock.calls[0].arguments, [407, { 'Proxy-Authenticate': 'Basic realm="OIBus Proxy"' }]);
  });
});

// Real sockets: a client or an upstream proxy dropping its connection must never raise an unhandled error, which stops OIBus
// (the test runner reports it as a failure of the test)
describe('ProxyServer with real sockets', () => {
  const realNet = nodeRequire('node:net') as typeof net;
  const credentials = Buffer.from('admin:wrong').toString('base64');
  const CONNECT_REQUEST = 'CONNECT 127.0.0.1:9 HTTP/1.1\r\nHost: 127.0.0.1:9\r\n';

  let proxyServer: ProxyServerClass;
  let client: net.Socket;
  let upstream: net.Server | null;

  /** Starts the proxy server and connects a client to it. Resolves with the socket of the client on the server side. */
  const connectClient = async (settings: Partial<EngineSettings['proxyServer']>): Promise<net.Socket> => {
    proxyServer.start({ ...baseProxySettings, port: 0, ...settings });
    const webServer = proxyServer['webServer']!;
    await once(webServer, 'listening');
    const connection = once(webServer, 'connection');
    client = realNet.connect((webServer.address() as net.AddressInfo).port, '127.0.0.1');
    client.on('error', () => undefined);
    const [serverSocket] = (await connection) as [net.Socket];
    return serverSocket;
  };

  /** Starts an upstream proxy that calls `onData` when it receives a request */
  const startUpstream = async (onData: (socket: net.Socket) => void): Promise<EngineSettings['proxyServer']['forward']> => {
    upstream = realNet.createServer(socket => {
      socket.on('error', () => undefined);
      socket.once('data', () => onData(socket));
    });
    upstream.listen(0, '127.0.0.1');
    await once(upstream, 'listening');
    return { enabled: true, url: `http://127.0.0.1:${(upstream.address() as net.AddressInfo).port}`, username: null, password: null };
  };

  const closed = async (socket: net.Socket): Promise<void> => {
    if (!socket.closed) {
      // not once(): it would reject on the error of the socket, and handle it
      await new Promise<void>(resolve => socket.on('close', () => resolve()));
    }
    await setImmediate();
  };

  const errorLogs = () => loggerMock.error.mock.calls.map(call => call.arguments[0] as string);

  beforeEach(() => {
    testIPOnFilterMock.mock.mockImplementation(() => true);
    argon2VerifyMock.mock.resetCalls();
    argon2VerifyMock.mock.mockImplementation(async (hash: string, plain: string) => hash === plain);
    loggerMock.error.mock.resetCalls();
    upstream = null;
    mock.method(nodeRequire('node:http'), 'createServer', realCreateServer);
    createProxyServerMock.mock.mockImplementation((() => realHttpProxy.createProxyServer()) as never);
    proxyServer = new ProxyServer(false);
  });

  afterEach(() => {
    client.destroy();
    upstream?.close();
    proxyServer.stop();
    mock.restoreAll();
  });

  for (const authenticated of [false, true]) {
    it(`should survive a client resetting a CONNECT during a credentials check that ${authenticated ? 'succeeds' : 'fails'}`, async () => {
      const verification = Promise.withResolvers<boolean>();
      const verifying = Promise.withResolvers<void>();
      argon2VerifyMock.mock.mockImplementation(() => {
        verifying.resolve();
        return verification.promise;
      });
      const createConnection = mock.method(nodeRequire('node:net'), 'createConnection');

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
    testIPOnFilterMock.mock.mockImplementation(() => false);
    const serverSocket = await connectClient({});
    client.write(`${CONNECT_REQUEST}\r\n`);
    const [answer] = (await once(client, 'data')) as [Buffer];
    client.resetAndDestroy();
    await closed(serverSocket);

    assert.ok(answer.toString().startsWith('HTTP/1.1 403 '));
    assert.deepStrictEqual(errorLogs(), ['Proxy server error on client socket: read ECONNRESET']);
  });

  it('should log once a client resetting a CONNECT sent to the upstream proxy, and end the upstream connection', async () => {
    const received = Promise.withResolvers<net.Socket>();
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
    const verification = Promise.withResolvers<boolean>();
    const verifying = Promise.withResolvers<void>();
    argon2VerifyMock.mock.mockImplementation(() => {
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
    const request = async (headers: string, onRequest: (socket: net.Socket, request: string) => void): Promise<string> => {
      upstream = realNet.createServer(socket => {
        socket.on('error', () => undefined);
        socket.once('data', data => onRequest(socket, data.toString()));
      });
      upstream.listen(0, '127.0.0.1');
      await once(upstream, 'listening');
      const url = `http://127.0.0.1:${(upstream.address() as net.AddressInfo).port}`;
      await connectClient({
        username: 'admin',
        password: 'secret',
        forward: viaUpstreamProxy ? { enabled: true, url, username: null, password: null } : disabledForward
      });
      const authorization = `Proxy-Authorization: Basic ${Buffer.from('admin:secret').toString('base64')}`;
      client.write(`POST ${url}/ HTTP/1.1\r\nHost: example.com\r\n${authorization}\r\n${headers}\r\n`);
      const [answer] = (await once(client, 'data')) as [Buffer];
      return answer.toString();
    };

    it(`should answer 502 to an invalid status of ${path}`, async () => {
      const answer = await request('Content-Length: 0\r\n', socket => socket.write('HTTP/1.1 099 Low\r\nContent-Length: 10\r\n\r\nabc'));
      assert.ok(answer.startsWith('HTTP/1.1 502 '), answer);
      assert.deepStrictEqual(errorLogs(), ['Proxy server error: invalid status 99 in the response']);
    });

    it(`should relay a response of ${path} without the control characters of its reason`, async () => {
      const answer = await request('Content-Length: 0\r\n', socket => socket.write('HTTP/1.1 200 O\x01K\r\nContent-Length: 0\r\n\r\n'));
      assert.ok(answer.startsWith('HTTP/1.1 200 OK\r\n'), answer);
      assert.deepStrictEqual(errorLogs(), []);
    });

    it(`should not send the headers meant for the proxy server to ${path}`, async () => {
      const received = Promise.withResolvers<string>();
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

    it(`should keep the body of a chunked request sent to ${path}`, async () => {
      const received = Promise.withResolvers<string>();
      await request('Transfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n', (socket, data) => {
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
      });
      assert.match(await received.promise, /transfer-encoding: chunked[^]*\r\n\r\n3\r\nabc\r\n0\r\n\r\n$/i);
    });
  }

  it('should close the socket of a client which sent data and left before its CONNECT is refused', async () => {
    const verification = Promise.withResolvers<boolean>();
    argon2VerifyMock.mock.mockImplementation(() => verification.promise);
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
      loggerMock.warn.mock.resetCalls();
      // Answers the HTTP requests, and what is sent in a tunnel
      const { url } = await startUpstream(socket => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n'));
      targetUrl = url!;
      await connectClient(settings);
    });

    afterEach(() => {
      clients.forEach(socket => socket.destroy());
    });

    const openRequest = (method: 'CONNECT' | 'GET', userAndPassword: string): net.Socket => {
      const socket = realNet.connect((proxyServer['webServer']!.address() as net.AddressInfo).port, '127.0.0.1');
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
        assert.strictEqual(argon2VerifyMock.mock.calls.length, 10);
        assert.strictEqual(withStatus(answers, 407).length, 10);
        assert.strictEqual(refused.length, 50);
        for (const answer of refused) {
          const retryAfter = Number(/\r\nRetry-After: (\d+)\r\n/.exec(answer)?.[1]);
          assert.ok(retryAfter > 800 && retryAfter <= 900, answer);
        }
        assert.ok((await send(method, 'admin:secret')).startsWith('HTTP/1.1 429 '));
        assert.strictEqual(loggerMock.warn.mock.calls.length, 1);
        assert.match(loggerMock.warn.mock.calls[0].arguments[0] as string, /IP \S*127\.0\.0\.1\. Next attempts refused for \d+ seconds$/);
        assert.deepStrictEqual(errorLogs(), []);
      });

      it(`should limit the ${method} requests with wrong usernames`, async () => {
        const answers = await sendAll(method, 100, i => `user${i}:secret`);
        assert.strictEqual(argon2VerifyMock.mock.calls.length, 50);
        assert.strictEqual(withStatus(answers, 407).length, 50);
        assert.strictEqual(withStatus(answers, 429).length, 50);
      });

      it(`should accept all the parallel ${method} requests of a valid client, even with a single failure left`, async () => {
        await sendAll(method, 9, () => 'admin:wrong');
        assert.strictEqual(withStatus(await sendAll(method, 100, () => 'admin:secret'), 200).length, 100);
        // The next ones waited for the first check, and used the password it verified
        assert.strictEqual(argon2VerifyMock.mock.calls.length, 10);
        assert.strictEqual(loggerMock.warn.mock.calls.length, 0);
      });

      it(`should not check the credentials of a client leaving while its ${method} request waits`, async () => {
        const verification = Promise.withResolvers<boolean>();
        const verifying = Promise.withResolvers<void>();
        argon2VerifyMock.mock.mockImplementation(() => {
          if (argon2VerifyMock.mock.calls.length === 9) {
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
        assert.strictEqual(argon2VerifyMock.mock.calls.length, 10);
        assert.strictEqual(serverSocket.bytesWritten, 0);
        assert.deepStrictEqual(errorLogs(), method === 'GET' ? [] : ['Proxy server error on client socket: read ECONNRESET']);
        assert.ok((await send(method, 'admin:secret')).startsWith('HTTP/1.1 200 '));
      });
    }
  });

  it('should survive an upstream proxy resetting in the middle of an HTTP response', async () => {
    const received = Promise.withResolvers<net.Socket>();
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
