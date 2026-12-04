import type { OIBusAttribute, OIBusObjectAttribute, OIBusProxyAttribute } from './form.model';

/**
 * How the certificate of an `https://` proxy is validated:
 * - `standard`: the validation of Node.js (the public certification authorities)
 * - `trusted`: against a trusted certificate of the store (a certification authority, or the certificate of the proxy itself)
 */
export const PROXY_CERTIFICATE_VALIDATIONS = ['standard', 'trusted'] as const;

/**
 * How the certificate of an `https://` proxy is validated.
 *
 * @example 'standard'
 */
export type ProxyCertificateValidation = (typeof PROXY_CERTIFICATE_VALIDATIONS)[number];

/**
 * The settings of a `proxy` attribute: the proxy the requests of a connector go through. The settings that do not apply
 * (see `getApplicableProxyKeys`) may be left out, as the forms leave them out.
 */
export interface ProxySettings {
  /**
   * Whether the requests go through the proxy.
   * @example true
   */
  enabled: boolean;

  /**
   * The URL of the proxy, `http://` or `https://`: with an `https://` URL, OIBus connects to the proxy itself with TLS.
   * @example "https://proxy.example.com:3128"
   */
  url?: string | null;

  /**
   * The username authenticating OIBus on the proxy, none without.
   * @example "oibus"
   */
  username?: string | null;

  /**
   * The password authenticating OIBus on the proxy (encrypted when stored, empty when sent by OIBus).
   * @example null
   */
  password?: string | null;

  /**
   * How the certificate of an `https://` proxy is validated.
   * @example "standard"
   */
  certificateValidation?: ProxyCertificateValidation;

  /**
   * The trusted certificate of the store the certificate of an `https://` proxy is validated against, with the `trusted`
   * validation.
   * @example null
   */
  trustedCertificateId?: string | null;
}

/** The settings of a proxy not used */
export const DEFAULT_PROXY_SETTINGS: Readonly<Required<ProxySettings>> = Object.freeze({
  enabled: false,
  url: null,
  username: null,
  password: null,
  certificateValidation: 'standard',
  trustedCertificateId: null
});

/**
 * The URLs a proxy accepts: `http://` or `https://` ones (the scheme in any case), with a host. A pattern without flags,
 * as the forms and the validators of the manifests take it.
 */
export const PROXY_URL_PATTERN = '^[hH][tT][tT][pP][sS]?:\\/\\/[^\\/].*';

/** Whether a URL is one a proxy accepts (see `PROXY_URL_PATTERN`) */
export const isValidProxyUrl = (url: string | null | undefined): boolean => new RegExp(PROXY_URL_PATTERN).test(url ?? '');

/** Whether OIBus connects to the proxy with TLS, which presents a certificate to validate */
export const isHttpsProxyUrl = (url: string | null | undefined): boolean => /^https:\/\//i.test(url ?? '');

/**
 * The settings of the proxy that apply, as they are shown in the forms and validated: the URL and the credentials once the
 * proxy is used, how its certificate is validated with an `https://` URL, and the trusted certificate with the `trusted`
 * validation. The others are left out of the settings saved.
 */
export const getApplicableProxyKeys = (proxy: Partial<ProxySettings> | null | undefined): Set<keyof ProxySettings> => {
  const keys = new Set<keyof ProxySettings>(['enabled']);
  if (!proxy?.enabled) {
    return keys;
  }
  keys.add('url').add('username').add('password');
  if (!isHttpsProxyUrl(proxy.url)) {
    return keys;
  }
  keys.add('certificateValidation');
  if (proxy.certificateValidation === 'trusted') {
    keys.add('trustedCertificateId');
  }
  return keys;
};

/**
 * The attributes the settings of a proxy are made of, as an object attribute: how they are shown, and where the secret
 * (the password) is. Which ones apply depends on the values of the others (see `getApplicableProxyKeys`), not on enabling
 * conditions.
 */
export const toProxyObjectAttribute = (attribute: OIBusProxyAttribute): OIBusObjectAttribute => ({
  type: 'object',
  key: attribute.key,
  translationKey: attribute.translationKey,
  validators: attribute.validators,
  displayProperties: attribute.displayProperties,
  enablingConditions: [],
  attributes: [
    {
      type: 'boolean',
      key: 'enabled',
      translationKey: 'configuration.oibus.manifest.proxy.enabled',
      defaultValue: false,
      validators: [{ type: 'REQUIRED', arguments: [] }],
      displayProperties: { row: 0, columns: 3, displayInViewMode: true }
    },
    {
      type: 'string',
      key: 'url',
      translationKey: 'configuration.oibus.manifest.proxy.url',
      defaultValue: null,
      validators: [
        { type: 'REQUIRED', arguments: [] },
        { type: 'PATTERN', arguments: [PROXY_URL_PATTERN] }
      ],
      displayProperties: { row: 0, columns: 9, displayInViewMode: true }
    },
    {
      type: 'string',
      key: 'username',
      translationKey: 'configuration.oibus.manifest.proxy.username',
      defaultValue: null,
      validators: [],
      displayProperties: { row: 1, columns: 6, displayInViewMode: false }
    },
    {
      type: 'secret',
      key: 'password',
      translationKey: 'configuration.oibus.manifest.proxy.password',
      validators: [],
      displayProperties: { row: 1, columns: 6, displayInViewMode: false }
    },
    {
      type: 'string-select',
      key: 'certificateValidation',
      translationKey: 'configuration.oibus.manifest.proxy.certificate-validation',
      selectableValues: [...PROXY_CERTIFICATE_VALIDATIONS],
      defaultValue: 'standard',
      validators: [{ type: 'REQUIRED', arguments: [] }],
      displayProperties: { row: 2, columns: 6, displayInViewMode: false }
    },
    {
      type: 'certificate',
      key: 'trustedCertificateId',
      translationKey: 'configuration.oibus.manifest.proxy.trusted-certificate-id',
      purpose: 'trust',
      validators: [{ type: 'REQUIRED', arguments: [] }],
      displayProperties: { row: 2, columns: 6, displayInViewMode: false }
    }
  ]
});

/**
 * The attribute, a proxy being given as its object attribute (see `toProxyObjectAttribute`): for the code walking the
 * settings by their manifest only for their secrets, which handles the proxies as any object.
 */
export const withProxyAsObject = (attribute: OIBusAttribute): Exclude<OIBusAttribute, OIBusProxyAttribute> =>
  attribute.type === 'proxy' ? toProxyObjectAttribute(attribute) : attribute;
