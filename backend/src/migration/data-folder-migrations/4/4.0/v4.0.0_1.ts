import fs from 'node:fs/promises';
import path from 'node:path';

import type { Knex } from 'knex';

import { getCommandLineArguments } from '../../../../service/utils';

const { configFile } = getCommandLineArguments();

const DATA_FOLDER_PATH = path.resolve(configFile);
const MEMORY_DUMP_FILENAME = /^oibus-memory-dump-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.heapsnapshot$/;

/**
 * Removes the memory dumps of the previous versions from the data folder: they are not redacted, and nothing in their name tells
 * them from the ones written from now on. A failure is reported without stopping the migration: OIBus does not use these files.
 */
export async function up(_knex: Knex): Promise<void> {
  let filenames: Array<string>;
  try {
    filenames = (await fs.readdir(DATA_FOLDER_PATH, { withFileTypes: true }))
      .filter(entry => entry.isFile() && MEMORY_DUMP_FILENAME.test(entry.name))
      .map(entry => entry.name);
  } catch (error: unknown) {
    console.error(`Error while reading the data folder: ${(error as Error).message}`);
    return;
  }

  for (const filename of filenames) {
    try {
      await fs.rm(path.join(DATA_FOLDER_PATH, filename), { force: true });
      console.info(`Removed the memory dump "${filename}", written by a previous version`);
    } catch (error: unknown) {
      console.error(`Could not remove the memory dump "${filename}", written by a previous version: ${(error as Error).message}`);
    }
  }
}

export async function down(): Promise<void> {
  // The removed files cannot be restored
}
