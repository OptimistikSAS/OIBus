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
import type {
  FileTruncation,
  SouthConnectorItemQueryResult,
  SouthConnectorItemTestingSettings
} from '../../../shared/model/domain/south-connector.model';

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
  MAX_DISPLAYED_FILE_SIZE,
  readStreamStart,
  sanitizeFilename,
  trimIncompleteUtf8,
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

/**
 * The charsets decoded without ICU: the binaries are built with a small ICU, which `TextDecoder` may need for the
 * charsets other than UTF-8 and UTF-16
 */
const LATIN1_CHARSETS = ['iso-8859-1', 'iso8859-1', 'latin1', 'l1', 'us-ascii', 'ascii'];

/**
 * Decodes bytes with a charset (a `TextDecoder` label). Throws when the charset is unknown, or with `fatal`, when the
 * bytes are invalid in it.
 */
const decodeText = (bytes: Uint8Array, charset: string, fatal = false): string => {
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charset, { fatal });
  } catch (error: unknown) {
    if (LATIN1_CHARSETS.includes(charset.trim().toLowerCase())) {
      return Buffer.from(bytes).toString('latin1');
    }
    throw error;
  }
  return decoder.decode(bytes);
};

/** The charset of a body: the one of its `Content-Type`, else the one of its XML declaration */
const getCharset = (contentType: string, body: Buffer): string | null =>
  contentType.match(/;\s*charset\s*=\s*"?([^";\s]+)/i)?.[1] ??
  // The declaration is ASCII, after a UTF-8 byte order mark maybe
  body.toString('latin1', 0, 1024).match(/^(?:\xEF\xBB\xBF)?\s*<\?xml[^>]*?\sencoding\s*=\s*["']([^"']+)["']/)?.[1] ??
  null;

/** Decodes a body with its charset, as UTF-8 when it has none or an unknown one */
const decodeBody = (body: Buffer, contentType: string): string => {
  const charset = getCharset(contentType, body);
  if (charset) {
    try {
      return decodeText(body, charset);
    } catch {
      // An unknown charset
    }
  }
  return decodeText(body, 'utf-8');
};

/** A content type of text (`text/csv`, `application/json`, `application/xml`…), whatever its charset */
const isTextContentType = (contentType: string): boolean => /^\s*text\/|json|xml|javascript/i.test(contentType);

/**
 * The start of a response (`body`) shown as text: decoded with its charset, else as UTF-8 when it is valid or of a text
 * content type. Another response (a PDF, a ZIP, an image…) cannot be shown as text, only its size is. `truncated` is set
 * when the response is larger than `body`: a UTF-8 text is then shown without the character its end cuts.
 */
const toDisplayedText = (
  body: Buffer,
  contentType: string,
  truncated: FileTruncation | undefined
): { content: string; truncated?: FileTruncation } => {
  const charset = getCharset(contentType, body);
  if (charset && !/^utf-?8$/i.test(charset.trim())) {
    return { content: decodeBody(body, contentType), ...(truncated && { truncated }) };
  }
  const text = truncated ? trimIncompleteUtf8(body) : body;
  const shownTruncation = truncated && { truncated: { ...truncated, size: text.length } };
  if (charset || isUtf8(text) || isTextContentType(contentType)) {
    return { content: decodeText(text, 'utf-8'), ...shownTruncation };
  }
  const size = !truncated ? `${body.length}` : truncated.totalSize !== null ? `${truncated.totalSize}` : `more than ${body.length}`;
  return { content: `Binary content (${size} bytes), not shown`, ...(truncated && { truncated }) };
};

/** The size of a response given by its `Content-Length` header, null when it has none */
const getContentLength = (response: ReqResponse): number | null => {
  const contentLength = Number(response.headers['content-length']);
  return response.headers['content-length'] !== undefined && Number.isSafeInteger(contentLength) && contentLength >= 0
    ? contentLength
    : null;
};

/** The size of the start of the body of an error response read for its message */
const ERROR_MESSAGE_SIZE = 4096;

/** The message of an error response: the start of its body only, a large one is not read whole */
const readErrorMessage = async (response: ReqResponse): Promise<string> => {
  const { content, truncated } = await readStreamStart(response.body, ERROR_MESSAGE_SIZE);
  return truncated ? `${trimIncompleteUtf8(content).toString('utf-8')}…` : content.toString('utf-8');
};

/** The value of a JSON text, null when it is not JSON */
const parseJson = (text: string): { value: unknown } | null => {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
};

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
    return decodeText(Uint8Array.from(bytes), charset || 'utf-8', true);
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

/** The response of a request, downloaded byte for byte to a temporary file (`filePath`), which the caller removes */
export interface SouthRestResponse {
  filename: string;
  filePath: string;
  maxInstant: Instant | null;
}

/** The response of a request read in memory as text, to be shown: only its start when it is large (`truncated`) */
export interface SouthRestDisplayedResponse {
  filename: string;
  content: string;
  truncated?: FileTruncation;
}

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
        `HTTP request failed with status code ${response.statusCode}, expected ${successCode}. Message: ${await readErrorMessage(response)}`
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
    // Shown, not cached: the response is read in memory (an item tested in the form of a connector not saved yet has no
    // tmp folder)
    const { filename, content, truncated } = await this.queryDataToDisplay(item, startTime, endTime);
    const queryDuration = DateTime.now().toMillis() - queryStart;
    return {
      result: { type: 'file', filename, content },
      // No separate connection step in testItem() for this connector — the call above does
      // connect + query together, so connectionDuration stays 0 and queryDuration covers the whole call.
      connectionDuration: 0,
      queryDuration,
      ...(truncated && { truncated })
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
    const { filename, filePath, maxInstant } = await this.queryData(items[0], startTime, endTime);
    const requestDuration = DateTime.now().toMillis() - startRequest.toMillis();

    // The response is cached as the server sent it, from the disk
    try {
      const size = (await fs.stat(filePath)).size;
      if (size > 0) {
        this.logger.info(logCtx, `Downloaded file (${size} bytes) in ${requestDuration} ms`);
        await this.addContent({ type: 'file', filePath, filename }, startRequest.toUTC().toISO(), [items[0]]);
      } else {
        this.logger.debug(logCtx, `Empty file downloaded. Request done in ${requestDuration} ms`);
      }
    } finally {
      await this.removeFile(filePath, [items[0]]);
    }

    // The response is not kept in memory: it has no last value to save
    return { trackedInstant: maxInstant, value: null };
  }

  /**
   * Sends the request of an item, and downloads the response byte for byte to a temporary file of the South, which the
   * caller removes. With the `body` return type, the response is named after its content type, and read only to track
   * the max instant, or to find whether a response of another content type is JSON.
   */
  async queryData(item: SouthConnectorItemEntity<SouthRestItemSettings>, startTime: Instant, endTime: Instant): Promise<SouthRestResponse> {
    const response = await this.sendRequest(item, startTime, endTime);
    // A unique name, without the name of the file (carried by `filename`), which could be too long for the filesystem
    const filePath = path.resolve(this.tmpFolder, generateRandomId());
    try {
      await pipeline(response.body, createWriteStream(filePath));
      if (item.settings.returnType === 'file') {
        return { filename: this.getDownloadFilename(item, response), filePath, maxInstant: null };
      }
      return { ...(await this.readBody(item, this.getContentType(response), filePath)), filePath };
    } catch (error: unknown) {
      await this.removeFile(filePath, [item]);
      throw error;
    }
  }

  /**
   * Sends the request of an item, and reads the response in memory as text, to show it (the test of an item): only its
   * first bytes when it is large, its download is then stopped
   */
  async queryDataToDisplay(
    item: SouthConnectorItemEntity<SouthRestItemSettings>,
    startTime: Instant,
    endTime: Instant
  ): Promise<SouthRestDisplayedResponse> {
    const response = await this.sendRequest(item, startTime, endTime);
    const contentType = this.getContentType(response);
    const { content: body, truncated } = await readStreamStart(response.body, MAX_DISPLAYED_FILE_SIZE);
    const displayed = toDisplayedText(
      body,
      contentType,
      truncated ? { size: body.length, totalSize: getContentLength(response) } : undefined
    );
    if (item.settings.returnType === 'file') {
      return { filename: this.getDownloadFilename(item, response), ...displayed };
    }
    return { filename: this.getBodyFilename(item, contentType, displayed.content), ...displayed };
  }

  private async sendRequest(
    item: SouthConnectorItemEntity<SouthRestItemSettings>,
    startTime: Instant,
    endTime: Instant
  ): Promise<ReqResponse> {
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
      throw new Error(`HTTP request failed with status code ${response.statusCode} and message: ${await readErrorMessage(response)}`);
    }
    return response;
  }

  private getContentType(response: ReqResponse): string {
    return (response.headers['content-type'] as string | undefined) ?? '';
  }

  /** A name generated for a response */
  private generateFilename(item: SouthConnectorItemEntity<SouthRestItemSettings>): string {
    return sanitizeFilename(`${this.connector.name}-${item.name}-${generateRandomId(10)}`);
  }

  /** The name of a downloaded file (the `file` return type): the one of its `Content-Disposition`, else a generated one */
  private getDownloadFilename(item: SouthConnectorItemEntity<SouthRestItemSettings>, response: ReqResponse): string {
    const contentDisposition = response.headers['content-disposition'] as string | undefined;
    const name = contentDisposition ? getContentDispositionFilename(contentDisposition) : null;
    // An empty name (`filename=""`) keeps the generated one
    return (name ? sanitizeFilename(name) : '') || this.generateFilename(item);
  }

  /**
   * The name of a body (the `body` return type), with the extension of its content type: `.json` or `.xml`, else `.json`
   * when its text is JSON
   */
  private getBodyFilename(item: SouthConnectorItemEntity<SouthRestItemSettings>, contentType: string, text: string): string {
    const filename = this.generateFilename(item);
    const mediaType = contentType.toLowerCase();
    if (mediaType.includes('json')) {
      return `${filename}.json`;
    }
    if (mediaType.includes('xml')) {
      return `${filename}.xml`;
    }
    return parseJson(text) ? `${filename}.json` : filename;
  }

  /**
   * The size of the start of a body read to find whether it may be JSON: a larger body is read whole only when it starts
   * with `{` or `[`
   */
  private static readonly JSON_SNIFF_SIZE = 1024;

  /** Whether a downloaded body may be JSON: it starts with `{` or `[` (after a byte order mark), or it is small */
  private async mayBeJson(filePath: string): Promise<boolean> {
    const file = await fs.open(filePath);
    try {
      // One more byte tells whether the body is larger
      const { buffer, bytesRead } = await file.read(Buffer.alloc(SouthRest.JSON_SNIFF_SIZE + 1), 0, SouthRest.JSON_SNIFF_SIZE + 1, 0);
      return bytesRead <= SouthRest.JSON_SNIFF_SIZE || /^(?:\xEF\xBB\xBF)?\s*[[{]/.test(buffer.toString('latin1', 0, bytesRead));
    } finally {
      await file.close();
    }
  }

  /**
   * Names a downloaded body (as `getBodyFilename`), and tracks the max instant of a JSON body. The body is read, decoded
   * with its charset, only to be parsed: to track the max instant, or to find whether a body of another content type
   * than JSON or XML is JSON, when it may be (it starts with `{` or `[`, or it is small).
   */
  private async readBody(
    item: SouthConnectorItemEntity<SouthRestItemSettings>,
    contentType: string,
    filePath: string
  ): Promise<{ filename: string; maxInstant: Instant | null }> {
    const { trackInstant, dateTimeInput, jsonPath } = item.settings.trackingInstant!;
    const filename = this.generateFilename(item);
    const mediaType = contentType.toLowerCase();
    const isJson = mediaType.includes('json');
    if (isJson && !trackInstant) {
      return { filename: `${filename}.json`, maxInstant: null };
    }
    if (!isJson && mediaType.includes('xml')) {
      return { filename: `${filename}.xml`, maxInstant: null };
    }
    if (!isJson && !(await this.mayBeJson(filePath))) {
      return { filename, maxInstant: null };
    }
    const text = decodeBody(await fs.readFile(filePath), contentType);
    // An empty body has no max instant (the response is not cached)
    if (!text.trim()) {
      return { filename: isJson ? `${filename}.json` : filename, maxInstant: null };
    }
    // A body of a JSON content type which is not JSON fails the query: its max instant cannot be tracked
    const json = isJson ? { value: JSON.parse(text) as unknown } : parseJson(text);
    if (!json) {
      return { filename, maxInstant: null };
    }
    const maxInstant =
      trackInstant && json.value !== null && typeof json.value === 'object'
        ? this.trackMaxInstant(dateTimeInput!, jsonPath!, json.value as Record<string, unknown> | Array<Record<string, unknown>>)
        : null;
    return { filename: `${filename}.json`, maxInstant };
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
