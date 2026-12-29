import type { ProxySettings } from '../../shared/model/connector/proxy.model';
import type { RegistrationStatus } from '../../shared/model/domain/engine.model';
import type { ServerCertificateValidation } from '../../shared/model/domain/server-identity.model';
import type { OIBusCommandType } from '../../shared/model/oia/command.model';

import type { BaseEntity, Instant } from './types';

export interface OIAnalyticsRegistration extends BaseEntity {
  host: string;
  activationCode: string | null;
  /** Encrypted access token */
  token: string | null;
  /** Null for a long-lived token, issued by an OIAnalytics which does not know the signing key of OIBus */
  tokenExpirationDate: Instant | null;
  /** The key pair with which OIBus signs its requests for access tokens. Null for a registration made by an OIBus 3.x */
  publicSigningKey: string | null;
  /** Encrypted private signing key, never sent to OIAnalytics */
  privateSigningKey: string | null;
  publicCipherKey: string | null;
  /** Encrypted private key */
  privateCipherKey: string | null;
  /**
   * Encrypted private key replaced by the last key rotation, to decrypt the secrets OIAnalytics encrypted with the
   * previous public key before it received the new one
   */
  previousPrivateCipherKey: string | null;
  /**
   * When the cipher key pair must be replaced. Null when it must be replaced as soon as OIAnalytics knows the signing key of
   * OIBus (key pair of a registration made by an OIBus 3.x).
   */
  cipherKeyRotationDate: Instant | null;
  status: RegistrationStatus;
  activationDate: Instant;
  activationExpirationDate?: Instant;
  checkUrl: string | null;
  /**
   * The proxy the requests to OIAnalytics go through (its password encrypted): every setting is stored, the ones that do not
   * apply (see `getApplicableProxyKeys`) kept for the user to use them again, but the trusted certificate (see
   * `toStoredProxySettings`)
   */
  proxy: Required<ProxySettings>;
  useApiGateway: boolean;
  apiGatewayHeaderKey: string | null;
  apiGatewayHeaderValue: string | null;
  apiGatewayBaseEndpoint: string | null;
  /** How the certificate of OIAnalytics is validated */
  certificateValidation: ServerCertificateValidation;
  /** The trusted certificate of the store the certificate of OIAnalytics is validated against */
  trustedCertificateId: string | null;
  commandRefreshInterval: number;
  commandRetryInterval: number;
  messageRetryInterval: number;
  /**
   * The commands OIAnalytics is allowed to send, edited through the permissions scoped by risk (see
   * `command-permissions.utils.ts`)
   */
  allowedCommands: Array<OIBusCommandType>;
}

export interface OIAnalyticsRegistrationEditCommand {
  host: string;
  /** The proxy the requests to OIAnalytics go through, its password encrypted */
  proxy: Required<ProxySettings>;
  useApiGateway: boolean;
  apiGatewayHeaderKey: string | null;
  apiGatewayHeaderValue: string | null;
  apiGatewayBaseEndpoint: string | null;
  /** How the certificate of OIAnalytics is validated */
  certificateValidation: ServerCertificateValidation;
  /** The trusted certificate of the store the certificate of OIAnalytics is validated against */
  trustedCertificateId: string | null;
  commandRefreshInterval: number;
  commandRetryInterval: number;
  messageRetryInterval: number;
  /**
   * The commands OIAnalytics is allowed to send, edited through the permissions scoped by risk (see
   * `command-permissions.utils.ts`)
   */
  allowedCommands: Array<OIBusCommandType>;
}

/**
 * The key pair with which OIBus signs its requests for access tokens, its private key encrypted
 */
export interface OIAnalyticsSigningKeys {
  publicKey: string;
  privateKey: string;
}

/**
 * The access token OIAnalytics issues, encrypted, with its expiration date computed by OIBus when it receives it. An
 * OIAnalytics which does not know the signing key of OIBus issues a long-lived access token: the expiration date is then null.
 */
export interface OIAnalyticsRegistrationToken {
  token: string;
  tokenExpirationDate: Instant | null;
}
