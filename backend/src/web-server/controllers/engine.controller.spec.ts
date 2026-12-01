import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { before, beforeEach, describe, it, mock } from 'node:test';

import {
  EngineGeneralCommandDTO,
  EngineLoggerCommandDTO,
  EngineProxyCommandDTO,
  EngineSettingsCommandDTO,
  EngineSettingsUpdateResultDTO,
  EngineWebServerCommandDTO
} from '../../../shared/model/api/engine.model';

import type OIBusService from '../../service/oibus.service';
import type UserService from '../../service/user.service';
import testData from '../../tests/utils/test-data';
import { createMock, createMockServices, fixTsoaModuleResolution, Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import { CustomExpressRequest } from '../express';
import type { EngineController as EngineControllerShape } from './engine.controller';

const nodeRequire = createRequire(import.meta.url);

let mockOIBusServiceModule: Record<string, ReturnType<typeof mock.fn>>;
let EngineController: typeof EngineControllerShape;

before(() => {
  fixTsoaModuleResolution(nodeRequire);
  mockOIBusServiceModule = { toEngineSettingsDTO: mock.fn((settings: unknown) => settings) };
  mockModule(nodeRequire, '../../service/oibus.service', mockOIBusServiceModule);
  const mod = reloadModule<{ EngineController: typeof EngineControllerShape }>(nodeRequire, './engine.controller');
  EngineController = mod.EngineController;
});

describe('EngineController', () => {
  let controller: EngineControllerShape;
  let oIBusService: Mocked<OIBusService>;
  let userService: Mocked<UserService>;
  let mockRequest: Partial<CustomExpressRequest>;

  beforeEach(() => {
    oIBusService = createMock<OIBusService>();
    userService = createMock<UserService>();
    mockRequest = {
      user: { id: testData.users.list[0].id, login: testData.users.list[0].login },
      ip: '192.168.1.12',
      services: createMockServices({ oIBusService, userService })
    } as Partial<CustomExpressRequest>;
    mockOIBusServiceModule.toEngineSettingsDTO = mock.fn((settings: unknown) => settings);
    controller = new EngineController();
  });

  it('should return engine settings', async () => {
    const mockSettings = testData.engine.settings;
    oIBusService.getEngineSettings.mock.mockImplementation(() => mockSettings);

    const result = await controller.getEngineSettings(mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.getEngineSettings.mock.calls.length, 1);
    assert.deepStrictEqual(result, mockSettings);
  });

  it('should update engine settings', async () => {
    const command: EngineSettingsCommandDTO = testData.engine.command;
    oIBusService.updateEngineSettings.mock.mockImplementation(async () => ({}) as EngineSettingsUpdateResultDTO);

    await controller.updateEngineSettings(command, mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.updateEngineSettings.mock.calls.length, 1);
    // the address the settings are saved from must stay allowed
    assert.deepStrictEqual(oIBusService.updateEngineSettings.mock.calls[0].arguments, [command, testData.users.list[0].id, '192.168.1.12']);
  });

  it('should return engine metrics', async () => {
    oIBusService.getEngineMetrics.mock.mockImplementation(() => testData.engine.metrics);

    const result = controller.getEngineMetrics(mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.getEngineMetrics.mock.calls.length, 1);
    assert.deepStrictEqual(result, testData.engine.metrics);
  });

  it('should return home metrics', async () => {
    const homeMetrics = { norths: {}, engine: testData.engine.metrics, souths: {} };
    oIBusService.getHomeMetrics.mock.mockImplementation(() => homeMetrics);

    const result = controller.getHomeMetrics(mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.getHomeMetrics.mock.calls.length, 1);
    assert.deepStrictEqual(result, homeMetrics);
  });

  it('should return the data flow', () => {
    const links = [{ northId: 'northId', sourceType: 'oianalytics-setpoint' as const, southId: null, transformers: [], itemCount: null }];
    oIBusService.getDataFlow.mock.mockImplementation(() => links);

    assert.deepStrictEqual(controller.getDataFlow(mockRequest as CustomExpressRequest), links);
    assert.strictEqual(oIBusService.getDataFlow.mock.calls.length, 1);
  });

  it('should return the server identities to review', () => {
    const reviews = [{ type: 'registration' as const, id: null, name: null, side: null, status: 'unknown' as const }];
    oIBusService.getServerIdentityReviews.mock.mockImplementation(() => reviews);

    assert.deepStrictEqual(controller.getServerIdentityReviews(mockRequest as CustomExpressRequest), reviews);
  });

  it('should reset engine metrics', async () => {
    oIBusService.resetEngineMetrics.mock.mockImplementation(async () => undefined);

    await controller.resetEngineMetrics(mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.resetEngineMetrics.mock.calls.length, 1);
  });

  it('should restart OIBus', async () => {
    oIBusService.restart.mock.mockImplementation(async () => undefined);

    await controller.restart(mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.restart.mock.calls.length, 1);
  });

  it('should dump OIBus memory', async () => {
    oIBusService.dumpMemory.mock.mockImplementation(() => ({ filename: 'oibus-memory-dump.heapsnapshot' }));

    const result = await controller.dumpMemory(mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.dumpMemory.mock.calls.length, 1);
    assert.deepStrictEqual(result, { filename: 'oibus-memory-dump.heapsnapshot' });
  });

  it('should return OIBus info', async () => {
    const mockInfo = testData.engine.oIBusInfo;
    oIBusService.getInfo.mock.mockImplementation(() => mockInfo);

    const result = await controller.getInfo(mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.getInfo.mock.calls.length, 1);
    assert.deepStrictEqual(result, mockInfo);
  });

  it('should check OIBus status', async () => {
    await controller.getOIBusStatus(mockRequest as CustomExpressRequest);
  });

  it('should update engine name', async () => {
    const command: EngineGeneralCommandDTO = testData.engine.generalCommand;
    oIBusService.updateEngineGeneral.mock.mockImplementation(async () => undefined);

    await controller.updateEngineGeneral(command, mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.updateEngineGeneral.mock.calls.length, 1);
    assert.deepStrictEqual(oIBusService.updateEngineGeneral.mock.calls[0].arguments, [command, testData.users.list[0].id]);
  });

  it('should update engine web server settings', async () => {
    const command: EngineWebServerCommandDTO = testData.engine.webServerCommand;
    oIBusService.updateEngineWebServer.mock.mockImplementation(async () => ({}) as EngineSettingsUpdateResultDTO);

    await controller.updateEngineWebServer(command, mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.updateEngineWebServer.mock.calls.length, 1);
    // the address the settings are saved from must stay allowed
    assert.deepStrictEqual(oIBusService.updateEngineWebServer.mock.calls[0].arguments, [
      command,
      testData.users.list[0].id,
      '192.168.1.12'
    ]);
  });

  it('should update engine proxy settings', async () => {
    const command: EngineProxyCommandDTO = testData.engine.proxyCommand;
    oIBusService.updateEngineProxy.mock.mockImplementation(async () => undefined);

    await controller.updateEngineProxy(command, mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.updateEngineProxy.mock.calls.length, 1);
    assert.deepStrictEqual(oIBusService.updateEngineProxy.mock.calls[0].arguments, [command, testData.users.list[0].id]);
  });

  it('should update engine logger settings', async () => {
    const command: EngineLoggerCommandDTO = testData.engine.loggerCommand;
    oIBusService.updateEngineLogger.mock.mockImplementation(async () => undefined);

    await controller.updateEngineLogger(command, mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.updateEngineLogger.mock.calls.length, 1);
    assert.deepStrictEqual(oIBusService.updateEngineLogger.mock.calls[0].arguments, [command, testData.users.list[0].id]);
  });

  it('should check OIBus status via the legacy alias', async () => {
    const spy = mock.method(controller, 'getOIBusStatus');

    await controller.getOIBusStatusLegacyAlias(mockRequest as CustomExpressRequest);

    assert.strictEqual(spy.mock.calls.length, 1);
    assert.strictEqual(spy.mock.calls[0].arguments[0], mockRequest);
  });
});
