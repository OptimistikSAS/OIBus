import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';

import type { EngineProxyCommandDTO } from '../../../../shared/model/api/engine.model';

import { OIBusTestingError, OIBusValidationError } from '../../../model/types';
import type CertificateService from '../../../service/certificate.service';
import type OIBusService from '../../../service/oibus.service';
import type UserService from '../../../service/user.service';
import testData from '../../../tests/utils/test-data';
import type { Mocked } from '../../../tests/utils/test-utils';
import { createMock, createMockServices, mockModule, reloadModule } from '../../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../../express';
import type { EngineInternalController as EngineInternalControllerShape } from './engine-internal.controller';

const nodeRequire = require;

let mockOIBusServiceModule: { toEngineSettingsDTO: ReturnType<typeof mock.fn>; UPSTREAM_PROXY_CERTIFICATE_NAME: string };
let EngineInternalController: typeof EngineInternalControllerShape;

before(() => {
  mockOIBusServiceModule = {
    toEngineSettingsDTO: mock.fn((settings: unknown) => settings),
    UPSTREAM_PROXY_CERTIFICATE_NAME: 'Upstream proxy'
  };
  mockModule(nodeRequire, '../../../service/oibus.service', mockOIBusServiceModule);
  const mod = reloadModule<{ EngineInternalController: typeof EngineInternalControllerShape }>(nodeRequire, './engine-internal.controller');
  EngineInternalController = mod.EngineInternalController;
});

const trustedCertificate = testData.certificates.list[0];

describe('EngineInternalController', () => {
  let controller: EngineInternalControllerShape;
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
    controller = new EngineInternalController();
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

  it('should return the certificate of the web server', () => {
    const webServerCertificate = { selfSigned: true, certificateId: 'certificateId', certificateName: 'OIBus web server' };
    oIBusService.getWebServerCertificate.mock.mockImplementation(() => webServerCertificate);

    const result = controller.getWebServerCertificate(mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.getWebServerCertificate.mock.calls.length, 1);
    assert.deepStrictEqual(result, webServerCertificate);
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

  it('should dump OIBus memory', async () => {
    oIBusService.dumpMemory.mock.mockImplementation(() => ({ filename: 'oibus-memory-dump.heapsnapshot' }));

    const result = await controller.dumpMemory(mockRequest as CustomExpressRequest);

    assert.strictEqual(oIBusService.dumpMemory.mock.calls.length, 1);
    assert.deepStrictEqual(result, { filename: 'oibus-memory-dump.heapsnapshot' });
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
});
