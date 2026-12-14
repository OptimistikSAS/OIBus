import type { Instant, UserInfo } from '../common/types';

/**
 * A session of the web UI, started when a user signed in: its token is never given.
 */
export interface UserSessionDTO {
  /**
   * The unique identifier of the session.
   * @example "0f8fad5b-d9cb-469f-a165-70867728950e"
   */
  id: string;

  /**
   * The user signed in.
   */
  user: UserInfo;

  /**
   * Whether this is the session of the request: ending it signs the current user out.
   * @example true
   */
  current: boolean;

  /**
   * The browser the session started from, as it described itself, or `null` when it did not.
   * @example "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/133.0"
   */
  userAgent: string | null;

  /**
   * When the user signed in.
   * @example "2026-12-14T08:00:00.000Z"
   */
  createdAt: Instant;

  /**
   * When the session expires, unless ended before.
   * @example "2026-12-21T08:00:00.000Z"
   */
  expiresAt: Instant;

  /**
   * When the session was last used, or `null` when it never was after signing in. Recorded once a minute at most.
   * @example "2026-12-14T10:00:00.000Z"
   */
  lastUsedAt: Instant | null;

  /**
   * The address the session was last used from (or signed in from, before its first use).
   * @example "192.168.1.10"
   */
  lastUsedAddress: string | null;
}
