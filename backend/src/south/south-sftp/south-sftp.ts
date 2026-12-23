import fs from 'node:fs/promises';

import { DateTime } from 'luxon';
import type { FileInfo, SftpConnectConfig } from 'ssh2-sftp-client';
import sftpClient from 'ssh2-sftp-client';

import type { OIBusContent, OIBusPointRecord } from '../../../shared/model/common/content.model';
import type { SouthItemSettings, SouthSFTPItemSettings, SouthSFTPSettings } from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';
import type { SouthConnectorItemQueryResult, SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import FileNotKeptError from '../../engine/file-not-kept-error';
import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type { Instant } from '../../model/types';
import { OIBusTestingError } from '../../model/types';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import { encryptionService } from '../../service/encryption.service';
import { PreservedFiles } from '../../service/preserved-files';
import { checkAge, getErrorMessage, readDisplayedFile, workUnitLogCtx } from '../../service/utils';
import { resolveLocalFile } from '../../service/utils-local-file';
import { connectSftp, SshServerTrust } from '../../service/utils-sftp';
import { endSftpClient, SftpTimeoutError, withSftpTimeout } from '../../service/utils-sftp-timeout';
import SouthConnector from '../south-connector';
import type { SouthDirectQuery } from '../south-interface';

/**
 * Class SouthSFTP - Retrieve files from remote SFTP instance
 */
export default class SouthSFTP extends SouthConnector<SouthSFTPSettings, SouthSFTPItemSettings> implements SouthDirectQuery {
  private client: sftpClient | null = null;
  private reconnectTimeout: NodeJS.Timeout | null = null;
  private disconnecting = false;

  private readonly certificateService: CertificateService;

  constructor(
    connector: SouthConnectorEntity<SouthSFTPSettings, SouthSFTPItemSettings>,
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
    this.certificateService = certificateService;
    this.sshServerTrust = new SshServerTrust(
      () => this.connector.settings,
      () => this.formServerIdentity,
      this.certificateService,
      this.serverIdentityVerifier
    );
  }

  /** The trust in the host key of the server (see `SshServerTrust`) */
  private readonly sshServerTrust: SshServerTrust;

  /**
   * Open the persistent SFTP connection used by every subsequent listFiles()/getFile() call, instead
   * of opening a fresh connection per operation. Unlike basic-ftp, ssh2-sftp-client's Client wraps
   * the underlying ssh2 socket's 'close'/'end'/'error' events via a callbacks object, so unexpected
   * disconnects are detected proactively rather than reactively (see handleUnexpectedDisconnect()).
   */
  override async connect(): Promise<void> {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    try {
      this.logger.debug(`Connecting to SFTP server ${this.connector.settings.host}:${this.connector.settings.port}`);
      const connectionOptions = await this.createConnectionOptions();
      const client = new sftpClient(this.connector.name, {
        error: (error: unknown) => this.handleUnexpectedDisconnect(`SFTP client error: ${getErrorMessage(error)}`),
        close: () => this.handleUnexpectedDisconnect('SFTP client closed unexpectedly')
      });
      const connectStart = DateTime.now().toMillis();
      await withSftpTimeout(client, 'connection', connectSftp(client, connectionOptions));
      const connectDuration = DateTime.now().toMillis() - connectStart;
      this.client = client;
      this.logger.info(`Connected to SFTP server ${this.connector.settings.host}:${this.connector.settings.port} in ${connectDuration} ms`);
      await super.connect();
    } catch (error: unknown) {
      this.logger.error(
        `Error while connecting to SFTP server ${this.connector.settings.host}:${this.connector.settings.port}: ${getErrorMessage(error)}`
      );
      await this.disconnect();
      // A server not trusted is not reconnected to: trusting its identity restarts the connector
      if (!this.disconnecting && this.connector.enabled && !this.isServerNotTrusted()) {
        this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.retryInterval);
      }
    }
  }

  /**
   * Called from the client's 'error'/'close' callbacks (see connect()) when the underlying
   * connection is lost without us having triggered it ourselves via disconnect(). Mirrors
   * south-modbus.ts's socket 'close' handler.
   */
  private handleUnexpectedDisconnect(reason: string): void {
    if (this.disconnecting) return;
    this.logger.warn(`${reason}. Reconnecting in ${this.connector.settings.retryInterval} ms`);
    (async () => {
      await this.disconnect();
      if (this.connector.enabled) {
        this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.retryInterval);
      }
    })().catch((error: unknown) => {
      // Not awaited by ssh2-sftp-client's event handling — caught here so a failure while
      // recovering from an unexpected disconnect can't become an unhandled rejection.
      this.logger.error(`Error while handling unexpected SFTP disconnect: ${getErrorMessage(error)}`);
    });
  }

  /**
   * Wait for an operation of the client, for a bounded time. When the server stops answering, the persistent connection is
   * closed and a reconnection is scheduled. This is awaited by the caller, unlike in handleUnexpectedDisconnect(), so that a
   * connector being stopped does not reconnect once its last task has ended.
   */
  private async waitFor<T>(client: sftpClient, description: string, operation: Promise<T>, getProgress?: () => number): Promise<T> {
    try {
      return await withSftpTimeout(client, description, operation, getProgress);
    } catch (error: unknown) {
      if (error instanceof SftpTimeoutError && client === this.client && !this.isRunAbandoned()) {
        await this.disconnect();
        if (this.connector.enabled && !this.reconnectTimeout) {
          this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.retryInterval);
        }
      }
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    this.disconnecting = true;
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.client) {
      // Unlike basic-ftp's close(), ssh2-sftp-client's end() is a real async round-trip (it sends
      // a disconnect message to the server and waits for the socket to close), so it's worth timing.
      const disconnectStart = DateTime.now().toMillis();
      try {
        await endSftpClient(this.client);
        this.logger.info(
          `Disconnected from SFTP server ${this.connector.settings.host}:${this.connector.settings.port} in ${DateTime.now().toMillis() - disconnectStart} ms`
        );
      } catch (error: unknown) {
        this.logger.error(
          `Error while disconnecting from SFTP server ${this.connector.settings.host}:${this.connector.settings.port}: ${getErrorMessage(error)}`
        );
      }
      this.client = null;
    }
    await super.disconnect();
    this.disconnecting = false;
  }

  override async retrieveServerIdentity(): Promise<ServerIdentity> {
    return await this.sshServerTrust.retrieveServerIdentity();
  }

  /** How the host key the server presents compares with the host key trusted (see `SshServerTrust`) */
  override getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.sshServerTrust.status(presented);
  }

  override async testConnection(): Promise<OIBusConnectionTestResult> {
    // Fully local client, opened and closed within this method — must never touch the connector's
    // own persistent `this.client`, so testing a connector's settings can never tear down a live
    // connection that connector is currently using.
    const client = new sftpClient();
    try {
      const connectionOptions = await this.createConnectionOptions();
      this.logger.debug(`Connecting to SFTP server ${this.connector.settings.host}:${this.connector.settings.port}`);
      const connectStart = DateTime.now().toMillis();
      await withSftpTimeout(client, 'connection', connectSftp(client, connectionOptions));
      this.logger.info(
        `Connected to SFTP server ${this.connector.settings.host}:${this.connector.settings.port} in ${DateTime.now().toMillis() - connectStart} ms`
      );
    } catch (error: unknown) {
      throw new Error(`Access error on "${this.connector.settings.host}:${this.connector.settings.port}": ${getErrorMessage(error)}`);
    } finally {
      try {
        await endSftpClient(client);
      } catch (error: unknown) {
        this.logger.error(`Error while closing SFTP test connection: ${getErrorMessage(error)}`);
      }
    }
    return {
      items: [
        { key: 'Host', value: `${this.connector.settings.host}:${this.connector.settings.port}` },
        { key: 'Username', value: this.connector.settings.username || '' }
      ]
    };
  }

  override async testItem(
    item: SouthConnectorItemEntity<SouthSFTPItemSettings>,
    testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    // Fully local client, opened and closed within this method — see testConnection() above for why.
    const client = new sftpClient();
    try {
      const connectionOptions = await this.createConnectionOptions();
      this.logger.debug(`Connecting to SFTP server ${this.connector.settings.host}:${this.connector.settings.port}`);
      const connectStart = DateTime.now().toMillis();
      await withSftpTimeout(client, 'connection', connectSftp(client, connectionOptions));
      const connectionDuration = DateTime.now().toMillis() - connectStart;
      this.logger.info(
        `Connected to SFTP server ${this.connector.settings.host}:${this.connector.settings.port} in ${connectionDuration} ms`
      );

      const queryStart = DateTime.now().toMillis();
      const filesInFolder = await this.listFilesWithClient(client, item, new PreservedFiles());

      // A transformer runs on the files the connector sends: give it the most recent matching file
      if (testingSettings.transformer) {
        const lastFile = filesInFolder.reduce<FileInfo | null>(
          (last, file) => (!last || file.modifyTime > last.modifyTime ? file : last),
          null
        );
        if (!lastFile) {
          throw new OIBusTestingError(`No file matching "${item.settings.regex}" in "${item.settings.remoteFolder}" to transform`);
        }
        // Only the start of a large file is read: the stream is then destroyed
        const remoteFile = `${item.settings.remoteFolder}/${lastFile.name}`;
        const { content, truncated } = await withSftpTimeout(
          client,
          `download of "${remoteFile}"`,
          readDisplayedFile(client.createReadStream(remoteFile), lastFile.size)
        );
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
        timestamp: DateTime.fromMillis(file.modifyTime).toUTC().toISO()!,
        value: file.name
      }));
      return {
        result: { type: 'record-list', content: values },
        connectionDuration,
        queryDuration
      };
    } finally {
      try {
        await endSftpClient(client);
      } catch (error: unknown) {
        this.logger.error(`Error while closing SFTP test connection: ${getErrorMessage(error)}`);
      }
    }
  }

  /**
   * List files recursively if enabled
   */
  private async listFilesRecursively(
    client: sftpClient,
    dirPath: string,
    item: SouthConnectorItemEntity<SouthSFTPItemSettings>,
    filesPreserved: PreservedFiles,
    relativePrefix = ''
  ): Promise<Array<FileInfo>> {
    const files: Array<FileInfo> = [];
    const fileList = await this.waitFor(client, `listing of "${dirPath}"`, client.list(dirPath));

    for (const fileInfo of fileList) {
      const entryRelative = relativePrefix ? `${relativePrefix}/${fileInfo.name}` : fileInfo.name;
      if (fileInfo.type === 'd' && item.settings.recursive) {
        const subFiles = await this.listFilesRecursively(client, `${dirPath}/${fileInfo.name}`, item, filesPreserved, entryRelative);
        files.push(...subFiles);
      } else if (fileInfo.type === '-') {
        filesPreserved.markAsListed(entryRelative);
        if (this.checkCondition(item, fileInfo, filesPreserved, entryRelative)) {
          fileInfo.name = entryRelative;
          files.push(fileInfo);
        }
      }
    }
    return files;
  }

  /**
   * Read the raw file and rewrite it to another file in the folder archive
   */
  async directQuery(
    items: Array<SouthConnectorItemEntity<SouthSFTPItemSettings>>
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
    const startRequest = DateTime.now().toMillis();
    const files = await this.listFiles(item, filesPreserved);
    const requestDuration = DateTime.now().toMillis() - startRequest;
    this.logger.debug(logCtx, `Folder ${item.settings.remoteFolder} listed ${files.length} files in ${requestDuration} ms`);
    const forgottenFiles = filesPreserved.forgetMissingFiles(item.settings.recursive);
    if (forgottenFiles > 0) {
      this.logger.debug(logCtx, `Forgot ${forgottenFiles} handled files which are no longer in the folder`);
    }

    for (const file of files) {
      // The files already sent are saved, and the others are retrieved at the next start
      if (this.isRunCancelled()) {
        this.logger.debug(logCtx, 'Connector is stopping. Skipping remaining files');
        break;
      }

      // Already sent by a previous scan, which could not remove it
      if (!item.settings.preserveFiles && filesPreserved.isUnremoved(file.name, file.modifyTime, file.size)) {
        await this.removeFile(this.client, file, item, filesPreserved);
        continue;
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
  }

  /**
   * Filter the files if the name and the age of the file meet the request or - when preserveFiles - if they were
   * already sent. `relativePath` is the path of the file from the remote folder (it differs from its name in a
   * sub-folder of a recursive scan): it is the key of the preserved files.
   */
  checkCondition(
    item: SouthConnectorItemEntity<SouthSFTPItemSettings>,
    fileInfo: FileInfo,
    filesPreserved: PreservedFiles,
    relativePath = fileInfo.name
  ): boolean {
    if (!fileInfo.name.match(item.settings.regex)) {
      this.logger.trace(`File name "${fileInfo.name}" does not match regex ${item.settings.regex}`);
      return false;
    }
    return checkAge(item, relativePath, fileInfo.modifyTime, filesPreserved, this.logger);
  }

  /**
   * List files on the SFTP server using the connector's persistent connection. Throws if the
   * connection isn't currently established — unexpected disconnects are detected proactively via
   * the client's 'close'/'error' callbacks (see connect()), which already null out `this.client`
   * and schedule a reconnect, so there's no need to reactively inspect the error here.
   */
  async listFiles(item: SouthConnectorItemEntity<SouthSFTPItemSettings>, filesPreserved: PreservedFiles): Promise<Array<FileInfo>> {
    // Kept `async` (with this `await`) rather than a plain function returning the delegated
    // promise: callers rely on the "not connected" case rejecting like every other failure here,
    // and a plain function would instead throw synchronously before any Promise exists.
    if (!this.client) {
      throw new Error('SFTP client is not connected');
    }
    return await this.listFilesWithClient(this.client, item, filesPreserved);
  }

  /**
   * Shared file-listing logic parameterized by client, so both the production path (listFiles(),
   * using the persistent `this.client`) and testItem() (using its own fully-local client) reuse the
   * same regex/recursive/age filtering without duplicating it.
   */
  private async listFilesWithClient(
    client: sftpClient,
    item: SouthConnectorItemEntity<SouthSFTPItemSettings>,
    filesPreserved: PreservedFiles
  ): Promise<Array<FileInfo>> {
    if (item.settings.recursive) {
      return await this.listFilesRecursively(client, item.settings.remoteFolder, item, filesPreserved);
    }
    return await this.waitFor(
      client,
      `listing of "${item.settings.remoteFolder}"`,
      client.list(item.settings.remoteFolder, fileInfo => {
        filesPreserved.markAsListed(fileInfo.name);
        if (!this.checkCondition(item, fileInfo, filesPreserved)) {
          return false;
        }
        // The SFTP client refuses to download them: the scan would fail, and the files listed after them would not be sent.
        // The type is the first character of the long name: it means nothing if the server does not use the format of "ls -l".
        const { longname } = fileInfo as FileInfo & { longname?: string }; // Missing from the types of the library
        if (longname && /^[dl]([r-][w-][a-zA-Z-]){3}/.test(longname)) {
          this.logger.debug(workUnitLogCtx([item]), `Skipping "${fileInfo.name}": folders and symbolic links are not retrieved`);
          return false;
        }
        return true;
      })
    );
  }

  /**
   * Retrieve a file from a SFTP server and send it to the Engine, using the connector's persistent
   * connection.
   */
  async getFile(file: FileInfo, item: SouthConnectorItemEntity<SouthSFTPItemSettings>, filesPreserved: PreservedFiles): Promise<void> {
    const logCtx = workUnitLogCtx([item]);
    if (!this.client) {
      throw new Error('SFTP client is not connected');
    }
    const client = this.client;

    const fileToRetrieve = `${item.settings.remoteFolder}/${file.name}`;
    const resultingFile = resolveLocalFile(this.tmpFolder, file.name);
    const startRequest = DateTime.now();
    let downloadedBytes = 0;
    await this.waitFor(
      client,
      `download of "${fileToRetrieve}"`,
      client.fastGet(fileToRetrieve, resultingFile, { step: totalTransferred => (downloadedBytes = totalTransferred) }),
      () => downloadedBytes
    );
    const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();
    this.logger.debug(logCtx, `File "${fileToRetrieve}" downloaded in ${requestDuration} ms`);

    // Once added to the cache, the file must be removed from the server or remembered, otherwise it would be sent again
    await this.finishBeforeStop(() => this.sendFile(client, file, item, filesPreserved, resultingFile, startRequest.toUTC().toISO()));
  }

  /** Send a downloaded file to the Engine, then remove it from the server or remember it */
  private async sendFile(
    client: sftpClient,
    file: FileInfo,
    item: SouthConnectorItemEntity<SouthSFTPItemSettings>,
    filesPreserved: PreservedFiles,
    resultingFile: string,
    queryTime: Instant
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
      this.logger.debug(logCtx, `Upsert handled file "${file.name}" with modify time ${file.modifyTime}`);
      filesPreserved.setModifiedTime(file.name, file.modifyTime);
    } else {
      await this.removeFile(client, file, item, filesPreserved);
    }
  }

  /**
   * Remove from the server a file which has been sent, unless it has changed since the folder was listed: the next scan sends it
   * again. When the removal fails, the file is remembered: the next scans only try again to remove it, unless it has changed.
   */
  private async removeFile(
    client: sftpClient | null,
    file: FileInfo,
    item: SouthConnectorItemEntity<SouthSFTPItemSettings>,
    filesPreserved: PreservedFiles
  ): Promise<void> {
    const fileToRemove = `${item.settings.remoteFolder}/${file.name}`;
    try {
      if (!client) {
        throw new Error('SFTP client is not connected');
      }
      const { modifyTime, size } = await this.waitFor(client, `check of "${fileToRemove}"`, client.stat(fileToRemove));
      if (modifyTime !== file.modifyTime || size !== file.size) {
        this.logger.debug(workUnitLogCtx([item]), `File "${fileToRemove}" has changed since it was listed. It is not removed`);
        return;
      }
      await this.waitFor(client, `removal of "${fileToRemove}"`, client.delete(fileToRemove));
      filesPreserved.forget(file.name);
    } catch (error: unknown) {
      this.logger.error(workUnitLogCtx([item]), `Error while removing "${fileToRemove}": ${getErrorMessage(error)}`);
      filesPreserved.setUnremoved(file.name, file.modifyTime, file.size);
    }
  }

  /** Save the files already sent by a scan which fails, otherwise the next one would send them again */
  private saveSentFiles(item: SouthConnectorItemEntity<SouthSFTPItemSettings>, filesPreserved: PreservedFiles): void {
    this.southCacheRepository.saveItemLastValue(this.connector.id, {
      groupId: null,
      itemId: item.id,
      queryTime: DateTime.now().toUTC().toISO()!,
      value: filesPreserved.toStoredValue(),
      trackedInstant: null
    });
  }

  private async createConnectionOptions(): Promise<SftpConnectConfig> {
    switch (this.connector.settings.authentication) {
      case 'private-key':
        return {
          host: this.connector.settings.host,
          port: this.connector.settings.port,
          username: this.connector.settings.username,
          privateKey: await fs.readFile(this.connector.settings.privateKey!, 'utf8'),
          passphrase: this.connector.settings.passphrase ? encryptionService.decryptText(this.connector.settings.passphrase) : '',
          hostVerifier: this.sshServerTrust.hostVerifier()
        };
      case 'password':
      default:
        return {
          host: this.connector.settings.host,
          port: this.connector.settings.port,
          username: this.connector.settings.username,
          password: this.connector.settings.password ? encryptionService.decryptText(this.connector.settings.password) : '',
          hostVerifier: this.sshServerTrust.hostVerifier()
        };
    }
  }
}
