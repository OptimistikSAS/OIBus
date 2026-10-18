import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import { ConfigurationWorkflowCommandDTO } from '../../shared/model/api/configuration-workflow.model';
import {
  SouthConnectorCommandDTO,
  SouthConnectorItemCommandDTO,
  SouthItemGroupCommandDTO
} from '../../shared/model/api/south-connector.model';
import { OIBusContent } from '../../shared/model/common/content.model';
import { SouthItemSettings, SouthSettings } from '../../shared/model/connector/south-settings.model';

import {
  SouthConnectorEntity,
  SouthConnectorEntityLight,
  SouthConnectorItemEntity,
  SouthItemGroupEntity
} from '../model/south-connector.model';
import { NotFoundError, OIBusValidationError } from '../model/types';
import DataStreamEngineMock from '../tests/__mocks__/data-stream-engine.mock';
import SouthCacheRepositoryMock from '../tests/__mocks__/repository/cache/south-cache-repository.mock';
import CertificateRepositoryMock from '../tests/__mocks__/repository/config/certificate-repository.mock';
import OIAnalyticsRegistrationRepositoryMock from '../tests/__mocks__/repository/config/oianalytics-registration-repository.mock';
import ScanModeRepositoryMock from '../tests/__mocks__/repository/config/scan-mode-repository.mock';
import SouthConnectorRepositoryMock from '../tests/__mocks__/repository/config/south-connector-repository.mock';
import SouthItemGroupRepositoryMock from '../tests/__mocks__/repository/config/south-item-group-repository.mock';
import LogRepositoryMock from '../tests/__mocks__/repository/log/log-repository.mock';
import SouthMetricsRepositoryMock from '../tests/__mocks__/repository/metrics/south-metrics-repository.mock';
import EncryptionServiceMock from '../tests/__mocks__/service/encryption-service.mock';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import OIAnalyticsMessageServiceMock from '../tests/__mocks__/service/oia/oianalytics-message-service.mock';
import TransformerServiceMock from '../tests/__mocks__/service/transformer-service.mock';
import SouthConnectorMock from '../tests/__mocks__/south-connector.mock';
import testData from '../tests/utils/test-data';
import { mockModule, reloadModule, seq } from '../tests/utils/test-utils';
import { toScanModeDTO } from './scan-mode.service';
import type SouthServiceType from './south.service';
import type {
  copySouthItemCommandToSouthItemEntity as copySouthItemCommandToSouthItemEntityType,
  southManifestList as southManifestListType,
  toSouthConnectorDTO as toSouthConnectorDTOType,
  toSouthConnectorItemDTO as toSouthConnectorItemDTOType,
  toSouthConnectorLightDTO as toSouthConnectorLightDTOType,
  toSouthItemGroupDTO as toSouthItemGroupDTOType
} from './south.service';

const nodeRequire = createRequire(import.meta.url);

let mockUtils: Record<string, ReturnType<typeof mock.fn>>;
let mockBuildSouth: ReturnType<typeof mock.fn>;
let mockSouthConnectorFactory: Record<string, unknown>;

let SouthService: new (...args: Array<unknown>) => InstanceType<typeof SouthServiceType>;
let southManifestList: typeof southManifestListType;
let toSouthConnectorDTO: typeof toSouthConnectorDTOType;
let toSouthConnectorItemDTO: typeof toSouthConnectorItemDTOType;
let toSouthConnectorLightDTO: typeof toSouthConnectorLightDTOType;
let toSouthItemGroupDTO: typeof toSouthItemGroupDTOType;
let copySouthItemCommandToSouthItemEntity: typeof copySouthItemCommandToSouthItemEntityType;

before(() => {
  mockUtils = {
    checkScanMode: mock.fn(),
    checkGroups: mock.fn(),
    parseCsvImport: mock.fn(() => []),
    stringToBoolean: mock.fn(() => true),
    generateRandomId: mock.fn(() => 'exploreSessionId')
  };

  mockBuildSouth = mock.fn();
  mockSouthConnectorFactory = { __esModule: true, buildSouth: mockBuildSouth };

  const encryptionServiceMock = new EncryptionServiceMock('', '');

  mockModule(nodeRequire, './utils', mockUtils);
  mockModule(nodeRequire, '../service/utils', mockUtils);
  mockModule(nodeRequire, '../south/south-connector-factory', mockSouthConnectorFactory);
  mockModule(nodeRequire, './encryption.service', { encryptionService: encryptionServiceMock });
  mockModule(nodeRequire, '../web-server/controllers/validators/joi.validator', {
    default: class {
      validateSettings = mock.fn(async () => undefined);
      validate = mock.fn(async () => undefined);
    }
  });
  mockModule(nodeRequire, './metrics/south-connector-metrics.service', { default: class {} });

  const mod = reloadModule<{
    default: new (...args: Array<unknown>) => InstanceType<typeof SouthServiceType>;
    southManifestList: typeof southManifestListType;
    toSouthConnectorDTO: typeof toSouthConnectorDTOType;
    toSouthConnectorItemDTO: typeof toSouthConnectorItemDTOType;
    toSouthConnectorLightDTO: typeof toSouthConnectorLightDTOType;
    toSouthItemGroupDTO: typeof toSouthItemGroupDTOType;
    copySouthItemCommandToSouthItemEntity: typeof copySouthItemCommandToSouthItemEntityType;
  }>(nodeRequire, './south.service');

  SouthService = mod.default;
  southManifestList = mod.southManifestList;
  toSouthConnectorDTO = mod.toSouthConnectorDTO;
  toSouthConnectorItemDTO = mod.toSouthConnectorItemDTO;
  toSouthConnectorLightDTO = mod.toSouthConnectorLightDTO;
  toSouthItemGroupDTO = mod.toSouthItemGroupDTO;
  copySouthItemCommandToSouthItemEntity = mod.copySouthItemCommandToSouthItemEntity;
});

const localWorkflowCommand: ConfigurationWorkflowCommandDTO = {
  id: null,
  name: 'local',
  discoveryScope: { rootNodeId: 'ns=1;s=Root' },
  identityKeyFields: ['nodeId'],
  eligibilityFilter: [],
  itemFieldMapping: { name: '{{name}}' },
  pushToOIAnalytics: false,
  scanModeId: testData.scanMode.list[0].id,
  enabled: true
};

describe('South Service', () => {
  let service: InstanceType<typeof SouthServiceType>;
  let southConnectorRepository: SouthConnectorRepositoryMock;
  let logRepository: LogRepositoryMock;
  let southMetricsRepository: SouthMetricsRepositoryMock;
  let southCacheRepository: SouthCacheRepositoryMock;
  let scanModeRepository: ScanModeRepositoryMock;
  let oIAnalyticsRegistrationRepository: OIAnalyticsRegistrationRepositoryMock;
  let certificateRepository: CertificateRepositoryMock;
  let oIAnalyticsMessageService: OIAnalyticsMessageServiceMock;
  let engine: DataStreamEngineMock;
  let southItemGroupRepository: SouthItemGroupRepositoryMock;
  let transformerService: TransformerServiceMock;
  let mockedSouth1: SouthConnectorMock;
  let logger: PinoLogger;
  let validator: { validateSettings: ReturnType<typeof mock.fn>; validate: ReturnType<typeof mock.fn> };

  beforeEach(() => {
    logger = new PinoLogger();
    southConnectorRepository = new SouthConnectorRepositoryMock();
    logRepository = new LogRepositoryMock();
    southMetricsRepository = new SouthMetricsRepositoryMock();
    southCacheRepository = new SouthCacheRepositoryMock();
    scanModeRepository = new ScanModeRepositoryMock();
    oIAnalyticsRegistrationRepository = new OIAnalyticsRegistrationRepositoryMock();
    certificateRepository = new CertificateRepositoryMock();
    oIAnalyticsMessageService = new OIAnalyticsMessageServiceMock();
    engine = new DataStreamEngineMock(logger);
    southItemGroupRepository = new SouthItemGroupRepositoryMock();
    transformerService = new TransformerServiceMock();

    validator = {
      validateSettings: mock.fn(async () => undefined),
      validate: mock.fn(async () => undefined)
    };

    mockedSouth1 = new SouthConnectorMock(testData.south.list[0]);
    mockBuildSouth.mock.resetCalls();
    mockBuildSouth.mock.mockImplementation(() => mockedSouth1);
    mockUtils.stringToBoolean.mock.resetCalls();
    mockUtils.stringToBoolean.mock.mockImplementation(() => true);
    mockUtils.checkScanMode.mock.resetCalls();
    // Default to resolving successfully, matching checkScanMode's real contract (it always either
    // returns a scan mode or throws — never returns a falsy value) — copySouthItemCommandToSouthItemEntity
    // now validates that an enabled item ends up with a scan mode or a group, so leaving this mock's
    // default return value as `undefined` would trip that validation for every test that doesn't care
    // about scan mode resolution specifically. Tests exercising scan-mode-resolution behavior itself
    // still override this per-test.
    mockUtils.checkScanMode.mock.mockImplementation(() => testData.scanMode.list[0]);
    mockUtils.checkGroups.mock.resetCalls();

    southConnectorRepository.findAllSouth.mock.mockImplementation(() => []);
    southConnectorRepository.findSouthById.mock.mockImplementation(() => testData.south.list[0]);
    southConnectorRepository.findItemById.mock.mockImplementation(() => testData.south.list[0].items[0]);
    scanModeRepository.findAll.mock.mockImplementation(() => testData.scanMode.list);

    service = new SouthService(
      validator,
      southConnectorRepository,
      logRepository,
      southMetricsRepository,
      southCacheRepository,
      scanModeRepository,
      oIAnalyticsRegistrationRepository,
      certificateRepository,
      oIAnalyticsMessageService,
      engine,
      southItemGroupRepository,
      transformerService
    );
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should retrieve a list of south manifest', () => {
    const list = service.listManifest();
    assert.ok(list !== undefined);
  });

  it('should retrieve a manifest', () => {
    const consoleManifest = service.getManifest('folder-scanner');
    assert.deepStrictEqual(consoleManifest, southManifestList[0]);
  });

  it('should throw an error if manifest is not found', () => {
    assert.throws(() => service.getManifest('bad'), new NotFoundError(`South manifest "bad" not found`));
  });

  it('should get all south connector settings', () => {
    service.list();
    assert.strictEqual(southConnectorRepository.findAllSouth.mock.calls.length, 1);
  });

  it('should get a south connector', () => {
    service.findById(testData.south.list[0].id);
    assert.strictEqual(southConnectorRepository.findSouthById.mock.calls.length, 1);
    assert.deepStrictEqual(southConnectorRepository.findSouthById.mock.calls[0].arguments, [testData.south.list[0].id]);
  });

  it('should throw an error when south connector does not exist', () => {
    southConnectorRepository.findSouthById.mock.mockImplementation(() => null);

    assert.throws(() => service.findById(testData.south.list[0].id), new NotFoundError(`South "${testData.south.list[0].id}" not found`));
    assert.strictEqual(southConnectorRepository.findSouthById.mock.calls.length, 1);
    assert.deepStrictEqual(southConnectorRepository.findSouthById.mock.calls[0].arguments, [testData.south.list[0].id]);
  });

  it('should create a south connector', async () => {
    service.retrieveSecretsFromSouth = mock.fn(() => testData.south.list[0]);

    await service.create(testData.south.command, testData.south.list[0].id, 'userTest');

    assert.strictEqual(southConnectorRepository.saveSouth.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.strictEqual((service.retrieveSecretsFromSouth as Mock<typeof service.retrieveSecretsFromSouth>).mock.calls.length, 1);
    assert.strictEqual(engine.createSouth.mock.calls.length, 1);
    assert.strictEqual(engine.startSouth.mock.calls.length, 1);
  });

  it("should leave a south connector's workflows untouched when its command predates them", async () => {
    const { configurationWorkflows: _configurationWorkflows, ...commandWithoutWorkflows } = testData.south.command;

    await service.create(commandWithoutWorkflows as SouthConnectorCommandDTO, null, 'userTest');
    await service.update(testData.south.list[0].id, commandWithoutWorkflows as SouthConnectorCommandDTO, 'userTest');

    assert.strictEqual(southConnectorRepository.saveSouth.mock.calls[0].arguments[2], undefined);
    assert.strictEqual(southConnectorRepository.saveSouth.mock.calls[1].arguments[2], undefined);
    assert.strictEqual(engine.reloadWorkflows.mock.calls.length, 0);
  });

  it('should create a south connector with its configuration workflows', async () => {
    service.retrieveSecretsFromSouth = mock.fn(() => null);

    await service.create({ ...testData.south.command, configurationWorkflows: [localWorkflowCommand] }, null, 'userTest');

    assert.deepStrictEqual(southConnectorRepository.saveSouth.mock.calls[0].arguments[2], [
      {
        id: null,
        name: 'local',
        discoveryScope: { rootNodeId: 'ns=1;s=Root' },
        identityKeyFields: ['nodeId'],
        eligibilityFilter: [],
        itemFieldMapping: { name: '{{name}}' },
        pushToOIAnalytics: false,
        scanMode: testData.scanMode.list[0],
        enabled: true
      }
    ]);
    assert.strictEqual(engine.reloadWorkflows.mock.calls.length, 1);
  });

  it('should create a south connector with items having groupName and create group when it does not exist', async () => {
    service.retrieveSecretsFromSouth = mock.fn(() => null);

    const newGroup: SouthItemGroupEntity = {
      id: 'newGroupId',
      name: 'New Group',
      southId: 'newSouthId',
      scanMode: testData.scanMode.list[0],
      items: [],
      startTimeOffset: null,
      endTimeOffset: null,
      maxReadInterval: null,
      recoveryStrategy: null,
      cachingStrategy: null,
      readDelay: 0,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };

    southItemGroupRepository.findByNameAndSouthId.mock.mockImplementation(() => null);
    southItemGroupRepository.create.mock.mockImplementation(() => newGroup);
    southItemGroupRepository.findById.mock.mockImplementation((id: string) => {
      if (id === 'newGroupId') {
        return newGroup;
      }
      return null;
    });

    let callCount = 0;
    southConnectorRepository.saveSouth.mock.mockImplementation((south: SouthConnectorEntity<SouthSettings, SouthItemSettings>) => {
      if (callCount === 0 && !south.id) {
        south.id = 'newSouthId';
      }
      callCount++;
    });

    const command = JSON.parse(JSON.stringify(testData.south.command));
    command.items[0].groupName = 'New Group';
    command.items[0].groupId = null;

    await service.create(command, null, 'userTest');

    assert.strictEqual(southConnectorRepository.saveSouth.mock.calls.length, 1);
  });

  it('should create a south connector with items having groupName and use existing group when it already exists', async () => {
    service.retrieveSecretsFromSouth = mock.fn(() => null);

    const existingGroup: SouthItemGroupEntity = {
      id: 'existingGroupId',
      name: 'Existing Group',
      southId: 'newSouthId',
      scanMode: testData.scanMode.list[0],
      items: [],
      startTimeOffset: null,
      endTimeOffset: null,
      maxReadInterval: null,
      recoveryStrategy: null,
      cachingStrategy: null,
      readDelay: 0,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };

    let callCount = 0;
    southConnectorRepository.saveSouth.mock.mockImplementation((south: SouthConnectorEntity<SouthSettings, SouthItemSettings>) => {
      if (callCount === 0 && !south.id) {
        south.id = 'newSouthId';
      }
      callCount++;
    });

    southItemGroupRepository.findByNameAndSouthId.mock.mockImplementation(() => existingGroup);
    southItemGroupRepository.findById.mock.mockImplementation(() => existingGroup);

    const command = JSON.parse(JSON.stringify(testData.south.command));
    command.items[0].groupName = 'Existing Group';
    command.items[0].groupId = null;

    await service.create(command, null, 'userTest');

    assert.strictEqual(southConnectorRepository.saveSouth.mock.calls.length, 1);
    assert.strictEqual(southItemGroupRepository.create.mock.calls.length, 0);
  });

  it('should create a south connector with retrieveSecretsFromSouth when item has no id', async () => {
    service.retrieveSecretsFromSouth = mock.fn(() => testData.south.list[0]);

    const command = JSON.parse(JSON.stringify(testData.south.command));
    command.items[0].id = null;

    await service.create(command, testData.south.list[0].id, 'userTest');

    assert.strictEqual(southConnectorRepository.saveSouth.mock.calls.length, 1);
    assert.strictEqual((service.retrieveSecretsFromSouth as Mock<typeof service.retrieveSecretsFromSouth>).mock.calls.length, 1);
  });

  it('should not create south connector if disabled', async () => {
    service.retrieveSecretsFromSouth = mock.fn(() => null);

    const command = JSON.parse(JSON.stringify(testData.south.command));
    command.enabled = false;
    await service.create(command, null, 'userTest');
    assert.strictEqual(southConnectorRepository.saveSouth.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.strictEqual(engine.createSouth.mock.calls.length, 1);
    assert.strictEqual(engine.startSouth.mock.calls.length, 0);
  });

  it('should not create a south connector with duplicate name', async () => {
    service.retrieveSecretsFromSouth = mock.fn(() => null);
    southConnectorRepository.findAllSouth.mock.mockImplementation(() => [
      { ...testData.south.list[0], id: 'existing-id', name: testData.south.command.name } satisfies SouthConnectorEntityLight
    ]);

    await assert.rejects(
      async () => service.create(testData.south.command, null, 'userTest'),
      new OIBusValidationError(`South connector name "${testData.south.command.name}" already exists`)
    );
  });

  it('should update a south connector', async () => {
    southConnectorRepository.findAllSouth.mock.mockImplementation(() => testData.south.list);
    await service.update(testData.south.list[0].id, testData.south.command, 'userTest');

    assert.strictEqual(southConnectorRepository.saveSouth.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.strictEqual(engine.reloadSouth.mock.calls.length, 1);
  });

  it('should update a south connector and sync its configuration workflows', async () => {
    const remoteWorkflowCommand: ConfigurationWorkflowCommandDTO = {
      ...localWorkflowCommand,
      id: 'workflowId1',
      name: 'remote',
      identityKeyFields: ['discarded for a remote workflow'],
      itemFieldMapping: null,
      pushToOIAnalytics: true,
      scanModeId: null
    };

    await service.update(
      testData.south.list[0].id,
      { ...testData.south.command, configurationWorkflows: [localWorkflowCommand, remoteWorkflowCommand] },
      'userTest'
    );

    const workflows = southConnectorRepository.saveSouth.mock.calls[0].arguments[2]!;
    assert.deepStrictEqual(
      workflows.map(workflow => ({ id: workflow.id, identityKeyFields: workflow.identityKeyFields, scanMode: workflow.scanMode })),
      [
        { id: null, identityKeyFields: ['nodeId'], scanMode: testData.scanMode.list[0] },
        { id: 'workflowId1', identityKeyFields: [], scanMode: null }
      ]
    );
    assert.deepStrictEqual(engine.reloadWorkflows.mock.calls[0].arguments, [testData.south.list[0].id]);
    // Saving a remote workflow while unregistered is allowed, but warned about
    assert.strictEqual((engine.logger.warn as unknown as Mock<() => void>).mock.calls.length, 1);
  });

  it('should reject a south connector command with two configuration workflows of the same name', async () => {
    await assert.rejects(
      service.update(
        testData.south.list[0].id,
        { ...testData.south.command, configurationWorkflows: [localWorkflowCommand, { ...localWorkflowCommand, id: 'workflowId1' }] },
        'userTest'
      ),
      new OIBusValidationError('A configuration workflow with name "local" already exists for this south connector')
    );
    assert.strictEqual(southConnectorRepository.saveSouth.mock.calls.length, 0);
  });

  it('should reject a south connector command with an invalid configuration workflow', async () => {
    await assert.rejects(
      service.update(
        testData.south.list[0].id,
        { ...testData.south.command, configurationWorkflows: [{ ...localWorkflowCommand, identityKeyFields: [] }] },
        'userTest'
      ),
      new OIBusValidationError('A configuration workflow creating/updating items requires at least one identity key field')
    );
    assert.strictEqual(southConnectorRepository.saveSouth.mock.calls.length, 0);
  });

  it('should update a south connector with a new unique name', async () => {
    const command = JSON.parse(JSON.stringify(testData.south.command));
    command.name = 'Updated South Name';
    southConnectorRepository.findAllSouth.mock.mockImplementation(() => testData.south.list);

    await service.update(testData.south.list[0].id, command, 'userTest');

    assert.strictEqual(southConnectorRepository.saveSouth.mock.calls.length, 1);
    assert.strictEqual(engine.reloadSouth.mock.calls.length, 1);
  });

  it('should update a south connector and map groups from the command onto the entity', async () => {
    const command = JSON.parse(JSON.stringify(testData.south.command));
    const groupCommand: SouthItemGroupCommandDTO = {
      id: 'existingGroupId',
      standardSettings: {
        name: 'My Group',
        scanModeId: testData.scanMode.list[0].id
      },
      historySettings: {
        startTimeOffset: 5,
        endTimeOffset: 10,
        maxReadInterval: 3600,
        readDelay: 200,
        recoveryStrategy: 'oldest',
        cachingStrategy: null
      }
    };
    command.groups = [groupCommand];
    southConnectorRepository.findAllSouth.mock.mockImplementation(() => testData.south.list);
    mockUtils.checkScanMode.mock.mockImplementation(() => testData.scanMode.list[0]);

    await service.update(testData.south.list[0].id, command, 'userTest');

    assert.strictEqual(southConnectorRepository.saveSouth.mock.calls.length, 1);
    const savedEntity = southConnectorRepository.saveSouth.mock.calls[0].arguments[0] as SouthConnectorEntity<
      SouthSettings,
      SouthItemSettings
    >;
    assert.strictEqual(savedEntity.groups.length, 1);
    assert.deepStrictEqual(savedEntity.groups[0], {
      id: 'existingGroupId',
      name: 'My Group',
      startTimeOffset: 5,
      endTimeOffset: 10,
      maxReadInterval: 3600,
      readDelay: 200,
      recoveryStrategy: 'oldest',
      cachingStrategy: null,
      scanMode: testData.scanMode.list[0]
    });
  });

  it('should update a south connector and set createdBy on new items', async () => {
    const command = JSON.parse(JSON.stringify(testData.south.command));
    command.items[0].id = '';
    southConnectorRepository.findAllSouth.mock.mockImplementation(() => testData.south.list);

    await service.update(testData.south.list[0].id, command, 'user1');

    assert.strictEqual(southConnectorRepository.saveSouth.mock.calls.length, 1);
  });

  it('should update a south connector and not set createdBy on existing items', async () => {
    const command = JSON.parse(JSON.stringify(testData.south.command));
    command.items[0].id = testData.south.list[0].items[0].id;
    southConnectorRepository.findAllSouth.mock.mockImplementation(() => testData.south.list);

    await service.update(testData.south.list[0].id, command, 'user1');

    assert.strictEqual(southConnectorRepository.saveSouth.mock.calls.length, 1);
    const savedEntity = southConnectorRepository.saveSouth.mock.calls[0].arguments[0] as {
      items: Array<{ id: string; updatedBy?: string }>;
    };
    const existingItem = savedEntity.items.find(item => item.id === testData.south.list[0].items[0].id);
    assert.ok(existingItem !== undefined);
    assert.strictEqual(existingItem!.updatedBy, 'user1');
  });

  it('should not update a south connector whose item settings do not match the manifest', async () => {
    validator.validateSettings.mock.mockImplementation(
      seq(
        async () => undefined, // connector settings
        async () => {
          throw new Error('"regex" must be a string');
        }
      )
    );

    await assert.rejects(
      service.update(testData.south.list[0].id, testData.south.command, 'userTest'),
      new Error('"regex" must be a string')
    );
    assert.strictEqual(validator.validateSettings.mock.calls[1].arguments[1], testData.south.command.items[0].settings);
    assert.strictEqual(southConnectorRepository.saveSouth.mock.calls.length, 0);
  });

  it('should not update a south connector with duplicate name', async () => {
    const command = JSON.parse(JSON.stringify(testData.south.command));
    command.name = 'Duplicate Name';
    southConnectorRepository.findAllSouth.mock.mockImplementation(() => [
      { ...testData.south.list[0], id: 'other-id', name: 'Duplicate Name' } satisfies SouthConnectorEntityLight
    ]);

    await assert.rejects(
      async () => service.update(testData.south.list[0].id, command, 'userTest'),
      new OIBusValidationError(`South connector name "Duplicate Name" already exists`)
    );
  });

  it('should delete a south connector', async () => {
    await service.delete(testData.south.list[0].id, 'userTest');

    assert.deepStrictEqual(engine.deleteSouth.mock.calls[0].arguments, [testData.south.list[0]]);
    assert.deepStrictEqual(southConnectorRepository.deleteSouth.mock.calls[0].arguments, [testData.south.list[0].id, 'userTest']);
    assert.deepStrictEqual(logRepository.deleteLogsByScopeId.mock.calls[0].arguments, ['south', testData.south.list[0].id]);
    assert.deepStrictEqual(southMetricsRepository.removeMetrics.mock.calls[0].arguments, [testData.south.list[0].id]);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
  });

  it('should start south', async () => {
    await service.start(testData.south.list[0].id);

    assert.deepStrictEqual(southConnectorRepository.start.mock.calls[0].arguments, [testData.south.list[0].id]);
    assert.deepStrictEqual(engine.startSouth.mock.calls[0].arguments, [testData.south.list[0].id]);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
  });

  it('should stop south', async () => {
    await service.stop(testData.south.list[0].id);

    assert.deepStrictEqual(southConnectorRepository.stop.mock.calls[0].arguments, [testData.south.list[0].id]);
    assert.deepStrictEqual(engine.stopSouth.mock.calls[0].arguments, [testData.south.list[0].id]);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
  });

  it('should get a south metric', () => {
    service.getSouthMetric(testData.south.list[0].id);
    assert.deepStrictEqual(engine.getSouthMetrics.mock.calls[0].arguments, [testData.south.list[0].id]);
  });

  it('should test a south connector in creation mode', async () => {
    await service.testSouth('create', testData.south.command.type, testData.south.command.settings);

    assert.strictEqual(mockBuildSouth.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1.testConnection.mock.calls.length, 1);
  });

  it('should test a south connector in edit mode', async () => {
    await service.testSouth(testData.south.list[0].id, testData.south.command.type, testData.south.command.settings);

    assert.strictEqual(mockBuildSouth.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1.testConnection.mock.calls.length, 1);
  });

  it('should test item in creation mode', async () => {
    await service.testItem(
      'create',
      testData.south.command.type,
      testData.south.itemCommand.name,
      testData.south.command.settings,
      testData.south.itemCommand.settings,
      testData.south.itemTestingSettings
    );

    assert.strictEqual(mockBuildSouth.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1.testItem.mock.calls.length, 1);
  });

  it('should test item in edit mode', async () => {
    await service.testItem(
      testData.south.list[0].id,
      testData.south.command.type,
      testData.south.itemCommand.name,
      testData.south.command.settings,
      testData.south.itemCommand.settings,
      testData.south.itemTestingSettings
    );

    assert.strictEqual(mockBuildSouth.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1.testItem.mock.calls.length, 1);
  });

  it('should test a discovery query in creation mode', async () => {
    (mockedSouth1.hasConfigurationDiscovery as unknown as Mock<() => boolean>).mock.mockImplementation(() => true);
    mockedSouth1.discover.mock.mockImplementation(async () => [{ name: 'sensor1', unit: 'C' }]);

    const result = await service.testDiscoveryQuery('create', testData.south.command.type, testData.south.command.settings, 'SELECT 1');

    assert.strictEqual(mockBuildSouth.mock.calls.length, 1);
    assert.deepStrictEqual(mockedSouth1.discover.mock.calls[0].arguments, [{ query: 'SELECT 1' }]);
    assert.deepStrictEqual(result, [{ name: 'sensor1', unit: 'C' }]);
  });

  it('should discover on a throwaway connector and stop it afterward', async () => {
    (mockedSouth1.hasConfigurationDiscovery as unknown as Mock<() => boolean>).mock.mockImplementation(() => true);
    mockedSouth1.discover.mock.mockImplementation(async () => [{ nodeId: 'ns=1;s=Temperature' }]);

    const result = await service.discover('create', testData.south.command.type, testData.south.command.settings, { rootNodeId: 'root' });

    assert.deepStrictEqual(result, [{ nodeId: 'ns=1;s=Temperature' }]);
    assert.deepStrictEqual(mockedSouth1.discover.mock.calls[0].arguments, [{ rootNodeId: 'root' }]);
    assert.strictEqual(mockedSouth1.stop.mock.calls.length, 1);
  });

  it('should stop the throwaway connector even when discovery fails', async () => {
    (mockedSouth1.hasConfigurationDiscovery as unknown as Mock<() => boolean>).mock.mockImplementation(() => true);
    mockedSouth1.discover.mock.mockImplementation(async () => {
      throw new Error('browse failed');
    });

    await assert.rejects(service.discover('create', testData.south.command.type, testData.south.command.settings, {}), /browse failed/);
    assert.strictEqual(mockedSouth1.stop.mock.calls.length, 1);
  });

  it('should discover on the live instance when its settings already match, without stopping it', async () => {
    (mockedSouth1.hasConfigurationDiscovery as unknown as Mock<() => boolean>).mock.mockImplementation(() => true);
    mockedSouth1.isEnabled.mock.mockImplementation(() => true);
    engine.hasSouth.mock.mockImplementation(() => true);
    engine.getSouth.mock.mockImplementation(() => ({ south: mockedSouth1, metrics: {} }) as never);

    await service.discover(testData.south.list[0].id, testData.south.command.type, testData.south.list[0].settings, {});

    assert.strictEqual(mockBuildSouth.mock.calls.length, 0);
    assert.strictEqual(mockedSouth1.discover.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1.stop.mock.calls.length, 0);
  });

  it('should throw when testing a discovery query on a connector that does not support it', async () => {
    (mockedSouth1.hasConfigurationDiscovery as unknown as Mock<() => boolean>).mock.mockImplementation(() => false);

    await assert.rejects(
      () => service.testDiscoveryQuery('create', testData.south.command.type, testData.south.command.settings, 'SELECT 1'),
      /does not support configuration discovery/
    );
    assert.strictEqual(mockedSouth1.discover.mock.calls.length, 0);
  });

  it('should test a south connector against the live instance when its settings already match', async () => {
    mockedSouth1.isEnabled.mock.mockImplementation(() => true);
    engine.hasSouth.mock.mockImplementationOnce(() => true);
    engine.getSouth.mock.mockImplementationOnce(() => ({ south: mockedSouth1, metrics: {} }) as never);

    await service.testSouth(testData.south.list[0].id, testData.south.command.type, testData.south.list[0].settings);

    // Delegated straight to the live instance — no throwaway connector was built
    assert.strictEqual(mockBuildSouth.mock.calls.length, 0);
    assert.deepStrictEqual(engine.getSouth.mock.calls[0].arguments, [testData.south.list[0].id]);
    assert.strictEqual(mockedSouth1.testConnection.mock.calls.length, 1);
  });

  it('should fall back to a throwaway connector when the live instance is disabled', async () => {
    engine.hasSouth.mock.mockImplementationOnce(() => true);
    engine.getSouth.mock.mockImplementationOnce(() => ({ south: mockedSouth1, metrics: {} }) as never);

    await service.testSouth(testData.south.list[0].id, testData.south.command.type, testData.south.list[0].settings);

    assert.strictEqual(mockBuildSouth.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1.testConnection.mock.calls.length, 1);
  });

  it('should fall back to a throwaway connector when the live instance settings differ', async () => {
    engine.hasSouth.mock.mockImplementationOnce(() => true);

    await service.testSouth(testData.south.list[0].id, testData.south.command.type, {
      ...testData.south.list[0].settings,
      compression: false
    });

    assert.strictEqual(mockBuildSouth.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1.testConnection.mock.calls.length, 1);
  });

  it('should test an item against the live instance when connector settings already match', async () => {
    mockedSouth1.isEnabled.mock.mockImplementation(() => true);
    engine.hasSouth.mock.mockImplementationOnce(() => true);
    engine.getSouth.mock.mockImplementationOnce(() => ({ south: mockedSouth1, metrics: {} }) as never);

    await service.testItem(
      testData.south.list[0].id,
      testData.south.command.type,
      testData.south.itemCommand.name,
      testData.south.list[0].settings,
      testData.south.itemCommand.settings,
      testData.south.itemTestingSettings
    );

    assert.strictEqual(mockBuildSouth.mock.calls.length, 0);
    assert.deepStrictEqual(engine.getSouth.mock.calls[0].arguments, [testData.south.list[0].id]);
    assert.strictEqual(mockedSouth1.testItem.mock.calls.length, 1);
  });

  it('should fall back to a throwaway connector for item testing when connector settings differ', async () => {
    engine.hasSouth.mock.mockImplementationOnce(() => true);

    await service.testItem(
      testData.south.list[0].id,
      testData.south.command.type,
      testData.south.itemCommand.name,
      { ...testData.south.list[0].settings, compression: false },
      testData.south.itemCommand.settings,
      testData.south.itemTestingSettings
    );

    assert.strictEqual(mockBuildSouth.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1.testItem.mock.calls.length, 1);
  });

  it('should delegate to the transformer service when a transformer is provided', async () => {
    const rawContent = { type: 'any-content', content: 'raw' } as OIBusContent;
    const transformedContent = { type: 'time-values', content: [] } as OIBusContent;
    mockedSouth1.testItem.mock.mockImplementationOnce(async () => ({ result: rawContent, connectionDuration: 12, queryDuration: 34 }));
    transformerService.runTransformer.mock.mockImplementationOnce(async () => transformedContent);

    const result = await service.testItem(
      testData.south.list[0].id,
      testData.south.command.type,
      testData.south.itemCommand.name,
      testData.south.command.settings,
      testData.south.itemCommand.settings,
      { history: undefined, transformer: { transformerId: 'transformer-id', options: { foo: 'bar' } } }
    );

    assert.strictEqual(mockedSouth1.testItem.mock.calls.length, 1);
    assert.deepStrictEqual(transformerService.runTransformer.mock.calls[0].arguments, ['transformer-id', { foo: 'bar' }, rawContent]);
    assert.deepStrictEqual(result.raw, rawContent);
    assert.deepStrictEqual(result.transformed, transformedContent);
    assert.strictEqual(result.connectionDuration, 12);
    assert.strictEqual(result.queryDuration, 34);
  });

  it('should return the raw result with transformed null when no transformer is provided', async () => {
    const rawContent = { type: 'any-content', content: 'raw' } as OIBusContent;
    mockedSouth1.testItem.mock.mockImplementationOnce(async () => ({ result: rawContent, connectionDuration: 12, queryDuration: 34 }));

    const result = await service.testItem(
      testData.south.list[0].id,
      testData.south.command.type,
      testData.south.itemCommand.name,
      testData.south.command.settings,
      testData.south.itemCommand.settings,
      { history: undefined }
    );

    assert.deepStrictEqual(result, { raw: rawContent, transformed: null, connectionDuration: 12, queryDuration: 34 });
    assert.strictEqual(transformerService.runTransformer.mock.calls.length, 0);
  });

  it('should start an explore session', async () => {
    (mockedSouth1.hasExplore as unknown as Mock<() => boolean>).mock.mockImplementation(() => true);
    mockedSouth1.explore.mock.mockImplementation(async () => [{ id: 'n1', name: 'N1', metadata: { type: 'Object' }, hasChildren: true }]);

    const result = await service.startExplore('create', testData.south.command.type, testData.south.command.settings);

    assert.strictEqual(mockBuildSouth.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1.connect.mock.calls.length, 1);
    assert.deepStrictEqual(result, {
      sessionId: 'exploreSessionId',
      entries: [{ id: 'n1', name: 'N1', metadata: { type: 'Object' }, hasChildren: true }]
    });
  });

  it('should explore a disabled connector through a throwaway instance, stopped on close', async () => {
    (mockedSouth1.hasExplore as unknown as Mock<() => boolean>).mock.mockImplementation(() => true);
    // The engine instance of the disabled connector (wired to the north caches) must not be connected
    const engineSouth = new SouthConnectorMock(testData.south.list[0]);
    engine.hasSouth.mock.mockImplementation(() => true);
    engine.getSouth.mock.mockImplementation(() => ({ south: engineSouth, metrics: {} }) as never);

    const { sessionId } = await service.startExplore(
      testData.south.list[0].id,
      testData.south.command.type,
      testData.south.list[0].settings
    );
    await service.closeExplore(sessionId);

    assert.strictEqual(mockBuildSouth.mock.calls.length, 1);
    assert.strictEqual(engineSouth.connect.mock.calls.length, 0);
    assert.strictEqual(mockedSouth1.connect.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1.stop.mock.calls.length, 1);
  });

  it('should explore a running connector through its live instance, without connecting or stopping it', async () => {
    (mockedSouth1.hasExplore as unknown as Mock<() => boolean>).mock.mockImplementation(() => true);
    mockedSouth1.isEnabled.mock.mockImplementation(() => true);
    engine.hasSouth.mock.mockImplementation(() => true);
    engine.getSouth.mock.mockImplementation(() => ({ south: mockedSouth1, metrics: {} }) as never);

    const { sessionId } = await service.startExplore(
      testData.south.list[0].id,
      testData.south.command.type,
      testData.south.list[0].settings
    );
    await service.closeExplore(sessionId);

    assert.strictEqual(mockBuildSouth.mock.calls.length, 0);
    assert.strictEqual(mockedSouth1.explore.mock.calls.length, 1);
    assert.strictEqual(mockedSouth1.connect.mock.calls.length, 0);
    assert.strictEqual(mockedSouth1.stop.mock.calls.length, 0);
  });

  it('should throw when starting explore on an unsupported connector', async () => {
    (mockedSouth1.hasExplore as unknown as Mock<() => boolean>).mock.mockImplementation(() => false);

    await assert.rejects(
      () => service.startExplore('create', testData.south.command.type, testData.south.command.settings),
      /does not support exploration/
    );
    assert.strictEqual(mockedSouth1.connect.mock.calls.length, 0);
  });

  it('should stop the connector if connect fails during explore', async () => {
    (mockedSouth1.hasExplore as unknown as Mock<() => boolean>).mock.mockImplementation(() => true);
    mockedSouth1.connect.mock.mockImplementation(async () => {
      throw new Error('connect failed');
    });

    await assert.rejects(
      () => service.startExplore('create', testData.south.command.type, testData.south.command.settings),
      /connect failed/
    );
    assert.strictEqual(mockedSouth1.stop.mock.calls.length, 1);
  });

  it('should close the session if the initial browse fails', async () => {
    (mockedSouth1.hasExplore as unknown as Mock<() => boolean>).mock.mockImplementation(() => true);
    mockedSouth1.explore.mock.mockImplementation(async () => {
      throw new Error('browse failed');
    });

    await assert.rejects(
      () => service.startExplore('create', testData.south.command.type, testData.south.command.settings),
      /browse failed/
    );
    assert.strictEqual(mockedSouth1.stop.mock.calls.length, 1);
  });

  it('should browse an explore session', async () => {
    (mockedSouth1.hasExplore as unknown as Mock<() => boolean>).mock.mockImplementation(() => true);
    mockedSouth1.explore.mock.mockImplementation(async () => [
      { id: 'child', name: 'Child', metadata: { type: 'file' }, hasChildren: false }
    ]);
    const { sessionId } = await service.startExplore('create', testData.south.command.type, testData.south.command.settings);

    const result = await service.browseExplore(sessionId, 'parent');

    assert.deepStrictEqual(result, { entries: [{ id: 'child', name: 'Child', metadata: { type: 'file' }, hasChildren: false }] });
    assert.strictEqual(mockedSouth1.explore.mock.calls[1].arguments[0], 'parent');
  });

  it('should close an explore session', async () => {
    (mockedSouth1.hasExplore as unknown as Mock<() => boolean>).mock.mockImplementation(() => true);
    const { sessionId } = await service.startExplore('create', testData.south.command.type, testData.south.command.settings);

    await service.closeExplore(sessionId);

    assert.strictEqual(mockedSouth1.stop.mock.calls.length, 1);
  });

  it('should close all explore sessions', async () => {
    (mockedSouth1.hasExplore as unknown as Mock<() => boolean>).mock.mockImplementation(() => true);
    await service.startExplore('create', testData.south.command.type, testData.south.command.settings);

    await service.closeAllExploreSessions();

    assert.strictEqual(mockedSouth1.stop.mock.calls.length, 1);
  });

  it('should list items', () => {
    service.listItems(testData.south.list[0].id);
    assert.deepStrictEqual(southConnectorRepository.findAllItemsForSouth.mock.calls[0].arguments, [testData.south.list[0].id]);
  });

  it('should search items', () => {
    service.searchItems(testData.south.list[0].id, { name: undefined, scanModeId: undefined, enabled: undefined, page: 0 });
    assert.deepStrictEqual(southConnectorRepository.searchItems.mock.calls[0].arguments, [
      testData.south.list[0].id,
      { name: undefined, scanModeId: undefined, enabled: undefined, page: 0 }
    ]);
  });

  it('should find an item', () => {
    service.findItemById(testData.south.list[0].id, testData.south.list[0].items[0].id);
    assert.deepStrictEqual(southConnectorRepository.findItemById.mock.calls[0].arguments, [
      testData.south.list[0].id,
      testData.south.list[0].items[0].id
    ]);
  });

  it('should throw not found error if item does not exist', () => {
    southConnectorRepository.findItemById.mock.mockImplementation(seq(() => null));

    assert.throws(
      () => service.findItemById(testData.south.list[0].id, testData.south.list[0].items[0].id),
      new NotFoundError(`Item "${testData.south.list[0].items[0].id}" not found`)
    );
    assert.deepStrictEqual(southConnectorRepository.findItemById.mock.calls[0].arguments, [
      testData.south.list[0].id,
      testData.south.list[0].items[0].id
    ]);
  });

  it('should get item last value when cache has value', () => {
    const southId = testData.south.list[0].id;
    const itemId = testData.south.list[0].items[0].id;
    const cached = {
      itemId,
      groupId: null,
      queryTime: '2024-01-01T00:00:00.000Z',
      value: { temperature: 42 },
      trackedInstant: '2024-01-02T00:00:00.000Z'
    };
    southCacheRepository.getItemLastValue.mock.mockImplementation(() => cached);

    const result = service.getItemLastValue(southId, itemId);

    assert.deepStrictEqual(southConnectorRepository.findSouthById.mock.calls[0].arguments, [southId]);
    assert.deepStrictEqual(southConnectorRepository.findItemById.mock.calls[0].arguments, [southId, itemId]);
    assert.deepStrictEqual(southCacheRepository.getItemLastValue.mock.calls[0].arguments, [southId, itemId]);
    assert.strictEqual(southCacheRepository.getGroupLastValue.mock.calls.length, 0);
    assert.deepStrictEqual(result, {
      itemLastValue: {
        groupId: null,
        groupName: '',
        itemId,
        itemName: testData.south.list[0].items[0].name,
        queryTime: cached.queryTime,
        value: cached.value,
        trackedInstant: cached.trackedInstant
      },
      groupLastValue: null
    });
  });

  it('should get item last value when cache has no value', () => {
    const southId = testData.south.list[0].id;
    const itemId = testData.south.list[0].items[0].id;
    southCacheRepository.getItemLastValue.mock.mockImplementation(() => null);

    const result = service.getItemLastValue(southId, itemId);

    assert.deepStrictEqual(southCacheRepository.getItemLastValue.mock.calls[0].arguments, [southId, itemId]);
    assert.deepStrictEqual(result, { itemLastValue: null, groupLastValue: null });
  });

  it('should get both the item last value and the group last value when the item belongs to a group', () => {
    const southConnector = testData.south.list[2];
    const southId = southConnector.id;
    const groupId = 'group-123';
    const groupedItem = {
      ...southConnector.items[0],
      syncWithGroup: true,
      group: {
        id: groupId,
        name: 'My Group',
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        readDelay: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      }
    };
    southConnectorRepository.findSouthById.mock.mockImplementationOnce(() => southConnector);
    southConnectorRepository.findItemById.mock.mockImplementationOnce(() => groupedItem);
    // southConnector.type is 'opcua' (IoT-family), so the item's own last value comes from the
    // dedicated caching-strategy cache (getItemCachedValue), not the legacy getItemLastValue.
    const itemCached = {
      value: { temperature: 99 },
      trackedInstant: '2024-03-01T00:01:00.000Z'
    };
    const groupCached = {
      itemId: null,
      groupId,
      queryTime: '2024-03-01T00:02:00.000Z',
      value: { temperature: 100 },
      trackedInstant: '2024-03-01T00:03:00.000Z'
    };
    southCacheRepository.getItemCachedValue.mock.mockImplementationOnce(() => itemCached);
    southCacheRepository.getGroupLastValue.mock.mockImplementationOnce(() => groupCached);

    const result = service.getItemLastValue(southId, groupedItem.id);

    assert.deepStrictEqual(southCacheRepository.getItemCachedValue.mock.calls[0].arguments, [southId, groupedItem.id]);
    assert.deepStrictEqual(southCacheRepository.getGroupLastValue.mock.calls[0].arguments, [southId, groupId]);
    assert.deepStrictEqual(result, {
      itemLastValue: {
        groupId,
        groupName: 'My Group',
        itemId: groupedItem.id,
        itemName: groupedItem.name,
        queryTime: itemCached.trackedInstant,
        value: itemCached.value,
        trackedInstant: itemCached.trackedInstant
      },
      groupLastValue: {
        groupId,
        groupName: 'My Group',
        itemId: groupedItem.id,
        itemName: groupedItem.name,
        queryTime: groupCached.queryTime,
        value: groupCached.value,
        trackedInstant: groupCached.trackedInstant
      }
    });
  });

  it('should not call getGroupLastValue when the item does not belong to a group', () => {
    const southId = testData.south.list[0].id;
    const itemId = testData.south.list[0].items[0].id;
    southCacheRepository.getItemLastValue.mock.mockImplementationOnce(() => null);

    service.getItemLastValue(southId, itemId);

    assert.strictEqual(southCacheRepository.getGroupLastValue.mock.calls.length, 0);
  });

  it('should create an item', async () => {
    await service.createItem(testData.south.list[0].id, testData.south.itemCommand, 'userTest');

    assert.deepStrictEqual(southConnectorRepository.findSouthById.mock.calls[0].arguments, [testData.south.list[0].id]);
    assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.deepStrictEqual(engine.reloadSouthItems.mock.calls[0].arguments, [testData.south.list[0]]);
  });

  it('should create an item with null id', async () => {
    const commandWithNullId: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      id: null
    };

    await service.createItem(testData.south.list[0].id, commandWithNullId, 'userTest');

    assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 1);
    const savedItemCall = southConnectorRepository.saveItem.mock.calls[0];
    assert.strictEqual((savedItemCall.arguments[1] as { id: string }).id, '');
  });

  it('should create item with group', async () => {
    const group: SouthItemGroupEntity = {
      id: 'group1',
      name: 'Test Group',
      southId: testData.south.list[0].id,
      scanMode: testData.scanMode.list[0],
      startTimeOffset: null,
      endTimeOffset: null,
      maxReadInterval: null,
      recoveryStrategy: null,
      cachingStrategy: null,
      items: [],
      readDelay: 0,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };

    southItemGroupRepository.findById.mock.mockImplementation(() => group);

    const commandWithGroup: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      groupId: 'group1'
    };

    await service.createItem(testData.south.list[0].id, commandWithGroup, 'userTest');

    assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 1);
  });

  it('should create item without group when groupId is null', async () => {
    const commandWithoutGroup: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      groupId: null
    };

    await service.createItem(testData.south.list[0].id, commandWithoutGroup, 'userTest');

    assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 1);
    const savedItemCall = southConnectorRepository.saveItem.mock.calls[0];
    assert.deepStrictEqual((savedItemCall.arguments[1] as { group: unknown }).group, null);
  });

  it('should create item with non-existent groupId (should set groups to empty array)', async () => {
    southItemGroupRepository.findById.mock.mockImplementation(() => null);

    const commandWithNonExistentGroup: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      groupId: 'non-existent-group-id'
    };

    await service.createItem(testData.south.list[0].id, commandWithNonExistentGroup, 'userTest');

    assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 1);
  });

  it('should update an item', async () => {
    await service.updateItem(testData.south.list[0].id, testData.south.list[0].items[0].id, testData.south.itemCommand, 'userTest');

    assert.deepStrictEqual(southConnectorRepository.findItemById.mock.calls[0].arguments, [
      testData.south.list[0].id,
      testData.south.list[0].items[0].id
    ]);
    assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.deepStrictEqual(engine.reloadSouthItems.mock.calls[0].arguments, [testData.south.list[0]]);
    const savedItemCall = southConnectorRepository.saveItem.mock.calls[0];
    assert.strictEqual((savedItemCall.arguments[1] as { id: string }).id, testData.south.itemCommand.id);
  });

  it('should update item with group', async () => {
    const group: SouthItemGroupEntity = {
      id: 'group2',
      name: 'Update Group',
      southId: testData.south.list[0].id,
      scanMode: testData.scanMode.list[0],
      startTimeOffset: null,
      endTimeOffset: null,
      maxReadInterval: null,
      recoveryStrategy: null,
      cachingStrategy: null,
      items: [],
      readDelay: 0,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };

    southItemGroupRepository.findById.mock.mockImplementation(() => group);

    const commandWithGroup: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      groupId: 'group2'
    };

    await service.updateItem(testData.south.list[0].id, testData.south.list[0].items[0].id, commandWithGroup, 'userTest');

    assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 1);
  });

  it('should update item without group when groupId is null', async () => {
    const commandWithoutGroup: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      groupId: null
    };

    await service.updateItem(testData.south.list[0].id, testData.south.list[0].items[0].id, commandWithoutGroup, 'userTest');

    assert.strictEqual(southConnectorRepository.saveItem.mock.calls.length, 1);
    const savedItemCall = southConnectorRepository.saveItem.mock.calls[0];
    assert.deepStrictEqual((savedItemCall.arguments[1] as { group: unknown }).group, null);
  });

  it("should carry over the group's tracked instant, but not its value, when an item's group is set to none", async () => {
    // opcua (testData.south.list[2]) is NOT in SOUTH_SINGLE_ITEMS: a synced group there shares one
    // cache row, so leaving it must seed the item's own row from that shared row.
    const southConnector = testData.south.list[2];
    southConnectorRepository.findSouthById.mock.mockImplementation(() => southConnector);

    const group: SouthItemGroupEntity = {
      id: 'group1',
      name: 'Group 1',
      southId: southConnector.id,
      scanMode: testData.scanMode.list[0],
      startTimeOffset: null,
      endTimeOffset: null,
      maxReadInterval: null,
      readDelay: null,
      recoveryStrategy: null,
      cachingStrategy: null,
      items: [],
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };
    const existingItem = { ...southConnector.items[0], group, syncWithGroup: true };
    southConnectorRepository.findItemById.mock.mockImplementation(() => existingItem);

    const groupCache = {
      itemId: null,
      groupId: group.id,
      queryTime: '2024-05-01T00:00:00.000Z',
      value: { temperature: 42 },
      trackedInstant: '2024-05-01T00:00:10.000Z'
    };
    southCacheRepository.getGroupLastValue.mock.mockImplementation(() => groupCache);

    const commandWithoutGroup: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      groupId: null,
      groupName: null,
      syncWithGroup: false
    };

    await service.updateItem(southConnector.id, existingItem.id, commandWithoutGroup, 'userTest');

    assert.deepStrictEqual(southCacheRepository.getGroupLastValue.mock.calls[0].arguments, [southConnector.id, group.id]);
    assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 1);
    assert.deepStrictEqual(southCacheRepository.saveItemLastValue.mock.calls[0].arguments, [
      southConnector.id,
      {
        itemId: existingItem.id,
        groupId: null,
        queryTime: groupCache.queryTime,
        value: null, // the group's last VALUE is deliberately not carried over
        trackedInstant: groupCache.trackedInstant // but its tracked instant is
      }
    ]);
  });

  it('should not touch the cache when an item moves from one synced group straight to another', async () => {
    // Still consults a group cache afterward (just a different one) — nothing to carry over.
    const southConnector = testData.south.list[2];
    southConnectorRepository.findSouthById.mock.mockImplementation(() => southConnector);

    const oldGroup = { id: 'group1', name: 'Group 1' } as SouthItemGroupEntity;
    const newGroup: SouthItemGroupEntity = {
      id: 'group2',
      name: 'Group 2',
      southId: southConnector.id,
      scanMode: testData.scanMode.list[0],
      startTimeOffset: null,
      endTimeOffset: null,
      maxReadInterval: null,
      readDelay: null,
      recoveryStrategy: null,
      cachingStrategy: null,
      items: [],
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };
    const existingItem = { ...southConnector.items[0], group: oldGroup, syncWithGroup: true };
    southConnectorRepository.findItemById.mock.mockImplementation(() => existingItem);
    southItemGroupRepository.findById.mock.mockImplementation(() => newGroup);
    // copySouthItemCommandToSouthItemEntity resolves command.groupId to an entity via the (mocked)
    // checkGroups() util — without this, southItemEntity.group would stay undefined.
    mockUtils.checkGroups.mock.mockImplementation(() => newGroup);

    const commandWithNewGroup: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      groupId: newGroup.id,
      syncWithGroup: true
    };

    await service.updateItem(southConnector.id, existingItem.id, commandWithNewGroup, 'userTest');

    assert.strictEqual(southCacheRepository.getGroupLastValue.mock.calls.length, 0);
    assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 0);
  });

  it('should not touch the cache when the connector cannot batch, even if the item leaves a synced group', async () => {
    // folder-scanner (testData.south.list[0], the default findSouthById() mock) is a
    // SOUTH_SINGLE_ITEMS connector: it never shared a group cache, so there is nothing to carry over.
    const group = { id: 'group1', name: 'Group 1' } as SouthItemGroupEntity;
    const existingItem = { ...testData.south.list[0].items[0], group, syncWithGroup: true };
    southConnectorRepository.findItemById.mock.mockImplementation(() => existingItem);

    const commandWithoutGroup: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      groupId: null
    };

    await service.updateItem(testData.south.list[0].id, existingItem.id, commandWithoutGroup, 'userTest');

    assert.strictEqual(southCacheRepository.getGroupLastValue.mock.calls.length, 0);
    assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 0);
  });

  it('should not save an item last value when the group cache has no tracked instant', async () => {
    const southConnector = testData.south.list[2];
    southConnectorRepository.findSouthById.mock.mockImplementation(() => southConnector);

    const group: SouthItemGroupEntity = {
      id: 'group1',
      name: 'Group 1',
      southId: southConnector.id,
      scanMode: testData.scanMode.list[0],
      startTimeOffset: null,
      endTimeOffset: null,
      maxReadInterval: null,
      readDelay: null,
      recoveryStrategy: null,
      cachingStrategy: null,
      items: [],
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };
    const existingItem = { ...southConnector.items[0], group, syncWithGroup: true };
    southConnectorRepository.findItemById.mock.mockImplementation(() => existingItem);

    // group cache exists but has never been assigned a tracked instant
    southCacheRepository.getGroupLastValue.mock.mockImplementation(() => ({
      itemId: null,
      groupId: group.id,
      queryTime: '2024-05-01T00:00:00.000Z',
      value: null,
      trackedInstant: null
    }));

    const commandWithoutGroup: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      groupId: null,
      groupName: null,
      syncWithGroup: false
    };

    await service.updateItem(southConnector.id, existingItem.id, commandWithoutGroup, 'userTest');

    assert.strictEqual(southCacheRepository.getGroupLastValue.mock.calls.length, 1);
    assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 0);
  });

  it('should not save an item last value when there is no group cache at all', async () => {
    const southConnector = testData.south.list[2];
    southConnectorRepository.findSouthById.mock.mockImplementation(() => southConnector);

    const group: SouthItemGroupEntity = {
      id: 'group1',
      name: 'Group 1',
      southId: southConnector.id,
      scanMode: testData.scanMode.list[0],
      startTimeOffset: null,
      endTimeOffset: null,
      maxReadInterval: null,
      readDelay: null,
      recoveryStrategy: null,
      cachingStrategy: null,
      items: [],
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };
    const existingItem = { ...southConnector.items[0], group, syncWithGroup: true };
    southConnectorRepository.findItemById.mock.mockImplementation(() => existingItem);

    southCacheRepository.getGroupLastValue.mock.mockImplementation(() => null);

    const commandWithoutGroup: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      groupId: null,
      groupName: null,
      syncWithGroup: false
    };

    await service.updateItem(southConnector.id, existingItem.id, commandWithoutGroup, 'userTest');

    assert.strictEqual(southCacheRepository.getGroupLastValue.mock.calls.length, 1);
    assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 0);
  });

  it('should enable an item', async () => {
    await service.enableItem(testData.south.list[0].id, testData.south.list[0].items[0].id);

    assert.deepStrictEqual(southConnectorRepository.findItemById.mock.calls[0].arguments, [
      testData.south.list[0].id,
      testData.south.list[0].items[0].id
    ]);
    assert.deepStrictEqual(southConnectorRepository.enableItem.mock.calls[0].arguments, [testData.south.list[0].items[0].id]);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.deepStrictEqual(engine.reloadSouthItems.mock.calls[0].arguments, [testData.south.list[0]]);
  });

  it('should disable an item', async () => {
    await service.disableItem(testData.south.list[0].id, testData.south.list[0].items[0].id);

    assert.deepStrictEqual(southConnectorRepository.findItemById.mock.calls[0].arguments, [
      testData.south.list[0].id,
      testData.south.list[0].items[0].id
    ]);
    assert.deepStrictEqual(southConnectorRepository.disableItem.mock.calls[0].arguments, [testData.south.list[0].items[0].id]);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.deepStrictEqual(engine.reloadSouthItems.mock.calls[0].arguments, [testData.south.list[0]]);
  });

  it('should enable multiple south items', async () => {
    const southConnectorId = testData.south.list[0].id;
    const itemIds = [testData.south.list[0].items[0].id, testData.south.list[0].items[1].id];

    southConnectorRepository.findItemById.mock.mockImplementation(
      seq(
        () => testData.south.list[0].items[0],
        () => testData.south.list[0].items[1]
      )
    );

    await service.enableItems(southConnectorId, itemIds);

    assert.deepStrictEqual(southConnectorRepository.enableItem.mock.calls[0].arguments, [testData.south.list[0].items[0].id]);
    assert.deepStrictEqual(southConnectorRepository.enableItem.mock.calls[1].arguments, [testData.south.list[0].items[1].id]);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.deepStrictEqual(engine.reloadSouthItems.mock.calls[0].arguments, [testData.south.list[0]]);
  });

  it('should disable multiple south items', async () => {
    const southConnectorId = testData.south.list[0].id;
    const itemIds = [testData.south.list[0].items[0].id, testData.south.list[0].items[1].id];

    southConnectorRepository.findItemById.mock.mockImplementation(
      seq(
        () => testData.south.list[0].items[0],
        () => testData.south.list[0].items[1]
      )
    );

    await service.disableItems(southConnectorId, itemIds);

    assert.deepStrictEqual(southConnectorRepository.disableItem.mock.calls[0].arguments, [testData.south.list[0].items[0].id]);
    assert.deepStrictEqual(southConnectorRepository.disableItem.mock.calls[1].arguments, [testData.south.list[0].items[1].id]);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.deepStrictEqual(engine.reloadSouthItems.mock.calls[0].arguments, [testData.south.list[0]]);
  });

  it('should delete an item', async () => {
    await service.deleteItem(testData.south.list[0].id, testData.south.list[0].items[0].id, 'userTest');

    assert.deepStrictEqual(southConnectorRepository.findItemById.mock.calls[0].arguments, [
      testData.south.list[0].id,
      testData.south.list[0].items[0].id
    ]);
    assert.deepStrictEqual(southConnectorRepository.deleteItem.mock.calls[0].arguments, [
      testData.south.list[0].id,
      testData.south.list[0].items[0].id,
      'userTest'
    ]);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.deepStrictEqual(engine.reloadSouthItems.mock.calls[0].arguments, [testData.south.list[0]]);
  });

  it('should delete multiple south items', async () => {
    const southConnectorId = testData.south.list[0].id;
    const itemIds = [testData.south.list[0].items[0].id, testData.south.list[0].items[1].id];

    southConnectorRepository.findItemById.mock.mockImplementation(
      seq(
        () => testData.south.list[0].items[0],
        () => testData.south.list[0].items[1]
      )
    );

    await service.deleteItems(southConnectorId, itemIds, 'userTest');

    assert.deepStrictEqual(southConnectorRepository.deleteItem.mock.calls[0].arguments, [
      testData.south.list[0].id,
      testData.south.list[0].items[0].id,
      'userTest'
    ]);
    assert.deepStrictEqual(southConnectorRepository.deleteItem.mock.calls[1].arguments, [
      testData.south.list[0].id,
      testData.south.list[0].items[1].id,
      'userTest'
    ]);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.deepStrictEqual(engine.reloadSouthItems.mock.calls[0].arguments, [testData.south.list[0]]);
  });

  it('should delete all items', async () => {
    await service.deleteAllItems(testData.south.list[0].id, 'userTest');

    assert.deepStrictEqual(southConnectorRepository.deleteAllItemsBySouth.mock.calls[0].arguments, [testData.south.list[0].id, 'userTest']);
    assert.deepStrictEqual(southCacheRepository.deleteItemsBySouth.mock.calls[0].arguments, [testData.south.list[0].id]);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.deepStrictEqual(engine.reloadSouthItems.mock.calls[0].arguments, [testData.south.list[0]]);
  });

  it('should properly check items', async () => {
    const getUserInfo = (id: string) => ({ id, friendlyName: id });

    const csvData = [
      {
        name: 'item1',
        enabled: 'true',
        settings_regex: '*',
        settings_preserveFiles: 'true',
        settings_ignoreModifiedDate: 'false',
        settings_minAge: 100,
        scanMode: testData.scanMode.list[0].name
      },
      {
        name: 'item2bis',
        enabled: 'true',
        settings_regex: '*',
        settings_preserveFiles: 'true',
        settings_ignoreModifiedDate: 'false',
        settings_minAge: 100,
        scanMode: 'bad scan mode'
      },
      {
        name: 'item3',
        enabled: 'true',
        settings_regex: '*',
        settings_preserveFiles: 'true',
        settings_ignoreModifiedDate: 'false',
        settings_minAge: 100,
        settings_badItem: 100,
        scanMode: testData.scanMode.list[0].name
      },
      {
        name: 'item4',
        enabled: 'true',
        settings_regex: '*',
        settings_preserveFiles: 'true',
        settings_ignoreModifiedDate: 12,
        settings_minAge: 100,
        scanMode: testData.scanMode.list[0].name
      },
      {
        name: 'item5',
        enabled: 'true',
        settings_regex: '',
        settings_preserveFiles: 'true',
        settings_ignoreModifiedDate: 'false',
        settings_minAge: 100,
        scanMode: testData.scanMode.list[0].name
      }
    ];

    mockUtils.parseCsvImport.mock.mockImplementation(() => csvData);

    validator.validateSettings.mock.mockImplementation(
      seq(
        async () => {
          throw new Error('validation error');
        }, // item4 reaches validateSettings first
        async () => undefined // item5 passes
      )
    );

    const result = await service.checkImportItems(
      testData.south.list[0].type,
      'file content',
      ',',
      testData.south.list[0].items.map(item => ({ ...item, group: null }))
    );
    assert.deepStrictEqual(result, {
      items: [
        {
          id: '',
          name: csvData[4].name,
          enabled: true,
          scanMode: toScanModeDTO(testData.scanMode.list[0], getUserInfo),
          settings: {
            ignoreModifiedDate: true,
            minAge: 100,
            preserveFiles: true,
            regex: undefined
          },
          group: null,
          maxReadInterval: 0,
          startTimeOffset: 0,
          endTimeOffset: 0,
          readDelay: 0,
          recoveryStrategy: 'oldest',
          syncWithGroup: false
        }
      ],
      errors: [
        {
          error: 'Item name "item1" already used',
          item: {
            name: csvData[0].name,
            enabled: 'true',
            scanMode: testData.scanMode.list[0].name,
            settings_ignoreModifiedDate: 'false',
            settings_minAge: 100,
            settings_preserveFiles: 'true',
            settings_regex: '*'
          }
        },
        {
          error: 'Scan mode "bad scan mode" not found for item "item2bis"',
          item: {
            name: csvData[1].name,
            enabled: 'true',
            scanMode: 'bad scan mode',
            settings_ignoreModifiedDate: 'false',
            settings_minAge: 100,
            settings_preserveFiles: 'true',
            settings_regex: '*'
          }
        },
        {
          error: 'Settings "badItem" not accepted in manifest',
          item: {
            name: csvData[2].name,
            enabled: 'true',
            scanMode: testData.scanMode.list[0].name,
            settings_badItem: 100,
            settings_ignoreModifiedDate: 'false',
            settings_minAge: 100,
            settings_preserveFiles: 'true',
            settings_regex: '*'
          }
        },
        {
          error: 'validation error',
          item: {
            name: csvData[3].name,
            enabled: 'true',
            scanMode: testData.scanMode.list[0].name,
            settings_ignoreModifiedDate: 12,
            settings_minAge: 100,
            settings_preserveFiles: 'true',
            settings_regex: '*'
          }
        }
      ]
    });
  });

  it('should convert number settings when checking items', async () => {
    const csvData = [
      {
        name: 'numberItem',
        enabled: 'true',
        settings_regex: '*',
        settings_minAge: '100',
        scanMode: testData.scanMode.list[0].name
      },
      {
        name: 'emptyNumberItem',
        enabled: 'true',
        settings_regex: '*',
        settings_minAge: '',
        scanMode: testData.scanMode.list[0].name
      }
    ];
    mockUtils.parseCsvImport.mock.mockImplementation(() => csvData);

    const result = await service.checkImportItems(testData.south.list[0].type, 'file content', ',', []);

    assert.deepStrictEqual(result.errors, []);
    assert.deepStrictEqual(
      result.items.map(item => item.settings),
      [
        { regex: '*', minAge: 100 },
        { regex: '*', minAge: undefined }
      ]
    );
    assert.deepStrictEqual(validator.validateSettings.mock.calls[0].arguments[1], { regex: '*', minAge: 100 });
    assert.deepStrictEqual(validator.validateSettings.mock.calls[1].arguments[1], { regex: '*', minAge: undefined });
  });

  it('should properly check items with array or object', async () => {
    const getUserInfo = (id: string) => ({ id, friendlyName: id });

    const csvData = [
      {
        name: 'item',
        enabled: 'true',
        settings_query: 'query',
        settings_trackingInstant: JSON.stringify({ trackInstant: false }),
        scanMode: testData.scanMode.list[0].name
      }
    ];

    mockUtils.parseCsvImport.mock.mockImplementation(() => csvData);

    const result = await service.checkImportItems(
      testData.south.list[1].type,
      'file content',
      ',',
      testData.south.list[1].items.map(item => ({ ...item, group: null }))
    );
    assert.deepStrictEqual(result, {
      items: [
        {
          id: '',
          name: csvData[0].name,
          scanMode: toScanModeDTO(testData.scanMode.list[0], getUserInfo),
          enabled: true,
          settings: {
            query: 'query',
            trackingInstant: { trackInstant: false }
          },
          group: null,
          maxReadInterval: 0,
          startTimeOffset: 0,
          endTimeOffset: 0,
          readDelay: 0,
          recoveryStrategy: 'oldest',
          syncWithGroup: false
        }
      ],
      errors: []
    });
  });

  it('should properly check items with group name from CSV', async () => {
    const getUserInfo = (id: string) => ({ id, friendlyName: id });

    const csvData = [
      {
        name: 'itemWithGroup',
        enabled: 'true',
        settings_regex: '*',
        settings_preserveFiles: 'true',
        settings_ignoreModifiedDate: 'false',
        settings_minAge: 100,
        scanMode: testData.scanMode.list[0].name,
        group: 'Test Group'
      }
    ];

    mockUtils.parseCsvImport.mock.mockImplementation(() => csvData);

    const result = await service.checkImportItems(
      testData.south.list[0].type,
      'file content',
      ',',
      testData.south.list[0].items.map(item => ({ ...item, group: null }))
    );
    assert.deepStrictEqual(result, {
      items: [
        {
          id: '',
          name: csvData[0].name,
          enabled: true,
          scanMode: toScanModeDTO(testData.scanMode.list[0], getUserInfo),
          settings: {
            ignoreModifiedDate: true,
            minAge: 100,
            preserveFiles: true,
            regex: '*'
          },
          group: { id: '', standardSettings: { name: 'Test Group' } },
          maxReadInterval: 0,
          startTimeOffset: 0,
          endTimeOffset: 0,
          readDelay: 0,
          recoveryStrategy: 'oldest',
          syncWithGroup: true
        }
      ],
      errors: []
    });
  });

  it('should use the recoveryStrategy provided in the CSV instead of the default', async () => {
    const csvData = [
      {
        name: 'itemWithRecoveryStrategy',
        enabled: 'true',
        settings_regex: '*',
        settings_preserveFiles: 'true',
        settings_ignoreModifiedDate: 'false',
        settings_minAge: 100,
        scanMode: testData.scanMode.list[0].name,
        recoveryStrategy: 'newest'
      }
    ];

    mockUtils.parseCsvImport.mock.mockImplementation(() => csvData);

    const result = await service.checkImportItems(
      testData.south.list[0].type,
      'file content',
      ',',
      testData.south.list[0].items.map(item => ({ ...item, group: null }))
    );

    assert.strictEqual(result.errors.length, 0);
    assert.strictEqual(result.items[0].recoveryStrategy, 'newest');
  });

  it('should properly check items with group name and no scan mode from CSV', async () => {
    const csvData = [
      {
        name: 'itemWithGroupNoScanMode',
        enabled: 'true',
        settings_regex: '*',
        settings_preserveFiles: 'true',
        settings_ignoreModifiedDate: 'false',
        settings_minAge: 100,
        scanMode: '',
        group: 'Test Group'
      }
    ];

    mockUtils.parseCsvImport.mock.mockImplementation(() => csvData);

    const result = await service.checkImportItems(
      testData.south.list[0].type,
      'file content',
      ',',
      testData.south.list[0].items.map(item => ({ ...item, group: null }))
    );
    assert.deepStrictEqual(result, {
      items: [
        {
          id: '',
          name: csvData[0].name,
          enabled: true,
          scanMode: null,
          settings: {
            ignoreModifiedDate: true,
            minAge: 100,
            preserveFiles: true,
            regex: '*'
          },
          group: { id: '', standardSettings: { name: 'Test Group' } },
          maxReadInterval: 0,
          startTimeOffset: 0,
          endTimeOffset: 0,
          readDelay: 0,
          recoveryStrategy: 'oldest',
          syncWithGroup: true
        }
      ],
      errors: []
    });
  });

  it('should reject items with no scan mode and no group from CSV', async () => {
    const csvData = [
      {
        name: 'itemWithoutGroupOrScanMode',
        enabled: 'true',
        settings_regex: '*',
        settings_preserveFiles: 'true',
        settings_ignoreModifiedDate: 'false',
        settings_minAge: 100,
        scanMode: '',
        group: ''
      }
    ];

    mockUtils.parseCsvImport.mock.mockImplementation(() => csvData);

    const result = await service.checkImportItems(
      testData.south.list[0].type,
      'file content',
      ',',
      testData.south.list[0].items.map(item => ({ ...item, group: null }))
    );
    assert.deepStrictEqual(result, {
      items: [],
      errors: [
        {
          error: `Scan mode not specified for item "${csvData[0].name}"`,
          item: csvData[0]
        }
      ]
    });
  });

  it('should throw error if delimiter does not match', async () => {
    mockUtils.parseCsvImport.mock.mockImplementation(() => {
      throw new OIBusValidationError(`The entered delimiter "," does not correspond to the file delimiter ";"`);
    });

    await assert.rejects(
      async () => service.checkImportItems(testData.south.command.type, 'file content', ',', []),
      new OIBusValidationError(`The entered delimiter "," does not correspond to the file delimiter ";"`)
    );
    assert.deepStrictEqual(mockUtils.parseCsvImport.mock.calls.at(-1)!.arguments, ['file content', ',']);
  });

  it('should import items', async () => {
    await service.importItems(testData.south.list[0].id, [testData.south.itemCommand], 'userTest');

    assert.strictEqual(southConnectorRepository.saveAllItems.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.deepStrictEqual(engine.reloadSouthItems.mock.calls[0].arguments, [testData.south.list[0]]);
  });

  it('should import items with groupName and create group when it does not exist', async () => {
    const newGroup: SouthItemGroupEntity = {
      id: 'newGroupId',
      name: 'New Import Group',
      southId: testData.south.list[0].id,
      scanMode: testData.scanMode.list[0],
      startTimeOffset: null,
      endTimeOffset: null,
      maxReadInterval: null,
      recoveryStrategy: null,
      cachingStrategy: null,
      items: [],
      readDelay: 0,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };

    southItemGroupRepository.findByNameAndSouthId.mock.mockImplementation(() => null);
    mockUtils.checkGroups.mock.mockImplementation(() => newGroup);
    southItemGroupRepository.create.mock.mockImplementation(() => newGroup);

    const itemCommandWithGroupName: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      groupName: 'New Import Group',
      groupId: null
    };

    await service.importItems(testData.south.list[0].id, [itemCommandWithGroupName], 'userTest');

    assert.deepStrictEqual(southItemGroupRepository.findByNameAndSouthId.mock.calls[0].arguments, [
      'New Import Group',
      testData.south.list[0].id
    ]);
    assert.strictEqual(southItemGroupRepository.create.mock.calls.length, 1);
    assert.strictEqual(southConnectorRepository.saveAllItems.mock.calls.length, 1);
    const saveAllItemsCall = southConnectorRepository.saveAllItems.mock.calls[0];
    const savedItems = saveAllItemsCall.arguments[1] as Array<{ group: unknown }>;
    assert.deepStrictEqual(savedItems[0].group, newGroup);

    // The group snapshot taken before creation is empty; the newly created group must be added to it,
    // otherwise checkGroups() (real implementation) would throw "Group not found" for every item in it.
    assert.strictEqual(mockUtils.checkGroups.mock.calls.length, 1);
    assert.deepStrictEqual(mockUtils.checkGroups.mock.calls[0].arguments, [[newGroup], 'newGroupId', null]);
  });

  it('should create a new group using the startTimeOffset, endTimeOffset, maxReadInterval, readDelay and recoveryStrategy of the first item where the group is noticed', async () => {
    const newGroup: SouthItemGroupEntity = {
      id: 'newGroupId',
      name: 'New Import Group',
      southId: testData.south.list[0].id,
      scanMode: testData.scanMode.list[0],
      startTimeOffset: 10,
      endTimeOffset: 20,
      maxReadInterval: 3600,
      items: [],
      readDelay: 200,
      recoveryStrategy: 'oldest',
      cachingStrategy: null,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };

    southItemGroupRepository.findByNameAndSouthId.mock.mockImplementation(() => null);
    mockUtils.checkScanMode.mock.mockImplementation(() => testData.scanMode.list[0]);
    southItemGroupRepository.create.mock.mockImplementation(() => newGroup);

    // Two items reference the same new group: only the first one's historian settings must be used
    const firstItemWithGroupName: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      groupName: 'New Import Group',
      groupId: null,
      startTimeOffset: 10,
      endTimeOffset: 20,
      maxReadInterval: 3600,
      readDelay: 200,
      recoveryStrategy: 'oldest',
      cachingStrategy: null
    };
    const secondItemWithGroupName: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      id: 'anotherNewSouthItemId',
      groupName: 'New Import Group',
      groupId: null,
      startTimeOffset: 999,
      endTimeOffset: 999,
      maxReadInterval: 999,
      readDelay: 999,
      recoveryStrategy: 'newest',
      cachingStrategy: null
    };

    await service.importItems(testData.south.list[0].id, [firstItemWithGroupName, secondItemWithGroupName], 'userTest');

    assert.strictEqual(southItemGroupRepository.create.mock.calls.length, 1);
    assert.deepStrictEqual(southItemGroupRepository.create.mock.calls[0].arguments[0], {
      name: 'New Import Group',
      southId: testData.south.list[0].id,
      scanMode: testData.scanMode.list[0],
      startTimeOffset: 10,
      endTimeOffset: 20,
      maxReadInterval: 3600,
      readDelay: 200,
      recoveryStrategy: 'oldest',
      cachingStrategy: null
    });
  });

  it('should trim a group name with surrounding whitespace before creating and resolving the group', async () => {
    const newGroup: SouthItemGroupEntity = {
      id: 'newGroupId',
      name: 'Group1',
      southId: testData.south.list[0].id,
      scanMode: testData.scanMode.list[0],
      startTimeOffset: null,
      endTimeOffset: null,
      maxReadInterval: null,
      items: [],
      readDelay: 0,
      recoveryStrategy: null,
      cachingStrategy: null,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };

    southItemGroupRepository.findByNameAndSouthId.mock.mockImplementation(() => null);
    mockUtils.checkScanMode.mock.mockImplementation(() => testData.scanMode.list[0]);
    mockUtils.checkGroups.mock.mockImplementation(() => newGroup);
    southItemGroupRepository.create.mock.mockImplementation(() => newGroup);

    // Simulates a CSV cell with a trailing tab/whitespace character
    const itemCommandWithUntrimmedGroupName: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      groupName: 'Group1\t',
      groupId: null
    };

    await service.importItems(testData.south.list[0].id, [itemCommandWithUntrimmedGroupName], 'userTest');

    // The group must be looked up / created with the trimmed name
    assert.strictEqual(southItemGroupRepository.findByNameAndSouthId.mock.calls[0].arguments[0], 'Group1');
    assert.strictEqual(southItemGroupRepository.create.mock.calls.length, 1);
    assert.strictEqual(southItemGroupRepository.create.mock.calls[0].arguments[0].name, 'Group1');

    // The item must resolve to the newly created group's id rather than falling through with the
    // untrimmed group name (which would previously throw `Group "Group1\t" not found`). The newly
    // created group must also be present in the `groups` list passed to checkGroups (which is a
    // snapshot taken before this group existed) or checkGroups would throw `Group not found`.
    assert.strictEqual(mockUtils.checkGroups.mock.calls.length, 1);
    assert.deepStrictEqual(mockUtils.checkGroups.mock.calls[0].arguments, [[newGroup], 'newGroupId', null]);
  });

  it('should import items with groupName and use existing group when it exists', async () => {
    const existingGroup: SouthItemGroupEntity = {
      id: 'existingGroupId',
      name: 'Existing Import Group',
      southId: testData.south.list[0].id,
      scanMode: testData.scanMode.list[0],
      startTimeOffset: null,
      endTimeOffset: null,
      maxReadInterval: null,
      recoveryStrategy: null,
      cachingStrategy: null,
      items: [],
      readDelay: 0,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };

    southItemGroupRepository.findByNameAndSouthId.mock.mockImplementation(() => existingGroup);

    const itemCommandWithGroupName: SouthConnectorItemCommandDTO = {
      ...testData.south.itemCommand,
      groupName: 'Existing Import Group',
      groupId: null
    };

    await service.importItems(testData.south.list[0].id, [itemCommandWithGroupName], 'userTest');

    assert.deepStrictEqual(southItemGroupRepository.findByNameAndSouthId.mock.calls[0].arguments, [
      'Existing Import Group',
      testData.south.list[0].id
    ]);
    assert.strictEqual(southItemGroupRepository.create.mock.calls.length, 0);
    assert.strictEqual(southConnectorRepository.saveAllItems.mock.calls.length, 1);
  });

  it('should retrieve secrets from south', () => {
    const manifest = JSON.parse(JSON.stringify(testData.south.manifest));
    manifest.id = testData.south.list[0].type;
    assert.deepStrictEqual(service.retrieveSecretsFromSouth('southId', manifest), testData.south.list[0]);
  });

  it('should not retrieve secrets from south', () => {
    assert.deepStrictEqual(service.retrieveSecretsFromSouth(null, testData.south.manifest), null);
  });

  it('should throw error if connector not found when retrieving secrets from bad south type', () => {
    southConnectorRepository.findSouthById.mock.mockImplementation(seq(() => testData.south.list[1]));
    assert.throws(
      () => service.retrieveSecretsFromSouth('southId', testData.south.manifest),
      new Error(`South connector "southId" (type "${testData.south.list[1].type}") must be of the type "${testData.south.manifest.id}"`)
    );
  });

  it('should properly convert to DTO', () => {
    const getUserInfo = (id: string) => ({ id, friendlyName: id });
    const southEntity = testData.south.list[0];
    const southLight: SouthConnectorEntityLight = {
      id: southEntity.id,
      name: southEntity.name,
      type: southEntity.type,
      description: southEntity.description,
      enabled: southEntity.enabled,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    };
    assert.deepStrictEqual(toSouthConnectorLightDTO(southLight, getUserInfo), {
      id: southLight.id,
      name: southLight.name,
      type: southLight.type,
      description: southLight.description,
      enabled: southLight.enabled,
      createdBy: getUserInfo(southLight.createdBy),
      updatedBy: getUserInfo(southLight.updatedBy),
      createdAt: southLight.createdAt,
      updatedAt: southLight.updatedAt
    });
    assert.deepStrictEqual(toSouthConnectorDTO(southEntity, getUserInfo), {
      id: southEntity.id,
      name: southEntity.name,
      type: southEntity.type,
      description: southEntity.description,
      enabled: southEntity.enabled,
      settings: southEntity.settings,
      createdBy: getUserInfo(southEntity.createdBy),
      updatedBy: getUserInfo(southEntity.updatedBy),
      createdAt: southEntity.createdAt,
      updatedAt: southEntity.updatedAt,
      groups: [],
      items: southEntity.items.map(item => toSouthConnectorItemDTO(item, southEntity.type, getUserInfo))
    });
  });

  it('should properly convert to DTO with non-empty groups', () => {
    const getUserInfo = (id: string) => ({ id, friendlyName: id });
    const group: SouthItemGroupEntity = {
      id: 'group1',
      name: 'Group 1',
      southId: testData.south.list[0].id,
      scanMode: testData.scanMode.list[0],
      startTimeOffset: 5,
      endTimeOffset: null,
      maxReadInterval: 3600,
      readDelay: 200,
      recoveryStrategy: null,
      cachingStrategy: null,
      items: [],
      createdBy: 'user1',
      updatedBy: 'user1',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z'
    };
    const southEntity = { ...testData.south.list[0], groups: [group] };

    const result = toSouthConnectorDTO(southEntity, getUserInfo);

    assert.strictEqual(result.groups.length, 1);
    assert.deepStrictEqual(result.groups[0], {
      id: group.id,
      standardSettings: {
        name: group.name,
        scanMode: toScanModeDTO(group.scanMode, getUserInfo)
      },
      historySettings: {
        startTimeOffset: group.startTimeOffset,
        endTimeOffset: group.endTimeOffset,
        maxReadInterval: group.maxReadInterval,
        readDelay: group.readDelay,
        recoveryStrategy: group.recoveryStrategy,
        cachingStrategy: group.cachingStrategy
      },
      createdBy: getUserInfo(group.createdBy),
      updatedBy: getUserInfo(group.updatedBy),
      createdAt: group.createdAt,
      updatedAt: group.updatedAt
    });
  });

  describe('Group operations', () => {
    it('should get groups for a south connector', () => {
      const mockGroups: Array<SouthItemGroupEntity> = [
        {
          id: 'group1',
          name: 'Group 1',
          southId: testData.south.list[0].id,
          scanMode: testData.scanMode.list[0],
          startTimeOffset: null,
          endTimeOffset: null,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: 0,
          items: [],
          createdBy: '',
          updatedBy: '',
          createdAt: '',
          updatedAt: ''
        },
        {
          id: 'group2',
          name: 'Group 2',
          southId: testData.south.list[0].id,
          scanMode: testData.scanMode.list[1],
          startTimeOffset: 10,
          endTimeOffset: null,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: 0,
          items: [],
          createdBy: '',
          updatedBy: '',
          createdAt: '',
          updatedAt: ''
        }
      ];

      southItemGroupRepository.findBySouthId.mock.mockImplementation(() => mockGroups);

      const groups = service.getGroups(testData.south.list[0].id);
      assert.strictEqual(groups.length, 2);
      assert.strictEqual(groups[0].id, 'group1');
      assert.strictEqual(groups[1].id, 'group2');
      assert.deepStrictEqual(southConnectorRepository.findSouthById.mock.calls[0].arguments, [testData.south.list[0].id]);
    });

    it('should get a specific group by id', () => {
      const mockGroup: SouthItemGroupEntity = {
        id: 'group1',
        name: 'Group 1',
        southId: testData.south.list[0].id,
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      southItemGroupRepository.findById.mock.mockImplementation(() => mockGroup);

      const group = service.getGroup(testData.south.list[0].id, 'group1');
      assert.strictEqual(group.id, 'group1');
      assert.strictEqual(group.name, 'Group 1');
      assert.deepStrictEqual(southConnectorRepository.findSouthById.mock.calls[0].arguments, [testData.south.list[0].id]);
      assert.deepStrictEqual(southItemGroupRepository.findById.mock.calls[0].arguments, ['group1']);
    });

    it('should throw NotFoundError when group not found', () => {
      southItemGroupRepository.findById.mock.mockImplementation(() => null);

      assert.throws(
        () => service.getGroup(testData.south.list[0].id, 'nonExistentGroup'),
        new NotFoundError('South item group "nonExistentGroup" not found')
      );
    });

    it('should throw NotFoundError when group belongs to different south connector', () => {
      const mockGroup: SouthItemGroupEntity = {
        id: 'group1',
        name: 'Group 1',
        southId: 'differentSouthId',
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      southItemGroupRepository.findById.mock.mockImplementation(() => mockGroup);

      assert.throws(
        () => service.getGroup(testData.south.list[0].id, 'group1'),
        new NotFoundError(`South item group "group1" does not belong to south connector "${testData.south.list[0].id}"`)
      );
    });

    it('should create a group', () => {
      const command: SouthItemGroupCommandDTO = {
        id: null,
        standardSettings: {
          name: 'New Group',
          scanModeId: testData.scanMode.list[0].id
        },
        historySettings: {
          startTimeOffset: 5,
          endTimeOffset: null,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: 0
        }
      };

      const createdGroup: SouthItemGroupEntity = {
        id: 'newGroupId',
        name: 'New Group',
        southId: testData.south.list[0].id,
        scanMode: testData.scanMode.list[0],
        startTimeOffset: 5,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      southItemGroupRepository.findBySouthId.mock.mockImplementation(() => []);
      southItemGroupRepository.create.mock.mockImplementation(() => createdGroup);

      const result = service.createGroup(testData.south.list[0].id, command, 'testUser');
      assert.strictEqual(result.id, 'newGroupId');
      assert.strictEqual(result.name, 'New Group');
      assert.strictEqual(southItemGroupRepository.create.mock.calls.length, 1);
    });

    it('should create a group with null start/end time offset', () => {
      const command: SouthItemGroupCommandDTO = {
        id: null,
        standardSettings: {
          name: 'Group With Null Overlap',
          scanModeId: testData.scanMode.list[0].id
        },
        historySettings: {
          startTimeOffset: null,
          endTimeOffset: null,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: 0
        }
      };

      const createdGroup: SouthItemGroupEntity = {
        id: 'newGroupId',
        name: 'Group With Null Overlap',
        southId: testData.south.list[0].id,
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      southItemGroupRepository.findBySouthId.mock.mockImplementation(() => []);
      southItemGroupRepository.create.mock.mockImplementation(() => createdGroup);

      const result = service.createGroup(testData.south.list[0].id, command, 'testUser');
      assert.strictEqual(result.startTimeOffset, null);
      const createCall = southItemGroupRepository.create.mock.calls[0];
      assert.strictEqual((createCall.arguments[0] as { startTimeOffset: unknown }).startTimeOffset, null);
      assert.strictEqual(createCall.arguments[1], 'testUser');
    });

    it('should create a group with maxReadInterval and readDelay', () => {
      const command: SouthItemGroupCommandDTO = {
        id: null,
        standardSettings: {
          name: 'Group With Throttling',
          scanModeId: testData.scanMode.list[0].id
        },
        historySettings: {
          startTimeOffset: 5,
          endTimeOffset: null,
          maxReadInterval: 3600,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: 200
        }
      };

      const createdGroup: SouthItemGroupEntity = {
        id: 'newGroupId',
        name: 'Group With Throttling',
        southId: testData.south.list[0].id,
        scanMode: testData.scanMode.list[0],
        startTimeOffset: 5,
        endTimeOffset: null,
        maxReadInterval: 3600,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 200,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      southItemGroupRepository.findBySouthId.mock.mockImplementation(() => []);
      southItemGroupRepository.create.mock.mockImplementation(() => createdGroup);

      const result = service.createGroup(testData.south.list[0].id, command, 'testUser');
      assert.strictEqual(result.id, 'newGroupId');
      assert.strictEqual(result.maxReadInterval, 3600);
      assert.strictEqual(result.readDelay, 200);
      const createCall = southItemGroupRepository.create.mock.calls[0];
      const entity = createCall.arguments[0] as { name: string; maxReadInterval: number; readDelay: number };
      assert.strictEqual(entity.name, 'Group With Throttling');
      assert.strictEqual(entity.maxReadInterval, 3600);
      assert.strictEqual(entity.readDelay, 200);
    });

    it('should throw error when creating group with duplicate name', () => {
      const command: SouthItemGroupCommandDTO = {
        id: null,
        standardSettings: {
          name: 'Existing Group',
          scanModeId: testData.scanMode.list[0].id
        },
        historySettings: {
          startTimeOffset: null,
          endTimeOffset: null,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: 0
        }
      };

      const existingGroup: SouthItemGroupEntity = {
        id: 'existingGroupId',
        name: 'Existing Group',
        southId: testData.south.list[0].id,
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      southItemGroupRepository.findBySouthId.mock.mockImplementation(() => [existingGroup]);

      assert.throws(
        () => service.createGroup(testData.south.list[0].id, command, 'testUser'),
        new OIBusValidationError('A group with name "Existing Group" already exists for this south connector')
      );
    });

    it('should update a group', async () => {
      const command: SouthItemGroupCommandDTO = {
        id: null,
        standardSettings: {
          name: 'Updated Group',
          scanModeId: testData.scanMode.list[1].id
        },
        historySettings: {
          startTimeOffset: 15,
          endTimeOffset: null,
          maxReadInterval: 3600,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: 200
        }
      };

      const existingGroup: SouthItemGroupEntity = {
        id: 'groupToUpdate',
        name: 'Original Name',
        southId: testData.south.list[0].id,
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      const updatedGroup: SouthItemGroupEntity = {
        ...existingGroup,
        name: 'Updated Group',
        scanMode: testData.scanMode.list[1],
        startTimeOffset: 15,
        endTimeOffset: null,
        maxReadInterval: 3600,
        readDelay: 200
      };

      southItemGroupRepository.findById.mock.mockImplementation(
        seq(
          () => existingGroup,
          () => updatedGroup
        )
      );
      southItemGroupRepository.findBySouthId.mock.mockImplementation(() => [existingGroup]);
      engine.reloadSouthItems.mock.mockImplementation(async () => undefined);

      const result = await service.updateGroup(testData.south.list[0].id, 'groupToUpdate', 'testUser', command);
      assert.strictEqual(result.name, 'Updated Group');
      assert.strictEqual(result.scanMode.id, testData.scanMode.list[1].id);
      assert.strictEqual(result.maxReadInterval, 3600);
      assert.strictEqual(result.readDelay, 200);
      assert.strictEqual(southItemGroupRepository.update.mock.calls.length, 1);
      assert.deepStrictEqual(engine.reloadSouthItems.mock.calls[0].arguments, [testData.south.list[0]]);
    });

    it('should update a group with null maxReadInterval and zero readDelay', async () => {
      const command: SouthItemGroupCommandDTO = {
        id: null,
        standardSettings: {
          name: 'Updated Name Only',
          scanModeId: testData.scanMode.list[0].id
        },
        historySettings: {
          startTimeOffset: null,
          endTimeOffset: null,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: 0
        }
      };

      const existingGroup: SouthItemGroupEntity = {
        id: 'groupToUpdateNull',
        name: 'Original Name',
        southId: testData.south.list[0].id,
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      const updatedGroup: SouthItemGroupEntity = {
        ...existingGroup,
        name: 'Updated Name Only',
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        readDelay: 0
      };

      southItemGroupRepository.findById.mock.mockImplementation(
        seq(
          () => existingGroup,
          () => updatedGroup
        )
      );
      southItemGroupRepository.findBySouthId.mock.mockImplementation(() => [existingGroup]);
      engine.reloadSouthItems.mock.mockImplementation(async () => undefined);

      const result = await service.updateGroup(testData.south.list[0].id, 'groupToUpdateNull', 'testUser', command);
      assert.strictEqual(result.name, 'Updated Name Only');
      assert.strictEqual(result.maxReadInterval, null);
      assert.strictEqual(result.readDelay, 0);
      const updateCall = southItemGroupRepository.update.mock.calls[0];
      assert.strictEqual(updateCall.arguments[0], 'groupToUpdateNull');
      const entity = updateCall.arguments[1] as { name: string; maxReadInterval: unknown; readDelay: number };
      assert.strictEqual(entity.name, 'Updated Name Only');
      assert.strictEqual(entity.maxReadInterval, null);
      assert.strictEqual(entity.readDelay, 0);
      assert.strictEqual(updateCall.arguments[2], 'testUser');
      assert.deepStrictEqual(engine.reloadSouthItems.mock.calls[0].arguments, [testData.south.list[0]]);
    });

    it('should update a group with a non-null endTimeOffset and a null readDelay', async () => {
      const command: SouthItemGroupCommandDTO = {
        id: null,
        standardSettings: {
          name: 'Updated Group Offsets',
          scanModeId: testData.scanMode.list[0].id
        },
        historySettings: {
          startTimeOffset: null,
          endTimeOffset: 30,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: null
        }
      };

      const existingGroup: SouthItemGroupEntity = {
        id: 'groupToUpdateOffsets',
        name: 'Original Name',
        southId: testData.south.list[0].id,
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      const updatedGroup: SouthItemGroupEntity = { ...existingGroup, endTimeOffset: 30 };

      southItemGroupRepository.findById.mock.mockImplementation(
        seq(
          () => existingGroup,
          () => updatedGroup
        )
      );
      southItemGroupRepository.findBySouthId.mock.mockImplementation(() => [existingGroup]);
      engine.reloadSouthItems.mock.mockImplementation(async () => undefined);

      await service.updateGroup(testData.south.list[0].id, 'groupToUpdateOffsets', 'testUser', command);

      const entity = southItemGroupRepository.update.mock.calls[0].arguments[1] as {
        endTimeOffset: number | null;
        readDelay: number;
      };
      assert.strictEqual(entity.endTimeOffset, 30);
      assert.strictEqual(entity.readDelay, 0);
    });

    it('should throw error when updating non-existent group', async () => {
      const command: SouthItemGroupCommandDTO = {
        id: null,
        standardSettings: {
          name: 'Updated Group',
          scanModeId: testData.scanMode.list[0].id
        },
        historySettings: {
          startTimeOffset: null,
          endTimeOffset: null,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: 0
        }
      };

      southItemGroupRepository.findById.mock.mockImplementation(() => null);

      await assert.rejects(
        async () => service.updateGroup(testData.south.list[0].id, 'nonExistentGroup', 'testUser', command),
        new NotFoundError('South item group "nonExistentGroup" not found')
      );
    });

    it('should throw error when updating group that belongs to different south connector', async () => {
      const command: SouthItemGroupCommandDTO = {
        id: null,
        standardSettings: {
          name: 'Updated Group',
          scanModeId: testData.scanMode.list[0].id
        },
        historySettings: {
          startTimeOffset: null,
          endTimeOffset: null,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: 0
        }
      };

      const groupFromDifferentSouth: SouthItemGroupEntity = {
        id: 'groupFromOtherSouth',
        name: 'Group From Other South',
        southId: 'differentSouthId',
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      southItemGroupRepository.findById.mock.mockImplementation(() => groupFromDifferentSouth);

      await assert.rejects(
        async () => service.updateGroup(testData.south.list[0].id, 'groupFromOtherSouth', 'testUser', command),
        new NotFoundError(`South item group "groupFromOtherSouth" does not belong to south connector "${testData.south.list[0].id}"`)
      );
    });

    it('should throw error when update fails to find updated group', async () => {
      const command: SouthItemGroupCommandDTO = {
        id: null,
        standardSettings: {
          name: 'Updated Group',
          scanModeId: testData.scanMode.list[0].id
        },
        historySettings: {
          startTimeOffset: null,
          endTimeOffset: null,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: 0
        }
      };

      const existingGroup: SouthItemGroupEntity = {
        id: 'groupToUpdate',
        name: 'Original Name',
        southId: testData.south.list[0].id,
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      southItemGroupRepository.findById.mock.mockImplementation(
        seq(
          () => existingGroup,
          () => null
        )
      );
      southItemGroupRepository.findBySouthId.mock.mockImplementation(() => [existingGroup]);

      await assert.rejects(
        async () => service.updateGroup(testData.south.list[0].id, 'groupToUpdate', 'testUser', command),
        new NotFoundError('Failed to update south item group "groupToUpdate"')
      );
    });

    it('should throw error when updating group with duplicate name', async () => {
      const command: SouthItemGroupCommandDTO = {
        id: null,
        standardSettings: {
          name: 'Existing Group',
          scanModeId: testData.scanMode.list[0].id
        },
        historySettings: {
          startTimeOffset: null,
          endTimeOffset: null,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: 0
        }
      };

      const existingGroup: SouthItemGroupEntity = {
        id: 'groupToUpdate',
        name: 'Original Name',
        southId: testData.south.list[0].id,
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      const otherGroup: SouthItemGroupEntity = {
        id: 'otherGroup',
        name: 'Existing Group',
        southId: testData.south.list[0].id,
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      southItemGroupRepository.findById.mock.mockImplementation(() => existingGroup);
      southItemGroupRepository.findBySouthId.mock.mockImplementation(() => [existingGroup, otherGroup]);

      await assert.rejects(
        async () => service.updateGroup(testData.south.list[0].id, 'groupToUpdate', 'testUser', command),
        new OIBusValidationError('A group with name "Existing Group" already exists for this south connector')
      );
    });

    it('should delete a group', async () => {
      const groupToDelete: SouthItemGroupEntity = {
        id: 'groupToDelete',
        name: 'Group To Delete',
        southId: testData.south.list[0].id,
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      southItemGroupRepository.findById.mock.mockImplementation(() => groupToDelete);
      engine.reloadSouthItems.mock.mockImplementation(async () => undefined);

      await service.deleteGroup(testData.south.list[0].id, 'groupToDelete', 'userTest');
      assert.deepStrictEqual(southConnectorRepository.deleteGroupAndUpdateItems.mock.calls[0].arguments, [
        testData.south.list[0].id,
        groupToDelete,
        false,
        'userTest'
      ]);
      assert.deepStrictEqual(engine.reloadSouthItems.mock.calls[0].arguments, [testData.south.list[0]]);
    });

    it("should carry over the group's tracked instant, but not its value, to every item that was synced with a deleted group", async () => {
      // opcua (testData.south.list[2]) is NOT in SOUTH_SINGLE_ITEMS: a synced group there shares one
      // cache row, so deleting it must seed each formerly-synced item's own row from that shared row.
      const southConnector = testData.south.list[2];
      southConnectorRepository.findSouthById.mock.mockImplementation(() => southConnector);

      const groupToDelete: SouthItemGroupEntity = {
        id: 'groupToDelete',
        name: 'Group To Delete',
        southId: southConnector.id,
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };
      const syncedItem = { ...southConnector.items[0], group: groupToDelete, syncWithGroup: true };
      const unrelatedItem = { ...southConnector.items[1], group: null, syncWithGroup: false };

      southItemGroupRepository.findById.mock.mockImplementation(() => groupToDelete);
      southConnectorRepository.findAllItemsForSouth.mock.mockImplementation(() => [syncedItem, unrelatedItem]);
      engine.reloadSouthItems.mock.mockImplementation(async () => undefined);

      const groupCache = {
        itemId: null,
        groupId: groupToDelete.id,
        queryTime: '2024-05-01T00:00:00.000Z',
        value: { temperature: 42 },
        trackedInstant: '2024-05-01T00:00:10.000Z'
      };
      southCacheRepository.getGroupLastValue.mock.mockImplementation(() => groupCache);

      await service.deleteGroup(southConnector.id, 'groupToDelete', 'userTest');

      assert.deepStrictEqual(southCacheRepository.getGroupLastValue.mock.calls[0].arguments, [southConnector.id, groupToDelete.id]);
      assert.strictEqual(southCacheRepository.saveItemLastValue.mock.calls.length, 1);
      assert.deepStrictEqual(southCacheRepository.saveItemLastValue.mock.calls[0].arguments, [
        southConnector.id,
        {
          itemId: syncedItem.id,
          groupId: null,
          queryTime: groupCache.queryTime,
          value: null,
          trackedInstant: groupCache.trackedInstant
        }
      ]);
    });

    it('should throw error when deleting non-existent group', async () => {
      southItemGroupRepository.findById.mock.mockImplementation(() => null);

      await assert.rejects(
        async () => service.deleteGroup(testData.south.list[0].id, 'nonExistentGroup', 'userTest'),
        new NotFoundError('South item group "nonExistentGroup" not found')
      );
    });

    it('should throw error when deleting group that belongs to different south connector', async () => {
      const groupFromDifferentSouth: SouthItemGroupEntity = {
        id: 'groupFromOtherSouth',
        name: 'Group From Other South',
        southId: 'differentSouthId',
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      southItemGroupRepository.findById.mock.mockImplementation(() => groupFromDifferentSouth);

      await assert.rejects(
        async () => service.deleteGroup(testData.south.list[0].id, 'groupFromOtherSouth', 'userTest'),
        new NotFoundError(`South item group "groupFromOtherSouth" does not belong to south connector "${testData.south.list[0].id}"`)
      );
    });

    it('should move items to a group', async () => {
      const group: SouthItemGroupEntity = {
        id: 'targetGroup',
        name: 'Target Group',
        southId: testData.south.list[0].id,
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      southItemGroupRepository.findById.mock.mockImplementation(() => group);
      southConnectorRepository.findItemById.mock.mockImplementation(() => testData.south.list[0].items[0]);
      engine.reloadSouthItems.mock.mockImplementation(async () => undefined);

      const itemIds = [testData.south.list[0].items[0].id];
      await service.moveItemsToGroup(testData.south.list[0].id, itemIds, 'targetGroup');

      assert.deepStrictEqual(southItemGroupRepository.findById.mock.calls[0].arguments, ['targetGroup']);
      assert.deepStrictEqual(southConnectorRepository.moveItemsToGroup.mock.calls[0].arguments, [itemIds, 'targetGroup']);
      assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
      assert.deepStrictEqual(engine.reloadSouthItems.mock.calls[0].arguments, [testData.south.list[0]]);
    });

    it('should throw error when moving items to group that belongs to different south connector', async () => {
      const groupFromDifferentSouth: SouthItemGroupEntity = {
        id: 'groupFromOtherSouth',
        name: 'Group From Other South',
        southId: 'differentSouthId',
        scanMode: testData.scanMode.list[0],
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: null,
        recoveryStrategy: null,
        cachingStrategy: null,
        readDelay: 0,
        items: [],
        createdBy: '',
        updatedBy: '',
        createdAt: '',
        updatedAt: ''
      };

      southItemGroupRepository.findById.mock.mockImplementation(() => groupFromDifferentSouth);

      const itemIds = [testData.south.list[0].items[0].id];
      await assert.rejects(
        async () => service.moveItemsToGroup(testData.south.list[0].id, itemIds, 'groupFromOtherSouth'),
        new NotFoundError(`South item group "groupFromOtherSouth" does not belong to south connector "${testData.south.list[0].id}"`)
      );
    });

    it('should remove items from groups when groupId is null', async () => {
      southConnectorRepository.findItemById.mock.mockImplementation(() => testData.south.list[0].items[0]);
      engine.reloadSouthItems.mock.mockImplementation(async () => undefined);

      const itemIds = [testData.south.list[0].items[0].id];
      await service.moveItemsToGroup(testData.south.list[0].id, itemIds, null);

      assert.deepStrictEqual(southConnectorRepository.moveItemsToGroup.mock.calls[0].arguments, [itemIds, null]);
      assert.deepStrictEqual(engine.reloadSouthItems.mock.calls[0].arguments, [testData.south.list[0]]);
    });

    it("should carry over the group's tracked instant, but not its value, when items are moved out of a synced group to no group", async () => {
      // opcua (testData.south.list[2]) is NOT in SOUTH_SINGLE_ITEMS: a synced group there shares one
      // cache row, so moving items out of it must seed each item's own row from that shared row.
      const southConnector = testData.south.list[2];
      southConnectorRepository.findSouthById.mock.mockImplementation(() => southConnector);

      const group = { id: 'group1', name: 'Group 1' } as SouthItemGroupEntity;
      const item = { ...southConnector.items[0], group, syncWithGroup: true };
      southConnectorRepository.findItemById.mock.mockImplementation(() => item);
      engine.reloadSouthItems.mock.mockImplementation(async () => undefined);

      const groupCache = {
        itemId: null,
        groupId: group.id,
        queryTime: '2024-05-01T00:00:00.000Z',
        value: { temperature: 42 },
        trackedInstant: '2024-05-01T00:00:10.000Z'
      };
      southCacheRepository.getGroupLastValue.mock.mockImplementation(() => groupCache);

      await service.moveItemsToGroup(southConnector.id, [item.id], null);

      assert.deepStrictEqual(southCacheRepository.getGroupLastValue.mock.calls[0].arguments, [southConnector.id, group.id]);
      assert.deepStrictEqual(southCacheRepository.saveItemLastValue.mock.calls[0].arguments, [
        southConnector.id,
        { itemId: item.id, groupId: null, queryTime: groupCache.queryTime, value: null, trackedInstant: groupCache.trackedInstant }
      ]);
    });

    it('should throw error when moving items to non-existent group', async () => {
      southItemGroupRepository.findById.mock.mockImplementation(() => null);

      const itemIds = [testData.south.list[0].items[0].id];
      await assert.rejects(
        async () => service.moveItemsToGroup(testData.south.list[0].id, itemIds, 'nonExistentGroup'),
        new NotFoundError('South item group "nonExistentGroup" not found')
      );
    });

    it('should throw error when moving non-existent item', async () => {
      southConnectorRepository.findItemById.mock.mockImplementation(() => null);

      const itemIds = ['nonExistentItem'];
      await assert.rejects(
        async () => service.moveItemsToGroup(testData.south.list[0].id, itemIds, null),
        new NotFoundError('South item "nonExistentItem" not found')
      );
    });

    describe('DTO conversion functions', () => {
      it('should convert SouthItemGroupEntity to SouthItemGroupDTO', () => {
        const entity: SouthItemGroupEntity = {
          id: 'group1',
          name: 'Test Group',
          southId: testData.south.list[0].id,
          scanMode: testData.scanMode.list[0],
          startTimeOffset: 10,
          endTimeOffset: null,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: 0,
          items: [],
          createdBy: '',
          updatedBy: '',
          createdAt: '',
          updatedAt: ''
        };

        const dto = toSouthItemGroupDTO(entity, id => ({ id, friendlyName: id }));
        assert.strictEqual(dto.id, 'group1');
        assert.strictEqual(dto.standardSettings.name, 'Test Group');
        assert.strictEqual(dto.standardSettings.scanMode.id, testData.scanMode.list[0].id);
        assert.strictEqual(dto.historySettings.startTimeOffset, 10);
      });

      it('should convert SouthItemGroupEntity with null start/end time offset to DTO', () => {
        const entity: SouthItemGroupEntity = {
          id: 'group2',
          name: 'Test Group 2',
          southId: testData.south.list[0].id,
          scanMode: testData.scanMode.list[0],
          startTimeOffset: null,
          endTimeOffset: null,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: 0,
          items: [],
          createdBy: '',
          updatedBy: '',
          createdAt: '',
          updatedAt: ''
        };

        const dto = toSouthItemGroupDTO(entity, id => ({ id, friendlyName: id }));
        assert.strictEqual(dto.historySettings.startTimeOffset, null);
      });

      it('should convert item with group to DTO using toSouthConnectorItemCommandDTO', () => {
        const group: SouthItemGroupEntity = {
          id: 'group1',
          name: 'Test Group',
          southId: testData.south.list[0].id,
          scanMode: testData.scanMode.list[0],
          startTimeOffset: null,
          endTimeOffset: null,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          readDelay: 0,
          items: [],
          createdBy: '',
          updatedBy: '',
          createdAt: '',
          updatedAt: ''
        };

        southItemGroupRepository.findById.mock.mockImplementation(() => group);

        const itemWithGroup: SouthConnectorItemEntity<SouthItemSettings> = {
          id: 'item1',
          name: 'Test Item',
          enabled: true,
          scanMode: testData.scanMode.list[0],
          settings: {} as SouthItemSettings,
          group,
          syncWithGroup: false,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          thresholdType: null,
          threshold: null,
          rangeLow: null,
          rangeHigh: null,
          maxCachingInterval: null,
          readDelay: null,
          startTimeOffset: null,
          endTimeOffset: null,
          createdBy: '',
          updatedBy: '',
          createdAt: '',
          updatedAt: ''
        };

        const itemDTO = toSouthConnectorItemDTO(itemWithGroup, testData.south.list[0].type, id => ({ id, friendlyName: id }));
        assert.ok(itemDTO.group !== null);
        assert.strictEqual(itemDTO.group!.id, 'group1');
        assert.strictEqual(itemDTO.group!.standardSettings.name, 'Test Group');
      });

      it('should convert item without group to DTO', () => {
        const itemWithoutGroup: SouthConnectorItemEntity<SouthItemSettings> = {
          id: 'item2',
          name: 'Test Item 2',
          enabled: true,
          scanMode: testData.scanMode.list[0],
          settings: {} as SouthItemSettings,
          group: null,
          syncWithGroup: false,
          maxReadInterval: null,
          recoveryStrategy: null,
          cachingStrategy: null,
          thresholdType: null,
          threshold: null,
          rangeLow: null,
          rangeHigh: null,
          maxCachingInterval: null,
          readDelay: null,
          startTimeOffset: null,
          endTimeOffset: null,
          createdBy: '',
          updatedBy: '',
          createdAt: '',
          updatedAt: ''
        };

        const itemDTO = toSouthConnectorItemDTO(itemWithoutGroup, testData.south.list[0].type, id => ({ id, friendlyName: id }));
        assert.strictEqual(itemDTO.group, null);
      });

      describe('copySouthItemCommandToSouthItemEntity', () => {
        it('should use default value for retrieveSecretsFromSouth when undefined is passed', async () => {
          const southItemEntity = {} as SouthConnectorItemEntity<SouthItemSettings>;
          const command: SouthConnectorItemCommandDTO = {
            ...testData.south.itemCommand,
            id: 'testItemId'
          };

          await copySouthItemCommandToSouthItemEntity(
            southItemEntity,
            command,
            null,
            testData.south.list[0].type,
            testData.scanMode.list,
            [],
            undefined
          );

          assert.strictEqual(southItemEntity.id, 'testItemId');
          assert.strictEqual(southItemEntity.name, testData.south.itemCommand.name);
          assert.strictEqual(southItemEntity.enabled, testData.south.itemCommand.enabled);
        });

        it('should set historian fields and syncWithGroup from command when provided', async () => {
          const southItemEntity = {} as SouthConnectorItemEntity<SouthItemSettings>;
          const command: SouthConnectorItemCommandDTO = {
            ...testData.south.itemCommand,
            id: 'testItemId',
            syncWithGroup: true,
            maxReadInterval: 3600,
            readDelay: 200,
            startTimeOffset: 100,
            endTimeOffset: null
          };

          await copySouthItemCommandToSouthItemEntity(southItemEntity, command, null, 'mssql', testData.scanMode.list, [], false);

          assert.strictEqual(southItemEntity.syncWithGroup, true);
          assert.strictEqual(southItemEntity.maxReadInterval, 3600);
          assert.strictEqual(southItemEntity.readDelay, 200);
          assert.strictEqual(southItemEntity.startTimeOffset, 100);
        });

        it('should copy the caching-strategy fields from the command onto the entity', async () => {
          const southItemEntity = {} as SouthConnectorItemEntity<SouthItemSettings>;
          const command: SouthConnectorItemCommandDTO = {
            ...testData.south.itemCommand,
            id: 'testItemId',
            cachingStrategy: 'threshold',
            thresholdType: 'percentage',
            threshold: 5,
            rangeLow: 0,
            rangeHigh: 100,
            maxCachingInterval: 60_000
          };

          await copySouthItemCommandToSouthItemEntity(southItemEntity, command, null, 'modbus', testData.scanMode.list, [], false);

          assert.strictEqual(southItemEntity.cachingStrategy, 'threshold');
          assert.strictEqual(southItemEntity.thresholdType, 'percentage');
          assert.strictEqual(southItemEntity.threshold, 5);
          assert.strictEqual(southItemEntity.rangeLow, 0);
          assert.strictEqual(southItemEntity.rangeHigh, 100);
          assert.strictEqual(southItemEntity.maxCachingInterval, 60_000);
        });

        it('should default all caching-strategy fields to null when not provided by the command', async () => {
          const southItemEntity = {} as SouthConnectorItemEntity<SouthItemSettings>;
          const command: SouthConnectorItemCommandDTO = {
            ...testData.south.itemCommand,
            id: 'testItemId',
            cachingStrategy: null,
            thresholdType: null,
            threshold: null,
            rangeLow: null,
            rangeHigh: null,
            maxCachingInterval: null
          };

          await copySouthItemCommandToSouthItemEntity(southItemEntity, command, null, 'modbus', testData.scanMode.list, [], false);

          assert.strictEqual(southItemEntity.cachingStrategy, null);
          assert.strictEqual(southItemEntity.thresholdType, null);
          assert.strictEqual(southItemEntity.threshold, null);
          assert.strictEqual(southItemEntity.rangeLow, null);
          assert.strictEqual(southItemEntity.rangeHigh, null);
          assert.strictEqual(southItemEntity.maxCachingInterval, null);
        });

        it('should reject cachingStrategy "threshold" on an MQTT item', async () => {
          const southItemEntity = {} as SouthConnectorItemEntity<SouthItemSettings>;
          const command: SouthConnectorItemCommandDTO = {
            ...testData.south.itemCommand,
            id: 'testItemId',
            cachingStrategy: 'threshold'
          };

          await assert.rejects(
            () => copySouthItemCommandToSouthItemEntity(southItemEntity, command, null, 'mqtt', testData.scanMode.list, [], false),
            OIBusValidationError
          );
        });

        it('should set syncWithGroup to false when command.syncWithGroup is explicitly false', async () => {
          const southItemEntity = {} as SouthConnectorItemEntity<SouthItemSettings>;
          const command: SouthConnectorItemCommandDTO = {
            ...testData.south.itemCommand,
            id: 'testItemId',
            syncWithGroup: false
          };

          await copySouthItemCommandToSouthItemEntity(southItemEntity, command, null, 'mssql', testData.scanMode.list, [], false);

          assert.strictEqual(southItemEntity.syncWithGroup, false);
        });

        it('should reject an enabled item with neither a scan mode nor a group', async () => {
          const southItemEntity = {} as SouthConnectorItemEntity<SouthItemSettings>;
          const command: SouthConnectorItemCommandDTO = {
            ...testData.south.itemCommand,
            id: 'testItemId',
            name: 'Orphan Item',
            scanModeId: null,
            scanModeName: null,
            groupId: null,
            groupName: null
          };

          await assert.rejects(
            () =>
              copySouthItemCommandToSouthItemEntity(
                southItemEntity,
                command,
                null,
                testData.south.list[0].type,
                testData.scanMode.list,
                [],
                false
              ),
            /Item "Orphan Item" must have a scan mode or belong to a group/
          );
        });

        it('should allow a disabled item with neither a scan mode nor a group', async () => {
          const southItemEntity = {} as SouthConnectorItemEntity<SouthItemSettings>;
          const command: SouthConnectorItemCommandDTO = {
            ...testData.south.itemCommand,
            id: 'testItemId',
            enabled: false,
            scanModeId: null,
            scanModeName: null,
            groupId: null,
            groupName: null
          };

          await copySouthItemCommandToSouthItemEntity(
            southItemEntity,
            command,
            null,
            testData.south.list[0].type,
            testData.scanMode.list,
            [],
            false
          );

          assert.strictEqual(southItemEntity.scanMode, null);
          assert.strictEqual(southItemEntity.group, null);
        });

        it('should default scanMode and startTimeOffset to null when scanModeId/scanModeName/startTimeOffset are not provided', async () => {
          const southItemEntity = {} as SouthConnectorItemEntity<SouthItemSettings>;
          const command: SouthConnectorItemCommandDTO = {
            ...testData.south.itemCommand,
            id: 'testItemId',
            enabled: false,
            scanModeId: null,
            scanModeName: null,
            startTimeOffset: null
          };

          await copySouthItemCommandToSouthItemEntity(
            southItemEntity,
            command,
            null,
            testData.south.list[0].type,
            testData.scanMode.list,
            [],
            false
          );

          assert.strictEqual(southItemEntity.scanMode, null);
          assert.strictEqual(southItemEntity.startTimeOffset, null);
        });

        it('should default syncWithGroup to false when command.syncWithGroup is undefined', async () => {
          const southItemEntity = {} as SouthConnectorItemEntity<SouthItemSettings>;
          const command = {
            ...testData.south.itemCommand,
            id: 'testItemId',
            syncWithGroup: undefined
          } as unknown as SouthConnectorItemCommandDTO;

          await copySouthItemCommandToSouthItemEntity(
            southItemEntity,
            command,
            null,
            testData.south.list[0].type,
            testData.scanMode.list,
            [],
            false
          );

          assert.strictEqual(southItemEntity.syncWithGroup, false);
        });

        it('should synchronize an item of a group with it for a connector without history', async () => {
          const group = { id: 'group1' } as SouthItemGroupEntity;
          mockUtils.checkGroups.mock.mockImplementationOnce(() => group);
          const southItemEntity = {} as SouthConnectorItemEntity<SouthItemSettings>;
          const command: SouthConnectorItemCommandDTO = {
            ...testData.south.itemCommand,
            id: 'testItemId',
            groupId: 'group1',
            syncWithGroup: false
          };

          await copySouthItemCommandToSouthItemEntity(southItemEntity, command, null, 'ads', testData.scanMode.list, [group], false);

          assert.strictEqual(southItemEntity.group, group);
          assert.strictEqual(southItemEntity.syncWithGroup, true);
        });

        it('should not synchronize an item without group for a connector without history', async () => {
          const southItemEntity = {} as SouthConnectorItemEntity<SouthItemSettings>;
          const command: SouthConnectorItemCommandDTO = {
            ...testData.south.itemCommand,
            id: 'testItemId',
            groupId: null,
            groupName: null,
            syncWithGroup: true
          };

          await copySouthItemCommandToSouthItemEntity(southItemEntity, command, null, 'ads', testData.scanMode.list, [], false);

          assert.strictEqual(southItemEntity.syncWithGroup, false);
        });
      });
    });
  });
});
