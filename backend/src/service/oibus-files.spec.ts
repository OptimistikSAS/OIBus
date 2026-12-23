import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { FAILED_INIT_FILE_NAME, INIT_FILE_NAME } from './init-file';
import { OIBusFiles } from './oibus-files';

const isCaseInsensitive = process.platform === 'win32' || process.platform === 'darwin';

// assertNotOIBusFile and isReadOnlyOIBusFile are tested with the South SQLite, which uses them
describe('OIBusFiles', () => {
  const initialFolder = process.cwd();
  let testFolder: string;
  let dataFolder: string;

  const getUsage = (filePath: string) => new OIBusFiles().getUsage(path.resolve(filePath));
  const isPrivateFolder = (folderPath: string) => new OIBusFiles().isPrivateFolder(path.resolve(folderPath));

  beforeEach(() => {
    testFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'oibus-files-'));
    dataFolder = path.join(testFolder, 'data');
    for (const folder of ['cache/south-1', 'certs', 'helpers', 'logs', 'user']) {
      fs.mkdirSync(path.join(dataFolder, folder), { recursive: true });
    }
    for (const file of ['oibus.db', 'crypto.db', 'logs/logs.db', 'logs/journal.1.log', 'cache/cache.db', 'user/test.csv']) {
      fs.writeFileSync(path.join(dataFolder, file), '');
    }
    process.chdir(dataFolder);
  });

  afterEach(() => {
    process.chdir(initialFolder);
    fs.rmSync(testFolder, { recursive: true, force: true });
  });

  it('should recognize the private files, whether they exist or not', async () => {
    for (const file of [
      'oibus.db',
      'crypto.db',
      'crypto.db-wal',
      'oibus.db-journal',
      INIT_FILE_NAME,
      FAILED_INIT_FILE_NAME,
      'oibus-memory-dump-2026-12-22_10-00-00.heapsnapshot',
      'oibus-memory-dump-2026-12-22_10-00-00.partial.heapsnapshot',
      'logs/logs.db',
      'logs/metrics.db-shm',
      'cache/cache.db',
      'cache/south-1/new/file.csv',
      'cache/north-1/metadata.db',
      'helpers/helper.exe',
      'certs/private.pem',
      'user/../crypto.db'
    ]) {
      assert.strictEqual(await getUsage(file), 'private', file);
    }
  });

  it('should recognize the log files', async () => {
    for (const file of ['logs/journal.log', 'logs/journal.1.log']) {
      assert.strictEqual(await getUsage(file), 'log', file);
    }
  });

  it('should ignore the other files', async () => {
    for (const file of [
      'test.csv',
      'user/test.csv',
      'user/crypto.db',
      'user/oibus-memory-dump-2026-12-22_10-00-00.heapsnapshot',
      'user/journal.log',
      'logs/user.log',
      'logs/journal.csv',
      'logs/old/journal.log',
      'cache-of-the-user/file.csv',
      '../crypto.db'
    ]) {
      assert.strictEqual(await getUsage(file), null, file);
    }
  });

  it('should recognize the private folders', async () => {
    for (const folder of ['cache', 'certs', 'helpers', 'cache/south-1', 'cache/missing/folder']) {
      assert.strictEqual(await isPrivateFolder(folder), true, folder);
    }
    for (const folder of ['.', '..', 'logs', 'user', 'user/cache', 'missing', '/']) {
      assert.strictEqual(await isPrivateFolder(folder), false, folder);
    }
  });

  it('should follow the links', async () => {
    fs.linkSync('crypto.db', 'user/hard-link.csv');
    assert.strictEqual(await getUsage('user/hard-link.csv'), 'private');

    // Creating symbolic links requires specific rights on Windows, except for junctions
    fs.symlinkSync(path.join(dataFolder, 'cache'), 'user/folder-link', 'junction');
    assert.strictEqual(await isPrivateFolder('user/folder-link'), true);
    assert.strictEqual(await getUsage('user/folder-link/new.csv'), 'private');
    if (process.platform !== 'win32') {
      fs.symlinkSync('../crypto.db-wal', 'user/missing.csv');
      fs.symlinkSync('missing.csv', 'user/chained.csv');
      fs.symlinkSync('../logs/journal.1.log', 'user/journal.csv');
      fs.symlinkSync('loop.csv', 'user/loop.csv');
      assert.strictEqual(await getUsage('user/chained.csv'), 'private');
      assert.strictEqual(await getUsage('user/journal.csv'), 'log');
      assert.strictEqual(await getUsage('user/loop.csv'), null);
    }
  });

  it('should recognize another letter case', { skip: !isCaseInsensitive }, async () => {
    assert.strictEqual(await getUsage('Crypto.DB-WAL'), 'private');
    assert.strictEqual(await getUsage('CACHE/new.csv'), 'private');
    assert.strictEqual(await getUsage('Logs/JOURNAL.log'), 'log');
  });

  it('should recognize the copy of the data folder made by the launcher during an update', async () => {
    const execPath = process.execPath;
    process.execPath = path.join(testFolder, 'binaries', 'oibus');
    try {
      assert.strictEqual(await getUsage('../backup/data-folder/crypto.db'), 'private');
      assert.strictEqual(await isPrivateFolder('../backup/data-folder'), true);
      assert.strictEqual(await isPrivateFolder('../backup'), false);
    } finally {
      process.execPath = execPath;
    }
  });

  describe('with the folders of the launcher', () => {
    const execPath = process.execPath;
    const executable = process.platform === 'win32' ? 'oibus.exe' : 'oibus';

    const install = (binariesFolder: string) => {
      fs.mkdirSync(path.join(testFolder, binariesFolder), { recursive: true });
      process.execPath = path.join(testFolder, binariesFolder, executable);
      fs.writeFileSync(process.execPath, '');
    };

    afterEach(() => {
      process.execPath = execPath;
    });

    it('should recognize the folders of the binaries and of the update, whether they exist or not', async () => {
      install('binaries');
      for (const folder of ['../binaries', '../binaries/new', '../update', '../update/binaries']) {
        assert.strictEqual(await isPrivateFolder(folder), true, folder);
        assert.strictEqual(await getUsage(path.join(folder, 'file.csv')), 'private', folder);
      }
      assert.strictEqual(await getUsage(process.execPath), 'private');
    });

    it('should recognize the files of the launcher', async () => {
      const extension = process.platform === 'win32' ? '.exe' : '';
      const files = [`oibus-launcher${extension}`, `oibus-launcher_backup${extension}`, `backup/oibus${extension}`, 'update.json'];
      install('binaries');
      for (const file of files) {
        assert.strictEqual(await getUsage(path.join('..', file)), 'private', file);
        assert.strictEqual(await getUsage(path.join('../output', file)), null, file);
      }
      install('bin');
      for (const file of files) {
        assert.strictEqual(await getUsage(path.join('..', file)), null, file);
      }
    });

    it('should ignore the folders next to them', async () => {
      install('binaries');
      for (const folder of ['..', '../output', '../binaries-of-the-user', '../update-files', '../backup', '.', 'binaries', 'update']) {
        assert.strictEqual(await isPrivateFolder(folder), false, folder);
        assert.strictEqual(await getUsage(path.join(folder, 'file.csv')), null, folder);
      }
    });

    it('should only recognize the executable when the data folder is in the folder of the binaries', async () => {
      // The launcher starts OIBus from this folder, which is then the data folder if there is no --config argument
      install('binaries');
      process.chdir(path.join(testFolder, 'binaries'));
      for (const folder of ['.', 'output']) {
        assert.strictEqual(await isPrivateFolder(folder), false, folder);
        assert.strictEqual(await getUsage(path.join(folder, 'file.csv')), null, folder);
      }
      assert.strictEqual(await getUsage(executable), 'private');
      assert.strictEqual(await isPrivateFolder('../update'), true);
    });

    it('should recognize the helpers of the Windows drivers next to the executable, wherever it is', async () => {
      for (const folder of ['binaries', 'bin']) {
        install(folder);
        process.chdir(path.join(testFolder, folder));
        assert.strictEqual(await isPrivateFolder('helpers'), true, folder);
        process.chdir(dataFolder);
        assert.strictEqual(await isPrivateFolder(`../${folder}/helpers`), true, folder);
        assert.strictEqual(await getUsage(`../${folder}/helpers/oibus-pi/helper.exe`), 'private', folder);
      }
    });

    it('should ignore the folder of the executable when it is not the one of the launcher', async () => {
      install('bin');
      for (const folder of ['../bin', '../update']) {
        assert.strictEqual(await isPrivateFolder(folder), false, folder);
        assert.strictEqual(await getUsage(path.join(folder, 'file.csv')), null, folder);
      }
    });
  });
});
