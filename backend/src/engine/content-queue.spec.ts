import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import {
  estimateContentSize,
  getContentQueueFolder,
  initContentQueueFolder,
  keepQueuedFile,
  releaseQueuedFileAfter
} from './content-queue';
import FileNotKeptError from './file-not-kept-error';

const exists = (file: string) =>
  fs.access(file).then(
    () => true,
    () => false
  );

describe('content queue', () => {
  let folder: string;
  let queueFolder: string;
  let logger: PinoLogger;

  beforeEach(async () => {
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-content-queue-'));
    queueFolder = getContentQueueFolder(folder);
    logger = new PinoLogger();
  });

  afterEach(async () => {
    mock.restoreAll();
    await fs.rm(folder, { recursive: true, force: true });
  });

  it('should put the queue folder in the cache folder', () => {
    assert.strictEqual(getContentQueueFolder('/data'), path.join('/data', 'cache', 'queue'));
  });

  it('should create the queue folder at startup', async () => {
    await initContentQueueFolder(queueFolder, logger);

    assert.deepStrictEqual(await fs.readdir(queueFolder), []);
    assert.strictEqual(logger.warn.mock.calls.length, 0);
  });

  it('should empty the queue folder at startup and name the files lost', async () => {
    await fs.mkdir(queueFolder, { recursive: true });
    await fs.writeFile(path.join(queueFolder, 'abc-file-1.csv'), 'a');
    await fs.writeFile(path.join(queueFolder, 'def-file2.json'), 'b');

    await initContentQueueFolder(queueFolder, logger);

    assert.deepStrictEqual(await fs.readdir(queueFolder), []);
    assert.strictEqual(logger.warn.mock.calls.length, 1);
    const message = logger.warn.mock.calls[0].arguments[0] as string;
    assert.ok(message.startsWith('2 file(s) waiting to be cached by the North connectors when OIBus stopped are lost: '));
    assert.ok(message.includes('file-1.csv') && message.includes('file2.json'));
  });

  it('should keep a file with a hard link, which outlives the removal of the file of the south', async () => {
    await initContentQueueFolder(queueFolder, logger);
    const source = path.join(folder, 'file.csv');
    await fs.writeFile(source, 'content');

    const kept = await keepQueuedFile(source, queueFolder);
    await fs.unlink(source);

    assert.strictEqual(kept.size, 'content'.length);
    assert.strictEqual(path.dirname(kept.path), queueFolder);
    assert.ok(path.basename(kept.path).endsWith('-file.csv'));
    assert.strictEqual(await fs.readFile(kept.path, 'utf8'), 'content');
  });

  it('should copy a file that cannot be linked', async () => {
    await initContentQueueFolder(queueFolder, logger);
    const source = path.join(folder, 'file.csv');
    await fs.writeFile(source, 'content');
    mock.method(fs, 'link', async () => {
      throw new Error('EXDEV: cross-device link not permitted');
    });

    const kept = await keepQueuedFile(source, queueFolder);
    await fs.writeFile(source, 'changed');

    assert.strictEqual(kept.size, 'content'.length);
    assert.strictEqual(await fs.readFile(kept.path, 'utf8'), 'content');
  });

  it('should leave nothing in the queue folder when the copy fails', async () => {
    await initContentQueueFolder(queueFolder, logger);
    mock.method(fs, 'link', async () => {
      throw new Error('EXDEV: cross-device link not permitted');
    });
    mock.method(fs, 'copyFile', async (_source: string, destination: string) => {
      await fs.writeFile(destination, 'cont');
      throw new Error('ENOSPC: no space left on device');
    });

    const source = path.join(folder, 'file.csv');
    await fs.writeFile(source, 'content');

    // A full disk concerns every file, not only this one
    await assert.rejects(
      keepQueuedFile(source, queueFolder),
      (error: Error) => !(error instanceof FileNotKeptError) && /ENOSPC/.test(error.message)
    );

    assert.deepStrictEqual(await fs.readdir(queueFolder), []);
  });

  it('should fail when the file of the south does not exist', async () => {
    await initContentQueueFolder(queueFolder, logger);

    await assert.rejects(
      keepQueuedFile(path.join(folder, 'missing.csv'), queueFolder),
      (error: Error) => error instanceof FileNotKeptError && /ENOENT/.test(error.message)
    );
  });

  it('should keep a file whose name leaves no room for the id', async () => {
    await initContentQueueFolder(queueFolder, logger);
    for (const name of [`${'a'.repeat(246)}.csv`, `${'文'.repeat(82)}.csv`]) {
      const source = path.join(folder, name);
      await fs.writeFile(source, 'content');

      const kept = await keepQueuedFile(source, queueFolder);

      assert.strictEqual(await fs.readFile(kept.path, 'utf8'), 'content');
      assert.ok(path.basename(kept.path).endsWith(`-${name.slice(-60)}`));
    }
  });

  it('should remove a kept file once every north released it', async () => {
    const kept = path.join(folder, 'kept.csv');
    await fs.writeFile(kept, 'content');
    const release = releaseQueuedFileAfter(kept, 2, logger);

    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.strictEqual(await exists(kept), true);

    release();
    // fs.rm is not awaited by release: wait for it
    for (let i = 0; i < 100 && (await exists(kept)); i++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.strictEqual(await exists(kept), false);
  });

  it('should log an error when a kept file cannot be removed', async () => {
    mock.method(fs, 'rm', async () => {
      throw new Error('EBUSY');
    });

    releaseQueuedFileAfter('/queue/kept.csv', 1, logger)();
    await new Promise(resolve => setImmediate(resolve));

    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['Could not remove the queued file "/queue/kept.csv": EBUSY']);
  });

  describe('estimateContentSize', () => {
    it('should count the length of a file held in memory and nothing for a file on disk', () => {
      assert.strictEqual(estimateContentSize({ type: 'file', content: 'é1' }), 3);
      assert.strictEqual(estimateContentSize({ type: 'file', filePath: '/file.csv' }), 0);
    });

    it('should estimate a record list from the JSON size of a sample of its records', () => {
      assert.strictEqual(estimateContentSize({ type: 'record-list', content: [] }), 0);

      const record = { pointId: 'p', value: 1 };
      const recordSize = JSON.stringify(record).length;
      assert.strictEqual(estimateContentSize({ type: 'record-list', content: [record, record, record] }), 3 * recordSize);
      assert.strictEqual(estimateContentSize({ type: 'record-list', content: new Array(100_000).fill(record) }), 100_000 * recordSize);

      // Records of different sizes: the average of the sample
      const small = { a: 1 };
      const large = { a: 'x'.repeat(100) };
      const mixed = Array.from({ length: 20 }, (_, i) => (i < 10 ? small : large));
      const average = (JSON.stringify(small).length + JSON.stringify(large).length) / 2;
      assert.strictEqual(estimateContentSize({ type: 'record-list', content: mixed }), Math.round(average * 20));
    });
  });
});
