import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import Semaphore from './semaphore';

const flush = () => new Promise(resolve => setImmediate(resolve));

describe('Semaphore', () => {
  it('should give permits up to its limit, then make the others wait in order', async () => {
    const semaphore = new Semaphore(2);
    const order: Array<number> = [];

    const release1 = await semaphore.acquire();
    const release2 = await semaphore.acquire();
    const third = semaphore.acquire().then(release => {
      order.push(3);
      return release;
    });
    const fourth = semaphore.acquire().then(release => {
      order.push(4);
      return release;
    });
    await flush();
    assert.deepStrictEqual(order, []);
    assert.strictEqual(semaphore.active, 2);
    assert.strictEqual(semaphore.pending, 2);

    release1();
    const release3 = await third;
    assert.deepStrictEqual(order, [3]);
    assert.strictEqual(semaphore.active, 2);
    assert.strictEqual(semaphore.pending, 1);

    release2();
    const release4 = await fourth;
    assert.deepStrictEqual(order, [3, 4]);

    release3();
    release4();
    assert.strictEqual(semaphore.active, 0);
    assert.strictEqual(semaphore.pending, 0);
  });

  it('should ignore a permit given back twice', async () => {
    const semaphore = new Semaphore(1);
    const release = await semaphore.acquire();
    release();
    release();
    assert.strictEqual(semaphore.active, 0);

    // The second call did not give a permit away: there is still only one
    const releaseFirst = await semaphore.acquire();
    let secondGiven = false;
    const second = semaphore.acquire().then(releaseSecond => {
      secondGiven = true;
      return releaseSecond;
    });
    await flush();
    assert.strictEqual(secondGiven, false);
    assert.strictEqual(semaphore.pending, 1);

    releaseFirst();
    (await second)();
    assert.strictEqual(semaphore.active, 0);
  });

  it('should stop waiting for a permit when the signal is aborted', async () => {
    const semaphore = new Semaphore(1);
    const release = await semaphore.acquire();
    const controller = new AbortController();
    const waiting = semaphore.acquire(controller.signal);
    const next = semaphore.acquire();
    assert.strictEqual(semaphore.pending, 2);

    controller.abort(new Error('stopped'));
    await assert.rejects(waiting, { message: 'stopped' });
    assert.strictEqual(semaphore.pending, 1);

    // The permit goes to the next one waiting
    release();
    (await next)();
    assert.strictEqual(semaphore.active, 0);
  });

  it('should refuse at once with an aborted signal, and ignore an abort after the permit is given', async () => {
    const semaphore = new Semaphore(1);
    const controller = new AbortController();
    controller.abort(new Error('stopped'));
    await assert.rejects(semaphore.acquire(controller.signal), { message: 'stopped' });
    assert.strictEqual(semaphore.active, 0);

    const other = new AbortController();
    const release = await semaphore.acquire();
    const waiting = semaphore.acquire(other.signal);
    release();
    const releaseWaiting = await waiting;
    other.abort();
    assert.strictEqual(semaphore.active, 1);
    assert.strictEqual(semaphore.pending, 0);
    releaseWaiting();
    assert.strictEqual(semaphore.active, 0);
  });
});
