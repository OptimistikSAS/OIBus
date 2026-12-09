import fs from 'node:fs/promises';
import path from 'node:path';

import type { Knex } from 'knex';

import { filesExists, getCommandLineArguments } from '../../../../service/utils';

const { configFile } = getCommandLineArguments();

type Instant = string;

const CONTENT_FOLDER = 'content';
const METADATA_FOLDER = 'metadata';

const DATA_FOLDER_PATH = path.resolve(configFile);
const CACHE_FOLDER_PATH = path.resolve(DATA_FOLDER_PATH, 'cache');
const ARCHIVE_FOLDER_PATH = path.resolve(DATA_FOLDER_PATH, 'archive');
const ERROR_FOLDER_PATH = path.resolve(DATA_FOLDER_PATH, 'error');

export interface CacheMetadata {
  contentFile: string;
  contentSize: number;
  numberOfElement: number;
  createdAt: Instant;
  contentType: string;
}

export async function up(_knex: Knex): Promise<void> {
  let rootFolders: Array<string> = [];
  try {
    rootFolders = await fs.readdir(DATA_FOLDER_PATH);
  } catch (error: unknown) {
    console.error(`Error while reading root folder: ${(error as Error).message}`);
  }

  let cacheFolders: Array<string> = [];
  try {
    cacheFolders = await fs.readdir(CACHE_FOLDER_PATH);
  } catch (error: unknown) {
    console.error(`Error while reading cache folder: ${(error as Error).message}`);
  }
  let errorFolders: Array<string> = [];
  try {
    errorFolders = await fs.readdir(ERROR_FOLDER_PATH);
  } catch (error: unknown) {
    console.error(`Error while reading error folder: ${(error as Error).message}`);
  }
  let archiveFolders: Array<string> = [];
  try {
    archiveFolders = await fs.readdir(ARCHIVE_FOLDER_PATH);
  } catch (error: unknown) {
    console.error(`Error while reading archive folder: ${(error as Error).message}`);
  }

  await removeLegacySouthFolders(
    cacheFolders.filter(name => name.startsWith('south-')),
    errorFolders.filter(name => name.startsWith('south-')),
    archiveFolders.filter(name => name.startsWith('south-'))
  );

  const northCacheFolders = cacheFolders.filter(folder => folder.startsWith('north-'));
  const northErrorFolders = errorFolders.filter(folder => folder.startsWith('north-'));
  const northArchiveFolders = archiveFolders.filter(folder => folder.startsWith('north-'));
  const historyCacheFolders = cacheFolders.filter(folder => folder.startsWith('history-'));
  const historyErrorFolders = errorFolders.filter(folder => folder.startsWith('history-'));
  const historyArchiveFolders = archiveFolders.filter(folder => folder.startsWith('history-'));

  for (const folder of northCacheFolders) {
    await refactorNorthContent(path.join(CACHE_FOLDER_PATH, folder));
  }
  for (const folder of northErrorFolders) {
    await refactorNorthContent(path.join(ERROR_FOLDER_PATH, folder));
  }
  for (const folder of northArchiveFolders) {
    await refactorNorthContent(path.join(ARCHIVE_FOLDER_PATH, folder));
  }
  for (const folder of historyCacheFolders) {
    await refactorNorthContent(path.join(CACHE_FOLDER_PATH, folder, 'north'));
  }
  for (const folder of historyErrorFolders) {
    await refactorNorthContent(path.join(ERROR_FOLDER_PATH, folder, 'north'));
  }
  for (const folder of historyArchiveFolders) {
    await refactorNorthContent(path.join(ARCHIVE_FOLDER_PATH, folder, 'north'));
  }

  // Cleanup opcua legacy tests folder
  await removeOPCUATestFolders(rootFolders.filter(folder => folder.startsWith('opcua-')));
}

async function refactorNorthContent(folder: string): Promise<void> {
  console.info(`Refactoring folder "${folder}"`);
  let migrated = 0;
  let errored = 0;
  try {
    const metadataFiles = await fs.readdir(path.join(folder, METADATA_FOLDER));
    const newContentFiles = new Set<string>();
    // Metadata files that cannot be read: their content file, if any, is handled with the unreferenced content below
    const unreadableMetadataFiles = new Set<string>();
    for (const metadataFile of metadataFiles) {
      // A metadata file without ".json" extension is the output of a previous
      // (interrupted) run that already migrated this entry. Preserve it so
      // the unreferenced content pass below does not touch its content file.
      if (!metadataFile.endsWith('.json')) {
        newContentFiles.add(metadataFile);
        continue;
      }
      const filenameWithoutExtension = path.parse(metadataFile).name;
      let metadata: CacheMetadata;
      try {
        metadata = JSON.parse(await fs.readFile(path.join(folder, METADATA_FOLDER, metadataFile), { encoding: 'utf8' }));
        if (typeof metadata?.contentFile !== 'string') {
          throw new Error('no content file referenced');
        }
      } catch (error: unknown) {
        errored++;
        console.error(`Could not read metadata file "${metadataFile}": ${(error as Error).message}`);
        unreadableMetadataFiles.add(metadataFile);
        continue;
      }
      try {
        await fs.rename(
          path.join(folder, CONTENT_FOLDER, metadata.contentFile),
          path.join(folder, CONTENT_FOLDER, filenameWithoutExtension)
        );
      } catch (error: unknown) {
        // Its content is gone (or stays under its original name, handled with the unreferenced content below)
        errored++;
        console.error(`Error while migrating file "${metadataFile}": ${(error as Error).message}`);
        await fs.rm(path.join(folder, METADATA_FOLDER, metadataFile)).catch(e => console.error(e));
        continue;
      }
      try {
        await fs.rename(path.join(folder, METADATA_FOLDER, metadataFile), path.join(folder, METADATA_FOLDER, filenameWithoutExtension));
        newContentFiles.add(filenameWithoutExtension);
        migrated++;
      } catch (error: unknown) {
        // Put the content back under its original name: it is handled with the unreferenced content below
        errored++;
        console.error(`Error while migrating file "${metadataFile}": ${(error as Error).message}`);
        await fs
          .rename(path.join(folder, CONTENT_FOLDER, filenameWithoutExtension), path.join(folder, CONTENT_FOLDER, metadata.contentFile))
          .catch(e => console.error(e));
        await fs.rm(path.join(folder, METADATA_FOLDER, metadataFile)).catch(e => console.error(e));
      }
    }

    // OIBus 3.6 could crash between the writes of a content file and of its metadata, leaving content without metadata.
    // Never delete what can still be sent: rebuild the metadata of time values, remove only what cannot be recovered
    const result = { rebuilt: 0, rebuiltValues: 0, emptyRemoved: 0, unrecognizedRemoved: 0 };
    const contentFiles = await fs.readdir(path.join(folder, CONTENT_FOLDER));
    for (const contentFile of contentFiles) {
      if (newContentFiles.has(contentFile)) continue;
      try {
        const outcome = await recoverUnreferencedContent(folder, contentFile, newContentFiles);
        if (outcome.type === 'rebuilt') {
          result.rebuilt++;
          result.rebuiltValues += outcome.numberOfElement;
        } else if (outcome.type === 'empty-removed') {
          result.emptyRemoved++;
        } else {
          result.unrecognizedRemoved++;
        }
      } catch (error: unknown) {
        console.error(`Error while recovering content file "${contentFile}": ${(error as Error).message}`);
      }
    }

    // What these metadata files described has just been recovered or removed: they are of no further use
    for (const metadataFile of unreadableMetadataFiles) {
      if (newContentFiles.has(metadataFile)) continue;
      await fs.rm(path.join(folder, METADATA_FOLDER, metadataFile), { force: true }).catch(e => console.error(e));
    }

    console.info(
      `Folder "${folder}" migration done: ${migrated} migrated, ${errored} errored, ` +
        `${result.rebuilt} metadata rebuilt (${result.rebuiltValues} values), ${result.emptyRemoved} empty content files removed, ` +
        `${result.unrecognizedRemoved} unrecognized content files removed`
    );
  } catch (error: unknown) {
    console.error(`Error while migrating folder ${folder}: ${(error as Error).message}`);
  }
}

type RecoveryOutcome = { type: 'rebuilt'; numberOfElement: number } | { type: 'empty-removed' } | { type: 'unrecognized-removed' };

/**
 * Handle a content file that no readable metadata references:
 * - empty: it was created but never written, nothing to recover: remove it;
 * - a JSON array of time values: write its metadata in the migrated format, so that it is sent;
 * - anything else: it cannot be sent, remove it.
 */
async function recoverUnreferencedContent(folder: string, contentFile: string, newContentFiles: Set<string>): Promise<RecoveryOutcome> {
  const contentPath = path.join(folder, CONTENT_FOLDER, contentFile);
  const fileStat = await fs.stat(contentPath);

  if (fileStat.isFile() && fileStat.size === 0) {
    await fs.rm(contentPath);
    return { type: 'empty-removed' };
  }

  const values = fileStat.isFile() && contentFile.endsWith('.json') ? await readTimeValues(contentPath) : null;
  if (!values) {
    await fs.rm(contentPath);
    console.warn(`Content file "${contentFile}" has no metadata and is not recognized: removed`);
    return { type: 'unrecognized-removed' };
  }

  // The queue is ordered by creation date: the latest value timestamp is close to when the content was cached
  let latestTimestamp = Number.NaN;
  for (const value of values) {
    const timestamp = Date.parse(value.timestamp);
    if (!Number.isNaN(timestamp) && (Number.isNaN(latestTimestamp) || timestamp > latestTimestamp)) {
      latestTimestamp = timestamp;
    }
  }
  const metadata: CacheMetadata = {
    contentFile,
    contentSize: fileStat.size,
    numberOfElement: values.length,
    createdAt: new Date(Number.isNaN(latestTimestamp) ? fileStat.mtimeMs : latestTimestamp).toISOString(),
    contentType: 'time-values'
  };

  const filename = await findAvailableFilename(folder, path.parse(contentFile).name);
  // Metadata first: if interrupted, a re-run recovers the content again, and the cache drops the metadata left without content
  await fs.writeFile(path.join(folder, METADATA_FOLDER, filename), JSON.stringify(metadata), { encoding: 'utf8' });
  await fs.rename(contentPath, path.join(folder, CONTENT_FOLDER, filename));
  newContentFiles.add(filename);
  return { type: 'rebuilt', numberOfElement: values.length };
}

async function readTimeValues(filePath: string): Promise<Array<{ timestamp: string }> | null> {
  let content: unknown;
  try {
    content = JSON.parse(await fs.readFile(filePath, { encoding: 'utf8' }));
  } catch {
    return null;
  }
  const isTimeValue = (value: unknown): value is { pointId: string; timestamp: string } =>
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>).pointId === 'string' &&
    typeof (value as Record<string, unknown>).timestamp === 'string';
  return Array.isArray(content) && content.every(isTimeValue) ? content : null;
}

async function findAvailableFilename(folder: string, base: string): Promise<string> {
  let filename = base;
  for (let i = 1; await filesExists(path.join(folder, CONTENT_FOLDER, filename)); i++) {
    filename = `${base}-${i}`;
  }
  return filename;
}

async function removeLegacySouthFolders(
  cacheFolders: Array<string>,
  errorFolders: Array<string>,
  archiveFolders: Array<string>
): Promise<void> {
  // In 3.8 the south no longer keeps its own per-connector cache/error/archive folders.
  // Drop them outright; any data still inside is unreachable from the new runtime.
  const groups: ReadonlyArray<readonly [string, string, ReadonlyArray<string>]> = [
    ['cache', CACHE_FOLDER_PATH, cacheFolders],
    ['error', ERROR_FOLDER_PATH, errorFolders],
    ['archive', ARCHIVE_FOLDER_PATH, archiveFolders]
  ];
  for (const [label, baseFolder, folders] of groups) {
    if (folders.length === 0) continue;
    console.info(`Removing ${folders.length} legacy "south-" folder(s) from ${baseFolder}`);
    for (const folder of folders) {
      try {
        await fs.rm(path.join(baseFolder, folder), { recursive: true, force: true });
      } catch (error: unknown) {
        console.error(`Error while removing ${label} folder ${folder}: ${(error as Error).message}`);
      }
    }
  }
}

async function removeOPCUATestFolders(opcuaFolders: Array<string>): Promise<void> {
  console.info(`Removing "opcua-" folders from  ${DATA_FOLDER_PATH}`);
  for (const folder of opcuaFolders) {
    try {
      await fs.rm(path.join(DATA_FOLDER_PATH, folder), { recursive: true, force: true });
    } catch (error: unknown) {
      console.error(`Error while removing opcua folder ${folder}: ${(error as Error).message}`);
    }
  }
}

export async function down(): Promise<void> {
  return;
}
