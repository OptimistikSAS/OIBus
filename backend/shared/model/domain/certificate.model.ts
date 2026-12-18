import type { Instant } from '../common/types';

/**
 * The kinds of certificates of the store:
 * - `key-pair`: a certificate OIBus presents, with its private key (HTTPS, OPC UA application and user certificates)
 * - `trusted`: a certificate OIBus trusts, without private key: a certification authority, or the certificate of a server
 *   trusted as is (self-signed...), which the certificate a server presents is validated against
 */
export const CERTIFICATE_KINDS = ['key-pair', 'trusted'] as const;

/**
 * The kind of a certificate of the store.
 * @example "trusted"
 */
export type CertificateKind = (typeof CERTIFICATE_KINDS)[number];

/**
 * The formats of the entries of the store:
 * - `x509`: an X.509 certificate (PEM), with its private key or not
 * - `ssh`: the public key of an SSH server (its host key, in the OpenSSH format), trusted by the SFTP connectors: it has
 *   no private key, no issuer and no expiry
 */
export const CERTIFICATE_FORMATS = ['x509', 'ssh'] as const;

/**
 * The format of an entry of the store.
 * @example "x509"
 */
export type CertificateFormat = (typeof CERTIFICATE_FORMATS)[number];

/**
 * What a certificate of the store is used for, as the user declares it:
 * - `trust`: validating the identity of a server (a certification authority, the certificate of a server trusted as is,
 *   or the host key of an SSH server), without private key
 * - `server-authentication`: presented by OIBus as a server, with its private key (the HTTPS web server)
 * - `client-authentication`: presented by OIBus as a client, with its private key (OPC UA application and user
 *   certificates, TLS client certificates, the Azure authentication)
 *
 * A certificate trusted only has the `trust` purpose; a certificate with its private key has one or both of the others.
 */
export const CERTIFICATE_PURPOSES = ['trust', 'server-authentication', 'client-authentication'] as const;

/**
 * What a certificate of the store is used for (see `CERTIFICATE_PURPOSES`).
 * @example "client-authentication"
 */
export type CertificatePurpose = (typeof CERTIFICATE_PURPOSES)[number];

/** The purposes of a certificate presented by OIBus, with its private key */
export const KEY_PAIR_CERTIFICATE_PURPOSES = ['server-authentication', 'client-authentication'] as const;

/**
 * Where an entry of the store comes from:
 * - `oibus`: added to the store (imported, generated, or trusted from a connector)
 * - `nodejs`: a certification authority bundled with Node.js, in the store only while it is revoked (reinstating it removes
 *   the entry)
 * - `system`: a certification authority of the operating system, in the store only while it is revoked, like `nodejs`
 */
export const CERTIFICATE_ORIGINS = ['oibus', 'nodejs', 'system'] as const;

/**
 * Where an entry of the store comes from (see `CERTIFICATE_ORIGINS`).
 * @example "oibus"
 */
export type CertificateOrigin = (typeof CERTIFICATE_ORIGINS)[number];

/**
 * Where a certification authority the standard validation trusts comes from: bundled with Node.js (the list of Mozilla),
 * or the operating system (an internal certification authority deployed on the machine, for example)
 */
export const CERTIFICATE_AUTHORITY_SOURCES = ['nodejs', 'system'] as const;

/**
 * Where a certification authority the standard validation can trust comes from (see `CERTIFICATE_AUTHORITY_SOURCES`).
 * @example "nodejs"
 */
export type CertificateAuthoritySource = (typeof CERTIFICATE_AUTHORITY_SOURCES)[number];

/**
 * The statuses of a certificate of the store:
 * - `active`: it can be selected and used
 * - `revoked`: a user revoked it: it stays in the store, but is never presented nor trusted any more, and cannot be
 *   trusted again, until a user reinstates it (when it was revoked by mistake).
 */
export const CERTIFICATE_STATUSES = ['active', 'revoked'] as const;

/**
 * The status of a certificate of the store.
 * @example "active"
 */
export type CertificateStatus = (typeof CERTIFICATE_STATUSES)[number];

/**
 * The validity of a certificate of the store at the time it is read, from its expiry:
 * - `valid`: it expires in more than `CERTIFICATE_EXPIRING_DAYS` days
 * - `expiring`: it expires within `CERTIFICATE_EXPIRING_DAYS` days
 * - `expired`: it has expired
 * - `no-expiry`: it does not expire (the host key of an SSH server)
 */
export const CERTIFICATE_VALIDITIES = ['valid', 'expiring', 'expired', 'no-expiry'] as const;

/**
 * The validity of a certificate of the store (see `CERTIFICATE_VALIDITIES`).
 * @example "expiring"
 */
export type CertificateValidity = (typeof CERTIFICATE_VALIDITIES)[number];

/** The number of days before its expiry a certificate is expiring */
export const CERTIFICATE_EXPIRING_DAYS = 30;

/**
 * What uses a certificate of the store: a connector, a history query, the web server or the proxy server (HTTPS), the
 * forward proxy (validating the certificate of an `https://` upstream proxy), the registration of OIBus with OIAnalytics
 * (validating the certificate of OIAnalytics), or the export of the logs to Loki (validating the certificate of an `https://`
 * Loki server) or to syslog over TLS (validating the certificate of the syslog server, and presenting a client certificate)
 */
export const CERTIFICATE_USAGE_TYPES = [
  'south',
  'north',
  'history-query',
  'web-server',
  'proxy-server',
  'forward-proxy',
  'registration',
  'loki',
  'syslog'
] as const;

/**
 * What uses a certificate of the store (see `CERTIFICATE_USAGE_TYPES`).
 * @example "south"
 */
export type CertificateUsageType = (typeof CERTIFICATE_USAGE_TYPES)[number];

/**
 * Something using a certificate of the store.
 */
export interface CertificateUsage {
  /**
   * What uses the certificate.
   * @example "south"
   */
  type: CertificateUsageType;

  /**
   * The id of the connector or history query, `null` for the web server and the registration.
   * @example "southId"
   */
  id: string | null;

  /**
   * The name of the connector, history query or engine, or the host of the registration.
   * @example "OPC UA server"
   */
  name: string;

  /**
   * What it uses the certificate for: presenting it as a server (the web server), as a client (the certificate a connector
   * authenticates with), or trusting it (the certificate a connector or the registration validates its server against).
   * @example "client-authentication"
   */
  purpose: CertificatePurpose;
}

/**
 * A certificate of the chain of a certificate of the store (its intermediate and root certification authorities), as read
 * from it.
 */
export interface CertificateChainEntry {
  /**
   * The distinguished name of the certificate, most specific attribute first.
   * @example "CN=Intermediate CA, O=Example Inc., C=FR"
   */
  subject: string;

  /**
   * The distinguished name of the certification authority which issued the certificate, most specific attribute first.
   * @example "CN=Root CA, O=Example Inc., C=FR"
   */
  issuer: string;

  /**
   * When the certificate expires.
   * @example "2030-01-01T00:00:00.000Z"
   */
  expiry: Instant;

  /**
   * The SHA-256 fingerprint of the certificate, colon-separated hexadecimal.
   * @example "C3:5D:A2:4A:30:F6:52:27:1F:C4:30:16:79:99:DD:60:8A:D4:43:9C:EA:12:94:D7:F4:88:63:CE:A4:73:B6:1A"
   */
  fingerprint: string;
}

/**
 * The types of key OIBus generates and presents its certificates with:
 * - `rsa`: RSA, required by OPC UA and by the Azure (Microsoft Entra) authentication
 * - `ec`: elliptic curve (ECDSA on the NIST curves P-256 or P-384), smaller and faster, for TLS (HTTPS, MQTT, REST...)
 */
export const CERTIFICATE_KEY_TYPES = ['rsa', 'ec'] as const;

/**
 * The type of key of a certificate OIBus presents.
 * @example "ec"
 */
export type CertificateKeyType = (typeof CERTIFICATE_KEY_TYPES)[number];

/** The sizes of the curves of the EC keys OIBus generates: P-256 and P-384 */
export const EC_KEY_SIZES = [256, 384] as const;
