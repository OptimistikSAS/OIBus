import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

import { OIBusInfo, RegistrationSettingsCommandDTO } from '../../../shared/model/api/engine.model';
import { Instant } from '../../../shared/model/common/types';

import { OIBusCommand } from '../../model/oianalytics-command.model';
import { OIAnalyticsRegistration } from '../../model/oianalytics-registration.model';
import { HTTPRequest, ReqOptions } from '../http-request.utils';
import { generateRandomId } from '../utils';
import { buildHttpOptions, getHeaders, getProxyOptions, getUrl } from '../utils-oianalytics';
import { OIAnalyticsFetchCommandDTO } from './oianalytics.model';

const OIANALYTICS_TIMEOUT = 30_000;
const OIANALYTICS_DOWNLOAD_TIMEOUT = 900_000; // 15 minutes
const COMMAND_STATUS_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/commands/status`;
const RETRIEVE_CANCELLED_COMMANDS_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/commands/list-by-ids`;
const RETRIEVE_PENDING_COMMANDS_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/commands/pending`;
const REGISTRATION_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/registration`;
const SEND_CONFIGURATION_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/configuration`;
const HISTORY_QUERY_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/configuration/history-query`;
const CONFIGURATION_WORKFLOW_RESULT_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/configuration/configuration-workflow-result`;
const DOWNLOAD_UPDATE_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/upgrade/asset`;
const CONFIGURATION_FILE_OIANALYTICS_ENDPOINT = `/api/oianalytics/oibus/commands/configuration-file`;

export default class OIAnalyticsClient {
  async updateCommandStatus(registrationSettings: OIAnalyticsRegistration, payload: string): Promise<void> {
    const httpOptions = await buildHttpOptions('PUT', true, registrationSettings, null, OIANALYTICS_TIMEOUT, null);
    const url = getUrl(COMMAND_STATUS_OIANALYTICS_ENDPOINT, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    (httpOptions.headers! as Record<string, string>)['Content-Type'] = 'application/json';
    httpOptions.body = payload;

    const response = await HTTPRequest(url, httpOptions);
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
    const httpOptions = await buildHttpOptions('GET', true, registrationSettings, null, OIANALYTICS_TIMEOUT, null);
    httpOptions.query = { ids: commands.map(command => command.id) };

    const response = await HTTPRequest(url, httpOptions);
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
    const httpOptions = await buildHttpOptions('GET', true, registrationSettings, null, OIANALYTICS_TIMEOUT, null);

    const response = await HTTPRequest(url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    return (await response.body.json()) as Array<OIAnalyticsFetchCommandDTO>;
  }

  async register(
    registration: RegistrationSettingsCommandDTO,
    oibusInfo: OIBusInfo,
    publicKey: string
  ): Promise<{ redirectUrl: string; expirationDate: Instant; activationCode: string }> {
    const activationCode = generateRandomId(6);
    const url = getUrl(REGISTRATION_OIANALYTICS_ENDPOINT, registration.host, {
      useApiGateway: registration.useApiGateway,
      apiGatewayBaseEndpoint: registration.apiGatewayBaseEndpoint
    });

    const headers = await getHeaders(true, registration as OIAnalyticsRegistration);
    headers['Content-Type'] = 'application/json';
    const { proxy, acceptUnauthorized } = getProxyOptions(true, registration as OIAnalyticsRegistration, null);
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
        publicKey
      }),
      acceptUnauthorized,
      proxy,
      timeout: OIANALYTICS_TIMEOUT
    };

    const response = await HTTPRequest(url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }

    return { ...((await response.body.json()) as object), activationCode } as {
      redirectUrl: string;
      expirationDate: Instant;
      activationCode: string;
    };
  }

  async checkRegistration(
    registrationSettings: OIAnalyticsRegistration
  ): Promise<{ status: string; expired: boolean; accessToken: string }> {
    if (registrationSettings.checkUrl === null) {
      throw new Error('No check url specified');
    }
    const url = getUrl(registrationSettings.checkUrl, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const headers = await getHeaders(true, registrationSettings);
    headers['Content-Type'] = 'application/json';
    const { proxy, acceptUnauthorized } = getProxyOptions(true, registrationSettings, null);
    const httpOptions: ReqOptions = {
      method: 'GET',
      headers,
      acceptUnauthorized,
      proxy,
      timeout: OIANALYTICS_TIMEOUT
    };

    const response = await HTTPRequest(url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }

    return (await response.body.json()) as { status: string; expired: boolean; accessToken: string };
  }

  async sendConfiguration(registrationSettings: OIAnalyticsRegistration, payload: string): Promise<void> {
    const url = getUrl(SEND_CONFIGURATION_OIANALYTICS_ENDPOINT, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('PUT', true, registrationSettings, null, OIANALYTICS_TIMEOUT, null);
    (httpOptions.headers! as Record<string, string>)['Content-Type'] = 'application/json';
    httpOptions.body = payload;

    const response = await HTTPRequest(url, httpOptions);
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
    const httpOptions = await buildHttpOptions('PUT', true, registrationSettings, null, OIANALYTICS_TIMEOUT, null);
    (httpOptions.headers! as Record<string, string>)['Content-Type'] = 'application/json';
    httpOptions.body = payload;

    const response = await HTTPRequest(url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await readErrorBody(response)}`);
    }
    // Drain the response body so undici can return the connection to its pool.
    await response.body.dump();
  }

  async sendConfigurationWorkflowResult(registrationSettings: OIAnalyticsRegistration, payload: string): Promise<void> {
    const url = getUrl(CONFIGURATION_WORKFLOW_RESULT_OIANALYTICS_ENDPOINT, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('PUT', true, registrationSettings, null, OIANALYTICS_TIMEOUT, null);
    (httpOptions.headers! as Record<string, string>)['Content-Type'] = 'application/json';
    httpOptions.body = payload;

    const response = await HTTPRequest(url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await response.body.text()}`);
    }
  }

  async deleteHistoryQuery(registrationSettings: OIAnalyticsRegistration, historyId: string): Promise<void> {
    const url = getUrl(HISTORY_QUERY_OIANALYTICS_ENDPOINT, registrationSettings.host, {
      useApiGateway: registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    });
    const httpOptions = await buildHttpOptions('DELETE', true, registrationSettings, null, OIANALYTICS_TIMEOUT, null);
    httpOptions.query = { historyId };

    const response = await HTTPRequest(url, httpOptions);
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
    const httpOptions = await buildHttpOptions('GET', true, registrationSettings, null, OIANALYTICS_DOWNLOAD_TIMEOUT, null);
    httpOptions.query = { assetId };

    const response = await HTTPRequest(url, httpOptions);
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
    const httpOptions = await buildHttpOptions('GET', true, registrationSettings, null, OIANALYTICS_DOWNLOAD_TIMEOUT, null);
    httpOptions.query = { fileId };

    const response = await HTTPRequest(url, httpOptions);
    if (!response.ok) {
      throw new Error(`${response.statusCode} - ${await response.body.text()}`);
    }
    return response.body.text();
  }
}
