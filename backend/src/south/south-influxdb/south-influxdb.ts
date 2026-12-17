import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

import { credentials as grpcCredentials } from '@grpc/grpc-js';
import { InfluxDB } from '@influxdata/influxdb-client';
import { InfluxDBClient } from '@influxdata/influxdb3-client';
import { InfluxDB as InfluxDBv1 } from 'influx';
import { DateTime } from 'luxon';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type { Instant } from '../../../shared/model/common/types';
import type {
  SouthInfluxDBItemSettings,
  SouthInfluxDBSettings,
  SouthItemSettings
} from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';
import type { SouthConnectorItemQueryResult, SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import { encryptionService } from '../../service/encryption.service';
import { toServerNotTrustedError } from '../../service/server-trust.utils';
import type { QueryTimeVariablesUsage } from '../../service/utils';
import { getErrorMessage, getQueryTimeVariablesUsage, logQuery, workUnitLogCtx } from '../../service/utils';
import { TlsServerTrust, type TlsTrust } from '../../service/utils-tls';
import SouthConnector from '../south-connector';
import type { SouthHistoryQuery } from '../south-interface';

// Upper bound of maxParallelRun, as in the manifest.
const MAX_PARALLEL_RUN_CEILING = 8;

// Time given to the server to present its certificate, as long as the ping of the v1 connection test
const PROBE_TIMEOUT_MS = 5000;

/**
 * The HTTP agent of the requests of the v1 and v2 clients to an `https://` server, validating its certificate with the trust
 * of the connector. No TLS session is resumed: Node.js would not check the certificate of a resumed session again, and a
 * certificate revoked in the store since would still be accepted.
 */
const toHttpsAgent = (trust: TlsTrust): https.Agent => new https.Agent({ ...trust, maxCachedSessions: 0 });

/**
 * Builds the v3 client so that its queries validate the certificate of the server with the trust of the connector: the
 * client creates the credentials of its gRPC channel itself, with the standard validation (`credentials.createSsl()` of
 * `@grpc/grpc-js`, called while it is built, for an `https://` server). They are swapped for credentials validating with
 * this trust while the client is built.
 */
const withGrpcTlsTrust = <T>(trust: TlsTrust, build: () => T): T => {
  const createSsl = grpcCredentials.createSsl;
  const secureContext = tls.createSecureContext({ ca: trust.ca, allowPartialTrustChain: trust.allowPartialTrustChain });
  let swapped = false;
  const createSslWithTrust = () => {
    swapped = true;
    return grpcCredentials.createFromSecureContext(secureContext, { checkServerIdentity: trust.checkServerIdentity });
  };
  Object.assign(grpcCredentials, { createSsl: createSslWithTrust });
  let client: T;
  try {
    client = build();
  } finally {
    Object.assign(grpcCredentials, { createSsl });
  }
  // the client may create its credentials with another copy of @grpc/grpc-js than the one swapped here, or later than when
  // built: it would then validate the certificate of the server without the trust of the connector
  if (!swapped) {
    throw new Error(
      'The InfluxDB 3 client did not create its TLS credentials as expected: the certificate of the server cannot be validated'
    );
  }
  return client;
};

/**
 * How long after a probe of the certificate of the server (see `toConnectionError`) the next query failing without its cause
 * probes it again: a server down fails every query, which would each wait for a probe
 */
const PROBE_INTERVAL_MS = 60_000;

/**
 * Whether a v3 query failed because its server is unavailable: gRPC reports a TLS connection refusing the certificate of the
 * server so, without the error of the handshake
 */
const isUnavailableGrpcError = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'UNAVAILABLE';

export default class SouthInfluxDB extends SouthConnector<SouthInfluxDBSettings, SouthInfluxDBItemSettings> implements SouthHistoryQuery {
  // InfluxDB v3 client shared by the queries while the connector runs: the queries run concurrently over its single
  // HTTP/2 connection (gRPC). Null when the connector is not running: the queries of a test then use their own client.
  private v3Client: InfluxDBClient | null = null;
  private v3ClientEnabled = false;

  constructor(
    connector: SouthConnectorEntity<SouthInfluxDBSettings, SouthInfluxDBItemSettings>,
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
        certificateValidation: this.connector.settings.connectionSettings.certificateValidation ?? 'standard',
        trustedCertificateId: this.connector.settings.connectionSettings.trustedCertificateId
      }),
      () => this.formServerIdentity,
      certificateService,
      () => {
        const url = this.getHttpsUrl();
        return url ? { url, defaultPort: 443, proxy: null, timeoutMs: PROBE_TIMEOUT_MS } : null;
      },
      (presented, status) => this.serverIdentityVerifier.refuse(presented, status)
    );
  }

  /** The validation of the certificate of an `https://` server (see `TlsServerTrust`) */
  private readonly tlsServerTrust: TlsServerTrust;

  override async retrieveServerIdentity(): Promise<ServerIdentity | null> {
    return await this.tlsServerTrust.retrieveServerIdentity();
  }

  /** Whether the certificate the server presents validates (see `testConnectionWithServerIdentity`) */
  getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.tlsServerTrust.status(presented);
  }

  /** The URL of the server when it is reached over TLS, `null` otherwise: the host, port and protocol of v1, the URL of v2 and v3 */
  private getHttpsUrl(): string | null {
    const { version, host, port, protocol, url } = this.connector.settings.connectionSettings;
    if (version === '1') {
      return protocol === 'https' ? `https://${net.isIPv6(host!) ? `[${host}]` : host}:${port}` : null;
    }
    return url && /^https:\/\//i.test(url) ? url : null;
  }

  /**
   * The error of a request: when the certificate of the server does not validate, the certificate it presents is kept as
   * pending, for a user to review and trust it, and the error tells how to. When the client does not tell why the request
   * failed (`causeUnknown`, see also `isUnavailableGrpcError`), the certificate the server presents tells whether it was
   * refused.
   */
  private async toConnectionError(error: unknown, causeUnknown = isUnavailableGrpcError(error)): Promise<unknown> {
    if (await this.tlsServerTrust.refuseIfNotTrusted(error)) {
      return toServerNotTrustedError(this, error);
    }
    if (!causeUnknown || !this.getHttpsUrl() || Date.now() - this.lastUnknownCauseProbe < PROBE_INTERVAL_MS) {
      return error;
    }
    this.lastUnknownCauseProbe = Date.now();
    if (await this.tlsServerTrust.refuseIfServerNotTrusted()) {
      return toServerNotTrustedError(this, error);
    }
    return error;
  }

  /** When the certificate of the server was last probed after a failure without its cause (see `PROBE_INTERVAL_MS`) */
  private lastUnknownCauseProbe = Number.NEGATIVE_INFINITY;

  override async connect(): Promise<void> {
    this.v3ClientEnabled = true;
    await super.connect();
  }

  override async disconnect(): Promise<void> {
    this.v3ClientEnabled = false;
    const client = this.v3Client;
    this.v3Client = null;
    if (client) {
      await client.close();
    }
    await super.disconnect();
  }

  /** The v1 and v2 queries are independent HTTP requests, the v3 ones share a client (see queryDataV3). */
  protected override getMaxParallelRun(): number {
    return Math.max(1, Math.min(this.connector.settings.maxParallelRun, MAX_PARALLEL_RUN_CEILING));
  }

  override testConnection(): Promise<OIBusConnectionTestResult> {
    const { version } = this.connector.settings.connectionSettings;
    switch (version) {
      case '1':
        return this.testConnectionV1();
      case '2':
        return this.testConnectionV2();
      case '3':
        return this.testConnectionV3();
      default:
        return Promise.reject(new Error(`Unsupported InfluxDB version: ${version as string}`));
    }
  }

  private async testConnectionV1(): Promise<OIBusConnectionTestResult> {
    const { host, port, database, username, password: encryptedPassword } = this.connector.settings.connectionSettings;
    const password = encryptedPassword ? encryptionService.decryptText(encryptedPassword) : undefined;

    const client = new InfluxDBv1({
      host: host!,
      port: port!,
      database: database!,
      username: username ?? undefined,
      password: password ?? undefined,
      protocol: this.connector.settings.connectionSettings.protocol ?? 'http',
      options: this.getV1RequestOptions()
    });

    let pingResults: Awaited<ReturnType<typeof client.ping>>;
    try {
      pingResults = await client.ping(5000);
    } catch (error: unknown) {
      throw new Error(`Could not connect to InfluxDB v1 at ${host}:${port}. ${getErrorMessage(await this.toConnectionError(error))}`);
    }

    const online = pingResults.find(p => p.online);
    if (!online) {
      // the ping reports a failed request as a host offline, without the error of the request
      throw await this.toConnectionError(new Error(`InfluxDB v1 at ${host}:${port} is not responding`), true);
    }

    const items: Array<{ key: string; value: string }> = [{ key: 'Host', value: `${host}:${port}` }];
    const version = online.version;
    if (version) {
      items.unshift({ key: 'Version', value: String(version) });
    }

    return { items };
  }

  private async testConnectionV2(): Promise<OIBusConnectionTestResult> {
    const { url, organisation, token: encryptedToken } = this.connector.settings.connectionSettings;
    const token = encryptedToken ? encryptionService.decryptText(encryptedToken) : '';

    const client = this.createV2Client(token);
    const queryApi = client.getQueryApi(organisation!);

    let rowCount = 0;
    try {
      await new Promise<void>((resolve, reject) => {
        queryApi.queryRows('buckets()', {
          next: () => {
            rowCount++;
          },
          error: reject,
          complete: resolve
        });
      });
    } catch (error: unknown) {
      throw new Error(`Could not connect to InfluxDB v2 at ${url}. ${getErrorMessage(await this.toConnectionError(error))}`);
    }

    return { items: [{ key: 'Buckets', value: String(rowCount) }] };
  }

  private async testConnectionV3(): Promise<OIBusConnectionTestResult> {
    const { url, database } = this.connector.settings.connectionSettings;

    const client = this.createV3Client();
    try {
      for await (const _ of client.query('SELECT 1', database!)) {
        break;
      }
      return {
        items: [
          { key: 'Database', value: database! },
          { key: 'Connected', value: 'true' }
        ]
      };
    } catch (error: unknown) {
      throw new Error(`Could not connect to InfluxDB v3 at ${url}. ${getErrorMessage(await this.toConnectionError(error))}`);
    } finally {
      await client.close();
    }
  }

  override async testItem(
    item: SouthConnectorItemEntity<SouthInfluxDBItemSettings>,
    testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    const startTime = testingSettings.history!.startTime;
    const endTime = testingSettings.history!.endTime;
    const queryStart = DateTime.now().toMillis();
    const result = await this.queryData(item, startTime, endTime);
    const queryDuration = DateTime.now().toMillis() - queryStart;
    return {
      result: { type: 'record-list', content: result },
      // No separate connection step in testItem() for this connector — the call above does
      // connect + query together, so connectionDuration stays 0 and queryDuration covers the whole call.
      connectionDuration: 0,
      queryDuration
    };
  }

  protected override getHistoryQueryTimeVariablesUsage(lead: SouthConnectorItemEntity<SouthInfluxDBItemSettings>): QueryTimeVariablesUsage {
    return getQueryTimeVariablesUsage(lead.settings.query);
  }

  async historyQuery(
    items: Array<SouthConnectorItemEntity<SouthInfluxDBItemSettings>>,
    startTime: Instant,
    endTime: Instant
  ): Promise<{ trackedInstant: Instant | null; value: unknown | null }> {
    const item = items[0];
    const logCtx = workUnitLogCtx(items);

    const startRequest = DateTime.now();
    const result = await this.queryData(item, startTime, endTime);
    const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();

    if (result.length === 0) {
      this.logger.debug(logCtx, `No result found. Request done in ${requestDuration} ms`);
      return { trackedInstant: null, value: null };
    }

    this.logger.info(logCtx, `Found ${result.length} results in ${requestDuration} ms`);
    const maxInstant = this.extractMaxInstant(result);
    await this.addContent({ type: 'record-list', content: result }, startRequest.toUTC().toISO(), [item]);
    return { trackedInstant: maxInstant, value: result[result.length - 1] };
  }

  /**
   * InfluxDB returns rows in ascending time order by default (InfluxQL, Flux, IOx SQL), so the last row always carries
   * the most recent timestamp. It is normalized to a standard OIBus instant (UTC, milliseconds), the tracked instants
   * being compared as text: v2 returns RFC 3339 strings with up to nanoseconds and trailing zeros trimmed
   * (`…12:00:00Z`), v3 returns epoch milliseconds with a fraction. A timestamp with a sub-millisecond part is rounded up
   * to the next millisecond: a query such as `time > '@StartTime'` does not read that last value again.
   */
  private extractMaxInstant(results: Array<Record<string, string | number>>): Instant | null {
    const field = this.connector.settings.connectionSettings.version === '2' ? '_time' : 'time';
    const v = results[results.length - 1]?.[field];
    let instant: DateTime | null = null;
    if (typeof v === 'string' && v.length > 0) {
      // Luxon keeps the milliseconds only
      const subMillisecond = /\.\d{3}\d*[1-9]/.test(v);
      instant = DateTime.fromISO(v, { zone: 'utc' }).plus({ milliseconds: subMillisecond ? 1 : 0 });
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      instant = DateTime.fromMillis(Math.ceil(v), { zone: 'utc' });
    }
    return instant?.isValid ? instant.toUTC().toISO()! : null;
  }

  async queryData(
    item: SouthConnectorItemEntity<SouthInfluxDBItemSettings>,
    startTime: Instant,
    endTime: Instant
  ): Promise<Array<Record<string, string | number>>> {
    try {
      switch (this.connector.settings.connectionSettings.version) {
        case '1':
          return await this.queryDataV1(item, startTime, endTime);
        case '2':
          return await this.queryDataV2(item, startTime, endTime);
        case '3':
          return await this.queryDataV3(item, startTime, endTime);
        default:
          throw new Error(`Unsupported InfluxDB version: ${this.connector.settings.connectionSettings.version as string}`);
      }
    } catch (error: unknown) {
      throw await this.toConnectionError(error);
    }
  }

  private async queryDataV1(
    item: SouthConnectorItemEntity<SouthInfluxDBItemSettings>,
    startTime: Instant,
    endTime: Instant
  ): Promise<Array<Record<string, string | number>>> {
    const { host, port, database, username, password: encryptedPassword } = this.connector.settings.connectionSettings;
    const password = encryptedPassword ? encryptionService.decryptText(encryptedPassword) : undefined;

    logQuery(item.settings.query, startTime, endTime, this.logger, workUnitLogCtx([item]));

    const query = item.settings.query.replace(/@StartTime/g, startTime).replace(/@EndTime/g, endTime);

    const client = new InfluxDBv1({
      host: host!,
      port: port!,
      database: database!,
      username: username ?? undefined,
      password: password ?? undefined,
      protocol: this.connector.settings.connectionSettings.protocol ?? 'http',
      pool: { requestTimeout: item.settings.requestTimeout },
      options: this.getV1RequestOptions()
    });

    const results = await client.query(query);
    // influx returns timestamps as INanoDate (extends Date) — normalise to ISO strings
    return (results as unknown as Array<Record<string, unknown>>).map(row => {
      const normalised: Record<string, string | number> = {};
      for (const [key, value] of Object.entries(row)) {
        if (value instanceof Date) {
          normalised[key] = (value as Date).toISOString();
        } else if (typeof value === 'string' || typeof value === 'number') {
          normalised[key] = value;
        }
      }
      return normalised;
    });
  }

  private async queryDataV2(
    item: SouthConnectorItemEntity<SouthInfluxDBItemSettings>,
    startTime: Instant,
    endTime: Instant
  ): Promise<Array<Record<string, string | number>>> {
    const { organisation, token: encryptedToken } = this.connector.settings.connectionSettings;
    const token = encryptedToken ? encryptionService.decryptText(encryptedToken) : '';

    logQuery(item.settings.query, startTime, endTime, this.logger, workUnitLogCtx([item]));

    const query = item.settings.query.replace(/@StartTime/g, startTime).replace(/@EndTime/g, endTime);

    const client = this.createV2Client(token);
    const queryApi = client.getQueryApi(organisation!);

    const rows: Array<Record<string, string | number>> = [];
    await new Promise<void>((resolve, reject) => {
      queryApi.queryRows(query, {
        next: (row, tableMeta) => {
          rows.push(tableMeta.toObject(row) as Record<string, string | number>);
        },
        error: reject,
        complete: resolve
      });
    });
    return rows;
  }

  private async queryDataV3(
    item: SouthConnectorItemEntity<SouthInfluxDBItemSettings>,
    startTime: Instant,
    endTime: Instant
  ): Promise<Array<Record<string, string | number>>> {
    const { database } = this.connector.settings.connectionSettings;

    logQuery(item.settings.query, startTime, endTime, this.logger, workUnitLogCtx([item]));

    const query = item.settings.query.replace(/@StartTime/g, startTime).replace(/@EndTime/g, endTime);
    const run = async (client: InfluxDBClient) => {
      const rows: Array<Record<string, string | number>> = [];
      for await (const row of client.query(query, database!, { timeout: item.settings.requestTimeout })) {
        rows.push(row as Record<string, string | number>);
      }
      return rows;
    };

    if (!this.v3ClientEnabled) {
      const client = this.createV3Client();
      try {
        return await run(client);
      } finally {
        await client.close();
      }
    }
    this.v3Client ??= this.createV3Client();
    return run(this.v3Client);
  }

  /** The options of the requests of the v1 client: an agent validating the certificate of an `https://` server with the trust */
  private getV1RequestOptions(): https.RequestOptions | undefined {
    return this.connector.settings.connectionSettings.protocol === 'https' ? { agent: toHttpsAgent(this.tlsServerTrust.tls()) } : undefined;
  }

  /** The v2 client, validating the certificate of an `https://` server with the trust of the connector */
  private createV2Client(token: string): InfluxDB {
    const { url } = this.connector.settings.connectionSettings;
    const transportOptions = this.getHttpsUrl() ? { agent: toHttpsAgent(this.tlsServerTrust.tls()) } : undefined;
    return new InfluxDB({ url: url!, token, transportOptions });
  }

  /** The v3 client, validating the certificate of an `https://` server with the trust of the connector */
  private createV3Client(): InfluxDBClient {
    const { url, database, token } = this.connector.settings.connectionSettings;
    const build = () => new InfluxDBClient({ host: url!, token: token ? encryptionService.decryptText(token) : '', database: database! });
    return this.getHttpsUrl() ? withGrpcTlsTrust(this.tlsServerTrust.tls(), build) : build();
  }
}
