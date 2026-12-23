import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';

// Relative to the data folder, which is the working directory of OIBus
const REFUSED_DATABASES = ['oibus.db', 'crypto.db', 'cache/cache.db'];
// certs is only left by OIBus 3, when its certificate could not be imported. The drivers run their executables from helpers,
// here or next to the OIBus binary (see driver-helpers.ts)
const REFUSED_FOLDERS = ['cache', 'certs', 'helpers'];
const READ_ONLY_DATABASES = ['logs/logs.db', 'logs/metrics.db'];
// See init-file.ts
const INIT_FILES = ['oibus.init.json', 'oibus.init.failed.json'];
const LOG_FOLDER = 'logs';
const LOG_FILE_REGEX = /^journal(\.\d+)?\.log$/i;
// Written in the data folder, see OIBusService.dumpMemory
const MEMORY_DUMP_REGEX = /^oibus-memory-dump-.*\.heapsnapshot$/i;
// SQLite keeps recent changes in these files, next to the database
const SQLITE_FILE_SUFFIXES = ['', '-wal', '-shm', '-journal'];
const MAX_SYMBOLIC_LINKS = 40;
// Layout of the installation folder, see launcher/src/index.ts
const LAUNCHER_BINARIES_FOLDER = 'binaries';
const LAUNCHER_UPDATE_FOLDER = 'update';
const LAUNCHER_FILES = ['oibus-launcher', 'oibus-launcher_backup', 'backup/oibus'];
const LAUNCHER_UPDATE_SETTINGS_FILE = 'update.json';

const IS_CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';

interface Entry {
  path: string;
  // Identity of the file or folder on the disk, null when it does not exist or cannot be read
  identity: string | null;
}

/**
 * How OIBus uses one of its own files:
 *  - private: configuration, encryption, cache, databases of the logs and metrics, memory dumps, and binaries
 *  - log: text file where OIBus writes its logs
 */
export type OIBusFileUsage = 'private' | 'log';

/**
 * Throw an error if the database is one of the OIBus files refused above, or is in one of the folders. The other files of
 * the data folder are allowed: relative paths are resolved from there, so users may keep their own databases in it.
 * dbPath must be the exact absolute path given to better-sqlite3.
 */
export const assertNotOIBusFile = (dbPath: string): void => {
  if (dbPath.includes('\0')) {
    // SQLite would open the path cut at this character, which is not the path checked here
    throw new Error('The path of the database contains a null character');
  }

  const target = getEntry(toRealPath(dbPath));
  const parentFolders = getParentFolders(target.path).map(getEntry);
  const isInRefusedFolder = getRefusedFolders().some(refusedFolder =>
    parentFolders.some(parentFolder => isSameEntry(parentFolder, refusedFolder))
  );
  if (isInRefusedFolder || isOneOfDatabases(target, REFUSED_DATABASES)) {
    throw new Error(`"${dbPath}" is used by OIBus itself and cannot be opened by a SQLite connector`);
  }
};

/**
 * The logs and metrics databases can be queried, but only OIBus can change them
 */
export const isReadOnlyOIBusFile = (dbPath: string): boolean => isOneOfDatabases(getEntry(toRealPath(dbPath)), READ_ONLY_DATABASES);

/**
 * Recognize the files and folders of OIBus among the ones a connector reads or writes. The other files of the data folder
 * are not concerned: relative paths are resolved from there, so users may keep their own folders in it.
 *
 * The files of OIBus are located once, when the object is created: use a new one for each scan or write. The paths to check
 * are read asynchronously, since they may be on a network share that does not answer.
 */
export class OIBusFiles {
  private readonly launcherEntries = getLauncherEntries();
  private readonly privateFolders = [...getRefusedFolders(), ...this.launcherEntries.folders];
  private readonly privateFiles = [
    ...this.launcherEntries.files,
    ...getDatabaseEntries([...REFUSED_DATABASES, ...READ_ONLY_DATABASES]),
    ...INIT_FILES.map(file => getEntry(toRealPath(path.resolve(file))))
  ];
  private readonly dataFolder = getEntry(toRealPath(process.cwd()));
  private readonly logFolder = getEntry(toRealPath(path.resolve(LOG_FOLDER)));
  private readonly checkedFolders = new Map<string, boolean>();

  /**
   * Whether the folder is one of the private folders of OIBus, or is in one of them
   */
  async isPrivateFolder(folderPath: string): Promise<boolean> {
    return this.isInPrivateFolder(await toRealPathAsync(folderPath));
  }

  /**
   * How OIBus uses the file, or null if it is not one of its own files. The file may not exist yet.
   */
  async getUsage(filePath: string): Promise<OIBusFileUsage | null> {
    const file = await getEntryAsync(await toRealPathAsync(filePath));
    if (this.privateFiles.some(privateFile => isSameEntry(file, privateFile))) {
      return 'private';
    }
    const folder = path.dirname(file.path);
    if (await this.isInPrivateFolder(folder)) {
      return 'private';
    }
    if (MEMORY_DUMP_REGEX.test(path.basename(file.path)) && isSameEntry(await getEntryAsync(folder), this.dataFolder)) {
      return 'private';
    }
    if (LOG_FILE_REGEX.test(path.basename(file.path)) && isSameEntry(await getEntryAsync(folder), this.logFolder)) {
      return 'log';
    }
    return null;
  }

  private async isInPrivateFolder(realFolderPath: string): Promise<boolean> {
    const checkedFolder = this.checkedFolders.get(realFolderPath);
    if (checkedFolder !== undefined) {
      return checkedFolder;
    }
    const folder = await getEntryAsync(realFolderPath);
    const parentFolder = path.dirname(realFolderPath);
    const isPrivate =
      this.privateFolders.some(privateFolder => isSameEntry(folder, privateFolder)) ||
      (parentFolder !== realFolderPath && (await this.isInPrivateFolder(parentFolder)));
    this.checkedFolders.set(realFolderPath, isPrivate);
    return isPrivate;
  }
}

const getRefusedFolders = (): Array<Entry> =>
  [...REFUSED_FOLDERS, path.resolve(path.dirname(process.execPath), 'helpers'), getUpdateBackupFolder()].map(folder =>
    getEntry(toRealPath(path.resolve(folder)))
  );

/**
 * The launcher runs <installation folder>/binaries/oibus, and copies the data folder there during an update
 */
const getUpdateBackupFolder = (): string => path.resolve(path.dirname(process.execPath), '..', 'backup', 'data-folder');

/**
 * The launcher runs <installation folder>/binaries/oibus, and installs the updates found in <installation folder>/update. Its own
 * executable, the binary to restore if an update fails and the settings of the update are in the installation folder too.
 * Nothing is private when OIBus is not run from this layout (from its sources, the executable is the one of Node.js).
 */
const getLauncherEntries = (): { folders: Array<Entry>; files: Array<Entry> } => {
  const binariesFolder = path.dirname(process.execPath);
  if (path.basename(binariesFolder).toLowerCase() !== LAUNCHER_BINARIES_FOLDER) {
    return { folders: [], files: [] };
  }
  const extension = process.platform === 'win32' ? '.exe' : '';
  const binaries = getEntry(toRealPath(binariesFolder));
  const update = getEntry(toRealPath(path.resolve(binariesFolder, '..', LAUNCHER_UPDATE_FOLDER)));
  // Without --config argument, the data folder is the folder of the binaries: the users may keep their own folders in it
  const dataFolder = toRealPath(process.cwd());
  const isDataFolderInBinaries = [dataFolder, ...getParentFolders(dataFolder)].some(folder => isSameEntry(getEntry(folder), binaries));
  return {
    folders: isDataFolderInBinaries ? [update] : [binaries, update],
    files: [
      process.execPath,
      ...[...LAUNCHER_FILES.map(file => `${file}${extension}`), LAUNCHER_UPDATE_SETTINGS_FILE].map(file =>
        path.resolve(binariesFolder, '..', file)
      )
    ].map(file => getEntry(toRealPath(file)))
  };
};

const isOneOfDatabases = (target: Entry, databases: Array<string>): boolean =>
  getDatabaseEntries(databases).some(database => isSameEntry(target, database));

const getDatabaseEntries = (databases: Array<string>): Array<Entry> =>
  databases.flatMap(database => SQLITE_FILE_SUFFIXES.map(suffix => getEntry(toRealPath(path.resolve(`${database}${suffix}`)))));

/**
 * Windows ignores the dots and spaces at the end of a name, and what follows a colon designates a stream of the same file
 */
export const removeIgnoredWindowsCharacters = (entryPath: string): string => {
  const { root } = path.win32.parse(entryPath);
  const names = entryPath.slice(root.length).split(path.win32.sep);
  return path.win32.join(root, ...names.map(name => name.split(':')[0].replace(/[. ]+$/, '')));
};

const cleanPath = (entryPath: string): string => (process.platform === 'win32' ? removeIgnoredWindowsCharacters(entryPath) : entryPath);

const toRealPath = (entryPath: string): string => resolveLinks(cleanPath(entryPath), MAX_SYMBOLIC_LINKS);

const toRealPathAsync = (entryPath: string): Promise<string> => resolveLinksAsync(cleanPath(entryPath), MAX_SYMBOLIC_LINKS);

/**
 * Resolve the symbolic links of a path. The file itself may not exist, since SQLite creates it when it opens it: the path
 * is then resolved from its closest existing parent, following the links to missing files as SQLite does.
 */
const resolveLinks = (entryPath: string, remainingLinks: number): string => {
  try {
    return fs.realpathSync.native(entryPath);
  } catch {
    const parentFolder = path.dirname(entryPath);
    if (parentFolder === entryPath) {
      return entryPath;
    }
    const resolvedPath = path.join(resolveLinks(parentFolder, remainingLinks), path.basename(entryPath));
    const linkTarget = readLink(resolvedPath);
    return linkTarget === null || remainingLinks === 0
      ? resolvedPath
      : resolveLinks(path.resolve(path.dirname(resolvedPath), linkTarget), remainingLinks - 1);
  }
};

// Same as resolveLinks, without blocking OIBus
const resolveLinksAsync = async (entryPath: string, remainingLinks: number): Promise<string> => {
  try {
    return await fsPromises.realpath(entryPath);
  } catch {
    const parentFolder = path.dirname(entryPath);
    if (parentFolder === entryPath) {
      return entryPath;
    }
    const resolvedPath = path.join(await resolveLinksAsync(parentFolder, remainingLinks), path.basename(entryPath));
    const linkTarget = await fsPromises.readlink(resolvedPath).catch(() => null);
    return linkTarget === null || remainingLinks === 0
      ? resolvedPath
      : resolveLinksAsync(path.resolve(path.dirname(resolvedPath), linkTarget), remainingLinks - 1);
  }
};

const readLink = (entryPath: string): string | null => {
  try {
    return fs.readlinkSync(entryPath);
  } catch {
    return null; // Not a link, or does not exist
  }
};

const getParentFolders = (entryPath: string): Array<string> => {
  const parentFolder = path.dirname(entryPath);
  return parentFolder === entryPath ? [] : [parentFolder, ...getParentFolders(parentFolder)];
};

const getEntry = (entryPath: string): Entry => {
  try {
    return toEntry(entryPath, fs.statSync(entryPath, { bigint: true }));
  } catch {
    return { path: entryPath, identity: null };
  }
};

const getEntryAsync = async (entryPath: string): Promise<Entry> => {
  try {
    return toEntry(entryPath, await fsPromises.stat(entryPath, { bigint: true }));
  } catch {
    return { path: entryPath, identity: null };
  }
};

// Some Windows file systems have no file identifier and return 0
const toEntry = (entryPath: string, { dev, ino }: fs.BigIntStats): Entry => ({ path: entryPath, identity: ino ? `${dev}:${ino}` : null });

/**
 * Compare the paths, then the identity on the disk, which also covers the hard links
 */
const isSameEntry = (first: Entry, second: Entry): boolean => {
  const isSamePath = IS_CASE_INSENSITIVE ? first.path.toLowerCase() === second.path.toLowerCase() : first.path === second.path;
  return isSamePath || (first.identity !== null && first.identity === second.identity);
};
