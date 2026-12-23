import fs from 'node:fs/promises';
import path from 'node:path';

import type { OIBusContent } from '../../shared/model/common/content.model';

import type { ILogger } from '../model/logger.model';
import { generateRandomId } from '../service/utils';
import FileNotKeptError from './file-not-kept-error';

/**
 * The folder of the files on disk handed by the souths and waiting in the queues of the norths (see
 * `NorthConnector.queueContent`): the souths remove or move their file once it is queued.
 */
export const getContentQueueFolder = (baseFolder: string): string => path.join(baseFolder, 'cache', 'queue');

/**
 * Empty the folder of the queued files at startup: the files left there were waiting to be cached when OIBus stopped,
 * the queues of the norths are not saved.
 */
export const initContentQueueFolder = async (folder: string, logger: ILogger): Promise<void> => {
  let files: Array<string> = [];
  try {
    files = await fs.readdir(folder);
  } catch {
    // Not created yet
  }
  if (files.length > 0) {
    // The kept files are named `<random id>-<name of the file>`
    const names = files.map(file => file.replace(/^[^-]*-/, ''));
    logger.warn(`${files.length} file(s) waiting to be cached by the North connectors when OIBus stopped are lost: ${names.join(', ')}`);
  }
  await fs.rm(folder, { recursive: true, force: true });
  await fs.mkdir(folder, { recursive: true });
};

/**
 * The name of a kept file: `<random id>-<name of the file>`. The file systems limit a name to 255 bytes or characters: only the
 * end of a name the id would make too long is kept, the cache having the full one (see DataStreamEngine.addContent).
 */
const getKeptFileName = (filePath: string): string => {
  const name = path.basename(filePath);
  // A character takes 4 bytes at most
  const keptName = Buffer.byteLength(name) > 240 ? Array.from(name).slice(-60).join('') : name;
  return `${generateRandomId(10)}-${keptName}`;
};

/** Opens the file: on Windows, `fs.access` checks neither the permissions of the file nor whether another program locks it */
const isReadable = async (filePath: string): Promise<boolean> => {
  try {
    await (await fs.open(filePath, 'r')).close();
    return true;
  } catch {
    return false;
  }
};

/**
 * Keep a file of a south in the queue folder until every north has cached it: a hard link, which costs no copy, or a
 * copy when the file cannot be linked (another volume, a file system without hard links...). Returns the kept file and
 * its size, counted by the norths against their maximum storage size (see NorthConnector.queueContent). Throws a
 * FileNotKeptError when only this file is concerned: it cannot be read.
 */
export const keepQueuedFile = async (filePath: string, folder: string): Promise<{ path: string; size: number }> => {
  const keptFile = path.join(folder, getKeptFileName(filePath));
  try {
    await fs.link(filePath, keptFile);
  } catch {
    try {
      await fs.copyFile(filePath, keptFile);
    } catch (error: unknown) {
      // What was copied before a full disk for example: the south sends the file again later
      await fs.rm(keptFile, { force: true }).catch(() => undefined);
      const { message } = error as Error;
      if (!(await isReadable(filePath))) {
        throw new FileNotKeptError(filePath, message);
      }
      throw new Error(`Could not keep the file "${filePath}" to cache it: ${message}`);
    }
  }
  const { size } = await fs.stat(keptFile);
  return { path: keptFile, size };
};

/**
 * The function each of the `count` norths a kept file is queued for calls once it no longer needs it (cached, dropped,
 * discarded...): the file is removed after the last call.
 */
export const releaseQueuedFileAfter = (keptFile: string, count: number, logger: ILogger): (() => void) => {
  let remaining = count;
  return () => {
    remaining--;
    if (remaining === 0) {
      fs.rm(keptFile, { force: true }).catch((error: unknown) => {
        logger.error(`Could not remove the queued file "${keptFile}": ${(error as Error).message}`);
      });
    }
  };
};

const SIZE_SAMPLE = 10;

/**
 * The memory a queued content holds, in bytes, counted against the limit of the queues of the norths: the length of a
 * file held in memory, nothing for a file on disk, and for a record list, its number of records times the JSON size of a
 * few of them (a cheap estimate, the objects in memory being somewhat larger than their JSON).
 */
export const estimateContentSize = (data: OIBusContent): number => {
  if (data.type === 'file') {
    return data.content !== undefined ? Buffer.byteLength(data.content) : 0;
  }
  const records = data.content;
  if (records.length === 0) {
    return 0;
  }
  const step = Math.max(1, Math.floor(records.length / SIZE_SAMPLE));
  let sampleSize = 0;
  let sampleCount = 0;
  for (let i = 0; i < records.length && sampleCount < SIZE_SAMPLE; i += step) {
    sampleSize += JSON.stringify(records[i]).length;
    sampleCount++;
  }
  return Math.round((sampleSize / sampleCount) * records.length);
};
