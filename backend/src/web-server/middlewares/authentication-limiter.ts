import { BlockList, isIPv6 } from 'node:net';
import { ipKeyGenerator } from 'express-rate-limit';
import { BoundedCache } from '../../service/bounded-cache';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_LOGIN = 10;
const MAX_FAILURES_PER_ADDRESS = 50;
const PRUNE_INTERVAL_MS = 60 * 1000;
const MAX_KNOWN_LOGINS = 1_000;

// The IPv6 addresses of a local network: link-local and unique local
const LOCAL_IPV6 = new BlockList();
LOCAL_IPV6.addSubnet('fe80::', 10, 'ipv6');
LOCAL_IPV6.addSubnet('fc00::', 7, 'ipv6');

export interface AuthenticationAttempt<T> {
  /** The result of the check, null when the credentials are not valid or have not been checked */
  result: T | null;
  /** How many seconds to wait before trying again, 0 when the credentials have been checked */
  retryAfter: number;
}

interface Attempts {
  maxFailures: number;
  failures: number;
  // When the failures are forgotten, set by the first one
  windowEnd: number;
  // The checks going on, each one counted as a failure until it ends
  pending: number;
  waiting: Array<(retryAfter: number) => void>;
}

/**
 * Limits the failed password authentications of each client address: 10 for a login and 50 for all of them, in 15 minutes
 * counted from the first failure.
 *
 * An attempt takes one of the remaining failures before its password is checked, and gives it back unless the check fails:
 * parallel attempts cannot exceed the limits. When the checks going on take all of them, the next attempts wait for one
 * to end instead of being rejected, so a client sending many valid requests at once is never rejected.
 *
 * Several clients can share an address (reverse proxy, NAT), so a client failing with one login does not block the others.
 * The total of the address, which bounds the attempts with many logins, does not apply to the logins which have already
 * been authenticated from it.
 */
export default class AuthenticationLimiter {
  private readonly attemptsByKey = new Map<string, Attempts>();
  private readonly knownLogins = new BoundedCache<string, true>(MAX_KNOWN_LOGINS);
  private nextPrune = 0;

  /**
   * The time comes from a clock which never goes back: setting the clock of the machine must not extend a block.
   * onBlock is called once per block, when the last remaining failure is used, with the seconds until the block ends
   */
  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly onBlock: (ip: string, retryAfter: number) => void = () => undefined
  ) {}

  /**
   * Runs the check of the credentials, which returns null when they are not valid, unless there have been too many
   * failures. A check which throws does not count as a failure.
   */
  async attempt<T>(ip: string, login: string, check: () => Promise<T | null>): Promise<AuthenticationAttempt<T>> {
    this.prune();
    const address = toAddressKey(ip);
    const loginKey = `${address} ${login}`;
    const keys = this.knownLogins.get(loginKey) ? [loginKey] : [loginKey, address];

    const taken: Array<string> = [];
    let failed = false;
    try {
      for (const key of keys) {
        const retryAfter = await this.take(key, key === address ? MAX_FAILURES_PER_ADDRESS : MAX_FAILURES_PER_LOGIN);
        if (retryAfter > 0) {
          return { result: null, retryAfter };
        }
        taken.push(key);
      }

      const result = await check();
      failed = result === null;
      if (!failed) {
        this.knownLogins.set(loginKey, true);
      }
      return { result, retryAfter: 0 };
    } finally {
      const retryAfter = Math.max(0, ...taken.map(key => this.giveBack(key, failed)));
      if (retryAfter > 0) {
        this.onBlock(ip, retryAfter);
      }
    }
  }

  /**
   * Takes one of the remaining failures of the key, once there is one. Returns how many seconds to wait when there are none
   */
  private take(key: string, maxFailures: number): Promise<number> {
    const attempts = this.attemptsByKey.get(key) ?? { maxFailures, failures: 0, windowEnd: 0, pending: 0, waiting: [] };
    this.attemptsByKey.set(key, attempts);
    return new Promise<number>(resolve => {
      attempts.waiting.push(resolve);
      this.startWaiting(attempts);
    });
  }

  /**
   * Returns how many seconds the block lasts when this failure starts one, 0 otherwise
   */
  private giveBack(key: string, failed: boolean): number {
    // Kept as long as there are checks going on
    const attempts = this.attemptsByKey.get(key)!;
    attempts.pending--;
    let retryAfter = 0;
    if (failed) {
      this.addFailure(attempts);
      if (attempts.failures === attempts.maxFailures) {
        retryAfter = this.getRetryAfter(attempts);
      }
    }
    this.startWaiting(attempts);
    if (this.isUnused(attempts)) {
      this.attemptsByKey.delete(key);
    }
    return retryAfter;
  }

  private getRetryAfter(attempts: Attempts): number {
    return Math.ceil((attempts.windowEnd - this.now()) / 1000);
  }

  private addFailure(attempts: Attempts): void {
    const now = this.now();
    if (attempts.windowEnd <= now) {
      attempts.failures = 0;
      attempts.windowEnd = now + WINDOW_MS;
    }
    attempts.failures++;
  }

  // Starts the waiting attempts in order, as long as there are failures left, or rejects them all when there are none
  private startWaiting(attempts: Attempts): void {
    const now = this.now();
    const failures = attempts.windowEnd > now ? attempts.failures : 0;
    if (failures >= attempts.maxFailures) {
      const retryAfter = this.getRetryAfter(attempts);
      attempts.waiting.splice(0).forEach(resolve => resolve(retryAfter));
      return;
    }
    while (attempts.waiting.length > 0 && failures + attempts.pending < attempts.maxFailures) {
      attempts.pending++;
      attempts.waiting.shift()!(0);
    }
  }

  // The attempts only wait when others are pending
  private isUnused(attempts: Attempts): boolean {
    return attempts.pending === 0 && attempts.windowEnd <= this.now();
  }

  // Forgets the ended windows, at most once a minute, so that the failures of many addresses do not pile up
  private prune(): void {
    const now = this.now();
    if (now < this.nextPrune) {
      return;
    }
    this.nextPrune = now + PRUNE_INTERVAL_MS;
    for (const [key, attempts] of this.attemptsByKey) {
      if (this.isUnused(attempts)) {
        this.attemptsByKey.delete(key);
      }
    }
  }
}

/**
 * The addresses counted together. An IPv6 client on the Internet usually owns a whole subnet, but on a local network each
 * machine has its own address in the same subnet
 */
const toAddressKey = (ip: string): string => {
  const address = ip.split('%')[0]; // without the network interface of the link-local addresses
  return isIPv6(address) && LOCAL_IPV6.check(address, 'ipv6') ? address : ipKeyGenerator(address);
};
