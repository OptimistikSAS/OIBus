import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';

import type { NorthConnectorCommandDTO } from '../../../shared/model/api/north-connector.model';
import type { StandardTransformerDTO, TransformerDTOWithOptions } from '../../../shared/model/api/transformer.model';
import type { OIBusNorthType } from '../../../shared/model/connector/north-manifest.model';
import type { CacheContentUpdateCommand, CacheSearchResult, FileCacheContent } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerTrustState } from '../../../shared/model/domain/server-identity.model';

import { OIBusTestingError, OIBusValidationError } from '../../model/types';
import type NorthService from '../../service/north.service';
import type OIBusService from '../../service/oibus.service';
import type UserService from '../../service/user.service';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createMock, createMockServices, fixTsoaModuleResolution, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../express';
import type { NorthConnectorController as NorthConnectorControllerShape } from './north-connector.controller';

const nodeRequire = require;

let mockNorthServiceModule: Record<string, ReturnType<typeof mock.fn>>;
let NorthConnectorController: typeof NorthConnectorControllerShape;

before(() => {
  fixTsoaModuleResolution(nodeRequire);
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

  it('should return north connector types', async () => {
    const mockManifests = [testData.north.manifest];
    northService.listManifest.mock.mockImplementation(() => mockManifests);

    const result = controller.listManifest(mockRequest as CustomExpressRequest);

    assert.strictEqual(northService.listManifest.mock.calls.length, 1);
    assert.deepStrictEqual(result, [
      {
        id: testData.north.manifest.id,
        category: testData.north.manifest.category,
        beta: testData.north.manifest.beta,
        types: testData.north.manifest.types
      }
    ]);
  });

  it('should return north connector types with beta flag carried through', async () => {
    const mockManifests = [{ ...testData.north.manifest, beta: true }];
    northService.listManifest.mock.mockImplementation(() => mockManifests);

    const result = controller.listManifest(mockRequest as CustomExpressRequest);

    assert.deepStrictEqual(result, [
      {
        id: testData.north.manifest.id,
        category: testData.north.manifest.category,
        beta: true,
        types: testData.north.manifest.types
      }
    ]);
  });

  it('should return a north connector manifest', async () => {
    const mockManifest = testData.north.manifest;
    const type = testData.north.manifest.id;
    northService.getManifest.mock.mockImplementation(() => mockManifest);

    const result = controller.getManifest(type, mockRequest as CustomExpressRequest);

    assert.strictEqual(northService.getManifest.mock.calls.length, 1);
    assert.deepStrictEqual(result, mockManifest);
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

  it('should test north connection', async () => {
    const northId = testData.north.list[0].id;
    const northType: OIBusNorthType = testData.north.command.type;
    const settings = testData.north.command.settings;
    northService.testNorth.mock.mockImplementation(async () => ({ items: [] }));

    await controller.testNorth(northId, northType, settings, mockRequest as CustomExpressRequest);

    assert.strictEqual(northService.testNorth.mock.calls.length, 1);
    assert.deepStrictEqual(northService.testNorth.mock.calls[0].arguments, [northId, northType, settings, null, false]);
  });

  it('should wrap errors when testing north connection', async () => {
    const northId = testData.north.list[0].id;
    const northType: OIBusNorthType = testData.north.command.type;
    const settings = testData.north.command.settings;
    northService.testNorth.mock.mockImplementation(async () => {
      throw new Error('North connection failure');
    });

    try {
      await controller.testNorth(northId, northType, settings, mockRequest as CustomExpressRequest);
      assert.fail('Expected error to be thrown');
    } catch (error) {
      assert.ok(error instanceof OIBusTestingError);
      assert.strictEqual(error.message, 'North connection failure');
    }
    assert.strictEqual(northService.testNorth.mock.calls.length, 1);
    assert.deepStrictEqual(northService.testNorth.mock.calls[0].arguments, [northId, northType, settings, null, false]);
  });

  describe('with the identity of the server', () => {
    const identity: ServerIdentity = { type: 'ssh-host-key', fingerprint: 'SHA256:presented', details: { keyType: 'ssh-ed25519' } };
    const otherIdentity: ServerIdentity = { type: 'ssh-host-key', fingerprint: 'SHA256:other', details: { keyType: 'ssh-ed25519' } };
    const trustState: ServerTrustState = {
      identity: {
        ...identity,
        certificateId: 'certificateId',
        certificateName: 'Server host key',
        trustedBy: 'user1',
        trustedAt: '2020-01-01T00:00:00.000Z'
      },
      pending: { identity: otherIdentity, status: 'changed' }
    };
    const trustStateDTO = {
      identity: {
        ...identity,
        certificateId: 'certificateId',
        certificateName: 'Server host key',
        trustedBy: { id: 'user1', friendlyName: 'User 1' },
        trustedAt: '2020-01-01T00:00:00.000Z'
      },
      pending: { identity: otherIdentity, status: 'changed' }
    };

    beforeEach(() => {
      userService.getUserInfo.mock.mockImplementation((id: string) => ({ id, friendlyName: 'User 1' }));
    });

    it('should retrieve the identity of the server with the settings as edited', async () => {
      northService.retrieveServerIdentity.mock.mockImplementation(async () => ({ identity, status: 'unknown' }));

      const result = await controller.retrieveServerIdentity(
        testData.north.list[0].id,
        testData.north.command.type,
        testData.north.command.settings,
        mockRequest as CustomExpressRequest,
        identity.fingerprint
      );

      assert.deepStrictEqual(result, { identity, status: 'unknown' });
      assert.deepStrictEqual(northService.retrieveServerIdentity.mock.calls[0].arguments, [
        testData.north.list[0].id,
        testData.north.command.type,
        testData.north.command.settings,
        identity.fingerprint
      ]);
    });

    it('should wrap the errors when retrieving the identity of the server', async () => {
      northService.retrieveServerIdentity.mock.mockImplementation(async () => {
        throw new Error('ECONNREFUSED');
      });

      await assert.rejects(
        controller.retrieveServerIdentity(
          testData.north.list[0].id,
          testData.north.command.type,
          testData.north.command.settings,
          mockRequest as CustomExpressRequest
        ),
        new OIBusTestingError('ECONNREFUSED')
      );
      assert.strictEqual(northService.retrieveServerIdentity.mock.calls[0].arguments[3], null);
    });

    it('should get the trust of a north connector in the identity of its server', () => {
      northService.getServerTrustState.mock.mockImplementation(() => trustState);

      const result = controller.getServerTrust(testData.north.list[0].id, mockRequest as CustomExpressRequest);

      assert.deepStrictEqual(northService.getServerTrustState.mock.calls[0].arguments, [testData.north.list[0].id]);
      assert.deepStrictEqual(userService.getUserInfo.mock.calls[0].arguments, ['user1']);
      assert.deepStrictEqual(result, trustStateDTO);
    });

    it('should trust the identity of the server of a north connector, by the user', async () => {
      await controller.trustServerIdentity(
        testData.north.list[0].id,
        { fingerprint: identity.fingerprint },
        mockRequest as CustomExpressRequest
      );

      assert.deepStrictEqual(northService.trustServerIdentity.mock.calls[0].arguments, [
        testData.north.list[0].id,
        identity.fingerprint,
        'test'
      ]);
    });

    it('should keep a validation error when trusting the identity of the server of a north connector', async () => {
      const error = new OIBusValidationError('not the one to trust');
      northService.trustServerIdentity.mock.mockImplementation(async () => {
        throw error;
      });

      await assert.rejects(
        controller.trustServerIdentity(
          testData.north.list[0].id,
          { fingerprint: identity.fingerprint },
          mockRequest as CustomExpressRequest
        ),
        error
      );
    });

    it('should wrap other errors when trusting the identity of the server of a north connector', async () => {
      northService.trustServerIdentity.mock.mockImplementation(async () => {
        throw new Error('connection failed');
      });

      await assert.rejects(
        controller.trustServerIdentity(
          testData.north.list[0].id,
          { fingerprint: identity.fingerprint },
          mockRequest as CustomExpressRequest
        ),
        new OIBusTestingError('connection failed')
      );
    });

    it('should forward the fingerprint trusted in the form when testing the connection', async () => {
      const northType: OIBusNorthType = testData.north.command.type;

      await controller.testNorth(
        testData.north.list[0].id,
        northType,
        testData.north.command.settings,
        mockRequest as CustomExpressRequest,
        identity.fingerprint,
        true
      );

      assert.deepStrictEqual(northService.testNorth.mock.calls[0].arguments, [
        testData.north.list[0].id,
        northType,
        testData.north.command.settings,
        identity.fingerprint,
        true
      ]);
    });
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

  it('should search cache content with default params', async () => {
    const northId = testData.north.list[0].id;
    const mockCacheResult: CacheSearchResult = {} as CacheSearchResult;
    oIBusService.searchCacheContent.mock.mockImplementation(async () => mockCacheResult);

    const result = await controller.searchCacheContent(
      northId,
      undefined,
      undefined,
      undefined,
      undefined,
      mockRequest as CustomExpressRequest
    );

    assert.strictEqual(oIBusService.searchCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(oIBusService.searchCacheContent.mock.calls[0].arguments, [
      'north',
      northId,
      { start: undefined, end: undefined, nameContains: undefined, maxNumberOfFilesReturned: 0 }
    ]);
    assert.deepStrictEqual(result, mockCacheResult);
  });

  it('should search cache content with parameters', async () => {
    const northId = testData.north.list[0].id;
    const nameContains = 'test';
    const start = testData.constants.dates.DATE_1;
    const end = testData.constants.dates.DATE_2;
    const mockCacheResult: CacheSearchResult = {} as CacheSearchResult;
    oIBusService.searchCacheContent.mock.mockImplementation(async () => mockCacheResult);

    const result = await controller.searchCacheContent(northId, nameContains, start, end, 10000, mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.searchCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(oIBusService.searchCacheContent.mock.calls[0].arguments, [
      'north',
      northId,
      { start, end, nameContains, maxNumberOfFilesReturned: 10000 }
    ]);
    assert.deepStrictEqual(result, mockCacheResult);
  });

  it('should get cache file content', async () => {
    const northId = testData.north.list[0].id;
    const folder = 'cache';
    const filename = 'test-file';
    const mockFileContent: FileCacheContent = {} as FileCacheContent;
    oIBusService.getFileFromCache.mock.mockImplementation(async () => mockFileContent);

    await controller.getCacheFileContent(northId, filename, folder, mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.getFileFromCache.mock.calls.length, 1);
    assert.deepStrictEqual(oIBusService.getFileFromCache.mock.calls[0].arguments, ['north', northId, folder, filename]);
  });

  it('should update cache content', async () => {
    const northId = testData.north.list[0].id;
    oIBusService.updateCacheContent.mock.mockImplementation(async () => undefined);

    await controller.updateCacheContent(northId, {} as CacheContentUpdateCommand, mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.updateCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(oIBusService.updateCacheContent.mock.calls[0].arguments, ['north', northId, {}]);
  });
});
