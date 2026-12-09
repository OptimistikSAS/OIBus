import type { Instant, UserInfo } from '../common/types';
import type { PresentedServerIdentity, ServerIdentity } from '../domain/server-identity.model';

/**
 * An identity trusted for a connector: the entry of the certificate store its settings select, with who added it to the
 * store and when.
 */
export interface TrustedServerIdentityDTO extends ServerIdentity {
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
   */
  trustedBy: UserInfo;

  /**
   * When the entry was added to the certificate store.
   * @example "2026-01-01T00:00:00.000Z"
   */
  trustedAt: Instant;
}

/**
 * The trust of a connector in the identity of its server.
 */
export interface ServerTrustDTO {
  /**
   * The identity trusted, `null` when none is.
   */
  identity: TrustedServerIdentityDTO | null;
}

/**
 * The trust of a connector in the identity of its server, with the identity its server presented when the connector refused
 * it.
 */
export interface ServerTrustStateDTO extends ServerTrustDTO {
  /**
   * The identity the server presented at the last connection the connector refused (the connector waits for a user to
   * trust it), `null` when it did not refuse any.
   */
  pending: PresentedServerIdentity | null;
}

/**
 * The identity of its server trusted in the form of a connector, after a connection test, as the connector is created or
 * updated: the certificate or the host key it holds is added to the certificate store (or the entry of the store with the
 * same fingerprint is reused), and selected in the settings of the connector.
 */
export interface ServerTrustCommandDTO {
  /**
   * The identity to trust, with its certificate (`details.certificate`) or its host key (`details.publicKey`): `null` to
   * keep the entry of the store the settings select.
   */
  identity: ServerIdentity | null;
}

/**
 * Trust the identity the server of a connector presents.
 */
export interface TrustServerIdentityCommandDTO {
  /**
   * The SHA-256 fingerprint of the identity to trust, as the connection test showed it: the server is asked for its
   * identity again, which is trusted only if its fingerprint is this one.
   * @example "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s"
   */
  fingerprint: string;
}

/**
 * A connector, a side of a history query or the registration with OIAnalytics whose server presented an identity which is
 * not trusted at its last connection: it refuses its server until a user reviews this identity and trusts it from its page.
 */
export interface ServerIdentityReviewDTO {
  /**
   * What refuses its server.
   * @example "south"
   */
  type: 'south' | 'north' | 'history-query' | 'registration';
  /**
   * The id of the connector or history query, `null` for the registration.
   * @example "southId"
   */
  id: string | null;
  /**
   * The name of the connector or history query, `null` for the registration.
   * @example "OPC UA server"
   */
  name: string | null;
  /**
   * The side of the history query whose server is refused, `null` otherwise.
   * @example null
   */
  side: 'south' | 'north' | null;
  /**
   * How the identity presented compares with the trusted one: `unknown` when no identity is trusted, `changed` otherwise.
   * @example "unknown"
   */
  status: 'unknown' | 'changed';
}
