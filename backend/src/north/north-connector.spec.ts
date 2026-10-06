import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import { DateTime } from 'luxon';

import type { OIBusContent, OIBusFileContent } from '../../shared/model/common/content.model';
import type { NorthFileWriterSettings, NorthSettings } from '../../shared/model/connector/north-settings.model';
import type { SouthItemSettings } from '../../shared/model/connector/south-settings.model';
import type { CacheContentUpdateCommand, CacheMetadata } from '../../shared/model/domain/engine.model';

import { CacheMetadataSource, CacheMetadataSourceOriginSouth, OIBusError } from '../model/engine.model';
import type { HistoryQueryItemEntity } from '../model/histor-query.model';
import type { NorthConnectorEntity } from '../model/north-connector.model';
import type { ScanMode } from '../model/scan-mode.model';
import type {
  SouthConnectorEntityLight,
  SouthConnectorItemEntity,
  SouthConnectorItemEntityLight,
  SouthItemGroupEntity
} from '../model/south-connector.model';
import type { NorthTransformerWithOptions, SourceOriginSouth } from '../model/transformer.model';
import CacheServiceMock from '../tests/__mocks__/service/cache/cache-service.mock';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import OIBusTransformerMock from '../tests/__mocks__/service/transformers/oibus-transformer.mock';
import testData from '../tests/utils/test-data';
import { flushPromises, mockModule, reloadModule } from '../tests/utils/test-utils';
import type NorthConnectorClass from './north-connector';
import type NorthFileWriterClass from './north-file-writer/north-file-writer';

const nodeRequire = createRequire(import.meta.url);

// Grab the real node:fs and node:stream exports objects and mutate them in-place.
// tsx compiles `import { createReadStream } from 'node:fs'` as namespace access,
// so the SUT holds a reference to the same exports object.
const realFs = nodeRequire('node:fs') as Record<string, unknown>;
const realStream = nodeRequire('node:stream') as Record<string, unknown>;
const realReadable = realStream['Readable'] as Record<string, unknown>;

describe('NorthConnector', () => {
  let NorthFileWriter: typeof NorthFileWriterClass;

  const logger = new PinoLogger();
  const anotherLogger = new PinoLogger();

  // Shared mutable mock instances
  let cacheService: CacheServiceMock;
  const oiBusTransformer = new OIBusTransformerMock();

  const cronMockInstance = { stop: mock.fn() };
  const cronExports = {
    CronJob: mock.fn(function (_cron: unknown, _callback: () => void) {
      return cronMockInstance;
    })
  };

  // Mock stream object returned by createReadStream and Readable.from
  const mockStream = { close: mock.fn() };

  // Original references to restore after tests
  const origCreateReadStream = realFs['createReadStream'];
  const origReadableFrom = realReadable['from'];

  const utilsExports = {
    createOIBusError: mock.fn((error: unknown) => error),
    delay: mock.fn(async () => undefined),
    dirSize: mock.fn(() => 123),
    generateRandomId: mock.fn(() => '1234567890'),
    validateCronExpression: mock.fn(() => ({ expression: '' }))
  };

  // Faithful re-implementation of the real `runTransformerOnContent` helper (kept in-sync with
  // transformer.service.ts) so that mocking the transformer.service module here does not drop it.
  const transformerServiceExports = {
    createTransformer: mock.fn(() => oiBusTransformer),
    runTransformerOnContent: mock.fn(
      async (
        transformer: {
          transformInMemory: (data: unknown, source: CacheMetadataSource, filename: string | null) => Promise<unknown>;
          transform: (stream: unknown, source: CacheMetadataSource, filename: string | null) => Promise<unknown>;
        },
        data: OIBusContent,
        source: CacheMetadataSource,
        maxElements = 0
      ) => {
        const results: Array<unknown> = [];
        switch (data.type) {
          case 'time-values': {
            const content = data.content;
            if (maxElements > 0 && content.length > maxElements) {
              for (let i = 0; i < content.length; i += maxElements) {
                results.push(await transformer.transformInMemory(content.slice(i, i + maxElements), source, null));
              }
            } else {
              results.push(await transformer.transformInMemory(content, source, null));
            }
            break;
          }
          case 'setpoint':
            results.push(await transformer.transformInMemory(data.content, source, null));
            break;
          case 'any-content':
            results.push(await transformer.transformInMemory(data.content, source, null));
            break;
          case 'any': {
            const randomId = (utilsExports.generateRandomId as () => string)();
            const logicalName = data.filename ?? path.basename(data.filePath);
            const { name, ext } = path.parse(logicalName);
            const cacheFilename = `${name}-${randomId}${ext}`;
            const stream = (realFs['createReadStream'] as (p: string) => unknown)(data.filePath);
            results.push(await transformer.transform(stream, source, cacheFilename));
            break;
          }
        }
        return results;
      }
    )
  };

  before(() => {
    // Patch built-ins in-place before loading the SUT
    realFs['createReadStream'] = mock.fn(() => mockStream);
    realReadable['from'] = mock.fn(() => mockStream);

    mockModule(nodeRequire, 'cron', cronExports);
    mockModule(nodeRequire, '../service/utils', utilsExports);
    mockModule(nodeRequire, '../service/transformer.service', transformerServiceExports);

    // Mock CacheService constructor to return our instance
    mockModule(nodeRequire, '../service/cache/cache.service', {
      __esModule: true,
      default: function () {
        return cacheService;
      }
    });
    mockModule(nodeRequire, '../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => logger) },
      default: class {}
    });

    NorthFileWriter = reloadModule<{ default: typeof NorthFileWriterClass }>(nodeRequire, './north-file-writer/north-file-writer').default;
  });

  const contentToHandle: { filename: string; metadata: CacheMetadata } = {
    filename: 'file1.json',
    metadata: {
      contentFile: 'file1-123456.json',
      contentSize: 100,
      numberOfElement: 3,
      createdAt: testData.constants.dates.DATE_1,
      contentType: 'time-values'
    }
  };

  let north: NorthConnectorClass<NorthSettings>;

  beforeEach(() => {
    cacheService = new CacheServiceMock();

    // Reset logger mock calls
    for (const fn of [logger.trace, logger.debug, logger.info, logger.warn, logger.error]) {
      fn.mock.resetCalls();
    }
    for (const fn of [anotherLogger.trace, anotherLogger.debug, anotherLogger.info, anotherLogger.warn, anotherLogger.error]) {
      fn.mock.resetCalls();
    }

    cronMockInstance.stop.mock.resetCalls();
    cronExports.CronJob = mock.fn(function (_cron: unknown, _callback: () => void) {
      return cronMockInstance;
    });

    // Reset util mocks
    utilsExports.createOIBusError = mock.fn((error: unknown) => error);
    utilsExports.delay = mock.fn(async () => undefined);
    utilsExports.dirSize = mock.fn(() => 123);
    utilsExports.generateRandomId = mock.fn(() => '1234567890');
    utilsExports.validateCronExpression = mock.fn(() => ({ expression: '' }));

    // Reset transformer service
    transformerServiceExports.createTransformer = mock.fn(() => oiBusTransformer);
    oiBusTransformer.transform.mock.resetCalls();

    // Reset in-place fs/stream mocks
    realFs['createReadStream'] = mock.fn(() => mockStream);
    realReadable['from'] = mock.fn(() => mockStream);
    mockStream.close.mock.resetCalls();

    mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: new Date(testData.constants.dates.FAKE_NOW) });

    north = new NorthFileWriter(testData.north.list[0] as NorthConnectorEntity<NorthFileWriterSettings>, cacheService);
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
    cacheService.cacheSizeEventEmitter.removeAllListeners();
    // Restore real fs/stream exports after each test (mock.restoreAll won't touch these)
    realFs['createReadStream'] = origCreateReadStream;
    realReadable['from'] = origReadableFrom;
  });

  // Assign transformers without mutating the shared testData connector: clone the entity (incl. a
  // throttling override of maxNumberOfElements=0 so time-values aren't chunked) and use the setter,
  // which also invalidates the transformer lookup so it is rebuilt on the next cacheContent call.
  const setConnectorTransformers = (transformers: Array<unknown>) => {
    north.connectorConfiguration = {
      ...north['connector'],
      caching: { ...north['connector'].caching, throttling: { ...north['connector'].caching.throttling, maxNumberOfElements: 0 } },
      transformers
    } as unknown as (typeof north)['connector'];
  };

  it('should be properly initialized', async () => {
    await north.start();
    assert.strictEqual(north.isEnabled(), true);
    assert.ok(
      logger.debug.mock.calls.some(
        (c: { arguments: Array<unknown> }) => c.arguments[0] === `North connector "${testData.north.list[0].name}" enabled`
      )
    );
    assert.strictEqual(logger.error.mock.calls.length, 0);
    assert.ok(
      logger.info.mock.calls.some(
        (c: { arguments: Array<unknown> }) =>
          c.arguments[0] === `North connector "${testData.north.list[0].name}" of type ${testData.north.list[0].type} started`
      )
    );
    assert.deepStrictEqual(north.connectorConfiguration, testData.north.list[0]);
  });

  it('should set and get connector configuration', async () => {
    const newConfig = JSON.parse(JSON.stringify(testData.north.list[0]));
    newConfig.name = 'Updated Name';
    newConfig.enabled = false;
    const connectMock = mock.fn(async () => undefined);
    north.connect = connectMock;
    north.connectorConfiguration = newConfig;
    await north.start();
    assert.strictEqual(cacheService.start.mock.calls.length, 1);
    assert.strictEqual(connectMock.mock.calls.length, 0);
    assert.deepStrictEqual(north.connectorConfiguration, newConfig);
  });

  it('should properly update cache size', async () => {
    const mockListener = mock.fn();
    await north.start();
    north.metricsEvent.on('cache-size', mockListener);

    cacheService.cacheSizeEventEmitter.emit('cache-size', { cache: 1, error: 2, archive: 3 });
    assert.strictEqual(mockListener.mock.calls.length, 1);
    assert.deepStrictEqual(mockListener.mock.calls[0].arguments[0], { cache: 1, error: 2, archive: 3 });
  });

  it('should relay cache content size', async () => {
    const mockListener = mock.fn();
    await north.start();
    north.metricsEvent.on('cache-content-size', mockListener);

    cacheService.cacheSizeEventEmitter.emit('cache-content-size', 512);
    assert.strictEqual(mockListener.mock.calls.length, 1);
    assert.strictEqual(mockListener.mock.calls[0].arguments[0], 512);
  });

  it('should add to queue when the triggered scan mode matches the configured trigger scan mode', async () => {
    const addTaskToQueueMock = mock.fn((_taskDescription: { id: string; name: string }) => undefined);
    north.addTaskToQueue = addTaskToQueueMock;
    north.isEnabled = mock.fn((): boolean => true);

    north.trigger(testData.scanMode.list[0]);

    assert.strictEqual(addTaskToQueueMock.mock.calls.length, 1);
    assert.deepStrictEqual(addTaskToQueueMock.mock.calls[0].arguments[0], {
      id: testData.scanMode.list[0].id,
      name: testData.scanMode.list[0].name
    });
  });

  it('should not add to queue when the triggered scan mode does not match the configured trigger scan mode', async () => {
    const addTaskToQueueMock = mock.fn((_taskDescription: { id: string; name: string }) => undefined);
    north.addTaskToQueue = addTaskToQueueMock;
    north.isEnabled = mock.fn((): boolean => true);

    north.trigger(testData.scanMode.list[1]);

    assert.strictEqual(addTaskToQueueMock.mock.calls.length, 0);
  });

  it('should not add to queue when disabled, even if the scan mode matches', async () => {
    const addTaskToQueueMock = mock.fn((_taskDescription: { id: string; name: string }) => undefined);
    north.addTaskToQueue = addTaskToQueueMock;
    north.isEnabled = mock.fn((): boolean => false);

    north.trigger(testData.scanMode.list[0]);

    assert.strictEqual(addTaskToQueueMock.mock.calls.length, 0);
  });

  it('should properly add to queue a new task and trigger next run', async () => {
    await north.start();
    const runMock = mock.fn(async (_taskDescription: { id: string; name: string }) => undefined);
    north.run = runMock;
    north.addTaskToQueue({ id: testData.scanMode.list[0].id, name: testData.scanMode.list[0].name });

    assert.ok(
      !logger.debug.mock.calls.some(
        (c: { arguments: Array<unknown> }) => c.arguments[0] === `Task "${testData.scanMode.list[0].name}" is already in queue`
      )
    );
    assert.strictEqual(runMock.mock.calls.length, 1);
    assert.deepStrictEqual(runMock.mock.calls[0].arguments[0], {
      id: testData.scanMode.list[0].id,
      name: testData.scanMode.list[0].name
    });

    north.addTaskToQueue({ id: testData.scanMode.list[0].id, name: testData.scanMode.list[0].name });
    assert.ok(
      logger.debug.mock.calls.some(
        (c: { arguments: Array<unknown> }) => c.arguments[0] === `Task "${testData.scanMode.list[0].name}" is already in queue`
      )
    );
    assert.strictEqual(runMock.mock.calls.length, 1);

    north.addTaskToQueue({ id: 'other id', name: testData.scanMode.list[0].name });
    assert.strictEqual(runMock.mock.calls.length, 1);
  });

  it('should properly run a task and queue a wait task after it', async () => {
    north['taskJobQueue'] = [{ id: 'scanModeId1', name: 'scan' }];
    const handleContentWrapperMock = mock.fn(async () => undefined);
    north.handleContentWrapper = handleContentWrapperMock;
    const triggerRunIfNecessaryMock = mock.fn(() => undefined);
    north['triggerRunIfNecessary'] = triggerRunIfNecessaryMock;
    await north.run({ id: 'scanModeId1', name: 'scan' });

    assert.strictEqual(handleContentWrapperMock.mock.calls.length, 1);
    const runMinDelay = north['connector'].caching.throttling.runMinDelay;
    assert.deepStrictEqual(north['taskJobQueue'], [{ id: 'wait', name: `Wait ${runMinDelay} ms before the next run` }]);
    // The next check comes after the wait
    assert.strictEqual(triggerRunIfNecessaryMock.mock.calls.length, 0);
  });

  it('should queue a wait task of the retry interval after an error', async () => {
    north['taskJobQueue'] = [{ id: 'scanModeId1', name: 'scan' }];
    north['errorCount'] = 1;
    north.handleContentWrapper = mock.fn(async () => undefined);
    await north.run({ id: 'scanModeId1', name: 'scan' });

    const retryInterval = north['connector'].caching.error.retryInterval;
    assert.deepStrictEqual(north['taskJobQueue'], [{ id: 'wait', name: `Wait ${retryInterval} ms before the next run` }]);
  });

  it('should not queue a wait task without run min delay', async () => {
    const connector = north['connector'];
    north.connectorConfiguration = {
      ...connector,
      caching: { ...connector.caching, throttling: { ...connector.caching.throttling, runMinDelay: 0 } }
    };
    north['taskJobQueue'] = [{ id: 'scanModeId1', name: 'scan' }];
    north.handleContentWrapper = mock.fn(async () => undefined);
    const triggerRunIfNecessaryMock = mock.fn(() => undefined);
    north['triggerRunIfNecessary'] = triggerRunIfNecessaryMock;
    await north.run({ id: 'scanModeId1', name: 'scan' });

    assert.deepStrictEqual(north['taskJobQueue'], []);
    assert.strictEqual(triggerRunIfNecessaryMock.mock.calls.length, 1);
  });

  it('should only wait when running a wait task, then check for a next run', async () => {
    const waitTask = { id: 'wait', name: 'Wait' };
    north['taskJobQueue'] = [waitTask];
    const handleContentWrapperMock = mock.fn(async () => undefined);
    north.handleContentWrapper = handleContentWrapperMock;
    const triggerRunIfNecessaryMock = mock.fn(() => undefined);
    north['triggerRunIfNecessary'] = triggerRunIfNecessaryMock;

    const run = north.run(waitTask);
    mock.timers.tick(north['connector'].caching.throttling.runMinDelay - 1);
    await flushPromises();
    assert.strictEqual(triggerRunIfNecessaryMock.mock.calls.length, 0);
    mock.timers.tick(1);
    await run;

    assert.strictEqual(handleContentWrapperMock.mock.calls.length, 0);
    assert.deepStrictEqual(north['taskJobQueue'], []);
    assert.strictEqual(triggerRunIfNecessaryMock.mock.calls.length, 1);
  });

  it('should keep a single run loop whatever the number of triggers', async () => {
    await north.start();
    const handleContentWrapperMock = mock.fn(async () => undefined);
    north.handleContentWrapper = handleContentWrapperMock;
    const scanMode = north['connector'].caching.trigger.scanMode;

    north.trigger(scanMode as ScanMode);
    await flushPromises();
    assert.strictEqual(handleContentWrapperMock.mock.calls.length, 1);

    // Triggers arriving during the wait run after it, once: they used to each start a run loop of their own
    north.trigger(scanMode as ScanMode);
    north.trigger(scanMode as ScanMode);
    north.addTaskToQueue({ id: 'limit-reach', name: 'limit reach' });
    north.addTaskToQueue({ id: 'limit-reach', name: 'limit reach' });
    await flushPromises();
    assert.strictEqual(handleContentWrapperMock.mock.calls.length, 1);

    mock.timers.tick(north['connector'].caching.throttling.runMinDelay);
    await flushPromises();
    assert.strictEqual(handleContentWrapperMock.mock.calls.length, 2);
    mock.timers.tick(north['connector'].caching.throttling.runMinDelay);
    await flushPromises();
    assert.strictEqual(handleContentWrapperMock.mock.calls.length, 3);
    await north.stop();
  });

  it('should end the wait task in progress when stopping', async () => {
    const waitTask = { id: 'wait', name: 'Wait' };
    north['taskJobQueue'] = [waitTask];
    north['errorCount'] = 1;
    const addTaskToQueueMock = mock.fn((_taskDescription: { id: string; name: string }) => undefined);
    north.addTaskToQueue = addTaskToQueueMock;

    const run = north.run(waitTask);
    // Resolves without the retry interval elapsing
    await north.stop();
    await run;

    assert.strictEqual(north['runProgress$'], null);
    // A stopping connector does not queue the retry
    assert.strictEqual(addTaskToQueueMock.mock.calls.length, 0);
  });

  it('should clean up queue and deferred promise when run() throws unexpectedly', async () => {
    north['taskJobQueue'] = [{ id: 'scanModeId1', name: 'scan' }];
    const runError = new Error('unexpected cache read failure');
    north.handleContentWrapper = mock.fn(async () => {
      throw runError;
    });

    await north.run({ id: 'scanModeId1', name: 'scan' });

    assert.strictEqual(north['taskJobQueue'].length, 0);
    assert.strictEqual(north['runProgress$'], null);
    assert.ok(
      logger.error.mock.calls.some(
        (c: { arguments: Array<unknown> }) =>
          (c.arguments[0] as string).includes('Unhandled error in North task runner') &&
          (c.arguments[0] as string).includes(runError.message)
      )
    );
  });

  it('should properly run two times if a task is already in queue', async () => {
    await north.start();
    north['taskJobQueue'] = [
      { id: 'scanModeId1', name: 'scan' },
      { id: 'previous-task', name: 'previous task' }
    ];
    const handleContentWrapperMock = mock.fn(async () => undefined);
    north.handleContentWrapper = handleContentWrapperMock;
    const triggerRunIfNecessaryMock = mock.fn(() => undefined);
    north['triggerRunIfNecessary'] = triggerRunIfNecessaryMock;
    await north.run({ id: 'scanModeId1', name: 'scan' });
    // The queued task runs after the wait following the first one
    assert.strictEqual(handleContentWrapperMock.mock.calls.length, 1);
    mock.timers.tick(north['connector'].caching.throttling.runMinDelay);
    await flushPromises();
    assert.strictEqual(triggerRunIfNecessaryMock.mock.calls.length, 0);
    mock.timers.tick(north['connector'].caching.throttling.runMinDelay);
    await flushPromises();
    assert.ok(
      logger.trace.mock.calls.some(
        (c: { arguments: Array<unknown> }) => c.arguments[0] === `North run triggered by task "scan" (scanModeId1)`
      )
    );
    assert.ok(
      logger.trace.mock.calls.some(
        (c: { arguments: Array<unknown> }) => c.arguments[0] === `North run triggered by task "previous task" (previous-task)`
      )
    );
    assert.strictEqual(handleContentWrapperMock.mock.calls.length, 2);
    assert.strictEqual(triggerRunIfNecessaryMock.mock.calls.length, 1);
  });

  it('should properly disconnect', async () => {
    await north.disconnect();
    assert.ok(
      logger.info.mock.calls.some(
        (c: { arguments: Array<unknown> }) =>
          c.arguments[0] === `"${testData.north.list[0].name}" (${testData.north.list[0].id}) disconnected`
      )
    );
  });

  it('should properly stop', async () => {
    const disconnectMock = mock.fn(async () => undefined);
    north.disconnect = disconnectMock;
    await north.stop();
    assert.ok(
      logger.debug.mock.calls.some(
        (c: { arguments: Array<unknown> }) =>
          c.arguments[0] === `Stopping "${testData.north.list[0].name}" (${testData.north.list[0].id})...`
      )
    );
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    assert.ok(
      logger.info.mock.calls.some((c: { arguments: Array<unknown> }) => c.arguments[0] === `"${testData.north.list[0].name}" stopped`)
    );
  });

  it('should properly stop with running task', async () => {
    let resolvePromise!: () => void;
    const promise = new Promise<void>(resolve => {
      resolvePromise = resolve;
    });
    north.handleContentWrapper = mock.fn(async () => promise);
    const disconnectMock = mock.fn(async () => undefined);
    north.disconnect = disconnectMock;

    north.run({ id: 'scanModeId1', name: 'scan' });

    north.stop();
    assert.ok(
      logger.debug.mock.calls.some(
        (c: { arguments: Array<unknown> }) =>
          c.arguments[0] === `Stopping "${testData.north.list[0].name}" (${testData.north.list[0].id})...`
      )
    );
    assert.ok(logger.debug.mock.calls.some((c: { arguments: Array<unknown> }) => c.arguments[0] === 'Waiting for task to finish'));
    assert.strictEqual(disconnectMock.mock.calls.length, 0);

    north.run({ id: 'trigger1', name: 'Another trigger' });
    assert.ok(
      logger.debug.mock.calls.some(
        (c: { arguments: Array<unknown> }) =>
          c.arguments[0] === 'Task "Another trigger" not run because the connector is stopping or a run is already in progress'
      )
    );

    resolvePromise();
    await flushPromises();
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    assert.ok(
      logger.info.mock.calls.some((c: { arguments: Array<unknown> }) => c.arguments[0] === `"${testData.north.list[0].name}" stopped`)
    );
  });

  it('should check if North caches are empty', async () => {
    cacheService.cacheIsEmpty.mock.mockImplementation(() => true);
    assert.strictEqual(north.isCacheEmpty(), true);
  });

  it('should search cache content', async () => {
    const searchParams = {
      start: testData.constants.dates.DATE_1,
      end: testData.constants.dates.DATE_2,
      nameContains: 'file',
      maxNumberOfFilesReturned: 1000
    };
    await north.searchCacheContent(searchParams);
    assert.strictEqual(cacheService.searchCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.searchCacheContent.mock.calls[0].arguments[0], searchParams);
  });

  it('should reset cache', async () => {
    await north.resetCache();
    assert.strictEqual(cacheService.removeAllCacheContent.mock.calls.length, 1);
  });

  it('should get file from cache', async () => {
    await north.getFileFromCache('cache', 'file1.queue.tmp');
    assert.strictEqual(cacheService.getFileFromCache.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.getFileFromCache.mock.calls[0].arguments, ['cache', 'file1.queue.tmp']);
  });

  it('should update cache content', async () => {
    const updateCommand: CacheContentUpdateCommand = {
      cache: { remove: [], move: [] },
      archive: { remove: [], move: [] },
      error: { remove: [], move: [] }
    };
    await north.updateCacheContent(updateCommand);
    assert.strictEqual(cacheService.updateCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.updateCacheContent.mock.calls[0].arguments[0], updateCommand);
  });

  it('should refresh logger on refreshLogger()', async () => {
    north.refreshLogger();
    logger.debug.mock.resetCalls();
    await north.stop();
    assert.strictEqual(logger.debug.mock.calls.length, 1);
  });

  it('should trigger run if necessary because of retry', async () => {
    const addTaskToQueueMock = mock.fn((_taskDescription: { id: string; name: string }) => undefined);
    north.addTaskToQueue = addTaskToQueueMock;
    const runMock = mock.fn(async (_taskDescription: { id: string; name: string }) => undefined);
    north.run = runMock;
    north['errorCount'] = 1;
    north['triggerRunIfNecessary']();
    assert.strictEqual(addTaskToQueueMock.mock.calls.length, 1);
    assert.deepStrictEqual(addTaskToQueueMock.mock.calls[0].arguments[0], {
      id: 'retry',
      name: `Retry content after 1 errors`
    });
    assert.strictEqual(runMock.mock.calls.length, 0);
  });

  it('should trigger run if necessary because of group count', async () => {
    let callCount = 0;
    cacheService.getNumberOfElementsInQueue.mock.mockImplementation(() => {
      callCount += 1;
      if (callCount === 1) return north.connectorConfiguration.caching.trigger.numberOfElements;
      return 0;
    });
    const addTaskToQueueMock = mock.fn((_taskDescription: { id: string; name: string }) => undefined);
    north.addTaskToQueue = addTaskToQueueMock;
    const runMock = mock.fn(async (_taskDescription: { id: string; name: string }) => undefined);
    north.run = runMock;
    north['triggerRunIfNecessary']();
    assert.strictEqual(addTaskToQueueMock.mock.calls.length, 1);
    assert.deepStrictEqual(addTaskToQueueMock.mock.calls[0].arguments[0], {
      id: 'limit-reach',
      name: `Limit reach: ${north.connectorConfiguration.caching.trigger.numberOfElements} elements in queue >= ${north.connectorConfiguration.caching.trigger.numberOfElements}`
    });
    assert.strictEqual(runMock.mock.calls.length, 0);
  });

  it('should handle content and remove it when handled', async () => {
    cacheService.getCacheContentToSend.mock.mockImplementation(async () => contentToHandle);
    const handleContentMock = mock.fn(async () => undefined);
    north.handleContent = handleContentMock;
    await north.handleContentWrapper();
    assert.strictEqual(cacheService.getCacheContentToSend.mock.calls.length, 1);
    assert.deepStrictEqual(
      cacheService.getCacheContentToSend.mock.calls[0].arguments[0],
      north.connectorConfiguration.caching.throttling.maxNumberOfElements
    );
    assert.strictEqual(handleContentMock.mock.calls.length, 1);
    assert.strictEqual(cacheService.updateCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.updateCacheContent.mock.calls[0].arguments[0], {
      cache: { remove: [contentToHandle.filename], move: [] },
      archive: { remove: [], move: [] },
      error: { remove: [], move: [] }
    });
  });

  it('should not handle content if not compatible', async () => {
    north['contentBeingSent'] = {
      filename: 'file1.json',
      metadata: {
        contentFile: 'file1-123456.json',
        contentSize: 100,
        numberOfElement: 3,
        createdAt: testData.constants.dates.DATE_1,
        contentType: 'opcua'
      }
    };
    const handleContentMock = mock.fn(async () => undefined);
    north.handleContent = handleContentMock;
    await north.handleContentWrapper();
    assert.strictEqual(cacheService.getCacheContentToSend.mock.calls.length, 0);
    assert.strictEqual(handleContentMock.mock.calls.length, 0);
    assert.ok(
      logger.error.mock.calls.some(
        (c: { arguments: Array<unknown> }) => c.arguments[0] === `Unsupported data type: opcua (file file1.json)`
      )
    );
    assert.deepStrictEqual(cacheService.updateCacheContent.mock.calls[0].arguments[0], {
      cache: { remove: [], move: [{ to: 'error', filename: contentToHandle.filename }] },
      archive: { remove: [], move: [] },
      error: { remove: [], move: [] }
    });
  });

  it('should handle content and archive it when handled', async () => {
    north.connectorConfiguration.caching.archive.enabled = true;
    cacheService.getCacheContentToSend.mock.mockImplementation(async () => contentToHandle);
    const handleContentMock = mock.fn(async () => undefined);
    north.handleContent = handleContentMock;
    await north.handleContentWrapper();
    assert.deepStrictEqual(
      cacheService.getCacheContentToSend.mock.calls[0].arguments[0],
      north.connectorConfiguration.caching.throttling.maxNumberOfElements
    );
    assert.strictEqual(handleContentMock.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.updateCacheContent.mock.calls[0].arguments[0], {
      cache: { remove: [], move: [{ to: 'archive', filename: contentToHandle.filename }] },
      archive: { remove: [], move: [] },
      error: { remove: [], move: [] }
    });
  });

  it('should not handle content if no content to handle', async () => {
    cacheService.getCacheContentToSend.mock.mockImplementation(async () => null);
    const handleContentMock = mock.fn(async () => undefined);
    north.handleContent = handleContentMock;
    await north.handleContentWrapper();
    assert.deepStrictEqual(
      cacheService.getCacheContentToSend.mock.calls[0].arguments[0],
      north.connectorConfiguration.caching.throttling.maxNumberOfElements
    );
    assert.strictEqual(handleContentMock.mock.calls.length, 0);
  });

  it('should handle content and manage errors', async () => {
    north.connectorConfiguration.caching.error.retryCount = 0;
    cacheService.getCacheContentToSend.mock.mockImplementation(async () => contentToHandle);
    const handleContentMock = mock.fn(async () => {
      throw new OIBusError('handle error', false);
    });
    north.handleContent = handleContentMock;
    await north.handleContentWrapper();
    assert.strictEqual(cacheService.getCacheContentToSend.mock.calls.length, 1);
    assert.strictEqual(handleContentMock.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.updateCacheContent.mock.calls[0].arguments[0], {
      cache: { remove: [], move: [{ to: 'error', filename: contentToHandle.filename }] },
      archive: { remove: [], move: [] },
      error: { remove: [], move: [] }
    });
  });

  it('should handle content and do not move into error folder', async () => {
    north.connectorConfiguration.caching.error.retryCount = 0;
    cacheService.getCacheContentToSend.mock.mockImplementation(async () => contentToHandle);
    const handleContentMock = mock.fn(async () => {
      throw new OIBusError('handle error', true);
    });
    north.handleContent = handleContentMock;
    await north.handleContentWrapper();
    assert.strictEqual(cacheService.getCacheContentToSend.mock.calls.length, 1);
    assert.strictEqual(handleContentMock.mock.calls.length, 1);
    assert.strictEqual(cacheService.updateCacheContent.mock.calls.length, 0);
  });

  it('should cache json content without maxSendCount', async () => {
    north['connector'].caching.throttling.maxNumberOfElements = 0;

    utilsExports.generateRandomId = mock.fn(() => '1234567890');
    let elemCallCount = 0;
    cacheService.getNumberOfElementsInQueue.mock.mockImplementation(() => {
      elemCallCount += 1;
      if (elemCallCount === 1) return (testData.oibusContent[0].content as Array<object>).length;
      return 0;
    });
    let rawFilesCallCount = 0;
    cacheService.getNumberOfRawFilesInQueue.mock.mockImplementation(() => {
      rawFilesCallCount += 1;
      if (rawFilesCallCount === 1) return 1;
      return 0;
    });

    const metadata: CacheMetadata = {
      contentFile: '1234567890.json',
      contentSize: 100,
      numberOfElement: (testData.oibusContent[0].content as Array<object>).length,
      createdAt: DateTime.fromMillis(123).toUTC().toISO()!,
      contentType: 'time-values'
    };
    const outputStream = Buffer.from('outputStream');
    oiBusTransformer.transformInMemory.mock.mockImplementation(async () => ({ metadata, output: outputStream }));

    await north.cacheContent(testData.oibusContent[0], {
      source: 'south',
      southId: testData.south.list[1].id,
      items: [] as Array<SouthConnectorItemEntity<SouthItemSettings>> | Array<HistoryQueryItemEntity<SouthItemSettings>>
    } as CacheMetadataSourceOriginSouth);

    assert.strictEqual(oiBusTransformer.transformInMemory.mock.calls.length, 1);
    assert.deepStrictEqual(oiBusTransformer.transformInMemory.mock.calls[0].arguments[0], testData.oibusContent[0].content);
    assert.deepStrictEqual(oiBusTransformer.transformInMemory.mock.calls[0].arguments[1], {
      source: 'south',
      southId: testData.south.list[1].id,
      items: []
    });
    assert.strictEqual(oiBusTransformer.transformInMemory.mock.calls[0].arguments[2], null);

    assert.strictEqual(cacheService.addCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.addCacheContent.mock.calls[0].arguments[0], outputStream);
    assert.deepStrictEqual(cacheService.addCacheContent.mock.calls[0].arguments[1], {
      contentType: metadata.contentType,
      contentFilename: metadata.contentFile,
      numberOfElement: metadata.numberOfElement
    });
  });

  it('should cache json content with maxSendCount', async () => {
    north['connector'].caching.throttling.maxNumberOfElements = testData.oibusContent[0].content!.length - 1;

    let genIdCount = 0;
    utilsExports.generateRandomId = mock.fn(() => {
      genIdCount += 1;
      return genIdCount === 1 ? '1234567890' : '0987654321';
    });

    const metadata: CacheMetadata = {
      contentFile: '1234567890.json',
      contentSize: 100,
      numberOfElement: 1,
      createdAt: '',
      contentType: 'time-values'
    };
    const outputStream1 = Buffer.from('outputStream1');
    const outputStream2 = Buffer.from('outputStream2');

    let transformCallCount = 0;
    oiBusTransformer.transformInMemory.mock.mockImplementation(async () => {
      transformCallCount += 1;
      return { metadata, output: transformCallCount === 1 ? outputStream1 : outputStream2 };
    });

    await north.cacheContent(testData.oibusContent[0], {
      source: 'south',
      southId: testData.south.list[1].id,
      items: [] as Array<SouthConnectorItemEntity<SouthItemSettings>> | Array<HistoryQueryItemEntity<SouthItemSettings>>
    } as CacheMetadataSourceOriginSouth);

    assert.strictEqual(transformerServiceExports.createTransformer.mock.calls.length, 1);

    assert.strictEqual(cacheService.addCacheContent.mock.calls.length, 2);
    assert.strictEqual(cacheService.addCacheContent.mock.calls[0].arguments[0], outputStream1);
    assert.strictEqual(cacheService.addCacheContent.mock.calls[1].arguments[0], outputStream2);
  });

  it('should split a multi-item time-values batch across per-item transformers', async () => {
    setConnectorTransformers([
      {
        id: 't1',
        options: {},
        transformer: { id: 'tr1', type: 'standard', functionName: 'noop', outputType: 'time-values' },
        source: { type: 'south', south: { id: 'southX' }, group: undefined, items: [{ id: 'i1', name: 'point-1' }] }
      },
      {
        id: 't2',
        options: {},
        transformer: { id: 'tr2', type: 'standard', functionName: 'noop', outputType: 'time-values' },
        source: { type: 'south', south: { id: 'southX' }, group: undefined, items: [{ id: 'i2', name: 'point-2' }] }
      }
    ]);

    const metadata: CacheMetadata = {
      contentFile: 'f.json',
      contentSize: 10,
      numberOfElement: 1,
      createdAt: '',
      contentType: 'time-values'
    };
    oiBusTransformer.transformInMemory.mock.resetCalls();
    oiBusTransformer.transformInMemory.mock.mockImplementation(async () => ({ metadata, output: Buffer.from('out') }));

    const v1 = { pointId: 'point-1', timestamp: '2020-01-01T00:00:00.000Z', data: { value: 1 } };
    const v2 = { pointId: 'point-2', timestamp: '2020-01-01T00:00:00.000Z', data: { value: 2 } };
    const v3 = { pointId: 'point-1', timestamp: '2020-01-01T00:00:00.000Z', data: { value: 3 } };

    await north.cacheContent({ type: 'time-values', content: [v1, v2, v3] }, {
      source: 'south',
      southId: 'southX',
      items: [
        { id: 'i1', name: 'point-1' },
        { id: 'i2', name: 'point-2' }
      ]
    } as unknown as CacheMetadataSourceOriginSouth);

    // Two transformers run, each on its own item's values (point-1's two values together, point-2 alone).
    assert.strictEqual(oiBusTransformer.transformInMemory.mock.calls.length, 2);
    assert.deepStrictEqual(oiBusTransformer.transformInMemory.mock.calls[0].arguments[0], [v1, v3]);
    assert.deepStrictEqual(oiBusTransformer.transformInMemory.mock.calls[0].arguments[1], {
      source: 'south',
      southId: 'southX',
      items: [{ id: 'i1', name: 'point-1' }]
    });
    assert.deepStrictEqual(oiBusTransformer.transformInMemory.mock.calls[1].arguments[0], [v2]);
    assert.deepStrictEqual(oiBusTransformer.transformInMemory.mock.calls[1].arguments[1], {
      source: 'south',
      southId: 'southX',
      items: [{ id: 'i2', name: 'point-2' }]
    });
  });

  it('should not split a multi-item batch when all items resolve to the same transformer', async () => {
    setConnectorTransformers([
      {
        id: 't1',
        options: {},
        transformer: { id: 'tr1', type: 'standard', functionName: 'noop', outputType: 'time-values' },
        source: {
          type: 'south',
          south: { id: 'southX' },
          group: undefined,
          items: [
            { id: 'i1', name: 'point-1' },
            { id: 'i2', name: 'point-2' }
          ]
        }
      }
    ]);

    const metadata: CacheMetadata = {
      contentFile: 'f.json',
      contentSize: 10,
      numberOfElement: 2,
      createdAt: '',
      contentType: 'time-values'
    };
    oiBusTransformer.transformInMemory.mock.resetCalls();
    oiBusTransformer.transformInMemory.mock.mockImplementation(async () => ({ metadata, output: Buffer.from('out') }));

    const content = [
      { pointId: 'point-1', timestamp: '2020-01-01T00:00:00.000Z', data: { value: 1 } },
      { pointId: 'point-2', timestamp: '2020-01-01T00:00:00.000Z', data: { value: 2 } }
    ];
    await north.cacheContent({ type: 'time-values', content }, {
      source: 'south',
      southId: 'southX',
      items: [
        { id: 'i1', name: 'point-1' },
        { id: 'i2', name: 'point-2' }
      ]
    } as unknown as CacheMetadataSourceOriginSouth);

    // Single transformer covers both items → one call over the whole batch (no split).
    assert.strictEqual(oiBusTransformer.transformInMemory.mock.calls.length, 1);
    assert.deepStrictEqual(oiBusTransformer.transformInMemory.mock.calls[0].arguments[0], content);
  });

  it('should not cache json content if cache is full', async () => {
    cacheService.cacheIsFull.mock.mockImplementation(() => true);
    const findTransformerMock = mock.fn((_metadataSource: CacheMetadataSource) => undefined as NorthTransformerWithOptions | undefined);
    north['findTransformer'] = findTransformerMock;
    await north.cacheContent(testData.oibusContent[0], { source: 'test' });

    assert.strictEqual(findTransformerMock.mock.calls.length, 0);
  });

  describe('waitForCacheSpace', () => {
    const withMaxSize = (maxSize: number) => {
      const configuration = testData.north.list[0] as NorthConnectorEntity<NorthFileWriterSettings>;
      north.connectorConfiguration = {
        ...configuration,
        caching: { ...configuration.caching, throttling: { ...configuration.caching.throttling, maxSize } }
      };
    };

    it('should not wait when the cache has no maximum size or is below it', async () => {
      cacheService.getCacheSize.mock.mockImplementation(() => 10 * 1024 * 1024);
      withMaxSize(0);
      await north.waitForCacheSpace(new AbortController().signal);
      withMaxSize(11);
      await north.waitForCacheSpace(new AbortController().signal);

      assert.strictEqual(cacheService.cacheSizeEventEmitter.listenerCount('cache-size'), 0);
      assert.strictEqual(logger.warn.mock.calls.length, 0);
    });

    it('should wait until the cache goes below its maximum size', async () => {
      withMaxSize(1);
      let size = 2 * 1024 * 1024;
      cacheService.getCacheSize.mock.mockImplementation(() => size);
      let resumed = false;
      const wait = north.waitForCacheSpace(new AbortController().signal).then(() => (resumed = true));
      await flushPromises();

      // Still full after a change
      cacheService.cacheSizeEventEmitter.emit('cache-size', { cache: size, error: 0, archive: 0 });
      await flushPromises();
      assert.strictEqual(resumed, false);

      size = 1024;
      cacheService.cacheSizeEventEmitter.emit('cache-size', { cache: size, error: 0, archive: 0 });
      await wait;

      assert.strictEqual(cacheService.cacheSizeEventEmitter.listenerCount('cache-size'), 0);
      // Never the warning of cacheIsFull, which announces data being discarded
      assert.strictEqual(cacheService.cacheIsFull.mock.calls.length, 0);
      assert.strictEqual(logger.warn.mock.calls.length, 1);
      assert.ok(String(logger.warn.mock.calls[0].arguments[0]).startsWith('Waiting for the cache to go below its maximum size (1 MB)'));
    });

    it('should warn at most once a minute', async () => {
      withMaxSize(1);
      cacheService.getCacheSize.mock.mockImplementation(() => 2 * 1024 * 1024);
      const controller = new AbortController();
      const waits = [north.waitForCacheSpace(controller.signal), north.waitForCacheSpace(controller.signal)];
      mock.timers.tick(60_000);
      waits.push(north.waitForCacheSpace(controller.signal));
      controller.abort(new Error('stopping'));
      await Promise.allSettled(waits);

      assert.strictEqual(logger.warn.mock.calls.length, 2);
      assert.strictEqual(logger.trace.mock.calls.filter(c => String(c.arguments[0]).startsWith('Waiting for the cache')).length, 1);
    });

    it('should stop waiting when aborted', async () => {
      withMaxSize(1);
      cacheService.getCacheSize.mock.mockImplementation(() => 2 * 1024 * 1024);
      const controller = new AbortController();
      const wait = north.waitForCacheSpace(controller.signal);
      await flushPromises();

      controller.abort(new Error('stopping'));

      await assert.rejects(wait, { message: 'stopping' });
      assert.strictEqual(cacheService.cacheSizeEventEmitter.listenerCount('cache-size'), 0);
      // Already aborted: does not wait at all
      await assert.rejects(north.waitForCacheSpace(controller.signal), { message: 'stopping' });

      // With space left, the results of the interval ending during the stop are cached instead of being queried again
      cacheService.getCacheSize.mock.mockImplementation(() => 0);
      await north.waitForCacheSpace(controller.signal);
    });
  });

  it('should cache json content and handle no transform', async () => {
    const findTransformerMock = mock.fn((_metadataSource: CacheMetadataSource) => undefined as NorthTransformerWithOptions | undefined);
    north['findTransformer'] = findTransformerMock;
    const handleNoTransformerMock = mock.fn(async (_data: OIBusContent) => undefined);
    north['handleNoTransformer'] = handleNoTransformerMock;
    await north.cacheContent(testData.oibusContent[0], { source: 'test' });

    assert.strictEqual(findTransformerMock.mock.calls.length, 1);
    assert.strictEqual(handleNoTransformerMock.mock.calls.length, 1);
  });

  it('should trigger a run check after caching content', async () => {
    north['handleNoTransformer'] = mock.fn(async (_data: OIBusContent) => undefined);
    const triggerRunIfNecessaryMock = mock.fn(() => undefined);
    north['triggerRunIfNecessary'] = triggerRunIfNecessaryMock;
    await north.cacheContent(testData.oibusContent[0], { source: 'test' });

    assert.strictEqual(triggerRunIfNecessaryMock.mock.calls.length, 1);
  });

  it('should not trigger an immediate retry after caching content while a send is failing', async () => {
    north['errorCount'] = 1;
    const handleNoTransformerMock = mock.fn(async (_data: OIBusContent) => undefined);
    north['handleNoTransformer'] = handleNoTransformerMock;
    const triggerRunIfNecessaryMock = mock.fn(() => undefined);
    north['triggerRunIfNecessary'] = triggerRunIfNecessaryMock;
    await north.cacheContent(testData.oibusContent[0], { source: 'test' });

    // Content is still cached, but the retry stays paced by run() and caching.error.retryInterval
    assert.strictEqual(handleNoTransformerMock.mock.calls.length, 1);
    assert.strictEqual(triggerRunIfNecessaryMock.mock.calls.length, 0);
  });

  it('should cache json content and handle ignore transform', async () => {
    const findTransformerMock = mock.fn(
      (_metadataSource: CacheMetadataSource) =>
        ({ transformer: { type: 'standard', functionName: 'ignore' } }) as NorthTransformerWithOptions
    );
    north['findTransformer'] = findTransformerMock;
    const handleNoTransformerMock = mock.fn(async (_data: OIBusContent) => undefined);
    north['handleNoTransformer'] = handleNoTransformerMock;
    await north.cacheContent(testData.oibusContent[0], { source: 'test' });

    assert.strictEqual(findTransformerMock.mock.calls.length, 1);
    assert.strictEqual(handleNoTransformerMock.mock.calls.length, 0);
    assert.ok(
      logger.trace.mock.calls.some(
        (c: { arguments: Array<unknown> }) => c.arguments[0] === `Ignoring data of type ${testData.oibusContent[0].type}`
      )
    );
  });

  it('should cache json content and handle iso transform', async () => {
    const findTransformerMock = mock.fn(
      (_metadataSource: CacheMetadataSource) => ({ transformer: { type: 'standard', functionName: 'iso' } }) as NorthTransformerWithOptions
    );
    north['findTransformer'] = findTransformerMock;
    const handleNoTransformerMock = mock.fn(async (_data: OIBusContent) => undefined);
    north['handleNoTransformer'] = handleNoTransformerMock;
    const cacheWithoutTransformMock = mock.fn(async (_data: OIBusContent) => undefined);
    north['cacheWithoutTransform'] = cacheWithoutTransformMock;
    await north.cacheContent(testData.oibusContent[0], { source: 'test' });

    assert.strictEqual(findTransformerMock.mock.calls.length, 1);
    assert.strictEqual(handleNoTransformerMock.mock.calls.length, 0);
    assert.strictEqual(cacheWithoutTransformMock.mock.calls.length, 1);
  });

  it('should cache file content', async () => {
    utilsExports.generateRandomId = mock.fn(() => '1234567890');

    const metadata: CacheMetadata = {
      contentFile: `${path.parse((testData.oibusContent[1] as OIBusFileContent).filePath).name}-1234567890.csv`,
      contentSize: 100,
      numberOfElement: 0,
      createdAt: DateTime.fromMillis(123).toUTC().toISO()!,
      contentType: 'any'
    };
    const outputStream = Buffer.from('outputStream');
    oiBusTransformer.transform.mock.mockImplementation(async () => ({ metadata, output: outputStream }));

    await north.cacheContent(testData.oibusContent[1], {
      source: 'south',
      southId: testData.south.list[1].id,
      items: [] as Array<SouthConnectorItemEntity<SouthItemSettings>> | Array<HistoryQueryItemEntity<SouthItemSettings>>
    } as CacheMetadataSourceOriginSouth);

    const createReadStreamMock = realFs['createReadStream'] as ReturnType<typeof mock.fn>;
    assert.strictEqual(createReadStreamMock.mock.calls.length, 1);
    assert.deepStrictEqual(createReadStreamMock.mock.calls[0].arguments[0], (testData.oibusContent[1] as OIBusFileContent).filePath);

    assert.strictEqual(oiBusTransformer.transform.mock.calls.length, 1);
    assert.deepStrictEqual(oiBusTransformer.transform.mock.calls[0].arguments[1], {
      source: 'south',
      southId: testData.south.list[1].id,
      items: []
    });
    // Third arg (cacheFilename) should contain '1234567890'
    assert.ok(
      typeof oiBusTransformer.transform.mock.calls[0].arguments[2] === 'string' &&
        (oiBusTransformer.transform.mock.calls[0].arguments[2] as string).includes('1234567890')
    );

    assert.strictEqual(cacheService.addCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.addCacheContent.mock.calls[0].arguments[0], outputStream);
    assert.deepStrictEqual(cacheService.addCacheContent.mock.calls[0].arguments[1], {
      contentType: metadata.contentType,
      contentFilename: metadata.contentFile,
      numberOfElement: metadata.numberOfElement
    });
  });

  it('should cache any data without transform', async () => {
    const readStream = 'readStream';
    const createReadStreamMock = mock.fn((_path: unknown) => readStream);
    realFs['createReadStream'] = createReadStreamMock;

    await north['cacheWithoutTransform']({
      type: 'any',
      filePath: 'path/file.csv'
    } as OIBusContent);

    assert.strictEqual(createReadStreamMock.mock.calls.length, 1);
    assert.deepStrictEqual(createReadStreamMock.mock.calls[0].arguments[0], 'path/file.csv');
    assert.strictEqual(cacheService.addCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.addCacheContent.mock.calls[0].arguments[0], readStream);
    assert.deepStrictEqual(cacheService.addCacheContent.mock.calls[0].arguments[1], {
      contentType: 'any',
      contentFilename: 'file.csv' // basename — full path is never leaked into cache metadata
    });
  });

  it('should find transformer from south metadata', () => {
    const expectedTransformer = north['connector'].transformers[0];

    assert.deepStrictEqual(
      north['findTransformer']({
        source: 'south',
        southId: testData.south.list[0].id,
        items: [testData.south.list[0].items[0]]
      } as CacheMetadataSource),
      expectedTransformer
    );

    (expectedTransformer.source as SourceOriginSouth).items = [];
    north['rebuildTransformerCache']();
    assert.deepStrictEqual(
      north['findTransformer']({
        source: 'south',
        southId: testData.south.list[0].id,
        items: [testData.south.list[0].items[0]]
      } as CacheMetadataSource),
      expectedTransformer
    );

    expectedTransformer.source = { type: 'oibus-api', dataSourceId: 'id' };
    north['rebuildTransformerCache']();
    assert.deepStrictEqual(
      north['findTransformer']({
        source: 'oibus-api',
        dataSourceId: 'id'
      } as CacheMetadataSource),
      expectedTransformer
    );
  });

  it('should find transformer from south metadata at group level', () => {
    const expectedTransformer = north['connector'].transformers[0];
    (expectedTransformer.source as SourceOriginSouth) = {
      type: 'south',
      south: { id: testData.south.list[0].id } as SouthConnectorEntityLight,
      group: {
        id: 'groupId1',
        name: 'Group 1',
        southId: testData.south.list[0].id,
        items: [{ id: testData.south.list[0].items[0].id }] as Array<SouthConnectorItemEntityLight>
      } as SouthItemGroupEntity,
      items: []
    };
    north['rebuildTransformerCache']();

    assert.deepStrictEqual(
      north['findTransformer']({
        source: 'south',
        southId: testData.south.list[0].id,
        items: [{ id: testData.south.list[0].items[0].id }]
      } as CacheMetadataSource),
      expectedTransformer
    );

    assert.notDeepStrictEqual(
      north['findTransformer']({ source: 'south', southId: 'southId1', items: [{ id: 'anotherId' }] } as CacheMetadataSource),
      expectedTransformer
    );
  });

  it('should invalidate the transformer-lookup cache when connectorConfiguration is reassigned', () => {
    // Prime the cache with a first lookup.
    north['findTransformer']({
      source: 'south',
      southId: testData.south.list[0].id,
      items: [testData.south.list[0].items[0]]
    } as CacheMetadataSource);
    const cachedBefore = north['transformerLookup'];
    assert.notStrictEqual(cachedBefore, null);

    // Production path: connector config is replaced entirely → setter fires.
    north.connectorConfiguration = { ...north['connector'], transformers: [] } as (typeof north)['connector'];
    // Setter must drop the cache so the next lookup rebuilds it.
    assert.strictEqual(north['transformerLookup'], null);

    // Next call sees the new (empty) transformer list.
    const result = north['findTransformer']({
      source: 'south',
      southId: testData.south.list[0].id,
      items: [testData.south.list[0].items[0]]
    } as CacheMetadataSource);
    assert.strictEqual(result, undefined);
  });

  it('should handle no transformer when not supporting type', async () => {
    const cacheWithoutTransformMock = mock.fn(async (_data: OIBusContent) => undefined);
    north['cacheWithoutTransform'] = cacheWithoutTransformMock;
    await north['handleNoTransformer']({ type: 'bad' } as unknown as OIBusContent);
    assert.ok(
      logger.trace.mock.calls.some(
        (c: { arguments: Array<unknown> }) => c.arguments[0] === `Data type "bad" not supported by the connector. Data will be ignored.`
      )
    );
    assert.strictEqual(cacheWithoutTransformMock.mock.calls.length, 0);
  });

  it('should handle no transformer when supporting type', async () => {
    const cacheWithoutTransformMock = mock.fn(async (_data: OIBusContent) => undefined);
    north['cacheWithoutTransform'] = cacheWithoutTransformMock;
    await north['handleNoTransformer']({ type: 'time-values' } as OIBusContent);
    // handleNoTransformer only caches; cacheContent is responsible for triggering a run once.
    assert.strictEqual(cacheWithoutTransformMock.mock.calls.length, 1);
  });

  it('should transform any-content payload', async () => {
    const options: NorthTransformerWithOptions = {
      id: 'northId'
    } as NorthTransformerWithOptions;
    const outputBuffer = Buffer.from('output');
    const transformInMemory = mock.fn(async (_data: unknown, _source: CacheMetadataSource, _filename: string | null) => ({
      output: outputBuffer,
      metadata: {
        contentFile: '',
        contentType: 'opcua',
        numberOfElement: 1,
        contentSize: 0,
        createdAt: ''
      } satisfies CacheMetadata
    }));
    transformerServiceExports.createTransformer.mock.mockImplementation(() => ({ transformInMemory }) as unknown as OIBusTransformerMock);
    await north['executeTransformation']({ type: 'any-content', content: '' } as OIBusContent, options, {
      source: 'oianalytics-setpoints'
    } as CacheMetadataSource);
    assert.strictEqual(transformInMemory.mock.calls.length, 1);
    assert.deepStrictEqual(transformInMemory.mock.calls[0].arguments[1], { source: 'oianalytics-setpoints' });
    assert.strictEqual(transformInMemory.mock.calls[0].arguments[2], null);
    assert.strictEqual(cacheService.addCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.addCacheContent.mock.calls[0].arguments[0], outputBuffer);
    assert.deepStrictEqual(cacheService.addCacheContent.mock.calls[0].arguments[1], {
      contentType: 'opcua',
      contentFilename: '',
      numberOfElement: 1
    });
  });

  it('should transform setpoint payload', async () => {
    const options: NorthTransformerWithOptions = {
      id: 'northId'
    } as NorthTransformerWithOptions;
    const outputBuffer = Buffer.from('output');
    const transformInMemory = mock.fn(async (_data: unknown, _source: CacheMetadataSource, _filename: string | null) => ({
      output: outputBuffer,
      metadata: {
        contentFile: '',
        contentType: 'opcua',
        numberOfElement: 1,
        contentSize: 0,
        createdAt: ''
      } satisfies CacheMetadata
    }));
    transformerServiceExports.createTransformer.mock.mockImplementation(() => ({ transformInMemory }) as unknown as OIBusTransformerMock);
    await north['executeTransformation']({ type: 'setpoint', content: [] } as OIBusContent, options, {
      source: 'oianalytics-setpoints'
    } as CacheMetadataSource);
    assert.strictEqual(transformInMemory.mock.calls.length, 1);
    assert.deepStrictEqual(transformInMemory.mock.calls[0].arguments[1], { source: 'oianalytics-setpoints' });
    assert.strictEqual(transformInMemory.mock.calls[0].arguments[2], null);
    assert.strictEqual(cacheService.addCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.addCacheContent.mock.calls[0].arguments[0], outputBuffer);
    assert.deepStrictEqual(cacheService.addCacheContent.mock.calls[0].arguments[1], {
      contentType: 'opcua',
      contentFilename: '',
      numberOfElement: 1
    });
  });

  it('should cache without transform with max number of elements', async () => {
    north.connectorConfiguration.caching.throttling.maxNumberOfElements = 1;
    await north['cacheWithoutTransform']({ type: 'time-values', content: [{}, {}] } as OIBusContent);
    assert.strictEqual(cacheService.addCacheContent.mock.calls.length, 2);
  });

  it('should cache without transform with any-content', async () => {
    north.connectorConfiguration.caching.throttling.maxNumberOfElements = 1;
    await north['cacheWithoutTransform']({ type: 'any-content', content: '' } as OIBusContent);
    assert.strictEqual(cacheService.addCacheContent.mock.calls.length, 1);
  });

  it('should cache without transform', async () => {
    north.connectorConfiguration.caching.throttling.maxNumberOfElements = 0;
    await north['cacheWithoutTransform']({ type: 'time-values', content: [{}, {}] } as OIBusContent);
    assert.strictEqual(cacheService.addCacheContent.mock.calls.length, 1);
  });

  it('should get cache folder', () => {
    assert.strictEqual(north['getCacheFolder'](), 'cache');
  });

  it('should get cache sizes from the cache service', () => {
    cacheService.getCacheContentSizes.mock.mockImplementation(() => ({ cache: 10, error: 20, archive: 30 }));
    assert.deepStrictEqual(north.getCacheSizes(), { cache: 10, error: 20, archive: 30 });
    assert.strictEqual(cacheService.getCacheContentSizes.mock.calls.length, 1);
  });

  it('should resolve an oianalytics-setpoint transformer and only keep the first one found', () => {
    setConnectorTransformers([
      {
        id: 'setpoint1',
        options: {},
        transformer: { id: 'tr-setpoint-1', type: 'standard', functionName: 'noop', outputType: 'setpoint' },
        source: { type: 'oianalytics-setpoint' }
      },
      {
        id: 'setpoint2',
        options: {},
        transformer: { id: 'tr-setpoint-2', type: 'standard', functionName: 'noop', outputType: 'setpoint' },
        source: { type: 'oianalytics-setpoint' }
      }
    ]);

    const found = north['findTransformer']({ source: 'oianalytics-setpoints' } as CacheMetadataSource);
    // First-wins: the second oianalytics-setpoint transformer must NOT overwrite the first.
    assert.strictEqual((found as { id: string } | undefined)?.id, 'setpoint1');
  });

  it('should return undefined from findTransformer for an unhandled metadata source', () => {
    setConnectorTransformers([]);
    const found = north['findTransformer']({ source: 'unknown-source' } as unknown as CacheMetadataSource);
    assert.strictEqual(found, undefined);
  });

  it('should fall back to a single group when a value cannot be attributed to a known item', async () => {
    setConnectorTransformers([
      {
        id: 't1',
        options: {},
        transformer: { id: 'tr1', type: 'standard', functionName: 'noop', outputType: 'time-values' },
        source: { type: 'south', south: { id: 'southX' }, group: undefined, items: [{ id: 'i1', name: 'point-1' }] }
      },
      {
        id: 't2',
        options: {},
        transformer: { id: 'tr2', type: 'standard', functionName: 'noop', outputType: 'time-values' },
        source: { type: 'south', south: { id: 'southX' }, group: undefined, items: [{ id: 'i2', name: 'point-2' }] }
      }
    ]);

    const metadata: CacheMetadata = {
      contentFile: 'f.json',
      contentSize: 10,
      numberOfElement: 1,
      createdAt: '',
      contentType: 'time-values'
    };
    oiBusTransformer.transformInMemory.mock.resetCalls();
    oiBusTransformer.transformInMemory.mock.mockImplementation(async () => ({ metadata, output: Buffer.from('out') }));

    const v1 = { pointId: 'point-1', timestamp: '2020-01-01T00:00:00.000Z', data: { value: 1 } };
    const v2 = { pointId: 'point-2', timestamp: '2020-01-01T00:00:00.000Z', data: { value: 2 } };
    const unmatched = { pointId: 'point-unknown', timestamp: '2020-01-01T00:00:00.000Z', data: { value: 3 } };

    await north.cacheContent({ type: 'time-values', content: [v1, v2, unmatched] }, {
      source: 'south',
      southId: 'southX',
      items: [
        { id: 'i1', name: 'point-1' },
        { id: 'i2', name: 'point-2' }
      ]
    } as unknown as CacheMetadataSourceOriginSouth);

    // Falls back to a single group over the whole batch instead of dropping the unmatched value.
    assert.strictEqual(oiBusTransformer.transformInMemory.mock.calls.length, 1);
    assert.deepStrictEqual(oiBusTransformer.transformInMemory.mock.calls[0].arguments[0], [v1, v2, unmatched]);
    assert.ok(
      logger.warn.mock.calls.some((c: { arguments: Array<unknown> }) =>
        (c.arguments[0] as string).includes('Cannot route point "point-unknown" to a transformer')
      )
    );
  });

  it('should resolve item/group/south-level transformers independently when splitting a batch', async () => {
    setConnectorTransformers([
      {
        id: 'itemLevel',
        options: {},
        transformer: { id: 'tr-item', type: 'standard', functionName: 'noop', outputType: 'time-values' },
        source: { type: 'south', south: { id: 'southX' }, group: undefined, items: [{ id: 'i1', name: 'point-1' }] }
      },
      {
        id: 'groupLevel',
        options: {},
        transformer: { id: 'tr-group', type: 'standard', functionName: 'noop', outputType: 'time-values' },
        source: {
          type: 'south',
          south: { id: 'southX' },
          group: { id: 'g1', items: [{ id: 'i2', name: 'point-2' }] },
          items: []
        }
      },
      {
        id: 'southLevel',
        options: {},
        transformer: { id: 'tr-south', type: 'standard', functionName: 'noop', outputType: 'time-values' },
        source: { type: 'south', south: { id: 'southX' }, group: undefined, items: [] }
      }
    ]);

    const metadata: CacheMetadata = {
      contentFile: 'f.json',
      contentSize: 10,
      numberOfElement: 1,
      createdAt: '',
      contentType: 'time-values'
    };
    oiBusTransformer.transformInMemory.mock.resetCalls();
    oiBusTransformer.transformInMemory.mock.mockImplementation(async () => ({ metadata, output: Buffer.from('out') }));

    const v1 = { pointId: 'point-1', timestamp: '2020-01-01T00:00:00.000Z', data: { value: 1 } };
    const v2 = { pointId: 'point-2', timestamp: '2020-01-01T00:00:00.000Z', data: { value: 2 } };
    const v3 = { pointId: 'point-3', timestamp: '2020-01-01T00:00:00.000Z', data: { value: 3 } };

    await north.cacheContent({ type: 'time-values', content: [v1, v2, v3] }, {
      source: 'south',
      southId: 'southX',
      items: [
        { id: 'i1', name: 'point-1' },
        { id: 'i2', name: 'point-2' },
        { id: 'i3', name: 'point-3' }
      ]
    } as unknown as CacheMetadataSourceOriginSouth);

    // Item-level, group-level and south-level fallback each resolve a distinct transformer
    // for its item, so the batch is split into three groups.
    assert.strictEqual(oiBusTransformer.transformInMemory.mock.calls.length, 3);
  });

  it('should replace the current best candidate when a later item resolves to an earlier-listed transformer', () => {
    setConnectorTransformers([
      {
        id: 'later',
        options: {},
        transformer: { id: 'tr-later', type: 'standard', functionName: 'noop', outputType: 'time-values' },
        source: { type: 'south', south: { id: 'southY' }, group: undefined, items: [{ id: 'iB', name: 'point-b' }] }
      },
      {
        id: 'earlier',
        options: {},
        transformer: { id: 'tr-earlier', type: 'standard', functionName: 'noop', outputType: 'time-values' },
        source: { type: 'south', south: { id: 'southY' }, group: undefined, items: [{ id: 'iA', name: 'point-a' }] }
      }
    ]);

    // 'iA' (transformer "earlier", listIndex 1) is visited first and becomes `best`; then 'iB'
    // (transformer "later", listIndex 0) is visited and, since 0 < 1, replaces `best` — exercising
    // the `candidate.listIndex < best.listIndex` branch (not just the initial `!best` branch).
    const found = north['findTransformer']({
      source: 'south',
      southId: 'southY',
      items: [{ id: 'iA' }, { id: 'iB' }]
    } as unknown as CacheMetadataSource);

    assert.strictEqual((found as unknown as { id: string }).id, 'later');
  });
});
