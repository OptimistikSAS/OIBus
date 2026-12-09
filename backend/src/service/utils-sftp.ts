import sftpClient from 'ssh2-sftp-client';

import type {
  ServerIdentity,
  ServerIdentityTrustStatus,
  SshHostKeyServerIdentityDetails
} from '../../shared/model/domain/server-identity.model';

import type CertificateService from './certificate.service';
import type ServerIdentityVerifier from './server-identity-verifier';
import type { RevocationSource } from './utils-server-identity';
import {
  checkServerNotRevoked,
  getServerIdentityTrustStatus,
  toSshHostKeyServerIdentity,
  toTrustedServerIdentity
} from './utils-server-identity';

/**
 * The `hostVerifier` of an SSH connection: whether the connection goes on with the server presenting this host key, the
 * host key trusted (the entry of the store the connector selects, or the one trusted in its form), and not revoked in the
 * store. ssh2 calls it during the key exchange, before the authentication, so a server refused never receives any
 * credential. A server refused is kept as pending (see `ServerIdentityVerifier`), unless its host key was revoked.
 */
export const createHostVerifier =
  (trusted: ServerIdentity | null, revocationSource: RevocationSource, verifier: ServerIdentityVerifier) =>
  (hostKey: Buffer): boolean => {
    const presented = toSshHostKeyServerIdentity(hostKey);
    const revoked = checkServerNotRevoked([presented.fingerprint], revocationSource.getRevocationList());
    if (revoked) {
      verifier.refuseRevoked(revoked);
      return false;
    }
    return verifier.verify(presented, trusted);
  };

/**
 * The trust of an SFTP connector in the host key of its server: the entry of the store its settings select
 * (`trustedHostKeyId`), or the host key trusted in its form (not saved yet).
 */
export class SshServerTrust {
  private readonly getSettings: () => { host: string; port: number; username: string; trustedHostKeyId?: string | null };
  private readonly getFormIdentity: () => ServerIdentity | null;
  private readonly certificateService: CertificateService;
  private readonly verifier: ServerIdentityVerifier;

  constructor(
    getSettings: () => { host: string; port: number; username: string; trustedHostKeyId?: string | null },
    getFormIdentity: () => ServerIdentity | null,
    certificateService: CertificateService,
    verifier: ServerIdentityVerifier
  ) {
    this.getSettings = getSettings;
    this.getFormIdentity = getFormIdentity;
    this.certificateService = certificateService;
    this.verifier = verifier;
  }

  /**
   * The host key trusted: the one trusted in the form of the connector, or the entry of the store the settings select,
   * `null` when none is. Fails when the entry selected was revoked.
   */
  private trustedHostKey(): ServerIdentity | null {
    const formIdentity = this.getFormIdentity();
    if (formIdentity?.type === 'ssh-host-key' && (formIdentity.details as SshHostKeyServerIdentityDetails).publicKey) {
      return formIdentity;
    }
    const { trustedHostKeyId } = this.getSettings();
    return trustedHostKeyId
      ? toTrustedServerIdentity({ ...this.certificateService.getTrustedCertificate(trustedHostKeyId), format: 'ssh', certificate: '' })
      : null;
  }

  /**
   * The host key the server presents (see `retrieveSshServerIdentity`), without authenticating. Fails when it was revoked in
   * the store: it cannot be trusted.
   */
  async retrieveServerIdentity(): Promise<ServerIdentity> {
    const { host, port, username } = this.getSettings();
    const identity = await retrieveSshServerIdentity(host, port, username);
    const revoked = checkServerNotRevoked([identity.fingerprint], this.certificateService.getRevocationList());
    if (revoked) {
      throw revoked;
    }
    return identity;
  }

  /** How the host key the server presents compares with the host key trusted */
  status(presented: ServerIdentity): ServerIdentityTrustStatus {
    return getServerIdentityTrustStatus(presented, this.trustedHostKey());
  }

  /** The `hostVerifier` of a connection (see `createHostVerifier`), with the host key trusted now */
  hostVerifier(): (hostKey: Buffer) => boolean {
    return createHostVerifier(this.trustedHostKey(), this.certificateService, this.verifier);
  }
}

/**
 * The identity (the host key) the SSH server presents, obtained by refusing it during the key exchange: the connection
 * stops before the authentication, so no credential is sent.
 */
export const retrieveSshServerIdentity = async (host: string, port: number, username: string): Promise<ServerIdentity> => {
  let identity: ServerIdentity | null = null;
  const client = new sftpClient();
  try {
    await client.connect({
      host,
      port,
      username,
      hostVerifier: (hostKey: Buffer) => {
        identity = toSshHostKeyServerIdentity(hostKey);
        return false;
      }
    });
  } catch (error: unknown) {
    if (!identity) {
      throw error;
    }
  } finally {
    await client.end().catch(() => {
      /* the connection is already closed by the refused host key */
    });
  }
  if (!identity) {
    throw new Error(`The SSH server ${host}:${port} presented no host key`);
  }
  return identity;
};
