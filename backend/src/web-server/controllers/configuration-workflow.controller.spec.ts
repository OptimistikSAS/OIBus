import assert from 'node:assert/strict';
import { before, beforeEach, describe, it } from 'node:test';

import type { ConfigurationWorkflowCommandDTO, WorkflowPreviewResultDTO } from '../../../shared/model/api/configuration-workflow.model';
import { createPageFromArray } from '../../../shared/model/common/types';

import type { ConfigurationWorkflowEntity } from '../../model/configuration-workflow.model';
import type { WorkflowRunEntity } from '../../model/workflow-run.model';
import type ConfigurationWorkflowService from '../../service/configuration-workflow.service';
import type ConfigurationWorkflowRunService from '../../service/configuration-workflow-run.service';
import type UserService from '../../service/user.service';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createMock, createMockServices, fixTsoaModuleResolution, reloadModule } from '../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../express';
import type { ConfigurationWorkflowController as ConfigurationWorkflowControllerShape } from './configuration-workflow.controller';

const nodeRequire = require;

let ConfigurationWorkflowController: typeof ConfigurationWorkflowControllerShape;

before(() => {
  fixTsoaModuleResolution(nodeRequire);
  const mod = reloadModule<{ ConfigurationWorkflowController: typeof ConfigurationWorkflowControllerShape }>(
    nodeRequire,
    './configuration-workflow.controller'
  );
  ConfigurationWorkflowController = mod.ConfigurationWorkflowController;
});

const SOUTH_ID = testData.south.list[0].id;

const workflowEntity: ConfigurationWorkflowEntity = {
  id: 'workflowId1',
  name: 'Reactor discovery',
  description: null,
  southId: SOUTH_ID,
  discoveryScope: { rootNodeId: 'ns=1;s=Root' },
  identityKeyFields: ['nodeId'],
  fieldProcesses: [],
  addedFields: [],
  eligibilityFilter: [],
  itemFieldMapping: { name: '{{name}}' },
  pushToOIAnalytics: false,
  pushedFields: [],
  scanMode: null,
  enabled: true,
  createdBy: 'userTest',
  updatedBy: 'userTest',
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z'
};

const command: ConfigurationWorkflowCommandDTO = {
  id: null,
  name: 'Reactor discovery',
  description: null,
  discoveryScope: { rootNodeId: 'ns=1;s=Root' },
  identityKeyFields: ['nodeId'],
  fieldProcesses: [],
  addedFields: [],
  eligibilityFilter: [],
  itemFieldMapping: { name: '{{name}}' },
  pushToOIAnalytics: false,
  pushedFields: [],
  scanModeId: null,
  enabled: true
};

const runEntity: WorkflowRunEntity = {
  id: 'runId1',
  workflowId: 'workflowId1',
  triggerType: 'manual',
  status: 'COMPLETED',
  startedAt: '2024-01-01T00:00:00.000Z',
  completedAt: '2024-01-01T00:00:01.000Z',
  discoveredCount: 3,
  eligibleCount: 2,
  createdCount: 1,
  updatedCount: 1,
  disabledCount: 0,
  pushedCount: 0,
  entries: [],
  records: [],
  error: null,
  triggeredBy: 'userTest'
};

describe('ConfigurationWorkflowController', () => {
  let controller: ConfigurationWorkflowControllerShape;
  let configurationWorkflowService: Mocked<ConfigurationWorkflowService>;
  let configurationWorkflowRunService: Mocked<ConfigurationWorkflowRunService>;
  let userService: Mocked<UserService>;
  let mockRequest: Partial<CustomExpressRequest>;

  beforeEach(() => {
    configurationWorkflowService = createMock<ConfigurationWorkflowService>();
    configurationWorkflowRunService = createMock<ConfigurationWorkflowRunService>();
    userService = createMock<UserService>();
    userService.getUserInfo.mock.mockImplementation((userId: string) => ({ id: userId, friendlyName: `Friendly ${userId}` }));
    mockRequest = {
      services: createMockServices({ configurationWorkflowService, configurationWorkflowRunService, userService }),
      user: { id: 'userTest', login: 'testUser' }
    } as Partial<CustomExpressRequest>;
    controller = new ConfigurationWorkflowController();
  });

  describe('list()', () => {
    it('should list workflows for a south connector', () => {
      configurationWorkflowService.findBySouthId.mock.mockImplementation(() => [workflowEntity]);

      const result = controller.list(SOUTH_ID, mockRequest as CustomExpressRequest);

      assert.strictEqual(configurationWorkflowService.findBySouthId.mock.calls.length, 1);
      assert.strictEqual(configurationWorkflowService.findBySouthId.mock.calls[0].arguments[0], SOUTH_ID);
      assert.strictEqual(result.length, 1);
      assert.strictEqual(result[0].id, 'workflowId1');
      assert.strictEqual(result[0].name, 'Reactor discovery');
      assert.strictEqual(result[0].scanMode, null);
    });
  });

  describe('get()', () => {
    it('should get a workflow by id', () => {
      configurationWorkflowService.findById.mock.mockImplementation(() => workflowEntity);

      const result = controller.get(SOUTH_ID, 'workflowId1', mockRequest as CustomExpressRequest);

      assert.deepStrictEqual(configurationWorkflowService.findById.mock.calls[0].arguments, [SOUTH_ID, 'workflowId1']);
      assert.strictEqual(result.id, 'workflowId1');
    });

    it('should resolve scanMode to a DTO when set', () => {
      configurationWorkflowService.findById.mock.mockImplementation(() => ({ ...workflowEntity, scanMode: testData.scanMode.list[0] }));

      const result = controller.get(SOUTH_ID, 'workflowId1', mockRequest as CustomExpressRequest);

      assert.strictEqual(result.scanMode?.id, testData.scanMode.list[0].id);
    });
  });

  describe('create()', () => {
    it('should create a workflow using the authenticated user as creator', () => {
      configurationWorkflowService.create.mock.mockImplementation(() => workflowEntity);

      const result = controller.create(SOUTH_ID, command, mockRequest as CustomExpressRequest);

      assert.deepStrictEqual(configurationWorkflowService.create.mock.calls[0].arguments, [SOUTH_ID, command, 'userTest']);
      assert.strictEqual(result.id, 'workflowId1');
    });
  });

  describe('update()', () => {
    it('should update a workflow and return the refreshed DTO', () => {
      configurationWorkflowService.update.mock.mockImplementation(() => ({ ...workflowEntity, name: 'Updated name' }));

      const result = controller.update(SOUTH_ID, 'workflowId1', command, mockRequest as CustomExpressRequest);

      assert.deepStrictEqual(configurationWorkflowService.update.mock.calls[0].arguments, [SOUTH_ID, 'workflowId1', command, 'userTest']);
      assert.strictEqual(result.name, 'Updated name');
    });
  });

  describe('delete()', () => {
    it('should delete a workflow', () => {
      configurationWorkflowService.delete.mock.mockImplementation(() => undefined);

      controller.delete(SOUTH_ID, 'workflowId1', mockRequest as CustomExpressRequest);

      assert.deepStrictEqual(configurationWorkflowService.delete.mock.calls[0].arguments, [SOUTH_ID, 'workflowId1', 'userTest']);
    });
  });

  describe('run()', () => {
    it('should run a workflow now and return the resulting run DTO', async () => {
      configurationWorkflowRunService.runNow.mock.mockImplementation(async () => runEntity);

      const result = await controller.run(SOUTH_ID, 'workflowId1', mockRequest as CustomExpressRequest);

      assert.deepStrictEqual(configurationWorkflowRunService.runNow.mock.calls[0].arguments, [SOUTH_ID, 'workflowId1', 'userTest']);
      assert.strictEqual(result.id, 'runId1');
      assert.strictEqual(result.status, 'COMPLETED');
      assert.strictEqual(result.createdCount, 1);
      assert.deepStrictEqual(result.triggeredBy, { id: 'userTest', friendlyName: 'Friendly userTest' });
    });

    it('should leave triggeredBy null for a scheduled run', async () => {
      configurationWorkflowRunService.runNow.mock.mockImplementation(async () => ({
        ...runEntity,
        triggerType: 'scheduled' as const,
        triggeredBy: null
      }));

      const result = await controller.run(SOUTH_ID, 'workflowId1', mockRequest as CustomExpressRequest);

      assert.strictEqual(result.triggeredBy, null);
      assert.strictEqual(userService.getUserInfo.mock.calls.length, 0);
    });
  });

  describe('preview()', () => {
    it('should preview a workflow without running it', async () => {
      const previewResult: WorkflowPreviewResultDTO = {
        discoveredCount: 2,
        eligibleCount: 1,
        entries: [{ key: 'nodeId=x', status: 'new', record: { nodeId: 'x' }, previousMetadata: null }],
        records: [],
        samples: { nodeId: ['x'] }
      };
      configurationWorkflowRunService.preview.mock.mockImplementation(async () => previewResult);

      const result = await controller.preview(SOUTH_ID, 'workflowId1', mockRequest as CustomExpressRequest);

      assert.deepStrictEqual(configurationWorkflowRunService.preview.mock.calls[0].arguments, [SOUTH_ID, 'workflowId1']);
      assert.deepStrictEqual(result, previewResult);
    });
  });

  describe('listRuns()', () => {
    it('should list a workflow run history page', () => {
      const page = createPageFromArray([runEntity], 50, 0);
      configurationWorkflowRunService.findRuns.mock.mockImplementation(() => page);

      const result = controller.listRuns(SOUTH_ID, 'workflowId1', mockRequest as CustomExpressRequest, 1);

      assert.deepStrictEqual(configurationWorkflowRunService.findRuns.mock.calls[0].arguments, [
        SOUTH_ID,
        'workflowId1',
        { page: 1, start: undefined, end: undefined, statuses: [], triggerTypes: [] }
      ]);
      assert.strictEqual(result.content.length, 1);
      assert.strictEqual(result.content[0].id, 'runId1');
      assert.deepStrictEqual(result.content[0].triggeredBy, { id: 'userTest', friendlyName: 'Friendly userTest' });
    });

    it('should default page to 0 and every filter to empty', () => {
      configurationWorkflowRunService.findRuns.mock.mockImplementation(() => createPageFromArray([], 50, 0));

      controller.listRuns(SOUTH_ID, 'workflowId1', mockRequest as CustomExpressRequest);

      assert.deepStrictEqual(configurationWorkflowRunService.findRuns.mock.calls[0].arguments[2], {
        page: 0,
        start: undefined,
        end: undefined,
        statuses: [],
        triggerTypes: []
      });
    });

    it('should parse comma-separated status/triggerType filters and pass the date range through as-is', () => {
      configurationWorkflowRunService.findRuns.mock.mockImplementation(() => createPageFromArray([], 50, 0));

      controller.listRuns(
        SOUTH_ID,
        'workflowId1',
        mockRequest as CustomExpressRequest,
        0,
        '2024-01-01T00:00:00.000Z',
        '2024-01-02T00:00:00.000Z',
        'COMPLETED,ERRORED',
        'manual,scheduled'
      );

      assert.deepStrictEqual(configurationWorkflowRunService.findRuns.mock.calls[0].arguments[2], {
        page: 0,
        start: '2024-01-01T00:00:00.000Z',
        end: '2024-01-02T00:00:00.000Z',
        statuses: ['COMPLETED', 'ERRORED'],
        triggerTypes: ['manual', 'scheduled']
      });
    });
  });

  describe('getRun()', () => {
    it("should return one run's full detail, including its discovered payload", () => {
      const withPayload: WorkflowRunEntity = {
        ...runEntity,
        entries: [{ key: 'nodeId=x', status: 'new', record: { nodeId: 'x' }, previousMetadata: null }]
      };
      configurationWorkflowRunService.findRunById.mock.mockImplementation(() => withPayload);

      const result = controller.getRun(SOUTH_ID, 'workflowId1', 'runId1', mockRequest as CustomExpressRequest);

      assert.deepStrictEqual(configurationWorkflowRunService.findRunById.mock.calls[0].arguments, [SOUTH_ID, 'workflowId1', 'runId1']);
      assert.strictEqual(result.id, 'runId1');
      assert.deepStrictEqual(result.entries, withPayload.entries);
      assert.deepStrictEqual(result.records, []);
      assert.deepStrictEqual(result.triggeredBy, { id: 'userTest', friendlyName: 'Friendly userTest' });
    });
  });
});
