import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import type { Knex } from 'knex';

import { mockModule, reloadModule } from '../../../../tests/utils/test-utils';

const nodeRequire = require;

type MigrationModule = typeof import('./v4.0.0_1');

describe('Data folder migration v4.0.0_1', () => {
  const knex = {} as Knex;
  const dumps = ['oibus-memory-dump-2026-01-02_03-04-05.heapsnapshot', 'oibus-memory-dump-2026-12-22_10-00-00.heapsnapshot'];
  let dataFolder: string;
  let migration: MigrationModule;
  let info: ReturnType<typeof mock.method>;
  let error: ReturnType<typeof mock.method>;

  beforeEach(async () => {
    dataFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-memory-dumps-'));
    mockModule(nodeRequire, '../../../../service/utils', { getCommandLineArguments: () => ({ configFile: dataFolder }) });
    migration = reloadModule<MigrationModule>(nodeRequire, './v4.0.0_1');
    info = mock.method(console, 'info', () => undefined);
    error = mock.method(console, 'error', () => undefined);
  });

  afterEach(async () => {
    mock.restoreAll();
    await fs.rm(dataFolder, { recursive: true, force: true });
  });

  it('should remove the memory dumps of the data folder, and no other file', async () => {
    const kept = ['heap.heapsnapshot', 'oibus-memory-dump-analysis.heapsnapshot', 'oibus.db'];
    for (const name of [...dumps, ...kept]) {
      await fs.writeFile(path.join(dataFolder, name), 'content');
    }
    const folder = 'oibus-memory-dump-2020-01-01_00-00-00.heapsnapshot';
    await fs.mkdir(path.join(dataFolder, folder));
    await fs.mkdir(path.join(dataFolder, 'user'));
    await fs.writeFile(path.join(dataFolder, 'user', dumps[0]), 'content');

    await migration.up(knex);

    assert.deepStrictEqual((await fs.readdir(dataFolder)).sort(), [...kept, folder, 'user'].sort());
    assert.deepStrictEqual(await fs.readdir(path.join(dataFolder, 'user')), [dumps[0]]);
    assert.deepStrictEqual(
      info.mock.calls.map(call => call.arguments[0]).sort(),
      dumps.map(name => `Removed the memory dump "${name}", written by a previous version`)
    );
    assert.strictEqual(error.mock.callCount(), 0);
  });

  it('should do nothing without memory dump', async () => {
    await migration.up(knex);
    assert.strictEqual(info.mock.callCount(), 0);
    assert.strictEqual(error.mock.callCount(), 0);
  });

  it('should go on when a memory dump cannot be removed', async () => {
    for (const name of dumps) {
      await fs.writeFile(path.join(dataFolder, name), 'content');
    }
    const rm = mock.method(fs, 'rm', async () => undefined);
    rm.mock.mockImplementationOnce(async () => {
      throw new Error('file in use');
    });

    await migration.up(knex);
    rm.mock.restore();

    assert.strictEqual(rm.mock.callCount(), 2);
    assert.match(
      error.mock.calls[0].arguments[0] as string,
      /^Could not remove the memory dump ".*", written by a previous version: file in use$/
    );
    assert.strictEqual(info.mock.callCount(), 1);
  });

  it('should not fail when the data folder cannot be read', async () => {
    await fs.rm(dataFolder, { recursive: true });
    await migration.up(knex);
    assert.match(error.mock.calls[0].arguments[0] as string, /^Error while reading the data folder: ENOENT/);
  });

  it('should have nothing to restore', async () => {
    await assert.doesNotReject(migration.down());
  });
});
