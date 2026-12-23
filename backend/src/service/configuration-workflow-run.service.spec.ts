import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import type { Database } from 'better-sqlite3';

import type { ConfigurationWorkflowCommandDTO } from '../../shared/model/api/configuration-workflow.model';
import type { OIBusRecord } from '../../shared/model/common/content.model';
import type { SouthItemSettings } from '../../shared/model/connector/south-settings.model';

import type DataStreamEngine from '../engine/data-stream-engine';
import type { ConfigurationWorkflowEntity } from '../model/configuration-workflow.model';
import type { ItemPointMetadataEntity } from '../model/item-point-metadata.model';
import type { SouthConnectorItemEntity } from '../model/south-connector.model';
import { OIBusValidationError } from '../model/types';
import type { WorkflowRunEntity } from '../model/workflow-run.model';
import type ItemPointMetadataRepository from '../repository/config/item-point-metadata.repository';
import type SouthConnectorRepository from '../repository/config/south-connector.repository';
import type WorkflowRunRepository from '../repository/config/workflow-run.repository';
import LoggerMock from '../tests/__mocks__/service/logger/logger.mock';
import SouthConnectorMock from '../tests/__mocks__/south-connector.mock';
import testData from '../tests/utils/test-data';
import type { Mocked } from '../tests/utils/test-utils';
import { createMock } from '../tests/utils/test-utils';
import type ConfigurationWorkflowService from './configuration-workflow.service';
import ConfigurationWorkflowRunService from './configuration-workflow-run.service';
import type OIAnalyticsMessageService from './oia/oianalytics-message.service';
import type OIAnalyticsRegistrationService from './oia/oianalytics-registration.service';
import type SouthService from './south.service';
import type { SouthItemReferences } from './south.service';
import { southManifestList } from './south-manifests';

const SOUTH_ID = testData.south.list[0].id;
const WORKFLOW_ID = 'workflowId1';

const baseWorkflow: ConfigurationWorkflowEntity = {
  id: WORKFLOW_ID,
  name: 'Reactor discovery',
  description: null,
  southId: SOUTH_ID,
  discoveryScope: { rootNodeId: 'ns=1;s=Root' },
  identityKeyFields: ['nodeId'],
  fieldProcesses: [],
  addedFields: [],
  eligibilityFilter: [{ field: 'type', operator: 'equals', value: 'Variable' }],
  itemFieldMapping: { name: '{{name}}', 'settings.nodeId': '{{nodeId}}' },
  pushToOIAnalytics: false,
  pushedFields: [],
  scanMode: null,
  enabled: true,
  createdBy: 'userTest',
  updatedBy: 'userTest',
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z'
};

const runningItem: SouthConnectorItemEntity<never> = {
  id: 'existingItemId',
  name: 'Temperature',
  description: 'Reactor temperature',
  enabled: true,
  scanMode: null,
  settings: { nodeId: 'ns=1;s=Temperature' } as never,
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
  createdBy: 'userTest',
  updatedBy: 'userTest',
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z'
};

const references: SouthItemReferences = { southType: testData.south.list[0].type, scanModes: testData.scanMode.list, groups: [] };

const startedRun: WorkflowRunEntity = {
  id: 'runId1',
  workflowId: WORKFLOW_ID,
  triggerType: 'manual' as const,
  status: 'RUNNING' as const,
  startedAt: '2024-01-01T00:00:00.000Z',
  completedAt: null,
  discoveredCount: 0,
  eligibleCount: 0,
  createdCount: 0,
  updatedCount: 0,
  disabledCount: 0,
  pushedCount: 0,
  error: null,
  triggeredBy: 'userTest',
  entries: [],
  records: []
};

let configurationWorkflowService: Mocked<ConfigurationWorkflowService>;
let workflowRunRepository: Mocked<WorkflowRunRepository>;
let itemPointMetadataRepository: Mocked<ItemPointMetadataRepository>;
let southConnectorRepository: Mocked<SouthConnectorRepository>;
let southService: Mocked<SouthService>;
let engine: Mocked<DataStreamEngine>;
let south: SouthConnectorMock;
let oIAnalyticsMessageService: Mocked<OIAnalyticsMessageService>;
let oIAnalyticsRegistrationService: Mocked<OIAnalyticsRegistrationService>;
let database: Mocked<Database>;
let service: ConfigurationWorkflowRunService;

describe('Configuration Workflow Run Service', () => {
  beforeEach(() => {
    south = new SouthConnectorMock(testData.south.list[0]);
    // enqueueWorkflowRun (inherited, unmocked, from the real SouthConnector base class) requires
    // the connector to be enabled to accept anything onto its queue.
    south.isEnabled.mock.mockImplementation(() => true);
    south.hasConfigurationDiscovery.mock.mockImplementation(() => true);
    south.discover.mock.mockImplementation(async () => []);

    configurationWorkflowService = createMock<ConfigurationWorkflowService>({ findById: () => baseWorkflow });
    workflowRunRepository = createMock<WorkflowRunRepository>({ start: () => startedRun, findById: () => startedRun });
    itemPointMetadataRepository = createMock<ItemPointMetadataRepository>({ findAllByWorkflow: () => [] });
    southConnectorRepository = createMock<SouthConnectorRepository>({
      findItemById: () => runningItem,
      findSouthById: () => testData.south.list[0],
      saveItem: (_southId, item) => {
        item.id = item.id || 'createdItemId';
      }
    });
    southService = createMock<SouthService>({
      getItemReferences: () => references,
      prepareItem: async (_references, _command, existingItem) => ({ ...runningItem, id: existingItem?.id ?? '' })
    });
    database = createMock<Database>({ transaction: fn => fn });
    engine = createMock<DataStreamEngine>({ logger: new LoggerMock(), hasSouth: () => true, getSouth: () => ({ south, metrics: {} }) });
    oIAnalyticsMessageService = createMock<OIAnalyticsMessageService>();
    oIAnalyticsRegistrationService = createMock<OIAnalyticsRegistrationService>({
      getRegistrationSettings: () => ({ status: 'REGISTERED' })
    });

    service = new ConfigurationWorkflowRunService(
      configurationWorkflowService,
      workflowRunRepository,
      itemPointMetadataRepository,
      southConnectorRepository,
      southService,
      engine,
      oIAnalyticsMessageService,
      oIAnalyticsRegistrationService,
      database
    );
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should throw without recording a run when the south connector is not registered in the engine', async () => {
    engine.hasSouth.mock.mockImplementation(() => false);
    // No south instance to enqueue onto - this is a pre-flight check, before any run record exists
    // (unlike a discovery-time failure, e.g. a missing hasConfigurationDiscovery, which does get
    // recorded as an ERRORED run, since retrieve() runs inside the queued executeRun()).
    await assert.rejects(
      service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest'),
      new OIBusValidationError(`South connector "${SOUTH_ID}" not found`)
    );
    assert.strictEqual(workflowRunRepository.start.mock.calls.length, 0);
  });

  it('should throw without queuing anything when this workflow is already queued or running', async () => {
    mock.method(south, 'enqueueWorkflowRun', () => null);
    await assert.rejects(
      service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest'),
      new OIBusValidationError(`Configuration workflow "${baseWorkflow.name}" is already running`)
    );
    assert.strictEqual(workflowRunRepository.start.mock.calls.length, 0);
  });

  it('should still run when the south connector is disabled - a workflow must be testable before its connector is switched on', async () => {
    south.isEnabled.mock.mockImplementation(() => false);
    const result = await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');
    assert.strictEqual(result, startedRun);
    assert.strictEqual(workflowRunRepository.start.mock.calls.length, 1);
  });

  it('should throw when the south connector does not support configuration discovery', async () => {
    south.hasConfigurationDiscovery.mock.mockImplementation(() => false);
    await assert.rejects(
      service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest'),
      new OIBusValidationError(`South connector "${SOUTH_ID}" does not support configuration discovery`)
    );
  });

  it('should start a run, then complete it with zeroed counts and an empty payload when discovery finds nothing', async () => {
    const result = await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');
    assert.strictEqual(result, startedRun);
    assert.deepStrictEqual(workflowRunRepository.start.mock.calls[0].arguments, [WORKFLOW_ID, 'manual', 'userTest']);
    const completeCall = workflowRunRepository.complete.mock.calls[0];
    assert.strictEqual(completeCall.arguments[0], 'runId1');
    assert.deepStrictEqual(completeCall.arguments[1], {
      discoveredCount: 0,
      eligibleCount: 0,
      createdCount: 0,
      updatedCount: 0,
      disabledCount: 0,
      pushedCount: 0
    });
    assert.deepStrictEqual(completeCall.arguments[2], { entries: [], records: [] });
  });

  it("should persist the full new/changed/reactivated/missing/unchanged classification as the completed run's payload", async () => {
    const unchangedPoint: ItemPointMetadataEntity = {
      id: 'p1',
      workflowId: WORKFLOW_ID,
      southItemId: 'itemA',
      discoveredEntryKey: 'nodeId=unchanged',
      discoveredMetadata: { nodeId: 'unchanged', name: 'Same', type: 'Variable' },
      status: 'active',
      orphanedAt: null
    };
    const missingPoint: ItemPointMetadataEntity = {
      ...unchangedPoint,
      id: 'p4',
      southItemId: 'existingItemId',
      discoveredEntryKey: 'nodeId=missing',
      discoveredMetadata: { nodeId: 'missing', name: 'Gone' }
    };
    itemPointMetadataRepository.findAllByWorkflow.mock.mockImplementation(() => [unchangedPoint, missingPoint]);
    itemPointMetadataRepository.findBySouthItemId.mock.mockImplementation(() => [{ ...missingPoint, status: 'orphaned' as const }]);
    south.discover.mock.mockImplementation(async () => [
      { nodeId: 'unchanged', name: 'Same', type: 'Variable' },
      { nodeId: 'newOne', name: 'Brand new', type: 'Variable' }
    ]);

    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

    const payload = workflowRunRepository.complete.mock.calls[0].arguments[2] as {
      entries: Array<{ key: string; status: string }>;
      records: Array<unknown>;
    };
    const byKey = new Map(payload.entries.map(entry => [entry.key, entry.status]));
    assert.strictEqual(byKey.get('nodeId=unchanged'), 'unchanged');
    assert.strictEqual(byKey.get('nodeId=newOne'), 'new');
    assert.strictEqual(byKey.get('nodeId=missing'), 'missing');
    assert.deepStrictEqual(payload.records, []);
  });

  it('should filter out ineligible records before counting/acting', async () => {
    south.discover.mock.mockImplementation(async () => [
      { nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' },
      { nodeId: 'ns=1;s=Folder', name: 'Folder', type: 'Object' }
    ]);
    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');
    const counts = workflowRunRepository.complete.mock.calls[0].arguments[1] as { discoveredCount: number; eligibleCount: number };
    assert.strictEqual(counts.discoveredCount, 2);
    assert.strictEqual(counts.eligibleCount, 1);
  });

  it('should create a new item for a brand-new discovered entry and claim ownership', async () => {
    south.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' }]);
    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

    assert.strictEqual(southService.prepareItem.mock.calls.length, 1);
    const createCall = southService.prepareItem.mock.calls[0];
    assert.deepStrictEqual(southService.getItemReferences.mock.calls[0].arguments, [SOUTH_ID]);
    assert.strictEqual(createCall.arguments[0], references);
    assert.strictEqual(createCall.arguments[2], null);
    assert.strictEqual(createCall.arguments[3], 'userTest');
    const command = createCall.arguments[1] as { name: string; description: string | null; settings: { nodeId: string } };
    assert.strictEqual(command.name, 'Temperature');
    // the mapping leaves the description out
    assert.strictEqual(command.description, null);
    assert.strictEqual(command.settings.nodeId, 'ns=1;s=Temperature');

    assert.deepStrictEqual(southConnectorRepository.saveItem.mock.calls[0].arguments, [
      SOUTH_ID,
      await southService.prepareItem.mock.calls[0].result
    ]);
    assert.deepStrictEqual(southConnectorRepository.claimItemForWorkflow.mock.calls[0].arguments, [
      SOUTH_ID,
      'createdItemId',
      WORKFLOW_ID,
      'userTest'
    ]);

    const counts = workflowRunRepository.complete.mock.calls[0].arguments[1] as { createdCount: number };
    assert.strictEqual(counts.createdCount, 1);
    assert.deepStrictEqual(southService.applyItemChanges.mock.calls[0].arguments, [SOUTH_ID]);
  });

  it('should save the items in batches, and apply them once', async () => {
    south.discover.mock.mockImplementation(async () =>
      Array.from({ length: 120 }, (_, index) => ({ nodeId: `ns=1;i=${index}`, name: `Item ${index}`, type: 'Variable' }))
    );
    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

    assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 120);
    assert.strictEqual(itemPointMetadataRepository.create.mock.calls.length, 120);
    assert.strictEqual(database.transaction.mock.calls.length, 3);
    // read again for each batch: the scan modes and groups may change in between
    assert.strictEqual(southService.getItemReferences.mock.calls.length, 3);
    assert.strictEqual(southService.applyItemChanges.mock.calls.length, 1);
    // after each batch: the south can be reloaded with its items before the end of the run
    assert.strictEqual(southService.carryOverTrackedInstant.mock.calls.length, 3);
    const counts = workflowRunRepository.complete.mock.calls[0].arguments[1] as { createdCount: number };
    assert.strictEqual(counts.createdCount, 120);
  });

  it('should save the items before the one the database refuses', async () => {
    south.discover.mock.mockImplementation(async () =>
      ['Temperature', 'Pressure', 'Duplicate', 'Level'].map(name => ({ nodeId: `ns=1;s=${name}`, name, type: 'Variable' }))
    );
    southService.prepareItem.mock.mockImplementation(async (_references, command) => ({ ...runningItem, id: '', name: command.name }));
    const saved: Array<{ id: string; name: string }> = [];
    southConnectorRepository.saveItem.mock.mockImplementation((_southId, item) => {
      saved.push({ id: item.id, name: item.name });
      if (item.name === 'Duplicate') {
        throw new Error('UNIQUE constraint failed');
      }
      item.id = `id of ${item.name}`;
    });

    await assert.rejects(service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest'), new Error('UNIQUE constraint failed'));

    // The batch, rolled back, then its items one by one, still to be created
    assert.deepStrictEqual(saved, [
      { id: '', name: 'Temperature' },
      { id: '', name: 'Pressure' },
      { id: '', name: 'Duplicate' },
      { id: '', name: 'Temperature' },
      { id: '', name: 'Pressure' },
      { id: '', name: 'Duplicate' }
    ]);
    const counts = workflowRunRepository.fail.mock.calls[0].arguments[2] as { createdCount: number };
    assert.strictEqual(counts.createdCount, 2);
    assert.strictEqual(southService.applyItemChanges.mock.calls.length, 1);
  });

  it('should not count the items of a batch which could not be saved', async () => {
    south.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' }]);
    southConnectorRepository.saveItem.mock.mockImplementation(() => {
      throw new Error('database is locked');
    });

    await assert.rejects(service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest'), new Error('database is locked'));

    const counts = workflowRunRepository.fail.mock.calls[0].arguments[2] as { createdCount: number };
    assert.strictEqual(counts.createdCount, 0);
    assert.strictEqual(southService.applyItemChanges.mock.calls.length, 0);
  });

  it('should map the description of the items', async () => {
    south.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' }]);
    configurationWorkflowService.findById.mock.mockImplementation(() => ({
      ...baseWorkflow,
      itemFieldMapping: { ...baseWorkflow.itemFieldMapping, description: '{{name}} of the reactor' }
    }));
    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

    assert.strictEqual(
      (southService.prepareItem.mock.calls[0].arguments[1] as { description: string }).description,
      'Temperature of the reactor'
    );
  });

  it('should coerce a mapped boolean/number constant to the type the south connector manifest (folder-scanner) actually declares', async () => {
    south.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' }]);
    configurationWorkflowService.findById.mock.mockImplementation(() => ({
      ...baseWorkflow,
      // 'enabled' is a top-level boolean manifest attribute; 'settings.minAge' is a number nested one
      // level under folder-scanner's own item settings - both typed in here as plain constant text,
      // exactly as the field-mapping UI produces for a "constant" (not {{variable}}) selection.
      itemFieldMapping: { name: '{{name}}', enabled: 'false', 'settings.minAge': '120' }
    }));

    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

    const command = southService.prepareItem.mock.calls[0].arguments[1] as { enabled: boolean; settings: { minAge: number } };
    assert.strictEqual(command.enabled, false);
    assert.strictEqual(command.settings.minAge, 120);
  });

  it('should leave an unrecognized boolean constant untouched rather than guessing at it', async () => {
    south.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' }]);
    configurationWorkflowService.findById.mock.mockImplementation(() => ({
      ...baseWorkflow,
      itemFieldMapping: { name: '{{name}}', enabled: 'yes' }
    }));

    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

    const command = southService.prepareItem.mock.calls[0].arguments[1] as { enabled: unknown };
    // Not coerced to a boolean - SouthService's own settings validation is left to catch the mistake,
    // rather than this silently guessing what "yes" was meant to mean.
    assert.strictEqual(command.enabled, 'yes');
  });

  it("should create a tracking point row for a brand-new entry, for the next run's diff", async () => {
    south.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' }]);
    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');
    assert.strictEqual(itemPointMetadataRepository.create.mock.calls.length, 1);
    const write = itemPointMetadataRepository.create.mock.calls[0].arguments[0] as { southItemId: string; discoveredEntryKey: string };
    assert.strictEqual(write.southItemId, 'createdItemId');
    assert.strictEqual(write.discoveredEntryKey, 'nodeId=ns=1;s=Temperature');
  });

  it('should update the item this workflow previously created when the entry is re-discovered and changed', async () => {
    const previousPoint: ItemPointMetadataEntity = {
      id: 'pointId1',
      workflowId: WORKFLOW_ID,
      southItemId: 'existingItemId',
      discoveredEntryKey: 'nodeId=ns=1;s=Temperature',
      discoveredMetadata: { nodeId: 'ns=1;s=Temperature', name: 'Old Name', type: 'Variable' },
      status: 'active',
      orphanedAt: null
    };
    itemPointMetadataRepository.findAllByWorkflow.mock.mockImplementation(() => [previousPoint]);
    south.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' }]);

    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

    assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 1);
    assert.strictEqual(southConnectorRepository.saveItem.mock.calls[0].arguments[1].id, 'existingItemId');
    const updateCall = southService.prepareItem.mock.calls[0];
    assert.strictEqual(updateCall.arguments[2], runningItem);
    // an updated item keeps its own values for what the mapping leaves out, rather than the manifest defaults
    const existingItem = southConnectorRepository.findItemById.mock.calls[0].result as SouthConnectorItemEntity<SouthItemSettings>;
    assert.deepStrictEqual((updateCall.arguments[1] as { settings: SouthItemSettings }).settings, existingItem.settings);
    assert.strictEqual((updateCall.arguments[1] as { description: string | null }).description, existingItem.description);
    assert.strictEqual(southConnectorRepository.claimItemForWorkflow.mock.calls.length, 0);

    const counts = workflowRunRepository.complete.mock.calls[0].arguments[1] as { updatedCount: number; createdCount: number };
    assert.strictEqual(counts.updatedCount, 1);
    assert.strictEqual(counts.createdCount, 0);

    assert.strictEqual(itemPointMetadataRepository.update.mock.calls.length, 1);
    assert.strictEqual(itemPointMetadataRepository.update.mock.calls[0].arguments[0], 'pointId1');
    assert.deepStrictEqual(southService.carryOverTrackedInstant.mock.calls[0].arguments, [
      { id: SOUTH_ID, type: testData.south.list[0].type },
      [{ before: runningItem, afterGroupId: null }]
    ]);
    assert.deepStrictEqual(southService.applyItemChanges.mock.calls[0].arguments, [SOUTH_ID]);
  });

  it('should not save the items again when they are saved but their history cannot be carried over', async () => {
    south.discover.mock.mockImplementation(async () =>
      ['Temperature', 'Pressure'].map(name => ({ nodeId: `ns=1;s=${name}`, name, type: 'Variable' }))
    );
    southService.carryOverTrackedInstant.mock.mockImplementation(() => {
      throw new Error('cache error');
    });

    await assert.rejects(service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest'), new Error('cache error'));

    assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 2);
    const counts = workflowRunRepository.fail.mock.calls[0].arguments[2] as { createdCount: number };
    assert.strictEqual(counts.createdCount, 2);
    assert.strictEqual(southService.applyItemChanges.mock.calls.length, 1);
  });

  it('should leave out a changed entry whose item was deleted during the run', async () => {
    itemPointMetadataRepository.findAllByWorkflow.mock.mockImplementation(() => [
      {
        id: 'pointId1',
        workflowId: WORKFLOW_ID,
        southItemId: 'deletedItemId',
        discoveredEntryKey: 'nodeId=ns=1;s=Temperature',
        discoveredMetadata: { nodeId: 'ns=1;s=Temperature', name: 'Old Name', type: 'Variable' },
        status: 'active',
        orphanedAt: null
      }
    ]);
    southConnectorRepository.findItemById.mock.mockImplementation(() => null);
    south.discover.mock.mockImplementation(async () => [
      { nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' },
      { nodeId: 'ns=1;s=Pressure', name: 'Pressure', type: 'Variable' }
    ]);

    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

    const counts = workflowRunRepository.complete.mock.calls[0].arguments[1] as { updatedCount: number; createdCount: number };
    assert.strictEqual(counts.updatedCount, 0);
    // the entries after it are still processed
    assert.strictEqual(counts.createdCount, 1);
    assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 1);
  });

  it('should not count a missing entry whose item was deleted during the run as disabled', async () => {
    itemPointMetadataRepository.findAllByWorkflow.mock.mockImplementation(() => [
      {
        id: 'pointId1',
        workflowId: WORKFLOW_ID,
        southItemId: 'deletedItemId',
        discoveredEntryKey: 'nodeId=ns=1;s=Temperature',
        discoveredMetadata: { nodeId: 'ns=1;s=Temperature' },
        status: 'active',
        orphanedAt: null
      }
    ]);
    // the points of an item are deleted with it
    itemPointMetadataRepository.findBySouthItemId.mock.mockImplementation(() => []);

    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

    assert.strictEqual(southConnectorRepository.disableItemWithReason.mock.calls.length, 0);
    const counts = workflowRunRepository.complete.mock.calls[0].arguments[1] as { disabledCount: number };
    assert.strictEqual(counts.disabledCount, 0);
    assert.strictEqual(southService.applyItemChanges.mock.calls.length, 0);
  });

  it('should skip acting on an entry that is unchanged and already active', async () => {
    const previousPoint: ItemPointMetadataEntity = {
      id: 'pointId1',
      workflowId: WORKFLOW_ID,
      southItemId: 'existingItemId',
      discoveredEntryKey: 'nodeId=ns=1;s=Temperature',
      discoveredMetadata: { nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' },
      status: 'active',
      orphanedAt: null
    };
    itemPointMetadataRepository.findAllByWorkflow.mock.mockImplementation(() => [previousPoint]);
    south.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' }]);

    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

    assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 0);
    assert.strictEqual(itemPointMetadataRepository.update.mock.calls.length, 0);
    assert.strictEqual(itemPointMetadataRepository.create.mock.calls.length, 0);
  });

  it('should reactivate an orphaned entry that reappears, even with identical metadata', async () => {
    const previousPoint: ItemPointMetadataEntity = {
      id: 'pointId1',
      workflowId: WORKFLOW_ID,
      southItemId: 'existingItemId',
      discoveredEntryKey: 'nodeId=ns=1;s=Temperature',
      discoveredMetadata: { nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' },
      status: 'orphaned',
      orphanedAt: '2024-01-02T00:00:00.000Z'
    };
    itemPointMetadataRepository.findAllByWorkflow.mock.mockImplementation(() => [previousPoint]);
    south.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' }]);

    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

    assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 1);
    assert.strictEqual(itemPointMetadataRepository.update.mock.calls.length, 1);
  });

  it('should orphan a point that is no longer discovered and disable the item once all its points are orphaned', async () => {
    const previousPoint: ItemPointMetadataEntity = {
      id: 'pointId1',
      workflowId: WORKFLOW_ID,
      southItemId: 'existingItemId',
      discoveredEntryKey: 'nodeId=ns=1;s=Temperature',
      discoveredMetadata: { nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' },
      status: 'active',
      orphanedAt: null
    };
    itemPointMetadataRepository.findAllByWorkflow.mock.mockImplementation(() => [previousPoint]);
    itemPointMetadataRepository.findBySouthItemId.mock.mockImplementation(() => [{ ...previousPoint, status: 'orphaned' as const }]);
    south.discover.mock.mockImplementation(async () => []);

    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

    assert.strictEqual(itemPointMetadataRepository.markOrphaned.mock.calls.length, 1);
    assert.strictEqual(itemPointMetadataRepository.markOrphaned.mock.calls[0].arguments[0], 'pointId1');
    assert.deepStrictEqual(southConnectorRepository.disableItemWithReason.mock.calls[0].arguments, [
      SOUTH_ID,
      'existingItemId',
      'Configuration workflow no longer discovers this entry',
      'userTest'
    ]);
    const counts = workflowRunRepository.complete.mock.calls[0].arguments[1] as { disabledCount: number };
    assert.strictEqual(counts.disabledCount, 1);
    // the engine must stop reading the item
    assert.deepStrictEqual(southService.applyItemChanges.mock.calls[0].arguments, [SOUTH_ID]);
  });

  it('should orphan a missing point without disabling the item when a sibling point is still active (N:1)', async () => {
    const orphanedPoint: ItemPointMetadataEntity = {
      id: 'pointId1',
      workflowId: WORKFLOW_ID,
      southItemId: 'sharedItemId',
      discoveredEntryKey: 'col=missing',
      discoveredMetadata: { col: 'missing' },
      status: 'active',
      orphanedAt: null
    };
    const siblingPoint: ItemPointMetadataEntity = {
      ...orphanedPoint,
      id: 'pointId2',
      discoveredEntryKey: 'col=still-here',
      status: 'active'
    };
    itemPointMetadataRepository.findAllByWorkflow.mock.mockImplementation(() => [orphanedPoint]);
    itemPointMetadataRepository.findBySouthItemId.mock.mockImplementation(() => [
      { ...orphanedPoint, status: 'orphaned' as const },
      siblingPoint
    ]);
    south.discover.mock.mockImplementation(async () => []);

    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

    assert.strictEqual(itemPointMetadataRepository.markOrphaned.mock.calls.length, 1);
    assert.strictEqual(southConnectorRepository.disableItemWithReason.mock.calls.length, 0);
    const counts = workflowRunRepository.complete.mock.calls[0].arguments[1] as { disabledCount: number };
    assert.strictEqual(counts.disabledCount, 0);
    assert.strictEqual(southService.applyItemChanges.mock.calls.length, 0);
  });

  it('should not act on an already-orphaned point again', async () => {
    const orphanedPoint: ItemPointMetadataEntity = {
      id: 'pointId1',
      workflowId: WORKFLOW_ID,
      southItemId: 'existingItemId',
      discoveredEntryKey: 'nodeId=ns=1;s=Gone',
      discoveredMetadata: { nodeId: 'ns=1;s=Gone' },
      status: 'orphaned',
      orphanedAt: '2024-01-02T00:00:00.000Z'
    };
    itemPointMetadataRepository.findAllByWorkflow.mock.mockImplementation(() => [orphanedPoint]);
    south.discover.mock.mockImplementation(async () => []);

    await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

    assert.strictEqual(itemPointMetadataRepository.markOrphaned.mock.calls.length, 0);
  });

  describe('remote (push-to-OIAnalytics) mode', () => {
    const remoteWorkflow: ConfigurationWorkflowEntity = {
      ...baseWorkflow,
      identityKeyFields: ['nodeId'],
      fieldProcesses: [],
      addedFields: [],
      itemFieldMapping: null,
      pushToOIAnalytics: true
    };

    it('should never touch items, and queue one message with the eligible records and their identity key', async () => {
      configurationWorkflowService.findById.mock.mockImplementation(() => remoteWorkflow);
      south.discover.mock.mockImplementation(async (): Promise<Array<OIBusRecord>> => [
        { nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable', unit: '°C' },
        { nodeId: 'ns=1;s=Folder', name: 'Folder', type: 'Object' } // filtered out by eligibilityFilter
      ]);

      await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

      assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 0);
      assert.strictEqual(itemPointMetadataRepository.create.mock.calls.length, 0);
      assert.strictEqual(itemPointMetadataRepository.findAllByWorkflow.mock.calls.length, 0);

      assert.strictEqual(oIAnalyticsMessageService.createSyncMetadataMessage.mock.calls.length, 1);
      const call = oIAnalyticsMessageService.createSyncMetadataMessage.mock.calls[0];
      assert.strictEqual(call.arguments[0], WORKFLOW_ID);
      assert.strictEqual(call.arguments[1], 'runId1');
      const { southName, southType, runAt, ...payload } = JSON.parse(call.arguments[2] as string);
      assert.strictEqual(typeof southName, 'string');
      assert.strictEqual(typeof southType, 'string');
      assert.strictEqual(typeof runAt, 'string');
      assert.deepStrictEqual(payload, {
        syncId: WORKFLOW_ID,
        syncName: remoteWorkflow.name,
        southId: SOUTH_ID,
        runId: 'runId1',
        identityKeyFields: ['nodeId'],
        records: [
          {
            key: 'nodeId=ns=1;s=Temperature',
            fields: { nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable', unit: '°C' }
          }
        ]
      });

      const counts = workflowRunRepository.complete.mock.calls[0].arguments[1] as {
        pushedCount: number;
        createdCount: number;
        updatedCount: number;
        disabledCount: number;
      };
      assert.strictEqual(counts.pushedCount, 1);
      assert.strictEqual(counts.createdCount, 0);
      assert.strictEqual(counts.updatedCount, 0);
      assert.strictEqual(counts.disabledCount, 0);
      assert.strictEqual(southService.applyItemChanges.mock.calls.length, 0);

      // The run's persisted payload carries the exact same records forwarded to OIAnalytics - no
      // separate diffing/entries, matching the workflow's own exclusive remote mode.
      const runPayload = workflowRunRepository.complete.mock.calls[0].arguments[2] as {
        entries: Array<unknown>;
        records: Array<unknown>;
      };
      assert.deepStrictEqual(runPayload.entries, []);
      assert.deepStrictEqual(runPayload.records, [{ nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable', unit: '°C' }]);
    });

    it('should forward and record the identity key fields then the fields to push, a field a record lacks staying missing', async () => {
      configurationWorkflowService.findById.mock.mockImplementation(() => ({ ...remoteWorkflow, pushedFields: ['unit', 'name'] }));
      south.discover.mock.mockImplementation(async (): Promise<Array<OIBusRecord>> => [
        { nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable', unit: '°C' },
        { nodeId: 'ns=1;s=Count', name: 'Count', type: 'Variable' }
      ]);

      await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

      const expectedRecords = [
        { nodeId: 'ns=1;s=Temperature', unit: '°C', name: 'Temperature' },
        { nodeId: 'ns=1;s=Count', name: 'Count' }
      ];
      const payload = JSON.parse(oIAnalyticsMessageService.createSyncMetadataMessage.mock.calls[0].arguments[2] as string);
      assert.deepStrictEqual(payload.records, [
        { key: 'nodeId=ns=1;s=Temperature', fields: expectedRecords[0] },
        { key: 'nodeId=ns=1;s=Count', fields: expectedRecords[1] }
      ]);
      assert.deepStrictEqual(Object.keys(payload.records[0].fields), ['nodeId', 'unit', 'name']);
      const runPayload = workflowRunRepository.complete.mock.calls[0].arguments[2] as { records: Array<unknown> };
      assert.deepStrictEqual(runPayload.records, expectedRecords);
    });

    it('should forward one record per identity key, the last one winning', async () => {
      configurationWorkflowService.findById.mock.mockImplementation(() => remoteWorkflow);
      south.discover.mock.mockImplementation(async (): Promise<Array<OIBusRecord>> => [
        { nodeId: 'ns=1;s=Temperature', type: 'Variable', unit: '°C' },
        { nodeId: 'ns=1;s=Pressure', type: 'Variable' },
        { nodeId: 'ns=1;s=Temperature', type: 'Variable', unit: 'K' }
      ]);

      await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

      const payload = JSON.parse(oIAnalyticsMessageService.createSyncMetadataMessage.mock.calls[0].arguments[2] as string);
      assert.deepStrictEqual(payload.records, [
        { key: 'nodeId=ns=1;s=Temperature', fields: { nodeId: 'ns=1;s=Temperature', type: 'Variable', unit: 'K' } },
        { key: 'nodeId=ns=1;s=Pressure', fields: { nodeId: 'ns=1;s=Pressure', type: 'Variable' } }
      ]);
      const counts = workflowRunRepository.complete.mock.calls[0].arguments[1] as { eligibleCount: number; pushedCount: number };
      assert.strictEqual(counts.eligibleCount, 2);
      assert.strictEqual(counts.pushedCount, 2);
    });

    it('should fail the run of a workflow saved without identity key field instead of pushing records OIAnalytics cannot tell apart', async () => {
      configurationWorkflowService.findById.mock.mockImplementation(() => ({ ...remoteWorkflow, identityKeyFields: [] }));
      south.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', type: 'Variable' }]);

      await assert.rejects(() => service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest'), /requires at least one identity key field/);

      assert.strictEqual(oIAnalyticsMessageService.createSyncMetadataMessage.mock.calls.length, 0);
      assert.strictEqual(workflowRunRepository.fail.mock.calls.length, 1);
      assert.match(workflowRunRepository.fail.mock.calls[0].arguments[1] as string, /requires at least one identity key field/);
    });

    it('should complete the run and log a warning instead of queuing a message when OIBus is no longer registered', async () => {
      configurationWorkflowService.findById.mock.mockImplementation(() => remoteWorkflow);
      oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementation(() => ({ status: 'NOT_REGISTERED' }) as never);
      south.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', type: 'Variable' }]);

      await service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');

      assert.strictEqual(oIAnalyticsMessageService.createSyncMetadataMessage.mock.calls.length, 0);
      assert.strictEqual(workflowRunRepository.fail.mock.calls.length, 0);
      assert.strictEqual(workflowRunRepository.complete.mock.calls.length, 1);
      const counts = workflowRunRepository.complete.mock.calls[0].arguments[1] as { pushedCount: number };
      assert.strictEqual(counts.pushedCount, 0);
      assert.strictEqual((engine.logger as LoggerMock).warn.mock.calls.length, 1);
    });
  });

  it('should mark the run ERRORED and rethrow when discovery itself fails', async () => {
    south.discover.mock.mockImplementation(async () => {
      throw new Error('connection lost');
    });

    await assert.rejects(service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest'), new Error('connection lost'));

    assert.strictEqual(workflowRunRepository.fail.mock.calls.length, 1);
    const failCall = workflowRunRepository.fail.mock.calls[0];
    assert.strictEqual(failCall.arguments[0], 'runId1');
    assert.strictEqual(failCall.arguments[1], 'connection lost');
    assert.strictEqual(workflowRunRepository.complete.mock.calls.length, 0);
  });

  it('should report counts reached so far when a mid-run action fails', async () => {
    south.discover.mock.mockImplementation(async () => [
      { nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' },
      { nodeId: 'ns=1;s=Pressure', name: 'Pressure', type: 'Variable' }
    ]);
    let callCount = 0;
    southService.prepareItem.mock.mockImplementation(async () => {
      callCount++;
      if (callCount === 2) {
        throw new Error('validation failed');
      }
      return { ...runningItem, id: '' };
    });

    await assert.rejects(service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest'), new Error('validation failed'));

    const failCall = workflowRunRepository.fail.mock.calls[0];
    const counts = failCall.arguments[2] as { createdCount: number; discoveredCount: number };
    assert.strictEqual(counts.discoveredCount, 2);
    assert.strictEqual(counts.createdCount, 1);
    // The item saved before the failure is applied
    assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 1);
    assert.strictEqual(southService.applyItemChanges.mock.calls.length, 1);
    // The entry that succeeded before the second one threw is still captured in the payload passed to
    // fail() - a mid-run failure doesn't lose what was already classified/decided.
    const payload = failCall.arguments[3] as { entries: Array<{ key: string; status: string }> };
    assert.strictEqual(payload.entries.length, 2);
    assert.deepStrictEqual(
      payload.entries.map(entry => entry.status),
      ['new', 'new']
    );
  });

  describe('preview', () => {
    it('should never start a run or write anything', async () => {
      south.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' }]);

      await service.preview(SOUTH_ID, WORKFLOW_ID);

      assert.strictEqual(workflowRunRepository.start.mock.calls.length, 0);
      assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 0);
      assert.strictEqual(itemPointMetadataRepository.create.mock.calls.length, 0);
      assert.strictEqual(itemPointMetadataRepository.update.mock.calls.length, 0);
      assert.strictEqual(itemPointMetadataRepository.markOrphaned.mock.calls.length, 0);
    });

    it('should return the raw eligible records with no entries, for a remote workflow', async () => {
      configurationWorkflowService.findById.mock.mockImplementation(() => ({
        ...baseWorkflow,
        itemFieldMapping: null,
        pushToOIAnalytics: true
      }));
      south.discover.mock.mockImplementation(async () => [
        { nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' },
        { nodeId: 'ns=1;s=Folder', name: 'Folder', type: 'Object' }
      ]);

      const result = await service.preview(SOUTH_ID, WORKFLOW_ID);

      assert.strictEqual(result.discoveredCount, 2);
      assert.strictEqual(result.eligibleCount, 1);
      assert.deepStrictEqual(result.entries, []);
      assert.deepStrictEqual(result.records, [{ nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' }]);
      assert.strictEqual(itemPointMetadataRepository.findAllByWorkflow.mock.calls.length, 0);
    });

    it('should classify a brand-new entry as "new"', async () => {
      south.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' }]);

      const result = await service.preview(SOUTH_ID, WORKFLOW_ID);

      assert.strictEqual(result.discoveredCount, 1);
      assert.strictEqual(result.eligibleCount, 1);
      assert.strictEqual(result.entries.length, 1);
      assert.strictEqual(result.entries[0].status, 'new');
      assert.strictEqual(result.entries[0].previousMetadata, null);
      assert.deepStrictEqual(result.entries[0].record, { nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' });
    });

    it('should classify an unchanged, changed, reactivated, and missing entry correctly in one preview', async () => {
      const unchangedPoint: ItemPointMetadataEntity = {
        id: 'p1',
        workflowId: WORKFLOW_ID,
        southItemId: 'itemA',
        discoveredEntryKey: 'nodeId=unchanged',
        discoveredMetadata: { nodeId: 'unchanged', name: 'Same', type: 'Variable' },
        status: 'active',
        orphanedAt: null
      };
      const changedPoint: ItemPointMetadataEntity = {
        ...unchangedPoint,
        id: 'p2',
        discoveredEntryKey: 'nodeId=changed',
        discoveredMetadata: { nodeId: 'changed', name: 'Old Name' }
      };
      const reactivatedPoint: ItemPointMetadataEntity = {
        ...unchangedPoint,
        id: 'p3',
        discoveredEntryKey: 'nodeId=reactivated',
        discoveredMetadata: { nodeId: 'reactivated', name: 'Back Again' },
        status: 'orphaned',
        orphanedAt: '2024-01-02T00:00:00.000Z'
      };
      const missingPoint: ItemPointMetadataEntity = {
        ...unchangedPoint,
        id: 'p4',
        discoveredEntryKey: 'nodeId=missing',
        discoveredMetadata: { nodeId: 'missing', name: 'Gone' }
      };
      itemPointMetadataRepository.findAllByWorkflow.mock.mockImplementation(() => [
        unchangedPoint,
        changedPoint,
        reactivatedPoint,
        missingPoint
      ]);
      south.discover.mock.mockImplementation(async () => [
        { nodeId: 'unchanged', name: 'Same', type: 'Variable' },
        { nodeId: 'changed', name: 'New Name', type: 'Variable' },
        { nodeId: 'reactivated', name: 'Back Again', type: 'Variable' }
      ]);

      const result = await service.preview(SOUTH_ID, WORKFLOW_ID);

      const byKey = new Map(result.entries.map(entry => [entry.key, entry]));
      assert.strictEqual(byKey.get('nodeId=unchanged')?.status, 'unchanged');
      assert.strictEqual(byKey.get('nodeId=changed')?.status, 'changed');
      assert.strictEqual(byKey.get('nodeId=reactivated')?.status, 'reactivated');
      assert.strictEqual(byKey.get('nodeId=missing')?.status, 'missing');
      assert.strictEqual(byKey.get('nodeId=missing')?.record, null);
      assert.deepStrictEqual(byKey.get('nodeId=missing')?.previousMetadata, { nodeId: 'missing', name: 'Gone' });
    });

    it('should throw the same validation errors as runNow when the south is not running or lacks discovery', async () => {
      engine.hasSouth.mock.mockImplementation(() => false);
      await assert.rejects(
        service.preview(SOUTH_ID, WORKFLOW_ID),
        new OIBusValidationError(`South connector "${SOUTH_ID}" is not running - start it before running a workflow`)
      );
    });
  });

  describe('previewCommand', () => {
    const southSettings = testData.south.list[0].settings;
    const command: ConfigurationWorkflowCommandDTO = {
      id: null,
      name: 'Unsaved discovery',
      description: null,
      discoveryScope: { rootNodeId: 'ns=1;s=Root' },
      identityKeyFields: ['nodeId'],
      fieldProcesses: [],
      addedFields: [],
      eligibilityFilter: [{ field: 'type', operator: 'equals', value: 'Variable' }],
      itemFieldMapping: { name: '{{name}}' },
      pushToOIAnalytics: false,
      pushedFields: [],
      scanModeId: null,
      enabled: true
    };

    it('should discover with the settings as edited and classify every entry as new for a workflow not saved yet', async () => {
      southService.discover.mock.mockImplementation(async () => [
        { nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' },
        { nodeId: 'ns=1;s=Folder', name: 'Folder', type: 'Object' }
      ]);

      const result = await service.previewCommand('create', 'opcua', southSettings, null, command);

      assert.deepStrictEqual(southService.discover.mock.calls[0].arguments, [
        'create',
        'opcua',
        southSettings,
        command.discoveryScope,
        null
      ]);
      assert.strictEqual(configurationWorkflowService.findById.mock.calls.length, 0);
      assert.strictEqual(itemPointMetadataRepository.findAllByWorkflow.mock.calls.length, 0);
      assert.strictEqual(engine.getSouth.mock.calls.length, 0);
      assert.deepStrictEqual(result, {
        discoveredCount: 2,
        eligibleCount: 1,
        entries: [
          {
            key: 'nodeId=ns=1;s=Temperature',
            status: 'new',
            record: { nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' },
            previousMetadata: null
          }
        ],
        records: [],
        samples: {
          nodeId: ['ns=1;s=Temperature', 'ns=1;s=Folder'],
          name: ['Temperature', 'Folder'],
          type: ['Variable', 'Object']
        }
      });
      assert.strictEqual(workflowRunRepository.start.mock.calls.length, 0);
    });

    it('should process the fields before filtering and identifying the records, sampling them as discovered', async () => {
      southService.discover.mock.mockImplementation(async () => [
        { nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'variable' },
        { nodeId: 'ns=1;s=Folder', name: 'Folder', type: 'object' }
      ]);

      const result = await service.previewCommand('create', 'opcua', southSettings, null, {
        ...command,
        fieldProcesses: [
          {
            field: 'type',
            operations: [
              { type: 'substring', start: 0, end: 1 },
              { type: 'uppercase' },
              { type: 'add-to-string', prefix: '', suffix: 'ariable' }
            ]
          },
          { field: 'nodeId', operations: [{ type: 'replace', search: 'ns=1;s=', replacement: '' }] }
        ]
      });

      assert.deepStrictEqual(result.entries, [
        {
          key: 'nodeId=Temperature',
          status: 'new',
          record: { nodeId: 'Temperature', name: 'Temperature', type: 'Variable' },
          previousMetadata: null
        }
      ]);
      assert.deepStrictEqual(result.samples.type, ['variable', 'object']);
    });

    it('should check ownership and classify against the previous run of the saved workflow being edited', async () => {
      itemPointMetadataRepository.findAllByWorkflow.mock.mockImplementation(() => [
        {
          id: 'p1',
          workflowId: WORKFLOW_ID,
          southItemId: 'itemA',
          discoveredEntryKey: 'nodeId=gone',
          discoveredMetadata: { nodeId: 'gone' },
          status: 'active',
          orphanedAt: null
        }
      ]);
      southService.discover.mock.mockImplementation(async () => []);

      const result = await service.previewCommand(SOUTH_ID, 'opcua', southSettings, WORKFLOW_ID, command);

      assert.deepStrictEqual(configurationWorkflowService.findById.mock.calls[0].arguments, [SOUTH_ID, WORKFLOW_ID]);
      assert.deepStrictEqual(itemPointMetadataRepository.findAllByWorkflow.mock.calls[0].arguments, [WORKFLOW_ID]);
      assert.deepStrictEqual(result.entries, [
        { key: 'nodeId=gone', status: 'missing', record: null, previousMetadata: { nodeId: 'gone' } }
      ]);
    });

    it('should return the records as pushed for a remote workflow, the samples keeping every field', async () => {
      southService.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', type: 'Variable' }]);

      const result = await service.previewCommand(SOUTH_ID, 'opcua', southSettings, null, {
        ...command,
        itemFieldMapping: null,
        pushToOIAnalytics: true,
        pushedFields: ['nodeId'],
        identityKeyFields: []
      });

      assert.deepStrictEqual(result.records, [{ nodeId: 'ns=1;s=Temperature' }]);
      assert.deepStrictEqual(result.samples, { nodeId: ['ns=1;s=Temperature'], type: ['Variable'] });
    });

    it('should return the raw eligible records for a remote workflow', async () => {
      southService.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', type: 'Variable' }]);

      const result = await service.previewCommand(SOUTH_ID, 'opcua', southSettings, null, {
        ...command,
        itemFieldMapping: null,
        pushToOIAnalytics: true,
        pushedFields: [],
        identityKeyFields: []
      });

      assert.deepStrictEqual(result, {
        discoveredCount: 1,
        eligibleCount: 1,
        entries: [],
        records: [{ nodeId: 'ns=1;s=Temperature', type: 'Variable' }],
        samples: { nodeId: ['ns=1;s=Temperature'], type: ['Variable'] }
      });
    });

    it('should reject a workflow that is neither local nor remote, before discovering anything', async () => {
      await assert.rejects(
        service.previewCommand(SOUTH_ID, 'opcua', southSettings, null, { ...command, itemFieldMapping: null }),
        new OIBusValidationError('A configuration workflow must either create/update items or push to OIAnalytics')
      );
      assert.strictEqual(southService.discover.mock.calls.length, 0);
    });
  });

  describe('discoverItems', () => {
    const southSettings = testData.south.list[0].settings;

    it('should map every discovered record to a new item, coerced to the item field types, without saving anything', async () => {
      southService.discover.mock.mockImplementation(async () => [
        { id: 'ns=1;s=Temperature', path: 'Reactor/Temperature', nodeId: 'ns=1;s=Temperature' },
        { id: 'ns=1;s=Pressure', path: 'Reactor/Pressure', nodeId: 'ns=1;s=Pressure' }
      ]);

      const items = await service.discoverItems(
        'create',
        'folder-scanner',
        southSettings,
        { nodeIds: ['ns=1;s=Reactor'] },
        {
          name: '{{path}}',
          enabled: 'false',
          'settings.regex': '{{nodeId}}',
          'settings.minAge': '120',
          'settings.preserveFiles': 'false'
        }
      );

      assert.deepStrictEqual(southService.discover.mock.calls[0].arguments, [
        'create',
        'folder-scanner',
        southSettings,
        { nodeIds: ['ns=1;s=Reactor'] },
        null
      ]);
      // the settings left out get their manifest default, but ignoreModifiedDate, which only applies to preserved files
      const defaults = { preserveFiles: false, maxFiles: 0, maxSize: 0, recursive: false };
      assert.deepStrictEqual(
        items.map(item => [item.id, item.name, item.enabled, item.settings]),
        [
          [null, 'Reactor/Temperature', false, { regex: 'ns=1;s=Temperature', minAge: 120, ...defaults }],
          [null, 'Reactor/Pressure', false, { regex: 'ns=1;s=Pressure', minAge: 120, ...defaults }]
        ]
      );
      assert.strictEqual(items[0].cachingStrategy, null);
      assert.strictEqual(items[0].maxCachingInterval, null);
      assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 0);
    });

    it('should give a left out setting its manifest default where it applies, a default enabling others', async () => {
      southService.discover.mock.mockImplementation(async () => [{ id: 'ns=1;s=T', path: 'Reactor/T' }]);

      const [item] = await service.discoverItems('create', 'opcua', southSettings, {}, { name: '{{path}}', 'settings.nodeId': '{{id}}' });

      // mode defaults to HA, which enables the HA settings: aggregate defaults to raw, so no resampling applies; the
      // timestamp origin only applies to DA
      assert.deepStrictEqual(item.settings, { nodeId: 'ns=1;s=T', mode: 'ha', haMode: { aggregate: 'raw' } });
      assert.strictEqual(item.scanModeId, null);
    });

    it('should turn the tables checked in the explore modal into SQL items, tracked from their time column if any', async () => {
      southService.discover.mock.mockImplementation(async () => [
        {
          id: 'dbo.production',
          name: 'dbo.production',
          query: 'SELECT * FROM [dbo].[production] WHERE [produced_at] > @StartTime AND [produced_at] <= @EndTime',
          trackInstant: true,
          timeColumn: 'produced_at',
          dateTimeType: 'date-time-2'
        },
        {
          id: 'dbo.settings',
          name: 'dbo.settings',
          query: 'SELECT * FROM [dbo].[settings]',
          trackInstant: false,
          timeColumn: null,
          dateTimeType: null
        }
      ]);
      const mssqlManifest = southManifestList.find(manifest => manifest.id === 'mssql')!;

      const items = await service.discoverItems(
        'create',
        'mssql',
        southSettings,
        { nodeIds: ['dbo.production', 'dbo.settings'] },
        mssqlManifest.discovery!.defaults!.itemFieldMapping
      );

      assert.deepStrictEqual(
        items.map(item => [item.name, item.settings]),
        [
          [
            'dbo.production',
            {
              query: 'SELECT * FROM [dbo].[production] WHERE [produced_at] > @StartTime AND [produced_at] <= @EndTime',
              // the default request timeout of the manifest
              requestTimeout: 15000,
              // the time zone of a date-time-2 column gets its default
              trackingInstant: { trackInstant: true, fieldName: 'produced_at', dateTimeInput: { type: 'date-time-2', timezone: 'UTC' } }
            }
          ],
          // the time column and its date format don't apply to an untracked table: left out rather than empty
          ['dbo.settings', { query: 'SELECT * FROM [dbo].[settings]', requestTimeout: 15000, trackingInstant: { trackInstant: false } }]
        ]
      );
    });

    it('should leave out a mapped setting that does not apply to the record', async () => {
      southService.discover.mock.mockImplementation(async () => [{ id: 'ns=1;s=T', path: 'Reactor/T' }]);

      const [item] = await service.discoverItems(
        'create',
        'opcua',
        southSettings,
        {},
        {
          name: '{{path}}',
          'settings.nodeId': '{{id}}',
          'settings.mode': 'da',
          'settings.haMode.aggregate': 'average'
        }
      );

      assert.deepStrictEqual(item.settings, { nodeId: 'ns=1;s=T', mode: 'da', timestampOrigin: 'oibus' });
    });

    it('should not default the settings a mapped value disables', async () => {
      southService.discover.mock.mockImplementation(async () => [{ id: 'ns=1;s=T', path: 'Reactor/T' }]);

      const [item] = await service.discoverItems(
        'create',
        'opcua',
        southSettings,
        {},
        {
          name: '{{path}}',
          'settings.nodeId': '{{id}}',
          'settings.mode': 'da'
        }
      );

      assert.deepStrictEqual(item.settings, { nodeId: 'ns=1;s=T', mode: 'da', timestampOrigin: 'oibus' });
    });
  });

  describe('findRuns', () => {
    it('should check ownership and pass the search params straight through to the repository', () => {
      const page = { content: [], size: 50, number: 0, totalElements: 0, totalPages: 0 };
      workflowRunRepository.findByWorkflowId.mock.mockImplementation(() => page);
      const searchParams = {
        page: 1,
        start: '2024-01-01T00:00:00.000Z',
        end: undefined,
        statuses: ['COMPLETED' as const],
        triggerTypes: []
      };

      const result = service.findRuns(SOUTH_ID, WORKFLOW_ID, searchParams);

      assert.strictEqual(result, page);
      assert.deepStrictEqual(configurationWorkflowService.findById.mock.calls[0].arguments, [SOUTH_ID, WORKFLOW_ID]);
      assert.deepStrictEqual(workflowRunRepository.findByWorkflowId.mock.calls[0].arguments, [WORKFLOW_ID, searchParams]);
    });
  });

  describe('findRunById', () => {
    it('should return the run when it exists and belongs to this workflow', () => {
      const detailedRun = { ...startedRun, workflowId: WORKFLOW_ID, entries: [], records: [] };
      workflowRunRepository.findById.mock.mockImplementation(() => detailedRun);

      const result = service.findRunById(SOUTH_ID, WORKFLOW_ID, 'runId1');

      assert.strictEqual(result, detailedRun);
      assert.deepStrictEqual(configurationWorkflowService.findById.mock.calls[0].arguments, [SOUTH_ID, WORKFLOW_ID]);
      assert.deepStrictEqual(workflowRunRepository.findById.mock.calls[0].arguments, ['runId1']);
    });

    it('should throw NotFoundError when the run does not exist', () => {
      workflowRunRepository.findById.mock.mockImplementation(() => null);

      assert.throws(() => service.findRunById(SOUTH_ID, WORKFLOW_ID, 'nonExistingId'), {
        message: 'Configuration workflow run "nonExistingId" not found'
      });
    });

    it('should throw NotFoundError when the run belongs to a different workflow', () => {
      workflowRunRepository.findById.mock.mockImplementation(() => ({ ...startedRun, workflowId: 'otherWorkflowId' }));

      assert.throws(() => service.findRunById(SOUTH_ID, WORKFLOW_ID, 'runId1'), {
        message: 'Configuration workflow run "runId1" not found'
      });
    });
  });

  describe('runScheduled', () => {
    it('should run with triggerType "scheduled" and a null triggeredBy on the run record', async () => {
      await service.runScheduled(SOUTH_ID, WORKFLOW_ID);

      assert.deepStrictEqual(workflowRunRepository.start.mock.calls[0].arguments, [WORKFLOW_ID, 'scheduled', null]);
    });

    it('should attribute Act mutations to "system" rather than a real user', async () => {
      south.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature', name: 'Temperature', type: 'Variable' }]);

      await service.runScheduled(SOUTH_ID, WORKFLOW_ID);

      assert.strictEqual(southService.prepareItem.mock.calls[0].arguments[3], 'system');
      assert.strictEqual(southConnectorRepository.claimItemForWorkflow.mock.calls[0].arguments[3], 'system');
    });

    it('should silently no-op (no throw) when the south connector is not registered in the engine', async () => {
      engine.hasSouth.mock.mockImplementation(() => false);
      await assert.doesNotReject(service.runScheduled(SOUTH_ID, WORKFLOW_ID));
      assert.strictEqual(workflowRunRepository.start.mock.calls.length, 0);
    });

    it('should silently no-op (no throw) when this workflow is already queued or running', async () => {
      mock.method(south, 'enqueueWorkflowRun', () => null);
      await assert.doesNotReject(service.runScheduled(SOUTH_ID, WORKFLOW_ID));
      assert.strictEqual(workflowRunRepository.start.mock.calls.length, 0);
    });

    it('should silently no-op (no throw) when the south connector is disabled - unlike runNow, a scheduled tick must respect it', async () => {
      south.isEnabled.mock.mockImplementation(() => false);
      const enqueueWorkflowRun = mock.method(south, 'enqueueWorkflowRun', () => null);
      await assert.doesNotReject(service.runScheduled(SOUTH_ID, WORKFLOW_ID));
      assert.strictEqual(workflowRunRepository.start.mock.calls.length, 0);
      assert.strictEqual(enqueueWorkflowRun.mock.calls.length, 0);
    });
  });

  describe('runNow and runScheduled share the south connector queue', () => {
    it('should enqueue onto the same connector so a scheduled tick is skipped while a manual run is in flight', async () => {
      // The real (unmocked, inherited) enqueueWorkflowRun tracks queued/running state per workflowId -
      // starting a manual run and, before it resolves, attempting a scheduled run for the same
      // workflow should hit that same backpressure guard.
      let releaseManualRun: () => void = () => undefined;
      south.discover.mock.mockImplementation(
        () =>
          new Promise(resolve => {
            releaseManualRun = () => resolve([]);
          })
      );

      const manualRunPromise = service.runNow(SOUTH_ID, WORKFLOW_ID, 'userTest');
      await service.runScheduled(SOUTH_ID, WORKFLOW_ID); // Should silently no-op, not throw.

      releaseManualRun();
      await manualRunPromise;

      assert.strictEqual(workflowRunRepository.start.mock.calls.length, 1);
    });
  });
});
