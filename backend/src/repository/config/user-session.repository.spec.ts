import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { Database } from 'better-sqlite3';

import type { UserSessionCommand } from '../../model/user-session.model';
import type AuditService from '../../service/audit.service';
import { emptyDatabase, initDatabase } from '../../tests/utils/database-utils';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createAuditServiceMock } from '../../tests/utils/test-utils';
import UserSessionRepository from './user-session.repository';

const TEST_DB_PATH = 'src/tests/test-config-user-session.db';

const user1 = testData.users.list[0];
const user2 = testData.users.list[1];

const command = (userId: string, expiresAt = '2099-01-01T00:00:00.000Z'): UserSessionCommand => ({
  userId,
  passwordFingerprint: 'fingerprint',
  userAgent: 'Firefox',
  expiresAt,
  address: '192.168.1.10'
});

let database: Database;
describe('UserSessionRepository', () => {
  before(async () => {
    database = await initDatabase('config', true, TEST_DB_PATH);
  });

  after(async () => {
    database.close();
    await emptyDatabase('config', TEST_DB_PATH);
  });

  let repository: UserSessionRepository;
  let auditService: Mocked<AuditService>;

  beforeEach(() => {
    database.prepare('DELETE FROM user_sessions;').run();
    auditService = createAuditServiceMock();
    repository = new UserSessionRepository(database, auditService);
  });

  it('should start a session without auditing it, used from the address it started from', () => {
    const session = repository.create(command(user1.id));

    assert.match(session.id, /^[0-9a-f-]{36}$/);
    assert.deepStrictEqual(
      { ...session, id: '', createdAt: '' },
      {
        id: '',
        userId: user1.id,
        passwordFingerprint: 'fingerprint',
        userAgent: 'Firefox',
        createdAt: '',
        expiresAt: '2099-01-01T00:00:00.000Z',
        lastUsedAt: null,
        lastUsedAddress: '192.168.1.10'
      }
    );
    assert.ok(session.createdAt);
    assert.deepStrictEqual(repository.findById(session.id), session);
    assert.strictEqual(repository.findById('unknown'), null);
    assert.strictEqual(auditService.record.mock.calls.length, 0);
  });

  it('should list the sessions of a user, or of every user, the most recently used first', () => {
    const first = repository.create(command(user1.id));
    const second = repository.create(command(user1.id));
    const other = repository.create(command(user2.id));
    repository.recordUse(first.id, '2098-01-01T00:00:00.000Z', '10.0.0.1');

    assert.deepStrictEqual(
      repository.findAll(user1.id).map(session => session.id),
      [first.id, second.id]
    );
    assert.deepStrictEqual(
      repository
        .findAll(null)
        .map(session => session.id)
        .sort(),
      [first.id, second.id, other.id].sort()
    );
  });

  it('should record the last use of a session', () => {
    const session = repository.create(command(user1.id));

    repository.recordUse(session.id, '2026-12-14T10:00:00.000Z', '10.0.0.1');

    const used = repository.findById(session.id)!;
    assert.strictEqual(used.lastUsedAt, '2026-12-14T10:00:00.000Z');
    assert.strictEqual(used.lastUsedAddress, '10.0.0.1');
  });

  it('should end a session and audit it with whose it was, never its token', () => {
    const session = repository.create(command(user1.id));

    repository.delete(session.id, user2.id);
    repository.delete('unknown', user2.id);

    assert.strictEqual(repository.findById(session.id), null);
    assert.deepStrictEqual(
      auditService.record.mock.calls.map(call => call.arguments),
      [
        [
          'user_session',
          session.id,
          'DELETE',
          {
            userId: user1.id,
            login: user1.login,
            userAgent: 'Firefox',
            signedInAt: session.createdAt,
            expiresAt: '2099-01-01T00:00:00.000Z',
            lastUsedAt: null,
            lastUsedAddress: '192.168.1.10'
          },
          null,
          user2.id
        ]
      ]
    );
  });

  it('should remove the sessions which ended by themselves without auditing them', () => {
    const expired = repository.create(command(user1.id, '2020-01-01T00:00:00.000Z'));
    const passwordChanged = repository.create(command(user1.id));
    const active = repository.create(command(user2.id));

    repository.deleteEnded('2026-12-14T00:00:00.000Z', session => session.id !== passwordChanged.id);

    assert.strictEqual(repository.findById(expired.id), null);
    assert.strictEqual(repository.findById(passwordChanged.id), null);
    assert.ok(repository.findById(active.id));
    assert.strictEqual(auditService.record.mock.calls.length, 0);
  });

  it('should remove the expired sessions only', () => {
    const expired = repository.create(command(user1.id, '2020-01-01T00:00:00.000Z'));
    const active = repository.create(command(user1.id));

    repository.deleteExpired('2026-12-14T00:00:00.000Z');

    assert.strictEqual(repository.findById(expired.id), null);
    assert.ok(repository.findById(active.id));
    assert.strictEqual(auditService.record.mock.calls.length, 0);
  });

  it('should delete the sessions of a user with them', () => {
    database.prepare(`INSERT INTO users (id, login, password, language, timezone) VALUES ('gone', 'gone', 'hash', 'en', 'UTC');`).run();
    const session = repository.create(command('gone'));

    database.prepare(`DELETE FROM users WHERE id = 'gone';`).run();

    assert.strictEqual(repository.findById(session.id), null);
  });
});
