import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import { ValidateError } from '@tsoa/runtime';
import type express from 'express';
import Joi from 'joi';
import multer from 'multer';

import type { ApiTokenScope } from '../../shared/model/domain/api-token.model';
import type { WebServerHttpsSettings } from '../../shared/model/domain/engine.model';

import type { ApiToken } from '../model/api-token.model';
import { NotFoundError, OIBusExploreError, OIBusTestingError, OIBusValidationError } from '../model/types';
import type { UserSession } from '../model/user-session.model';
import type ApiTokenService from '../service/api-token.service';
import type AuditService from '../service/audit.service';
import type CertificateService from '../service/certificate.service';
import type ConfigImportService from '../service/config-transfer/config-import.service';
import { ConfigImportError } from '../service/config-transfer/config-import.service';
import type ConfigTransferService from '../service/config-transfer/config-transfer.service';
import type ConfigurationWorkflowService from '../service/configuration-workflow.service';
import type ConfigurationWorkflowRunService from '../service/configuration-workflow-run.service';
import type HistoryQueryService from '../service/history-query.service';
import type LogService from '../service/log.service';
import type MetricsHistoryReadService from '../service/metrics-history-read.service';
import type NorthService from '../service/north.service';
import type OIAnalyticsCommandService from '../service/oia/oianalytics-command.service';
import type OIAnalyticsRegistrationService from '../service/oia/oianalytics-registration.service';
import type OIBusService from '../service/oibus.service';
import { currentApiTokenName } from '../service/request-context';
import type ScanModeService from '../service/scan-mode.service';
import type SouthService from '../service/south.service';
import type TransformerService from '../service/transformer.service';
import type UserService from '../service/user.service';
import type UserSessionService from '../service/user-session.service';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import { createTestCertificate } from '../tests/utils/certificate-utils';
import testData from '../tests/utils/test-data';
import type { Mocked } from '../tests/utils/test-utils';
import { createMock, mockModule, reloadModule } from '../tests/utils/test-utils';
import { expressAuthentication, NotAuthenticatedError, SECURITY_SCHEME } from './authentication';
import type { CustomExpressRequest } from './express';
import { MEBIBYTE } from './upload';
import type WebServerClass from './web-server';

const nodeRequire = require;

const TEST_PORT = 19998;

// The Angular catch-all in web-server.ts's init() serves this file for any non-API/non-static
// path. It doesn't exist in a test environment (the frontend isn't built), so res.sendFile()
// always takes its ENOENT error path - whose exact timing/outcome (200 vs 404 vs 500, or worse,
// an indefinitely-pending response under heavy coverage instrumentation) is not reliable. Creating
// a real placeholder file here makes every test that (deliberately or incidentally) falls through
// to this path deterministic and fast instead.
const frontendIndexDir = path.join(__dirname, '../../../frontend/browser');
const frontendIndexPath = path.join(frontendIndexDir, 'index.html');
let createdFrontendIndex = false;
// A script of the frontend build, named with the hash of its content. Only ever created/deleted by its exact filename, in
// case the frontend has been built for real.
const frontendChunkPath = path.join(frontendIndexDir, 'chunk-TEST1234.js');
const frontendChunk = "export const chunk = 'test';";

// The embedded documentation site is served statically from this same relative location
// (mirroring the frontend's dist layout). Unlike frontend/browser, this relative path resolves
// to the repo's real top-level `documentation/` directory when tests run from source (not dist),
// so the placeholder MUST be a uniquely-named file we only ever create/delete by exact filename -
// never mkdir/rmSync the directory itself, since that directory already exists for real.
const documentationDir = path.join(__dirname, '../../../documentation');
const documentationMarkerPath = path.join(documentationDir, '__oibus_test_placeholder__.html');
const documentationMarker = '<!doctype html><html><body>documentation placeholder</body></html>';
let createdDocumentationMarker = false;
const realSetTimeout = setTimeout;

const SESSION: UserSession = {
  id: 'session1',
  userId: testData.users.list[0].id,
  passwordFingerprint: 'fingerprint',
  userAgent: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  expiresAt: '2026-12-08T00:00:00.000Z',
  lastUsedAt: null,
  lastUsedAddress: null
};

const API_TOKEN: ApiToken = {
  id: 'token1',
  name: 'script',
  userId: testData.users.list[0].id,
  prefix: 'oibus_secret',
  scopes: ['read:config'],
  expiresAt: null,
  lastUsedAt: null,
  lastUsedAddress: null,
  createdBy: testData.users.list[0].id,
  updatedBy: testData.users.list[0].id,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z'
};

const HTTPS_SETTINGS: WebServerHttpsSettings = { enabled: true, certificateId: 'certificateId' };

async function buildSelfSignedCredentials(): Promise<{ cert: string; key: string }> {
  const { certificate, privateKey } = await createTestCertificate('localhost');
  return { cert: certificate, key: privateKey };
}

// Status of a GET over HTTPS, accepting the self-signed certificate of the test
function httpsGetStatus(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    https
      .get(url, { rejectUnauthorized: false }, res => {
        res.resume();
        resolve(res.statusCode!);
      })
      .on('error', reject);
  });
}

// The protocol and the cipher suite a TLS handshake with these options negotiates, or the code of its error
function tlsHandshake(port: number, options: tls.ConnectionOptions): Promise<string> {
  return new Promise(resolve => {
    const socket = tls.connect({ host: 'localhost', port, rejectUnauthorized: false, ...options }, () => {
      const negotiated = `${socket.getProtocol()} ${socket.getCipher().standardName}`;
      socket.destroy();
      resolve(negotiated);
    });
    socket.on('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
  });
}

// The Strict-Transport-Security header of a GET, accepting the self-signed certificate of the test
function getStrictTransportSecurity(url: string): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    (url.startsWith('https:') ? https : http)
      .get(url, { rejectUnauthorized: false }, res => {
        res.resume();
        resolve(res.headers['strict-transport-security']);
      })
      .on('error', reject);
  });
}

// A response whose status() can be chained (res.status(…).json(…))
function buildResponse(): Mocked<express.Response> {
  const res = createMock<express.Response>({ headersSent: false });
  res.status.mock.mockImplementation(() => res);
  return res;
}

describe('WebServer', () => {
  let WebServer: typeof WebServerClass;
  let webServer: WebServerClass;
  let oIBusService: Mocked<OIBusService>;
  let userService: Mocked<UserService>;
  let apiTokenService: Mocked<ApiTokenService>;
  let userSessionService: Mocked<UserSessionService>;
  let loggerMock: PinoLogger;
  let uploadFolder: string;

  before(() => {
    uploadFolder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oibus-web-server-spec-')), 'uploads');

    // WebServer.stop() leaves a 5 s safety timer pending even once the server is closed: unref the timers so that this
    // test process does not stay alive 5 more seconds after the last test.
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => realSetTimeout(...args).unref()) as typeof setTimeout;

    if (!fs.existsSync(frontendIndexPath)) {
      fs.mkdirSync(frontendIndexDir, { recursive: true });
      fs.writeFileSync(frontendIndexPath, '<!doctype html><html><body>test placeholder</body></html>');
      createdFrontendIndex = true;
    }
    fs.writeFileSync(frontendChunkPath, frontendChunk);

    if (!fs.existsSync(documentationMarkerPath)) {
      // Never recursive/removed: this directory is the repo's real documentation/ folder when
      // running from source, so only ever touch our own uniquely-named marker file below.
      fs.mkdirSync(documentationDir, { recursive: true });
      fs.writeFileSync(documentationMarkerPath, documentationMarker);
      createdDocumentationMarker = true;
    }

    // RegisterRoutes injects test error-throwing routes so the inline error handler can be tested via HTTP.
    mockModule(nodeRequire, './routes', {
      RegisterRoutes: (app: express.Express, opts: { multer: multer.Multer }) => {
        // Checks the scopes of the endpoint first, as the routes tsoa generates do
        const requireScopes =
          (...scopes: Array<ApiTokenScope>): express.RequestHandler =>
          (req, _res, next) =>
            expressAuthentication(req, SECURITY_SCHEME, scopes).then(() => next(), next);
        // Stores its upload with the multer middleware given by the web server, and tells where
        app.post('/test-upload', opts.multer.single('file'), (req, res) => {
          res.json({ path: req.file!.path, originalname: req.file!.originalname });
        });
        // The content endpoints, which tell what they received
        app.post('/api/content/file', opts.multer.single('file'), (req, res) => {
          res.json({ size: req.file!.size });
        });
        app.post('/api/content/content', (req, res) => {
          res.json({ length: (req.body as { content?: string } | undefined)?.content?.length ?? null });
        });
        app.get('/api/test-secret', requireScopes('read:config'), (_req, res) => {
          res.json({ secret: true });
        });
        // Tells the API token the changes of the request are audited with, once its upload is stored
        app.post('/api/test-token-context', requireScopes('write:data-flow'), opts.multer.single('file'), (req, res) => {
          res.json({ apiTokenName: currentApiTokenName((req as CustomExpressRequest).user.id) });
        });
        // Tells the body it received, and the API token the changes of the request are audited with
        app.post(['/api/test-body', '/internal/api/test-body', '/api/status', '/test-body'], (req, res) => {
          const user = (req as Partial<CustomExpressRequest>).user;
          res.json({ parsed: req.body !== undefined, body: req.body, apiTokenName: user ? currentApiTokenName(user.id) : null });
        });
        app.get('/test-multer-file-size', (_req, _res, next) => next(new multer.MulterError('LIMIT_FILE_SIZE', 'file')));
        app.get('/test-multer-unexpected-file', (_req, _res, next) => next(new multer.MulterError('LIMIT_UNEXPECTED_FILE', 'other')));
        app.get('/test-notfound', (_req, _res, next) => next(new NotFoundError('test')));
        app.get('/test-oibus-validation', (_req, _res, next) => next(new OIBusValidationError('val')));
        app.get('/test-oibus-testing', (_req, _res, next) => next(new OIBusTestingError('test')));
        app.get('/test-oibus-explore', (_req, _res, next) => next(new OIBusExploreError('denied', 'permission')));
        app.get('/test-joi-validation', (_req, _res, next) => next(Joi.object({ nodeId: Joi.string() }).validate({ nodeId: 3 }).error));
        app.get('/test-validate-error', (_req, _res, next) => next(new ValidateError({ f: { message: 'b', value: 'x' } }, 'v')));
        app.get('/test-generic-error', (_req, _res, next) => next(new Error('generic')));
        app.get('/test-not-authenticated', (_req, _res, next) => next(new NotAuthenticatedError()));
        app.get('/test-config-import-error', (_req, _res, next) =>
          next(new ConfigImportError('import failed', [{ scope: 'south', entityId: 'id1', message: 'bad' }]))
        );
        app.get('/test-non-error-throw', (_req, _res, next) => next('a plain string, not an Error instance'));
        app.get('/test-null-err', (_req, _res, next) => next(null));
      }
    });
    WebServer = reloadModule<{ default: typeof WebServerClass }>(nodeRequire, './web-server').default;
  });

  after(() => {
    globalThis.setTimeout = realSetTimeout;
    fs.rmSync(path.dirname(uploadFolder), { recursive: true, force: true });
    fs.rmSync(frontendChunkPath, { force: true });
    if (createdFrontendIndex) {
      fs.rmSync(frontendIndexDir, { recursive: true, force: true });
    }
    if (createdDocumentationMarker) {
      // Only remove the single marker file we created - never rmSync the directory, which is
      // the repo's real documentation/ folder when tests run from source.
      fs.rmSync(documentationMarkerPath, { force: true });
    }
  });

  // Builds an independent WebServer bound to its own port, for tests that need a real listen
  // cycle but must not share TEST_PORT with the shared `webServer`/other such tests - reusing the
  // same port across many sequential real listen/close cycles in one process is a known source of
  // bind races once close() is slowed down (e.g. under coverage instrumentation).
  function buildWebServer(
    port: number,
    httpsSettings = testData.engine.settings.webServer.https,
    strictTransportSecurity = false
  ): WebServerClass {
    return new WebServer(
      { ...testData.engine.settings.webServer, port, https: httpsSettings, strictTransportSecurity },
      createMock<AuditService>(),
      createMock<ScanModeService>(),
      createMock<CertificateService>(),
      createMock<LogService>(),
      createMock<MetricsHistoryReadService>(),
      userService,
      apiTokenService,
      userSessionService,
      createMock<OIAnalyticsRegistrationService>(),
      createMock<OIAnalyticsCommandService>(),
      oIBusService,
      createMock<SouthService>(),
      createMock<NorthService>(),
      createMock<TransformerService>(),
      createMock<HistoryQueryService>(),
      createMock<ConfigurationWorkflowService>(),
      createMock<ConfigurationWorkflowRunService>(),
      createMock<ConfigTransferService>(),
      createMock<ConfigImportService>(),
      false,
      uploadFolder,
      loggerMock
    );
  }

  beforeEach(() => {
    oIBusService = createMock<OIBusService>({ loggerEvent: new EventEmitter(), webServerChangeEvent: new EventEmitter() });
    // Authenticates any user with a password, on the sign-in of the web UI
    userService = createMock<UserService>();
    userService.verifyPassword.mock.mockImplementation(async () => true);
    userService.getHashedPasswordByLogin.mock.mockImplementation(() => 'hashed-password');
    userService.findByLogin.mock.mockImplementation(() => testData.users.list[0]);
    apiTokenService = createMock<ApiTokenService>();
    userSessionService = createMock<UserSessionService>();
    loggerMock = new PinoLogger();

    webServer = buildWebServer(TEST_PORT);
  });

  afterEach(async () => {
    await webServer.stop();
    mock.restoreAll();
  });

  it('should expose port and logger getters', () => {
    assert.equal(webServer.port, TEST_PORT);
    assert.ok(webServer.logger);
  });

  it('should allow the addresses of its settings, the content endpoints having their own', () => {
    // testData: 192.168.1.0/24 on the web server, 10.0.0.12 on the content endpoints
    assert.strictEqual(webServer['allowLists'].webServer.allows('192.168.1.5'), true);
    assert.strictEqual(webServer['allowLists'].webServer.allows('10.0.0.12'), false);
    assert.strictEqual(webServer['allowLists'].contentEndpoint.allows('10.0.0.12'), true);
    assert.strictEqual(webServer['allowLists'].contentEndpoint.allows('192.168.1.5'), false);
  });

  it('stop() should return early if server was never started', async () => {
    await assert.doesNotReject(() => webServer.stop());
  });

  it('start() should be a no-op if app is null (before init)', () => {
    assert.doesNotThrow(() => webServer.start());
  });

  it('should return 401 for unauthenticated API calls', async () => {
    await webServer.init();
    const res = await fetch(`http://localhost:${TEST_PORT}/api/engine`, { headers: { connection: 'close' } });
    assert.equal(res.status, 401);
  });

  describe('API tokens', () => {
    const user = testData.users.list[0];
    const token = API_TOKEN;
    const headers = { authorization: 'Bearer oibus_secret' };

    beforeEach(async () => {
      apiTokenService.authenticate.mock.mockImplementation(() => ({ token, user }));
      await webServer.init();
    });

    it('should accept a token on the requests of its scopes', async () => {
      const res = await fetch(`http://localhost:${TEST_PORT}/api/test-secret`, { headers });

      assert.equal(res.status, 200);
      assert.deepEqual(apiTokenService.authenticate.mock.calls[0].arguments, ['oibus_secret', '::1']);
    });

    it('should refuse a token on the requests of another scope', async () => {
      const res = await fetch(`http://localhost:${TEST_PORT}/api/test-token-context`, { method: 'POST', headers });

      assert.equal(res.status, 403);
      assert.deepEqual(await res.json(), {
        error: 'The API token does not have the "write:data-flow" scope this request needs',
        status: 403
      });
    });

    it('should audit the changes of the request with the name of the token, once its upload is stored', async () => {
      apiTokenService.authenticate.mock.mockImplementation(() => ({ token: { ...token, scopes: ['write:data-flow'] }, user }));
      const body = new FormData();
      // Large enough to reach the server in several reads, after the request was authenticated
      body.append('file', new Blob([Buffer.alloc(4 * 1024 * 1024)]), 'file.bin');

      const res = await fetch(`http://localhost:${TEST_PORT}/api/test-token-context`, { method: 'POST', headers, body });

      assert.deepEqual(await res.json(), { apiTokenName: 'script' });
    });

    it('should refuse a token on the internal API', async () => {
      const res = await fetch(`http://localhost:${TEST_PORT}/internal/api/users/current-user`, { headers });

      assert.equal(res.status, 403);
    });

    it('should refuse a revoked or expired token from the next request on', async () => {
      apiTokenService.authenticate.mock.mockImplementation(() => null);

      const res = await fetch(`http://localhost:${TEST_PORT}/api/engine/info`, { headers });

      assert.equal(res.status, 401);
      assert.equal(res.headers.get('www-authenticate'), 'Bearer realm="OIBus", error="invalid_token"');
    });
  });

  describe('Basic authentication', () => {
    const authorization = `Basic ${Buffer.from('admin:password').toString('base64')}`;
    // Each test has its own port: a connection kept alive by the previous test, whose server stopped, is not reused
    let localPort: number;
    let localServer: WebServerClass;

    const startServer = async (port: number) => {
      localPort = port;
      localServer = buildWebServer(port);
      await localServer.init();
    };

    afterEach(async () => {
      await localServer.stop();
    });

    it('should refuse Basic credentials on the public and internal API, with a Bearer challenge', async () => {
      await startServer(TEST_PORT + 45);

      for (const route of ['/api/test-secret', '/api/content/content', '/internal/api/users/current-user']) {
        const res = await fetch(`http://localhost:${localPort}${route}`, { method: 'POST', headers: { authorization } });

        assert.equal(res.status, 401, route);
        assert.equal(res.headers.get('www-authenticate'), 'Bearer realm="OIBus"', route);
        assert.deepEqual(await res.json(), {
          error: 'Basic authentication is only accepted to sign in to the web UI: use an API token',
          status: 401
        });
      }
      assert.strictEqual(userService.verifyPassword.mock.calls.length, 0);
    });

    it('should accept Basic credentials to sign in to the web UI', async () => {
      oIBusService.getEngineSettings.mock.mockImplementation(() => testData.engine.settings);
      userSessionService.start.mock.mockImplementation(() => ({ session: SESSION, token: 'session-token' }));
      await startServer(TEST_PORT + 46);

      const res = await fetch(`http://localhost:${localPort}/internal/api/users/authentication`, {
        method: 'POST',
        headers: { authorization }
      });

      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { access_token: 'session-token' });
      assert.deepEqual(userService.verifyPassword.mock.calls[0].arguments, ['admin', 'password']);
    });
  });

  it('should reject the content endpoints when they are disabled', async () => {
    await webServer.init();
    oIBusService.webServerChangeEvent.emit('access-updated', {
      ...testData.engine.settings.webServer,
      contentEndpoint: { ...testData.engine.settings.webServer.contentEndpoint, enabled: false }
    });

    const res = await fetch(`http://localhost:${TEST_PORT}/api/content/content?northId=n1&dataSourceId=ds`, { method: 'POST' });

    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), {
      error: 'Forbidden',
      message: 'The content endpoints are disabled in the web server settings'
    });
  });

  it('should authenticate the calls to the content endpoints when they are enabled', async () => {
    await webServer.init();

    const res = await fetch(`http://localhost:${TEST_PORT}/api/content/content?northId=n1&dataSourceId=ds`, { method: 'POST' });

    assert.equal(res.status, 401);
  });

  describe('size limits of the content endpoints', () => {
    const authorization = 'Bearer oibus_content';
    // Each test has its own port: the connections closed by a rejected upload are not reused by the next tests
    let localPort: number;
    let localServer: WebServerClass;

    beforeEach(() => {
      const user = testData.users.list[0];
      apiTokenService.authenticate.mock.mockImplementation(() => ({
        token: {
          id: 'token1',
          name: 'content',
          userId: user.id,
          prefix: 'oibus_content',
          scopes: ['push:content'],
          expiresAt: null,
          lastUsedAt: null,
          lastUsedAddress: null,
          createdBy: user.id,
          updatedBy: user.id,
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z'
        },
        user
      }));
    });

    afterEach(async () => {
      await localServer.stop();
    });

    const startServer = async (port: number) => {
      localPort = port;
      localServer = buildWebServer(port);
      await localServer.init();
      return mock.method(localServer, 'stop');
    };
    const withLimits = (maxFileSize: number, maxContentSize: number) => ({
      ...testData.engine.settings.webServer,
      port: localPort,
      contentEndpoint: { enabled: true, allowedAddresses: [], maxFileSize, maxContentSize }
    });
    const postFile = async (route: string, size: number) => {
      const form = new FormData();
      form.append('file', new Blob(['x'.repeat(size)]), 'data.csv');
      const response = await fetch(`http://localhost:${localPort}${route}`, { method: 'POST', headers: { authorization }, body: form });
      return { status: response.status, body: await response.json() };
    };
    const postContent = async (route: string, size: number) => {
      const response = await fetch(`http://localhost:${localPort}${route}`, {
        method: 'POST',
        headers: { authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: 'x'.repeat(size) })
      });
      return { status: response.status, body: await response.json() };
    };
    // The answer to a file upload announcing `contentLength` bytes, without sending any of them
    const announceFile = (contentLength: number) =>
      new Promise<{ status: number; body: unknown }>((resolve, reject) => {
        const request = http.request({
          host: 'localhost',
          port: localPort,
          path: '/api/content/file?northId=n1&dataSourceId=ds',
          method: 'POST',
          headers: { authorization, 'Content-Type': 'multipart/form-data; boundary=x', 'Content-Length': contentLength }
        });
        request.on('response', response => {
          let body = '';
          response.on('data', chunk => (body += chunk));
          response.on('end', () => {
            request.destroy();
            resolve({ status: response.statusCode!, body: JSON.parse(body) });
          });
        });
        request.on('error', reject);
        request.flushHeaders();
      });

    it('should reject a file larger than the limit of the settings, changed without restarting', async () => {
      const stop = await startServer(TEST_PORT + 40);
      oIBusService.webServerChangeEvent.emit('access-updated', withLimits(1, 20));
      const tooLarge = (limit: number) => ({ status: 413, body: { message: `The file is larger than the limit of ${limit} bytes` } });

      // Rejected by multer once the limit is reached
      assert.deepEqual(await postFile('/api/content/file', MEBIBYTE + 1), tooLarge(MEBIBYTE));
      // Rejected from its announced length, before it is read
      assert.deepEqual(await announceFile(3 * MEBIBYTE), tooLarge(MEBIBYTE));
      assert.deepEqual(await postFile('/api/content/file', MEBIBYTE), { status: 200, body: { size: MEBIBYTE } });
      // The other uploads keep their own limit
      assert.equal((await postFile('/test-upload', 2 * MEBIBYTE)).status, 200);

      oIBusService.webServerChangeEvent.emit('access-updated', withLimits(3, 20));

      assert.deepEqual(await postFile('/api/content/file', 2 * MEBIBYTE), { status: 200, body: { size: 2 * MEBIBYTE } });
      assert.deepEqual(await announceFile(5 * MEBIBYTE), tooLarge(3 * MEBIBYTE));
      assert.strictEqual(stop.mock.calls.length, 0);
    });

    it('should reject a JSON body larger than the limit of the settings, changed without restarting', async () => {
      const stop = await startServer(TEST_PORT + 41);
      oIBusService.webServerChangeEvent.emit('access-updated', withLimits(1024, 1));

      assert.deepEqual(await postContent('/api/content/content', 1.5 * MEBIBYTE), {
        status: 413,
        body: { message: 'The request body is larger than the limit of 1048576 bytes' }
      });
      // The rest of the API keeps its own limit
      assert.equal((await postContent('/api/test-body', 1.5 * MEBIBYTE)).status, 200);

      oIBusService.webServerChangeEvent.emit('access-updated', withLimits(1024, 2));

      assert.deepEqual(await postContent('/api/content/content', 1.5 * MEBIBYTE), { status: 200, body: { length: 1.5 * MEBIBYTE } });
      assert.strictEqual(stop.mock.calls.length, 0);
    });

    it('should read the JSON body of the content endpoint only once authenticated, and when they are enabled', async () => {
      await startServer(TEST_PORT + 43);
      oIBusService.webServerChangeEvent.emit('access-updated', withLimits(1024, 1));
      const post = (headers: Record<string, string>) =>
        fetch(`http://localhost:${localPort}/api/content/content`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify({ content: 'x'.repeat(1.5 * MEBIBYTE) })
        });

      assert.equal((await post({})).status, 401);
      oIBusService.webServerChangeEvent.emit('access-updated', {
        ...withLimits(1024, 1),
        contentEndpoint: { ...withLimits(1024, 1).contentEndpoint, enabled: false }
      });
      assert.equal((await post({ authorization })).status, 403);
    });

    it('should not read a body of another type than JSON sent to the content endpoint', async () => {
      await startServer(TEST_PORT + 44);
      oIBusService.webServerChangeEvent.emit('access-updated', withLimits(1024, 1));

      const response = await fetch(`http://localhost:${localPort}/api/content/content`, {
        method: 'POST',
        headers: { authorization, 'Content-Type': 'text/plain' },
        body: 'x'.repeat(1.5 * MEBIBYTE)
      });

      assert.deepEqual({ status: response.status, body: await response.json() }, { status: 200, body: { length: null } });
    });

    it('should apply the limits of the settings it starts with', async () => {
      await startServer(TEST_PORT + 42);

      // testData: 512 MiB for a file, 50 MiB for a JSON body
      assert.equal((await postContent('/api/content/content', 30 * MEBIBYTE)).status, 200);
      assert.deepEqual(await announceFile(600 * MEBIBYTE), {
        status: 413,
        body: { message: `The file is larger than the limit of ${512 * MEBIBYTE} bytes` }
      });
    });
  });

  describe('case of the paths', () => {
    const request = (path: string, init: RequestInit = {}) =>
      fetch(`http://localhost:${TEST_PORT}${path}`, { ...init, headers: { connection: 'close', ...init.headers } });

    beforeEach(async () => {
      await webServer.init();
    });

    it('should return 401 for unauthenticated API calls whatever the case of the path', async () => {
      const paths = ['/API/engine', '/Api/engine', '/api/ENGINE', '/API/content/file', '/API/test-secret', '/INTERNAL/API/users'];
      for (const path of paths) {
        const res = await request(path);
        assert.equal(res.status, 401, path);
        assert.doesNotMatch(await res.text(), /secret/, path);
      }
    });

    it('should not require authentication for the status paths, whatever their case', async () => {
      for (const path of ['/api/status', '/API/status', '/API/Engine/Status']) {
        // Their controllers are not registered in this test
        assert.equal((await request(path)).status, 404, path);
      }
    });

    it('should match the routes with the case of their path, once the request is authenticated', async () => {
      userSessionService.authenticate.mock.mockImplementation(() => ({ session: SESSION, user: testData.users.list[0] }));
      const init = { headers: { authorization: 'Bearer session-token' } };

      assert.deepEqual(await (await request('/api/test-secret', init)).json(), { secret: true });
      for (const path of ['/API/test-secret', '/api/Test-Secret']) {
        const res = await request(path, init);
        assert.equal(res.status, 404, path);
        assert.doesNotMatch(await res.text(), /secret":/, path);
      }
    });
  });

  describe('request bodies', () => {
    const authorization = 'Bearer session-token';

    // Without connection: close, fetch would reuse the connections of the server stopped by the previous test
    const post = (path: string, body: string, headers: Record<string, string> = {}) =>
      fetch(`http://localhost:${TEST_PORT}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', connection: 'close', ...headers },
        body
      });

    beforeEach(async () => {
      userSessionService.authenticate.mock.mockImplementation(token =>
        token === 'session-token' ? { session: SESSION, user: testData.users.list[0] } : null
      );
      await webServer.init();
    });

    it('should parse the JSON, text and urlencoded bodies of the authenticated requests, on both APIs', async () => {
      const parsed = (body: unknown) => ({ parsed: true, body, apiTokenName: null });
      for (const path of ['/api/test-body', '/internal/api/test-body']) {
        const json = await post(path, '{"a":1}', { authorization });
        assert.deepEqual(await json.json(), parsed({ a: 1 }), path);

        const text = await post(path, 'some text', { authorization, 'content-type': 'text/plain' });
        assert.deepEqual(await text.json(), parsed('some text'), path);

        const urlencoded = await post(path, 'a[b]=1', { authorization, 'content-type': 'application/x-www-form-urlencoded' });
        assert.deepEqual(await urlencoded.json(), parsed({ a: { b: '1' } }), path);
      }
    });

    it('should accept a large body once authenticated, and audit its request with the name of the API token', async () => {
      apiTokenService.authenticate.mock.mockImplementation(() => ({ token: API_TOKEN, user: testData.users.list[0] }));
      const content = 'x'.repeat(15 * MEBIBYTE);
      const res = await post('/api/test-body', JSON.stringify({ content }), { authorization: 'Bearer oibus_secret' });
      assert.equal(res.status, 200);
      const answer = (await res.json()) as { body: { content: string }; apiTokenName: string };
      assert.equal(answer.body.content.length, content.length);
      assert.equal(answer.apiTokenName, 'script');
    });

    it('should not parse the body of a request which is not authenticated', async () => {
      // A malformed body would be answered as such if it was parsed
      assert.equal((await post('/api/test-body', '{bad')).status, 401);
      assert.equal((await post('/internal/api/test-body', '{bad')).status, 401);
      assert.equal((await post('/api/test-body', '{bad', { authorization: 'Bearer ended-session-token' })).status, 401);
    });

    it('should answer a body which cannot be read with a 4xx, without internal details', async () => {
      const malformed = await post('/api/test-body', '{bad', { authorization });
      assert.equal(malformed.status, 422);
      assert.deepEqual(await malformed.json(), { error: 'Unprocessable Entity', message: 'Invalid JSON payload' });

      const tooLarge = await post('/api/test-body', JSON.stringify('x'.repeat(21 * MEBIBYTE)), { authorization });
      assert.equal(tooLarge.status, 413);
      assert.deepEqual(await tooLarge.json(), { message: 'The request body is larger than the limit of 20971520 bytes' });

      const tooManyParameters = await post('/api/test-body', 'a=1&'.repeat(1_001), {
        authorization,
        'content-type': 'application/x-www-form-urlencoded'
      });
      assert.equal(tooManyParameters.status, 413);
      assert.deepEqual(await tooManyParameters.json(), { error: 'Payload Too Large', message: 'The request body is too large' });

      const unknownCharset = await post('/api/test-body', '{}', { authorization, 'content-type': 'application/json; charset=unknown' });
      assert.equal(unknownCharset.status, 415);

      const corruptGzip = await post('/api/test-body', 'not gzip', { authorization, 'content-encoding': 'gzip' });
      assert.equal(corruptGzip.status, 400);
      assert.deepEqual(await corruptGzip.json(), { error: 'Bad Request', message: 'Invalid request body' });

      const malformedContent = await post('/api/content/content', '{bad', { authorization });
      assert.equal(malformedContent.status, 422);
    });

    it('should not log the content of a body which cannot be read', async () => {
      loggerMock.warn.mock.resetCalls();
      const res = await post('/api/test-body', '{"newPassword":S3cretPwd!}', { authorization });
      assert.equal(res.status, 422);
      assert.deepEqual(
        loggerMock.warn.mock.calls.map(call => call.arguments[0]).filter(message => /body/.test(String(message))),
        ['Request body of POST /api/test-body rejected with status 422: Invalid JSON payload']
      );
      assert.ok(loggerMock.warn.mock.calls.every(call => !String(call.arguments[0]).includes('S3cretPwd')));
    });

    it('should not parse the body sent to a route without authentication', async () => {
      for (const path of ['/api/status', '/test-body']) {
        const res = await post(path, '{bad');
        assert.equal(res.status, 200, path);
        assert.deepEqual(await res.json(), { parsed: false, apiTokenName: null }, path);
      }
    });
  });

  it('should stop and restart when webServerChangeEvent fires', async () => {
    await webServer.init();
    // Web server change event triggers stop + restart on a new port.
    const settings = { ...testData.engine.settings.webServer, port: TEST_PORT + 10 };
    oIBusService.webServerChangeEvent.emit('updated', settings);
    // Give async restart a moment to settle.
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(webServer.port, TEST_PORT + 10);
    assert.strictEqual(webServer.settings, settings);
  });

  it('should serve HTTPS with the certificate of its settings', async () => {
    const localPort = TEST_PORT + 22;
    const credentials = await buildSelfSignedCredentials();
    oIBusService.getWebServerCredentials.mock.mockImplementation(() => credentials);
    const localServer = buildWebServer(localPort, HTTPS_SETTINGS);
    try {
      await localServer.init();
      await new Promise(resolve => setTimeout(resolve, 50));

      assert.equal(await httpsGetStatus(`https://localhost:${localPort}/api/engine`), 401);
      assert.deepStrictEqual(oIBusService.getWebServerCredentials.mock.calls[0].arguments, [HTTPS_SETTINGS]);
      assert.deepStrictEqual(loggerMock.info.mock.calls.at(-1)?.arguments, [`OIBus web server started on ${localPort} (HTTPS)`]);
      assert.deepStrictEqual(oIBusService.recordWebServerServed.mock.calls.at(-1)?.arguments, [
        { protocol: 'https', certificateId: HTTPS_SETTINGS.certificateId, selfSigned: true }
      ]);
      assert.deepStrictEqual(
        loggerMock.warn.mock.calls.map(call => call.arguments),
        [
          [
            'The web server serves HTTPS with a self-signed certificate: browsers warn about it and cannot tell this OIBus from ' +
              'another server. Import a certificate issued by a certification authority your browsers trust, with its private ' +
              'key, and select it in the web server settings'
          ]
        ]
      );
    } finally {
      await localServer.stop();
    }
  });

  it('should serve TLS 1.2 or 1.3 only, with forward secrecy and authenticated encryption', async () => {
    const localPort = TEST_PORT + 47;
    const credentials = await buildSelfSignedCredentials();
    oIBusService.getWebServerCredentials.mock.mockImplementation(() => credentials);
    const localServer = buildWebServer(localPort, HTTPS_SETTINGS);
    try {
      await localServer.init();
      await new Promise(resolve => setTimeout(resolve, 50));

      // whatever the client offers, as Node.js options could lower the defaults of the server
      const legacy = 'DEFAULT:@SECLEVEL=0';
      assert.equal(
        await tlsHandshake(localPort, { minVersion: 'TLSv1', maxVersion: 'TLSv1', ciphers: legacy }),
        'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION'
      );
      assert.equal(
        await tlsHandshake(localPort, { minVersion: 'TLSv1.1', maxVersion: 'TLSv1.1', ciphers: legacy }),
        'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION'
      );
      // TLS 1.2: neither the RSA key exchange nor the CBC suites
      for (const cipher of ['AES128-GCM-SHA256', 'ECDHE-RSA-AES128-SHA', 'ECDHE-RSA-AES256-SHA384']) {
        // the alert names the handshake failure, as the version of OpenSSL spells it
        assert.match(await tlsHandshake(localPort, { maxVersion: 'TLSv1.2', ciphers: cipher }), /HANDSHAKE_FAILURE$/, cipher);
      }
      assert.equal(
        await tlsHandshake(localPort, { maxVersion: 'TLSv1.2', ciphers: 'ECDHE-RSA-AES128-GCM-SHA256' }),
        'TLSv1.2 TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256'
      );
      assert.equal(await tlsHandshake(localPort, {}), 'TLSv1.3 TLS_AES_256_GCM_SHA384');
    } finally {
      await localServer.stop();
    }
  });

  it('should not warn when serving HTTPS with a certificate issued by a certification authority', async () => {
    const localPort = TEST_PORT + 26;
    const authority = await createTestCertificate('Test CA', { ca: true });
    const leaf = await createTestCertificate('localhost', { issuer: authority });
    oIBusService.getWebServerCredentials.mock.mockImplementation(() => ({
      cert: `${leaf.certificate}\n${authority.certificate}`,
      key: leaf.privateKey
    }));
    const localServer = buildWebServer(localPort, HTTPS_SETTINGS);
    try {
      await localServer.init();
      await new Promise(resolve => setTimeout(resolve, 50));

      assert.equal(await httpsGetStatus(`https://localhost:${localPort}/api/engine`), 401);
      assert.strictEqual(loggerMock.warn.mock.calls.length, 0);
      assert.deepStrictEqual(oIBusService.recordWebServerServed.mock.calls.at(-1)?.arguments, [
        { protocol: 'https', certificateId: HTTPS_SETTINGS.certificateId, selfSigned: false }
      ]);
    } finally {
      await localServer.stop();
    }
    // a stopped web server serves nothing
    assert.deepStrictEqual(oIBusService.recordWebServerServed.mock.calls.at(-1)?.arguments, [null]);
  });

  describe('Strict-Transport-Security', () => {
    const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);
    const useAuthorityCertificate = async (notAfter = inDays(800), authorityNotAfter = inDays(800)) => {
      const authority = await createTestCertificate('Test CA', { ca: true, notBefore: inDays(-10), notAfter: authorityNotAfter });
      const leaf = await createTestCertificate('localhost', { issuer: authority, notBefore: inDays(-10), notAfter });
      oIBusService.getWebServerCredentials.mock.mockImplementation(() => ({
        cert: `${leaf.certificate}\n${authority.certificate}`,
        key: leaf.privateKey
      }));
    };

    it('should be sent once enabled, with a certificate issued by a certification authority, without restarting', async () => {
      const localPort = TEST_PORT + 48;
      await useAuthorityCertificate();
      const localServer = buildWebServer(localPort, HTTPS_SETTINGS);
      try {
        await localServer.init();
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(await getStrictTransportSecurity(`https://localhost:${localPort}/api/engine`), undefined);

        oIBusService.webServerChangeEvent.emit('access-updated', { ...localServer.settings, strictTransportSecurity: true });

        assert.equal(await getStrictTransportSecurity(`https://localhost:${localPort}/api/engine`), 'max-age=31536000');
        assert.strictEqual(loggerMock.warn.mock.calls.length, 0);
      } finally {
        await localServer.stop();
      }
    });

    it('should be forgotten by the browsers when the certificate expires, for the users to still reach OIBus', async () => {
      for (const [index, days] of [10, -1].entries()) {
        const localPort = TEST_PORT + 60 + index;
        await useAuthorityCertificate(inDays(days));
        const localServer = buildWebServer(localPort, HTTPS_SETTINGS, true);
        try {
          await localServer.init();
          await new Promise(resolve => setTimeout(resolve, 50));
          const header = await getStrictTransportSecurity(`https://localhost:${localPort}/api/engine`);
          if (days < 0) {
            assert.equal(header, undefined);
          } else {
            const maxAge = Number(/^max-age=(\d+)$/.exec(header!)![1]);
            assert.ok(maxAge <= days * 86_400 && maxAge > days * 86_400 - 60, `max-age: ${maxAge}`);
          }
        } finally {
          await localServer.stop();
        }
      }
    });

    it('should be sent whatever the authorities presented with the certificate, which browsers may not use', async () => {
      const localPort = TEST_PORT + 62;
      await useAuthorityCertificate(inDays(800), inDays(-1));
      const localServer = buildWebServer(localPort, HTTPS_SETTINGS, true);
      try {
        await localServer.init();
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(await getStrictTransportSecurity(`https://localhost:${localPort}/api/engine`), 'max-age=31536000');
      } finally {
        await localServer.stop();
      }
    });

    it('should not be sent with a self-signed certificate, which browsers would then refuse', async () => {
      const localPort = TEST_PORT + 49;
      const credentials = await buildSelfSignedCredentials();
      oIBusService.getWebServerCredentials.mock.mockImplementation(() => credentials);
      const localServer = buildWebServer(localPort, HTTPS_SETTINGS, true);
      try {
        await localServer.init();
        await new Promise(resolve => setTimeout(resolve, 50));

        assert.equal(await getStrictTransportSecurity(`https://localhost:${localPort}/api/engine`), undefined);
        assert.deepStrictEqual(loggerMock.warn.mock.calls.at(-1)?.arguments, [
          'Strict-Transport-Security is not sent while the web server serves a self-signed certificate'
        ]);
      } finally {
        await localServer.stop();
      }
    });

    it('should stop being sent once the web server restarts with a self-signed certificate', async () => {
      const localPort = TEST_PORT + 51;
      await useAuthorityCertificate();
      const localServer = buildWebServer(localPort, HTTPS_SETTINGS, true);
      try {
        await localServer.init();
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal(await getStrictTransportSecurity(`https://localhost:${localPort}/api/engine`), 'max-age=31536000');

        const credentials = await buildSelfSignedCredentials();
        oIBusService.getWebServerCredentials.mock.mockImplementation(() => credentials);
        oIBusService.webServerChangeEvent.emit('updated', {
          ...localServer.settings,
          https: { enabled: true, certificateId: 'self-signed' }
        });
        await new Promise(resolve => setTimeout(resolve, 100));

        assert.equal(await getStrictTransportSecurity(`https://localhost:${localPort}/api/engine`), undefined);
      } finally {
        await localServer.stop();
      }
    });

    it('should warn when enabled without restarting while the web server serves a self-signed certificate', async () => {
      const localPort = TEST_PORT + 52;
      const credentials = await buildSelfSignedCredentials();
      oIBusService.getWebServerCredentials.mock.mockImplementation(() => credentials);
      const localServer = buildWebServer(localPort, HTTPS_SETTINGS);
      try {
        await localServer.init();
        await new Promise(resolve => setTimeout(resolve, 50));
        const warnings = loggerMock.warn.mock.calls.length;

        oIBusService.webServerChangeEvent.emit('access-updated', { ...localServer.settings, strictTransportSecurity: true });

        assert.deepStrictEqual(
          loggerMock.warn.mock.calls.slice(warnings).map(call => call.arguments),
          [['Strict-Transport-Security is not sent while the web server serves a self-signed certificate']]
        );
        assert.equal(await getStrictTransportSecurity(`https://localhost:${localPort}/api/engine`), undefined);
      } finally {
        await localServer.stop();
      }
    });

    it('should not be sent over HTTP', async () => {
      const localPort = TEST_PORT + 50;
      const localServer = buildWebServer(localPort, { enabled: false, certificateId: null }, true);
      try {
        await localServer.init();
        await new Promise(resolve => setTimeout(resolve, 50));

        assert.equal(await getStrictTransportSecurity(`http://localhost:${localPort}/api/engine`), undefined);
      } finally {
        await localServer.stop();
      }
    });
  });

  it('should warn when set up to serve HTTP', async () => {
    const localPort = TEST_PORT + 27;
    const localServer = buildWebServer(localPort, { enabled: false, certificateId: null });
    try {
      await localServer.init();

      assert.equal((await fetch(`http://localhost:${localPort}/api/engine`)).status, 401);
      assert.strictEqual(oIBusService.getWebServerCredentials.mock.calls.length, 0);
      assert.deepStrictEqual(oIBusService.recordWebServerServed.mock.calls.at(-1)?.arguments, [{ protocol: 'http' }]);
      assert.deepStrictEqual(
        loggerMock.warn.mock.calls.map(call => call.arguments),
        [
          [
            'The web server serves HTTP: passwords, tokens and data cross the network in clear. Enable HTTPS in the web server ' +
              'settings, unless a reverse proxy serves OIBus over HTTPS'
          ]
        ]
      );
    } finally {
      await localServer.stop();
    }
  });

  it('should record nothing for a server stopped before it listens', async () => {
    const localPort = TEST_PORT + 47;
    const localServer = buildWebServer(localPort, { enabled: false, certificateId: null });
    await localServer.init();
    await new Promise(resolve => setTimeout(resolve, 50));
    await localServer.stop();
    loggerMock.info.mock.resetCalls();
    loggerMock.warn.mock.resetCalls();

    // stopped in the same turn of the event loop: before the new server listens
    localServer.start();
    await localServer.stop();
    await new Promise(resolve => setTimeout(resolve, 50));

    assert.deepStrictEqual(
      oIBusService.recordWebServerServed.mock.calls.map(call => call.arguments),
      [[{ protocol: 'http' }], [null], [null]]
    );
    assert.strictEqual(loggerMock.info.mock.calls.length, 0);
    assert.strictEqual(loggerMock.warn.mock.calls.length, 0);
  });

  it('should fall back to HTTP when the HTTPS certificate cannot be loaded', async () => {
    const localPort = TEST_PORT + 23;
    oIBusService.getWebServerCredentials.mock.mockImplementation(() => {
      throw new OIBusValidationError('Certificate "certificateId" not found');
    });
    const localServer = buildWebServer(localPort, HTTPS_SETTINGS);
    try {
      await localServer.init();

      const res = await fetch(`http://localhost:${localPort}/api/engine`);
      assert.equal(res.status, 401);
      assert.ok(
        loggerMock.error.mock.calls.some(
          call =>
            call.arguments[0] ===
            'Could not load the HTTPS certificate, the web server falls back to HTTP: Certificate "certificateId" not found'
        )
      );
      assert.deepStrictEqual(
        loggerMock.warn.mock.calls.map(call => call.arguments),
        [
          [
            'The web server serves HTTP: passwords, tokens and data cross the network in clear. Enable HTTPS in the web server ' +
              'settings, unless a reverse proxy serves OIBus over HTTPS'
          ]
        ]
      );
    } finally {
      await localServer.stop();
    }
  });

  it('should update logger when loggerEvent fires', async () => {
    await webServer.init();
    const newLogger = new PinoLogger();
    oIBusService.loggerEvent.emit('updated', newLogger);
    assert.strictEqual(webServer.logger, newLogger);
  });

  it('should apply its allowed addresses when they are updated, without restarting', async () => {
    await webServer.init();
    const stop = mock.method(webServer, 'stop');
    const settings = { ...testData.engine.settings.webServer, allowedAddresses: [{ address: '10.0.0.1', description: 'Workstation' }] };
    oIBusService.webServerChangeEvent.emit('access-updated', settings);
    assert.strictEqual(webServer.settings, settings);
    assert.strictEqual(webServer['allowLists'].webServer.allows('10.0.0.1'), true);
    assert.strictEqual(webServer['allowLists'].webServer.allows('192.168.1.5'), false);
    assert.strictEqual(stop.mock.calls.length, 0);
  });

  it('should apply the changes of its allowed addresses to the next requests', async () => {
    await webServer.init();
    // The requests of the test come from localhost, which is always allowed: take the address from a header instead
    webServer['app']!.set('trust proxy', 'loopback');
    const deniedBy = async (path: string) => {
      const headers = { 'x-forwarded-for': '10.0.0.5', connection: 'close' };
      const res = await fetch(`http://localhost:${TEST_PORT}${path}`, { headers });
      return (await res.text()).startsWith('Access denied') ? 'allowed addresses' : 'authentication';
    };
    const allow = (webServerAddresses: Array<string>, contentAddresses: Array<string>) => {
      const toAllowed = (addresses: Array<string>) => addresses.map(address => ({ address, description: '' }));
      const { webServer: settings } = testData.engine.settings;
      oIBusService.webServerChangeEvent.emit('access-updated', {
        ...settings,
        allowedAddresses: toAllowed(webServerAddresses),
        contentEndpoint: { ...settings.contentEndpoint, allowedAddresses: toAllowed(contentAddresses) }
      });
    };
    assert.equal(await deniedBy('/api/engine'), 'allowed addresses');

    allow(['10.0.0.5'], []);
    assert.equal(await deniedBy('/api/engine'), 'authentication');
    assert.equal(await deniedBy('/API/Content/file'), 'allowed addresses');

    allow([], ['10.0.0.5']);
    assert.equal(await deniedBy('/api/engine'), 'allowed addresses');
    assert.equal(await deniedBy('/API/Content/file'), 'authentication');

    const newLogger = new PinoLogger();
    oIBusService.loggerEvent.emit('updated', newLogger);
    allow([], []);
    assert.equal(await deniedBy('/api/content/file'), 'allowed addresses');
    assert.equal(newLogger.warn.mock.calls.length, 1);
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

  describe('Content Security Policy', () => {
    const directivesOf = (res: Response) =>
      new Map(
        res.headers
          .get('content-security-policy')!
          .split(';')
          .map(directive => {
            const [name, ...values] = directive.split(' ');
            return [name, values.join(' ')];
          })
      );

    it('should only allow the scripts, fonts and workers of OIBus in the web UI', async () => {
      await webServer.init();
      const directives = directivesOf(await fetch(`http://localhost:${TEST_PORT}/some-angular-route`));

      assert.equal(directives.get('script-src'), "'self'");
      assert.equal(directives.get('style-src'), "'self' 'unsafe-inline'");
      assert.equal(directives.get('font-src'), "'self'");
      assert.equal(directives.get('worker-src'), undefined);
      assert.equal(directives.has('upgrade-insecure-requests'), false);
    });

    it('should also allow the workers created from a blob: URL in the embedded documentation', async () => {
      await webServer.init();
      const directives = directivesOf(await fetch(`http://localhost:${TEST_PORT}/documentation/__oibus_test_placeholder__.html`));

      assert.equal(directives.get('script-src'), "'self'");
      assert.equal(directives.get('worker-src'), "'self' blob:");
    });

    it('should keep the policy of the web UI for a route that merely starts with the word "documentation"', async () => {
      await webServer.init();
      const directives = directivesOf(await fetch(`http://localhost:${TEST_PORT}/documentation-settings`));

      assert.equal(directives.get('worker-src'), undefined);
    });
  });

  describe('embedded documentation static mount', () => {
    it('serves files under /documentation via the static middleware, not the Angular fallback', async () => {
      await webServer.init();
      const res = await fetch(`http://localhost:${TEST_PORT}/documentation/__oibus_test_placeholder__.html`);
      assert.equal(res.status, 200);
      const body = await res.text();
      assert.equal(body, documentationMarker);
    });

    it('still serves the Angular index.html fallback for an unknown, non-documentation route', async () => {
      await webServer.init();
      const res = await fetch(`http://localhost:${TEST_PORT}/some-angular-route`);
      assert.equal(res.status, 200);
      const body = await res.text();
      assert.equal(body, '<!doctype html><html><body>test placeholder</body></html>');
    });

    it('leaves /api/ routes handled as API routes, unaffected by the /documentation static mount', async () => {
      await webServer.init();
      const res = await fetch(`http://localhost:${TEST_PORT}/api/engine`);
      // Unauthenticated API call: rejected by auth middleware, never reaches static/Angular handling.
      assert.equal(res.status, 401);
    });

    it('leaves /internal/api/ routes, of the web UI, handled as API routes: authenticated, never answered with the web UI', async () => {
      await webServer.init();
      const res = await fetch(`http://localhost:${TEST_PORT}/internal/api/engine`);
      assert.equal(res.status, 401);
    });

    it('still serves the Angular index.html fallback for a route that merely starts with the word "documentation"', async () => {
      // isStaticFile() must anchor on the '/documentation' path segment, not just the string
      // prefix - otherwise a route like '/documentation-settings' would be misclassified as
      // already-served-by-static-middleware and 404 instead of falling through to the Angular
      // SPA shell.
      await webServer.init();
      const res = await fetch(`http://localhost:${TEST_PORT}/documentation-settings`);
      assert.equal(res.status, 200);
      const body = await res.text();
      assert.equal(body, '<!doctype html><html><body>test placeholder</body></html>');
    });
  });

  describe('web client cache', () => {
    // Own port + own server instance for each test (see buildWebServer's comment)
    async function fetchFromOwnServer(port: number, route: string): Promise<Response> {
      const localServer = buildWebServer(port);
      try {
        await localServer.init();
        const res = await fetch(`http://localhost:${port}${route}`);
        await res.arrayBuffer();
        return res;
      } finally {
        await localServer.stop();
      }
    }

    it('lets the browser keep a hashed file of the build', async () => {
      const res = await fetchFromOwnServer(TEST_PORT + 30, '/chunk-TEST1234.js');
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    });

    it('makes the browser revalidate index.html, served directly or as the Angular fallback', async () => {
      for (const [index, route] of ['/', '/index.html', '/some-angular-route'].entries()) {
        const res = await fetchFromOwnServer(TEST_PORT + 31 + index, route);
        assert.equal(res.status, 200, route);
        assert.equal(res.headers.get('cache-control'), 'public, max-age=0', route);
      }
    });
  });

  describe('error handling middleware', () => {
    it('handleBodyParserErrors: SyntaxError with body → 422, other → next', () => {
      const syntaxErr = new SyntaxError('bad json') as SyntaxError & { body: string };
      syntaxErr.body = '{}';
      const mockRes = buildResponse();

      // SyntaxError with body → 422
      webServer['handleBodyParserErrors'](syntaxErr, createMock<express.Request>(), mockRes, mock.fn());
      assert.equal(mockRes.status.mock.calls[0]?.arguments[0], 422);

      // Non-syntax error → next(err)
      const genericErr = new Error('other');
      const nextFn = mock.fn();
      webServer['handleBodyParserErrors'](genericErr, createMock<express.Request>(), mockRes, nextFn);
      assert.equal(nextFn.mock.calls.length, 1);
      assert.strictEqual(nextFn.mock.calls[0]?.arguments[0], genericErr);
    });

    it('setupErrorHandling: handles various error types correctly', () => {
      const errMiddleware = webServer['setupErrorHandling']();
      const statusOf = (error: unknown) => {
        const mockRes = buildResponse();
        errMiddleware(error, createMock<express.Request>(), mockRes, mock.fn());
        return mockRes.status.mock.calls[0]?.arguments[0];
      };

      // err.name === 'ValidationError' → 400
      const valErr = new Error('validation');
      valErr.name = 'ValidationError';
      assert.equal(statusOf(valErr), 400);

      // Generic error → 500
      assert.equal(statusOf(new Error('internal')), 500);

      // Development mode: includes error message in response
      const origEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'development';
      assert.equal(statusOf(new Error('dev-msg')), 500);
      process.env.NODE_ENV = origEnv;

      // Non-Error truthy → 500
      assert.equal(statusOf('string-error'), 500);

      // A file not found → 404
      assert.equal(statusOf(Object.assign(new Error('ENOENT: no such file'), { status: 404 })), 404);

      // Response already started → left to Express
      const startedRes = createMock<express.Response>({ headersSent: true });
      const next = mock.fn();
      const lateErr = new Error('late');
      errMiddleware(lateErr, createMock<express.Request>(), startedRes, next);
      assert.equal(startedRes.status.mock.calls.length, 0);
      assert.deepEqual(next.mock.calls[0].arguments, [lateErr]);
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

      const r3a = await fetch(`${base}/test-oibus-explore`);
      assert.equal(r3a.status, 400);
      assert.deepEqual(await r3a.json(), { message: 'denied', kind: 'permission' });

      const r3b = await fetch(`${base}/test-joi-validation`);
      assert.equal(r3b.status, 400);
      assert.deepEqual(await r3b.json(), { message: '"nodeId" must be a string' });

      const r4 = await fetch(`${base}/test-validate-error`);
      assert.equal(r4.status, 400);

      const r4a = await fetch(`${base}/test-multer-file-size`);
      assert.equal(r4a.status, 413);
      assert.deepEqual(await r4a.json(), { message: 'The file is larger than the limit of 1073741824 bytes' });

      const r4b = await fetch(`${base}/test-multer-unexpected-file`);
      assert.equal(r4b.status, 400);
      assert.deepEqual(await r4b.json(), { message: 'Unexpected file field' });

      const r5 = await fetch(`${base}/test-generic-error`);
      assert.equal(r5.status, 500);

      const r5a = await fetch(`${base}/test-not-authenticated`);
      assert.equal(r5a.status, 401);
      assert.equal(r5a.headers.get('www-authenticate'), 'Bearer realm="OIBus"');
      assert.deepEqual(await r5a.json(), { error: 'Authentication required', status: 401 });

      const r5b = await fetch(`${base}/test-config-import-error`);
      assert.equal(r5b.status, 400);
      const configImportBody = (await r5b.json()) as { message: string; validationErrors: Array<{ scope: string }> };
      assert.equal(configImportBody.message, 'import failed');
      assert.deepEqual(configImportBody.validationErrors, [{ scope: 'south', entityId: 'id1', message: 'bad' }]);

      const r5c = await fetch(`${base}/test-non-error-throw`);
      assert.equal(r5c.status, 500);
      const nonErrorBody = (await r5c.json()) as { error: string };
      assert.equal(nonErrorBody.error, 'Internal Server Error');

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

  it('setupRoutes: stores the uploads in its upload folder under random names, after removing the leftovers', async () => {
    const localPort = TEST_PORT + 21;
    const localServer = buildWebServer(localPort);
    fs.mkdirSync(uploadFolder, { recursive: true });
    fs.writeFileSync(path.join(uploadFolder, 'leftover'), 'left by a previous run');

    try {
      await localServer.init();
      assert.equal(fs.existsSync(path.join(uploadFolder, 'leftover')), false);

      const form = new FormData();
      form.append('file', new Blob(['content']), 'data.csv');
      const response = await fetch(`http://localhost:${localPort}/test-upload`, { method: 'POST', body: form });
      const body = (await response.json()) as { path: string; originalname: string };

      assert.equal(response.status, 200);
      assert.equal(body.originalname, 'data.csv');
      assert.equal(path.dirname(body.path), uploadFolder);
      assert.notEqual(path.basename(body.path), 'data.csv');
      assert.equal(fs.readFileSync(body.path, 'utf8'), 'content');
    } finally {
      await localServer.stop();
    }
  });

  it('setupRoutes: logs a warning when the leftover uploads cannot be removed', async () => {
    const localPort = TEST_PORT + 25;
    const localServer = buildWebServer(localPort);
    mock.method(fs, 'rmSync', () => {
      throw new Error('busy');
    });

    try {
      await localServer.init();
      assert.deepStrictEqual(loggerMock.warn.mock.calls[0]?.arguments, [`Could not remove the uploads left in "${uploadFolder}": busy`]);
    } finally {
      await localServer.stop();
    }
  });

  it('start(): logs an error when the server cannot listen', async () => {
    const localPort = TEST_PORT + 24;
    const occupyingServer = http.createServer();
    await new Promise<void>(resolve => occupyingServer.listen(localPort, resolve));
    const localServer = buildWebServer(localPort);
    try {
      await localServer.init();
      await new Promise(resolve => setTimeout(resolve, 50));

      assert.ok(
        loggerMock.error.mock.calls.some(call =>
          String(call.arguments[0]).startsWith(`Could not start server on port ${localPort}: listen`)
        )
      );
    } finally {
      await localServer.stop();
      await new Promise(resolve => occupyingServer.close(resolve));
    }
  });

  it('stop(): clears the fallback timer once the server is closed', async () => {
    const setTimeoutSpy = mock.method(globalThis, 'setTimeout');
    const clearTimeoutSpy = mock.method(globalThis, 'clearTimeout');
    await webServer.init();

    await webServer.stop();

    const fallbackTimer = setTimeoutSpy.mock.calls.find(call => call.arguments[1] === 5000)!.result;
    assert.ok(clearTimeoutSpy.mock.calls.some(call => call.arguments[0] === fallbackTimer));
  });

  it('stop(): resolves after 5 s if the server never finishes closing', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    // A fake server, as below: a real one would be orphaned. Removed at the end so that afterEach's stop() doesn't wait for it
    const fakeServerHolder = webServer as unknown as { webServer: { closeAllConnections: () => void; close: () => void } | null };
    fakeServerHolder.webServer = { closeAllConnections: mock.fn(), close: mock.fn() };
    let stopped = false;
    const stopPromise = webServer.stop().then(() => (stopped = true));

    mock.timers.tick(4999);
    await Promise.resolve();
    assert.equal(stopped, false);
    mock.timers.tick(1);
    await stopPromise;
    assert.equal(stopped, true);
    fakeServerHolder.webServer = null;
  });

  it('stop(): logs an error if closing the server throws', async () => {
    // Deliberately skip webServer.init() - it would create a real listening socket, and
    // immediately replacing `this.webServer` below would orphan that socket forever (nothing
    // would ever be able to close it). Only `this.webServer` needs to be truthy for stop() to
    // proceed into its try/catch.
    const closeError = new Error('close failed');
    webServer['webServer'] = createMock<http.Server>({
      closeAllConnections: () => {
        throw closeError;
      }
    });

    await webServer.stop();

    assert.ok(loggerMock.error.mock.calls.some(call => call.arguments[0] === closeError));
  });
});
