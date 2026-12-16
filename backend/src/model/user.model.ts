import type { Theme } from '../../shared/model/common/types';
import type { SecurityWarning } from '../../shared/model/domain/engine.model';

import type { BaseEntity, Instant } from './types';

export interface User extends BaseEntity {
  login: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  language: string;
  timezone: string;
  theme: Theme;
  /** Set on the default account while it has the default password, cleared once the password is changed. */
  mustChangePassword: boolean;
}

/** What the user repository persists when creating or updating a user (the password is handled separately). */
export type UserCommand = Omit<User, keyof BaseEntity | 'mustChangePassword'>;

/**
 * A security warning a user ignores, hidden from them in the web UI. A warning about a certificate or a connector is
 * ignored for that certificate or that connector only: it shows again for another one.
 */
export interface IgnoredWarning {
  warning: SecurityWarning;
  /**
   * What the warning is about: the id of the certificate or of the connector, `<id>:<side>` for a side of a history
   * query, null for a warning about none of them
   */
  reference: string | null;
  ignoredAt: Instant;
}
