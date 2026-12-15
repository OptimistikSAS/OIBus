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
 * A security warning of the engine a user ignores, hidden from them in the web UI. A warning about a certificate is ignored
 * for that certificate only: it shows again for another one.
 */
export interface IgnoredWarning {
  warning: SecurityWarning;
  /** The certificate the warning is about, null for a warning about no certificate */
  certificateId: string | null;
  ignoredAt: Instant;
}
