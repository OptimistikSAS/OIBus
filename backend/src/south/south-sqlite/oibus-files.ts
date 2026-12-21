import fs from 'node:fs';
import path from 'node:path';

// Relative to the data folder, which is the working directory of OIBus
const REFUSED_DATABASES = ['oibus.db', 'crypto.db', 'cache/cache.db'];
const REFUSED_FOLDERS = ['cache', 'certs'];
const READ_ONLY_DATABASES = ['logs/logs.db', 'logs/metrics.db'];
// SQLite keeps recent changes in these files, next to the database
const SQLITE_FILE_SUFFIXES = ['', '-wal', '-shm', '-journal'];
const MAX_SYMBOLIC_LINKS = 40;

const IS_CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';

interface Entry {
  path: string;
  // Identity of the file or folder on the disk, null when it does not exist or cannot be read
  identity: string | null;
}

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
  const isInRefusedFolder = [...REFUSED_FOLDERS, getUpdateBackupFolder()].some(folder => {
    const refusedFolder = getEntry(toRealPath(path.resolve(folder)));
    return parentFolders.some(parentFolder => isSameEntry(parentFolder, refusedFolder));
  });
  if (isInRefusedFolder || isOneOfDatabases(target, REFUSED_DATABASES)) {
    throw new Error(`"${dbPath}" is used by OIBus itself and cannot be opened by a SQLite connector`);
  }
};

/**
 * The logs and metrics databases can be queried, but only OIBus can change them
 */
export const isReadOnlyOIBusFile = (dbPath: string): boolean => isOneOfDatabases(getEntry(toRealPath(dbPath)), READ_ONLY_DATABASES);

/**
 * The launcher runs <installation folder>/binaries/oibus, and copies the data folder there during an update
 */
const getUpdateBackupFolder = (): string => path.resolve(path.dirname(process.execPath), '..', 'backup', 'data-folder');

const isOneOfDatabases = (target: Entry, databases: Array<string>): boolean =>
  databases.some(database =>
    SQLITE_FILE_SUFFIXES.some(suffix => isSameEntry(target, getEntry(toRealPath(path.resolve(`${database}${suffix}`)))))
  );

/**
 * Windows ignores the dots and spaces at the end of a name, and what follows a colon designates a stream of the same file
 */
export const removeIgnoredWindowsCharacters = (entryPath: string): string => {
  const { root } = path.win32.parse(entryPath);
  const names = entryPath.slice(root.length).split(path.win32.sep);
  return path.win32.join(root, ...names.map(name => name.split(':')[0].replace(/[. ]+$/, '')));
};

const toRealPath = (entryPath: string): string =>
  resolveLinks(process.platform === 'win32' ? removeIgnoredWindowsCharacters(entryPath) : entryPath, MAX_SYMBOLIC_LINKS);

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
    const { dev, ino } = fs.statSync(entryPath, { bigint: true });
    // Some Windows file systems have no file identifier and return 0
    return { path: entryPath, identity: ino === 0n ? null : `${dev}:${ino}` };
  } catch {
    return { path: entryPath, identity: null };
  }
};

/**
 * Compare the paths, then the identity on the disk, which also covers the hard links
 */
const isSameEntry = (first: Entry, second: Entry): boolean => {
  const isSamePath = IS_CASE_INSENSITIVE ? first.path.toLowerCase() === second.path.toLowerCase() : first.path === second.path;
  return isSamePath || (first.identity !== null && first.identity === second.identity);
};
