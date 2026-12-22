import fs from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';

import type { SftpConnectConfig } from 'ssh2-sftp-client';
import sftpClient from 'ssh2-sftp-client';

import type { NorthSFTPSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';

import { OIBusError } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import type CertificateService from '../../service/certificate.service';
import { encryptionService } from '../../service/encryption.service';
import { getErrorMessage } from '../../service/utils';
import { connectSftp, SshServerTrust } from '../../service/utils-sftp';
import { endSftpClient, withSftpTimeout } from '../../service/utils-sftp-timeout';
import NorthConnector from '../north-connector';

/**
 * Class NorthSFTP - Write files in an output folder
 */
export default class NorthSFTP extends NorthConnector<NorthSFTPSettings> {
  private readonly certificateService: CertificateService;

  constructor(configuration: NorthConnectorEntity<NorthSFTPSettings>, cacheService: CacheService, certificateService: CertificateService) {
    super(configuration, cacheService);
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

  supportedTypes(): Array<string> {
    return ['file'];
  }

  override async retrieveServerIdentity(): Promise<ServerIdentity> {
    return await this.sshServerTrust.retrieveServerIdentity();
  }

  /** How the host key the server presents compares with the host key trusted (see `SshServerTrust`) */
  override getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.sshServerTrust.status(presented);
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    let folderExists: false | 'd' | '-' | 'l';
    const connectionOptions = await this.createConnectionOptions();
    const client = new sftpClient();
    try {
      await withSftpTimeout(client, 'connection', connectSftp(client, connectionOptions));
      folderExists = await withSftpTimeout(client, 'check of the remote folder', client.exists(this.connector.settings.remoteFolder));
    } catch (error: unknown) {
      throw new Error(
        `Access error on "${this.connector.settings.remoteFolder}" on "${this.connector.settings.host}:${this.connector.settings.port}": ${(error as Error).message}`
      );
    } finally {
      await this.endClient(client, 'test connection');
    }

    if (!folderExists) {
      throw new Error(
        `Remote target "${this.connector.settings.remoteFolder}" does not exist or the user does not have the right permissions`
      );
    } else if (folderExists !== 'd') {
      throw new Error(`Remote target "${this.connector.settings.remoteFolder}" is not a folder`);
    }

    return {
      items: [
        { key: 'Host', value: `${this.connector.settings.host}:${this.connector.settings.port}` },
        { key: 'Remote Folder', value: this.connector.settings.remoteFolder }
      ]
    };
  }

  async handleContent(contentStream: Readable, cacheMetadata: CacheMetadata): Promise<void> {
    // The file is named by its transformer (see the filename of the file transformers)
    const resultingFilename = path.basename(cacheMetadata.contentFile);
    const target = `${this.connector.settings.remoteFolder}/${resultingFilename}`;

    await this.sendToSftpServer(contentStream, target);
    this.logger.debug(`File "${cacheMetadata.contentFile}" sent into "${target}" remote folder`);
  }

  async sendToSftpServer(contentStream: Readable, target: string): Promise<void> {
    const connectionOptions = await this.createConnectionOptions();

    const client = new sftpClient();
    try {
      try {
        await withSftpTimeout(client, 'connection', connectSftp(client, connectionOptions));
      } catch (error: unknown) {
        if (this.isServerNotTrusted()) {
          // Kept in the cache, not moved to the error folder: trusting the identity of the server restarts the connector
          throw new OIBusError(`The server is not trusted: ${(error as Error).message}`, true);
        }
        throw error;
      }
      const upload = client.put(contentStream, target);
      // Added once the upload has piped the stream: it only observes the chunks, at the pace of the upload
      let uploadedBytes = 0;
      contentStream.on('data', (chunk: Buffer | string) => (uploadedBytes += chunk.length));
      await withSftpTimeout(client, `upload of "${target}"`, upload, () => uploadedBytes);
    } finally {
      // Also after a failed upload: each file of the cache is sent again, and every connection left open keeps a session on the server
      await this.endClient(client, 'connection');
    }
  }

  /** Ends the connection (without one, `end()` does nothing), logging an error rather than hiding the one of the operation */
  private async endClient(client: sftpClient, connection: string): Promise<void> {
    try {
      await endSftpClient(client);
    } catch (error: unknown) {
      this.logger.error(`Error while closing SFTP ${connection}: ${getErrorMessage(error)}`);
    }
  }

  private async createConnectionOptions(): Promise<SftpConnectConfig> {
    switch (this.connector.settings.authentication) {
      case 'private-key':
        return {
          host: this.connector.settings.host,
          port: this.connector.settings.port,
          username: this.connector.settings.username,
          privateKey: await fs.readFile(this.connector.settings.privateKey!, 'utf8'),
          passphrase: encryptionService.decryptText(this.connector.settings.passphrase),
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
