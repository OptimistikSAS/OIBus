import https from 'node:https';
import type { Readable } from 'node:stream';

import type { PipelineOptions } from '@azure/core-rest-pipeline';
import { ClientSecretCredential, DefaultAzureCredential } from '@azure/identity';
import type { StoragePipelineOptions } from '@azure/storage-blob';
import { BlobServiceClient, StorageSharedKeyCredential } from '@azure/storage-blob';
import type { StoragePipelineOptions as DataLakePipelineOptions } from '@azure/storage-file-datalake';
import { DataLakeServiceClient, StorageSharedKeyCredential as DataLakeStorageSharedKeyCredential } from '@azure/storage-file-datalake';

import type { NorthAzureBlobSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';

import { OIBusError } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import type CertificateService from '../../service/certificate.service';
import { encryptionService } from '../../service/encryption.service';
import { createProxyAgent, toTlsProbeProxy } from '../../service/proxy.utils';
import { toServerNotTrustedError } from '../../service/server-trust.utils';
import { TlsServerTrust } from '../../service/utils-tls';
import NorthConnector from '../north-connector';

const TEST_FILE = 'oibus-azure-test.txt';
/** How long reading the certificate of the storage endpoint may take (see `TlsServerTrust`) */
const PROBE_TIMEOUT_MS = 15_000;

/** The URL of the storage endpoint of these settings: the custom URL, or the one of the account on Azure */
export const toStorageUrl = (settings: NorthAzureBlobSettings): string => {
  if (settings.useCustomUrl) {
    return `${settings.customUrl}`;
  }
  return settings.useADLS ? `https://${settings.account}.dfs.core.windows.net` : `https://${settings.account}.blob.core.windows.net`;
};

/**
 * The name of the storage account the access key signs the requests with. The form does not ask for it with a custom URL: it
 * is then the one of the URL, in the host of the Azure endpoints (`https://account.blob.core.windows.net`) or in the path
 * of the other ones (`http://host:10000/account`)
 */
const getAccountName = (settings: NorthAzureBlobSettings): string => {
  if (settings.account) {
    return settings.account;
  }
  const url = URL.parse(`${settings.customUrl}`);
  // `-secondary` and the other suffixes of the Azure hosts are not part of the name, made of letters and digits only
  const account = url?.hostname.match(/^([a-z0-9]+)(?:-[a-z0-9]+)?\.(?:.+\.)?(?:blob|dfs)\./)?.[1] ?? url?.pathname.split('/')[1];
  if (!account) {
    // Not the fault of a content: they all wait in the cache until the settings are fixed
    throw new OIBusError(
      `The access key needs the name of the storage account, which the custom URL "${settings.customUrl}" does not contain: ` +
        'use a URL such as "https://account.blob.core.windows.net" or "https://host/account"',
      true
    );
  }
  return account;
};

export default class NorthAzureBlob extends NorthConnector<NorthAzureBlobSettings> {
  private blobClient: BlobServiceClient | null = null;
  private dataLakeClient: DataLakeServiceClient | null = null;
  /** The agent the storage clients send their requests with: destroyed when the clients are replaced, or the connector stops */
  private agent: https.Agent | null = null;

  private readonly certificateService: CertificateService;

  /** The validation of the certificate of the storage endpoint (see `TlsServerTrust`) */
  private readonly tlsServerTrust: TlsServerTrust;

  constructor(connector: NorthConnectorEntity<NorthAzureBlobSettings>, cacheService: CacheService, certificateService: CertificateService) {
    super(connector, cacheService);
    this.certificateService = certificateService;
    this.tlsServerTrust = new TlsServerTrust(
      () => this.connector.settings,
      () => this.formServerIdentity,
      this.certificateService,
      () => {
        const url = toStorageUrl(this.connector.settings);
        if (!/^https:\/\//i.test(url)) {
          return null;
        }
        return {
          url,
          defaultPort: 443,
          proxy: toTlsProbeProxy(this.connector.settings.proxy, this.certificateService),
          timeoutMs: PROBE_TIMEOUT_MS
        };
      },
      (presented, status) => this.serverIdentityVerifier.refuse(presented, status)
    );
  }

  override async retrieveServerIdentity(): Promise<ServerIdentity | null> {
    return await this.tlsServerTrust.retrieveServerIdentity();
  }

  /** Whether the certificate the storage endpoint presents validates (see `testConnectionWithServerIdentity`) */
  getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.tlsServerTrust.status(presented);
  }

  /**
   * Runs the requests of the storage clients: when the certificate of the storage endpoint does not validate, the certificate
   * it presents is kept as pending, for a user to review and trust it
   */
  private async withServerTrust<T>(requests: () => Promise<T>): Promise<T> {
    try {
      return await requests();
    } catch (error: unknown) {
      if (await this.tlsServerTrust.refuseIfNotTrusted(error)) {
        throw toServerNotTrustedError(this, error);
      }
      throw error;
    }
  }

  supportedTypes(): Array<string> {
    return ['file'];
  }

  async start(): Promise<void> {
    await super.start();
    this.prepareConnection(this.connector.settings);
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    this.prepareConnection(this.connector.settings);
    return await this.withServerTrust(() => this.testStorage());
  }

  private async testStorage(): Promise<OIBusConnectionTestResult> {
    const blobPath = this.connector.settings.path ? `${this.connector.settings.path}/${TEST_FILE}` : TEST_FILE;

    let testSuccess;
    if (this.connector.settings.useADLS) {
      const fileSystemClient = this.dataLakeClient!.getFileSystemClient(this.connector.settings.container);
      const fileClient = fileSystemClient.getFileClient(blobPath);
      // created, or already there: the file exists. Its `exists()` is not asked, as the Data Lake client sends it to the blob
      // endpoint of the account (`.blob.` instead of `.dfs.`), which presents another certificate than the one validated
      await fileClient.createIfNotExists();
      testSuccess = true;
      try {
        await fileClient.delete();
      } catch (error: unknown) {
        this.logger.error(`Could not delete file "${blobPath}": ${(error as Error).message}`);
      }
    } else {
      const blockBlobClient = this.blobClient!.getContainerClient(this.connector.settings.container).getBlockBlobClient(blobPath);
      await blockBlobClient.upload('', 0);
      testSuccess = await blockBlobClient.exists();
      try {
        await blockBlobClient.deleteIfExists();
      } catch (error: unknown) {
        this.logger.error(`Could not delete file "${blobPath}": ${(error as Error).message}`);
      }
    }
    if (!testSuccess) {
      throw new Error(`Container ${this.connector.settings.container} and path "${blobPath}" does not exist`);
    }
    return {
      items: [
        { key: 'Account', value: this.connector.settings.account ?? '' },
        { key: 'Container', value: this.connector.settings.container },
        { key: 'Storage Type', value: this.connector.settings.useADLS ? 'Azure Data Lake Storage' : 'Azure Blob Storage' }
      ]
    };
  }

  prepareConnection(settings: NorthAzureBlobSettings): void {
    // The same instance is started again with the new settings: if they are refused, nothing must be sent to the previous storage
    this.blobClient = null;
    this.dataLakeClient = null;
    this.logger.info(
      `Connecting to ${settings.useADLS ? 'Azure Data Lake Storage' : 'Azure Blob Storage'} for the account ${settings.account} and the container ${settings.container} using ${settings.authentication} authentication`
    );
    const url = toStorageUrl(settings);
    // The storage clients hand their options to the pipeline of @azure/core-rest-pipeline, which sends every request with
    // its `agent` (its proxy policy then leaves the request as it is): the agent connects to the proxy as its settings tell,
    // and forwards the requests to an http:// storage (a custom URL) as the proxy policy did, rather than tunnelling them.
    // The certificate of an https:// storage is validated as the settings tell (see `TlsServerTrust`), without TLS session
    // resumption: a resumed session would skip the check of the certificate
    // Nor is a connection kept open from one request to the next: a request sent on it would skip the check of the
    // certificates revoked in the store since it was opened
    const serverTls = /^https:\/\//i.test(url) ? this.tlsServerTrust.tls() : null;
    this.destroyAgent();
    this.agent =
      createProxyAgent(settings.proxy, this.certificateService, /^http:\/\//i.test(url) ? 'http' : 'https', serverTls) ??
      (serverTls ? new https.Agent({ ...serverTls, maxCachedSessions: 0 }) : null);
    const proxyOptions: StoragePipelineOptions & DataLakePipelineOptions & Pick<PipelineOptions, 'agent'> = this.agent
      ? { agent: this.agent }
      : {};
    switch (settings.authentication) {
      case 'sas-token':
        const decryptedToken = encryptionService.decryptText(settings.sasToken!);
        if (settings.useADLS) {
          this.dataLakeClient = new DataLakeServiceClient(`${url}?${decryptedToken}`, undefined, proxyOptions);
        } else {
          this.blobClient = new BlobServiceClient(`${url}?${decryptedToken}`, undefined, proxyOptions);
        }
        break;
      case 'access-key':
        const decryptedAccessKey = encryptionService.decryptText(settings.accessKey!);
        if (settings.useADLS) {
          const dataLakeSharedKeyCredential = new DataLakeStorageSharedKeyCredential(getAccountName(settings), decryptedAccessKey);
          this.dataLakeClient = new DataLakeServiceClient(url, dataLakeSharedKeyCredential, proxyOptions);
        } else {
          const blobSharedKeyCredential = new StorageSharedKeyCredential(getAccountName(settings), decryptedAccessKey);
          this.blobClient = new BlobServiceClient(url, blobSharedKeyCredential, proxyOptions);
        }
        break;
      case 'aad':
        const clientSecretCredential = new ClientSecretCredential(
          settings.tenantId!,
          settings.clientId!,
          encryptionService.decryptText(settings.clientSecret!)
        );
        if (settings.useADLS) {
          this.dataLakeClient = new DataLakeServiceClient(url, clientSecretCredential, proxyOptions);
        } else {
          this.blobClient = new BlobServiceClient(url, clientSecretCredential, proxyOptions);
        }
        break;
      case 'external':
        const externalAzureCredential = new DefaultAzureCredential();
        if (settings.useADLS) {
          this.dataLakeClient = new DataLakeServiceClient(url, externalAzureCredential, proxyOptions);
        } else {
          this.blobClient = new BlobServiceClient(url, externalAzureCredential, proxyOptions);
        }
        break;
    }
  }

  override async stop(): Promise<void> {
    await super.stop();
    this.destroyAgent();
  }

  private destroyAgent(): void {
    this.agent?.destroy();
    this.agent = null;
  }

  /**
   * Handle the file by uploading it to Azure Blob Storage.
   */
  async handleContent(contentStream: Readable, cacheMetadata: CacheMetadata): Promise<void> {
    await this.withServerTrust(() => this.upload(contentStream, cacheMetadata));
  }

  private async upload(contentStream: Readable, cacheMetadata: CacheMetadata): Promise<void> {
    if (!this.blobClient && !this.dataLakeClient) {
      // The settings were refused when the connector started: tell why
      this.prepareConnection(this.connector.settings);
    }
    const container = this.connector.settings.container;
    const blobPath = this.connector.settings.path ? `${this.connector.settings.path}/` : '';
    this.logger.info(
      `Uploading file "${cacheMetadata.contentFile}" to ${this.connector.settings.useADLS ? 'Azure Data Lake Storage' : 'Azure Blob Storage'}  for container ${container} and path ${blobPath}.`
    );
    const blobName = `${blobPath}${cacheMetadata.contentFile}`;

    if (this.connector.settings.useADLS) {
      const fileSystemClient = this.dataLakeClient!.getFileSystemClient(container);
      const fileClient = fileSystemClient.getFileClient(blobName);
      let requestId = (await fileClient.createIfNotExists()).requestId;
      if (cacheMetadata.contentSize !== 0) {
        await fileClient.append(contentStream, 0, cacheMetadata.contentSize);
        requestId = (await fileClient.flush(cacheMetadata.contentSize)).requestId;
      }
      this.logger.info(`Uploaded successfully "${blobName}" to Azure Data Lake Storage with requestId: ${requestId}`);
    } else {
      const blockBlobClient = this.blobClient!.getContainerClient(container).getBlockBlobClient(blobName);
      const uploadBlobResponse = await blockBlobClient.upload(contentStream, cacheMetadata.contentSize);
      this.logger.info(`Uploaded successfully "${blobName}" to Azure Blob Storage with requestId: ${uploadBlobResponse.requestId}`);
    }
  }
}
