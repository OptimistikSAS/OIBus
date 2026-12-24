import path from 'node:path';
import type { Readable } from 'node:stream';
import type { URL } from 'node:url';

import type { UndiciHeaders } from 'undici/types/dispatcher';

import type { NorthRESTSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';

import { OIBusError } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import type CertificateService from '../../service/certificate.service';
import { encryptionService } from '../../service/encryption.service';
import type { ReqAuthOptions, ReqOptions, ReqProxyOptions, ReqResponse } from '../../service/http-request.utils';
import { getEndpointUrl, HTTPRequest, readErrorBody, retryableHttpStatusCodes } from '../../service/http-request.utils';
import { toReqProxyOptions, toTlsProbeProxy } from '../../service/proxy.utils';
import { toServerNotTrustedError } from '../../service/server-trust.utils';
import { createMultipartFile } from '../../service/utils-multipart';
import { TlsServerTrust } from '../../service/utils-tls';
import NorthConnector from '../north-connector';

/**
 * Class Console - display values and file path into the console
 */
export default class NorthREST extends NorthConnector<NorthRESTSettings> {
  private readonly certificateService: CertificateService;

  constructor(configuration: NorthConnectorEntity<NorthRESTSettings>, cacheService: CacheService, certificateService: CertificateService) {
    super(configuration, cacheService);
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

  supportedTypes(): Array<string> {
    return ['file'];
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    const testEndpoint = this.connector.settings.test.testEndpoint;
    const testMethod = this.connector.settings.test.testMethod;
    const successCode = this.connector.settings.test.testSuccessCode;

    const requestUrl = getEndpointUrl(testEndpoint, this.connector.settings.host);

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
      throw new Error(`Fetch error: ${(error as Error).message}`);
    }

    if (response.statusCode !== successCode) {
      throw new Error(
        `HTTP request failed with status code ${response.statusCode}, expected ${successCode}. Message: ${await readErrorBody(response)}`
      );
    }
    // Drain the response body so undici can return the connection to its pool.
    await response.body.dump();
    return {
      items: [
        { key: 'URL', value: requestUrl.toString() },
        { key: 'Status Code', value: String(response.statusCode) }
      ]
    };
  }

  async handleContent(contentStream: Readable, cacheMetadata: CacheMetadata): Promise<void> {
    const requestUrl = getEndpointUrl(this.connector.settings.endpoint, this.connector.settings.host);

    const query: Record<string, string | number> = {};
    for (const queryParam of this.connector.settings.queryParams) {
      query[queryParam.key] = queryParam.value;
    }

    const headers: UndiciHeaders = {};
    let body: Readable;

    if (this.connector.settings.sendAs === 'file') {
      const multipart = createMultipartFile(cacheMetadata.contentFile, contentStream);
      headers['content-type'] = multipart.contentType;
      body = multipart.body;
    } else {
      // Send raw body
      body = contentStream;
      const ext = path.extname(cacheMetadata.contentFile).toLowerCase();
      switch (ext) {
        case '.json':
          headers['content-type'] = 'application/json';
          break;
        case '.xml':
          headers['content-type'] = 'application/xml';
          break;
        case '.txt':
          headers['content-type'] = 'text/plain';
          break;
        case '.csv':
          headers['content-type'] = 'text/csv';
          break;
      }
    }

    // Append Custom Headers
    for (const header of this.connector.settings.headers) {
      headers[header.key] = header.value;
    }

    const proxy = this.getProxyOptions();

    const fetchOptions: ReqOptions = {
      method: this.connector.settings.method,
      query,
      body,
      headers: headers,
      auth: this.getAuthorizationOptions(),
      proxy,
      timeout: this.connector.settings.timeout * 1000
    };

    this.handleApiKeyAuth(fetchOptions, requestUrl);

    let response: ReqResponse;
    try {
      response = await this.request(requestUrl, fetchOptions);
    } catch (error) {
      const message = this.getMessageFromError(error);
      throw new OIBusError(`Failed to reach file endpoint "${requestUrl.toString()}": ${message}`, true);
    }

    // Any 2xx code is a success as well: the server accepted the content, which must not be sent again
    if (!response.ok && response.statusCode !== this.connector.settings.successCode) {
      throw new OIBusError(
        `HTTP request failed with status code ${response.statusCode} and message: ${await readErrorBody(response)}`,
        retryableHttpStatusCodes.includes(response.statusCode)
      );
    }
    // Drain the response body so undici can return the connection to its pool.
    await response.body.dump();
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

  /**
   * Convert an unknown request error to a readable message
   */
  private getMessageFromError(error: unknown) {
    if (error instanceof AggregateError) {
      const errors: Array<Error> = [error];

      errors.push(...error.errors);

      const messages: Array<string> = [];

      for (const error of errors) {
        let code: string | number | undefined = undefined;
        let message: string | undefined = undefined;

        if (error.message) {
          message = `message: ${error.message}`;
        }

        if ('code' in error && error.code && (typeof error.code === 'string' || typeof error.code === 'number')) {
          code = `code: ${error.code}`;
        }

        if ([message, code].filter(Boolean).length) {
          messages.push([message, code].filter(Boolean).join(', '));
        }
      }

      return messages.join('; ');
    }

    if (error instanceof Error) {
      return error.message;
    }

    return error;
  }
}
