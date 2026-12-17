import type { Algorithms, ParsedKey, PublicKeyAuthMethod } from 'ssh2';
import { utils as ssh2Utils } from 'ssh2';
import type { SftpConnectConfig } from 'ssh2-sftp-client';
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
 * The algorithms the SSH connections of OIBus offer, most preferred first: those of ssh2 without the ones based on SHA-1
 * (the `ssh-rsa` signature, `hmac-sha1`, the `diffie-hellman-*-sha1` key exchanges) or on CBC ciphers. An RSA host key
 * still works, signed with `rsa-sha2-512` or `rsa-sha2-256`: only its SHA-1 signature (`ssh-rsa`) is refused.
 */
export const SSH_ALGORITHMS = {
  kex: [
    'curve25519-sha256',
    'curve25519-sha256@libssh.org',
    'ecdh-sha2-nistp256',
    'ecdh-sha2-nistp384',
    'ecdh-sha2-nistp521',
    'diffie-hellman-group-exchange-sha256',
    'diffie-hellman-group16-sha512',
    'diffie-hellman-group18-sha512',
    'diffie-hellman-group14-sha256'
  ],
  serverHostKey: ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'rsa-sha2-512', 'rsa-sha2-256'],
  cipher: ['aes128-gcm@openssh.com', 'aes256-gcm@openssh.com', 'chacha20-poly1305@openssh.com', 'aes128-ctr', 'aes192-ctr', 'aes256-ctr'],
  hmac: ['hmac-sha2-256-etm@openssh.com', 'hmac-sha2-512-etm@openssh.com', 'hmac-sha2-256', 'hmac-sha2-512']
} satisfies Algorithms;

type SshAlgorithmCategory = keyof typeof SSH_ALGORITHMS;

/**
 * What ssh2 reports when no algorithm of a category is common to both sides, the line where its `debug` callback logs the
 * algorithms the server offers for it, and how to name that category
 */
const HANDSHAKE_FAILURES: Array<{ failure: string; line: string; category: SshAlgorithmCategory; name: string }> = [
  { failure: 'no matching key exchange algorithm', line: 'KEX method', category: 'kex', name: 'key exchange' },
  { failure: 'no matching host key format', line: 'Host key format', category: 'serverHostKey', name: 'host key' },
  { failure: 'no matching C->S cipher', line: 'C->S cipher', category: 'cipher', name: 'cipher' },
  { failure: 'no matching S->C cipher', line: 'S->C cipher', category: 'cipher', name: 'cipher' },
  { failure: 'no matching C->S MAC', line: 'C->S MAC', category: 'hmac', name: 'MAC' },
  { failure: 'no matching S->C MAC', line: 'S->C MAC', category: 'hmac', name: 'MAC' }
];
const REMOTE_OFFER_LINE = /^Handshake: \(remote\) ([^:]+): (.*)$/;

/**
 * The key of the authentication with a private key, which never signs with SHA-1: ssh2 signs with `ssh-rsa` (RSA with SHA-1)
 * when the server does not announce `rsa-sha2-256` or `rsa-sha2-512` (`server-sig-algs`), and a DSA key only signs with SHA-1.
 * The signature refused fails the authentication with this error, before any signature is sent.
 */
export const toSha2OnlyKey = (privateKey: string | Buffer, passphrase?: string | Buffer): ParsedKey => {
  const parsed = ssh2Utils.parseKey(privateKey, passphrase || undefined) as ParsedKey | Array<ParsedKey> | Error;
  if (parsed instanceof Error) {
    throw new Error(`Cannot parse the private key: ${parsed.message}`);
  }
  // A file in the OpenSSH format may hold several keys: ssh2 uses the first one
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  if (key.type === 'ssh-dss') {
    throw new Error('DSA private keys (ssh-dss) sign with SHA-1, which OIBus refuses: use an Ed25519, ECDSA or RSA key');
  }
  const sign = key.sign.bind(key) as (data: Buffer | string, algo?: string) => Buffer | Error;
  return Object.assign(key, {
    sign: (data: Buffer | string, algo?: string): Buffer | Error =>
      algo === 'sha1'
        ? new Error(
            'the SSH server does not accept the RSA client key with SHA-2 (rsa-sha2-256 or rsa-sha2-512), and OIBus refuses to sign with SHA-1 (ssh-rsa): ' +
              'use an Ed25519 or ECDSA key, or let the server accept rsa-sha2-256 or rsa-sha2-512'
          )
        : sign(data, algo)
  });
};

/**
 * Open the SFTP connection of the client with the algorithms of OIBus (see `SSH_ALGORITHMS`), and a private key which never
 * signs with SHA-1 (see `toSha2OnlyKey`). When the server offers no algorithm OIBus accepts in a category, the error names
 * what the server offers and what OIBus accepts.
 */
export const connectSftp = async (client: sftpClient, options: SftpConnectConfig): Promise<void> => {
  const { privateKey, passphrase, ...connectOptions } = options;
  const config: SftpConnectConfig = { ...connectOptions, algorithms: SSH_ALGORITHMS };
  if (privateKey) {
    const publicKey: PublicKeyAuthMethod = { type: 'publickey', username: options.username!, key: toSha2OnlyKey(privateKey, passphrase) };
    config.authHandler = [publicKey];
  }
  try {
    await client.connect(config);
  } catch (error: unknown) {
    await closeFailedConnection(client);
    const message = error instanceof Error ? error.message : String(error);
    const failure = HANDSHAKE_FAILURES.find(({ failure }) => message.includes(failure));
    if (!failure) {
      throw error;
    }
    const offered = await readServerOffer(options, failure.line);
    throw new Error(
      `No SSH ${failure.name} algorithm in common with the server: it offers ${offered.length ? offered.join(', ') : 'none OIBus could read'}, ` +
        `OIBus accepts ${SSH_ALGORITHMS[failure.category].join(', ')}. OIBus refuses the algorithms based on SHA-1: ` +
        `let the server offer one of those it accepts (${message})`,
      { cause: error }
    );
  }
};

/**
 * Closes the SSH connection of a client whose SFTP connection failed. A failure once the SSH session is open (the SFTP
 * subsystem refused by the server, for instance) leaves it open, and `end()` closes nothing without an SFTP connection.
 * `end()` comes first all the same: ssh2-sftp-client then takes the close of the connection for an expected one, and
 * calls no `close` callback (one which reconnects, for instance). Without a socket still open, ssh2 does nothing. A client
 * with an SFTP connection already (refused by `connect()`) keeps it.
 */
const closeFailedConnection = async (client: sftpClient): Promise<void> => {
  if (client.sftp) {
    return;
  }
  try {
    await client.end();
    client.client.end();
  } catch {
    // the connection already failed: its error is the one which matters
  }
};

/**
 * The algorithms the server offers on this line of the negotiation (see `HANDSHAKE_FAILURES`), read on a connection of its
 * own after a failed one: ssh2 only logs them in its `debug` callback, left off on the connections used since it logs every
 * packet. This connection fails at the same negotiation, and refuses any host key: it never authenticates.
 */
const readServerOffer = async (options: SftpConnectConfig, line: string): Promise<Array<string>> => {
  let offered: Array<string> = [];
  // Without callbacks, ssh2-sftp-client writes to the console the end and close of the connection failing as expected
  const probe = new sftpClient('sftp-offer', { error: () => undefined, end: () => undefined, close: () => undefined });
  try {
    await probe.connect({
      host: options.host,
      port: options.port,
      username: options.username,
      readyTimeout: options.readyTimeout,
      algorithms: SSH_ALGORITHMS,
      hostVerifier: () => false,
      debug: (message: string) => {
        const remote = REMOTE_OFFER_LINE.exec(message);
        if (remote?.[1] === line) {
          // the pseudo-algorithms of the extensions (ext-info-s, kex-strict-s-v00@openssh.com) are not offers
          offered = remote[2].split(',').filter(name => name && !/^(ext-info-|kex-strict-)/.test(name));
        }
      }
    });
  } catch {
    // the negotiation fails again: only the offer it logged matters
  } finally {
    await probe.end().catch(() => {
      /* the connection is already closed by the failed negotiation */
    });
  }
  return offered;
};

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
    await connectSftp(client, {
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
