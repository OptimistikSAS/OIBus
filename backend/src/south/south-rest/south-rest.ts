import { JSONPath } from 'jsonpath-plus';
import { DateTime, DurationLikeObject } from 'luxon';

import { OIBusContent } from '../../../shared/model/common/content.model';
import { DateTimeType, Instant } from '../../../shared/model/common/types';
import {
  SouthItemSettings,
  SouthRestItemSettings,
  SouthRestItemSettingsBodyDateTimeInput,
  SouthRestItemSettingsHeadersDateTimeInput,
  SouthRestItemSettingsQueryParamsDateTimeInput,
  SouthRestItemSettingsTrackingInstantDateTimeInput,
  SouthRestSettings
} from '../../../shared/model/connector/south-settings.model';
import { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';
import { SouthConnectorItemQueryResult, SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import { encryptionService } from '../../service/encryption.service';
import { HTTPRequest, ReqAuthOptions, ReqOptions, ReqProxyOptions, ReqResponse } from '../../service/http-request.utils';
import { toServerNotTrustedError } from '../../service/server-trust.utils';
import {
  convertDateTimeToInstant,
  formatInstant,
  generateRandomId,
  getErrorMessage,
  getQueryTimeVariablesUsage,
  QueryTimeVariablesUsage,
  sanitizeFilename,
  workUnitLogCtx
} from '../../service/utils';
import { TlsServerTrust } from '../../service/utils-tls';
import SouthConnector from '../south-connector';
import { SouthHistoryQuery } from '../south-interface';

/**
 * Appends the endpoint to the host. `new URL(endpoint, host)` would drop the path of the host (e.g. the `/api` of
 * `https://server.com/api`) when the endpoint starts with a slash.
 */
export const buildRequestUrl = (host: string, endpoint: string): URL =>
  new URL(`${host.replace(/\/+$/, '')}/${endpoint.replace(/^\/+/, '')}`);

export default class SouthRest extends SouthConnector<SouthRestSettings, SouthRestItemSettings> implements SouthHistoryQuery {
  constructor(
    connector: SouthConnectorEntity<SouthRestSettings, SouthRestItemSettings>,
    engineAddContentCallback: (
      southId: string,
      data: OIBusContent,
      queryTime: Instant,
      items: Array<SouthConnectorItemEntity<SouthItemSettings>>
    ) => Promise<void>,
    southCacheRepository: SouthCacheRepository,
    cacheFolderPath: string,
    private readonly certificateService: CertificateService
  ) {
    super(connector, engineAddContentCallback, southCacheRepository, cacheFolderPath);
  }

  /** The validation of the certificate of the server (see `TlsServerTrust`) */
  private readonly tlsServerTrust = new TlsServerTrust(
    () => this.connector.settings,
    () => this.connector.serverTrust.identity,
    certificateId => this.certificateService.findById(certificateId),
    () => {
      const { host, proxy, timeout } = this.connector.settings;
      if (!/^https:\/\//i.test(host)) {
        return null;
      }
      return {
        url: host,
        defaultPort: 443,
        proxy:
          proxy.useProxy && proxy.proxyUrl
            ? {
                url: proxy.proxyUrl,
                username: proxy.proxyUsername,
                password: proxy.proxyPassword ? encryptionService.decryptText(proxy.proxyPassword) : null
              }
            : null,
        timeoutMs: timeout * 1000
      };
    },
    (presented, status, awaitingCertificate) => this.serverIdentityVerifier.refuseCertificate(presented, status, awaitingCertificate)
  );

  override async retrieveServerIdentity(): Promise<ServerIdentity | null> {
    return await this.tlsServerTrust.retrieveServerIdentity();
  }

  /** Whether the certificate the server presents validates (see `testConnectionWithServerIdentity`) */
  getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.tlsServerTrust.status(presented);
  }

  /**
   * Sends a request to the server, validating its certificate: when it does not validate, the certificate the server
   * presents is kept as pending, for a user to review and trust it
   */
  private async request(url: string | URL, options: ReqOptions): Promise<ReqResponse> {
    try {
      return await HTTPRequest(url, { ...options, tls: this.tlsServerTrust.tls() });
    } catch (error: unknown) {
      if (await this.tlsServerTrust.refuseIfNotTrusted(error)) {
        throw toServerNotTrustedError(this, error);
      }
      throw error;
    }
  }

  override async testConnection(): Promise<OIBusConnectionTestResult> {
    const host = this.connector.settings.host;
    const testEndpoint = this.connector.settings.test.endpoint;
    const testMethod = this.connector.settings.test.method;
    const successCode = this.connector.settings.test.successCode;

    const requestUrl = buildRequestUrl(host, testEndpoint);

    let response: ReqResponse;
    try {
      const proxy = this.getProxyOptions();
      const fetchOptions: ReqOptions = {
        method: testMethod,
        auth: this.getAuthorizationOptions(),
        proxy,
        timeout: this.connector.settings.timeout * 1000,
        body: this.connector.settings.test.body && ['POST', 'PUT'].includes(testMethod) ? this.connector.settings.test.body : undefined
      };

      this.handleApiKeyAuth(fetchOptions, requestUrl);

      response = await this.request(requestUrl, fetchOptions);
    } catch (error: unknown) {
      throw new Error(`Fetch error: ${getErrorMessage(error)}`);
    }

    if (response.statusCode !== successCode) {
      throw new Error(
        `HTTP request failed with status code ${response.statusCode}, expected ${successCode}. Message: ${await readErrorBody(response)}`
      );
    }
    // Drain the response body so undici can return the connection to its pool.
    await response.body.dump();
    return { items: [] };
  }

  override async testItem(
    item: SouthConnectorItemEntity<SouthRestItemSettings>,
    testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    const startTime = testingSettings.history!.startTime;
    const endTime = testingSettings.history!.endTime;
    const queryStart = DateTime.now().toMillis();
    const { filename, content } = await this.queryData(item, startTime, endTime);
    const queryDuration = DateTime.now().toMillis() - queryStart;
    return {
      result: { type: 'file', filename, content },
      // No separate connection step in testItem() for this connector — the call above does
      // connect + query together, so connectionDuration stays 0 and queryDuration covers the whole call.
      connectionDuration: 0,
      queryDuration
    };
  }

  /**
   * The variables are replaced in the query params, the headers and the body (only sent with a method that has one)
   */
  protected override getHistoryQueryTimeVariablesUsage(lead: SouthConnectorItemEntity<SouthRestItemSettings>): QueryTimeVariablesUsage {
    const { queryParams, headers, method, body } = lead.settings;
    const texts = [...queryParams.map(queryParam => queryParam.value), ...headers.map(header => header.value)];
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && body?.content) {
      texts.push(body.content);
    }
    return getQueryTimeVariablesUsage(texts.join('\n'));
  }

  async historyQuery(
    items: Array<SouthConnectorItemEntity<SouthRestItemSettings>>,
    startTime: Instant,
    endTime: Instant
  ): Promise<{ trackedInstant: Instant | null; value: unknown | null }> {
    const logCtx = workUnitLogCtx(items);
    const startRequest = DateTime.now();
    const { filename, content, maxInstant } = await this.queryData(items[0], startTime, endTime);
    const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();

    // The response is sent as a file held in memory, named after the response
    const size = Buffer.byteLength(content);
    if (size > 0) {
      this.logger.info(logCtx, `Downloaded file (${size} bytes) in ${requestDuration} ms`);
      await this.addContent({ type: 'file', filename, content }, startRequest.toUTC().toISO(), [items[0]]);
    } else {
      this.logger.debug(logCtx, `Empty file downloaded. Request done in ${requestDuration} ms`);
    }

    return { trackedInstant: maxInstant, value: content };
  }

  async queryData(
    item: SouthConnectorItemEntity<SouthRestItemSettings>,
    startTime: Instant,
    endTime: Instant
  ): Promise<{ filename: string; content: string; maxInstant: Instant | null }> {
    const host = this.connector.settings.host;
    const requestUrl = buildRequestUrl(host, item.settings.endpoint);

    const query: Record<string, string | number | Array<string | number>> = {};

    for (const queryParam of item.settings.queryParams) {
      const value = this.replaceDateTimePlaceholders(queryParam.value, startTime, endTime, queryParam.dateTimeInput, 'en-En');

      const existingValue = query[queryParam.key];
      if (existingValue === undefined) {
        query[queryParam.key] = value;
      } else if (Array.isArray(existingValue)) {
        existingValue.push(value);
      } else {
        query[queryParam.key] = [existingValue, value];
      }
    }

    let body: string | undefined;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(item.settings.method) && item.settings.body!.content) {
      if (item.settings.body!.dateTimeInput) {
        body = this.replaceDateTimePlaceholders(item.settings.body!.content, startTime, endTime, item.settings.body!.dateTimeInput);
      } else {
        body = item.settings.body!.content;
      }
    }

    const headers: Record<string, string> = {};

    for (const header of item.settings.headers) {
      headers[header.key] = this.replaceDateTimePlaceholders(header.value, startTime, endTime, header.dateTimeInput, 'en-En');
    }

    if (body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    let logMessage = `Requesting data from URL "${requestUrl}" with method "${item.settings.method}"`;
    if (Object.keys(query).length > 0) {
      logMessage += ` and query params "${JSON.stringify(query)}"`;
    }
    if (body) {
      logMessage += ` and body "${body}"`;
    }
    this.logger.info(workUnitLogCtx([item]), logMessage);

    const proxy = this.getProxyOptions();
    const fetchOptions: ReqOptions = {
      method: item.settings.method,
      query,
      body,
      headers,
      auth: this.getAuthorizationOptions(),
      proxy,
      timeout: this.connector.settings.timeout * 1000
    };

    this.handleApiKeyAuth(fetchOptions, requestUrl);

    const response = await this.request(requestUrl, fetchOptions);
    if (!response.ok) {
      throw new Error(`HTTP request failed with status code ${response.statusCode} and message: ${await readErrorBody(response)}`);
    }
    let filename = sanitizeFilename(`${this.connector.name}-${item.name}-${generateRandomId(10)}`);
    if (item.settings.returnType === 'file') {
      const contentDisposition = response.headers['content-disposition'] as string | undefined;
      if (contentDisposition) {
        const filenameMatch = contentDisposition.match(/filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/);
        if (filenameMatch && filenameMatch[1]) {
          filename = sanitizeFilename(filenameMatch[1]);
        }
      }
      const content = Buffer.from(await response.body.arrayBuffer()).toString();
      return { filename, content, maxInstant: null };
    }

    const contentType = ((response.headers['content-type'] as string) || '').toLowerCase();
    if (contentType.includes('json')) {
      const jsonResult = (await response.body.json()) as Record<string, unknown> | Array<Record<string, unknown>>;
      let maxInstant: Instant | null = null;
      if (item.settings.trackingInstant!.trackInstant) {
        maxInstant = this.trackMaxInstant(
          item.settings.trackingInstant!.dateTimeInput!,
          item.settings.trackingInstant!.jsonPath!,
          jsonResult
        );
      }
      return { filename: `${filename}.json`, content: JSON.stringify(jsonResult), maxInstant };
    } else if (contentType.includes('xml')) {
      const content = await response.body.text();
      return { filename: `${filename}.xml`, content, maxInstant: null };
    } else {
      const content = await response.body.text();
      try {
        const parsed = JSON.parse(content);
        if (Array.isArray(parsed) || (parsed !== null && typeof parsed === 'object')) {
          let maxInstant: Instant | null = null;
          if (item.settings.trackingInstant!.trackInstant) {
            maxInstant = this.trackMaxInstant(
              item.settings.trackingInstant!.dateTimeInput!,
              item.settings.trackingInstant!.jsonPath!,
              parsed as Record<string, unknown> | Array<Record<string, unknown>>
            );
          }
          return { filename: `${filename}.json`, content, maxInstant };
        } else {
          return { filename: `${filename}.json`, content, maxInstant: null };
        }
      } catch {
        return { filename, content, maxInstant: null };
      }
    }
  }

  trackMaxInstant(
    dateTimeInput: SouthRestItemSettingsTrackingInstantDateTimeInput,
    jsonPath: string,
    httpResult: Record<string, unknown> | Array<Record<string, unknown>>
  ): Instant | null {
    // 1. Extract ALL raw values at once using the library
    // This returns an array of found values (e.g., ["2023-01-01", "2023-01-02"])
    const rawValues = JSONPath({ json: httpResult, path: jsonPath }) as Array<unknown> | undefined;

    // 2. Early exit if nothing was found
    if (!rawValues || rawValues.length === 0) {
      return null;
    }

    // 3. Map to Instants and Reduce to find the Max
    return (rawValues as Array<unknown>)
      .map(value => {
        // Ensure we don't pass null/undefined to the converter
        if (!value) return null;

        return convertDateTimeToInstant(value as string | number | Date, {
          type: dateTimeInput!.type!,
          timezone: dateTimeInput!.timezone,
          format: dateTimeInput!.format,
          locale: dateTimeInput!.locale
        });
      })
      .filter((instant): instant is Instant => instant !== null) // Remove failed conversions
      .reduce((max: Instant | null, current: Instant) => {
        if (!max || current > max) {
          return current;
        }
        return max;
      }, null);
  }

  private static readonly DURATION_UNITS: Record<string, keyof DurationLikeObject> = {
    millisecond: 'milliseconds',
    milliseconds: 'milliseconds',
    second: 'seconds',
    seconds: 'seconds',
    minute: 'minutes',
    minutes: 'minutes',
    hour: 'hours',
    hours: 'hours',
    day: 'days',
    days: 'days'
  };

  /**
   * Replaces @StartTime and @EndTime placeholders with the query interval instants, optionally shifted by
   * an inline offset, e.g. "@StartTime.add(-1, 'day')" or "@EndTime.add(2, 'hours')".
   */
  private replaceDateTimePlaceholders(
    value: string,
    startTime: Instant,
    endTime: Instant,
    dateTimeInput:
      | SouthRestItemSettingsQueryParamsDateTimeInput
      | SouthRestItemSettingsHeadersDateTimeInput
      | SouthRestItemSettingsBodyDateTimeInput
      | null
      | undefined,
    locale?: string
  ): string {
    return value.replace(
      /@(StartTime|EndTime)(?:\.add\((-?\d+),\s*'(\w+)'\))?/g,
      (_match, base: string, amount?: string, unit?: string) => {
        let instant = DateTime.fromISO(base === 'StartTime' ? startTime : endTime);
        const luxonUnit = unit ? SouthRest.DURATION_UNITS[unit.toLowerCase()] : undefined;
        if (amount && luxonUnit) {
          instant = instant.plus({ [luxonUnit]: Number(amount) });
        }
        return String(
          formatInstant(instant.toUTC().toISO() as Instant, {
            type: dateTimeInput!.type! as DateTimeType,
            timezone: dateTimeInput!.timezone || undefined,
            format: dateTimeInput!.format || undefined,
            locale
          })
        );
      }
    );
  }

  private getProxyOptions(): ReqProxyOptions | undefined {
    const settings = this.connector.settings;

    if (!settings.proxy.useProxy) {
      return undefined;
    }
    if (!settings.proxy.proxyUrl) {
      throw new Error('Proxy URL not specified');
    }

    const options: ReqProxyOptions = {
      url: settings.proxy.proxyUrl
    };

    if (settings.proxy.proxyUsername) {
      options.auth = {
        type: 'url',
        username: settings.proxy.proxyUsername,
        password: settings.proxy.proxyPassword
      };
    }

    return options;
  }

  private getAuthorizationOptions(): ReqAuthOptions | undefined {
    const settings = this.connector.settings;

    switch (settings.authentication.type) {
      case 'basic': {
        if (!settings.authentication.username) return;

        return {
          type: 'basic',
          username: settings.authentication.username,
          password: settings.authentication.password
        };
      }

      case 'bearer': {
        if (!settings.authentication.token) return;

        return {
          type: 'bearer',
          token: settings.authentication.token
        };
      }

      case 'api-key': {
        // API Key auth is handled separately in handleApiKeyAuth()
        return undefined;
      }

      case 'none':
      default:
        return undefined;
    }
  }

  private handleApiKeyAuth(options: ReqOptions, url: URL): void {
    const settings = this.connector.settings;

    if (settings.authentication.type === 'api-key' && settings.authentication.apiKey && settings.authentication.apiValue) {
      const apiValue = encryptionService.decryptText(settings.authentication.apiValue);

      if (settings.authentication.addTo === 'header') {
        if (!options.headers) options.headers = {};
        (options.headers as Record<string, string>)[settings.authentication.apiKey] = apiValue;
      } else {
        // Sent with the query option and not in the URL: undici refuses a URL that has a query string when it also gets
        // this option, and the URL is written in the error messages
        const query: Record<string, unknown> = { ...options.query };
        for (const [key, value] of [...url.searchParams, [settings.authentication.apiKey, apiValue]]) {
          query[key] = Object.hasOwn(query, key) ? [query[key], value].flat() : value;
        }
        options.query = query;
        url.search = '';
      }
    }
  }
}
