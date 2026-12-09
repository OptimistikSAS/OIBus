import type { Instant } from '../common/types';
import type { ApiTokenScope } from '../domain/api-token.model';

/**
 * An API token of the current user, without its secret, which is never stored.
 */
export interface ApiTokenDTO {
  /**
   * The unique identifier of the token.
   * @example "a1b2c3"
   */
  id: string;

  /**
   * The name of the token, unique for its user: what the token is used by.
   * @example "Nightly export script"
   */
  name: string;

  /**
   * The beginning of the secret, shown to tell the tokens apart.
   * @example "oibus_3fQx9a"
   */
  prefix: string;

  /**
   * What the token may do on the public API.
   * @example ["read"]
   */
  scopes: Array<ApiTokenScope>;

  /**
   * When the token expires, or `null` when it never does.
   * @example "2027-03-09T00:00:00.000Z"
   */
  expiresAt: Instant | null;

  /**
   * When the token was last used, or `null` when it never was. Recorded once a minute at most.
   * @example "2026-12-09T10:00:00.000Z"
   */
  lastUsedAt: Instant | null;

  /**
   * The address the token was last used from, or `null` when it never was.
   * @example "192.168.1.10"
   */
  lastUsedAddress: string | null;

  /**
   * When the token was created.
   * @example "2026-12-09T10:00:00.000Z"
   */
  createdAt: Instant;
}

/**
 * Command creating an API token for the current user.
 */
export interface ApiTokenCommandDTO {
  /**
   * The name of the token, unique for its user.
   * @example "Nightly export script"
   */
  name: string;

  /**
   * What the token may do on the public API: at least one scope.
   * @example ["read"]
   */
  scopes: Array<ApiTokenScope>;

  /**
   * When the token expires, in the future, or `null` for a token that never expires.
   * @example "2027-03-09T00:00:00.000Z"
   */
  expiresAt: Instant | null;
}

/**
 * An API token just created, with its secret: the only time the secret is given.
 */
export interface CreatedApiTokenDTO {
  /**
   * The token created.
   */
  token: ApiTokenDTO;

  /**
   * The secret of the token, sent as `Authorization: Bearer <secret>`. It is not stored, and cannot be retrieved again.
   * @example "oibus_3fQx9aZ0..."
   */
  secret: string;
}
