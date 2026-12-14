import crypto from 'node:crypto';

import type { Database } from 'better-sqlite3';

import type { UserSession, UserSessionCommand } from '../../model/user-session.model';
import type AuditService from '../../service/audit.service';

const USER_SESSIONS_TABLE = 'user_sessions';
const USERS_TABLE = 'users';
const USER_SESSION_COLUMNS = 'id, user_id, password_fingerprint, user_agent, created_at, expires_at, last_used_at, last_used_address';

/**
 * Repository of the sessions of the web UI. A session is identified by a random id, carried by its signed token: the
 * token itself is never stored.
 */
export default class UserSessionRepository {
  private readonly database: Database;
  private readonly auditService: AuditService;

  constructor(database: Database, auditService: AuditService) {
    this.database = database;
    this.auditService = auditService;
  }

  /** The sessions of a user, or of every user, the most recently used first */
  findAll(userId: string | null): Array<UserSession> {
    const query =
      `SELECT ${USER_SESSION_COLUMNS} FROM ${USER_SESSIONS_TABLE}` +
      (userId !== null ? ' WHERE user_id = ?' : '') +
      ' ORDER BY COALESCE(last_used_at, created_at) DESC, id;';
    return this.database
      .prepare(query)
      .all(...(userId !== null ? [userId] : []))
      .map(result => this.toUserSession(result as Record<string, string | null>));
  }

  findById(id: string): UserSession | null {
    const query = `SELECT ${USER_SESSION_COLUMNS} FROM ${USER_SESSIONS_TABLE} WHERE id = ?;`;
    const result = this.database.prepare(query).get(id);
    return result ? this.toUserSession(result as Record<string, string | null>) : null;
  }

  /** Starts a session: not audited, signing in is not a change of the configuration */
  create(command: UserSessionCommand): UserSession {
    const id = crypto.randomUUID();
    const query =
      `INSERT INTO ${USER_SESSIONS_TABLE} (id, user_id, password_fingerprint, user_agent, created_at, expires_at, last_used_address) ` +
      `VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?, ?);`;
    this.database
      .prepare(query)
      .run(id, command.userId, command.passwordFingerprint, command.userAgent, command.expiresAt, command.address);
    return this.findById(id)!;
  }

  /** Records a use of a session: not audited, the session itself keeps its last use */
  recordUse(id: string, usedAt: string, address: string | null): void {
    const query = `UPDATE ${USER_SESSIONS_TABLE} SET last_used_at = ?, last_used_address = ? WHERE id = ?;`;
    this.database.prepare(query).run(usedAt, address, id);
  }

  /** Ends a session, recorded in the audit trail with the user who ended it */
  delete(id: string, deletedBy: string): void {
    const session = this.findById(id);
    if (!session) {
      return;
    }
    this.database.prepare(`DELETE FROM ${USER_SESSIONS_TABLE} WHERE id = ?;`).run(id);
    this.auditService.record('user_session', id, 'DELETE', this.toAuditableSession(session), null, deletedBy);
  }

  /**
   * Removes the sessions which ended by themselves, without being audited: the expired ones, and those whose user changed
   * their password since they started (`isValid` returning false)
   */
  deleteEnded(now: string, isValid: (session: UserSession) => boolean): void {
    this.deleteExpired(now);
    const remove = this.database.prepare(`DELETE FROM ${USER_SESSIONS_TABLE} WHERE id = ?;`);
    for (const session of this.findAll(null)) {
      if (!isValid(session)) {
        remove.run(session.id);
      }
    }
  }

  /** Removes the expired sessions, without auditing them */
  deleteExpired(now: string): void {
    this.database.prepare(`DELETE FROM ${USER_SESSIONS_TABLE} WHERE expires_at <= ?;`).run(now);
  }

  /** What the audit trail records of a session: whose it was and where it was used from, never its token */
  private toAuditableSession(session: UserSession): Record<string, unknown> {
    const user = this.database.prepare(`SELECT login FROM ${USERS_TABLE} WHERE id = ?;`).get(session.userId) as
      { login: string } | undefined;
    return {
      userId: session.userId,
      login: user?.login ?? null,
      userAgent: session.userAgent,
      signedInAt: session.createdAt,
      expiresAt: session.expiresAt,
      lastUsedAt: session.lastUsedAt,
      lastUsedAddress: session.lastUsedAddress
    };
  }

  private toUserSession(result: Record<string, string | null>): UserSession {
    return {
      id: result.id!,
      userId: result.user_id!,
      passwordFingerprint: result.password_fingerprint!,
      userAgent: result.user_agent,
      createdAt: result.created_at!,
      expiresAt: result.expires_at!,
      lastUsedAt: result.last_used_at,
      lastUsedAddress: result.last_used_address
    };
  }
}
