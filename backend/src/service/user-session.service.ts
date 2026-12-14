import crypto from 'node:crypto';

import type { JwtPayload } from 'jsonwebtoken';
import jwt from 'jsonwebtoken';

import type { GetUserInfo } from '../../shared/model/common/types';
import type { AuthTokenDuration } from '../../shared/model/domain/engine.model';
import type { UserSessionDTO } from '../../shared/model/internal/user-session.model';

import { NotFoundError } from '../model/types';
import type { User } from '../model/user.model';
import type { UserSession } from '../model/user-session.model';
import type UserRepository from '../repository/config/user.repository';
import type UserSessionRepository from '../repository/config/user-session.repository';
import { encryptionService } from './encryption.service';

/** The last use of a session is recorded once a minute at most, or when it is used from another address */
const LAST_USE_RECORDING_INTERVAL = 60_000;
/** The longest description of a browser kept */
const USER_AGENT_MAX_LENGTH = 512;
const DURATION_UNITS: Record<string, number> = { h: 3_600_000, d: 86_400_000 };
const TOKEN_ISSUER = 'oibus';

/**
 * Fingerprint of the password hash of a user, kept by each session: a password change changes the hash (its salt is
 * random), which ends the sessions started before. The hash itself, which holds the salt, is not copied.
 */
export const passwordFingerprint = (hashedPassword: string): string =>
  crypto.createHash('sha256').update(hashedPassword).digest('base64url');

/** The duration of the sessions when the one of the settings cannot be read */
const DEFAULT_DURATION: AuthTokenDuration = '7d';

/** The milliseconds of a duration of the authentication tokens (`1h`, `7d`...), null when it is not one */
export const durationToMs = (duration: AuthTokenDuration): number | null => {
  const match = /^(\d+)([hd])$/.exec(duration);
  return match ? parseInt(match[1], 10) * DURATION_UNITS[match[2]] : null;
};

/** What the token of a session authenticates: the session, and its user */
export interface UserSessionAuthentication {
  session: UserSession;
  user: User;
}

/**
 * The sessions of the web UI. Signing in starts a session, whose id is carried by a signed token (JWT): a request is
 * authenticated as long as its session exists, has not expired, and the password of its user has not changed since it
 * started. Ending a session (logout, or a user ending it) refuses its token from the next request on.
 */
export default class UserSessionService {
  private readonly userSessionRepository: UserSessionRepository;
  private readonly userRepository: UserRepository;

  constructor(userSessionRepository: UserSessionRepository, userRepository: UserRepository) {
    this.userSessionRepository = userSessionRepository;
    this.userRepository = userRepository;
  }

  /** Starts a session for a user whose password was just verified, and returns its token */
  start(
    user: User,
    address: string | null,
    userAgent: string | null,
    duration: AuthTokenDuration
  ): { session: UserSession; token: string } {
    const hashedPassword = this.userRepository.getHashedPasswordByLogin(user.login);
    if (!hashedPassword) {
      throw new NotFoundError(`User "${user.login}" (login) not found`);
    }
    let durationMs = durationToMs(duration);
    if (durationMs === null) {
      // A duration stored before the settings were restricted to the durations offered: signing in must not fail
      console.warn(`Invalid authentication token duration "${duration}": the session lasts ${DEFAULT_DURATION}`);
      durationMs = durationToMs(DEFAULT_DURATION)!;
    }
    // Signing in purges the sessions which expired, so that they do not pile up
    this.userSessionRepository.deleteExpired(new Date().toISOString());
    const expiresAt = Date.now() + durationMs;
    const session = this.userSessionRepository.create({
      userId: user.id,
      passwordFingerprint: passwordFingerprint(hashedPassword),
      userAgent: userAgent ? userAgent.slice(0, USER_AGENT_MAX_LENGTH) : null,
      expiresAt: new Date(expiresAt).toISOString(),
      address
    });
    const token = jwt.sign({ exp: Math.floor(expiresAt / 1000) }, encryptionService.getTokenSecret(), {
      algorithm: 'HS256',
      issuer: TOKEN_ISSUER,
      jwtid: session.id
    });
    return { session, token };
  }

  /**
   * Finds the session of a token, and its user, recording its use. Returns null when the token is not one signed by
   * OIBus, or when its session has ended.
   */
  authenticate(token: string, address: string | null): UserSessionAuthentication | null {
    let payload: JwtPayload;
    try {
      payload = jwt.verify(token, encryptionService.getTokenSecret(), { algorithms: ['HS256'], issuer: TOKEN_ISSUER }) as JwtPayload;
    } catch {
      return null;
    }
    if (!payload.jti) {
      return null;
    }
    const session = this.userSessionRepository.findById(payload.jti);
    const now = Date.now();
    if (!session || new Date(session.expiresAt).getTime() <= now) {
      return null;
    }
    const user = this.userRepository.findById(session.userId);
    if (!user || !this.isPasswordUnchanged(session, user)) {
      return null;
    }
    if (
      session.lastUsedAt === null ||
      now - new Date(session.lastUsedAt).getTime() >= LAST_USE_RECORDING_INTERVAL ||
      session.lastUsedAddress !== address
    ) {
      this.userSessionRepository.recordUse(session.id, new Date(now).toISOString(), address);
    }
    return { session, user };
  }

  /**
   * The active sessions of a user, or of every user when `userId` is null. The sessions which ended by themselves
   * (expired, or whose user changed their password) are removed first.
   */
  list(userId: string | null): Array<UserSession> {
    this.userSessionRepository.deleteEnded(new Date().toISOString(), session => {
      const user = this.userRepository.findById(session.userId);
      return user !== null && this.isPasswordUnchanged(session, user);
    });
    return this.userSessionRepository.findAll(userId);
  }

  /**
   * Ends a session, of the user ending it or of another user: its token is refused from the next request on. Recorded
   * in the audit trail.
   */
  end(sessionId: string, endedBy: string): void {
    const session = this.userSessionRepository.findById(sessionId);
    if (!session) {
      throw new NotFoundError(`Session "${sessionId}" not found`);
    }
    this.userSessionRepository.delete(session.id, endedBy);
  }

  private isPasswordUnchanged(session: UserSession, user: User): boolean {
    const hashedPassword = this.userRepository.getHashedPasswordByLogin(user.login);
    return hashedPassword !== null && passwordFingerprint(hashedPassword) === session.passwordFingerprint;
  }
}

export const toUserSessionDTO = (session: UserSession, currentSessionId: string | null, getUserInfo: GetUserInfo): UserSessionDTO => ({
  id: session.id,
  user: getUserInfo(session.userId),
  current: session.id === currentSessionId,
  userAgent: session.userAgent,
  createdAt: session.createdAt,
  expiresAt: session.expiresAt,
  lastUsedAt: session.lastUsedAt,
  lastUsedAddress: session.lastUsedAddress
});
