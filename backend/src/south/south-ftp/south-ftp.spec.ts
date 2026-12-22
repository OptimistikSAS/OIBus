import { describe, it, before, beforeEach, afterEach, mock, type Mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import testData from '../../tests/utils/test-data';
import { mockModule, reloadModule } from '../../tests/utils/test-utils';
import SouthCacheRepositoryMock from '../../tests/__mocks__/repository/cache/south-cache-repository.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { PreservedFiles } from '../../service/preserved-files';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type { SouthConnectorEntity } from '../../model/south-connector.model';
import type { SouthFTPItemSettings, SouthFTPSettings } from '../../../shared/model/south-settings.model';
import { DateTime } from 'luxon';
import type { AccessOptions, FileInfo } from 'basic-ftp';
import type SouthFtpClass from './south-ftp';

const nodeRequire = createRequire(import.meta.url);

describe('SouthFTP', () => {
  let SouthFtp: typeof SouthFtpClass;
  let south: SouthFtpClass;

  const logger = new PinoLogger();
  const addContentCallback = mock.fn(async (_southId: string, _data: unknown, _queryTime: string, _items: unknown) => undefined);
  // Recreated fresh in beforeEach (not a shared const) — some tests override its methods
  // (e.g. getItemLastValue), which must not bleed into later tests.
  let southCacheRepository: SouthCacheRepository;

  const mockFtpClient = {
    access: mock.fn(async (_options?: AccessOptions) => undefined),
    list: mock.fn(async (_path?: string) => [] as Array<FileInfo>),
    downloadTo: mock.fn(async (_dest: string, _remote: string) => undefined),
    size: mock.fn(async (_path: string) => 100),
    lastMod: mock.fn(async (_path: string) => new Date(1000)),
    remove: mock.fn(async (_path: string) => undefined),
    close: mock.fn(() => undefined),
    closed: false
  };

  const ftpExports = {
    __esModule: true,
    Client: mock.fn(function () {
      return mockFtpClient;
    })
  };

  const utilsExports = {
    checkAge: mock.fn(() => true),
    compress: mock.fn(async (_input: string, _output: string) => undefined),
    delay: mock.fn(async () => undefined),
    generateIntervals: mock.fn(() => []),
    groupItemsByGroup: mock.fn(() => []),
    validateCronExpression: mock.fn(() => ({ expression: '' })),
    getErrorMessage: mock.fn((error: unknown) => {
      if (error instanceof Error) return error.message;
      if (typeof error === 'string') return error;
      if (error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
        return (error as { message: string }).message;
      }
      return String(error);
    }),
    // Mirrors the real implementation in service/utils.ts — kept in sync manually, matching the
    // pattern established in south-modbus.spec.ts.
    workUnitLogCtx: mock.fn((items: Array<{ id: string; name: string; group?: { id: string; name: string } | null }>) => {
      if (items.length === 0) return {};
      if (items.length === 1) return { itemId: items[0].id, itemName: items[0].name };
      const lead = items[0];
      return lead.group ? { groupId: lead.group.id, groupName: lead.group.name } : {};
    })
  };

  const encryptionExports = {
    __esModule: true,
    encryptionService: {
      decryptText: mock.fn(async (_text?: string | null) => 'decrypted-password')
    }
  };

  before(() => {
    mockModule(nodeRequire, 'basic-ftp', ftpExports);
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, '../../service/encryption.service', encryptionExports);
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => logger) },
      default: class {}
    });

    SouthFtp = reloadModule<{ default: typeof SouthFtpClass }>(nodeRequire, './south-ftp').default;
  });

  const configuration: SouthConnectorEntity<SouthFTPSettings, SouthFTPItemSettings> = {
    id: 'southId',
    name: 'south',
    type: 'ftp',
    description: 'my test connector',
    enabled: true,
    settings: {
      host: '127.0.0.1',
      port: 21,
      authentication: 'password',
      username: 'user',
      password: 'pass',
      compression: false,
      retryInterval: 10000
    },
    items: [
      {
        id: 'id1',
        name: 'item1',
        enabled: true,
        settings: {
          remoteFolder: 'input',
          regex: '.*.csv',
          preserveFiles: false,
          ignoreModifiedDate: false,
          minAge: 1000,
          maxFiles: 0,
          maxSize: 0,
          recursive: false
        },
        scanMode: testData.scanMode.list[0],
        group: null,
        syncWithGroup: false,
        maxReadInterval: null,
        readDelay: null,
        startTimeOffset: null,
        endTimeOffset: null,
        recoveryStrategy: null,
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      },
      {
        id: 'id2',
        name: 'item2',
        enabled: true,
        settings: {
          remoteFolder: 'input',
          regex: '.*.log',
          preserveFiles: true,
          ignoreModifiedDate: false,
          minAge: 1000,
          maxFiles: 0,
          maxSize: 0,
          recursive: false
        },
        scanMode: testData.scanMode.list[0],
        group: null,
        syncWithGroup: false,
        maxReadInterval: null,
        readDelay: null,
        startTimeOffset: null,
        endTimeOffset: null,
        recoveryStrategy: null,
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      },
      {
        id: 'id3',
        name: 'item3',
        enabled: true,
        settings: {
          remoteFolder: 'input',
          regex: '.*.txt',
          preserveFiles: true,
          ignoreModifiedDate: true,
          minAge: 1000,
          maxFiles: 0,
          maxSize: 0,
          recursive: false
        },
        scanMode: testData.scanMode.list[0],
        group: null,
        syncWithGroup: false,
        maxReadInterval: null,
        readDelay: null,
        startTimeOffset: null,
        endTimeOffset: null,
        recoveryStrategy: null,
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      }
    ],
    groups: [],
    createdBy: '',
    updatedBy: '',
    createdAt: '',
    updatedAt: ''
  };

  const createMockFileInfo = (name: string, modifiedAt: Date): FileInfo =>
    ({
      name,
      type: '-' as unknown as FileInfo['type'],
      size: 100,
      modifiedAt,
      permissions: { user: 6, group: 4, world: 4 },
      hardLinkCount: 1,
      link: undefined,
      group: 'group',
      user: 'user',
      uniqueID: 'unique'
    }) as FileInfo;

  // Some log calls are `logger.debug/error(logCtx, message)` (structured context first) and others
  // are plain `logger.debug/error(message)` — this checks either shape without caring which.
  const logIncludes = (mockFn: { mock: { calls: Array<{ arguments: Array<unknown> }> } }, text: string): boolean =>
    mockFn.mock.calls.some(c => c.arguments.some(arg => typeof arg === 'string' && arg.includes(text)));

  beforeEach(() => {
    southCacheRepository = new SouthCacheRepositoryMock() as unknown as SouthCacheRepository;
    addContentCallback.mock.resetCalls();

    ftpExports.Client.mock.resetCalls();

    mockFtpClient.access = mock.fn(async (_options?: AccessOptions) => undefined);
    mockFtpClient.list = mock.fn(async (_path?: string) => [] as Array<FileInfo>);
    mockFtpClient.downloadTo = mock.fn(async (_dest: string, _remote: string) => undefined);
    mockFtpClient.size = mock.fn(async (_path: string) => 100);
    mockFtpClient.lastMod = mock.fn(async (_path: string) => new Date(1000));
    mockFtpClient.remove = mock.fn(async (_path: string) => undefined);
    mockFtpClient.close = mock.fn(() => undefined);
    mockFtpClient.closed = false;

    utilsExports.checkAge.mock.resetCalls();
    utilsExports.checkAge.mock.mockImplementation(() => true);
    utilsExports.compress.mock.resetCalls();
    utilsExports.compress.mock.mockImplementation(async (_input: string, _output: string) => undefined);
    utilsExports.getErrorMessage.mock.resetCalls();
    utilsExports.workUnitLogCtx.mock.resetCalls();

    encryptionExports.encryptionService.decryptText.mock.resetCalls();
    encryptionExports.encryptionService.decryptText.mock.mockImplementation(async (_text?: string | null) => 'decrypted-password');

    mock.method(fs, 'mkdir', async () => undefined);
    mock.method(fs, 'unlink', async () => undefined);

    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW) });

    south = new SouthFtp(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  describe('connect / disconnect / reconnect', () => {
    it('should properly connect and establish a persistent client', async () => {
      await south.connect();

      assert.strictEqual(ftpExports.Client.mock.calls.length, 1);
      assert.strictEqual(mockFtpClient.access.mock.calls.length, 1);
      assert.deepStrictEqual(mockFtpClient.access.mock.calls[0].arguments[0], {
        host: '127.0.0.1',
        port: 21,
        user: 'user',
        password: 'decrypted-password',
        secure: false
      });
      assert.strictEqual((south as unknown as Record<string, unknown>)['client'], mockFtpClient);
      assert.ok(logIncludes(logger.debug, 'Connecting to FTP server 127.0.0.1:21'));
      assert.ok(logIncludes(logger.info, 'Connected to FTP server 127.0.0.1:21'));
    });

    it('should reuse the same persistent client across multiple listFiles/getFile calls', async () => {
      await south.connect();
      const fileInfo = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));
      mockFtpClient.list.mock.mockImplementation(async () => [fileInfo]);

      await south.listFiles(configuration.items[0], new PreservedFiles());
      await south.getFile(fileInfo, configuration.items[0], new PreservedFiles());
      await south.listFiles(configuration.items[0], new PreservedFiles());

      // Only the connect() call created a client — listFiles/getFile reused it.
      assert.strictEqual(ftpExports.Client.mock.calls.length, 1);
      assert.strictEqual(mockFtpClient.access.mock.calls.length, 1);
      assert.strictEqual(mockFtpClient.close.mock.calls.length, 0);
    });

    it('should schedule a reconnect when connect() fails', async () => {
      mockFtpClient.access.mock.mockImplementation(async () => {
        throw new Error('connect error');
      });

      await south.connect();

      assert.strictEqual((south as unknown as Record<string, unknown>)['client'], null);
      assert.ok(logIncludes(logger.error, 'Error while connecting to FTP server 127.0.0.1:21: connect error'));

      mockFtpClient.access.mock.mockImplementation(async () => undefined);
      mock.timers.tick(configuration.settings.retryInterval);
      // Let the scheduled connect() (which is async) run to completion.
      await Promise.resolve();
      await Promise.resolve();

      assert.strictEqual(ftpExports.Client.mock.calls.length, 2);
    });

    it('should not schedule a reconnect on connect error when disconnecting is true', async () => {
      // Mock disconnect() so the real implementation's own disconnecting=false reset at the end
      // doesn't mask what we're testing here (mirrors south-modbus.spec.ts's equivalent test).
      const disconnectMock = mock.fn(async (): Promise<void> => undefined);
      south.disconnect = disconnectMock;
      (south as unknown as Record<string, unknown>)['disconnecting'] = true;
      mockFtpClient.access.mock.mockImplementation(async () => {
        throw new Error('connect error');
      });

      await south.connect();

      assert.strictEqual(disconnectMock.mock.calls.length, 1);
      mock.timers.tick(configuration.settings.retryInterval);
      assert.strictEqual(ftpExports.Client.mock.calls.length, 1);
    });

    it('should properly disconnect an active client', async () => {
      await south.connect();

      await south.disconnect();

      assert.strictEqual(mockFtpClient.close.mock.calls.length, 1);
      assert.strictEqual((south as unknown as Record<string, unknown>)['client'], null);
      assert.ok(logIncludes(logger.info, 'Disconnected from FTP server 127.0.0.1:21'));
    });

    it('should properly disconnect without an active client', async () => {
      await south.disconnect();
      // Nothing should throw, and close() must not be called since there was no client.
      assert.strictEqual(mockFtpClient.close.mock.calls.length, 0);
    });

    it('should clear a pending reconnect timeout on disconnect', async () => {
      (south as unknown as Record<string, unknown>)['reconnectTimeout'] = setTimeout(() => null, 1000);

      await south.disconnect();

      assert.strictEqual((south as unknown as Record<string, unknown>)['reconnectTimeout'], null);
    });

    it('should treat a listFiles failure as a lost connection and reconnect when the client reports itself closed', async () => {
      await south.connect();
      // basic-ftp closes the client automatically on a timeout/connection-level error — simulate
      // that real contract, not just an arbitrary thrown message.
      mockFtpClient.list.mock.mockImplementation(async () => {
        mockFtpClient.closed = true;
        throw new Error('Client is closed because of a timeout');
      });

      await assert.rejects(south.directQuery([configuration.items[0]]), new Error('Client is closed because of a timeout'));

      // The connection is torn down and a reconnect scheduled.
      assert.strictEqual((south as unknown as Record<string, unknown>)['client'], null);
      assert.strictEqual(mockFtpClient.close.mock.calls.length, 1);

      mockFtpClient.closed = false;
      mockFtpClient.list.mock.mockImplementation(async () => []);
      mock.timers.tick(configuration.settings.retryInterval);
      await Promise.resolve();
      await Promise.resolve();

      assert.strictEqual(ftpExports.Client.mock.calls.length, 2);
    });

    it('should not disconnect or reconnect when a listFiles failure leaves the client open', async () => {
      await south.connect();
      // An ordinary command failure (e.g. a permission-denied on one file) does not close the
      // client in basic-ftp — the connection is still fine, so nothing should be torn down.
      mockFtpClient.list.mock.mockImplementation(async () => {
        throw new Error('550 Permission denied');
      });

      await assert.rejects(south.directQuery([configuration.items[0]]), new Error('550 Permission denied'));

      assert.notStrictEqual((south as unknown as Record<string, unknown>)['client'], null);
      assert.strictEqual(mockFtpClient.close.mock.calls.length, 0);
      mock.timers.tick(configuration.settings.retryInterval);
      assert.strictEqual(ftpExports.Client.mock.calls.length, 1);
    });

    it('should not reconnect after a lost-connection directQuery failure while disconnecting', async () => {
      await south.connect();
      // Mock disconnect() so the real implementation's own disconnecting=false reset at the end
      // doesn't mask what we're testing here (mirrors south-modbus.spec.ts's equivalent test).
      const disconnectMock = mock.fn(async (): Promise<void> => undefined);
      south.disconnect = disconnectMock;
      (south as unknown as Record<string, unknown>)['disconnecting'] = true;
      mockFtpClient.list.mock.mockImplementation(async () => {
        mockFtpClient.closed = true;
        throw new Error('boom');
      });

      await assert.rejects(south.directQuery([configuration.items[0]]), new Error('boom'));

      assert.strictEqual(disconnectMock.mock.calls.length, 1);
      mock.timers.tick(configuration.settings.retryInterval);
      assert.strictEqual(ftpExports.Client.mock.calls.length, 1);
    });

    it('should leave the connection opened since when a query stop() did not wait for fails', async () => {
      const disconnectMock = mock.fn(async (): Promise<void> => undefined);
      south.disconnect = disconnectMock;
      await assert.rejects(
        south['runContext'].run({ items: [configuration.items[0]], cancelled: true, abandoned: true }, () =>
          south.directQuery([configuration.items[0]])
        )
      );
      assert.strictEqual(disconnectMock.mock.calls.length, 0);
      assert.strictEqual((south as unknown as Record<string, unknown>)['reconnectTimeout'], null);
    });

    it('should throw from listFiles when the client is not connected', async () => {
      // No connect() call — this.client stays null.
      await assert.rejects(south.listFiles(configuration.items[0], new PreservedFiles()), new Error('FTP client is not connected'));
      assert.strictEqual(mockFtpClient.list.mock.calls.length, 0);
    });

    it('should throw from listFiles when the client reports itself as closed', async () => {
      await south.connect();
      mockFtpClient.closed = true;

      await assert.rejects(south.listFiles(configuration.items[0], new PreservedFiles()), new Error('FTP client is not connected'));
      assert.strictEqual(mockFtpClient.list.mock.calls.length, 0);
    });

    it('should throw from getFile when the client is not connected', async () => {
      const fileInfo = createMockFileInfo('test.csv', new Date());
      await assert.rejects(south.getFile(fileInfo, configuration.items[0], new PreservedFiles()), new Error('FTP client is not connected'));
      assert.strictEqual(mockFtpClient.downloadTo.mock.calls.length, 0);
    });
  });

  describe('testConnection / testItem isolation', () => {
    it('should never touch the persistent client in testConnection', async () => {
      const sentinelClient = { marker: 'persistent-client-sentinel' };
      (south as unknown as Record<string, unknown>)['client'] = sentinelClient;
      const disconnectSpy = mock.method(south, 'disconnect');

      await south.testConnection();

      assert.strictEqual((south as unknown as Record<string, unknown>)['client'], sentinelClient);
      assert.strictEqual(disconnectSpy.mock.calls.length, 0);
      // testConnection() opened and closed its own local client.
      assert.strictEqual(ftpExports.Client.mock.calls.length, 1);
      assert.strictEqual(mockFtpClient.close.mock.calls.length, 1);
    });

    it('should never touch the persistent client in testItem', async () => {
      const sentinelClient = { marker: 'persistent-client-sentinel' };
      (south as unknown as Record<string, unknown>)['client'] = sentinelClient;
      const disconnectSpy = mock.method(south, 'disconnect');
      const fileInfo = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));
      mockFtpClient.list.mock.mockImplementation(async () => [fileInfo]);

      const result = await south.testItem(configuration.items[0], { history: undefined });

      assert.strictEqual((south as unknown as Record<string, unknown>)['client'], sentinelClient);
      assert.strictEqual(disconnectSpy.mock.calls.length, 0);
      assert.strictEqual(ftpExports.Client.mock.calls.length, 1);
      assert.strictEqual(mockFtpClient.close.mock.calls.length, 1);
      assert.strictEqual(result.result.type, 'time-values');
    });

    it('should test connection', async () => {
      const testResult = await south.testConnection();

      assert.deepStrictEqual(mockFtpClient.access.mock.calls[0].arguments[0], {
        host: '127.0.0.1',
        port: 21,
        user: 'user',
        password: 'decrypted-password',
        secure: false
      });
      assert.strictEqual(mockFtpClient.close.mock.calls.length, 1);
      assert.deepStrictEqual(testResult, {
        items: [
          { key: 'Host', value: `${configuration.settings.host}:${configuration.settings.port}` },
          { key: 'Username', value: configuration.settings.username }
        ]
      });
    });

    it('should test connection with error', async () => {
      mockFtpClient.access.mock.mockImplementation(async () => {
        throw new Error('Connection failed');
      });

      await assert.rejects(south.testConnection(), new Error('Access error on "127.0.0.1:21": Connection failed'));
      // The local test client is still closed even though access() failed.
      assert.strictEqual(mockFtpClient.close.mock.calls.length, 1);
    });

    it('should test item and separately measure connection and query duration', async () => {
      const fileInfo = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      mockFtpClient.access.mock.mockImplementation(async () => {
        mock.timers.tick(15);
      });
      mockFtpClient.list.mock.mockImplementation(async () => {
        mock.timers.tick(25);
        return [fileInfo];
      });

      const item = configuration.items[0];
      const result = await south.testItem(item, { history: undefined });

      assert.strictEqual(result.result.type, 'time-values');
      const content = (result.result as { type: string; content: Array<{ pointId: string; timestamp: string; data: { value: string } }> })
        .content;
      assert.strictEqual(content.length, 1);
      assert.strictEqual(content[0].pointId, 'item1');
      assert.ok(typeof content[0].timestamp === 'string');
      assert.deepStrictEqual(content[0].data, { value: 'test.csv' });
      assert.strictEqual(result.connectionDuration, 15);
      assert.strictEqual(result.queryDuration, 25);
    });

    it('should test item with file without modifiedAt date', async () => {
      const fileInfoWithoutDate: FileInfo = {
        name: 'test.csv',
        type: '-' as unknown as FileInfo['type'],
        size: 100,
        modifiedAt: undefined,
        rawModifiedAt: '',
        permissions: { user: 6, group: 4, world: 4 },
        hardLinkCount: 1,
        link: undefined,
        group: 'group',
        user: 'user',
        uniqueID: 'unique',
        isDirectory: false,
        isSymbolicLink: false,
        isFile: true,
        date: new Date()
      } as unknown as FileInfo;

      mockFtpClient.list.mock.mockImplementation(async () => [fileInfoWithoutDate]);

      const item = configuration.items[0];
      const result = await south.testItem(item, { history: undefined });

      assert.strictEqual(result.result.type, 'time-values');
      assert.strictEqual((result.result as { type: string; content: Array<unknown> }).content.length, 1);
    });
  });

  describe('when the connector stops during a query', () => {
    // An item which preserves the files
    const item = { ...configuration.items[1], settings: { ...configuration.items[1].settings, regex: '.*' } };
    let run: { items: typeof configuration.items; cancelled: boolean; abandoned: boolean };

    beforeEach(async () => {
      run = { items: [item], cancelled: false, abandoned: false };
      await south.connect();
      mock.method(south, 'listFiles', async () => [
        createMockFileInfo('a.csv', new Date(1000)),
        createMockFileInfo('b.csv', new Date(2000))
      ]);
      mock.method(south, 'addContent', async () => undefined);
    });

    it('should skip the remaining files and return the ones already sent', async () => {
      const getFileMock = mock.method(south, 'getFile', async (file: FileInfo, _item: unknown, filesPreserved: PreservedFiles) => {
        filesPreserved.setModifiedTime(file.name, 1000);
        run.cancelled = true;
      });
      assert.deepStrictEqual(await south['runContext'].run(run, () => south.directQuery([item])), [
        { filename: 'a.csv', modifiedTime: 1000 }
      ]);
      assert.strictEqual(getFileMock.mock.calls.length, 1);
    });

    it('should return the files already sent when the stop has closed the connection', async () => {
      const disconnectMock = mock.method(south, 'disconnect', async () => undefined);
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
      assert.strictEqual(disconnectMock.mock.calls.length, 0);
    });

    it('should not be interrupted between the addition of a file and its removal', async () => {
      const uninterruptible: Array<[string, number | undefined]> = [];
      const record = (step: string) => async () => {
        uninterruptible.push([step, (run as { uninterruptible?: number }).uninterruptible]);
      };
      mockFtpClient.downloadTo = mock.fn(record('download')) as unknown as typeof mockFtpClient.downloadTo;
      mockFtpClient.remove = mock.fn(record('remove')) as unknown as typeof mockFtpClient.remove;
      mock.method(south, 'addContent', record('add'));
      const file = { name: 'a.csv', size: 1 } as FileInfo;
      await south['runContext'].run(run, () => south.getFile(file, configuration.items[0], new PreservedFiles()));
      assert.deepStrictEqual(uninterruptible, [
        ['download', undefined],
        ['add', 1],
        ['remove', 1]
      ]);
      assert.strictEqual((run as { uninterruptible?: number }).uninterruptible, 0);
    });
  });

  describe('when the files are removed from the server', () => {
    const item = configuration.items[0]; // preserveFiles: false
    const createFile = (name: string, modifiedTime: number) => createMockFileInfo(name, new Date(modifiedTime));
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
      mockFtpClient.remove = mock.fn(async () => {
        throw new Error('permission denied');
      });
    };

    beforeEach(async () => {
      storedValue = null;
      mock.method(southCacheRepository, 'getItemLastValue', () => ({ value: storedValue }));
      mock.method(southCacheRepository, 'saveItemLastValue', (_connectorId: string, command: { value: unknown }) => {
        storedValue = JSON.parse(JSON.stringify(command.value));
      });
      await south.connect();
    });

    it('should not remove a file which could not be added', async () => {
      addContentCallback.mock.mockImplementationOnce(async () => {
        throw new Error('cache error');
      });
      await assert.rejects(scan([createFile('a.csv', 1000)]), /cache error/);
      assert.strictEqual(mockFtpClient.remove.mock.calls.length, 0);

      assert.deepStrictEqual(await scan([createFile('a.csv', 1000)]), []);
      assert.strictEqual(mockFtpClient.remove.mock.calls.length, 1);
    });

    it('should not send again a file which could not be removed, and only retry to remove it', async () => {
      failRemoval();
      await scan([createFile('a.csv', 1000)]);
      await scan([createFile('a.csv', 1000)]);
      assert.strictEqual(mockFtpClient.remove.mock.calls.length, 2);
      assert.strictEqual(mockFtpClient.downloadTo.mock.calls.length, 1);
      assert.strictEqual(addContentCallback.mock.calls.length, 1);

      mockFtpClient.remove = mock.fn(async () => undefined);
      assert.deepStrictEqual(await scan([createFile('a.csv', 1000)]), []);
      assert.strictEqual(mockFtpClient.remove.mock.calls.length, 1);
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
      const changes = [() => mockFtpClient.size, () => mockFtpClient.lastMod];
      for (const [index, command] of changes.entries()) {
        mockFtpClient.size = mock.fn(async (_path: string) => 100);
        mockFtpClient.lastMod = mock.fn(async (_path: string) => new Date(1000));
        addContentCallback.mock.mockImplementationOnce(async () => {
          (command() as { mock: { mockImplementation: (value: unknown) => void } }).mock.mockImplementation(async () =>
            index === 0 ? 101 : new Date(2000)
          );
          return undefined;
        });
        assert.deepStrictEqual(await scan([createFile('a.csv', 1000)]), []);
        assert.strictEqual(mockFtpClient.remove.mock.calls.length, index);
        await scan([createFile('a.csv', 2000)]);
        assert.strictEqual(mockFtpClient.remove.mock.calls.length, index + 1);
      }
      assert.strictEqual(addContentCallback.mock.calls.length, 4);
    });

    it('should remove a file when the server does not give its size and date', async () => {
      const notSupported = async (_path: string) => {
        throw new Error('502 Command not implemented');
      };
      mockFtpClient.size = mock.fn(notSupported);
      mockFtpClient.lastMod = mock.fn(notSupported);
      await scan([createFile('a.csv', 1000)]);
      assert.strictEqual(mockFtpClient.remove.mock.calls.length, 1);
    });

    it('should remove the files already sent before downloading the others', async () => {
      storedValue = [{ filename: 'b.csv', modifiedTime: 1000, unremovedSize: 100 }];
      const steps: Array<string> = [];
      mockFtpClient.downloadTo = mock.fn(async (_dest: string, remote: string) => void steps.push(`download ${remote}`));
      mockFtpClient.remove = mock.fn(async (remote: string) => void steps.push(`remove ${remote}`));
      await scan([createFile('a.csv', 1000), createFile('b.csv', 1000)]);
      assert.deepStrictEqual(steps, ['remove input/b.csv', 'download input/a.csv', 'remove input/a.csv']);
    });

    it('should skip the folders, which cannot be downloaded, and send the files and links listed after them', async () => {
      mockFtpClient.list = mock.fn(async (_path?: string) => [
        { ...createFile('folder.csv', 1000), isDirectory: true, isFile: false } as FileInfo,
        { ...createFile('link.csv', 1000), isDirectory: false, isFile: false } as FileInfo,
        { ...createFile('a.csv', 1000), isDirectory: false, isFile: true } as FileInfo
      ]);
      assert.deepStrictEqual(await south.directQuery([item]), []);
      assert.deepStrictEqual(
        mockFtpClient.remove.mock.calls.map(call => call.arguments[0]),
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

    it('should remember the files already sent when the next one fails', async () => {
      failRemoval();
      const files = [createFile('a.csv', 1000), createFile('b.csv', 1000)];
      for (let i = 0; i < 2; i++) {
        mockFtpClient.downloadTo = mock.fn(async (...args: Array<unknown>) => {
          if (args.some(arg => arg === 'input/b.csv')) throw new Error('download error');
          return undefined;
        }) as unknown as typeof mockFtpClient.downloadTo;
        await assert.rejects(scan(files), /download error/);
      }
      assert.strictEqual(addContentCallback.mock.calls.length, 1);
    });

    it('should send again a file which has no date, since its changes cannot be detected', async () => {
      failRemoval();
      const undatedFile = { name: 'a.csv', size: 100 } as FileInfo;
      assert.deepStrictEqual(await scan([undatedFile]), []);
      await scan([undatedFile]);
      assert.strictEqual(addContentCallback.mock.calls.length, 2);
    });
  });

  describe('with a connected client', () => {
    beforeEach(async () => {
      await south.start();
    });

    it('should properly start', () => {
      assert.ok(logIncludes(logger.debug, 'enabled'));
    });

    it('should list files', async () => {
      const fileInfo = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      mockFtpClient.list.mock.mockImplementation(async () => [fileInfo]);

      const item = configuration.items[0];
      const files = await south.listFiles(item, new PreservedFiles());

      assert.deepStrictEqual(files, [fileInfo]);
      assert.deepStrictEqual(mockFtpClient.list.mock.calls[0].arguments[0], 'input');
    });

    it('should filter files by regex', async () => {
      const fileInfo1 = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));
      const fileInfo2 = createMockFileInfo('test.txt', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      mockFtpClient.list.mock.mockImplementation(async () => [fileInfo1, fileInfo2]);

      const item = configuration.items[0]; // regex: '.*.csv'
      const files = await south.listFiles(item, new PreservedFiles());

      assert.deepStrictEqual(files, [fileInfo1]);
    });

    describe('when the listing does not tell the modification time', () => {
      const modifiedAt = new Date('2020-01-01T00:00:00.000Z');
      const createUndatedFile = (name: string, isDirectory = false) =>
        ({ name, size: 100, isDirectory, isFile: !isDirectory, modifiedAt: undefined }) as FileInfo;
      const withSettings = (settings: Partial<SouthFTPItemSettings>) => ({
        ...configuration.items[0], // regex: '.*.csv', minAge: 1000
        settings: { ...configuration.items[0].settings, ...settings }
      });
      const askedFiles = () => mockFtpClient.lastMod.mock.calls.map(call => call.arguments[0]);

      beforeEach(() => {
        logger.warn.mock.resetCalls();
        logger.debug.mock.resetCalls();
        mockFtpClient.lastMod = mock.fn(async (_path: string) => modifiedAt);
        // The real condition on the age
        utilsExports.checkAge.mock.mockImplementation(
          ((item: { settings: { minAge: number } }, _filename: string, modifiedTime: number) =>
            modifiedTime + item.settings.minAge <= Date.now()) as () => boolean
        );
      });

      it('should ask it to the server for the files matching the regex', async () => {
        const undated = createUndatedFile('test.csv');
        const dated = createMockFileInfo('other.csv', new Date(1000));
        mockFtpClient.list.mock.mockImplementation(async () => [
          undated,
          dated,
          createUndatedFile('test.xml'),
          createUndatedFile('folder.csv', true)
        ]);

        const files = await south.listFiles(withSettings({}), new PreservedFiles());

        assert.deepStrictEqual(askedFiles(), ['input/test.csv']);
        assert.deepStrictEqual(files, [undated, dated]);
        assert.strictEqual(undated.modifiedAt, modifiedAt);
        assert.strictEqual(logger.warn.mock.calls.length, 0);
      });

      it('should ask it to the server for the files of the sub-folders', async () => {
        mockFtpClient.list.mock.mockImplementation(async (folder?: string) =>
          folder === 'input' ? [createUndatedFile('subdir', true)] : [createUndatedFile('file.csv')]
        );

        const files = await south.listFiles(withSettings({ recursive: true }), new PreservedFiles());

        assert.deepStrictEqual(askedFiles(), ['input/subdir/file.csv']);
        assert.deepStrictEqual(
          files.map(file => [file.name, file.modifiedAt]),
          [['subdir/file.csv', modifiedAt]]
        );
      });

      it('should not retrieve a file which has not reached the minimum age', async () => {
        mockFtpClient.lastMod = mock.fn(async (_path: string) => new Date(Date.now() - 500));
        mockFtpClient.list.mock.mockImplementation(async () => [createUndatedFile('test.csv')]);
        assert.deepStrictEqual(await south.listFiles(withSettings({}), new PreservedFiles()), []);
        assert.strictEqual(logger.warn.mock.calls.length, 0);
      });

      for (const { reason, lastMod } of [
        {
          reason: '502 Command not implemented',
          lastMod: async (): Promise<Date> => {
            throw new Error('502 Command not implemented');
          }
        },
        { reason: 'invalid date', lastMod: async () => new Date(NaN) }
      ]) {
        it(`should warn once by scan that the files are not retrieved when the server does not give it (${reason})`, async () => {
          mockFtpClient.lastMod = mock.fn(lastMod);
          for (const recursive of [false, true]) {
            logger.warn.mock.resetCalls();
            const undatedFiles = [createUndatedFile('a.csv'), createUndatedFile('b.csv')];
            mockFtpClient.list.mock.mockImplementation(async () => undatedFiles);

            assert.deepStrictEqual(await south.listFiles(withSettings({ recursive }), new PreservedFiles()), []);

            assert.strictEqual(undatedFiles[0].modifiedAt, undefined);
            assert.ok(logIncludes(logger.debug, `Modification time of "input/a.csv" unknown: ${reason}`));
            assert.strictEqual(logger.warn.mock.calls.length, 1);
            assert.ok(logIncludes(logger.warn, '2 files of "input" are not retrieved'));
            assert.ok(logIncludes(logger.warn, 'Set the minimum age to 0'));
          }
          // They would be sent again by each scan
          await south.listFiles(withSettings({ preserveFiles: true }), new PreservedFiles());
          assert.strictEqual(logger.warn.mock.calls.length, 2);
          assert.ok(!(logger.warn.mock.calls[1].arguments as Array<unknown>).some(arg => String(arg).includes('Set the minimum age')));
        });
      }

      it('should retrieve the files without minimum age when the server does not give it', async () => {
        mockFtpClient.lastMod = mock.fn(async (): Promise<Date> => {
          throw new Error('502 Command not implemented');
        });
        const undated = createUndatedFile('test.csv');
        mockFtpClient.list.mock.mockImplementation(async () => [undated]);
        assert.deepStrictEqual(await south.listFiles(withSettings({ minAge: 0 }), new PreservedFiles()), [undated]);
        assert.strictEqual(logger.warn.mock.calls.length, 0);
      });

      it('should fail the listing when the connection is lost', async () => {
        mockFtpClient.lastMod = mock.fn(async (): Promise<Date> => {
          mockFtpClient.closed = true;
          throw new Error('connection reset');
        });
        mockFtpClient.list.mock.mockImplementation(async () => [createUndatedFile('test.csv')]);
        await assert.rejects(south.listFiles(withSettings({}), new PreservedFiles()), /connection reset/);
        assert.strictEqual(logger.warn.mock.calls.length, 0);
      });
    });

    it('should get file', async () => {
      const fileInfo = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      const item = configuration.items[0]; // preserveFiles: false
      await south.getFile(fileInfo, item, new PreservedFiles());

      assert.deepStrictEqual(mockFtpClient.downloadTo.mock.calls[0].arguments[0], path.resolve('cacheFolder', 'tmp', 'test.csv'));
      assert.deepStrictEqual(mockFtpClient.downloadTo.mock.calls[0].arguments[1], 'input/test.csv');
      assert.deepStrictEqual(mockFtpClient.remove.mock.calls[0].arguments[0], 'input/test.csv');
      assert.strictEqual(addContentCallback.mock.calls[0].arguments[0], 'southId');
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], {
        type: 'any',
        filePath: path.resolve('cacheFolder', 'tmp', 'test.csv')
      });
      assert.strictEqual(addContentCallback.mock.calls[0].arguments[2], testData.constants.dates.FAKE_NOW);
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[3], [item]);
      // getFile() no longer closes the persistent client after each file.
      assert.strictEqual(mockFtpClient.close.mock.calls.length, 0);
    });

    it('should write a file in the temp folder whatever the name the server gives', async () => {
      const item = configuration.items[0];

      for (const name of ['../../outside.csv', '..\\..\\outside.csv', '..']) {
        mockFtpClient.downloadTo.mock.resetCalls();
        await south.getFile(
          createMockFileInfo(name, new Date(DateTime.now().minus({ minutes: 2 }).toMillis())),
          item,
          new PreservedFiles()
        );

        const localFile = mockFtpClient.downloadTo.mock.calls[0].arguments[0];
        assert.strictEqual(path.dirname(localFile), path.resolve('cacheFolder', 'tmp'));
        assert.ok(!path.basename(localFile).includes('\\'));
        assert.strictEqual(mockFtpClient.downloadTo.mock.calls[0].arguments[1], `input/${name}`);
      }
    });

    it('should get file with compression', async () => {
      const fileInfo = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      utilsExports.compress.mock.mockImplementation(async () => undefined);

      const configurationWithCompression = {
        ...configuration,
        settings: { ...configuration.settings, compression: true }
      };

      const southWithCompression = new SouthFtp(configurationWithCompression, addContentCallback, southCacheRepository, 'cacheFolder');
      await southWithCompression.start();

      const item = configuration.items[0];
      await southWithCompression.getFile(fileInfo, item, new PreservedFiles());

      assert.deepStrictEqual(utilsExports.compress.mock.calls[0].arguments[0], path.resolve('cacheFolder', 'tmp', 'test.csv'));
      assert.deepStrictEqual(utilsExports.compress.mock.calls[0].arguments[1], path.resolve('cacheFolder', 'tmp', 'test.csv.gz'));
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], {
        type: 'any',
        filePath: path.resolve('cacheFolder', 'tmp', 'test.csv.gz')
      });
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[3], [item]);
    });

    it('should preserve files when configured', async () => {
      const fileInfo = createMockFileInfo('test.log', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      (southCacheRepository as unknown as SouthCacheRepositoryMock).getItemLastValue.mock.mockImplementation(() => null);

      const item = configuration.items[1]; // preserveFiles: true
      await south.getFile(fileInfo, item, new PreservedFiles());

      assert.strictEqual(mockFtpClient.remove.mock.calls.length, 0);
    });

    it('should update modifiedTime when file already in filesPreserved', async () => {
      const fileInfo = createMockFileInfo('test.log', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));
      const filesPreserved = new PreservedFiles([{ filename: 'test.log', modifiedTime: 0 }]);

      const item = configuration.items[1]; // preserveFiles: true
      await south.getFile(fileInfo, item, filesPreserved);

      assert.strictEqual(filesPreserved.toStoredValue().length, 1);
      assert.ok(filesPreserved.toStoredValue()[0].modifiedTime > 0);
    });

    it('should handle file removal error', async () => {
      const fileInfo = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      mockFtpClient.remove.mock.mockImplementation(async () => {
        throw new Error('Remove failed');
      });

      const item = configuration.items[0];
      await south.getFile(fileInfo, item, new PreservedFiles());

      assert.deepStrictEqual(mockFtpClient.remove.mock.calls[0].arguments[0], 'input/test.csv');
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], {
        type: 'any',
        filePath: path.resolve('cacheFolder', 'tmp', 'test.csv')
      });
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[3], [item]);
    });

    it('should capture the real error when compression fails and send the file raw instead', async () => {
      const fileInfo = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      utilsExports.compress.mock.mockImplementation(async () => {
        throw new Error('Compression failed');
      });

      const configurationWithCompression = {
        ...configuration,
        settings: { ...configuration.settings, compression: true }
      };
      const southWithCompression = new SouthFtp(configurationWithCompression, addContentCallback, southCacheRepository, 'cacheFolder');
      await southWithCompression.start();

      const item = configuration.items[0];
      await southWithCompression.getFile(fileInfo, item, new PreservedFiles());

      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], {
        type: 'any',
        filePath: path.resolve('cacheFolder', 'tmp', 'test.csv')
      });
      // The real compression error is captured and logged, not swallowed.
      assert.ok(
        logger.error.mock.calls.some(
          (c: { arguments: Array<unknown> }) =>
            c.arguments.some(arg => typeof arg === 'string' && arg.includes('Error compressing file')) &&
            c.arguments.some(arg => typeof arg === 'string' && arg.includes('Compression failed'))
        )
      );
    });

    it('should list files recursively when recursive is true', async () => {
      const configRecursive = {
        ...configuration,
        settings: { ...configuration.settings },
        items: configuration.items.map(item => ({
          ...item,
          settings: { ...item.settings, recursive: true }
        })),
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };
      const southRecursive = new SouthFtp(configRecursive, addContentCallback, southCacheRepository, 'cacheFolder');
      await southRecursive.start();

      const dirEntry = {
        ...createMockFileInfo('subdir', new Date(DateTime.now().minus({ minutes: 2 }).toMillis())),
        name: 'subdir',
        isDirectory: true,
        isFile: false
      } as FileInfo;
      const fileInSubdir = {
        ...createMockFileInfo('file.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis())),
        isDirectory: false,
        isFile: true
      } as FileInfo;
      const fileFailsCondition = {
        ...createMockFileInfo('other.xml', new Date(DateTime.now().minus({ minutes: 2 }).toMillis())),
        isDirectory: false,
        isFile: true
      } as FileInfo;

      let listCallCount = 0;
      mockFtpClient.list.mock.mockImplementation(async () => {
        listCallCount++;
        if (listCallCount === 1) return [dirEntry];
        return [fileInSubdir, fileFailsCondition];
      });

      const item = configRecursive.items[0];
      const result = await southRecursive.listFiles(item, new PreservedFiles());

      assert.deepStrictEqual(mockFtpClient.list.mock.calls[0].arguments[0], 'input');
      assert.deepStrictEqual(mockFtpClient.list.mock.calls[1].arguments[0], 'input/subdir');
      assert.strictEqual(result.length, 1);
      assert.strictEqual(result[0].name, 'subdir/file.csv');
    });

    it('should forget the preserved files only when they are missing from a complete listing', async () => {
      const stored = ['file.csv', 'other.txt', 'deleted.csv', 'subdir/file.csv', 'subdir/deleted.csv'].map(filename => ({
        filename,
        modifiedTime: 1000
      }));
      southCacheRepository.getItemLastValue = mock.fn(() => ({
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
      const root = [
        { name: 'file.csv', isFile: true, isDirectory: false },
        { name: 'other.txt', isFile: true, isDirectory: false },
        { name: 'subdir', isFile: false, isDirectory: true }
      ] as Array<FileInfo>;
      const subFolder = [root[0]];
      const setListing = (list: (folder?: string) => Array<FileInfo>) =>
        mockFtpClient.list.mock.mockImplementation(async (folder?: string) => list(folder));

      setListing(folder => (folder === 'input' ? root : subFolder));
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
      const configRecursive = {
        ...configuration,
        items: configuration.items.map(item => ({
          ...item,
          settings: { ...item.settings, recursive: true }
        }))
      };
      const southRecursive = new SouthFtp(configRecursive, addContentCallback, southCacheRepository, 'cacheFolder');
      await southRecursive.start();

      const dirEntry = {
        ...createMockFileInfo('subdir', new Date(DateTime.now().minus({ minutes: 2 }).toMillis())),
        isDirectory: true,
        isFile: false
      } as FileInfo;
      const preservedFile = {
        ...createMockFileInfo('file.log', new Date(DateTime.now().minus({ minutes: 2 }).toMillis())),
        isDirectory: false,
        isFile: true
      } as FileInfo;
      mockFtpClient.list.mock.mockImplementation(async (remotePath?: string) => (remotePath === 'input' ? [dirEntry] : [preservedFile]));
      // Like the real checkAge: a file already sent and unchanged is filtered out
      utilsExports.checkAge.mock.mockImplementation(
        ((_item: unknown, filename: string, modifiedTime: number, filesPreserved: PreservedFiles) =>
          filesPreserved.getModifiedTime(filename) !== modifiedTime) as () => boolean
      );

      const item = configRecursive.items[1]; // preserveFiles: true
      // The preserved files are stored by their path from the remote folder
      const filesPreserved = new PreservedFiles([{ filename: 'subdir/file.log', modifiedTime: preservedFile.modifiedAt!.getTime() }]);
      const result = await southRecursive.listFiles(item, filesPreserved);

      assert.strictEqual(result.length, 0);
    });

    it('should query files with file that has zero size', async () => {
      const fileWithNoSize = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));
      fileWithNoSize.size = 0;

      mockFtpClient.list.mock.mockImplementation(async () => [fileWithNoSize]);

      await south.directQuery([configuration.items[0]]);

      assert.deepStrictEqual(mockFtpClient.downloadTo.mock.calls[0].arguments[0], path.resolve('cacheFolder', 'tmp', 'test.csv'));
    });

    it('should query files and use workUnitLogCtx for structured logging', async () => {
      const fileInfo = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      mockFtpClient.list.mock.mockImplementation(async () => [fileInfo]);

      await south.directQuery([configuration.items[0]]);

      assert.deepStrictEqual(mockFtpClient.list.mock.calls[0].arguments[0], 'input');
      assert.deepStrictEqual(mockFtpClient.downloadTo.mock.calls[0].arguments[0], path.resolve('cacheFolder', 'tmp', 'test.csv'));
      assert.deepStrictEqual(mockFtpClient.downloadTo.mock.calls[0].arguments[1], 'input/test.csv');
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], {
        type: 'any',
        filePath: path.resolve('cacheFolder', 'tmp', 'test.csv')
      });
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[3], [configuration.items[0]]);
      assert.ok(
        utilsExports.workUnitLogCtx.mock.calls.some(c => Array.isArray(c.arguments[0]) && c.arguments[0][0] === configuration.items[0])
      );
    });

    it('should respect max files limit and skip remaining files', async () => {
      const configWithLimit = {
        ...configuration,
        settings: { ...configuration.settings },
        items: configuration.items.map(item => ({
          ...item,
          settings: { ...item.settings, maxFiles: 2, maxSize: 0 }
        })),
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };
      const southWithLimit = new SouthFtp(configWithLimit, addContentCallback, southCacheRepository, 'cacheFolder');
      await southWithLimit.start();

      const file1 = createMockFileInfo('file1.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));
      const file2 = createMockFileInfo('file2.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));
      const file3 = createMockFileInfo('file3.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      mockFtpClient.list.mock.mockImplementation(async () => [file1, file2, file3]);

      await southWithLimit.directQuery([configWithLimit.items[0]]);

      assert.strictEqual(mockFtpClient.downloadTo.mock.calls.length, 2);
      assert.ok(logIncludes(logger.debug, 'Max files limit (2) reached for item item1, skipping remaining files'));
    });

    it('should respect max files limit and stop file query across items', async () => {
      const configWithLimit = {
        ...configuration,
        settings: { ...configuration.settings },
        items: configuration.items.map(item => ({
          ...item,
          settings: { ...item.settings, maxFiles: 2, maxSize: 0 }
        })),
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };
      const southWithLimit = new SouthFtp(configWithLimit, addContentCallback, southCacheRepository, 'cacheFolder');
      await southWithLimit.start();

      const file1 = createMockFileInfo('file1.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));
      const file2 = createMockFileInfo('file2.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));
      const file3 = createMockFileInfo('file3.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      mockFtpClient.list.mock.mockImplementationOnce(async () => [file1, file2, file3]);

      await southWithLimit.directQuery(configWithLimit.items);

      assert.strictEqual(mockFtpClient.downloadTo.mock.calls.length, 2);
      assert.ok(logIncludes(logger.debug, 'Max files limit (2) reached for item item1, skipping remaining files'));
    });

    it('should respect max size limit and skip remaining files', async () => {
      const configWithLimit = {
        ...configuration,
        settings: { ...configuration.settings },
        items: configuration.items.map(item => ({
          ...item,
          settings: { ...item.settings, maxFiles: 0, maxSize: 1 }
        })),
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };
      const southWithLimit = new SouthFtp(configWithLimit, addContentCallback, southCacheRepository, 'cacheFolder');
      await southWithLimit.start();

      const file1 = createMockFileInfo('file1.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));
      file1.size = 600 * 1024;
      const file2 = createMockFileInfo('file2.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));
      file2.size = 600 * 1024;

      mockFtpClient.list.mock.mockImplementation(async () => [file1, file2]);

      await southWithLimit.directQuery([configWithLimit.items[0]]);

      assert.strictEqual(mockFtpClient.downloadTo.mock.calls.length, 1);
      assert.ok(logIncludes(logger.debug, 'Max size limit (1 MB) reached for item item1, skipping remaining files'));
    });

    it('should respect max size limit and stop file query across items', async () => {
      const configWithLimit = {
        ...configuration,
        settings: { ...configuration.settings },
        items: configuration.items.map(item => ({
          ...item,
          settings: { ...item.settings, maxFiles: 0, maxSize: 1 }
        })),
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };
      const southWithLimit = new SouthFtp(configWithLimit, addContentCallback, southCacheRepository, 'cacheFolder');
      await southWithLimit.start();

      const file1 = createMockFileInfo('file1.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));
      file1.size = 512 * 1024;
      const file2 = createMockFileInfo('file2.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));
      file2.size = 512 * 1024;
      const file3 = createMockFileInfo('file3.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      mockFtpClient.list.mock.mockImplementation(async () => [file1, file2, file3]);

      await southWithLimit.directQuery(configWithLimit.items);

      assert.strictEqual(mockFtpClient.downloadTo.mock.calls.length, 2);
      assert.ok(logIncludes(logger.debug, 'Max size limit (1 MB) reached for item item1, skipping remaining files'));
    });

    it('should start a connector with a different id', async () => {
      const configWithDifferentId = { ...configuration, id: 'southId-not-test' };
      const newSouth = new SouthFtp(configWithDifferentId, addContentCallback, southCacheRepository, 'cacheFolder');

      (logger.debug as Mock<(...args: Array<unknown>) => unknown>).mock.resetCalls();
      await newSouth.start();

      assert.ok(logIncludes(logger.debug, 'enabled'));
    });

    it('should handle download error', async () => {
      const fileInfo = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      mockFtpClient.downloadTo.mock.mockImplementation(async () => {
        throw new Error('Download failed');
      });

      const item = configuration.items[0];
      await assert.rejects(south.getFile(fileInfo, item, new PreservedFiles()), new Error('Download failed'));
    });

    it('should handle file unlink error after compression', async () => {
      const fileInfo = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      mock.method(fs, 'unlink', async () => {
        throw new Error('Unlink failed');
      });

      const configurationWithCompression = {
        ...configuration,
        settings: { ...configuration.settings, compression: true }
      };
      const southWithCompression = new SouthFtp(configurationWithCompression, addContentCallback, southCacheRepository, 'cacheFolder');
      await southWithCompression.start();

      const item = configuration.items[0];
      await southWithCompression.getFile(fileInfo, item, new PreservedFiles());

      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], {
        type: 'any',
        filePath: path.resolve('cacheFolder', 'tmp', 'test.csv.gz')
      });
    });

    it('should handle empty username and password', async () => {
      const configWithoutCredentials = {
        ...configuration,
        settings: { ...configuration.settings, username: '', password: '' }
      };
      const southWithoutCredentials = new SouthFtp(configWithoutCredentials, addContentCallback, southCacheRepository, 'cacheFolder');

      mockFtpClient.access.mock.resetCalls();
      await southWithoutCredentials.testConnection();

      assert.deepStrictEqual(mockFtpClient.access.mock.calls[0].arguments[0], {
        host: '127.0.0.1',
        port: 21,
        user: '',
        password: '',
        secure: false
      });
    });

    it('should handle preserveFiles with ignoreModifiedDate true', () => {
      const fileInfo = createMockFileInfo('test.txt', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));
      const item = configuration.items[2]; // preserveFiles: true, ignoreModifiedDate: true

      const result = south.checkCondition(item, fileInfo, new PreservedFiles());
      assert.strictEqual(result, true);
    });

    it('should handle regex not matching', () => {
      const fileInfo = createMockFileInfo('test.xml', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));
      const item = configuration.items[0]; // regex: '.*.csv'

      const result = south.checkCondition(item, fileInfo, new PreservedFiles());
      assert.strictEqual(result, false);
    });

    it('should handle try-catch blocks properly in getFile with compression error and unlink error', async () => {
      const fileInfo = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      utilsExports.compress.mock.mockImplementation(async () => {
        throw new Error('Compression failed');
      });
      mock.method(fs, 'unlink', async () => {
        throw new Error('Unlink failed');
      });

      const configurationWithCompression = {
        ...configuration,
        settings: { ...configuration.settings, compression: true }
      };
      const southWithCompression = new SouthFtp(configurationWithCompression, addContentCallback, southCacheRepository, 'cacheFolder');
      await southWithCompression.start();

      const item = configuration.items[0];
      await southWithCompression.getFile(fileInfo, item, new PreservedFiles());

      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], {
        type: 'any',
        filePath: path.resolve('cacheFolder', 'tmp', 'test.csv')
      });
    });

    it('should handle password decryption', async () => {
      encryptionExports.encryptionService.decryptText.mock.mockImplementation(async () => 'decrypted-password');

      const configWithEncryptedPassword = {
        ...configuration,
        settings: { ...configuration.settings, password: 'encrypted-password' }
      };
      const southWithEncryptedPassword = new SouthFtp(configWithEncryptedPassword, addContentCallback, southCacheRepository, 'cacheFolder');

      await southWithEncryptedPassword.testConnection();

      assert.ok(encryptionExports.encryptionService.decryptText.mock.calls.some(c => c.arguments[0] === 'encrypted-password'));
      assert.deepStrictEqual(mockFtpClient.access.mock.calls[0].arguments[0], {
        host: '127.0.0.1',
        port: 21,
        user: 'user',
        password: 'decrypted-password',
        secure: false
      });
    });

    it('should handle file with modifiedAt date that is newer than cached version', () => {
      const fileInfo = createMockFileInfo('test.log', new Date(DateTime.now().minus({ minutes: 1 }).toMillis()));

      (southCacheRepository as unknown as SouthCacheRepositoryMock).getItemLastValue.mock.mockImplementation(() => ({
        itemId: 'id2',
        groupId: null,
        queryTime: null,
        trackedInstant: null,
        value: [{ filename: 'test.log', modifiedTime: DateTime.now().minus({ minutes: 5 }).toMillis() }]
      }));

      const item = configuration.items[1]; // preserveFiles: true, ignoreModifiedDate: false
      const result = south.checkCondition(item, fileInfo, new PreservedFiles());

      assert.strictEqual(result, true);
    });

    it('should handle file with undefined modifiedAt date in getFile', async () => {
      const fileInfoWithoutDate: FileInfo = {
        name: 'test.csv',
        type: '-' as unknown as FileInfo['type'],
        size: 100,
        modifiedAt: undefined,
        rawModifiedAt: '',
        permissions: { user: 6, group: 4, world: 4 },
        hardLinkCount: 1,
        link: undefined,
        group: 'group',
        user: 'user',
        uniqueID: 'unique',
        isDirectory: false,
        isSymbolicLink: false,
        isFile: true,
        date: new Date()
      } as unknown as FileInfo;

      const item = configuration.items[1]; // preserveFiles: true
      await south.getFile(fileInfoWithoutDate, item, new PreservedFiles());

      assert.ok(mockFtpClient.downloadTo.mock.calls.length > 0);
    });

    it('should handle file unlink error in non-compression mode', async () => {
      const fileInfo = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      mock.method(fs, 'unlink', async () => {
        throw new Error('Unlink failed');
      });

      const item = configuration.items[0];
      await south.getFile(fileInfo, item, new PreservedFiles());

      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], {
        type: 'any',
        filePath: path.resolve('cacheFolder', 'tmp', 'test.csv')
      });
    });

    it('should handle compression error and unlink error', async () => {
      const fileInfo = createMockFileInfo('test.csv', new Date(DateTime.now().minus({ minutes: 2 }).toMillis()));

      utilsExports.compress.mock.mockImplementation(async () => {
        throw new Error('Compression failed');
      });
      mock.method(fs, 'unlink', async () => {
        throw new Error('Unlink failed');
      });

      const configurationWithCompression = {
        ...configuration,
        settings: { ...configuration.settings, compression: true }
      };
      const southWithCompression = new SouthFtp(configurationWithCompression, addContentCallback, southCacheRepository, 'cacheFolder');
      await southWithCompression.start();

      const item = configuration.items[0];
      await southWithCompression.getFile(fileInfo, item, new PreservedFiles());

      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments[1], {
        type: 'any',
        filePath: path.resolve('cacheFolder', 'tmp', 'test.csv')
      });
    });
  });
});
