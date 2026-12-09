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
  /** Encrypted refresh token, null for a registration made before the tokens could be refreshed */
  refreshToken: string | null;
  tokenExpirationDate: Instant | null;
  refreshTokenExpirationDate: Instant | null;
  publicCipherKey: string | null;
  /** Encrypted private key */
  privateCipherKey: string | null;
  /**
   * Encrypted private key replaced by the last key rotation, to decrypt the secrets OIAnalytics encrypted with the
   * previous public key before it received the new one
   */
  previousPrivateCipherKey: string | null;
  /**
   * When the key pair must be replaced: when the refresh token issued with it would have expired. Null when it must be
   * replaced at the next refresh (key pair of a registration made before the tokens could be refreshed).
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
 * The tokens OIAnalytics issues on registration, refresh or exchange, with their expiration dates computed by OIBus when
 * it receives them. The tokens are encrypted. An OIAnalytics which can't refresh tokens yet only issues a long-lived
 * access token: the other fields are then null.
 */
export interface OIAnalyticsRegistrationTokens {
  token: string;
  refreshToken: string | null;
  tokenExpirationDate: Instant | null;
  refreshTokenExpirationDate: Instant | null;
}
