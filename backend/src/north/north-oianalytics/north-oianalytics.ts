import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream';
import zlib from 'node:zlib';

import type { NorthOIAnalyticsSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';

import { OIBusError } from '../../model/engine.model';
import type { ILogger } from '../../model/logger.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type OIAnalyticsRegistrationRepository from '../../repository/config/oianalytics-registration.repository';
import type CacheService from '../../service/cache/cache.service';
import type CertificateService from '../../service/certificate.service';
import type { ReqOptions, ReqResponse } from '../../service/http-request.utils';
import { HTTPRequest, readErrorBody, retryableHttpStatusCodes } from '../../service/http-request.utils';
import { toServerNotTrustedError } from '../../service/server-trust.utils';
import { getErrorMessage } from '../../service/utils';
import { createMultipartFile } from '../../service/utils-multipart';
import {
  buildHttpOptions,
  getHost,
  getOIAnalyticsProbeTarget,
  getOIAnalyticsTlsSettings,
  getUrl,
  testOIAnalyticsConnection,
  toRegistrationNotTrustedError
} from '../../service/utils-oianalytics';
import { type TlsProbeTarget, TlsServerTrust } from '../../service/utils-tls';
import NorthConnector from '../north-connector';

/**
 * Pipe `source` into a freshly created gzip Transform and return it, wired through
 * `pipeline()` (not a raw `.pipe()`) so that if either stream errors or is destroyed by
 * whatever consumes the returned Transform (e.g. undici aborting the request), the other
 * one is torn down too — a raw `.pipe()` here leaves the gzip stream (and its native zlib
 * buffer) dangling whenever the failure originates on the other side of the pipe.
 */
function gzipStream(source: Readable, logger: ILogger, level?: number): zlib.Gzip {
  const gzip = zlib.createGzip(level === undefined ? undefined : { level });
  pipeline(source, gzip, error => {
    if (error) {
      logger.error(`Error while compressing stream: ${getErrorMessage(error)}`);
    }
  });
  return gzip;
}

/**
 * Class NorthOIAnalytics - Send files to a POST Multipart HTTP request and values as JSON payload
 * OIAnalytics endpoints are set in this connector
 */
export default class NorthOIAnalytics extends NorthConnector<NorthOIAnalyticsSettings> {
  private readonly certificateService: CertificateService;
  private readonly oIAnalyticsRegistrationRepository: OIAnalyticsRegistrationRepository;

  constructor(
    connector: NorthConnectorEntity<NorthOIAnalyticsSettings>,
    cacheService: CacheService,
    certificateService: CertificateService,
    oIAnalyticsRegistrationRepository: OIAnalyticsRegistrationRepository
  ) {
    super(connector, cacheService);
    this.certificateService = certificateService;
    this.oIAnalyticsRegistrationRepository = oIAnalyticsRegistrationRepository;
    this.tlsServerTrust = new TlsServerTrust(
      () =>
        getOIAnalyticsTlsSettings(
          this.connector.settings.useOiaModule,
          this.oIAnalyticsRegistrationRepository.get()!,
          this.connector.settings.specificSettings
        ),
      () => (this.connector.settings.useOiaModule ? null : this.formServerIdentity),
      this.certificateService,
      () => (this.connector.settings.useOiaModule ? null : this.getProbeTarget(false)),
      (presented, status) => this.serverIdentityVerifier.refuse(presented, status)
    );
  }

  /**
   * The validation of the certificate of OIAnalytics (see `TlsServerTrust`): as the registration of OIBus validates it when
   * the connector uses it (the identity of OIAnalytics is then reviewed from the registration), or as its specific settings do
   */
  private readonly tlsServerTrust: TlsServerTrust;

  /** Where the certificate of OIAnalytics is read, for the registration of OIBus or for the specific settings */
  private getProbeTarget(useOIAnalyticsRegistration: boolean): TlsProbeTarget | null {
    return getOIAnalyticsProbeTarget(
      useOIAnalyticsRegistration,
      this.oIAnalyticsRegistrationRepository.get()!,
      this.connector.settings.specificSettings,
      this.connector.settings.timeout * 1000,
      this.certificateService
    );
  }

  override async retrieveServerIdentity(): Promise<ServerIdentity | null> {
    return await this.tlsServerTrust.retrieveServerIdentity();
  }

  /** Whether the certificate OIAnalytics presents validates (see `testConnectionWithServerIdentity`) */
  getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.tlsServerTrust.status(presented);
  }

  /**
   * Sends a request to OIAnalytics, validating its certificate: when it does not validate, the certificate OIAnalytics
   * presents is kept as pending, for a user to review and trust it (from the registration, when the connector uses it)
   */
  private async request(url: URL, options: ReqOptions): Promise<ReqResponse> {
    try {
      return await HTTPRequest(url, { ...options, tls: this.tlsServerTrust.tls() });
    } catch (error: unknown) {
      if (this.connector.settings.useOiaModule) {
        await this.tlsServerTrust.findValidityError(error, this.getProbeTarget(true));
        throw toRegistrationNotTrustedError(error);
      }
      if (await this.tlsServerTrust.refuseIfNotTrusted(error)) {
        throw toServerNotTrustedError(this, error);
      }
      throw error;
    }
  }

  supportedTypes(): Array<string> {
    return ['file', 'oianalytics'];
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    const registrationSettings = this.oIAnalyticsRegistrationRepository.get()!;
    await testOIAnalyticsConnection(
      this.connector.settings.useOiaModule,
      registrationSettings,
      this.connector.settings.specificSettings,
      (url, options) => this.request(url, options),
      false,
      this.certificateService
    );
    return { items: [] };
  }

  handleContent(contentStream: Readable, cacheMetadata: CacheMetadata): Promise<void> {
    switch (cacheMetadata.contentType) {
      case 'file':
        return this.handleFile(contentStream, cacheMetadata);

      case 'oianalytics':
        return this.handleValues(contentStream, cacheMetadata);

      default:
        return Promise.resolve();
    }
  }

  /**
   * Send time values to OIAnalytics: the `oianalytics` content is in the compact format `{ timestamps, values, references }`
   * of its `/time-values/compact` endpoints, and is streamed as is.
   */
  async handleValues(contentStream: Readable, cacheMetadata: CacheMetadata): Promise<void> {
    const registrationSettings = this.oIAnalyticsRegistrationRepository.get()!;
    const httpOptions = await buildHttpOptions(
      'POST',
      this.connector.settings.useOiaModule,
      registrationSettings,
      this.connector.settings.specificSettings,
      this.connector.settings.timeout * 1000,
      this.certificateService
    );
    (httpOptions.headers! as Record<string, string>)['Content-Type'] = 'application/json';
    const endpoint = this.connector.settings.compress
      ? '/api/oianalytics/oibus/time-values/compact/compressed'
      : '/api/oianalytics/oibus/time-values/compact';
    const url = getUrl(
      endpoint,
      getHost(this.connector.settings.useOiaModule, registrationSettings, this.connector.settings.specificSettings),
      { useApiGateway: registrationSettings.useApiGateway, apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint }
    );
    addDataSourceParams(url, cacheMetadata);
    // Stream the body directly (or through async gzip) instead of gzipping synchronously on the event loop.
    httpOptions.body = this.connector.settings.compress ? gzipStream(contentStream, this.logger) : contentStream;

    let response: ReqResponse;
    try {
      response = await this.request(url, httpOptions);
    } catch (fetchError) {
      throw new OIBusError(`Fail to reach values endpoint ${url}. ${fetchError}`, true);
    }

    if (!response.ok) {
      throw new OIBusError(
        `Error ${response.statusCode}: ${await readErrorBody(response)}`,
        retryableHttpStatusCodes.includes(response.statusCode)
      );
    }
    // Drain the response body so undici can return the connection to its pool.
    await response.body.dump();
  }

  async handleFile(contentStream: Readable, cacheMetadata: CacheMetadata): Promise<void> {
    const compress = this.connector.settings.compress && !cacheMetadata.contentFile.endsWith('.gz');
    const readStream = compress ? gzipStream(contentStream, this.logger, 9) : contentStream;
    const filename = compress ? `${cacheMetadata.contentFile}.gz` : cacheMetadata.contentFile;

    const registrationSettings = this.oIAnalyticsRegistrationRepository.get()!;
    const httpOptions = await buildHttpOptions(
      'POST',
      this.connector.settings.useOiaModule,
      registrationSettings,
      this.connector.settings.specificSettings,
      this.connector.settings.timeout * 1000,
      this.certificateService
    );
    const url = getUrl(
      '/api/oianalytics/oibus/file',
      getHost(this.connector.settings.useOiaModule, registrationSettings, this.connector.settings.specificSettings),
      { useApiGateway: registrationSettings.useApiGateway, apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint }
    );
    addDataSourceParams(url, cacheMetadata);
    const multipart = createMultipartFile(filename, readStream);
    httpOptions.body = multipart.body;
    httpOptions.headers = { ...httpOptions.headers, 'content-type': multipart.contentType };
    let response: ReqResponse;
    try {
      response = await this.request(url, httpOptions);
    } catch (fetchError) {
      throw new OIBusError(`Fail to reach file endpoint ${url}. ${fetchError}`, true);
    }

    if (!response.ok) {
      throw new OIBusError(
        `Error ${response.statusCode}: ${await readErrorBody(response)}`,
        retryableHttpStatusCodes.includes(response.statusCode)
      );
    }
    await response.body.dump();
  }
}

/**
 * Tell OIAnalytics which data source (south connector) the content comes from, so it can track the last communication
 * of each south connector. Content is never merged across data sources (see `CacheService.compactQueue`).
 */
const addDataSourceParams = (url: URL, cacheMetadata: CacheMetadata): void => {
  if (cacheMetadata.dataSource) {
    url.searchParams.set('dataSourceId', cacheMetadata.dataSource.id);
    url.searchParams.set('dataSourceName', cacheMetadata.dataSource.name);
  }
};
