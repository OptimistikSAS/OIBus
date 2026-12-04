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
import { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import { OIBusTestingError, OIBusValidationError } from '../../model/types';
import type CertificateService from '../../service/certificate.service';
import type OIBusService from '../../service/oibus.service';
import type UserService from '../../service/user.service';
import testData from '../../tests/utils/test-data';
import { createMock, createMockServices, fixTsoaModuleResolution, Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import { CustomExpressRequest } from '../express';
import type { EngineController as EngineControllerShape } from './engine.controller';

const nodeRequire = createRequire(import.meta.url);

let mockOIBusServiceModule: { toEngineSettingsDTO: ReturnType<typeof mock.fn>; UPSTREAM_PROXY_CERTIFICATE_NAME: string };
let EngineController: typeof EngineControllerShape;

before(() => {
  fixTsoaModuleResolution(nodeRequire);
  mockOIBusServiceModule = {
    toEngineSettingsDTO: mock.fn((settings: unknown) => settings),
    UPSTREAM_PROXY_CERTIFICATE_NAME: 'Upstream proxy'
  };
  mockModule(nodeRequire, '../../service/oibus.service', mockOIBusServiceModule);
  const mod = reloadModule<{ EngineController: typeof EngineControllerShape }>(nodeRequire, './engine.controller');
  EngineController = mod.EngineController;
});

const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } };
const trustedCertificate = testData.certificates.list[0];

describe('EngineController', () => {
  let controller: EngineControllerShape;
  let oIBusService: Mocked<OIBusService>;
  let userService: Mocked<UserService>;
  let certificateService: Mocked<CertificateService>;
  let mockRequest: Partial<CustomExpressRequest>;

  beforeEach(() => {
    oIBusService = createMock<OIBusService>();
    userService = createMock<UserService>();
    certificateService = createMock<CertificateService>({
      trustServerIdentity: () => trustedCertificate,
      // saves with a trust adding the certificates as `trustServerIdentity` does
      saveTrustingServerCertificates: async (trustedBy, trustAndSave) =>
        trustAndSave((identity, name) => certificateService.trustServerIdentity(identity, name, trustedBy))
    });
    mockRequest = {
      user: { id: testData.users.list[0].id, login: testData.users.list[0].login },
      ip: '192.168.1.12',
      services: createMockServices({ oIBusService, userService, certificateService })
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
    assert.deepStrictEqual(oIBusService.updateEngineProxy.mock.calls[0].arguments.slice(0, 2), [command, testData.users.list[0].id]);
    // the certificate of the upstream proxy trusted in the form is added to the store, by the user of the request
    const trustCertificate = oIBusService.updateEngineProxy.mock.calls[0].arguments[2]!;
    assert.strictEqual(trustCertificate(identity), trustedCertificate);
    assert.deepStrictEqual(certificateService.trustServerIdentity.mock.calls[0].arguments, [
      identity,
      'Upstream proxy',
      testData.users.list[0].id
    ]);
  });

  it('should test the connection to the upstream proxy', async () => {
    const command: EngineProxyCommandDTO = testData.engine.proxyCommand;
    oIBusService.testUpstreamProxy.mock.mockImplementation(async () => ({ items: [] }));

    assert.deepStrictEqual(await controller.testUpstreamProxy(command, mockRequest as CustomExpressRequest), { items: [] });
    await controller.testUpstreamProxy(command, mockRequest as CustomExpressRequest, true);

    assert.deepStrictEqual(oIBusService.testUpstreamProxy.mock.calls[0].arguments, [command, false]);
    assert.deepStrictEqual(oIBusService.testUpstreamProxy.mock.calls[1].arguments, [command, true]);
  });

  it('should report the failed test of the upstream proxy as a testing error, keeping validation errors', async () => {
    const command: EngineProxyCommandDTO = testData.engine.proxyCommand;
    oIBusService.testUpstreamProxy.mock.mockImplementationOnce(async () => {
      throw new Error('ECONNREFUSED');
    });
    await assert.rejects(controller.testUpstreamProxy(command, mockRequest as CustomExpressRequest), new OIBusTestingError('ECONNREFUSED'));

    const validationError = new OIBusValidationError('The forward proxy is not enabled');
    oIBusService.testUpstreamProxy.mock.mockImplementationOnce(async () => {
      throw validationError;
    });
    await assert.rejects(controller.testUpstreamProxy(command, mockRequest as CustomExpressRequest), validationError);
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
