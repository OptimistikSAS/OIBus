import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import testData from '../../tests/utils/test-data';
import ConnectionTracker from './connection-tracker';

describe('ConnectionTracker', () => {
  let tracker: ConnectionTracker;

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });
    tracker = new ConnectionTracker();
  });

  afterEach(() => {
    mock.timers.reset();
  });

  it('should report nothing for a connector never connected', () => {
    tracker.disconnected(false);
    mock.timers.tick(10_000);

    assert.deepStrictEqual(tracker.take(), { disconnections: 0, connectedDuration: 0 });
  });

  it('should count the connected time across periods and the lost connections only', () => {
    tracker.connected();
    mock.timers.tick(10_000);
    // Confirmed again without a disconnection: still connected since the first time
    tracker.connected();
    mock.timers.tick(10_000);

    assert.deepStrictEqual(tracker.take(), { disconnections: 0, connectedDuration: 20_000 });

    mock.timers.tick(5_000);
    tracker.disconnected(false);
    mock.timers.tick(5_000);
    tracker.connected();
    mock.timers.tick(5_000);
    tracker.disconnected(true);

    assert.deepStrictEqual(tracker.take(), { disconnections: 1, connectedDuration: 10_000 });
    assert.deepStrictEqual(tracker.take(), { disconnections: 0, connectedDuration: 0 });
  });
});
