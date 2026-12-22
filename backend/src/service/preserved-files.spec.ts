import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { SouthFolderScannerItemSettings } from '../../shared/model/connector/south-settings.model';

import type { SouthConnectorItemEntity } from '../model/south-connector.model';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import testData from '../tests/utils/test-data';
import { PreservedFiles } from './preserved-files';
import { checkAge } from './utils';

const STORED_VALUE = [
  { filename: 'a.csv', modifiedTime: 1000 },
  { filename: 'b.csv', modifiedTime: 2000 },
  { filename: 'sub/c.csv', modifiedTime: 3000 },
  { filename: 'sub\\d.csv', modifiedTime: 4000 }
];

describe('PreservedFiles', () => {
  it('should read and return the stored format', () => {
    const files = new PreservedFiles(STORED_VALUE);
    assert.strictEqual(files.getModifiedTime('b.csv'), 2000);
    assert.strictEqual(files.getModifiedTime('unknown.csv'), 0);
    files.setModifiedTime('b.csv', 2500);
    files.setModifiedTime('new.csv', 5000);
    assert.deepStrictEqual(files.toStoredValue(), [
      STORED_VALUE[0],
      { filename: 'b.csv', modifiedTime: 2500 },
      STORED_VALUE[2],
      STORED_VALUE[3],
      { filename: 'new.csv', modifiedTime: 5000 }
    ]);
  });

  it('should keep the first entry of a file stored twice', () => {
    const files = new PreservedFiles([STORED_VALUE[0], { filename: 'a.csv', modifiedTime: 5 }]);
    assert.deepStrictEqual(files.toStoredValue(), [STORED_VALUE[0]]);
  });

  it('should start empty without a stored list', () => {
    for (const storedValue of [undefined, null, 'value', {}]) {
      assert.deepStrictEqual(new PreservedFiles(storedValue).toStoredValue(), []);
    }
  });

  it('should forget the files which are no longer listed', () => {
    const files = new PreservedFiles(STORED_VALUE);
    files.markAsListed('b.csv');
    files.markAsListed('other.txt');
    assert.strictEqual(files.forgetMissingFiles(true), 3);
    assert.deepStrictEqual(files.toStoredValue(), [STORED_VALUE[1]]);
  });

  it('should keep the files of the sub-folders when they are not listed', () => {
    const files = new PreservedFiles(STORED_VALUE);
    files.markAsListed('b.csv');
    assert.strictEqual(files.forgetMissingFiles(false), 1);
    assert.deepStrictEqual(files.toStoredValue(), STORED_VALUE.slice(1));
  });

  it('should keep everything when no file was listed', () => {
    const files = new PreservedFiles(STORED_VALUE);
    assert.strictEqual(files.forgetMissingFiles(true), 0);
    assert.deepStrictEqual(files.toStoredValue(), STORED_VALUE);
  });

  it('should recognize the files sent but not removed, unless they have changed', () => {
    const files = new PreservedFiles(STORED_VALUE);
    files.setUnremoved('new.csv', 5000, 12);
    const storedValue = files.toStoredValue();
    assert.deepStrictEqual(storedValue, [...STORED_VALUE, { filename: 'new.csv', modifiedTime: 5000, unremovedSize: 12 }]);

    const nextFiles = new PreservedFiles(JSON.parse(JSON.stringify(storedValue)));
    assert.strictEqual(nextFiles.isUnremoved('new.csv', 5000, 12), true);
    assert.strictEqual(nextFiles.isUnremoved('new.csv', 5001, 12), false);
    assert.strictEqual(nextFiles.isUnremoved('new.csv', 4999, 12), false);
    assert.strictEqual(nextFiles.isUnremoved('new.csv', 5000, 13), false);
    assert.strictEqual(nextFiles.isUnremoved('new.csv', undefined, 12), false);
    // Sent while the item preserved the files
    assert.strictEqual(nextFiles.isUnremoved('a.csv', 1000, 12), false);
    assert.strictEqual(nextFiles.isUnremoved('unknown.csv', undefined, 12), false);
  });

  it('should no longer recognize a file once it is removed, missing or preserved', () => {
    const storedValue = [{ filename: 'a.csv', modifiedTime: 1000, unremovedSize: 12 }];

    const removed = new PreservedFiles(storedValue);
    removed.forget('a.csv');
    assert.deepStrictEqual(removed.toStoredValue(), []);

    const missing = new PreservedFiles(storedValue);
    missing.markAsListed('b.csv');
    missing.forgetMissingFiles(false);
    assert.strictEqual(missing.isUnremoved('a.csv', 1000, 12), false);

    const preserved = new PreservedFiles(storedValue);
    preserved.setModifiedTime('a.csv', 1000);
    assert.deepStrictEqual(preserved.toStoredValue(), [{ filename: 'a.csv', modifiedTime: 1000 }]);
  });

  it('should be used to check whether a file was already sent', () => {
    const item: SouthConnectorItemEntity<SouthFolderScannerItemSettings> = {
      ...testData.south.list[0].items[0],
      settings: { regex: '.*', preserveFiles: true, ignoreModifiedDate: false, minAge: 0, maxFiles: 0, maxSize: 0, recursive: false }
    };
    const check = (filename: string, modifiedTime: number) =>
      checkAge(item, filename, modifiedTime, new PreservedFiles(STORED_VALUE), new PinoLogger());
    assert.strictEqual(check('a.csv', 1000), false);
    assert.strictEqual(check('a.csv', 1001), true);
    assert.strictEqual(check('new.csv', 1000), true);
  });
});
