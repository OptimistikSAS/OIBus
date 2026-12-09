import type { Instant, UserInfo } from '../common/types';
import type { ServerIdentity } from '../domain/server-identity.model';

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
