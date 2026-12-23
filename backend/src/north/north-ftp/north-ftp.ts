import { once } from 'node:events';
import path from 'node:path';
import { Readable } from 'node:stream';
import tls from 'node:tls';

import type { Client as FTPClient } from 'basic-ftp';
import { FTPError } from 'basic-ftp';

import type { NorthFTPSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';

import { OIBusError } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import type CertificateService from '../../service/certificate.service';
import { getErrorMessage } from '../../service/utils';
import { FTPConnection } from '../../service/utils-ftp';
import NorthConnector from '../north-connector';

/** Whether the server may accept later what it refused: the 4xx replies are temporary, the 5xx ones are not (RFC 959) */
const isRefused = (error: unknown): boolean => error instanceof FTPError && error.code >= 500;

/**
 * Waits for the end of the TLS handshake of the data connection of an upload, with FTPS: an empty file has nothing to write,
 * and basic-ftp would close the connection during its handshake, which the server refuses
 */
const waitForTlsHandshake = async (client: FTPClient): Promise<void> => {
  const socket = client.ftp.dataSocket;
  if (socket instanceof tls.TLSSocket && !socket.getFinished()) {
    await once(socket, 'secureConnect');
  }
};

/**
 * Class NorthFTP - Write files in a folder of an FTP server, over plain FTP or FTPS (see `FTPConnection`)
 */
export default class NorthFTP extends NorthConnector<NorthFTPSettings> {
  private readonly connection: FTPConnection;

  constructor(configuration: NorthConnectorEntity<NorthFTPSettings>, cacheService: CacheService, certificateService: CertificateService) {
    super(configuration, cacheService);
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

  supportedTypes(): Array<string> {
    return ['file'];
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    const { host, port, remoteFolder } = this.connector.settings;
    let client: FTPClient;
    try {
      client = await this.connection.open();
    } catch (error: unknown) {
      throw new Error(`Access error on "${host}:${port}": ${getErrorMessage(error)}`);
    }
    try {
      const items = this.connection.describe(client);
      await client.cd(remoteFolder);
      return { items: [...items, { key: 'Remote Folder', value: remoteFolder }] };
    } catch (error: unknown) {
      throw new Error(`Access error on the remote folder "${remoteFolder}" of "${host}:${port}": ${getErrorMessage(error)}`);
    } finally {
      client.close();
    }
  }

  /**
   * Upload the file, on a connection of its own, under a temporary name: it only gets its name once complete, so that an
   * application reading the folder never takes a file cut by an error for a complete one. As long as the server can't be
   * reached, or can't store it for now, the content is kept and sent again; what the server refuses is retried as many times
   * as configured.
   */
  async handleContent(contentStream: Readable, cacheMetadata: CacheMetadata): Promise<void> {
    const { remoteFolder } = this.connector.settings;
    // The file is named by its transformer (see the filename of the file transformers), without the control characters, which
    // basic-ftp refuses whatever the attempt
    const filename = path.basename(cacheMetadata.contentFile).replace(/\p{Cc}/gu, '-');
    const temporaryName = `${filename}.tmp`;
    // The content may fail to open before its upload starts: its error is then thrown when it is read
    contentStream.on('error', () => undefined);
    let isUnreadable = false;
    const readContent = async function* () {
      let isEmpty = true;
      try {
        for await (const chunk of contentStream) {
          isEmpty = false;
          yield chunk;
        }
      } catch (error: unknown) {
        isUnreadable = true;
        throw error;
      }
      if (isEmpty) {
        await waitForTlsHandshake(client);
      }
    };

    let client: FTPClient;
    try {
      client = await this.connection.open();
    } catch (error: unknown) {
      throw new OIBusError(getErrorMessage(error), true);
    }
    try {
      await client.cd(remoteFolder);
      try {
        await client.uploadFrom(Readable.from(readContent(), { objectMode: false }), temporaryName);
        await this.rename(client, temporaryName, filename);
      } catch (error: unknown) {
        // As far as possible: it fails when the connection is lost, the next attempt then replaces the temporary file
        try {
          await client.remove(temporaryName);
        } catch {
          // the error of the upload is the one worth reporting
        }
        throw error;
      }
    } catch (error: unknown) {
      throw new OIBusError(getErrorMessage(error), !isUnreadable && !isRefused(error));
    } finally {
      client.close();
    }
    this.logger.debug(`File "${cacheMetadata.contentFile}" sent into "${remoteFolder}" remote folder as "${filename}"`);
  }

  /**
   * Give its name to a file uploaded, replacing the file which has it. Some servers only rename to a name which is free: the
   * previous file is then set aside, and only deleted once the new one has its name, so that a refusal never loses it.
   */
  private async rename(client: FTPClient, from: string, to: string): Promise<void> {
    let refusal: unknown;
    try {
      await client.rename(from, to);
      return;
    } catch (error: unknown) {
      if (!isRefused(error)) {
        throw error;
      }
      refusal = error;
    }

    // A name never used, as the server would also refuse the one of a file left by a previous attempt
    const previous = `${to}.${Date.now()}.tmp`;
    try {
      await client.rename(to, previous);
    } catch (error: unknown) {
      // There is no file to replace, or files can't be renamed: the first refusal is the one worth reporting
      throw isRefused(error) ? refusal : error;
    }
    try {
      await client.rename(from, to);
    } catch (error: unknown) {
      try {
        await client.rename(previous, to);
      } catch (restoreError: unknown) {
        this.logger.warn(`Previous file "${to}" left in the remote folder as "${previous}": ${getErrorMessage(restoreError)}`);
      }
      throw error;
    }
    try {
      await client.remove(previous);
    } catch (error: unknown) {
      this.logger.warn(`Previous file "${to}" replaced, but left in the remote folder as "${previous}": ${getErrorMessage(error)}`);
    }
  }
}
