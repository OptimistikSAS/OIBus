import type { PresentedServerIdentity, ServerIdentity, ServerIdentityTrustStatus } from '../../shared/model/domain/server-identity.model';

import type { ILogger } from '../model/logger.model';
import { describeServerIdentity, getServerIdentityTrustStatus } from './utils-server-identity';

/**
 * Compares the identity a server presents with the one the connector trusts, at each connection, and keeps the identity the
 * connector refused (pending, until a user trusts it). Shared by the South and North connectors, which only extract the
 * identity their protocol presents.
 */
export default class ServerIdentityVerifier {
  private pending: PresentedServerIdentity | null = null;

  private readonly getLogger: () => ILogger;

  constructor(getLogger: () => ILogger) {
    this.getLogger = getLogger;
  }

  /**
   * Whether the connection can go on with a server presenting this identity: the trusted identity only (the entry of the
   * store the connector selects, or the identity trusted in its form). Otherwise, the identity is kept as pending, until a
   * user reviews and trusts it, and the connection must be refused before any credential is sent.
   */
  verify(presented: ServerIdentity, trusted: ServerIdentity | null): boolean {
    const status = getServerIdentityTrustStatus(presented, trusted);
    if (status === 'trusted') {
      this.pending = null;
      return true;
    }
    this.refuse(presented, status, trusted);
    return false;
  }

  /** Accepts the identity a server presented, validated by the connector itself: nothing is pending anymore */
  accept(): void {
    this.pending = null;
  }

  /**
   * Refuses a server presenting an identity revoked in the store (see `checkServerNotRevoked`): it is not kept as pending, as
   * it cannot be trusted again (until the entry of the store is reinstated)
   */
  refuseRevoked(revoked: Error): void {
    this.pending = null;
    this.getLogger().error(`${revoked.message}: connection refused`);
  }

  /**
   * Keeps the identity a server presented as pending, the connection having been refused: by `verify`, or by the
   * validation of the certificate of the server against the certificate of the store the connector trusts (which the
   * identity does not validate against).
   */
  refuse(presented: ServerIdentity, status: Exclude<ServerIdentityTrustStatus, 'trusted'>, trusted: ServerIdentity | null = null): void {
    this.pending = { identity: presented, status };
    this.getLogger().error(
      status === 'changed' && trusted
        ? `Connection refused: the server presents the ${describeServerIdentity(presented)}, which is not the trusted one (${describeServerIdentity(trusted)}). Review it and trust it to connect`
        : status === 'changed'
          ? `Connection refused: the server presents the ${describeServerIdentity(presented)}, which does not validate against the trusted certificate. Review it and trust it to connect`
          : `Connection refused: the server presents the ${describeServerIdentity(presented)}, which is not trusted. Review it and trust it to connect`
    );
  }

  /** The identity the server presented at the last connection refused, `null` when the last connection was not refused. */
  get pendingIdentity(): PresentedServerIdentity | null {
    return this.pending;
  }

  /** Forget the identity refused, before a new connection attempt (a restart of the connector). */
  reset(): void {
    this.pending = null;
  }
}
