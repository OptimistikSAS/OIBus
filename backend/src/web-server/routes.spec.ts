/**
 * Smoke test for routes.ts — calling RegisterRoutes provides coverage for the
 * TSOA-generated route registration code without testing individual controllers — and guard of the scopes the
 * endpoints of the public API declare.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it, mock } from 'node:test';

import type { Router } from 'express';
import express from 'express';

import { API_TOKEN_SCOPES } from '../../shared/model/domain/api-token.model';

import { mockModule } from '../tests/utils/test-utils';
import { PUBLIC_PATHS } from './authentication';
import type * as Routes from './routes';

const nodeRequire = require;

interface RegisteredRoute {
  method: string;
  path: string;
  /** Whether the route runs the authentication tsoa generates for `@Security` */
  secured: boolean;
}

/** The routes tsoa registers, with whether each one checks the scopes of its endpoint */
const registeredRoutes = (RegisterRoutes: typeof Routes.RegisterRoutes): Array<RegisteredRoute> => {
  const routes: Array<RegisteredRoute> = [];
  const register =
    (method: string) =>
    (routePath: string, ...handlers: Array<{ name: string }>) => {
      routes.push({ method, path: routePath, secured: handlers.some(handler => handler.name === 'runAuthenticationMiddleware') });
    };
  const router = {
    get: register('GET'),
    post: register('POST'),
    put: register('PUT'),
    delete: register('DELETE'),
    patch: register('PATCH')
  };
  RegisterRoutes(router as unknown as Router);
  return routes;
};

describe('routes (TSOA-generated)', () => {
  let RegisterRoutes: typeof Routes.RegisterRoutes;

  before(() => {
    // The controllers load the services, which load the connector factories and, through them, every connector SDK
    // (seconds of import): nothing builds a connector while registering the routes.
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
    RegisterRoutes = (nodeRequire('./routes') as typeof Routes).RegisterRoutes;
  });

  it('RegisterRoutes registers all API routes on an express app without errors (no multer opt)', () => {
    const app = express();
    assert.doesNotThrow(() => RegisterRoutes(app));
  });

  it('RegisterRoutes works with an explicit undefined multer (uses default)', () => {
    const app = express();
    // Pass options without multer so the fallback path is exercised.
    assert.doesNotThrow(() => RegisterRoutes(app, {}));
  });

  describe('public API', () => {
    let routes: Array<RegisteredRoute>;

    before(() => {
      routes = registeredRoutes(RegisterRoutes);
    });

    it('should declare the scopes of every endpoint but the status, as an API token could call it with any scope otherwise', () => {
      const publicRoutes = routes.filter(route => route.path.startsWith('/api/'));
      assert.ok(publicRoutes.length > 0);

      const unsecured = publicRoutes.filter(route => !route.secured && !PUBLIC_PATHS.includes(route.path));
      assert.deepStrictEqual(unsecured, [], 'Add @Security(SECURITY_SCHEME, [...scopes]) to these endpoints');
      assert.deepStrictEqual(new Set(publicRoutes.filter(route => !route.secured).map(route => route.path)), new Set(PUBLIC_PATHS));
    });

    it('should only require known scopes', () => {
      // The scopes of each route, as tsoa wrote them in the routes it generates
      const source = fs.readFileSync(path.resolve(__dirname, 'routes.ts'), 'utf8');
      const requirements = [...source.matchAll(/authenticateMiddleware\((\[.*?\])\)/g)].map(
        match => JSON.parse(match[1]) as Array<Record<string, Array<string>>>
      );
      assert.strictEqual(requirements.length, routes.filter(route => route.secured).length);

      const scopes = new Set(requirements.flatMap(requirement => requirement.flatMap(scheme => Object.values(scheme).flat())));
      assert.deepStrictEqual(
        [...scopes].filter(scope => !(API_TOKEN_SCOPES as ReadonlyArray<string>).includes(scope)),
        []
      );
      assert.deepStrictEqual(
        new Set(requirements.flatMap(requirement => requirement.flatMap(scheme => Object.keys(scheme)))),
        new Set(['bearer'])
      );
    });

    it('should leave the internal API of the web UI to the sessions, without scopes', () => {
      assert.deepStrictEqual(
        routes.filter(route => route.path.startsWith('/internal/api/') && route.secured),
        []
      );
    });
  });
});
