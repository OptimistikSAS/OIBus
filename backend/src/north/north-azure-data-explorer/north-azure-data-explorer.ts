import { ReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import type { Readable } from 'node:stream';

import type { TokenCredential } from '@azure/identity';
import { ClientCertificateCredential, ClientSecretCredential, DefaultAzureCredential } from '@azure/identity';
import { Client, KustoConnectionStringBuilder } from 'azure-kusto-data';
import type { DataFormat } from 'azure-kusto-ingest';
import { dataFormatMappingKind, IngestClient, IngestionProperties } from 'azure-kusto-ingest';
import type { HttpsProxyAgent } from 'https-proxy-agent';

import type { NorthAzureDataExplorerSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';

import { AZURE_CERTIFICATE_KEY_TYPES } from '../../model/certificate.model';
import { OIBusError } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import type CertificateService from '../../service/certificate.service';
import { encryptionService } from '../../service/encryption.service';
import { createProxyAgent } from '../../service/proxy.utils';
import { explainExpiredCertificates } from '../../service/server-trust.utils';
import { getErrorMessage } from '../../service/utils';
import NorthConnector from '../north-connector';

// Excludes `'`, `[`, `]` and whitespace, which is what makes the bracket-quoted interpolation in
// `testConnection` (`.show table ['<table>'] cslschema`) safe: none of those characters can appear
// in a validated name, so it cannot break out of the bracket-quoted identifier.
const TABLE_NAME_REGEX = /^[A-Za-z0-9_.-]+$/;

export default class NorthAzureDataExplorer extends NorthConnector<NorthAzureDataExplorerSettings> {
  private kustoClient: Client | null = null;
  private ingestClient: IngestClient | null = null;

  private readonly certificateService: CertificateService;

  constructor(
    connector: NorthConnectorEntity<NorthAzureDataExplorerSettings>,
    cacheService: CacheService,
    certificateService: CertificateService
  ) {
    super(connector, cacheService);
    this.certificateService = certificateService;
  }

  supportedTypes(): Array<string> {
    return ['file'];
  }

  override async start(): Promise<void> {
    await super.start();
    this.prepareConnection(this.connector.settings);
  }

  prepareConnection(settings: NorthAzureDataExplorerSettings): void {
    this.logger.info(`Connecting to Azure Data Explorer cluster ${settings.clusterUrl} using ${settings.authentication} authentication`);

    const proxyAgent = this.buildProxyAgent(settings);
    const credential = this.buildCredential(settings, proxyAgent);

    // Two separate connection string builders: IngestClient's autoCorrectEndpoint rewrites `dataSource` in place to
    // the `ingest-` DM endpoint, which would otherwise leave the management client pointing at the wrong host.
    const kustoKcsb = KustoConnectionStringBuilder.withTokenCredential(settings.clusterUrl, credential);
    this.kustoClient = new Client(kustoKcsb);

    const ingestKcsb = KustoConnectionStringBuilder.withTokenCredential(settings.clusterUrl, credential);
    this.ingestClient = new IngestClient(ingestKcsb, this.buildIngestionProperties());

    if (proxyAgent) {
      this.applyProxyAgent(proxyAgent);
    }
  }

  /**
   * The agent sending the requests through the proxy (see `createProxyAgent`), covering them end to end: installed on the
   * Kusto SDK's axios instances (management/query/DM calls), and given to the `@azure/identity` credentials, whose
   * `getToken()` calls use their own `@azure/core-rest-pipeline` HTTP stack and would otherwise bypass it, leaving the
   * token request to Entra ID (`login.microsoftonline.com`) unproxied.
   */
  private buildProxyAgent(settings: NorthAzureDataExplorerSettings): HttpsProxyAgent<string> | undefined {
    const agent = createProxyAgent(settings.proxy, this.certificateService);
    if (agent) {
      // Only the host is logged: the authenticated URL carries the decrypted proxy password.
      this.logger.info(
        `Using proxy ${agent.proxy.host} for Azure Data Explorer calls and Entra ID token acquisition. Note that queued ingestion ` +
          `uploads the payload through the Azure Storage SDK, which does not honour this proxy: set HTTPS_PROXY at the OS ` +
          `level if those uploads must be proxied too.`
      );
    }
    return agent;
  }

  /**
   * The Kusto SDK exposes no proxy option, but its underlying axios instances are reachable, so the agent can be
   * installed on both control-plane clients (management commands and ingestion resource discovery). `proxy: false`
   * stops axios from applying its own environment-based proxying on top of the agent.
   */
  private applyProxyAgent(agent: HttpsProxyAgent<string>): void {
    for (const client of [this.kustoClient, this.ingestClient?.resourceManager.kustoClient]) {
      if (client) {
        client.axiosInstance.defaults.httpsAgent = agent;
        client.axiosInstance.defaults.proxy = false;
      }
    }
  }

  private buildCredential(settings: NorthAzureDataExplorerSettings, agent?: HttpsProxyAgent<string>): TokenCredential {
    switch (settings.authentication) {
      case 'aad-app-secret': {
        const clientSecret = encryptionService.decryptText(settings.clientSecret!);
        return agent
          ? new ClientSecretCredential(settings.tenantId!, settings.clientId!, clientSecret, { agent })
          : new ClientSecretCredential(settings.tenantId!, settings.clientId!, clientSecret);
      }
      case 'aad-app-certificate': {
        const { certificate, privateKey } = this.certificateService.getKeyPair(
          settings.certificateId!,
          'client-authentication',
          AZURE_CERTIFICATE_KEY_TYPES
        );
        const configuration = { certificate: `${certificate}\n${privateKey}` };
        return agent
          ? new ClientCertificateCredential(settings.tenantId!, settings.clientId!, configuration, { agent })
          : new ClientCertificateCredential(settings.tenantId!, settings.clientId!, configuration);
      }
      case 'managed-identity':
        return agent ? new DefaultAzureCredential({ agent }) : new DefaultAzureCredential();
    }
  }

  private buildIngestionProperties(): IngestionProperties {
    const settings = this.connector.settings;
    return new IngestionProperties({
      database: settings.database,
      table: settings.table,
      format: settings.dataFormat as DataFormat,
      ...(settings.ingestionMappingName
        ? {
            ingestionMappingReference: settings.ingestionMappingName,
            ingestionMappingKind: dataFormatMappingKind(settings.dataFormat as DataFormat)
          }
        : {})
    });
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    const table = this.connector.settings.table;
    if (!TABLE_NAME_REGEX.test(table)) {
      throw new Error(`Invalid table name "${table}"`);
    }

    this.prepareConnection(this.connector.settings);

    try {
      // Bracket-quoted so identifiers containing `-` or `.` (valid in Azure Data Explorer table names) are parsed
      // as a single identifier by KQL instead of e.g. being read as a subtraction. Safe because TABLE_NAME_REGEX
      // has already rejected `'`, `[`, `]` and whitespace.
      await this.kustoClient!.executeMgmt(this.connector.settings.database, `.show table ['${table}'] cslschema`);
    } catch (error: unknown) {
      throw new Error(`Error testing Azure Data Explorer connection: ${getErrorMessage(this.toConnectionError(error))}`);
    } finally {
      // Client.close()/IngestClient.close() only cancel in-flight requests via an axios CancelToken; they do not
      // destroy the underlying keep-alive HTTP agents. Closing here is still the convention followed by the other
      // connectors' testConnection, and it cancels any request left in flight from this throwaway connection.
      this.closeClients();
    }

    return {
      items: [
        { key: 'Cluster', value: this.connector.settings.clusterUrl },
        { key: 'Database', value: this.connector.settings.database },
        { key: 'Table', value: this.connector.settings.table },
        { key: 'Data format', value: this.connector.settings.dataFormat }
      ]
    };
  }

  /**
   * Queue the file for ingestion. Azure Data Explorer does not check its data at this time: a failure comes from the
   * connection, the authentication (an expired certificate or secret...) or the service, so the content is kept and sent again
   * until it works. Not when its file cannot be sent, whatever the attempt: it can't be read, or it is empty.
   */
  async handleContent(contentStream: Readable, cacheMetadata: CacheMetadata): Promise<void> {
    const database = this.connector.settings.database;
    const table = this.connector.settings.table;
    // Ingested from its file: raw files are always sent alone, as their content file
    if (!(contentStream instanceof ReadStream)) {
      throw new OIBusError('Azure Data Explorer ingests files only', false);
    }
    const filePath = contentStream.path as string;
    this.logger.info(`Ingesting file "${cacheMetadata.contentFile}" (${cacheMetadata.contentSize} bytes) into ${database}.${table}`);
    try {
      await this.ingestClient!.ingestFromFile(filePath, this.buildIngestionProperties());
    } catch (error: unknown) {
      throw new OIBusError(getErrorMessage(this.toConnectionError(error)), await this.isSendable(filePath));
    }
    // Queued ingestion is asynchronous: Azure Data Explorer has accepted the batch, but the rows
    // only become queryable after its own batching latency.
    this.logger.info(`File "${cacheMetadata.contentFile}" queued for ingestion into ${database}.${table}`);
  }

  /** The error of a request, telling when the certificate OIBus authenticates with has expired: the Kusto client may not */
  private toConnectionError(error: unknown): unknown {
    const { authentication, certificateId } = this.connector.settings;
    return explainExpiredCertificates(error, [authentication === 'aad-app-certificate' ? certificateId : null], this.certificateService);
  }

  private async isSendable(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath, fs.constants.R_OK);
      return (await fs.stat(filePath)).size > 0;
    } catch {
      return false;
    }
  }

  private closeClients(): void {
    try {
      this.ingestClient?.close();
    } catch (error: unknown) {
      this.logger.error(`Error closing Azure Data Explorer ingest client: ${(error as Error).message}`);
    }
    try {
      this.kustoClient?.close();
    } catch (error: unknown) {
      this.logger.error(`Error closing Azure Data Explorer kusto client: ${(error as Error).message}`);
    }
    this.ingestClient = null;
    this.kustoClient = null;
  }

  override async disconnect(): Promise<void> {
    this.closeClients();
    await super.disconnect();
  }
}
