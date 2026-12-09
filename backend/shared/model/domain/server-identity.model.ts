import type { Instant } from '../common/types';
import type { ServerIdentityType } from '../connector/server-identity-type.model';

/**
 * What an X.509 certificate presented by a server says about it, to be compared with the server before trusting it.
 */
export interface X509ServerIdentityDetails {
  /**
   * The distinguished name of the subject, one attribute per line.
   * @example "CN=My OPC UA Server\nO=Optimistik"
   */
  subject: string;

  /**
   * The distinguished name of the issuer, one attribute per line.
   * @example "CN=My OPC UA Server\nO=Optimistik"
   */
  issuer: string;

  /**
   * The serial number, in hexadecimal.
   * @example "5E2A0C"
   */
  serialNumber: string;

  /**
   * The start of the validity period.
   * @example "2026-01-01T00:00:00.000Z"
   */
  validFrom: Instant;

  /**
   * The end of the validity period.
   * @example "2027-01-01T00:00:00.000Z"
   */
  validTo: Instant;

  /**
   * The URIs of the subject alternative names (the application URI of an OPC UA server).
   * @example ["urn:my-server:UA:Server"]
   */
  uris: Array<string>;

  /**
   * The DNS names of the subject alternative names.
   * @example ["my-server.local"]
   */
  dnsNames: Array<string>;

  /**
   * The IP addresses of the subject alternative names.
   * @example ["192.168.0.10"]
   */
  ipAddresses: Array<string>;

  /**
   * Whether the certificate is self-signed, rather than issued by a certificate authority.
   * @example true
   */
  selfSigned: boolean;

  /**
   * Whether the certificate is a certification authority trusted by a connector: the certificate of its server is validated
   * against it, rather than compared with it. Only set on the identity a connector trusts.
   * @example false
   */
  certificationAuthority?: boolean;

  /**
   * The certificate itself (PEM): trusting the identity adds it to the certificate store, and selects it in the settings of
   * the connector.
   * @example "-----BEGIN CERTIFICATE-----\nMIIDXTCCAkWgAwIBAgIJAKoK/heBjcOuMA0GCSqGSIb3DQEBBQUAMEUx...\n-----END CERTIFICATE-----"
   */
  certificate?: string;
}

/**
 * What the host key presented by an SSH server says about it.
 */
export interface SshHostKeyServerIdentityDetails {
  /**
   * The algorithm of the key.
   * @example "ssh-ed25519"
   */
  keyType: string;

  /**
   * The host key itself, in the OpenSSH format (its algorithm, then the key in base64): trusting the identity adds it to the
   * certificate store, and selects it in the settings of the connector.
   * @example "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl"
   */
  publicKey?: string;
}

/**
 * The identity a server presents to a connector: what a user trusts, and what the connector compares at each connection.
 */
export interface ServerIdentity {
  /**
   * The kind of identity.
   * @example "x509"
   */
  type: ServerIdentityType;

  /**
   * The SHA-256 fingerprint, the only part compared at each connection, in the format of the tools of its kind, to be
   * compared with the server: colon-separated hexadecimal for a certificate, `SHA256:` followed by base64 for an SSH host
   * key (as `ssh-keygen -l` shows it).
   * @example "AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89"
   */
  fingerprint: string;

  /**
   * What the identity says about the server, depending on its type.
   */
  details: X509ServerIdentityDetails | SshHostKeyServerIdentityDetails;
}

/**
 * An identity trusted for a connector: the entry of the certificate store its settings select (a certificate, a
 * certification authority or the host key of an SSH server), with who added it to the store and when.
 */
export interface TrustedServerIdentity extends ServerIdentity {
  /**
   * The id of the entry of the certificate store trusted.
   * @example "certificateId"
   */
  certificateId: string;

  /**
   * The name of the entry of the certificate store trusted.
   * @example "My OPC UA server"
   */
  certificateName: string;

  /**
   * The user who added the entry to the certificate store.
   * @example "admin"
   */
  trustedBy: string;

  /**
   * When the entry was added to the certificate store.
   * @example "2026-01-01T00:00:00.000Z"
   */
  trustedAt: Instant;
}

/**
 * How the identity a server presents compares with the trusted one:
 * - `trusted`: it is the trusted identity
 * - `unknown`: no identity is trusted yet
 * - `changed`: it is not the trusted identity (a renewed certificate, or another server)
 */
export const SERVER_IDENTITY_TRUST_STATUSES = ['trusted', 'unknown', 'changed'] as const;

/**
 * How the identity a server presents compares with the trusted one.
 *
 * @example 'unknown'
 */
export type ServerIdentityTrustStatus = (typeof SERVER_IDENTITY_TRUST_STATUSES)[number];

/**
 * The identity a server presented, and how it compares with the trusted one.
 */
export interface PresentedServerIdentity {
  /**
   * The identity the server presented.
   */
  identity: ServerIdentity;

  /**
   * How it compares with the trusted identity.
   * @example "changed"
   */
  status: ServerIdentityTrustStatus;
}

/**
 * The trust of a connector in the identity of its server: the entry of the certificate store its settings select.
 */
export interface ServerTrust {
  /**
   * The identity trusted, `null` when none is.
   */
  identity: TrustedServerIdentity | null;
}

/**
 * The trust of a connector in the identity of its server, with the identity its server presented when the connector refused
 * it.
 */
export interface ServerTrustState extends ServerTrust {
  /**
   * The identity the server presented at the last connection the connector refused, `null` when it did not refuse any.
   */
  pending: PresentedServerIdentity | null;
}

/**
 * How a TLS client validates the certificate of its server:
 * - `standard`: the validation of Node.js, without any option (the public certification authorities), as `https` does
 * - `trusted`: against a trusted certificate of the certificate store: a certification authority, or the certificate of the
 *   server itself
 */
export const SERVER_CERTIFICATE_VALIDATIONS = ['standard', 'trusted'] as const;

/**
 * How a TLS client validates the certificate of its server (see `SERVER_CERTIFICATE_VALIDATIONS`).
 *
 * @example "standard"
 */
export type ServerCertificateValidation = (typeof SERVER_CERTIFICATE_VALIDATIONS)[number];
