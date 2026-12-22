import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { resolveLocalFile } from './utils-local-file';

describe('Service utils local file', () => {
  describe('on Windows', () => {
    const folder = 'C:\\OIBusData\\cache\\south-id\\tmp';
    const resolveName = (remoteName: string): string => {
      const localFile = resolveLocalFile(folder, remoteName, path.win32);
      assert.strictEqual(path.win32.dirname(localFile), folder);
      return path.win32.basename(localFile);
    };

    it('should keep ordinary names', () => {
      for (const name of ['data.csv', 'my file (1).csv', 'relevé_été.csv', "it's.csv", '.hidden', 'a..b.csv', 'console.csv', 'com10.csv']) {
        assert.strictEqual(resolveName(name), name);
      }
    });

    it('should replace both path separators', () => {
      assert.strictEqual(resolveName('sub/folder/data.csv'), 'sub_folder_data.csv');
      assert.strictEqual(resolveName('sub\\folder\\data.csv'), 'sub_folder_data.csv');
      assert.strictEqual(resolveName('../../oibus.db'), '.._.._oibus.db');
      assert.strictEqual(resolveName('..\\..\\oibus.db'), '.._.._oibus.db');
      assert.strictEqual(resolveName('//server/share/data.csv'), '__server_share_data.csv');
    });

    it('should replace drive letters and reserved characters', () => {
      assert.strictEqual(resolveName('D:data.csv'), 'D_data.csv');
      assert.strictEqual(resolveName('D:/data.csv'), 'D__data.csv');
      assert.strictEqual(resolveName('data.csv:stream'), 'data.csv_stream');
      assert.strictEqual(resolveName('a<b>c"d|e?f*g.csv'), 'a_b_c_d_e_f_g.csv');
      assert.strictEqual(resolveName('a\0b\r\nc.csv'), 'a_b__c.csv');
    });

    it('should replace names made of dots and trailing dots or spaces', () => {
      assert.strictEqual(resolveName('.'), '_');
      assert.strictEqual(resolveName('..'), '__');
      assert.strictEqual(resolveName('.. '), '___');
      assert.strictEqual(resolveName('data.csv. '), 'data.csv__');
      assert.strictEqual(resolveName(''), '_');
    });

    it('should prefix device names', () => {
      assert.strictEqual(resolveName('NUL'), '_NUL');
      assert.strictEqual(resolveName('con.csv'), '_con.csv');
      assert.strictEqual(resolveName('COM1.csv'), '_COM1.csv');
      assert.strictEqual(resolveName('NUL .csv'), '_NUL .csv');
      assert.strictEqual(resolveName('com1  .tar.gz'), '_com1  .tar.gz');
      assert.strictEqual(resolveName('con report.csv'), 'con report.csv');
    });
  });

  describe('on Linux and macOS', () => {
    const folder = '/data/cache/south-id/tmp';
    const resolveName = (remoteName: string): string => {
      const localFile = resolveLocalFile(folder, remoteName, path.posix);
      assert.strictEqual(path.posix.dirname(localFile), folder);
      return path.posix.basename(localFile);
    };

    it('should keep ordinary names, including the characters only Windows reserves', () => {
      for (const name of ['data.csv', 'my file (1).csv', 'data_2026-12-22T10:30:00.csv', 'NUL', 'data.', 'what?.csv']) {
        assert.strictEqual(resolveName(name), name);
      }
    });

    it('should replace separators and names made of dots', () => {
      assert.strictEqual(resolveName('../../oibus.db'), '.._.._oibus.db');
      assert.strictEqual(resolveName('..\\oibus.db'), '.._oibus.db');
      assert.strictEqual(resolveName('/etc/file'), '_etc_file');
      assert.strictEqual(resolveName('a\0b.csv'), 'a_b.csv');
      assert.strictEqual(resolveName('.'), '_');
      assert.strictEqual(resolveName('..'), '__');
      assert.strictEqual(resolveName(''), '_');
    });
  });

  it('should use the current platform by default', () => {
    assert.strictEqual(resolveLocalFile('tmp', 'sub/data.csv'), path.resolve('tmp', 'sub_data.csv'));
  });

  it('should refuse a path outside of the folder', () => {
    const brokenPath = { ...path.posix, resolve: (...parts: Array<string>) => (parts.length > 1 ? '/elsewhere/data.csv' : parts[0]) };
    assert.throws(
      () => resolveLocalFile('/tmp', 'data.csv', brokenPath),
      new Error('The file "data.csv" cannot be written in the folder "/tmp"')
    );
  });
});
