import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';

import { DEFAULT_PROXY_SETTINGS, getApplicableProxyKeys, isValidProxyUrl, ProxySettings } from '../../shared/model/connector/proxy.model';

import { encryptionService } from './encryption.service';
import type { ReqProxyOptions } from './http-request.utils';
import { REFUSE_EVERY_CERTIFICATE, type TlsProbeProxy, type TlsTrust, toTlsTrust, type TrustStore } from './utils-tls';

/**
 * The URL of a proxy used, which must be an `http://` or `https://` one (see `PROXY_URL_PATTERN`): the settings saved before
 * the URL was validated may hold another one, which the HTTP clients would refuse with a less telling error
 * @throws Error when the proxy has no URL, or not an `http://` or `https://` one
 */
const getProxyUrl = (proxy: ProxySettings): string => {
  if (!proxy.url) {
    throw new Error('Proxy URL not specified');
  }
  if (!isValidProxyUrl(proxy.url)) {
    throw new Error(`Proxy URL "${proxy.url}" must start with http:// or https://`);
  }
  return proxy.url;
};

/**
 * The settings of a proxy stored as such, every one of them: the ones that do not apply (see `getApplicableProxyKeys`), left
 * out or not, and the empty ones get their default value (see `DEFAULT_PROXY_SETTINGS`)
 */
export const toStoredProxySettings = (proxy: ProxySettings | null | undefined): Required<ProxySettings> => {
  const applicable = getApplicableProxyKeys(proxy);
  const stored: Required<ProxySettings> = { ...DEFAULT_PROXY_SETTINGS };
  for (const key of applicable) {
    // an empty value (a field left empty) is none
    const value = proxy?.[key];
    if (value !== undefined && value !== null && value !== '') {
      Object.assign(stored, { [key]: value });
    }
  }
  return stored;
};

/**
 * The TLS options validating the certificate of an `https://` proxy as its settings tell (see `toTlsTrust`): the standard
 * validation, or against the trusted certificate selected, refusing every certificate until one is. `null` for an `http://`
 * proxy, which OIBus does not connect to with TLS.
 */
export const toProxyTlsTrust = (proxy: ProxySettings, trustStore: TrustStore): TlsTrust | null => {
  const applicable = getApplicableProxyKeys(proxy);
  if (!applicable.has('certificateValidation')) {
    return null;
  }
  if (!applicable.has('trustedCertificateId')) {
    return toTlsTrust(null, trustStore);
  }
  return proxy.trustedCertificateId
    ? toTlsTrust(trustStore.getTrustedCertificate(proxy.trustedCertificateId).certificate, trustStore)
    : REFUSE_EVERY_CERTIFICATE;
};

/**
 * The proxy of the requests of `HTTPRequest`, as its settings tell: `undefined` when the requests do not go through a proxy
 * @throws Error when the proxy is used without URL, or not an `http://` or `https://` one
 */
export const toReqProxyOptions = (proxy: ProxySettings | null | undefined, trustStore: TrustStore): ReqProxyOptions | undefined => {
  if (!proxy?.enabled) {
    return undefined;
  }
  const options: ReqProxyOptions = { url: getProxyUrl(proxy) };
  if (proxy.username) {
    options.auth = { type: 'url', username: proxy.username, password: proxy.password };
  }
  const tls = toProxyTlsTrust(proxy, trustStore);
  if (tls) {
    options.tls = tls;
  }
  return options;
};

/**
 * The proxy the certificate of a server is read through (see `probeTlsServer`), as its settings tell: `null` when the
 * requests do not go through a proxy
 * @throws Error when the URL of the proxy is not an `http://` or `https://` one
 */
export const toTlsProbeProxy = (proxy: ProxySettings | null | undefined, trustStore: TrustStore): TlsProbeProxy | null => {
  if (!proxy?.enabled || !proxy.url) {
    return null;
  }
  return {
    url: getProxyUrl(proxy),
    username: proxy.username,
    password: proxy.password ? encryptionService.decryptText(proxy.password) : null,
    tls: toProxyTlsTrust(proxy, trustStore)
  };
};

/**
 * The agent sending the requests of the AWS and Azure SDKs through the proxy, as its settings tell: its credentials in its
 * URL, the TLS options validating the certificate of an `https://` proxy. The requests to an `https://` server go through a
 * tunnel the proxy opens (CONNECT), the ones to an `http://` server (`target`) are forwarded by the proxy, as the SDKs do it
 * themselves. The proxy agents connect to the proxy with these TLS options only: the server behind the proxy is validated as
 * the SDK validates it. `undefined` when the requests do not go through a proxy.
 * @throws Error when the proxy is used without URL, or not an `http://` or `https://` one
 */
export function createProxyAgent(proxy: ProxySettings | null | undefined, trustStore: TrustStore): HttpsProxyAgent<string> | undefined;
export function createProxyAgent(
  proxy: ProxySettings | null | undefined,
  trustStore: TrustStore,
  target: 'http' | 'https'
): HttpsProxyAgent<string> | HttpProxyAgent<string> | undefined;
export function createProxyAgent(
  proxy: ProxySettings | null | undefined,
  trustStore: TrustStore,
  target: 'http' | 'https' = 'https'
): HttpsProxyAgent<string> | HttpProxyAgent<string> | undefined {
  if (!proxy?.enabled) {
    return undefined;
  }
  const url = new URL(getProxyUrl(proxy));
  if (proxy.username) {
    url.username = proxy.username;
    url.password = proxy.password ? encryptionService.decryptText(proxy.password) : '';
  }
  const tls = toProxyTlsTrust(proxy, trustStore);
  const options = tls ? { ...tls } : undefined;
  return target === 'http' ? new HttpProxyAgent(url.toString(), options) : new HttpsProxyAgent(url.toString(), options);
}
