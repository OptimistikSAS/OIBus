import { isUtf8 } from 'node:buffer';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import { JSONPath } from 'jsonpath-plus';
import type { DurationLikeObject } from 'luxon';
import { DateTime } from 'luxon';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type { DateTimeType, Instant } from '../../../shared/model/common/types';
import type {
  SouthItemSettings,
  SouthRestItemSettings,
  SouthRestItemSettingsBodyDateTimeInput,
  SouthRestItemSettingsHeadersDateTimeInput,
  SouthRestItemSettingsQueryParamsDateTimeInput,
  SouthRestItemSettingsTrackingInstantDateTimeInput,
  SouthRestSettings
} from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';
import type { SouthConnectorItemQueryResult, SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import { encryptionService } from '../../service/encryption.service';
import type { ReqAuthOptions, ReqOptions, ReqProxyOptions, ReqResponse } from '../../service/http-request.utils';
import { HTTPRequest } from '../../service/http-request.utils';
import { toReqProxyOptions, toTlsProbeProxy } from '../../service/proxy.utils';
import { toServerNotTrustedError } from '../../service/server-trust.utils';
import type { QueryTimeVariablesUsage } from '../../service/utils';
import {
  convertDateTimeToInstant,
  formatInstant,
  generateRandomId,
  getErrorMessage,
  getQueryTimeVariablesUsage,
  sanitizeFilename,
  workUnitLogCtx
} from '../../service/utils';
import { TlsServerTrust } from '../../service/utils-tls';
import SouthConnector from '../south-connector';
import type { SouthHistoryQuery } from '../south-interface';

/**
 * Appends the endpoint to the host. `new URL(endpoint, host)` would drop the path of the host (e.g. the `/api` of
 * `https://server.com/api`) when the endpoint starts with a slash.
 */
export const buildRequestUrl = (host: string, endpoint: string): URL =>
  new URL(`${host.replace(/\/+$/, '')}/${endpoint.replace(/^\/+/, '')}`);

/** Decodes the percent-encoding of an RFC 5987 value with its charset, null when it is invalid */
const decodeExtendedValue = (charset: string, encoded: string): string | null => {
  const bytes: Array<number> = [];
  for (let index = 0; index < encoded.length; index++) {
    if (encoded[index] === '%') {
      const hex = encoded.slice(index + 1, index + 3);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
        return null;
      }
      bytes.push(parseInt(hex, 16));
      index += 2;
    } else {
      bytes.push(...Buffer.from(encoded[index], 'utf8'));
    }
  }
  try {
    return new TextDecoder(charset || 'utf-8', { fatal: true }).decode(Uint8Array.from(bytes));
  } catch {
    // An unknown charset, or bytes invalid in it
    return null;
  }
};

/**
 * The name of a file given by a `Content-Disposition` header (RFC 6266), not sanitized: the extended `filename*`
 * parameter (RFC 5987, e.g. `UTF-8''rapport%20%C3%A9t%C3%A9.pdf`) first, decoded, then the `filename` parameter.
 * Null when it has none, or only an invalid `filename*`.
 */
export const getContentDispositionFilename = (contentDisposition: string): string | null => {
  let filename: string | null = null;
  let extendedFilename: string | null = null;
  // A quoted value may contain a semicolon
  for (const [, name, value] of contentDisposition.matchAll(/(?:^|;)\s*([^\s;=]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)/g)) {
    // A quoted value without its closing quote is taken as is, without its opening quote
    const unquoted = /^".*"$/s.test(value) ? value.slice(1, -1).replace(/\\(.)/g, '$1') : value.replace(/^"/, '').trim();
    if (name.toLowerCase() === 'filename*' && extendedFilename === null) {
      // charset'language'percent-encoded value
      const extendedValue = unquoted.match(/^([^']*)'[^']*'(.*)$/);
      extendedFilename = extendedValue ? decodeExtendedValue(extendedValue[1], extendedValue[2]) : null;
    } else if (name.toLowerCase() === 'filename' && filename === null) {
      filename = unquoted;
    }
  }
  return extendedFilename || filename;
};

/**
 * The response of a request: with the `file` return type, the response downloaded byte for byte to a temporary file
 * (`filePath`), which the caller removes; otherwise, the response read as text (`content`)
 */
export type SouthRestResponse = { filename: string; maxInstant: Instant | null } & (
  { filePath: string; content?: never } | { content: string; filePath?: never }
);

export default class SouthRest extends SouthConnector<SouthRestSettings, SouthRestItemSettings> implements SouthHistoryQuery {
  private readonly certificateService: CertificateService;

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
    certificateService: CertificateService
  ) {
    super(connector, engineAddContentCallback, southCacheRepository, cacheFolderPath);
    this.certificateService = certificateService;
    this.tlsServerTrust = new TlsServerTrust(
      () => this.connector.settings,
      () => this.formServerIdentity,
      this.certificateService,
      () => {
        const { host, proxy, timeout } = this.connector.settings;
        if (!/^https:\/\//i.test(host)) {
          return null;
        }
        return {
          url: host,
          defaultPort: 443,
          proxy: toTlsProbeProxy(proxy, this.certificateService),
          timeoutMs: timeout * 1000
        };
      },
      (presented, status) => this.serverIdentityVerifier.refuse(presented, status)
    );
  }

  /** The validation of the certificate of the server (see `TlsServerTrust`) */
  private readonly tlsServerTrust: TlsServerTrust;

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
    // Shown, not cached: a downloaded file is read in memory (an item tested in the form of a connector not saved yet has
    // no tmp folder)
    const { filename, content } = await this.queryData(item, startTime, endTime, true);
    const queryDuration = DateTime.now().toMillis() - queryStart;
    return {
      result: { type: 'file', filename, content },
      // No separate connection step in testItem() for this connector — the call above does
      // connect + query together, so connectionDuration stays 0 and queryDuration covers the whole call.
      connectionDuration: 0,
      queryDuration
    };
  }

  /** Removes a temporary file, logging the error when it cannot be removed */
  private async removeFile(filePath: string, items: Array<SouthConnectorItemEntity<SouthRestItemSettings>>): Promise<void> {
    try {
      await fs.rm(filePath, { force: true });
    } catch (error: unknown) {
      this.logger.error(workUnitLogCtx(items), `Error while removing file "${filePath}": ${getErrorMessage(error)}`);
    }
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
    const response = await this.queryData(items[0], startTime, endTime);
    const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();
    const { filename, filePath, maxInstant } = response;

    // A downloaded file is cached from the disk, a body read as text as a file held in memory
    try {
      const size = filePath !== undefined ? (await fs.stat(filePath)).size : Buffer.byteLength(response.content);
      if (size > 0) {
        this.logger.info(logCtx, `Downloaded file (${size} bytes) in ${requestDuration} ms`);
        await this.addContent(
          filePath !== undefined ? { type: 'file', filePath, filename } : { type: 'file', filename, content: response.content },
          startRequest.toUTC().toISO(),
          [items[0]]
        );
      } else {
        this.logger.debug(logCtx, `Empty file downloaded. Request done in ${requestDuration} ms`);
      }
    } finally {
      if (filePath !== undefined) {
        await this.removeFile(filePath, [items[0]]);
      }
    }

    // A downloaded file is not kept in memory: it has no last value to save
    return { trackedInstant: maxInstant, value: filePath !== undefined ? null : response.content };
  }

  /**
   * Sends the request of an item. With the `file` return type, the response is downloaded byte for byte to a temporary
   * file of the South, which the caller removes; otherwise it is read as text.
   *
   * To display the response (`toDisplay`, the test of an item), a downloaded file is read in memory instead, as text: a
   * file that is not valid UTF-8 (a PDF, a ZIP, an image…) cannot be shown as text, only its size is.
   */
  async queryData(
    item: SouthConnectorItemEntity<SouthRestItemSettings>,
    startTime: Instant,
    endTime: Instant,
    toDisplay = false
  ): Promise<SouthRestResponse> {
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
      const name = contentDisposition ? getContentDispositionFilename(contentDisposition) : null;
      // An empty name (`filename=""`) keeps the generated one
      const sanitizedName = name ? sanitizeFilename(name) : '';
      if (sanitizedName) {
        filename = sanitizedName;
      }
      if (toDisplay) {
        const content = Buffer.from(await response.body.arrayBuffer());
        return {
          filename,
          content: isUtf8(content) ? content.toString('utf8') : `Binary content (${content.length} bytes), not shown`,
          maxInstant: null
        };
      }
      // A unique name, without the name of the file (carried by `filename`), which could be too long for the filesystem
      const filePath = path.resolve(this.tmpFolder, generateRandomId());
      try {
        await pipeline(response.body, createWriteStream(filePath));
      } catch (error: unknown) {
        await this.removeFile(filePath, [item]);
        throw error;
      }
      return { filename, filePath, maxInstant: null };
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
    return toReqProxyOptions(this.connector.settings.proxy, this.certificateService);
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
