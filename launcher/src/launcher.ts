import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { ChildProcessWithoutNullStreams } from 'child_process';

import { version } from '../package.json';
import { createFolder, filesExists, replaceConfigArgumentWithAbsolutePath } from './utils';

const STARTED_DELAY = 30000;
const UPDATE_SETTINGS_FILE = 'update.json';
// The databases migrated by a new version when it starts, with their journals. The previous version refuses to start on a
// database with a migration it does not know: they are always backed up. The logs database is left out, as it can be very
// large and OIBus replaces it by an empty one when it can not use it.
const MIGRATED_DATABASES = ['oibus.db', 'crypto.db', path.join('cache', 'cache.db'), path.join('logs', 'metrics.db')];
// The database of the cache of each north, and of the north of each history query, also migrated by a new version
const NORTH_CACHE_DATABASE = 'metadata.db';
const DATABASE_SUFFIXES = ['', '-wal', '-journal', '-shm'];

export default class Launcher {
  private updated = false;
  private startedTimeout: NodeJS.Timeout | null = null;
  private child: ChildProcessWithoutNullStreams | null = null;
  private stopping = false;
  private readonly args: Array<string>;

  private workDir: string;
  private updateDir: string;
  private backupDir: string;
  private config: string;
  private version: boolean;

  constructor(workDir: string, updateDir: string, backupDir: string, config: string, version: boolean, processArgs: Array<string>) {
    this.workDir = workDir;
    this.updateDir = updateDir;
    this.backupDir = backupDir;
    this.config = config;
    this.version = version;
    // The first argument is the binary being used. We must remove it since it's not used by the OIBus binary
    this.args = replaceConfigArgumentWithAbsolutePath(processArgs, this.config);
  }

  async start(): Promise<void> {
    const oibusPath = this.getOibusPath();

    if ((await this.checkForUpdate()) && !this.version) {
      await this.update();
    }

    console.info(`Starting OIBus launcher: ${oibusPath} ${this.args}`);
    try {
      this.child = spawn(oibusPath, this.args, { cwd: this.workDir });

      this.child.stdout.on('data', data => {
        console.info(`OIBus stdout: ${data.toString()}`);
      });

      this.child.stderr.on('data', data => {
        console.error(`OIBus stderr: ${data.toString()}`);
      });

      this.child.on('close', async code => {
        console.info(`OIBus closed with code: ${code}`);
        // This version has not run long enough to remove the backup, which is about to be restored or replaced by a new update
        this.clearStartedTimeout();

        if (this.updated) {
          this.updated = false;
          this.stop();
          await this.rollback();
          this.stopping = false;
          await this.start();
          return;
        }

        if (this.version) {
          // If OIBus exited with an error, display launcher version as fallback
          // Otherwise, OIBus already displayed both versions, so just exit
          if (code !== 0) {
            console.info(`Launcher version: ${version}`);
          }
          process.exit(code);
        }
        if (!this.stopping) {
          await this.start();
        }
      });

      this.child.on('error', error => {
        console.error(`Failed to start OIBus: "${error.message}"`);
        if (this.version) {
          console.info(`Launcher version: ${version}`);
          process.exit(1);
        }
      });
    } catch (err) {
      console.error(err);
      if (this.version) {
        console.info(`Launcher version: ${version}`);
        process.exit(1);
        return;
      }
      this.updated = false;
      this.stop();
      await this.rollback();
      this.stopping = false;
      await this.start();
      return;
    }

    // A restart within the delay of the previous start would otherwise leave its timer running, out of reach of stop()
    this.clearStartedTimeout();
    this.startedTimeout = setTimeout(this.handleOibusStarted.bind(this), STARTED_DELAY);
  }

  stop(): void {
    console.info('Stopping OIBus');
    this.stopping = true;
    // A pending timer would keep the launcher running up to its delay once OIBus has stopped (past the stop timeout
    // of Docker or of a service manager, which then kill it). The backups it removes are removed on the next start.
    this.clearStartedTimeout();
    if (this.child) {
      this.child.kill('SIGINT');
      this.child = null;
    }
  }

  private clearStartedTimeout(): void {
    if (this.startedTimeout) {
      clearTimeout(this.startedTimeout);
      this.startedTimeout = null;
    }
  }

  getOibusExecutable(): string {
    return os.type() === 'Windows_NT' ? 'oibus.exe' : 'oibus';
  }

  getOibusLauncherExecutable(): string {
    return os.type() === 'Windows_NT' ? 'oibus-launcher_backup.exe' : 'oibus-launcher_backup';
  }

  getOibusPath(): string {
    return path.resolve(this.workDir, this.getOibusExecutable());
  }

  getOibusUpdatePath(): string {
    return path.resolve(this.updateDir, 'binaries', this.getOibusExecutable());
  }

  getOibusBackupPath(): string {
    return path.resolve(this.backupDir, this.getOibusExecutable());
  }

  getOibusLauncherBackupPath(): string {
    return path.resolve(process.cwd(), this.getOibusLauncherExecutable());
  }

  async checkForUpdate(): Promise<boolean> {
    const oibusUpdatePath = this.getOibusUpdatePath();
    console.info(`Checking for OIBus update: ${oibusUpdatePath}`);
    return await filesExists(oibusUpdatePath);
  }

  async update(): Promise<void> {
    let backupFolders = RegExp('cache/*');
    try {
      const settings = JSON.parse(await fs.readFile(path.resolve('./', UPDATE_SETTINGS_FILE), 'utf8'));
      backupFolders = RegExp(settings?.backupFolders || 'cache/*');
    } catch (error: unknown) {
      console.error((error as Error).message);
    }
    const oibusUpdatePath = this.getOibusUpdatePath();
    const oibusBinaryPath = this.getOibusPath();
    const oibusBinaryBackupPath = this.getOibusBackupPath();

    await fs.rm(path.resolve(this.backupDir, 'data-folder'), { recursive: true, force: true });

    await createFolder(this.backupDir);
    console.info(`Backup OIBus: ${oibusBinaryPath} -> ${oibusBinaryBackupPath}`);
    await fs.rename(oibusBinaryPath, oibusBinaryBackupPath);

    await this.backupDataFolder(backupFolders);

    console.info(`Updating OIBus: ${oibusUpdatePath} -> ${oibusBinaryPath}`);
    await fs.rename(oibusUpdatePath, oibusBinaryPath);
    // The extraction of the update may not have kept the permissions of the binary (OIBus up to 3.9 did not restore them):
    // without them, it could not be started
    if (os.type() !== 'Windows_NT') {
      await fs.chmod(oibusBinaryPath, 0o755);
    }

    for (const file of await fs.readdir(this.updateDir)) {
      try {
        await fs.rm(path.join(this.updateDir, file), { recursive: true, force: true });
      } catch (e) {
        console.error(e);
      }
    }
    this.updated = true;
  }

  async rollback(): Promise<void> {
    const oibusPath = this.getOibusPath();
    const oibusBackupPath = this.getOibusBackupPath();

    console.info(`Rollback OIBus: ${oibusBackupPath} -> ${oibusPath}`);
    await fs.rename(oibusBackupPath, oibusPath);

    const dataFolderBackup = path.resolve(this.backupDir, 'data-folder');
    console.info(`Rollback OIBus data folder: ${dataFolderBackup} -> ${this.config}`);
    const filesNotRestored = await this.removeDatabaseJournals(dataFolderBackup);
    await fs.cp(dataFolderBackup, this.config, { force: true, recursive: true, filter: source => !filesNotRestored.has(source) });

    await fs.rm(dataFolderBackup, { recursive: true, force: true });
  }

  /**
   * Remove from the data folder the journals of the databases about to be restored. A version which crashed leaves them
   * behind, and SQLite would apply them to the restored database, which brings back its changes or corrupts the database.
   * The journals which are in the backup are restored with their database.
   *
   * Returns the files of the backup which must not be restored, because a journal could not be removed.
   */
  private async removeDatabaseJournals(dataFolderBackup: string): Promise<Set<string>> {
    const filesNotRestored = new Set<string>();
    for (const entry of await fs.readdir(dataFolderBackup, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.db')) {
        continue;
      }
      const backupPath = path.join(entry.parentPath, entry.name);
      const databasePath = path.join(this.config, path.relative(dataFolderBackup, backupPath));
      try {
        await this.removeFileWithRetries(`${databasePath}-wal`);
        await this.removeFileWithRetries(`${databasePath}-journal`);
      } catch (error: unknown) {
        // Restored next to this journal, the database could be corrupted: leave it as the new version left it
        console.error(`Database ${databasePath} not restored: ${(error as Error).message}`);
        DATABASE_SUFFIXES.forEach(suffix => filesNotRestored.add(`${backupPath}${suffix}`));
        continue;
      }
      try {
        await this.removeFileWithRetries(`${databasePath}-shm`);
      } catch (error: unknown) {
        // Only an index of the -wal file, which SQLite rebuilds at the next opening: the database can be restored
        console.error((error as Error).message);
        filesNotRestored.add(`${backupPath}-shm`);
      }
    }
    return filesNotRestored;
  }

  /**
   * On Windows, a file can stay locked for a short time by another program (antivirus, backup tool): try several times.
   * Node.js ignores maxRetries without the recursive option.
   */
  private async removeFileWithRetries(filePath: string): Promise<void> {
    await fs.rm(filePath, { force: true, recursive: true, maxRetries: 5, retryDelay: 200 });
  }

  async handleOibusStarted(): Promise<void> {
    this.clearStartedTimeout();

    this.updated = false;
    await fs.rm(path.resolve(this.backupDir, 'data-folder'), { recursive: true, force: true });
    await fs.rm(this.getOibusBackupPath(), { force: true });
    await fs.rm(this.getOibusLauncherBackupPath(), { force: true });
    await fs.rm(path.resolve(process.cwd(), UPDATE_SETTINGS_FILE), { force: true });
  }

  async backupDataFolder(backupsFolders: RegExp): Promise<void> {
    await fs.rm(path.resolve(this.backupDir, 'data-folder'), { recursive: true, force: true });
    await createFolder(path.resolve(this.backupDir, 'data-folder'));
    console.info(`Back up data folder with regex ${backupsFolders}`);
    await this.copyFilesAndDirectoriesRecursively(this.config, path.resolve(this.backupDir, 'data-folder'), backupsFolders);
    await this.backupMigratedDatabases(path.resolve(this.backupDir, 'data-folder'));
  }

  private async backupMigratedDatabases(dataFolderBackup: string): Promise<void> {
    const databases = [...MIGRATED_DATABASES, ...(await this.listNorthCacheDatabases())];
    for (const file of databases.flatMap(database => DATABASE_SUFFIXES.map(suffix => `${database}${suffix}`))) {
      const sourcePath = path.resolve(this.config, file);
      const backupPath = path.resolve(dataFolderBackup, file);
      // Already there when it matches the pattern of the folders to back up
      if ((await filesExists(sourcePath)) && !(await filesExists(backupPath))) {
        await fs.mkdir(path.dirname(backupPath), { recursive: true });
        await fs.copyFile(sourcePath, backupPath);
      }
    }
  }

  private async listNorthCacheDatabases(): Promise<Array<string>> {
    const cacheFolder = path.resolve(this.config, 'cache');
    if (!(await filesExists(cacheFolder))) {
      return [];
    }
    const folders = await fs.readdir(cacheFolder);
    return [
      ...folders.filter(folder => folder.startsWith('north-')).map(folder => path.join('cache', folder, NORTH_CACHE_DATABASE)),
      ...folders.filter(folder => folder.startsWith('history-')).map(folder => path.join('cache', folder, 'north', NORTH_CACHE_DATABASE))
    ];
  }

  async copyFilesAndDirectoriesRecursively(srcDir: string, destDir: string, pattern: RegExp): Promise<void> {
    const entries = await fs.readdir(srcDir, { withFileTypes: true });

    for (const entry of entries) {
      const srcPath = path.join(srcDir, entry.name);
      const destPath = path.join(destDir, entry.name);

      // Test the full path from the based directory. For example, cache/* back up recursively all files and directory under
      // the cache folder
      if (entry.isDirectory() && pattern.test(path.resolve(entry.parentPath, entry.name).split(this.config)[1])) {
        // Only create and recurse if the directory name matches the pattern
        await fs.mkdir(destPath, { recursive: true });
        await this.copyFilesAndDirectoriesRecursively(srcPath, destPath, pattern);
      } else if (entry.isFile() && pattern.test(path.resolve(entry.parentPath, entry.name).split(this.config)[1])) {
        // Copy the file if it matches the pattern
        await fs.copyFile(srcPath, destPath);
      }
    }
  }
}
