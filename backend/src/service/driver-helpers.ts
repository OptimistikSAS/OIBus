import fs from 'node:fs/promises';
import path from 'node:path';

import { createFolder, getErrorMessage } from './utils';

const HELPERS_FOLDER = 'helpers';
/** The Windows drivers: the variable naming the folder their helper is copied into, and the folder they create in it */
const DRIVERS = [
  { variable: 'OIBUS_OLEDB_EXTRACT_DIR', folder: 'oibus-oledb' },
  { variable: 'OIBUS_OPC_CLASSIC_EXTRACT_DIR', folder: 'oibus-opc-classic' },
  { variable: 'OIBUS_PI_EXTRACT_DIR', folder: 'oibus-pi' }
];

/**
 * The Windows drivers (@oibus/oledb, @oibus/opc-classic, @oibus/pi) copy their helper executable out of the OIBus binary
 * before running it, and check its SHA-256 first. They copy it next to the binary, or into the data folder (the working
 * directory) when the account running OIBus cannot write there. A variable already set is kept.
 *
 * The helpers copied before are removed first, as they may come from another version of OIBus.
 */
export const prepareDriverHelpers = async (): Promise<void> => {
  const dataFolder = path.resolve(HELPERS_FOLDER);
  await removeHelpers(dataFolder);
  // The drivers only run on Windows, and use their own files when OIBus is run from its sources
  if (process.platform !== 'win32' || !('pkg' in process)) return;

  let helpersFolder = path.resolve(path.dirname(process.execPath), HELPERS_FOLDER);
  await removeHelpers(helpersFolder);
  try {
    await assertWritable(helpersFolder);
  } catch (error: unknown) {
    console.info(`The helpers of the Windows drivers are copied into ${dataFolder}: ${getErrorMessage(error)}`);
    helpersFolder = dataFolder;
    await createFolder(helpersFolder);
  }
  for (const { variable } of DRIVERS) {
    process.env[variable] ||= helpersFolder;
  }
};

/**
 * Only removes the folders of the drivers, and the folder holding them once it is empty: another one of the same name may
 * be in the data folder.
 */
const removeHelpers = async (helpersFolder: string): Promise<void> => {
  for (const { folder } of DRIVERS) {
    try {
      await fs.rm(path.join(helpersFolder, folder), { recursive: true, force: true });
    } catch (error: unknown) {
      // Windows does not remove a running executable, such as the helper of an OIBus which just stopped: the next start will
      console.info(`Could not remove the helpers copied before: ${getErrorMessage(error)}`);
    }
  }
  try {
    await fs.rmdir(helpersFolder);
  } catch {
    // It does not exist, or holds something else
  }
};

/** Throws when a file cannot be created in a new folder of this one, as the drivers do. Windows tells it no other way. */
const assertWritable = async (folder: string): Promise<void> => {
  await fs.mkdir(folder, { recursive: true });
  const testFolder = await fs.mkdtemp(path.join(folder, 'test-'));
  try {
    await fs.writeFile(path.join(testFolder, 'test'), '');
  } finally {
    await fs.rm(testFolder, { recursive: true, force: true });
  }
};
