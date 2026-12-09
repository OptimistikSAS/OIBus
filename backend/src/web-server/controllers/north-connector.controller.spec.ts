import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';

import type { NorthConnectorCommandDTO } from '../../../shared/model/api/north-connector.model';
import type { StandardTransformerDTO, TransformerDTOWithOptions } from '../../../shared/model/api/transformer.model';

import type NorthService from '../../service/north.service';
import type OIBusService from '../../service/oibus.service';
import type UserService from '../../service/user.service';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createMock, createMockServices, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../express';
import type { NorthConnectorController as NorthConnectorControllerShape } from './north-connector.controller';

const nodeRequire = require;

let mockNorthServiceModule: Record<string, ReturnType<typeof mock.fn>>;
let NorthConnectorController: typeof NorthConnectorControllerShape;

before(() => {
  mockNorthServiceModule = {
    toNorthConnectorDTO: mock.fn((connector: unknown, getUserInfo: (id: string) => void, findTrustedEntry: (id: string) => unknown) => {
      getUserInfo('');
      findTrustedEntry('');
      return connector;
    }),
    toNorthConnectorLightDTO: mock.fn((connector: unknown, getUserInfo: (id: string) => void) => {
      getUserInfo('');
      return connector;
    })
  };
  mockModule(nodeRequire, '../../service/north.service', mockNorthServiceModule);
  const mod = reloadModule<{ NorthConnectorController: typeof NorthConnectorControllerShape }>(nodeRequire, './north-connector.controller');
  NorthConnectorController = mod.NorthConnectorController;
});

describe('NorthConnectorController', () => {
  let controller: NorthConnectorControllerShape;
  let northService: Mocked<NorthService>;
  let oIBusService: Mocked<OIBusService>;
  let userService: Mocked<UserService>;
  let mockRequest: Partial<CustomExpressRequest>;

  beforeEach(() => {
    northService = createMock<NorthService>();
    oIBusService = createMock<OIBusService>();
    userService = createMock<UserService>();
    mockRequest = {
      services: createMockServices({ northService, oIBusService, userService }),
      user: { id: 'test', login: 'testUser' }
    } as Partial<CustomExpressRequest>;
    mockNorthServiceModule.toNorthConnectorDTO = mock.fn(
      (connector: unknown, getUserInfo: (id: string) => void, findTrustedEntry: (id: string) => unknown) => {
        getUserInfo('');
        findTrustedEntry('');
        return connector;
      }
    );
    mockNorthServiceModule.toNorthConnectorLightDTO = mock.fn((connector: unknown, getUserInfo: (id: string) => void) => {
      getUserInfo('');
      return connector;
    });
    controller = new NorthConnectorController();
  });

  it('should return a list of north connectors', async () => {
    const mockNorthConnectors = testData.north.list;
    northService.list.mock.mockImplementation(() => mockNorthConnectors);

    const result = controller.list(mockRequest as CustomExpressRequest);

    assert.strictEqual(northService.list.mock.calls.length, 1);
    assert.deepStrictEqual(result, mockNorthConnectors);
  });

  it('should return a north connector by ID', async () => {
    const mockNorthConnector = testData.north.list[0];
    const northId = mockNorthConnector.id;
    northService.findById.mock.mockImplementation(() => mockNorthConnector);

    const result = await controller.findById(northId, mockRequest as CustomExpressRequest);

    assert.strictEqual(northService.findById.mock.calls.length, 1);
    assert.deepStrictEqual(northService.findById.mock.calls[0].arguments[0], northId);
    assert.deepStrictEqual(result, mockNorthConnector);
  });

  it('should create a new north connector', async () => {
    const command: NorthConnectorCommandDTO = testData.north.command;
    const createdNorthConnector = testData.north.list[0];
    northService.create.mock.mockImplementation(async () => createdNorthConnector);

    const result = await controller.create(command, undefined, mockRequest as CustomExpressRequest);

    assert.strictEqual(northService.create.mock.calls.length, 1);
    assert.deepStrictEqual(northService.create.mock.calls[0].arguments, [command, null, 'test']);
    assert.deepStrictEqual(result, createdNorthConnector);
  });

  it('should update an existing north connector', async () => {
    const northId = testData.north.list[0].id;
    const command: NorthConnectorCommandDTO = testData.north.command;
    northService.update.mock.mockImplementation(async () => undefined);

    await controller.update(northId, command, mockRequest as CustomExpressRequest);

    assert.strictEqual(northService.update.mock.calls.length, 1);
    assert.deepStrictEqual(northService.update.mock.calls[0].arguments, [northId, command, 'test']);
  });

  it('should delete a north connector', async () => {
    const northId = testData.north.list[0].id;
    northService.delete.mock.mockImplementation(async () => undefined);

    await controller.delete(northId, mockRequest as CustomExpressRequest);

    assert.strictEqual(northService.delete.mock.calls.length, 1);
    assert.deepStrictEqual(northService.delete.mock.calls[0].arguments, [northId, 'test']);
  });

  it('should start a north connector', async () => {
    const northId = testData.north.list[0].id;
    northService.start.mock.mockImplementation(async () => undefined);

    await controller.start(northId, mockRequest as CustomExpressRequest);

    assert.strictEqual(northService.start.mock.calls.length, 1);
    assert.deepStrictEqual(northService.start.mock.calls[0].arguments[0], northId);
  });

  it('should stop a north connector', async () => {
    const northId = testData.north.list[0].id;
    northService.stop.mock.mockImplementation(async () => undefined);

    await controller.stop(northId, mockRequest as CustomExpressRequest);

    assert.strictEqual(northService.stop.mock.calls.length, 1);
    assert.deepStrictEqual(northService.stop.mock.calls[0].arguments[0], northId);
  });

  it('should get north connector metrics', async () => {
    const northId = testData.north.list[0].id;
    northService.getNorthMetric.mock.mockImplementation(() => testData.north.metrics);

    const result = controller.getMetrics(northId, mockRequest as CustomExpressRequest);

    assert.deepStrictEqual(northService.getNorthMetric.mock.calls[0].arguments, [northId]);
    assert.deepStrictEqual(result, testData.north.metrics);
  });

  it('should reset north connector metrics', async () => {
    const northId = testData.north.list[0].id;
    oIBusService.resetNorthMetrics.mock.mockImplementation(async () => undefined);

    await controller.resetMetrics(northId, mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.resetNorthMetrics.mock.calls.length, 1);
    assert.deepStrictEqual(oIBusService.resetNorthMetrics.mock.calls[0].arguments[0], northId);
  });

  it('should add or edit a transformer', async () => {
    const northId = testData.north.list[0].id;
    const transformer: TransformerDTOWithOptions = {
      id: 'northTransformerId1',
      transformer: testData.transformers.list[0] as StandardTransformerDTO,
      options: {},
      source: { type: 'oianalytics-setpoint' }
    };
    northService.addOrEditTransformer.mock.mockImplementation(async () => undefined);

    await controller.addOrEditTransformer(northId, transformer, mockRequest as CustomExpressRequest);

    assert.strictEqual(northService.addOrEditTransformer.mock.calls.length, 1);
    assert.deepStrictEqual(northService.addOrEditTransformer.mock.calls[0].arguments, [northId, transformer, 'test']);
  });

  it('should remove a transformer', async () => {
    const northId = testData.north.list[0].id;
    const transformerId = testData.transformers.list[0].id;
    northService.removeTransformer.mock.mockImplementation(async () => undefined);

    await controller.removeTransformer(northId, transformerId, mockRequest as CustomExpressRequest);

    assert.strictEqual(northService.removeTransformer.mock.calls.length, 1);
    assert.deepStrictEqual(northService.removeTransformer.mock.calls[0].arguments, [northId, transformerId, 'test']);
  });
});
