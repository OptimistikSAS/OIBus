import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import argon2 from 'argon2';
import type { Database } from 'better-sqlite3';

import type { UserCommandDTO } from '../../../shared/model/api/user.model';
import { createPageFromArray } from '../../../shared/model/common/types';

import type AuditService from '../../service/audit.service';
import { emptyDatabase, initDatabase } from '../../tests/utils/database-utils';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createAuditServiceMock, flushPromises, stripAuditFields } from '../../tests/utils/test-utils';
import UserRepository from './user.repository';

const TEST_DB_PATH = 'src/tests/test-config-user.db';

let database: Database;
describe('UserRepository', () => {
  before(async () => {
    database = await initDatabase('config', true, TEST_DB_PATH);
  });

  after(async () => {
    database.close();
    await emptyDatabase('config', TEST_DB_PATH);
  });

  let repository: UserRepository;
  let auditService: Mocked<AuditService>;
  let createdId: string;

  beforeEach(() => {
    mock.method(argon2, 'hash', async (password: string) => password);
    auditService = createAuditServiceMock();
    repository = new UserRepository(database, auditService);
  });

  /** The arguments of every audit record made in the test. */
  const recorded = () => auditService.record.mock.calls.map(call => call.arguments);

  afterEach(() => {
    mock.restoreAll();
  });

  it('should properly list all users', () => {
    assert.deepStrictEqual(repository.list(), testData.users.list);
  });

  it('should search users', () => {
    assert.deepStrictEqual(repository.search({ login: 'second', page: 0 }), createPageFromArray([testData.users.list[1]], 50, 0));
    assert.strictEqual(repository.search({ login: '', page: 0 }).totalElements, 2);
  });

  it('should properly find a user by its ID', () => {
    assert.deepStrictEqual(repository.findById(testData.users.list[0].id), testData.users.list[0]);
    assert.strictEqual(repository.findById('bad id'), null);
  });

  it('should properly find a user by its login', () => {
    assert.deepStrictEqual(repository.findByLogin(testData.users.list[0].login), testData.users.list[0]);
    assert.strictEqual(repository.findByLogin('bad login'), null);
  });

  it('should properly get hashed password by a user login', () => {
    assert.strictEqual(repository.getHashedPasswordByLogin(testData.users.list[0].login), 'password');
    assert.strictEqual(repository.getHashedPasswordByLogin('bad login'), null);
  });

  it('should create a user', async () => {
    const result = await repository.create(testData.users.command, 'password', testData.users.list[0].id);
    createdId = result.id;
    assert.ok(createdId);
    assert.deepStrictEqual(
      stripAuditFields(result),
      stripAuditFields({ ...testData.users.command, id: createdId, mustChangePassword: false })
    );

    assert.deepStrictEqual(recorded(), [['user', result.id, 'CREATE', null, result, testData.users.list[0].id]]);
  });

  it('should preserve a caller-supplied id when creating a user (config import)', async () => {
    const importedCommand: UserCommandDTO = { ...testData.users.command, login: 'imported-login' };
    const result = await repository.create(importedCommand, 'password', 'importUser', 'preserved-user-id');
    assert.strictEqual(result.id, 'preserved-user-id');
    assert.deepStrictEqual(repository.findById('preserved-user-id'), result);
  });

  it('should create a user with an already-hashed password (config import)', async () => {
    const importedCommand: UserCommandDTO = { ...testData.users.command, login: 'imported-login-2' };
    const result = repository.createWithHashedPassword(importedCommand, 'already-hashed-value', 'importUser', 'preserved-user-id-2');
    assert.strictEqual(result.id, 'preserved-user-id-2');
    assert.strictEqual(repository.getHashedPasswordByLogin('imported-login-2'), 'already-hashed-value');
  });

  it('should create a user who must change their password', async () => {
    const command: UserCommandDTO = { ...testData.users.command, login: 'must-change-login' };
    const result = await repository.create(command, 'password', 'creatorUser', 'must-change-id', true);
    assert.strictEqual(result.mustChangePassword, true);
    assert.strictEqual(repository.findById('must-change-id')!.mustChangePassword, true);
  });

  it('should no longer require a password change once the password changed', async () => {
    const before = repository.findById('must-change-id')!;

    await repository.updatePassword('must-change-id', 'new password', 'must-change-id');

    assert.strictEqual(repository.findById('must-change-id')!.mustChangePassword, false);
    assert.deepStrictEqual(recorded(), [
      [
        'user',
        'must-change-id',
        'UPDATE',
        { ...before, password: '' },
        { ...before, mustChangePassword: false, password: '<changed>' },
        'must-change-id'
      ]
    ]);
  });

  it('should replace a password hash without auditing it', () => {
    repository.updateHashedPassword('must-change-login', 'rehashed password');

    assert.strictEqual(repository.getHashedPasswordByLogin('must-change-login'), 'rehashed password');
    assert.deepStrictEqual(recorded(), []);
  });

  it('should update a user', async () => {
    const newCommand: UserCommandDTO = { ...testData.users.command, login: 'new login', timezone: 'UTC' };
    const before = repository.findById(createdId);
    repository.update(createdId, newCommand, 'updaterUser');
    const result = repository.findById(createdId)!;
    assert.strictEqual(result.login, newCommand.login);
    assert.strictEqual(result.timezone, newCommand.timezone);

    assert.deepStrictEqual(recorded(), [['user', createdId, 'UPDATE', before, result, 'updaterUser']]);

    await repository.updatePassword(createdId, 'new password', 'updaterUser');

    const newPassword = repository.getHashedPasswordByLogin(newCommand.login)!;
    assert.strictEqual(newPassword, 'new password');

    // The password change is audited without ever recording the password hash
    assert.strictEqual(recorded().length, 2);
    assert.deepStrictEqual(recorded()[1], [
      'user',
      createdId,
      'UPDATE',
      { ...result, password: '' },
      { ...result, password: '<changed>' },
      'updaterUser'
    ]);
  });

  it('should ignore and restore security warnings per user, once per reference, without auditing them', () => {
    const userId = testData.users.list[0].id;
    const otherUserId = testData.users.list[1].id;
    // ignored in the order of the ignore time, then of the warning
    repository.ignoreWarning(userId, 'opcua-security-none', 'southId');
    repository.ignoreWarning(userId, 'web-server-http', null);
    repository.ignoreWarning(userId, 'web-server-self-signed', 'cert1');
    repository.ignoreWarning(userId, 'web-server-self-signed', 'cert1');

    const ignored = repository.findIgnoredWarnings(userId);
    assert.deepStrictEqual(
      ignored.map(({ warning, reference }) => ({ warning, reference })),
      [
        { warning: 'opcua-security-none', reference: 'southId' },
        { warning: 'web-server-http', reference: null },
        { warning: 'web-server-self-signed', reference: 'cert1' }
      ]
    );
    assert.match(ignored[0].ignoredAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.deepStrictEqual(repository.findIgnoredWarnings(otherUserId), []);

    repository.restoreWarning(userId, 'web-server-self-signed', 'cert2');
    repository.restoreWarning(userId, 'web-server-http', null);
    repository.restoreWarning(userId, 'opcua-security-none', 'southId');
    assert.deepStrictEqual(
      repository.findIgnoredWarnings(userId).map(({ warning, reference }) => ({ warning, reference })),
      [{ warning: 'web-server-self-signed', reference: 'cert1' }]
    );
    repository.restoreWarning(userId, 'web-server-self-signed', 'cert1');
    assert.deepStrictEqual(repository.findIgnoredWarnings(userId), []);
    assert.deepStrictEqual(recorded(), []);
  });

  it('should delete a user', () => {
    const before = repository.findById(testData.users.list[1].id);
    repository.delete(testData.users.list[1].id, 'deleterUser');
    assert.strictEqual(repository.findById(testData.users.list[1].id), null);

    assert.deepStrictEqual(recorded(), [['user', testData.users.list[1].id, 'DELETE', before, null, 'deleterUser']]);
  });
});

describe('UserRepository with custom default credentials', () => {
  const CUSTOM_DB_PATH = 'src/tests/test-config-user-custom.db';
  let db: Database;

  before(async () => {
    db = await initDatabase('config', false, CUSTOM_DB_PATH);
  });

  after(async () => {
    db.close();
    await emptyDatabase('config', CUSTOM_DB_PATH);
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should create a default user with custom login and password', async () => {
    mock.method(argon2, 'hash', async (password: string) => password);

    const repository = new UserRepository(db, createAuditServiceMock(), 'customuser', 'custompass');
    await flushPromises();

    const users = repository.list();
    assert.strictEqual(users.length, 1);
    assert.strictEqual(users[0].login, 'customuser');
    assert.strictEqual(users[0].mustChangePassword, false);
    assert.strictEqual(repository.getHashedPasswordByLogin('customuser'), 'custompass');
  });

  it('should not recreate the user when the same login already exists', async () => {
    mock.method(argon2, 'hash', async (password: string) => password);

    new UserRepository(db, createAuditServiceMock(), 'customuser', 'anotherpass');
    await flushPromises();

    // Still only one user; createDefault is a no-op when the same login is already present
    const row = db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number };
    assert.strictEqual(row.count, 1);
  });
});

describe('UserRepository with empty database', () => {
  const EMPTY_DB_PATH = 'src/tests/test-config-user-empty.db';
  let db: Database;

  before(async () => {
    db = await initDatabase('config', false, EMPTY_DB_PATH);
  });

  after(async () => {
    db.close();
    await emptyDatabase('config', EMPTY_DB_PATH);
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should not create a default admin user on hash error', async () => {
    mock.method(argon2, 'hash', () => {
      throw new Error('hash error');
    });
    const consoleErrorMock = mock.method(console, 'error', () => null);

    const repository = new UserRepository(db, createAuditServiceMock());

    await flushPromises();
    assert.strictEqual(repository.list().length, 0);
    assert.strictEqual(consoleErrorMock.mock.calls.length, 1);
    assert.deepStrictEqual(consoleErrorMock.mock.calls[0].arguments, ['hash error']);
  });

  it('should create a default admin user', async () => {
    mock.method(argon2, 'hash', async (password: string) => password);

    const repository = new UserRepository(db, createAuditServiceMock());

    await flushPromises();

    const users = repository.list();
    assert.strictEqual(users.length, 1);
    const user = users[0];
    assert.strictEqual(user.login, 'admin');
    assert.strictEqual(user.language, 'en');
    assert.strictEqual(user.timezone, 'Europe/Paris');
    assert.strictEqual(user.mustChangePassword, true);
    assert.strictEqual(repository.getHashedPasswordByLogin('admin'), 'pass');
  });
});
