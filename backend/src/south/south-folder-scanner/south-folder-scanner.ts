import { execFile as execFileCb } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { encryptionService } from '../../service/encryption.service';
import SouthConnector from '../south-connector';

const execFile = promisify(execFileCb);
import type { Stats } from 'node:fs';

import { DateTime } from 'luxon';

import type { OIBusContent, OIBusPointRecord } from '../../../shared/model/common/content.model';
import type {
  SouthFolderScannerItemSettings,
  SouthFolderScannerSettings,
  SouthItemSettings
} from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type {
  SouthConnectorExploreEntry,
  SouthConnectorExploreFieldKind,
  SouthConnectorItemQueryResult,
  SouthConnectorItemTestingSettings
} from '../../../shared/model/domain/south-connector.model';

import FileNotKeptError from '../../engine/file-not-kept-error';
import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type { Instant } from '../../model/types';
import { OIBusTestingError } from '../../model/types';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import { OIBusFiles } from '../../service/oibus-files';
import { PreservedFiles } from '../../service/preserved-files';
import { checkAge, getErrorMessage, readDisplayedFile, sanitizeCommandError, workUnitLogCtx } from '../../service/utils';
import type { SouthDirectQuery, SouthExplore } from '../south-interface';

/**
 * Class SouthFolderScanner - Retrieve files from a local or remote folder
 */
export default class SouthFolderScanner
  extends SouthConnector<SouthFolderScannerSettings, SouthFolderScannerItemSettings>
  implements SouthDirectQuery, SouthExplore
{
  constructor(
    connector: SouthConnectorEntity<SouthFolderScannerSettings, SouthFolderScannerItemSettings>,
    engineAddContentCallback: (
      southId: string,
      data: OIBusContent,
      queryTime: Instant,
      items: Array<SouthConnectorItemEntity<SouthItemSettings>>
    ) => Promise<void>,
    southCacheRepository: SouthCacheRepository,
    cacheFolderPath: string
  ) {
    super(connector, engineAddContentCallback, southCacheRepository, cacheFolderPath);
  }

  override async connect(): Promise<void> {
    await this.mountNetworkShare(this.connector.settings.inputFolder);
    return super.connect();
  }

  override async disconnect(): Promise<void> {
    await this.unmountNetworkShare(this.connector.settings.inputFolder);
    return super.disconnect();
  }

  private async mountNetworkShare(folderPath: string): Promise<void> {
    if (process.platform !== 'win32') {
      if (this.connector.settings.username) this.logger.trace('Skipping SMB session authentication: not running on Windows');
      return;
    }
    if (!this.connector.settings.username) return;
    const shareRoot = folderPath.match(/^(\\\\[^\\]+\\[^\\]+)/)?.[1];
    if (!shareRoot) return;
    const user = this.connector.settings.domain
      ? `${this.connector.settings.domain}\\${this.connector.settings.username}`
      : this.connector.settings.username;
    // Clear any existing session to this share first. Windows refuses to add a new one when a
    // connection is already active under a different identity (system error 1219: "Multiple
    // connections to a server or shared resource by the same user, using more than one user
    // name, are not allowed"). This can happen after an unclean shutdown, a previous failed
    // mount attempt, or a prior testConnection()/testItem() call that left its session open —
    // best-effort, there may simply be nothing to remove.
    await this.deleteNetworkSession(shareRoot);
    let password = '';
    try {
      password = this.connector.settings.password ? encryptionService.decryptText(this.connector.settings.password) : '';
      // Authenticate against the actual target share (not just the server's IPC$ pseudo-share)
      // rather than storing credentials via cmdkey: `net use` establishes a live, session-scoped
      // SMB session for the calling process's own logon session, so subsequent UNC access to
      // that same share reuses it automatically. Targeting the exact share being read/written —
      // rather than IPC$ — avoids relying on credentials granted at the IPC$ level actually
      // carrying over to a different tree connect on the same server, which isn't guaranteed on
      // every SMB server implementation. This also avoids Windows Credential Manager/DPAPI
      // entirely, which is unreliable when OIBus runs as a Windows service — cmdkey-stored
      // credentials can silently fail to be usable even under the exact account that works fine
      // when run interactively.
      await execFile('net', ['use', shareRoot, password, `/user:${user}`, '/persistent:no']);
      this.logger.debug(`Authenticated SMB session for ${shareRoot} as ${user}`);
    } catch (error: unknown) {
      // net use is called with the plaintext password as an argument, so the default error message
      // Node builds on failure (and stdout/stderr) can contain it verbatim — sanitize before
      // logging or rethrowing so it never ends up in logs or bubbles up to the UI.
      const sanitizedError = sanitizeCommandError(error, password);
      this.logger.error(`Failed to authenticate SMB session for ${shareRoot}: ${sanitizedError.message}`);
      throw sanitizedError;
    }
  }

  private async unmountNetworkShare(folderPath: string): Promise<void> {
    if (process.platform !== 'win32') {
      if (this.connector.settings.username) this.logger.trace('Skipping SMB session removal: not running on Windows');
      return;
    }
    if (!this.connector.settings.username) return;
    const shareRoot = folderPath.match(/^(\\\\[^\\]+\\[^\\]+)/)?.[1];
    if (!shareRoot) return;
    await this.deleteNetworkSession(shareRoot);
  }

  private async deleteNetworkSession(shareRoot: string): Promise<void> {
    try {
      await execFile('net', ['use', shareRoot, '/delete', '/yes']);
    } catch {
      // Ignore — session may not exist
    }
  }

  override async testConnection(): Promise<OIBusConnectionTestResult> {
    // Deliberately does NOT unmount afterwards: the SMB session is a single shared OS-level
    // resource per share, not something owned exclusively by this call. If the connector is
    // already connected and actively running, tearing the session down here would rip it out
    // from under it, breaking every read until the next connect/reconnect — mountNetworkShare()'s
    // own delete-then-add already keeps things self-healing on the next mount, so there is
    // nothing to clean up here.
    await this.mountNetworkShare(this.connector.settings.inputFolder);
    const inputFolder = path.resolve(this.connector.settings.inputFolder);
    await this.checkInputFolder(inputFolder, new OIBusFiles());

    try {
      await fs.access(inputFolder, fs.constants.F_OK);
    } catch (error: unknown) {
      throw new OIBusTestingError(`Folder "${inputFolder}" does not exist: ${getErrorMessage(error)}`);
    }

    try {
      await fs.access(inputFolder, fs.constants.R_OK);
    } catch (error: unknown) {
      throw new OIBusTestingError(`Read access error on "${inputFolder}": ${getErrorMessage(error)}`);
    }

    const stat = await fs.stat(inputFolder);
    if (!stat.isDirectory()) {
      throw new OIBusTestingError(`${inputFolder} is not a directory`);
    }

    const items: Array<{ key: string; value: string }> = [{ key: 'Folder', value: inputFolder }];

    try {
      const files = await fs.readdir(inputFolder);
      items.push({ key: 'Files', value: String(files.length) });
    } catch {
      // File count not critical
    }

    return { items };
  }

  /**
   * Refuse the folders where OIBus keeps its encryption and cache files
   */
  private async checkInputFolder(inputFolder: string, oibusFiles: OIBusFiles): Promise<void> {
    if (await oibusFiles.isPrivateFolder(inputFolder)) {
      throw new OIBusTestingError(`Folder "${inputFolder}" is used by OIBus itself and cannot be scanned`);
    }
  }

  /**
   * The files OIBus uses must not be sent or deleted. Its log files can be sent, but only OIBus can delete them.
   */
  private async isRefusedFile(
    filePath: string,
    item: SouthConnectorItemEntity<SouthFolderScannerItemSettings>,
    oibusFiles: OIBusFiles
  ): Promise<boolean> {
    const usage = await oibusFiles.getUsage(filePath);
    return usage === 'private' || (usage === 'log' && !item.settings.preserveFiles);
  }

  override async testItem(
    item: SouthConnectorItemEntity<SouthFolderScannerItemSettings>,
    testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    const connectStart = DateTime.now().toMillis();
    await this.testConnection();
    const connectionDuration = DateTime.now().toMillis() - connectStart;
    const queryStart = DateTime.now().toMillis();
    const inputFolder = path.resolve(this.connector.settings.inputFolder);
    const filesInFolder = await fs.readdir(inputFolder);
    const filteredFiles = filesInFolder.filter(file => file.match(item.settings.regex));
    const matchedFiles: Array<{ name: string; modifyTime: number; size: number }> = [];
    const oibusFiles = new OIBusFiles();
    for (const file of filteredFiles) {
      const filePath = path.join(inputFolder, file);
      const stats = await fs.stat(filePath);
      if (
        checkAge(item, file, stats.mtimeMs, new PreservedFiles(), this.logger) &&
        !(await this.isRefusedFile(filePath, item, oibusFiles))
      ) {
        matchedFiles.push({ name: file, modifyTime: stats.mtimeMs, size: stats.size });
      }
    }

    // A transformer runs on the files the connector sends: give it the most recent matching file
    if (testingSettings.transformer) {
      const lastFile = matchedFiles.reduce<(typeof matchedFiles)[number] | null>(
        (last, file) => (!last || file.modifyTime > last.modifyTime ? file : last),
        null
      );
      if (!lastFile) {
        throw new OIBusTestingError(`No file matching "${item.settings.regex}" in "${inputFolder}" to transform`);
      }
      // Only the start of a large file is read (the stream closes the file)
      const file = await fs.open(path.join(inputFolder, lastFile.name));
      const { content, truncated } = await readDisplayedFile(file.createReadStream(), lastFile.size);
      return {
        result: { type: 'file', filePath: lastFile.name, filename: lastFile.name, content },
        connectionDuration,
        queryDuration: DateTime.now().toMillis() - queryStart,
        ...(truncated && { truncated })
      };
    }

    const queryDuration = DateTime.now().toMillis() - queryStart;
    const values: Array<OIBusPointRecord> = matchedFiles.map(file => ({
      pointId: item.name,
      timestamp: DateTime.fromMillis(file.modifyTime).toUTC().toISO()!,
      value: file.name
    }));
    return {
      result: { type: 'record-list', content: values },
      connectionDuration,
      queryDuration
    };
  }

  /**
   * Browse the input folder one level at a time for the interactive explore feature. For every entry,
   * also fetches `ctime` (last inode/metadata change — not creation time, despite the name: that's
   * `birthtime`, which some filesystems don't track at all, unlike `ctime`). Files additionally get
   * their `size` and `mtime` (last content change); folders instead get `files`, a count of the files
   * directly inside them (one extra `readdir`, not recursive) — `size`/`mtime` are deliberately left off
   * folders: a directory's own size is its inode size on disk, not the size of its contents, and its
   * mtime only reflects an entry being added/removed inside it, not a change to any file's content.
   * @param parentId - a folder path relative to the input folder, or null to browse the input folder root
   */
  async explore(parentId: string | null): Promise<Array<SouthConnectorExploreEntry>> {
    const root = path.resolve(this.connector.settings.inputFolder);
    const target = path.resolve(root, parentId ?? '');
    // Prevent path traversal outside the configured input folder
    const relative = path.relative(root, target);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(`Cannot explore "${parentId}": path is outside of the input folder`);
    }

    await this.checkInputFolder(target, new OIBusFiles());

    const entries = await fs.readdir(target, { withFileTypes: true });
    return Promise.all(
      entries
        .filter(entry => entry.isDirectory() || entry.isFile())
        .map(async entry => {
          const isDirectory = entry.isDirectory();
          const entryPath = path.join(target, entry.name);
          const metadata: Record<string, string | number> = { type: isDirectory ? 'folder' : 'file' };
          // Tells the UI to render ctime/mtime as a localized date/time and size as a human-readable
          // byte count, instead of showing the raw ISO string / byte number as plain text.
          const metadataKinds: Partial<Record<string, SouthConnectorExploreFieldKind>> = {};

          // Best-effort: a stat/readdir failure on one entry (permission denied, a broken symlink, ...)
          // shouldn't stop the rest of the level from being explorable.
          try {
            const stats = await fs.stat(entryPath);
            metadata.ctime = DateTime.fromMillis(stats.ctimeMs).toUTC().toISO()!;
            metadataKinds.ctime = 'instant';
            if (!isDirectory) {
              metadata.size = stats.size;
              metadataKinds.size = 'size';
              metadata.mtime = DateTime.fromMillis(stats.mtimeMs).toUTC().toISO()!;
              metadataKinds.mtime = 'instant';
            }
          } catch {
            // leave ctime/size/mtime out for this entry
          }

          if (isDirectory) {
            try {
              const children = await fs.readdir(entryPath, { withFileTypes: true });
              metadata.files = children.filter(child => child.isFile()).length;
            } catch {
              // leave files count out — e.g. readable enough to stat but not to list
            }
          }

          return {
            id: path.join(relative, entry.name),
            name: entry.name,
            metadata,
            metadataKinds,
            hasChildren: isDirectory
          };
        })
    );
  }

  /**
   * List files under {@link dirPath}, walking into subdirectories when `item.settings.recursive`
   * is enabled. Returns paths **relative to the original input folder** — i.e. a bare basename
   * for files at the top level, `subdir/name` for files nested one level down, and so on.
   *
   * The input folder itself is never included in the returned strings: top-level files keep the
   * exact basename that `fs.readdir` would have produced (matching the pre-recursive behaviour),
   * and nested files just get their relative subdir path prepended.
   *
   * The private folders of OIBus are not walked into.
   */
  private async listFilesRecursively(
    dirPath: string,
    relativePrefix: string,
    item: SouthConnectorItemEntity<SouthFolderScannerItemSettings>,
    oibusFiles: OIBusFiles
  ): Promise<Array<string>> {
    const files: Array<string> = [];
    const entries = await fs.readdir(dirPath, { withFileTypes: true });

    for (const entry of entries) {
      const entryRelative = relativePrefix ? path.join(relativePrefix, entry.name) : entry.name;
      if (entry.isDirectory() && item.settings.recursive) {
        const subFolder = path.join(dirPath, entry.name);
        if (await oibusFiles.isPrivateFolder(subFolder)) {
          this.logger.debug(`Ignoring folder "${subFolder}", used by OIBus itself`);
          continue;
        }
        const subFiles = await this.listFilesRecursively(subFolder, entryRelative, item, oibusFiles);
        files.push(...subFiles);
      } else if (entry.isFile()) {
        files.push(entryRelative);
      }
    }
    return files;
  }

  /**
   * Read the raw file and rewrite it to another file in the folder archive
   */
  async directQuery(
    items: Array<SouthConnectorItemEntity<SouthFolderScannerItemSettings>>
  ): Promise<Array<{ filename: string; modifiedTime: number }>> {
    // Re-authenticate before every scan rather than relying solely on the mount from connect():
    // this is a no-op most of the time (mountNetworkShare()'s delete-then-add is idempotent), but
    // self-heals a session that dropped or was replaced since connect() ran, instead of failing
    // every scan until the connector fully reconnects.
    await this.mountNetworkShare(this.connector.settings.inputFolder);
    const item = items[0];
    const logCtx = workUnitLogCtx(items);
    const itemValue = this.southCacheRepository.getItemLastValue(this.connector.id, item.id);
    const filesPreserved = new PreservedFiles(itemValue?.value);

    const inputFolder = path.resolve(this.connector.settings.inputFolder);
    const oibusFiles = new OIBusFiles();
    await this.checkInputFolder(inputFolder, oibusFiles);
    this.logger.debug(logCtx, `Reading "${inputFolder}" directory with regex "${item.settings.regex}" and minAge ${item.settings.minAge}`);

    let fileCount = 0;
    let sizeRetrieved = 0;
    const maxFiles = Number(item.settings.maxFiles) || 0;
    const maxSize = (Number(item.settings.maxSize) || 0) * 1024 * 1024; // Convert MB to bytes

    // List files in the inputFolder
    const startRequest = DateTime.now();
    const files = await this.listFilesRecursively(inputFolder, '', item, oibusFiles);
    const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();
    this.logger.debug(logCtx, `Found ${files.length} files in ${inputFolder} read in ${requestDuration} ms`);
    files.forEach(file => filesPreserved.markAsListed(file));
    const forgottenFiles = filesPreserved.forgetMissingFiles(item.settings.recursive);
    if (forgottenFiles > 0) {
      this.logger.debug(logCtx, `Forgot ${forgottenFiles} handled files which are no longer in the folder`);
    }

    const filteredFiles = files.filter(file => file.match(item.settings.regex));
    // Filters file that may still currently being written (based on minimum age)
    const matchedFiles: Array<{ filename: string; stats: Stats }> = [];
    for (const file of filteredFiles) {
      const stats = await fs.stat(path.join(inputFolder, file));
      if (checkAge(item, file, stats.mtimeMs, filesPreserved, this.logger)) {
        matchedFiles.push({ filename: file, stats });
      }
    }

    // Already sent by a previous scan, which could not remove them. This is done before any file is sent, which can take long:
    // a file could change in the meantime, and would be removed without being sent.
    const filesToRemove = new Set(
      item.settings.preserveFiles
        ? []
        : matchedFiles.filter(({ filename, stats }) => filesPreserved.isUnremoved(filename, stats.mtimeMs, stats.size))
    );
    for (const file of filesToRemove) {
      if (this.isRunCancelled()) break;
      await this.removeFile(item, file, filesPreserved);
    }

    const refusedFiles: Array<string> = [];
    for (const file of matchedFiles.filter(file => !filesToRemove.has(file))) {
      // The files already sent are saved, and the others are retrieved at the next start
      if (this.isRunCancelled()) {
        this.logger.debug(logCtx, 'Connector is stopping. Skipping remaining files');
        break;
      }

      // Check the file count limit (applies across all items in this scan)
      if (maxFiles > 0 && fileCount >= maxFiles) {
        this.logger.debug(logCtx, `Max files limit (${maxFiles}) reached for item ${item.name}, skipping remaining files`);
        break;
      }

      const filePath = path.resolve(inputFolder, file.filename);
      if (await this.isRefusedFile(filePath, item, oibusFiles)) {
        refusedFiles.push(file.filename);
        continue;
      }

      // Check size limit (applies across all items in this scan). The first file is always retrieved, even when it
      // exceeds the limit on its own: otherwise it would block the item on every scan
      if (maxSize > 0 && fileCount > 0 && sizeRetrieved + file.stats.size > maxSize) {
        this.logger.debug(logCtx, `Max size limit (${item.settings.maxSize} MB) reached for item ${item.name}, skipping remaining files`);
        break;
      }

      try {
        await this.sendFile(item, file.filename, startRequest.toUTC().toISO());
      } catch (error: unknown) {
        // It stays in the folder: the next scan sends it again
        if (error instanceof FileNotKeptError) {
          this.logger.error(logCtx, error.message);
          continue;
        }
        if (!this.isRunAbandoned()) {
          this.saveSentFiles(item, filesPreserved);
          throw error;
        }
        this.logger.debug(logCtx, `Connector stopped while sending "${file.filename}": ${getErrorMessage(error)}`);
        break;
      }
      sizeRetrieved += file.stats.size;
      fileCount++;

      // Delete the original file if preserveFile is not set
      if (!item.settings.preserveFiles) {
        await this.removeFile(item, file, filesPreserved);
      } else {
        this.logger.debug(logCtx, `Upsert handled file "${file.filename}" with modify time ${file.stats.mtimeMs}`);
        filesPreserved.setModifiedTime(file.filename, file.stats.mtimeMs);
      }
    }
    if (refusedFiles.length > 0) {
      this.logger.warn(logCtx, `Files used by OIBus itself are neither sent nor deleted: ${refusedFiles.join(', ')}`);
    }
    return filesPreserved.toStoredValue();
  }

  /**
   * Remove a file which has been sent, unless it has changed since the folder was listed: the next scan sends it again. When the
   * removal fails, the file is remembered: the next scans only try again to remove it, unless it has changed.
   */
  private async removeFile(
    item: SouthConnectorItemEntity<SouthFolderScannerItemSettings>,
    { filename, stats }: { filename: string; stats: Stats },
    filesPreserved: PreservedFiles
  ): Promise<void> {
    const filePath = path.resolve(this.connector.settings.inputFolder, filename);
    try {
      const { mtimeMs, size } = await fs.stat(filePath);
      if (mtimeMs !== stats.mtimeMs || size !== stats.size) {
        this.logger.debug(workUnitLogCtx([item]), `File "${filePath}" has changed since it was listed. It is not removed`);
        return;
      }
      await fs.unlink(filePath);
      filesPreserved.forget(filename);
    } catch (unlinkError: unknown) {
      this.logger.error(workUnitLogCtx([item]), `Error while removing "${filePath}": ${getErrorMessage(unlinkError)}`);
      filesPreserved.setUnremoved(filename, stats.mtimeMs, stats.size);
    }
  }

  /** Save the files already sent by a scan which fails, otherwise the next one would send them again */
  private saveSentFiles(item: SouthConnectorItemEntity<SouthFolderScannerItemSettings>, filesPreserved: PreservedFiles): void {
    this.southCacheRepository.saveItemLastValue(this.connector.id, {
      groupId: null,
      itemId: item.id,
      queryTime: DateTime.now().toUTC().toISO()!,
      value: filesPreserved.toStoredValue(),
      trackedInstant: null
    });
  }

  /**
   * Send the file to the Engine.
   */
  async sendFile(item: SouthConnectorItemEntity<SouthFolderScannerItemSettings>, filename: string, queryTime: Instant): Promise<void> {
    const logCtx = workUnitLogCtx([item]);
    const filePath = path.resolve(this.connector.settings.inputFolder, filename);
    this.logger.info(logCtx, `Sending file "${filePath}" to the engine`);

    await this.addContent({ type: 'file', filePath, filename }, queryTime, [item]);
  }
}
