import type { Database } from 'better-sqlite3';

import type { ApiTokenScope } from '../../../shared/model/domain/api-token.model';

import type { ApiToken, ApiTokenCommand } from '../../model/api-token.model';
import type AuditService from '../../service/audit.service';
import { generateRandomId } from '../../service/utils';

const API_TOKENS_TABLE = 'api_tokens';
const API_TOKEN_COLUMNS =
  'id, name, user_id, prefix, scopes, expires_at, last_used_at, last_used_address, created_by, updated_by, created_at, updated_at';

/**
 * Repository of the API tokens. The secret of a token is never stored: only its hash, by which a request finds its token.
 */
export default class ApiTokenRepository {
  private readonly database: Database;
  private readonly auditService: AuditService;

  constructor(database: Database, auditService: AuditService) {
    this.database = database;
    this.auditService = auditService;
  }

  /** The tokens of a user, the most recent first */
  findAllByUser(userId: string): Array<ApiToken> {
    const query = `SELECT ${API_TOKEN_COLUMNS} FROM ${API_TOKENS_TABLE} WHERE user_id = ? ORDER BY created_at DESC, name;`;
    return this.database
      .prepare(query)
      .all(userId)
      .map(result => this.toApiToken(result as Record<string, string | null>));
  }

  findById(id: string): ApiToken | null {
    const query = `SELECT ${API_TOKEN_COLUMNS} FROM ${API_TOKENS_TABLE} WHERE id = ?;`;
    const result = this.database.prepare(query).get(id);
    return result ? this.toApiToken(result as Record<string, string | null>) : null;
  }

  findBySecretHash(secretHash: string): ApiToken | null {
    const query = `SELECT ${API_TOKEN_COLUMNS} FROM ${API_TOKENS_TABLE} WHERE secret_hash = ?;`;
    const result = this.database.prepare(query).get(secretHash);
    return result ? this.toApiToken(result as Record<string, string | null>) : null;
  }

  create(command: ApiTokenCommand, userId: string): ApiToken {
    const id = generateRandomId(6);
    const query =
      `INSERT INTO ${API_TOKENS_TABLE} (id, name, user_id, prefix, secret_hash, scopes, expires_at, created_by, updated_by, created_at, updated_at) ` +
      `VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));`;
    this.database
      .prepare(query)
      .run(id, command.name, userId, command.prefix, command.secretHash, JSON.stringify(command.scopes), command.expiresAt, userId, userId);
    const token = this.findById(id)!;
    this.auditService.record('api_token', id, 'CREATE', null, this.toAuditableToken(token), userId);
    return token;
  }

  /** Records a use of a token: not audited, the token itself keeps its last use */
  recordUse(id: string, usedAt: string, address: string | null): void {
    const query = `UPDATE ${API_TOKENS_TABLE} SET last_used_at = ?, last_used_address = ? WHERE id = ?;`;
    this.database.prepare(query).run(usedAt, address, id);
  }

  delete(id: string, deletedBy: string): void {
    const token = this.findById(id);
    this.database.prepare(`DELETE FROM ${API_TOKENS_TABLE} WHERE id = ?;`).run(id);
    if (token) {
      this.auditService.record('api_token', id, 'DELETE', this.toAuditableToken(token), null, deletedBy);
    }
  }

  /** What the audit trail records of a token: what it may do and until when, not its use */
  private toAuditableToken(token: ApiToken): Record<string, unknown> {
    return {
      name: token.name,
      userId: token.userId,
      prefix: token.prefix,
      scopes: token.scopes,
      expiresAt: token.expiresAt
    };
  }

  private toApiToken(result: Record<string, string | null>): ApiToken {
    return {
      id: result.id!,
      name: result.name!,
      userId: result.user_id!,
      prefix: result.prefix!,
      scopes: JSON.parse(result.scopes!) as Array<ApiTokenScope>,
      expiresAt: result.expires_at,
      lastUsedAt: result.last_used_at,
      lastUsedAddress: result.last_used_address,
      createdBy: result.created_by ?? '',
      updatedBy: result.updated_by ?? '',
      createdAt: result.created_at!,
      updatedAt: result.updated_at!
    };
  }
}
