import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import { DateTime } from 'luxon';
import type { ParsedKey, PublicKeyAuthMethod } from 'ssh2';
import { utils as ssh2Utils } from 'ssh2';
import type SftpClient from 'ssh2-sftp-client';
import type { FileInfo, FileStats } from 'ssh2-sftp-client';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type { SouthItemSettings, SouthSFTPItemSettings, SouthSFTPSettings } from '../../../shared/model/connector/south-settings.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import FileNotKeptError from '../../engine/file-not-kept-error';
import type { Certificate } from '../../model/certificate.model';
import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import { PreservedFiles } from '../../service/preserved-files';
import type * as Utils from '../../service/utils';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { createMock, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type SouthSftpClass from './south-sftp';

const nodeRequire = require;

interface SftpCallbacks {
  error?: (error: unknown) => void;
  end?: () => void;
  close?: () => void;
}

const buildItem = (id: string, settings: Partial<SouthSFTPItemSettings>): SouthConnectorItemEntity<SouthSFTPItemSettings> => ({
  id,
  name: id.replace('id', 'item'),
  description: null,
  enabled: true,
  settings: {
    remoteFolder: 'input',
    regex: '.*.csv',
    preserveFiles: false,
    ignoreModifiedDate: false,
    minAge: 1000,
    maxFiles: 0,
    maxSize: 0,
    recursive: false,
    ...settings
  },
  scanMode: testData.scanMode.list[0],
  group: null,
  maxReadInterval: null,
  readDelay: null,
  startTimeOffset: null,
  endTimeOffset: null,
  recoveryStrategy: null,
  emptyIntervalStrategy: null,
  cachingStrategy: null,
  thresholdType: null,
  threshold: null,
  rangeLow: null,
  rangeHigh: null,
  maxCachingInterval: null,
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: ''
});

const buildConfiguration = (
  settings: Partial<SouthSFTPSettings> = {},
  itemSettings: Partial<SouthSFTPItemSettings> = {}
): SouthConnectorEntity<SouthSFTPSettings, SouthSFTPItemSettings> => ({
  id: 'southId',
  name: 'south',
  type: 'sftp',
  description: 'my test connector',
  enabled: true,
  settings: {
    host: '127.0.0.1',
    port: 2222,
    trustedHostKeyId: null,
    authentication: 'password',
    username: 'user',
    password: 'pass',
    retryInterval: 10000,
    ...settings
  },
  items: [
    buildItem('id1', { regex: '.*.csv', ...itemSettings }),
    buildItem('id2', { regex: '.*.log', preserveFiles: true, ...itemSettings }),
    buildItem('id3', { regex: '.*.txt', preserveFiles: true, ignoreModifiedDate: true, ...itemSettings })
  ],
  groups: [],
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: ''
});

// Some log calls are `logger.debug/error(logCtx, message)` (structured context first) and others
// are plain `logger.debug/error(message)` — this checks either shape without caring which.
const logIncludes = (mockFn: { mock: { calls: Array<{ arguments: Array<unknown> }> } }, text: string): boolean =>
  mockFn.mock.calls.some(c => c.arguments.some(arg => typeof arg === 'string' && arg.includes(text)));

// The 'error'/'close' callbacks (and the reconnect timer's connect() call) run as fire-and-forget
// async work that isn't awaited by the caller — draining several microtask turns lets their
// `await` chains (disconnect() -> client.end(), createConnectionOptions() -> decryptText(), etc.)
// fully settle before assertions run.
const flushMicrotasks = async (turns = 10): Promise<void> => {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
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

// The mode `ls -l` starts with
const MODES: Record<string, string> = { '-': '-rw-r--r--', d: 'drwxr-xr-x', l: 'lrwxrwxrwx' };

const toStats = ({ size, modifyTime }: FileInfo) => ({ size, modifyTime }) as FileStats;

const fileModifiedTwoMinutesAgo = (name: string, size: number) =>
  ({ name, size, modifyTime: DateTime.fromISO(testData.constants.dates.FAKE_NOW).minus({ minutes: 2 }).toMillis() }) as FileInfo;

describe('SouthSFTP', () => {
  let SouthSftp: typeof SouthSftpClass;
  let south: SouthSftpClass;

  let logger: PinoLogger;
  let addContentCallback: Mock<
    (southId: string, data: OIBusContent, queryTime: string, items: Array<SouthConnectorItemEntity<SouthItemSettings>>) => Promise<void>
  >;
  let southCacheRepository: Mocked<SouthCacheRepository>;
  let encryptionService: EncryptionServiceMock;
  let sftpClient: Mocked<SftpClient>;
  let sftpClientConstructor: Mock<(name?: string, callbacks?: SftpCallbacks) => SftpClient>;
  let unlink: Mock<typeof fs.unlink>;
  // Callbacks passed to the most recent `new sftpClient(name, callbacks)`, so tests can simulate
  // the underlying ssh2 socket's 'close'/'error' events by invoking these directly.
  let lastSftpCallbacks: SftpCallbacks | undefined;

  // `default` is declared up front so the interop wrapper of the SUT exposes it (its value is set per test)
  const sftpExports: Record<string, unknown> = { __esModule: true, default: undefined };
  const encryptionExports: Record<string, unknown> = { __esModule: true };
  // The certificate store: the host key selected, and the ones revoked
  let certificateService: Mocked<CertificateService>;

  const realUtils: typeof Utils = nodeRequire('../../service/utils');
  const createUtilsMocks = () => ({
    checkAge: mock.fn((..._args: Parameters<typeof Utils.checkAge>) => true)
  });
  const utilsExports = { ...realUtils, ...createUtilsMocks() };

  before(() => {
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, 'ssh2-sftp-client', sftpExports);
    // the real utils-sftp (the host verifier and the retrieval of the host key), with the mocked SFTP client
    reloadModule(nodeRequire, '../../service/utils-sftp');
    mockModule(nodeRequire, '../../service/encryption.service', encryptionExports);
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    SouthSftp = reloadModule<{ default: typeof SouthSftpClass }>(nodeRequire, './south-sftp').default;
  });

  beforeEach(() => {
    logger = new PinoLogger();
    addContentCallback = mock.fn(async () => undefined);
    southCacheRepository = createMock<SouthCacheRepository>();
    encryptionService = new EncryptionServiceMock();
    encryptionExports.encryptionService = encryptionService;
    sftpClient = createMock<SftpClient>({ list: async () => [], stat: async () => ({}) });
    lastSftpCallbacks = undefined;
    sftpClientConstructor = mock.fn(function (_name?: string, callbacks?: SftpCallbacks) {
      lastSftpCallbacks = callbacks;
      return sftpClient;
    });
    sftpExports.default = sftpClientConstructor;
    certificateService = createMock<CertificateService>({ getRevocationList: () => ({ findRevoked: () => null }) });
    Object.assign(utilsExports, createUtilsMocks());
    unlink = mock.method(fs, 'unlink', async () => undefined);
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW).getTime() });
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  const createSouth = (configuration: SouthConnectorEntity<SouthSFTPSettings, SouthSFTPItemSettings>) =>
    new SouthSftp(configuration, addContentCallback, southCacheRepository, 'cacheFolder', certificateService);

  describe('with password authentication', () => {
    const configuration = buildConfiguration();

    beforeEach(() => {
      south = createSouth(configuration);
    });

    describe('connect / disconnect / reconnect', () => {
      it('should properly connect and establish a persistent client', async () => {
        await south.connect();

        assert.strictEqual(sftpClientConstructor.mock.calls.length, 1);
        assert.strictEqual(sftpClient.connect.mock.calls.length, 1);
        assert.strictEqual(south['client'], sftpClient);
        assert.ok(logIncludes(logger.debug, 'Connecting to SFTP server 127.0.0.1:2222'));
        assert.ok(logIncludes(logger.info, 'Connected to SFTP server 127.0.0.1:2222'));
      });

      it('should reuse the same persistent client across multiple listFiles/getFile calls', async () => {
        await south.connect();
        const fileInfo = { name: 'file1', size: 100, modifyTime: DateTime.now().toMillis() } as FileInfo;
        sftpClient.list.mock.mockImplementation(async () => [fileInfo]);

        await south.listFiles(configuration.items[0], new PreservedFiles());
        await south.getFile(fileInfo, configuration.items[0], new PreservedFiles());
        await south.listFiles(configuration.items[0], new PreservedFiles());

        assert.strictEqual(sftpClientConstructor.mock.calls.length, 1);
        assert.strictEqual(sftpClient.connect.mock.calls.length, 1);
        assert.strictEqual(sftpClient.end.mock.calls.length, 0);
      });

      it('should schedule a reconnect when connect() fails', async () => {
        sftpClient.connect.mock.mockImplementationOnce(async () => {
          throw new Error('connect error');
        });

        await south.connect();

        assert.strictEqual(south['client'], null);
        assert.ok(logIncludes(logger.error, 'Error while connecting to SFTP server 127.0.0.1:2222: connect error'));

        mock.timers.tick(configuration.settings.retryInterval);
        await Promise.resolve();
        await Promise.resolve();

        assert.strictEqual(sftpClientConstructor.mock.calls.length, 2);
      });

      it('should not schedule a reconnect on connect error when disconnecting is true', async () => {
        const disconnect = mock.method(south, 'disconnect', async () => undefined);
        south['disconnecting'] = true;
        sftpClient.connect.mock.mockImplementation(async () => {
          throw new Error('connect error');
        });

        await south.connect();

        assert.strictEqual(disconnect.mock.calls.length, 1);
        mock.timers.tick(configuration.settings.retryInterval);
        assert.strictEqual(sftpClientConstructor.mock.calls.length, 1);
      });

      it('should properly disconnect an active client', async () => {
        await south.connect();

        await south.disconnect();

        assert.strictEqual(sftpClient.end.mock.calls.length, 1);
        assert.strictEqual(south['client'], null);
        assert.ok(logIncludes(logger.info, 'Disconnected from SFTP server 127.0.0.1:2222'));
      });

      it('should properly disconnect without an active client', async () => {
        await south.disconnect();
        assert.strictEqual(sftpClient.end.mock.calls.length, 0);
      });

      it('should log and still null the client if end() throws during disconnect', async () => {
        await south.connect();
        sftpClient.end.mock.mockImplementation(async () => {
          throw new Error('end error');
        });

        await south.disconnect();

        assert.strictEqual(south['client'], null);
        assert.ok(logIncludes(logger.error, 'Error while disconnecting from SFTP server 127.0.0.1:2222: end error'));
      });

      it('should clear a pending reconnect timeout on disconnect', async () => {
        south['reconnectTimeout'] = setTimeout(() => null, 1000);

        await south.disconnect();

        assert.strictEqual(south['reconnectTimeout'], null);
      });

      it('should proactively reconnect when the client reports an unexpected close', async () => {
        await south.connect();
        assert.ok(lastSftpCallbacks?.close);

        lastSftpCallbacks.close();
        // The close handler is fire-and-forget (not awaited by ssh2-sftp-client) — flush microtasks.
        await flushMicrotasks();

        assert.strictEqual(south['client'], null);
        assert.ok(logIncludes(logger.warn, 'SFTP client closed unexpectedly'));

        mock.timers.tick(configuration.settings.retryInterval);
        await flushMicrotasks();
        assert.strictEqual(sftpClientConstructor.mock.calls.length, 2);
      });

      it('should proactively reconnect when the client reports an unexpected error', async () => {
        await south.connect();
        assert.ok(lastSftpCallbacks?.error);

        lastSftpCallbacks.error(new Error('socket reset'));
        await flushMicrotasks();

        assert.strictEqual(south['client'], null);
        assert.ok(logIncludes(logger.warn, 'SFTP client error: socket reset'));

        mock.timers.tick(configuration.settings.retryInterval);
        await flushMicrotasks();
        assert.strictEqual(sftpClientConstructor.mock.calls.length, 2);
      });

      it('should ignore a close callback triggered while we are disconnecting ourselves', async () => {
        await south.connect();
        south['disconnecting'] = true;

        lastSftpCallbacks!.close!();
        await flushMicrotasks();

        assert.strictEqual(sftpClientConstructor.mock.calls.length, 1);
        mock.timers.tick(configuration.settings.retryInterval);
        assert.strictEqual(sftpClientConstructor.mock.calls.length, 1);
      });

      it('should throw from listFiles when the client is not connected', async () => {
        await assert.rejects(south.listFiles(configuration.items[0], new PreservedFiles()), new Error('SFTP client is not connected'));
        assert.strictEqual(sftpClient.list.mock.calls.length, 0);
      });

      it('should throw from getFile when the client is not connected', async () => {
        const fileInfo = { name: 'myFile1', size: 123 } as FileInfo;
        await assert.rejects(
          south.getFile(fileInfo, configuration.items[0], new PreservedFiles()),
          new Error('SFTP client is not connected')
        );
        assert.strictEqual(sftpClient.fastGet.mock.calls.length, 0);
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
      const storeEntry = (hostKey: Buffer, keyType: string) =>
        ({
          ...testData.certificates.list[0],
          id: 'hostKeyId',
          name: 'server host key',
          kind: 'trusted',
          format: 'ssh',
          purposes: ['trust'],
          publicKey: `${keyType} ${hostKey.toString('base64')}`,
          certificate: ''
        }) as Certificate;

      it('should refuse a server when no host key is selected, keeping its host key pending', async () => {
        await south.connect();

        const hostKey = sshHostKey('ssh-ed25519');
        assert.strictEqual(getHostVerifier()(hostKey), false);
        assert.deepStrictEqual(south.getPendingServerIdentity(), { identity: identityOf(hostKey, 'ssh-ed25519'), status: 'unknown' });
        assert.strictEqual(certificateService.getTrustedCertificate.mock.calls.length, 0);
      });

      it('should verify the host key of the server against the entry of the store selected', async () => {
        const hostKey = sshHostKey('ssh-ed25519');
        certificateService.getTrustedCertificate.mock.mockImplementation(() => storeEntry(hostKey, 'ssh-ed25519'));
        south = createSouth(buildConfiguration({ trustedHostKeyId: 'hostKeyId' }));
        await south.connect();

        assert.deepStrictEqual(certificateService.getTrustedCertificate.mock.calls[0].arguments, ['hostKeyId']);
        assert.strictEqual(getHostVerifier()(hostKey), true);
        assert.strictEqual(south.isServerNotTrusted(), false);

        const otherKey = sshHostKey('ssh-rsa');
        assert.strictEqual(getHostVerifier()(otherKey), false);
        assert.deepStrictEqual(south.getPendingServerIdentity(), { identity: identityOf(otherKey, 'ssh-rsa'), status: 'changed' });
        assert.strictEqual(south.getServerIdentityTrustStatus(identityOf(hostKey, 'ssh-ed25519')), 'trusted');
        assert.strictEqual(south.getServerIdentityTrustStatus(identityOf(otherKey, 'ssh-rsa')), 'changed');
      });

      it('should trust the host key trusted in its form, not saved yet', async () => {
        const hostKey = sshHostKey('ssh-ed25519');
        south.trustFormServerIdentity(identityOf(hostKey, 'ssh-ed25519'));
        await south.connect();

        assert.strictEqual(getHostVerifier()(hostKey), true);
        assert.strictEqual(south.getServerIdentityTrustStatus(identityOf(hostKey, 'ssh-ed25519')), 'trusted');
      });

      it('should refuse a server presenting a host key revoked in the store, without keeping it pending', async () => {
        const findRevoked = mock.fn((_fingerprint: string) => ({ name: 'revoked key' }));
        certificateService.getRevocationList.mock.mockImplementation(() => ({ findRevoked }));
        await south.connect();

        const hostKey = sshHostKey('ssh-ed25519');
        assert.strictEqual(getHostVerifier()(hostKey), false);
        assert.strictEqual(south.isServerNotTrusted(), false);
        assert.deepStrictEqual(findRevoked.mock.calls[0].arguments, [sshFingerprint(hostKey)]);
        assert.ok(
          logIncludes(
            logger.error,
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

        assert.deepStrictEqual(await south.retrieveServerIdentity(), identityOf(hostKey, 'ssh-ed25519'));
        const options = sftpClient.connect.mock.calls[0].arguments[0] as Record<string, unknown>;
        assert.deepStrictEqual([options.host, options.port, options.username, options.password], ['127.0.0.1', 2222, 'user', undefined]);
      });

      it('should not retrieve a host key revoked in the store', async () => {
        const hostKey = sshHostKey('ssh-ed25519');
        sftpClient.end.mock.mockImplementation(async () => true);
        const findRevoked = mock.fn((_fingerprint: string) => ({ name: 'revoked key' }));
        certificateService.getRevocationList.mock.mockImplementation(() => ({ findRevoked }));
        sftpClient.connect.mock.mockImplementationOnce(async options => {
          (options as { hostVerifier: HostVerifier }).hostVerifier(hostKey);
          throw new Error('Host denied (verification failed)');
        });

        await assert.rejects(south.retrieveServerIdentity(), {
          message: `The server presents the host key ${sshFingerprint(hostKey)}, revoked in the certificate store ("revoked key")`
        });
      });

      it('should not schedule a reconnect after a connection refused for a server not trusted', async () => {
        const hostKey = sshHostKey('ssh-rsa');
        sftpClient.connect.mock.mockImplementationOnce(async options => {
          // ssh2 refuses the connection, before the authentication, when the host verifier returns false (not trusted here)
          (options as { hostVerifier: HostVerifier }).hostVerifier(hostKey);
          throw new Error('Host denied (verification failed)');
        });

        await south.connect();

        assert.ok(logIncludes(logger.error, 'Error while connecting to SFTP server 127.0.0.1:2222: Host denied (verification failed)'));
        assert.strictEqual(south.isServerNotTrusted(), true);
        assert.deepStrictEqual(south.getPendingServerIdentity(), { identity: identityOf(hostKey, 'ssh-rsa'), status: 'unknown' });
        assert.strictEqual(south['reconnectTimeout'], null);
        mock.timers.tick(configuration.settings.retryInterval);
        await flushMicrotasks();
        assert.strictEqual(sftpClientConstructor.mock.calls.length, 1);
      });
    });

    describe('when the server stops answering', () => {
      const never = () => new Promise<never>(() => undefined);
      const file = { name: 'file1.csv', size: 100 } as FileInfo;

      beforeEach(async () => {
        mock.timers.reset();
        mock.timers.enable({
          apis: ['Date', 'setTimeout', 'setInterval'],
          now: new Date(testData.constants.dates.FAKE_NOW).getTime()
        });
        await south.connect();
        sftpClientConstructor.mock.resetCalls();
      });

      it('should fail the query, close the connection and reconnect once', async () => {
        sftpClient.list.mock.mockImplementation(never);
        const query = assert.rejects(
          south.directQuery([configuration.items[0]]),
          new Error('No response from the SFTP server for 300 s (listing of "input")')
        );

        mock.timers.tick(300_000);
        await query;

        assert.strictEqual(sftpClient.end.mock.calls.length, 1);
        assert.strictEqual(south['client'], null);
        mock.timers.tick(configuration.settings.retryInterval);
        await flushMicrotasks();
        assert.strictEqual(sftpClientConstructor.mock.calls.length, 1);
      });

      it('should not reconnect when the connector is stopped after the failed query', async () => {
        sftpClient.list.mock.mockImplementation(never);
        const query = assert.rejects(south.directQuery([configuration.items[0]]));
        mock.timers.tick(300_000);
        await query;

        await south.stop();

        mock.timers.tick(configuration.settings.retryInterval * 2);
        await flushMicrotasks();
        assert.strictEqual(sftpClientConstructor.mock.calls.length, 0);
      });

      it('should leave the connection opened since when a query stop() did not wait for fails', async () => {
        sftpClient.list.mock.mockImplementation(never);
        const query = assert.rejects(
          south['runContext'].run({ items: [configuration.items[0]], cancelled: true, abandoned: true }, () =>
            south.directQuery([configuration.items[0]])
          )
        );
        mock.timers.tick(300_000);
        await query;
        assert.strictEqual(sftpClient.end.mock.calls.length, 0);
        assert.strictEqual(south['reconnectTimeout'], null);
      });

      it('should not interrupt a download that progresses', async () => {
        mock.method(south, 'addContent', async () => undefined);
        let finish!: () => void;
        let step!: (totalTransferred: number) => void;
        sftpClient.fastGet.mock.mockImplementation((_remote, _local, options) => {
          step = options!.step as typeof step;
          return new Promise<string>(resolve => (finish = () => resolve('')));
        });

        const download = south.getFile(file, configuration.items[0], new PreservedFiles());
        for (let i = 1; i <= 5; i++) {
          mock.timers.tick(290_000);
          step(i);
        }
        finish();
        await download;

        assert.strictEqual(sftpClient.end.mock.calls.length, 0);
      });

      it('should send the downloaded file and reconnect when the removal gets no answer', async () => {
        const addContent = mock.method(south, 'addContent', async () => undefined);
        sftpClient.stat.mock.mockImplementation(async () => toStats(file));
        sftpClient.delete.mock.mockImplementation(never);

        const download = south.getFile(file, configuration.items[0], new PreservedFiles());
        await flushMicrotasks(30);
        mock.timers.tick(300_000);
        await download;

        assert.strictEqual(addContent.mock.calls.length, 1);
        assert.ok(logIncludes(logger.error, 'Error while removing "input/file1.csv": No response from the SFTP server for 300 s'));
        mock.timers.tick(configuration.settings.retryInterval);
        await flushMicrotasks();
        assert.strictEqual(sftpClientConstructor.mock.calls.length, 1);
      });

      it('should disconnect without waiting for the server more than 10 seconds', async () => {
        sftpClient.end.mock.mockImplementation(never);
        const disconnection = south.disconnect();

        mock.timers.tick(10_000);
        await disconnection;

        assert.strictEqual(south['client'], null);
        assert.ok(logIncludes(logger.error, 'No response from the SFTP server for 10 s'));
      });

      it('should schedule a reconnect when the connection is never established', async () => {
        await south.disconnect();
        sftpClient.connect.mock.mockImplementationOnce(never);
        const connection = south.connect();
        await flushMicrotasks();
        mock.timers.tick(300_000);
        await connection;

        assert.ok(logIncludes(logger.error, 'No response from the SFTP server for 300 s (connection)'));
        mock.timers.tick(configuration.settings.retryInterval);
        await flushMicrotasks();
        assert.strictEqual(sftpClientConstructor.mock.calls.length, 2);
      });

      it('should fail the test of an item whose file to transform is not received', async () => {
        sftpClient.list.mock.mockImplementation(async () => [{ name: 'a.csv', modifyTime: 1000, size: 3 } as FileInfo]);
        sftpClient.createReadStream.mock.mockImplementation((() => new Readable({ read: () => undefined })) as never);
        const testing = assert.rejects(
          south.testItem(configuration.items[0], {
            ...testData.south.itemTestingSettings,
            transformer: { transformerId: 'transformerId', options: {} }
          }),
          new Error('No response from the SFTP server for 300 s (download of "input/a.csv")')
        );
        await flushMicrotasks(30);
        mock.timers.tick(300_000);
        await testing;
      });
    });

    describe('when the connector stops during a query', () => {
      // An item which preserves the files
      const item = { ...configuration.items[1], settings: { ...configuration.items[1].settings, regex: '.*' } };
      let run: { items: typeof configuration.items; cancelled: boolean; abandoned: boolean; uninterruptible?: number };

      beforeEach(async () => {
        run = { items: [item], cancelled: false, abandoned: false };
        await south.connect();
        mock.method(south, 'listFiles', async () => [
          { name: 'a.csv', size: 1, modifyTime: 1000 } as FileInfo,
          { name: 'b.csv', size: 1, modifyTime: 2000 } as FileInfo
        ]);
        mock.method(south, 'addContent', async () => undefined);
      });

      it('should skip the remaining files and return the ones already sent', async () => {
        const getFile = mock.method(south, 'getFile', async (file: FileInfo, _item: unknown, filesPreserved: PreservedFiles) => {
          filesPreserved.setModifiedTime(file.name, 1000);
          run.cancelled = true;
        });
        assert.deepStrictEqual(await south['runContext'].run(run, () => south.directQuery([item])), [
          { filename: 'a.csv', modifiedTime: 1000 }
        ]);
        assert.strictEqual(getFile.mock.calls.length, 1);
      });

      it('should return the files already sent when the stop has closed the connection', async () => {
        const disconnect = mock.method(south, 'disconnect', async () => undefined);
        mock.method(south, 'getFile', async (file: FileInfo, _item: unknown, filesPreserved: PreservedFiles) => {
          if (file.name === 'b.csv') {
            run.abandoned = true;
            throw new Error('connection closed');
          }
          filesPreserved.setModifiedTime(file.name, 1000);
        });
        assert.deepStrictEqual(await south['runContext'].run(run, () => south.directQuery([item])), [
          { filename: 'a.csv', modifiedTime: 1000 }
        ]);
        assert.strictEqual(disconnect.mock.calls.length, 0);
      });

      it('should not be interrupted between the addition of a file and its removal', async () => {
        const uninterruptible: Array<[string, number | undefined]> = [];
        const record = (step: string) => {
          uninterruptible.push([step, run.uninterruptible]);
        };
        const file = { name: 'a.csv', size: 1 } as FileInfo;
        sftpClient.stat.mock.mockImplementation(async () => toStats(file));
        sftpClient.fastGet.mock.mockImplementation(async () => {
          record('download');
          return '';
        });
        sftpClient.delete.mock.mockImplementation(async () => {
          record('remove');
          return '';
        });
        mock.method(south, 'addContent', async () => record('add'));
        await south['runContext'].run(run, () => south.getFile(file, configuration.items[0], new PreservedFiles()));
        assert.deepStrictEqual(uninterruptible, [
          ['download', undefined],
          ['add', 1],
          ['remove', 1]
        ]);
        assert.strictEqual(run.uninterruptible, 0);
      });
    });

    describe('when the files are removed from the server', () => {
      const item = configuration.items[0]; // preserveFiles: false
      const createFile = (name: string, modifiedTime: number, type = '-') =>
        ({ name, size: 100, modifyTime: modifiedTime, type, longname: `${MODES[type]} 1 user group 100 Jan 1 2020 ${name}` }) as FileInfo;
      let storedValue: unknown;

      // Same as a scan of the connector, which stores the returned value if the query does not fail
      const scan = async (files: Array<FileInfo>) => {
        mock.method(south, 'listFiles', async (_item: unknown, filesPreserved: PreservedFiles) => {
          files.forEach(file => filesPreserved.markAsListed(file.name));
          return files;
        });
        sftpClient.stat.mock.mockImplementation(async remotePath => toStats(files.find(file => `input/${file.name}` === remotePath)!));
        storedValue = JSON.parse(JSON.stringify(await south.directQuery([item])));
        return storedValue;
      };
      const failRemoval = () => {
        sftpClient.delete.mock.mockImplementation(async () => {
          throw new Error('permission denied');
        });
      };

      beforeEach(async () => {
        storedValue = null;
        southCacheRepository.getItemLastValue.mock.mockImplementation(() => ({
          itemId: item.id,
          groupId: null,
          queryTime: null,
          trackedInstant: null,
          value: storedValue
        }));
        southCacheRepository.saveItemLastValue.mock.mockImplementation((_connectorId, command) => {
          storedValue = JSON.parse(JSON.stringify(command.value));
        });
        await south.connect();
      });

      it('should not remove a file which could not be added', async () => {
        addContentCallback.mock.mockImplementationOnce(async () => {
          throw new Error('cache error');
        });
        await assert.rejects(scan([createFile('a.csv', 1000)]), /cache error/);
        assert.strictEqual(sftpClient.delete.mock.calls.length, 0);
        // The downloaded copy is not left in the temporary folder
        assert.strictEqual(unlink.mock.calls.length, 1);

        assert.deepStrictEqual(await scan([createFile('a.csv', 1000)]), []);
        assert.strictEqual(sftpClient.delete.mock.calls.length, 1);
      });

      it('should not send again a file which could not be removed, and only retry to remove it', async () => {
        failRemoval();
        await scan([createFile('a.csv', 1000)]);
        await scan([createFile('a.csv', 1000)]);
        assert.strictEqual(sftpClient.delete.mock.calls.length, 2);
        assert.strictEqual(sftpClient.fastGet.mock.calls.length, 1);
        assert.strictEqual(addContentCallback.mock.calls.length, 1);

        sftpClient.delete.mock.mockImplementation(async () => '');
        assert.deepStrictEqual(await scan([createFile('a.csv', 1000)]), []);
        assert.strictEqual(sftpClient.delete.mock.calls.length, 3);
        assert.strictEqual(addContentCallback.mock.calls.length, 1);
      });

      it('should send again a file which could not be removed once it has changed', async () => {
        failRemoval();
        await scan([createFile('a.csv', 1000)]);
        await scan([createFile('a.csv', 2000)]);
        await scan([createFile('a.csv', 2000)]);
        assert.strictEqual(addContentCallback.mock.calls.length, 2);
      });

      it('should not remove a file which has changed since the folder was listed', async () => {
        const files = [createFile('a.csv', 1000)];
        for (const currentFile of [
          { modifyTime: 2000, size: 100 },
          { modifyTime: 1000, size: 101 }
        ]) {
          // Whether it has just been sent, or was sent by a previous scan which could not remove it
          for (const previousValue of [null, [{ filename: 'a.csv', modifiedTime: 1000, unremovedSize: 100 }]]) {
            storedValue = previousValue;
            const scanned = scan(files);
            sftpClient.stat.mock.mockImplementation(async () => currentFile as FileStats);
            await scanned;
            assert.strictEqual(sftpClient.delete.mock.calls.length, 0);
          }
          await scan([{ ...files[0], ...currentFile }]);
          assert.strictEqual(sftpClient.delete.mock.calls.length, 1);
          sftpClient.delete.mock.resetCalls();
        }
        // Sent once for each version, except by the scans which only had to remove it
        assert.strictEqual(addContentCallback.mock.calls.length, 4);
      });

      it('should skip the symbolic links and the folders, which cannot be downloaded, and send the files listed after them', async () => {
        const listed = [createFile('link.csv', 500, 'l'), createFile('folder.csv', 500, 'd'), createFile('a.csv', 1000)];
        sftpClient.list.mock.mockImplementation(async (_folder, filter) => listed.filter(filter!));
        sftpClient.stat.mock.mockImplementation(async () => toStats(listed[2]));
        assert.deepStrictEqual(await south.directQuery([item]), []);
        assert.deepStrictEqual(
          sftpClient.delete.mock.calls.map(call => call.arguments),
          [['input/a.csv']]
        );
        assert.strictEqual(addContentCallback.mock.calls.length, 1);
        assert.ok(logIncludes(logger.debug, 'Skipping "link.csv"'));
        assert.ok(logIncludes(logger.debug, 'Skipping "folder.csv"'));
      });

      it('should not take a file for a folder or a link when the server gives another format than "ls -l"', async () => {
        // The type is the first character of the long name, whatever its format
        const listed = ['data.csv', 'line.csv', 'dr-2026-12-22.csv'].map(
          name => ({ ...createFile(name, 1000), type: name[0], longname: name }) as FileInfo
        );
        sftpClient.list.mock.mockImplementation(async (_folder, filter) => listed.filter(filter!));
        sftpClient.stat.mock.mockImplementation(async () => toStats(listed[0]));
        await south.directQuery([item]);
        assert.strictEqual(addContentCallback.mock.calls.length, 3);
      });

      it('should not count the files to remove in the limits of a scan', async () => {
        failRemoval();
        const limitedItem = { ...item, settings: { ...item.settings, maxFiles: 1 } };
        storedValue = [{ filename: 'a.csv', modifiedTime: 1000, unremovedSize: 100 }];
        mock.method(south, 'listFiles', async () => [createFile('a.csv', 1000), createFile('b.csv', 1000)]);
        await south.directQuery([limitedItem]);
        assert.strictEqual(addContentCallback.mock.calls.length, 1);
      });

      it('should leave a file which cannot be kept on the server, and send the others', async () => {
        storedValue = null;
        const limitedItem = { ...item, settings: { ...item.settings, maxFiles: 1 } };
        mock.method(south, 'listFiles', async () => [createFile('a.csv', 1000), createFile('b.csv', 1000), createFile('c.csv', 1000)]);
        addContentCallback.mock.mockImplementationOnce(async () => {
          throw new FileNotKeptError('a.csv', 'ENAMETOOLONG');
        });
        sftpClient.stat.mock.mockImplementation(async () => toStats(createFile('b.csv', 1000)));
        await south.directQuery([limitedItem]);
        assert.strictEqual(addContentCallback.mock.calls.length, 2);
        assert.deepStrictEqual(
          sftpClient.delete.mock.calls.map(call => call.arguments[0]),
          ['input/b.csv']
        );
        assert.strictEqual(logger.error.mock.calls.length, 1);
      });

      it('should remember the files already sent when the next one fails', async () => {
        failRemoval();
        sftpClient.fastGet.mock.mockImplementation(async remotePath => {
          if (remotePath === 'input/b.csv') throw new Error('download error');
          return '';
        });
        const files = [createFile('a.csv', 1000), createFile('b.csv', 1000)];
        for (let i = 0; i < 2; i++) {
          await assert.rejects(scan(files), /download error/);
        }
        assert.strictEqual(addContentCallback.mock.calls.length, 1);
      });
    });

    describe('testConnection / testItem isolation', () => {
      it('should never touch the persistent client in testConnection', async () => {
        const persistentClient = createMock<SftpClient>();
        south['client'] = persistentClient;
        const disconnectSpy = mock.method(south, 'disconnect');

        await south.testConnection();

        assert.strictEqual(south['client'], persistentClient);
        assert.strictEqual(disconnectSpy.mock.calls.length, 0);
        assert.strictEqual(sftpClientConstructor.mock.calls.length, 1);
        assert.strictEqual(sftpClient.end.mock.calls.length, 1);
      });

      it('should never touch the persistent client in testItem', async () => {
        const persistentClient = createMock<SftpClient>();
        south['client'] = persistentClient;
        const disconnectSpy = mock.method(south, 'disconnect');
        sftpClient.list.mock.mockImplementation(async () => [{ name: 'file.csv', modifyTime: DateTime.now().toMillis() } as FileInfo]);

        const result = await south.testItem(configuration.items[0], testData.south.itemTestingSettings);

        assert.strictEqual(south['client'], persistentClient);
        assert.strictEqual(disconnectSpy.mock.calls.length, 0);
        assert.strictEqual(sftpClientConstructor.mock.calls.length, 1);
        assert.strictEqual(sftpClient.end.mock.calls.length, 1);
        assert.strictEqual(result.result.type, 'record-list');
      });
    });

    describe('with a connected client', () => {
      beforeEach(async () => {
        await south.start();
      });

      // A started connector whose items all share the given settings
      const startSouthWith = async (itemSettings: Partial<SouthSFTPItemSettings>) => {
        const southWithSettings = createSouth(buildConfiguration({}, itemSettings));
        await southWithSettings.start();
        return southWithSettings;
      };

      it('directQuery should manage file retrieval', async () => {
        const fileInfo1 = { name: 'file1' } as FileInfo;
        const fileInfo2 = { name: 'file2' } as FileInfo;
        const listFiles = mock.method(south, 'listFiles', async () => [fileInfo1, fileInfo2]);
        const getFile = mock.method(south, 'getFile', async () => undefined);

        await south.directQuery(configuration.items);

        assert.strictEqual(listFiles.mock.calls.length, 1);
        assert.ok(logIncludes(logger.debug, `Folder ${configuration.items[0].settings.remoteFolder} listed 2 files`));
        assert.strictEqual(getFile.mock.calls.length, 2);
        assert.deepStrictEqual(getFile.mock.calls[0].arguments[0], fileInfo1);
        assert.deepStrictEqual(getFile.mock.calls[0].arguments[1], configuration.items[0]);
        assert.deepStrictEqual(getFile.mock.calls[0].arguments[2], new PreservedFiles());
      });

      it('directQuery should reuse filesPreserved from the south cache when available', async () => {
        const preserved = [{ filename: 'cached.csv', modifiedTime: 123 }];
        southCacheRepository.getItemLastValue.mock.mockImplementation(() => ({
          itemId: 'id1',
          groupId: null,
          queryTime: null,
          trackedInstant: null,
          value: preserved
        }));
        mock.method(south, 'listFiles', async (_item: unknown, filesPreserved: PreservedFiles) => {
          assert.deepStrictEqual(filesPreserved.toStoredValue(), preserved);
          return [];
        });

        const result = await south.directQuery(configuration.items);
        assert.deepStrictEqual(result, preserved);
      });

      it('should respect max files limit and skip remaining files', async () => {
        const southWithLimit = await startSouthWith({ maxFiles: 2, maxSize: 0 });
        sftpClient.list.mock.mockImplementation(async () => [
          fileModifiedTwoMinutesAgo('file1.csv', 100),
          fileModifiedTwoMinutesAgo('file2.csv', 100),
          fileModifiedTwoMinutesAgo('file3.csv', 100)
        ]);

        await southWithLimit.directQuery([southWithLimit.connectorConfiguration.items[0]]);

        assert.strictEqual(sftpClient.fastGet.mock.calls.length, 2);
        assert.ok(logIncludes(logger.debug, 'Max files limit (2) reached for item item1, skipping remaining files'));
      });

      it('should respect max files limit and stop file query across items', async () => {
        const southWithLimit = await startSouthWith({ maxFiles: 2, maxSize: 0 });
        const files = [
          fileModifiedTwoMinutesAgo('file1.csv', 100),
          fileModifiedTwoMinutesAgo('file2.csv', 100),
          fileModifiedTwoMinutesAgo('file3.csv', 100)
        ];
        sftpClient.list.mock.mockImplementation(async () => (sftpClient.list.mock.callCount() === 0 ? files : []));

        await southWithLimit.directQuery(southWithLimit.connectorConfiguration.items);

        assert.strictEqual(sftpClient.fastGet.mock.calls.length, 2);
        assert.ok(logIncludes(logger.debug, 'Max files limit (2) reached for item item1, skipping remaining files'));
      });

      it('should respect max size limit and skip remaining files', async () => {
        const southWithLimit = await startSouthWith({ maxFiles: 0, maxSize: 1 });
        sftpClient.list.mock.mockImplementation(async () => [
          fileModifiedTwoMinutesAgo('file1.csv', 600 * 1024),
          fileModifiedTwoMinutesAgo('file2.csv', 600 * 1024)
        ]);

        await southWithLimit.directQuery([southWithLimit.connectorConfiguration.items[0]]);

        assert.strictEqual(sftpClient.fastGet.mock.calls.length, 1);
        assert.ok(logIncludes(logger.debug, 'Max size limit (1 MB) reached for item item1, skipping remaining files'));
      });

      it('should retrieve a single file bigger than max size', async () => {
        const southWithLimit = await startSouthWith({ maxFiles: 0, maxSize: 1 });
        sftpClient.list.mock.mockImplementation(async () => [fileModifiedTwoMinutesAgo('file1.csv', 2 * 1024 * 1024)]);

        await southWithLimit.directQuery([southWithLimit.connectorConfiguration.items[0]]);

        assert.strictEqual(sftpClient.fastGet.mock.calls.length, 1);
      });

      it('should respect max size limit and stop file query across items', async () => {
        const southWithLimit = await startSouthWith({ maxFiles: 0, maxSize: 1 });
        const files = [
          fileModifiedTwoMinutesAgo('file1.csv', 512 * 1024),
          fileModifiedTwoMinutesAgo('file2.csv', 512 * 1024),
          fileModifiedTwoMinutesAgo('file3.csv', 100)
        ];
        sftpClient.list.mock.mockImplementation(async () => (sftpClient.list.mock.callCount() === 0 ? files : []));

        await southWithLimit.directQuery(southWithLimit.connectorConfiguration.items);

        assert.strictEqual(sftpClient.fastGet.mock.calls.length, 2);
        assert.ok(logIncludes(logger.debug, 'Max size limit (1 MB) reached for item item1, skipping remaining files'));
      });

      it('should properly get file using the persistent client', async () => {
        const addContent = mock.method(south, 'addContent', async () => undefined);

        const fileInfo = { name: 'myFile1', size: 123 } as FileInfo;
        sftpClient.stat.mock.mockImplementation(async () => toStats(fileInfo));
        await south.getFile(fileInfo, configuration.items[0], new PreservedFiles());

        // connect() (from start()) is the only connection ever opened.
        assert.strictEqual(sftpClient.connect.mock.calls.length, 1);
        assert.strictEqual(sftpClient.fastGet.mock.calls.length, 1);
        assert.strictEqual(sftpClient.delete.mock.calls.length, 1);
        assert.strictEqual(sftpClient.end.mock.calls.length, 0);

        assert.deepStrictEqual(addContent.mock.calls[0].arguments[0], {
          type: 'file',
          filePath: path.resolve('cacheFolder', 'tmp', fileInfo.name)
        });
        assert.strictEqual(addContent.mock.calls[0].arguments[1], testData.constants.dates.FAKE_NOW);
        assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], [configuration.items[0]]);
        assert.strictEqual(logger.error.mock.calls.length, 0);

        // The downloaded temp file must be cleaned up once it has been sent raw
        assert.strictEqual(unlink.mock.calls.length, 1);
        assert.deepStrictEqual(unlink.mock.calls[0].arguments[0], path.resolve('cacheFolder', 'tmp', fileInfo.name));

        // Test delete error — logged, not propagated, and the persistent client stays connected.
        sftpClient.delete.mock.mockImplementation(async () => {
          throw new Error('delete error');
        });
        await south.getFile(fileInfo, configuration.items[0], new PreservedFiles());

        assert.ok(
          logIncludes(logger.error, `Error while removing "${configuration.items[0].settings.remoteFolder}/${fileInfo.name}": delete error`)
        );
        assert.strictEqual(addContent.mock.calls.length, 2);
        assert.strictEqual(sftpClient.end.mock.calls.length, 0);
        assert.strictEqual(sftpClient.connect.mock.calls.length, 1);
      });

      it('should log an error but still complete when removing the local temp file fails', async () => {
        const addContent = mock.method(south, 'addContent', async () => undefined);
        unlink.mock.mockImplementation(async () => {
          throw new Error('unlink error');
        });

        const fileInfo = { name: 'myFile1', size: 123 } as FileInfo;
        await south.getFile(fileInfo, configuration.items[0], new PreservedFiles());

        assert.strictEqual(addContent.mock.calls.length, 1);
        assert.ok(
          logger.error.mock.calls.some(c =>
            (c.arguments[1] as string).includes(
              `Error while removing file "${path.resolve('cacheFolder', 'tmp', fileInfo.name)}": unlink error`
            )
          )
        );
      });

      it('should properly list files using the persistent client', async () => {
        const fileInfo = { name: 'myFile' } as FileInfo;
        mock.method(south, 'checkCondition', () => true);
        sftpClient.list.mock.mockImplementation(async (_folder, callback) => {
          if (callback) callback(fileInfo);
          return [fileInfo];
        });

        const result = await south.listFiles(configuration.items[0], new PreservedFiles());

        assert.strictEqual(sftpClient.connect.mock.calls.length, 1);
        assert.strictEqual(sftpClient.end.mock.calls.length, 0);
        assert.deepStrictEqual(result, [fileInfo]);
      });

      it('should write a file in the temp folder whatever the name the server gives', async () => {
        const addContent = mock.method(south, 'addContent', async () => undefined);

        for (const name of ['../../outside.csv', '..\\..\\outside.csv', '..']) {
          sftpClient.fastGet.mock.resetCalls();
          await south.getFile({ name, size: 123 } as FileInfo, configuration.items[0], new PreservedFiles());

          const [remoteFile, localFile] = sftpClient.fastGet.mock.calls[0].arguments;
          assert.strictEqual(remoteFile, `input/${name}`);
          assert.strictEqual(path.dirname(localFile), path.resolve('cacheFolder', 'tmp'));
          assert.ok(!path.basename(localFile).includes('\\'));
        }
        assert.strictEqual(addContent.mock.calls.length, 3);
      });

      it('should forget the preserved files only when they are missing from a complete listing', async () => {
        const stored = ['file.csv', 'other.txt', 'deleted.csv', 'subdir/file.csv', 'subdir/deleted.csv'].map(filename => ({
          filename,
          modifiedTime: 1000
        }));
        southCacheRepository.getItemLastValue.mock.mockImplementation(() => ({
          itemId: 'id1',
          groupId: null,
          queryTime: null,
          trackedInstant: null,
          value: stored
        }));
        utilsExports.checkAge.mock.mockImplementation(() => false);
        const scan = async (recursive: boolean) => {
          const { items } = buildConfiguration({}, { preserveFiles: true, recursive });
          return (await south.directQuery([items[0]])).map(file => file.filename);
        };
        const root = [
          { name: 'file.csv', type: '-' },
          { name: 'other.txt', type: '-' },
          { name: 'subdir', type: 'd' }
        ] as Array<FileInfo>;
        const setListing = (list: (folder: string) => Array<FileInfo>) =>
          sftpClient.list.mock.mockImplementation(async (folder, filter) =>
            list(folder)
              .map(file => ({ ...file }))
              .filter(file => !filter || filter(file))
          );

        setListing(folder => (folder === 'input' ? root : [root[0]]));
        assert.deepStrictEqual(await scan(true), ['file.csv', 'other.txt', 'subdir/file.csv']);
        assert.deepStrictEqual(await scan(false), ['file.csv', 'other.txt', 'subdir/file.csv', 'subdir/deleted.csv']);

        setListing(() => []);
        assert.strictEqual((await scan(true)).length, stored.length);

        // Nothing is returned when a sub-folder cannot be listed, so the stored list does not change
        setListing(folder => {
          if (folder !== 'input') throw new Error('Permission denied');
          return root;
        });
        await assert.rejects(scan(true), /Permission denied/);
      });

      it('should skip a preserved file of a sub-folder when listing files recursively', async () => {
        const southRecursive = await startSouthWith({ preserveFiles: true, recursive: true });
        const dirEntry = { type: 'd', name: 'subdir' } as FileInfo;
        const preservedFile = { type: '-', name: 'file.csv', size: 100, modifyTime: 1000 } as FileInfo;
        sftpClient.list.mock.mockImplementation(async folder => (folder === 'input' ? [dirEntry] : [preservedFile]));
        utilsExports.checkAge.mock.mockImplementation(realUtils.checkAge);

        // The preserved files are stored by their path from the remote folder
        const filesPreserved = new PreservedFiles([{ filename: 'subdir/file.csv', modifiedTime: 1000 }]);
        assert.deepStrictEqual(await southRecursive.listFiles(southRecursive.connectorConfiguration.items[0], filesPreserved), []);
      });

      it('should list files recursively when recursive is true', async () => {
        const southRecursive = await startSouthWith({ recursive: true });
        const dirEntry = { type: 'd', name: 'subdir' } as FileInfo;
        const fileInSubdir = { ...fileModifiedTwoMinutesAgo('file.csv', 100), type: '-' } as FileInfo;
        const fileFailsCondition = { ...fileModifiedTwoMinutesAgo('other.xml', 100), type: '-' } as FileInfo;
        sftpClient.list.mock.mockImplementation(async () =>
          sftpClient.list.mock.callCount() === 0 ? [dirEntry] : [fileInSubdir, fileFailsCondition]
        );

        const result = await southRecursive.listFiles(southRecursive.connectorConfiguration.items[0], new PreservedFiles());

        const listCalls = sftpClient.list.mock.calls;
        assert.ok(listCalls.some(c => c.arguments[0] === 'input'));
        assert.ok(listCalls.some(c => c.arguments[0] === 'input/subdir'));
        assert.strictEqual(result.length, 1);
        assert.strictEqual(result[0].name, 'subdir/file.csv');
        // The preserved files are stored by relative path: the age check must look them up the same way
        assert.ok(utilsExports.checkAge.mock.calls.some(c => c.arguments[1] === 'subdir/file.csv'));
        assert.ok(!utilsExports.checkAge.mock.calls.some(c => c.arguments[1] === 'file.csv'));
      });

      it('should update modifiedTime when file already in filesPreserved', async () => {
        const mtimeMs = new Date('2020-02-02T02:02:02.222Z').getTime();
        const fileInfo = { name: 'myFile1', size: 123, modifyTime: mtimeMs } as FileInfo;
        const filesPreserved = new PreservedFiles([{ filename: 'myFile1', modifiedTime: 0 }]);
        mock.method(south, 'addContent', async () => undefined);

        await south.getFile(fileInfo, configuration.items[1], filesPreserved);

        assert.deepStrictEqual(filesPreserved.toStoredValue(), [{ filename: 'myFile1', modifiedTime: mtimeMs }]);
      });
    });
  });

  describe('with preserve file', () => {
    const configuration = buildConfiguration();
    let addContent: Mock<SouthSftpClass['addContent']>;

    beforeEach(async () => {
      south = createSouth(configuration);
      await south.start();
      addContent = mock.method(south, 'addContent', async () => undefined);
    });

    it('should send the raw file, keep the remote file and clean up the downloaded temp file', async () => {
      const mtimeMs = new Date('2020-02-02T02:02:02.222Z').getTime();
      const fileInfo = { name: 'myFile1', size: 123, modifyTime: mtimeMs } as FileInfo;
      const filesPreserved = new PreservedFiles();

      await south.getFile(fileInfo, configuration.items[1], filesPreserved);

      assert.strictEqual(sftpClient.fastGet.mock.calls.length, 1);
      assert.strictEqual(sftpClient.delete.mock.calls.length, 0);
      assert.deepStrictEqual(filesPreserved.toStoredValue(), [{ filename: 'myFile1', modifiedTime: mtimeMs }]);
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[0], {
        type: 'file',
        filePath: path.resolve('cacheFolder', 'tmp', fileInfo.name)
      });
      assert.strictEqual(addContent.mock.calls[0].arguments[1], testData.constants.dates.FAKE_NOW);
      assert.deepStrictEqual(addContent.mock.calls[0].arguments[2], [configuration.items[1]]);
      assert.strictEqual(unlink.mock.calls.length, 1);
      assert.deepStrictEqual(unlink.mock.calls[0].arguments[0], path.resolve('cacheFolder', 'tmp', fileInfo.name));
      assert.strictEqual(logger.error.mock.calls.length, 0);
      // The persistent client is never closed per-file.
      assert.strictEqual(sftpClient.end.mock.calls.length, 0);
    });
  });

  describe('test connection with private key', () => {
    let configuration: SouthConnectorEntity<SouthSFTPSettings, SouthSFTPItemSettings>;
    let readFile: Mock<() => Promise<string>>;

    beforeEach(() => {
      configuration = buildConfiguration({
        authentication: 'private-key',
        privateKey: 'myPrivateKey',
        passphrase: 'myPassphrase',
        username: '',
        password: undefined
      });
      readFile = mock.fn(async () => ssh2Utils.generateKeyPairSync('ecdsa', { bits: 256 }).private);
      mock.method(fs, 'readFile', readFile);
      south = createSouth(configuration);
    });

    it('should throw an error if connection fails', async () => {
      sftpClient.connect.mock.mockImplementation(async () => {
        throw new Error('connection fails');
      });

      await assert.rejects(
        south.testConnection(),
        new Error(`Access error on "${configuration.settings.host}:${configuration.settings.port}": connection fails`)
      );
    });

    it('should properly test connection', async () => {
      const testResult = await south.testConnection();
      assert.deepStrictEqual(testResult, {
        items: [
          { key: 'Host', value: `${configuration.settings.host}:${configuration.settings.port}` },
          { key: 'Username', value: configuration.settings.username }
        ]
      });
      assert.strictEqual(logger.error.mock.calls.length, 0);
      assert.strictEqual(encryptionService.decryptText.mock.calls.length, 1);
      assert.strictEqual(readFile.mock.calls.length, 1);
      // The host key is verified with a private key authentication too
      const { hostVerifier, authHandler } = sftpClient.connect.mock.calls[0].arguments[0];
      assert.strictEqual((hostVerifier as HostVerifier)(sshHostKey('ssh-ed25519')), false);
      // The key is given parsed, to never sign with SHA-1 (see toSha2OnlyKey)
      const [publicKey] = authHandler as Array<PublicKeyAuthMethod>;
      assert.deepStrictEqual([publicKey.type, (publicKey.key as ParsedKey).type], ['publickey', 'ecdsa-sha2-nistp256']);
      assert.strictEqual(south.isServerNotTrusted(), true);
      // testConnection() always closes its own local client.
      assert.strictEqual(sftpClient.end.mock.calls.length, 1);

      // Without passphrase — no decryptText call
      configuration.settings.passphrase = '';
      await south.testConnection();
      assert.strictEqual(encryptionService.decryptText.mock.calls.length, 1);
      assert.strictEqual(readFile.mock.calls.length, 2);
    });

    it('should test item', async () => {
      sftpClient.list.mock.mockImplementation(async (_folder, callback) => {
        mock.timers.tick(25);
        const fileInfo = { name: 'file.csv', modifyTime: DateTime.now().toMillis() } as FileInfo;
        if (callback) callback(fileInfo);
        return [fileInfo];
      });

      const result = await south.testItem(configuration.items[0], testData.south.itemTestingSettings);

      assert.deepStrictEqual(result, {
        result: {
          type: 'record-list',
          content: [
            {
              pointId: configuration.items[0].name,
              timestamp: DateTime.fromMillis(DateTime.fromISO(testData.constants.dates.FAKE_NOW).toMillis() + 25)
                .toUTC()
                .toISO(),
              value: 'file.csv'
            }
          ]
        },
        connectionDuration: 0,
        queryDuration: 25
      });
    });

    it('should test item with the content of the most recent matching file to transform', async () => {
      sftpClient.list.mock.mockImplementation(async () => [
        { name: 'old.csv', modifyTime: 1000 } as FileInfo,
        { name: 'recent.csv', modifyTime: 2000, size: 3 } as FileInfo
      ]);
      sftpClient.createReadStream.mock.mockImplementation((() => Readable.from([Buffer.from('a;b')])) as never);

      const result = await south.testItem(configuration.items[0], {
        ...testData.south.itemTestingSettings,
        transformer: { transformerId: 'transformerId', options: {} }
      });

      assert.deepStrictEqual(result.result, { type: 'file', filePath: 'recent.csv', filename: 'recent.csv', content: 'a;b' });
      assert.strictEqual(result.truncated, undefined);
      assert.strictEqual(
        sftpClient.createReadStream.mock.calls[0].arguments[0],
        `${configuration.items[0].settings.remoteFolder}/recent.csv`
      );
    });

    it('should test item with the start of a large file to transform, and stop reading it', async () => {
      const size = 3 * realUtils.MAX_DISPLAYED_FILE_SIZE;
      sftpClient.list.mock.mockImplementation(async () => [{ name: 'large.csv', modifyTime: 2000, size } as FileInfo]);
      const stream = Readable.from(
        (function* () {
          for (let read = 0; read < size; read += 64 * 1024) {
            yield Buffer.alloc(64 * 1024, 'a');
          }
        })()
      );
      sftpClient.createReadStream.mock.mockImplementation((() => stream) as never);

      const result = await south.testItem(configuration.items[0], {
        ...testData.south.itemTestingSettings,
        transformer: { transformerId: 'transformerId', options: {} }
      });

      assert.ok(result.result.type === 'file');
      assert.strictEqual(result.result.content, 'a'.repeat(realUtils.MAX_DISPLAYED_FILE_SIZE));
      assert.deepStrictEqual(result.truncated, { size: realUtils.MAX_DISPLAYED_FILE_SIZE, totalSize: size });
      assert.strictEqual(stream.destroyed, true);
    });

    it('should throw when no file matches to transform', async () => {
      sftpClient.list.mock.mockImplementation(async () => []);

      await assert.rejects(
        south.testItem(configuration.items[0], {
          ...testData.south.itemTestingSettings,
          transformer: { transformerId: 'transformerId', options: {} }
        }),
        /No file matching .* to transform/
      );
    });

    it('should test item and throw error', async () => {
      const error = new Error('Could not list files');
      sftpClient.list.mock.mockImplementation(async () => {
        throw error;
      });

      await assert.rejects(south.testItem(configuration.items[0], testData.south.itemTestingSettings), error);
    });
  });
});
