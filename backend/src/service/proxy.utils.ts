import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent, type HttpsProxyAgentOptions } from 'https-proxy-agent';

import type { ProxySettings } from '../../shared/model/connector/proxy.model';
import { DEFAULT_PROXY_SETTINGS, getApplicableProxyKeys, isValidProxyUrl } from '../../shared/model/connector/proxy.model';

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
 * The settings of a proxy stored as such, every one of them: the ones left out (as a form leaves out the ones that do not
 * apply, see `getApplicableProxyKeys`) keep their saved value, for the user to use them again, and the empty ones are none.
 * As the trusted certificates of the connectors (see `CertificateService.checkSettingsCertificates`), the trusted
 * certificate of a proxy that does not validate against one is not kept: it is not a certificate in use.
 * @param saved the settings saved until now, the default ones (see `DEFAULT_PROXY_SETTINGS`) without
 */
export const toStoredProxySettings = (
  proxy: ProxySettings | null | undefined,
  saved: Readonly<Required<ProxySettings>> = DEFAULT_PROXY_SETTINGS
): Required<ProxySettings> => {
  const stored: Required<ProxySettings> = { ...saved, enabled: !!proxy?.enabled };
  for (const key of ['url', 'username', 'password', 'trustedCertificateId'] as const) {
    const value = proxy?.[key];
    if (value !== undefined) {
      stored[key] = value || null;
    }
  }
  if (proxy?.certificateValidation) {
    stored.certificateValidation = proxy.certificateValidation;
  }
  if (!getApplicableProxyKeys(stored).has('trustedCertificateId')) {
    stored.trustedCertificateId = null;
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
 * An agent tunnelling the requests through a proxy (see `HttpsProxyAgent`), which validates the certificate of the server
 * behind the proxy with these TLS options (see `toTlsTrust`): `HttpsProxyAgent` validates it with the options of the request,
 * which the SDKs leave to the standard validation. The proxy itself is validated with the options of the agent.
 */
export class TrustingHttpsProxyAgent extends HttpsProxyAgent<string> {
  private readonly serverTls: TlsTrust;

  constructor(proxy: string, options: HttpsProxyAgentOptions<string> | undefined, serverTls: TlsTrust) {
    super(proxy, options);
    this.serverTls = serverTls;
  }

  override async connect(
    ...[request, options]: Parameters<HttpsProxyAgent<string>['connect']>
  ): ReturnType<HttpsProxyAgent<string>['connect']> {
    return await super.connect(request, options.secureEndpoint ? { ...options, ...this.serverTls } : options);
  }
}

/**
 * The agent sending the requests of the AWS and Azure SDKs through the proxy, as its settings tell: its credentials in its
 * URL, the TLS options validating the certificate of an `https://` proxy. The requests to an `https://` server go through a
 * tunnel the proxy opens (CONNECT), the ones to an `http://` server (`target`) are forwarded by the proxy, as the SDKs do it
 * themselves. The proxy agents connect to the proxy with these TLS options only: the server behind the proxy is validated as
 * the SDK validates it, or with the `serverTls` given (see `TrustingHttpsProxyAgent`). `undefined` when the requests do not
 * go through a proxy.
 * @throws Error when the proxy is used without URL, or not an `http://` or `https://` one
 */
export function createProxyAgent(proxy: ProxySettings | null | undefined, trustStore: TrustStore): HttpsProxyAgent<string> | undefined;
export function createProxyAgent(
  proxy: ProxySettings | null | undefined,
  trustStore: TrustStore,
  target: 'http' | 'https',
  serverTls?: TlsTrust | null
): HttpsProxyAgent<string> | HttpProxyAgent<string> | undefined;
export function createProxyAgent(
  proxy: ProxySettings | null | undefined,
  trustStore: TrustStore,
  target: 'http' | 'https' = 'https',
  serverTls: TlsTrust | null = null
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
  if (target === 'http') {
    return new HttpProxyAgent(url.toString(), options);
  }
  return serverTls ? new TrustingHttpsProxyAgent(url.toString(), options, serverTls) : new HttpsProxyAgent(url.toString(), options);
}
