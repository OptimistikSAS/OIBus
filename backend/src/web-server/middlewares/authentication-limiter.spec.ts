import { describe, it, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import AuthenticationLimiter from './authentication-limiter';

const WINDOW_MS = 15 * 60 * 1000;
const valid = async () => 'hash';
const invalid = async () => null;

describe('AuthenticationLimiter', () => {
  let limiter: AuthenticationLimiter;
  let now: number;

  beforeEach(() => {
    now = 5_000;
    limiter = new AuthenticationLimiter(() => now);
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

  it('should block a login from an address after 10 failures, until 15 minutes after the first one', async () => {
    await fail('10.0.0.1', 'alice', 1);
    now += 60_000;
    await fail('10.0.0.1', 'alice', 9);

    const check = mock.fn(valid);
    assert.deepStrictEqual(await limiter.attempt('10.0.0.1', 'alice', check), { result: null, retryAfter: 14 * 60 });
    assert.strictEqual(check.mock.calls.length, 0);
    assert.strictEqual((await limiter.attempt('10.0.0.2', 'alice', valid)).result, 'hash');

    now += WINDOW_MS - 60_000;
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

  it('should not block a login for the failures of another one, even when it has never been authenticated', async () => {
    await fail('10.0.0.1', 'outdated', 100);
    assert.strictEqual((await limiter.attempt('10.0.0.1', 'outdated', valid)).retryAfter, 900);
    assert.strictEqual((await limiter.attempt('10.0.0.1', 'integration', valid)).result, 'hash');
  });

  it('should block an address after 50 failures with any login, except the logins already authenticated from it', async () => {
    await limiter.attempt('10.0.0.1', 'integration', valid);
    const check = mock.fn(invalid);
    await Promise.all(Array.from({ length: 200 }, (_, i) => limiter.attempt('10.0.0.1', `login${i}`, check)));
    assert.strictEqual(check.mock.calls.length, 50);

    assert.strictEqual((await limiter.attempt('10.0.0.1', 'alice', valid)).retryAfter, 900);
    assert.strictEqual((await limiter.attempt('10.0.0.2', 'alice', valid)).result, 'hash');
    assert.strictEqual((await limiter.attempt('10.0.0.1', 'integration', valid)).result, 'hash');

    // They are limited too
    await fail('10.0.0.1', 'integration');
    assert.strictEqual((await limiter.attempt('10.0.0.1', 'integration', valid)).retryAfter, 900);
  });

  it('should not count the attempts rejected by the limit of the address as failures of their login', async () => {
    await Promise.all(Array.from({ length: 50 }, (_, i) => limiter.attempt('10.0.0.1', `login${i}`, invalid)));
    now += WINDOW_MS - 1_000;
    await fail('10.0.0.1', 'alice', 20);
    now += 1_000;
    assert.strictEqual((await limiter.attempt('10.0.0.1', 'alice', valid)).result, 'hash');
  });

  it('should count together the addresses of a public IPv6 subnet, but not the local nor the IPv4-mapped ones', async () => {
    const retryAfter = async (ip: string) => (await limiter.attempt(ip, 'alice', valid)).retryAfter;
    await fail('2001:db8::1', 'alice');
    assert.strictEqual(await retryAfter('2001:db8::2'), 900);
    assert.strictEqual(await retryAfter('2001:db9::1'), 0);

    for (const [failing, other] of [
      ['fd00::10', 'fd00::20'],
      ['fe80::10%eth0', 'fe80::20%eth0'],
      ['::ffff:10.0.0.1', '::ffff:10.0.0.2']
    ]) {
      await fail(failing, 'alice');
      assert.strictEqual(await retryAfter(failing), 900, failing);
      assert.strictEqual(await retryAfter(other), 0, other);
    }
    assert.strictEqual(await retryAfter('10.0.0.1'), 900);
  });

  it('should tell once that an address is blocked, when the block starts', async () => {
    const onBlock = mock.fn();
    limiter = new AuthenticationLimiter(() => now, onBlock);
    const blocks = () => onBlock.mock.calls.map(call => call.arguments);

    await fail('10.0.0.1', 'alice', 9);
    assert.deepStrictEqual(blocks(), []);
    now += 60_000;
    await Promise.all(Array.from({ length: 20 }, () => limiter.attempt('10.0.0.1', 'alice', invalid)));
    assert.deepStrictEqual(blocks(), [['10.0.0.1', 14 * 60]]);

    // The next block is told too
    now += WINDOW_MS;
    await fail('10.0.0.1', 'alice', 20);
    assert.deepStrictEqual(blocks().slice(1), [['10.0.0.1', 900]]);

    // Once for the total of an address
    await Promise.all(Array.from({ length: 200 }, (_, i) => limiter.attempt('10.0.0.2', `login${i}`, invalid)));
    assert.deepStrictEqual(blocks().slice(2), [['10.0.0.2', 900]]);
  });

  it('should not share the failures with another limiter', async () => {
    await fail('10.0.0.1', 'alice');
    assert.strictEqual((await new AuthenticationLimiter(() => now).attempt('10.0.0.1', 'alice', valid)).result, 'hash');
  });

  it('should not depend on the clock of the machine', async () => {
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-02T00:00:00Z') });
    try {
      limiter = new AuthenticationLimiter();
      await fail('10.0.0.1', 'alice');
      mock.timers.setTime(new Date('2026-01-01T00:00:00Z').getTime());
      const { retryAfter } = await limiter.attempt('10.0.0.1', 'alice', valid);
      assert.ok(retryAfter > 0 && retryAfter <= 900);
    } finally {
      mock.timers.reset();
    }
  });

  it('should forget the ended windows', async () => {
    const { attemptsByKey } = limiter as unknown as { attemptsByKey: Map<string, unknown> };
    await fail('10.0.0.1', 'alice');
    await fail('10.0.0.2', 'alice');
    assert.strictEqual(attemptsByKey.size, 4);

    now += WINDOW_MS;
    await fail('10.0.0.3', 'alice', 1);
    assert.deepStrictEqual([...attemptsByKey.keys()], ['10.0.0.3 alice', '10.0.0.3']);

    // Nothing is kept for the successes
    await limiter.attempt('10.0.0.4', 'alice', valid);
    assert.strictEqual(attemptsByKey.size, 2);
  });
});
