import assert from 'node:assert/strict';
import crypto, { type KeyObject } from 'node:crypto';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import jwt from 'jsonwebtoken';

import { NotFoundError } from '../model/types';
import type { User } from '../model/user.model';
import type { UserSession, UserSessionCommand } from '../model/user-session.model';
import type UserRepository from '../repository/config/user.repository';
import type UserSessionRepository from '../repository/config/user-session.repository';
import testData from '../tests/utils/test-data';
import type { Mocked } from '../tests/utils/test-utils';
import { createMock } from '../tests/utils/test-utils';
import { encryptionService } from './encryption.service';
import UserSessionService, { durationToMs, passwordFingerprint, toUserSessionDTO } from './user-session.service';

const USER: User = { ...testData.users.list[0], id: 'user1', login: 'alice' };
const HASHED = '$argon2id$hashed';
const NOW = new Date('2026-12-14T10:00:00.000Z').getTime();

const session = (overrides: Partial<UserSession> = {}): UserSession => ({
  id: 'session1',
  userId: USER.id,
  passwordFingerprint: passwordFingerprint(HASHED),
  userAgent: 'Firefox',
  createdAt: '2026-12-14T08:00:00.000Z',
  expiresAt: '2026-12-21T08:00:00.000Z',
  lastUsedAt: '2026-12-14T09:59:30.000Z',
  lastUsedAddress: '1.2.3.4',
  ...overrides
});

describe('UserSessionService', () => {
  let service: UserSessionService;
  let userSessionRepository: Mocked<UserSessionRepository>;
  let userRepository: Mocked<UserRepository>;
  let tokenSecret: KeyObject;

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: NOW });
    tokenSecret = crypto.createSecretKey(crypto.randomBytes(32));
    mock.method(encryptionService, 'getTokenSecret', () => tokenSecret);
    userSessionRepository = createMock<UserSessionRepository>({
      create: mock.fn((command: UserSessionCommand) => session({ id: 'new-session', expiresAt: command.expiresAt })),
      findById: mock.fn(() => session())
    });
    userRepository = createMock<UserRepository>({
      findById: mock.fn(() => USER),
      getHashedPasswordByLogin: mock.fn(() => HASHED)
    });
    service = new UserSessionService(userSessionRepository, userRepository);
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should convert the durations of the authentication tokens', () => {
    assert.strictEqual(durationToMs('1h'), 3_600_000);
    assert.strictEqual(durationToMs('30d'), 30 * 86_400_000);
    assert.strictEqual(durationToMs('90m' as '1h'), null);
  });

  describe('start()', () => {
    it('should start a session with the fingerprint of the password, and sign a token carrying its id only', () => {
      const { session: started, token } = service.start(USER, '1.2.3.4', 'Firefox', '7d');

      assert.strictEqual(started.id, 'new-session');
      assert.deepStrictEqual(userSessionRepository.create.mock.calls[0].arguments, [
        {
          userId: USER.id,
          passwordFingerprint: crypto.createHash('sha256').update(HASHED).digest('base64url'),
          userAgent: 'Firefox',
          expiresAt: '2026-12-21T10:00:00.000Z',
          address: '1.2.3.4'
        }
      ]);
      const [header, payload] = token
        .split('.')
        .slice(0, 2)
        .map(part => JSON.parse(Buffer.from(part, 'base64url').toString()));
      assert.strictEqual(header.alg, 'HS256');
      assert.deepStrictEqual(payload, { exp: NOW / 1000 + 7 * 86_400, iat: NOW / 1000, iss: 'oibus', jti: 'new-session' });
    });

    it('should purge the expired sessions', () => {
      service.start(USER, null, null, '1h');

      assert.deepStrictEqual(userSessionRepository.deleteExpired.mock.calls[0].arguments, ['2026-12-14T10:00:00.000Z']);
    });

    it('should start a session of the default duration when the one of the settings is invalid', () => {
      const warn = mock.method(console, 'warn', () => undefined);

      service.start(USER, null, null, '90m' as '1h');

      assert.strictEqual(userSessionRepository.create.mock.calls[0].arguments[0].expiresAt, '2026-12-21T10:00:00.000Z');
      assert.deepStrictEqual(warn.mock.calls[0].arguments, ['Invalid authentication token duration "90m": the session lasts 7d']);
    });

    it('should keep the beginning of a long description of the browser', () => {
      service.start(USER, null, 'x'.repeat(600), '1h');

      assert.strictEqual(userSessionRepository.create.mock.calls[0].arguments[0].userAgent, 'x'.repeat(512));
    });

    it('should start a session without a description of the browser', () => {
      service.start(USER, null, null, '1h');

      assert.strictEqual(userSessionRepository.create.mock.calls[0].arguments[0].userAgent, null);
    });

    it('should not start a session for an unknown user', () => {
      userRepository.getHashedPasswordByLogin.mock.mockImplementation(() => null);

      assert.throws(() => service.start(USER, null, null, '1h'), NotFoundError);
      assert.strictEqual(userSessionRepository.create.mock.calls.length, 0);
    });
  });

  describe('authenticate()', () => {
    const token = (payload: object = { jti: 'session1' }, secret: KeyObject | string = tokenSecret) =>
      jwt.sign(payload, secret, { algorithm: 'HS256', issuer: 'oibus', expiresIn: '1h' });

    it('should authenticate the token of a session, recording its use once a minute', () => {
      assert.deepStrictEqual(service.authenticate(token(), '1.2.3.4'), { session: session(), user: USER });
      assert.deepStrictEqual(userSessionRepository.findById.mock.calls[0].arguments, ['session1']);
      assert.strictEqual(userSessionRepository.recordUse.mock.calls.length, 0);

      userSessionRepository.findById.mock.mockImplementation(() => session({ lastUsedAt: '2026-12-14T09:59:00.000Z' }));
      service.authenticate(token(), '1.2.3.4');
      assert.deepStrictEqual(userSessionRepository.recordUse.mock.calls[0].arguments, ['session1', '2026-12-14T10:00:00.000Z', '1.2.3.4']);
    });

    it('should record the use of a session from another address, or used for the first time', () => {
      service.authenticate(token(), '5.6.7.8');
      userSessionRepository.findById.mock.mockImplementation(() => session({ lastUsedAt: null }));
      service.authenticate(token(), '1.2.3.4');

      assert.deepStrictEqual(
        userSessionRepository.recordUse.mock.calls.map(call => call.arguments),
        [
          ['session1', '2026-12-14T10:00:00.000Z', '5.6.7.8'],
          ['session1', '2026-12-14T10:00:00.000Z', '1.2.3.4']
        ]
      );
    });

    it('should refuse a token signed with another secret, with another algorithm, or without a session', () => {
      const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

      assert.strictEqual(service.authenticate(token({ jti: 'session1' }, 'another secret'), null), null);
      assert.strictEqual(
        service.authenticate(jwt.sign({ jti: 'session1' }, privateKey, { algorithm: 'RS256', issuer: 'oibus' }), null),
        null
      );
      assert.strictEqual(service.authenticate(token({ login: 'alice', passwordFingerprint: passwordFingerprint(HASHED) }), null), null);
      assert.strictEqual(service.authenticate('not a token', null), null);
      assert.strictEqual(userSessionRepository.findById.mock.calls.length, 0);
    });

    it('should refuse the token of a session ended, or expired', () => {
      userSessionRepository.findById.mock.mockImplementationOnce(() => null);
      assert.strictEqual(service.authenticate(token(), null), null);

      userSessionRepository.findById.mock.mockImplementationOnce(() => session({ expiresAt: '2026-12-14T10:00:00.000Z' }));
      assert.strictEqual(service.authenticate(token(), null), null);
    });

    it('should refuse the token of a session whose user is gone, or changed their password', () => {
      userRepository.findById.mock.mockImplementationOnce(() => null);
      assert.strictEqual(service.authenticate(token(), null), null);

      userRepository.getHashedPasswordByLogin.mock.mockImplementation(() => '$argon2id$new-hash');
      assert.strictEqual(service.authenticate(token(), null), null);

      userRepository.getHashedPasswordByLogin.mock.mockImplementation(() => null);
      assert.strictEqual(service.authenticate(token(), null), null);
      assert.strictEqual(userSessionRepository.recordUse.mock.calls.length, 0);
    });
  });

  describe('list()', () => {
    it('should list the active sessions, removing those which ended by themselves', () => {
      userSessionRepository.findAll.mock.mockImplementation(() => [session()]);

      assert.deepStrictEqual(service.list(USER.id), [session()]);
      assert.deepStrictEqual(userSessionRepository.findAll.mock.calls[0].arguments, [USER.id]);
      assert.strictEqual(service.list(null).length, 1);
      assert.deepStrictEqual(userSessionRepository.findAll.mock.calls[1].arguments, [null]);

      const [now, isValid] = userSessionRepository.deleteEnded.mock.calls[0].arguments;
      assert.strictEqual(now, '2026-12-14T10:00:00.000Z');
      assert.strictEqual(isValid(session()), true);
      assert.strictEqual(isValid(session({ passwordFingerprint: 'before the password change' })), false);
      userRepository.findById.mock.mockImplementation(() => null);
      assert.strictEqual(isValid(session()), false);
    });
  });

  describe('end()', () => {
    it('should end a session, recorded with the user ending it', () => {
      service.end('session1', 'admin');

      assert.deepStrictEqual(userSessionRepository.delete.mock.calls[0].arguments, ['session1', 'admin']);
    });

    it('should not end an unknown session', () => {
      userSessionRepository.findById.mock.mockImplementation(() => null);

      assert.throws(() => service.end('unknown', 'admin'), new NotFoundError('Session "unknown" not found'));
      assert.strictEqual(userSessionRepository.delete.mock.calls.length, 0);
    });
  });

  it('should map a session to its DTO, telling the session of the request', () => {
    const getUserInfo = (id: string) => ({ id, friendlyName: 'Alice' });

    assert.deepStrictEqual(toUserSessionDTO(session(), 'session1', getUserInfo), {
      id: 'session1',
      user: { id: USER.id, friendlyName: 'Alice' },
      current: true,
      userAgent: 'Firefox',
      createdAt: '2026-12-14T08:00:00.000Z',
      expiresAt: '2026-12-21T08:00:00.000Z',
      lastUsedAt: '2026-12-14T09:59:30.000Z',
      lastUsedAddress: '1.2.3.4'
    });
    assert.strictEqual(toUserSessionDTO(session(), null, getUserInfo).current, false);
  });
});
