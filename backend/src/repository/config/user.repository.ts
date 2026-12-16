import argon2 from 'argon2';
import type { Database } from 'better-sqlite3';

import type { Language, Page, Theme } from '../../../shared/model/common/types';
import type { SecurityWarning } from '../../../shared/model/domain/engine.model';
import type { UserSearchParam } from '../../../shared/model/domain/user.model';

import type { IgnoredWarning, User, UserCommand } from '../../model/user.model';
import type AuditService from '../../service/audit.service';
import { redactAuditSnapshots } from '../../service/audit.service';
import { generateRandomId } from '../../service/utils';

const USERS_TABLE = 'users';
const USER_IGNORED_WARNINGS_TABLE = 'user_ignored_warnings';
const PAGE_SIZE = 50;
const USER_COLUMNS =
  'id, login, first_name, last_name, email, language, timezone, theme, must_change_password, created_by, updated_by, created_at, updated_at';

const DEFAULT_USER: UserCommand = {
  login: 'admin',
  firstName: null,
  lastName: null,
  email: null,
  language: 'en',
  timezone: 'Europe/Paris',
  theme: 'light'
};
const DEFAULT_PASSWORD = 'pass';

export default class UserRepository {
  private readonly database: Database;
  private readonly auditService: AuditService;

  constructor(database: Database, auditService: AuditService, defaultLogin = DEFAULT_USER.login, defaultPassword = DEFAULT_PASSWORD) {
    this.database = database;
    this.auditService = auditService;
    this.createDefault(defaultLogin, defaultPassword);
  }

  list(): Array<User> {
    const query = `SELECT ${USER_COLUMNS} FROM ${USERS_TABLE}`;
    return this.database
      .prepare(query)
      .all()
      .map(result => this.toUser(result as Record<string, string>));
  }

  search(searchParams: UserSearchParam): Page<User> {
    const queryParams = [];
    let whereClause = '';

    if (searchParams.login) {
      whereClause += `WHERE login like '%' || ? || '%'`;
      queryParams.push(searchParams.login);
    }
    const query =
      `SELECT ${USER_COLUMNS} FROM ${USERS_TABLE} ${whereClause}` + ` LIMIT ${PAGE_SIZE} OFFSET ${PAGE_SIZE * searchParams.page};`;
    const results = this.database
      .prepare(query)
      .all(...queryParams)
      .map(result => this.toUser(result as Record<string, string>));
    const totalElements = (
      this.database.prepare(`SELECT COUNT(*) as count FROM ${USERS_TABLE} ${whereClause}`).get(...queryParams) as { count: number }
    ).count;
    const totalPages = Math.ceil(totalElements / PAGE_SIZE);

    return {
      content: results,
      size: PAGE_SIZE,
      number: searchParams.page,
      totalElements,
      totalPages
    };
  }

  findById(id: string): User | null {
    const query = `SELECT ${USER_COLUMNS} FROM ${USERS_TABLE} WHERE id = ?;`;
    const result = this.database.prepare(query).get(id);
    if (!result) return null;
    return this.toUser(result as Record<string, string>);
  }

  findByLogin(login: string): User | null {
    const query = `SELECT ${USER_COLUMNS} FROM ${USERS_TABLE} WHERE login = ?;`;
    const result = this.database.prepare(query).get(login);
    if (!result) return null;
    return this.toUser(result as Record<string, string>);
  }

  getHashedPasswordByLogin(login: string): string | null {
    const query = `SELECT password FROM ${USERS_TABLE} WHERE login = ?;`;
    const result: { password: string } | null = this.database.prepare(query).get(login) as { password: string } | null;
    if (!result) {
      return null;
    }
    return result.password;
  }

  /**
   * Creates a user. `id` may be supplied to preserve a specific id for the new row (used by config
   * import, which recreates users under their originally exported id) instead of always minting a
   * fresh one.
   */
  async create(
    command: UserCommand,
    password: string,
    createdBy: string,
    id = generateRandomId(6),
    mustChangePassword = false
  ): Promise<User> {
    const hash = await argon2.hash(password);
    return this.createWithHashedPassword(command, hash, createdBy, id, mustChangePassword);
  }

  /**
   * Same as `create`, but takes an already-hashed password instead of hashing one itself. Used by
   * config import: hashing must happen before the enclosing wipe+recreate transaction starts,
   * because `better-sqlite3` transactions run their callback synchronously and cannot `await` the
   * asynchronous `argon2.hash` call in the middle of it.
   */
  createWithHashedPassword(
    command: UserCommand,
    hashedPassword: string,
    createdBy: string,
    id = generateRandomId(6),
    mustChangePassword = false
  ): User {
    const insertQuery =
      `INSERT INTO ${USERS_TABLE} (id, login, password, first_name, last_name, email, language, timezone, theme, must_change_password, created_by, updated_by, created_at, updated_at) ` +
      `VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));`;

    const insertResult = this.database
      .prepare(insertQuery)
      .run(
        id,
        command.login,
        hashedPassword,
        command.firstName,
        command.lastName,
        command.email,
        command.language,
        command.timezone,
        command.theme,
        +mustChangePassword,
        createdBy,
        createdBy
      );

    const query = `SELECT ${USER_COLUMNS} FROM ${USERS_TABLE} WHERE ROWID = ?;`;
    const result = this.toUser(this.database.prepare(query).get(insertResult.lastInsertRowid) as Record<string, string>);
    this.auditService.record('user', result.id, 'CREATE', null, this.toAuditableUser(result), createdBy);
    return result;
  }

  /**
   * Changes the password of a user, which no longer has to change it.
   */
  async updatePassword(id: string, password: string, updatedBy: string): Promise<void> {
    const user = this.findById(id);
    const previous = this.database.prepare(`SELECT password FROM ${USERS_TABLE} WHERE id = ?;`).get(id) as { password: string } | undefined;
    const hash = await argon2.hash(password);

    const queryUpdate = `UPDATE ${USERS_TABLE} SET password = ?, must_change_password = 0 WHERE id = ?;`;
    this.database.prepare(queryUpdate).run(hash, id);
    if (user) {
      // The password hash is never recorded: only the fact that it changed
      this.auditService.record(
        'user',
        id,
        'UPDATE',
        ...redactAuditSnapshots(
          { ...user, password: previous?.password ?? null },
          { ...user, mustChangePassword: false, password: hash },
          entity => ({
            ...this.toAuditableUser(entity),
            password: ''
          })
        ),
        updatedBy
      );
    }
  }

  /**
   * Replaces the hash of an unchanged password, computed again with the current hashing parameters: not audited, since the
   * password itself does not change.
   */
  updateHashedPassword(login: string, hashedPassword: string): void {
    this.database.prepare(`UPDATE ${USERS_TABLE} SET password = ? WHERE login = ?;`).run(hashedPassword, login);
  }

  update(id: string, command: UserCommand, updatedBy: string): void {
    const before = this.findById(id);
    const queryUpdate = `UPDATE ${USERS_TABLE} SET login = ?, first_name = ?, last_name = ?, email = ?, language = ?, timezone = ?, theme = ? WHERE id = ?;`;
    this.database
      .prepare(queryUpdate)
      .run(command.login, command.firstName, command.lastName, command.email, command.language, command.timezone, command.theme, id);
    const after = this.findById(id);
    this.auditService.record(
      'user',
      id,
      'UPDATE',
      before ? this.toAuditableUser(before) : null,
      after ? this.toAuditableUser(after) : null,
      updatedBy
    );
  }

  delete(id: string, deletedBy: string): void {
    const before = this.findById(id);
    const query = `DELETE FROM ${USERS_TABLE} WHERE id = ?;`;
    this.database.prepare(query).run(id);
    if (before) {
      this.auditService.record('user', id, 'DELETE', this.toAuditableUser(before), null, deletedBy);
    }
  }

  /** The security warnings a user ignores, the first ignored first */
  findIgnoredWarnings(userId: string): Array<IgnoredWarning> {
    const query =
      `SELECT warning, reference, ignored_at FROM ${USER_IGNORED_WARNINGS_TABLE} WHERE user_id = ? ` +
      'ORDER BY ignored_at, warning, reference;';
    return this.database
      .prepare<[string], { warning: SecurityWarning; reference: string; ignored_at: string }>(query)
      .all(userId)
      .map(result => ({ warning: result.warning, reference: result.reference || null, ignoredAt: result.ignored_at }));
  }

  /**
   * Hides a security warning from a user, for the certificate or the connector it is about (see `IgnoredWarning`). Not
   * audited, like the other preferences of a user: ignoring a warning changes neither the configuration nor what OIBus does
   */
  ignoreWarning(userId: string, warning: SecurityWarning, reference: string | null): void {
    const query =
      `INSERT OR IGNORE INTO ${USER_IGNORED_WARNINGS_TABLE} (user_id, warning, reference, ignored_at) ` +
      `VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));`;
    this.database.prepare(query).run(userId, warning, reference ?? '');
  }

  /** Shows again to a user a security warning they ignored */
  restoreWarning(userId: string, warning: SecurityWarning, reference: string | null): void {
    const query = `DELETE FROM ${USER_IGNORED_WARNINGS_TABLE} WHERE user_id = ? AND warning = ? AND reference = ?;`;
    this.database.prepare(query).run(userId, warning, reference ?? '');
  }

  protected createDefault(login: string, password: string): void {
    const query = `SELECT id FROM ${USERS_TABLE} WHERE login = ?;`;
    const result = this.database.prepare(query).get(login);
    if (result) {
      return;
    }

    // The default password is known by anyone: the account must change it before doing anything else
    this.create({ ...DEFAULT_USER, login }, password, 'system', undefined, password === DEFAULT_PASSWORD).catch(err => {
      console.error(err.message);
    });
  }

  /**
   * Returns the User object as-is for the audit trail. The password hash is never included here since
   * `User`/`toUser()` never select or expose the `password` column in the first place.
   */
  private toAuditableUser(user: User): Record<string, unknown> {
    return user as unknown as Record<string, unknown>;
  }

  private toUser(result: Record<string, string>): User {
    return {
      id: result.id,
      createdBy: result.created_by,
      updatedBy: result.updated_by,
      createdAt: result.created_at,
      updatedAt: result.updated_at,
      login: result.login,
      firstName: result.first_name || null,
      lastName: result.last_name || null,
      email: result.email || null,
      language: result.language as Language,
      timezone: result.timezone,
      theme: result.theme as Theme,
      mustChangePassword: Boolean(result.must_change_password)
    };
  }
}
