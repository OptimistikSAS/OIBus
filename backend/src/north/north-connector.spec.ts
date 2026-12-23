import assert from 'node:assert/strict';
import fs, { type ReadStream, type Stats } from 'node:fs';
import fsAsync from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import { DateTime } from 'luxon';

import type { OIBusContent, OIBusFileContent } from '../../shared/model/common/content.model';
import type { NorthFileWriterSettings, NorthMQTTSettings, NorthSettings } from '../../shared/model/connector/north-settings.model';
import type { TransformerFileToFileSettings } from '../../shared/model/connector/transformer-settings.model';
import type { CacheContentUpdateCommand, CacheMetadata } from '../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';

import type { CacheContentToSend } from '../model/cache.service.model';
import type { CacheMetadataSource, CacheMetadataSourceOriginSouth } from '../model/engine.model';
import { OIBusError } from '../model/engine.model';
import type { NorthConnectorEntity } from '../model/north-connector.model';
import type { SouthConnectorEntityLight, SouthConnectorItemEntityLight, SouthItemGroupEntity } from '../model/south-connector.model';
import type { NorthTransformerWithOptions, SourceOriginSouth } from '../model/transformer.model';
import type CacheService from '../service/cache/cache.service';
import type * as Utils from '../service/utils';
import { CONNECTOR_IN_CLEAR_WARNING } from '../service/utils-clear-text';
import { cacheEntry, createCacheServiceMock } from '../tests/__mocks__/service/cache/cache-service.mock';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import OIBusTransformerMock from '../tests/__mocks__/service/transformers/oibus-transformer.mock';
import testData from '../tests/utils/test-data';
import { createMock, flushPromises, type Mocked, mockModule, reloadModule } from '../tests/utils/test-utils';
import type * as NorthConnectorModule from './north-connector';
import type NorthFileWriterClass from './north-file-writer/north-file-writer';

const nodeRequire = require;

type Transformers = NorthConnectorEntity<NorthSettings>['transformers'];

/** A transformer of time values routed from a south (south, group or items level) */
const timeValuesTransformer = (id: string, transformerId: string, source: Record<string, unknown>) => ({
  id,
  options: {},
  transformer: { id: transformerId, type: 'standard', functionName: 'noop', outputType: 'record-list' },
  source: { type: 'south', group: undefined, items: [], ...source }
});

/** Content cached by a south, without items */
const southSource: CacheMetadataSourceOriginSouth = {
  source: 'south',
  queryTime: testData.constants.dates.FAKE_NOW,
  southId: testData.south.list[1].id,
  southName: testData.south.list[1].name,
  items: []
};

const timeValue = (pointId: string, value: number) => ({ pointId, timestamp: '2020-01-01T00:00:00.000Z', value });

/** Time values cached by the south "southX" for the given items */
const southXSource = (items: Array<{ id: string; name: string }>) =>
  ({ source: 'south', southId: 'southX', items }) as unknown as CacheMetadataSourceOriginSouth;

const logged = (fn: PinoLogger['debug'], message: string) => fn.mock.calls.some(call => call.arguments[0] === message);

describe('NorthConnector', () => {
  let NorthFileWriter: typeof NorthFileWriterClass;

  let logger: PinoLogger;
  let cacheService: Mocked<CacheService>;
  let oiBusTransformer: OIBusTransformerMock;
  let createReadStream: Mock<typeof fs.createReadStream>;

  const realUtils: typeof Utils = nodeRequire('../service/utils');
  const createUtilsMocks = () => ({
    generateRandomId: mock.fn((_size?: number) => '1234567890')
  });
  const utilsExports = { ...realUtils, ...createUtilsMocks() };
  // The real transformer.service (runTransformerOnContent...): only the transformer creation is controlled
  const transformerServiceExports: Record<string, unknown> = {};
  const loggerService = { createChildLogger: (..._args: Array<unknown>): PinoLogger => logger };
  let createTransformer: Mock<() => OIBusTransformerMock>;

  before(() => {
    mockModule(nodeRequire, '../service/utils', utilsExports);
    mockModule(nodeRequire, '../service/logger/logger.service', { loggerService, default: class {} });
    // Loaded after the utils mock, so that it uses the mocked generateRandomId
    Object.assign(transformerServiceExports, reloadModule(nodeRequire, '../service/transformer.service'));
    mockModule(nodeRequire, '../service/transformer.service', transformerServiceExports);

    NorthFileWriter = reloadModule<{ default: typeof NorthFileWriterClass }>(nodeRequire, './north-file-writer/north-file-writer').default;
  });

  const contentToHandle: CacheContentToSend = {
    filenames: ['file1.json'],
    metadata: {
      contentFile: 'file1-123456.json',
      contentSize: 100,
      numberOfElement: 3,
      createdAt: testData.constants.dates.DATE_1,
      contentType: 'file'
    }
  };

  let north: NorthConnectorModule.default<NorthSettings>;

  beforeEach(() => {
    logger = new PinoLogger();
    cacheService = createCacheServiceMock();
    oiBusTransformer = new OIBusTransformerMock();
    createTransformer = mock.fn(() => oiBusTransformer);
    transformerServiceExports.createTransformer = createTransformer;
    Object.assign(utilsExports, createUtilsMocks());
    createReadStream = mock.method(fs, 'createReadStream', () => createMock<ReadStream>());
    mock.method(fsAsync, 'stat', async () => createMock<Stats>({ size: 100 }));
    mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: new Date(testData.constants.dates.FAKE_NOW) });

    north = new NorthFileWriter(structuredClone(testData.north.list[0]) as NorthConnectorEntity<NorthFileWriterSettings>, cacheService);
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  // Assign transformers through the setter, which also invalidates the transformer lookup so it is rebuilt on the next
  // cacheContent call. maxNumberOfElements=0 so that time-values aren't chunked.
  const setConnectorTransformers = (transformers: Array<unknown>) => {
    north.connectorConfiguration = {
      ...north['connector'],
      caching: { ...north['connector'].caching, throttling: { ...north['connector'].caching.throttling, maxNumberOfElements: 0 } },
      transformers: transformers as Transformers
    };
  };

  it('should be properly initialized', async () => {
    await north.start();
    assert.strictEqual(north.isEnabled(), true);
    assert.ok(logged(logger.debug, `North connector "${testData.north.list[0].name}" enabled`));
    assert.strictEqual(logger.error.mock.calls.length, 0);
    assert.ok(logged(logger.info, `North connector "${testData.north.list[0].name}" of type ${testData.north.list[0].type} started`));
    assert.deepStrictEqual(north.connectorConfiguration, testData.north.list[0]);
  });

  it('should warn when it connects while it sends its credentials without TLS', async () => {
    const mqtt: NorthMQTTSettings = {
      url: 'ws://broker:8080',
      qos: '1',
      authentication: { type: 'basic', username: 'user', password: 'encrypted' },
      certificateValidation: 'standard',
      reconnectPeriod: 1000,
      connectTimeout: 1000
    };
    await north.start();
    // the file writer sends no credential
    assert.ok(!logged(logger.warn, CONNECTOR_IN_CLEAR_WARNING));
    north['connector'] = { ...north['connector'], type: 'mqtt', settings: mqtt as unknown as NorthFileWriterSettings };

    await north.connect();
    assert.ok(logged(logger.warn, CONNECTOR_IN_CLEAR_WARNING));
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

  it('should not add its listeners twice when started again without a stop', async () => {
    // A north disabled at startup is started again when enabled
    north.connectorConfiguration = { ...north.connectorConfiguration, enabled: false };
    await north.start();
    north.connectorConfiguration = { ...north.connectorConfiguration, enabled: true };
    await north.start();
    const cacheSizeListener = mock.fn();
    const cacheContentSizeListener = mock.fn();
    north.metricsEvent.on('cache-size', cacheSizeListener);
    north.metricsEvent.on('cache-content-size', cacheContentSizeListener);
    const runMock = mock.fn(async (_taskDescription: { id: string; name: string }) => undefined);
    north.run = runMock;

    cacheService.cacheSizeEventEmitter.emit('cache-size', { cache: 1, error: 2, archive: 3 });
    cacheService.cacheSizeEventEmitter.emit('cache-content-size', 512);
    north.addTaskToQueue({ id: testData.scanMode.list[0].id, name: testData.scanMode.list[0].name });

    assert.strictEqual(cacheSizeListener.mock.calls.length, 1);
    assert.strictEqual(cacheContentSizeListener.mock.calls.length, 1);
    assert.strictEqual(runMock.mock.calls.length, 1);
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

    assert.ok(!logged(logger.debug, `Task "${testData.scanMode.list[0].name}" is already in queue`));
    assert.strictEqual(runMock.mock.calls.length, 1);
    assert.deepStrictEqual(runMock.mock.calls[0].arguments[0], {
      id: testData.scanMode.list[0].id,
      name: testData.scanMode.list[0].name
    });

    north.addTaskToQueue({ id: testData.scanMode.list[0].id, name: testData.scanMode.list[0].name });
    assert.ok(logged(logger.debug, `Task "${testData.scanMode.list[0].name}" is already in queue`));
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
    const scanMode = testData.scanMode.list[0];

    north.trigger(scanMode);
    await flushPromises();
    assert.strictEqual(handleContentWrapperMock.mock.calls.length, 1);

    // Triggers arriving during the wait run after it, once: they used to each start a run loop of their own
    north.trigger(scanMode);
    north.trigger(scanMode);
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
        c =>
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
    assert.ok(logged(logger.trace, `North run triggered by task "scan" (scanModeId1)`));
    assert.ok(logged(logger.trace, `North run triggered by task "previous task" (previous-task)`));
    assert.strictEqual(handleContentWrapperMock.mock.calls.length, 2);
    assert.strictEqual(triggerRunIfNecessaryMock.mock.calls.length, 1);
  });

  it('should properly disconnect', async () => {
    const disconnectListener = mock.fn();
    north.metricsEvent.on('disconnect', disconnectListener);

    await north.disconnect();
    assert.ok(logged(logger.info, `"${testData.north.list[0].name}" (${testData.north.list[0].id}) disconnected`));
    // Not stopping: a lost connection
    assert.deepStrictEqual(disconnectListener.mock.calls[0].arguments, [{ expected: false }]);
    // The cache keeps running for the reconnection: only stop() stops it
    assert.strictEqual(cacheService.stop.mock.calls.length, 0);
  });

  it('should properly stop', async () => {
    const disconnectMock = mock.fn(async () => undefined);
    north.disconnect = disconnectMock;
    await north.stop();
    assert.ok(logged(logger.debug, `Stopping "${testData.north.list[0].name}" (${testData.north.list[0].id})...`));
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    assert.strictEqual(cacheService.stop.mock.calls.length, 1);
    assert.ok(logged(logger.info, `"${testData.north.list[0].name}" stopped`));
  });

  it('should stop the cache even when the disconnection fails', async () => {
    north.disconnect = mock.fn(async () => {
      throw new Error('disconnect error');
    });

    await assert.rejects(north.stop(), /disconnect error/);

    assert.strictEqual(cacheService.stop.mock.calls.length, 1);
    assert.strictEqual(north['stopping'], false);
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
    assert.ok(logged(logger.debug, `Stopping "${testData.north.list[0].name}" (${testData.north.list[0].id})...`));
    assert.ok(logged(logger.debug, 'Waiting for task to finish'));
    assert.strictEqual(disconnectMock.mock.calls.length, 0);
    assert.strictEqual(cacheService.stop.mock.calls.length, 0);

    north.run({ id: 'trigger1', name: 'Another trigger' });
    assert.ok(logged(logger.debug, 'Task "Another trigger" not run because the connector is stopping or a run is already in progress'));

    resolvePromise();
    await flushPromises();
    assert.strictEqual(disconnectMock.mock.calls.length, 1);
    assert.strictEqual(cacheService.stop.mock.calls.length, 1);
    assert.ok(logged(logger.info, `"${testData.north.list[0].name}" stopped`));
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

  it('should remove the expired content of the error and archive folders', async () => {
    await north.removeExpiredCacheContent(1, 2);
    assert.deepStrictEqual(
      cacheService.removeExpiredContent.mock.calls.map(c => c.arguments),
      [
        ['error', 1],
        ['archive', 2]
      ]
    );
  });

  it('should dispose of the cache', () => {
    north.disposeCache();
    assert.strictEqual(cacheService.dispose.mock.calls.length, 1);
  });

  it('should refresh logger on refreshLogger()', async () => {
    const refreshedLogger = new PinoLogger();
    const createChildLogger = mock.method(loggerService, 'createChildLogger', () => refreshedLogger);

    north.refreshLogger();

    assert.strictEqual(createChildLogger.mock.calls.length, 1);
    assert.deepStrictEqual(createChildLogger.mock.calls[0].arguments, ['north', testData.north.list[0].id, testData.north.list[0].name]);
    assert.strictEqual(cacheService.refreshLogger.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.refreshLogger.mock.calls[0].arguments, [
      'north',
      testData.north.list[0].id,
      testData.north.list[0].name
    ]);
    // The connector now logs with the new child logger
    await north.stop();
    assert.strictEqual(refreshedLogger.debug.mock.calls.length, 1);
    assert.strictEqual(logger.debug.mock.calls.length, 0);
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
      cache: { remove: [contentToHandle.filenames[0]], move: [] },
      archive: { remove: [], move: [] },
      error: { remove: [], move: [] }
    });
  });

  it('should not handle content if not compatible', async () => {
    north['contentBeingSent'] = {
      filenames: ['file1.json'],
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
    assert.ok(logged(logger.error, `Unsupported data type: opcua (content "file1.json" (file1-123456.json))`));
    assert.deepStrictEqual(cacheService.updateCacheContent.mock.calls[0].arguments[0], {
      cache: { remove: [], move: [{ to: 'error', filename: contentToHandle.filenames[0] }] },
      archive: { remove: [], move: [] },
      error: { remove: [], move: [] }
    });
  });

  it('should send the entries grouped as one content, and acknowledge them together', async () => {
    const grouped: CacheContentToSend = {
      filenames: ['entry1', 'entry2'],
      metadata: { ...contentToHandle.metadata, contentType: 'record-list' }
    };
    north.supportedTypes = () => ['record-list'];
    cacheService.getCacheContentToSend.mock.mockImplementation(async () => grouped);
    const stream = Readable.from(['[1,2]']);
    cacheService.createContentStream.mock.mockImplementation(() => stream);
    const handleContentMock = mock.fn(async (_stream: Readable, _metadata: CacheMetadata) => undefined);
    north.handleContent = handleContentMock;

    await north.handleContentWrapper();

    assert.deepStrictEqual(cacheService.createContentStream.mock.calls[0].arguments[0], grouped);
    assert.strictEqual(handleContentMock.mock.calls[0].arguments[0], stream);
    assert.deepStrictEqual(handleContentMock.mock.calls[0].arguments[1], grouped.metadata);
    assert.strictEqual(stream.destroyed, true);
    assert.deepStrictEqual(cacheService.updateCacheContent.mock.calls[0].arguments[0], {
      cache: { remove: ['entry1', 'entry2'], move: [] },
      archive: { remove: [], move: [] },
      error: { remove: [], move: [] }
    });
  });

  it('should select the entries again when some of a group being retried are no longer in the cache', async () => {
    const grouped: CacheContentToSend = { filenames: ['entry1', 'entry2'], metadata: contentToHandle.metadata };
    cacheService.getCacheContentToSend.mock.mockImplementationOnce(async () => grouped, 0);
    cacheService.getCacheContentToSend.mock.mockImplementationOnce(async () => contentToHandle, 1);
    let attempt = 0;
    const handleContentMock = mock.fn(async () => {
      if (attempt++ === 0) {
        throw new OIBusError('handle error', true);
      }
    });
    north.handleContent = handleContentMock;

    await north.handleContentWrapper();
    // entry2 removed from the cache explorer in the meantime
    cacheService.isStillCached.mock.mockImplementation(() => false);
    await north.handleContentWrapper();

    assert.strictEqual(cacheService.getCacheContentToSend.mock.calls.length, 2);
    assert.deepStrictEqual(cacheService.createContentStream.mock.calls[1].arguments[0], contentToHandle);
    assert.deepStrictEqual(cacheService.updateCacheContent.mock.calls[0].arguments[0].cache.remove, contentToHandle.filenames);
    assert.ok(
      logged(logger.debug, 'Some entries of 2 contents grouped from "entry1" (3 elements) are no longer in the cache: selecting again')
    );
  });

  it('should count a content moved to the error folder by the checks of the cache as errored', async () => {
    const runStart = mock.fn();
    const runEnd = mock.fn();
    north.metricsEvent.on('run-start', runStart);
    north.metricsEvent.on('run-end', runEnd);
    cacheService.getCacheContentToSend.mock.mockImplementation(async (_max: number, onAltered?: (metadata: CacheMetadata) => void) => {
      onAltered!(contentToHandle.metadata);
      return null;
    });

    await north.handleContentWrapper();

    assert.strictEqual(runStart.mock.calls.length, 1);
    assert.strictEqual(runEnd.mock.calls[0].arguments[0].action, 'errored');
    assert.deepStrictEqual(runEnd.mock.calls[0].arguments[0].metadata, contentToHandle.metadata);
  });

  it('should retry the same grouped entries, then move them to the error folder together', async () => {
    north.connectorConfiguration.caching.error.retryCount = 1;
    const grouped: CacheContentToSend = { filenames: ['entry1', 'entry2'], metadata: contentToHandle.metadata };
    cacheService.getCacheContentToSend.mock.mockImplementation(async () => grouped);
    const handleContentMock = mock.fn(async () => {
      throw new OIBusError('handle error', false);
    });
    north.handleContent = handleContentMock;
    let attempts = 0;
    cacheService.recordSendFailure.mock.mockImplementation(async () => ++attempts);

    await north.handleContentWrapper();
    assert.strictEqual(cacheService.updateCacheContent.mock.calls.length, 0);
    await north.handleContentWrapper();

    assert.strictEqual(cacheService.getCacheContentToSend.mock.calls.length, 1);
    assert.strictEqual(handleContentMock.mock.calls.length, 2);
    assert.deepStrictEqual(
      cacheService.recordSendFailure.mock.calls.map(call => call.arguments),
      [
        [grouped, 'handle error', true],
        [grouped, 'handle error', true]
      ]
    );
    assert.ok(logged(logger.error, `Could not send 2 contents grouped from "entry1" (3 elements) (1). Error: handle error`));
    assert.ok(logged(logger.warn, 'Moving content into error after 2 errors'));
    assert.deepStrictEqual(cacheService.updateCacheContent.mock.calls[0].arguments[0], {
      cache: {
        remove: [],
        move: [
          { to: 'error', filename: 'entry1' },
          { to: 'error', filename: 'entry2' }
        ]
      },
      archive: { remove: [], move: [] },
      error: { remove: [], move: [] }
    });
    assert.strictEqual(north['contentBeingSent'], null);
  });

  it('should move a content into error from the attempts counted in the cache, across restarts', async () => {
    north.connectorConfiguration.caching.error.retryCount = 3;
    cacheService.getCacheContentToSend.mock.mockImplementation(async () => contentToHandle);
    north.handleContent = mock.fn(async () => {
      throw new OIBusError('handle error', false);
    });
    // Already failed 3 times before the restart: this attempt is the 4th
    cacheService.recordSendFailure.mock.mockImplementation(async () => 4);

    await north.handleContentWrapper();

    assert.strictEqual(north['errorCount'], 0);
    assert.deepStrictEqual(cacheService.updateCacheContent.mock.calls[0].arguments[0], {
      cache: { remove: [], move: [{ to: 'error', filename: contentToHandle.filenames[0] }] },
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
      cache: { remove: [], move: [{ to: 'archive', filename: contentToHandle.filenames[0] }] },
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
      cache: { remove: [], move: [{ to: 'error', filename: contentToHandle.filenames[0] }] },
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
    // Recorded, not counted: once its cause is fixed, the content gets all its retries
    assert.deepStrictEqual(cacheService.recordSendFailure.mock.calls[0].arguments, [contentToHandle, 'handle error', false]);
  });

  it('should log the send error and count the failures in memory when the cache cannot record them', async () => {
    north.connectorConfiguration.caching.error.retryCount = 1;
    cacheService.getCacheContentToSend.mock.mockImplementation(async () => contentToHandle);
    north.handleContent = mock.fn(async () => {
      throw new OIBusError('handle error', false);
    });
    cacheService.recordSendFailure.mock.mockImplementation(async () => {
      throw new Error('SQLITE_FULL');
    });

    await north.handleContentWrapper();
    assert.ok(
      logged(
        logger.error,
        `Could not send content "${contentToHandle.filenames[0]}" (${contentToHandle.metadata.contentFile}) (1). Error: handle error`
      )
    );
    assert.ok(
      logged(
        logger.error,
        `Could not record the failed send of content "${contentToHandle.filenames[0]}" (${contentToHandle.metadata.contentFile}): SQLITE_FULL`
      )
    );
    assert.strictEqual(north['errorCount'], 1);
    assert.strictEqual(cacheService.updateCacheContent.mock.calls.length, 0);

    await north.handleContentWrapper();
    assert.deepStrictEqual(cacheService.updateCacheContent.mock.calls[0].arguments[0].cache.move, [
      { to: 'error', filename: contentToHandle.filenames[0] }
    ]);
  });

  describe('server identity trust', () => {
    const presented: ServerIdentity = { type: 'ssh-host-key', fingerprint: 'SHA256:presented', details: { keyType: 'ssh-ed25519' } };

    it('should not check the identity of its server by default', async () => {
      assert.strictEqual(await north.retrieveServerIdentity(), null);
      assert.strictEqual(north.isServerNotTrusted(), false);
      assert.strictEqual(north.getPendingServerIdentity(), null);
    });

    it('should compare no identity by default, and trust none from its form', () => {
      assert.strictEqual(north.getServerIdentityTrustStatus(presented), 'unknown');
      assert.strictEqual(north['formServerIdentity'], null);

      north.trustFormServerIdentity(presented);
      assert.deepStrictEqual(north['formServerIdentity'], presented);
    });

    it('should keep the pending identity of a server refused', () => {
      assert.strictEqual(north.serverIdentityVerifier.verify(presented, null), false);

      assert.strictEqual(north.isServerNotTrusted(), true);
      assert.deepStrictEqual(north.getPendingServerIdentity(), { identity: presented, status: 'unknown' });
    });

    it('should keep the content in the cache without sending it while the server is not trusted', async () => {
      north.connectorConfiguration.caching.error.retryCount = 0;
      north.serverIdentityVerifier.verify(presented, null);
      cacheService.getCacheContentToSend.mock.mockImplementation(async () => contentToHandle);
      const handleContentMock = mock.fn(async () => undefined);
      north.handleContent = handleContentMock;

      await north.handleContentWrapper();
      await north.handleContentWrapper();

      // Retried past the retry count, but never moved to the error folder
      assert.strictEqual(cacheService.getCacheContentToSend.mock.calls.length, 1);
      assert.strictEqual(handleContentMock.mock.calls.length, 0);
      assert.strictEqual(cacheService.updateCacheContent.mock.calls.length, 0);
      assert.ok(north['contentBeingSent']);
      assert.ok(
        logger.error.mock.calls.some(call =>
          String(call.arguments[0]).endsWith('Error: The server is not trusted: review its identity and trust it to send the content')
        )
      );
    });

    it('should send the content again once the server is trusted', async () => {
      north.serverIdentityVerifier.verify(presented, null);
      cacheService.getCacheContentToSend.mock.mockImplementation(async () => contentToHandle);
      const handleContentMock = mock.fn(async () => undefined);
      north.handleContent = handleContentMock;
      await north.handleContentWrapper();
      assert.strictEqual(handleContentMock.mock.calls.length, 0);

      // Trusting the identity restarts the connector, which forgets the identity refused
      north.serverIdentityVerifier.reset();
      await north.handleContentWrapper();

      assert.strictEqual(north.isServerNotTrusted(), false);
      assert.strictEqual(handleContentMock.mock.calls.length, 1);
      assert.deepStrictEqual(cacheService.updateCacheContent.mock.calls[0].arguments[0], {
        cache: { remove: [contentToHandle.filenames[0]], move: [] },
        archive: { remove: [], move: [] },
        error: { remove: [], move: [] }
      });
    });

    it('should forget the pending identity when it starts', async () => {
      north.serverIdentityVerifier.verify(presented, null);
      assert.strictEqual(north.isServerNotTrusted(), true);

      await north.start();

      assert.strictEqual(north.isServerNotTrusted(), false);
      assert.strictEqual(north.getPendingServerIdentity(), null);
    });
  });

  it('should cache json content without maxSendCount', async () => {
    north['connector'].caching.throttling.maxNumberOfElements = 0;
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
      contentType: 'record-list'
    };
    const outputStream = Buffer.from('outputStream');
    oiBusTransformer.transformInMemory.mock.mockImplementation(async () => ({ metadata, output: outputStream }));

    await north.cacheContent(testData.oibusContent[0], southSource);

    assert.strictEqual(oiBusTransformer.transformInMemory.mock.calls.length, 1);
    assert.deepStrictEqual(oiBusTransformer.transformInMemory.mock.calls[0].arguments[0], testData.oibusContent[0].content);
    assert.deepStrictEqual(oiBusTransformer.transformInMemory.mock.calls[0].arguments[1], southSource);
    assert.strictEqual(oiBusTransformer.transformInMemory.mock.calls[0].arguments[2], null);

    assert.strictEqual(cacheService.writeCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.writeCacheContent.mock.calls[0].arguments[0], outputStream);
    assert.deepStrictEqual(cacheService.writeCacheContent.mock.calls[0].arguments[1], {
      contentType: metadata.contentType,
      contentFilename: metadata.contentFile,
      numberOfElement: metadata.numberOfElement,
      dataSource: { id: southSource.southId, name: southSource.southName },
      transformerId: 'transformerId3'
    });
  });

  it('should cache json content with maxSendCount', async () => {
    north['connector'].caching.throttling.maxNumberOfElements = testData.oibusContent[0].content!.length - 1;

    const metadata: CacheMetadata = {
      contentFile: '1234567890.json',
      contentSize: 100,
      numberOfElement: 1,
      createdAt: '',
      contentType: 'record-list'
    };
    const outputStream1 = Buffer.from('outputStream1');
    const outputStream2 = Buffer.from('outputStream2');

    let transformCallCount = 0;
    oiBusTransformer.transformInMemory.mock.mockImplementation(async () => {
      transformCallCount += 1;
      return { metadata, output: transformCallCount === 1 ? outputStream1 : outputStream2 };
    });

    await north.cacheContent(testData.oibusContent[0], southSource);

    assert.strictEqual(createTransformer.mock.calls.length, 1);

    assert.strictEqual(cacheService.writeCacheContent.mock.calls.length, 2);
    assert.strictEqual(cacheService.writeCacheContent.mock.calls[0].arguments[0], outputStream1);
    assert.strictEqual(cacheService.writeCacheContent.mock.calls[1].arguments[0], outputStream2);
  });

  it('should cache each chunk of a large batch before transforming the next one', async () => {
    north['connector'].caching.throttling.maxNumberOfElements = 1;
    const events: Array<string> = [];
    oiBusTransformer.transformInMemory.mock.mockImplementation(async () => {
      events.push('transform');
      return {
        metadata: { contentFile: '1234567890.json', contentSize: 0, numberOfElement: 1, createdAt: '', contentType: 'record-list' },
        output: Buffer.from('output')
      };
    });
    cacheService.writeCacheContent.mock.mockImplementation(async (_output, details) => {
      events.push('cache');
      return cacheEntry(details);
    });

    await north.cacheContent({ type: 'record-list', content: testData.oibusContent[0].content!.slice(0, 3) as Array<never> }, southSource);

    assert.deepStrictEqual(events, ['transform', 'cache', 'transform', 'cache', 'transform', 'cache']);
  });

  describe('transformation failures', () => {
    const records = () => testData.oibusContent[0] as OIBusContent;
    const recordCount = () => (testData.oibusContent[0].content as Array<object>).length;
    const output = () => ({
      metadata: { contentFile: 'out.json', contentSize: 0, numberOfElement: 1, createdAt: '', contentType: 'time-values' },
      output: Buffer.from('output')
    });

    it('should insert the outputs of a transformation together', async () => {
      north['connector'].caching.throttling.maxNumberOfElements = 1;
      oiBusTransformer.transformInMemory.mock.mockImplementation(async () => output());

      await north.cacheContent(records(), southSource);

      assert.strictEqual(cacheService.writeCacheContent.mock.calls.length, recordCount());
      assert.strictEqual(cacheService.commitCacheContents.mock.calls.length, 1);
      assert.strictEqual(cacheService.commitCacheContents.mock.calls[0].arguments[0].length, recordCount());
    });

    it('should keep the input of a south content whose transformation fails, without its outputs', async () => {
      north['connector'].caching.throttling.maxNumberOfElements = 1;
      let calls = 0;
      oiBusTransformer.transformInMemory.mock.mockImplementation(async () => {
        if (++calls === 2) {
          throw new Error('boom');
        }
        return output();
      });

      await north.cacheContent(records(), southSource);

      assert.strictEqual(cacheService.commitCacheContents.mock.calls.length, 0);
      assert.strictEqual(cacheService.discardCacheContents.mock.calls[0].arguments[0].length, 1);
      assert.deepStrictEqual(cacheService.keepTransformationInput.mock.calls[0].arguments, [
        records(),
        southSource,
        {
          dataSource: { id: southSource.southId, name: southSource.southName },
          transformerId: 'transformerId3',
          errorReason: 'Transformation failed: boom'
        }
      ]);
      assert.ok(
        logged(
          logger.error,
          `Transformation of ${recordCount()} element(s) by transformer "transformerId3" failed, its input is kept in the error folder: boom`
        )
      );
    });

    it('should log a failed transformation whose input cannot be kept', async () => {
      oiBusTransformer.transformInMemory.mock.mockImplementation(async () => {
        throw new Error('boom');
      });
      cacheService.keepTransformationInput.mock.mockImplementation(async () => {
        throw new Error('disk full');
      });

      await north.cacheContent({ type: 'file', content: 'a,b', filename: 'data.csv' }, southSource);

      assert.ok(
        logged(
          logger.error,
          'Transformation of file "data.csv" by transformer "transformerId3" failed (boom), and its input could not be kept: disk full'
        )
      );
    });

    it('should give the error to the sender of a content of the OIBus API, and to a stopping history query', async () => {
      north['findTransformer'] = mock.fn((_metadataSource: CacheMetadataSource) => north['connector'].transformers[0]);
      oiBusTransformer.transformInMemory.mock.mockImplementation(async () => {
        throw new Error('boom');
      });

      await assert.rejects(north.cacheContent(records(), { source: 'oibus-api', dataSourceId: 'api' }), /boom/);
      const controller = new AbortController();
      controller.abort();
      await assert.rejects(north.cacheContent(records(), southSource, controller.signal), /boom/);
      assert.strictEqual(cacheService.keepTransformationInput.mock.calls.length, 0);
    });

    it('should write to disk the content of the queue whose transformation is interrupted by the stop of OIBus', async () => {
      north['connector'].caching.throttling.maxNumberOfElements = 1;
      const controller = new AbortController();
      oiBusTransformer.transformInMemory.mock.mockImplementation(async () => {
        controller.abort();
        throw new Error('aborted');
      });

      await north.cacheContent(records(), southSource, controller.signal, 123);

      assert.strictEqual(cacheService.commitCacheContents.mock.calls.length, 0);
      assert.deepStrictEqual(cacheService.queueInput.mock.calls[0].arguments, [
        records(),
        southSource,
        { id: southSource.southId, name: southSource.southName },
        123
      ]);
      assert.strictEqual(cacheService.keepTransformationInput.mock.calls.length, 0);
      assert.ok(logged(logger.debug, 'Transformation interrupted by the stop: its input is written to disk, cached at the next start'));

      // Already interrupted: written to disk without being transformed
      await north.cacheContent(records(), southSource, controller.signal, 456);
      assert.strictEqual(oiBusTransformer.transformInMemory.mock.calls.length, 1);
      assert.strictEqual(cacheService.queueInput.mock.calls[1].arguments[3], 456);
    });

    it('should transform again an input moved back to the cache, replacing it with its outputs', async () => {
      cacheService.updateCacheContent.mock.mockImplementation(async () => ['input']);
      cacheService.readTransformationInput.mock.mockImplementation(async () => ({
        data: records(),
        source: southSource,
        stateChangedAt: 1
      }));
      oiBusTransformer.transformInMemory.mock.mockImplementation(async () => output());

      await north.updateCacheContent({
        cache: { remove: [], move: [] },
        error: { remove: [], move: [{ filename: 'input', to: 'cache' }] },
        archive: { remove: [], move: [] }
      });
      await north['inputTransformationRun'];

      assert.strictEqual(cacheService.readTransformationInput.mock.calls[0].arguments[0], 'input');
      assert.strictEqual(cacheService.commitCacheContents.mock.calls.length, 1);
      assert.deepStrictEqual(cacheService.commitCacheContents.mock.calls[0].arguments[1], { id: 'input', stateChangedAt: 1 });
      assert.ok(logged(logger.info, 'Input "input" transformed into 1 content(s) to send'));
    });

    it('should keep an input in error when its transformation fails again', async () => {
      cacheService.readTransformationInput.mock.mockImplementation(async () => ({
        data: records(),
        source: southSource,
        stateChangedAt: 1
      }));
      north['connector'].caching.throttling.maxNumberOfElements = 1;
      let calls = 0;
      oiBusTransformer.transformInMemory.mock.mockImplementation(async () => {
        if (++calls === 2) {
          throw new Error('boom');
        }
        return output();
      });

      north.transformInputsAgain(['input']);
      await north['inputTransformationRun'];

      assert.strictEqual(cacheService.commitCacheContents.mock.calls.length, 0);
      // The output written before the failure is removed
      assert.ok(cacheService.discardCacheContents.mock.calls.some(call => call.arguments[0].length === 1));
      assert.deepStrictEqual(cacheService.recordTransformationFailure.mock.calls[0].arguments, ['input', 'Transformation failed: boom']);
      assert.ok(logged(logger.error, 'Transformation of input "input" failed again, it stays in the error folder: boom'));
    });

    it('should skip an input removed since, and log when its outputs cannot be cached', async () => {
      north.transformInputsAgain(['gone']);
      await north['inputTransformationRun'];
      assert.ok(logged(logger.debug, 'Input "gone" not found in the cache: not transformed again'));

      cacheService.readTransformationInput.mock.mockImplementation(async () => ({
        data: records(),
        source: southSource,
        stateChangedAt: 1
      }));
      oiBusTransformer.transformInMemory.mock.mockImplementation(async () => output());
      cacheService.commitCacheContents.mock.mockImplementation(async () => {
        throw new Error('disk full');
      });
      north.transformInputsAgain(['input']);
      await north['inputTransformationRun'];
      assert.ok(logged(logger.error, 'Could not cache the transformation of input "input", it stays in the error folder: disk full'));
    });

    it('should discard the transformation of an input moved or removed meanwhile', async () => {
      cacheService.readTransformationInput.mock.mockImplementation(async () => ({
        data: records(),
        source: southSource,
        stateChangedAt: 1
      }));
      oiBusTransformer.transformInMemory.mock.mockImplementation(async () => output());
      cacheService.commitCacheContents.mock.mockImplementation(async () => false);

      north.transformInputsAgain(['input']);
      await north['inputTransformationRun'];

      assert.ok(logged(logger.info, 'Input "input" moved or removed while it was transformed again: its transformation is discarded'));
    });

    it('should keep an input that no transformer of the north takes any more', async () => {
      cacheService.readTransformationInput.mock.mockImplementation(async () => ({
        data: records(),
        source: southSource,
        stateChangedAt: 1
      }));
      north['findTransformer'] = mock.fn((_metadataSource: CacheMetadataSource) => undefined);

      north.transformInputsAgain(['input']);
      await north['inputTransformationRun'];

      assert.strictEqual(cacheService.commitCacheContents.mock.calls.length, 0);
      assert.deepStrictEqual(cacheService.recordTransformationFailure.mock.calls[0].arguments, [
        'input',
        'Not transformed again: no transformer of the North takes its data'
      ]);
      assert.ok(
        logged(logger.warn, 'Input "input" not transformed again: no transformer of the North takes its data, it stays in the error folder')
      );
    });

    it('should keep an input in error while the cache is at its maximum size', async () => {
      north['connector'].caching.throttling.maxSize = 1;
      cacheService.getCacheContentSizes.mock.mockImplementation(() => ({ cache: 1024 * 1024, error: 0, archive: 0 }));

      north.transformInputsAgain(['input']);
      await north['inputTransformationRun'];

      assert.strictEqual(cacheService.readTransformationInput.mock.calls.length, 0);
      assert.deepStrictEqual(cacheService.recordTransformationFailure.mock.calls[0].arguments, [
        'input',
        'Not transformed again: the cache reached its maximum size'
      ]);
      assert.ok(
        logged(logger.warn, 'Input "input" not transformed again: the cache reached its maximum size, it stays in the error folder')
      );
    });

    it('should go on with the next inputs after an unexpected error', async () => {
      cacheService.readTransformationInput.mock.mockImplementationOnce(async () => {
        throw new Error('database closed');
      });
      cacheService.recordTransformationFailure.mock.mockImplementationOnce(() => {
        throw new Error('database closed');
      });
      north.transformInputsAgain(['first']);
      north.transformInputsAgain(['second']);
      await north['inputTransformationRun'];

      assert.ok(logged(logger.error, 'Could not transform inputs again: database closed'));
      assert.deepStrictEqual(
        cacheService.readTransformationInput.mock.calls.map(call => call.arguments[0]),
        ['first', 'second']
      );
    });

    it('should not transform inputs again once the north is deleted', async () => {
      await north.closeCacheQueue();
      north.transformInputsAgain(['input']);
      await north['inputTransformationRun'];
      assert.strictEqual(cacheService.readTransformationInput.mock.calls.length, 0);
    });
  });

  it('should split a multi-item time-values batch across per-item transformers', async () => {
    setConnectorTransformers([
      timeValuesTransformer('t1', 'tr1', { south: { id: 'southX' }, items: [{ id: 'i1', name: 'point-1' }] }),
      timeValuesTransformer('t2', 'tr2', { south: { id: 'southX' }, items: [{ id: 'i2', name: 'point-2' }] })
    ]);

    const v1 = timeValue('point-1', 1);
    const v2 = timeValue('point-2', 2);
    const v3 = timeValue('point-1', 3);

    await north.cacheContent(
      { type: 'record-list', content: [v1, v2, v3] },
      southXSource([
        { id: 'i1', name: 'point-1' },
        { id: 'i2', name: 'point-2' }
      ])
    );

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
      timeValuesTransformer('t1', 'tr1', {
        south: { id: 'southX' },
        items: [
          { id: 'i1', name: 'point-1' },
          { id: 'i2', name: 'point-2' }
        ]
      })
    ]);

    const content = [timeValue('point-1', 1), timeValue('point-2', 2)];
    await north.cacheContent(
      { type: 'record-list', content },
      southXSource([
        { id: 'i1', name: 'point-1' },
        { id: 'i2', name: 'point-2' }
      ])
    );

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

  it('should drop the content no transformer is configured for', async () => {
    const findTransformerMock = mock.fn((_metadataSource: CacheMetadataSource) => undefined as NorthTransformerWithOptions | undefined);
    north['findTransformer'] = findTransformerMock;
    await north.cacheContent(testData.oibusContent[0], { source: 'test' });

    assert.strictEqual(findTransformerMock.mock.calls.length, 1);
    assert.strictEqual(cacheService.writeCacheContent.mock.calls.length, 0);
    assert.ok(logged(logger.trace, `No transformer configured for data of type ${testData.oibusContent[0].type}. Data will be ignored.`));
  });

  describe('queueContent', () => {
    const records = (pointId: string): OIBusContent => ({ type: 'record-list', content: [{ pointId, timestamp: '2023-01-01', value: 1 }] });
    const queued = (data: OIBusContent, size = 0, fileSize = 0) => ({
      data,
      source: { source: 'test' } as const,
      size,
      fileSize,
      done: mock.fn()
    });
    // Every cacheContent call waits until its gate is opened, in order
    let gates: Array<() => void>;
    let cacheContent: Mock<NorthConnectorModule.default<NorthSettings>['cacheContent']>;

    beforeEach(() => {
      gates = [];
      cacheContent = mock.method(
        north,
        'cacheContent',
        (_data: OIBusContent, _source: CacheMetadataSource) => new Promise<void>(resolve => gates.push(resolve))
      );
    });

    it('should cache the queued contents one at a time, in order, outside of the call of the south', async () => {
      const first = queued(records('a'));
      const second = queued(records('b'));

      assert.strictEqual(north.queueContent(first), true);
      assert.strictEqual(north.queueContent(second), true);
      assert.strictEqual(cacheContent.mock.calls.length, 0);

      await flushPromises();
      assert.strictEqual(cacheContent.mock.calls.length, 1);
      assert.deepStrictEqual(cacheContent.mock.calls[0].arguments.slice(0, 2), [first.data, first.source]);
      // Received now: when OIBus stops, its transformation is interrupted and its input written to disk
      assert.strictEqual(cacheContent.mock.calls[0].arguments[2], north['stopTransformation'].signal);
      assert.strictEqual(cacheContent.mock.calls[0].arguments[3], Date.now());
      assert.deepStrictEqual(north.queuedContents, { count: 1, size: 0 });

      gates[0]();
      await flushPromises();
      assert.strictEqual(first.done.mock.calls.length, 1);
      assert.strictEqual(second.done.mock.calls.length, 0);
      assert.deepStrictEqual(cacheContent.mock.calls[1].arguments.slice(0, 2), [second.data, second.source]);

      gates[1]();
      await flushPromises();
      assert.strictEqual(second.done.mock.calls.length, 1);
      assert.deepStrictEqual(north.queuedContents, { count: 0, size: 0 });

      // Starts again for the next content
      north.queueContent(queued(records('c')));
      await flushPromises();
      assert.strictEqual(cacheContent.mock.calls.length, 3);
    });

    it('should write to disk the content arriving when the queue holds its maximum number of contents, and the next ones', async () => {
      north['connector'].caching.throttling.maxQueuedContents = 3;
      north.queueContent(queued(records('being cached')));
      await flushPromises();
      for (let i = 0; i < 3; i++) {
        assert.strictEqual(north.queueContent(queued(records(`${i}`))), true);
      }

      const overflow = queued(records('overflow'));
      assert.strictEqual(north.queueContent(overflow), true);
      assert.strictEqual(
        logger.warn.mock.calls[0].arguments[0],
        'The queue of content to cache is full (3 content(s) waiting): the next contents are written to disk, and cached once ' +
          'the queue is empty. The North connector transforms and caches content slower than it receives it'
      );
      await flushPromises();
      // The fifth content received in this millisecond
      assert.deepStrictEqual(cacheService.queueInput.mock.calls[0].arguments, [overflow.data, overflow.source, null, Date.now() + 4]);
      assert.strictEqual(overflow.done.mock.calls.length, 1);

      // The next contents too, even with room in the queue: after the content written to disk
      gates[0]();
      await flushPromises();
      const next = queued(records('next'));
      assert.strictEqual(north.queueContent(next), true);
      await flushPromises();
      assert.deepStrictEqual(cacheService.queueInput.mock.calls[1].arguments[0], next.data);
      assert.strictEqual(logger.warn.mock.calls.length, 1);
    });

    it('should give the contents received in the same millisecond distinct receive times, in order', async () => {
      north['writingToDisk'] = true;
      north.queueContent(queued(records('a')));
      north.queueContent(queued(records('b')));
      north.queueContent(queued(records('c')));
      await flushPromises();

      assert.deepStrictEqual(
        cacheService.queueInput.mock.calls.map(call => call.arguments[3]),
        [Date.now(), Date.now() + 1, Date.now() + 2]
      );
      // Not before the last one, once the clock catches up
      mock.timers.tick(10);
      north.queueContent(queued(records('d')));
      await flushPromises();
      assert.strictEqual(cacheService.queueInput.mock.calls[3].arguments[3], Date.now());
    });

    it('should write to disk every content handed at once, more than twice the maximum number of the queue', async () => {
      // As South MQTT does: one content per item, with no time to write any of them in between
      north['connector'].caching.throttling.maxQueuedContents = 100;
      const contents = Array.from({ length: 1000 }, (_, i) => queued(records(`${i}`), 50));
      assert.deepStrictEqual(
        contents.filter(content => !north.queueContent(content)),
        []
      );
      assert.deepStrictEqual(north.queuedContents, { count: 999, size: 50_000 });

      await flushPromises();
      while (north['diskQueue'].length > 0) {
        await flushPromises();
      }
      assert.deepStrictEqual(
        cacheService.queueInput.mock.calls.map(call => call.arguments[0]),
        contents.slice(100).map(({ data }) => data)
      );
      // Only the warning telling that the queue is full: nothing dropped
      assert.strictEqual(logger.warn.mock.calls.length, 1);
    });

    it('should drop the content arriving when the contents waiting to be written to disk hold too much memory', async () => {
      north['connector'].caching.throttling.maxQueuedContents = 1;
      // 1 MiB: each content waiting counts for its size and 1 KiB
      north['connector'].caching.throttling.maxQueuedContentSize = 1;
      const HALF_SIZE = 512 * 1024;
      const writes: Array<() => void> = [];
      cacheService.queueInput.mock.mockImplementation(() => new Promise<void>(resolve => writes.push(resolve)));
      north.queueContent(queued(records('being cached')));
      await flushPromises();
      north.queueContent(queued(records('waiting')));
      // Written, then waiting to be written
      assert.strictEqual(north.queueContent(queued(records('being written'))), true);
      assert.strictEqual(north.queueContent(queued(records('to write'), HALF_SIZE)), true);

      const dropped = queued(records('dropped'), HALF_SIZE);
      assert.strictEqual(north.queueContent(dropped), false);
      assert.strictEqual(dropped.done.mock.calls.length, 1);
      assert.strictEqual(
        logger.warn.mock.calls[1].arguments[0],
        '1 content(s) dropped: the queue of content to cache is full, and so is the queue of content to write to disk (1 content(s) ' +
          'waiting, 0 MB in memory, 0 MB of files). The North connector transforms and caches content slower than it receives it'
      );

      // At most one warning a minute, with the number dropped since the last one
      north.queueContent(queued(records('dropped 2'), HALF_SIZE));
      north.queueContent(queued(records('dropped 3'), HALF_SIZE));
      assert.strictEqual(logger.warn.mock.calls.length, 2);
      mock.timers.tick(60_000);
      north.queueContent(queued(records('dropped 4'), HALF_SIZE));
      assert.strictEqual(logger.warn.mock.calls.length, 3);
      assert.ok((logger.warn.mock.calls[2].arguments[0] as string).startsWith('3 content(s) dropped'));
      // A smaller one still fits: only the memory counts
      assert.strictEqual(north.queueContent(queued(records('small'))), true);
      // The content being written is no longer waiting
      assert.deepStrictEqual(north.queuedContents.count, 3);

      writes[0]();
      await flushPromises();
      assert.deepStrictEqual(north.queuedContents.count, 2);
    });

    it('should write to disk the content that would make the queue hold too much memory, but accept any content when empty', async () => {
      // 1 MiB
      north['connector'].caching.throttling.maxQueuedContentSize = 1;
      const MAX_QUEUED_CONTENT_SIZE = 1024 * 1024;
      north.queueContent(queued(records('being cached'), 10));
      await flushPromises();
      // The content being cached is no longer in the queue, but its memory still counts
      assert.strictEqual(north.queueContent(queued(records('larger than the limit'), MAX_QUEUED_CONTENT_SIZE + 1)), true);
      const small = queued(records('small'), 1);
      assert.strictEqual(north.queueContent(small), true);
      // Being written to disk, its memory still counts
      assert.deepStrictEqual(north.queuedContents, { count: 1, size: MAX_QUEUED_CONTENT_SIZE + 12 });

      await flushPromises();
      assert.deepStrictEqual(cacheService.queueInput.mock.calls[0].arguments[0], small.data);
      assert.deepStrictEqual(north.queuedContents, { count: 1, size: MAX_QUEUED_CONTENT_SIZE + 11 });
    });

    it('should apply a change of the limits of the queue to the next contents', async () => {
      north.queueContent(queued(records('being cached')));
      await flushPromises();
      assert.strictEqual(north.queueContent(queued(records('a'))), true);
      assert.strictEqual(north.queueContent(queued(records('b'))), true);

      // The settings of the north updated: lower than the contents already waiting, which are kept
      north.connectorConfiguration = {
        ...north.connectorConfiguration,
        caching: {
          ...north.connectorConfiguration.caching,
          throttling: { ...north.connectorConfiguration.caching.throttling, maxQueuedContents: 1 }
        }
      };
      assert.strictEqual(north.queueContent(queued(records('c'))), true);
      assert.strictEqual(north['writingToDisk'], true);
      await flushPromises();
      assert.strictEqual(cacheService.queueInput.mock.calls.length, 1);
      assert.deepStrictEqual(north.queuedContents.count, 2);
      // Until the contents written to disk are cached
      north['writingToDisk'] = false;

      north.connectorConfiguration = {
        ...north.connectorConfiguration,
        caching: {
          ...north.connectorConfiguration.caching,
          throttling: { ...north.connectorConfiguration.caching.throttling, maxQueuedContents: 3 }
        }
      };
      assert.strictEqual(north.queueContent(queued(records('d'))), true);
    });

    it('should keep the memory of the content being cached counted when the queue is discarded', async () => {
      north.queueContent(queued(records('being cached'), 10));
      north.queueContent(queued(records('waiting'), 20));
      await flushPromises();

      cacheService.queueInput.mock.mockImplementation(() => new Promise<void>(() => undefined));
      const flush = north.flushCacheQueue(1000);
      await flushPromises();
      mock.timers.tick(1000);
      await flushPromises();
      mock.timers.tick(1000);
      await flush;
      // The content waiting is being written: its memory still counts
      assert.deepStrictEqual(north.queuedContents, { count: 0, size: 30 });

      gates[0]();
      await flushPromises();
      assert.deepStrictEqual(north.queuedContents, { count: 0, size: 20 });
    });

    it('should drop a file when the cache and the files waiting to be cached reach the maximum storage size', async () => {
      north['connector'].caching.throttling.maxSize = 10;
      cacheService.getCacheContentSizes.mock.mockImplementation(() => ({ cache: 4 * 1024 * 1024, error: 0, archive: 0 }));
      const file = (fileSize: number) => queued({ type: 'file', filePath: '/queue/file.csv' }, 0, fileSize);

      assert.strictEqual(north.queueContent(file(5 * 1024 * 1024)), true);
      assert.strictEqual(north.queueContent(file(1024 * 1024)), true);
      // 4 MB of cache + 6 MB of files waiting: full for files, not for the content held in memory (see cacheContent)
      assert.strictEqual(north.queueContent(file(1)), false);
      assert.strictEqual(north.queueContent(queued(records('in memory'), 10)), true);
      assert.strictEqual(
        logger.warn.mock.calls[0].arguments[0],
        '1 content(s) dropped: the cache and the files waiting to be cached reach the maximum storage size (2 content(s) waiting, ' +
          '0 MB in memory, 6 MB of files). The North connector transforms and caches content slower than it receives it'
      );

      // Once cached, the files no longer count
      await flushPromises();
      gates[0]();
      await flushPromises();
      gates[1]();
      await flushPromises();
      assert.strictEqual(north.queueContent(file(1)), true);
    });

    it('should not limit the files waiting without maximum storage size', () => {
      north['connector'].caching.throttling.maxSize = 0;
      assert.strictEqual(north.queueContent(queued({ type: 'file', filePath: '/queue/file.csv' }, 0, 1024 * 1024 * 1024)), true);
      assert.strictEqual(north.queueContent(queued({ type: 'file', filePath: '/queue/file.csv' }, 0, 1024 * 1024 * 1024)), true);
      assert.strictEqual(cacheService.getCacheContentSizes.mock.calls.length, 0);
    });

    it('should log the error of a content and go on with the next one', async () => {
      cacheContent.mock.mockImplementationOnce(() => Promise.reject(new Error('transform error')));
      const failing = queued(records('a'));
      const next = queued(records('b'), 10);

      north.queueContent(failing);
      north.queueContent(next);
      await flushPromises();

      assert.ok(logger.error.mock.calls.some(call => call.arguments[0] === 'Error while caching content: transform error'));
      assert.strictEqual(failing.done.mock.calls.length, 1);
      assert.strictEqual(cacheContent.mock.calls.length, 2);
      gates[0]();
      await flushPromises();
      assert.strictEqual(next.done.mock.calls.length, 1);
      assert.deepStrictEqual(north.queuedContents, { count: 0, size: 0 });
    });

    it('should wait for the content being cached when flushing the queue', async () => {
      await north.flushCacheQueue(1000);
      north['flushing'] = false;
      north['writingToDisk'] = false;

      north.queueContent(queued(records('a')));
      await flushPromises();
      let flushed = false;
      const flush = north.flushCacheQueue(1000).then(() => {
        flushed = true;
      });
      await flushPromises();
      assert.strictEqual(flushed, false);

      gates[0]();
      await flush;
      assert.strictEqual(logger.warn.mock.calls.length, 0);
      assert.strictEqual(north['stopTransformation'].signal.aborted, false);
    });

    it('should write to disk the contents waiting when flushing the queue, before those already waiting for the disk, and the next ones', async () => {
      north['connector'].caching.throttling.maxQueuedContents = 1;
      north.queueContent(queued(records('being cached')));
      await flushPromises();
      const waiting = queued(records('waiting'));
      north.queueContent(waiting);
      mock.timers.tick(1);
      const overflow = queued(records('overflow'));
      north.queueContent(overflow);

      const flush = north.flushCacheQueue(1000);
      north['connector'].caching.throttling.maxQueuedContents = 10;
      const queuedWhileStopping = queued(records('queued while stopping'));
      north.queueContent(queuedWhileStopping);
      gates[0]();
      await flush;

      assert.deepStrictEqual(
        cacheService.queueInput.mock.calls.map(call => [call.arguments[0], call.arguments[3]]),
        [
          [overflow.data, Date.now() + 1],
          [waiting.data, Date.now()],
          [queuedWhileStopping.data, Date.now() + 2]
        ]
      );
      assert.ok(logged(logger.info, '1 content(s) waiting to be cached written to disk: cached at the next start'));
      // Not cached after the content being cached: OIBus stops
      assert.strictEqual(cacheContent.mock.calls.length, 1);
      assert.strictEqual(cacheService.nextInput.mock.calls.length, 0);
    });

    it('should interrupt the content being cached once the flush times out, and discard the contents not written to disk', async () => {
      cacheService.queueInput.mock.mockImplementation(() => new Promise<void>(() => undefined));
      north.queueContent(queued(records('being cached')));
      await flushPromises();
      const beingWritten = queued(records('being written'), 10);
      const waiting = queued(records('waiting'), 10);
      north.queueContent(beingWritten);
      north.queueContent(waiting);

      const flush = north.flushCacheQueue(1000);
      await flushPromises();
      mock.timers.tick(1000);
      await flushPromises();
      assert.strictEqual(north['stopTransformation'].signal.aborted, true);
      // Interrupted, the transformation ends
      gates[0]();
      await flushPromises();
      mock.timers.tick(1000);
      await flush;

      assert.strictEqual(waiting.done.mock.calls.length, 1);
      assert.strictEqual(beingWritten.done.mock.calls.length, 0);
      assert.deepStrictEqual(north.queuedContents, { count: 0, size: 10 });
      assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, ['1 content(s) waiting to be cached discarded']);
    });

    it('should cache the contents written to disk once the queue is empty, oldest first, then queue in memory again', async () => {
      const outputs = [cacheEntry({ contentType: 'time-values' }, 'output')];
      const transformGroup = mock.fn(async () => outputs);
      north['transformGroup'] = transformGroup;
      const inputs = ['input1', 'input2'];
      cacheService.nextInput.mock.mockImplementation(() => inputs.shift() ?? null);
      cacheService.readTransformationInput.mock.mockImplementation(async (id: string) => ({
        data: records(id),
        source: { source: 'test' },
        stateChangedAt: 5
      }));
      north.queueContent(queued(records('in memory')));
      north['writingToDisk'] = true;
      await flushPromises();
      assert.strictEqual(cacheService.nextInput.mock.calls.length, 0);

      gates[0]();
      await flushPromises();
      assert.deepStrictEqual(
        cacheService.commitCacheContents.mock.calls.map(call => call.arguments),
        [
          [outputs, { id: 'input1', stateChangedAt: 5 }],
          [outputs, { id: 'input2', stateChangedAt: 5 }]
        ]
      );
      assert.strictEqual(north['writingToDisk'], false);
      assert.ok(logged(logger.info, 'The contents written to disk are cached: the next contents are queued in memory again'));
      north.queueContent(queued(records('next')));
      await flushPromises();
      assert.strictEqual(cacheContent.mock.calls.length, 2);
      assert.strictEqual(cacheService.queueInput.mock.calls.length, 0);
    });

    it('should move to the error folder a content written to disk that cannot be transformed', async () => {
      const inputs = ['failing', 'unreadable', 'uncommitted'];
      cacheService.nextInput.mock.mockImplementation(() => inputs.shift() ?? null);
      cacheService.readTransformationInput.mock.mockImplementation(async (id: string) =>
        id === 'unreadable' ? null : { data: records(id), source: { source: 'test' }, stateChangedAt: 5 }
      );
      north['transformGroup'] = mock.fn(async (group: { data: OIBusContent }) => {
        if ((group.data.content as Array<{ pointId: string }>)[0].pointId === 'failing') {
          throw new Error('boom');
        }
        return [cacheEntry({ contentType: 'time-values' }, 'output')];
      });
      cacheService.commitCacheContents.mock.mockImplementation(async () => {
        throw new Error('disk full');
      });
      cacheService.failInput.mock.mockImplementation(async (id: string) => {
        if (id === 'uncommitted') {
          throw new Error('database closed');
        }
      });

      north['writingToDisk'] = true;
      north['startCacheQueueRun']();
      await flushPromises();

      assert.deepStrictEqual(
        cacheService.failInput.mock.calls.map(call => call.arguments),
        [
          ['failing', 'Transformation failed: boom'],
          ['unreadable', 'Its source cannot be read'],
          ['uncommitted', 'Could not cache its transformation: disk full']
        ]
      );
      assert.ok(logged(logger.error, 'Content "failing" written to disk moved to the error folder: Transformation failed: boom'));
      assert.ok(
        logged(
          logger.error,
          'Content "uncommitted" written to disk could not be cached (Could not cache its transformation: disk full), ' +
            'nor moved to the error folder: database closed'
        )
      );
      // Still in the cache: not taken again in a loop
      assert.strictEqual(cacheService.nextInput.mock.calls.length, 3);
      assert.strictEqual(north['writingToDisk'], true);
    });

    it('should leave on disk a content whose transformation is interrupted by the stop', async () => {
      cacheService.nextInput.mock.mockImplementation(() => 'input');
      cacheService.readTransformationInput.mock.mockImplementation(async () => ({
        data: records('input'),
        source: { source: 'test' },
        stateChangedAt: 5
      }));
      north['transformGroup'] = mock.fn(async () => {
        north['flushing'] = true;
        north['stopTransformation'].abort();
        throw new Error('aborted');
      });
      north['writingToDisk'] = true;
      north['startCacheQueueRun']();
      await flushPromises();

      assert.strictEqual(cacheService.failInput.mock.calls.length, 0);
      assert.ok(
        logged(logger.debug, 'Transformation of content "input" written to disk interrupted by the stop: cached at the next start')
      );
    });

    it('should cache at start the contents written to disk by the previous run', async () => {
      cacheService.hasPendingInputs.mock.mockImplementation(() => true);
      north['flushing'] = true;
      north['stopTransformation'].abort();
      north['connector'].enabled = false;

      await north.start();
      await flushPromises();

      assert.strictEqual(north['flushing'], false);
      assert.strictEqual(north['stopTransformation'].signal.aborted, false);
      assert.ok(cacheService.nextInput.mock.calls.length > 0);
    });

    it('should discard the queued contents, refuse the next ones and wait for the content being cached when closed', async () => {
      const beingCached = queued(records('being cached'));
      const waiting = queued(records('waiting'));
      north.queueContent(beingCached);
      north.queueContent(waiting);
      await flushPromises();

      let closed = false;
      const close = north.closeCacheQueue().then(() => {
        closed = true;
      });
      assert.strictEqual(waiting.done.mock.calls.length, 1);
      await flushPromises();
      assert.strictEqual(closed, false);

      gates[0]();
      await close;
      assert.strictEqual(beingCached.done.mock.calls.length, 1);

      const refused = queued(records('refused'));
      assert.strictEqual(north.queueContent(refused), false);
      assert.strictEqual(refused.done.mock.calls.length, 1);
      // Not a full queue: no warning about dropped content
      assert.ok(!logger.warn.mock.calls.some(call => (call.arguments[0] as string).includes('dropped')));
      assert.strictEqual(cacheContent.mock.calls.length, 1);
    });
  });

  describe('waitForCacheSpace', () => {
    const withMaxSize = (maxSize: number) => {
      const connector = north['connector'];
      north.connectorConfiguration = {
        ...connector,
        caching: { ...connector.caching, throttling: { ...connector.caching.throttling, maxSize } }
      };
    };
    // Only the cache folder counts: the error and archive folders have their own maximum sizes
    const withCacheSize = (cache: number) =>
      cacheService.getCacheContentSizes.mock.mockImplementation(() => ({ cache, error: 100 * 1024 * 1024, archive: 100 * 1024 * 1024 }));

    it('should not wait when the cache has no maximum size or is below it', async () => {
      withCacheSize(10 * 1024 * 1024);
      withMaxSize(0);
      await north.waitForCacheSpace(new AbortController().signal);
      withMaxSize(11);
      await north.waitForCacheSpace(new AbortController().signal);

      assert.strictEqual(cacheService.cacheSizeEventEmitter.listenerCount('cache-size'), 0);
      assert.strictEqual(logger.warn.mock.calls.length, 0);
    });

    it('should wait until the cache goes below its maximum size', async () => {
      withMaxSize(1);
      withCacheSize(2 * 1024 * 1024);
      let resumed = false;
      const wait = north.waitForCacheSpace(new AbortController().signal).then(() => (resumed = true));
      await flushPromises();

      // Still full after a change
      cacheService.cacheSizeEventEmitter.emit('cache-size', { cache: 2 * 1024 * 1024, error: 0, archive: 0 });
      await flushPromises();
      assert.strictEqual(resumed, false);

      withCacheSize(1024);
      cacheService.cacheSizeEventEmitter.emit('cache-size', { cache: 1024, error: 0, archive: 0 });
      await wait;

      assert.strictEqual(cacheService.cacheSizeEventEmitter.listenerCount('cache-size'), 0);
      // Never the warning of cacheIsFull, which announces data being discarded
      assert.strictEqual(cacheService.cacheIsFull.mock.calls.length, 0);
      assert.strictEqual(logger.warn.mock.calls.length, 1);
      assert.ok(logged(logger.warn, 'Waiting for the cache to go below its maximum size (1 MB) before caching more content. Cache: 2 MB'));
      assert.ok(logged(logger.debug, 'Cache below its maximum size: resuming'));
    });

    it('should warn at most once a minute', async () => {
      withMaxSize(1);
      withCacheSize(2 * 1024 * 1024);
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
      withCacheSize(2 * 1024 * 1024);
      const controller = new AbortController();
      const wait = north.waitForCacheSpace(controller.signal);
      await flushPromises();

      controller.abort(new Error('stopping'));

      await assert.rejects(wait, { message: 'stopping' });
      assert.strictEqual(cacheService.cacheSizeEventEmitter.listenerCount('cache-size'), 0);
      // Already aborted: does not wait at all
      await assert.rejects(north.waitForCacheSpace(controller.signal), { message: 'stopping' });

      // With space left, the results of the interval ending during the stop are cached instead of being queried again
      withCacheSize(0);
      await north.waitForCacheSpace(controller.signal);
    });
  });

  it('should trigger a run check after caching content', async () => {
    north['findTransformer'] = mock.fn((_metadataSource: CacheMetadataSource) => undefined as NorthTransformerWithOptions | undefined);
    const triggerRunIfNecessaryMock = mock.fn(() => undefined);
    north['triggerRunIfNecessary'] = triggerRunIfNecessaryMock;
    await north.cacheContent(testData.oibusContent[0], { source: 'test' });

    assert.strictEqual(triggerRunIfNecessaryMock.mock.calls.length, 1);
  });

  it('should not trigger an immediate retry after caching content while a send is failing', async () => {
    north['errorCount'] = 1;
    const triggerRunIfNecessaryMock = mock.fn(() => undefined);
    north['triggerRunIfNecessary'] = triggerRunIfNecessaryMock;
    await north.cacheContent(testData.oibusContent[0], southSource);

    // Content is still cached, but the retry stays paced by run() and caching.error.retryInterval
    assert.strictEqual(cacheService.writeCacheContent.mock.calls.length, 1);
    assert.strictEqual(triggerRunIfNecessaryMock.mock.calls.length, 0);
  });

  it('should stream the other files and payloads through the file-to-file transformer', async () => {
    const fileToFile = (fileType: string): NorthTransformerWithOptions => ({
      id: 'link',
      transformer: { id: 'file-to-file', type: 'standard', functionName: 'file-to-file', inputType: 'file', outputType: 'file' },
      source: { type: 'oibus-api' },
      options: { input: { fileType } }
    });
    let transformer = fileToFile('other');
    north['findTransformer'] = mock.fn((_metadataSource: CacheMetadataSource) => transformer);
    const writeOtherFileMock = mock.fn(async () => cacheEntry({ contentType: 'file' }));
    north['writeOtherFile'] = writeOtherFileMock;
    const executeTransformationMock = mock.fn(async () => []);
    north['executeTransformation'] = executeTransformationMock;

    await north.cacheContent({ type: 'file', content: '{}' }, { source: 'test' });
    await north.cacheContent({ type: 'file', filePath: 'file.csv' }, { source: 'test' });
    await north.cacheContent(testData.oibusContent[0], { source: 'test' });
    transformer = fileToFile('csv');
    await north.cacheContent({ type: 'file', filePath: 'file.csv' }, { source: 'test' });

    // Records are written as a JSON file by the transformer itself, and CSV files converted
    assert.strictEqual(writeOtherFileMock.mock.calls.length, 2);
    assert.strictEqual(executeTransformationMock.mock.calls.length, 2);
  });

  it('should cache file content', async () => {
    const metadata: CacheMetadata = {
      contentFile: `${path.parse((testData.oibusContent[1] as OIBusFileContent).filePath!).name}-1234567890.csv`,
      contentSize: 100,
      numberOfElement: 0,
      createdAt: DateTime.fromMillis(123).toUTC().toISO()!,
      contentType: 'file'
    };
    const outputStream = Buffer.from('outputStream');
    oiBusTransformer.transform.mock.mockImplementation(async () => ({ metadata, output: outputStream }));

    await north.cacheContent(testData.oibusContent[1], southSource);

    assert.strictEqual(createReadStream.mock.calls.length, 1);
    assert.deepStrictEqual(createReadStream.mock.calls[0].arguments[0], (testData.oibusContent[1] as OIBusFileContent).filePath);

    assert.strictEqual(oiBusTransformer.transform.mock.calls.length, 1);
    assert.deepStrictEqual(oiBusTransformer.transform.mock.calls[0].arguments[1], southSource);
    // Third arg (cacheFilename) should contain '1234567890'
    assert.ok(
      typeof oiBusTransformer.transform.mock.calls[0].arguments[2] === 'string' &&
        (oiBusTransformer.transform.mock.calls[0].arguments[2] as string).includes('1234567890')
    );

    assert.strictEqual(cacheService.writeCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.writeCacheContent.mock.calls[0].arguments[0], outputStream);
    assert.deepStrictEqual(cacheService.writeCacheContent.mock.calls[0].arguments[1], {
      contentType: metadata.contentType,
      contentFilename: metadata.contentFile,
      numberOfElement: metadata.numberOfElement,
      dataSource: { id: southSource.southId, name: southSource.southName },
      transformerId: 'transformerId3'
    });
  });

  const otherFileOptions = (filename: string, compression = false): TransformerFileToFileSettings => ({
    input: { fileType: 'other' },
    filename,
    compression
  });
  const readOutput = async (output: Readable) => {
    const chunks: Array<Buffer> = [];
    for await (const chunk of output) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  };

  it('should stream another file into the cache, renamed', async () => {
    const readStream = createMock<ReadStream>();
    createReadStream.mock.mockImplementation(() => readStream);

    await north['writeOtherFile'](
      { type: 'file', filePath: 'path/file.csv' },
      otherFileOptions('@SourceFilename_copy@SourceExtension'),
      {
        source: 'test'
      },
      'transformer-id'
    );

    assert.strictEqual(createReadStream.mock.calls.length, 1);
    assert.deepStrictEqual(createReadStream.mock.calls[0].arguments[0], 'path/file.csv');
    assert.strictEqual(cacheService.writeCacheContent.mock.calls.length, 1);
    assert.strictEqual(cacheService.writeCacheContent.mock.calls[0].arguments[0], readStream);
    assert.deepStrictEqual(cacheService.writeCacheContent.mock.calls[0].arguments[1], {
      contentType: 'file',
      contentFilename: 'file_copy.csv', // basename — full path is never leaked into cache metadata
      dataSource: null,
      transformerId: 'transformer-id'
    });
  });

  it('should keep the sub-folder of another file', async () => {
    await north['writeOtherFile'](
      { type: 'file', filePath: 'path/sub/file.csv', filename: path.join('sub', 'file.csv') },
      otherFileOptions('@SourceFilename@SourceExtension'),
      { source: 'test' },
      'transformer-id'
    );

    assert.deepStrictEqual(cacheService.writeCacheContent.mock.calls[0].arguments[1], {
      contentType: 'file',
      contentFilename: path.join('sub', 'file.csv'),
      dataSource: null,
      transformerId: 'transformer-id'
    });
  });

  it('should name a payload without filename as a random JSON file', async () => {
    let cached = '';
    cacheService.writeCacheContent.mock.mockImplementation(async (output, details) => {
      cached = (await readOutput(output as Readable)).toString();
      return cacheEntry(details);
    });

    await north['writeOtherFile'](
      { type: 'file', content: '{}' },
      otherFileOptions('@SourceFilename@SourceExtension'),
      { source: 'test' },
      'transformer-id'
    );

    assert.strictEqual(cached, '{}');
    assert.deepStrictEqual(cacheService.writeCacheContent.mock.calls[0].arguments[1], {
      contentType: 'file',
      contentFilename: '1234567890.json',
      dataSource: null,
      transformerId: 'transformer-id'
    });
  });

  it('should gzip another file', async () => {
    createReadStream.mock.mockImplementation(() => Readable.from(Buffer.from('content')) as ReadStream);
    let cached = Buffer.alloc(0);
    cacheService.writeCacheContent.mock.mockImplementation(async (output, details) => {
      cached = await readOutput(output as Readable);
      return cacheEntry(details);
    });

    await north['writeOtherFile'](
      { type: 'file', filePath: 'file.csv' },
      otherFileOptions('@SourceFilename@SourceExtension', true),
      {
        source: 'test'
      },
      'transformer-id'
    );

    assert.strictEqual(zlib.gunzipSync(cached).toString(), 'content');
    assert.deepStrictEqual(cacheService.writeCacheContent.mock.calls[0].arguments[1], {
      contentType: 'file',
      contentFilename: 'file.csv.gz',
      dataSource: null,
      transformerId: 'transformer-id'
    });
  });

  it('should fail to gzip a file it cannot read', async () => {
    createReadStream.mock.mockImplementation(
      () =>
        new Readable({
          read() {
            this.destroy(new Error('read error'));
          }
        }) as ReadStream
    );
    cacheService.writeCacheContent.mock.mockImplementation(async (output, details) => {
      await readOutput(output as Readable);
      return cacheEntry(details);
    });

    await assert.rejects(
      north['writeOtherFile'](
        { type: 'file', filePath: 'file.csv' },
        otherFileOptions('@SourceFilename@SourceExtension', true),
        {
          source: 'test'
        },
        'transformer-id'
      ),
      { message: 'read error' }
    );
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

  it('should find the transformer of an OIBus API data source, then the one of every data source', () => {
    setConnectorTransformers([
      {
        id: 'allSources1',
        options: {},
        transformer: { id: 'file', type: 'standard', functionName: 'file-to-file', inputType: 'file', outputType: 'file' },
        source: { type: 'oibus-api' }
      },
      {
        id: 'dataSource1',
        options: {},
        transformer: { id: 'custom', type: 'standard', functionName: 'json-to-csv', inputType: 'file', outputType: 'file' },
        source: { type: 'oibus-api', dataSourceId: 'ds1' }
      },
      {
        id: 'allSources2',
        options: {},
        transformer: { id: 'file', type: 'standard', functionName: 'file-to-file', inputType: 'file', outputType: 'file' },
        source: { type: 'oibus-api' }
      }
    ]);

    assert.strictEqual(north['findTransformer']({ source: 'oibus-api', dataSourceId: 'ds1' })?.id, 'dataSource1');
    assert.strictEqual(north['findTransformer']({ source: 'oibus-api', dataSourceId: 'ds2' })?.id, 'allSources1');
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
    north.connectorConfiguration = { ...north['connector'], transformers: [] };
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

  it('should transform a file held in memory', async () => {
    const options = {
      id: 'northId',
      transformer: { id: 'transformerId' }
    } as NorthTransformerWithOptions;
    const outputBuffer = Buffer.from('output');
    const { transformInMemory } = oiBusTransformer;
    transformInMemory.mock.mockImplementation(async () => ({
      output: outputBuffer,
      metadata: { contentFile: '', contentType: 'opcua', numberOfElement: 1, contentSize: 0, createdAt: '' }
    }));
    await north['executeTransformation']({ type: 'file', content: '' } as OIBusContent, options, {
      source: 'oianalytics-setpoints'
    } as CacheMetadataSource);
    assert.strictEqual(transformInMemory.mock.calls.length, 1);
    assert.deepStrictEqual(transformInMemory.mock.calls[0].arguments[1], { source: 'oianalytics-setpoints' });
    assert.strictEqual(transformInMemory.mock.calls[0].arguments[2], null);
    assert.strictEqual(cacheService.writeCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.writeCacheContent.mock.calls[0].arguments[0], outputBuffer);
    assert.deepStrictEqual(cacheService.writeCacheContent.mock.calls[0].arguments[1], {
      contentType: 'opcua',
      contentFilename: '',
      numberOfElement: 1,
      dataSource: null,
      transformerId: 'transformerId'
    });
  });

  it('should transform the setpoints sent by OIAnalytics, as records', async () => {
    const options = {
      id: 'northId',
      transformer: { id: 'transformerId' }
    } as NorthTransformerWithOptions;
    const outputBuffer = Buffer.from('output');
    const { transformInMemory } = oiBusTransformer;
    transformInMemory.mock.mockImplementation(async () => ({
      output: outputBuffer,
      metadata: { contentFile: '', contentType: 'opcua', numberOfElement: 1, contentSize: 0, createdAt: '' }
    }));
    await north['executeTransformation']({ type: 'record-list', content: [{ reference: 'sp1', value: 1 }] }, options, {
      source: 'oianalytics-setpoints'
    } as CacheMetadataSource);
    assert.strictEqual(transformInMemory.mock.calls.length, 1);
    assert.deepStrictEqual(transformInMemory.mock.calls[0].arguments[1], { source: 'oianalytics-setpoints' });
    assert.strictEqual(transformInMemory.mock.calls[0].arguments[2], null);
    assert.strictEqual(cacheService.writeCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(cacheService.writeCacheContent.mock.calls[0].arguments[0], outputBuffer);
    assert.deepStrictEqual(cacheService.writeCacheContent.mock.calls[0].arguments[1], {
      contentType: 'opcua',
      contentFilename: '',
      numberOfElement: 1,
      dataSource: null,
      transformerId: 'transformerId'
    });
  });

  it('should get cache folder', () => {
    assert.strictEqual(north['getCacheFolder'](), 'cache');
  });

  it('should get cache sizes from the cache service', () => {
    cacheService.getCacheContentSizes.mock.mockImplementation(() => ({ cache: 10, error: 20, archive: 30 }));
    assert.deepStrictEqual(north.getCacheSizes(), { cache: 10, error: 20, archive: 30 });
    assert.strictEqual(cacheService.getCacheContentSizes.mock.calls.length, 1);
  });

  it('should get the cache queue from the cache service', () => {
    const state = { contents: 2, oldestCreatedAt: testData.constants.dates.DATE_1, contentsToTransform: 1 };
    cacheService.getQueueState.mock.mockImplementation(() => state);
    assert.deepStrictEqual(north.getCacheQueue(), state);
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
    assert.strictEqual(found?.id, 'setpoint1');
  });

  it('should tell whether a transformer applies to the content of a source', () => {
    setConnectorTransformers([timeValuesTransformer('t1', 'tr1', { south: { id: 'southX' }, items: [{ id: 'i1', name: 'point-1' }] })]);
    const from = (southId: string, itemId: string) =>
      north.usesContentOf({ source: 'south', southId, items: [{ id: itemId }] } as CacheMetadataSource);
    assert.strictEqual(from('southX', 'i1'), true);
    assert.strictEqual(from('southX', 'i2'), false);
    assert.strictEqual(from('southY', 'i1'), false);
  });

  it('should return undefined from findTransformer for an unhandled metadata source', () => {
    setConnectorTransformers([]);
    const found = north['findTransformer']({ source: 'unknown-source' } as unknown as CacheMetadataSource);
    assert.strictEqual(found, undefined);
  });

  it('should fall back to a single group when a value cannot be attributed to a known item', async () => {
    setConnectorTransformers([
      timeValuesTransformer('t1', 'tr1', { south: { id: 'southX' }, items: [{ id: 'i1', name: 'point-1' }] }),
      timeValuesTransformer('t2', 'tr2', { south: { id: 'southX' }, items: [{ id: 'i2', name: 'point-2' }] })
    ]);

    const v1 = timeValue('point-1', 1);
    const v2 = timeValue('point-2', 2);
    const unmatched = timeValue('point-unknown', 3);

    await north.cacheContent(
      { type: 'record-list', content: [v1, v2, unmatched] },
      southXSource([
        { id: 'i1', name: 'point-1' },
        { id: 'i2', name: 'point-2' }
      ])
    );

    // Falls back to a single group over the whole batch instead of dropping the unmatched value.
    assert.strictEqual(oiBusTransformer.transformInMemory.mock.calls.length, 1);
    assert.deepStrictEqual(oiBusTransformer.transformInMemory.mock.calls[0].arguments[0], [v1, v2, unmatched]);
    assert.ok(logger.warn.mock.calls.some(c => (c.arguments[0] as string).includes('Cannot route point "point-unknown" to a transformer')));
  });

  it('should resolve item/group/south-level transformers independently when splitting a batch', async () => {
    setConnectorTransformers([
      timeValuesTransformer('itemLevel', 'tr-item', { south: { id: 'southX' }, items: [{ id: 'i1', name: 'point-1' }] }),
      timeValuesTransformer('groupLevel', 'tr-group', {
        south: { id: 'southX' },
        group: { id: 'g1', items: [{ id: 'i2', name: 'point-2' }] }
      }),
      timeValuesTransformer('southLevel', 'tr-south', { south: { id: 'southX' }, items: [] })
    ]);

    const v1 = timeValue('point-1', 1);
    const v2 = timeValue('point-2', 2);
    const v3 = timeValue('point-3', 3);

    await north.cacheContent(
      { type: 'record-list', content: [v1, v2, v3] },
      southXSource([
        { id: 'i1', name: 'point-1' },
        { id: 'i2', name: 'point-2' },
        { id: 'i3', name: 'point-3' }
      ])
    );

    // Item-level, group-level and south-level fallback each resolve a distinct transformer
    // for its item, so the batch is split into three groups.
    assert.strictEqual(oiBusTransformer.transformInMemory.mock.calls.length, 3);
  });

  it('should replace the current best candidate when a later item resolves to an earlier-listed transformer', () => {
    setConnectorTransformers([
      timeValuesTransformer('later', 'tr-later', { south: { id: 'southY' }, items: [{ id: 'iB', name: 'point-b' }] }),
      timeValuesTransformer('earlier', 'tr-earlier', { south: { id: 'southY' }, items: [{ id: 'iA', name: 'point-a' }] })
    ]);

    // 'iA' (transformer "earlier", listIndex 1) is visited first and becomes `best`; then 'iB'
    // (transformer "later", listIndex 0) is visited and, since 0 < 1, replaces `best` — exercising
    // the `candidate.listIndex < best.listIndex` branch (not just the initial `!best` branch).
    const found = north['findTransformer']({
      source: 'south',
      southId: 'southY',
      items: [{ id: 'iA' }, { id: 'iB' }]
    } as unknown as CacheMetadataSource);

    assert.strictEqual(found?.id, 'later');
  });

  it('should leave the excluded items out of the group and south level transformers', async () => {
    setConnectorTransformers([
      timeValuesTransformer('group', 'tr-group', {
        south: { id: 'southX' },
        group: { id: 'g1', items: [{ id: 'i1' }, { id: 'i2' }] },
        excludedItems: [{ id: 'i1', name: 'point-1' }]
      }),
      timeValuesTransformer('southWithout2', 'tr-south-1', { south: { id: 'southX' }, excludedItems: [{ id: 'i2', name: 'point-2' }] }),
      timeValuesTransformer('southWithout3', 'tr-south-2', { south: { id: 'southX' }, excludedItems: [{ id: 'i3', name: 'point-3' }] }),
      timeValuesTransformer('southWithout1', 'tr-south-3', { south: { id: 'southY' }, excludedItems: [{ id: 'i1', name: 'point-1' }] })
    ]);
    const find = (southId: string, itemIds: Array<string>) =>
      north['findTransformer']({ source: 'south', southId, items: itemIds.map(id => ({ id })) } as unknown as CacheMetadataSource)?.id;

    // i1 is left out of its group: it falls back to the first south level transformer not leaving it out
    assert.strictEqual(find('southX', ['i1']), 'southWithout2');
    assert.strictEqual(find('southX', ['i2']), 'group');
    assert.strictEqual(find('southX', ['i3']), 'southWithout2');
    assert.strictEqual(find('southY', ['i1']), undefined);
    assert.strictEqual(find('southY', []), 'southWithout1');

    await north.cacheContent(
      { type: 'record-list', content: [timeValue('point-1', 1), timeValue('point-2', 2)] },
      southXSource([
        { id: 'i1', name: 'point-1' },
        { id: 'i2', name: 'point-2' }
      ])
    );
    // Split between the south level transformer (point-1) and the group one (point-2)
    assert.strictEqual(oiBusTransformer.transformInMemory.mock.calls.length, 2);
  });

  describe('toCacheDataSource', () => {
    // Loaded after the mocks of the main before() hook (a top level require would load the real services)
    let toCacheDataSource: (typeof import('./north-connector'))['toCacheDataSource'];
    before(() => {
      toCacheDataSource = nodeRequire('./north-connector').toCacheDataSource;
    });

    it('should identify the South connector at the source of the content', () => {
      assert.deepStrictEqual(toCacheDataSource(southSource), { id: southSource.southId, name: southSource.southName });
    });

    it('should not identify content not coming from a South connector', () => {
      assert.strictEqual(toCacheDataSource({ ...southSource, historyQuery: true }), null);
      assert.strictEqual(toCacheDataSource({ source: 'oibus-api', dataSourceId: 'ds1' }), null);
      assert.strictEqual(toCacheDataSource({ source: 'oianalytics-setpoints' }), null);
    });
  });
});
