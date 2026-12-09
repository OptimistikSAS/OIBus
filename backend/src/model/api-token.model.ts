import type { ApiTokenScope } from '../../shared/model/domain/api-token.model';

import type { BaseEntity } from './types';

/** An API token of a user, authenticating the requests of a script or an integration on the public API. */
export interface ApiToken extends BaseEntity {
  name: string;
  userId: string;
  /** The beginning of the secret, shown to tell the tokens apart. */
  prefix: string;
  scopes: Array<ApiTokenScope>;
  expiresAt: string | null;
  lastUsedAt: string | null;
  lastUsedAddress: string | null;
}

/** What the API token repository persists when creating a token: the secret itself is never stored, only its hash. */
export interface ApiTokenCommand {
  name: string;
  scopes: Array<ApiTokenScope>;
  expiresAt: string | null;
  prefix: string;
  secretHash: string;
}
