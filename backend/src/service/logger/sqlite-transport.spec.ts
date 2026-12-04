import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type { LogRetention } from '../../../shared/model/domain/logs.model';

import type { PinoLog } from '../../model/logs.model';
import { reloadModule } from '../../tests/utils/test-utils';

const nodeRequire = createRequire(import.meta.url);

interface SqliteTransportOptions {
  filename: string;
  retention: LogRetention;
}

const RETENTION: LogRetention = { error: 90, info: 30, debug: 7, trace: 1 };
const DAY = 86_400_000;
const flushImmediates = async (count = 10) => {
  for (let i = 0; i < count; i++) await new Promise(resolve => setImmediate(resolve));
};
type CreateTransport = (opts: SqliteTransportOptions) => unknown;

let createTransport: CreateTransport;

// Per-test mock handles set up in beforeEach and used by the mock constructors
let mockRepoCount: ReturnType<typeof mock.fn>;
let mockRepoSaveAll: ReturnType<typeof mock.fn>;
let mockRepoDelete: ReturnType<typeof mock.fn>;
let mockRepoDeleteOlderThan: ReturnType<typeof mock.fn>;
let mockDbPragma: ReturnType<typeof mock.fn>;
let mockDbClose: ReturnType<typeof mock.fn>;
// Every test constructs a transport, which unconditionally logs via console.info — mock it here
// once instead of per-test so the real messages don't spam the test run's own output.
let consoleInfoSpy: ReturnType<typeof mock.method>;

// Capture build() arguments so tests can drive the source and close handlers
let capturedSourceFn: ((source: AsyncIterable<PinoLog>) => Promise<void>) | null = null;
let capturedCloseFn: (() => Promise<void>) | null = null;

before(() => {
  // Mock LogRepository — constructor captures the current per-test mock functions
  class LogRepositoryMock {
    count: ReturnType<typeof mock.fn>;
    saveAll: ReturnType<typeof mock.fn>;
    delete: ReturnType<typeof mock.fn>;
    deleteOlderThan: ReturnType<typeof mock.fn>;

    constructor(_db: unknown) {
      this.count = mockRepoCount;
      this.saveAll = mockRepoSaveAll;
      this.delete = mockRepoDelete;
      this.deleteOlderThan = mockRepoDeleteOlderThan;
    }
  }
  nodeRequire('../../repository/logs/log.repository');
  const logRepoPath = nodeRequire.resolve('../../repository/logs/log.repository');
  nodeRequire.cache[logRepoPath]!.exports = { __esModule: true, default: LogRepositoryMock };

  // Mock better-sqlite3 — returns an object with pragma/close captured per test
  const DatabaseMock = (_filename: string) => ({
    pragma: mockDbPragma,
    close: mockDbClose
  });
  nodeRequire('better-sqlite3');
  const sqlitePath = nodeRequire.resolve('better-sqlite3');
  nodeRequire.cache[sqlitePath]!.exports = DatabaseMock;

  // Mock pino-abstract-transport — captures the source and close handlers for test use
  const buildMock = (sourceFn: (source: AsyncIterable<PinoLog>) => Promise<void>, opts: { close: () => Promise<void> }) => {
    capturedSourceFn = sourceFn;
    capturedCloseFn = opts.close;
    return {};
  };
  nodeRequire('pino-abstract-transport');
  const pinoAbstractPath = nodeRequire.resolve('pino-abstract-transport');
  nodeRequire.cache[pinoAbstractPath]!.exports = { __esModule: true, default: buildMock };

  createTransport = reloadModule<{ default: CreateTransport }>(nodeRequire, './sqlite-transport').default;
});

beforeEach(() => {
  mockRepoCount = mock.fn(() => 0);
  mockRepoSaveAll = mock.fn();
  mockRepoDelete = mock.fn(() => 0);
  mockRepoDeleteOlderThan = mock.fn(() => 0);
  mockDbPragma = mock.fn();
  mockDbClose = mock.fn();
  capturedSourceFn = null;
  capturedCloseFn = null;
  consoleInfoSpy = mock.method(console, 'info', () => undefined);
  mock.timers.enable({ apis: ['setTimeout'] });
});

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

describe('SqliteTransport (createTransport)', () => {
  it('should initialise the database, set WAL pragmas, load log count, and schedule the first flush', () => {
    createTransport({ filename: 'test.db', retention: RETENTION });

    assert.ok(mockDbPragma.mock.calls.length >= 3, 'pragma should be called at least 3 times');
    assert.strictEqual(mockRepoCount.mock.calls.length, 1);
    assert.ok(capturedSourceFn !== null, 'build() source handler should be captured');
    assert.ok(capturedCloseFn !== null, 'build() close handler should be captured');
    assert.strictEqual(consoleInfoSpy.mock.calls.length, 1);
    assert.strictEqual(consoleInfoSpy.mock.calls[0].arguments[0], '0 logs in database');
  });

  it('should delete old logs when the database holds the maximum number of logs on construction', () => {
    mockRepoCount = mock.fn(() => 2_000_000);
    mockRepoDelete = mock.fn(() => 20);

    createTransport({ filename: 'test.db', retention: RETENTION });

    assert.strictEqual(mockRepoDelete.mock.calls.length, 1);
    assert.strictEqual(consoleInfoSpy.mock.calls.length, 2);
    // the excess and a fifth of the maximum
    assert.strictEqual(consoleInfoSpy.mock.calls[1].arguments[0], 'Removing 400000 rows from logs table');
  });

  it('should catch and log errors thrown during construction', () => {
    mockRepoCount = mock.fn(() => {
      throw new Error('DB init error');
    });
    const consoleSpy = mock.method(console, 'error', () => undefined);

    createTransport({ filename: 'test.db', retention: RETENTION });

    assert.ok(consoleSpy.mock.calls.length > 0);
    mock.restoreAll();
  });

  it('source handler should push each log into the batch via log()', async () => {
    createTransport({ filename: 'test.db', retention: RETENTION });

    const log: PinoLog = {
      msg: 'hello',
      level: '30',
      scopeType: 'internal',
      scopeId: null,
      scopeName: null,
      time: '2020-01-01T00:00:00.000Z'
    };

    async function* makeSource() {
      yield log;
    }

    await capturedSourceFn!(makeSource());

    // When the batch-write timer fires the log should be saved
    mock.timers.tick(700);
    assert.strictEqual(mockRepoSaveAll.mock.calls.length, 1);
    assert.deepStrictEqual(mockRepoSaveAll.mock.calls[0].arguments[0], [log]);
  });

  it('close handler should call writeLogs(true) and close the database', async () => {
    createTransport({ filename: 'test.db', retention: RETENTION });

    const log: PinoLog = {
      msg: 'bye',
      level: '20',
      scopeType: 'internal',
      scopeId: null,
      scopeName: null,
      time: '2020-01-01T00:00:00.000Z'
    };

    async function* makeSource() {
      yield log;
    }
    await capturedSourceFn!(makeSource());

    await capturedCloseFn!();

    assert.strictEqual(mockRepoSaveAll.mock.calls.length, 1);
    assert.strictEqual(mockDbClose.mock.calls.length, 1);
  });

  it('writeLogs should not call saveAll when batch is empty', () => {
    createTransport({ filename: 'test.db', retention: RETENTION });

    mock.timers.tick(700);

    assert.strictEqual(mockRepoSaveAll.mock.calls.length, 0);
    // Next interval should have been scheduled
    mock.timers.tick(700);
    assert.strictEqual(mockRepoSaveAll.mock.calls.length, 0);
  });

  it('writeLogs should call deleteOldLogs when total exceeds the maximum number of logs after flush', async () => {
    mockRepoCount = mock.fn(() => 1_999_990);
    mockRepoDelete = mock.fn(() => 10);

    createTransport({ filename: 'test.db', retention: RETENTION });

    // Add 15 logs (1,999,990 + 15 > 2,000,000)
    const logs = Array.from({ length: 15 }, (_, i) => ({
      msg: `log ${i}`,
      level: '30',
      scopeType: 'internal' as const,
      scopeId: null,
      scopeName: null,
      time: '2020-01-01T00:00:00.000Z'
    }));

    async function* makeSource() {
      for (const l of logs) yield l;
    }
    await capturedSourceFn!(makeSource());

    mock.timers.tick(700);

    assert.strictEqual(mockRepoSaveAll.mock.calls.length, 1);
    assert.strictEqual(mockRepoDelete.mock.calls.length, 1);
  });

  it('writeLogs should catch and log errors thrown by repository.saveAll', async () => {
    mockRepoSaveAll = mock.fn(() => {
      throw new Error('save error');
    });
    const consoleSpy = mock.method(console, 'error', () => undefined);

    createTransport({ filename: 'test.db', retention: RETENTION });

    const log: PinoLog = {
      msg: 'err',
      level: '50',
      scopeType: 'internal',
      scopeId: null,
      scopeName: null,
      time: '2020-01-01T00:00:00.000Z'
    };

    async function* makeSource() {
      yield log;
    }
    await capturedSourceFn!(makeSource());

    mock.timers.tick(700);

    assert.ok(consoleSpy.mock.calls.length > 0);
    mock.restoreAll();
  });

  it('writeLogs with ending=true should not reschedule the interval', async () => {
    createTransport({ filename: 'test.db', retention: RETENTION });

    const log: PinoLog = {
      msg: 'final',
      level: '30',
      scopeType: 'internal',
      scopeId: null,
      scopeName: null,
      time: '2020-01-01T00:00:00.000Z'
    };
    async function* makeSource() {
      yield log;
    }
    await capturedSourceFn!(makeSource());

    await capturedCloseFn!(); // calls writeLogs(ending=true)

    assert.strictEqual(mockRepoSaveAll.mock.calls.length, 1);
    // Ticking further should NOT trigger another saveAll (no rescheduled timer)
    mock.timers.tick(700);
    assert.strictEqual(mockRepoSaveAll.mock.calls.length, 1);
  });

  it('should remove old logs by chunks, letting other work run in between', async () => {
    mockRepoCount = mock.fn(() => 2_000_000);
    mockRepoDelete = mock.fn((count: number) => count);

    // 400,000 logs to remove
    createTransport({ filename: 'test.db', retention: RETENTION });
    // The first chunk is removed at once, the next one after other work
    assert.deepStrictEqual(
      mockRepoDelete.mock.calls.map(call => call.arguments[0]),
      [10_000]
    );
    await new Promise(resolve => setImmediate(resolve));

    assert.deepStrictEqual(
      mockRepoDelete.mock.calls.map(call => call.arguments[0]),
      [10_000, 10_000]
    );
  });

  it('should stop removing old logs once closed, and report a removal failure', async () => {
    mockRepoCount = mock.fn(() => 2_000_000);
    mockRepoDelete = mock.fn((count: number) => count);
    createTransport({ filename: 'test.db', retention: RETENTION });

    await capturedCloseFn!();
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(mockRepoDelete.mock.calls.length, 1);

    const consoleErrorSpy = mock.method(console, 'error', () => undefined);
    mockRepoDelete = mock.fn(() => {
      throw new Error('locked');
    });
    createTransport({ filename: 'test.db', retention: RETENTION });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepStrictEqual(consoleErrorSpy.mock.calls[0].arguments, ['Error while removing old logs: locked']);
  });

  it('should remove the expired logs of each level when it starts, then every hour', async () => {
    mock.timers.reset();
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-12-03T12:00:00.000Z') });
    const now = Date.now();
    const expectedCalls = [
      [['error', 'warn'], new Date(now - 90 * DAY).toISOString(), 10_000],
      [['info'], new Date(now - 30 * DAY).toISOString(), 10_000],
      [['debug'], new Date(now - 7 * DAY).toISOString(), 10_000],
      [['trace'], new Date(now - DAY).toISOString(), 10_000]
    ];

    createTransport({ filename: 'test.db', retention: RETENTION });
    mock.timers.tick(0);
    await flushImmediates();

    assert.deepStrictEqual(
      mockRepoDeleteOlderThan.mock.calls.map(call => call.arguments),
      expectedCalls
    );

    mock.timers.tick(3_600_000);
    await flushImmediates();
    assert.strictEqual(mockRepoDeleteOlderThan.mock.calls.length, 8);
  });

  it('should remove the expired logs by chunks', async () => {
    const deleted = [10_000, 3];
    mockRepoDeleteOlderThan = mock.fn(() => deleted.shift() ?? 0);

    createTransport({ filename: 'test.db', retention: RETENTION });
    mock.timers.tick(0);
    await flushImmediates();

    // two chunks for the errors and warnings, then one for each other level
    assert.deepStrictEqual(
      mockRepoDeleteOlderThan.mock.calls.map(call => call.arguments[0]),
      [['error', 'warn'], ['error', 'warn'], ['info'], ['debug'], ['trace']]
    );
  });

  it('should report a failure to remove the expired logs, and stop pruning once closed', async () => {
    const consoleErrorSpy = mock.method(console, 'error', () => undefined);
    mockRepoDeleteOlderThan = mock.fn(() => {
      throw new Error('locked');
    });

    createTransport({ filename: 'test.db', retention: RETENTION });
    mock.timers.tick(0);
    await flushImmediates();
    assert.deepStrictEqual(consoleErrorSpy.mock.calls[0].arguments, ['Error while removing expired logs: locked']);

    await capturedCloseFn!();
    mock.timers.tick(3_600_000);
    await flushImmediates();
    assert.strictEqual(mockRepoDeleteOlderThan.mock.calls.length, 1);
  });
});
