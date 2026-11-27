import { Instant, UserInfo } from '../common/types';
import { PresentedServerIdentity, ServerIdentity } from '../domain/server-identity.model';

/**
 * An identity trusted for a connector, with who trusted it and when.
 */
export interface TrustedServerIdentityDTO extends ServerIdentity {
  /**
   * The user who trusted the identity.
   */
  trustedBy: UserInfo;

  /**
   * When the identity was trusted.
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
 * An identity trusted for a connector, as a connector is created or updated. Who trusted it and when are only kept by a
 * configuration import: otherwise, an identity other than the one already trusted is trusted by the user saving the
 * connector.
 */
export interface ServerIdentityCommandDTO extends ServerIdentity {
  /**
   * The user who trusted the identity, kept by a configuration import.
   * @example "admin"
   */
  trustedBy?: string;

  /**
   * When the identity was trusted, kept by a configuration import.
   * @example "2026-01-01T00:00:00.000Z"
   */
  trustedAt?: Instant;
}

/**
 * The trust of a connector in the identity of its server, as a connector is created or updated.
 */
export interface ServerTrustCommandDTO {
  /**
   * The identity to trust, `null` to trust none.
   */
  identity: ServerIdentityCommandDTO | null;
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
