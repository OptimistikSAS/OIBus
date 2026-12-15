import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { chownRecursive, parseRunAs, switchAccountIfAsked } from './run-as';

// The account methods of process only exist on POSIX: stubbed elsewhere (Windows) so that they can be mocked
const posixProcess = process as NodeJS.Process & Required<Pick<NodeJS.Process, 'getuid' | 'getgid' | 'setuid' | 'setgid' | 'setgroups'>>;
const ACCOUNT_METHODS = ['getuid', 'getgid', 'setuid', 'setgid', 'setgroups'] as const;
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

  it('does nothing out of the image (OIBUS_RUN_AS not set)', async () => {
    assert.strictEqual(await switchAccountIfAsked(dataFolder, {}), null);
    assert.strictEqual(setuid.mock.callCount(), 0);
    assert.strictEqual(lchown.mock.callCount(), 0);
    await assert.rejects(fs.stat(dataFolder));
  });

  it('does nothing where the process has no account methods (Windows)', async () => {
    const getuid = Object.getOwnPropertyDescriptor(process, 'getuid')!;
    Object.defineProperty(process, 'getuid', { value: undefined, configurable: true, writable: true });
    try {
      assert.strictEqual(await switchAccountIfAsked(dataFolder, env), null);
    } finally {
      Object.defineProperty(process, 'getuid', getuid);
    }
    assert.strictEqual(setuid.mock.callCount(), 0);
  });

  describe('started as root', () => {
    it('keeps root when OIBUS_RUN_AS is empty', async () => {
      assert.strictEqual(await switchAccountIfAsked(dataFolder, { OIBUS_RUN_AS: '' }), 'Running as root (OIBUS_RUN_AS is empty)');
      assert.strictEqual(setuid.mock.callCount(), 0);
      assert.strictEqual(lchown.mock.callCount(), 0);
    });

    it('gives a new data folder to the account and switches', async () => {
      const message = await switchAccountIfAsked(dataFolder, env);

      assert.strictEqual(
        message,
        `Started as root, running as 65532:65532, to which the data folder ${dataFolder} was given (1 files and folders)`
      );
      assert.deepStrictEqual(lchown.mock.calls[0].arguments, [dataFolder, 65532, 65532]);
      assertSwitched();
    });

    it('gives an existing data folder of another owner to the account and switches', async () => {
      await fs.mkdir(path.join(dataFolder, 'cache'), { recursive: true });
      await fs.writeFile(path.join(dataFolder, 'oibus.db'), '');
      await fs.writeFile(path.join(dataFolder, 'cache', 'file'), '');

      const message = await switchAccountIfAsked(dataFolder, env);

      assert.match(message!, /was given \(4 files and folders\)$/);
      assert.deepStrictEqual(lchown.mock.calls.map(call => call.arguments[0]).sort(), [
        dataFolder,
        path.join(dataFolder, 'cache'),
        path.join(dataFolder, 'cache', 'file'),
        path.join(dataFolder, 'oibus.db')
      ]);
      assertSwitched();
    });

    it('switches without changing a data folder that already belongs to the account', async () => {
      await fs.mkdir(dataFolder);
      await fs.writeFile(path.join(dataFolder, 'oibus.db'), '');

      const message = await switchAccountIfAsked(dataFolder, { OIBUS_RUN_AS: `${owner}:${group}` });

      assert.strictEqual(message, `Started as root, running as ${owner}:${group}`);
      assert.strictEqual(lchown.mock.callCount(), 0);
      assert.deepStrictEqual(setuid.mock.calls[0].arguments, [owner]);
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

    it('does not switch when the data folder cannot be given', async () => {
      lchown.mock.mockImplementation(() => Promise.reject(new Error('EPERM')));

      await assert.rejects(switchAccountIfAsked(dataFolder, env), /EPERM/);
      assert.strictEqual(setuid.mock.callCount(), 0);
    });
  });

  describe('not root', () => {
    beforeEach(() => {
      mock.method(posixProcess, 'getuid', () => 65532);
      mock.method(posixProcess, 'getgid', () => 65532);
    });

    it('creates the data folder, checks it can write it and uses a writable home', async () => {
      await fs.mkdir(dataFolder);
      await fs.writeFile(path.join(dataFolder, 'oibus.db'), '');

      assert.strictEqual(await switchAccountIfAsked(dataFolder, env), null);
      assert.strictEqual(await switchAccountIfAsked(path.join(folder, 'new'), env), null);

      assert.ok((await fs.stat(path.join(folder, 'new'))).isDirectory());
      assert.strictEqual(process.env.HOME, folder);
      assert.strictEqual(setuid.mock.callCount(), 0);
      assert.strictEqual(lchown.mock.callCount(), 0);
    });

    it('uses a folder of the temporary folder as home for a uid with no user (OpenShift)', async () => {
      mock.method(os, 'userInfo', () => {
        throw new Error('no passwd entry');
      });

      await switchAccountIfAsked(dataFolder, env);

      assert.strictEqual(process.env.HOME, path.join(os.tmpdir(), 'oibus-65532'));
      await fs.rm(process.env.HOME, { recursive: true, force: true });
    });

    it('says how to give a data folder it cannot write', async () => {
      await fs.mkdir(path.join(dataFolder, 'cache'), { recursive: true });
      await fs.writeFile(path.join(dataFolder, 'oibus.db'), '');
      const access = fs.access.bind(fs);
      mock.method(fs, 'access', (entryPath: string, mode?: number) =>
        [dataFolder, path.join(dataFolder, 'oibus.db')].includes(entryPath) ? Promise.reject(new Error('EACCES')) : access(entryPath, mode)
      );

      await assert.rejects(switchAccountIfAsked(dataFolder, env), {
        message:
          `OIBus runs as 65532:65532 and cannot write ${dataFolder}, ${path.join(dataFolder, 'oibus.db')} (the volume of an older ` +
          `image, which ran as root, or a host folder of another owner). Start the container once with --user 0 to give the data ` +
          `folder to 65532:65532, or give it yourself (chown -R 65532:65532 on the host folder).`
      });
    });

    it('lists three of the entries it cannot write', async () => {
      await fs.mkdir(dataFolder);
      for (const name of ['a.db', 'b.db', 'c.db']) {
        await fs.writeFile(path.join(dataFolder, name), '');
      }
      mock.method(fs, 'access', () => Promise.reject(new Error('EACCES')));

      await assert.rejects(switchAccountIfAsked(dataFolder, env), (error: Error) =>
        error.message.includes(
          `cannot write ${dataFolder}, ${path.join(dataFolder, 'a.db')}, ${path.join(dataFolder, 'b.db')} and 1 more (`
        )
      );
    });

    it('says how to give a data folder it cannot create', async () => {
      mock.method(fs, 'mkdir', () => Promise.reject(new Error('EACCES')));

      await assert.rejects(switchAccountIfAsked(dataFolder, { OIBUS_RUN_AS: '' }), {
        message:
          `OIBus runs as 65532:65532 and cannot write ${dataFolder} (the volume of an older image, which ran as root, or a host ` +
          `folder of another owner). Start the container once with --user 0 to give the data folder to 65532:65532, or give it ` +
          `yourself (chown -R 65532:65532 on the host folder).`
      });
    });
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
