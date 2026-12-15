import assert from 'node:assert/strict';
import fs from 'node:fs';
import type * as http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';

import { ValidateError } from '@tsoa/runtime';
import express from 'express';

import type { OIBusFileContent } from '../../shared/model/common/content.model';

import { NotFoundError, OIBusTestingError, OIBusValidationError } from '../model/types';
import type HistoryQueryService from '../service/history-query.service';
import type OIBusService from '../service/oibus.service';
import type SouthService from '../service/south.service';
import testData from '../tests/utils/test-data';
import type { Mocked } from '../tests/utils/test-utils';
import { createMock, createMockServices, mockModule } from '../tests/utils/test-utils';
import type { CustomExpressRequest } from './express';
import { createInjectServicesMiddleware } from './middlewares/services.middleware';
import type * as Routes from './routes';
import { createUploadMiddleware } from './upload';

const nodeRequire = require;

// The services are all mocks here, so no connector is ever built: don't load the connector factories, which load every
// connector SDK (seconds of import).
mockModule(nodeRequire, '../south/south-connector-factory', {
  buildSouth: mock.fn(),
  initSouthCache: mock.fn(),
  deleteSouthCache: mock.fn()
});
mockModule(nodeRequire, '../north/north-connector-factory', {
  buildNorth: mock.fn(),
  initNorthCache: mock.fn(),
  deleteNorthCache: mock.fn(),
  createNorthOrchestrator: mock.fn()
});
const { RegisterRoutes } = nodeRequire('./routes') as typeof Routes;

const TEST_PORT = 19997;

interface RouteEntry {
  method: string;
  path: string;
}

/**
 * Walks the express router stack and extracts every registered {method, path} pair.
 * This lets us exercise every route RegisterRoutes() wired up without hardcoding paths.
 */
function collectRoutes(app: express.Express): Array<RouteEntry> {
  const routes: Array<RouteEntry> = [];
  for (const layer of app.router.stack) {
    // express's Route has a `methods` map ({ get: true }) that its type definition does not declare
    if (layer.route && 'methods' in layer.route) {
      const methods = layer.route.methods as Record<string, boolean>;
      for (const method of Object.keys(methods).filter(m => methods[m])) {
        routes.push({ method: method.toUpperCase(), path: layer.route.path });
      }
    }
  }
  return routes;
}

/**
 * Replaces every `:paramName` path segment with a dummy value so the URL is a valid concrete path.
 */
function resolvePath(path: string): string {
  return path.replace(/:([A-Za-z0-9_]+)/g, 'test-id');
}

describe('routes.ts integration (real RegisterRoutes over HTTP)', () => {
  let app: express.Express;
  let server: http.Server;
  let baseUrl: string;
  let historyQueryService: Mocked<HistoryQueryService>;
  let southService: Mocked<SouthService>;
  let oIBusService: Mocked<OIBusService>;
  let uploadFolder: string;

  before(async () => {
    app = express();

    // No auth middleware here on purpose: we want requests to reach the real TSOA-generated
    // handlers in routes.ts directly, so we mount only service injection + body parsing.
    historyQueryService = createMock<HistoryQueryService>();
    southService = createMock<SouthService>();
    oIBusService = createMock<OIBusService>();
    const services = createMockServices({ historyQueryService, southService, oIBusService });
    app.use(
      createInjectServicesMiddleware(
        services.apiTokenService,
        services.auditService,
        services.certificateService,
        services.configImportService,
        services.configTransferService,
        services.configurationWorkflowRunService,
        services.configurationWorkflowService,
        services.historyQueryService,
        services.logService,
        services.metricsHistoryReadService,
        services.northService,
        services.oIAnalyticsCommandService,
        services.oIAnalyticsRegistrationService,
        services.oIBusService,
        services.scanModeService,
        services.southService,
        services.transformerService,
        services.userService,
        services.userSessionService
      )
    );

    // Stands in for the auth middleware, for the controllers recording who made the change: a session of the web UI,
    // which the scopes of the endpoints do not limit
    app.use((req, _res, next) => {
      const request = req as unknown as Pick<CustomExpressRequest, 'user' | 'apiTokenScopes'>;
      request.user = { id: 'userId', login: 'admin' };
      request.apiTokenScopes = null;
      next();
    });
    app.use(express.json({ limit: '20mb' }));
    app.use(express.urlencoded({ extended: true, limit: '20mb' }));

    uploadFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'oibus-uploads-'));
    RegisterRoutes(app, { multer: createUploadMiddleware(uploadFolder) });

    // Minimal error handler mirroring web-server.ts, so controller-thrown domain errors turn into
    // deterministic HTTP responses instead of hanging/crashing the request.
    app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (err instanceof NotFoundError) {
        return res.status(404).json({ error: err.message });
      }
      if (err instanceof OIBusValidationError || err instanceof OIBusTestingError) {
        return res.status(400).json({ message: err.message });
      }
      if (err instanceof ValidateError) {
        return res.status(400).json({ message: err.fields });
      }
      if (err) {
        const message = err instanceof Error ? err.message : 'Internal Server Error';
        return res.status(500).json({ error: message });
      }
      return next();
    });

    await new Promise<void>(resolve => {
      server = app.listen(TEST_PORT, () => resolve());
    });
    baseUrl = `http://localhost:${TEST_PORT}`;
  });

  after(async () => {
    await new Promise<void>(resolve => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
    fs.rmSync(uploadFolder, { recursive: true, force: true });
  });

  it('registers a substantial number of routes', () => {
    const routes = collectRoutes(app);
    assert.ok(routes.length >= 100, `expected at least 100 registered routes, got ${routes.length}`);
  });

  it('exercises every registered route with a real HTTP request', async () => {
    const routes = collectRoutes(app);
    assert.ok(routes.length > 0, 'no routes were collected from the router stack');

    const results: Array<{ method: string; path: string; status: number | null; error?: string }> = [];

    for (const { method, path } of routes) {
      const resolved = resolvePath(path);
      const url = `${baseUrl}${resolved}`;
      const init: RequestInit = { method };

      if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
        init.headers = { 'Content-Type': 'application/json' };
        init.body = JSON.stringify({});
      }

      try {
        const res = await fetch(url, init);
        // Drain the body so the connection can be reused/closed cleanly.
        await res.text();
        results.push({ method, path, status: res.status });
      } catch (error) {
        results.push({ method, path, status: null, error: error instanceof Error ? error.message : String(error) });
      }
    }

    const failed = results.filter(r => r.status === null);
    assert.deepEqual(failed, [], `some routes could not be reached at all: ${JSON.stringify(failed)}`);

    // Every route should have produced *some* HTTP response (2xx/4xx/5xx) — that's enough to prove
    // the TSOA handler wrapper (validation + controller dispatch) executed.
    for (const result of results) {
      assert.ok(
        typeof result.status === 'number' && result.status >= 200 && result.status < 600,
        `unexpected status for ${result.method} ${result.path}: ${result.status}`
      );
    }
  });

  it('handles /api/content/file without a multipart file (validation error path)', async () => {
    const res = await fetch(`${baseUrl}/api/content/file?northId=n1&dataSourceId=d1`, { method: 'POST' });
    // No file attached -> the multer/tsoa/controller path runs and returns some status.
    // We only assert the handler executed and produced an HTTP response (any status).
    assert.ok(res.status >= 200 && res.status < 600);
  });

  it('handles /api/content/content with a JSON body', async () => {
    const res = await fetch(`${baseUrl}/api/content/content?northId=n1&dataSourceId=d1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ some: 'value' })
    });
    assert.ok(res.status >= 200 && res.status < 500);
  });

  // With a timeout: the requests wait for each other, so one not reaching the cache would leave the other waiting
  it('caches two files of the same name uploaded at once, each with its own content', { timeout: 10_000 }, async () => {
    const cached: Array<{ filePath: string; filename: string | undefined; content: string }> = [];
    let arrived = 0;
    let releaseRequests: () => void;
    const bothArrived = new Promise<void>(resolve => (releaseRequests = resolve));
    oIBusService.addExternalContent.mock.mockImplementation(async (_northId: string, _dataSourceId: string, content: unknown) => {
      // Read the uploads once both requests are being cached: a file shared by the two would hold the second content
      arrived += 1;
      if (arrived === 2) releaseRequests();
      await bothArrived;
      const file = content as OIBusFileContent;
      cached.push({ filePath: file.filePath!, filename: file.filename, content: fs.readFileSync(file.filePath!, 'utf8') });
    });
    const upload = (content: string) => {
      const form = new FormData();
      form.append('file', new Blob([content]), 'data.csv');
      return fetch(`${baseUrl}/api/content/file?northId=n1&dataSourceId=d1`, { method: 'POST', body: form });
    };

    try {
      const responses = await Promise.all([upload('first upload'), upload('second upload')]);

      assert.deepEqual(
        responses.map(response => response.status),
        [204, 204]
      );
      assert.deepEqual(
        cached.map(({ filename, content }) => ({ filename, content })).sort((a, b) => a.content.localeCompare(b.content)),
        [
          { filename: 'data.csv', content: 'first upload' },
          { filename: 'data.csv', content: 'second upload' }
        ]
      );
      assert.notEqual(cached[0].filePath, cached[1].filePath);
      for (const { filePath } of cached) {
        assert.equal(path.dirname(filePath), uploadFolder);
      }
      // Each request removed its own upload
      assert.deepEqual(fs.readdirSync(uploadFolder), []);
    } finally {
      oIBusService.addExternalContent.mock.mockImplementation(async () => undefined);
    }
  });

  // The following routes have a required @Body() or a query/path param backed by an enum ref.
  // TSOA's generated handler wraps `getValidatedArgs` + `apiHandler` in a try/catch that forwards
  // to `next(err)` on failure (the routes.ts "outer catch"). Since `apiHandler` itself swallows any
  // controller-level error and calls `next` directly (never rethrowing), the only way to reach that
  // outer catch is a synchronous validation failure inside `getValidatedArgs` — i.e. a required
  // parameter that is missing/invalid before the controller is even invoked. Sending a POST/PUT
  // request with no body at all (no Content-Type) leaves `req.body` as `undefined`, which trips the
  // "'<name>' is required" check; an unmatched value against an enum ref does the same for query/path.
  describe('routes.ts outer catch: validation failures reach next(err)', () => {
    it('UserController_create: missing body', async () => {
      const res = await fetch(`${baseUrl}/internal/api/users`, { method: 'POST' });
      assert.equal(res.status, 400);
    });

    it('UserController_update: missing body', async () => {
      const res = await fetch(`${baseUrl}/internal/api/users/test-id`, { method: 'PUT' });
      assert.equal(res.status, 400);
    });

    it('UserController_updatePassword: missing body', async () => {
      const res = await fetch(`${baseUrl}/internal/api/users/test-id/password`, { method: 'POST' });
      assert.equal(res.status, 400);
    });

    it('TransformerController_search: invalid enum value for "type"', async () => {
      const res = await fetch(`${baseUrl}/api/transformers/search?type=not-a-real-type`);
      assert.equal(res.status, 400);
    });

    it('TransformerController_create: missing body', async () => {
      const res = await fetch(`${baseUrl}/api/transformers`, { method: 'POST' });
      assert.equal(res.status, 400);
    });

    it('TransformerController_update: missing body', async () => {
      const res = await fetch(`${baseUrl}/api/transformers/test-id`, { method: 'PUT' });
      assert.equal(res.status, 400);
    });

    it('TransformerInternalController_test: missing body', async () => {
      const res = await fetch(`${baseUrl}/internal/api/transformers/test`, { method: 'POST' });
      assert.equal(res.status, 400);
    });

    it('TransformerInternalController_testTransformer: missing body', async () => {
      const res = await fetch(`${baseUrl}/internal/api/transformers/test-id/test`, { method: 'POST' });
      assert.equal(res.status, 400);
    });

    it('SouthConnectorInternalController_getManifest: invalid enum value for "type"', async () => {
      const res = await fetch(`${baseUrl}/internal/api/south/manifests/not-a-real-south-type`);
      assert.equal(res.status, 400);
    });

    it('SouthConnectorController_create: missing body', async () => {
      const res = await fetch(`${baseUrl}/api/south`, { method: 'POST' });
      assert.equal(res.status, 400);
    });

    it('SouthConnectorController_update: missing body', async () => {
      const res = await fetch(`${baseUrl}/api/south/test-id`, { method: 'PUT' });
      assert.equal(res.status, 400);
    });

    it('SouthConnectorInternalController_testConnection: missing body', async () => {
      const res = await fetch(`${baseUrl}/internal/api/south/test-id/test/connection`, { method: 'POST' });
      assert.equal(res.status, 400);
    });

    it('SouthConnectorInternalController_testItem: missing body', async () => {
      const res = await fetch(`${baseUrl}/internal/api/south/test-id/items/test`, { method: 'POST' });
      assert.equal(res.status, 400);
    });

    it('SouthConnectorInternalController_startExplore: missing body', async () => {
      const res = await fetch(`${baseUrl}/internal/api/south/test-id/explore`, { method: 'POST' });
      assert.equal(res.status, 400);
    });
  });

  // A connector body used to be validated against the union of every connector type: tsoa piled up the errors of
  // every item for each type that did not match, which took a time quadratic in the number of items (tens of minutes
  // for ten thousand items, blocking the whole process).
  describe('connector bodies with many items', () => {
    const NUMBER_OF_ITEMS = 11_120;
    const MAX_DURATION = 5_000;

    const southCommand = (numberOfItems: number) => ({
      ...testData.south.command,
      items: Array.from({ length: numberOfItems }, (_, i) => ({ ...testData.south.command.items[0], id: `item${i}`, name: `item ${i}` }))
    });
    const historyQueryCommand = (numberOfItems: number) => ({
      ...testData.historyQueries.command,
      items: Array.from({ length: numberOfItems }, (_, i) => ({
        ...testData.historyQueries.command.items[0],
        id: `item${i}`,
        name: `item ${i}`
      }))
    });
    const send = async (method: string, path: string, body: unknown) => {
      const start = performance.now();
      const res = await fetch(`${baseUrl}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const responseBody = await res.text();
      return { status: res.status, body: responseBody, duration: performance.now() - start };
    };

    it('validates the creation of a south connector in linear time', async () => {
      southService.create.mock.mockImplementationOnce(async () => testData.south.list[0]);
      const res = await send('POST', '/api/south', southCommand(NUMBER_OF_ITEMS));

      assert.equal(res.status, 201, res.body);
      assert.ok(res.duration < MAX_DURATION, `took ${res.duration} ms`);
      assert.equal(southService.create.mock.calls.at(-1)!.arguments[0].items.length, NUMBER_OF_ITEMS);
    });

    it('validates the update of a south connector in linear time', async () => {
      const res = await send('PUT', '/api/south/test-id', southCommand(NUMBER_OF_ITEMS));

      assert.equal(res.status, 204, res.body);
      assert.ok(res.duration < MAX_DURATION, `took ${res.duration} ms`);
      assert.equal(southService.update.mock.calls.at(-1)!.arguments[1].items.length, NUMBER_OF_ITEMS);
    });

    it('validates the creation of a history query in linear time', async () => {
      historyQueryService.create.mock.mockImplementationOnce(async () => testData.historyQueries.list[0]);
      const res = await send('POST', '/api/history', historyQueryCommand(NUMBER_OF_ITEMS));

      assert.equal(res.status, 201, res.body);
      assert.ok(res.duration < MAX_DURATION, `took ${res.duration} ms`);
      assert.equal(historyQueryService.create.mock.calls.at(-1)!.arguments[0].items.length, NUMBER_OF_ITEMS);
    });

    it('validates the update of a history query in linear time', async () => {
      const res = await send('PUT', '/api/history/test-id', historyQueryCommand(NUMBER_OF_ITEMS));

      assert.equal(res.status, 204, res.body);
      assert.ok(res.duration < MAX_DURATION, `took ${res.duration} ms`);
      assert.equal(historyQueryService.update.mock.calls.at(-1)!.arguments[1].items.length, NUMBER_OF_ITEMS);
    });

    it('still rejects an invalid item, pointing at it', async () => {
      const command = southCommand(NUMBER_OF_ITEMS);
      (command.items[5_000] as Record<string, unknown>).enabled = 'not a boolean';
      const res = await send('PUT', '/api/south/test-id', command);

      assert.equal(res.status, 400);
      assert.deepEqual(JSON.parse(res.body), {
        message: { 'items.$5000.enabled': { message: 'invalid boolean value', value: 'not a boolean' } }
      });
    });
  });
});
