import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type { ParsedKey, PublicKeyAuthMethod } from 'ssh2';
import { utils as ssh2Utils } from 'ssh2';
import type SftpClient from 'ssh2-sftp-client';

import type { NorthSFTPSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type { Certificate } from '../../model/certificate.model';
import { OIBusError } from '../../model/engine.model';
import type CertificateService from '../../service/certificate.service';
import type EncryptionService from '../../service/encryption.service';
import { createCacheServiceMock } from '../../tests/__mocks__/service/cache/cache-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { buildNorthEntity, createMock, flushPromises, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type NorthSftpClass from './north-sftp';

const nodeRequire = require;

// The stream is only handed to the (mocked) SFTP client
const mockStream = new Readable({ read: () => undefined });
const PRIVATE_KEY = ssh2Utils.generateKeyPairSync('ecdsa', { bits: 256 }).private;
const mockReadFile = () => mock.method(fs, 'readFile', async () => PRIVATE_KEY);
const metadata: CacheMetadata = {
  contentFile: 'path/to/file/example-123.file',
  contentSize: 1234,
  numberOfElement: 1,
  createdAt: '2020-02-02T02:02:02.222Z',
  contentType: 'file'
};

/** A host key in the SSH wire format: the length of the key type, the key type, then the key */
const sshHostKey = (keyType: string): Buffer => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(keyType.length);
  return Buffer.concat([length, Buffer.from(keyType, 'ascii'), Buffer.from('key-data')]);
};

const sshFingerprint = (hostKey: Buffer): string =>
  `SHA256:${crypto.createHash('sha256').update(hostKey).digest('base64').replace(/=+$/, '')}`;

type HostVerifier = (hostKey: Buffer) => boolean;

describe('NorthSFTP', () => {
  let NorthSftp: typeof NorthSftpClass;
  let north: NorthSftpClass;
  let logger: PinoLogger;
  let sftpClient: Mocked<SftpClient>;
  let encryptionService: Mocked<EncryptionService>;
  let readFileMock: ReturnType<typeof mockReadFile>;

  const sftpExports = {
    __esModule: true,
    default: function () {
      return sftpClient;
    }
  };
  const encryptionExports: Record<string, unknown> = { __esModule: true };
  // The certificate store: the host key selected, and the ones revoked
  let certificateService: Mocked<CertificateService>;

  const createNorth = (settings: Omit<NorthSFTPSettings, 'trustedHostKeyId'> & { trustedHostKeyId?: string | null }) => {
    north = new NorthSftp(
      buildNorthEntity<NorthSFTPSettings>('sftp', { trustedHostKeyId: null, ...settings }),
      createCacheServiceMock(),
      certificateService
    );
  };

  before(() => {
    mockModule(nodeRequire, 'ssh2-sftp-client', sftpExports);
    // the real utils-sftp (the host verifier and the retrieval of the host key), with the mocked SFTP client
    reloadModule(nodeRequire, '../../service/utils-sftp');
    mockModule(nodeRequire, '../../service/encryption.service', encryptionExports);
    // No transformation here: don't pay for loading every transformer
    mockModule(nodeRequire, '../../service/transformer.service', {});
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    NorthSftp = reloadModule<{ default: typeof NorthSftpClass }>(nodeRequire, './north-sftp').default;
  });

  beforeEach(() => {
    logger = new PinoLogger();
    sftpClient = createMock<SftpClient>({ exists: async () => 'd' });
    encryptionService = createMock<EncryptionService>({ decryptText: text => text });
    encryptionExports.encryptionService = encryptionService;
    readFileMock = mockReadFile();
    certificateService = createMock<CertificateService>({ getRevocationList: () => ({ findRevoked: () => null }) });
    mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  describe('with Password Auth', () => {
    beforeEach(() => {
      createNorth({
        host: '127.0.0.1',
        port: 2222,
        remoteFolder: 'remoteFolder',
        authentication: 'password',
        username: 'user',
        password: 'pass'
      });
    });

    it('should retrieve supported types', () => {
      assert.deepStrictEqual(north.supportedTypes(), ['file']);
    });

    it('should send the files under the name given by their transformer, without their sub-folder', async () => {
      const sendSpy = mock.method(north, 'sendToSftpServer', async () => undefined);

      await north.handleContent(mockStream, { ...metadata, contentFile: path.join('sub', metadata.contentFile) });

      assert.strictEqual(sendSpy.mock.calls.length, 1);
      assert.deepStrictEqual(sendSpy.mock.calls[0].arguments, [mockStream, 'remoteFolder/example-123.file']);
    });

    it('should properly catch handle file error', async () => {
      mock.method(north, 'sendToSftpServer', async () => {
        throw new Error('Error handling files');
      });

      await assert.rejects(north.handleContent(mockStream, metadata), /Error handling files/);
    });

    it('should send content into SFTP server (Password Auth)', async () => {
      await north.sendToSftpServer(mockStream, 'remoteFolder/target');

      assert.strictEqual(sftpClient.connect.mock.calls.length, 1);
      assert.deepStrictEqual(sftpClient.put.mock.calls[0].arguments, [mockStream, 'remoteFolder/target']);
      assert.strictEqual(sftpClient.end.mock.calls.length, 1);
      assert.strictEqual(encryptionService.decryptText.mock.calls.length, 1);
      assert.deepStrictEqual(encryptionService.decryptText.mock.calls[0].arguments, ['pass']);
    });

    it('should send content into SFTP server without user and password', async () => {
      north.connectorConfiguration.settings.username = '';
      north.connectorConfiguration.settings.password = null;

      await north.sendToSftpServer(mockStream, 'remoteFolder/target');

      assert.strictEqual(sftpClient.connect.mock.calls.length, 1);
      assert.deepStrictEqual(sftpClient.put.mock.calls[0].arguments, [mockStream, 'remoteFolder/target']);
      assert.strictEqual(sftpClient.end.mock.calls.length, 1);
      assert.strictEqual(encryptionService.decryptText.mock.calls.length, 0);
    });

    it('should close the connection when the upload fails', async () => {
      const error = new Error('Permission denied');
      sftpClient.put.mock.mockImplementation(async () => {
        throw error;
      });

      await assert.rejects(north.sendToSftpServer(mockStream, 'remoteFolder/target'), (thrown: unknown) => {
        assert.strictEqual(thrown, error);
        return true;
      });
      assert.strictEqual(sftpClient.end.mock.calls.length, 1);
    });

    it('should not hide the error of the upload behind an error while closing the connection', async () => {
      const error = new Error('Permission denied');
      sftpClient.put.mock.mockImplementation(async () => {
        throw error;
      });
      sftpClient.end.mock.mockImplementation(async () => {
        throw new Error('No response from server');
      });

      await assert.rejects(north.sendToSftpServer(mockStream, 'remoteFolder/target'), (thrown: unknown) => {
        assert.strictEqual(thrown, error);
        return true;
      });
      assert.strictEqual(sftpClient.end.mock.calls.length, 1);
      assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['Error while closing SFTP connection: No response from server']);
    });

    it('should log an error while closing the connection after a successful upload', async () => {
      sftpClient.end.mock.mockImplementation(async () => {
        throw new Error('No response from server');
      });

      await north.sendToSftpServer(mockStream, 'remoteFolder/target');

      assert.strictEqual(sftpClient.put.mock.calls.length, 1);
      assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['Error while closing SFTP connection: No response from server']);
    });

    describe('when the server stops answering', () => {
      const never = () => new Promise<never>(() => undefined);

      beforeEach(() => {
        mock.timers.reset();
        mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: new Date(testData.constants.dates.FAKE_NOW) });
      });

      it('should fail an upload that does not progress anymore', async () => {
        const stream = new Readable({ read: () => undefined });
        sftpClient.put.mock.mockImplementation(never);
        let failed = false;
        const sending = assert
          .rejects(
            north.sendToSftpServer(stream, 'remoteFolder/target'),
            new Error('No response from the SFTP server for 300 s (upload of "remoteFolder/target")')
          )
          .then(() => (failed = true));
        await flushPromises();

        for (let i = 0; i < 5; i++) {
          mock.timers.tick(290_000);
          stream.push('chunk');
          await flushPromises();
        }
        assert.strictEqual(failed, false);

        mock.timers.tick(310_000);
        await sending;
        assert.strictEqual(sftpClient.end.mock.calls.length, 1);
      });

      it('should send the whole content while following its progress', async () => {
        const chunks: Array<Buffer> = [];
        // Slower than the stream, as a server can be
        const target = new Writable({
          highWaterMark: 1,
          write: (chunk, _encoding, callback) => {
            chunks.push(chunk);
            setImmediate(callback);
          }
        });
        sftpClient.put.mock.mockImplementation(async stream => {
          (stream as Readable).pipe(target);
          await once(target, 'finish');
          return '';
        });
        const content = crypto.randomBytes(300_000);

        await north.sendToSftpServer(Readable.from([content.subarray(0, 100_000), content.subarray(100_000)]), 'remoteFolder/target');

        assert.ok(Buffer.concat(chunks).equals(content));
      });

      it('should not fail when only the end of the connection gets no answer, since the file is sent', async () => {
        sftpClient.end.mock.mockImplementation(never);
        const sending = north.sendToSftpServer(mockStream, 'remoteFolder/target');
        await flushPromises();

        mock.timers.tick(10_000);
        await sending;

        assert.deepStrictEqual(logger.error.mock.calls[0].arguments, [
          'Error while closing SFTP connection: No response from the SFTP server for 10 s (end of the connection)'
        ]);
      });

      it('should fail the connection test', async () => {
        sftpClient.exists.mock.mockImplementation(never);
        const testing = assert.rejects(north.testConnection(), /No response from the SFTP server for 300 s \(check of the remote folder\)/);
        await flushPromises();

        mock.timers.tick(300_000);
        await testing;
      });
    });

    describe('server identity trust', () => {
      const getHostVerifier = (): HostVerifier =>
        (sftpClient.connect.mock.calls[0].arguments[0] as { hostVerifier: HostVerifier }).hostVerifier;
      const identityOf = (hostKey: Buffer, keyType: string): ServerIdentity => ({
        type: 'ssh-host-key',
        fingerprint: sshFingerprint(hostKey),
        details: { keyType, publicKey: `${keyType} ${hostKey.toString('base64')}` }
      });

      it('should verify the host key of the server against the entry of the store selected', async () => {
        const hostKey = sshHostKey('ecdsa-sha2-nistp256');
        certificateService.getTrustedCertificate.mock.mockImplementation(
          () =>
            ({
              ...testData.certificates.list[0],
              id: 'hostKeyId',
              kind: 'trusted',
              format: 'ssh',
              purposes: ['trust'],
              publicKey: `ecdsa-sha2-nistp256 ${hostKey.toString('base64')}`,
              certificate: ''
            }) as Certificate
        );
        createNorth({
          host: '127.0.0.1',
          port: 2222,
          trustedHostKeyId: 'hostKeyId',
          remoteFolder: 'remoteFolder',
          authentication: 'password',
          username: 'user',
          password: 'pass'
        });
        await north.sendToSftpServer(mockStream, 'remoteFolder/target');

        assert.deepStrictEqual(certificateService.getTrustedCertificate.mock.calls[0].arguments, ['hostKeyId']);
        assert.strictEqual(getHostVerifier()(hostKey), true);
        const otherKey = sshHostKey('ssh-ed25519');
        assert.strictEqual(getHostVerifier()(otherKey), false);
        assert.deepStrictEqual(north.getPendingServerIdentity(), { identity: identityOf(otherKey, 'ssh-ed25519'), status: 'changed' });
        assert.strictEqual(north.getServerIdentityTrustStatus(identityOf(hostKey, 'ecdsa-sha2-nistp256')), 'trusted');
      });

      it('should trust the host key trusted in its form, not saved yet', async () => {
        const hostKey = sshHostKey('ssh-ed25519');
        north.trustFormServerIdentity(identityOf(hostKey, 'ssh-ed25519'));
        await north.sendToSftpServer(mockStream, 'remoteFolder/target');

        assert.strictEqual(getHostVerifier()(hostKey), true);
        assert.strictEqual(north.isServerNotTrusted(), false);
      });

      it('should refuse a server presenting a host key revoked in the store, without keeping it pending', async () => {
        const findRevoked = mock.fn((_fingerprint: string) => ({ name: 'revoked key' }));
        certificateService.getRevocationList.mock.mockImplementation(() => ({ findRevoked }));
        await north.sendToSftpServer(mockStream, 'remoteFolder/target');

        const hostKey = sshHostKey('ssh-ed25519');
        assert.strictEqual(getHostVerifier()(hostKey), false);
        assert.strictEqual(north.isServerNotTrusted(), false);
        assert.ok(
          logger.error.mock.calls.some(
            call =>
              call.arguments[0] ===
              `The server presents the host key ${sshFingerprint(hostKey)}, revoked in the certificate store ("revoked key"): connection refused`
          )
        );
      });

      it('should retrieve the host key of the server without its credentials', async () => {
        const hostKey = sshHostKey('ssh-ed25519');
        sftpClient.end.mock.mockImplementation(async () => true);
        sftpClient.connect.mock.mockImplementationOnce(async options => {
          (options as { hostVerifier: HostVerifier }).hostVerifier(hostKey);
          throw new Error('Host denied (verification failed)');
        });

        assert.deepStrictEqual(await north.retrieveServerIdentity(), identityOf(hostKey, 'ssh-ed25519'));
        const options = sftpClient.connect.mock.calls[0].arguments[0] as Record<string, unknown>;
        assert.deepStrictEqual([options.host, options.port, options.username, options.password], ['127.0.0.1', 2222, 'user', undefined]);
      });

      it('should keep the content to send again when the server is not trusted', async () => {
        const hostKey = sshHostKey('ssh-ed25519');
        sftpClient.connect.mock.mockImplementationOnce(async options => {
          // ssh2 refuses the connection, before the authentication, when the host verifier returns false (not trusted here)
          (options as { hostVerifier: HostVerifier }).hostVerifier(hostKey);
          throw new Error('Host denied (verification failed)');
        });

        await assert.rejects(
          north.sendToSftpServer(mockStream, 'remoteFolder/target'),
          new OIBusError('The server is not trusted: Host denied (verification failed)', true)
        );
        assert.strictEqual(north.isServerNotTrusted(), true);
        assert.deepStrictEqual(north.getPendingServerIdentity(), { identity: identityOf(hostKey, 'ssh-ed25519'), status: 'unknown' });
        assert.strictEqual(sftpClient.put.mock.calls.length, 0);
        assert.strictEqual(sftpClient.end.mock.calls.length, 1);
      });

      it('should rethrow a connection error when the server is trusted', async () => {
        const error = new Error('connection refused');
        sftpClient.connect.mock.mockImplementationOnce(async () => {
          throw error;
        });

        await assert.rejects(north.sendToSftpServer(mockStream, 'remoteFolder/target'), (thrown: unknown) => {
          assert.strictEqual(thrown, error);
          return true;
        });
        assert.strictEqual(sftpClient.put.mock.calls.length, 0);
        assert.strictEqual(sftpClient.end.mock.calls.length, 1);
      });
    });
  });

  describe('with Private Key Auth', () => {
    beforeEach(() => {
      createNorth({
        host: '127.0.0.1',
        port: 2222,
        remoteFolder: 'remoteFolder',
        authentication: 'private-key',
        username: 'user',
        privateKey: 'path/to/private.key',
        passphrase: 'myPassphrase'
      });
    });

    it('should use private key for connection', async () => {
      await north.sendToSftpServer(mockStream, 'target');

      assert.deepStrictEqual(readFileMock.mock.calls[0].arguments, ['path/to/private.key', 'utf8']);
      assert.strictEqual(encryptionService.decryptText.mock.calls.length, 1);
      assert.deepStrictEqual(encryptionService.decryptText.mock.calls[0].arguments, ['myPassphrase']);

      assert.strictEqual(sftpClient.connect.mock.calls.length, 1);
      const connectConfig = sftpClient.connect.mock.calls[0].arguments[0];
      assert.strictEqual(connectConfig.username, 'user');
      // The key is given parsed, to never sign with SHA-1 (see toSha2OnlyKey)
      assert.strictEqual(connectConfig.privateKey, undefined);
      const [publicKey] = connectConfig.authHandler as Array<PublicKeyAuthMethod>;
      assert.deepStrictEqual(
        [publicKey.type, publicKey.username, (publicKey.key as ParsedKey).type],
        ['publickey', 'user', 'ecdsa-sha2-nistp256']
      );
      // The host key is verified with a private key authentication too
      assert.strictEqual((connectConfig.hostVerifier as HostVerifier)(sshHostKey('ssh-ed25519')), false);
      assert.strictEqual(north.isServerNotTrusted(), true);
    });

    it('should have access to output folder', async () => {
      const testResult = await north.testConnection();

      assert.strictEqual(sftpClient.connect.mock.calls.length, 1);
      assert.deepStrictEqual(sftpClient.exists.mock.calls[0].arguments, ['remoteFolder']);
      assert.strictEqual(sftpClient.end.mock.calls.length, 1);
      assert.deepStrictEqual(testResult, {
        items: [
          { key: 'Host', value: '127.0.0.1:2222' },
          { key: 'Remote Folder', value: 'remoteFolder' }
        ]
      });
    });

    it('should throw an error if no access', async () => {
      sftpClient.exists.mock.mockImplementation(async () => false);

      await assert.rejects(north.testConnection(), /Remote target .* does not exist/);
      assert.strictEqual(sftpClient.end.mock.calls.length, 1);
    });

    it('should throw an error if it is a file', async () => {
      sftpClient.exists.mock.mockImplementation(async () => '-');

      await assert.rejects(north.testConnection(), /is not a folder/);
      assert.strictEqual(sftpClient.end.mock.calls.length, 1);
    });

    it('should handle SFTP error', async () => {
      sftpClient.exists.mock.mockImplementation(async () => {
        throw new Error('sftp error');
      });

      await assert.rejects(north.testConnection(), /Access error on .* sftp error/);
      assert.strictEqual(sftpClient.end.mock.calls.length, 1);
    });

    it('should close the test connection when the connection fails', async () => {
      sftpClient.connect.mock.mockImplementation(async () => {
        throw new Error('connection refused');
      });

      await assert.rejects(north.testConnection(), new Error('Access error on "remoteFolder" on "127.0.0.1:2222": connection refused'));
      assert.strictEqual(sftpClient.exists.mock.calls.length, 0);
      assert.strictEqual(sftpClient.end.mock.calls.length, 1);
    });

    it('should not hide the SFTP error behind an error while closing the test connection', async () => {
      sftpClient.exists.mock.mockImplementation(async () => {
        throw new Error('sftp error');
      });
      sftpClient.end.mock.mockImplementation(async () => {
        throw new Error('No response from server');
      });

      await assert.rejects(north.testConnection(), new Error('Access error on "remoteFolder" on "127.0.0.1:2222": sftp error'));
      assert.strictEqual(sftpClient.end.mock.calls.length, 1);
      assert.deepStrictEqual(logger.error.mock.calls[0].arguments, ['Error while closing SFTP test connection: No response from server']);
    });
  });
});
