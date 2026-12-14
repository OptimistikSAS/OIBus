/** A session of the web UI: started when a user signs in, ended when they sign out, or when a user ends it. */
export interface UserSession {
  id: string;
  userId: string;
  /** The fingerprint of the password hash of the user when the session started: a password changed since ends it. */
  passwordFingerprint: string;
  /** The browser the session started from, null when it did not tell. */
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  lastUsedAddress: string | null;
}

/** What the session repository persists when a session starts. */
export interface UserSessionCommand {
  userId: string;
  passwordFingerprint: string;
  userAgent: string | null;
  expiresAt: string;
  address: string | null;
}
