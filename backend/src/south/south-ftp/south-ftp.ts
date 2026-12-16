import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import tls from 'node:tls';

import type { AccessOptions, FileInfo } from 'basic-ftp';
import { Client as FTPClient } from 'basic-ftp';
import { DateTime } from 'luxon';

import type { OIBusContent, OIBusPointRecord } from '../../../shared/model/common/content.model';
import type { SouthFTPItemSettings, SouthFTPSettings, SouthItemSettings } from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';
import type { SouthConnectorItemQueryResult, SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type { Instant } from '../../model/types';
import { OIBusTestingError } from '../../model/types';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import { encryptionService } from '../../service/encryption.service';
import { toServerNotTrustedError } from '../../service/server-trust.utils';
import { checkAge, getErrorMessage, readDisplayedFile, workUnitLogCtx } from '../../service/utils';
import { TlsServerTrust } from '../../service/utils-tls';
import SouthConnector from '../south-connector';
import type { SouthDirectQuery } from '../south-interface';

// The timeout of basic-ftp, given to the probe reading the certificate of the server, in ms
const CONNECTION_TIMEOUT = 30_000;
// The anonymous login of a connector without authentication (the defaults of basic-ftp)
const ANONYMOUS_USER = 'anonymous';
const ANONYMOUS_PASSWORD = 'guest';

/**
 * Class SouthFTP - Retrieve files from a remote FTP instance, over plain FTP or FTPS: TLS negotiated on the connection
 * (explicit, `AUTH TLS`) or from its start (implicit). With FTPS, the certificate of the server is validated like the other
 * TLS connectors (see `TlsServerTrust`), and basic-ftp protects the data connections too (`PROT P`), reusing the TLS session
 * of the control connection, as most servers require.
 */
export default class SouthFTP extends SouthConnector<SouthFTPSettings, SouthFTPItemSettings> implements SouthDirectQuery {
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
    this.tlsServerTrust = new TlsServerTrust(
      () => ({
        certificateValidation: this.connector.settings.certificateValidation ?? 'standard',
        trustedCertificateId: this.connector.settings.trustedCertificateId
      }),
      () => this.formServerIdentity,
      certificateService,
      () => {
        const { encryption, host, port } = this.connector.settings;
        if (encryption !== 'explicit' && encryption !== 'implicit') {
          return null;
        }
        const address = net.isIPv6(host) ? `[${host}]` : host;
        return encryption === 'explicit'
          ? { url: `ftp://${address}:${port}`, defaultPort: 21, proxy: null, timeoutMs: CONNECTION_TIMEOUT, startTls: 'ftp' }
          : { url: `ftps://${address}:${port}`, defaultPort: 990, proxy: null, timeoutMs: CONNECTION_TIMEOUT };
      },
      (presented, status) => this.serverIdentityVerifier.refuse(presented, status)
    );
  }

  /** The validation of the certificate of the server, with FTPS (see `TlsServerTrust`) */
  private readonly tlsServerTrust: TlsServerTrust;

  override async retrieveServerIdentity(): Promise<ServerIdentity | null> {
    return await this.tlsServerTrust.retrieveServerIdentity();
  }

  /** Whether the certificate the server presents validates (see `testConnectionWithServerIdentity`) */
  override getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.tlsServerTrust.status(presented);
  }

  /**
   * The error of a connection: when the certificate of the server does not validate, the certificate it presents is kept
   * as pending, for a user to review and trust it, and the error tells how to
   */
  private async toConnectionError(error: unknown): Promise<unknown> {
    return (await this.tlsServerTrust.refuseIfNotTrusted(error)) ? toServerNotTrustedError(this, error) : error;
  }

  /**
   * Opens the connection of this client to the server, the error telling how to trust a certificate refused, or which port
   * the encryption usually uses when the connection failed on the port of the other one
   */
  private async access(client: FTPClient): Promise<void> {
    try {
      await client.access(this.createConnectionOptions());
    } catch (error: unknown) {
      const connectionError = await this.toConnectionError(error);
      const { encryption, port } = this.connector.settings;
      if (connectionError === error && encryption === 'implicit' && port === 21) {
        throw new Error(`${getErrorMessage(error)}. Implicit FTPS servers usually listen on port 990, not 21`);
      }
      if (connectionError === error && encryption === 'explicit' && port === 990) {
        throw new Error(`${getErrorMessage(error)}. Port 990 is usually the port of implicit FTPS, explicit FTPS using port 21`);
      }
      throw connectionError;
    }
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
      const client = new FTPClient();
      const connectStart = DateTime.now().toMillis();
      await this.access(client);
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
    const client = new FTPClient();
    try {
      this.logger.debug(`Connecting to FTP server ${this.connector.settings.host}:${this.connector.settings.port}`);
      const connectStart = DateTime.now().toMillis();
      await this.access(client);
      this.logger.info(
        `Connected to FTP server ${this.connector.settings.host}:${this.connector.settings.port} in ${DateTime.now().toMillis() - connectStart} ms`
      );
      return {
        items: [
          { key: 'Host', value: `${this.connector.settings.host}:${this.connector.settings.port}` },
          { key: 'Encryption', value: this.describeEncryption(client) },
          {
            key: 'Username',
            value: this.connector.settings.authentication === 'none' ? ANONYMOUS_USER : this.connector.settings.username || ''
          }
        ]
      };
    } catch (error: unknown) {
      throw new Error(`Access error on "${this.connector.settings.host}:${this.connector.settings.port}": ${getErrorMessage(error)}`);
    } finally {
      client.close();
    }
  }

  /** The encryption of the connection of this client: none, or FTPS with the version of TLS negotiated */
  private describeEncryption(client: FTPClient): string {
    const socket = client.ftp?.socket;
    if (!(socket instanceof tls.TLSSocket)) {
      return 'None';
    }
    return `${this.connector.settings.encryption === 'implicit' ? 'Implicit' : 'Explicit'} FTPS (${socket.getProtocol() ?? 'TLS'})`;
  }

  override async testItem(
    item: SouthConnectorItemEntity<SouthFTPItemSettings>,
    testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    // Fully local client, opened and closed within this method — see testConnection() above for why.
    const client = new FTPClient();
    try {
      this.logger.debug(`Connecting to FTP server ${this.connector.settings.host}:${this.connector.settings.port}`);
      const connectStart = DateTime.now().toMillis();
      await this.access(client);
      const connectionDuration = DateTime.now().toMillis() - connectStart;
      this.logger.info(
        `Connected to FTP server ${this.connector.settings.host}:${this.connector.settings.port} in ${connectionDuration} ms`
      );

      const queryStart = DateTime.now().toMillis();
      const filesInFolder = await this.listFilesWithClient(client, item, []);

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
      client.close();
    }
  }

  /**
   * List files recursively if enabled
   */
  private async listFilesRecursively(
    client: FTPClient,
    dirPath: string,
    item: SouthConnectorItemEntity<SouthFTPItemSettings>,
    filesPreserved: Array<{ filename: string; modifiedTime: number }>,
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
    let filesPreserved: Array<{ filename: string; modifiedTime: number }> = [];
    if (itemValue && Array.isArray(itemValue.value)) {
      filesPreserved = itemValue.value as Array<{ filename: string; modifiedTime: number }>;
    }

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

      for (const file of files) {
        // Check the file count limit (applies across all items in this scan)
        if (maxFiles > 0 && fileCount >= maxFiles) {
          this.logger.debug(logCtx, `Max files limit (${maxFiles}) reached for item ${item.name}, skipping remaining files`);
          break;
        }

        // Check size limit (applies across all items in this scan)
        const fileSize = file.size || 0;
        if (maxSize > 0 && sizeRetrieved + fileSize > maxSize) {
          this.logger.debug(logCtx, `Max size limit (${item.settings.maxSize} MB) reached for item ${item.name}, skipping remaining files`);
          break;
        }

        sizeRetrieved += fileSize;
        fileCount++;
        await this.getFile(file, item, filesPreserved);
      }
      return filesPreserved;
    } catch (error: unknown) {
      // basic-ftp's Client isn't an event emitter — there's no proactive 'close'/'error' event to
      // react to (unlike net.Socket or mqtt's client). basic-ftp closes the client automatically
      // only on a timeout or connection-level error, NOT on an ordinary command failure (e.g. a
      // permission-denied on a single file) — so only treat this as a lost connection, and schedule
      // a reconnect, when the client is actually closed; otherwise this was just this file/listing
      // failing, the connection is still fine, and disconnecting would be needlessly destructive.
      // No log here: the base class's runTask() already logs this error with this item's context.
      if (!this.client || this.client.closed) {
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
    filesPreserved: Array<{ filename: string; modifiedTime: number }>,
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
  async listFiles(
    item: SouthConnectorItemEntity<SouthFTPItemSettings>,
    filesPreserved: Array<{ filename: string; modifiedTime: number }>
  ): Promise<Array<FileInfo>> {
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
    filesPreserved: Array<{ filename: string; modifiedTime: number }>
  ): Promise<Array<FileInfo>> {
    if (item.settings.recursive) {
      return await this.listFilesRecursively(client, item.settings.remoteFolder, item, filesPreserved);
    }
    const fileList = await client.list(item.settings.remoteFolder);
    for (const fileInfo of fileList) {
      if (!fileInfo.isDirectory) {
        await this.readModifiedAt(client, `${item.settings.remoteFolder}/${fileInfo.name}`, fileInfo, item);
      }
    }
    return fileList.filter(fileInfo => this.checkCondition(item, fileInfo, filesPreserved));
  }

  /**
   * Retrieve a file from an FTP server and send it to the Engine, using the connector's persistent
   * connection. Throws if the connection isn't currently usable so the caller (directQuery()) can
   * treat it as a lost connection and schedule a reconnect.
   */
  async getFile(
    file: FileInfo,
    item: SouthConnectorItemEntity<SouthFTPItemSettings>,
    filesPreserved: Array<{ filename: string; modifiedTime: number }>
  ): Promise<void> {
    const logCtx = workUnitLogCtx([item]);
    if (!this.client || this.client.closed) {
      throw new Error('FTP client is not connected');
    }
    const client = this.client;

    const fileToRetrieve = `${item.settings.remoteFolder}/${file.name}`;
    const safeFilename = file.name.split(path.sep).join('_');
    const resultingFile = path.resolve(this.tmpFolder, safeFilename);

    const startRequest = DateTime.now();
    await client.downloadTo(resultingFile, fileToRetrieve);
    const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();
    this.logger.debug(logCtx, `File "${fileToRetrieve}" downloaded in ${requestDuration} ms`);

    if (!item.settings.preserveFiles) {
      try {
        await client.remove(fileToRetrieve);
      } catch (error: unknown) {
        this.logger.error(logCtx, `Error while removing "${fileToRetrieve}": ${getErrorMessage(error)}`);
      }
    } else {
      const modifyTime = file.modifiedAt?.getTime() || Date.now();
      this.logger.debug(logCtx, `Upsert handled file "${file.name}" with modify time ${modifyTime}`);
      const existingIndex = filesPreserved.findIndex(f => f.filename === file.name);
      if (existingIndex >= 0) {
        filesPreserved[existingIndex].modifiedTime = modifyTime;
      } else {
        filesPreserved.push({ filename: file.name, modifiedTime: modifyTime });
      }
    }

    await this.addContent({ type: 'file', filePath: resultingFile }, startRequest.toUTC().toISO(), [item]);
    try {
      await fs.unlink(resultingFile);
    } catch (unlinkError: unknown) {
      this.logger.error(logCtx, `Error while removing file "${resultingFile}": ${getErrorMessage(unlinkError)}`);
    }
  }

  /**
   * The options of the connection: plain FTP, or FTPS, explicit (`AUTH TLS` on the connection) or implicit (TLS from its
   * start), the certificate of the server being validated as the settings tell. basic-ftp gives the same TLS options to the
   * data connections, resuming the TLS session of the control connection.
   */
  createConnectionOptions(): AccessOptions {
    const { host, port, authentication, username, password, encryption } = this.connector.settings;
    // without authentication, the anonymous login (basic-ftp only applies it when given no user at all)
    const options: AccessOptions =
      authentication === 'none'
        ? { host, port, user: ANONYMOUS_USER, password: ANONYMOUS_PASSWORD }
        : { host, port, user: username || '', password: password ? encryptionService.decryptText(password) : '' };
    switch (encryption) {
      case 'explicit':
        // a copy: basic-ftp adds the host to the options it is given
        return { ...options, secure: true, secureOptions: { ...this.tlsServerTrust.tls() } };
      case 'implicit':
        return { ...options, secure: 'implicit', secureOptions: { ...this.tlsServerTrust.tls() } };
      default:
        return { ...options, secure: false };
    }
  }
}
