import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type SftpClient from 'ssh2-sftp-client';
import type { ConnectOptions } from 'ssh2-sftp-client';

import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';

import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import testData from '../tests/utils/test-data';
import { createMock, type Mocked, mockModule, reloadModule } from '../tests/utils/test-utils';
import type CertificateService from './certificate.service';
import ServerIdentityVerifier from './server-identity-verifier';
import type * as UtilsSftp from './utils-sftp';

const nodeRequire = createRequire(import.meta.url);

/** A host key in the SSH wire format: the length of the key type, the key type, then the key */
const sshHostKey = (keyType: string): Buffer => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(keyType.length);
  return Buffer.concat([length, Buffer.from(keyType, 'ascii'), Buffer.from('key-data')]);
};

/** The fingerprint `ssh-keygen -l` shows for this host key */
const sshFingerprint = (hostKey: Buffer): string =>
  `SHA256:${crypto.createHash('sha256').update(hostKey).digest('base64').replace(/=+$/, '')}`;

describe('Service utils SFTP', () => {
  let utilsSftp: typeof UtilsSftp;
  let sftpClient: Mocked<SftpClient>;
  let sftpClientConstructor: Mock<() => SftpClient>;

  // `default` is declared up front so the interop wrapper of the SUT exposes it (its value is set per test)
  const sftpExports: Record<string, unknown> = { __esModule: true, default: undefined };

  before(() => {
    mockModule(nodeRequire, 'ssh2-sftp-client', sftpExports);
    utilsSftp = reloadModule<typeof UtilsSftp>(nodeRequire, './utils-sftp');
  });

  beforeEach(() => {
    sftpClient = createMock<SftpClient>({ end: async () => true });
    sftpClientConstructor = mock.fn(function () {
      return sftpClient;
    });
    sftpExports.default = sftpClientConstructor;
  });

  describe('createHostVerifier', () => {
    const NO_REVOCATION = { getRevocationList: () => ({ findRevoked: () => null }) };

    it('should go on with the host key trusted', () => {
      const hostKey = sshHostKey('ssh-ed25519');
      const verifier = new ServerIdentityVerifier(() => new PinoLogger());
      const trusted = { type: 'ssh-host-key' as const, fingerprint: sshFingerprint(hostKey), details: { keyType: 'ssh-ed25519' } };

      assert.strictEqual(utilsSftp.createHostVerifier(trusted, NO_REVOCATION, verifier)(hostKey), true);
      assert.strictEqual(verifier.pendingIdentity, null);
    });

    it('should refuse the host key of a server not trusted, kept as pending', () => {
      const hostKey = sshHostKey('ssh-rsa');
      const verifier = new ServerIdentityVerifier(() => new PinoLogger());

      assert.strictEqual(utilsSftp.createHostVerifier(null, NO_REVOCATION, verifier)(hostKey), false);
      assert.deepStrictEqual(verifier.pendingIdentity, {
        identity: {
          type: 'ssh-host-key',
          fingerprint: sshFingerprint(hostKey),
          details: { keyType: 'ssh-rsa', publicKey: `ssh-rsa ${hostKey.toString('base64')}` }
        },
        status: 'unknown'
      });
    });

    it('should refuse a host key revoked in the store, even when trusted', () => {
      const hostKey = sshHostKey('ssh-ed25519');
      const logger = new PinoLogger();
      const verifier = new ServerIdentityVerifier(() => logger);
      const trusted = { type: 'ssh-host-key' as const, fingerprint: sshFingerprint(hostKey), details: { keyType: 'ssh-ed25519' } };

      assert.strictEqual(
        utilsSftp.createHostVerifier(
          trusted,
          { getRevocationList: () => ({ findRevoked: () => ({ name: 'Old key' }) }) },
          verifier
        )(hostKey),
        false
      );
      assert.strictEqual(verifier.pendingIdentity, null);
      assert.deepStrictEqual(logger.error.mock.calls[0].arguments, [
        `The server presents the host key ${sshFingerprint(hostKey)}, revoked in the certificate store ("Old key"): connection refused`
      ]);
    });
  });

  describe('SshServerTrust', () => {
    const hostKey = sshHostKey('ssh-ed25519');
    const publicKey = `ssh-ed25519 ${hostKey.toString('base64')}`;
    let store: Mocked<CertificateService>;
    let verifier: ServerIdentityVerifier;
    let settings: { host: string; port: number; username: string; trustedHostKeyId?: string | null };
    let formIdentity: ServerIdentity | null;
    let trust: UtilsSftp.SshServerTrust;

    beforeEach(() => {
      store = createMock<CertificateService>({
        getTrustedCertificate: (id: string) => ({ ...testData.certificates.list[0], id, name: 'Key', format: 'ssh', publicKey }),
        getRevocationList: () => ({ findRevoked: () => null })
      });
      verifier = new ServerIdentityVerifier(() => new PinoLogger());
      settings = { host: 'localhost', port: 22, username: 'user', trustedHostKeyId: 'hostKeyId' };
      formIdentity = null;
      trust = new utilsSftp.SshServerTrust(
        () => settings,
        () => formIdentity,
        store,
        verifier
      );
      sftpClient.connect.mock.mockImplementation(async (options: ConnectOptions) => {
        (options.hostVerifier as (key: Buffer) => boolean)(hostKey);
        throw new Error('Host denied (verification failed)');
      });
    });

    it('should trust the host key of the store the settings select', async () => {
      const presented = await trust.retrieveServerIdentity();

      assert.strictEqual(presented.fingerprint, sshFingerprint(hostKey));
      assert.strictEqual(trust.status(presented), 'trusted');
      assert.strictEqual(trust.hostVerifier()(hostKey), true);
      assert.deepStrictEqual(store.getTrustedCertificate.mock.calls[0].arguments, ['hostKeyId']);
      assert.strictEqual(trust.status({ ...presented, fingerprint: 'SHA256:other' }), 'changed');
    });

    it('should trust no host key without entry selected', async () => {
      settings.trustedHostKeyId = null;

      assert.strictEqual(trust.status(await trust.retrieveServerIdentity()), 'unknown');
      assert.strictEqual(trust.hostVerifier()(hostKey), false);
      assert.strictEqual(store.getTrustedCertificate.mock.callCount(), 0);
    });

    it('should trust the host key trusted in the form, not saved yet', async () => {
      settings.trustedHostKeyId = null;
      formIdentity = await trust.retrieveServerIdentity();

      assert.strictEqual(trust.status(formIdentity), 'trusted');
      assert.strictEqual(trust.hostVerifier()(hostKey), true);
      // an identity of another kind is not trusted in the form
      formIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
      assert.strictEqual(trust.hostVerifier()(hostKey), false);
    });

    it('should refuse to read a host key revoked in the store, which cannot be trusted', async () => {
      store.getRevocationList.mock.mockImplementation(() => ({ findRevoked: () => ({ name: 'Old key' }) }));

      await assert.rejects(trust.retrieveServerIdentity(), {
        message: `The server presents the host key ${sshFingerprint(hostKey)}, revoked in the certificate store ("Old key")`
      });
    });

    it('should fail when the entry selected was revoked', () => {
      store.getTrustedCertificate.mock.mockImplementation(() => {
        throw new Error('Certificate "Key" was revoked');
      });

      assert.throws(() => trust.hostVerifier(), new Error('Certificate "Key" was revoked'));
    });
  });

  describe('retrieveSshServerIdentity', () => {
    /** Makes the connection present this host key: the host verifier refuses it, so ssh2 fails the connection */
    const presentHostKey = (hostKey: Buffer) =>
      sftpClient.connect.mock.mockImplementation(async (options: ConnectOptions) => {
        (options.hostVerifier as (key: Buffer) => boolean)(hostKey);
        throw new Error('Host denied (verification failed)');
      });

    it('should retrieve the host key presented, refusing it to send no credential', async () => {
      const hostKey = sshHostKey('ecdsa-sha2-nistp256');
      presentHostKey(hostKey);

      const identity = await utilsSftp.retrieveSshServerIdentity('localhost', 2222, 'user');

      assert.deepStrictEqual(identity, {
        type: 'ssh-host-key',
        fingerprint: sshFingerprint(hostKey),
        details: { keyType: 'ecdsa-sha2-nistp256', publicKey: `ecdsa-sha2-nistp256 ${hostKey.toString('base64')}` }
      });
      assert.strictEqual(sftpClientConstructor.mock.calls.length, 1);
      const options = sftpClient.connect.mock.calls[0].arguments[0];
      // Only what the key exchange needs: neither password nor private key
      assert.deepStrictEqual(Object.keys(options).sort(), ['host', 'hostVerifier', 'port', 'username']);
      assert.strictEqual(options.host, 'localhost');
      assert.strictEqual(options.port, 2222);
      assert.strictEqual(options.username, 'user');
      assert.strictEqual((options.hostVerifier as (key: Buffer) => boolean)(hostKey), false);
      assert.strictEqual(sftpClient.end.mock.calls.length, 1);
    });

    it('should ignore the error of closing the connection already closed', async () => {
      presentHostKey(sshHostKey('ssh-ed25519'));
      sftpClient.end.mock.mockImplementation(async () => {
        throw new Error('No SFTP connection');
      });

      const identity = await utilsSftp.retrieveSshServerIdentity('localhost', 22, 'user');

      assert.strictEqual(identity.type, 'ssh-host-key');
      assert.strictEqual(sftpClient.end.mock.calls.length, 1);
    });

    it('should throw the connection error when the server presented no host key', async () => {
      const error = new Error('connect ECONNREFUSED');
      sftpClient.connect.mock.mockImplementation(async () => {
        throw error;
      });

      await assert.rejects(utilsSftp.retrieveSshServerIdentity('localhost', 22, 'user'), (thrown: unknown) => {
        assert.strictEqual(thrown, error);
        return true;
      });
      assert.strictEqual(sftpClient.end.mock.calls.length, 1);
    });

    it('should throw when the connection succeeds without any host key', async () => {
      await assert.rejects(
        utilsSftp.retrieveSshServerIdentity('localhost', 22, 'user'),
        new Error('The SSH server localhost:22 presented no host key')
      );
      assert.strictEqual(sftpClient.end.mock.calls.length, 1);
    });
  });
});
