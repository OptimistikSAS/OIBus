import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

import { DateTime } from 'luxon';

import type { OIBusInfo, RegistrationSettingsCommandDTO } from '../../../shared/model/api/engine.model';
import type { Instant } from '../../../shared/model/common/types';
import type { PresentedServerIdentity, ServerIdentity } from '../../../shared/model/domain/server-identity.model';
import type { OIBusCommandType } from '../../../shared/model/oia/command.model';
import type {
  OIBusInteractiveSessionRequestCompletionDTO,
  OIBusInteractiveSessionRequestDTO
} from '../../../shared/model/oia/interactive-session.model';

import type { OIBusCommand } from '../../model/oianalytics-command.model';
import type { OIAnalyticsRegistration } from '../../model/oianalytics-registration.model';
import { OIAnalyticsResponseError } from '../../model/types';
import type { ReqOptions, ReqResponse } from '../http-request.utils';
import { HTTPRequest, readErrorBody } from '../http-request.utils';
import { toStoredProxySettings } from '../proxy.utils';
import { generateRandomId } from '../utils';
import { createMultipartFile } from '../utils-multipart';
import {
  buildHttpOptions,
  getHeaders,
  getOIAnalyticsProbeTarget,
  getOIAnalyticsTlsSettings,
  getProxyOptions,
  getUrl,
  testOIAnalyticsConnection,
  toRegistrationNotTrustedError
} from '../utils-oianalytics';
import type { TrustStore } from '../utils-tls';
import { TlsServerTrust } from '../utils-tls';
import type { OIAnalyticsAccessTokenDTO, OIAnalyticsCheckRegistrationDTO, OIAnalyticsFetchCommandDTO } from './oianalytics.model';
import { createTokenAssertion } from './oianalytics-signing-key.utils';

const OIANALYTICS_TIMEOUT = 30_000;
const OIANALYTICS_DOWNLOAD_TIMEOUT = 900_000; // 15 minutes
const COMMAND_STATUS_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/commands/status`;
const RETRIEVE_CANCELLED_COMMANDS_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/commands/list-by-ids`;
const RETRIEVE_PENDING_COMMANDS_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/commands/pending`;
const REGISTRATION_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/registration`;
const TOKEN_CHALLENGE_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/registration/challenge`;
const REQUEST_TOKEN_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/registration/token`;
const EXCHANGE_TOKEN_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/token/exchange`;
const SEND_CONFIGURATION_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/configuration`;
const HISTORY_QUERY_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/configuration/history-query`;
const SYNC_METADATA_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/sync-metadata`;
const DOWNLOAD_UPDATE_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/upgrade/asset`;
const CONFIGURATION_FILE_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/commands/configuration-file`;
const COMMAND_FILE_OIANALYTICS_ENDPOINT = (commandId: string) => `/api/oianalytics/oibus/commands/${encodeURIComponent(commandId)}/file`;
const SESSION_OIANALYTICS_ENDPOINT = (sessionId: string) => `/api/oianalytics/oibus/sessions/${encodeURIComponent(sessionId)}`;
const SESSION_REQUEST_OIANALYTICS_ENDPOINT = (sessionId: string, requestId: string) =>
  `${SESSION_OIANALYTICS_ENDPOINT(sessionId)}/requests/${encodeURIComponent(requestId)}`;

/**
 * Thrown when OIAnalytics refuses to issue an access token (signing key or long-lived token unknown or revoked): OIBus must
 * be registered again.
 */
export class OIAnalyticsInvalidGrantError extends Error {}

/**
 * Thrown when the OIAnalytics instance doesn't know the signing keys yet (it has not been upgraded): OIBus keeps using its
 * long-lived token.
 */
export class OIAnalyticsSigningKeyUnsupportedError extends Error {}

/**
 * Turn a failed token request into an error, telling apart the refusal of the grant from a transient failure
 */
async function tokenRequestError(response: ReqResponse): Promise<Error> {
  const text = await readErrorBody(response);
  if (response.statusCode === 401) {
    try {
      if ((JSON.parse(text) as { error?: string }).error === 'invalid_grant') {
        return new OIAnalyticsInvalidGrantError(`${response.statusCode} - ${text}`);
      }
    } catch {
      // not a JSON body: a transient failure (an API gateway refusing the request for example)
    }
  }
  return new Error(`${response.statusCode} - ${text}`);
}

/** The identity of OIAnalytics trusted in the form of the registration (not saved yet), see `RegistrationSettingsCommandDTO` */
export const formServerIdentity = (command: RegistrationSettingsCommandDTO): ServerIdentity | null => command.serverTrust?.identity ?? null;

/**
 * The registration settings of the form (not saved yet), as the registration the requests to OIAnalytics are made with: the
 * permissions granted to OIAnalytics play no part in them.
 */
export const toFormRegistration = (command: RegistrationSettingsCommandDTO): OIAnalyticsRegistration => {
  const { commandPermissions: _commandPermissions, ...settings } = command;
  const allowedCommands: Array<OIBusCommandType> = [];
  return { ...settings, proxy: toStoredProxySettings(command.proxy), allowedCommands } as OIAnalyticsRegistration;
};

export default class OIAnalyticsClient {
  private pending: PresentedServerIdentity | null = null;
  // The requests sent with the saved registration since the metrics history last took them (see takeLinkStatistics)
  private linkStatistics = { requests: 0, failedRequests: 0 };
  private lastContact: Instant | null = null;

  private readonly store: TrustStore;

  constructor(store: TrustStore) {
    this.store = store;
  }

  /**
   * The identity OIAnalytics presented at the last request refused because its certificate does not validate as the
   * registration validates it (for a user to review and trust it), `null` when the last request was not refused
   */
  get pendingServerIdentity(): PresentedServerIdentity | null {
    return this.pending;
  }

  /** Counts a request sent with the saved registration (not a test of settings not saved yet) for the metrics history */
  private countRequest(saved: boolean, ok: boolean): void {
    if (!saved) return;
    this.linkStatistics.requests += 1;
    if (ok) {
      this.lastContact = DateTime.now().toUTC().toISO()!;
    } else {
      this.linkStatistics.failedRequests += 1;
    }
  }

  /**
   * The requests sent to OIAnalytics (and those which failed: no answer, or an error status) since the previous call, and
   * when OIAnalytics last answered successfully
   */
  takeLinkStatistics(): { requests: number; failedRequests: number; lastContact: Instant | null } {
    const statistics = { ...this.linkStatistics, lastContact: this.lastContact };
    this.linkStatistics = { requests: 0, failedRequests: 0 };
    return statistics;
  }

  /** Forget the identity refused, when no request is sent to OIAnalytics anymore (OIBus unregistered) */
  forgetPendingServerIdentity(): void {
    this.pending = null;
  }

  /** The validation of the certificate of OIAnalytics, as the registration (or its form) validates it */
  private tlsServerTrust(registration: OIAnalyticsRegistration, formIdentity: ServerIdentity | null, refuse: boolean): TlsServerTrust {
    return new TlsServerTrust(
      () => getOIAnalyticsTlsSettings(true, registration, null),
      () => formIdentity,
      this.store,
      () => getOIAnalyticsProbeTarget(true, registration, null, OIANALYTICS_TIMEOUT, this.store),
      (identity, status) => {
        if (refuse) {
          this.pending = { identity, status };
        }
      }
    );
  }

  /**
   * Sends a request to OIAnalytics, validating its certificate as the registration validates it. When it does not validate,
   * the identity OIAnalytics presents is kept as pending, for a user to review and trust it from the registration (unless the
   * request tests settings not saved yet).
   */
  private async request(
    registration: OIAnalyticsRegistration,
    url: URL,
    options: ReqOptions,
    formIdentity: ServerIdentity | null = null,
    saved = formIdentity === null
  ): Promise<ReqResponse> {
    const tlsServerTrust = this.tlsServerTrust(registration, formIdentity, saved);
    let response: ReqResponse;
    try {
      response = await HTTPRequest(url, { ...options, tls: tlsServerTrust.tls() });
    } catch (error: unknown) {
      this.countRequest(saved, false);
      if (await tlsServerTrust.refuseIfNotTrusted(error)) {
        throw toRegistrationNotTrustedError(error);
      }
      throw error;
    }
    this.countRequest(saved, response.ok);
    if (saved) {
      this.pending = null;
    }
    return response;
  }

  /**
   * The identity OIAnalytics presents with these registration settings, and whether it validates, without sending anything:
   * `null` without TLS (an `http://` host)
   */
  async retrieveServerIdentity(
    registration: OIAnalyticsRegistration,
    formIdentity: ServerIdentity | null = null
  ): Promise<PresentedServerIdentity | null> {
    const tlsServerTrust = this.tlsServerTrust(registration, formIdentity, false);
    const identity = await tlsServerTrust.retrieveServerIdentity();
    return identity ? { identity, status: tlsServerTrust.status(identity) } : null;
  }

  /**
   * Tests the connection to OIAnalytics with registration settings, not saved yet: a 401 is a success while OIBus is not
   * registered (it has no token yet)
   */
  async testConnection(command: RegistrationSettingsCommandDTO, acceptNotRegistered: boolean): Promise<void> {
    const registration = toFormRegistration(command);
    await testOIAnalyticsConnection(
      true,
      registration,
      null,
      (url, options) => this.request(registration, url, options, formServerIdentity(command), false),
      acceptNotRegistered,
      this.store
    );
  }
  async updateCommandStatus(registrationSettings: OIAnalyticsRegistration, payload: string): Promise<void> {
    const httpOptions = await buildHttpOptions('PUT', true, registrationSettings, null, OIANALYTICS_TIMEOUT, this.store);
    const url = getUrl(COMMAND_STATUS_OIANALYTICS_ENDPOINT, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    (httpOptions.headers! as Record<string, string>)['Content-Type'] = 'application/json';
    httpOptions.body = payload;

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    // Drain the response body so undici can return the connection to its pool.
    await response.body.dump();
  }

  async retrieveCancelledCommands(
    registrationSettings: OIAnalyticsRegistration,
    commands: Array<OIBusCommand>
  ): Promise<Array<OIAnalyticsFetchCommandDTO>> {
    const url = getUrl(RETRIEVE_CANCELLED_COMMANDS_OIANALYTICS_ENDPOINT, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('GET', true, registrationSettings, null, OIANALYTICS_TIMEOUT, this.store);
    httpOptions.query = { ids: commands.map(command => command.id) };

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    return (await response.body.json()) as Array<OIAnalyticsFetchCommandDTO>;
  }

  async retrievePendingCommands(registrationSettings: OIAnalyticsRegistration): Promise<Array<OIAnalyticsFetchCommandDTO>> {
    const url = getUrl(RETRIEVE_PENDING_COMMANDS_OIANALYTICS_ENDPOINT, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('GET', true, registrationSettings, null, OIANALYTICS_TIMEOUT, this.store);

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    return (await response.body.json()) as Array<OIAnalyticsFetchCommandDTO>;
  }

  async register(
    command: RegistrationSettingsCommandDTO,
    oibusInfo: OIBusInfo,
    publicKey: string,
    signingPublicKey: string
  ): Promise<{ redirectUrl: string; expirationDate: Instant; activationCode: string }> {
    const registration = toFormRegistration(command);
    const activationCode = generateRandomId(6);
    const url = getUrl(REGISTRATION_OIANALYTICS_ENDPOINT, registration.host, {
      useApiGateway: registration.useApiGateway,
      apiGatewayBaseEndpoint: registration.apiGatewayBaseEndpoint
    });

    const headers = getHeaders(true, registration);
    headers['Content-Type'] = 'application/json';
    const proxy = getProxyOptions(true, registration, null, this.store);
    const httpOptions: ReqOptions = {
      method: 'POST',
      headers,
      body: JSON.stringify({
        activationCode: activationCode,
        oibusId: oibusInfo.oibusId,
        oibusName: oibusInfo.oibusName,
        oibusVersion: oibusInfo.version,
        oibusOs: oibusInfo.operatingSystem,
        oibusArch: oibusInfo.architecture,
        publicKey,
        signingPublicKey
      }),
      proxy,
      timeout: OIANALYTICS_TIMEOUT
    };

    const response = await this.request(registration, url, httpOptions, formServerIdentity(command));
    if (!response.ok) {
      throw new OIAnalyticsResponseError(response.statusCode, await readErrorBody(response));
    }

    return { ...((await response.body.json()) as object), activationCode } as {
      redirectUrl: string;
      expirationDate: Instant;
      activationCode: string;
    };
  }

  async checkRegistration(registrationSettings: OIAnalyticsRegistration): Promise<OIAnalyticsCheckRegistrationDTO> {
    if (registrationSettings.checkUrl === null) {
      throw new Error('No check url specified');
    }
    const url = getUrl(registrationSettings.checkUrl, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const headers = getHeaders(true, registrationSettings);
    headers['Content-Type'] = 'application/json';
    const proxy = getProxyOptions(true, registrationSettings, null, this.store);
    const httpOptions: ReqOptions = {
      method: 'GET',
      headers,
      proxy,
      timeout: OIANALYTICS_TIMEOUT
    };

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }

    return (await response.body.json()) as OIAnalyticsCheckRegistrationDTO;
  }

  /**
   * Get a new access token, signing with the signing key of OIBus a challenge created by OIAnalytics
   * @throws OIAnalyticsInvalidGrantError when OIAnalytics refuses the signing key
   */
  async requestAccessToken(registrationSettings: OIAnalyticsRegistration): Promise<OIAnalyticsAccessTokenDTO> {
    const { challenge } = (await this.postTokenRequest(registrationSettings, TOKEN_CHALLENGE_OIANALYTICS_ENDPOINT)) as {
      challenge: string;
    };
    return (await this.postTokenRequest(registrationSettings, REQUEST_TOKEN_OIANALYTICS_ENDPOINT, {
      assertion: createTokenAssertion(registrationSettings, challenge)
    })) as OIAnalyticsAccessTokenDTO;
  }

  /**
   * Send a request which is not authenticated by the access token
   */
  private async postTokenRequest(
    registrationSettings: OIAnalyticsRegistration,
    endpoint: string,
    body: Record<string, unknown> = {}
  ): Promise<unknown> {
    const url = getUrl(endpoint, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const headers = getHeaders(true, registrationSettings);
    headers['Content-Type'] = 'application/json';
    const httpOptions: ReqOptions = {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      proxy: getProxyOptions(true, registrationSettings, null, this.store),
      timeout: OIANALYTICS_TIMEOUT
    };

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw await tokenRequestError(response);
    }
    return await response.body.json();
  }

  /**
   * Register the signing key of OIBus with the long-lived token of a registration made by an OIBus 3.x, and get a first
   * short-lived access token. OIAnalytics keeps accepting the long-lived token until OIBus uses its signing key: the same
   * request can be sent again when its answer is lost.
   * @throws OIAnalyticsInvalidGrantError when OIAnalytics refuses the long-lived token
   * @throws OIAnalyticsSigningKeyUnsupportedError when OIAnalytics does not know the signing keys yet
   */
  async exchangeToken(registrationSettings: OIAnalyticsRegistration): Promise<OIAnalyticsAccessTokenDTO> {
    const url = getUrl(EXCHANGE_TOKEN_OIANALYTICS_ENDPOINT, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('POST', true, registrationSettings, null, OIANALYTICS_TIMEOUT, this.store);
    (httpOptions.headers! as Record<string, string>)['Content-Type'] = 'application/json';
    httpOptions.body = JSON.stringify({ signingPublicKey: registrationSettings.publicSigningKey });

    const response = await this.request(registrationSettings, url, httpOptions);
    if (response.statusCode === 404) {
      throw new OIAnalyticsSigningKeyUnsupportedError(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    if (!response.ok) {
      throw await tokenRequestError(response);
    }
    return (await response.body.json()) as OIAnalyticsAccessTokenDTO;
  }

  async sendConfiguration(registrationSettings: OIAnalyticsRegistration, payload: string): Promise<void> {
    const url = getUrl(SEND_CONFIGURATION_OIANALYTICS_ENDPOINT, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('PUT', true, registrationSettings, null, OIANALYTICS_TIMEOUT, this.store);
    (httpOptions.headers! as Record<string, string>)['Content-Type'] = 'application/json';
    httpOptions.body = payload;

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    // Drain the response body so undici can return the connection to its pool.
    await response.body.dump();
  }

  async sendHistoryQuery(registrationSettings: OIAnalyticsRegistration, payload: string): Promise<void> {
    const url = getUrl(HISTORY_QUERY_OIANALYTICS_ENDPOINT, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('PUT', true, registrationSettings, null, OIANALYTICS_TIMEOUT, this.store);
    (httpOptions.headers! as Record<string, string>)['Content-Type'] = 'application/json';
    httpOptions.body = payload;

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    // Drain the response body so undici can return the connection to its pool.
    await response.body.dump();
  }

  async sendSyncMetadata(registrationSettings: OIAnalyticsRegistration, payload: string): Promise<void> {
    const url = getUrl(SYNC_METADATA_OIANALYTICS_ENDPOINT, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('PUT', true, registrationSettings, null, OIANALYTICS_TIMEOUT, this.store);
    (httpOptions.headers! as Record<string, string>)['Content-Type'] = 'application/json';
    httpOptions.body = payload;

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    // Drain the response body so undici can return the connection to its pool.
    await response.body.dump();
  }

  async deleteHistoryQuery(registrationSettings: OIAnalyticsRegistration, historyId: string): Promise<void> {
    const url = getUrl(HISTORY_QUERY_OIANALYTICS_ENDPOINT, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('DELETE', true, registrationSettings, null, OIANALYTICS_TIMEOUT, this.store);
    httpOptions.query = { historyId };

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    // Drain the response body so undici can return the connection to its pool.
    await response.body.dump();
  }

  async downloadFile(registrationSettings: OIAnalyticsRegistration, assetId: string, filename: string): Promise<void> {
    const url = getUrl(DOWNLOAD_UPDATE_OIANALYTICS_ENDPOINT, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('GET', true, registrationSettings, null, OIANALYTICS_DOWNLOAD_TIMEOUT, this.store);
    httpOptions.query = { assetId };

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    await pipeline(response.body, createWriteStream(filename));
  }

  /**
   * Retrieves the content of a configuration file to import, stored in OIAnalytics.
   */
  async retrieveConfigurationFile(registrationSettings: OIAnalyticsRegistration, fileId: string): Promise<string> {
    const url = getUrl(CONFIGURATION_FILE_OIANALYTICS_ENDPOINT, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('GET', true, registrationSettings, null, OIANALYTICS_DOWNLOAD_TIMEOUT, this.store);
    httpOptions.query = { fileId };

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    return response.body.text();
  }

  /**
   * Retrieves the file holding the content of a command, stored in OIAnalytics.
   * @throws OIAnalyticsResponseError when OIAnalytics answers with an error status
   */
  async retrieveCommandContent(registrationSettings: OIAnalyticsRegistration, commandId: string): Promise<Buffer> {
    const url = getUrl(COMMAND_FILE_OIANALYTICS_ENDPOINT(commandId), registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('GET', true, registrationSettings, null, OIANALYTICS_DOWNLOAD_TIMEOUT, this.store);

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new OIAnalyticsResponseError(response.statusCode, await readErrorBody(response));
    }
    return Buffer.from(await response.body.arrayBuffer());
  }

  /**
   * Uploads the file produced by a command (memory dump, logs database...) to OIAnalytics, and returns its identifier there.
   */
  async uploadCommandFile(
    registrationSettings: OIAnalyticsRegistration,
    commandId: string,
    filePath: string,
    filename: string
  ): Promise<string> {
    const url = getUrl(COMMAND_FILE_OIANALYTICS_ENDPOINT(commandId), registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('POST', true, registrationSettings, null, OIANALYTICS_DOWNLOAD_TIMEOUT, this.store);
    const multipart = createMultipartFile(filename, createReadStream(filePath), 'application/zip');
    httpOptions.body = multipart.body;
    httpOptions.headers = { ...httpOptions.headers, 'content-type': multipart.contentType };

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    const { fileId } = (await response.body.json()) as { fileId: string };
    return fileId;
  }

  /**
   * Retrieves the requests of an interactive session not retrieved yet. A session closed or expired in OIAnalytics answers
   * a 404 error: OIBus must then stop polling it.
   */
  async retrieveSessionRequests(
    registrationSettings: OIAnalyticsRegistration,
    sessionId: string
  ): Promise<Array<OIBusInteractiveSessionRequestDTO>> {
    const url = getUrl(`${SESSION_OIANALYTICS_ENDPOINT(sessionId)}/requests`, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('GET', true, registrationSettings, null, OIANALYTICS_TIMEOUT, this.store);

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    return (await response.body.json()) as Array<OIBusInteractiveSessionRequestDTO>;
  }

  /**
   * Sends the result of a request of an interactive session.
   */
  async completeSessionRequest(
    registrationSettings: OIAnalyticsRegistration,
    sessionId: string,
    requestId: string,
    completion: OIBusInteractiveSessionRequestCompletionDTO
  ): Promise<void> {
    const url = getUrl(SESSION_REQUEST_OIANALYTICS_ENDPOINT(sessionId, requestId), registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('PUT', true, registrationSettings, null, OIANALYTICS_TIMEOUT, this.store);
    (httpOptions.headers! as Record<string, string>)['Content-Type'] = 'application/json';
    httpOptions.body = JSON.stringify(completion);

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    await response.body.dump();
  }

  /**
   * Uploads the file holding a result of a request of an interactive session too large to be sent inline, before the
   * request is completed.
   */
  async uploadSessionRequestFile(
    registrationSettings: OIAnalyticsRegistration,
    sessionId: string,
    requestId: string,
    filePath: string,
    filename: string
  ): Promise<void> {
    const url = getUrl(`${SESSION_REQUEST_OIANALYTICS_ENDPOINT(sessionId, requestId)}/file`, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('POST', true, registrationSettings, null, OIANALYTICS_DOWNLOAD_TIMEOUT, this.store);
    const multipart = createMultipartFile(filename, createReadStream(filePath), 'application/json');
    httpOptions.body = multipart.body;
    httpOptions.headers = { ...httpOptions.headers, 'content-type': multipart.contentType };

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    await response.body.dump();
  }

  /**
   * Retrieves the configuration file a request of an interactive session previews the import of, and returns its content.
   */
  async retrieveSessionRequestConfigurationFile(
    registrationSettings: OIAnalyticsRegistration,
    sessionId: string,
    requestId: string
  ): Promise<string> {
    const url = getUrl(`${SESSION_REQUEST_OIANALYTICS_ENDPOINT(sessionId, requestId)}/configuration-file`, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('GET', true, registrationSettings, null, OIANALYTICS_DOWNLOAD_TIMEOUT, this.store);

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    return response.body.text();
  }

  /**
   * Closes an interactive session from OIBus (when it stops).
   */
  async closeSession(registrationSettings: OIAnalyticsRegistration, sessionId: string): Promise<void> {
    const url = getUrl(SESSION_OIANALYTICS_ENDPOINT(sessionId), registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('DELETE', true, registrationSettings, null, OIANALYTICS_TIMEOUT, this.store);

    const response = await this.request(registrationSettings, url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    await response.body.dump();
  }
}
