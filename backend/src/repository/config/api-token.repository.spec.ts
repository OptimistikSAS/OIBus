import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { Database } from 'better-sqlite3';

import type { ApiTokenCommand } from '../../model/api-token.model';
import type AuditService from '../../service/audit.service';
import { emptyDatabase, initDatabase } from '../../tests/utils/database-utils';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createAuditServiceMock } from '../../tests/utils/test-utils';
import ApiTokenRepository from './api-token.repository';

const TEST_DB_PATH = 'src/tests/test-config-api-token.db';

const user1 = testData.users.list[0].id;
const user2 = testData.users.list[1].id;

const command = (name: string, secretHash: string): ApiTokenCommand => ({
  name,
  scopes: ['read:config', 'push:content'],
  expiresAt: '2027-01-01T00:00:00.000Z',
  prefix: 'oibus_abcdef',
  secretHash
});

let database: Database;
describe('ApiTokenRepository', () => {
  before(async () => {
    database = await initDatabase('config', true, TEST_DB_PATH);
  });

  after(async () => {
    database.close();
    await emptyDatabase('config', TEST_DB_PATH);
  });

  let repository: ApiTokenRepository;
  let auditService: Mocked<AuditService>;

  beforeEach(() => {
    database.prepare('DELETE FROM api_tokens;').run();
    auditService = createAuditServiceMock();
    repository = new ApiTokenRepository(database, auditService);
  });

  it('should create a token and audit it without its use', () => {
    const token = repository.create(command('script', 'hash1'), user1);

    assert.deepStrictEqual(
      { ...token, id: '', createdAt: '', updatedAt: '' },
      {
        id: '',
        name: 'script',
        userId: user1,
        prefix: 'oibus_abcdef',
        scopes: ['read:config', 'push:content'],
        expiresAt: '2027-01-01T00:00:00.000Z',
        lastUsedAt: null,
        lastUsedAddress: null,
        createdBy: user1,
        updatedBy: user1,
        createdAt: '',
        updatedAt: ''
      }
    );
    assert.ok(token.createdAt);
    assert.deepStrictEqual(
      auditService.record.mock.calls.map(call => call.arguments),
      [
        [
          'api_token',
          token.id,
          'CREATE',
          null,
          {
            name: 'script',
            userId: user1,
            prefix: 'oibus_abcdef',
            scopes: ['read:config', 'push:content'],
            expiresAt: '2027-01-01T00:00:00.000Z'
          },
          user1
        ]
      ]
    );
  });

  it('should find a token by id and by the hash of its secret', () => {
    const token = repository.create(command('script', 'hash1'), user1);

    assert.deepStrictEqual(repository.findById(token.id), token);
    assert.deepStrictEqual(repository.findBySecretHash('hash1'), token);
    assert.strictEqual(repository.findById('unknown'), null);
    assert.strictEqual(repository.findBySecretHash('unknown'), null);
  });

  it('should list the tokens of a user only', () => {
    const first = repository.create(command('first', 'hash1'), user1);
    const second = repository.create(command('second', 'hash2'), user1);
    repository.create(command('other', 'hash3'), user2);

    assert.deepStrictEqual(
      repository
        .findAllByUser(user1)
        .map(token => token.id)
        .sort(),
      [first.id, second.id].sort()
    );
  });

  it('should refuse two tokens of the same name for a user, but not for two users', () => {
    repository.create(command('script', 'hash1'), user1);

    assert.throws(() => repository.create(command('script', 'hash2'), user1), /UNIQUE constraint failed/);
    assert.doesNotThrow(() => repository.create(command('script', 'hash3'), user2));
  });

  it('should record the last use of a token', () => {
    const token = repository.create(command('script', 'hash1'), user1);

    repository.recordUse(token.id, '2026-12-09T10:00:00.000Z', '192.168.1.10');

    const used = repository.findById(token.id)!;
    assert.strictEqual(used.lastUsedAt, '2026-12-09T10:00:00.000Z');
    assert.strictEqual(used.lastUsedAddress, '192.168.1.10');
  });

  it('should delete a token and audit it', () => {
    const token = repository.create(command('script', 'hash1'), user1);

    repository.delete(token.id, user1);
    repository.delete('unknown', user1);

    assert.strictEqual(repository.findById(token.id), null);
    assert.deepStrictEqual(
      auditService.record.mock.calls.slice(1).map(call => call.arguments),
      [
        [
          'api_token',
          token.id,
          'DELETE',
          {
            name: 'script',
            userId: user1,
            prefix: 'oibus_abcdef',
            scopes: ['read:config', 'push:content'],
            expiresAt: '2027-01-01T00:00:00.000Z'
          },
          null,
          user1
        ]
      ]
    );
  });

  it('should delete the tokens of a user with them', () => {
    database.prepare(`INSERT INTO users (id, login, password, language, timezone) VALUES ('user3', 'third', 'hash', 'en', 'UTC');`).run();
    repository.create(command('script', 'hash1'), 'user3');

    database.prepare(`DELETE FROM users WHERE id = 'user3';`).run();

    assert.deepStrictEqual(repository.findAllByUser('user3'), []);
  });
});
