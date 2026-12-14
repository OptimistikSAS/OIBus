import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { chownRecursive, parseRunAs, switchAccountIfAsked } from './run-as';

// The account methods of process only exist on POSIX: stubbed elsewhere (Windows) so that they can be mocked
const posixProcess = process as NodeJS.Process & Required<Pick<NodeJS.Process, 'getuid' | 'setuid' | 'setgid' | 'setgroups'>>;
const ACCOUNT_METHODS = ['getuid', 'setuid', 'setgid', 'setgroups'] as const;
const stubbedMethods: Array<string> = [];
const stubAccountMethods = () => {
  for (const name of ACCOUNT_METHODS) {
    if (typeof process[name] !== 'function') {
      Object.defineProperty(process, name, { value: () => undefined, configurable: true, writable: true });
      stubbedMethods.push(name);
    }
  }
};
const removeStubbedMethods = () => {
  for (const name of stubbedMethods.splice(0)) {
    Reflect.deleteProperty(process, name);
  }
};

describe('parseRunAs', () => {
  it('reads uid:gid and uid alone', () => {
    assert.deepStrictEqual(parseRunAs('65532:65532'), { uid: 65532, gid: 65532 });
    assert.deepStrictEqual(parseRunAs(' 1000 '), { uid: 1000, gid: 1000 });
    assert.deepStrictEqual(parseRunAs('1000:2000'), { uid: 1000, gid: 2000 });
  });

  it('gives no account when not set or empty', () => {
    assert.strictEqual(parseRunAs(undefined), null);
    assert.strictEqual(parseRunAs(''), null);
    assert.strictEqual(parseRunAs('  '), null);
  });

  it('refuses names and malformed values', () => {
    for (const value of ['nonroot', '65532:', ':65532', '-1', '1:2:3']) {
      assert.throws(() => parseRunAs(value), /OIBUS_RUN_AS must be uid or uid:gid/, value);
    }
  });
});

describe('switchAccountIfAsked', () => {
  let folder: string;
  let dataFolder: string;
  let owner: number;
  let group: number;
  let lchown: ReturnType<typeof mock.fn>;
  let setuid: ReturnType<typeof mock.fn>;
  let setgid: ReturnType<typeof mock.fn>;
  let setgroups: ReturnType<typeof mock.fn>;
  const env = { OIBUS_RUN_AS: '65532:65532' };

  const originalHome = process.env.HOME;

  beforeEach(async () => {
    stubAccountMethods();
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-run-as-'));
    mock.method(os, 'userInfo', () => ({ homedir: folder }));
    dataFolder = path.join(folder, 'OIBusData');
    ({ uid: owner, gid: group } = await fs.stat(folder));
    mock.method(posixProcess, 'getuid', () => 0);
    lchown = mock.method(fs, 'lchown', () => Promise.resolve());
    setuid = mock.method(posixProcess, 'setuid', () => undefined);
    setgid = mock.method(posixProcess, 'setgid', () => undefined);
    setgroups = mock.method(posixProcess, 'setgroups', () => undefined);
  });

  afterEach(async () => {
    mock.restoreAll();
    removeStubbedMethods();
    process.env.HOME = originalHome;
    await fs.rm(folder, { recursive: true, force: true });
  });

  const assertSwitched = () => {
    assert.deepStrictEqual(setgroups.mock.calls[0].arguments, [[65532]]);
    assert.deepStrictEqual(setgid.mock.calls[0].arguments, [65532]);
    assert.deepStrictEqual(setuid.mock.calls[0].arguments, [65532]);
  };

  it('keeps the account when OIBUS_RUN_AS is not set or empty', async () => {
    assert.strictEqual(await switchAccountIfAsked(dataFolder, {}), null);
    assert.strictEqual(await switchAccountIfAsked(dataFolder, { OIBUS_RUN_AS: '' }), null);
    assert.strictEqual(setuid.mock.callCount(), 0);
  });

  it('keeps the account where the process has no account methods (Windows)', async () => {
    const getuid = Object.getOwnPropertyDescriptor(process, 'getuid')!;
    Object.defineProperty(process, 'getuid', { value: undefined, configurable: true, writable: true });
    try {
      assert.strictEqual(await switchAccountIfAsked(dataFolder, env), null);
    } finally {
      Object.defineProperty(process, 'getuid', getuid);
    }
    assert.strictEqual(setuid.mock.callCount(), 0);
  });

  it('keeps the account when not root', async () => {
    mock.method(posixProcess, 'getuid', () => 65532);
    assert.strictEqual(await switchAccountIfAsked(dataFolder, env), null);
    assert.strictEqual(setuid.mock.callCount(), 0);
    assert.strictEqual(lchown.mock.callCount(), 0);
  });

  it('gives a new data folder to the account and switches', async () => {
    const message = await switchAccountIfAsked(dataFolder, env);

    assert.strictEqual(message, `Running as 65532:65532, to which the new data folder ${dataFolder} was given`);
    assert.deepStrictEqual(lchown.mock.calls[0].arguments, [dataFolder, 65532, 65532]);
    assertSwitched();
  });

  it('takes a data folder without configuration for a new one', async () => {
    await fs.mkdir(dataFolder);
    await fs.writeFile(path.join(dataFolder, 'oibus.init.json'), '{}');

    const message = await switchAccountIfAsked(dataFolder, env);

    assert.match(message!, /new data folder/);
    assert.deepStrictEqual(lchown.mock.calls.map(call => call.arguments[0]).sort(), [dataFolder, path.join(dataFolder, 'oibus.init.json')]);
    assertSwitched();
  });

  it('uses the home of the account, or a folder of the temporary folder when it has no writable one', async () => {
    await switchAccountIfAsked(dataFolder, env);
    assert.strictEqual(process.env.HOME, folder);

    mock.method(os, 'userInfo', () => {
      throw new Error('no passwd entry');
    });
    await switchAccountIfAsked(path.join(folder, 'other'), env);
    assert.strictEqual(process.env.HOME, path.join(os.tmpdir(), 'oibus-65532'));
    await fs.rm(process.env.HOME, { recursive: true, force: true });
  });

  it('switches without changing a data folder that already belongs to the account', async () => {
    await fs.mkdir(dataFolder);
    await fs.writeFile(path.join(dataFolder, 'oibus.db'), '');

    const message = await switchAccountIfAsked(dataFolder, { OIBUS_RUN_AS: `${owner}:${group}` });

    assert.strictEqual(message, `Running as ${owner}:${group}, the owner of the data folder ${dataFolder}`);
    assert.strictEqual(lchown.mock.callCount(), 0);
    assert.deepStrictEqual(setuid.mock.calls[0].arguments, [owner]);
  });

  it('gives back to the account what was written in its data folder as root', async () => {
    await fs.mkdir(path.join(dataFolder, 'logs'), { recursive: true });
    await fs.writeFile(path.join(dataFolder, 'oibus.db'), '');
    await fs.writeFile(path.join(dataFolder, 'logs', 'journal.db'), '');
    const lstat = fs.lstat.bind(fs);
    mock.method(fs, 'lstat', async (entryPath: string) => {
      const stats = await lstat(entryPath);
      return entryPath.startsWith(path.join(dataFolder, 'logs')) ? Object.assign(stats, { uid: owner + 1, gid: group + 1 }) : stats;
    });

    const message = await switchAccountIfAsked(dataFolder, { OIBUS_RUN_AS: `${owner}:${group}` });

    assert.match(message!, /the owner of the data folder .* \(2 files and folders of other owners given back to it\)$/);
    assert.deepStrictEqual(lchown.mock.calls.map(call => call.arguments[0]).sort(), [
      path.join(dataFolder, 'logs'),
      path.join(dataFolder, 'logs', 'journal.db')
    ]);
    assert.deepStrictEqual(setuid.mock.calls[0].arguments, [owner]);
  });

  it('stays root with an existing data folder of another owner, and says how to move', async () => {
    await fs.mkdir(dataFolder);
    await fs.writeFile(path.join(dataFolder, 'oibus.db'), '');

    const message = await switchAccountIfAsked(dataFolder, env);

    assert.match(message!, /^Running as root: the data folder .* belongs to \d+\. Set OIBUS_RUN_AS_MIGRATE=true/);
    assert.strictEqual(lchown.mock.callCount(), 0);
    assert.strictEqual(setuid.mock.callCount(), 0);
  });

  it('gives an existing data folder to the account with OIBUS_RUN_AS_MIGRATE', async () => {
    await fs.mkdir(path.join(dataFolder, 'cache'), { recursive: true });
    await fs.writeFile(path.join(dataFolder, 'oibus.db'), '');
    await fs.writeFile(path.join(dataFolder, 'cache', 'file'), '');

    const message = await switchAccountIfAsked(dataFolder, { ...env, OIBUS_RUN_AS_MIGRATE: 'true' });

    assert.match(message!, /was given \(OIBUS_RUN_AS_MIGRATE\)$/);
    assert.deepStrictEqual(lchown.mock.calls.map(call => call.arguments[0]).sort(), [
      dataFolder,
      path.join(dataFolder, 'cache'),
      path.join(dataFolder, 'cache', 'file'),
      path.join(dataFolder, 'oibus.db')
    ]);
    assertSwitched();
  });

  it('does not switch when the data folder cannot be given', async () => {
    lchown.mock.mockImplementation(() => Promise.reject(new Error('EPERM')));

    await assert.rejects(switchAccountIfAsked(dataFolder, env), /EPERM/);
    assert.strictEqual(setuid.mock.callCount(), 0);
  });
});

describe('chownRecursive', () => {
  afterEach(() => mock.restoreAll());

  it('leaves out a mount inside the folder', async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-chown-'));
    try {
      await fs.mkdir(path.join(folder, 'input'));
      await fs.writeFile(path.join(folder, 'input', 'file.csv'), '');
      const lstat = fs.lstat.bind(fs);
      mock.method(fs, 'lstat', async (entryPath: string) => {
        const stats = await lstat(entryPath);
        return entryPath.startsWith(path.join(folder, 'input')) ? Object.assign(stats, { dev: stats.dev + 1 }) : stats;
      });
      const lchown = mock.method(fs, 'lchown', () => Promise.resolve());

      assert.strictEqual(await chownRecursive(folder, { uid: 1, gid: 2 }), 1);
      assert.deepStrictEqual(
        lchown.mock.calls.map(call => call.arguments),
        [[folder, 1, 2]]
      );
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });

  it('changes links themselves, without following them', async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-chown-'));
    try {
      const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-outside-'));
      await fs.symlink(outside, path.join(folder, 'link'));
      const lchown = mock.method(fs, 'lchown', () => Promise.resolve());

      await chownRecursive(folder, { uid: 1, gid: 2 });

      assert.deepStrictEqual(
        lchown.mock.calls.map(call => call.arguments),
        [
          [folder, 1, 2],
          [path.join(folder, 'link'), 1, 2]
        ]
      );
      await fs.rm(outside, { recursive: true, force: true });
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });
});
