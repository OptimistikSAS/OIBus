import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, it, type Mock, mock } from 'node:test';

import argon2 from 'argon2';
import type { NextFunction, Response } from 'express';
import jwt from 'jsonwebtoken';

import type { EngineSettings } from '../../model/engine.model';
import type { User } from '../../model/user.model';
import type EncryptionService from '../../service/encryption.service';
import type OIBusService from '../../service/oibus.service';
import type UserService from '../../service/user.service';
import testData from '../../tests/utils/test-data';
import { createMock, Mocked } from '../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../express';
import { authMiddleware, passwordFingerprint } from './auth.middleware';

const basicAuthHeader = (user: string, pass: string) => 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
const bearerHeader = (token: string) => `Bearer ${token}`;

const FAKE_USER: User = { ...testData.users.list[0], id: 'u1', login: 'alice' };
const HASHED = '$argon2id$hashed';
const FINGERPRINT = passwordFingerprint(HASHED);

describe('authMiddleware', () => {
  let userService: Mocked<UserService>;
  let encryptionService: Mocked<EncryptionService>;
  let oIBusService: Mocked<OIBusService>;
  let mockNext: Mock<NextFunction>;

  beforeEach(() => {
    userService = createMock<UserService>();
    encryptionService = createMock<EncryptionService>({ getPrivateKey: async () => 'privateKey' });
    oIBusService = createMock<OIBusService>({ getEngineSettings: () => ({ webServer: { authTokenDuration: '7d' } }) as EngineSettings });
    mockNext = mock.fn();
  });

  afterEach(() => {
    mock.restoreAll();
  });

  /** Runs the middleware on a request to `path` and returns the request and the response */
  const run = async (path: string, headers: Record<string, string> = {}, url = path, query: Record<string, string> = {}) => {
    const req = createMock<CustomExpressRequest>({ path, url, headers, query });
    const res = createMock<Response>();
    res.status.mock.mockImplementation(() => res);
    await authMiddleware(userService, encryptionService, oIBusService)(req, res, mockNext);
    return { req, res };
  };

  describe('Basic Auth', () => {
    it('should call next() and set req.user on valid credentials', async () => {
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => HASHED);
      userService.findByLogin.mock.mockImplementation(() => FAKE_USER);
      mock.method(argon2, 'verify', async () => true);

      const { req } = await run('/api/data', { authorization: basicAuthHeader('alice', 'secret') });

      assert.strictEqual(mockNext.mock.calls.length, 1);
      assert.deepStrictEqual(req.user, { id: 'u1', login: 'alice' });
    });

    it('should return 401 when basic-auth cannot parse the header', async () => {
      const { res } = await run('/api/data', { authorization: 'Basic ' });

      assert.strictEqual(mockNext.mock.calls.length, 0);
      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
    });

    it('should return 401 when user is not found', async () => {
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => null);

      const { res } = await run('/api/data', { authorization: basicAuthHeader('unknown', 'pass') });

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
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => HASHED);
      mock.method(argon2, 'verify', async () => false);

      const { res } = await run('/api/data', { authorization: basicAuthHeader('alice', 'wrong') });

      assert.strictEqual(mockNext.mock.calls.length, 0);
      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
    });

    it('should return JWT token for valid credentials on /api/users/authentication', async () => {
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => HASHED);
      mock.method(argon2, 'verify', async () => true);
      const signMock = mock.method(jwt, 'sign', () => 'fake-jwt-token');

      const { res } = await run('/api/users/authentication', { authorization: basicAuthHeader('alice', 'secret') });

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 200);
      assert.deepStrictEqual(res.json.mock.calls[0].arguments[0], { access_token: 'fake-jwt-token' });
      assert.strictEqual(mockNext.mock.calls.length, 0);
      assert.strictEqual((signMock.mock.calls[0].arguments[2] as { expiresIn: string }).expiresIn, '7d');
    });

    it('should sign a fingerprint of the password hash, not the hash itself', async () => {
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => HASHED);
      mock.method(argon2, 'verify', async () => true);
      const signMock = mock.method(jwt, 'sign', () => 'fake-jwt-token');

      await run('/api/users/authentication', { authorization: basicAuthHeader('alice', 'secret') });

      assert.deepStrictEqual(signMock.mock.calls[0].arguments[0], { login: 'alice', passwordFingerprint: FINGERPRINT });
      assert.strictEqual(FINGERPRINT, crypto.createHash('sha256').update(HASHED).digest('base64url'));
    });

    it('should sign the token with a lifetime derived from the configured authTokenDuration', async () => {
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => HASHED);
      mock.method(argon2, 'verify', async () => true);
      const signMock = mock.method(jwt, 'sign', () => 'fake-jwt-token');
      oIBusService.getEngineSettings.mock.mockImplementation(() => ({ webServer: { authTokenDuration: '1h' } }) as EngineSettings);

      await run('/api/users/authentication', { authorization: basicAuthHeader('alice', 'secret') });

      assert.strictEqual((signMock.mock.calls[0].arguments[2] as { expiresIn: string }).expiresIn, '1h');
    });

    it('should return user for valid credentials on /api/users/current-user', async () => {
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => HASHED);
      userService.findByLogin.mock.mockImplementation(() => FAKE_USER);
      mock.method(argon2, 'verify', async () => true);

      const { res } = await run('/api/users/current-user', { authorization: basicAuthHeader('alice', 'secret') });

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 200);
      assert.deepStrictEqual(res.json.mock.calls[0].arguments[0], FAKE_USER);
    });

    it('should return 404 when user not found on /api/users/current-user', async () => {
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => HASHED);
      userService.findByLogin.mock.mockImplementation(() => null as unknown as User);
      mock.method(argon2, 'verify', async () => true);

      const { res } = await run('/api/users/current-user', { authorization: basicAuthHeader('alice', 'secret') });

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 404);
    });

    it('should use 403 and no WWW-Authenticate on /api/users/authentication failure', async () => {
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => null);

      const { res } = await run('/api/users/authentication', { authorization: basicAuthHeader('alice', 'secret') });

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
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => HASHED);
      userService.findByLogin.mock.mockImplementation(() => FAKE_USER);
      mock.method(jwt, 'verify', () => ({ login: 'alice', passwordFingerprint: FINGERPRINT }));

      await run('/api/data', { authorization: bearerHeader('valid-token') });

      assert.strictEqual(mockNext.mock.calls.length, 1);
    });

    it('should return 403 when jwt.verify throws', async () => {
      mock.method(jwt, 'verify', () => {
        throw new Error('invalid token');
      });

      const { res } = await run('/api/data', { authorization: bearerHeader('bad-token') });

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 403);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });

    it('should return 401 when token payload has no login', async () => {
      mock.method(jwt, 'verify', () => ({ sub: 'no-login' }));

      const { res } = await run('/api/data', { authorization: bearerHeader('token') });

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
    });

    it('should return 401 for a token carrying the password hash, issued before the fingerprint', async () => {
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => HASHED);
      mock.method(jwt, 'verify', () => ({ login: 'alice', password: HASHED }));

      const { res } = await run('/api/data', { authorization: bearerHeader('token') });

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });

    it('should accept the token it issued until the password changes', async () => {
      const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' }
      });
      encryptionService.getPrivateKey.mock.mockImplementation(async () => privateKey);
      encryptionService.getPublicKey.mock.mockImplementation(async () => publicKey);
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => HASHED);
      userService.findByLogin.mock.mockImplementation(() => FAKE_USER);
      mock.method(argon2, 'verify', async () => true);

      const { res } = await run('/api/users/authentication', { authorization: basicAuthHeader('alice', 'secret') });
      const token = (res.json.mock.calls[0].arguments[0] as { access_token: string }).access_token;
      assert.ok(!Buffer.from(token.split('.')[1], 'base64url').toString().includes(HASHED));

      await run('/api/data', { authorization: bearerHeader(token) });
      assert.strictEqual(mockNext.mock.calls.length, 1);

      userService.getHashedPasswordByLogin.mock.mockImplementation(() => '$argon2id$new-hash');
      const { res: afterChange } = await run('/api/data', { authorization: bearerHeader(token) });
      assert.strictEqual(afterChange.status.mock.calls[0].arguments[0], 401);
      assert.strictEqual(mockNext.mock.calls.length, 1);
    });

    it('should return 401 when hashed password does not match token', async () => {
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => 'different-hash');
      mock.method(jwt, 'verify', () => ({ login: 'alice', passwordFingerprint: FINGERPRINT }));

      const { res } = await run('/api/data', { authorization: bearerHeader('token') });

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
    });

    it('should return 401 when user not found via bearer token', async () => {
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => null);
      mock.method(jwt, 'verify', () => ({ login: 'alice', passwordFingerprint: FINGERPRINT }));

      const { res } = await run('/api/data', { authorization: bearerHeader('token') });

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
    });
  });

  describe('Query string token', () => {
    it('should not authenticate a token passed in the query string', async () => {
      const verifySpy = mock.method(jwt, 'verify', () => ({ login: 'alice', passwordFingerprint: FINGERPRINT }));

      const { res } = await run('/api/engine/metrics', {}, '/api/engine/metrics?token=abc', { token: 'abc' });

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
      assert.strictEqual(verifySpy.mock.calls.length, 0);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });
  });

  describe('No auth provided', () => {
    it('should return 401 when no authorization header is present', async () => {
      const { res } = await run('/api/data');

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 401);
      assert.strictEqual(mockNext.mock.calls.length, 0);
    });
  });

  describe('Unexpected errors', () => {
    it('should return 500 when an unexpected exception is thrown', async () => {
      const consoleError = mock.method(console, 'error', () => undefined);
      userService.getHashedPasswordByLogin.mock.mockImplementation(() => {
        throw new Error('db error');
      });

      const { res } = await run('/api/data', { authorization: basicAuthHeader('alice', 'secret') });

      assert.strictEqual(res.status.mock.calls[0].arguments[0], 500);
      assert.strictEqual(mockNext.mock.calls.length, 0);
      assert.strictEqual(consoleError.mock.calls.length, 1);
    });
  });
});
