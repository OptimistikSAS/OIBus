import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Writable } from 'node:stream';
import tls from 'node:tls';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import { type Client as FTPClient, FileInfo, FileType } from 'basic-ftp';
import { DateTime } from 'luxon';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type { SouthFTPItemSettings, SouthFTPSettings, SouthItemSettings } from '../../../shared/model/connector/south-settings.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import FileNotKeptError from '../../engine/file-not-kept-error';
import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import { PreservedFiles } from '../../service/preserved-files';
import type * as Utils from '../../service/utils';
import type { TlsTrust } from '../../service/utils-tls';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { createTestCertificate } from '../../tests/utils/certificate-utils';
import testData from '../../tests/utils/test-data';
import { createMock, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type SouthFtpClass from './south-ftp';

const nodeRequire = require;

const buildItem = (id: string, settings: Partial<SouthFTPItemSettings>): SouthConnectorItemEntity<SouthFTPItemSettings> => ({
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
  settings: Partial<SouthFTPSettings> = {},
  itemSettings: Partial<SouthFTPItemSettings> = {}
): SouthConnectorEntity<SouthFTPSettings, SouthFTPItemSettings> => ({
  id: 'southId',
  name: 'south',
  type: 'ftp',
  description: 'my test connector',
  enabled: true,
  settings: {
    host: '127.0.0.1',
    port: 21,
    encryption: 'none',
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

// A basic-ftp file entry of 100 bytes modified two minutes ago, unless overridden
const createFileInfo = (name: string, overrides: Partial<Pick<FileInfo, 'type' | 'size' | 'modifiedAt'>> = {}): FileInfo =>
  Object.assign(new FileInfo(name), {
    type: FileType.File,
    size: 100,
    modifiedAt: new Date(DateTime.now().minus({ minutes: 2 }).toMillis()),
    ...overrides
  });

// The answer of the server to a successful command
const DONE = { code: 250, message: 'done' };

// Some log calls are `logger.debug/error(logCtx, message)` (structured context first) and others
// are plain `logger.debug/error(message)` — this checks either shape without caring which.
const logIncludes = (mockFn: { mock: { calls: Array<{ arguments: Array<unknown> }> } }, text: string): boolean =>
  mockFn.mock.calls.some(c => c.arguments.some(arg => typeof arg === 'string' && arg.includes(text)));

describe('SouthFTP', () => {
  let SouthFtp: typeof SouthFtpClass;
  let south: SouthFtpClass;

  let logger: PinoLogger;
  let addContentCallback: Mock<
    (southId: string, data: OIBusContent, queryTime: string, items: Array<SouthConnectorItemEntity<SouthItemSettings>>) => Promise<void>
  >;
  let southCacheRepository: Mocked<SouthCacheRepository>;
  let certificateService: Mocked<CertificateService>;
  let ftpClient: Mocked<FTPClient>;
  let ftpClientConstructor: Mock<() => FTPClient>;
  let decryptText: Mock<(text?: string | null) => string>;
  let unlink: Mock<typeof fs.unlink>;

  const ftpExports: Record<string, unknown> = { __esModule: true, Client: undefined };
  const encryptionExports: Record<string, unknown> = { __esModule: true };

  const realUtils: typeof Utils = nodeRequire('../../service/utils');
  const createUtilsMocks = () => ({
    checkAge: mock.fn((..._args: Parameters<typeof Utils.checkAge>) => true),
    workUnitLogCtx: mock.fn(realUtils.workUnitLogCtx)
  });
  const utilsExports = { ...realUtils, ...createUtilsMocks() };

  const configuration = buildConfiguration();

  before(() => {
    mockModule(nodeRequire, 'basic-ftp', ftpExports);
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, '../../service/encryption.service', encryptionExports);
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    // the real utils-ftp, with the mocked FTP client
    reloadModule(nodeRequire, '../../service/utils-ftp');
    SouthFtp = reloadModule<{ default: typeof SouthFtpClass }>(nodeRequire, './south-ftp').default;
  });

  beforeEach(() => {
    logger = new PinoLogger();
    addContentCallback = mock.fn(async () => undefined);
    southCacheRepository = createMock<SouthCacheRepository>();
    certificateService = createMock<CertificateService>({ getRevocationList: () => [] });
    ftpClient = createMock<FTPClient>({ list: async () => [], size: async () => 100, lastMod: async () => new Date(1000), closed: false });
    ftpClientConstructor = mock.fn(function () {
      return ftpClient;
    });
    ftpExports.Client = ftpClientConstructor;
    decryptText = mock.fn(() => 'decrypted-password');
    encryptionExports.encryptionService = { decryptText };
    Object.assign(utilsExports, createUtilsMocks());
    mock.method(fs, 'mkdir', async () => undefined);
    unlink = mock.method(fs, 'unlink', async () => undefined);
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });

    south = createSouth(configuration);
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  const createSouth = (southConfiguration: SouthConnectorEntity<SouthFTPSettings, SouthFTPItemSettings>) =>
    new SouthFtp(southConfiguration, addContentCallback, southCacheRepository, 'cacheFolder', certificateService);

  // basic-ftp exposes `closed` as a read-only getter: the mock stores it as a plain property
  const setClientClosed = (closed: boolean) => Object.assign(ftpClient, { closed });

  describe('connect / disconnect / reconnect', () => {
    it('should properly connect and establish a persistent client', async () => {
      await south.connect();

      assert.strictEqual(ftpClientConstructor.mock.calls.length, 1);
      assert.strictEqual(ftpClient.access.mock.calls.length, 1);
      assert.deepStrictEqual(ftpClient.access.mock.calls[0].arguments[0], {
        host: '127.0.0.1',
        port: 21,
        user: 'user',
        password: 'decrypted-password',
        secure: false
      });
      assert.strictEqual(south['client'], ftpClient);
      assert.ok(logIncludes(logger.debug, 'Connecting to FTP server 127.0.0.1:21'));
      assert.ok(logIncludes(logger.info, 'Connected to FTP server 127.0.0.1:21'));
    });

    it('should reuse the same persistent client across multiple listFiles/getFile calls', async () => {
      await south.connect();
      const fileInfo = createFileInfo('test.csv');
      ftpClient.list.mock.mockImplementation(async () => [fileInfo]);

      await south.listFiles(configuration.items[0], new PreservedFiles());
      await south.getFile(fileInfo, configuration.items[0], new PreservedFiles());
      await south.listFiles(configuration.items[0], new PreservedFiles());

      // Only the connect() call created a client — listFiles/getFile reused it.
      assert.strictEqual(ftpClientConstructor.mock.calls.length, 1);
      assert.strictEqual(ftpClient.access.mock.calls.length, 1);
      assert.strictEqual(ftpClient.close.mock.calls.length, 0);
    });

    it('should schedule a reconnect when connect() fails', async () => {
      ftpClient.access.mock.mockImplementationOnce(async () => {
        throw new Error('connect error');
      });

      await south.connect();

      assert.strictEqual(south['client'], null);
      assert.ok(logIncludes(logger.error, 'Error while connecting to FTP server 127.0.0.1:21: connect error'));

      mock.timers.tick(configuration.settings.retryInterval);
      // Let the scheduled connect() (which is async) run to completion.
      await Promise.resolve();
      await Promise.resolve();

      assert.strictEqual(ftpClientConstructor.mock.calls.length, 2);
    });

    it('should not schedule a reconnect on connect error when disconnecting is true', async () => {
      // Mock disconnect() so the real implementation's own disconnecting=false reset at the end
      // doesn't mask what we're testing here (mirrors south-modbus.spec.ts's equivalent test).
      const disconnect = mock.method(south, 'disconnect', async () => undefined);
      south['disconnecting'] = true;
      ftpClient.access.mock.mockImplementation(async () => {
        throw new Error('connect error');
      });

      await south.connect();

      assert.strictEqual(disconnect.mock.calls.length, 1);
      mock.timers.tick(configuration.settings.retryInterval);
      assert.strictEqual(ftpClientConstructor.mock.calls.length, 1);
    });

    it('should properly disconnect an active client', async () => {
      await south.connect();

      await south.disconnect();

      assert.strictEqual(ftpClient.close.mock.calls.length, 1);
      assert.strictEqual(south['client'], null);
      assert.ok(logIncludes(logger.info, 'Disconnected from FTP server 127.0.0.1:21'));
    });

    it('should properly disconnect without an active client', async () => {
      await south.disconnect();
      // Nothing should throw, and close() must not be called since there was no client.
      assert.strictEqual(ftpClient.close.mock.calls.length, 0);
    });

    it('should clear a pending reconnect timeout on disconnect', async () => {
      south['reconnectTimeout'] = setTimeout(() => null, 1000);

      await south.disconnect();

      assert.strictEqual(south['reconnectTimeout'], null);
    });

    it('should treat a listFiles failure as a lost connection and reconnect when the client reports itself closed', async () => {
      await south.connect();
      // basic-ftp closes the client automatically on a timeout/connection-level error — simulate
      // that real contract, not just an arbitrary thrown message.
      ftpClient.list.mock.mockImplementationOnce(async () => {
        setClientClosed(true);
        throw new Error('Client is closed because of a timeout');
      });

      await assert.rejects(south.directQuery([configuration.items[0]]), new Error('Client is closed because of a timeout'));

      // The connection is torn down and a reconnect scheduled.
      assert.strictEqual(south['client'], null);
      assert.strictEqual(ftpClient.close.mock.calls.length, 1);

      setClientClosed(false);
      mock.timers.tick(configuration.settings.retryInterval);
      await Promise.resolve();
      await Promise.resolve();

      assert.strictEqual(ftpClientConstructor.mock.calls.length, 2);
    });

    it('should not disconnect or reconnect when a listFiles failure leaves the client open', async () => {
      await south.connect();
      // An ordinary command failure (e.g. a permission-denied on one file) does not close the
      // client in basic-ftp — the connection is still fine, so nothing should be torn down.
      ftpClient.list.mock.mockImplementation(async () => {
        throw new Error('550 Permission denied');
      });

      await assert.rejects(south.directQuery([configuration.items[0]]), new Error('550 Permission denied'));

      assert.notStrictEqual(south['client'], null);
      assert.strictEqual(ftpClient.close.mock.calls.length, 0);
      mock.timers.tick(configuration.settings.retryInterval);
      assert.strictEqual(ftpClientConstructor.mock.calls.length, 1);
    });

    it('should not reconnect after a lost-connection directQuery failure while disconnecting', async () => {
      await south.connect();
      // Mock disconnect() so the real implementation's own disconnecting=false reset at the end
      // doesn't mask what we're testing here (mirrors south-modbus.spec.ts's equivalent test).
      const disconnect = mock.method(south, 'disconnect', async () => undefined);
      south['disconnecting'] = true;
      ftpClient.list.mock.mockImplementation(async () => {
        setClientClosed(true);
        throw new Error('boom');
      });

      await assert.rejects(south.directQuery([configuration.items[0]]), new Error('boom'));

      assert.strictEqual(disconnect.mock.calls.length, 1);
      mock.timers.tick(configuration.settings.retryInterval);
      assert.strictEqual(ftpClientConstructor.mock.calls.length, 1);
    });

    it('should leave the connection opened since when a query stop() did not wait for fails', async () => {
      const disconnect = mock.method(south, 'disconnect', async () => undefined);
      await assert.rejects(
        south['runContext'].run({ items: [configuration.items[0]], cancelled: true, abandoned: true }, () =>
          south.directQuery([configuration.items[0]])
        )
      );
      assert.strictEqual(disconnect.mock.calls.length, 0);
      assert.strictEqual(south['reconnectTimeout'], null);
    });

    it('should throw from listFiles when the client is not connected', async () => {
      // No connect() call — this.client stays null.
      await assert.rejects(south.listFiles(configuration.items[0], new PreservedFiles()), new Error('FTP client is not connected'));
      assert.strictEqual(ftpClient.list.mock.calls.length, 0);
    });

    it('should throw from listFiles when the client reports itself as closed', async () => {
      await south.connect();
      setClientClosed(true);

      await assert.rejects(south.listFiles(configuration.items[0], new PreservedFiles()), new Error('FTP client is not connected'));
      assert.strictEqual(ftpClient.list.mock.calls.length, 0);
    });

    it('should throw from getFile when the client is not connected', async () => {
      const fileInfo = createFileInfo('test.csv', { modifiedAt: new Date() });
      await assert.rejects(south.getFile(fileInfo, configuration.items[0], new PreservedFiles()), new Error('FTP client is not connected'));
      assert.strictEqual(ftpClient.downloadTo.mock.calls.length, 0);
    });
  });

  describe('testConnection / testItem isolation', () => {
    it('should never touch the persistent client in testConnection', async () => {
      const persistentClient = createMock<FTPClient>();
      south['client'] = persistentClient;
      const disconnectSpy = mock.method(south, 'disconnect');

      await south.testConnection();

      assert.strictEqual(south['client'], persistentClient);
      assert.strictEqual(disconnectSpy.mock.calls.length, 0);
      // testConnection() opened and closed its own local client.
      assert.strictEqual(ftpClientConstructor.mock.calls.length, 1);
      assert.strictEqual(ftpClient.close.mock.calls.length, 1);
    });

    it('should never touch the persistent client in testItem', async () => {
      const persistentClient = createMock<FTPClient>();
      south['client'] = persistentClient;
      const disconnectSpy = mock.method(south, 'disconnect');
      ftpClient.list.mock.mockImplementation(async () => [createFileInfo('test.csv')]);

      const result = await south.testItem(configuration.items[0], { history: undefined });

      assert.strictEqual(south['client'], persistentClient);
      assert.strictEqual(disconnectSpy.mock.calls.length, 0);
      assert.strictEqual(ftpClientConstructor.mock.calls.length, 1);
      assert.strictEqual(ftpClient.close.mock.calls.length, 1);
      assert.strictEqual(result.result.type, 'record-list');
    });

    it('should test connection', async () => {
      const testResult = await south.testConnection();

      assert.deepStrictEqual(ftpClient.access.mock.calls[0].arguments[0], {
        host: '127.0.0.1',
        port: 21,
        user: 'user',
        password: 'decrypted-password',
        secure: false
      });
      assert.strictEqual(ftpClient.close.mock.calls.length, 1);
      assert.deepStrictEqual(testResult, {
        items: [
          { key: 'Host', value: `${configuration.settings.host}:${configuration.settings.port}` },
          { key: 'Encryption', value: 'None' },
          { key: 'Username', value: configuration.settings.username }
        ]
      });
    });

    it('should test connection with error', async () => {
      ftpClient.access.mock.mockImplementation(async () => {
        throw new Error('Connection failed');
      });

      await assert.rejects(south.testConnection(), new Error('Access error on "127.0.0.1:21": Connection failed'));
      // The local test client is still closed even though access() failed.
      assert.strictEqual(ftpClient.close.mock.calls.length, 1);
    });

    it('should test item and separately measure connection and query duration', async () => {
      const fileInfo = createFileInfo('test.csv');
      ftpClient.access.mock.mockImplementation(async () => {
        mock.timers.tick(15);
        return { code: 220, message: 'connected' };
      });
      ftpClient.list.mock.mockImplementation(async () => {
        mock.timers.tick(25);
        return [fileInfo];
      });

      const result = await south.testItem(configuration.items[0], { history: undefined });

      assert.ok(result.result.type === 'record-list');
      const content = result.result.content;
      assert.strictEqual(content.length, 1);
      assert.strictEqual(content[0].pointId, 'item1');
      assert.ok(typeof content[0].timestamp === 'string');
      assert.strictEqual(content[0].value, 'test.csv');
      assert.strictEqual(result.connectionDuration, 15);
      assert.strictEqual(result.queryDuration, 25);
    });

    it('should test item with file without modifiedAt date', async () => {
      ftpClient.list.mock.mockImplementation(async () => [createFileInfo('test.csv', { modifiedAt: undefined })]);

      const result = await south.testItem(configuration.items[0], { history: undefined });

      assert.ok(result.result.type === 'record-list');
      assert.strictEqual(result.result.content.length, 1);
    });

    it('should test item with the content of the most recent matching file to transform', async () => {
      ftpClient.list.mock.mockImplementation(async () => [
        createFileInfo('old.csv', { modifiedAt: new Date(DateTime.now().minus({ minutes: 5 }).toMillis()) }),
        createFileInfo('recent.csv'),
        createFileInfo('undated.csv', { modifiedAt: undefined })
      ]);
      ftpClient.downloadTo.mock.mockImplementation(async (destination: string | Writable) => {
        // basic-ftp ends the destination once the file is downloaded
        (destination as Writable).end(Buffer.from('a;b'));
        return { code: 226, message: 'done' };
      });

      const result = await south.testItem(configuration.items[0], {
        history: undefined,
        transformer: { transformerId: 'transformerId', options: {} }
      });

      assert.deepStrictEqual(result.result, { type: 'file', filePath: 'recent.csv', filename: 'recent.csv', content: 'a;b' });
      assert.strictEqual(ftpClient.downloadTo.mock.calls[0].arguments[1], 'input/recent.csv');
      assert.strictEqual(ftpClient.close.mock.calls.length, 1);
    });

    it('should test item with the start of a large file to transform, and stop its download', async () => {
      const size = 3 * realUtils.MAX_DISPLAYED_FILE_SIZE;
      ftpClient.list.mock.mockImplementation(async () => [createFileInfo('large.csv', { size })]);
      let destination: Writable | undefined;
      ftpClient.downloadTo.mock.mockImplementation(async (writable: string | Writable) => {
        destination = writable as Writable;
        // Written until the destination is destroyed, which fails the download, as basic-ftp does
        for (let written = 0; written < size && !destination.destroyed; written += 64 * 1024) {
          if (!destination.write(Buffer.alloc(64 * 1024, 'a'))) {
            await new Promise(resolve => {
              destination!.once('drain', resolve);
              destination!.once('close', resolve);
            });
          }
        }
        throw new Error('Premature close');
      });

      const result = await south.testItem(configuration.items[0], {
        history: undefined,
        transformer: { transformerId: 'transformerId', options: {} }
      });

      assert.deepStrictEqual(result.result, {
        type: 'file',
        filePath: 'large.csv',
        filename: 'large.csv',
        content: 'a'.repeat(realUtils.MAX_DISPLAYED_FILE_SIZE)
      });
      assert.deepStrictEqual(result.truncated, { size: realUtils.MAX_DISPLAYED_FILE_SIZE, totalSize: size });
      assert.strictEqual(destination!.destroyed, true);
      assert.strictEqual(ftpClient.close.mock.calls.length, 1);
    });

    it('should fail the test of an item when the download of a small file to transform fails', async () => {
      ftpClient.list.mock.mockImplementation(async () => [createFileInfo('recent.csv')]);
      ftpClient.downloadTo.mock.mockImplementation(async (destination: string | Writable) => {
        (destination as Writable).end(Buffer.from('a;'));
        throw new Error('connection lost');
      });

      await assert.rejects(
        south.testItem(configuration.items[0], { history: undefined, transformer: { transformerId: 'transformerId', options: {} } }),
        new Error('connection lost')
      );
      assert.strictEqual(ftpClient.close.mock.calls.length, 1);
    });

    it('should throw when no file matches to transform', async () => {
      ftpClient.list.mock.mockImplementation(async () => []);

      await assert.rejects(
        south.testItem(configuration.items[0], { history: undefined, transformer: { transformerId: 'transformerId', options: {} } }),
        /No file matching ".*\.csv" in "input" to transform/
      );
      assert.strictEqual(ftpClient.close.mock.calls.length, 1);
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
        createFileInfo('a.csv', { modifiedAt: new Date(1000) }),
        createFileInfo('b.csv', { modifiedAt: new Date(2000) })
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
      ftpClient.downloadTo.mock.mockImplementation(async () => {
        record('download');
        return DONE;
      });
      ftpClient.remove.mock.mockImplementation(async () => {
        record('remove');
        return DONE;
      });
      mock.method(south, 'addContent', async () => record('add'));
      const file = createFileInfo('a.csv');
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
    const createFile = (name: string, modifiedTime: number) => createFileInfo(name, { modifiedAt: new Date(modifiedTime) });
    let storedValue: unknown;

    // Same as a scan of the connector, which stores the returned value if the query does not fail
    const scan = async (files: Array<FileInfo>) => {
      mock.method(south, 'listFiles', async (_item: unknown, filesPreserved: PreservedFiles) => {
        files.forEach(file => filesPreserved.markAsListed(file.name));
        return files;
      });
      storedValue = JSON.parse(JSON.stringify(await south.directQuery([item])));
      return storedValue;
    };
    const failRemoval = () => {
      ftpClient.remove.mock.mockImplementation(async () => {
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
      assert.strictEqual(ftpClient.remove.mock.calls.length, 0);
      // The downloaded copy is not left in the temporary folder
      assert.strictEqual(unlink.mock.calls.length, 1);

      assert.deepStrictEqual(await scan([createFile('a.csv', 1000)]), []);
      assert.strictEqual(ftpClient.remove.mock.calls.length, 1);
    });

    it('should not send again a file which could not be removed, and only retry to remove it', async () => {
      failRemoval();
      await scan([createFile('a.csv', 1000)]);
      await scan([createFile('a.csv', 1000)]);
      assert.strictEqual(ftpClient.remove.mock.calls.length, 2);
      assert.strictEqual(ftpClient.downloadTo.mock.calls.length, 1);
      assert.strictEqual(addContentCallback.mock.calls.length, 1);

      ftpClient.remove.mock.mockImplementation(async () => DONE);
      assert.deepStrictEqual(await scan([createFile('a.csv', 1000)]), []);
      assert.strictEqual(ftpClient.remove.mock.calls.length, 3);
      assert.strictEqual(addContentCallback.mock.calls.length, 1);
    });

    it('should send again a file which could not be removed once it has changed', async () => {
      failRemoval();
      await scan([createFile('a.csv', 1000)]);
      await scan([createFile('a.csv', 2000)]);
      await scan([createFile('a.csv', 2000)]);
      assert.strictEqual(addContentCallback.mock.calls.length, 2);
    });

    it('should not remove a file which has changed since its download', async () => {
      const changes = [
        () => ftpClient.size.mock.mockImplementation(async () => 101),
        () => ftpClient.lastMod.mock.mockImplementation(async () => new Date(2000))
      ];
      for (const [index, change] of changes.entries()) {
        ftpClient.size.mock.mockImplementation(async () => 100);
        ftpClient.lastMod.mock.mockImplementation(async () => new Date(1000));
        addContentCallback.mock.mockImplementationOnce(async () => change(), addContentCallback.mock.callCount());
        assert.deepStrictEqual(await scan([createFile('a.csv', 1000)]), []);
        assert.strictEqual(ftpClient.remove.mock.calls.length, index);
        await scan([createFile('a.csv', 2000)]);
        assert.strictEqual(ftpClient.remove.mock.calls.length, index + 1);
      }
      assert.strictEqual(addContentCallback.mock.calls.length, 4);
    });

    it('should remove a file when the server does not give its size and date', async () => {
      const notSupported = async () => {
        throw new Error('502 Command not implemented');
      };
      ftpClient.size.mock.mockImplementation(notSupported);
      ftpClient.lastMod.mock.mockImplementation(notSupported);
      await scan([createFile('a.csv', 1000)]);
      assert.strictEqual(ftpClient.remove.mock.calls.length, 1);
    });

    it('should remove the files already sent before downloading the others', async () => {
      storedValue = [{ filename: 'b.csv', modifiedTime: 1000, unremovedSize: 100 }];
      const steps: Array<string> = [];
      ftpClient.downloadTo.mock.mockImplementation(async (_destination, remote) => {
        steps.push(`download ${remote}`);
        return DONE;
      });
      ftpClient.remove.mock.mockImplementation(async remote => {
        steps.push(`remove ${remote}`);
        return DONE;
      });
      await scan([createFile('a.csv', 1000), createFile('b.csv', 1000)]);
      assert.deepStrictEqual(steps, ['remove input/b.csv', 'download input/a.csv', 'remove input/a.csv']);
    });

    it('should skip the folders, which cannot be downloaded, and send the files and links listed after them', async () => {
      ftpClient.list.mock.mockImplementation(async () => [
        createFileInfo('folder.csv', { type: FileType.Directory }),
        createFileInfo('link.csv', { type: FileType.SymbolicLink, modifiedAt: new Date(1000) }),
        createFileInfo('a.csv', { modifiedAt: new Date(1000) })
      ]);
      assert.deepStrictEqual(await south.directQuery([item]), []);
      assert.deepStrictEqual(
        ftpClient.remove.mock.calls.map(call => call.arguments[0]),
        ['input/link.csv', 'input/a.csv']
      );
      assert.ok(logIncludes(logger.debug, 'Skipping "folder.csv"'));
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
        throw new FileNotKeptError('a.csv', 'EACCES');
      });
      await south.directQuery([limitedItem]);
      assert.strictEqual(addContentCallback.mock.calls.length, 2);
      assert.deepStrictEqual(
        ftpClient.remove.mock.calls.map(call => call.arguments[0]),
        ['input/b.csv']
      );
      assert.strictEqual(logger.error.mock.calls.length, 1);
    });

    it('should remember the files already sent when the next one fails', async () => {
      failRemoval();
      ftpClient.downloadTo.mock.mockImplementation(async (_destination, remote) => {
        if (remote === 'input/b.csv') throw new Error('download error');
        return DONE;
      });
      const files = [createFile('a.csv', 1000), createFile('b.csv', 1000)];
      for (let i = 0; i < 2; i++) {
        await assert.rejects(scan(files), /download error/);
      }
      assert.strictEqual(addContentCallback.mock.calls.length, 1);
    });

    it('should send again a file which has no date, since its changes cannot be detected', async () => {
      failRemoval();
      const undatedFile = createFileInfo('a.csv', { modifiedAt: undefined });
      assert.deepStrictEqual(await scan([undatedFile]), []);
      await scan([undatedFile]);
      assert.strictEqual(addContentCallback.mock.calls.length, 2);
    });
  });

  describe('with a connected client', () => {
    beforeEach(async () => {
      await south.start();
    });

    // A started connector with the given connector settings and the given settings on all its items
    const startSouthWith = async (settings: Partial<SouthFTPSettings>, itemSettings: Partial<SouthFTPItemSettings> = {}) => {
      const otherSouth = createSouth(buildConfiguration(settings, itemSettings));
      await otherSouth.start();
      return otherSouth;
    };

    it('should properly start', () => {
      assert.ok(logIncludes(logger.debug, 'enabled'));
    });

    it('should list files', async () => {
      const fileInfo = createFileInfo('test.csv');
      ftpClient.list.mock.mockImplementation(async () => [fileInfo]);

      const files = await south.listFiles(configuration.items[0], new PreservedFiles());

      assert.deepStrictEqual(files, [fileInfo]);
      assert.deepStrictEqual(ftpClient.list.mock.calls[0].arguments[0], 'input');
    });

    it('should filter files by regex', async () => {
      const fileInfo1 = createFileInfo('test.csv');
      const fileInfo2 = createFileInfo('test.txt');
      ftpClient.list.mock.mockImplementation(async () => [fileInfo1, fileInfo2]);

      const files = await south.listFiles(configuration.items[0], new PreservedFiles()); // regex: '.*.csv'

      assert.deepStrictEqual(files, [fileInfo1]);
    });

    it('should get file', async () => {
      const item = configuration.items[0]; // preserveFiles: false
      await south.getFile(createFileInfo('test.csv'), item, new PreservedFiles());

      assert.deepStrictEqual(ftpClient.downloadTo.mock.calls[0].arguments[0], path.resolve('cacheFolder', 'tmp', 'test.csv'));
      assert.deepStrictEqual(ftpClient.downloadTo.mock.calls[0].arguments[1], 'input/test.csv');
      assert.deepStrictEqual(ftpClient.remove.mock.calls[0].arguments[0], 'input/test.csv');
      assert.strictEqual(addContentCallback.mock.calls[0].arguments[0], 'southId');
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], {
        type: 'file',
        filePath: path.resolve('cacheFolder', 'tmp', 'test.csv')
      });
      assert.strictEqual(addContentCallback.mock.calls[0].arguments[2], testData.constants.dates.FAKE_NOW);
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[3], [item]);
      // The downloaded temp file is removed once sent
      assert.strictEqual(unlink.mock.calls.length, 1);
      assert.deepStrictEqual(unlink.mock.calls[0].arguments[0], path.resolve('cacheFolder', 'tmp', 'test.csv'));
      // getFile() no longer closes the persistent client after each file.
      assert.strictEqual(ftpClient.close.mock.calls.length, 0);
    });

    it('should write a file in the temp folder whatever the name the server gives', async () => {
      for (const name of ['../../outside.csv', '..\\..\\outside.csv', '..']) {
        ftpClient.downloadTo.mock.resetCalls();
        await south.getFile(createFileInfo(name), configuration.items[0], new PreservedFiles());

        const [localFile, remoteFile] = ftpClient.downloadTo.mock.calls[0].arguments;
        assert.ok(typeof localFile === 'string');
        assert.strictEqual(path.dirname(localFile), path.resolve('cacheFolder', 'tmp'));
        assert.ok(!path.basename(localFile).includes('\\'));
        assert.strictEqual(remoteFile, `input/${name}`);
      }
    });

    it('should preserve files when configured', async () => {
      southCacheRepository.getItemLastValue.mock.mockImplementation(() => null);

      await south.getFile(createFileInfo('test.log'), configuration.items[1], new PreservedFiles()); // preserveFiles: true

      assert.strictEqual(ftpClient.remove.mock.calls.length, 0);
    });

    it('should update modifiedTime when file already in filesPreserved', async () => {
      const filesPreserved = new PreservedFiles([{ filename: 'test.log', modifiedTime: 0 }]);

      await south.getFile(createFileInfo('test.log'), configuration.items[1], filesPreserved); // preserveFiles: true

      assert.strictEqual(filesPreserved.toStoredValue().length, 1);
      assert.ok(filesPreserved.toStoredValue()[0].modifiedTime > 0);
    });

    it('should handle file removal error', async () => {
      ftpClient.remove.mock.mockImplementation(async () => {
        throw new Error('Remove failed');
      });

      const item = configuration.items[0];
      await south.getFile(createFileInfo('test.csv'), item, new PreservedFiles());

      assert.deepStrictEqual(ftpClient.remove.mock.calls[0].arguments[0], 'input/test.csv');
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], {
        type: 'file',
        filePath: path.resolve('cacheFolder', 'tmp', 'test.csv')
      });
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[3], [item]);
    });

    it('should ask the server the modification time of the files matching the regex when the listing does not tell it', async () => {
      const modifiedAt = new Date(DateTime.now().minus({ days: 3 }).toMillis());
      const withoutTime = createFileInfo('test.csv', { modifiedAt: undefined });
      const withTime = createFileInfo('other.csv');
      const notMatching = createFileInfo('test.xml', { modifiedAt: undefined });
      const folder = createFileInfo('archive', { type: FileType.Directory, modifiedAt: undefined });
      ftpClient.list.mock.mockImplementation(async () => [withoutTime, withTime, notMatching, folder]);
      ftpClient.lastMod.mock.mockImplementation(async () => modifiedAt);

      const files = await south.listFiles(configuration.items[0], new PreservedFiles()); // regex: '.*.csv'

      assert.deepStrictEqual(
        ftpClient.lastMod.mock.calls.map(call => call.arguments[0]),
        ['input/test.csv']
      );
      assert.deepStrictEqual(files, [withoutTime, withTime]);
      assert.strictEqual(withoutTime.modifiedAt, modifiedAt);
      assert.strictEqual(utilsExports.checkAge.mock.calls[0].arguments[2], modifiedAt.getTime());
    });

    it('should keep the modification time unknown when the server does not answer MDTM', async () => {
      const withoutTime = createFileInfo('test.csv', { modifiedAt: undefined });
      ftpClient.list.mock.mockImplementation(async () => [withoutTime]);
      ftpClient.lastMod.mock.mockImplementation(async () => {
        throw new Error('502 Command not implemented');
      });

      await south.listFiles(configuration.items[0], new PreservedFiles());

      assert.strictEqual(withoutTime.modifiedAt, undefined);
      assert.ok(logIncludes(logger.debug, 'Modification time of "input/test.csv" unknown: 502 Command not implemented'));
    });

    it('should ask the server the modification time of the files of the sub-folders', async () => {
      const southRecursive = await startSouthWith({}, { recursive: true });
      const modifiedAt = new Date(DateTime.now().minus({ days: 3 }).toMillis());
      const dirEntry = createFileInfo('subdir', { type: FileType.Directory, modifiedAt: undefined });
      const fileInSubdir = createFileInfo('file.csv', { modifiedAt: undefined });
      ftpClient.list.mock.mockImplementation(async (remotePath?: string) => (remotePath === 'input' ? [dirEntry] : [fileInSubdir]));
      ftpClient.lastMod.mock.mockImplementation(async () => modifiedAt);

      const result = await southRecursive.listFiles(southRecursive.connectorConfiguration.items[0], new PreservedFiles());

      assert.deepStrictEqual(
        ftpClient.lastMod.mock.calls.map(call => call.arguments[0]),
        ['input/subdir/file.csv']
      );
      assert.strictEqual(result[0].modifiedAt, modifiedAt);
    });

    it('should list files recursively when recursive is true', async () => {
      const southRecursive = await startSouthWith({}, { recursive: true });
      const dirEntry = createFileInfo('subdir', { type: FileType.Directory });
      const fileInSubdir = createFileInfo('file.csv');
      const fileFailsCondition = createFileInfo('other.xml');
      ftpClient.list.mock.mockImplementation(async () =>
        ftpClient.list.mock.callCount() === 0 ? [dirEntry] : [fileInSubdir, fileFailsCondition]
      );

      const result = await southRecursive.listFiles(southRecursive.connectorConfiguration.items[0], new PreservedFiles());

      assert.deepStrictEqual(ftpClient.list.mock.calls[0].arguments[0], 'input');
      assert.deepStrictEqual(ftpClient.list.mock.calls[1].arguments[0], 'input/subdir');
      assert.strictEqual(result.length, 1);
      assert.strictEqual(result[0].name, 'subdir/file.csv');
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
        const items = configuration.items.map(item => ({ ...item, settings: { ...item.settings, preserveFiles: true, recursive } }));
        return (await south.directQuery([items[0]])).map(file => file.filename);
      };
      const setListing = (list: (folder?: string) => Array<FileInfo>) =>
        ftpClient.list.mock.mockImplementation(async folder => list(folder));
      // The connector renames the files of a sub-folder: each listing gives new ones
      const listRoot = () => [
        createFileInfo('file.csv'),
        createFileInfo('other.txt'),
        createFileInfo('subdir', { type: FileType.Directory })
      ];

      setListing(folder => (folder === 'input' ? listRoot() : [createFileInfo('file.csv')]));
      assert.deepStrictEqual(await scan(true), ['file.csv', 'other.txt', 'subdir/file.csv']);
      assert.deepStrictEqual(await scan(false), ['file.csv', 'other.txt', 'subdir/file.csv', 'subdir/deleted.csv']);

      setListing(() => []);
      assert.strictEqual((await scan(true)).length, stored.length);

      // Nothing is returned when a sub-folder cannot be listed, so the stored list does not change
      setListing(folder => {
        if (folder !== 'input') throw new Error('Permission denied');
        return listRoot();
      });
      await assert.rejects(scan(true), /Permission denied/);
    });

    it('should skip a preserved file of a sub-folder when listing files recursively', async () => {
      const southRecursive = await startSouthWith({}, { recursive: true });
      const dirEntry = createFileInfo('subdir', { type: FileType.Directory });
      const preservedFile = createFileInfo('file.log');
      ftpClient.list.mock.mockImplementation(async (remotePath?: string) => (remotePath === 'input' ? [dirEntry] : [preservedFile]));
      // Like the real checkAge: a file already sent and unchanged is filtered out
      utilsExports.checkAge.mock.mockImplementation(
        (_item, filename, modifiedTime, filesPreserved) => filesPreserved.getModifiedTime(filename) !== modifiedTime
      );

      const item = southRecursive.connectorConfiguration.items[1]; // preserveFiles: true
      // The preserved files are stored by their path from the remote folder
      const filesPreserved = new PreservedFiles([{ filename: 'subdir/file.log', modifiedTime: preservedFile.modifiedAt!.getTime() }]);
      const result = await southRecursive.listFiles(item, filesPreserved);

      assert.strictEqual(result.length, 0);
      assert.deepStrictEqual(utilsExports.checkAge.mock.calls[0].arguments.slice(1, 3), [
        'subdir/file.log',
        preservedFile.modifiedAt!.getTime()
      ]);
    });

    it('should query files with file that has zero size', async () => {
      ftpClient.list.mock.mockImplementation(async () => [createFileInfo('test.csv', { size: 0 })]);

      await south.directQuery([configuration.items[0]]);

      assert.deepStrictEqual(ftpClient.downloadTo.mock.calls[0].arguments[0], path.resolve('cacheFolder', 'tmp', 'test.csv'));
    });

    it('should query files and use workUnitLogCtx for structured logging', async () => {
      ftpClient.list.mock.mockImplementation(async () => [createFileInfo('test.csv')]);

      await south.directQuery([configuration.items[0]]);

      assert.deepStrictEqual(ftpClient.list.mock.calls[0].arguments[0], 'input');
      assert.deepStrictEqual(ftpClient.downloadTo.mock.calls[0].arguments[0], path.resolve('cacheFolder', 'tmp', 'test.csv'));
      assert.deepStrictEqual(ftpClient.downloadTo.mock.calls[0].arguments[1], 'input/test.csv');
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], {
        type: 'file',
        filePath: path.resolve('cacheFolder', 'tmp', 'test.csv')
      });
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[3], [configuration.items[0]]);
      assert.ok(utilsExports.workUnitLogCtx.mock.calls.some(c => c.arguments[0][0] === configuration.items[0]));
    });

    it('should seed filesPreserved from the cached item value when it is an array', async () => {
      const cachedFilesPreserved = [{ filename: 'previous.csv', modifiedTime: 123 }];
      southCacheRepository.getItemLastValue.mock.mockImplementation(() => ({
        itemId: configuration.items[0].id,
        groupId: null,
        queryTime: null,
        trackedInstant: null,
        value: cachedFilesPreserved
      }));

      const result = await south.directQuery([configuration.items[0]]);

      assert.deepStrictEqual(result, cachedFilesPreserved);
    });

    it('should respect max files limit and skip remaining files', async () => {
      const southWithLimit = await startSouthWith({}, { maxFiles: 2, maxSize: 0 });
      ftpClient.list.mock.mockImplementation(async () => [
        createFileInfo('file1.csv'),
        createFileInfo('file2.csv'),
        createFileInfo('file3.csv')
      ]);

      await southWithLimit.directQuery([southWithLimit.connectorConfiguration.items[0]]);

      assert.strictEqual(ftpClient.downloadTo.mock.calls.length, 2);
      assert.ok(logIncludes(logger.debug, 'Max files limit (2) reached for item item1, skipping remaining files'));
    });

    it('should respect max files limit and stop file query across items', async () => {
      const southWithLimit = await startSouthWith({}, { maxFiles: 2, maxSize: 0 });
      ftpClient.list.mock.mockImplementationOnce(async () => [
        createFileInfo('file1.csv'),
        createFileInfo('file2.csv'),
        createFileInfo('file3.csv')
      ]);

      await southWithLimit.directQuery(southWithLimit.connectorConfiguration.items);

      assert.strictEqual(ftpClient.downloadTo.mock.calls.length, 2);
      assert.ok(logIncludes(logger.debug, 'Max files limit (2) reached for item item1, skipping remaining files'));
    });

    it('should respect max size limit and skip remaining files', async () => {
      const southWithLimit = await startSouthWith({}, { maxFiles: 0, maxSize: 1 });
      ftpClient.list.mock.mockImplementation(async () => [
        createFileInfo('file1.csv', { size: 600 * 1024 }),
        createFileInfo('file2.csv', { size: 600 * 1024 })
      ]);

      await southWithLimit.directQuery([southWithLimit.connectorConfiguration.items[0]]);

      assert.strictEqual(ftpClient.downloadTo.mock.calls.length, 1);
      assert.ok(logIncludes(logger.debug, 'Max size limit (1 MB) reached for item item1, skipping remaining files'));
    });

    it('should retrieve a single file bigger than max size', async () => {
      const southWithLimit = await startSouthWith({}, { maxFiles: 0, maxSize: 1 });
      ftpClient.list.mock.mockImplementation(async () => [
        createFileInfo('file1.csv', { size: 2 * 1024 * 1024 }),
        createFileInfo('file2.csv', { size: 1024 })
      ]);

      await southWithLimit.directQuery([southWithLimit.connectorConfiguration.items[0]]);

      assert.deepStrictEqual(
        ftpClient.downloadTo.mock.calls.map(call => call.arguments[1]),
        ['input/file1.csv']
      );
    });

    it('should respect max size limit and stop file query across items', async () => {
      const southWithLimit = await startSouthWith({}, { maxFiles: 0, maxSize: 1 });
      ftpClient.list.mock.mockImplementation(async () => [
        createFileInfo('file1.csv', { size: 512 * 1024 }),
        createFileInfo('file2.csv', { size: 512 * 1024 }),
        createFileInfo('file3.csv')
      ]);

      await southWithLimit.directQuery(southWithLimit.connectorConfiguration.items);

      assert.strictEqual(ftpClient.downloadTo.mock.calls.length, 2);
      assert.ok(logIncludes(logger.debug, 'Max size limit (1 MB) reached for item item1, skipping remaining files'));
    });

    it('should start a connector with a different id', async () => {
      const newSouth = createSouth({ ...configuration, id: 'southId-not-test' });
      // Forget the logs of the connector started in beforeEach (they share the logger)
      logger.debug.mock.resetCalls();

      await newSouth.start();

      assert.ok(logIncludes(logger.debug, 'enabled'));
    });

    it('should handle download error', async () => {
      ftpClient.downloadTo.mock.mockImplementation(async () => {
        throw new Error('Download failed');
      });

      await assert.rejects(
        south.getFile(createFileInfo('test.csv'), configuration.items[0], new PreservedFiles()),
        new Error('Download failed')
      );
    });

    it('should log in anonymously without authentication, whatever username is saved', async () => {
      const anonymous = createSouth(buildConfiguration({ authentication: 'none', username: 'saved', password: 'secret' }));

      const result = await anonymous.testConnection();

      assert.deepStrictEqual(ftpClient.access.mock.calls.at(-1)!.arguments[0], {
        host: '127.0.0.1',
        port: 21,
        user: 'anonymous',
        password: 'guest',
        secure: false
      });
      assert.deepStrictEqual(result.items.at(-1), { key: 'Username', value: 'anonymous' });
      assert.ok(!decryptText.mock.calls.some(call => call.arguments[0] === 'secret'));
    });

    it('should handle empty username and password', async () => {
      const southWithoutCredentials = createSouth(buildConfiguration({ username: '', password: '' }));

      await southWithoutCredentials.testConnection();

      assert.deepStrictEqual(ftpClient.access.mock.calls.at(-1)!.arguments[0], {
        host: '127.0.0.1',
        port: 21,
        user: '',
        password: '',
        secure: false
      });
    });

    it('should handle preserveFiles with ignoreModifiedDate true', () => {
      utilsExports.checkAge.mock.mockImplementation(realUtils.checkAge);
      const fileInfo = createFileInfo('test.txt');
      // Already sent with this very modification time: only ignoreModifiedDate lets it through again
      const filesPreserved = new PreservedFiles([{ filename: 'test.txt', modifiedTime: fileInfo.modifiedAt!.getTime() }]);

      // preserveFiles: true, ignoreModifiedDate: true
      assert.strictEqual(south.checkCondition(configuration.items[2], fileInfo, filesPreserved), true);
      // Same item without ignoreModifiedDate
      const item = { ...configuration.items[2], settings: { ...configuration.items[2].settings, ignoreModifiedDate: false } };
      assert.strictEqual(south.checkCondition(item, fileInfo, filesPreserved), false);
    });

    it('should fall back to the current timestamp when modifiedAt is undefined', () => {
      const item = configuration.items[0]; // regex: '.*.csv', no ignoreModifiedDate
      const now = DateTime.now().toMillis();

      // checkAge itself is mocked (always returns true) - assert on the mtimeMs it was called with
      // instead, since that's the actual behavior under test here: falling back to now + minAge.
      south.checkCondition(item, createFileInfo('test.csv', { modifiedAt: undefined }), new PreservedFiles());

      const lastCall = utilsExports.checkAge.mock.calls.at(-1)!;
      assert.strictEqual(lastCall.arguments[2], now + item.settings.minAge);
    });

    it('should handle regex not matching', () => {
      const result = south.checkCondition(configuration.items[0], createFileInfo('test.xml'), new PreservedFiles()); // regex: '.*.csv'
      assert.strictEqual(result, false);
    });

    it('should handle password decryption', async () => {
      const southWithEncryptedPassword = createSouth(buildConfiguration({ password: 'encrypted-password' }));

      await southWithEncryptedPassword.testConnection();

      assert.ok(decryptText.mock.calls.some(c => c.arguments[0] === 'encrypted-password'));
      assert.deepStrictEqual(ftpClient.access.mock.calls.at(-1)!.arguments[0], {
        host: '127.0.0.1',
        port: 21,
        user: 'user',
        password: 'decrypted-password',
        secure: false
      });
    });

    it('should handle file with modifiedAt date that is newer than cached version', () => {
      utilsExports.checkAge.mock.mockImplementation(realUtils.checkAge);
      const cachedModifiedTime = DateTime.now().minus({ minutes: 5 }).toMillis();
      const filesPreserved = new PreservedFiles([{ filename: 'test.log', modifiedTime: cachedModifiedTime }]);
      const item = configuration.items[1]; // preserveFiles: true, ignoreModifiedDate: false

      const newerFile = createFileInfo('test.log', { modifiedAt: new Date(DateTime.now().minus({ minutes: 1 }).toMillis()) });
      assert.strictEqual(south.checkCondition(item, newerFile, filesPreserved), true);
      // The cached version itself is not sent again
      const sameFile = createFileInfo('test.log', { modifiedAt: new Date(cachedModifiedTime) });
      assert.strictEqual(south.checkCondition(item, sameFile, filesPreserved), false);
    });

    it('should handle file with undefined modifiedAt date in getFile', async () => {
      await south.getFile(createFileInfo('test.csv', { modifiedAt: undefined }), configuration.items[1], new PreservedFiles()); // preserveFiles: true

      assert.ok(ftpClient.downloadTo.mock.calls.length > 0);
    });

    it('should log and ignore an error when removing the local temp file', async () => {
      unlink.mock.mockImplementation(async () => {
        throw new Error('Unlink failed');
      });

      await south.getFile(createFileInfo('test.csv'), configuration.items[0], new PreservedFiles());

      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], {
        type: 'file',
        filePath: path.resolve('cacheFolder', 'tmp', 'test.csv')
      });
      assert.ok(logIncludes(logger.error, `Error while removing file "${path.resolve('cacheFolder', 'tmp', 'test.csv')}": Unlink failed`));
    });
  });

  describe('FTPS', () => {
    const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
    const certificateError = () => Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    const accessOptions = () => ftpClient.access.mock.calls.at(-1)!.arguments[0]!;

    it('should negotiate TLS on the connection with explicit FTPS, validating the certificate with the standard validation', async () => {
      const ftps = createSouth(buildConfiguration({ encryption: 'explicit', certificateValidation: 'standard' }));

      await ftps.connect();

      const { secureOptions, ...options } = accessOptions();
      assert.deepStrictEqual(options, { host: '127.0.0.1', port: 21, user: 'user', password: 'decrypted-password', secure: true });
      assert.strictEqual((secureOptions as TlsTrust).ca, undefined);
      assert.strictEqual(typeof (secureOptions as TlsTrust).checkServerIdentity, 'function');
      assert.strictEqual(certificateService.getTrustedCertificate.mock.calls.length, 0);
    });

    it('should connect with TLS from the start with implicit FTPS, against the trusted certificate of the store', async () => {
      const pem = (await createTestCertificate('CA', { ca: true })).certificate;
      certificateService.getTrustedCertificate.mock.mockImplementation(() => ({ ...testData.certificates.list[0], certificate: pem }));
      const ftps = createSouth(
        buildConfiguration({ encryption: 'implicit', port: 990, certificateValidation: 'trusted', trustedCertificateId: 'trustedId' })
      );

      await ftps.connect();

      assert.strictEqual(accessOptions().secure, 'implicit');
      assert.deepStrictEqual((accessOptions().secureOptions as TlsTrust).ca, [pem]);
      assert.deepStrictEqual(certificateService.getTrustedCertificate.mock.calls[0].arguments, ['trustedId']);
    });

    it('should give basic-ftp TLS options of its own at each connection, as it adds the host to them', () => {
      const ftps = createSouth(buildConfiguration({ encryption: 'explicit' }));

      assert.notStrictEqual(
        ftps['connection'].createConnectionOptions().secureOptions,
        ftps['connection'].createConnectionOptions().secureOptions
      );
    });

    it('should read the certificate of the server after AUTH TLS with explicit FTPS, from the start with implicit FTPS', async () => {
      assert.deepStrictEqual(
        createSouth(buildConfiguration({ encryption: 'explicit', host: '::1' }))['connection'].tlsServerTrust['getProbeTarget'](),
        {
          url: 'ftp://[::1]:21',
          defaultPort: 21,
          proxy: null,
          timeoutMs: 30_000,
          startTls: 'ftp'
        }
      );
      assert.deepStrictEqual(
        createSouth(buildConfiguration({ encryption: 'implicit', host: 'ftp.example.com', port: 990 }))['connection'].tlsServerTrust[
          'getProbeTarget'
        ](),
        { url: 'ftps://ftp.example.com:990', defaultPort: 990, proxy: null, timeoutMs: 30_000 }
      );
      assert.strictEqual(await createSouth(buildConfiguration({ encryption: 'none' })).retrieveServerIdentity(), null);
    });

    it('should keep the certificate refused at a test as pending, and tell how to trust it', async () => {
      ftpClient.access.mock.mockImplementation(async () => {
        throw certificateError();
      });
      const ftps = createSouth(buildConfiguration({ encryption: 'explicit' }));
      mock.method(ftps['connection'].tlsServerTrust, 'retrieveServerIdentity', async () => identity);

      await assert.rejects(ftps.testConnection(), /which is not trusted: test the connection to review its identity/);
      assert.deepStrictEqual(ftps.getPendingServerIdentity(), { identity, status: 'unknown' });
      assert.strictEqual(ftps.getServerIdentityTrustStatus(identity), 'unknown');
    });

    it('should keep the certificate refused at a connection as pending, and retry later', async () => {
      ftpClient.access.mock.mockImplementation(async () => {
        throw certificateError();
      });
      const ftps = createSouth(buildConfiguration({ encryption: 'implicit' }));
      mock.method(ftps['connection'].tlsServerTrust, 'retrieveServerIdentity', async () => identity);

      await ftps.connect();

      assert.deepStrictEqual(ftps.getPendingServerIdentity(), { identity, status: 'unknown' });
      assert.ok(logIncludes(logger.error, 'which is not trusted: test the connection to review its identity'));
      assert.notStrictEqual(ftps['reconnectTimeout'], null);
      await ftps.disconnect();
    });

    it('should tell the usual port of the encryption when the connection fails on the port of the other one', async () => {
      ftpClient.access.mock.mockImplementation(async () => {
        throw new Error('read ECONNRESET');
      });

      await assert.rejects(
        createSouth(buildConfiguration({ encryption: 'implicit', port: 21 })).testConnection(),
        new Error('Access error on "127.0.0.1:21": read ECONNRESET. Implicit FTPS servers usually listen on port 990, not 21')
      );
      await assert.rejects(
        createSouth(buildConfiguration({ encryption: 'explicit', port: 990 })).testConnection(),
        new Error(
          'Access error on "127.0.0.1:990": read ECONNRESET. Port 990 is usually the port of implicit FTPS, explicit FTPS using port 21'
        )
      );
      await assert.rejects(
        createSouth(buildConfiguration({ encryption: 'implicit', port: 990 })).testConnection(),
        new Error('Access error on "127.0.0.1:990": read ECONNRESET')
      );
    });

    it('should tell the version of TLS negotiated in the connection test', async () => {
      const socket = Object.assign(Object.create(tls.TLSSocket.prototype) as tls.TLSSocket, { getProtocol: () => 'TLSv1.3' });
      Object.assign(ftpClient, { ftp: { socket } });

      const explicit = await createSouth(buildConfiguration({ encryption: 'explicit' })).testConnection();
      const implicit = await createSouth(buildConfiguration({ encryption: 'implicit' })).testConnection();

      assert.deepStrictEqual(explicit.items[1], { key: 'Encryption', value: 'Explicit FTPS (TLSv1.3)' });
      assert.deepStrictEqual(implicit.items[1], { key: 'Encryption', value: 'Implicit FTPS (TLSv1.3)' });
    });
  });
});
