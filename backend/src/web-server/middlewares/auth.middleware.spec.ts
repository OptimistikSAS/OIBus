import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { NextFunction, Response } from 'express';

import type { ApiToken } from '../../model/api-token.model';
import type { EngineSettings } from '../../model/engine.model';
import type { User } from '../../model/user.model';
import type { UserSession } from '../../model/user-session.model';
import type ApiTokenService from '../../service/api-token.service';
import type OIBusService from '../../service/oibus.service';
import { currentApiTokenName } from '../../service/request-context';
import type UserService from '../../service/user.service';
import type UserSessionService from '../../service/user-session.service';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createMock, flushPromises } from '../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../express';
import { authMiddleware } from './auth.middleware';
import AuthenticationLimiter from './authentication-limiter';

const basicAuthHeader = (user: string, pass: string) => 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
const bearerHeader = (token: string) => `Bearer ${token}`;

const FAKE_USER: User = { ...testData.users.list[0], id: 'u1', login: 'alice' };
const SESSION: UserSession = {
  id: 'session1',
  userId: 'u1',
  passwordFingerprint: 'fingerprint',
  userAgent: 'Firefox',
  createdAt: '2026-12-01T00:00:00.000Z',
  expiresAt: '2026-12-08T00:00:00.000Z',
  lastUsedAt: null,
  lastUsedAddress: null
};

describe('authMiddleware', () => {
  let userService: Mocked<UserService>;
  let apiTokenService: Mocked<ApiTokenService>;
  let userSessionService: Mocked<UserSessionService>;
  let oIBusService: Mocked<OIBusService>;
  let authenticationLimiter: AuthenticationLimiter;
  let mockNext: Mock<NextFunction>;

  beforeEach(() => {
    userService = createMock<UserService>();
    apiTokenService = createMock<ApiTokenService>();
    userSessionService = createMock<UserSessionService>();
    oIBusService = createMock<OIBusService>({ getEngineSettings: () => ({ webServer: { authTokenDuration: '7d' } }) as EngineSettings });
    authenticationLimiter = new AuthenticationLimiter();
    mockNext = mock.fn();
  });

  afterEach(() => {
    mock.restoreAll();
  });

  /** Runs the middleware on a request to `path` and returns the request and the response */
  const run = async (
    path: string,
    headers: Record<string, string> = {},
    url = path,
    query: Record<string, string> = {},
    method = 'GET',
    ip = '1.2.3.4'
  ) => {
    const req = createMock<CustomExpressRequest>({
      path,
      url,
      headers,
      query,
      method,
      ip,
      get: ((name: string) => (name === 'user-agent' ? 'Firefox' : undefined)) as CustomExpressRequest['get']
    });
    const res = createMock<Response>();
    res.status.mock.mockImplementation(() => res);
    await authMiddleware(userService, apiTokenService, userSessionService, oIBusService, authenticationLimiter)(req, res, mockNext);
    return { req, res };
  };

  describe('Basic Auth', () => {
    const SIGN_IN = '/internal/api/users/authentication';

    for (const path of ['/api/scan-modes', '/api/content/file', '/internal/api/users/current-user', '/internal/api/sessions']) {
      it(`should refuse Basic credentials on ${path} without verifying them`, async () => {
        const attempt = mock.method(authenticationLimiter, 'attempt');
        const { res } = await run(path, { authorization: basicAuthHeader('alice', 'secret') });

        assert.strictEqual(mockNext.mock.calls.length, 0);
        assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
        assert.deepStrictEqual(res.json.mock.calls[0].arguments[0], {
          error: 'Basic authentication is only accepted to sign in to the web UI: use an API token',
          status: 401
        });
        // A Bearer challenge, for which a browser does not ask for credentials itself
        assert.deepStrictEqual(res.set.mock.calls[0].arguments, ['WWW-Authenticate', 'Bearer realm="OIBus"']);
        assert.strictEqual(attempt.mock.calls.length, 0);
        assert.strictEqual(userService.verifyPassword.mock.calls.length, 0);
      });
    }

    it('should start a session for valid credentials on the sign-in', async () => {
      userService.verifyPassword.mock.mockImplementation(async () => true);
      userService.findByLogin.mock.mockImplementation(() => FAKE_USER);
      userSessionService.start.mock.mockImplementation(() => ({ session: SESSION, token: 'session-token' }));
      oIBusService.getEngineSettings.mock.mockImplementation(() => ({ webServer: { authTokenDuration: '1h' } }) as EngineSettings);

      const { res } = await run(SIGN_IN, { authorization: basicAuthHeader('alice', 'secret') }, undefined, {}, 'POST');

      assert.deepStrictEqual(userService.verifyPassword.mock.calls[0].arguments, ['alice', 'secret']);
      assert.strictEqual(res.status.mock.calls[0].arguments[0], 200);
      assert.deepStrictEqual(res.json.mock.calls[0].arguments[0], { access_token: 'session-token' });
      assert.deepStrictEqual(userSessionService.start.mock.calls[0].arguments, [FAKE_USER, '1.2.3.4', 'Firefox', '1h']);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });

    it('should return 403 when basic-auth cannot parse the header', async () => {
      const { res } = await run(SIGN_IN, { authorization: 'Basic ' }, undefined, {}, 'POST');

      assert.strictEqual(mockNext.mock.calls.length, 0);
      assert.strictEqual(res.status.mock.calls[0].arguments[0], 403);
      assert.strictEqual(userService.verifyPassword.mock.calls.length, 0);
    });

    it('should return 403 without challenge when the user is unknown or the password wrong', async () => {
      userService.verifyPassword.mock.mockImplementation(async () => false);

      const { res } = await run(SIGN_IN, { authorization: basicAuthHeader('alice', 'wrong') }, undefined, {}, 'POST');

      assert.deepStrictEqual(userService.verifyPassword.mock.calls[0].arguments, ['alice', 'wrong']);
      assert.strictEqual(mockNext.mock.calls.length, 0);
      assert.strictEqual(res.status.mock.calls[0].arguments[0], 403);
      assert.deepStrictEqual(res.json.mock.calls[0].arguments[0], { error: 'Invalid credentials', status: 403 });
      assert.strictEqual(res.set.mock.calls.length, 0);
      assert.strictEqual(userSessionService.start.mock.calls.length, 0);
    });

    describe('Limit on the failed authentications', () => {
      const signIn = (login: string, password: string, ip = '10.0.0.1', path = SIGN_IN) =>
        run(path, { authorization: basicAuthHeader(login, password) }, undefined, {}, 'POST', ip);
      const statusOf = ({ res }: Awaited<ReturnType<typeof run>>) => res.status.mock.calls[0]?.arguments[0];

      beforeEach(() => {
        userService.findByLogin.mock.mockImplementation(() => FAKE_USER);
        userSessionService.start.mock.mockImplementation(() => ({ session: SESSION, token: 'session-token' }));
        userService.verifyPassword.mock.mockImplementation(async (_login, password) => {
          await flushPromises();
          return password === 'secret';
        });
      });

      it('should check only 10 of many parallel wrong passwords, whatever the case of the path', async () => {
        const responses = await Promise.all([
          ...Array.from({ length: 20 }, (_, i) => signIn('alice', `wrong${i}`)),
          ...Array.from({ length: 20 }, (_, i) => signIn('alice', `wrong${i}`, '10.0.0.1', SIGN_IN.toUpperCase()))
        ]);

        assert.strictEqual(userService.verifyPassword.mock.calls.length, 10);
        assert.strictEqual(responses.filter(response => statusOf(response) === 403).length, 10);
        assert.strictEqual(responses.filter(response => statusOf(response) === 429).length, 30);
      });

      it('should answer 429 with Retry-After once blocked, without verifying the password', async () => {
        for (let i = 0; i < 10; i++) {
          assert.strictEqual(statusOf(await signIn('alice', 'wrong')), 403);
        }
        userService.verifyPassword.mock.resetCalls();

        const response = await signIn('alice', 'secret');

        assert.strictEqual(statusOf(response), 429);
        assert.strictEqual(response.res.set.mock.calls.length, 1);
        const [header, value] = response.res.set.mock.calls[0].arguments as unknown as [string, string];
        assert.strictEqual(header, 'Retry-After');
        assert.ok(Number(value) > 0 && Number(value) <= 900);
        assert.deepStrictEqual(response.res.json.mock.calls[0].arguments[0], {
          error: 'Too many failed authentications, try again later',
          status: 429
        });
        assert.strictEqual(userService.verifyPassword.mock.calls.length, 0);
        // Another address is not blocked
        assert.strictEqual(statusOf(await signIn('alice', 'secret', '10.0.0.2')), 200);
      });

      it('should accept any number of parallel valid sign-ins', async () => {
        const responses = await Promise.all(Array.from({ length: 200 }, () => signIn('alice', 'secret')));
        assert.ok(responses.every(response => statusOf(response) === 200));
      });

      it('should not limit the sessions of a blocked address', async () => {
        await Promise.all(Array.from({ length: 10 }, () => signIn('alice', 'wrong')));
        userSessionService.authenticate.mock.mockImplementation(() => ({ session: SESSION, user: FAKE_USER }));

        await run('/api/data', { authorization: bearerHeader('session-token') }, undefined, {}, 'GET', '10.0.0.1');

        assert.strictEqual(mockNext.mock.calls.length, 1);
      });
    });
  });

  describe('Password change required', () => {
    const MUST_CHANGE_USER: User = { ...FAKE_USER, mustChangePassword: true };

    beforeEach(() => {
      userService.findByLogin.mock.mockImplementation(() => MUST_CHANGE_USER);
      userSessionService.authenticate.mock.mockImplementation(() => ({ session: SESSION, user: MUST_CHANGE_USER }));
    });

    it('should refuse the other requests of a user who must change their password', async () => {
      const { res } = await run('/api/south', { authorization: bearerHeader('token') });

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 403);
      assert.deepStrictEqual(res.json.mock.calls[0].arguments[0], { error: 'The password must be changed first', status: 403 });
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });

    it('should refuse to change the password of another user', async () => {
      const { res } = await run('/internal/api/users/other/password', { authorization: bearerHeader('token') }, undefined, {}, 'POST');

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 403);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });

    it('should let a user who must change their password change it', async () => {
      await run('/internal/api/users/u1/password', { authorization: bearerHeader('token') }, undefined, {}, 'POST');

      assert.strictEqual(mockNext.mock.calls.length, 1);
    });

    it('should let a user who must change their password read the OIBus information', async () => {
      await run('/api/engine/info', { authorization: bearerHeader('token') });

      assert.strictEqual(mockNext.mock.calls.length, 1);
    });

    it('should let a user who must change their password sign out', async () => {
      await run('/internal/api/sessions/logout', { authorization: bearerHeader('token') }, undefined, {}, 'POST');

      assert.strictEqual(mockNext.mock.calls.length, 1);
    });

    it('should recognize these requests whatever the case of their path, but not that of the user ID', async () => {
      const statusOf = async (path: string, method: string) => {
        const { res } = await run(path, { authorization: bearerHeader('token') }, undefined, {}, method);
        return res.status.mock.calls[0]?.arguments[0] ?? 'accepted';
      };

      assert.strictEqual(await statusOf('/API/Engine/Info', 'GET'), 'accepted');
      assert.strictEqual(await statusOf('/Internal/API/Users/u1/Password', 'POST'), 'accepted');
      assert.strictEqual(await statusOf('/Internal/API/Sessions/Logout', 'POST'), 'accepted');
      assert.strictEqual(await statusOf('/internal/api/users/U1/password', 'POST'), 403);
      assert.strictEqual(await statusOf('/API/South', 'GET'), 403);
    });

    it('should return the current user who must change their password', async () => {
      const { res } = await run('/internal/api/users/current-user', { authorization: bearerHeader('token') });

      assert.deepStrictEqual(res.json.mock.calls[0].arguments[0], MUST_CHANGE_USER);
    });
  });

  describe('Session of the web UI', () => {
    it('should authenticate the user of the session, and set the session of the request', async () => {
      userService.findByLogin.mock.mockImplementation(() => FAKE_USER);
      userSessionService.authenticate.mock.mockImplementation(() => ({ session: SESSION, user: FAKE_USER }));

      const { req } = await run('/api/data', { authorization: bearerHeader('session-token') });

      assert.deepStrictEqual(userSessionService.authenticate.mock.calls[0].arguments, ['session-token', '1.2.3.4']);
      assert.strictEqual(mockNext.mock.calls.length, 1);
      assert.deepStrictEqual(req.user, { id: 'u1', login: 'alice' });
      assert.strictEqual(req.sessionId, 'session1');
      assert.strictEqual(req.apiTokenScopes, null);
      assert.strictEqual(userService.verifyPassword.mock.calls.length, 0);
    });

    it('should return 401 when the token is invalid, or its session has ended', async () => {
      userSessionService.authenticate.mock.mockImplementation(() => null);

      const { res } = await run('/api/data', { authorization: bearerHeader('ended-session-token') });

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
      assert.deepStrictEqual(res.json.mock.calls[0].arguments[0], { error: 'The session has ended', status: 401 });
      assert.deepStrictEqual(res.set.mock.calls[0].arguments, ['WWW-Authenticate', 'Bearer realm="OIBus", error="invalid_token"']);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });

    it('should not start a session from another one', async () => {
      userSessionService.authenticate.mock.mockImplementation(() => ({ session: SESSION, user: FAKE_USER }));

      const { res } = await run('/internal/api/users/authentication', { authorization: bearerHeader('session-token') });

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 403);
      assert.strictEqual(userSessionService.start.mock.calls.length, 0);
    });

    it('should return 404 on the current user when the user of the session is not found', async () => {
      userService.findByLogin.mock.mockImplementation(() => null as unknown as User);
      userSessionService.authenticate.mock.mockImplementation(() => ({ session: SESSION, user: FAKE_USER }));

      const { res } = await run('/internal/api/users/current-user', { authorization: bearerHeader('session-token') });

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 404);
    });

    it('should return the current user of the session', async () => {
      userService.findByLogin.mock.mockImplementation(() => FAKE_USER);
      userSessionService.authenticate.mock.mockImplementation(() => ({ session: SESSION, user: FAKE_USER }));

      const { res } = await run('/internal/api/users/current-user', { authorization: bearerHeader('session-token') });

      assert.deepStrictEqual(res.json.mock.calls[0].arguments[0], FAKE_USER);
    });
  });

  describe('Query string token', () => {
    it('should not authenticate a token passed in the query string', async () => {
      const { res } = await run('/api/engine/metrics', {}, '/api/engine/metrics?token=abc', { token: 'abc' });

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
      assert.strictEqual(userSessionService.authenticate.mock.calls.length, 0);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });
  });

  describe('No auth provided', () => {
    it('should return 401 with a Bearer challenge when no authorization header is present', async () => {
      const { res } = await run('/api/data');

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
      assert.deepStrictEqual(res.set.mock.calls[0].arguments, ['WWW-Authenticate', 'Bearer realm="OIBus"']);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });
  });

  describe('Sign-in without credentials', () => {
    it('should return 403 without challenge', async () => {
      const { res } = await run('/internal/api/users/authentication', {}, undefined, {}, 'POST');

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 403);
      assert.deepStrictEqual(res.json.mock.calls[0].arguments[0], { error: 'Invalid credentials', status: 403 });
      assert.strictEqual(res.set.mock.calls.length, 0);
    });
  });

  describe('Unexpected errors', () => {
    it('should return 500 when an unexpected exception is thrown', async () => {
      const consoleError = mock.method(console, 'error', () => undefined);
      userService.verifyPassword.mock.mockImplementation(async () => {
        throw new Error('db error');
      });

      const { res } = await run(
        '/internal/api/users/authentication',
        { authorization: basicAuthHeader('alice', 'secret') },
        undefined,
        {},
        'POST'
      );

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 500);
      assert.strictEqual(mockNext.mock.calls.length, 0);
      assert.strictEqual(consoleError.mock.calls.length, 1);
    });
  });
  describe('API token', () => {
    const TOKEN: ApiToken = {
      id: 'token1',
      name: 'script',
      userId: FAKE_USER.id,
      prefix: 'oibus_secret',
      scopes: ['read:config'],
      expiresAt: null,
      lastUsedAt: null,
      lastUsedAddress: null,
      createdBy: FAKE_USER.id,
      updatedBy: FAKE_USER.id,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z'
    };
    const authorization = bearerHeader('oibus_secret');

    beforeEach(() => {
      apiTokenService.authenticate.mock.mockImplementation(() => ({ token: TOKEN, user: FAKE_USER }));
    });

    it('should authenticate the user of the token, and audit the request with the token', async () => {
      let auditedToken: string | null = null;
      mockNext.mock.mockImplementation(() => {
        auditedToken = currentApiTokenName(FAKE_USER.id);
      });

      const { req } = await run('/api/scan-modes', { authorization });

      assert.deepStrictEqual(apiTokenService.authenticate.mock.calls[0].arguments, ['oibus_secret', '1.2.3.4']);
      assert.strictEqual(mockNext.mock.calls.length, 1);
      assert.deepStrictEqual(req.user, { id: 'u1', login: 'alice' });
      assert.strictEqual(req.sessionId, null);
      assert.deepStrictEqual(req.apiTokenScopes, ['read:config']);
      assert.strictEqual(auditedToken, 'script');
      assert.strictEqual(currentApiTokenName(FAKE_USER.id), null);
      assert.strictEqual(userService.verifyPassword.mock.calls.length, 0);
    });

    it('should refuse an unknown, revoked or expired token without asking for a password', async () => {
      apiTokenService.authenticate.mock.mockImplementation(() => null);

      const { res } = await run('/api/scan-modes', { authorization });

      assert.strictEqual(mockNext.mock.calls.length, 0);
      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
      assert.deepStrictEqual(res.json.mock.calls[0].arguments[0], { error: 'Invalid or expired API token', status: 401 });
      assert.deepStrictEqual(res.set.mock.calls[0].arguments, ['WWW-Authenticate', 'Bearer realm="OIBus", error="invalid_token"']);
    });

    it('should refuse a token on the internal API', async () => {
      const { res } = await run('/internal/api/users/current-user', { authorization });

      assert.strictEqual(mockNext.mock.calls.length, 0);
      assert.strictEqual(res.status.mock.calls[0].arguments[0], 403);
      assert.deepStrictEqual(res.json.mock.calls[0].arguments[0], {
        error: 'API tokens are only accepted on the public API (/api)',
        status: 403
      });
    });

    it('should recognize the public and internal APIs whatever the case of the path', async () => {
      await run('/API/Scan-Modes', { authorization });
      assert.strictEqual(mockNext.mock.calls.length, 1);

      const { res } = await run('/INTERNAL/API/users/current-user', { authorization });
      assert.strictEqual(mockNext.mock.calls.length, 1);
      assert.strictEqual(res.status.mock.calls[0].arguments[0], 403);
    });

    it('should leave the scopes of the endpoint to be checked by its route', async () => {
      const { req } = await run('/api/scan-modes', { authorization }, undefined, {}, 'POST');

      assert.strictEqual(mockNext.mock.calls.length, 1);
      assert.deepStrictEqual(req.apiTokenScopes, ['read:config']);
    });

    it('should refuse the token of a user who must change their password', async () => {
      apiTokenService.authenticate.mock.mockImplementation(() => ({ token: TOKEN, user: { ...FAKE_USER, mustChangePassword: true } }));

      const { res } = await run('/api/engine/info', { authorization });

      assert.strictEqual(mockNext.mock.calls.length, 0);
      assert.strictEqual(res.status.mock.calls[0].arguments[0], 403);
    });

    it('should leave the other bearer tokens to the sessions of the web UI', async () => {
      await run('/api/scan-modes', { authorization: bearerHeader('eyJhbGciOiJIUzI1NiJ9.invalid') });

      assert.strictEqual(apiTokenService.authenticate.mock.calls.length, 0);
      assert.strictEqual(userSessionService.authenticate.mock.calls.length, 1);
    });
  });
});
