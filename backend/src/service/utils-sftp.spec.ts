import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { Client, ParsedKey, PublicKeyAuthMethod, SFTPWrapper } from 'ssh2';
import { utils as ssh2Utils } from 'ssh2';
import type SftpClient from 'ssh2-sftp-client';
import type { SftpConnectConfig } from 'ssh2-sftp-client';

import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';

import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import testData from '../tests/utils/test-data';
import { createMock, type Mocked, mockModule, reloadModule } from '../tests/utils/test-utils';
import type CertificateService from './certificate.service';
import ServerIdentityVerifier from './server-identity-verifier';
import type * as UtilsSftp from './utils-sftp';

const nodeRequire = require;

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
  let sftpClientConstructor: Mock<(clientName?: string, callbacks?: Record<string, () => void>) => SftpClient>;

  // `default` is declared up front so the interop wrapper of the SUT exposes it (its value is set per test)
  const sftpExports: Record<string, unknown> = { __esModule: true, default: undefined };

  before(() => {
    mockModule(nodeRequire, 'ssh2-sftp-client', sftpExports);
    utilsSftp = reloadModule<typeof UtilsSftp>(nodeRequire, './utils-sftp');
  });

  beforeEach(() => {
    // no SFTP connection yet, and the ssh2 client under it
    sftpClient = createMock<SftpClient>({ end: async () => true, sftp: undefined, client: createMock<Client>() });
    sftpClientConstructor = mock.fn(function () {
      return sftpClient;
    });
    sftpExports.default = sftpClientConstructor;
  });

  afterEach(() => {
    mock.restoreAll();
  });

  describe('SSH_ALGORITHMS', () => {
    // ssh2 refuses an algorithm it does not support: the connection would fail before anything is sent. Its lists are only
    // exported by this internal module, to move with it on an upgrade of ssh2
    const ssh2Constants = nodeRequire('ssh2/lib/protocol/constants.js');

    it('should only offer algorithms ssh2 supports', () => {
      for (const [category, supported] of [
        ['kex', ssh2Constants.SUPPORTED_KEX],
        ['serverHostKey', ssh2Constants.SUPPORTED_SERVER_HOST_KEY],
        ['cipher', ssh2Constants.SUPPORTED_CIPHER],
        ['hmac', ssh2Constants.SUPPORTED_MAC]
      ] as const) {
        for (const algorithm of utilsSftp.SSH_ALGORITHMS[category]) {
          assert.ok((supported as Array<string>).includes(algorithm), `${category} ${algorithm}`);
        }
      }
    });

    it('should offer no algorithm based on SHA-1, DSA or CBC', () => {
      const offered: Array<string> = Object.values(utilsSftp.SSH_ALGORITHMS).flat();
      assert.deepStrictEqual(
        offered.filter(algorithm => /sha1|ssh-rsa|ssh-dss|cbc|md5|arcfour/.test(algorithm)),
        []
      );
      // An RSA host key is still accepted, signed with SHA-2
      assert.ok(offered.includes('rsa-sha2-512'));
      assert.ok(offered.includes('rsa-sha2-256'));
    });
  });

  describe('toSha2OnlyKey', () => {
    it('should sign with SHA-2 and refuse to sign with SHA-1', () => {
      const key = utilsSftp.toSha2OnlyKey(ssh2Utils.generateKeyPairSync('rsa', { bits: 2048 }).private);

      assert.strictEqual(key.type, 'ssh-rsa');
      const data = Buffer.from('session');
      const signature = key.sign(data, 'sha256');
      assert.ok(Buffer.isBuffer(signature));
      assert.strictEqual(key.verify(data, signature, 'sha256'), true);
      const refused = key.sign(data, 'sha1') as unknown;
      assert.ok(refused instanceof Error);
      assert.match(refused.message, /refuses to sign with SHA-1 \(ssh-rsa\)/);
    });

    it('should keep the signature of an ECDSA key', () => {
      const key = utilsSftp.toSha2OnlyKey(ssh2Utils.generateKeyPairSync('ecdsa', { bits: 256 }).private, '');

      const data = Buffer.from('session');
      assert.strictEqual(key.verify(data, key.sign(data), undefined), true);
    });

    it('should use the first key of a file holding several', () => {
      const first = ssh2Utils.parseKey(ssh2Utils.generateKeyPairSync('ecdsa', { bits: 256 }).private) as ParsedKey;
      mock.method(ssh2Utils, 'parseKey', () => [first, createMock<ParsedKey>({ type: 'ssh-rsa' })]);

      assert.strictEqual(utilsSftp.toSha2OnlyKey('keys', 'passphrase'), first);
    });

    it('should refuse a DSA key, which only signs with SHA-1', () => {
      mock.method(ssh2Utils, 'parseKey', () => createMock<ParsedKey>({ type: 'ssh-dss' }));

      assert.throws(
        () => utilsSftp.toSha2OnlyKey('dsa key'),
        new Error('DSA private keys (ssh-dss) sign with SHA-1, which OIBus refuses: use an Ed25519, ECDSA or RSA key')
      );
    });

    it('should fail on a key it cannot parse', () => {
      assert.throws(() => utilsSftp.toSha2OnlyKey('not a key'), /^Error: Cannot parse the private key: /);
    });
  });

  describe('connectSftp', () => {
    const options = { host: 'localhost', port: 22, username: 'user', password: 'pass', hostVerifier: () => true, readyTimeout: 5000 };

    /**
     * Makes every connection fail with this error, after ssh2 logged these lines in the debug callback of the connection which
     * has one (the one reading the offer of the server)
     */
    const failHandshake = (lines: Array<string>, error: unknown) =>
      sftpClient.connect.mock.mockImplementation(async (config: SftpConnectConfig) => {
        for (const line of lines) {
          config.debug?.(line);
        }
        throw error;
      });

    it('should connect with the algorithms of OIBus, without the debug logs of ssh2', async () => {
      await utilsSftp.connectSftp(sftpClient, options);

      assert.strictEqual(sftpClient.connect.mock.calls.length, 1);
      const config = sftpClient.connect.mock.calls[0].arguments[0];
      assert.strictEqual(config.algorithms, utilsSftp.SSH_ALGORITHMS);
      assert.deepStrictEqual([config.host, config.port, config.username, config.password], ['localhost', 22, 'user', 'pass']);
      assert.strictEqual(config.hostVerifier, options.hostVerifier);
      assert.strictEqual(config.debug, undefined);
      // a password authentication keeps the default authentication of ssh2
      assert.strictEqual(config.authHandler, undefined);
      assert.strictEqual(sftpClientConstructor.mock.calls.length, 0);
    });

    it('should authenticate with a private key which never signs with SHA-1', async () => {
      const privateKey = ssh2Utils.generateKeyPairSync('ecdsa', { bits: 256 }).private;

      await utilsSftp.connectSftp(sftpClient, { host: 'localhost', port: 22, username: 'user', privateKey, passphrase: 'secret' });

      const config = sftpClient.connect.mock.calls[0].arguments[0];
      assert.strictEqual(config.privateKey, undefined);
      assert.strictEqual(config.passphrase, undefined);
      const [publicKey] = config.authHandler as Array<PublicKeyAuthMethod>;
      assert.deepStrictEqual(
        [publicKey.type, publicKey.username, (publicKey.key as ParsedKey).type],
        ['publickey', 'user', 'ecdsa-sha2-nistp256']
      );
    });

    it('should name the host key algorithms the server offers, read without credentials, when none is accepted', async () => {
      const error = new Error('getConnection: Handshake failed: no matching host key format');
      failHandshake(
        [
          'CLIENT[sftp]: connect: Debugging turned on',
          'Handshake: (local) Host key format: ssh-ed25519,rsa-sha2-512',
          'Handshake: (remote) KEX method: curve25519-sha256,ext-info-s,kex-strict-s-v00@openssh.com',
          'Handshake: (remote) Host key format: ssh-rsa,ssh-dss'
        ],
        error
      );

      await assert.rejects(utilsSftp.connectSftp(sftpClient, options), (thrown: unknown) => {
        assert.strictEqual(
          (thrown as Error).message,
          'No SSH host key algorithm in common with the server: it offers ssh-rsa, ssh-dss, OIBus accepts ' +
            `${utilsSftp.SSH_ALGORITHMS.serverHostKey.join(', ')}. OIBus refuses the algorithms based on SHA-1: ` +
            'let the server offer one of those it accepts (getConnection: Handshake failed: no matching host key format)'
        );
        assert.strictEqual((thrown as Error).cause, error);
        return true;
      });
      // The offer is read on a connection of its own, which never authenticates
      assert.strictEqual(sftpClientConstructor.mock.calls.length, 1);
      // silent: the end and close of this connection are expected
      const [, callbacks = {}] = sftpClientConstructor.mock.calls[0].arguments;
      assert.deepStrictEqual(Object.keys(callbacks).sort(), ['close', 'end', 'error']);
      Object.values(callbacks).forEach(callback => assert.strictEqual(callback(), undefined));
      assert.strictEqual(sftpClient.connect.mock.calls.length, 2);
      const probe = sftpClient.connect.mock.calls[1].arguments[0];
      assert.deepStrictEqual(Object.keys(probe).sort(), [
        'algorithms',
        'debug',
        'host',
        'hostVerifier',
        'port',
        'readyTimeout',
        'username'
      ]);
      assert.deepStrictEqual([probe.host, probe.port, probe.username, probe.readyTimeout], ['localhost', 22, 'user', 5000]);
      assert.strictEqual(probe.algorithms, utilsSftp.SSH_ALGORITHMS);
      assert.strictEqual((probe.hostVerifier as (key: Buffer) => boolean)(Buffer.from('key')), false);
      // the failed connection is closed, then the probe (the same mock here)
      assert.strictEqual(sftpClient.end.mock.calls.length, 2);
    });

    it('should name the key exchanges the server offers, without the pseudo-algorithms of the extensions', async () => {
      failHandshake(
        ['Handshake: (remote) KEX method: diffie-hellman-group14-sha1,ext-info-s,kex-strict-s-v00@openssh.com'],
        new Error('getConnection: Handshake failed: no matching key exchange algorithm')
      );

      await assert.rejects(
        utilsSftp.connectSftp(sftpClient, options),
        /^Error: No SSH key exchange algorithm in common with the server: it offers diffie-hellman-group14-sha1, OIBus accepts curve25519-sha256,/
      );
    });

    it('should name the ciphers and MACs the server offers in the direction which failed', async () => {
      const directions = ['Handshake: (remote) C->S cipher: aes128-ctr', 'Handshake: (remote) S->C cipher: aes128-cbc'];
      failHandshake(directions, new Error('Handshake failed: no matching S->C cipher'));
      await assert.rejects(
        utilsSftp.connectSftp(sftpClient, options),
        /^Error: No SSH cipher algorithm in common with the server: it offers aes128-cbc, OIBus accepts aes128-gcm@openssh.com,/
      );
      failHandshake(directions, new Error('Handshake failed: no matching C->S cipher'));
      await assert.rejects(
        utilsSftp.connectSftp(sftpClient, options),
        /^Error: No SSH cipher algorithm in common with the server: it offers aes128-ctr,/
      );

      failHandshake(
        ['Handshake: (remote) C->S MAC: hmac-sha1,hmac-sha1-etm@openssh.com', 'Handshake: (remote) S->C MAC: hmac-md5'],
        new Error('Handshake failed: no matching C->S MAC')
      );
      await assert.rejects(
        utilsSftp.connectSftp(sftpClient, options),
        /^Error: No SSH MAC algorithm in common with the server: it offers hmac-sha1, hmac-sha1-etm@openssh.com, OIBus accepts hmac-sha2-256-etm@openssh.com,/
      );
      failHandshake(['Handshake: (remote) S->C MAC: hmac-md5'], new Error('Handshake failed: no matching S->C MAC'));
      await assert.rejects(
        utilsSftp.connectSftp(sftpClient, options),
        /^Error: No SSH MAC algorithm in common with the server: it offers hmac-md5,/
      );
    });

    it('should say when the offer of the server could not be read', async () => {
      failHandshake([], new Error('Handshake failed: no matching C->S MAC'));
      sftpClient.end.mock.mockImplementation(async () => {
        throw new Error('No SFTP connection');
      });

      await assert.rejects(
        utilsSftp.connectSftp(sftpClient, options),
        /^Error: No SSH MAC algorithm in common with the server: it offers none OIBus could read,/
      );
    });

    it('should close the SSH connection a failed SFTP connection leaves open, as an expected close', async () => {
      const calls: Array<string> = [];
      sftpClient.end.mock.mockImplementation(async () => {
        calls.push('end');
        return true;
      });
      (sftpClient.client as Mocked<Client>).end.mock.mockImplementation(() => {
        calls.push('ssh end');
        return sftpClient.client;
      });
      const error = new Error('connect: Failed to open SFTP subsystem');
      sftpClient.connect.mock.mockImplementation(async () => {
        throw error;
      });

      await assert.rejects(utilsSftp.connectSftp(sftpClient, options), (thrown: unknown) => {
        assert.strictEqual(thrown, error);
        return true;
      });
      // end() first: ssh2-sftp-client then calls no close callback of the client for the close of the connection
      assert.deepStrictEqual(calls, ['end', 'ssh end']);
    });

    it('should keep the SFTP connection the client already has', async () => {
      sftpClient.sftp = {} as SFTPWrapper;
      const error = new Error('connect: An existing SFTP connection is already defined');
      sftpClient.connect.mock.mockImplementation(async () => {
        throw error;
      });

      await assert.rejects(utilsSftp.connectSftp(sftpClient, options), (thrown: unknown) => {
        assert.strictEqual(thrown, error);
        return true;
      });
      assert.strictEqual(sftpClient.end.mock.calls.length, 0);
      assert.strictEqual((sftpClient.client as Mocked<Client>).end.mock.calls.length, 0);
    });

    it('should not hide the connection error behind an error while closing the connection', async () => {
      const error = new Error('connect: Failed to open SFTP subsystem');
      sftpClient.connect.mock.mockImplementation(async () => {
        throw error;
      });
      sftpClient.end.mock.mockImplementation(async () => {
        throw new Error('end: unexpected');
      });

      await assert.rejects(utilsSftp.connectSftp(sftpClient, options), (thrown: unknown) => {
        assert.strictEqual(thrown, error);
        return true;
      });
    });

    it('should rethrow any other error as it is, and read a failure which is not an error', async () => {
      const error = new Error('connect ECONNREFUSED');
      failHandshake(['Handshake: (remote) Host key format: ssh-rsa'], error);

      await assert.rejects(utilsSftp.connectSftp(sftpClient, options), (thrown: unknown) => {
        assert.strictEqual(thrown, error);
        return true;
      });
      assert.strictEqual(sftpClientConstructor.mock.calls.length, 0);

      failHandshake(['Handshake: (remote) Host key format: ssh-rsa'], 'no matching host key format, not an error');
      await assert.rejects(
        utilsSftp.connectSftp(sftpClient, options),
        /^Error: No SSH host key algorithm in common with the server: it offers ssh-rsa,/
      );
    });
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
      sftpClient.connect.mock.mockImplementation(async (options: SftpConnectConfig) => {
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
      sftpClient.connect.mock.mockImplementation(async (options: SftpConnectConfig) => {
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
      assert.deepStrictEqual(Object.keys(options).sort(), ['algorithms', 'host', 'hostVerifier', 'port', 'username']);
      assert.strictEqual(options.algorithms, utilsSftp.SSH_ALGORITHMS);
      assert.strictEqual(options.host, 'localhost');
      assert.strictEqual(options.port, 2222);
      assert.strictEqual(options.username, 'user');
      assert.strictEqual((options.hostVerifier as (key: Buffer) => boolean)(hostKey), false);
      // closed by connectSftp after the failed connection, then by retrieveSshServerIdentity
      assert.strictEqual(sftpClient.end.mock.calls.length, 2);
    });

    it('should ignore the error of closing the connection already closed', async () => {
      presentHostKey(sshHostKey('ssh-ed25519'));
      sftpClient.end.mock.mockImplementation(async () => {
        throw new Error('No SFTP connection');
      });

      const identity = await utilsSftp.retrieveSshServerIdentity('localhost', 22, 'user');

      assert.strictEqual(identity.type, 'ssh-host-key');
      // closed by connectSftp after the failed connection, then by retrieveSshServerIdentity
      assert.strictEqual(sftpClient.end.mock.calls.length, 2);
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
      // closed by connectSftp after the failed connection, then by retrieveSshServerIdentity
      assert.strictEqual(sftpClient.end.mock.calls.length, 2);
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
