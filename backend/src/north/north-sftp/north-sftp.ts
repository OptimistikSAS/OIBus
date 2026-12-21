import path from 'node:path';

import NorthConnector from '../north-connector';
import { encryptionService } from '../../service/encryption.service';
import { endSftpClient, SftpTimeoutError, withSftpTimeout } from '../../service/utils-sftp-timeout';
import { DateTime } from 'luxon';
import { NorthSFTPSettings } from '../../../shared/model/north-settings.model';
import { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/engine.model';

import sftpClient, { ConnectOptions } from 'ssh2-sftp-client';
import fs from 'node:fs/promises';
import { NorthConnectorEntity } from '../../model/north-connector.model';
import type { ICacheService } from '../../model/cache.service.model';
import { ReadStream } from 'node:fs';

/**
 * Class NorthSFTP - Write files in an output folder
 */
export default class NorthSFTP extends NorthConnector<NorthSFTPSettings> {
  constructor(configuration: NorthConnectorEntity<NorthSFTPSettings>, cacheService: ICacheService) {
    super(configuration, cacheService);
  }

  supportedTypes(): Array<string> {
    return ['any'];
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    let folderExists: false | 'd' | '-' | 'l' = false;
    const connectionOptions = await this.createConnectionOptions();
    try {
      const client = new sftpClient();
      await withSftpTimeout(client, 'connection', client.connect(connectionOptions));
      folderExists = await withSftpTimeout(client, 'check of the remote folder', client.exists(this.connector.settings.remoteFolder));
      await endSftpClient(client);
    } catch (error: unknown) {
      throw new Error(
        `Access error on "${this.connector.settings.remoteFolder}" on "${this.connector.settings.host}:${this.connector.settings.port}": ${(error as Error).message}`
      );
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

  async handleContent(fileStream: ReadStream, cacheMetadata: CacheMetadata): Promise<void> {
    const { name, ext } = path.parse(cacheMetadata.contentFile);
    const nowDate = DateTime.now().toUTC().toFormat('yyyy_MM_dd_HH_mm_ss_SSS');
    const prefix = (this.connector.settings.prefix || '').replace('@CurrentDate', nowDate).replace('@ConnectorName', this.connector.name);
    const suffix = (this.connector.settings.suffix || '').replace('@CurrentDate', nowDate).replace('@ConnectorName', this.connector.name);
    const resultingFilename = `${prefix}${name}${suffix}${ext}`;
    const target = `${this.connector.settings.remoteFolder}/${resultingFilename}`;

    await this.sendToSftpServer(fileStream, target);
    this.logger.debug(`File "${cacheMetadata.contentFile}" sent into "${target}" remote folder`);
  }

  async sendToSftpServer(fileStream: ReadStream, target: string): Promise<void> {
    const connectionOptions = await this.createConnectionOptions();

    const client = new sftpClient();
    await withSftpTimeout(client, 'connection', client.connect(connectionOptions));
    await withSftpTimeout(client, `upload of "${target}"`, client.put(fileStream, target), () => fileStream.bytesRead);
    try {
      await endSftpClient(client);
    } catch (error: unknown) {
      if (!(error instanceof SftpTimeoutError)) {
        throw error;
      }
      // The file is already on the server: failing here would send it again
      this.logger.warn(`Connection closed without waiting for the server: ${error.message}`);
    }
  }

  private async createConnectionOptions(): Promise<ConnectOptions> {
    switch (this.connector.settings.authentication) {
      case 'private-key':
        return {
          host: this.connector.settings.host,
          port: this.connector.settings.port,
          username: this.connector.settings.username,
          privateKey: await fs.readFile(this.connector.settings.privateKey!, 'utf8'),
          passphrase: await encryptionService.decryptText(this.connector.settings.passphrase)
        };
      case 'password':
      default:
        return {
          host: this.connector.settings.host,
          port: this.connector.settings.port,
          username: this.connector.settings.username,
          password: this.connector.settings.password ? await encryptionService.decryptText(this.connector.settings.password) : ''
        };
    }
  }
}
