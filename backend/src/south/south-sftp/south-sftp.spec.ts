import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import { DateTime } from 'luxon';
import type { FileInfo } from 'ssh2-sftp-client';

import type { SouthSFTPItemSettings, SouthSFTPSettings } from '../../../shared/model/connector/south-settings.model';

import type { SouthConnectorEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import SouthCacheRepositoryMock from '../../tests/__mocks__/repository/cache/south-cache-repository.mock';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { mockModule, reloadModule } from '../../tests/utils/test-utils';
import type SouthSftpClass from './south-sftp';

const nodeRequire = createRequire(import.meta.url);

// Shared across all describe blocks so the same mock closure always returns the active logger
let activeSftpLogger: PinoLogger | null = null;

const encryptionServiceMock = new EncryptionServiceMock('', '');

interface SftpCallbacks {
  error?: (error: unknown) => void;
  end?: () => void;
  close?: () => void;
}

const mockSftpClient = {
  connect: mock.fn(async () => undefined),
  list: mock.fn(async (_folder?: string, _callback?: (fi: FileInfo) => boolean) => [] as Array<FileInfo>),
  fastGet: mock.fn(async () => undefined),
  stat: mock.fn(async (_path: string) => ({}) as Partial<FileInfo>),
  delete: mock.fn(async () => undefined),
  end: mock.fn(async () => undefined)
};

// Captures the callbacks object passed to `new sftpClient(name, callbacks)` on the most recent
// construction, so tests can simulate the underlying ssh2 socket's 'close'/'error' events by
// invoking these directly.
let lastSftpCallbacks: SftpCallbacks | undefined;

// Kept as the raw Mock instance (not cast to a constructor type) so tests can call `.mock.*` on
// it directly; only the module-export wiring below needs the constructor-shaped view.
const sftpClientDefaultFn = mock.fn(function (_name?: string, callbacks?: SftpCallbacks) {
  lastSftpCallbacks = callbacks;
  return mockSftpClient;
});
const sftpClientExports = {
  __esModule: true,
  default: sftpClientDefaultFn as unknown as new (name?: string, callbacks?: SftpCallbacks) => typeof mockSftpClient
};
(sftpClientDefaultFn as unknown as Record<string, unknown>)['default'] = sftpClientDefaultFn;

const utilsExports = {
  checkAge: mock.fn(() => true),
  compress: mock.fn(async () => undefined),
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

describe('SouthSFTP', () => {
  let SouthSftp: typeof SouthSftpClass;
  let south: SouthSftpClass;

  const logger = new PinoLogger();
  const addContentCallback = mock.fn(async (_southId: string, _data: unknown, _queryTime: string, _items: unknown) => undefined);
  const southCacheRepository = new SouthCacheRepositoryMock() as unknown as SouthCacheRepository;

  const configuration: SouthConnectorEntity<SouthSFTPSettings, SouthSFTPItemSettings> = {
    id: 'southId',
    name: 'south',
    type: 'sftp',
    description: 'my test connector',
    enabled: true,
    settings: {
      host: '127.0.0.1',
      port: 2222,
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
      }
    ],
    groups: [],
    createdBy: '',
    updatedBy: '',
    createdAt: '',
    updatedAt: ''
  };

  before(() => {
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, 'ssh2-sftp-client', sftpClientExports);
    mockModule(nodeRequire, '../../service/encryption.service', {
      __esModule: true,
      encryptionService: encryptionServiceMock
    });
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => activeSftpLogger) },
      default: class {}
    });

    SouthSftp = reloadModule<{ default: typeof SouthSftpClass }>(nodeRequire, './south-sftp').default;
  });

  beforeEach(() => {
    activeSftpLogger = logger;
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW).getTime() });
    sftpClientDefaultFn.mock.resetCalls();
    lastSftpCallbacks = undefined;
    mockSftpClient.connect = mock.fn(async () => undefined);
    mockSftpClient.list = mock.fn(async (_folder?: string, _callback?: (fi: FileInfo) => boolean) => [] as Array<FileInfo>);
    mockSftpClient.fastGet = mock.fn(async () => undefined);
    mockSftpClient.stat = mock.fn(async (_path: string) => ({}) as Partial<FileInfo>);
    mockSftpClient.delete = mock.fn(async () => undefined);
    mockSftpClient.end = mock.fn(async () => undefined);
    utilsExports.checkAge.mock.mockImplementation(() => true);
    utilsExports.compress.mock.mockImplementation(async () => undefined);
    utilsExports.getErrorMessage.mock.resetCalls();
    utilsExports.workUnitLogCtx.mock.resetCalls();
    addContentCallback.mock.resetCalls();
    encryptionServiceMock.decryptText.mock.resetCalls();
    mock.method(fs, 'unlink', async () => undefined);
    logger.debug.mock.resetCalls();
    logger.info.mock.resetCalls();
    logger.warn.mock.resetCalls();
    logger.error.mock.resetCalls();

    south = new SouthSftp(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  describe('connect / disconnect / reconnect', () => {
    it('should properly connect and establish a persistent client', async () => {
      await south.connect();

      assert.strictEqual(sftpClientDefaultFn.mock.calls.length, 1);
      assert.strictEqual(mockSftpClient.connect.mock.calls.length, 1);
      assert.strictEqual((south as unknown as Record<string, unknown>)['client'], mockSftpClient);
      assert.ok(logIncludes(logger.debug, 'Connecting to SFTP server 127.0.0.1:2222'));
      assert.ok(logIncludes(logger.info, 'Connected to SFTP server 127.0.0.1:2222'));
    });

    it('should reuse the same persistent client across multiple listFiles/getFile calls', async () => {
      await south.connect();
      const fileInfo = { name: 'file1', size: 100, modifyTime: DateTime.now().toMillis() } as FileInfo;
      mockSftpClient.list.mock.mockImplementation(async () => [fileInfo]);

      await south.listFiles(configuration.items[0], new PreservedFiles());
      await south.getFile(fileInfo, configuration.items[0], new PreservedFiles());
      await south.listFiles(configuration.items[0], new PreservedFiles());

      assert.strictEqual(sftpClientDefaultFn.mock.calls.length, 1);
      assert.strictEqual(mockSftpClient.connect.mock.calls.length, 1);
      assert.strictEqual(mockSftpClient.end.mock.calls.length, 0);
    });

    it('should schedule a reconnect when connect() fails', async () => {
      mockSftpClient.connect.mock.mockImplementation(async () => {
        throw new Error('connect error');
      });

      await south.connect();

      assert.strictEqual((south as unknown as Record<string, unknown>)['client'], null);
      assert.ok(logIncludes(logger.error, 'Error while connecting to SFTP server 127.0.0.1:2222: connect error'));

      mockSftpClient.connect.mock.mockImplementation(async () => undefined);
      mock.timers.tick(configuration.settings.retryInterval);
      await Promise.resolve();
      await Promise.resolve();

      assert.strictEqual(sftpClientDefaultFn.mock.calls.length, 2);
    });

    it('should not schedule a reconnect on connect error when disconnecting is true', async () => {
      const disconnectMock = mock.fn(async (): Promise<void> => undefined);
      south.disconnect = disconnectMock;
      (south as unknown as Record<string, unknown>)['disconnecting'] = true;
      mockSftpClient.connect.mock.mockImplementation(async () => {
        throw new Error('connect error');
      });

      await south.connect();

      assert.strictEqual(disconnectMock.mock.calls.length, 1);
      mock.timers.tick(configuration.settings.retryInterval);
      assert.strictEqual(sftpClientDefaultFn.mock.calls.length, 1);
    });

    it('should properly disconnect an active client', async () => {
      await south.connect();

      await south.disconnect();

      assert.strictEqual(mockSftpClient.end.mock.calls.length, 1);
      assert.strictEqual((south as unknown as Record<string, unknown>)['client'], null);
      assert.ok(logIncludes(logger.info, 'Disconnected from SFTP server 127.0.0.1:2222'));
    });

    it('should properly disconnect without an active client', async () => {
      await south.disconnect();
      assert.strictEqual(mockSftpClient.end.mock.calls.length, 0);
    });

    it('should log and still null the client if end() throws during disconnect', async () => {
      await south.connect();
      mockSftpClient.end.mock.mockImplementation(async () => {
        throw new Error('end error');
      });

      await south.disconnect();

      assert.strictEqual((south as unknown as Record<string, unknown>)['client'], null);
      assert.ok(logIncludes(logger.error, 'Error while disconnecting from SFTP server 127.0.0.1:2222: end error'));
    });

    it('should clear a pending reconnect timeout on disconnect', async () => {
      (south as unknown as Record<string, unknown>)['reconnectTimeout'] = setTimeout(() => null, 1000);

      await south.disconnect();

      assert.strictEqual((south as unknown as Record<string, unknown>)['reconnectTimeout'], null);
    });

    it('should proactively reconnect when the client reports an unexpected close', async () => {
      await south.connect();
      assert.ok(lastSftpCallbacks?.close);

      lastSftpCallbacks!.close!();
      // The close handler is fire-and-forget (not awaited by ssh2-sftp-client) — flush microtasks.
      await flushMicrotasks();

      assert.strictEqual((south as unknown as Record<string, unknown>)['client'], null);
      assert.ok(logIncludes(logger.warn, 'SFTP client closed unexpectedly'));

      mock.timers.tick(configuration.settings.retryInterval);
      await flushMicrotasks();
      assert.strictEqual(sftpClientDefaultFn.mock.calls.length, 2);
    });

    it('should proactively reconnect when the client reports an unexpected error', async () => {
      await south.connect();
      assert.ok(lastSftpCallbacks?.error);

      lastSftpCallbacks!.error!(new Error('socket reset'));
      await flushMicrotasks();

      assert.strictEqual((south as unknown as Record<string, unknown>)['client'], null);
      assert.ok(logIncludes(logger.warn, 'SFTP client error: socket reset'));

      mock.timers.tick(configuration.settings.retryInterval);
      await flushMicrotasks();
      assert.strictEqual(sftpClientDefaultFn.mock.calls.length, 2);
    });

    it('should ignore a close callback triggered while we are disconnecting ourselves', async () => {
      await south.connect();
      (south as unknown as Record<string, unknown>)['disconnecting'] = true;

      lastSftpCallbacks!.close!();
      await flushMicrotasks();

      assert.strictEqual(sftpClientDefaultFn.mock.calls.length, 1);
      mock.timers.tick(configuration.settings.retryInterval);
      assert.strictEqual(sftpClientDefaultFn.mock.calls.length, 1);
    });

    it('should throw from listFiles when the client is not connected', async () => {
      await assert.rejects(south.listFiles(configuration.items[0], new PreservedFiles()), new Error('SFTP client is not connected'));
      assert.strictEqual(mockSftpClient.list.mock.calls.length, 0);
    });

    it('should throw from getFile when the client is not connected', async () => {
      const fileInfo = { name: 'myFile1', size: 123 } as FileInfo;
      await assert.rejects(
        south.getFile(fileInfo, configuration.items[0], new PreservedFiles()),
        new Error('SFTP client is not connected')
      );
      assert.strictEqual(mockSftpClient.fastGet.mock.calls.length, 0);
    });
  });

  describe('when the server stops answering', () => {
    const never = () => new Promise<never>(() => undefined);

    beforeEach(async () => {
      mock.timers.reset();
      mock.timers.enable({
        apis: ['Date', 'setTimeout', 'setInterval'],
        now: new Date(testData.constants.dates.FAKE_NOW).getTime()
      });
      await south.connect();
      sftpClientDefaultFn.mock.resetCalls();
    });

    it('should fail the query, close the connection and reconnect once', async () => {
      mockSftpClient.list.mock.mockImplementation(never);
      const query = assert.rejects(
        south.directQuery([configuration.items[0]]),
        new Error('No response from the SFTP server for 300 s (listing of "input")')
      );

      mock.timers.tick(300_000);
      await query;

      assert.strictEqual(mockSftpClient.end.mock.calls.length, 1);
      assert.strictEqual((south as unknown as Record<string, unknown>)['client'], null);
      mock.timers.tick(configuration.settings.retryInterval);
      await flushMicrotasks();
      assert.strictEqual(sftpClientDefaultFn.mock.calls.length, 1);
    });

    it('should not reconnect when the connector is stopped after the failed query', async () => {
      mockSftpClient.list.mock.mockImplementation(never);
      const query = assert.rejects(south.directQuery([configuration.items[0]]));
      mock.timers.tick(300_000);
      await query;

      await south.stop();

      mock.timers.tick(configuration.settings.retryInterval * 2);
      await flushMicrotasks();
      assert.strictEqual(sftpClientDefaultFn.mock.calls.length, 0);
    });

    it('should leave the connection opened since when a query stop() did not wait for fails', async () => {
      mockSftpClient.list.mock.mockImplementation(never);
      const query = assert.rejects(
        south['runContext'].run({ items: [configuration.items[0]], cancelled: true, abandoned: true }, () =>
          south.directQuery([configuration.items[0]])
        )
      );
      mock.timers.tick(300_000);
      await query;
      assert.strictEqual(mockSftpClient.end.mock.calls.length, 0);
      assert.strictEqual((south as unknown as Record<string, unknown>)['reconnectTimeout'], null);
    });

    it('should not interrupt a download that progresses', async () => {
      mock.method(south, 'addContent', async () => undefined);
      let finish!: () => void;
      let step!: (totalTransferred: number) => void;
      mockSftpClient.fastGet = mock.fn((_remote: string, _local: string, options: { step: typeof step }) => {
        step = options.step;
        return new Promise<void>(resolve => (finish = resolve));
      }) as unknown as typeof mockSftpClient.fastGet;

      const download = south.getFile({ name: 'file1.csv', size: 100 } as FileInfo, configuration.items[0], new PreservedFiles());
      for (let i = 1; i <= 5; i++) {
        mock.timers.tick(290_000);
        step(i);
      }
      finish();
      await download;

      assert.strictEqual(mockSftpClient.end.mock.calls.length, 0);
    });

    it('should send the downloaded file and reconnect when the removal gets no answer', async () => {
      const addContentMock = mock.method(south, 'addContent', async () => undefined);
      mockSftpClient.stat.mock.mockImplementation(async () => ({ size: 100 }));
      mockSftpClient.delete.mock.mockImplementation(never);

      const download = south.getFile({ name: 'file1.csv', size: 100 } as FileInfo, configuration.items[0], new PreservedFiles());
      await flushMicrotasks();
      mock.timers.tick(300_000);
      await download;

      assert.strictEqual(addContentMock.mock.calls.length, 1);
      assert.ok(logIncludes(logger.error, 'Error while removing "input/file1.csv": No response from the SFTP server for 300 s'));
      mock.timers.tick(configuration.settings.retryInterval);
      await flushMicrotasks();
      assert.strictEqual(sftpClientDefaultFn.mock.calls.length, 1);
    });

    it('should disconnect without waiting for the server more than 10 seconds', async () => {
      mockSftpClient.end.mock.mockImplementation(never);
      const disconnection = south.disconnect();

      mock.timers.tick(10_000);
      await disconnection;

      assert.strictEqual((south as unknown as Record<string, unknown>)['client'], null);
      assert.ok(logIncludes(logger.error, 'No response from the SFTP server for 10 s'));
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
      assert.strictEqual(sftpClientDefaultFn.mock.calls.length, 1);
      assert.strictEqual(mockSftpClient.end.mock.calls.length, 1);
    });

    it('should never touch the persistent client in testItem', async () => {
      const sentinelClient = { marker: 'persistent-client-sentinel' };
      (south as unknown as Record<string, unknown>)['client'] = sentinelClient;
      const disconnectSpy = mock.method(south, 'disconnect');
      mockSftpClient.list.mock.mockImplementation(async () => [{ name: 'file.csv', modifyTime: DateTime.now().toMillis() } as FileInfo]);

      const result = await south.testItem(configuration.items[0], testData.south.itemTestingSettings);

      assert.strictEqual((south as unknown as Record<string, unknown>)['client'], sentinelClient);
      assert.strictEqual(disconnectSpy.mock.calls.length, 0);
      assert.strictEqual(sftpClientDefaultFn.mock.calls.length, 1);
      assert.strictEqual(mockSftpClient.end.mock.calls.length, 1);
      assert.strictEqual(result.result.type, 'time-values');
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
        { name: 'a.csv', size: 1, modifyTime: 1000 } as FileInfo,
        { name: 'b.csv', size: 1, modifyTime: 2000 } as FileInfo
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
      mockSftpClient.fastGet = mock.fn(record('download')) as unknown as typeof mockSftpClient.fastGet;
      mockSftpClient.delete = mock.fn(record('remove')) as unknown as typeof mockSftpClient.delete;
      mock.method(south, 'addContent', record('add'));
      const file = { name: 'a.csv', size: 1 } as FileInfo;
      mockSftpClient.stat = mock.fn(async (_path: string) => file);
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
    const createFile = (name: string, modifiedTime: number) => ({ name, size: 100, modifyTime: modifiedTime }) as FileInfo;
    let storedValue: unknown;

    // Same as a scan of the connector, which stores the returned value if the query does not fail
    const scan = async (files: Array<FileInfo>) => {
      mock.method(south, 'listFiles', async (_item: unknown, filesPreserved: PreservedFiles) => {
        files.forEach(file => filesPreserved.markAsListed(file.name));
        return files;
      });
      mockSftpClient.stat = mock.fn(async (remotePath: string) => files.find(file => `input/${file.name}` === remotePath)!);
      storedValue = JSON.parse(JSON.stringify(await south.directQuery([item])));
      return storedValue;
    };
    const failRemoval = () => {
      mockSftpClient.delete = mock.fn(async () => {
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
      assert.strictEqual(mockSftpClient.delete.mock.calls.length, 0);

      assert.deepStrictEqual(await scan([createFile('a.csv', 1000)]), []);
      assert.strictEqual(mockSftpClient.delete.mock.calls.length, 1);
    });

    it('should not send again a file which could not be removed, and only retry to remove it', async () => {
      failRemoval();
      await scan([createFile('a.csv', 1000)]);
      await scan([createFile('a.csv', 1000)]);
      assert.strictEqual(mockSftpClient.delete.mock.calls.length, 2);
      assert.strictEqual(mockSftpClient.fastGet.mock.calls.length, 1);
      assert.strictEqual(addContentCallback.mock.calls.length, 1);

      mockSftpClient.delete = mock.fn(async () => undefined);
      assert.deepStrictEqual(await scan([createFile('a.csv', 1000)]), []);
      assert.strictEqual(mockSftpClient.delete.mock.calls.length, 1);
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
          mockSftpClient.stat = mock.fn(async (_path: string) => currentFile);
          await scanned;
          assert.strictEqual(mockSftpClient.delete.mock.calls.length, 0);
        }
        assert.strictEqual((await scan([{ ...files[0], ...currentFile }]), mockSftpClient.delete.mock.calls.length), 1);
        mockSftpClient.delete.mock.resetCalls();
      }
      // Sent once for each version, except by the scans which only had to remove it
      assert.strictEqual(addContentCallback.mock.calls.length, 4);
    });

    it('should skip the symbolic links and the folders, which cannot be downloaded, and send the files listed after them', async () => {
      const listed = [
        { ...createFile('link.csv', 500), type: 'l', longname: 'lrwxrwxrwx 1 user group 7 Jan 1 2020 link.csv' },
        { ...createFile('folder.csv', 500), type: 'd', longname: 'drwxr-xr-x 2 user group 4096 Jan 1 2020 folder.csv' },
        { ...createFile('a.csv', 1000), type: '-', longname: '-rw-r--r-- 1 user group 100 Jan 1 2020 a.csv' }
      ] as Array<FileInfo>;
      mockSftpClient.list = mock.fn(async (_folder?: string, filter?: (fileInfo: FileInfo) => boolean) => listed.filter(filter!));
      mockSftpClient.stat = mock.fn(async (_path: string) => listed[2]);
      assert.deepStrictEqual(await south.directQuery([item]), []);
      assert.deepStrictEqual(
        mockSftpClient.delete.mock.calls.map(call => call.arguments as Array<unknown>),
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
      mockSftpClient.list = mock.fn(async (_folder?: string, filter?: (fileInfo: FileInfo) => boolean) => listed.filter(filter!));
      mockSftpClient.stat = mock.fn(async (_path: string) => listed[0]);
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

    it('should remember the files already sent when the next one fails', async () => {
      failRemoval();
      const files = [createFile('a.csv', 1000), createFile('b.csv', 1000)];
      for (let i = 0; i < 2; i++) {
        mockSftpClient.fastGet = mock.fn(async (...args: Array<unknown>) => {
          if (args.some(arg => arg === 'input/b.csv')) throw new Error('download error');
          return undefined;
        }) as unknown as typeof mockSftpClient.fastGet;
        await assert.rejects(scan(files), /download error/);
      }
      assert.strictEqual(addContentCallback.mock.calls.length, 1);
    });
  });

  describe('with a connected client', () => {
    beforeEach(async () => {
      await south.start();
    });

    it('directQuery should manage file retrieval', async () => {
      const fileInfo1 = { name: 'file1' } as FileInfo;
      const fileInfo2 = { name: 'file2' } as FileInfo;

      mock.method(
        south,
        'listFiles',
        mock.fn(async () => [fileInfo1, fileInfo2])
      );
      mock.method(
        south,
        'getFile',
        mock.fn(async () => undefined)
      );

      await south.directQuery(configuration.items);

      const listFilesMock = (south.listFiles as unknown as { mock: { calls: Array<{ arguments: Array<unknown> }> } }).mock;
      const getFileMock = (south.getFile as unknown as { mock: { calls: Array<{ arguments: Array<unknown> }> } }).mock;

      assert.strictEqual(listFilesMock.calls.length, 1);
      assert.ok(logIncludes(logger.debug, `Folder ${configuration.items[0].settings.remoteFolder} listed 2 files`));
      assert.strictEqual(getFileMock.calls.length, 2);
      assert.deepStrictEqual(getFileMock.calls[0].arguments[0], fileInfo1);
      assert.deepStrictEqual(getFileMock.calls[0].arguments[1], configuration.items[0]);
      assert.deepStrictEqual(getFileMock.calls[0].arguments[2], new PreservedFiles());
    });

    it('directQuery should reuse filesPreserved from the south cache when available', async () => {
      const preserved = [{ filename: 'cached.csv', modifiedTime: 123 }];
      mock.method(
        southCacheRepository,
        'getItemLastValue',
        mock.fn(() => ({ value: preserved }))
      );
      mock.method(
        south,
        'listFiles',
        mock.fn(async (_item: unknown, filesPreserved: unknown) => {
          assert.deepStrictEqual(filesPreserved, preserved);
          return [];
        })
      );

      const result = await south.directQuery(configuration.items);
      assert.deepStrictEqual(result, preserved);
    });

    it('should respect max files limit and skip remaining files', async () => {
      const configWithLimit: SouthConnectorEntity<SouthSFTPSettings, SouthSFTPItemSettings> = {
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
      const southWithLimit = new SouthSftp(configWithLimit, addContentCallback, southCacheRepository, 'cacheFolder');
      await southWithLimit.start();

      const mtimeMs = DateTime.fromISO(testData.constants.dates.FAKE_NOW).minus({ minutes: 2 }).toMillis();
      const file1 = { name: 'file1.csv', size: 100, modifyTime: mtimeMs } as FileInfo;
      const file2 = { name: 'file2.csv', size: 100, modifyTime: mtimeMs } as FileInfo;
      const file3 = { name: 'file3.csv', size: 100, modifyTime: mtimeMs } as FileInfo;

      mockSftpClient.list.mock.mockImplementation(async () => [file1, file2, file3]);

      await southWithLimit.directQuery([configWithLimit.items[0]]);

      assert.strictEqual(mockSftpClient.fastGet.mock.calls.length, 2);
      assert.ok(logIncludes(logger.debug, 'Max files limit (2) reached for item item1, skipping remaining files'));
    });

    it('should respect max files limit and stop file query across items', async () => {
      const configWithLimit: SouthConnectorEntity<SouthSFTPSettings, SouthSFTPItemSettings> = {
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
      const southWithLimit = new SouthSftp(configWithLimit, addContentCallback, southCacheRepository, 'cacheFolder');
      await southWithLimit.start();

      const mtimeMs = DateTime.fromISO(testData.constants.dates.FAKE_NOW).minus({ minutes: 2 }).toMillis();
      const file1 = { name: 'file1.csv', size: 100, modifyTime: mtimeMs } as FileInfo;
      const file2 = { name: 'file2.csv', size: 100, modifyTime: mtimeMs } as FileInfo;
      const file3 = { name: 'file3.csv', size: 100, modifyTime: mtimeMs } as FileInfo;

      let listCallCount = 0;
      mockSftpClient.list.mock.mockImplementation(async () => {
        listCallCount++;
        return listCallCount === 1 ? [file1, file2, file3] : [];
      });

      await southWithLimit.directQuery(configWithLimit.items);

      assert.strictEqual(mockSftpClient.fastGet.mock.calls.length, 2);
      assert.ok(logIncludes(logger.debug, 'Max files limit (2) reached for item item1, skipping remaining files'));
    });

    it('should respect max size limit and skip remaining files', async () => {
      const configWithLimit: SouthConnectorEntity<SouthSFTPSettings, SouthSFTPItemSettings> = {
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
      const southWithLimit = new SouthSftp(configWithLimit, addContentCallback, southCacheRepository, 'cacheFolder');
      await southWithLimit.start();

      const mtimeMs = DateTime.fromISO(testData.constants.dates.FAKE_NOW).minus({ minutes: 2 }).toMillis();
      const file1 = { name: 'file1.csv', size: 600 * 1024, modifyTime: mtimeMs } as FileInfo;
      const file2 = { name: 'file2.csv', size: 600 * 1024, modifyTime: mtimeMs } as FileInfo;

      mockSftpClient.list.mock.mockImplementation(async () => [file1, file2]);

      await southWithLimit.directQuery([configWithLimit.items[0]]);

      assert.strictEqual(mockSftpClient.fastGet.mock.calls.length, 1);
      assert.ok(logIncludes(logger.debug, 'Max size limit (1 MB) reached for item item1, skipping remaining files'));
    });

    it('should retrieve a single file bigger than max size', async () => {
      const configWithLimit: SouthConnectorEntity<SouthSFTPSettings, SouthSFTPItemSettings> = {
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
      const southWithLimit = new SouthSftp(configWithLimit, addContentCallback, southCacheRepository, 'cacheFolder');
      await southWithLimit.start();

      const mtimeMs = DateTime.fromISO(testData.constants.dates.FAKE_NOW).minus({ minutes: 2 }).toMillis();
      const file1 = { name: 'file1.csv', size: 2 * 1024 * 1024, modifyTime: mtimeMs } as FileInfo;

      mockSftpClient.list.mock.mockImplementation(async () => [file1]);

      await southWithLimit.directQuery([configWithLimit.items[0]]);

      assert.strictEqual(mockSftpClient.fastGet.mock.calls.length, 1);
    });

    it('should respect max size limit and stop file query across items', async () => {
      const configWithLimit: SouthConnectorEntity<SouthSFTPSettings, SouthSFTPItemSettings> = {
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
      const southWithLimit = new SouthSftp(configWithLimit, addContentCallback, southCacheRepository, 'cacheFolder');
      await southWithLimit.start();

      const mtimeMs = DateTime.fromISO(testData.constants.dates.FAKE_NOW).minus({ minutes: 2 }).toMillis();
      const file1 = { name: 'file1.csv', size: 512 * 1024, modifyTime: mtimeMs } as FileInfo;
      const file2 = { name: 'file2.csv', size: 512 * 1024, modifyTime: mtimeMs } as FileInfo;
      const file3 = { name: 'file3.csv', size: 100, modifyTime: mtimeMs } as FileInfo;

      let listCallCount = 0;
      mockSftpClient.list.mock.mockImplementation(async () => {
        listCallCount++;
        return listCallCount === 1 ? [file1, file2, file3] : [];
      });

      await southWithLimit.directQuery(configWithLimit.items);

      assert.strictEqual(mockSftpClient.fastGet.mock.calls.length, 2);
      assert.ok(logIncludes(logger.debug, 'Max size limit (1 MB) reached for item item1, skipping remaining files'));
    });

    it('should write a file in the temp folder whatever the name the server gives', async () => {
      const addContentMock = mock.method(south, 'addContent', async () => undefined);

      for (const name of ['../../outside.csv', '..\\..\\outside.csv', '..']) {
        mockSftpClient.fastGet.mock.resetCalls();
        await south.getFile({ name, size: 123 } as FileInfo, configuration.items[0], new PreservedFiles());

        const [remoteFile, localFile] = mockSftpClient.fastGet.mock.calls[0].arguments as unknown as [string, string];
        assert.strictEqual(remoteFile, `input/${name}`);
        assert.strictEqual(path.dirname(localFile), path.resolve('cacheFolder', 'tmp'));
        assert.ok(!path.basename(localFile).includes('\\'));
      }
      assert.strictEqual(addContentMock.mock.calls.length, 3);
    });

    it('should properly get file using the persistent client', async () => {
      mock.method(
        south,
        'addContent',
        mock.fn(async () => undefined)
      );
      mock.method(fs, 'unlink', async () => undefined);

      const fileInfo = { name: 'myFile1', size: 123 } as FileInfo;
      mockSftpClient.stat.mock.mockImplementation(async () => fileInfo);
      await south.getFile(fileInfo, configuration.items[0], new PreservedFiles());

      // connect() (from start()) is the only connection ever opened.
      assert.strictEqual(mockSftpClient.connect.mock.calls.length, 1);
      assert.strictEqual(mockSftpClient.fastGet.mock.calls.length, 1);
      assert.strictEqual(mockSftpClient.delete.mock.calls.length, 1);
      assert.strictEqual(mockSftpClient.end.mock.calls.length, 0);

      const addContentMock = (south.addContent as unknown as { mock: { calls: Array<{ arguments: Array<unknown> }> } }).mock;
      assert.deepStrictEqual(addContentMock.calls[0].arguments[0], {
        type: 'any',
        filePath: path.resolve('cacheFolder', 'tmp', fileInfo.name)
      });
      assert.strictEqual(addContentMock.calls[0].arguments[1], testData.constants.dates.FAKE_NOW);
      assert.deepStrictEqual(addContentMock.calls[0].arguments[2], [configuration.items[0]]);
      assert.strictEqual(logger.error.mock.calls.length, 0);

      // The downloaded temp file must be cleaned up once it has been sent raw
      assert.strictEqual((fs.unlink as unknown as { mock: { calls: Array<unknown> } }).mock.calls.length, 1);
      assert.deepStrictEqual(
        (
          (fs.unlink as unknown as { mock: { calls: Array<{ arguments: Array<unknown> }> } }).mock.calls[0] as {
            arguments: Array<unknown>;
          }
        ).arguments[0],
        path.resolve('cacheFolder', 'tmp', fileInfo.name)
      );

      // Test delete error — logged, not propagated, and the persistent client stays connected.
      mockSftpClient.delete.mock.mockImplementation(async () => {
        throw new Error('delete error');
      });
      await south.getFile(fileInfo, configuration.items[0], new PreservedFiles());

      assert.ok(
        logIncludes(logger.error, `Error while removing "${configuration.items[0].settings.remoteFolder}/${fileInfo.name}": delete error`)
      );
      assert.strictEqual(addContentMock.calls.length, 2);
      assert.strictEqual(mockSftpClient.end.mock.calls.length, 0);
      assert.strictEqual(mockSftpClient.connect.mock.calls.length, 1);
    });

    it('should log an error but still complete when removing the local temp file fails (no compression)', async () => {
      mock.method(
        south,
        'addContent',
        mock.fn(async () => undefined)
      );
      mock.method(fs, 'unlink', async () => {
        throw new Error('unlink error');
      });

      const fileInfo = { name: 'myFile1', size: 123 } as FileInfo;
      await south.getFile(fileInfo, configuration.items[0], new PreservedFiles());

      const addContentMock = (south.addContent as unknown as { mock: { calls: Array<{ arguments: Array<unknown> }> } }).mock;
      assert.strictEqual(addContentMock.calls.length, 1);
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
      mock.method(
        south,
        'checkCondition',
        mock.fn(() => true)
      );
      mockSftpClient.list.mock.mockImplementation(async (_folder?: string, callback?: (fi: FileInfo) => boolean) => {
        if (callback) callback(fileInfo);
        return [fileInfo];
      });

      const result = await south.listFiles(configuration.items[0], new PreservedFiles());

      assert.strictEqual(mockSftpClient.connect.mock.calls.length, 1);
      assert.strictEqual(mockSftpClient.end.mock.calls.length, 0);
      assert.deepStrictEqual(result, [fileInfo]);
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
        { name: 'file.csv', type: '-' },
        { name: 'other.txt', type: '-' },
        { name: 'subdir', type: 'd' }
      ] as Array<FileInfo>;
      const subFolder = [root[0]];
      const setListing = (list: (folder?: string) => Array<FileInfo>) =>
        mockSftpClient.list.mock.mockImplementation(async (folder?: string, filter?: (file: FileInfo) => boolean) =>
          list(folder).filter(file => !filter || filter(file))
        );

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
        items: configuration.items.map(item => ({ ...item, settings: { ...item.settings, preserveFiles: true, recursive: true } }))
      };
      const southRecursive = new SouthSftp(configRecursive, addContentCallback, southCacheRepository, 'cacheFolder');
      await southRecursive.start();
      const dirEntry = { type: 'd', name: 'subdir' } as FileInfo;
      const preservedFile = { type: '-', name: 'file.csv', size: 100, modifyTime: 1000 } as FileInfo;
      mockSftpClient.list.mock.mockImplementation(async (folder?: string) => (folder === 'input' ? [dirEntry] : [preservedFile]));
      // Like the real checkAge: a file already sent and unchanged is filtered out
      utilsExports.checkAge.mock.mockImplementation(
        ((_item: unknown, filename: string, modifiedTime: number, filesPreserved: PreservedFiles) =>
          filesPreserved.getModifiedTime(filename) !== modifiedTime) as () => boolean
      );

      // The preserved files are stored by their path from the remote folder
      const filesPreserved = new PreservedFiles([{ filename: 'subdir/file.csv', modifiedTime: 1000 }]);
      assert.deepStrictEqual(await southRecursive.listFiles(configRecursive.items[0], filesPreserved), []);
    });

    it('should list files recursively when recursive is true', async () => {
      const configRecursive: SouthConnectorEntity<SouthSFTPSettings, SouthSFTPItemSettings> = {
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
      const southRecursive = new SouthSftp(configRecursive, addContentCallback, southCacheRepository, 'cacheFolder');
      await southRecursive.start();

      const mtimeMs = DateTime.fromISO(testData.constants.dates.FAKE_NOW).minus({ minutes: 2 }).toMillis();
      const dirEntry = { type: 'd', name: 'subdir' } as FileInfo;
      const fileInSubdir = { type: '-', name: 'file.csv', size: 100, modifyTime: mtimeMs } as FileInfo;
      const fileFailsCondition = { type: '-', name: 'other.xml', size: 100, modifyTime: mtimeMs } as FileInfo;

      let listCallCount = 0;
      mockSftpClient.list.mock.mockImplementation(async () => {
        listCallCount++;
        return listCallCount === 1 ? [dirEntry] : [fileInSubdir, fileFailsCondition];
      });

      const item = configRecursive.items[0];
      utilsExports.checkAge.mock.resetCalls();
      const result = await southRecursive.listFiles(item, []);

      const listCalls = mockSftpClient.list.mock.calls;
      assert.ok(listCalls.some(c => c.arguments[0] === 'input'));
      assert.ok(listCalls.some(c => c.arguments[0] === 'input/subdir'));
      assert.strictEqual(result.length, 1);
      assert.strictEqual(result[0].name, 'subdir/file.csv');
      // The preserved files are stored by relative path: the age check must look them up the same way
      assert.ok(utilsExports.checkAge.mock.calls.some(c => (c.arguments as Array<unknown>)[1] === 'subdir/file.csv'));
      assert.ok(!utilsExports.checkAge.mock.calls.some(c => (c.arguments as Array<unknown>)[1] === 'file.csv'));
    });

    it('should update modifiedTime when file already in filesPreserved', async () => {
      const mtimeMs = new Date('2020-02-02T02:02:02.222Z').getTime();
      const fileInfo = { name: 'myFile1', size: 123, modifyTime: mtimeMs } as FileInfo;
      const filesPreserved = new PreservedFiles([{ filename: 'myFile1', modifiedTime: 0 }]);

      mock.method(
        south,
        'addContent',
        mock.fn(async () => undefined)
      );

      await south.getFile(fileInfo, configuration.items[1], filesPreserved);

      assert.strictEqual(filesPreserved.toStoredValue().length, 1);
      assert.strictEqual(filesPreserved.toStoredValue()[0].modifiedTime, mtimeMs);
    });
  });
});

describe('SouthSFTP with preserve file and compression', () => {
  let SouthSftp: typeof SouthSftpClass;
  let south: SouthSftpClass;

  const logger = new PinoLogger();
  const addContentCallback = mock.fn(async (_southId: string, _data: unknown, _queryTime: string, _items: unknown) => undefined);
  const southCacheRepository = new SouthCacheRepositoryMock() as unknown as SouthCacheRepository;

  const configuration: SouthConnectorEntity<SouthSFTPSettings, SouthSFTPItemSettings> = {
    id: 'southId',
    name: 'south',
    type: 'sftp',
    description: 'my test connector',
    enabled: true,
    settings: {
      host: '127.0.0.1',
      port: 2222,
      authentication: 'password',
      username: 'user',
      password: 'pass',
      compression: true,
      retryInterval: 10000
    },
    groups: [],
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
      }
    ],
    createdBy: '',
    updatedBy: '',
    createdAt: '',
    updatedAt: ''
  };

  before(() => {
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, 'ssh2-sftp-client', sftpClientExports);
    mockModule(nodeRequire, '../../service/encryption.service', {
      __esModule: true,
      encryptionService: encryptionServiceMock
    });
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => activeSftpLogger) },
      default: class {}
    });
    SouthSftp = reloadModule<{ default: typeof SouthSftpClass }>(nodeRequire, './south-sftp').default;
  });

  beforeEach(async () => {
    activeSftpLogger = logger;
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW).getTime() });
    sftpClientDefaultFn.mock.resetCalls();
    mockSftpClient.connect = mock.fn(async () => undefined);
    mockSftpClient.list = mock.fn(async (_folder?: string, _callback?: (fi: FileInfo) => boolean) => [] as Array<FileInfo>);
    mockSftpClient.fastGet = mock.fn(async () => undefined);
    mockSftpClient.stat = mock.fn(async (_path: string) => ({}) as Partial<FileInfo>);
    mockSftpClient.delete = mock.fn(async () => undefined);
    mockSftpClient.end = mock.fn(async () => undefined);
    utilsExports.compress.mock.mockImplementation(async () => undefined);
    utilsExports.getErrorMessage.mock.resetCalls();
    utilsExports.workUnitLogCtx.mock.resetCalls();
    addContentCallback.mock.resetCalls();
    encryptionServiceMock.decryptText.mock.resetCalls();

    south = new SouthSftp(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
    await south.start();
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should properly add compressed file and capture the real compression error', async () => {
    const mtimeMs = new Date('2020-02-02T02:02:02.222Z').getTime();
    const fileInfo = { name: 'myFile1', size: 123, modifyTime: mtimeMs } as FileInfo;

    mock.method(
      south,
      'addContent',
      mock.fn(async () => undefined)
    );

    let unlinkCallCount = 0;
    mock.method(
      fs,
      'unlink',
      mock.fn(async () => {
        unlinkCallCount++;
        if (unlinkCallCount === 3) throw new Error('error');
      })
    );

    await south.getFile(fileInfo, configuration.items[1], new PreservedFiles());

    assert.strictEqual(mockSftpClient.fastGet.mock.calls.length, 1);
    assert.strictEqual(utilsExports.compress.mock.calls.length, 1);
    assert.deepStrictEqual(utilsExports.compress.mock.calls[0].arguments, [
      path.resolve('cacheFolder', 'tmp', fileInfo.name),
      `${path.resolve('cacheFolder', 'tmp', 'myFile1')}.gz`
    ]);

    const addContentMock = (south.addContent as unknown as { mock: { calls: Array<{ arguments: Array<unknown> }> } }).mock;
    assert.deepStrictEqual(addContentMock.calls[0].arguments[0], {
      type: 'any',
      filePath: path.resolve('cacheFolder', 'tmp', `${fileInfo.name}.gz`)
    });
    assert.strictEqual(addContentMock.calls[0].arguments[1], testData.constants.dates.FAKE_NOW);
    assert.deepStrictEqual(addContentMock.calls[0].arguments[2], [configuration.items[1]]);
    assert.strictEqual(logger.error.mock.calls.length, 0);
    // The persistent client is never closed per-file.
    assert.strictEqual(mockSftpClient.end.mock.calls.length, 0);

    // Second call — 3rd unlink throws
    fileInfo.name = 'myFile2';
    await south.getFile(fileInfo, configuration.items[1], new PreservedFiles());
    assert.deepStrictEqual(addContentMock.calls[1].arguments[0], {
      type: 'any',
      filePath: `${path.resolve('cacheFolder', 'tmp', 'myFile2')}.gz`
    });
    assert.ok(logIncludes(logger.error, `Error while removing compressed file "${path.resolve('cacheFolder', 'tmp', 'myFile2')}.gz"`));

    // Third call — compress throws: the real error is captured (not swallowed), the file is sent
    // raw, and the downloaded temp file is still cleaned up (the sibling leak fix).
    utilsExports.compress.mock.mockImplementation(async () => {
      throw new Error('compression error');
    });
    await south.getFile(fileInfo, configuration.items[1], new PreservedFiles());
    assert.deepStrictEqual(addContentMock.calls[2].arguments[0], {
      type: 'any',
      filePath: path.resolve('cacheFolder', 'tmp', 'myFile2')
    });
    assert.ok(
      logIncludes(
        logger.error,
        `Error compressing file "${path.resolve('cacheFolder', 'tmp', fileInfo.name)}": compression error. Sending it raw instead.`
      )
    );
    // fs.unlink was called to remove the raw temp file after the compress-failure fallback send.
    assert.ok(unlinkCallCount >= 4);
  });

  it('should clean up the downloaded temp file after sending it raw (no compression)', async () => {
    const configurationWithoutCompression = {
      ...configuration,
      settings: { ...configuration.settings, compression: false }
    };
    const southWithoutCompression = new SouthSftp(configurationWithoutCompression, addContentCallback, southCacheRepository, 'cacheFolder');
    await southWithoutCompression.start();

    const fileInfo = { name: 'myFile1', size: 123, modifyTime: Date.now() } as FileInfo;
    mock.method(
      southWithoutCompression,
      'addContent',
      mock.fn(async () => undefined)
    );
    const unlinkMock = mock.method(fs, 'unlink', async () => undefined);

    await southWithoutCompression.getFile(fileInfo, configuration.items[0], new PreservedFiles());

    assert.ok(unlinkMock.mock.calls.some(c => c.arguments[0] === path.resolve('cacheFolder', 'tmp', fileInfo.name)));
  });

  it('should remove the local temp file after falling back to a raw send when compression fails', async () => {
    const mtimeMs = new Date('2020-02-02T02:02:02.222Z').getTime();
    const fileInfo = { name: 'myFile3', size: 123, modifyTime: mtimeMs } as FileInfo;

    mock.method(
      south,
      'addContent',
      mock.fn(async () => undefined)
    );
    utilsExports.compress = mock.fn(async () => {
      throw new Error('compression error');
    });
    mock.method(
      fs,
      'unlink',
      mock.fn(async () => undefined)
    );

    await south.getFile(fileInfo, configuration.items[1], new PreservedFiles());

    const addContentMock = (south.addContent as unknown as { mock: { calls: Array<{ arguments: Array<unknown> }> } }).mock;
    assert.deepStrictEqual(addContentMock.calls[0].arguments[0], {
      type: 'any',
      filePath: path.resolve('cacheFolder', 'tmp', fileInfo.name)
    });

    const unlinkMock = (fs.unlink as unknown as { mock: { calls: Array<{ arguments: Array<unknown> }> } }).mock;
    assert.strictEqual(unlinkMock.calls.length, 1);
    assert.deepStrictEqual(unlinkMock.calls[0].arguments[0], path.resolve('cacheFolder', 'tmp', fileInfo.name));
  });

  it('should log an error but still complete when removing the local temp file fails after a compression failure fallback', async () => {
    const mtimeMs = new Date('2020-02-02T02:02:02.222Z').getTime();
    const fileInfo = { name: 'myFile4', size: 123, modifyTime: mtimeMs } as FileInfo;

    mock.method(
      south,
      'addContent',
      mock.fn(async () => undefined)
    );
    utilsExports.compress = mock.fn(async () => {
      throw new Error('compression error');
    });
    mock.method(
      fs,
      'unlink',
      mock.fn(async () => {
        throw new Error('unlink error');
      })
    );

    await south.getFile(fileInfo, configuration.items[1], new PreservedFiles());

    const addContentMock = (south.addContent as unknown as { mock: { calls: Array<{ arguments: Array<unknown> }> } }).mock;
    assert.strictEqual(addContentMock.calls.length, 1);
    assert.ok(
      logger.error.mock.calls.some(c =>
        (c.arguments[1] as string).includes(
          `Error while removing file "${path.resolve('cacheFolder', 'tmp', fileInfo.name)}": unlink error`
        )
      )
    );
  });

  it('should update modifiedTime when file already in filesPreserved', async () => {
    const mtimeMs = new Date('2020-02-02T02:02:02.222Z').getTime();
    const fileInfo = { name: 'myFile1', size: 123, modifyTime: mtimeMs } as FileInfo;
    const filesPreserved = new PreservedFiles([{ filename: 'myFile1', modifiedTime: 0 }]);

    mock.method(
      south,
      'addContent',
      mock.fn(async () => undefined)
    );

    await south.getFile(fileInfo, configuration.items[1], filesPreserved);

    assert.strictEqual(filesPreserved.toStoredValue().length, 1);
    assert.strictEqual(filesPreserved.toStoredValue()[0].modifiedTime, mtimeMs);
  });
});

describe('SouthSFTP test connection with private key', () => {
  let SouthSftp: typeof SouthSftpClass;
  let south: SouthSftpClass;

  const logger = new PinoLogger();
  const addContentCallback = mock.fn(async (_southId: string, _data: unknown, _queryTime: string, _items: unknown) => undefined);
  const southCacheRepository = new SouthCacheRepositoryMock() as unknown as SouthCacheRepository;

  const configuration: SouthConnectorEntity<SouthSFTPSettings, SouthSFTPItemSettings> = {
    id: 'southId',
    name: 'south',
    type: 'sftp',
    description: 'my test connector',
    enabled: true,
    settings: {
      host: '127.0.0.1',
      port: 2222,
      authentication: 'private-key',
      privateKey: 'myPrivateKey',
      passphrase: 'myPassphrase',
      username: '',
      compression: false,
      retryInterval: 10000
    },
    groups: [],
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
      }
    ],
    createdBy: '',
    updatedBy: '',
    createdAt: '',
    updatedAt: ''
  };

  before(() => {
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, 'ssh2-sftp-client', sftpClientExports);
    mockModule(nodeRequire, '../../service/encryption.service', {
      __esModule: true,
      encryptionService: encryptionServiceMock
    });
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => activeSftpLogger) },
      default: class {}
    });
    SouthSftp = reloadModule<{ default: typeof SouthSftpClass }>(nodeRequire, './south-sftp').default;
  });

  beforeEach(() => {
    activeSftpLogger = logger;
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date(testData.constants.dates.FAKE_NOW).getTime() });
    sftpClientDefaultFn.mock.resetCalls();
    mockSftpClient.connect = mock.fn(async () => undefined);
    mockSftpClient.list = mock.fn(async (_folder?: string, _callback?: (fi: FileInfo) => boolean) => [] as Array<FileInfo>);
    mockSftpClient.fastGet = mock.fn(async () => undefined);
    mockSftpClient.stat = mock.fn(async (_path: string) => ({}) as Partial<FileInfo>);
    mockSftpClient.delete = mock.fn(async () => undefined);
    mockSftpClient.end = mock.fn(async () => undefined);
    utilsExports.checkAge.mock.mockImplementation(() => true);
    addContentCallback.mock.resetCalls();
    encryptionServiceMock.decryptText.mock.resetCalls();

    south = new SouthSftp(configuration, addContentCallback, southCacheRepository, 'cacheFolder');
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should throw an error if connection fails', async () => {
    mock.method(
      fs,
      'readFile',
      mock.fn(async () => 'key-contents')
    );
    mockSftpClient.connect.mock.mockImplementation(async () => {
      throw new Error('connection fails');
    });

    await assert.rejects(
      south.testConnection(),
      new Error(`Access error on "${configuration.settings.host}:${configuration.settings.port}": connection fails`)
    );
  });

  it('should properly test connection', async () => {
    mock.method(
      fs,
      'access',
      mock.fn(async () => undefined)
    );
    mock.method(
      fs,
      'stat',
      mock.fn(async () => ({ isDirectory: () => true }))
    );
    mock.method(
      fs,
      'readFile',
      mock.fn(async () => 'key-contents')
    );

    const testResult = await south.testConnection();
    assert.deepStrictEqual(testResult, {
      items: [
        { key: 'Host', value: `${configuration.settings.host}:${configuration.settings.port}` },
        { key: 'Username', value: configuration.settings.username }
      ]
    });
    assert.strictEqual(logger.error.mock.calls.length, 0);
    assert.strictEqual(encryptionServiceMock.decryptText.mock.calls.length, 1);
    const readFileMock = fs.readFile as unknown as { mock: { calls: Array<unknown> } };
    assert.strictEqual(readFileMock.mock.calls.length, 1);
    // testConnection() always closes its own local client.
    assert.strictEqual(mockSftpClient.end.mock.calls.length, 1);

    // Without passphrase — no decryptText call
    configuration.settings.passphrase = '';
    await south.testConnection();
    assert.strictEqual(encryptionServiceMock.decryptText.mock.calls.length, 1);
    assert.strictEqual(readFileMock.mock.calls.length, 2);
  });

  it('should test item', async () => {
    mock.method(
      fs,
      'readFile',
      mock.fn(async () => 'key-contents')
    );
    mockSftpClient.list.mock.mockImplementation(async (_folder?: string, callback?: (fi: FileInfo) => boolean) => {
      mock.timers.tick(25);
      const fileInfo = { name: 'file.csv', modifyTime: DateTime.now().toMillis() } as FileInfo;
      if (callback) callback(fileInfo);
      return [fileInfo];
    });

    const result = await south.testItem(configuration.items[0], testData.south.itemTestingSettings);

    assert.deepStrictEqual(result, {
      result: {
        type: 'time-values',
        content: [
          {
            pointId: configuration.items[0].name,
            timestamp: DateTime.fromMillis(DateTime.fromISO(testData.constants.dates.FAKE_NOW).toMillis() + 25)
              .toUTC()
              .toISO(),
            data: { value: 'file.csv' }
          }
        ]
      },
      connectionDuration: 0,
      queryDuration: 25
    });
  });

  it('should test item and throw error', async () => {
    mock.method(
      fs,
      'readFile',
      mock.fn(async () => 'key-contents')
    );
    const error = new Error('Could not list files');
    mockSftpClient.list.mock.mockImplementation(async () => {
      throw error;
    });

    await assert.rejects(south.testItem(configuration.items[0], testData.south.itemTestingSettings), error);
  });
});
