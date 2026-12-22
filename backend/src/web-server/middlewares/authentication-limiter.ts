import { BlockList, isIPv6 } from 'node:net';

import { ipKeyGenerator } from 'express-rate-limit';

import { BoundedCache } from '../../service/bounded-cache';
import { isLocalhostAddress } from '../../service/utils';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_ADDRESS_AND_LOGIN = 10;
const MAX_FAILURES_PER_ADDRESS = 50;
const MAX_FAILURES_PER_LOGIN = 100;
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

interface AuthenticationLimiterOptions {
  /**
   * Only limits each address on its own, the addresses of the host included: for a server its clients reach directly, with
   * a login they share
   */
  perAddressOnly?: boolean;
  /** Called once per block, when the last remaining failure is used, with the seconds until the block ends */
  onBlock?: (ip: string, retryAfter: number) => void;
  /** The time comes from a clock which never goes back: setting the clock of the machine must not extend a block */
  now?: () => number;
}

interface Limit {
  key: string;
  maxFailures: number;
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
 * Limits the failed password authentications, to slow down password guessing and bound the cost of verifying passwords
 * (each argon2 verification takes CPU time and 64 MiB of memory). In 15 minutes, counted from the first failure:
 * - an address may fail 10 times with a login, and 50 times in total. Several clients can share an address (reverse proxy,
 *   NAT), so a client failing with one login does not block the others;
 * - a login may fail 100 times, from any address: it bounds a guessing spread over many addresses, without letting a few of
 *   them lock an account out.
 *
 * The two totals do not apply to a login from an address it has already been authenticated from. The addresses of the host
 * are only limited by login: a reverse proxy on the host makes all its clients come from them.
 *
 * An attempt takes one of the remaining failures before its password is checked, and gives it back unless the check fails:
 * parallel attempts cannot exceed the limits. When the checks going on take all of them, the next attempts wait for one
 * to end instead of being rejected, so a client sending many valid requests at once is never rejected.
 */
export default class AuthenticationLimiter {
  private readonly attemptsByKey = new Map<string, Attempts>();
  private readonly knownLogins = new BoundedCache<string, true>(MAX_KNOWN_LOGINS);
  private nextPrune = 0;

  private readonly perAddressOnly: boolean;
  private readonly onBlock: (ip: string, retryAfter: number) => void;
  private readonly now: () => number;

  constructor(options: AuthenticationLimiterOptions = {}) {
    this.perAddressOnly = options.perAddressOnly ?? false;
    this.onBlock = options.onBlock ?? (() => undefined);
    this.now = options.now ?? (() => performance.now());
  }

  /**
   * Runs the check of the credentials, which returns null when they are not valid, unless there have been too many
   * failures. A check which throws does not count as a failure.
   */
  async attempt<T>(ip: string, login: string, check: () => Promise<T | null>): Promise<AuthenticationAttempt<T>> {
    this.prune();
    const taken: Array<string> = [];
    let failed = false;
    try {
      for (const { key, maxFailures } of this.getLimits(ip, login)) {
        const retryAfter = await this.take(key, maxFailures);
        if (retryAfter > 0) {
          return { result: null, retryAfter };
        }
        taken.push(key);
      }

      const result = await check();
      failed = result === null;
      if (!failed) {
        this.knownLogins.set(toLoginKey(toAddressKey(ip), login), true);
      }
      return { result, retryAfter: 0 };
    } finally {
      const retryAfter = Math.max(0, ...taken.map(key => this.giveBack(key, failed)));
      if (retryAfter > 0) {
        this.onBlock(ip, retryAfter);
      }
    }
  }

  /** Always in the same order, so that the attempts waiting for one limit never hold one that the others wait for */
  private getLimits(ip: string, login: string): Array<Limit> {
    const loginLimit: Limit = { key: toLoginKey('any', login), maxFailures: MAX_FAILURES_PER_LOGIN };
    if (!this.perAddressOnly && isLocalhostAddress(ip)) {
      return [loginLimit];
    }
    const address = toAddressKey(ip);
    const addressAndLogin = toLoginKey(address, login);
    const limits: Array<Limit> = [{ key: addressAndLogin, maxFailures: MAX_FAILURES_PER_ADDRESS_AND_LOGIN }];
    if (!this.knownLogins.get(addressAndLogin)) {
      limits.push({ key: address, maxFailures: MAX_FAILURES_PER_ADDRESS });
      if (!this.perAddressOnly) {
        limits.push(loginLimit);
      }
    }
    return limits;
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

  // Forgets the ended windows, at most once a minute, so that the failures of many addresses and logins do not pile up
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

const toLoginKey = (address: string, login: string): string => `${address} ${login}`;

/**
 * The addresses counted together. An IPv6 client on the Internet usually owns a whole subnet, but on a local network each
 * machine has its own address in the same subnet
 */
const toAddressKey = (ip: string): string => {
  const address = ip.split('%')[0]; // without the network interface of the link-local addresses
  return isIPv6(address) && LOCAL_IPV6.check(address, 'ipv6') ? address : ipKeyGenerator(address);
};
