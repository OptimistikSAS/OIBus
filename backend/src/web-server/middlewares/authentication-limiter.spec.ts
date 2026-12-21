import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import AuthenticationLimiter from './authentication-limiter';

const WINDOW_MS = 15 * 60 * 1000;
const valid = async () => 'hash';
const invalid = async () => null;

describe('AuthenticationLimiter', () => {
  let limiter: AuthenticationLimiter;

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-01T00:00:00Z') });
    limiter = new AuthenticationLimiter();
  });

  afterEach(() => {
    mock.timers.reset();
  });

  const fail = async (ip: string, login: string, times = 10) => {
    for (let i = 0; i < times; i++) {
      await limiter.attempt(ip, login, invalid);
    }
  };

  it('should return the result of the check', async () => {
    assert.deepStrictEqual(await limiter.attempt('10.0.0.1', 'alice', valid), { result: 'hash', retryAfter: 0 });
    assert.deepStrictEqual(await limiter.attempt('10.0.0.1', 'alice', invalid), { result: null, retryAfter: 0 });
  });

  it('should block an address after 10 failures, until 15 minutes after the first one', async () => {
    await fail('10.0.0.1', 'alice', 1);
    mock.timers.tick(60_000);
    await fail('10.0.0.1', 'bob', 9);

    const check = mock.fn(valid);
    assert.deepStrictEqual(await limiter.attempt('10.0.0.1', 'alice', check), { result: null, retryAfter: 14 * 60 });
    assert.strictEqual(check.mock.calls.length, 0);
    assert.strictEqual((await limiter.attempt('10.0.0.2', 'alice', valid)).result, 'hash');

    mock.timers.tick(WINDOW_MS - 60_000);
    assert.strictEqual((await limiter.attempt('10.0.0.1', 'alice', valid)).result, 'hash');
  });

  it('should run at most 10 checks at once for an address, and reject the waiting ones when all of them fail', async () => {
    const checks: Array<(result: string | null) => void> = [];
    const check = () => new Promise<string | null>(resolve => checks.push(resolve));
    const attempts = Array.from({ length: 30 }, () => limiter.attempt('10.0.0.1', 'alice', check));
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(checks.length, 10);

    // A success gives its attempt back, which starts one waiting attempt. A failure does not
    checks[0]('hash');
    checks[1](null);
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(checks.length, 11);

    checks.forEach(resolve => resolve(null));
    const results = await Promise.all(attempts);
    assert.strictEqual(checks.length, 11);
    assert.strictEqual(results.filter(({ result }) => result === 'hash').length, 1);
    assert.strictEqual(results.filter(({ retryAfter }) => retryAfter === 0).length, 11);
    assert.strictEqual(results.filter(({ retryAfter }) => retryAfter === 900).length, 19);
  });

  it('should never count the successes nor the errors as failures', async () => {
    await fail('10.0.0.1', 'alice', 9);
    for (let i = 0; i < 20; i++) {
      await limiter.attempt('10.0.0.1', 'alice', valid);
      await assert.rejects(
        limiter.attempt('10.0.0.1', 'alice', async () => {
          throw new Error('database error');
        }),
        /database error/
      );
    }
    assert.strictEqual((await limiter.attempt('10.0.0.1', 'alice', valid)).result, 'hash');
  });

  it('should count apart a login already authenticated from the address', async () => {
    await limiter.attempt('10.0.0.1', 'integration', valid);
    await fail('10.0.0.1', 'admin');

    assert.strictEqual((await limiter.attempt('10.0.0.1', 'admin', valid)).retryAfter, 900);
    assert.strictEqual((await limiter.attempt('10.0.0.1', 'integration', valid)).result, 'hash');

    // It is limited too
    await fail('10.0.0.1', 'integration');
    assert.strictEqual((await limiter.attempt('10.0.0.1', 'integration', valid)).retryAfter, 900);
  });

  it('should count together the addresses of an IPv6 subnet, but not the IPv4-mapped ones', async () => {
    await fail('2001:db8::1', 'alice');
    assert.strictEqual((await limiter.attempt('2001:db8::2', 'alice', valid)).retryAfter, 900);
    assert.strictEqual((await limiter.attempt('2001:db9::1', 'alice', valid)).result, 'hash');

    await fail('::ffff:10.0.0.1', 'alice');
    assert.strictEqual((await limiter.attempt('10.0.0.1', 'alice', valid)).retryAfter, 900);
    assert.strictEqual((await limiter.attempt('::ffff:10.0.0.2', 'alice', valid)).result, 'hash');
  });

  it('should forget the ended windows', async () => {
    const { attemptsByKey } = limiter as unknown as { attemptsByKey: Map<string, unknown> };
    await fail('10.0.0.1', 'alice');
    await fail('10.0.0.2', 'alice');
    assert.strictEqual(attemptsByKey.size, 2);

    mock.timers.tick(WINDOW_MS);
    await fail('10.0.0.3', 'alice', 1);
    assert.deepStrictEqual([...attemptsByKey.keys()], ['10.0.0.3']);
  });
});
