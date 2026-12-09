import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';

import { version } from '../package.json';
import {
  createFolder,
  delay,
  filesExists,
  parseCommandLineOptions,
  readBooleanOption,
  readLauncherOptions,
  removeLauncherOnlyArguments,
  replaceConfigArgumentWithAbsolutePath
} from './utils';

const createdDirectories: Array<string> = [];

afterEach(() => {
  while (createdDirectories.length > 0) {
    const directory = createdDirectories.pop();
    if (directory) {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
});

describe('replaceConfigArgumentWithAbsolutePath', () => {
  it('replaces config path with absolute path when --config is present', () => {
    const args = ['node', 'script.js', '--config', './data-folder'];
    const absolutePath = '/absolute/path/to/data-folder';
    const result = replaceConfigArgumentWithAbsolutePath(args, absolutePath);

    assert.ok(result.includes('--config'));
    assert.ok(result.includes(absolutePath));
    const configIndex = result.indexOf('--config');
    assert.strictEqual(result[configIndex + 1], absolutePath);
  });

  it('adds --launcherVersion when --config is present', () => {
    const args = ['node', 'script.js', '--config', './data-folder'];
    const absolutePath = '/absolute/path/to/data-folder';
    const result = replaceConfigArgumentWithAbsolutePath(args, absolutePath);

    assert.ok(result.includes('--launcherVersion'));
  });

  it('gives the data folder of the launcher when --config is not present', () => {
    assert.deepStrictEqual(replaceConfigArgumentWithAbsolutePath(['script.js', '--other', 'value'], '/absolute/data'), [
      'script.js',
      '--other',
      'value',
      '--config',
      '/absolute/data',
      '--launcherVersion',
      version
    ]);
  });

  it('replaces the path of --config=', () => {
    assert.deepStrictEqual(replaceConfigArgumentWithAbsolutePath(['script.js', '--config=./data', '--other', 'value'], '/absolute/data'), [
      'script.js',
      '--config=/absolute/data',
      '--other',
      'value',
      '--launcherVersion',
      version
    ]);
  });

  it('adds the path after a --config without value, and keeps the next option', () => {
    assert.deepStrictEqual(replaceConfigArgumentWithAbsolutePath(['--config', '--ignoreRemoteUpdate', 'true'], '/absolute/data'), [
      '--config',
      '/absolute/data',
      '--ignoreRemoteUpdate',
      'true',
      '--launcherVersion',
      version
    ]);
    assert.deepStrictEqual(replaceConfigArgumentWithAbsolutePath(['--config'], '/absolute/data'), [
      '--config',
      '/absolute/data',
      '--launcherVersion',
      version
    ]);
  });

  it('gives the data folder of the launcher when --config only follows --', () => {
    assert.deepStrictEqual(replaceConfigArgumentWithAbsolutePath(['--', '--config', 'other'], '/absolute/data'), [
      '--config',
      '/absolute/data',
      '--launcherVersion',
      version,
      '--',
      '--config',
      'other'
    ]);
  });

  it('gives --launcherVersion before --, and passes on what follows -- as it is', () => {
    assert.deepStrictEqual(replaceConfigArgumentWithAbsolutePath(['--config', './data', '--', '--config', 'other'], '/absolute/data'), [
      '--config',
      '/absolute/data',
      '--launcherVersion',
      version,
      '--',
      '--config',
      'other'
    ]);
  });
});

describe('removeLauncherOnlyArguments', () => {
  it('removes --reset-password flag', () => {
    const args = ['node', 'script.js', '--config', './data', '--reset-password', 'true'];
    const result = removeLauncherOnlyArguments(args);

    assert.ok(!result.includes('--reset-password'));
    assert.ok(result.includes('--config'));
  });

  it('removes --reset-password=value format', () => {
    const args = ['node', 'script.js', '--config', './data', '--reset-password=true'];
    const result = removeLauncherOnlyArguments(args);

    assert.ok(!result.includes('--reset-password=true'));
    assert.ok(result.includes('--config'));
  });

  it('removes --reset-password and its value when separate', () => {
    const args = ['node', 'script.js', '--reset-password', 'true', '--config', './data'];
    const result = removeLauncherOnlyArguments(args);

    assert.ok(!result.includes('--reset-password'));
    assert.ok(!result.includes('true'));
    assert.ok(result.includes('--config'));
  });

  it('does not remove value if it looks like another flag', () => {
    const args = ['node', 'script.js', '--reset-password', '--other-flag'];
    const result = removeLauncherOnlyArguments(args);

    assert.ok(!result.includes('--reset-password'));
    assert.ok(result.includes('--other-flag'));
  });

  it('preserves other arguments', () => {
    const args = ['node', 'script.js', '--config', './data', '--check', '--other', 'value'];
    const result = removeLauncherOnlyArguments(args);

    assert.ok(result.includes('--config'));
    assert.ok(result.includes('--check'));
    assert.ok(result.includes('--other'));
    assert.ok(result.includes('value'));
  });

  it('handles empty array', () => {
    const args: Array<string> = [];
    const result = removeLauncherOnlyArguments(args);

    assert.deepStrictEqual(result, []);
  });
});

describe('delay', () => {
  afterEach(() => {
    mock.timers.reset();
  });

  it('resolves after the specified timeout', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    let resolved = false;
    const promise = delay(50).then(() => {
      resolved = true;
    });

    mock.timers.tick(49);
    await Promise.resolve();
    assert.strictEqual(resolved, false);

    mock.timers.tick(1);
    await promise;
    assert.strictEqual(resolved, true);
  });
});

describe('createFolder', () => {
  it('creates a folder if it does not exist', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-utils-'));
    createdDirectories.push(tempDir);
    const folderPath = path.join(tempDir, 'new-folder');

    await createFolder(folderPath);

    assert.ok(fs.existsSync(folderPath));
    assert.ok(fs.statSync(folderPath).isDirectory());
  });

  it('does not throw if folder already exists', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-utils-'));
    createdDirectories.push(tempDir);
    const folderPath = path.join(tempDir, 'existing-folder');
    fs.mkdirSync(folderPath, { recursive: true });

    await assert.doesNotReject(createFolder(folderPath));
    assert.ok(fs.existsSync(folderPath));
  });

  it('creates nested folders recursively', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-utils-'));
    createdDirectories.push(tempDir);
    const folderPath = path.join(tempDir, 'level1', 'level2', 'level3');

    await createFolder(folderPath);

    assert.ok(fs.existsSync(folderPath));
    assert.ok(fs.statSync(folderPath).isDirectory());
  });
});

describe('filesExists', () => {
  it('returns true if file exists', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-utils-'));
    createdDirectories.push(tempDir);
    const filePath = path.join(tempDir, 'test-file.txt');
    fs.writeFileSync(filePath, 'test content');

    const exists = await filesExists(filePath);

    assert.strictEqual(exists, true);
  });

  it('returns false if file does not exist', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-utils-'));
    createdDirectories.push(tempDir);
    const filePath = path.join(tempDir, 'non-existent-file.txt');

    const exists = await filesExists(filePath);

    assert.strictEqual(exists, false);
  });

  it('returns true if directory exists', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-utils-'));
    createdDirectories.push(tempDir);
    const dirPath = path.join(tempDir, 'test-dir');
    fs.mkdirSync(dirPath);

    const exists = await filesExists(dirPath);

    assert.strictEqual(exists, true);
  });
});

describe('parseCommandLineOptions', () => {
  it('reads the options with a value, with an = and alone', () => {
    assert.deepStrictEqual(
      parseCommandLineOptions(['--config', './data', '--reset-password=true', '--version', '--other', 'value']),
      new Map<string, string | true>([
        ['config', './data'],
        ['reset-password', 'true'],
        ['version', true],
        ['other', 'value']
      ])
    );
  });

  it('does not take the next option as the value of an option', () => {
    assert.deepStrictEqual(
      parseCommandLineOptions(['--reset-password', '--config', '2024']),
      new Map<string, string | true>([
        ['reset-password', true],
        ['config', '2024']
      ])
    );
  });

  it('keeps the value after the first = and leaves out the other arguments', () => {
    assert.deepStrictEqual(
      parseCommandLineOptions(['positional', '--config=a=b', '-x', '--empty=']),
      new Map<string, string | true>([
        ['config', 'a=b'],
        ['empty', '']
      ])
    );
  });

  it('leaves out everything after --', () => {
    assert.deepStrictEqual(
      parseCommandLineOptions(['--config', 'X', '--', '--reset-password', '--config', 'Y']),
      new Map<string, string | true>([['config', 'X']])
    );
  });

  it('throws when an option is given more than once', () => {
    assert.throws(() => parseCommandLineOptions(['--config', 'a', '--config=b']), { message: 'Option --config is given more than once' });
  });
});

describe('readBooleanOption', () => {
  const read = (value: string | true | undefined) =>
    readBooleanOption(new Map<string, string | true>(value === undefined ? [] : [['option', value]]), 'option');

  it('is on when given alone or with a true value', () => {
    for (const value of [true, 'true', 'TRUE', '1', 'yes', 'Y'] as const) {
      assert.strictEqual(read(value), true, String(value));
    }
  });

  it('is off when not given or with a false value', () => {
    for (const value of [undefined, 'false', 'False', '0', 'no', 'N'] as const) {
      assert.strictEqual(read(value), false, String(value));
    }
  });

  it('throws for another value', () => {
    for (const value of ['on', 'enabled', '']) {
      assert.throws(() => read(value), { message: `Option --option must be true or false, not "${value}"` }, value);
    }
  });
});

describe('readLauncherOptions', () => {
  it('reads the data folder as an absolute path, --version and --reset-password', () => {
    assert.deepStrictEqual(readLauncherOptions(['--config', './data', '--version', '--reset-password', 'false']), {
      config: path.resolve('./data'),
      version: true,
      resetPassword: false
    });
    assert.deepStrictEqual(readLauncherOptions([]), { config: path.resolve('./'), version: false, resetPassword: false });
  });

  it('keeps the default data folder when --config is given without a value', () => {
    assert.strictEqual(readLauncherOptions(['--config', '--version']).config, path.resolve('./'));
  });

  it('checks the values of the boolean options of OIBus before starting it', () => {
    for (const name of ['ignoreIpFilters', 'ignoreRemoteUpdate', 'ignoreRemoteConfig']) {
      assert.throws(() => readLauncherOptions([`--${name}`, 'on']), { message: `Option --${name} must be true or false, not "on"` });
      assert.doesNotThrow(() => readLauncherOptions([`--${name}`, 'true']));
    }
  });

  it('throws when the data folder is given more than once', () => {
    assert.throws(() => readLauncherOptions(['--config', 'a', '--config', 'b']), { message: 'Option --config is given more than once' });
  });

  it('throws when --launcherVersion is given', () => {
    assert.throws(() => readLauncherOptions(['--launcherVersion', '1.0.0']), {
      message: 'Option --launcherVersion is given by the launcher'
    });
  });
});
