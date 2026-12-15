import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import type { ApiTokenCommandDTO } from '../../shared/model/internal/api-token.model';

import type { ApiToken } from '../model/api-token.model';
import { NotFoundError, OIBusValidationError } from '../model/types';
import type ApiTokenRepository from '../repository/config/api-token.repository';
import type UserRepository from '../repository/config/user.repository';
import testData from '../tests/utils/test-data';
import { createMock, type Mocked } from '../tests/utils/test-utils';
import type JoiValidator from '../web-server/controllers/validators/joi.validator';
import { apiTokenSchema } from '../web-server/controllers/validators/oibus-validation-schema';
import ApiTokenService, { toApiTokenDTO } from './api-token.service';

const NOW = new Date('2026-12-09T10:00:00.000Z').getTime();
const SECRET = 'oibus_secret';
const SECRET_HASH = crypto.createHash('sha256').update(SECRET).digest('hex');
const user = testData.users.list[0];

const token: ApiToken = {
  id: 'token1',
  name: 'script',
  userId: user.id,
  prefix: 'oibus_secret',
  scopes: ['read:config'],
  expiresAt: '2027-01-01T00:00:00.000Z',
  lastUsedAt: null,
  lastUsedAddress: null,
  createdBy: user.id,
  updatedBy: user.id,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z'
};

describe('ApiTokenService', () => {
  let validator: Mocked<JoiValidator>;
  let apiTokenRepository: Mocked<ApiTokenRepository>;
  let userRepository: Mocked<UserRepository>;
  let service: ApiTokenService;

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: NOW });
    validator = createMock<JoiValidator>();
    apiTokenRepository = createMock<ApiTokenRepository>({
      findAllByUser: mock.fn(() => [token]),
      create: mock.fn(() => token),
      findBySecretHash: mock.fn(() => token),
      findById: mock.fn(() => token)
    });
    userRepository = createMock<UserRepository>({ findById: mock.fn(() => user) });
    service = new ApiTokenService(validator, apiTokenRepository, userRepository);
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should list the tokens of a user', () => {
    assert.deepStrictEqual(service.list(user.id), [token]);
    assert.deepStrictEqual(apiTokenRepository.findAllByUser.mock.calls[0].arguments, [user.id]);
  });

  describe('create()', () => {
    const command: ApiTokenCommandDTO = {
      name: ' export ',
      scopes: ['push:content', 'read:config'],
      expiresAt: '2027-03-09T00:00:00+01:00'
    };

    it('should create a token and give its secret, storing only its hash', async () => {
      const result = await service.create(command, user.id);

      assert.deepStrictEqual(validator.validate.mock.calls[0].arguments, [apiTokenSchema, command]);
      assert.strictEqual(result.token, token);
      assert.match(result.secret, /^oibus_[A-Za-z0-9_-]{43}$/);
      const [created, userId] = apiTokenRepository.create.mock.calls[0].arguments;
      assert.deepStrictEqual(created, {
        name: 'export',
        scopes: ['read:config', 'push:content'],
        expiresAt: '2027-03-08T23:00:00.000Z',
        prefix: result.secret.slice(0, 12),
        secretHash: crypto.createHash('sha256').update(result.secret).digest('hex')
      });
      assert.strictEqual(userId, user.id);
    });

    it('should create a token that never expires', async () => {
      await service.create({ ...command, expiresAt: null }, user.id);

      assert.strictEqual(apiTokenRepository.create.mock.calls[0].arguments[0].expiresAt, null);
    });

    it('should give a different secret to each token', async () => {
      const first = await service.create(command, user.id);
      const second = await service.create(command, user.id);

      assert.notStrictEqual(first.secret, second.secret);
    });

    it('should refuse an expiry date in the past', async () => {
      await assert.rejects(
        service.create({ ...command, expiresAt: '2026-12-09T10:00:00.000Z' }, user.id),
        new OIBusValidationError('The expiry date of the API token must be in the future')
      );
      assert.strictEqual(apiTokenRepository.create.mock.calls.length, 0);
    });

    it('should refuse a name the user already gave to a token', async () => {
      await assert.rejects(
        service.create({ ...command, name: 'script ' }, user.id),
        new OIBusValidationError('An API token named "script" already exists')
      );
      assert.strictEqual(apiTokenRepository.create.mock.calls.length, 0);
    });
  });

  describe('delete()', () => {
    it('should revoke a token of the user', () => {
      service.delete('token1', user.id);

      assert.deepStrictEqual(apiTokenRepository.delete.mock.calls[0].arguments, ['token1', user.id]);
    });

    it('should not revoke an unknown token or the token of another user', () => {
      assert.throws(() => service.delete('token1', 'other user'), new NotFoundError('API token "token1" not found'));
      apiTokenRepository.findById.mock.mockImplementationOnce(() => null);
      assert.throws(() => service.delete('unknown', user.id), new NotFoundError('API token "unknown" not found'));
      assert.strictEqual(apiTokenRepository.delete.mock.calls.length, 0);
    });
  });

  describe('authenticate()', () => {
    it('should find the token of a secret and its user, and record its use', () => {
      assert.deepStrictEqual(service.authenticate(SECRET, '192.168.1.10'), { token, user });

      assert.deepStrictEqual(apiTokenRepository.findBySecretHash.mock.calls[0].arguments, [SECRET_HASH]);
      assert.deepStrictEqual(apiTokenRepository.recordUse.mock.calls[0].arguments, ['token1', '2026-12-09T10:00:00.000Z', '192.168.1.10']);
    });

    it('should record the use of a token once a minute at most from the same address', () => {
      const used = { ...token, lastUsedAt: '2026-12-09T09:59:30.000Z', lastUsedAddress: '192.168.1.10' };
      apiTokenRepository.findBySecretHash.mock.mockImplementation(() => used);

      service.authenticate(SECRET, '192.168.1.10');
      assert.strictEqual(apiTokenRepository.recordUse.mock.calls.length, 0);

      service.authenticate(SECRET, '192.168.1.11');
      assert.strictEqual(apiTokenRepository.recordUse.mock.calls.length, 1);

      mock.timers.tick(30_000);
      service.authenticate(SECRET, '192.168.1.10');
      assert.strictEqual(apiTokenRepository.recordUse.mock.calls.length, 2);
    });

    it('should accept a token that never expires', () => {
      const unlimited = { ...token, expiresAt: null };
      apiTokenRepository.findBySecretHash.mock.mockImplementation(() => unlimited);

      assert.deepStrictEqual(service.authenticate(SECRET, null), { token: unlimited, user });
    });

    it('should refuse a secret that is not the one of a token', () => {
      assert.strictEqual(service.authenticate('eyJhbGciOiJIUzI1NiJ9', null), null);
      assert.strictEqual(apiTokenRepository.findBySecretHash.mock.calls.length, 0);

      apiTokenRepository.findBySecretHash.mock.mockImplementation(() => null);
      assert.strictEqual(service.authenticate(SECRET, null), null);
    });

    it('should refuse an expired token', () => {
      apiTokenRepository.findBySecretHash.mock.mockImplementation(() => ({ ...token, expiresAt: '2026-12-09T10:00:00.000Z' }));

      assert.strictEqual(service.authenticate(SECRET, null), null);
      assert.strictEqual(apiTokenRepository.recordUse.mock.calls.length, 0);
    });

    it('should refuse the token of a user who no longer exists', () => {
      userRepository.findById.mock.mockImplementation(() => null);

      assert.strictEqual(service.authenticate(SECRET, null), null);
    });
  });

  it('should map a token to its DTO', () => {
    assert.deepStrictEqual(toApiTokenDTO({ ...token, lastUsedAt: '2026-12-09T10:00:00.000Z', lastUsedAddress: '::1' }), {
      id: 'token1',
      name: 'script',
      prefix: 'oibus_secret',
      scopes: ['read:config'],
      expiresAt: '2027-01-01T00:00:00.000Z',
      lastUsedAt: '2026-12-09T10:00:00.000Z',
      lastUsedAddress: '::1',
      createdAt: '2026-12-01T00:00:00.000Z'
    });
  });
});
