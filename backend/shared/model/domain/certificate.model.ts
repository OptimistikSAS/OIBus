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
