import { describe, it, beforeEach, afterEach, mock, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import argon2 from 'argon2';
import Joi from 'joi';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AuditServiceMock from '../tests/__mocks__/service/audit-service.mock';
import IpFilterServiceMock from '../tests/__mocks__/service/ip-filter-service.mock';
import OIBusServiceMock from '../tests/__mocks__/service/oibus-service.mock';
import ScanModeServiceMock from '../tests/__mocks__/service/scan-mode-service.mock';
import CertificateServiceMock from '../tests/__mocks__/service/certificate-service.mock';
import LogServiceMock from '../tests/__mocks__/service/log-service.mock';
import UserServiceMock from '../tests/__mocks__/service/user-service.mock';
import OIAnalyticsRegistrationServiceMock from '../tests/__mocks__/service/oia/oianalytics-registration-service.mock';
import OIAnalyticsCommandServiceMock from '../tests/__mocks__/service/oia/oianalytics-command-service.mock';
import SouthServiceMock from '../tests/__mocks__/service/south-service.mock';
import NorthServiceMock from '../tests/__mocks__/service/north-service.mock';
import TransformerServiceMock from '../tests/__mocks__/service/transformer-service.mock';
import HistoryQueryServiceMock from '../tests/__mocks__/service/history-query-service.mock';
import ConfigTransferServiceMock from '../tests/__mocks__/service/config-transfer-service.mock';
import ConfigImportServiceMock from '../tests/__mocks__/service/config-import-service.mock';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import { fixTsoaModuleResolution, mockModule, reloadModule } from '../tests/utils/test-utils';
import type { Express } from 'express-serve-static-core';
import type WebServerClass from './web-server';
import type IPFilterService from '../service/ip-filter.service';
import type OIBusService from '../service/oibus.service';
import type ScanModeService from '../service/scan-mode.service';
import type CertificateService from '../service/certificate.service';
import type LogService from '../service/log.service';
import type UserService from '../service/user.service';
import type OIAnalyticsRegistrationService from '../service/oia/oianalytics-registration.service';
import type OIAnalyticsCommandService from '../service/oia/oianalytics-command.service';
import type SouthService from '../service/south.service';
import type NorthService from '../service/north.service';
import type TransformerService from '../service/transformer.service';
import type HistoryQueryService from '../service/history-query.service';
import type ConfigTransferService from '../service/config-transfer/config-transfer.service';
import type ConfigImportService from '../service/config-transfer/config-import.service';
import type EncryptionService from '../service/encryption.service';
import type AuditService from '../service/audit.service';
import { NotFoundError, OIBusTestingError, OIBusValidationError } from '../model/types';
import os from 'node:os';

const nodeRequire = createRequire(import.meta.url);
// ValidateError is resolved after fixTsoaModuleResolution() in the before() hook.
let ValidateError: typeof import('tsoa').ValidateError;

const TEST_PORT = 19998;

// The Angular catch-all in web-server.ts's init() serves this file for any non-API/non-static
// path. It doesn't exist in a test environment (the frontend isn't built), so res.sendFile()
// always takes its ENOENT error path - whose exact timing/outcome (200 vs 404 vs 500, or worse,
// an indefinitely-pending response under heavy coverage instrumentation) is not reliable. Creating
// a real placeholder file here makes every test that (deliberately or incidentally) falls through
// to this path deterministic and fast instead.
const frontendIndexDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../frontend/browser');
const frontendIndexPath = path.join(frontendIndexDir, 'index.html');
let createdFrontendIndex = false;

function buildEncryptionMock() {
  return {
    generateRSAKey: mock.fn(),
    encryptText: mock.fn(),
    decryptText: mock.fn(),
    getCertPath: mock.fn(() => ''),
    getKeyPath: mock.fn(() => ''),
    init: mock.fn()
  };
}

describe('WebServer', () => {
  let WebServer: typeof WebServerClass;
  let webServer: WebServerClass;
  let ipFilterService: IpFilterServiceMock;
  let oIBusService: OIBusServiceMock;
  let encryptionMock: ReturnType<typeof buildEncryptionMock>;
  let userService: UserServiceMock;
  const loggerMock = new PinoLogger();

  before(() => {
    if (!fs.existsSync(frontendIndexPath)) {
      fs.mkdirSync(frontendIndexDir, { recursive: true });
      fs.writeFileSync(frontendIndexPath, '<!doctype html><html><body>test placeholder</body></html>');
      createdFrontendIndex = true;
    }

    fixTsoaModuleResolution(nodeRequire);
    ValidateError = (nodeRequire('tsoa') as { ValidateError: typeof import('tsoa').ValidateError }).ValidateError;

    // RegisterRoutes injects test error-throwing routes so the inline error handler can be tested via HTTP.
    mockModule(nodeRequire, './routes', {
      RegisterRoutes: (app: Express) => {
        app.post(['/api/test-body', '/api/status', '/test-body'], (req, res) =>
          res.json({ parsed: req.body !== undefined, body: req.body })
        );
        app.get('/test-notfound', (_req, _res, next) => next(new NotFoundError('test')));
        app.get('/test-oibus-validation', (_req, _res, next) => next(new OIBusValidationError('val')));
        app.get('/test-oibus-testing', (_req, _res, next) => next(new OIBusTestingError('test')));
        app.get('/test-joi-validation', (_req, _res, next) => next(Joi.object({ nodeId: Joi.string() }).validate({ nodeId: 3 }).error));
        app.get('/test-validate-error', (_req, _res, next) => next(new ValidateError({ f: { message: 'b', value: 'x' } }, 'v')));
        app.get('/test-generic-error', (_req, _res, next) => next(new Error('generic')));
        app.get('/test-null-err', (_req, _res, next) => next(null));
      }
    });
    WebServer = reloadModule<{ default: typeof WebServerClass }>(nodeRequire, './web-server').default;
  });

  after(() => {
    if (createdFrontendIndex) {
      fs.rmSync(frontendIndexDir, { recursive: true, force: true });
    }
  });

  // Builds an independent WebServer bound to its own port, for tests that need a real listen
  // cycle but must not share TEST_PORT with the shared `webServer`/other such tests - reusing the
  // same port across many sequential real listen/close cycles in one process is a known source of
  // bind races once close() is slowed down (e.g. under coverage instrumentation).
  function buildWebServer(port: number): WebServerClass {
    return new WebServer(
      port,
      encryptionMock as unknown as EncryptionService,
      new AuditServiceMock() as unknown as AuditService,
      new ScanModeServiceMock() as unknown as ScanModeService,
      ipFilterService as unknown as IPFilterService,
      new CertificateServiceMock() as unknown as CertificateService,
      new LogServiceMock() as unknown as LogService,
      userService as unknown as UserService,
      new OIAnalyticsRegistrationServiceMock() as unknown as OIAnalyticsRegistrationService,
      new OIAnalyticsCommandServiceMock() as unknown as OIAnalyticsCommandService,
      oIBusService as unknown as OIBusService,
      new SouthServiceMock() as unknown as SouthService,
      new NorthServiceMock() as unknown as NorthService,
      new TransformerServiceMock() as unknown as TransformerService,
      new HistoryQueryServiceMock() as unknown as HistoryQueryService,
      new ConfigTransferServiceMock() as unknown as ConfigTransferService,
      new ConfigImportServiceMock() as unknown as ConfigImportService,
      false,
      loggerMock
    );
  }

  beforeEach(() => {
    ipFilterService = new IpFilterServiceMock();
    oIBusService = new OIBusServiceMock();
    encryptionMock = buildEncryptionMock();

    webServer = buildWebServer(TEST_PORT);
  });

  afterEach(async () => {
    await webServer.stop();
    mock.restoreAll();
  });

  it('should expose port, logger and whiteList getters', () => {
    assert.equal(webServer.port, TEST_PORT);
    assert.ok(webServer.logger);
    assert.deepEqual(webServer.whiteList, []);
  });

  it('should populate whiteList from ipFilterService.list() on construction', () => {
    ipFilterService.list.mock.mockImplementation(() => [{ address: '192.168.1.1' }] as never);
    const ws = new WebServer(
      TEST_PORT + 1,
      encryptionMock as unknown as EncryptionService,
      new AuditServiceMock() as unknown as AuditService,
      new ScanModeServiceMock() as unknown as ScanModeService,
      ipFilterService as unknown as IPFilterService,
      new CertificateServiceMock() as unknown as CertificateService,
      new LogServiceMock() as unknown as LogService,
      new UserServiceMock() as unknown as UserService,
      new OIAnalyticsRegistrationServiceMock() as unknown as OIAnalyticsRegistrationService,
      new OIAnalyticsCommandServiceMock() as unknown as OIAnalyticsCommandService,
      oIBusService as unknown as OIBusService,
      new SouthServiceMock() as unknown as SouthService,
      new NorthServiceMock() as unknown as NorthService,
      new TransformerServiceMock() as unknown as TransformerService,
      new HistoryQueryServiceMock() as unknown as HistoryQueryService,
      new ConfigTransferServiceMock() as unknown as ConfigTransferService,
      new ConfigImportServiceMock() as unknown as ConfigImportService,
      false,
      loggerMock
    );
    assert.deepEqual(ws.whiteList, ['192.168.1.1']);
  });

  it('stop() should return early if server was never started', async () => {
    await assert.doesNotReject(() => webServer.stop());
  });

  it('start() should be a no-op if app is null (before init)', () => {
    assert.doesNotThrow(() => (webServer as unknown as { start: () => void }).start());
  });

  it('should return 401 for unauthenticated API calls', async () => {
    await webServer.init();
    const res = await fetch(`http://localhost:${TEST_PORT}/api/engine`, { headers: { connection: 'close' } });
    assert.equal(res.status, 401);
  });

  it('should return 401 for unauthenticated API calls whatever the case of the path', async () => {
    await webServer.init();
    for (const path of ['/API/engine', '/Api/engine', '/api/ENGINE', '/API/content/file', '/API/users/authentication']) {
      const res = await fetch(`http://localhost:${TEST_PORT}${path}`, { headers: { connection: 'close' } });
      assert.equal(res.status, 401, path);
    }
  });

  it('should not require authentication for the status paths, whatever their case', async () => {
    await webServer.init();
    for (const path of ['/api/status', '/API/status', '/API/Engine/Status']) {
      const res = await fetch(`http://localhost:${TEST_PORT}${path}`, { headers: { connection: 'close' } });
      // Their controllers are not registered in this test
      assert.equal(res.status, 404, path);
    }
  });

  it('should stop and restart when portChangeEvent fires', async () => {
    await webServer.init();
    // Port change event triggers stop + restart on a new port.
    oIBusService.portChangeEvent.emit('updated', TEST_PORT + 10);
    // Give async restart a moment to settle.
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(webServer.port, TEST_PORT + 10);
  });

  it('should update logger when loggerEvent fires', async () => {
    await webServer.init();
    const newLogger = new PinoLogger();
    oIBusService.loggerEvent.emit('updated', newLogger);
    assert.strictEqual(webServer.logger, newLogger);
  });

  it('should update whiteList when whiteListEvent fires', async () => {
    await webServer.init();
    ipFilterService.whiteListEvent.emit('update-white-list', ['10.0.0.1']);
    assert.deepEqual(webServer.whiteList, ['10.0.0.1']);
  });

  it('should apply the changes of the IP filters to the next requests', async () => {
    await webServer.init();
    // The requests of the test come from localhost, which is always allowed: take the address from a header instead
    (webServer as unknown as { app: Express }).app.set('trust proxy', 'loopback');
    const deniedBy = async () => {
      const headers = { 'x-forwarded-for': '10.0.0.5', connection: 'close' };
      const res = await fetch(`http://localhost:${TEST_PORT}/api/engine`, { headers });
      return (await res.text()).startsWith('Access denied') ? 'ip filter' : 'authentication';
    };
    assert.equal(await deniedBy(), 'ip filter');

    ipFilterService.whiteListEvent.emit('update-white-list', ['10.0.0.5']);
    assert.equal(await deniedBy(), 'authentication');

    const newLogger = new PinoLogger();
    oIBusService.loggerEvent.emit('updated', newLogger);
    ipFilterService.whiteListEvent.emit('update-white-list', []);
    assert.equal(await deniedBy(), 'ip filter');
    assert.equal(newLogger.error.mock.calls.length, 1);
  });

  it('should enable CORS in development mode', async () => {
    const origEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      await webServer.init();
      // Use a static-looking path (handled by the fast, filesystem-free handle404 middleware)
      // rather than an arbitrary path that falls through to the Angular catch-all's res.sendFile()
      // - that call targets a frontend build that doesn't exist in the test environment, and its
      // error-callback timing is not reliable under heavy coverage instrumentation.
      const res = await fetch(`http://localhost:${TEST_PORT}/assets/does-not-exist.png`, {
        headers: { Origin: 'http://localhost:4200' }
      });
      assert.ok(res.headers.has('access-control-allow-origin') || res.status === 200);
    } finally {
      process.env.NODE_ENV = origEnv;
    }
  });

  describe('request bodies', () => {
    const url = `http://localhost:${TEST_PORT}`;
    let authorization: string;

    // Without connection: close, fetch would reuse the connections of the server stopped by the previous test
    const post = (path: string, body: string, headers: Record<string, string> = {}) =>
      fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close', ...headers }, body });

    beforeEach(async () => {
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => 'hash');
      userService.findByLogin.mock.mockImplementation(() => ({ id: 'userId', login: 'admin' }));
      mock.method(argon2, 'verify', async (_hash: string, password: string) => password === 'secret');
      authorization = `Basic ${Buffer.from('admin:secret').toString('base64')}`;
      await webServer.init();
    });

    it('should parse the JSON, text and urlencoded bodies of the authenticated requests', async () => {
      const json = await post('/api/test-body', '{"a":1}', { authorization });
      assert.deepEqual(await json.json(), { parsed: true, body: { a: 1 } });

      const text = await post('/api/test-body', 'some text', { authorization, 'content-type': 'text/plain' });
      assert.deepEqual(await text.json(), { parsed: true, body: 'some text' });

      const urlencoded = await post('/api/test-body', 'a[b]=1', { authorization, 'content-type': 'application/x-www-form-urlencoded' });
      assert.deepEqual(await urlencoded.json(), { parsed: true, body: { a: { b: '1' } } });
    });

    it('should accept a large body once authenticated', async () => {
      const content = 'x'.repeat(15 * 1024 * 1024);
      const res = await post('/api/test-body', JSON.stringify({ content }), { authorization });
      assert.equal(res.status, 200);
      assert.equal(((await res.json()) as { body: { content: string } }).body.content.length, content.length);
    });

    it('should not parse the body of a request which is not authenticated', async () => {
      // A malformed body would be answered as such if it was parsed
      assert.equal((await post('/api/test-body', '{bad')).status, 401);
      const wrongCredentials = `Basic ${Buffer.from('admin:wrong').toString('base64')}`;
      assert.equal((await post('/api/test-body', '{bad', { authorization: wrongCredentials })).status, 401);
    });

    it('should answer a body which cannot be read with a 4xx, without internal details', async () => {
      const malformed = await post('/api/test-body', '{bad', { authorization });
      assert.equal(malformed.status, 422);
      assert.deepEqual(await malformed.json(), { error: 'Unprocessable Entity', message: 'Invalid JSON payload' });

      const tooLarge = await post('/api/test-body', JSON.stringify('x'.repeat(21 * 1024 * 1024)), { authorization });
      assert.equal(tooLarge.status, 413);
      assert.deepEqual(await tooLarge.json(), { error: 'Payload Too Large', message: 'The request body is too large' });

      const unknownCharset = await post('/api/test-body', '{}', { authorization, 'content-type': 'application/json; charset=unknown' });
      assert.equal(unknownCharset.status, 415);

      const corruptGzip = await post('/api/test-body', 'not gzip', { authorization, 'content-encoding': 'gzip' });
      assert.equal(corruptGzip.status, 400);
      assert.deepEqual(await corruptGzip.json(), { error: 'Bad Request', message: 'Invalid request body' });
    });

    it('should not log the content of a body which cannot be read', async () => {
      loggerMock.warn.mock.resetCalls();
      const res = await post('/api/test-body', '{"newPassword":S3cretPwd!}', { authorization });
      assert.equal(res.status, 422);
      assert.deepEqual(
        loggerMock.warn.mock.calls.map(call => call.arguments[0]),
        ['Request body of POST /api/test-body rejected with status 422: Invalid JSON payload']
      );
    });

    it('should not parse the body sent to a route without authentication', async () => {
      for (const path of ['/api/status', '/test-body']) {
        const res = await post(path, '{bad');
        assert.equal(res.status, 200, path);
        assert.deepEqual(await res.json(), { parsed: false }, path);
      }
    });
  });

  describe('error handling middleware', () => {
    it('handleBodyParserErrors: SyntaxError with body → 422, other → next', async () => {
      await webServer.init();
      type ErrFn = (
        err: unknown,
        req: unknown,
        res: { status: (c: number) => { json: (b: unknown) => void }; end: () => void },
        next: (e?: unknown) => void
      ) => void;
      const handleBodyParserErrors = (webServer as unknown as Record<string, ErrFn>).handleBodyParserErrors;

      const syntaxErr = new SyntaxError('bad json') as SyntaxError & { body: string };
      syntaxErr.body = '{}';
      const mockRes = { status: mock.fn(() => mockRes), json: mock.fn() };

      // SyntaxError with body → 422
      handleBodyParserErrors.call(webServer, syntaxErr, {}, mockRes as never, mock.fn());
      assert.equal(mockRes.status.mock.calls[0]?.arguments[0], 422);

      // Non-syntax error → next(err)
      const genericErr = new Error('other');
      const nextFn = mock.fn();
      handleBodyParserErrors.call(webServer, genericErr, {}, mockRes as never, nextFn);
      assert.equal(nextFn.mock.calls.length, 1);
      assert.strictEqual(nextFn.mock.calls[0]?.arguments[0], genericErr);
    });

    it('setupErrorHandling: handles various error types correctly', async () => {
      await webServer.init();
      type SetupFn = () => (
        err: Error,
        req: unknown,
        res: { headersSent?: boolean; status: (c: number) => { json: (b: unknown) => void } },
        next: unknown
      ) => void;
      const errMiddleware = (webServer as unknown as Record<string, SetupFn>).setupErrorHandling.call(webServer);
      const mockRes = { status: mock.fn(() => mockRes), json: mock.fn() };

      // err.name === 'ValidationError' → 400
      const valErr = new Error('validation');
      valErr.name = 'ValidationError';
      errMiddleware(valErr, {}, mockRes as never, mock.fn());
      assert.equal(mockRes.status.mock.calls[0]?.arguments[0], 400);

      // Generic error → 500
      mockRes.status.mock.resetCalls();
      errMiddleware(new Error('internal'), {}, mockRes as never, mock.fn());
      assert.equal(mockRes.status.mock.calls[0]?.arguments[0], 500);

      // Development mode: includes error message in response
      const origEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'development';
      mockRes.status.mock.resetCalls();
      errMiddleware(new Error('dev-msg'), {}, mockRes as never, mock.fn());
      assert.equal(mockRes.status.mock.calls[0]?.arguments[0], 500);
      process.env.NODE_ENV = origEnv;

      // Response already started → left to Express
      mockRes.status.mock.resetCalls();
      const next = mock.fn();
      const lateErr = new Error('late');
      errMiddleware(lateErr, {}, { ...mockRes, headersSent: true } as never, next);
      assert.equal(mockRes.status.mock.calls.length, 0);
      assert.deepEqual(next.mock.calls[0].arguments, [lateErr]);

      // Non-Error truthy → 500
      mockRes.status.mock.resetCalls();
      errMiddleware('string-error' as never, {}, mockRes as never, mock.fn());
      assert.equal(mockRes.status.mock.calls[0]?.arguments[0], 500);
    });

    it('inline error handler via HTTP: routes throw OIBus error types → correct status codes', async () => {
      await webServer.init();
      const base = `http://localhost:${TEST_PORT}`;

      const r1 = await fetch(`${base}/test-notfound`);
      assert.equal(r1.status, 404);

      const r2 = await fetch(`${base}/test-oibus-validation`);
      assert.equal(r2.status, 400);

      const r3 = await fetch(`${base}/test-oibus-testing`);
      assert.equal(r3.status, 400);

      const r3b = await fetch(`${base}/test-joi-validation`);
      assert.equal(r3b.status, 400);
      assert.deepEqual(await r3b.json(), { message: '"nodeId" must be a string' });

      const r4 = await fetch(`${base}/test-validate-error`);
      assert.equal(r4.status, 400);

      const r5 = await fetch(`${base}/test-generic-error`);
      assert.equal(r5.status, 500);

      // null error → next() is called → web page, or the 404 of our own handler when the frontend is not built
      const r6 = await fetch(`${base}/test-null-err`);
      assert.ok([200, 404].includes(r6.status));
      assert.ok(!(await r6.text()).includes('node_modules'));
    });
  });

  it('handle404: unmatched static-file-looking path falls through to 404 JSON handler', async () => {
    // Own port + own server instance so this doesn't add another real listen/close cycle on the
    // shared TEST_PORT (see buildWebServer's comment).
    const localPort = TEST_PORT + 20;
    const localServer = buildWebServer(localPort);
    try {
      await localServer.init();
      const res = await fetch(`http://localhost:${localPort}/assets/does-not-exist.png`);
      assert.equal(res.status, 404);
      const body = (await res.json()) as { error: string; message: string };
      assert.equal(body.error, 'Not Found');
      assert.match(body.message, /Cannot GET \/assets\/does-not-exist\.png/);
    } finally {
      await localServer.stop();
    }
  });

  it('setupRoutes: multer diskStorage destination/filename callbacks', async () => {
    const localPort = TEST_PORT + 21;
    const localServer = buildWebServer(localPort);
    const multerLib = nodeRequire('multer') as { diskStorage: (opts: unknown) => unknown };
    let capturedOptions:
      | {
          destination: (req: unknown, file: unknown, cb: (err: unknown, dest: string) => void) => void;
          filename: (req: unknown, file: { originalname: string }, cb: (err: unknown, name: string) => void) => void;
        }
      | undefined;
    mock.method(multerLib, 'diskStorage', (opts: typeof capturedOptions) => {
      capturedOptions = opts;
      return { _handleFile: mock.fn(), _removeFile: mock.fn() };
    });

    try {
      await localServer.init();

      const destCb = mock.fn();
      capturedOptions!.destination({}, {}, destCb);
      assert.deepStrictEqual(destCb.mock.calls[0]?.arguments, [null, os.tmpdir()]);

      const fileCb = mock.fn();
      capturedOptions!.filename({}, { originalname: 'test.txt' }, fileCb);
      assert.deepStrictEqual(fileCb.mock.calls[0]?.arguments, [null, 'test.txt']);
    } finally {
      await localServer.stop();
    }
  });

  it('start(): logs an error when the underlying listen callback reports one', () => {
    const fakeServer = { closeAllConnections: mock.fn(), close: mock.fn((cb: () => void) => cb()) };
    let listenCallback: ((error?: Error) => void) | undefined;
    (webServer as unknown as { app: { listen: (port: number, cb: (error?: Error) => void) => unknown } }).app = {
      listen: (_port: number, cb: (error?: Error) => void) => {
        listenCallback = cb;
        return fakeServer;
      }
    };

    webServer.start();
    listenCallback!(new Error('listen failed'));

    assert.deepStrictEqual(loggerMock.error.mock.calls.at(-1)?.arguments, [
      `Could not start server on port ${webServer.port}: listen failed`
    ]);
  });

  it('stop(): logs an error if closing the server throws', async () => {
    // Deliberately skip webServer.init() - it would create a real listening socket, and
    // immediately replacing `this.webServer` below would orphan that socket forever (nothing
    // would ever be able to close it). Only `this.webServer` needs to be truthy for stop() to
    // proceed into its try/catch.
    const closeError = new Error('close failed');
    (webServer as unknown as { webServer: { closeAllConnections: () => void; close: () => void } }).webServer = {
      closeAllConnections: () => {
        throw closeError;
      },
      close: mock.fn()
    };

    await webServer.stop();

    assert.ok(loggerMock.error.mock.calls.some(call => call.arguments[0] === closeError));
  });
});
