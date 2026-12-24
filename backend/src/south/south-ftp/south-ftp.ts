import fs from 'node:fs/promises';
import { PassThrough } from 'node:stream';

import type { Client as FTPClient, FileInfo } from 'basic-ftp';
import { DateTime } from 'luxon';

import type { OIBusContent, OIBusPointRecord } from '../../../shared/model/common/content.model';
import type { SouthFTPItemSettings, SouthFTPSettings, SouthItemSettings } from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';
import type { SouthConnectorItemQueryResult, SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import FileNotKeptError from '../../engine/file-not-kept-error';
import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type { Instant } from '../../model/types';
import { OIBusTestingError } from '../../model/types';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import { PreservedFiles } from '../../service/preserved-files';
import { checkAge, getErrorMessage, readDisplayedFile, workUnitLogCtx } from '../../service/utils';
import { FTPConnection } from '../../service/utils-ftp';
import { resolveLocalFile } from '../../service/utils-local-file';
import SouthConnector from '../south-connector';
import type { SouthDirectQuery } from '../south-interface';

/** Size and modification date given by the server for a file, null when it does not support the command */
interface RemoteFileState {
  size: number | null;
  modifiedTime: number | null;
}

/**
 * Class SouthFTP - Retrieve files from a remote FTP instance, over plain FTP or FTPS (see `FTPConnection`)
 */
export default class SouthFTP extends SouthConnector<SouthFTPSettings, SouthFTPItemSettings> implements SouthDirectQuery {
  private readonly connection: FTPConnection;
  private client: FTPClient | null = null;
  private reconnectTimeout: NodeJS.Timeout | null = null;
  private disconnecting = false;

  constructor(
    connector: SouthConnectorEntity<SouthFTPSettings, SouthFTPItemSettings>,
    engineAddContentCallback: (
      southId: string,
      data: OIBusContent,
      queryTime: Instant,
      items: Array<SouthConnectorItemEntity<SouthItemSettings>>
    ) => Promise<void>,
    southCacheRepository: SouthCacheRepository,
    cacheFolderPath: string,
    certificateService: CertificateService
  ) {
    super(connector, engineAddContentCallback, southCacheRepository, cacheFolderPath);
    this.connection = new FTPConnection(
      () => this.connector.settings,
      () => this.formServerIdentity,
      certificateService,
      this
    );
  }

  override async retrieveServerIdentity(): Promise<ServerIdentity | null> {
    return await this.connection.tlsServerTrust.retrieveServerIdentity();
  }

  /** Whether the certificate the server presents validates (see `testConnectionWithServerIdentity`) */
  override getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.connection.tlsServerTrust.status(presented);
  }

  /**
   * Open the persistent FTP connection used by every subsequent listFiles()/getFile() call, instead
   * of opening a fresh connection per operation. On failure (or if the connection is later lost, see
   * directQuery()), schedules a reconnect attempt.
   */
  override async connect(): Promise<void> {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    try {
      this.logger.debug(`Connecting to FTP server ${this.connector.settings.host}:${this.connector.settings.port}`);
      const connectStart = DateTime.now().toMillis();
      const client = await this.connection.open();
      const connectDuration = DateTime.now().toMillis() - connectStart;
      this.client = client;
      this.logger.info(`Connected to FTP server ${this.connector.settings.host}:${this.connector.settings.port} in ${connectDuration} ms`);
      await super.connect();
    } catch (error: unknown) {
      this.logger.error(
        `Error while connecting to FTP server ${this.connector.settings.host}:${this.connector.settings.port}: ${getErrorMessage(error)}`
      );
      await this.disconnect();
      if (!this.disconnecting && this.connector.enabled) {
        this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.retryInterval);
      }
    }
  }

  async disconnect(): Promise<void> {
    this.disconnecting = true;
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.client) {
      // basic-ftp's close() is synchronous and purely local (it just tears down the sockets) —
      // no network round-trip to time, unlike e.g. OPC UA's session.close().
      this.client.close();
      this.client = null;
      this.logger.info(`Disconnected from FTP server ${this.connector.settings.host}:${this.connector.settings.port}`);
    }
    await super.disconnect();
    this.disconnecting = false;
  }

  override async testConnection(): Promise<OIBusConnectionTestResult> {
    // Fully local client, opened and closed within this method — must never touch the connector's
    // own persistent `this.client`, so testing a connector's settings can never tear down a live
    // connection that connector is currently using.
    let client: FTPClient | null = null;
    try {
      this.logger.debug(`Connecting to FTP server ${this.connector.settings.host}:${this.connector.settings.port}`);
      const connectStart = DateTime.now().toMillis();
      client = await this.connection.open();
      this.logger.info(
        `Connected to FTP server ${this.connector.settings.host}:${this.connector.settings.port} in ${DateTime.now().toMillis() - connectStart} ms`
      );
      return { items: this.connection.describe(client) };
    } catch (error: unknown) {
      throw new Error(`Access error on "${this.connector.settings.host}:${this.connector.settings.port}": ${getErrorMessage(error)}`);
    } finally {
      client?.close();
    }
  }

  override async testItem(
    item: SouthConnectorItemEntity<SouthFTPItemSettings>,
    testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    // Fully local client, opened and closed within this method — see testConnection() above for why.
    let client: FTPClient | null = null;
    try {
      this.logger.debug(`Connecting to FTP server ${this.connector.settings.host}:${this.connector.settings.port}`);
      const connectStart = DateTime.now().toMillis();
      client = await this.connection.open();
      const connectionDuration = DateTime.now().toMillis() - connectStart;
      this.logger.info(
        `Connected to FTP server ${this.connector.settings.host}:${this.connector.settings.port} in ${connectionDuration} ms`
      );

      const queryStart = DateTime.now().toMillis();
      const filesInFolder = await this.listFilesWithClient(client, item, new PreservedFiles());

      // A transformer runs on the files the connector sends: give it the most recent matching file
      if (testingSettings.transformer) {
        const lastFile = filesInFolder.reduce<FileInfo | null>(
          (last, file) => (!last || (file.modifiedAt?.getTime() ?? 0) > (last.modifiedAt?.getTime() ?? 0) ? file : last),
          null
        );
        if (!lastFile) {
          throw new OIBusTestingError(`No file matching "${item.settings.regex}" in "${item.settings.remoteFolder}" to transform`);
        }
        // Only the start of a large file is read: the download is then stopped, which fails it
        const download = new PassThrough();
        const downloaded = client.downloadTo(download, `${item.settings.remoteFolder}/${lastFile.name}`).then(
          () => null,
          (error: unknown) => error
        );
        const { content, truncated } = await readDisplayedFile(download, lastFile.size);
        if (!truncated) {
          const error = await downloaded;
          if (error) {
            throw error;
          }
        }
        return {
          result: { type: 'file', filePath: lastFile.name, filename: lastFile.name, content },
          connectionDuration,
          queryDuration: DateTime.now().toMillis() - queryStart,
          ...(truncated && { truncated })
        };
      }

      const queryDuration = DateTime.now().toMillis() - queryStart;

      const values: Array<OIBusPointRecord> = filesInFolder.map(file => ({
        pointId: item.name,
        timestamp: DateTime.fromMillis(file.modifiedAt?.getTime() || Date.now())
          .toUTC()
          .toISO()!,
        value: file.name
      }));
      return {
        result: { type: 'record-list', content: values },
        connectionDuration,
        queryDuration
      };
    } finally {
      client?.close();
    }
  }

  /**
   * List files recursively if enabled
   */
  private async listFilesRecursively(
    client: FTPClient,
    dirPath: string,
    item: SouthConnectorItemEntity<SouthFTPItemSettings>,
    filesPreserved: PreservedFiles,
    relativePrefix = ''
  ): Promise<Array<FileInfo>> {
    const files: Array<FileInfo> = [];
    const fileList = await client.list(dirPath);

    for (const fileInfo of fileList) {
      const entryRelative = relativePrefix ? `${relativePrefix}/${fileInfo.name}` : fileInfo.name;
      if (fileInfo.isDirectory && item.settings.recursive) {
        const subFiles = await this.listFilesRecursively(client, `${dirPath}/${fileInfo.name}`, item, filesPreserved, entryRelative);
        files.push(...subFiles);
      } else if (fileInfo.isFile) {
        filesPreserved.markAsListed(entryRelative);
        await this.readModifiedAt(client, `${dirPath}/${fileInfo.name}`, fileInfo, item);
        if (this.checkCondition(item, fileInfo, filesPreserved, entryRelative)) {
          fileInfo.name = entryRelative;
          files.push(fileInfo);
        }
      }
    }
    return files;
  }

  /**
   * Asks the server the modification time of a file matching the regex of the item when its listing does not tell it:
   * basic-ftp only reads it from an MLSD listing, which many servers (vsftpd...) do not offer, and the age of a file without
   * one never reaches the minimum age. MDTM gives it in UTC, to the second. Left unknown when the server does not answer it.
   */
  private async readModifiedAt(
    client: FTPClient,
    filePath: string,
    fileInfo: FileInfo,
    item: SouthConnectorItemEntity<SouthFTPItemSettings>
  ): Promise<void> {
    if (fileInfo.modifiedAt || !fileInfo.name.match(item.settings.regex)) {
      return;
    }
    try {
      fileInfo.modifiedAt = await client.lastMod(filePath);
    } catch (error: unknown) {
      this.logger.debug(`Modification time of "${filePath}" unknown: ${getErrorMessage(error)}`);
    }
  }

  /**
   * Read the raw file and rewrite it to another file in the folder archive
   */
  async directQuery(
    items: Array<SouthConnectorItemEntity<SouthFTPItemSettings>>
  ): Promise<Array<{ filename: string; modifiedTime: number }>> {
    const item = items[0];
    const logCtx = workUnitLogCtx(items);
    const itemValue = this.southCacheRepository.getItemLastValue(this.connector.id, item.id);
    const filesPreserved = new PreservedFiles(itemValue?.value);

    let fileCount = 0;
    let sizeRetrieved = 0;
    const maxFiles = Number(item.settings.maxFiles) || 0;
    const maxSize = (Number(item.settings.maxSize) || 0) * 1024 * 1024; // Convert MB to bytes

    // List files in the inputFolder
    this.logger.debug(
      logCtx,
      `Reading "${item.settings.remoteFolder}" remote folder on ${this.connector.settings.host}:${this.connector.settings.port} with regex "${item.settings.regex}" and minAge ${item.settings.minAge}`
    );
    try {
      const startRequest = DateTime.now().toMillis();
      const files = await this.listFiles(item, filesPreserved);
      const requestDuration = DateTime.now().toMillis() - startRequest;
      this.logger.debug(logCtx, `Folder ${item.settings.remoteFolder} listed ${files.length} files in ${requestDuration} ms`);
      const forgottenFiles = filesPreserved.forgetMissingFiles(item.settings.recursive);
      if (forgottenFiles > 0) {
        this.logger.debug(logCtx, `Forgot ${forgottenFiles} handled files which are no longer in the folder`);
      }

      // Already sent by a previous scan, which could not remove them. This is done before any download, which can take long:
      // a file could change in the meantime, and would be removed without being sent.
      const filesToRemove = new Set(
        item.settings.preserveFiles
          ? []
          : files.filter(file => filesPreserved.isUnremoved(file.name, file.modifiedAt?.getTime(), file.size))
      );
      for (const file of filesToRemove) {
        if (this.isRunCancelled()) break;
        await this.removeFile(this.client, file, item, filesPreserved);
      }

      for (const file of files.filter(file => !filesToRemove.has(file))) {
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

        // Check size limit (applies across all items in this scan). The first file is always retrieved, even when it
        // exceeds the limit on its own: otherwise it would block the item on every scan
        const fileSize = file.size || 0;
        if (maxSize > 0 && fileCount > 0 && sizeRetrieved + fileSize > maxSize) {
          this.logger.debug(logCtx, `Max size limit (${item.settings.maxSize} MB) reached for item ${item.name}, skipping remaining files`);
          break;
        }

        try {
          await this.getFile(file, item, filesPreserved);
          sizeRetrieved += fileSize;
          fileCount++;
        } catch (error: unknown) {
          // It stays on the server, and must not prevent the others from being sent
          if (error instanceof FileNotKeptError) {
            this.logger.error(logCtx, error.message);
            continue;
          }
          if (!this.isRunAbandoned()) {
            this.saveSentFiles(item, filesPreserved);
            throw error;
          }
          // The stop has closed the connection: the files already sent must be saved
          this.logger.debug(logCtx, `Connector stopped while retrieving "${file.name}": ${getErrorMessage(error)}`);
          break;
        }
      }
      return filesPreserved.toStoredValue();
    } catch (error: unknown) {
      // basic-ftp's Client isn't an event emitter — there's no proactive 'close'/'error' event to
      // react to (unlike net.Socket or mqtt's client). basic-ftp closes the client automatically
      // only on a timeout or connection-level error, NOT on an ordinary command failure (e.g. a
      // permission-denied on a single file) — so only treat this as a lost connection, and schedule
      // a reconnect, when the client is actually closed; otherwise this was just this file/listing
      // failing, the connection is still fine, and disconnecting would be needlessly destructive.
      // No log here: the base class's runTask() already logs this error with this item's context.
      if (!this.isRunAbandoned() && (!this.client || this.client.closed)) {
        await this.disconnect();
        if (!this.disconnecting && this.connector.enabled && !this.reconnectTimeout) {
          this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.retryInterval);
        }
      }
      throw error;
    }
  }

  /**
   * Filter the files if the name and the age of the file meet the request or - when preserveFiles - if they were
   * already sent. `relativePath` is the path of the file from the remote folder (it differs from its name in a
   * sub-folder of a recursive scan): it is the key of the preserved files.
   */
  checkCondition(
    item: SouthConnectorItemEntity<SouthFTPItemSettings>,
    fileInfo: FileInfo,
    filesPreserved: PreservedFiles,
    relativePath = fileInfo.name
  ): boolean {
    if (!fileInfo.name.match(item.settings.regex)) {
      this.logger.trace(`File name "${fileInfo.name}" does not match regex ${item.settings.regex}`);
      return false;
    }
    const timestamp = DateTime.now().toMillis();
    const fileModifyTime = fileInfo.modifiedAt?.getTime() || timestamp + item.settings.minAge;
    return checkAge(item, relativePath, fileModifyTime, filesPreserved, this.logger);
  }

  /**
   * List files on the FTP server using the connector's persistent connection. Throws if the
   * connection isn't currently usable so the caller (directQuery()) can treat it as a lost
   * connection and schedule a reconnect.
   */
  async listFiles(item: SouthConnectorItemEntity<SouthFTPItemSettings>, filesPreserved: PreservedFiles): Promise<Array<FileInfo>> {
    // Kept `async` (with this `await`) rather than a plain function returning the delegated
    // promise: callers rely on the "not connected" case rejecting like every other failure here,
    // and a plain function would instead throw synchronously before any Promise exists.
    if (!this.client || this.client.closed) {
      throw new Error('FTP client is not connected');
    }
    return await this.listFilesWithClient(this.client, item, filesPreserved);
  }

  /**
   * Shared file-listing logic parameterized by client, so both the production path (listFiles(),
   * using the persistent `this.client`) and testItem() (using its own fully-local client) reuse the
   * same regex/recursive/age filtering without duplicating it.
   */
  private async listFilesWithClient(
    client: FTPClient,
    item: SouthConnectorItemEntity<SouthFTPItemSettings>,
    filesPreserved: PreservedFiles
  ): Promise<Array<FileInfo>> {
    if (item.settings.recursive) {
      return await this.listFilesRecursively(client, item.settings.remoteFolder, item, filesPreserved);
    }
    const fileList = await client.list(item.settings.remoteFolder);
    for (const fileInfo of fileList) {
      filesPreserved.markAsListed(fileInfo.name);
      if (!fileInfo.isDirectory) {
        await this.readModifiedAt(client, `${item.settings.remoteFolder}/${fileInfo.name}`, fileInfo, item);
      }
    }
    return fileList.filter(fileInfo => {
      if (!this.checkCondition(item, fileInfo, filesPreserved)) {
        return false;
      }
      // The server refuses to send a folder: the scan would fail, and the files listed after it would not be sent
      if (fileInfo.isDirectory) {
        this.logger.debug(workUnitLogCtx([item]), `Skipping "${fileInfo.name}": folders are not retrieved`);
        return false;
      }
      return true;
    });
  }

  /**
   * Retrieve a file from an FTP server and send it to the Engine, using the connector's persistent
   * connection. Throws if the connection isn't currently usable so the caller (directQuery()) can
   * treat it as a lost connection and schedule a reconnect.
   */
  async getFile(file: FileInfo, item: SouthConnectorItemEntity<SouthFTPItemSettings>, filesPreserved: PreservedFiles): Promise<void> {
    const logCtx = workUnitLogCtx([item]);
    if (!this.client || this.client.closed) {
      throw new Error('FTP client is not connected');
    }
    const client = this.client;

    const fileToRetrieve = `${item.settings.remoteFolder}/${file.name}`;
    const resultingFile = resolveLocalFile(this.tmpFolder, file.name);

    // Read again before the removal: the dates of the listing are not always given in the same way
    const downloadedState = item.settings.preserveFiles ? null : await this.getRemoteFileState(client, fileToRetrieve);
    const startRequest = DateTime.now();
    await client.downloadTo(resultingFile, fileToRetrieve);
    const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();
    this.logger.debug(logCtx, `File "${fileToRetrieve}" downloaded in ${requestDuration} ms`);

    // Once added to the cache, the file must be removed from the server or remembered, otherwise it would be sent again
    await this.finishBeforeStop(() =>
      this.sendFile(client, file, item, filesPreserved, resultingFile, startRequest.toUTC().toISO(), downloadedState)
    );
  }

  /** Send a downloaded file to the Engine, then remove it from the server or remember it */
  private async sendFile(
    client: FTPClient,
    file: FileInfo,
    item: SouthConnectorItemEntity<SouthFTPItemSettings>,
    filesPreserved: PreservedFiles,
    resultingFile: string,
    queryTime: Instant,
    downloadedState: RemoteFileState | null
  ): Promise<void> {
    const logCtx = workUnitLogCtx([item]);
    try {
      // When it fails, the file stays on the server: the next scan sends it again
      await this.addContent({ type: 'file', filePath: resultingFile }, queryTime, [item]);
    } finally {
      try {
        await fs.unlink(resultingFile);
      } catch (unlinkError: unknown) {
        this.logger.error(logCtx, `Error while removing file "${resultingFile}": ${getErrorMessage(unlinkError)}`);
      }
    }

    if (item.settings.preserveFiles) {
      const modifyTime = file.modifiedAt?.getTime() || Date.now();
      this.logger.debug(logCtx, `Upsert handled file "${file.name}" with modify time ${modifyTime}`);
      filesPreserved.setModifiedTime(file.name, modifyTime);
    } else {
      await this.removeFile(client, file, item, filesPreserved, downloadedState);
    }
  }

  private async getRemoteFileState(client: FTPClient, remoteFile: string): Promise<RemoteFileState> {
    const size = await client.size(remoteFile).catch(() => null);
    const modifiedAt = await client.lastMod(remoteFile).catch(() => null);
    return { size, modifiedTime: modifiedAt?.getTime() || null };
  }

  /**
   * Remove from the server a file which has been sent, unless it has changed since its download: the next scan sends it again.
   * When the removal fails, the file is remembered: the next scans only try again to remove it, unless it has changed.
   */
  private async removeFile(
    client: FTPClient | null,
    file: FileInfo,
    item: SouthConnectorItemEntity<SouthFTPItemSettings>,
    filesPreserved: PreservedFiles,
    downloadedState: RemoteFileState | null = null
  ): Promise<void> {
    const fileToRemove = `${item.settings.remoteFolder}/${file.name}`;
    try {
      if (!client || client.closed) {
        throw new Error('FTP client is not connected');
      }
      if (downloadedState) {
        const { size, modifiedTime } = await this.getRemoteFileState(client, fileToRemove);
        const hasChanged = (before: number | null, after: number | null) => before !== null && after !== null && before !== after;
        if (hasChanged(downloadedState.size, size) || hasChanged(downloadedState.modifiedTime, modifiedTime)) {
          this.logger.debug(workUnitLogCtx([item]), `File "${fileToRemove}" has changed since its download. It is not removed`);
          return;
        }
      }
      await client.remove(fileToRemove);
      filesPreserved.forget(file.name);
    } catch (error: unknown) {
      this.logger.error(workUnitLogCtx([item]), `Error while removing "${fileToRemove}": ${getErrorMessage(error)}`);
      // Some servers do not give the modification date. A change of the file could not be detected: it is sent again.
      if (file.modifiedAt) {
        filesPreserved.setUnremoved(file.name, file.modifiedAt.getTime(), file.size);
      }
    }
  }

  /** Save the files already sent by a scan which fails, otherwise the next one would send them again */
  private saveSentFiles(item: SouthConnectorItemEntity<SouthFTPItemSettings>, filesPreserved: PreservedFiles): void {
    this.southCacheRepository.saveItemLastValue(this.connector.id, {
      groupId: null,
      itemId: item.id,
      queryTime: DateTime.now().toUTC().toISO()!,
      value: filesPreserved.toStoredValue(),
      trackedInstant: null
    });
  }
}
