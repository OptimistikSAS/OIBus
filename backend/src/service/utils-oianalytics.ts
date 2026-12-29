import { type AccessToken, ClientCertificateCredential, ClientSecretCredential, type TokenCredential } from '@azure/identity';

import type { NorthOIAnalyticsSettingsSpecificSettings } from '../../shared/model/connector/north-settings.model';
import type { SouthOIAnalyticsSettingsSpecificSettings } from '../../shared/model/connector/south-settings.model';
import { usesTls } from '../../shared/model/domain/engine.model';

import type { OIAnalyticsRegistration } from '../model/oianalytics-registration.model';
import { BoundedCache } from './bounded-cache';
import type { ReqAuthOptions, ReqOptions, ReqProxyOptions, ReqResponse } from './http-request.utils';
import { getEndpointUrl, readErrorBody } from './http-request.utils';

// Bounded well above any realistic number of distinct AAD credential configs in use at once, so
// eviction only ever kicks in for genuinely stale entries left behind by connector reconfiguration.
const MAX_CACHED_CREDENTIALS = 50;
const credentialCache = new BoundedCache<string, TokenCredential>(MAX_CACHED_CREDENTIALS);

export function clearOIAnalyticsCredentialCache(): void {
  credentialCache.clear();
}
import { DateTime } from 'luxon';

import type { OIBusPointRecord } from '../../shared/model/common/content.model';

import { AZURE_CERTIFICATE_KEY_TYPES } from '../model/certificate.model';
import type { Instant } from '../model/types';
import type CertificateService from './certificate.service';
import { encryptionService } from './encryption.service';
import { toReqProxyOptions, toTlsProbeProxy } from './proxy.utils';
import { explainExpiredCertificates } from './server-trust.utils';
import { getErrorMessage } from './utils';
import type { TlsProbeTarget, TlsTrustSettings, TrustStore } from './utils-tls';
import { getValidityError, isCertificateError } from './utils-tls';

export interface OIATimeValues {
  type: string;
  data?: {
    id: string;
    dataType: string;
    reference: string;
    description: string;
  };
  unit?: {
    id: string;
    label: string;
  };
  values: Array<string | number>;
  timestamps: Array<Instant>;
}

/**
 * Get authorization options from settings
 */
export const getAuthorizationOptions = async (
  useOIAnalyticsRegistration: boolean,
  registrationSettings: OIAnalyticsRegistration,
  specificSettings: SouthOIAnalyticsSettingsSpecificSettings | NorthOIAnalyticsSettingsSpecificSettings | undefined | null,
  // the certificate service of a connector reads the key pair of its Azure authentication (see `buildHttpOptions`)
  certificateService: CertificateService | TrustStore | null
): Promise<ReqAuthOptions | undefined> => {
  if (useOIAnalyticsRegistration) {
    return {
      type: 'bearer',
      token: registrationSettings.token!
    };
  }

  switch (specificSettings!.authentication) {
    case 'basic': {
      if (!specificSettings!.accessKey) return;

      return {
        type: 'basic',
        username: specificSettings!.accessKey,
        password: specificSettings!.secretKey
      };
    }

    case 'aad-client-secret': {
      const cacheKey = `aad-client-secret|${specificSettings!.tenantId}|${specificSettings!.clientId}|${specificSettings!.scope}`;
      let credential = credentialCache.get(cacheKey);
      if (!credential) {
        credential = new ClientSecretCredential(
          specificSettings!.tenantId!,
          specificSettings!.clientId!,
          encryptionService.decryptText(specificSettings!.clientSecret!)
        );
        credentialCache.set(cacheKey, credential);
      }
      const result = await credential.getToken(specificSettings!.scope!);
      const token = encryptionService.encryptText(`Bearer ${result!.token}`);
      return { type: 'bearer', token };
    }

    case 'aad-certificate': {
      const cacheKey = `aad-certificate|${specificSettings!.tenantId}|${specificSettings!.clientId}|${specificSettings!.certificateId}|${specificSettings!.scope}`;
      let credential = credentialCache.get(cacheKey);
      if (!credential) {
        if (!certificateService || !('getKeyPair' in certificateService)) {
          // the trust store of the registration (see `buildHttpOptions`) reads no key pair
          throw new Error('The certificate of the Azure authentication cannot be read without the certificate service');
        }
        const { certificate, privateKey } = certificateService.getKeyPair(
          specificSettings!.certificateId!,
          'client-authentication',
          AZURE_CERTIFICATE_KEY_TYPES
        );
        credential = new ClientCertificateCredential(specificSettings!.tenantId!, specificSettings!.clientId!, {
          certificate: `${certificate}\n${privateKey}`
        });
        credentialCache.set(cacheKey, credential);
      }
      let result: AccessToken | null;
      try {
        result = await credential.getToken(specificSettings!.scope!);
      } catch (error: unknown) {
        throw certificateService && 'list' in certificateService
          ? explainExpiredCertificates(error, [specificSettings!.certificateId], certificateService)
          : error;
      }
      const token = encryptionService.encryptText(`Bearer ${result!.token}`);
      return { type: 'bearer', token };
    }
  }
};

export const getHost = (
  useOIAnalyticsRegistration: boolean,
  registrationSettings: OIAnalyticsRegistration,
  specificSettings: SouthOIAnalyticsSettingsSpecificSettings | NorthOIAnalyticsSettingsSpecificSettings | undefined | null
) => {
  let host: string;
  if (useOIAnalyticsRegistration) {
    host = registrationSettings.host;
  } else {
    host = specificSettings!.host;
  }
  return host;
};

export const getHeaders = (useOIAnalyticsRegistration: boolean, registrationSettings: OIAnalyticsRegistration): Record<string, string> => {
  const headers: Record<string, string> = {};

  if (useOIAnalyticsRegistration && registrationSettings.useApiGateway) {
    headers[registrationSettings.apiGatewayHeaderKey!] = encryptionService.decryptText(registrationSettings.apiGatewayHeaderValue!);
  }
  return headers;
};

/**
 * The proxy of the requests to OIAnalytics: the one of the registration of OIBus, or the one of the specific settings of a
 * connector (see `toReqProxyOptions`), `undefined` without
 * @throws Error when the proxy is used without URL, or not an `http://` or `https://` one
 */
export const getProxyOptions = (
  useOIAnalyticsRegistration: boolean,
  registrationSettings: OIAnalyticsRegistration,
  specificSettings: SouthOIAnalyticsSettingsSpecificSettings | NorthOIAnalyticsSettingsSpecificSettings | undefined | null,
  trustStore: TrustStore | null
): ReqProxyOptions | undefined =>
  toReqProxyOptions(useOIAnalyticsRegistration ? registrationSettings.proxy : specificSettings!.proxy, trustStore!);

/**
 * How the certificate of OIAnalytics is validated: as the registration of OIBus validates it, or as the specific settings
 * of a connector do
 */
export const getOIAnalyticsTlsSettings = (
  useOIAnalyticsRegistration: boolean,
  registrationSettings: OIAnalyticsRegistration,
  specificSettings: SouthOIAnalyticsSettingsSpecificSettings | NorthOIAnalyticsSettingsSpecificSettings | undefined | null
): TlsTrustSettings =>
  useOIAnalyticsRegistration
    ? { certificateValidation: registrationSettings.certificateValidation, trustedCertificateId: registrationSettings.trustedCertificateId }
    : { certificateValidation: specificSettings!.certificateValidation, trustedCertificateId: specificSettings!.trustedCertificateId };

/**
 * Where the certificate OIAnalytics presents is read, through the proxy the requests use: `null` without TLS (an `http://`
 * host)
 */
export const getOIAnalyticsProbeTarget = (
  useOIAnalyticsRegistration: boolean,
  registrationSettings: OIAnalyticsRegistration,
  specificSettings: SouthOIAnalyticsSettingsSpecificSettings | NorthOIAnalyticsSettingsSpecificSettings | undefined | null,
  timeoutMs: number,
  trustStore: TrustStore | null
): TlsProbeTarget | null => {
  const host = getHost(useOIAnalyticsRegistration, registrationSettings, specificSettings);
  if (!usesTls(host)) {
    return null;
  }
  const proxy = toTlsProbeProxy(useOIAnalyticsRegistration ? registrationSettings.proxy : specificSettings!.proxy, trustStore!);
  return { url: host, defaultPort: 443, proxy, timeoutMs };
};

/**
 * The error of a request to OIAnalytics refused because its certificate does not validate as the registration of OIBus
 * validates it: the identity OIAnalytics presents is reviewed and trusted from the registration, unless a certificate is out
 * of its validity period, which the error then tells. Other errors as they are.
 */
export const toRegistrationNotTrustedError = (error: unknown): unknown =>
  getValidityError(error) ??
  (isCertificateError(error)
    ? new Error(
        `The certificate of OIAnalytics does not validate as the registration of OIBus validates it: review the identity of OIAnalytics from the registration (${getErrorMessage(error)})`
      )
    : error);

export const buildHttpOptions = async (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  useOIAnalyticsRegistration: boolean,
  registrationSettings: OIAnalyticsRegistration,
  specificSettings: SouthOIAnalyticsSettingsSpecificSettings | NorthOIAnalyticsSettingsSpecificSettings | undefined | null,
  timeout: number,
  // the certificate service for a connector (its client certificate, the trusted certificate of its proxy...), the trust
  // store of the registration otherwise (the trusted certificate of its proxy)
  certificateService: CertificateService | TrustStore | null,
  acceptNotRegistered = false
): Promise<ReqOptions> => {
  if (!acceptNotRegistered && useOIAnalyticsRegistration && registrationSettings.status !== 'REGISTERED') {
    throw new Error('OIBus not registered in OIAnalytics');
  }

  const headers = getHeaders(useOIAnalyticsRegistration, registrationSettings);
  const auth = await getAuthorizationOptions(useOIAnalyticsRegistration, registrationSettings, specificSettings, certificateService);
  const proxy = getProxyOptions(useOIAnalyticsRegistration, registrationSettings, specificSettings, certificateService);
  return {
    method,
    headers,
    auth,
    proxy,
    timeout
  };
};

export const getUrl = (
  targetEndpoint: string,
  host: string,
  apiGateway: { useApiGateway: boolean; apiGatewayBaseEndpoint: string | null }
): URL => {
  if (apiGateway.useApiGateway && apiGateway.apiGatewayBaseEndpoint) {
    // The base endpoint belongs to the configuration of the gateway, which can be on its own host
    const { origin } = new URL(apiGateway.apiGatewayBaseEndpoint, host);
    return getEndpointUrl(apiGateway.apiGatewayBaseEndpoint + targetEndpoint, host, origin);
  }
  return getEndpointUrl(targetEndpoint, host);
};

/**
 * Parse data from OIAnalytics time values API
 * check data from OIAnalytics API for result of
 * For now, only 'record-list' type is accepted
 * Expected data are : [
 *   {
 *     type: 'record-list',
 *     unit: { id: '2', label: '%' },
 *     data: {
 *       dataType: 'RAW_TIME_DATA',
 *       id: 'D4',
 *       reference: 'DCS_CONC_O2_MCT',
 *       description: 'Concentration O2 fermentation'
 *     },
 *     timestamps: ['2022-01-01T00:00:00Z', '2022-01-01T00:10:00Z'],
 *     values: [63.6414804414747,  87.2277880675425]
 *   },
 *   {
 *     type: 'record-list',
 *     unit: { id: '180', label: 'pH' },
 *     data: {
 *       dataType: 'RAW_TIME_DATA',
 *       id: 'D5',
 *       reference: 'DCS_PH_MCT',
 *       description: 'pH fermentation'
 *     },
 *     timestamps: ['2022-01-01T00:00:00Z', '2022-01-01T00:10:00Z'],
 *     values: [7.51604342731906,  7.5292481205665]
 *   }
 * ]
 * Return the formatted results flattened for easier access
 * (into csv files for example) and the latestDateRetrieved in ISO String format
 */
export const parseData = (httpResult: Array<OIATimeValues>): { formattedResult: Array<OIBusPointRecord>; maxInstant: Instant } => {
  const formattedData: Array<OIBusPointRecord> = [];
  let maxInstant = DateTime.fromMillis(0).toUTC().toISO()!;
  for (const element of httpResult) {
    element.values.forEach((currentValue: string | number, index: number) => {
      const resultInstant = DateTime.fromISO(element.timestamps[index]).toUTC().toISO()!;

      formattedData.push({
        pointId: element.data!.reference,
        timestamp: resultInstant,
        value: currentValue,
        unit: element.unit!.label
      });
      if (resultInstant > maxInstant) {
        maxInstant = resultInstant;
      }
    });
  }
  return { formattedResult: formattedData, maxInstant };
};

/**
 * Test connection to OIAnalytics by calling the status endpoint
 * This function is shared between North/South OIAnalytics connectors and the registration service
 */
export const testOIAnalyticsConnection = async (
  useOIAnalyticsRegistration: boolean,
  registrationSettings: OIAnalyticsRegistration,
  specificSettings: SouthOIAnalyticsSettingsSpecificSettings | NorthOIAnalyticsSettingsSpecificSettings | undefined | null,
  // sends the request, validating the certificate of OIAnalytics
  request: (url: URL, options: ReqOptions) => Promise<ReqResponse>,
  acceptNotRegistered: boolean,
  // the certificates of the store the settings select (the trusted certificate of their proxy...), see `buildHttpOptions`
  certificateService: CertificateService | TrustStore | null
): Promise<void> => {
  const httpOptions = await buildHttpOptions(
    'GET',
    useOIAnalyticsRegistration,
    registrationSettings,
    specificSettings,
    30000,
    certificateService,
    acceptNotRegistered
  );

  const requestUrl = getUrl(
    '/api/oianalytics/oibus/status',
    useOIAnalyticsRegistration ? registrationSettings.host : specificSettings!.host,
    {
      useApiGateway: useOIAnalyticsRegistration && registrationSettings.useApiGateway,
      apiGatewayBaseEndpoint: registrationSettings.apiGatewayBaseEndpoint
    }
  );

  let response: ReqResponse;
  try {
    response = await request(requestUrl, httpOptions);
  } catch (error) {
    throw new Error(`Fetch error: ${getErrorMessage(error)}`);
  }

  // During initial registration, a 401 response is expected and considered successful
  // because the token hasn't been retrieved yet
  if (acceptNotRegistered && response.statusCode === 401) {
    // Drain the response body so undici can return the connection to its pool.
    await response.body.dump();
    return;
  }

  if (!response.ok) {
    throw new Error(`HTTP request failed with status code ${response.statusCode} and message: ${await readErrorBody(response)}`);
  }
  // Drain the response body so undici can return the connection to its pool.
  await response.body.dump();
};
