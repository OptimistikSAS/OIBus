import { ipKeyGenerator } from 'express-rate-limit';
import { BoundedCache } from '../../service/bounded-cache';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const PRUNE_INTERVAL_MS = 60 * 1000;
const MAX_KNOWN_LOGINS = 1_000;

export interface AuthenticationAttempt<T> {
  /** The result of the check, null when the credentials are not valid or have not been checked */
  result: T | null;
  /** How many seconds to wait before trying again, 0 when the credentials have been checked */
  retryAfter: number;
}

interface Attempts {
  failures: number;
  // When the failures are forgotten, set by the first one
  windowEnd: number;
  // The checks going on, each one counted as a failure until it ends
  pending: number;
  waiting: Array<(retryAfter: number) => void>;
}

/**
 * Limits the failed password authentications of each client address to 10 in 15 minutes, counted from the first failure.
 *
 * An attempt takes one of the remaining failures before its password is checked, and gives it back unless the check fails:
 * parallel attempts cannot exceed the limit. When the checks going on take all of them, the next attempts wait for one
 * to end instead of being rejected, so a client sending many valid requests at once is never rejected.
 *
 * Several clients can share an address (reverse proxy, NAT). A login which has already been authenticated from an address
 * has its own count there, so that the failures of the other clients do not block it.
 */
export default class AuthenticationLimiter {
  private readonly attemptsByKey = new Map<string, Attempts>();
  private readonly knownLogins = new BoundedCache<string, true>(MAX_KNOWN_LOGINS);
  private nextPrune = 0;

  /**
   * Runs the check of the credentials, which returns null when they are not valid, unless the address has failed too many
   * times. A check which throws does not count as a failure.
   */
  async attempt<T>(ip: string, login: string, check: () => Promise<T | null>): Promise<AuthenticationAttempt<T>> {
    this.prune();
    // An IPv6 client usually owns a whole subnet: its addresses are counted together
    const address = ipKeyGenerator(ip);
    const loginKey = `${address} ${login}`;
    const key = this.knownLogins.get(loginKey) ? loginKey : address;

    const attempts = this.attemptsByKey.get(key) ?? { failures: 0, windowEnd: 0, pending: 0, waiting: [] };
    this.attemptsByKey.set(key, attempts);

    const retryAfter = await new Promise<number>(resolve => {
      attempts.waiting.push(resolve);
      this.startWaiting(attempts);
    });
    if (retryAfter > 0) {
      return { result: null, retryAfter };
    }

    let failed = false;
    try {
      const result = await check();
      failed = result === null;
      if (!failed) {
        this.knownLogins.set(loginKey, true);
      }
      return { result, retryAfter: 0 };
    } finally {
      attempts.pending--;
      if (failed) {
        this.addFailure(attempts);
      }
      this.startWaiting(attempts);
    }
  }

  private addFailure(attempts: Attempts): void {
    const now = Date.now();
    if (attempts.windowEnd <= now) {
      attempts.failures = 0;
      attempts.windowEnd = now + WINDOW_MS;
    }
    attempts.failures++;
  }

  // Starts the waiting attempts in order, as long as there are failures left, or rejects them all when there are none
  private startWaiting(attempts: Attempts): void {
    const now = Date.now();
    const failures = attempts.windowEnd > now ? attempts.failures : 0;
    if (failures >= MAX_FAILURES) {
      const retryAfter = Math.ceil((attempts.windowEnd - now) / 1000);
      attempts.waiting.splice(0).forEach(resolve => resolve(retryAfter));
      return;
    }
    while (attempts.waiting.length > 0 && failures + attempts.pending < MAX_FAILURES) {
      attempts.pending++;
      attempts.waiting.shift()!(0);
    }
  }

  // Forgets the ended windows, at most once a minute, so that the failures of many addresses do not pile up
  private prune(): void {
    const now = Date.now();
    if (now < this.nextPrune) {
      return;
    }
    this.nextPrune = now + PRUNE_INTERVAL_MS;
    for (const [key, attempts] of this.attemptsByKey) {
      if (attempts.windowEnd <= now && attempts.pending === 0) {
        this.attemptsByKey.delete(key);
      }
    }
  }
}
