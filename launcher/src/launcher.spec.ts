import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import type { ChildProcessWithoutNullStreams } from 'child_process';

import Launcher from './launcher';

type MockFn = ReturnType<typeof mock.fn>;

// A minimal ChildProcess stand-in that extends EventEmitter (gives proper `on` return type)
// and provides all non-EventEmitter required fields of ChildProcessWithoutNullStreams.
class MockChildProcess extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdio: ChildProcessWithoutNullStreams['stdio'];
  connected = false;
  readonly killMock: MockFn = mock.fn(() => true);

  constructor() {
    super();
    this.stdio = [this.stdin, this.stdout, this.stderr, undefined, undefined];
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killMock(signal);
    return true;
  }

  send(): boolean {
    return false;
  }

  disconnect(): void {
    // noop
  }

  unref(): void {
    // noop
  }

  ref(): void {
    // noop
  }
}

const createdDirectories: Array<string> = [];

const createTempDir = (): string => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-test-'));
  createdDirectories.push(tempDir);
  return tempDir;
};

afterEach(() => {
  while (createdDirectories.length > 0) {
    const directory = createdDirectories.pop();
    if (directory) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
  mock.reset();
});

describe('Launcher', () => {
  let workDir: string;
  let updateDir: string;
  let backupDir: string;
  let configDir: string;

  const launcherInstances: Array<Launcher> = [];

  const createAndTrackLauncher = (
    wd: string,
    ud: string,
    bd: string,
    cd: string,
    version: boolean,
    processArgs: Array<string>
  ): Launcher => {
    const launcher = new Launcher(wd, ud, bd, cd, version, processArgs);
    launcherInstances.push(launcher);
    return launcher;
  };

  beforeEach(() => {
    workDir = createTempDir();
    updateDir = createTempDir();
    backupDir = createTempDir();
    configDir = createTempDir();
    // Launcher logs unconditionally on most operations (start/stop/update/rollback/...) —
    // mock it globally here so real output doesn't leak into the test run.
    mock.method(console, 'info', () => undefined);
    mock.method(console, 'error', () => undefined);
    mock.timers.enable();
  });

  afterEach(() => {
    launcherInstances.forEach(launcher => {
      launcher.stop();
    });
    launcherInstances.length = 0;
    mock.timers.reset();
  });

  describe('constructor', () => {
    it('initializes with provided directories', () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, ['node', 'script.js', '--config', './data']);

      assert.ok(launcher instanceof Launcher);
    });

    it('passes the absolute config path to spawn when starting', async () => {
      mock.method(os, 'type', () => 'Linux');
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, ['node', 'script.js', '--config', './data']);
      const oibusPath = path.resolve(workDir, 'oibus');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');

      const spawnMock = mock.method(cp, 'spawn', () => new MockChildProcess());

      await launcher.start();
      launcher.stop();

      assert.ok(spawnMock.mock.calls.length > 0);
      const spawnArgs = spawnMock.mock.calls[0].arguments[1] as Array<string>;
      assert.ok(spawnArgs.includes(configDir));
      assert.ok(spawnArgs.includes('--launcherVersion'));
    });
  });

  describe('getOibusExecutable', () => {
    it('returns oibus.exe on Windows', () => {
      mock.method(os, 'type', () => 'Windows_NT');

      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const executable = launcher.getOibusExecutable();

      assert.strictEqual(executable, 'oibus.exe');
    });

    it('returns oibus on non-Windows', () => {
      mock.method(os, 'type', () => 'Linux');

      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const executable = launcher.getOibusExecutable();

      assert.strictEqual(executable, 'oibus');
    });
  });

  describe('getOibusLauncherExecutable', () => {
    it('returns oibus-launcher_backup.exe on Windows', () => {
      mock.method(os, 'type', () => 'Windows_NT');

      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const executable = launcher.getOibusLauncherExecutable();

      assert.strictEqual(executable, 'oibus-launcher_backup.exe');
    });

    it('returns oibus-launcher_backup on non-Windows', () => {
      mock.method(os, 'type', () => 'Linux');

      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const executable = launcher.getOibusLauncherExecutable();

      assert.strictEqual(executable, 'oibus-launcher_backup');
    });
  });

  describe('getOibusPath', () => {
    it('returns resolved path to oibus executable in workDir', () => {
      mock.method(os, 'type', () => 'Linux');
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = launcher.getOibusPath();

      assert.strictEqual(oibusPath, path.resolve(workDir, 'oibus'));
    });
  });

  describe('getOibusUpdatePath', () => {
    it('returns resolved path to oibus executable in updateDir/binaries', () => {
      mock.method(os, 'type', () => 'Linux');
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const updatePath = launcher.getOibusUpdatePath();

      assert.strictEqual(updatePath, path.resolve(updateDir, 'binaries', 'oibus'));
    });
  });

  describe('getOibusBackupPath', () => {
    it('returns resolved path to oibus executable in backupDir', () => {
      mock.method(os, 'type', () => 'Linux');
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const backupPath = launcher.getOibusBackupPath();

      assert.strictEqual(backupPath, path.resolve(backupDir, 'oibus'));
    });
  });

  describe('getOibusLauncherBackupPath', () => {
    it('returns resolved path to launcher backup in current working directory', () => {
      mock.method(os, 'type', () => 'Linux');
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const launcherBackupPath = launcher.getOibusLauncherBackupPath();

      assert.strictEqual(launcherBackupPath, path.resolve(process.cwd(), 'oibus-launcher_backup'));
    });
  });

  describe('checkForUpdate', () => {
    beforeEach(() => {
      mock.method(os, 'type', () => 'Linux');
    });

    it('returns true when update file exists', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const updateBinaryPath = path.resolve(updateDir, 'binaries', 'oibus');
      fs.mkdirSync(path.dirname(updateBinaryPath), { recursive: true });
      fs.writeFileSync(updateBinaryPath, 'binary content');

      const hasUpdate = await launcher.checkForUpdate();

      assert.strictEqual(hasUpdate, true);
    });

    it('returns false when update file does not exist', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);

      const hasUpdate = await launcher.checkForUpdate();

      assert.strictEqual(hasUpdate, false);
    });
  });

  describe('stop', () => {
    beforeEach(() => {
      mock.method(os, 'type', () => 'Linux');
    });

    it('kills child process when it exists', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');
      const mockChild = new MockChildProcess();
      mock.method(cp, 'spawn', () => mockChild);

      await launcher.start();
      launcher.stop();
      launcher.stop();

      assert.ok(mockChild.killMock.mock.calls.length > 0);
      assert.deepStrictEqual(mockChild.killMock.mock.calls[0].arguments, ['SIGINT']);
    });

    it('cancels the started timer so that nothing keeps the launcher running', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');
      mock.method(cp, 'spawn', () => new MockChildProcess());
      const handleOibusStartedMock = mock.method(launcher, 'handleOibusStarted', () => Promise.resolve());

      await launcher.start();
      launcher.stop();
      mock.timers.tick(30000);

      assert.strictEqual(handleOibusStartedMock.mock.calls.length, 0);
    });

    it('cancels the started timer of a previous start when OIBus restarted within its delay', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');
      const mockChildren: Array<MockChildProcess> = [];
      mock.method(cp, 'spawn', () => {
        const child = new MockChildProcess();
        mockChildren.push(child);
        return child;
      });
      const handleOibusStartedMock = mock.method(launcher, 'handleOibusStarted', () => Promise.resolve());

      await launcher.start();
      mock.timers.tick(10000);
      // OIBus exits by itself (a restart asked from the interface): the launcher starts it again
      const closeListener = mockChildren[0].rawListeners('close').at(-1) as (code: number | null) => Promise<void>;
      await closeListener(0);
      assert.strictEqual(mockChildren.length, 2);
      launcher.stop();
      mock.timers.tick(30000);

      assert.strictEqual(handleOibusStartedMock.mock.calls.length, 0);
    });

    describe('when OIBus stops within the delay of the started timer', () => {
      const startedDelay = 30000;
      const binaryPath = () => path.join(workDir, 'oibus');
      const backupPath = () => path.join(backupDir, 'oibus');
      const stageUpdate = (content: string) => {
        fs.mkdirSync(path.join(updateDir, 'binaries'), { recursive: true });
        fs.writeFileSync(path.join(updateDir, 'binaries', 'oibus'), content);
      };
      const closeLastChild = (children: Array<MockChildProcess>) =>
        (children.at(-1)!.rawListeners('close').at(-1) as (code: number | null) => Promise<void>)(1);
      let children: Array<MockChildProcess>;

      beforeEach(() => {
        children = [];
        mock.method(cp, 'spawn', () => {
          children.push(new MockChildProcess());
          return children.at(-1);
        });
        fs.writeFileSync(binaryPath(), 'previous version');
        fs.mkdirSync(path.join(configDir, 'cache'));
        fs.writeFileSync(path.join(configDir, 'cache', 'data.txt'), 'previous data');
      });

      it('keeps the backup of an update while it is restored', async () => {
        stageUpdate('new version');
        const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
        const handleOibusStartedMock = mock.method(launcher, 'handleOibusStarted');
        await launcher.start();
        assert.strictEqual(fs.readFileSync(binaryPath(), 'utf8'), 'new version');
        fs.writeFileSync(path.join(configDir, 'cache', 'data.txt'), 'new data');

        const rollback = launcher.rollback.bind(launcher);
        mock.method(launcher, 'rollback', async () => {
          mock.timers.tick(startedDelay);
          await rollback();
        });
        await closeLastChild(children);

        assert.strictEqual(handleOibusStartedMock.mock.callCount(), 0);
        assert.strictEqual(children.length, 2);
        assert.strictEqual(fs.readFileSync(binaryPath(), 'utf8'), 'previous version');
        assert.strictEqual(fs.readFileSync(path.join(configDir, 'cache', 'data.txt'), 'utf8'), 'previous data');
      });

      it('keeps the backup made by an update which is being installed', async () => {
        const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
        const handleOibusStartedMock = mock.method(launcher, 'handleOibusStarted');
        await launcher.start();

        // OIBus downloads an update, then stops to have it installed
        stageUpdate('new version');
        const update = launcher.update.bind(launcher);
        mock.method(launcher, 'update', async () => {
          await update();
          mock.timers.tick(startedDelay);
        });
        await closeLastChild(children);

        assert.strictEqual(handleOibusStartedMock.mock.callCount(), 0);
        assert.strictEqual(fs.readFileSync(backupPath(), 'utf8'), 'previous version');
      });
    });

    it('handles stop when no child exists', () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      assert.doesNotThrow(() => launcher.stop());
    });
  });

  describe('start', () => {
    beforeEach(() => {
      mock.method(os, 'type', () => 'Linux');
    });

    it('starts OIBus without update when no update exists', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');

      const mockChild = new MockChildProcess();
      const spawnMock = mock.method(cp, 'spawn', () => mockChild);

      await launcher.start();
      launcher.stop();

      assert.ok(spawnMock.mock.calls.length > 0);
      assert.strictEqual(spawnMock.mock.calls[0].arguments[0], oibusPath);
      assert.deepStrictEqual(spawnMock.mock.calls[0].arguments[2], { cwd: workDir });
      assert.ok(mockChild.stdout.listenerCount('data') > 0);
      assert.ok(mockChild.stderr.listenerCount('data') > 0);
      assert.ok(mockChild.listenerCount('close') > 0);
      assert.ok(mockChild.listenerCount('error') > 0);
    });

    it('handles stdout data events', async () => {
      const consoleInfoMock = mock.method(console, 'info', () => undefined);
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');

      const mockChild = new MockChildProcess();
      mock.method(cp, 'spawn', () => mockChild);

      await launcher.start();
      launcher.stop();

      mockChild.stdout.write(Buffer.from('test stdout output'));

      assert.ok(consoleInfoMock.mock.calls.some(c => c.arguments[0] === 'OIBus stdout: test stdout output'));
    });

    it('handles stderr data events', async () => {
      const consoleErrorMock = mock.method(console, 'error', () => undefined);
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');

      const mockChild = new MockChildProcess();
      mock.method(cp, 'spawn', () => mockChild);

      await launcher.start();
      launcher.stop();

      mockChild.stderr.write(Buffer.from('test stderr output'));

      assert.ok(consoleErrorMock.mock.calls.some(c => c.arguments[0] === 'OIBus stderr: test stderr output'));
    });

    it('performs update when update exists and version is false', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      const updatePath = path.resolve(updateDir, 'binaries', 'oibus');
      fs.mkdirSync(path.dirname(updatePath), { recursive: true });
      fs.writeFileSync(updatePath, 'new binary');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'old binary');

      mock.method(cp, 'spawn', () => new MockChildProcess());

      await launcher.start();
      launcher.stop();

      assert.ok(fs.existsSync(path.resolve(backupDir, 'oibus')));
    });

    it('skips update when version is true even if update exists', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, true, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      const updatePath = path.resolve(updateDir, 'binaries', 'oibus');
      fs.mkdirSync(path.dirname(updatePath), { recursive: true });
      fs.writeFileSync(updatePath, 'new binary');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'old binary');

      mock.method(cp, 'spawn', () => new MockChildProcess());

      await launcher.start();
      launcher.stop();

      assert.strictEqual(fs.existsSync(path.resolve(backupDir, 'oibus')), false);
    });

    it('handles child process close event with updated flag', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');

      const mockChild = new MockChildProcess();
      mock.method(cp, 'spawn', () => mockChild);

      await launcher.start();
      launcher.stop();
      const updatePath = path.resolve(updateDir, 'binaries', 'oibus');
      fs.mkdirSync(path.dirname(updatePath), { recursive: true });
      fs.writeFileSync(updatePath, 'new binary');
      await launcher.start();
      launcher.stop();

      const closeListeners = mockChild.rawListeners('close');
      if (closeListeners.length > 0) {
        await (closeListeners[closeListeners.length - 1] as (code: number | null) => Promise<void>)(0);
      }
    });

    it('handles child process close event when not stopping and not in version mode', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');

      const mockChild = new MockChildProcess();
      let spawnCallCount = 0;
      mock.method(cp, 'spawn', () => {
        spawnCallCount += 1;
        return mockChild;
      });

      await launcher.start();
      const initialCallCount = spawnCallCount;

      const [closeListener] = mockChild.rawListeners('close') as Array<(code: number | null) => Promise<void>>;
      if (closeListener) {
        await closeListener(0);
      }

      assert.ok(spawnCallCount > initialCallCount);

      launcher.stop();
    });

    it('handles child process close event when stopping is true', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');

      const mockChild = new MockChildProcess();
      let secondStartCallCount = 0;
      mock.method(cp, 'spawn', () => {
        secondStartCallCount += 1;
        return mockChild;
      });

      await launcher.start();
      launcher.stop();

      secondStartCallCount = 0;

      const [closeListener] = mockChild.rawListeners('close') as Array<(code: number | null) => Promise<void>>;
      if (closeListener) {
        await closeListener(0);
      }

      assert.strictEqual(secondStartCallCount, 0);
    });

    it('handles child process close event in version mode with non-zero code', async () => {
      const exitMock = mock.method(process, 'exit', (_code?: number | string | null) => undefined as never);
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, true, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');

      const mockChild = new MockChildProcess();
      mock.method(cp, 'spawn', () => mockChild);

      await launcher.start();
      launcher.stop();

      const [closeListener] = mockChild.rawListeners('close') as Array<(code: number | null) => Promise<void>>;
      if (closeListener) {
        await closeListener(1);
      }

      assert.ok(exitMock.mock.calls.some(c => c.arguments[0] === 1));
    });

    it('handles child process close event in version mode with zero code', async () => {
      const exitMock = mock.method(process, 'exit', (_code?: number | string | null) => undefined as never);
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, true, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');

      const mockChild = new MockChildProcess();
      mock.method(cp, 'spawn', () => mockChild);

      await launcher.start();
      launcher.stop();

      const [closeListener] = mockChild.rawListeners('close') as Array<(code: number | null) => Promise<void>>;
      if (closeListener) {
        await closeListener(0);
      }

      assert.ok(exitMock.mock.calls.some(c => c.arguments[0] === 0));
    });

    it('handles child process error event', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');

      const mockChild = new MockChildProcess();
      mock.method(cp, 'spawn', () => mockChild);

      await launcher.start();
      launcher.stop();

      const [errorListener] = mockChild.rawListeners('error') as Array<(error: Error) => void>;
      if (errorListener) {
        errorListener(new Error('Spawn failed'));
      }
    });

    it('handles child process error event in version mode', async () => {
      const exitMock = mock.method(process, 'exit', (_code?: number | string | null) => undefined as never);
      const consoleInfoMock = mock.method(console, 'info', () => undefined);
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, true, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');

      const mockChild = new MockChildProcess();
      mock.method(cp, 'spawn', () => mockChild);

      await launcher.start();
      launcher.stop();

      const [errorListener] = mockChild.rawListeners('error') as Array<(error: Error) => void>;
      if (errorListener) {
        errorListener(new Error('Spawn failed'));
      }

      assert.ok(consoleInfoMock.mock.calls.some(c => (c.arguments[0] as string).includes('Launcher version:')));
      assert.ok(exitMock.mock.calls.some(c => c.arguments[0] === 1));
    });

    it('handles spawn exception', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      const backupPath = launcher.getOibusBackupPath();
      const dataFolderBackup = path.resolve(backupDir, 'data-folder');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'old binary');
      fs.mkdirSync(path.dirname(backupPath), { recursive: true });
      fs.writeFileSync(backupPath, 'old binary');
      fs.mkdirSync(dataFolderBackup, { recursive: true });
      fs.writeFileSync(oibusPath, 'new binary');

      let callCount = 0;
      mock.method(cp, 'spawn', () => {
        callCount += 1;
        if (callCount === 1) {
          throw new Error('Spawn error');
        }
        return new MockChildProcess();
      });

      await launcher.start();
      launcher.stop();
      assert.ok(callCount > 0);
    });

    it('handles spawn exception in version mode', async () => {
      const exitMock = mock.method(process, 'exit', (_code?: number | string | null) => undefined as never);
      const consoleInfoMock = mock.method(console, 'info', () => undefined);
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, true, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');

      mock.method(cp, 'spawn', () => {
        throw new Error('Spawn error');
      });

      await launcher.start();
      launcher.stop();

      assert.ok(consoleInfoMock.mock.calls.some(c => (c.arguments[0] as string).includes('Launcher version:')));
      assert.ok(exitMock.mock.calls.some(c => c.arguments[0] === 1));
    });
  });

  describe('rollback', () => {
    beforeEach(() => {
      mock.method(os, 'type', () => 'Linux');
    });

    it('restarts the rolled-back binary when it also crashes after a failed update', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      const updatePath = path.resolve(updateDir, 'binaries', 'oibus');

      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'original binary');
      fs.mkdirSync(path.dirname(updatePath), { recursive: true });
      fs.writeFileSync(updatePath, 'new binary');

      const mockChildren: Array<MockChildProcess> = [];
      let spawnCount = 0;
      mock.method(cp, 'spawn', () => {
        spawnCount += 1;
        const child = new MockChildProcess();
        mockChildren.push(child);
        return child;
      });

      // start() detects the update binary, runs update(), then spawns new binary
      await launcher.start();
      assert.strictEqual(spawnCount, 1);

      // Simulate new (updated) binary crashing → triggers rollback + restart of old binary
      const firstCloseListener = mockChildren[0].rawListeners('close').at(-1) as (code: number | null) => Promise<void>;
      await firstCloseListener(1);
      assert.strictEqual(spawnCount, 2);

      // Simulate rolled-back binary also crashing.
      // Before the fix, stopping=true was left over from stop() called during rollback,
      // so the close handler would skip restart. After the fix stopping=false, so it restarts.
      const secondCloseListener = mockChildren[1].rawListeners('close').at(-1) as (code: number | null) => Promise<void>;
      await secondCloseListener(1);
      assert.strictEqual(spawnCount, 3);

      launcher.stop();
    });
  });

  describe('update', () => {
    beforeEach(() => {
      mock.method(os, 'type', () => 'Linux');
    });

    it('performs update with default backup folders', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      const updatePath = path.resolve(updateDir, 'binaries', 'oibus');
      fs.mkdirSync(path.dirname(updatePath), { recursive: true });
      fs.writeFileSync(updatePath, 'new binary');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'old binary');

      await launcher.update();

      assert.ok(fs.existsSync(path.resolve(backupDir, 'oibus')));
      assert.ok(fs.existsSync(oibusPath));
    });

    // Windows reports every file as 0o666 whatever chmod sets: the mode can only be checked elsewhere
    it('makes the new binary executable', { skip: process.platform === 'win32' }, async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      const updatePath = path.resolve(updateDir, 'binaries', 'oibus');
      fs.mkdirSync(path.dirname(updatePath), { recursive: true });
      // extracted without its permissions
      fs.writeFileSync(updatePath, 'new binary', { mode: 0o644 });
      fs.chmodSync(updatePath, 0o644);
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'old binary');

      await launcher.update();

      assert.strictEqual(fs.statSync(oibusPath).mode & 0o777, 0o755);
    });

    it('does not change the permissions of the binary on Windows', async () => {
      mock.method(os, 'type', () => 'Windows_NT');
      const chmodMock = mock.method(fsp, 'chmod', () => Promise.resolve());
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus.exe');
      const updatePath = path.resolve(updateDir, 'binaries', 'oibus.exe');
      fs.mkdirSync(path.dirname(updatePath), { recursive: true });
      fs.writeFileSync(updatePath, 'new binary');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'old binary');

      await launcher.update();

      assert.strictEqual(chmodMock.mock.callCount(), 0);
    });

    it('performs update with custom backup folders from update.json', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      const updatePath = path.resolve(updateDir, 'binaries', 'oibus');
      fs.mkdirSync(path.dirname(updatePath), { recursive: true });
      fs.writeFileSync(updatePath, 'new binary');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'old binary');
      mock.method(fsp, 'readFile', () => JSON.stringify({ backupFolders: 'logs/*' }));

      await launcher.update();

      assert.ok(fs.existsSync(path.resolve(backupDir, 'oibus')));
    });

    it('performs update with update.json that has no backupFolders property', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      const updatePath = path.resolve(updateDir, 'binaries', 'oibus');
      fs.mkdirSync(path.dirname(updatePath), { recursive: true });
      fs.writeFileSync(updatePath, 'new binary');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'old binary');
      mock.method(fsp, 'readFile', () => JSON.stringify({}));

      await launcher.update();

      assert.ok(fs.existsSync(path.resolve(backupDir, 'oibus')));
    });

    it('handles missing update.json file', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      const updatePath = path.resolve(updateDir, 'binaries', 'oibus');
      fs.mkdirSync(path.dirname(updatePath), { recursive: true });
      fs.writeFileSync(updatePath, 'new binary');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'old binary');

      await launcher.update();

      assert.ok(fs.existsSync(path.resolve(backupDir, 'oibus')));
    });

    it('cleans up update directory after update', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      const updatePath = path.resolve(updateDir, 'binaries', 'oibus');
      const otherFile = path.resolve(updateDir, 'other-file.txt');
      fs.mkdirSync(path.dirname(updatePath), { recursive: true });
      fs.writeFileSync(updatePath, 'new binary');
      fs.writeFileSync(otherFile, 'other content');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'old binary');

      await launcher.update();

      assert.strictEqual(fs.existsSync(otherFile), false);
    });

    it('handles errors when cleaning up update directory', async () => {
      const consoleErrorMock = mock.method(console, 'error', () => undefined);
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      const updatePath = path.resolve(updateDir, 'binaries', 'oibus');
      const problematicFile = path.resolve(updateDir, 'problematic-file.txt');
      fs.mkdirSync(path.dirname(updatePath), { recursive: true });
      fs.writeFileSync(updatePath, 'new binary');
      fs.writeFileSync(problematicFile, 'problematic content');
      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'old binary');

      const originalRm = fs.promises.rm.bind(fs.promises);
      mock.method(fs.promises, 'rm', (target: Parameters<typeof fs.promises.rm>[0], options?: Parameters<typeof fs.promises.rm>[1]) => {
        const targetPath = typeof target === 'string' ? target : String(target);
        if (targetPath.includes(updateDir) && !targetPath.includes('binaries')) {
          if (targetPath === problematicFile) {
            throw new Error('Permission denied');
          }
        }
        return originalRm(target, options!);
      });

      await launcher.update();

      assert.ok(consoleErrorMock.mock.calls.length > 0);
    });
  });

  describe('rollback', () => {
    beforeEach(() => {
      mock.method(os, 'type', () => 'Linux');
    });

    it('rolls back binary and data folder', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      const backupPath = path.resolve(backupDir, 'oibus');
      const dataFolderBackup = path.resolve(backupDir, 'data-folder');
      const dataFile = path.join(dataFolderBackup, 'test.txt');

      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(backupPath, 'backup binary');
      fs.mkdirSync(dataFolderBackup, { recursive: true });
      fs.writeFileSync(dataFile, 'backup data');

      await launcher.rollback();

      assert.ok(fs.existsSync(oibusPath));
      assert.ok(fs.existsSync(path.join(configDir, 'test.txt')));
      assert.strictEqual(fs.existsSync(dataFolderBackup), false);
    });

    describe('with databases', () => {
      let launcher: Launcher;
      let backupCacheDir: string;
      let cacheDir: string;

      const read = (file: string): string => fs.readFileSync(path.join(cacheDir, file), 'utf8');

      const failToRemove = (file: string): void => {
        const originalRm = fsp.rm.bind(fsp);
        mock.method(fsp, 'rm', (target: string, options?: Parameters<typeof fsp.rm>[1]) =>
          target === file ? Promise.reject(new Error(`EBUSY: resource busy or locked, unlink '${file}'`)) : originalRm(target, options)
        );
      };

      beforeEach(() => {
        launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
        fs.writeFileSync(path.resolve(backupDir, 'oibus'), 'backup binary');
        backupCacheDir = path.resolve(backupDir, 'data-folder', 'cache');
        cacheDir = path.join(configDir, 'cache');
        fs.mkdirSync(backupCacheDir, { recursive: true });
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.writeFileSync(path.join(backupCacheDir, 'cache.db'), 'old');
        for (const file of ['cache.db', 'cache.db-wal', 'cache.db-shm', 'cache.db-journal']) {
          fs.writeFileSync(path.join(cacheDir, file), 'new');
        }
      });

      it('removes the journals left by the new version', async () => {
        fs.mkdirSync(path.join(backupCacheDir, 'sub'));
        fs.mkdirSync(path.join(cacheDir, 'sub'));
        fs.writeFileSync(path.join(backupCacheDir, 'sub', 'other.db'), 'old');
        fs.writeFileSync(path.join(cacheDir, 'sub', 'other.db-wal'), 'new');

        await launcher.rollback();

        assert.deepStrictEqual(fs.readdirSync(cacheDir).sort(), ['cache.db', 'sub']);
        assert.strictEqual(read('cache.db'), 'old');
        assert.deepStrictEqual(fs.readdirSync(path.join(cacheDir, 'sub')), ['other.db']);
      });

      it('restores the journals which are in the backup', async () => {
        fs.writeFileSync(path.join(backupCacheDir, 'cache.db-wal'), 'old');

        await launcher.rollback();

        assert.deepStrictEqual(fs.readdirSync(cacheDir).sort(), ['cache.db', 'cache.db-wal']);
        assert.strictEqual(read('cache.db-wal'), 'old');
      });

      it('does not remove any other file', async () => {
        fs.writeFileSync(path.join(backupCacheDir, 'data.csv'), 'old');
        const otherFiles = ['data.csv-wal', 'file.txt', 'not-in-backup.db', 'not-in-backup.db-wal'];
        otherFiles.forEach(file => fs.writeFileSync(path.join(cacheDir, file), 'new'));
        fs.writeFileSync(path.join(configDir, 'oibus.db-journal'), 'new');

        await launcher.rollback();

        assert.deepStrictEqual(fs.readdirSync(cacheDir).sort(), ['cache.db', 'data.csv', ...otherFiles].sort());
        assert.ok(fs.existsSync(path.join(configDir, 'oibus.db-journal')));
      });

      for (const suffix of ['-wal', '-journal']) {
        it(`does not restore a database whose ${suffix} file can not be removed`, async () => {
          const consoleErrorMock = mock.method(console, 'error', () => undefined);
          fs.writeFileSync(path.join(backupCacheDir, `cache.db${suffix}`), 'old');
          fs.writeFileSync(path.join(backupCacheDir, 'other.db'), 'old');
          failToRemove(path.join(cacheDir, `cache.db${suffix}`));

          await launcher.rollback();

          assert.strictEqual(fs.readFileSync(path.resolve(workDir, 'oibus'), 'utf8'), 'backup binary');
          assert.strictEqual(read('cache.db'), 'new');
          assert.strictEqual(read(`cache.db${suffix}`), 'new');
          assert.strictEqual(read('other.db'), 'old');
          assert.ok(consoleErrorMock.mock.calls.some(c => /cache\.db not restored: EBUSY/.test(c.arguments[0] as string)));
        });
      }

      it('restores a database whose -shm file can not be removed', async () => {
        fs.writeFileSync(path.join(backupCacheDir, 'cache.db-shm'), 'old');
        failToRemove(path.join(cacheDir, 'cache.db-shm'));

        await launcher.rollback();

        assert.deepStrictEqual(fs.readdirSync(cacheDir).sort(), ['cache.db', 'cache.db-shm']);
        assert.strictEqual(read('cache.db'), 'old');
        assert.strictEqual(read('cache.db-shm'), 'new');
      });

      it('waits for the new version to have exited, then starts the previous binary even if a file is locked', async () => {
        fs.rmSync(path.resolve(backupDir, 'oibus'));
        fs.writeFileSync(path.resolve(workDir, 'oibus'), 'previous binary');
        fs.mkdirSync(path.resolve(updateDir, 'binaries'));
        fs.writeFileSync(path.resolve(updateDir, 'binaries', 'oibus'), 'new binary');
        const children: Array<MockChildProcess> = [];
        mock.method(cp, 'spawn', () => {
          children.push(new MockChildProcess());
          return children.at(-1);
        });
        const rollbackMock = mock.method(launcher, 'rollback');
        await launcher.start();
        failToRemove(path.join(cacheDir, 'cache.db-wal'));

        // Only 'close' tells that the process has ended and that its outputs are closed
        children[0].emit('error', new Error('error'));
        children[0].emit('exit', 1);
        assert.strictEqual(rollbackMock.mock.callCount(), 0);

        await (children[0].rawListeners('close')[0] as (code: number | null) => Promise<void>)(1);

        assert.strictEqual(rollbackMock.mock.callCount(), 1);
        assert.strictEqual(children.length, 2);
        assert.strictEqual(fs.readFileSync(path.resolve(workDir, 'oibus'), 'utf8'), 'previous binary');
      });
    });
  });

  describe('handleOibusStarted', () => {
    beforeEach(() => {
      mock.method(os, 'type', () => 'Linux');
    });

    it('cleans up backup files and settings', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const oibusPath = path.resolve(workDir, 'oibus');
      const backupPath = path.resolve(backupDir, 'oibus');
      const launcherBackupPath = path.resolve(process.cwd(), 'oibus-launcher_backup');
      const dataFolderBackup = path.resolve(backupDir, 'data-folder');
      const updateSettingsPath = path.resolve(process.cwd(), 'update.json');

      fs.mkdirSync(workDir, { recursive: true });
      fs.writeFileSync(oibusPath, 'binary');
      fs.writeFileSync(backupPath, 'backup');
      fs.writeFileSync(launcherBackupPath, 'launcher backup');
      fs.mkdirSync(dataFolderBackup, { recursive: true });
      fs.writeFileSync(updateSettingsPath, '{}');

      mock.method(cp, 'spawn', () => new MockChildProcess());

      await launcher.start();
      launcher.stop();
      await launcher.handleOibusStarted();

      assert.strictEqual(fs.existsSync(backupPath), false);
      assert.strictEqual(fs.existsSync(launcherBackupPath), false);
      assert.strictEqual(fs.existsSync(dataFolderBackup), false);
      assert.strictEqual(fs.existsSync(updateSettingsPath), false);
    });

    it('handles handleOibusStarted when startedTimeout is null', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const backupPath = path.resolve(backupDir, 'oibus');
      const launcherBackupPath = path.resolve(process.cwd(), 'oibus-launcher_backup');
      const dataFolderBackup = path.resolve(backupDir, 'data-folder');
      const updateSettingsPath = path.resolve(process.cwd(), 'update.json');

      fs.writeFileSync(backupPath, 'backup');
      fs.writeFileSync(launcherBackupPath, 'launcher backup');
      fs.mkdirSync(dataFolderBackup, { recursive: true });
      fs.writeFileSync(updateSettingsPath, '{}');

      await launcher.handleOibusStarted();

      assert.strictEqual(fs.existsSync(backupPath), false);
      assert.strictEqual(fs.existsSync(launcherBackupPath), false);
      assert.strictEqual(fs.existsSync(dataFolderBackup), false);
      assert.strictEqual(fs.existsSync(updateSettingsPath), false);
    });
  });

  describe('backupDataFolder', () => {
    beforeEach(() => {
      mock.method(os, 'type', () => 'Linux');
    });

    it('backs up data folder matching pattern', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const cacheDir = path.join(configDir, 'cache');
      const cacheFile = path.join(cacheDir, 'file.txt');
      const otherDir = path.join(configDir, 'other');
      const otherFile = path.join(otherDir, 'file.txt');

      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(cacheFile, 'cache content');
      fs.mkdirSync(otherDir, { recursive: true });
      fs.writeFileSync(otherFile, 'other content');

      const pattern = RegExp('cache/*');
      await launcher.backupDataFolder(pattern);

      const backupCacheFile = path.resolve(backupDir, 'data-folder', 'cache', 'file.txt');
      const backupOtherFile = path.resolve(backupDir, 'data-folder', 'other', 'file.txt');
      assert.ok(fs.existsSync(backupCacheFile));
      assert.strictEqual(fs.existsSync(backupOtherFile), false);
    });

    it('always backs up the databases migrated by a new version, and only them', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const migrated = [
        'oibus.db',
        'oibus.db-wal',
        'oibus.db-shm',
        'crypto.db',
        'cache/cache.db',
        'cache/north-id1/metadata.db',
        'cache/north-id1/metadata.db-wal',
        'cache/history-id2/north/metadata.db',
        'logs/metrics.db'
      ];
      for (const file of [...migrated, 'logs/logs.db', 'cache/north-id1/cache/content.json', 'cache/history-id2/south/file', 'other.db']) {
        fs.mkdirSync(path.dirname(path.join(configDir, file)), { recursive: true });
        fs.writeFileSync(path.join(configDir, file), file);
      }

      // The default pattern of OIAnalytics, which matches nothing
      await launcher.backupDataFolder(RegExp('cache/*,error/*'));

      const dataFolderBackup = path.resolve(backupDir, 'data-folder');
      const backedUp = fs
        .readdirSync(dataFolderBackup, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => path.relative(dataFolderBackup, path.join(entry.parentPath, entry.name)).replaceAll(path.sep, '/'));
      assert.deepStrictEqual(backedUp.sort(), [...migrated].sort());
      for (const file of migrated) {
        assert.strictEqual(fs.readFileSync(path.join(dataFolderBackup, file), 'utf8'), file);
      }
    });

    it('restores the databases migrated by a new version on rollback', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      fs.writeFileSync(path.resolve(backupDir, 'oibus'), 'backup binary');
      fs.writeFileSync(path.join(configDir, 'oibus.db'), 'old');

      await launcher.backupDataFolder(RegExp('cache/*'));
      fs.writeFileSync(path.join(configDir, 'oibus.db'), 'migrated');
      fs.writeFileSync(path.join(configDir, 'oibus.db-wal'), 'migrated');
      await launcher.rollback();

      assert.strictEqual(fs.readFileSync(path.join(configDir, 'oibus.db'), 'utf8'), 'old');
      assert.strictEqual(fs.existsSync(path.join(configDir, 'oibus.db-wal')), false);
    });
  });

  describe('copyFilesAndDirectoriesRecursively', () => {
    it('copies matching directories recursively', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const srcDir = configDir;
      const destDir = path.resolve(backupDir, 'data-folder');
      const cacheDir = path.join(srcDir, 'cache');
      const cacheSubDir = path.join(cacheDir, 'subdir');
      const cacheFile = path.join(cacheSubDir, 'file.txt');

      fs.mkdirSync(cacheSubDir, { recursive: true });
      fs.writeFileSync(cacheFile, 'content');

      const pattern = RegExp('cache/*');
      await launcher.copyFilesAndDirectoriesRecursively(srcDir, destDir, pattern);

      const destFile = path.join(destDir, 'cache', 'subdir', 'file.txt');
      assert.ok(fs.existsSync(destFile));
    });

    it('copies matching files', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const srcDir = configDir;
      const destDir = path.resolve(backupDir, 'data-folder');
      const logFile = path.join(srcDir, 'logs', 'app.log');

      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fs.writeFileSync(logFile, 'log content');

      const pattern = RegExp('logs/*');
      await launcher.copyFilesAndDirectoriesRecursively(srcDir, destDir, pattern);

      const destFile = path.join(destDir, 'logs', 'app.log');
      assert.ok(fs.existsSync(destFile));
    });

    it('skips non-matching entries', async () => {
      const launcher = createAndTrackLauncher(workDir, updateDir, backupDir, configDir, false, []);
      const srcDir = configDir;
      const destDir = path.resolve(backupDir, 'data-folder');
      const cacheDir = path.join(srcDir, 'cache');
      const otherDir = path.join(srcDir, 'other');
      const cacheFile = path.join(cacheDir, 'file.txt');
      const otherFile = path.join(otherDir, 'file.txt');

      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(cacheFile, 'cache');
      fs.mkdirSync(otherDir, { recursive: true });
      fs.writeFileSync(otherFile, 'other');

      const pattern = RegExp('cache/*');
      await launcher.copyFilesAndDirectoriesRecursively(srcDir, destDir, pattern);

      const destCacheFile = path.join(destDir, 'cache', 'file.txt');
      const destOtherFile = path.join(destDir, 'other', 'file.txt');
      assert.ok(fs.existsSync(destCacheFile));
      assert.strictEqual(fs.existsSync(destOtherFile), false);
    });
  });
});
