import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import { DateTime } from 'luxon';

import type { OIBusContent, OIBusPointRecord, OIBusRecord } from '../../shared/model/common/content.model';
import type { Instant } from '../../shared/model/common/types';
import type {
  SouthFolderScannerItemSettings,
  SouthFolderScannerSettings,
  SouthItemSettings,
  SouthMQTTSettings,
  SouthMSSQLItemSettings,
  SouthMSSQLSettings,
  SouthODBCSettings,
  SouthOPCUAItemSettings,
  SouthOPCUASettings
} from '../../shared/model/connector/south-settings.model';
import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';
import type { SouthHistoryEmptyIntervalStrategy, SouthHistoryRecoveryStrategy } from '../../shared/model/domain/south-connector.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity, SouthItemGroupEntityLight } from '../model/south-connector.model';
import type SouthCacheRepository from '../repository/cache/south-cache.repository';
import type CertificateService from '../service/certificate.service';
import type * as Utils from '../service/utils';
import { connectionStringWeakensTlsWarning, CONNECTOR_IN_CLEAR_WARNING } from '../service/utils-clear-text';
import nodeOpcuaMock from '../tests/__mocks__/node-opcua.mock';
import EncryptionServiceMock from '../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import testData from '../tests/utils/test-data';
import { createMock, flushPromises, type Mocked, mockModule, reloadModule } from '../tests/utils/test-utils';
import type SouthFolderScannerClass from './south-folder-scanner/south-folder-scanner';
import type SouthMSSQLClass from './south-mssql/south-mssql';
import type SouthOPCUAClass from './south-opcua/south-opcua';

const nodeRequire = require;

const buildGroup = (overrides: Partial<SouthItemGroupEntityLight> = {}): SouthItemGroupEntityLight => ({
  id: 'groupId1',
  name: 'group 1',
  scanMode: testData.scanMode.list[0],
  startTimeOffset: null,
  endTimeOffset: null,
  maxReadInterval: null,
  readDelay: null,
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
  updatedAt: '',
  ...overrides
});

const buildOpcuaItem = (
  overrides: Partial<SouthConnectorItemEntity<SouthOPCUAItemSettings>>
): SouthConnectorItemEntity<SouthOPCUAItemSettings> => ({
  id: 'southItemId5',
  name: 'opcua sub',
  description: null,
  enabled: true,
  settings: { mode: 'da' } as SouthOPCUAItemSettings,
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
  updatedAt: '',
  ...overrides
});

describe('SouthConnector', () => {
  let SouthFolderScanner: typeof SouthFolderScannerClass;
  let SouthMSSQL: typeof SouthMSSQLClass;
  let SouthOPCUA: typeof SouthOPCUAClass;

  let logger: PinoLogger;
  let addContentCallback: Mock<
    (southId: string, data: OIBusContent, queryTime: Instant, items: Array<SouthConnectorItemEntity<SouthItemSettings>>) => Promise<void>
  >;
  let southCacheRepository: Mocked<SouthCacheRepository>;

  const realUtils: typeof Utils = nodeRequire('../service/utils');
  const createUtilsMocks = () => ({
    delay: mock.fn(async (_timeout: number) => undefined),
    generateIntervals: mock.fn(
      (_startTime: unknown, _endTime: unknown, _maxReadInterval?: unknown, _strategy?: unknown): Array<{ start: string; end: string }> => []
    ),
    // Every enabled item of a scan mode in one work unit, whatever the connector type
    groupItemsByGroup: mock.fn((_type: unknown, items: Array<unknown>) => [items]),
    // The test items carry no query: consider that it uses both time variables, so the window is split
    getSqlQueryTimeVariablesUsage: mock.fn((_query: string) => ({ usesStartTime: true, usesEndTime: true, hasInlineOffset: false }))
  });
  const utilsExports = { ...realUtils, ...createUtilsMocks() };

  const mssqlExports: Record<string, unknown> = {
    __esModule: true,
    ConnectionPool: mock.fn(function () {
      return { connect: mock.fn(async () => ({ request: mock.fn(), close: mock.fn() })) };
    })
  };
  mssqlExports.default = mssqlExports;

  before(() => {
    mockModule(nodeRequire, '../service/utils', utilsExports);
    mockModule(nodeRequire, '../service/encryption.service', {
      __esModule: true,
      encryptionService: new EncryptionServiceMock()
    });
    mockModule(nodeRequire, 'mssql', mssqlExports);
    mockModule(nodeRequire, 'node-opcua', {
      __esModule: true,
      ...nodeOpcuaMock
    });
    mockModule(nodeRequire, '../service/utils-opcua', {
      // the validation of the certificate of the server, which these tests do not connect to
      OPCUAServerTrust: class {
        connectionCheck = mock.fn(() => () => true);
      },
      createSessionConfigs: mock.fn(() => []),
      getHistoryReadRequest: mock.fn(() => ({})),
      getTimestamp: mock.fn(() => ''),
      logMessages: mock.fn(),
      parseOPCUAValue: mock.fn(() => null)
    });
    mockModule(nodeRequire, '../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    SouthFolderScanner = reloadModule<{ default: typeof SouthFolderScannerClass }>(
      nodeRequire,
      './south-folder-scanner/south-folder-scanner'
    ).default;
    SouthMSSQL = reloadModule<{ default: typeof SouthMSSQLClass }>(nodeRequire, './south-mssql/south-mssql').default;
    SouthOPCUA = reloadModule<{ default: typeof SouthOPCUAClass }>(nodeRequire, './south-opcua/south-opcua').default;
  });

  beforeEach(() => {
    logger = new PinoLogger();
    addContentCallback = mock.fn(async () => undefined);
    southCacheRepository = createMock<SouthCacheRepository>();
    Object.assign(utilsExports, createUtilsMocks());
    mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: new Date(testData.constants.dates.FAKE_NOW) });
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  describe('SouthConnector with file query', () => {
    let south: SouthFolderScannerClass;

    beforeEach(async () => {
      const config = JSON.parse(JSON.stringify(testData.south.list[0])) as SouthConnectorEntity<
        SouthFolderScannerSettings,
        SouthFolderScannerItemSettings
      >;
      south = new SouthFolderScanner(config, addContentCallback, southCacheRepository, 'cacheFolder');
      await south.start();
    });

    it('should properly add to queue a new task and dispatch it immediately', () => {
      const runTaskMock = mock.fn(async () => undefined);
      south['runTask'] = runTaskMock;
      south.trigger(testData.scanMode.list[0]);
      assert.strictEqual(runTaskMock.mock.calls.length, 1);
      const items = testData.south.list[0].items.filter(element => element.scanMode?.id === testData.scanMode.list[0].id);
      assert.deepStrictEqual(runTaskMock.mock.calls[0].arguments, [
        { kind: 'items', scanModeId: testData.scanMode.list[0].id, items },
        { items, cancelled: false, abandoned: false }
      ]);

      // Same scan mode again while the first task is still in flight (runTask hasn't resolved yet): backpressure
      south.trigger(testData.scanMode.list[0]);
      assert.strictEqual(logger.warn.mock.calls.length, 1);
      assert.strictEqual(
        logger.warn.mock.calls[0].arguments[0],
        `Task job not added in South connector queue for cron "${testData.scanMode.list[0].name}" (${testData.scanMode.list[0].cron}). The previous cron was still running. The next occurrences will be logged as trace for the next hour`
      );

      // A different scan mode's items are queued, but the single (default) concurrency slot is
      // still held by the first task, so it isn't dispatched yet.
      south.trigger(testData.scanMode.list[1]);
      assert.strictEqual(runTaskMock.mock.calls.length, 1);
      assert.deepStrictEqual(south.connectorConfiguration, testData.south.list[0]);
    });

    it('should warn when it connects while it sends its credentials without TLS', async () => {
      const mqtt: SouthMQTTSettings = {
        url: 'mqtt://broker:1883',
        qos: '1',
        authentication: { type: 'basic', username: 'user', password: 'encrypted' },
        certificateValidation: 'standard',
        reconnectPeriod: 1000,
        connectTimeout: 1000,
        maxNumberOfMessages: 1000,
        flushMessageTimeout: 1000
      };
      // the folder scanner sends no credential
      const logged = () => logger.warn.mock.calls.some(call => call.arguments[0] === CONNECTOR_IN_CLEAR_WARNING);
      assert.ok(!logged());
      south['connector'] = { ...south['connector'], type: 'mqtt', settings: mqtt as unknown as SouthFolderScannerSettings };

      await south.connect();
      assert.ok(logged());
    });

    it('should warn when it connects while its connection string weakens TLS', async () => {
      const odbc: SouthODBCSettings = {
        connectionString: 'Driver={ODBC Driver 18 for SQL Server};Server=sql;Encrypt=no;TrustServerCertificate=yes',
        connectionTimeout: 1000,
        password: null,
        maxParallelRun: 1
      };
      const warning = connectionStringWeakensTlsWarning(['Encrypt=no', 'TrustServerCertificate=yes']);
      const logged = () => logger.warn.mock.calls.some(call => call.arguments[0] === warning);
      await south.connect();
      assert.ok(!logged());
      south['connector'] = { ...south['connector'], type: 'odbc', settings: odbc as unknown as SouthFolderScannerSettings };

      await south.connect();
      assert.ok(logged());
      assert.match(warning, /\(Encrypt=no, TrustServerCertificate=yes\)/);
    });

    it('should queue and run a Configuration Workflow run, resolving with what run() returns', async () => {
      const run = mock.fn(async () => 'run result');
      const result = await south.enqueueWorkflowRun('workflowId1', run);
      assert.strictEqual(result, 'run result');
      assert.strictEqual(run.mock.calls.length, 1);
    });

    it('should reject the returned promise when run() rejects', async () => {
      const runError = new Error('discovery failed');
      await assert.rejects(
        south.enqueueWorkflowRun('workflowId1', () => Promise.reject(runError))!,
        runError
      );
    });

    it('should interleave with items on the same connection: a queued workflow run waits for the concurrency slot an in-flight item task holds', async () => {
      const runTaskMock = mock.fn(async () => undefined);
      south['runTask'] = runTaskMock;
      // Occupy the (default) single concurrency slot with an unresolved items task
      south.trigger(testData.scanMode.list[0]);
      assert.strictEqual(runTaskMock.mock.calls.length, 1);

      const run = mock.fn(async () => undefined);
      const queued = south.enqueueWorkflowRun('workflowId1', run);
      assert.ok(queued !== null);
      assert.strictEqual(run.mock.calls.length, 0, 'the workflow run must not start while the items task holds the only slot');
      assert.strictEqual(south['taskQueue'].length, 1);
    });

    it('should return null and not queue when the same workflow is already queued or running', () => {
      const first = south.enqueueWorkflowRun('workflowId1', () => new Promise<void>(() => undefined));
      assert.ok(first !== null);

      const second = south.enqueueWorkflowRun(
        'workflowId1',
        mock.fn(async () => undefined)
      );
      assert.strictEqual(second, null);
      assert.ok(logger.warn.mock.calls.some(c => c.arguments[0].includes('Workflow "workflowId1" is already queued or running')));
    });

    it('should allow a different workflow id to queue independently of one that is already running', async () => {
      const runOne = south.enqueueWorkflowRun('workflowId1', () => new Promise<void>(() => undefined));
      assert.ok(runOne !== null);

      const runTwo = mock.fn(async () => undefined);
      const result = south.enqueueWorkflowRun('workflowId2', runTwo);
      assert.ok(result !== null);
      // Both compete for the single default concurrency slot - workflowId1 holds it, so
      // workflowId2's run() hasn't been called yet, but it is legitimately queued (not rejected).
      assert.strictEqual(runTwo.mock.calls.length, 0);
      assert.strictEqual(south['taskQueue'].length, 1);
    });

    it('should still queue and run when the connector is disabled - unlike trigger(), gating on isEnabled() is left to the caller', async () => {
      south.isEnabled = mock.fn((): boolean => false);
      const run = mock.fn(async () => 'run result');
      const result = await south.enqueueWorkflowRun('workflowId1', run);
      assert.strictEqual(result, 'run result');
      assert.strictEqual(run.mock.calls.length, 1);
    });

    it('should return null and not queue when the connector is stopping', async () => {
      // disconnect() never resolves: the connector stays in its stopping state
      south.disconnect = mock.fn(() => new Promise<void>(() => undefined));
      south.stop();
      const result = south.enqueueWorkflowRun(
        'workflowId1',
        mock.fn(async () => undefined)
      );
      assert.strictEqual(result, null);
      await flushPromises();
    });

    it('should reject a workflow run still sitting in the queue (never dispatched) when the connector disconnects', async () => {
      const runTaskMock = mock.fn(async () => undefined);
      south['runTask'] = runTaskMock;
      // Occupy the only slot so the workflow run below stays queued, not dispatched.
      south.trigger(testData.scanMode.list[0]);

      const queued = south.enqueueWorkflowRun(
        'workflowId1',
        mock.fn(async () => undefined)
      );
      assert.ok(queued !== null);

      await south.disconnect();
      await assert.rejects(queued, /disconnected before workflow "workflowId1" could run/);
    });

    it('should report a lost connection, and an expected disconnection when stopping', async () => {
      const disconnectListener = mock.fn();
      south.metricsEvent.on('disconnect', disconnectListener);

      await south.disconnect();
      south['stopping'] = true;
      await south.disconnect();

      assert.deepStrictEqual(
        disconnectListener.mock.calls.map(c => c.arguments[0]),
        [{ expected: false }, { expected: true }]
      );
    });

    it('should warn once per hour and log trace in between when the previous cron is still running', () => {
      south['runTask'] = mock.fn(async () => undefined);
      const scanMode = testData.scanMode.list[0];

      // First tick enqueues the job and starts running it
      south.trigger(scanMode);
      // Subsequent ticks while it is still queued: first warns, the rest are traced
      south.trigger(scanMode);
      south.trigger(scanMode);
      south.trigger(scanMode);

      const message = `Task job not added in South connector queue for cron "${scanMode.name}" (${scanMode.cron}). The previous cron was still running`;
      const backpressureWarns = logger.warn.mock.calls.filter(call => call.arguments[0].startsWith(message));
      const backpressureTraces = logger.trace.mock.calls.filter(call => call.arguments[0] === message);

      assert.strictEqual(backpressureWarns.length, 1);
      assert.strictEqual(backpressureWarns[0].arguments[0], `${message}. The next occurrences will be logged as trace for the next hour`);
      assert.strictEqual(backpressureTraces.length, 2);

      // After an hour, the warning is emitted again
      mock.timers.tick(60 * 60 * 1000);
      south.trigger(scanMode);
      assert.strictEqual(logger.warn.mock.calls.filter(call => call.arguments[0].startsWith(message)).length, 2);
    });

    it('should prune stale backpressure-warning entries when items/groups are reconfigured', () => {
      south['runTask'] = mock.fn(async () => undefined);
      const scanMode = testData.scanMode.list[0];

      // First tick enqueues the job; second tick while it's still running records a backpressure warning
      south.trigger(scanMode);
      south.trigger(scanMode);
      assert.strictEqual(south['lastBackpressureWarnByUnitId'].size, 1);

      // Reconfiguring with no items rebuilds itemGroupsByScanModeId as empty, so the recorded
      // work-unit no longer exists and its stale timestamp should be pruned rather than kept forever.
      south.connectorConfiguration = { ...south.connectorConfiguration, items: [] };
      assert.strictEqual(south['lastBackpressureWarnByUnitId'].size, 0);
    });

    it('should properly add to queue a new task and not trigger next run if no item', () => {
      const runTaskMock = mock.fn(async () => undefined);
      south['runTask'] = runTaskMock;
      // Routed through the setter (rather than mutating `.items` directly) so the scan-mode-grouped
      // cache trigger() reads from is rebuilt to reflect the empty item list.
      south.connectorConfiguration = { ...south.connectorConfiguration, items: [] };
      south.trigger(testData.scanMode.list[0]);
      assert.strictEqual(runTaskMock.mock.calls.length, 0);
    });

    it('should skip an enabled item with no scan mode and no group instead of crashing', () => {
      const runTaskMock = mock.fn(async (_task: unknown) => undefined);
      south['runTask'] = runTaskMock;
      const badItem = { ...south.connectorConfiguration.items[0], id: 'badItem', name: 'Bad Item', scanMode: null, group: null };
      // Routed through the setter so rebuildItemGroupsByScanMode() runs against this item list.
      south.connectorConfiguration = { ...south.connectorConfiguration, items: [badItem, ...south.connectorConfiguration.items] };

      south.trigger(testData.scanMode.list[0]);

      assert.strictEqual(runTaskMock.mock.calls.length, 1);
      assert.deepStrictEqual(
        (runTaskMock.mock.calls[0].arguments[0] as { items: Array<{ id: string }> }).items.find(item => item.id === 'badItem'),
        undefined
      );
      assert.strictEqual(
        logger.error.mock.calls.some(
          call => call.arguments[0] === 'Item "Bad Item" (id: badItem) has no scan mode and no group: skipping it'
        ),
        true
      );
    });

    it('should not update subscriptions if not compatible', async () => {
      await south.updateSubscriptions();
      assert.strictEqual(logger.trace.mock.calls.length, 1);
      assert.strictEqual(logger.trace.mock.calls[0].arguments[0], 'This connector does not support subscriptions');
    });

    it('should not add to queue if connector is stopping', async () => {
      // disconnect() never resolves: the connector stays in its stopping state
      south.disconnect = mock.fn(() => new Promise<void>(() => undefined));
      const runTaskMock = mock.fn(async () => undefined);
      south['runTask'] = runTaskMock;

      south.stop();
      south.trigger(testData.scanMode.list[0]);
      assert.strictEqual(runTaskMock.mock.calls.length, 0);
      await flushPromises();
    });

    it('should not dispatch a new task while the concurrency limit is already reached', () => {
      const runTaskMock = mock.fn(async () => undefined);
      south['runTask'] = runTaskMock;
      // Occupy the (default) single concurrency slot with an unresolved task
      south.trigger(testData.scanMode.list[0]);
      assert.strictEqual(runTaskMock.mock.calls.length, 1);

      // A different scan mode's items get queued but can't dispatch: the slot is still held
      south.trigger(testData.scanMode.list[1]);
      assert.strictEqual(runTaskMock.mock.calls.length, 1);
      assert.strictEqual(south['taskQueue'].length, 1);
    });

    it('should log an error and not crash when runTask() rejects', async () => {
      const runError = new Error('unexpected run failure');
      south['runTask'] = mock.fn(() => Promise.reject(runError));
      south.trigger(testData.scanMode.list[0]);
      await flushPromises();
      assert.ok(
        logger.error.mock.calls.some(
          c => c.arguments[0].includes('Unhandled error in South task runner') && c.arguments[0].includes(runError.message)
        )
      );
      // The task is still cleaned up (removed from in-flight, item status reset) despite the rejection
      assert.strictEqual(south['runningTasks'].size, 0);
    });

    it('should not dispatch any task when the connector is disabled', () => {
      // The engine calls trigger unconditionally for every south connector on every scan-mode
      // tick (it no longer tracks per-connector interest) — a disabled connector must ignore it.
      const runTaskMock = mock.fn(async () => undefined);
      south['runTask'] = runTaskMock;
      south.isEnabled = mock.fn((): boolean => false);

      south.trigger(testData.scanMode.list[0]);

      assert.strictEqual(runTaskMock.mock.calls.length, 0);
      assert.ok(
        logger.trace.mock.calls.some(
          c =>
            c.arguments[0] ===
            `Connector is disabled. Cron "${testData.scanMode.list[0].name}" (${testData.scanMode.list[0].cron}) not added`
        )
      );
    });

    it('should refresh logger on refreshLogger()', async () => {
      logger.info.mock.resetCalls();
      south.refreshLogger();
      await south.stop();
      assert.strictEqual(logger.info.mock.calls.length, 1);
    });

    it('should reset cache', async () => {
      await south.resetCache();
      assert.strictEqual(southCacheRepository.deleteItemsBySouth.mock.calls.length, 1);
    });

    it('should build a history query snapshot from persisted cache entries', () => {
      const items = testData.south.list[0].items as Array<SouthConnectorItemEntity<SouthFolderScannerItemSettings>>;
      const groupedItem = { ...items[1], group: buildGroup() };

      southCacheRepository.getItemLastValue.mock.mockImplementationOnce(() => ({
        itemId: items[0].id,
        groupId: null,
        trackedInstant: '2020-02-02T02:02:02.222Z',
        queryTime: '2020-02-02T03:02:02.222Z',
        value: { foo: 'bar' }
      }));

      // the items of a group of a single-item connector (folder-scanner) have their own cache row
      const snapshot = south.getHistoryQuerySnapshot([items[0], groupedItem]);

      assert.deepStrictEqual(snapshot, {
        items: [
          {
            itemId: items[0].id,
            itemName: items[0].name,
            trackedInstant: '2020-02-02T02:02:02.222Z',
            queryTime: '2020-02-02T03:02:02.222Z',
            value: { foo: 'bar' }
          },
          {
            itemId: groupedItem.id,
            itemName: groupedItem.name,
            trackedInstant: null,
            queryTime: null,
            value: null
          }
        ]
      });

      const getItemCalls = southCacheRepository.getItemLastValue.mock.calls;
      assert.deepStrictEqual(
        getItemCalls.slice(-2).map(call => call.arguments[1]),
        [items[0].id, groupedItem.id]
      );
      assert.strictEqual(southCacheRepository.getGroupLastValue.mock.calls.length, 0);
    });

    it('should properly connect and disconnect without touching any cron state', async () => {
      await south.connect();
      await south.disconnect();
      await south.stop();
    });

    it('should query files', async () => {
      let directQueryCallCount = 0;
      const directQueryMock = mock.fn(async () => {
        directQueryCallCount++;
        if (directQueryCallCount === 2) throw new Error('file query error');
        return [];
      });
      south.directQuery = directQueryMock;

      const items = testData.south.list[0].items as Array<SouthConnectorItemEntity<SouthFolderScannerItemSettings>>;
      await south['runTask']({ kind: 'items', scanModeId: testData.scanMode.list[0].id, items });
      assert.strictEqual(directQueryMock.mock.calls.length, 1);
      assert.deepStrictEqual(directQueryMock.mock.calls[0].arguments, [testData.south.list[0].items]);
      assert.ok(logger.trace.mock.calls.some(c => c.arguments[0] === `Direct querying 2 items`));

      await south['runTask']({ kind: 'items', scanModeId: testData.scanMode.list[0].id, items });

      assert.ok(logger.error.mock.calls.some(c => c.arguments[1] === `Error when querying items with direct access: file query error`));
    });

    it('should still save the legacy per-item "last value" cache row via directQueryHandler for a non-IoT-family connector', async () => {
      // Unlike the six IoT-family types (see the companion test in south-connector.spec.ts's
      // "SouthConnector with history and subscription" describe block), folder-scanner never writes
      // its own caching-strategy state, so directQueryHandler's legacy write must still run for it.
      south.directQuery = mock.fn(async () => [{ filename: 'a.txt', modifiedTime: 1 }]);

      const items = testData.south.list[0].items as Array<SouthConnectorItemEntity<SouthFolderScannerItemSettings>>;
      await south.directQueryHandler(items);

      const saveCalls = southCacheRepository.saveItemLastValue.mock.calls;
      assert.strictEqual(saveCalls.length, 1);
      assert.strictEqual(saveCalls[0].arguments[0], south.connectorConfiguration.id);
      assert.strictEqual((saveCalls[0].arguments[1] as { itemId: string }).itemId, items[0].id);
    });

    describe('server identity trust', () => {
      const presented: ServerIdentity = { type: 'ssh-host-key', fingerprint: 'SHA256:presented', details: { keyType: 'ssh-ed25519' } };

      it('should not check the identity of its server by default', async () => {
        assert.strictEqual(await south.retrieveServerIdentity(), null);
        assert.strictEqual(south.isServerNotTrusted(), false);
        assert.strictEqual(south.getPendingServerIdentity(), null);
      });

      it('should compare no identity by default, and trust none from its form', () => {
        assert.strictEqual(south.getServerIdentityTrustStatus(presented), 'unknown');
        assert.strictEqual(south['formServerIdentity'], null);

        south.trustFormServerIdentity(presented);
        assert.deepStrictEqual(south['formServerIdentity'], presented);
        south.trustFormServerIdentity(null);
        assert.strictEqual(south['formServerIdentity'], null);
      });

      it('should refuse a server whose identity is not trusted and keep it pending', () => {
        assert.strictEqual(south.serverIdentityVerifier.verify(presented, null), false);

        assert.strictEqual(south.isServerNotTrusted(), true);
        assert.deepStrictEqual(south.getPendingServerIdentity(), { identity: presented, status: 'unknown' });
        assert.deepStrictEqual(south.getPendingServerIdentity(), south.serverIdentityVerifier.pendingIdentity);
      });

      it('should accept the trusted identity and forget the pending one', () => {
        south.serverIdentityVerifier.verify(presented, null);

        assert.strictEqual(south.serverIdentityVerifier.verify(presented, presented), true);
        assert.strictEqual(south.isServerNotTrusted(), false);
        assert.strictEqual(south.getPendingServerIdentity(), null);
      });

      it('should forget the pending identity when it starts', async () => {
        south.serverIdentityVerifier.verify(presented, null);
        assert.strictEqual(south.isServerNotTrusted(), true);

        await south.start();

        assert.strictEqual(south.isServerNotTrusted(), false);
        assert.strictEqual(south.getPendingServerIdentity(), null);
      });
    });
  });

  describe('SouthConnector disabled', () => {
    let south: SouthMSSQLClass;
    const mssqlItems = testData.south.list[1].items as Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>;

    beforeEach(async () => {
      south = new SouthMSSQL(
        testData.south.list[1] as SouthConnectorEntity<SouthMSSQLSettings, SouthMSSQLItemSettings>,
        addContentCallback,
        southCacheRepository,
        'cacheFolder',
        createMock<CertificateService>()
      );
      await south.start();
    });

    it('should key two unrelated singleton work-units by item id, not by a shared group id', () => {
      // SouthMSSQL is a SOUTH_SINGLE_ITEMS connector: groupItemsByGroup() always hands it singleton
      // arrays, even for two items that both declare the same group. The
      // unit key must distinguish them (by item id) rather than colliding on the group id, since
      // they are functionally independent work-units here.
      const group = buildGroup({ id: 'sharedGroupId', name: 'shared group' });
      const itemA = { ...mssqlItems[0], group };
      const itemB = { ...mssqlItems[1], group };

      const keyA = south['getUnitKey']([itemA]);
      const keyB = south['getUnitKey']([itemB]);

      assert.notStrictEqual(keyA, keyB);
      assert.strictEqual(keyA, `item:${itemA.id}`);
      assert.strictEqual(keyB, `item:${itemB.id}`);
    });

    it('should key a real multi-item group by its group id', () => {
      const group = buildGroup({ id: 'sharedGroupId', name: 'shared group' });
      const itemB = { ...mssqlItems[0], group };
      const itemC = { ...mssqlItems[1], group };

      const key = south['getUnitKey']([itemB, itemC]);

      assert.strictEqual(key, `group:${group.id}`);
    });

    it('should not connect a disabled connector on start', async () => {
      const connect = mock.method(south, 'connect', async () => undefined);

      await south.start();

      assert.strictEqual(south.isEnabled(), false);
      assert.strictEqual(connect.mock.calls.length, 0);
      assert.ok(!logger.debug.mock.calls.some(c => String(c.arguments[0]).includes('enabled. Starting services')));
    });

    it('should report hasExplore() as true now that SouthMSSQL implements explore()', () => {
      assert.strictEqual(south.hasExplore(), true);
    });

    it('should not throw when reassigned a connector entity without items', () => {
      assert.doesNotThrow(() => {
        south.connectorConfiguration = { ...testData.south.list[1], items: undefined } as unknown as SouthConnectorEntity<
          SouthMSSQLSettings,
          SouthMSSQLItemSettings
        >;
      });
    });

    it('should ignore history query when not history items', async () => {
      await south.historyQueryHandler([], '2020-02-02T02:02:02.222Z', '2020-02-02T02:02:02.222Z');
      assert.ok(logger.trace.mock.calls.some(c => c.arguments[0] === 'No history items to read. Ignoring historyQuery'));
    });

    it('should skip the history query when the effective window does not extend past the tracked instant', async () => {
      const historyQueryMock = mock.fn(async () => ({ trackedInstant: '2021-02-02T02:02:02.222Z', value: null }));
      south.historyQuery = historyQueryMock;

      // startTimeOffset/endTimeOffset are both 0 on this item, so passing startTime === endTime
      // makes the effective window collapse to a single instant, which is not "past" it.
      const items = [testData.south.list[1].items[0]] as Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>;
      await south.historyQueryHandler(items, '2020-02-02T02:02:02.222Z', '2020-02-02T02:02:02.222Z');

      assert.strictEqual(historyQueryMock.mock.calls.length, 0);
      assert.strictEqual(utilsExports.generateIntervals.mock.calls.length, 0);
      assert.ok(logger.warn.mock.calls.some(c => String(c.arguments[0]).startsWith('Skipping history query: effective window')));
    });

    it('falls back to a maxReadInterval/readDelay of 0 when the item does not configure them', async () => {
      utilsExports.generateIntervals = mock.fn(() => []);
      south.historyQuery = mock.fn(async () => ({ trackedInstant: '2021-02-02T02:02:02.222Z', value: null }));

      const items = [{ ...testData.south.list[1].items[0], maxReadInterval: null, readDelay: null }] as Array<
        SouthConnectorItemEntity<SouthMSSQLItemSettings>
      >;
      await south.historyQueryHandler(items, '2020-02-02T02:02:02.222Z', '2021-02-02T02:02:02.222Z');

      assert.strictEqual(utilsExports.generateIntervals.mock.calls[0].arguments[2], 0);
    });

    it('should log a trace message for more than 2 sub-intervals', async () => {
      const interval1 = { start: '2020-02-02T02:02:02.222Z', end: '2020-04-02T02:02:02.222Z' };
      const interval2 = { start: '2020-04-02T02:02:02.222Z', end: '2020-06-02T02:02:02.222Z' };
      const interval3 = { start: '2020-06-02T02:02:02.222Z', end: '2021-02-02T02:02:02.222Z' };
      utilsExports.generateIntervals = mock.fn(() => [interval1, interval2, interval3]);
      south.historyQuery = mock.fn(async () => ({ trackedInstant: '2021-02-02T02:02:02.222Z', value: null }));

      const items = [testData.south.list[1].items[0]] as Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>;
      await south.historyQueryHandler(items, '2020-02-02T02:02:02.222Z', '2021-02-02T02:02:02.222Z');

      assert.ok(logger.trace.mock.calls.some(c => String(c.arguments[0]).startsWith('Interval split in 3 sub-intervals')));
    });

    it('should call historyQuery once per item for single-item connectors', async () => {
      const interval = { start: '2020-02-02T02:02:02.222Z', end: '2021-02-02T02:02:02.222Z' };
      utilsExports.generateIntervals = mock.fn(() => [interval]);

      const historyQueryMock = mock.fn(
        async (
          _items: Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>,
          _startTime?: Instant,
          _endTime?: Instant,
          _startTimeFromCache?: Instant
        ) => ({
          trackedInstant: '2021-02-02T02:02:02.222Z',
          value: null
        })
      );
      south.historyQuery = historyQueryMock;

      const itemStartListener = mock.fn();
      const intervalListener = mock.fn();
      south.metricsEvent.on('history-query-item-start', itemStartListener);
      south.metricsEvent.on('history-query-interval', intervalListener);

      const items = testData.south.list[1].items as Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>;
      await south.historyQueryHandler(items, '2020-02-02T02:02:02.222Z', '2021-02-02T02:02:02.222Z');

      // Each item must produce its own generateIntervals call
      assert.strictEqual(utilsExports.generateIntervals.mock.calls.length, 2);
      // historyQuery called once per item, each with a singleton array
      assert.strictEqual(historyQueryMock.mock.calls.length, 2);
      assert.deepStrictEqual(historyQueryMock.mock.calls[0].arguments[0], [items[0]]);
      assert.deepStrictEqual(historyQueryMock.mock.calls[1].arguments[0], [items[1]]);

      // history-query-item-start is emitted once per item, before it is queried
      assert.strictEqual(itemStartListener.mock.calls.length, 2);
      assert.deepStrictEqual(itemStartListener.mock.calls[0].arguments[0], {
        itemName: items[0].name,
        currentItemNumber: 1,
        numberOfItems: 2
      });
      assert.deepStrictEqual(itemStartListener.mock.calls[1].arguments[0], {
        itemName: items[1].name,
        currentItemNumber: 2,
        numberOfItems: 2
      });

      // history-query-interval carries the item context and interval position/count
      assert.strictEqual(intervalListener.mock.calls.length, 2);
      assert.deepStrictEqual(intervalListener.mock.calls[0].arguments[0], {
        currentIntervalStart: interval.start,
        currentIntervalEnd: interval.end,
        currentIntervalNumber: 1,
        numberOfIntervals: 1,
        itemName: items[0].name,
        currentItemNumber: 1,
        numberOfItems: 2
      });
      assert.deepStrictEqual(intervalListener.mock.calls[1].arguments[0], {
        currentIntervalStart: interval.start,
        currentIntervalEnd: interval.end,
        currentIntervalNumber: 1,
        numberOfIntervals: 1,
        itemName: items[1].name,
        currentItemNumber: 2,
        numberOfItems: 2
      });
    });

    it('should wait for a history query driven directly, which stops at the next interval', async () => {
      utilsExports.generateIntervals = mock.fn(() => [
        { start: '2020-01-01T00:00:00.000Z', end: '2020-02-01T00:00:00.000Z' },
        { start: '2020-02-01T00:00:00.000Z', end: '2020-03-01T00:00:00.000Z' },
        { start: '2020-03-01T00:00:00.000Z', end: '2020-04-01T00:00:00.000Z' }
      ]);
      let releaseQuery!: () => void;
      const historyQueryMock = mock.fn(async () => {
        await new Promise<void>(resolve => (releaseQuery = resolve));
        return { trackedInstant: null, value: null };
      });
      south.historyQuery = historyQueryMock;
      const items = [testData.south.list[1].items[0]] as Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>;

      // Driven directly, as by a history query: not a scheduled task
      const run = south.historyQueryHandler(items, '2020-01-01T00:00:00.000Z', '2020-04-01T00:00:00.000Z');
      await flushPromises();
      let stopped = false;
      const stop = south.stop().then(() => (stopped = true));
      await flushPromises();
      assert.strictEqual(stopped, false);

      releaseQuery();
      await stop;
      await run;

      // The remaining intervals are not queried: they kept writing into the cache of a stopped north
      assert.strictEqual(historyQueryMock.mock.calls.length, 1);
      assert.strictEqual(south.historyIsRunning, false);
    });

    it('should not query the next items of a single-item connector once stopped', async () => {
      utilsExports.generateIntervals = mock.fn(() => [{ start: '2020-02-02T02:02:02.222Z', end: '2021-02-02T02:02:02.222Z' }]);
      let stop: Promise<void> | undefined;
      const historyQueryMock = mock.fn(async (_items: Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>) => {
        // A stop requested while the first item is queried
        stop ??= south.stop();
        return { trackedInstant: null, value: null };
      });
      south.historyQuery = historyQueryMock;

      const items = testData.south.list[1].items as Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>;
      await south.historyQueryHandler(items, '2020-02-02T02:02:02.222Z', '2021-02-02T02:02:02.222Z');
      await stop;

      assert.strictEqual(historyQueryMock.mock.calls.length, 1);
      assert.deepStrictEqual(historyQueryMock.mock.calls[0].arguments[0], [items[0]]);
    });

    describe('time variables of the query', () => {
      const windowStart = '2020-02-02T02:02:02.222Z';
      const windowEnd = '2021-02-02T02:02:02.222Z';
      const intervals = [
        { start: windowStart, end: '2020-08-02T02:02:02.222Z' },
        { start: '2020-08-02T02:02:02.222Z', end: windowEnd }
      ];
      let items: Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>;

      beforeEach(() => {
        utilsExports.generateIntervals = mock.fn(() => intervals);
        utilsExports.getSqlQueryTimeVariablesUsage = mock.fn(() => ({ usesStartTime: true, usesEndTime: true, hasInlineOffset: false }));
        items = [
          {
            ...testData.south.list[1].items[0],
            group: null,
            startTimeOffset: 0,
            endTimeOffset: 0,
            recoveryStrategy: 'oldest'
          }
        ] as Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>;
      });

      it('should split the window when the query uses both @StartTime and @EndTime', async () => {
        const historyQueryMock = mock.fn(async () => ({ trackedInstant: null, value: null }));
        south.historyQuery = historyQueryMock;

        await south.historyQueryHandler(items, windowStart, windowEnd);

        assert.strictEqual((utilsExports.getSqlQueryTimeVariablesUsage as Mock<(...args: Array<unknown>) => unknown>).mock.calls.length, 1);
        assert.deepStrictEqual(
          (utilsExports.getSqlQueryTimeVariablesUsage as Mock<(...args: Array<unknown>) => unknown>).mock.calls[0].arguments,
          [items[0].settings.query]
        );
        assert.strictEqual(historyQueryMock.mock.calls.length, 2);
        assert.strictEqual((logger.warn as Mock<(...args: Array<unknown>) => unknown>).mock.calls.length, 0);
      });

      it('should query the whole window at once when the query does not use @EndTime', async () => {
        utilsExports.getSqlQueryTimeVariablesUsage = mock.fn(() => ({ usesStartTime: true, usesEndTime: false, hasInlineOffset: false }));
        const historyQueryMock = mock.fn(
          async (_items: Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>, _startTime?: Instant, _endTime?: Instant) => ({
            trackedInstant: null,
            value: null
          })
        );
        south.historyQuery = historyQueryMock;

        await south.historyQueryHandler(items, windowStart, windowEnd);

        assert.strictEqual(historyQueryMock.mock.calls.length, 1);
        assert.strictEqual(historyQueryMock.mock.calls[0].arguments[1], windowStart);
        assert.strictEqual(historyQueryMock.mock.calls[0].arguments[2], windowEnd);
        const warnCalls = (logger.warn as Mock<(...args: Array<unknown>) => unknown>).mock.calls;
        assert.strictEqual(warnCalls.length, 1);
        assert.ok(
          (warnCalls[0].arguments[1] as string).startsWith('The query does not use @EndTime: it cannot be split in 2 sub-intervals')
        );
      });

      it('should query the whole window at once when the query does not use @StartTime nor @EndTime', async () => {
        utilsExports.getSqlQueryTimeVariablesUsage = mock.fn(() => ({ usesStartTime: false, usesEndTime: false, hasInlineOffset: false }));
        const historyQueryMock = mock.fn(async () => ({ trackedInstant: null, value: null }));
        south.historyQuery = historyQueryMock;

        await south.historyQueryHandler(items, windowStart, windowEnd);

        assert.strictEqual(historyQueryMock.mock.calls.length, 1);
        const warnCalls = (logger.warn as Mock<(...args: Array<unknown>) => unknown>).mock.calls;
        assert.ok(
          (warnCalls[0].arguments[1] as string).startsWith(
            'The query does not use @StartTime and @EndTime: it cannot be split in 2 sub-intervals'
          )
        );
      });

      it('should keep the split and warn when the query shifts the time variables itself', async () => {
        utilsExports.getSqlQueryTimeVariablesUsage = mock.fn(() => ({ usesStartTime: true, usesEndTime: true, hasInlineOffset: true }));
        const historyQueryMock = mock.fn(async () => ({ trackedInstant: null, value: null }));
        south.historyQuery = historyQueryMock;

        await south.historyQueryHandler(items, windowStart, windowEnd);

        assert.strictEqual(historyQueryMock.mock.calls.length, 2);
        const warnCalls = (logger.warn as Mock<(...args: Array<unknown>) => unknown>).mock.calls;
        assert.strictEqual(warnCalls.length, 1);
        assert.ok(
          (warnCalls[0].arguments[1] as string).startsWith('The query shifts @StartTime or @EndTime itself: each of the 2 sub-intervals')
        );
      });

      it('should warn only the first time about a query without time variables, then trace', async () => {
        utilsExports.getSqlQueryTimeVariablesUsage = mock.fn(() => ({ usesStartTime: true, usesEndTime: false, hasInlineOffset: false }));
        south.historyQuery = mock.fn(async () => ({ trackedInstant: null, value: null }));

        await south.historyQueryHandler(items, windowStart, windowEnd);
        await south.historyQueryHandler(items, windowStart, windowEnd);
        await south.historyQueryHandler(items, windowStart, windowEnd);

        const warnCalls = (logger.warn as Mock<(...args: Array<unknown>) => unknown>).mock.calls;
        assert.strictEqual(warnCalls.length, 1);
        assert.ok(
          (warnCalls[0].arguments[1] as string).endsWith('. The next occurrences will be logged as trace until the connector restarts')
        );
        const traceCalls = (logger.trace as Mock<(...args: Array<unknown>) => unknown>).mock.calls.filter(
          (c: { arguments: Array<unknown> }) =>
            typeof c.arguments[1] === 'string' && c.arguments[1].startsWith('The query does not use @EndTime')
        );
        assert.strictEqual(traceCalls.length, 2);
      });

      it('should warn only the first time about an inline offset, then trace', async () => {
        utilsExports.getSqlQueryTimeVariablesUsage = mock.fn(() => ({ usesStartTime: true, usesEndTime: true, hasInlineOffset: true }));
        south.historyQuery = mock.fn(async () => ({ trackedInstant: null, value: null }));

        await south.historyQueryHandler(items, windowStart, windowEnd);
        await south.historyQueryHandler(items, windowStart, windowEnd);

        assert.strictEqual((logger.warn as Mock<(...args: Array<unknown>) => unknown>).mock.calls.length, 1);
        const traceCalls = (logger.trace as Mock<(...args: Array<unknown>) => unknown>).mock.calls.filter(
          (c: { arguments: Array<unknown> }) =>
            typeof c.arguments[1] === 'string' && c.arguments[1].startsWith('The query shifts @StartTime')
        );
        assert.strictEqual(traceCalls.length, 1);
      });

      it('should warn once for each kind of warning and each work-unit', async () => {
        south.historyQuery = mock.fn(async () => ({ trackedInstant: null, value: null }));
        const otherItems = [{ ...items[0], id: 'otherItemId', name: 'other item' }] as Array<
          SouthConnectorItemEntity<SouthMSSQLItemSettings>
        >;

        utilsExports.getSqlQueryTimeVariablesUsage = mock.fn(() => ({ usesStartTime: true, usesEndTime: false, hasInlineOffset: false }));
        await south.historyQueryHandler(items, windowStart, windowEnd);
        await south.historyQueryHandler(otherItems, windowStart, windowEnd);
        utilsExports.getSqlQueryTimeVariablesUsage = mock.fn(() => ({ usesStartTime: true, usesEndTime: true, hasInlineOffset: true }));
        await south.historyQueryHandler(items, windowStart, windowEnd);

        assert.strictEqual((logger.warn as Mock<(...args: Array<unknown>) => unknown>).mock.calls.length, 3);
      });

      it('should warn again once the work-unit is removed from the connector configuration', async () => {
        south.historyQuery = mock.fn(async () => ({ trackedInstant: null, value: null }));
        utilsExports.getSqlQueryTimeVariablesUsage = mock.fn(() => ({ usesStartTime: true, usesEndTime: false, hasInlineOffset: false }));
        // This item does not belong to the connector configuration, so it is dropped when the groups are rebuilt
        const removedItems = [{ ...items[0], id: 'removedItemId', name: 'removed item' }] as Array<
          SouthConnectorItemEntity<SouthMSSQLItemSettings>
        >;

        await south.historyQueryHandler(removedItems, windowStart, windowEnd);
        await south.historyQueryHandler(removedItems, windowStart, windowEnd);
        assert.strictEqual((logger.warn as Mock<(...args: Array<unknown>) => unknown>).mock.calls.length, 1);

        south['rebuildItemGroupsByScanMode']();
        await south.historyQueryHandler(removedItems, windowStart, windowEnd);
        assert.strictEqual((logger.warn as Mock<(...args: Array<unknown>) => unknown>).mock.calls.length, 2);
      });

      it('should not analyze the query nor warn when the window is not split', async () => {
        utilsExports.generateIntervals = mock.fn(() => [{ start: windowStart, end: windowEnd }]);
        utilsExports.getSqlQueryTimeVariablesUsage = mock.fn(() => ({ usesStartTime: false, usesEndTime: false, hasInlineOffset: true }));
        const historyQueryMock = mock.fn(async () => ({ trackedInstant: null, value: null }));
        south.historyQuery = historyQueryMock;

        await south.historyQueryHandler(items, windowStart, windowEnd);

        assert.strictEqual(historyQueryMock.mock.calls.length, 1);
        assert.strictEqual((utilsExports.getSqlQueryTimeVariablesUsage as Mock<(...args: Array<unknown>) => unknown>).mock.calls.length, 0);
        assert.strictEqual((logger.warn as Mock<(...args: Array<unknown>) => unknown>).mock.calls.length, 0);
      });
    });

    it('should tag the content of history runs in parallel with the interval of their own run', async () => {
      utilsExports.generateIntervals = mock.fn((start: unknown, end: unknown) => [{ start: start as string, end: end as string }]);
      const resolvers = new Map<string, () => void>();
      south.historyQuery = mock.fn(async (items: Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>) => {
        // The content is added after an await (e.g. the query result), once the other run has started its own interval
        await new Promise<void>(resolve => resolvers.set(items[0].id, resolve));
        await south.addContent({ type: 'record-list', content: [{ col: items[0].id }] }, testData.constants.dates.DATE_1, items);
        return { trackedInstant: null, value: null };
      });
      const items = testData.south.list[1].items as Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>;
      const interval1 = { start: '2020-01-01T00:00:00.000Z', end: '2020-01-02T00:00:00.000Z' };
      const interval2 = { start: '2020-02-01T00:00:00.000Z', end: '2020-02-02T00:00:00.000Z' };

      const run1 = south.historyQueryHandler([items[0]], interval1.start, interval1.end);
      const run2 = south.historyQueryHandler([items[1]], interval2.start, interval2.end);
      await flushPromises();
      resolvers.get(items[1].id)!();
      await run2;
      resolvers.get(items[0].id)!();
      await run1;
      // Content added after the history query ended is not bound to a window anymore
      await south.addContent({ type: 'record-list', content: [{ col: 'after' }] }, testData.constants.dates.DATE_1, items);

      assert.deepStrictEqual(
        addContentCallback.mock.calls.map(c => c.arguments),
        [
          [
            south.connectorConfiguration.id,
            { type: 'record-list', content: [{ col: items[1].id }] },
            testData.constants.dates.DATE_1,
            [items[1]],
            interval2.start,
            interval2.end
          ],
          [
            south.connectorConfiguration.id,
            { type: 'record-list', content: [{ col: items[0].id }] },
            testData.constants.dates.DATE_1,
            [items[0]],
            interval1.start,
            interval1.end
          ],
          [
            south.connectorConfiguration.id,
            { type: 'record-list', content: [{ col: 'after' }] },
            testData.constants.dates.DATE_1,
            items,
            null,
            null
          ]
        ]
      );
    });

    it('should give the tracked instant a former version kept for a group to its items, before connecting', async () => {
      const items = testData.south.list[1].items as Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>;
      const group = buildGroup({ id: 'sharedGroupId', name: 'shared group' });
      south.connectorConfiguration = {
        ...south.connectorConfiguration,
        enabled: true,
        items: [
          { ...items[0], group },
          { ...items[1], group, enabled: false }
        ]
      };
      southCacheRepository.moveGroupLastValueToItems.mock.resetCalls();
      const connect = mock.method(south, 'connect', async () => {
        assert.strictEqual(southCacheRepository.moveGroupLastValueToItems.mock.calls.length, 1);
      });

      await south.start();

      assert.strictEqual(connect.mock.calls.length, 1);
      assert.deepStrictEqual(southCacheRepository.moveGroupLastValueToItems.mock.calls[0].arguments, [
        south.connectorConfiguration.id,
        group.id,
        [items[0].id, items[1].id]
      ]);
    });

    it('should use independent cache entries per item for single-item connectors', async () => {
      const interval = { start: '2020-02-02T02:02:02.222Z', end: '2021-02-02T02:02:02.222Z' };
      utilsExports.generateIntervals = mock.fn(() => [interval]);
      south.historyQuery = mock.fn(async () => ({ trackedInstant: '2021-02-02T02:02:02.222Z', value: null }));

      const items = testData.south.list[1].items as Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>;
      await south.historyQueryHandler(items, '2020-02-02T02:02:02.222Z', '2021-02-02T02:02:02.222Z');

      // getItemLastValue must be called with each item's own id
      const getCalls = southCacheRepository.getItemLastValue.mock.calls;
      assert.strictEqual(getCalls.length, 2);
      assert.strictEqual(getCalls[0].arguments[1], items[0].id);
      assert.strictEqual(getCalls[1].arguments[1], items[1].id);

      // saveItemLastValue must be called with each item's own id
      const saveCalls = southCacheRepository.saveItemLastValue.mock.calls;
      assert.strictEqual(saveCalls.length, 2);
      assert.strictEqual((saveCalls[0].arguments[1] as { itemId: string }).itemId, items[0].id);
      assert.strictEqual((saveCalls[1].arguments[1] as { itemId: string }).itemId, items[1].id);
    });

    it('should not regress trackedInstant when a later interval finds an older max than an earlier one (oldest strategy)', async () => {
      const interval1 = { start: '2020-02-02T02:02:02.222Z', end: '2020-06-02T02:02:02.222Z' };
      const interval2 = { start: '2020-06-02T02:02:02.222Z', end: '2021-02-02T02:02:02.222Z' };
      utilsExports.generateIntervals = mock.fn(() => [interval1, interval2]);

      // interval1 (queried first) finds a higher max than interval2 (queried second) — e.g. a source
      // that returns a static snapshot, or late-arriving/out-of-order data. The saved trackedInstant
      // must not regress from interval1's value down to interval2's lower one.
      let callCount = 0;
      south.historyQuery = mock.fn(async () => {
        callCount += 1;
        return callCount === 1
          ? { trackedInstant: '2020-08-01T00:00:00.000Z', value: null }
          : { trackedInstant: '2020-05-01T00:00:00.000Z', value: null };
      });

      const items = [{ ...testData.south.list[1].items[0], recoveryStrategy: 'oldest' }] as Array<
        SouthConnectorItemEntity<SouthMSSQLItemSettings>
      >;
      await south.historyQueryHandler(items, '2020-02-02T02:02:02.222Z', '2021-02-02T02:02:02.222Z');

      const saveCalls = southCacheRepository.saveItemLastValue.mock.calls;
      // Only interval1's save should happen: interval2's lower max must be rejected, not overwrite it
      assert.strictEqual(saveCalls.length, 1);
      assert.strictEqual((saveCalls[0].arguments[1] as { trackedInstant: string | null }).trackedInstant, '2020-08-01T00:00:00.000Z');
    });

    it('should defer cache update to end of run with newest recovery strategy', async () => {
      const interval1 = { start: '2020-02-02T02:02:02.222Z', end: '2020-06-02T02:02:02.222Z' };
      const interval2 = { start: '2020-06-02T02:02:02.222Z', end: '2021-02-02T02:02:02.222Z' };
      const endTime = '2021-02-02T02:02:02.222Z';
      utilsExports.generateIntervals = mock.fn(() => [interval1, interval2]);
      south.historyQuery = mock.fn(async () => ({ trackedInstant: '2021-02-02T02:02:02.222Z', value: null }));

      const items = [{ ...testData.south.list[1].items[0], recoveryStrategy: 'newest' }] as Array<
        SouthConnectorItemEntity<SouthMSSQLItemSettings>
      >;
      await south.historyQueryHandler(items, '2020-02-02T02:02:02.222Z', endTime);

      const saveCalls = southCacheRepository.saveItemLastValue.mock.calls;
      // Must be called exactly once (at end, not per interval)
      assert.strictEqual(saveCalls.length, 1);
      assert.strictEqual((saveCalls[0].arguments[1] as { trackedInstant: string }).trackedInstant, endTime);
    });

    it('should not save trackedInstant when stopped mid newest run', async () => {
      const interval1 = { start: '2020-02-02T02:02:02.222Z', end: '2020-06-02T02:02:02.222Z' };
      const interval2 = { start: '2020-06-02T02:02:02.222Z', end: '2021-02-02T02:02:02.222Z' };
      utilsExports.generateIntervals = mock.fn(() => [interval1, interval2]);
      let stop: Promise<void> | undefined;
      const historyQueryMock = mock.fn(async () => {
        // A stop requested mid-run
        stop ??= south.stop();
        return { trackedInstant: '2021-02-02T02:02:02.222Z', value: null };
      });
      south.historyQuery = historyQueryMock;

      const items = [{ ...testData.south.list[1].items[0], recoveryStrategy: 'newest' }] as Array<
        SouthConnectorItemEntity<SouthMSSQLItemSettings>
      >;
      await south.historyQueryHandler(items, '2020-02-02T02:02:02.222Z', '2021-02-02T02:02:02.222Z');
      await stop;

      const saveCalls = southCacheRepository.saveItemLastValue.mock.calls;
      assert.strictEqual(saveCalls.length, 0);
      assert.strictEqual(historyQueryMock.mock.calls.length, 1);
    });

    it('should stop waiting for a hung history query, which still ends at its next interval', async () => {
      utilsExports.generateIntervals = mock.fn(() => [
        { start: '2020-01-01T00:00:00.000Z', end: '2020-02-01T00:00:00.000Z' },
        { start: '2020-02-01T00:00:00.000Z', end: '2020-03-01T00:00:00.000Z' }
      ]);
      let releaseQuery!: () => void;
      const historyQueryMock = mock.fn(async () => {
        await new Promise<void>(resolve => (releaseQuery = resolve));
        return { trackedInstant: '2020-01-15T00:00:00.000Z', value: null };
      });
      south.historyQuery = historyQueryMock;
      const items = [testData.south.list[1].items[0]] as Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>;
      const run = south.historyQueryHandler(items, '2020-01-01T00:00:00.000Z', '2020-03-01T00:00:00.000Z');
      await flushPromises();

      // The source does not answer: a pause, an update or the shutdown of OIBus must not wait for it forever
      const stop = south.stop();
      await flushPromises();
      mock.timers.tick(10_000);
      await stop;
      assert.ok(
        logger.warn.mock.calls.some(c =>
          String(c.arguments[0]).startsWith(
            `1 task(s) still running after 10 s: stopping without waiting for them. Items: "${items[0].name}"`
          )
        )
      );
      assert.strictEqual(south.historyIsRunning, false);

      // Once stop() returned, the run saves its progress but does not go on with the next interval
      releaseQuery();
      await run;
      assert.strictEqual(historyQueryMock.mock.calls.length, 1);
      assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 1);
      assert.strictEqual(south.historyIsRunning, false);
    });

    it('should tag the late content of a hung history query with its own interval, and wait for it before querying again', async () => {
      const intervals = [
        { start: '2020-01-01T00:00:00.000Z', end: '2020-02-01T00:00:00.000Z' },
        { start: '2021-01-01T00:00:00.000Z', end: '2021-02-01T00:00:00.000Z' }
      ];
      const releaseQueries: Array<() => void> = [];
      const historyQueryMock = mock.fn(async (queriedItems: Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>) => {
        await new Promise<void>(resolve => releaseQueries.push(resolve));
        await south.addContent({ type: 'file', content: 'x' }, testData.constants.dates.FAKE_NOW, queriedItems);
        return { trackedInstant: null, value: null };
      });
      south.historyQuery = historyQueryMock;
      const [item1, item2] = testData.south.list[1].items as Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>;
      const query = (item: SouthConnectorItemEntity<SouthMSSQLItemSettings>, interval: { start: Instant; end: Instant }) => {
        utilsExports.generateIntervals = mock.fn(() => [interval]);
        return south.historyQueryHandler([item], interval.start, interval.end);
      };
      const lateRun = query(item1, intervals[0]);
      await flushPromises();
      const stop = south.stop();
      await flushPromises();
      mock.timers.tick(10_000);
      await stop;

      // Another item is queried at once by the connector started again, but not the one still being queried
      const otherRun = query(item2, intervals[1]);
      await flushPromises();
      assert.strictEqual(historyQueryMock.mock.calls.length, 2);
      const sameRun = query(item1, intervals[1]);
      await flushPromises();
      mock.timers.tick(1000);
      await flushPromises();
      assert.strictEqual(historyQueryMock.mock.calls.length, 2);

      addContentCallback.mock.resetCalls();
      releaseQueries[0]();
      await lateRun;
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments.slice(-2), [intervals[0].start, intervals[0].end]);
      releaseQueries[1]();
      await otherRun;
      assert.deepStrictEqual(addContentCallback.mock.calls[1].arguments.slice(-2), [intervals[1].start, intervals[1].end]);

      await flushPromises();
      assert.strictEqual(historyQueryMock.mock.calls.length, 3);
      releaseQueries[2]();
      await sameRun;
    });

    it('should not query an item still queried by a previous run when stopped again', async () => {
      utilsExports.generateIntervals = mock.fn(() => [{ start: '2020-01-01T00:00:00.000Z', end: '2020-02-01T00:00:00.000Z' }]);
      const historyQueryMock = mock.fn(() => new Promise<{ trackedInstant: null; value: null }>(() => undefined));
      south.historyQuery = historyQueryMock;
      const items = [testData.south.list[1].items[0]] as Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>;
      south.historyQueryHandler(items, '2020-01-01T00:00:00.000Z', '2020-02-01T00:00:00.000Z');
      await flushPromises();
      const stop = south.stop();
      await flushPromises();
      mock.timers.tick(10_000);
      await stop;

      const run = south.historyQueryHandler(items, '2020-01-01T00:00:00.000Z', '2020-02-01T00:00:00.000Z');
      await flushPromises();
      const secondStop = south.stop();
      mock.timers.tick(1000);
      await secondStop;
      await run;
      assert.strictEqual(historyQueryMock.mock.calls.length, 1);
    });

    it('should not query the next interval when stopped during the read delay', async () => {
      utilsExports.generateIntervals = mock.fn(() => [
        { start: '2020-01-01T00:00:00.000Z', end: '2020-02-01T00:00:00.000Z' },
        { start: '2020-02-01T00:00:00.000Z', end: '2020-03-01T00:00:00.000Z' }
      ]);
      utilsExports.getSqlQueryTimeVariablesUsage = mock.fn(() => ({ usesStartTime: true, usesEndTime: true, hasInlineOffset: false }));
      let endDelay!: () => void;
      utilsExports.delay = mock.fn(() => new Promise<undefined>(resolve => (endDelay = () => resolve(undefined))));
      const historyQueryMock = mock.fn(async () => ({ trackedInstant: null, value: null }));
      south.historyQuery = historyQueryMock;
      const items = [testData.south.list[1].items[0]] as Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>>;
      const run = south.historyQueryHandler(items, '2020-01-01T00:00:00.000Z', '2020-03-01T00:00:00.000Z');
      await flushPromises();
      const stop = south.stop();
      endDelay();
      await run;
      await stop;
      assert.strictEqual(historyQueryMock.mock.calls.length, 1);
    });

    describe('with an empty interval strategy', () => {
      const newValue = { id: 'new' };
      const interval1 = { start: '2020-02-02T02:02:02.222Z', end: '2020-06-02T02:02:02.222Z' };
      const interval2 = { start: '2020-06-02T02:02:02.222Z', end: '2020-12-02T02:02:02.222Z' };
      const historyItems = (
        recoveryStrategy: SouthHistoryRecoveryStrategy,
        emptyIntervalStrategy: SouthHistoryEmptyIntervalStrategy | null
      ): Array<SouthConnectorItemEntity<SouthMSSQLItemSettings>> =>
        [{ ...testData.south.list[1].items[0], recoveryStrategy, emptyIntervalStrategy }] as Array<
          SouthConnectorItemEntity<SouthMSSQLItemSettings>
        >;
      const savedCache = () =>
        southCacheRepository.saveItemLastValue.mock.calls.map(call => {
          const { trackedInstant, value } = call.arguments[1] as { trackedInstant: Instant; value: unknown };
          return { trackedInstant, value };
        });

      beforeEach(() => {
        utilsExports.generateIntervals = mock.fn(() => [interval1, interval2]);
        southCacheRepository.getItemLastValue.mock.mockImplementation(() => ({
          itemId: testData.south.list[1].items[0].id,
          groupId: null,
          queryTime: '2020-02-02T02:02:02.222Z',
          value: 'previous value',
          trackedInstant: '2020-02-02T02:02:02.222Z'
        }));
      });

      it('should keep the tracked instant when no data is found by default', async () => {
        south.historyQuery = mock.fn(async () => ({ trackedInstant: null, value: null }));

        await south.historyQueryHandler(historyItems('oldest', null), '2020-02-02T02:02:02.222Z', interval2.end);

        assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 0);
      });

      it('should advance the tracked instant to the end of each interval without data (oldest strategy)', async () => {
        south.historyQuery = mock.fn(async () => ({ trackedInstant: null, value: null }));

        await south.historyQueryHandler(historyItems('oldest', 'advance'), '2020-02-02T02:02:02.222Z', interval2.end);

        assert.deepStrictEqual(savedCache(), [
          { trackedInstant: interval1.end, value: 'previous value' },
          { trackedInstant: interval2.end, value: 'previous value' }
        ]);
      });

      it('should advance the tracked instant over an interval returning only already retrieved data (oldest strategy)', async () => {
        let callCount = 0;
        south.historyQuery = mock.fn(async () => {
          callCount += 1;
          return callCount === 1
            ? { trackedInstant: '2020-05-01T00:00:00.000Z', value: newValue }
            : { trackedInstant: '2020-01-01T00:00:00.000Z', value: { id: 'old' } };
        });

        await south.historyQueryHandler(historyItems('oldest', 'advance'), '2020-02-02T02:02:02.222Z', interval2.end);

        assert.deepStrictEqual(savedCache(), [
          { trackedInstant: '2020-05-01T00:00:00.000Z', value: newValue },
          { trackedInstant: interval2.end, value: newValue }
        ]);
      });

      it('should not advance the tracked instant past the query time', async () => {
        // A positive end time offset pushes the interval end after now, where data may still come
        const futureInterval = { start: '2020-02-02T02:02:02.222Z', end: '2021-01-03T00:00:00.000Z' };
        utilsExports.generateIntervals = mock.fn(() => [futureInterval]);
        south.historyQuery = mock.fn(async () => ({ trackedInstant: null, value: null }));

        await south.historyQueryHandler(historyItems('oldest', 'advance'), '2020-02-02T02:02:02.222Z', futureInterval.end);

        assert.deepStrictEqual(savedCache(), [{ trackedInstant: testData.constants.dates.FAKE_NOW, value: 'previous value' }]);
      });

      it('should not advance the tracked instant over an interval interrupted by a stop (oldest strategy)', async () => {
        let stop: Promise<void> | undefined;
        const historyQueryMock = mock.fn(async () => {
          // A stop requested mid-run
          stop ??= south.stop();
          return { trackedInstant: null, value: null };
        });
        south.historyQuery = historyQueryMock;

        await south.historyQueryHandler(historyItems('oldest', 'advance'), '2020-02-02T02:02:02.222Z', interval2.end);
        await stop;

        assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 0);
        assert.strictEqual(historyQueryMock.mock.calls.length, 1);
      });

      it('should not advance the tracked instant over an interval which ended after stop() returned (oldest strategy)', async () => {
        let releaseQuery!: () => void;
        south.historyQuery = mock.fn(async () => {
          await new Promise<void>(resolve => (releaseQuery = resolve));
          return { trackedInstant: null, value: null };
        });

        const run = south.historyQueryHandler(historyItems('oldest', 'advance'), '2020-02-02T02:02:02.222Z', interval2.end);
        await flushPromises();
        // stop() gives up waiting for the hung query: once it returned, `stopping` is reset but the run stays cancelled
        const stop = south.stop();
        await flushPromises();
        mock.timers.tick(10_000);
        await stop;
        releaseQuery();
        await run;

        assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 0);
      });

      it('should advance the tracked instant to the end of the window once all intervals are done (newest strategy)', async () => {
        utilsExports.generateIntervals = mock.fn(() => [interval2, interval1]);
        south.historyQuery = mock.fn(async () => ({ trackedInstant: null, value: null }));

        await south.historyQueryHandler(historyItems('newest', 'advance'), '2020-02-02T02:02:02.222Z', interval2.end);

        assert.deepStrictEqual(savedCache(), [{ trackedInstant: interval2.end, value: 'previous value' }]);
      });

      it('should save the newest data found instead of advancing (newest strategy)', async () => {
        utilsExports.generateIntervals = mock.fn(() => [interval2, interval1]);
        south.historyQuery = mock.fn(async () => ({ trackedInstant: '2020-05-01T00:00:00.000Z', value: newValue }));

        await south.historyQueryHandler(historyItems('newest', 'advance'), '2020-02-02T02:02:02.222Z', interval2.end);

        assert.deepStrictEqual(savedCache(), [{ trackedInstant: '2020-05-01T00:00:00.000Z', value: newValue }]);
      });

      it('should save the data of an older interval when the newest one is empty (newest strategy)', async () => {
        utilsExports.generateIntervals = mock.fn(() => [interval2, interval1]);
        let callCount = 0;
        south.historyQuery = mock.fn(async () => {
          callCount += 1;
          return callCount === 1 ? { trackedInstant: null, value: null } : { trackedInstant: '2020-05-01T00:00:00.000Z', value: newValue };
        });

        await south.historyQueryHandler(historyItems('newest', null), '2020-02-02T02:02:02.222Z', interval2.end);

        assert.deepStrictEqual(savedCache(), [{ trackedInstant: '2020-05-01T00:00:00.000Z', value: newValue }]);
      });

      it('should keep the tracked instant when no data is found (newest strategy)', async () => {
        utilsExports.generateIntervals = mock.fn(() => [interval2, interval1]);
        south.historyQuery = mock.fn(async () => ({ trackedInstant: null, value: null }));

        await south.historyQueryHandler(historyItems('newest', null), '2020-02-02T02:02:02.222Z', interval2.end);

        assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 0);
      });

      it('should not advance the tracked instant when stopped mid newest run', async () => {
        let stop: Promise<void> | undefined;
        south.historyQuery = mock.fn(async () => {
          // A stop requested mid-run
          stop ??= south.stop();
          return { trackedInstant: null, value: null };
        });

        await south.historyQueryHandler(historyItems('newest', 'advance'), '2020-02-02T02:02:02.222Z', interval2.end);
        await stop;

        assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 0);
      });
    });
  });

  describe('SouthConnector with history and subscription', () => {
    let south: SouthOPCUAClass;
    const opcuaItems = testData.south.list[2].items as Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>;

    beforeEach(async () => {
      south = new SouthOPCUA(
        testData.south.list[2] as SouthConnectorEntity<SouthOPCUASettings, SouthOPCUAItemSettings>,
        addContentCallback,
        southCacheRepository,
        'cacheFolder',
        createMock<CertificateService>()
      );

      south.connect = mock.fn(async (): Promise<void> => undefined);
      south.disconnect = mock.fn(async (): Promise<void> => undefined);
      await south.start();
    });

    it('should properly run a task', async () => {
      let historyCallCount = 0;
      const historyQueryHandlerMock = mock.fn(async () => {
        historyCallCount++;
        if (historyCallCount === 1) throw new Error('history query error');
      });
      south.historyQueryHandler = historyQueryHandlerMock;
      let directCallCount = 0;
      const directQueryMock = mock.fn(async (): Promise<null> => {
        directCallCount++;
        if (directCallCount === 1) throw new Error('last point query error');
        return null;
      });
      south.directQuery = directQueryMock;

      const items = opcuaItems;
      await south['runTask']({ kind: 'items', scanModeId: testData.scanMode.list[0].id, items });

      assert.strictEqual(historyQueryHandlerMock.mock.calls.length, 1);
      assert.deepStrictEqual(historyQueryHandlerMock.mock.calls[0].arguments, [
        testData.south.list[2].items,
        DateTime.fromISO(testData.constants.dates.FAKE_NOW)
          .minus(3600 * 1000)
          .toUTC()
          .toISO()!,
        testData.constants.dates.FAKE_NOW,
        { items, cancelled: false, abandoned: false }
      ]);
      assert.strictEqual(directQueryMock.mock.calls.length, 1);
      assert.ok(
        logger.error.mock.calls.some(c => c.arguments[1] === `Error when querying items with history capabilities: history query error`)
      );
      assert.ok(
        logger.error.mock.calls.some(c => c.arguments[1] === `Error when querying items with direct access: last point query error`)
      );

      await south['runTask']({ kind: 'items', scanModeId: testData.scanMode.list[0].id, items });

      assert.deepStrictEqual(historyQueryHandlerMock.mock.calls[1].arguments, [
        testData.south.list[2].items,
        DateTime.fromISO(testData.constants.dates.FAKE_NOW)
          .minus(3600 * 1000)
          .toUTC()
          .toISO()!,
        testData.constants.dates.FAKE_NOW,
        { items, cancelled: false, abandoned: false }
      ]);
      assert.strictEqual(historyQueryHandlerMock.mock.calls.length, 2);
      assert.strictEqual(directQueryMock.mock.calls.length, 2);
    });

    it('should fall back to a 1-hour lookback window when the item has no maxReadInterval configured', async () => {
      const historyQueryHandlerMock = mock.fn(async () => undefined);
      south.historyQueryHandler = historyQueryHandlerMock;
      south.directQuery = mock.fn(async (): Promise<null> => null);

      const baseItem = opcuaItems[0];
      const items = [{ ...baseItem, group: null, maxReadInterval: null }];

      await south['runTask']({ kind: 'items', scanModeId: testData.scanMode.list[0].id, items });

      assert.deepStrictEqual(historyQueryHandlerMock.mock.calls[0].arguments, [
        items,
        DateTime.fromISO(testData.constants.dates.FAKE_NOW)
          .minus(3600 * 1000)
          .toUTC()
          .toISO()!,
        testData.constants.dates.FAKE_NOW,
        { items, cancelled: false, abandoned: false }
      ]);
    });

    it('should log the group id/name in the error context when running a task for multiple items in a group', async () => {
      const historyQueryHandlerMock = mock.fn(async () => {
        throw new Error('history query error');
      });
      south.historyQueryHandler = historyQueryHandlerMock;
      const directQueryMock = mock.fn(async (): Promise<null> => {
        throw new Error('last point query error');
      });
      south.directQuery = directQueryMock;

      const group = buildGroup({ maxReadInterval: 3600 });
      const baseItem = opcuaItems[0];
      const items = [
        { ...baseItem, id: 'groupedItem1', group, settings: { ...baseItem.settings, mode: 'da' as const } },
        { ...baseItem, id: 'groupedItem2', group, settings: { ...baseItem.settings, mode: 'da' as const } }
      ];

      await south['runTask']({ kind: 'items', scanModeId: testData.scanMode.list[0].id, items });

      assert.ok(
        logger.error.mock.calls.some(
          c =>
            c.arguments[1] === 'Error when querying items with history capabilities: history query error' &&
            c.arguments[0].groupId === 'groupId1' &&
            c.arguments[0].groupName === 'group 1'
        )
      );
      assert.ok(
        logger.error.mock.calls.some(
          c =>
            c.arguments[1] === 'Error when querying items with direct access: last point query error' &&
            c.arguments[0].groupId === 'groupId1' &&
            c.arguments[0].groupName === 'group 1'
        )
      );
    });

    it('should run up to getMaxParallelRun() tasks concurrently and dispatch queued work as slots free up', async () => {
      south['getMaxParallelRun'] = () => 2;
      const resolvers: Array<() => void> = [];
      const runTaskMock = mock.fn(
        () =>
          new Promise<void>(resolve => {
            resolvers.push(resolve);
          })
      );
      south['runTask'] = runTaskMock;

      south.trigger(testData.scanMode.list[0]);
      south.trigger(testData.scanMode.list[1]);
      assert.strictEqual(runTaskMock.mock.calls.length, 2);
      assert.strictEqual(south['runningTasks'].size, 2);

      // A third scan mode's items queue up behind the two already in-flight tasks (both slots
      // taken). Routed through the connectorConfiguration setter (rather than mutating `.items`
      // directly) so the scan-mode-grouped cache trigger() reads from is rebuilt to include the
      // new item.
      const originalConfig = south.connectorConfiguration;
      const thirdScanMode = { ...testData.scanMode.list[0], id: 'thirdScanModeId' };
      south.connectorConfiguration = {
        ...originalConfig,
        items: [...originalConfig.items, { ...testData.south.list[2].items[0], id: 'thirdItem', scanMode: thirdScanMode }] as Array<
          SouthConnectorItemEntity<SouthOPCUAItemSettings>
        >
      };
      south.trigger(thirdScanMode);
      assert.strictEqual(runTaskMock.mock.calls.length, 2);
      assert.strictEqual(south['taskQueue'].length, 1);

      // Resolving one in-flight task frees its slot and the queued task starts immediately
      resolvers[0]();
      await flushPromises();
      assert.strictEqual(runTaskMock.mock.calls.length, 3);
      assert.strictEqual(south['taskQueue'].length, 0);

      resolvers[1]();
      resolvers[2]();
      await flushPromises();
    });

    it('should report the duration of the most recently started run when runs overlap', async () => {
      south.historyQueryHandler = mock.fn(async () => undefined);
      const resolvers: Array<() => void> = [];
      south.directQueryHandler = mock.fn(() => new Promise<void>(resolve => resolvers.push(resolve)));
      const runStartListener = mock.fn();
      const runEndListener = mock.fn();
      const runCompleteListener = mock.fn();
      south.metricsEvent.on('run-start', runStartListener);
      south.metricsEvent.on('run-end', runEndListener);
      south.metricsEvent.on('run-complete', runCompleteListener);
      const task = { kind: 'items' as const, scanModeId: testData.scanMode.list[0].id, items: opcuaItems };

      const run1 = south['runTask'](task);
      mock.timers.tick(1000);
      const run2 = south['runTask'](task);
      mock.timers.tick(500);
      resolvers[1]();
      await run2;
      mock.timers.tick(1000);
      // The first run ends after the second one: its duration must not replace the one of the second run
      resolvers[0]();
      await run1;
      mock.timers.tick(1000);
      const run3 = south['runTask'](task);
      mock.timers.tick(200);
      resolvers[2]();
      await run3;

      assert.deepStrictEqual(
        runStartListener.mock.calls.map(c => c.arguments[0]),
        [0, 1000, 3500].map(offset => ({
          lastRunStart: DateTime.fromISO(testData.constants.dates.FAKE_NOW).plus(offset).toUTC().toISO()
        }))
      );
      assert.deepStrictEqual(
        runEndListener.mock.calls.map(c => c.arguments[0]),
        [{ lastRunDuration: 500 }, { lastRunDuration: 200 }]
      );
      // Every run is complete, in the order they end
      assert.deepStrictEqual(
        runCompleteListener.mock.calls.map(c => c.arguments[0]),
        [
          { runDuration: 500, failed: false },
          { runDuration: 2500, failed: false },
          { runDuration: 200, failed: false }
        ]
      );
    });

    it('should report a run whose query failed', async () => {
      south.directQueryHandler = mock.fn(async () => {
        throw new Error('direct error');
      });
      south.historyQueryHandler = mock.fn(async () => undefined);
      const runCompleteListener = mock.fn();
      south.metricsEvent.on('run-complete', runCompleteListener);

      await south['runTask']({ kind: 'items' as const, scanModeId: testData.scanMode.list[0].id, items: opcuaItems });

      assert.deepStrictEqual(runCompleteListener.mock.calls[0].arguments[0], { runDuration: 0, failed: true });
    });

    it('should not dispatch queued tasks while stopping', () => {
      const runTaskMock = mock.fn(async () => undefined);
      south['runTask'] = runTaskMock;
      south['stopping'] = true;

      south['taskQueue'].push({ kind: 'items', scanModeId: 'scanModeId', items: [] });
      south['dispatch']();

      assert.strictEqual(runTaskMock.mock.calls.length, 0);
    });

    it('should clean up the queue and in-flight tasks when runTask() throws unexpectedly', async () => {
      const runError = new Error('unexpected metrics failure');
      mock.method(south.metricsEvent, 'emit', (event: string) => {
        if (event === 'run-start') throw runError;
      });

      south.trigger(testData.scanMode.list[0]);
      await flushPromises();

      assert.strictEqual(south['taskQueue'].length, 0);
      assert.strictEqual(south['runningTasks'].size, 0);
      assert.ok(
        logger.error.mock.calls.some(
          c => c.arguments[0].includes('Unhandled error in South task runner') && c.arguments[0].includes(runError.message)
        )
      );
    });

    it('should properly stop', async () => {
      await south.stop();
      assert.ok(
        logger.debug.mock.calls.some(
          c => c.arguments[0] === `Stopping South "${testData.south.list[2].name}" (${testData.south.list[2].id})...`
        )
      );
      assert.ok(logger.info.mock.calls.some(c => c.arguments[0] === `South connector "${testData.south.list[2].name}" stopped`));
    });

    it('should properly stop with running task', async () => {
      const promise = new Promise<void>(resolve => {
        setTimeout(resolve, 1000);
      });
      south.historyQueryHandler = mock.fn(async () => promise);
      south.directQuery = mock.fn(async (): Promise<null> => null);
      const disconnectMock = mock.fn(async (): Promise<void> => undefined);
      south.disconnect = disconnectMock;

      south.trigger(testData.scanMode.list[0]);

      south.stop();
      assert.ok(
        logger.debug.mock.calls.some(
          c => c.arguments[0] === `Stopping South "${testData.south.list[2].name}" (${testData.south.list[2].id})...`
        )
      );
      assert.ok(logger.debug.mock.calls.some(c => c.arguments[0] === 'Waiting for 1 South task(s) to finish'));
      assert.strictEqual(disconnectMock.mock.calls.length, 0);
      mock.timers.tick(1000);
      await flushPromises();
      assert.strictEqual(disconnectMock.mock.calls.length, 1);
    });

    it('should add values', async () => {
      await south.addContent({ type: 'record-list', content: [] }, testData.constants.dates.DATE_1, []);
      assert.strictEqual(logger.debug.mock.calls.length, 1);
      assert.strictEqual(addContentCallback.mock.calls.length, 0);
      assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 0);

      const values = [{}, {}] as Array<OIBusPointRecord>;
      await south.addContent({ type: 'record-list', content: values }, testData.constants.dates.DATE_1, testData.south.list[2].items);
      assert.ok(logger.debug.mock.calls.some(c => c.arguments[0] === `Add 2 records to cache from South "${testData.south.list[2].name}"`));
      assert.strictEqual(addContentCallback.mock.calls.length, 1);
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments, [
        testData.south.list[2].id,
        { type: 'record-list', content: values },
        testData.constants.dates.DATE_1,
        testData.south.list[2].items,
        null,
        null
      ]);
    });

    it('should report the newest timestamp of the records added', async () => {
      const addValuesListener = mock.fn();
      south.metricsEvent.on('add-values', addValuesListener);
      const values: Array<OIBusRecord> = [
        { pointId: 'a', timestamp: '2021-01-01T10:00:00.000Z', value: 1 },
        { pointId: 'b', timestamp: '2021-01-01T12:00:00.000Z', value: 2 },
        { pointId: 'c', timestamp: '2021-01-01T11:00:00.000Z', value: 3 }
      ];

      await south.addContent({ type: 'record-list', content: values }, testData.constants.dates.DATE_1, testData.south.list[2].items);
      await south.addContent(
        { type: 'record-list', content: [{ col: 1 }, { timestamp: 'not a date' }] },
        testData.constants.dates.DATE_1,
        testData.south.list[2].items
      );

      // With UTC offsets, the timestamps are compared as instants, not as text
      await south.addContent(
        {
          type: 'record-list',
          content: [
            { pointId: 'a', timestamp: '2021-01-01T12:00:00.000+02:00', value: 1 },
            { pointId: 'b', timestamp: '2021-01-01T11:00:00.000Z', value: 2 },
            { pointId: 'c', timestamp: 'not a date', value: 3 }
          ]
        },
        testData.constants.dates.DATE_1,
        testData.south.list[2].items
      );

      assert.deepStrictEqual(
        addValuesListener.mock.calls.map(c => c.arguments[0].newestValueTimestamp),
        ['2021-01-01T12:00:00.000Z', null, '2021-01-01T11:00:00.000Z']
      );
    });

    it('should forward the current history query interval bounds when adding values', async () => {
      const interval = { start: '2020-01-01T00:00:00.000Z', end: '2020-01-02T00:00:00.000Z' };
      const values = [{}] as Array<OIBusPointRecord>;
      await south['runContext'].run({ items: [], cancelled: false, abandoned: false, interval }, () =>
        south.addContent({ type: 'record-list', content: values }, testData.constants.dates.DATE_1, testData.south.list[2].items)
      );

      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments, [
        testData.south.list[2].id,
        { type: 'record-list', content: values },
        testData.constants.dates.DATE_1,
        testData.south.list[2].items,
        interval.start,
        interval.end
      ]);
    });

    it('should forward the current history query interval bounds when adding records', async () => {
      const interval = { start: '2020-01-01T00:00:00.000Z', end: '2020-01-02T00:00:00.000Z' };
      const records = [{ col: 1 }] as Array<OIBusRecord>;
      await south['runContext'].run({ items: [], cancelled: false, abandoned: false, interval }, () =>
        south.addContent({ type: 'record-list', content: records }, testData.constants.dates.DATE_1, testData.south.list[2].items)
      );

      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments, [
        testData.south.list[2].id,
        { type: 'record-list', content: records },
        testData.constants.dates.DATE_1,
        testData.south.list[2].items,
        interval.start,
        interval.end
      ]);
    });

    it('should add records', async () => {
      await south.addContent({ type: 'record-list', content: [] }, testData.constants.dates.DATE_1, []);
      assert.strictEqual(addContentCallback.mock.calls.length, 0);

      const records = [{ col: 1 }, { col: 2 }] as Array<OIBusRecord>;
      await south.addContent({ type: 'record-list', content: records }, testData.constants.dates.DATE_1, testData.south.list[2].items);
      assert.ok(logger.debug.mock.calls.some(c => c.arguments[0] === `Add 2 records to cache from South "${testData.south.list[2].name}"`));
      assert.strictEqual(addContentCallback.mock.calls.length, 1);
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments, [
        testData.south.list[2].id,
        { type: 'record-list', content: records },
        testData.constants.dates.DATE_1,
        testData.south.list[2].items,
        null,
        null
      ]);
    });

    it('should resolve without calling the engine callback for an unknown content type', async () => {
      await south.addContent(
        { type: 'unknown-type' } as unknown as OIBusContent,
        testData.constants.dates.DATE_1,
        testData.south.list[2].items
      );
      assert.strictEqual(addContentCallback.mock.calls.length, 0);
    });

    it('should add file', async () => {
      await south.addContent({ type: 'file', filePath: 'file.csv' }, testData.constants.dates.DATE_1, testData.south.list[2].items);
      assert.ok(
        logger.debug.mock.calls.some(c => c.arguments[0] === `Add file "file.csv" to cache from South "${testData.south.list[2].name}"`)
      );
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments, [
        testData.south.list[2].id,
        { type: 'file', filePath: 'file.csv' },
        testData.constants.dates.DATE_1,
        testData.south.list[2].items,
        null,
        null
      ]);
    });

    it('should report the name of a file added with its name as the last file retrieved', async () => {
      const addFileListener = mock.fn();
      south.metricsEvent.on('add-file', addFileListener);

      await south.addContent(
        { type: 'file', filePath: '/cache/tmp/random-id-report.pdf', filename: 'report.pdf' },
        testData.constants.dates.DATE_1,
        testData.south.list[2].items
      );
      assert.deepStrictEqual(addFileListener.mock.calls[0].arguments, [{ lastFileRetrieved: 'report.pdf' }]);

      await south.addContent(
        { type: 'file', filePath: '/cache/tmp/file.csv' },
        testData.constants.dates.DATE_1,
        testData.south.list[2].items
      );
      assert.deepStrictEqual(addFileListener.mock.calls[1].arguments, [{ lastFileRetrieved: 'file.csv' }]);
    });

    it('should forward the current history query interval bounds when adding a file', async () => {
      const interval = { start: '2020-01-01T00:00:00.000Z', end: '2020-01-02T00:00:00.000Z' };
      await south['runContext'].run({ items: [], cancelled: false, abandoned: false, interval }, () =>
        south.addContent({ type: 'file', filePath: 'file.csv' }, testData.constants.dates.DATE_1, testData.south.list[2].items)
      );

      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments, [
        testData.south.list[2].id,
        { type: 'file', filePath: 'file.csv' },
        testData.constants.dates.DATE_1,
        testData.south.list[2].items,
        interval.start,
        interval.end
      ]);
    });

    it('should add any content', async () => {
      const addValuesListener = mock.fn();
      south.metricsEvent.on('add-values', addValuesListener);

      await south.addContent({ type: 'file', content: 'file.csv' }, testData.constants.dates.DATE_1, []);
      assert.ok(
        logger.debug.mock.calls.some(c => c.arguments[0] === `Add 8 bytes of content to cache from South "${testData.south.list[2].name}"`)
      );
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments, [
        testData.south.list[2].id,
        { type: 'file', content: 'file.csv' },
        testData.constants.dates.DATE_1,
        [],
        null,
        null
      ]);
      // a file held in memory is one opaque payload: counts as 1 value (not its byte length), no time value
      assert.strictEqual(addValuesListener.mock.calls.length, 1);
      assert.deepStrictEqual(addValuesListener.mock.calls[0].arguments[0], {
        numberOfValuesRetrieved: 1,
        lastValueRetrieved: null,
        newestValueTimestamp: null
      });
    });

    describe('with tasks which do not end', () => {
      const nbSaved = () =>
        southCacheRepository.saveItemLastValue.mock.calls.length + southCacheRepository.saveGroupLastValue.mock.calls.length;
      const stillRunningWarnings = () =>
        logger.warn.mock.calls.map(c => String(c.arguments[0])).filter(message => message.includes('task(s) still running after'));
      const content: OIBusContent = { type: 'record-list', content: [{ pointId: 'p', timestamp: '', value: 1 }] };
      let endQueries: Array<(value: unknown) => void>;
      let stopped: boolean;
      let historyQuery: Mock<SouthOPCUAClass['historyQuery']>;
      let disconnect: Mock<SouthOPCUAClass['disconnect']>;

      beforeEach(() => {
        // Not one of the types which save the last cached value of each item instead of the last value of the query
        south['connector'] = { ...south['connector'], type: 'oianalytics' };
        endQueries = [];
        stopped = false;
        south.directQuery = mock.fn(() => new Promise<null>(resolve => endQueries.push(resolve as (value: unknown) => void)));
        historyQuery = mock.method(south, 'historyQuery', async () => ({ trackedInstant: null, value: null }));
        disconnect = mock.method(south, 'disconnect', async () => undefined);
        south.filterDirectItems = items => items;
      });

      const stop = () => south.stop().then(() => (stopped = true));
      const wait = async (seconds: number) => {
        mock.timers.tick(seconds * 1000);
        await flushPromises();
      };

      const triggerAndStop = async () => {
        south.trigger(testData.scanMode.list[0]);
        await flushPromises();
        const stopping = stop();
        await wait(10);
        await stopping;
      };
      const useRealDisconnect = () => Reflect.deleteProperty(south, 'disconnect');
      // disconnect() is mocked: it is the one which clears the status of the items
      const restart = async () => {
        south['itemStatus'].clear();
        await south.start();
      };

      it('should stop without them and query their items again once they have ended', async () => {
        const runEnd = mock.fn();
        south.metricsEvent.on('run-end', runEnd);
        south.trigger(testData.scanMode.list[0]);
        await flushPromises();
        const items = south.connectorConfiguration.items.filter(item => south['itemStatus'].get(item.id) === 'running');
        const stopping = stop();
        await wait(9.9);
        assert.strictEqual(stopped, false);
        await wait(0.1);
        await stopping;
        assert.strictEqual(stillRunningWarnings().length, 1);
        assert.ok(items.length > 0 && items.every(item => stillRunningWarnings()[0].includes(`"${item.name}"`)));

        // Started again: the same data must not be retrieved by two tasks at the same time
        await restart();
        const nbDisconnections = disconnect.mock.calls.length;
        south.trigger(testData.scanMode.list[0]);
        await flushPromises();
        assert.strictEqual(endQueries.length, 1);

        // What it has retrieved is sent: its last value is saved, for the next query to go on from it
        endQueries[0]({ value: 'late' });
        await flushPromises();
        assert.strictEqual(nbSaved(), 1);
        assert.strictEqual(runEnd.mock.calls.length, 0);
        assert.strictEqual(disconnect.mock.calls.length, nbDisconnections);

        south.trigger(testData.scanMode.list[0]);
        await flushPromises();
        assert.strictEqual(endQueries.length, 2);
        endQueries[1]({ value: 'new' });
        await flushPromises();
        assert.strictEqual(nbSaved(), 2);
        assert.strictEqual(runEnd.mock.calls.length, 1);
        assert.strictEqual(south['runningTasks'].size, 0);
      });

      it('should query their items again without them after 5 minutes', async () => {
        await triggerAndStop();
        await restart();
        await wait(299);
        south.trigger(testData.scanMode.list[0]);
        assert.strictEqual(endQueries.length, 1);
        await wait(1);
        south.trigger(testData.scanMode.list[0]);
        await flushPromises();
        assert.strictEqual(endQueries.length, 2);
        assert.ok(logger.warn.mock.calls.some(c => String(c.arguments[1]).includes('has not ended 5 minutes after')));

        endQueries[0]({ value: 'late' });
        await flushPromises();
        assert.strictEqual(nbSaved(), 0);
        assert.strictEqual(south['runningTasks'].size, 1);
        endQueries[1]({ value: 'new' });
        await flushPromises();
        assert.strictEqual(nbSaved(), 1);
      });

      it('should ignore what they retrieve once the connector is deleted', async () => {
        south.directQuery = mock.fn(async queriedItems => {
          await new Promise(resolve => endQueries.push(resolve));
          await south.addContent(content, testData.constants.dates.FAKE_NOW, queriedItems);
          return { pointId: 'p', timestamp: '', value: 1 };
        });
        await triggerAndStop();
        south.markAsDeleted();
        addContentCallback.mock.resetCalls();
        endQueries[0](null);
        await flushPromises();
        assert.strictEqual(addContentCallback.mock.calls.length, 0);
        assert.strictEqual(nbSaved(), 0);
      });

      it('should not save their last value once the cache is reset', async () => {
        await triggerAndStop();
        await south.resetCache();
        endQueries[0]({ value: 'late' });
        await flushPromises();
        assert.strictEqual(nbSaved(), 0);
      });

      it('should save the last cached values of the items, until the cache is reset', async () => {
        const savedValues = southCacheRepository.saveItemsLastValues.mock;
        southCacheRepository.getItemsLastValues.mock.mockImplementation(() => new Map());
        south.directQuery = mock.fn(async queriedItems => {
          await new Promise(resolve => endQueries.push(resolve));
          const extract = (item: SouthConnectorItemEntity<SouthOPCUAItemSettings>) => ({ item, value: 1, timestamp: '' });
          assert.deepStrictEqual(south['applyCachingStrategy'](queriedItems, extract), queriedItems);
          return null;
        });
        await triggerAndStop();
        endQueries[0](null);
        await flushPromises();
        assert.strictEqual(savedValues.calls.length, 1);

        await restart();
        await triggerAndStop();
        await south.resetCache();
        endQueries[1](null);
        await flushPromises();
        assert.strictEqual(savedValues.calls.length, 1);
      });

      it('should always wait for an operation which must not be interrupted', async () => {
        let endOperation!: () => void;
        const query = async (): Promise<OIBusPointRecord> => {
          await south['finishBeforeStop'](() => new Promise<void>(resolve => (endOperation = resolve)));
          return { pointId: 'p', timestamp: '', value: 1 };
        };
        south.directQuery = mock.fn(query);
        south.trigger(testData.scanMode.list[0]);
        await flushPromises();
        const stopping = stop();
        for (let i = 0; i < 10; i++) {
          await wait(10);
        }
        assert.strictEqual(stopped, false);
        endOperation();
        await flushPromises();
        await stopping;
        assert.strictEqual(stillRunningWarnings().length, 0);
        assert.strictEqual(nbSaved(), 1);

        // Outside of a task, there is nothing to wait for
        const direct = query();
        endOperation();
        await direct;
      });

      it('should not log the failure of an abandoned task as an error, nor count it in the metrics', async () => {
        const runComplete = mock.fn();
        south.metricsEvent.on('run-complete', runComplete);
        let fail!: (error: Error) => void;
        south.directQuery = mock.fn(() => new Promise<null>((_resolve, reject) => (fail = reject)));
        south.trigger(testData.scanMode.list[0]);
        const stopping = stop();
        await wait(10);
        await stopping;
        fail(new Error('connection closed'));
        await flushPromises();
        assert.strictEqual(logger.error.mock.calls.length, 0);
        assert.strictEqual(runComplete.mock.calls.length, 0);
      });

      it('should close again a stopped connector, whose task may have connected again when failing', async () => {
        south.trigger(testData.scanMode.list[0]);
        const stopping = stop();
        await wait(10);
        await stopping;
        const disconnectMock = mock.fn(async () => {
          throw new Error('already closed');
        });
        south.disconnect = disconnectMock;
        endQueries[0](null);
        await flushPromises();
        assert.strictEqual(disconnectMock.mock.calls.length, 1);
        assert.strictEqual(logger.error.mock.calls.length, 0);
      });

      it('should not report the disconnection of a stopped connector as a lost connection', async () => {
        useRealDisconnect();
        const disconnectListener = mock.fn();
        south.metricsEvent.on('disconnect', disconnectListener);
        await triggerAndStop();
        endQueries[0](null);
        await flushPromises();
        assert.deepStrictEqual(
          disconnectListener.mock.calls.map(c => c.arguments[0]),
          [{ expected: true }, { expected: true }]
        );
      });

      it('should stop without a workflow, and not run it again until it has ended', async () => {
        useRealDisconnect();
        let endWorkflow!: () => void;
        let abandoned: boolean | undefined;
        const firstRun = south.enqueueWorkflowRun('workflowId1', async () => {
          await new Promise<void>(resolve => (endWorkflow = resolve));
          abandoned = south['isRunAbandoned']();
          return 'late';
        });
        const stopping = stop();
        await wait(10);
        await stopping;
        assert.match(stillRunningWarnings()[0], /Items: workflow "workflowId1"$/);

        await restart();
        const run = async () => 'new';
        assert.strictEqual(south.enqueueWorkflowRun('workflowId1', run), null);
        // The other tasks do not wait for it
        assert.strictEqual(await south.enqueueWorkflowRun('workflowId2', run), 'new');

        endWorkflow();
        assert.strictEqual(await firstRun, 'late');
        assert.strictEqual(abandoned, true);
        await flushPromises();
        assert.strictEqual(await south.enqueueWorkflowRun('workflowId1', run), 'new');
      });

      it('should run a workflow again without waiting for the previous one after 5 minutes', async () => {
        useRealDisconnect();
        south.enqueueWorkflowRun('workflowId1', () => new Promise<void>(() => undefined));
        const stopping = stop();
        await wait(10);
        await stopping;
        await wait(300);
        assert.strictEqual(await south.enqueueWorkflowRun('workflowId1', async () => 'new'), 'new');
        assert.ok(logger.warn.mock.calls.some(c => String(c.arguments[1]).includes('its workflow can run again without waiting for it')));
      });

      it('should keep the connection of a workflow running on a stopped connector when a previous task ends', async () => {
        await triggerAndStop();
        let endWorkflow!: () => void;
        south.enqueueWorkflowRun('workflowId1', () => new Promise<void>(resolve => (endWorkflow = resolve)));
        const nbDisconnections = disconnect.mock.calls.length;
        endQueries[0](null);
        await flushPromises();
        assert.strictEqual(disconnect.mock.calls.length, nbDisconnections);
        endWorkflow();
        await flushPromises();
      });

      it('should warn once when stopped twice at the same time', async () => {
        south.trigger(testData.scanMode.list[0]);
        const stopping = Promise.all([stop(), stop()]);
        await wait(10);
        await stopping;
        assert.strictEqual(stillRunningWarnings().length, 1);
      });

      it('should save the last value of a task ending in time, without starting its history query', async () => {
        south.trigger(testData.scanMode.list[0]);
        const stopping = stop();
        await wait(5);
        endQueries[0]({ value: 'in time' });
        await stopping;
        assert.strictEqual(nbSaved(), 1);
        assert.strictEqual(stillRunningWarnings().length, 0);
        assert.strictEqual(historyQuery.mock.calls.length, 0);
      });

      it('should give more time to a task which still adds contents, up to a limit', async () => {
        let addNext!: () => void;
        south.directQuery = mock.fn(async queriedItems => {
          for (let i = 0; i < 7; i++) {
            await new Promise<void>(resolve => (addNext = resolve));
            await south.addContent(content, testData.constants.dates.FAKE_NOW, queriedItems);
          }
          return { pointId: 'p', timestamp: '', value: 1 };
        });
        south.trigger(testData.scanMode.list[0]);
        await flushPromises();
        const stopping = stop();
        for (let i = 0; i < 6; i++) {
          assert.strictEqual(stopped, false);
          addNext();
          await flushPromises();
          await wait(10);
        }
        await stopping;
        assert.ok(stillRunningWarnings()[0].includes('after 60 s'));

        // Its source may have removed what it retrieved: the content is still added
        addContentCallback.mock.resetCalls();
        addNext();
        await flushPromises();
        assert.strictEqual(addContentCallback.mock.calls.length, 1);
      });

      it('should not wait longer because of the contents of other items', async () => {
        south.trigger(testData.scanMode.list[0]);
        const stopping = stop();
        const subscribed = { ...south.connectorConfiguration.items[0], id: 'subscribed' };
        await south.addContent(content, testData.constants.dates.FAKE_NOW, [subscribed]);
        await wait(10);
        await stopping;
        assert.strictEqual(stillRunningWarnings().length, 1);
      });

      it('should log a limited number of items', async () => {
        const items = Array.from({ length: 12 }, (_, i) => ({ ...south.connectorConfiguration.items[0], id: `id${i}`, name: `item${i}` }));
        utilsExports.generateIntervals = mock.fn(() => [{ start: '2020-01-01T00:00:00.000Z', end: '2020-02-01T00:00:00.000Z' }]);
        south.historyQuery = mock.fn(() => new Promise<{ trackedInstant: null; value: null }>(() => undefined));
        south.historyQueryHandler(items, '2020-01-01T00:00:00.000Z', '2020-02-01T00:00:00.000Z');
        const stopping = stop();
        await wait(10);
        await stopping;
        assert.ok(stillRunningWarnings()[0].includes('"item9" and 2 more'));
        assert.ok(!stillRunningWarnings()[0].includes('"item10"'));
      });
    });

    it('should manage history query with several intervals when stopping', async () => {
      const intervals = [
        { start: '2020-02-02T02:02:02.222Z', end: '2021-02-02T02:02:02.222Z' },
        { start: '2021-02-02T02:02:02.222Z', end: '2022-02-02T02:02:02.222Z' },
        { start: '2022-02-02T02:02:02.222Z', end: '2023-02-02T02:02:02.222Z' }
      ];
      utilsExports.generateIntervals = mock.fn(() => intervals);

      const historyQueryMock = mock.fn(
        () =>
          new Promise<{ trackedInstant: Instant | null; value: unknown | null }>(resolve => {
            setTimeout(() => {
              resolve({ trackedInstant: '2021-02-02T02:02:02.222Z', value: null });
            }, 1000);
          })
      );
      south.historyQuery = historyQueryMock;
      south.disconnect = mock.fn(
        () =>
          new Promise<void>(resolve => {
            setTimeout(() => {
              resolve();
            }, 1000);
          })
      );

      const intervalListener = mock.fn();
      south.metricsEvent.on('history-query-interval', intervalListener);

      south.historyQueryHandler(opcuaItems, '2020-02-02T02:02:02.222Z', '2023-02-02T02:02:02.222Z');
      south.stop();

      mock.timers.tick(10000);

      await flushPromises();

      assert.ok(
        logger.debug.mock.calls.some(
          c =>
            c.arguments[0] ===
            `Connector is stopping. Exiting history query at interval 0: [2020-02-02T02:02:02.222Z, 2021-02-02T02:02:02.222Z]`
        )
      );
      assert.strictEqual(historyQueryMock.mock.calls.length, 1);

      // This is a batched (non-single-items) connector, so no item context is attached
      assert.strictEqual(intervalListener.mock.calls.length, 1);
      assert.deepStrictEqual(intervalListener.mock.calls[0].arguments[0], {
        currentIntervalStart: intervals[0].start,
        currentIntervalEnd: intervals[0].end,
        currentIntervalNumber: 1,
        numberOfIntervals: intervals.length
      });
    });

    it('should tag content added during historyQuery with the queried interval bounds', async () => {
      const intervals = [{ start: '2020-02-02T02:02:02.222Z', end: '2021-02-02T02:02:02.222Z' }];
      utilsExports.generateIntervals = mock.fn(() => intervals);

      south.historyQuery = mock.fn(
        async (
          items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>
        ): Promise<{ trackedInstant: Instant | null; value: null }> => {
          await south.addContent({ type: 'file', content: 'x' }, '2020-02-02T02:02:02.222Z', items);
          return { trackedInstant: null, value: null };
        }
      );

      await south.historyQueryHandler(opcuaItems, '2020-02-02T02:02:02.222Z', '2023-02-02T02:02:02.222Z');

      assert.strictEqual(addContentCallback.mock.calls.length, 1);
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments.slice(-2), [
        '2020-02-02T02:02:02.222Z',
        '2021-02-02T02:02:02.222Z'
      ]);
    });

    it('should not tag content added outside of a historyQuery window (direct call) with any interval', async () => {
      await south.addContent({ type: 'file', content: 'x' }, '2020-02-02T02:02:02.222Z', []);

      assert.strictEqual(addContentCallback.mock.calls.length, 1);
      assert.deepStrictEqual(addContentCallback.mock.calls[0].arguments.slice(-2), [null, null]);
    });

    it('should use the history settings of the group of an item', async () => {
      const group = buildGroup({ id: 'group1', name: 'Group 1', maxReadInterval: 1800, readDelay: 100, startTimeOffset: 50 });
      const itemsWithGroup = [
        {
          ...opcuaItems[0],
          group
        }
      ];

      utilsExports.generateIntervals = mock.fn(() => []);

      await south.historyQueryHandler(itemsWithGroup, '2020-02-02T02:02:02.222Z', '2023-02-02T02:02:02.222Z');

      assert.strictEqual(utilsExports.generateIntervals.mock.calls.length, 1);
      // startTime (2020-02-02T02:02:02.222Z) + group.startTimeOffset (50ms)
      assert.strictEqual(utilsExports.generateIntervals.mock.calls[0].arguments[0], '2020-02-02T02:02:02.272Z');
      assert.strictEqual(utilsExports.generateIntervals.mock.calls[0].arguments[1], '2023-02-02T02:02:02.222Z');
      assert.strictEqual(utilsExports.generateIntervals.mock.calls[0].arguments[2], 1800);
      assert.strictEqual(utilsExports.generateIntervals.mock.calls[0].arguments[3], 'oldest');
    });

    it('should look up and save the shared group cache row (not a per-item row) for a synced group on a batching connector', async () => {
      const group = buildGroup({ id: 'group1', name: 'Group 1', maxReadInterval: 1800, readDelay: 0 });
      const itemA = {
        ...opcuaItems[0],
        group
      };
      const itemB = {
        ...opcuaItems[1],
        group
      };
      const interval = { start: '2020-02-02T02:02:02.222Z', end: '2021-02-02T02:02:02.222Z' };
      utilsExports.generateIntervals = mock.fn(() => [interval]);
      south.historyQuery = mock.fn(async () => ({ trackedInstant: '2021-02-02T02:02:02.222Z', value: null }));

      await south.historyQueryHandler([itemA, itemB], '2020-02-02T02:02:02.222Z', '2023-02-02T02:02:02.222Z');

      assert.strictEqual(southCacheRepository.getItemLastValue.mock.calls.length, 0);
      assert.deepStrictEqual(southCacheRepository.getGroupLastValue.mock.calls[0].arguments, [south.connectorConfiguration.id, group.id]);
      assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 0);
      const saveCalls = southCacheRepository.saveGroupLastValue.mock.calls;
      assert.strictEqual(saveCalls.length, 1);
      assert.strictEqual(saveCalls[0].arguments[0], south.connectorConfiguration.id);
      assert.strictEqual(saveCalls[0].arguments[1], group.id);
      assert.strictEqual((saveCalls[0].arguments[2] as { trackedInstant: string }).trackedInstant, '2021-02-02T02:02:02.222Z');
    });

    it('should skip the legacy group/item cache write entirely for an IoT-family connector via directQueryHandler', async () => {
      // south.connector.type here is 'opcua' (IoT-family, see testData.south.list[2]) — these
      // connectors persist their own per-item caching-strategy state directly inside directQuery()
      // via southCacheRepository.saveItemsLastValues(), gated by each item's cachingStrategy. The
      // legacy write below (saveGroupLastValue/saveItemLastValue, used by non-IoT direct-query
      // connectors to show a raw "last value" in the UI) would just clobber that dedicated state
      // with an unrelated single value, so directQueryHandler must skip it for these types.
      const group = buildGroup({ id: 'group2', name: 'Group 2' });
      const itemA = {
        ...opcuaItems[0],
        group
      };
      const itemB = {
        ...opcuaItems[1],
        group
      };
      south.directQuery = mock.fn(async () => ({ pointId: 'p', timestamp: '2024-01-01T00:00:00.000Z', value: '1' }));

      await south.directQueryHandler([itemA, itemB]);

      assert.strictEqual(southCacheRepository.saveGroupLastValue.mock.calls.length, 0);
      assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 0);
    });

    it('should update subscriptions', async () => {
      // Routed through the setter (rather than mutating `.items` directly) so the scan-mode-grouped
      // cache updateSubscriptions() reads from is rebuilt to reflect the new item list.
      south.connectorConfiguration = {
        ...south.connectorConfiguration,
        items: south.connectorConfiguration.items.map(item => ({
          ...item,
          scanMode: { ...item.scanMode!, id: 'subscription' }
        }))
      };
      south['subscribedItems'] = [south.connectorConfiguration.items[0]];
      south.unsubscribe = mock.fn(async (): Promise<void> => undefined);
      south.subscribe = mock.fn(async () => []);
      await south.updateSubscriptions();
      assert.ok(logger.trace.mock.calls.some(c => c.arguments[0] === 'Subscribing to 3 new items'));

      south.connectorConfiguration = { ...south.connectorConfiguration, items: [] };

      await south.updateSubscriptions();

      assert.ok(logger.trace.mock.calls.some(c => c.arguments[0] === 'Unsubscribing from 4 items'));
      assert.strictEqual(logger.error.mock.calls.length, 0);
    });

    it('should update subscriptions and log error', async () => {
      // Routed through the setter (rather than mutating `.items` directly) so the scan-mode-grouped
      // cache updateSubscriptions() reads from is rebuilt to reflect the new item list.
      const subscriptionItem = buildOpcuaItem({ scanMode: testData.scanMode.list[2] });
      south.connectorConfiguration = { ...south.connectorConfiguration, items: [subscriptionItem, subscriptionItem] };
      let unsubscribeCallCount = 0;
      south.unsubscribe = mock.fn(async (): Promise<void> => {
        unsubscribeCallCount++;
        if (unsubscribeCallCount === 1) throw new Error('unsubscribe error');
      });
      let subscribeCallCount = 0;
      south.subscribe = mock.fn(async () => {
        subscribeCallCount++;
        if (subscribeCallCount === 1) throw new Error('subscribe error');
        return [];
      });
      await south.updateSubscriptions();
      assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'Error when subscribing to new items: subscribe error'));
      await south.updateSubscriptions();
      south.connectorConfiguration = { ...south.connectorConfiguration, items: [] };

      await south.updateSubscriptions();
      assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'Error when unsubscribing from items: unsubscribe error'));
    });

    describe('when the items are reloaded', () => {
      let subscribe: Mock<SouthOPCUAClass['subscribe']>;
      let unsubscribe: Mock<SouthOPCUAClass['unsubscribe']>;
      let item: SouthConnectorItemEntity<SouthOPCUAItemSettings>;
      let otherItem: SouthConnectorItemEntity<SouthOPCUAItemSettings>;

      // As the engine does: the items are read again from the repository, so none of them is the same object
      const reloadItems = async (items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>) => {
        south.connectorConfiguration = { ...south.connectorConfiguration, items: structuredClone(items) };
        await south.updateSubscriptions();
      };
      const withNodeId = (nodeId: string): SouthConnectorItemEntity<SouthOPCUAItemSettings> => ({
        ...item,
        settings: { ...item.settings, nodeId }
      });

      beforeEach(async () => {
        item = buildOpcuaItem({ id: 'edited', name: 'edited', scanMode: testData.scanMode.list[2] });
        otherItem = buildOpcuaItem({ id: 'other', name: 'other', scanMode: testData.scanMode.list[2] });
        south['subscribedItems'] = [];
        south.subscribe = mock.fn(async () => []);
        south.unsubscribe = mock.fn(async (): Promise<void> => undefined);
        await reloadItems([item, otherItem]);
        subscribe = mock.fn(async () => []);
        unsubscribe = mock.fn(async (): Promise<void> => undefined);
        south.subscribe = subscribe;
        south.unsubscribe = unsubscribe;
      });

      it('should unsubscribe the previous item and subscribe the new one when its settings changed', async () => {
        const order: Array<string> = [];
        unsubscribe.mock.mockImplementation(async () => void order.push('unsubscribe'));
        subscribe.mock.mockImplementation(async () => {
          order.push('subscribe');
          return [];
        });
        const editedItem = withNodeId('ns=3;s=Edited');

        await reloadItems([editedItem, otherItem]);

        assert.deepStrictEqual(
          unsubscribe.mock.calls.map(call => call.arguments),
          [[[item]]]
        );
        assert.deepStrictEqual(
          subscribe.mock.calls.map(call => call.arguments),
          [[[editedItem]]]
        );
        assert.deepStrictEqual(order, ['unsubscribe', 'subscribe']);

        // The new item is now the subscribed one
        await reloadItems([otherItem]);
        assert.deepStrictEqual(unsubscribe.mock.calls[1].arguments, [[editedItem]]);
        assert.strictEqual(subscribe.mock.calls.length, 1);
      });

      it('should not subscribe again an item whose settings did not change', async () => {
        await reloadItems([{ ...item, name: 'renamed', description: 'new description' }, otherItem]);

        assert.strictEqual(unsubscribe.mock.calls.length, 0);
        assert.strictEqual(subscribe.mock.calls.length, 0);
      });

      it('should keep the previous item to unsubscribe it later when it could not be unsubscribed', async () => {
        const editedItem = withNodeId('ns=3;s=Edited');
        unsubscribe.mock.mockImplementationOnce(async () => {
          throw new Error('unsubscribe error');
        });

        await reloadItems([editedItem, otherItem]);
        assert.ok(logger.error.mock.calls.some(c => c.arguments[0] === 'Error when unsubscribing from items: unsubscribe error'));
        assert.strictEqual(subscribe.mock.calls.length, 0);

        await reloadItems([editedItem, otherItem]);
        assert.deepStrictEqual(unsubscribe.mock.calls[1].arguments, [[item]]);
        assert.deepStrictEqual(subscribe.mock.calls[0].arguments, [[editedItem]]);
      });
    });

    describe('when updates of the subscriptions fail or overlap', () => {
      const item = buildOpcuaItem({ id: 'edited', name: 'edited', scanMode: testData.scanMode.list[2] });
      const otherItem = buildOpcuaItem({ id: 'other', name: 'other', scanMode: testData.scanMode.list[2] });
      const withNodeId = (nodeId: string) => ({ ...item, settings: { ...item.settings, nodeId } });
      let subscribe: Mock<SouthOPCUAClass['subscribe']>;
      let unsubscribe: Mock<SouthOPCUAClass['unsubscribe']>;

      const reloadItems = (items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>) => {
        south.connectorConfiguration = { ...south.connectorConfiguration, items };
        return south.updateSubscriptions();
      };
      /** The items given to each call, with their node */
      const calls = (method: { mock: { calls: Array<{ arguments: Array<unknown> }> } }) =>
        method.mock.calls.map(call =>
          (call.arguments[0] as Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>).map(({ id, settings }) =>
            [id, settings.nodeId].filter(Boolean).join(' ')
          )
        );
      // The connection of the base class only: the one of the OPC UA connector would open a session
      const connect = (): Promise<void> => Object.getPrototypeOf(SouthOPCUA.prototype).connect.call(south);
      const disconnect = (): Promise<void> => Object.getPrototypeOf(SouthOPCUA.prototype).disconnect.call(south);

      beforeEach(async () => {
        subscribe = mock.fn(async () => []);
        unsubscribe = mock.fn(async (): Promise<void> => undefined);
        south.subscribe = subscribe;
        south.unsubscribe = unsubscribe;
        await connect();
      });

      afterEach(async () => {
        await disconnect();
      });

      it('should run the updates one after the other, with the last configured items', async () => {
        await reloadItems([withNodeId('first')]);
        let answer!: () => void;
        unsubscribe.mock.mockImplementationOnce(() => new Promise<void>(resolve => (answer = resolve)));

        const firstUpdate = reloadItems([withNodeId('second')]);
        await flushPromises();
        const secondUpdate = reloadItems([withNodeId('third')]);
        await flushPromises();
        assert.deepStrictEqual(calls(unsubscribe), [['edited first']]);
        answer();
        await Promise.all([firstUpdate, secondUpdate]);

        assert.deepStrictEqual(calls(unsubscribe), [['edited first'], ['edited second']]);
        assert.deepStrictEqual(calls(subscribe), [['edited first'], ['edited second'], ['edited third']]);
      });

      it('should leave the subscriptions to the next connection when disconnected during an update', async () => {
        await reloadItems([withNodeId('first'), otherItem]);
        let answer!: () => void;
        unsubscribe.mock.mockImplementationOnce(() => new Promise<void>(resolve => (answer = resolve)));
        const interruptedUpdate = reloadItems([withNodeId('second'), otherItem]);
        await flushPromises();

        await disconnect();
        await connect();
        // Does not wait for the update of the previous connection, which may never end
        await south.updateSubscriptions();
        answer();
        await interruptedUpdate;

        assert.deepStrictEqual(calls(subscribe), [
          ['edited first', 'other'],
          ['edited second', 'other']
        ]);
        assert.deepStrictEqual(
          south['subscribedItems'].map(({ id }) => id),
          ['edited', 'other']
        );
      });

      it('should try again the items which could not be subscribed, and only them', async () => {
        subscribe.mock.mockImplementationOnce(async () => [item]);
        await reloadItems([item, otherItem]);

        mock.timers.tick(60_000);
        await flushPromises();
        assert.deepStrictEqual(calls(subscribe), [['edited', 'other'], ['edited']]);

        // Nothing is left to try again
        mock.timers.tick(600_000);
        await flushPromises();
        assert.strictEqual(subscribe.mock.calls.length, 2);
      });

      it('should try again after an error, until disconnected', async () => {
        subscribe.mock.mockImplementation(async () => {
          throw new Error('subscribe error');
        });
        await reloadItems([item]);
        mock.timers.tick(60_000);
        await flushPromises();
        assert.strictEqual(subscribe.mock.calls.length, 2);

        await disconnect();
        mock.timers.tick(600_000);
        await flushPromises();
        assert.strictEqual(subscribe.mock.calls.length, 2);
      });
    });

    describe('with a group deciding the subscription', () => {
      let subscribe: Mock<SouthOPCUAClass['subscribe']>;
      let unsubscribe: Mock<SouthOPCUAClass['unsubscribe']>;

      // Routed through the setter (rather than mutating `.items` directly) so the scan-mode-grouped
      // cache updateSubscriptions() reads from is rebuilt to reflect the new item list.
      const setItems = (items: Array<SouthConnectorItemEntity<SouthOPCUAItemSettings>>) => {
        south.connectorConfiguration = { ...south.connectorConfiguration, items };
      };

      beforeEach(() => {
        south['subscribedItems'] = [];
        subscribe = mock.fn(async () => []);
        unsubscribe = mock.fn(async (): Promise<void> => undefined);
        south.subscribe = subscribe;
        south.unsubscribe = unsubscribe;
      });

      it('should subscribe an item whose group scan mode is subscription', async () => {
        setItems([
          buildOpcuaItem({
            id: 'southItemGroupSub',
            name: 'grouped item with subscription group',
            // The item's own scan mode is NOT subscription: the group must be what decides.
            scanMode: testData.scanMode.list[0],
            group: buildGroup({ id: 'group1', name: 'Group 1', scanMode: testData.scanMode.list[2] }) // 'subscription'
          })
        ]);

        await south.updateSubscriptions();

        assert.strictEqual(subscribe.mock.calls.length, 1);
        assert.deepStrictEqual(
          subscribe.mock.calls[0].arguments[0].map(item => item.id),
          ['southItemGroupSub']
        );
      });

      it('should not subscribe an item whose group scan mode is not subscription, even if its own scan mode is', async () => {
        setItems([
          buildOpcuaItem({
            id: 'southItemGroupNotSub',
            name: 'grouped item with non-subscription group',
            // The item's own scan mode IS subscription, but the group must win.
            scanMode: testData.scanMode.list[2],
            group: buildGroup({ id: 'group1', name: 'Group 1', scanMode: testData.scanMode.list[0] }) // not 'subscription'
          })
        ]);

        await south.updateSubscriptions();

        assert.strictEqual(subscribe.mock.calls.length, 0);
      });

      it('should not subscribe a disabled item even if its group scan mode is subscription', async () => {
        setItems([
          buildOpcuaItem({
            id: 'southItemGroupDisabled',
            name: 'disabled grouped item with subscription group',
            enabled: false,
            scanMode: testData.scanMode.list[0],
            group: buildGroup({ id: 'group1', name: 'Group 1', scanMode: testData.scanMode.list[2] }) // 'subscription'
          })
        ]);

        await south.updateSubscriptions();

        assert.strictEqual(subscribe.mock.calls.length, 0);
      });

      it('should unsubscribe an item whose group scan mode moved away from subscription', async () => {
        const alreadySubscribedItem = buildOpcuaItem({
          id: 'southItemGroupSub',
          name: 'grouped item no longer subscription',
          scanMode: testData.scanMode.list[0],
          // group scan mode changed away from subscription
          group: buildGroup({ id: 'group1', name: 'Group 1', scanMode: testData.scanMode.list[0] })
        });
        south['subscribedItems'] = [alreadySubscribedItem];
        setItems([alreadySubscribedItem]);

        await south.updateSubscriptions();

        assert.strictEqual(unsubscribe.mock.calls.length, 1);
        assert.strictEqual(subscribe.mock.calls.length, 0);
      });
    });
  });
});
