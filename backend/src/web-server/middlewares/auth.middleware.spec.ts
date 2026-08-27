import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import { authMiddleware, UNKNOWN_LOGIN_HASH } from './auth.middleware';
import AuthenticationLimiter from './authentication-limiter';
import UserServiceMock from '../../tests/__mocks__/service/user-service.mock';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import OibusServiceMock from '../../tests/__mocks__/service/oibus-service.mock';
import type UserService from '../../service/user.service';
import type EncryptionService from '../../service/encryption.service';
import type OIBusService from '../../service/oibus.service';
import type { User } from '../../model/user.model';
import type { EngineSettings } from '../../model/engine.model';

const basicAuthHeader = (user: string, pass: string) => 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
const bearerHeader = (token: string) => `Bearer ${token}`;

const makeRes = () => {
  const res = {
    set: mock.fn(),
    status: mock.fn(),
    json: mock.fn(),
    removeHeader: mock.fn()
  } as Record<string, ReturnType<typeof mock.fn>>;
  res.status = mock.fn(() => res);
  return res;
};

const makeReq = (path: string, headers: Record<string, string> = {}, query: Record<string, string> = {}) => ({
  path,
  url: path,
  headers,
  query
});

const FAKE_USER: User = { id: 'u1', login: 'alice' } as unknown as User;
const HASHED = '$argon2id$hashed';

describe('authMiddleware', () => {
  let userService: UserServiceMock;
  let encryptionService: EncryptionServiceMock;
  let oIBusService: OibusServiceMock;
  let authenticationLimiter: AuthenticationLimiter;
  let mockNext: ReturnType<typeof mock.fn>;

  beforeEach(() => {
    userService = new UserServiceMock();
    encryptionService = new EncryptionServiceMock();
    oIBusService = new OibusServiceMock();
    oIBusService.getEngineSettings = mock.fn(() => ({ webServer: { authTokenDuration: '7d' } }) as EngineSettings);
    authenticationLimiter = new AuthenticationLimiter();
    mockNext = mock.fn();
  });

  afterEach(() => {
    mock.restoreAll();
  });

  type LooseMiddleware = (req: unknown, res: unknown, next: unknown) => Promise<void>;
  const buildMiddleware = () =>
    authMiddleware(
      userService as unknown as UserService,
      encryptionService as unknown as EncryptionService,
      oIBusService as unknown as OIBusService,
      authenticationLimiter
    ) as LooseMiddleware;

  describe('Basic Auth', () => {
    it('should call next() and set req.user on valid credentials', async () => {
      userService.getHashedPasswordByLogin = mock.fn(() => HASHED);
      userService.findByLogin = mock.fn(() => FAKE_USER);
      mock.method(argon2, 'verify', async () => true);

      const req = makeReq('/api/data', { authorization: basicAuthHeader('alice', 'secret') });
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(mockNext.mock.calls.length, 1);
      assert.deepStrictEqual((req as Record<string, unknown>).user, { id: 'u1', login: 'alice' });
    });

    it('should return 401 when basic-auth cannot parse the header', async () => {
      const req = makeReq('/api/data', { authorization: 'Basic ' });
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(mockNext.mock.calls.length, 0);
      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
    });

    it('should return 401 when user is not found', async () => {
      userService.getHashedPasswordByLogin = mock.fn(() => null);
      const req = makeReq('/api/data', { authorization: basicAuthHeader('unknown', 'pass') });
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(mockNext.mock.calls.length, 0);
      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
    });

    it('should verify a password with the same parameters when the login is unknown, and always refuse it', async () => {
      const parameters = (hash: string) => hash.split('$').slice(0, 4);
      assert.deepStrictEqual(parameters(UNKNOWN_LOGIN_HASH), parameters(await argon2.hash('password')));
      assert.strictEqual(await argon2.verify(UNKNOWN_LOGIN_HASH, 'password'), false);

      userService.getHashedPasswordByLogin = mock.fn(() => null);
      const verifyMock = mock.method(argon2, 'verify', async () => true);
      const res = makeRes();
      await buildMiddleware()(makeReq('/api/data', { authorization: basicAuthHeader('unknown', 'pass') }), res, mockNext);

      assert.deepStrictEqual(verifyMock.mock.calls[0].arguments, [UNKNOWN_LOGIN_HASH, 'pass']);
      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });

    it('should return 401 when password is wrong', async () => {
      userService.getHashedPasswordByLogin = mock.fn(() => HASHED);
      mock.method(argon2, 'verify', async () => false);
      const req = makeReq('/api/data', { authorization: basicAuthHeader('alice', 'wrong') });
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(mockNext.mock.calls.length, 0);
      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
    });

    it('should return JWT token for valid credentials on /api/users/authentication', async () => {
      userService.getHashedPasswordByLogin = mock.fn(() => HASHED);
      mock.method(argon2, 'verify', async () => true);
      const signMock = mock.method(jwt, 'sign', () => 'fake-jwt-token');
      encryptionService.getPrivateKey = mock.fn(async () => 'privateKey');

      const req = makeReq('/api/users/authentication', { authorization: basicAuthHeader('alice', 'secret') });
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 200);
      assert.deepStrictEqual(res.json.mock.calls[0].arguments[0], { access_token: 'fake-jwt-token' });
      assert.strictEqual(mockNext.mock.calls.length, 0);
      assert.strictEqual((signMock.mock.calls[0].arguments[2] as { expiresIn: string }).expiresIn, '7d');
    });

    it('should sign the token with a lifetime derived from the configured authTokenDuration', async () => {
      userService.getHashedPasswordByLogin = mock.fn(() => HASHED);
      mock.method(argon2, 'verify', async () => true);
      const signMock = mock.method(jwt, 'sign', () => 'fake-jwt-token');
      encryptionService.getPrivateKey = mock.fn(async () => 'privateKey');
      oIBusService.getEngineSettings = mock.fn(() => ({ webServer: { authTokenDuration: '1h' } }) as EngineSettings);

      const req = makeReq('/api/users/authentication', { authorization: basicAuthHeader('alice', 'secret') });
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual((signMock.mock.calls[0].arguments[2] as { expiresIn: string }).expiresIn, '1h');
    });

    it('should return user for valid credentials on /api/users/current-user', async () => {
      userService.getHashedPasswordByLogin = mock.fn(() => HASHED);
      userService.findByLogin = mock.fn(() => FAKE_USER);
      mock.method(argon2, 'verify', async () => true);

      const req = makeReq('/api/users/current-user', { authorization: basicAuthHeader('alice', 'secret') });
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 200);
      assert.deepStrictEqual(res.json.mock.calls[0].arguments[0], FAKE_USER);
    });

    it('should return 404 when user not found on /api/users/current-user', async () => {
      userService.getHashedPasswordByLogin = mock.fn(() => HASHED);
      userService.findByLogin = mock.fn(() => null as unknown as User);
      mock.method(argon2, 'verify', async () => true);

      const req = makeReq('/api/users/current-user', { authorization: basicAuthHeader('alice', 'secret') });
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 404);
    });

    it('should use 403 and no WWW-Authenticate on /api/users/authentication failure', async () => {
      userService.getHashedPasswordByLogin = mock.fn(() => null);
      const req = makeReq('/api/users/authentication', { authorization: basicAuthHeader('alice', 'secret') });
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 403);
      assert.strictEqual(res.removeHeader.mock.calls.length, 1);
    });
  });

  describe('Limit on the failed authentications', () => {
    const attempt = async (path: string, login: string, password: string, ip = '10.0.0.1') => {
      const res = makeRes();
      await buildMiddleware()({ ...makeReq(path, { authorization: basicAuthHeader(login, password) }), ip }, res, mockNext);
      return res;
    };
    const statuses = (responses: Array<ReturnType<typeof makeRes>>) => responses.map(res => res.status.mock.calls[0]?.arguments[0]);
    let verifyMock: ReturnType<typeof mock.fn>;

    beforeEach(() => {
      userService.getHashedPasswordByLogin = mock.fn((login: string) => (login === 'alice' ? HASHED : null));
      userService.findByLogin = mock.fn(() => FAKE_USER);
      encryptionService.getPrivateKey = mock.fn(async () => 'privateKey');
      mock.method(jwt, 'sign', () => 'fake-jwt-token');
      verifyMock = mock.method(argon2, 'verify', async (_hash: string, password: string) => {
        await new Promise(resolve => setImmediate(resolve));
        return password === 'secret';
      }) as unknown as ReturnType<typeof mock.fn>;
    });

    it('should check only 10 of many parallel wrong passwords, on any route', async () => {
      const responses = await Promise.all([
        ...Array.from({ length: 20 }, (_, i) => attempt('/api/users/authentication', 'alice', `wrong${i}`)),
        ...Array.from({ length: 20 }, (_, i) => attempt('/api/data', 'alice', `wrong${i}`))
      ]);

      assert.strictEqual(verifyMock.mock.calls.length, 10);
      assert.strictEqual(statuses(responses).filter(status => status === 403).length, 10);
      assert.strictEqual(statuses(responses).filter(status => status === 429).length, 30);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });

    it('should answer 429 with Retry-After once blocked, without checking the password', async () => {
      for (let i = 0; i < 10; i++) {
        await attempt('/api/data', 'alice', 'wrong');
      }
      verifyMock.mock.resetCalls();

      const res = await attempt('/api/users/authentication', 'alice', 'secret');
      assert.deepStrictEqual(statuses([res]), [429]);
      const [header, value] = res.set.mock.calls[0].arguments as [string, string];
      assert.strictEqual(header, 'Retry-After');
      assert.ok(Number(value) > 0 && Number(value) <= 900);
      assert.strictEqual((res.json.mock.calls[0].arguments[0] as { status: number }).status, 429);
      assert.strictEqual(verifyMock.mock.calls.length, 0);
      // Another address is not blocked
      assert.deepStrictEqual(statuses([await attempt('/api/users/authentication', 'alice', 'secret', '10.0.0.2')]), [200]);
    });

    it('should accept any number of parallel valid requests', async () => {
      await Promise.all(Array.from({ length: 200 }, () => attempt('/api/data', 'alice', 'secret')));
      assert.strictEqual(mockNext.mock.calls.length, 200);
    });

    it('should not limit the bearer tokens of a blocked address', async () => {
      await Promise.all(Array.from({ length: 10 }, () => attempt('/api/data', 'alice', 'wrong')));
      mock.method(jwt, 'verify', () => ({ login: 'alice', password: HASHED }));

      const req = { ...makeReq('/api/data', { authorization: bearerHeader('valid-token') }), ip: '10.0.0.1' };
      await buildMiddleware()(req, makeRes(), mockNext);
      assert.strictEqual(mockNext.mock.calls.length, 1);
    });
  });

  describe('Bearer Token Auth', () => {
    it('should call next() with valid bearer token', async () => {
      userService.getHashedPasswordByLogin = mock.fn(() => HASHED);
      userService.findByLogin = mock.fn(() => FAKE_USER);
      mock.method(jwt, 'verify', () => ({ login: 'alice', password: HASHED }));

      const req = makeReq('/api/data', { authorization: bearerHeader('valid-token') });
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(mockNext.mock.calls.length, 1);
    });

    it('should return 403 when jwt.verify throws', async () => {
      mock.method(jwt, 'verify', () => {
        throw new Error('invalid token');
      });

      const req = makeReq('/api/data', { authorization: bearerHeader('bad-token') });
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 403);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });

    it('should return 401 when token payload has no login', async () => {
      mock.method(jwt, 'verify', () => ({ sub: 'no-login' }));

      const req = makeReq('/api/data', { authorization: bearerHeader('token') });
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
    });

    it('should return 401 when hashed password does not match token', async () => {
      userService.getHashedPasswordByLogin = mock.fn(() => 'different-hash');
      mock.method(jwt, 'verify', () => ({ login: 'alice', password: HASHED }));

      const req = makeReq('/api/data', { authorization: bearerHeader('token') });
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
    });

    it('should return 401 when user not found via bearer token', async () => {
      userService.getHashedPasswordByLogin = mock.fn(() => null);
      mock.method(jwt, 'verify', () => ({ login: 'alice', password: HASHED }));

      const req = makeReq('/api/data', { authorization: bearerHeader('token') });
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
    });
  });

  describe('Query string token', () => {
    it('should not authenticate a token passed in the query string', async () => {
      const verifySpy = mock.method(jwt, 'verify', () => ({ login: 'alice', password: HASHED }));

      const req = { ...makeReq('/api/engine/metrics'), url: '/api/engine/metrics?token=abc', query: { token: 'abc' } };
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
      assert.strictEqual(verifySpy.mock.calls.length, 0);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });

    it('should return 401 when SSE token password does not match the stored hashed password', async () => {
      userService.getHashedPasswordByLogin = mock.fn(() => HASHED);
      mock.method(jwt, 'verify', () => ({ login: 'alice', password: 'a-different-hash' }));

      const req = { ...makeReq('/sse/engine'), url: '/sse/engine?token=abc', query: { token: 'abc' } };
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });

    it('should return 401 when SSE token user has no stored hashed password', async () => {
      userService.getHashedPasswordByLogin = mock.fn((_login: string) => null);
      mock.method(jwt, 'verify', () => ({ login: 'alice', password: HASHED }));

      const req = { ...makeReq('/sse/engine'), url: '/sse/engine?token=abc', query: { token: 'abc' } };
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });
  });

  describe('No auth provided', () => {
    it('should return 401 when no authorization header is present', async () => {
      const req = makeReq('/api/data');
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });
  });

  describe('Unexpected errors', () => {
    it('should return 500 when an unexpected exception is thrown', async () => {
      const consoleError = mock.method(console, 'error', () => undefined);
      userService.getHashedPasswordByLogin = mock.fn(() => {
        throw new Error('db error');
      });
      const req = makeReq('/api/data', { authorization: basicAuthHeader('alice', 'secret') });
      const res = makeRes();
      await buildMiddleware()(req, res, mockNext);

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 500);
      assert.strictEqual(mockNext.mock.calls.length, 0);
      assert.strictEqual(consoleError.mock.calls.length, 1);
    });
  });
});
