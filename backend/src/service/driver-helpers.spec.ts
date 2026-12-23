import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { prepareDriverHelpers } from './driver-helpers';

const VARIABLES = ['OIBUS_OLEDB_EXTRACT_DIR', 'OIBUS_OPC_CLASSIC_EXTRACT_DIR', 'OIBUS_PI_EXTRACT_DIR'];
const HELPER = 'oibus-pi/0123456789abcdef/OIBusPiWindows.exe';

describe('prepareDriverHelpers', () => {
  const initialFolder = process.cwd();
  const { platform, execPath } = process;
  const initialVariables = VARIABLES.map(variable => [variable, process.env[variable]] as const);
  let testFolder: string;
  let binariesHelpers: string;
  let dataHelpers: string;
  let info: ReturnType<typeof mock.fn>;

  const runAs = (runPlatform: string, packaged: boolean) => {
    Object.defineProperty(process, 'platform', { value: runPlatform });
    if (packaged) Object.assign(process, { pkg: {} });
  };
  const addFile = (folder: string, file: string) => {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    fs.writeFileSync(path.join(folder, file), '');
  };
  const getVariables = () => VARIABLES.map(variable => process.env[variable]);

  beforeEach(() => {
    testFolder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'driver-helpers-')));
    fs.mkdirSync(path.join(testFolder, 'data'));
    fs.mkdirSync(path.join(testFolder, 'binaries'));
    binariesHelpers = path.join(testFolder, 'binaries', 'helpers');
    dataHelpers = path.join(testFolder, 'data', 'helpers');
    process.chdir(path.join(testFolder, 'data'));
    process.execPath = path.join(testFolder, 'binaries', 'oibus.exe');
    VARIABLES.forEach(variable => delete process.env[variable]);
    info = mock.method(console, 'info', () => undefined) as unknown as ReturnType<typeof mock.fn>;
  });

  afterEach(() => {
    mock.restoreAll();
    Object.defineProperty(process, 'platform', { value: platform });
    process.execPath = execPath;
    delete (process as { pkg?: unknown }).pkg;
    for (const [variable, value] of initialVariables) {
      if (value === undefined) delete process.env[variable];
      else process.env[variable] = value;
    }
    process.chdir(initialFolder);
    fs.rmSync(testFolder, { recursive: true, force: true });
  });

  it('should point the drivers to the folder of the binary, emptied', async () => {
    runAs('win32', true);
    addFile(binariesHelpers, HELPER);
    addFile(dataHelpers, HELPER);

    await prepareDriverHelpers();

    assert.deepStrictEqual(getVariables(), [binariesHelpers, binariesHelpers, binariesHelpers]);
    assert.deepStrictEqual(fs.readdirSync(binariesHelpers), []);
    assert.strictEqual(fs.existsSync(dataHelpers), false);
    assert.strictEqual(info.mock.calls.length, 0);
  });

  it('should point the drivers to the data folder when the folder of the binary cannot be written', async () => {
    runAs('win32', true);
    // A file in place of the folder: it cannot be created, whatever the rights of the account running the tests
    fs.writeFileSync(binariesHelpers, '');

    await prepareDriverHelpers();

    assert.deepStrictEqual(getVariables(), [dataHelpers, dataHelpers, dataHelpers]);
    assert.deepStrictEqual(fs.readdirSync(dataHelpers), []);
    assert.ok(info.mock.calls.some(call => String(call.arguments[0]).startsWith(`The helpers of the Windows drivers are copied into`)));
  });

  it('should point the drivers to the data folder when files cannot be created in the folder of the binary', async () => {
    runAs('win32', true);
    mock.method(fsPromises, 'writeFile', async () => {
      throw new Error('EPERM: operation not permitted');
    });

    await prepareDriverHelpers();

    assert.deepStrictEqual(getVariables(), [dataHelpers, dataHelpers, dataHelpers]);
    assert.deepStrictEqual(fs.readdirSync(binariesHelpers), []);
  });

  it('should keep a folder already set', async () => {
    runAs('win32', true);
    process.env.OIBUS_PI_EXTRACT_DIR = 'C:\\helpers';

    await prepareDriverHelpers();

    assert.deepStrictEqual(getVariables(), [binariesHelpers, binariesHelpers, 'C:\\helpers']);
  });

  it('should go on when a helper still running cannot be removed', async () => {
    runAs('win32', true);
    addFile(binariesHelpers, HELPER);
    addFile(binariesHelpers, 'oibus-oledb/0123456789abcdef/OIBusOleDbWindows.exe');
    const rm = fsPromises.rm;
    mock.method(fsPromises, 'rm', async (...args: Parameters<typeof rm>) => {
      if (args[0] === path.join(binariesHelpers, 'oibus-pi')) throw new Error('EPERM: operation not permitted');
      return rm(...args);
    });

    await prepareDriverHelpers();

    assert.deepStrictEqual(getVariables(), [binariesHelpers, binariesHelpers, binariesHelpers]);
    assert.deepStrictEqual(fs.readdirSync(binariesHelpers), ['oibus-pi']);
    assert.deepStrictEqual(info.mock.calls[0].arguments, ['Could not remove the helpers copied before: EPERM: operation not permitted']);
  });

  it('should keep the files of the user in a folder of the same name', async () => {
    addFile(dataHelpers, 'my-file.csv');
    addFile(dataHelpers, HELPER);

    await prepareDriverHelpers();

    assert.deepStrictEqual(fs.readdirSync(dataHelpers), ['my-file.csv']);
  });

  for (const [runPlatform, packaged] of [
    ['linux', true],
    ['win32', false]
  ] as const) {
    it(`should only remove the helpers of the data folder ${packaged ? 'on another system' : 'when run from the sources'}`, async () => {
      runAs(runPlatform, packaged);
      addFile(dataHelpers, HELPER);

      await prepareDriverHelpers();

      assert.deepStrictEqual(getVariables(), [undefined, undefined, undefined]);
      assert.strictEqual(fs.existsSync(dataHelpers), false);
      assert.strictEqual(fs.existsSync(binariesHelpers), false);
    });
  }
});
