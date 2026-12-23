import type { Readable } from 'node:stream';

import type { NorthInfluxDBSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';

import { OIBusError } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import type CertificateService from '../../service/certificate.service';
import type { ReqAuthOptions, ReqOptions, ReqResponse } from '../../service/http-request.utils';
import { HTTPRequest, readErrorBody, retryableHttpStatusCodes } from '../../service/http-request.utils';
import { toServerNotTrustedError } from '../../service/server-trust.utils';
import { getErrorMessage, streamToString } from '../../service/utils';
import { createInfluxDBServerTrust, getInfluxDBUrl } from '../../service/utils-influxdb';
import type { TlsServerTrust } from '../../service/utils-tls';
import NorthConnector from '../north-connector';
import { parseInfluxDBPoints, toLineProtocolBatches } from './line-protocol';

/**
 * Class NorthInfluxDB - Write points in InfluxDB, in line protocol: with the write endpoint of version 1, or the one of
 * version 2, which version 3 has too
 */
export default class NorthInfluxDB extends NorthConnector<NorthInfluxDBSettings> {
  /** The validation of the certificate of an `https://` server (see `TlsServerTrust`) */
  private readonly tlsServerTrust: TlsServerTrust;

  constructor(
    configuration: NorthConnectorEntity<NorthInfluxDBSettings>,
    cacheService: CacheService,
    certificateService: CertificateService
  ) {
    super(configuration, cacheService);
    this.tlsServerTrust = createInfluxDBServerTrust(
      () => this.connector.settings.connectionSettings,
      () => this.formServerIdentity,
      certificateService,
      this
    );
  }

  override async retrieveServerIdentity(): Promise<ServerIdentity | null> {
    return await this.tlsServerTrust.retrieveServerIdentity();
  }

  /** Whether the certificate the server presents validates (see `testConnectionWithServerIdentity`) */
  override getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.tlsServerTrust.status(presented);
  }

  supportedTypes(): Array<string> {
    return ['influxdb'];
  }

  /**
   * Test the connection with a write without any point: the versions 1 and 2 check the credentials, the database or bucket,
   * and the right to write in it. Version 3 creates the database on a write, even empty: only the credentials are checked.
   */
  async testConnection(): Promise<OIBusConnectionTestResult> {
    const { connectionSettings } = this.connector.settings;
    const url = getInfluxDBUrl(connectionSettings);
    let response: ReqResponse;
    try {
      response = connectionSettings.version === '3' ? await this.request('/ping', { method: 'GET' }) : await this.write('');
    } catch (error: unknown) {
      throw new Error(`Could not connect to InfluxDB v${connectionSettings.version} at ${url}. ${getErrorMessage(error)}`);
    }
    if (!response.ok) {
      throw new Error(
        `InfluxDB v${connectionSettings.version} at ${url} answered with status code ${response.statusCode}: ${await readErrorBody(response)}`
      );
    }
    // Drain the response body so undici can return the connection to its pool.
    await response.body.dump();
    const version = response.headers['x-influxdb-version'];
    return {
      items: [
        ...(version ? [{ key: 'Version', value: String(version) }] : []),
        { key: 'URL', value: url },
        connectionSettings.version === '2'
          ? { key: 'Bucket', value: connectionSettings.bucket! }
          : { key: 'Database', value: connectionSettings.database! }
      ]
    };
  }

  /**
   * Write the points of the content, in as many requests as needed. As long as the server can't be reached, or can't write
   * for now, the content is kept and sent again; points it refuses are retried as many times as configured. InfluxDB replaces
   * a point it already has: the ones written before an error are not duplicated by the next attempt.
   */
  async handleContent(contentStream: Readable, _cacheMetadata: CacheMetadata): Promise<void> {
    for (const batch of toLineProtocolBatches(parseInfluxDBPoints(await streamToString(contentStream)))) {
      let response: ReqResponse;
      try {
        response = await this.write(batch);
      } catch (error: unknown) {
        throw new OIBusError(
          `Failed to reach InfluxDB at ${getInfluxDBUrl(this.connector.settings.connectionSettings)}: ${getErrorMessage(error)}`,
          true
        );
      }
      if (!response.ok) {
        throw new OIBusError(
          `InfluxDB refused the points with status code ${response.statusCode}: ${await readErrorBody(response)}`,
          retryableHttpStatusCodes.includes(response.statusCode)
        );
      }
      // Drain the response body so undici can return the connection to its pool.
      await response.body.dump();
    }
  }

  private async write(lines: string): Promise<ReqResponse> {
    const { version, database, organisation, bucket } = this.connector.settings.connectionSettings;
    const options: ReqOptions = { method: 'POST', body: lines, headers: { 'content-type': 'text/plain; charset=utf-8' } };
    switch (version) {
      case '1':
        return await this.request('/write', { ...options, query: { db: database, precision: 'ms' } });
      case '2':
        return await this.request('/api/v2/write', { ...options, query: { org: organisation, bucket, precision: 'ms' } });
      case '3':
        return await this.request('/api/v2/write', { ...options, query: { bucket: database, precision: 'ms' } });
    }
  }

  /**
   * Sends a request to the server, validating its certificate: when it does not validate, the certificate the server
   * presents is kept as pending, for a user to review and trust it
   */
  private async request(endpoint: string, options: ReqOptions): Promise<ReqResponse> {
    const { connectionSettings, requestTimeout } = this.connector.settings;
    try {
      return await HTTPRequest(`${getInfluxDBUrl(connectionSettings)}${endpoint}`, {
        ...options,
        auth: this.getAuthorization(),
        timeout: requestTimeout,
        tls: this.tlsServerTrust.tls()
      });
    } catch (error: unknown) {
      if (await this.tlsServerTrust.refuseIfNotTrusted(error)) {
        throw toServerNotTrustedError(this, error);
      }
      throw error;
    }
  }

  private getAuthorization(): ReqAuthOptions | undefined {
    const { version, username, password, token } = this.connector.settings.connectionSettings;
    if (version === '1') {
      return username ? { type: 'basic', username, password } : undefined;
    }
    return token ? { type: 'bearer', token } : undefined;
  }
}
