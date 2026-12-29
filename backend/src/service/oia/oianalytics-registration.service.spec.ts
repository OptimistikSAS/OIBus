import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { RegistrationSettingsCommandDTO } from '../../../shared/model/api/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';
import { COMMAND_REQUIRED_PERMISSIONS } from '../../../shared/model/oia/command.model';

import type { OIAnalyticsRegistration, OIAnalyticsRegistrationEditCommand } from '../../model/oianalytics-registration.model';
import { NotFoundError, OIBusValidationError } from '../../model/types';
import type CertificateRepository from '../../repository/config/certificate.repository';
import type EngineRepository from '../../repository/config/engine.repository';
import type OIAnalyticsRegistrationRepository from '../../repository/config/oianalytics-registration.repository';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import type LoggerMock from '../../tests/__mocks__/service/logger/logger.mock';
import { createOIAnalyticsClientMock } from '../../tests/__mocks__/service/oia/oianalytics-client.mock';
import { createTestCertificate } from '../../tests/utils/certificate-utils';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createMock, flushPromises, mockModule, reloadModule, seq } from '../../tests/utils/test-utils';
import JoiValidator from '../../web-server/controllers/validators/joi.validator';
import { toStoredProxySettings } from '../proxy.utils';
import { getErrorMessage } from '../utils';
import { OIANALYTICS_IN_CLEAR_WARNING } from '../utils-clear-text';
import { toAllowedCommands, toCommandPermissions } from './command-permissions.utils';
import type OIAnalyticsClient from './oianalytics-client.service';
import { OIAnalyticsInvalidGrantError, OIAnalyticsSigningKeyUnsupportedError } from './oianalytics-client.service';
import type OIAnalyticsRegistrationServiceType from './oianalytics-registration.service';
import type {
  getPrivateCipherKeys as getPrivateCipherKeysType,
  toOIAnalyticsRegistrationDTO as toOIAnalyticsRegistrationDTOType
} from './oianalytics-registration.service';

const nodeRequire = require;

/** The registration settings the repository saves: the permissions apply to all their commands */
/** The registration settings of the form, as the requests to OIAnalytics use them: without the permissions */
const toFormRegistration = (command: RegistrationSettingsCommandDTO) => {
  const { commandPermissions: _commandPermissions, ...settings } = command;
  return { ...settings, proxy: toStoredProxySettings(settings.proxy), allowedCommands: [] };
};

const toEditCommand = (command: RegistrationSettingsCommandDTO): OIAnalyticsRegistrationEditCommand => {
  const { commandPermissions, serverTrust: _serverTrust, ...settings } = command;
  return { ...settings, proxy: toStoredProxySettings(settings.proxy), allowedCommands: toAllowedCommands(commandPermissions) };
};

// Mocked module exports — mutated in-place between tests
let mockUtils: Record<string, unknown>;
let mockEncryptionService: { encryptionService: EncryptionServiceMock };

let OIAnalyticsRegistrationService: new (
  ...args: ConstructorParameters<typeof OIAnalyticsRegistrationServiceType>
) => InstanceType<typeof OIAnalyticsRegistrationServiceType>;
let toOIAnalyticsRegistrationDTO: typeof toOIAnalyticsRegistrationDTOType;
let getPrivateCipherKeys: typeof getPrivateCipherKeysType;

before(() => {
  mockUtils = {
    getOIBusInfo: mock.fn(() => testData.engine.oIBusInfo),
    createFolder: mock.fn(),
    filesExists: mock.fn(),
    getErrorMessage
  };
  mockEncryptionService = {
    encryptionService: new EncryptionServiceMock()
  };

  mockModule(nodeRequire, '../utils', mockUtils);
  mockModule(nodeRequire, '../encryption.service', mockEncryptionService);
  // already loaded, with the real encryption service, by the client imported above
  reloadModule(nodeRequire, './oianalytics-signing-key.utils');

  const mod = reloadModule<{
    default: new (
      ...args: ConstructorParameters<typeof OIAnalyticsRegistrationServiceType>
    ) => InstanceType<typeof OIAnalyticsRegistrationServiceType>;
    toOIAnalyticsRegistrationDTO: typeof toOIAnalyticsRegistrationDTOType;
    getPrivateCipherKeys: typeof getPrivateCipherKeysType;
  }>(nodeRequire, './oianalytics-registration.service');
  OIAnalyticsRegistrationService = mod.default;
  toOIAnalyticsRegistrationDTO = mod.toOIAnalyticsRegistrationDTO;
  getPrivateCipherKeys = mod.getPrivateCipherKeys;
});

describe('OIAnalytics Registration Service', () => {
  let oIAnalyticsRegistrationRepository: Mocked<OIAnalyticsRegistrationRepository>;
  let engineRepository: Mocked<EngineRepository>;
  let oIAnalyticsClient: Mocked<OIAnalyticsClient>;
  let certificateRepository: Mocked<CertificateRepository>;
  let trustCertificate: Mock<(identity: ServerIdentity) => { id: string }>;
  let logger: LoggerMock;
  let service: InstanceType<typeof OIAnalyticsRegistrationServiceType>;
  beforeEach(() => {
    oIAnalyticsRegistrationRepository = createMock<OIAnalyticsRegistrationRepository>();
    engineRepository = createMock<EngineRepository>();
    oIAnalyticsClient = createOIAnalyticsClientMock();
    certificateRepository = createMock<CertificateRepository>();
    trustCertificate = mock.fn(() => ({ id: 'trustedCertificateId' }));
    logger = new (nodeRequire('../../tests/__mocks__/service/logger/logger.mock') as { default: new () => LoggerMock }).default();

    mockUtils.getOIBusInfo = mock.fn(() => testData.engine.oIBusInfo);
    engineRepository.get.mock.mockImplementation(() => testData.engine.settings);
    // Reset encryptionService mock fns
    mockEncryptionService.encryptionService = new EncryptionServiceMock();

    mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: new Date(testData.constants.dates.FAKE_NOW) });

    const validator = new JoiValidator();
    mock.method(validator, 'validate', async () => undefined);
    service = new OIAnalyticsRegistrationService(
      validator,
      oIAnalyticsClient,
      oIAnalyticsRegistrationRepository,
      engineRepository as EngineRepository,
      certificateRepository,
      logger
    );
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should start with pending registration, checking the registration without renewing any token', () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.pending);
    const checkRegistrationMock = mock.fn(async () => undefined);
    service.checkRegistration = checkRegistrationMock;

    service.start();
    mock.timers.tick(10_000);

    assert.strictEqual(checkRegistrationMock.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsClient.requestAccessToken.mock.calls.length, 0);
    assert.strictEqual(oIAnalyticsClient.exchangeToken.mock.calls.length, 0);
    // the test data register on an http:// host
    assert.deepStrictEqual(
      logger.warn.mock.calls.map(call => call.arguments[0]),
      [OIANALYTICS_IN_CLEAR_WARNING]
    );
  });

  it('should only warn at start while it talks to OIAnalytics on an http:// host', () => {
    mock.method(service, 'renewTokenIfNeeded', async () => undefined);
    for (const registration of [
      { ...testData.oIAnalytics.registration.completed, host: 'https://oianalytics' },
      { ...testData.oIAnalytics.registration.completed, status: 'NOT_REGISTERED' as const }
    ]) {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => registration);
      service.start();
    }
    service.stop();

    assert.strictEqual(logger.warn.mock.calls.length, 0);
  });

  it('should start with completed registration, renewing the tokens right away and then regularly', async () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);
    const renewTokenIfNeeded = mock.method(service, 'renewTokenIfNeeded', async () => undefined);

    service.start();
    service.start();

    assert.strictEqual(renewTokenIfNeeded.mock.calls.length, 2);
    mock.timers.tick(60_000);
    // a second start does not run a second interval
    assert.strictEqual(renewTokenIfNeeded.mock.calls.length, 3);
    service.stop();
    mock.timers.tick(60_000);
    assert.strictEqual(renewTokenIfNeeded.mock.calls.length, 3);
  });

  it('should get registration settings', () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);

    assert.deepStrictEqual(service.getRegistrationSettings(), testData.oIAnalytics.registration.completed);
    assert.strictEqual(oIAnalyticsRegistrationRepository.get.mock.calls.length, 1);
  });

  it('should not get registration settings if not found', () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => null);

    assert.throws(() => service.getRegistrationSettings(), new NotFoundError('Registration settings not found'));
    assert.strictEqual(oIAnalyticsRegistrationRepository.get.mock.calls.length, 1);
  });

  it('should register', async () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(
      seq(
        () => testData.oIAnalytics.registration.completed,
        () => testData.oIAnalytics.registration.completed
      )
    );
    mockUtils.getOIBusInfo = mock.fn(
      seq(
        () => testData.engine.oIBusInfo,
        () => testData.engine.oIBusInfo
      )
    );
    const result = {
      redirectUrl: 'http://localhost:4200/api/oianalytics/oibus/check-registration?id=id',
      expirationDate: testData.constants.dates.FAKE_NOW,
      activationCode: '123ABC'
    };
    oIAnalyticsClient.register.mock.mockImplementationOnce(async () => result);
    oIAnalyticsClient.register.mock.mockImplementationOnce(async () => result);

    mock.method(crypto, 'generateKeyPair', (type: string, _options: unknown, cb: (err: null, pub: string, priv: string) => void) => {
      if (type === 'ec') cb(null, 'public signing key', 'private signing key');
      else cb(null, 'public key', 'private key');
    });
    const checkRegistrationMock = mock.fn(async () => undefined);
    service.checkRegistration = checkRegistrationMock;

    await service.register(testData.oIAnalytics.registration.command, testData.users.list[0].id, trustCertificate);

    assert.strictEqual(mockEncryptionService.encryptionService.encryptText.mock.calls.length, 2);
    assert.strictEqual(engineRepository.get.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsClient.register.mock.calls.length, 1);
    assert.strictEqual((mockUtils.getOIBusInfo as ReturnType<typeof mock.fn>).mock.calls.length, 1);
    assert.deepStrictEqual(oIAnalyticsRegistrationRepository.register.mock.calls[0].arguments, [
      toEditCommand(testData.oIAnalytics.registration.command),
      result.activationCode,
      'http://localhost:4200/api/oianalytics/oibus/check-registration?id=id',
      testData.constants.dates.FAKE_NOW,
      'public key',
      'private key',
      { publicKey: 'public signing key', privateKey: 'private signing key' },
      testData.users.list[0].id
    ]);

    mock.timers.tick(10_000);
    assert.strictEqual(checkRegistrationMock.mock.calls.length, 1);
    assert.deepStrictEqual(
      logger.warn.mock.calls.map(call => call.arguments[0]),
      [OIANALYTICS_IN_CLEAR_WARNING]
    );

    await service.register(testData.oIAnalytics.registration.command, testData.users.list[0].id, trustCertificate);
    mock.timers.tick(10_000);
    assert.strictEqual(checkRegistrationMock.mock.calls.length, 2);
  });

  it('should reject registration when key pair generation fails', async () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);

    const keyPairError = new Error('key pair generation failed');
    mock.method(
      crypto,
      'generateKeyPair',
      (_type: unknown, _options: unknown, cb: (err: Error | null, pub?: string, priv?: string) => void) => {
        cb(keyPairError);
      }
    );

    await assert.rejects(
      service.register(testData.oIAnalytics.registration.command, testData.users.list[0].id, trustCertificate),
      keyPairError
    );

    assert.strictEqual(oIAnalyticsClient.register.mock.calls.length, 0);
  });

  it('should register with proxy', async () => {
    const command: RegistrationSettingsCommandDTO = {
      host: 'http://localhost:4200/',
      certificateValidation: 'standard',
      trustedCertificateId: null,
      proxy: { enabled: true, url: 'http://localhost:3128', username: 'user', password: 'pass' },
      useApiGateway: true,
      apiGatewayHeaderKey: 'headerKey',
      apiGatewayHeaderValue: 'headerValue',
      apiGatewayBaseEndpoint: '/oianalytics',
      commandRefreshInterval: 10,
      commandRetryInterval: 5,
      messageRetryInterval: 5,
      commandPermissions: {
        updateVersion: true,
        operate: true,
        configureEngine: true,
        configureDataFlow: true,
        manageCertificates: true,
        configureCustomCode: true,
        manageAccess: true,
        manageRegistration: true,
        connectToDataSources: true,
        manageCache: true,
        diagnostics: true,
        setpoint: true
      }
    };
    const result = {
      redirectUrl: 'http://localhost:4200/api/oianalytics/oibus/check-registration?id=id',
      expirationDate: testData.constants.dates.FAKE_NOW,
      activationCode: '123ABC'
    };
    mock.method(crypto, 'generateKeyPair', (type: string, _options: unknown, cb: (err: null, pub: string, priv: string) => void) => {
      if (type === 'ec') cb(null, 'public signing key', 'private signing key');
      else cb(null, 'public key', 'private key');
    });
    oIAnalyticsClient.register.mock.mockImplementationOnce(async () => result);
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);

    await service.register(command, testData.users.list[0].id, trustCertificate);
    assert.strictEqual(mockEncryptionService.encryptionService.encryptText.mock.calls.length, 4);
    assert.strictEqual(oIAnalyticsClient.register.mock.calls.length, 1);
    assert.deepStrictEqual(oIAnalyticsRegistrationRepository.register.mock.calls[0].arguments, [
      toEditCommand(command),
      result.activationCode,
      'http://localhost:4200/api/oianalytics/oibus/check-registration?id=id',
      testData.constants.dates.FAKE_NOW,
      'public key',
      'private key',
      { publicKey: 'public signing key', privateKey: 'private signing key' },
      testData.users.list[0].id
    ]);
  });

  it('should edit registration connection settings', async () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);

    await service.editRegistrationSettings(testData.oIAnalytics.registration.command, testData.users.list[0].id, trustCertificate);

    assert.deepStrictEqual(oIAnalyticsRegistrationRepository.update.mock.calls[0].arguments, [
      toEditCommand(testData.oIAnalytics.registration.command),
      testData.users.list[0].id
    ]);
  });

  it('should keep the saved settings of the proxy the form leaves out, for the user to use them again', async () => {
    const saved = testData.oIAnalytics.registration.completed;
    const savedProxy = { ...saved.proxy, enabled: true, url: 'http://proxy:3128', username: 'user', password: 'saved password' };
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => ({ ...saved, proxy: savedProxy }));

    // the proxy is no longer used: the form leaves its other settings out
    await service.editRegistrationSettings(
      { ...testData.oIAnalytics.registration.command, proxy: { enabled: false } },
      testData.users.list[0].id
    );

    assert.deepStrictEqual(oIAnalyticsRegistrationRepository.update.mock.calls[0].arguments[0].proxy, { ...savedProxy, enabled: false });
  });

  it('should check the trusted certificate the https:// proxy is validated against', async () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);
    const proxy = { enabled: true, url: 'https://proxy:3128', certificateValidation: 'trusted' as const, trustedCertificateId: 'proxy-ca' };
    const command = { ...testData.oIAnalytics.registration.command, proxy };

    // not in the store
    await assert.rejects(
      service.editRegistrationSettings(command, testData.users.list[0].id),
      new OIBusValidationError('The proxy of the registration selects the certificate "proxy-ca", which does not exist')
    );
    // not meant to trust a server
    certificateRepository.findById.mock.mockImplementation(() => ({ ...testData.certificates.list[0], id: 'proxy-ca' }));
    await assert.rejects(
      service.editRegistrationSettings(command, testData.users.list[0].id),
      new OIBusValidationError(
        `The proxy of the registration selects "${testData.certificates.list[0].name}", which is not meant for trusting a server`
      )
    );
    assert.strictEqual(oIAnalyticsRegistrationRepository.update.mock.calls.length, 0);

    certificateRepository.findById.mock.mockImplementation(() => ({
      ...testData.certificates.list[0],
      id: 'proxy-ca',
      purposes: ['trust']
    }));
    await service.editRegistrationSettings(command, testData.users.list[0].id);
    assert.deepStrictEqual(oIAnalyticsRegistrationRepository.update.mock.calls[0].arguments[0].proxy, {
      ...proxy,
      username: null,
      password: null
    });
  });

  it('should edit registration settings when no proxy nor api gateway is configured (null fields)', async () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);

    const command: RegistrationSettingsCommandDTO = {
      ...testData.oIAnalytics.registration.command,
      proxy: { enabled: false, url: null, username: null, password: null },
      useApiGateway: false,
      apiGatewayHeaderKey: null,
      apiGatewayHeaderValue: null,
      apiGatewayBaseEndpoint: null
    };

    await assert.doesNotReject(service.editRegistrationSettings(command, testData.users.list[0].id, trustCertificate));
    assert.strictEqual(oIAnalyticsRegistrationRepository.update.mock.calls.length, 1);
  });

  it('should edit registration with proxy', async () => {
    const command: RegistrationSettingsCommandDTO = {
      host: 'http://localhost:4200/',
      certificateValidation: 'standard',
      trustedCertificateId: null,
      proxy: { enabled: true, url: 'http://localhost:3128', username: 'user', password: 'pass' },
      useApiGateway: true,
      apiGatewayHeaderKey: 'headerKey',
      apiGatewayHeaderValue: 'headerValue',
      apiGatewayBaseEndpoint: '/oianalytics',
      commandRefreshInterval: 10,
      commandRetryInterval: 5,
      messageRetryInterval: 5,
      commandPermissions: {
        updateVersion: true,
        operate: true,
        configureEngine: true,
        configureDataFlow: true,
        manageCertificates: true,
        configureCustomCode: true,
        manageAccess: true,
        manageRegistration: true,
        connectToDataSources: true,
        manageCache: true,
        diagnostics: true,
        setpoint: true
      }
    };
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);

    await service.editRegistrationSettings(command, testData.users.list[0].id, trustCertificate);

    assert.deepStrictEqual(oIAnalyticsRegistrationRepository.update.mock.calls[0].arguments, [
      toEditCommand(command),
      testData.users.list[0].id
    ]);
  });

  it('should unregister and not clear interval if it does not exist', () => {
    service.unregister();

    assert.strictEqual(oIAnalyticsClient.forgetPendingServerIdentity.mock.calls.length, 1);

    assert.strictEqual(oIAnalyticsRegistrationRepository.unregister.mock.calls.length, 1);
  });

  it('should unregister and clear interval if it exists', () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.pending);

    service.start(); // start with pending registration to set interval
    service.unregister();

    assert.strictEqual(oIAnalyticsRegistrationRepository.unregister.mock.calls.length, 1);
  });

  it('should stop and clear interval if it exists', () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.pending);

    service.start(); // start with pending registration to set interval
    service.stop();
    service.stop();

    // second stop() is a no-op — interval was already cleared on first call
  });

  it('should check registration', async () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.pending);
    const result = {
      status: 'COMPLETED',
      expired: true,
      accessToken: 'access_token',
      accessTokenExpiresIn: 3600
    };
    oIAnalyticsClient.checkRegistration.mock.mockImplementationOnce(async () => result);
    const updatedListener = mock.fn();
    service.registrationEvent.on('updated', updatedListener);

    service.start(); // start with pending registration to set interval
    await service.checkRegistration();

    assert.strictEqual(oIAnalyticsClient.checkRegistration.mock.calls.length, 1);
    assert.deepStrictEqual(
      mockEncryptionService.encryptionService.encryptText.mock.calls.map(call => call.arguments),
      [['access_token']]
    );
    assert.deepStrictEqual(oIAnalyticsRegistrationRepository.activate.mock.calls[0].arguments, [
      testData.constants.dates.FAKE_NOW,
      { token: 'access_token', tokenExpirationDate: '2021-01-02T01:00:00.000Z' },
      '2021-04-02T00:00:00.000Z' // the cipher keys are replaced after 90 days
    ]);
    assert.strictEqual(updatedListener.mock.calls.length, 1);
  });

  it('should check registration and keep the long-lived token of an OIAnalytics which does not know the signing keys', async () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.pending);
    oIAnalyticsClient.checkRegistration.mock.mockImplementationOnce(async () => ({
      status: 'COMPLETED',
      expired: false,
      accessToken: 'long_lived_token'
    }));

    await service.checkRegistration();

    assert.deepStrictEqual(oIAnalyticsRegistrationRepository.activate.mock.calls[0].arguments, [
      testData.constants.dates.FAKE_NOW,
      { token: 'long_lived_token', tokenExpirationDate: null },
      null
    ]);
  });

  it('should ignore the check of a registration which is not the pending one anymore', async () => {
    const { pending, completed } = testData.oIAnalytics.registration;
    let current: OIAnalyticsRegistration = pending;
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => current);
    // while OIAnalytics answers, OIBus is registered again, unregistered, or registered already
    for (const meanwhile of [
      { ...pending, checkUrl: 'http://localhost:4200/another-check-url' },
      { ...pending, status: 'NOT_REGISTERED' as const, checkUrl: '' },
      completed
    ]) {
      current = pending;
      oIAnalyticsClient.checkRegistration.mock.mockImplementationOnce(
        async () => {
          current = meanwhile;
          return { status: 'COMPLETED', expired: false, accessToken: 'access_token', accessTokenExpiresIn: 3600 };
        },
        oIAnalyticsClient.checkRegistration.mock.calls.length
      );
      await service.checkRegistration();
    }

    assert.strictEqual(oIAnalyticsClient.checkRegistration.mock.calls.length, 3);
    assert.strictEqual(oIAnalyticsRegistrationRepository.activate.mock.calls.length, 0);
  });

  it('should check registration and return because already checking', async () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.pending);
    const result = { status: 'COMPLETED', expired: true, accessToken: 'access_token' };
    oIAnalyticsClient.checkRegistration.mock.mockImplementation(async () => result);

    service.checkRegistration();
    await service.checkRegistration();

    assert.ok(logger.trace.mock.calls.some((c: { arguments: Array<string> }) => c.arguments[0] === 'On going registration check'));
    await flushPromises();
  });

  it('should check registration but fail because of return status', async () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.pending);
    const result = { status: 'DECLINED', expired: true, accessToken: 'access_token' };
    oIAnalyticsClient.checkRegistration.mock.mockImplementationOnce(async () => result);

    await service.checkRegistration();

    assert.strictEqual(oIAnalyticsClient.checkRegistration.mock.calls.length, 1);
    assert.ok(
      logger.warn.mock.calls.some((c: { arguments: Array<string> }) => c.arguments[0] === 'Registration not completed. Status: DECLINED')
    );
  });

  it('should check registration but fail because of client error', async () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.pending);
    oIAnalyticsClient.checkRegistration.mock.mockImplementationOnce(() => {
      throw new Error('error');
    });

    await service.checkRegistration();

    assert.strictEqual(oIAnalyticsClient.checkRegistration.mock.calls.length, 1);
    assert.ok(
      logger.error.mock.calls.some((c: { arguments: Array<string> }) => c.arguments[0] === 'Error while checking registration: error')
    );
  });

  it('should check registration but fail with AggregateError and log proper message', async () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.pending);
    const networkError = new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:4200')], '');
    oIAnalyticsClient.checkRegistration.mock.mockImplementationOnce(() => {
      throw networkError;
    });

    await service.checkRegistration();

    assert.ok(
      logger.error.mock.calls.some((c: { arguments: Array<string> }) => c.arguments[0].includes('connect ECONNREFUSED 127.0.0.1:4200'))
    );
  });

  describe('token renewal', () => {
    const expiringRegistration = (overrides: Partial<OIAnalyticsRegistration> = {}): OIAnalyticsRegistration => ({
      ...testData.oIAnalytics.registration.completed,
      tokenExpirationDate: '2021-01-02T00:09:59.000Z', // FAKE_NOW + 9min59s
      ...overrides
    });
    // a registration made by an OIBus 3.x
    const longLivedRegistration = (): OIAnalyticsRegistration =>
      expiringRegistration({ tokenExpirationDate: null, publicSigningKey: null, privateSigningKey: null, cipherKeyRotationDate: null });
    const token = { accessToken: 'new_access_token', accessTokenExpiresIn: 3600 };
    const expectedToken = { token: 'new_access_token', tokenExpirationDate: '2021-01-02T01:00:00.000Z' };

    it('should not renew the tokens when not registered', async () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.pending);

      await service.renewTokenIfNeeded();

      assert.strictEqual(oIAnalyticsClient.requestAccessToken.mock.calls.length, 0);
      assert.strictEqual(oIAnalyticsClient.exchangeToken.mock.calls.length, 0);
    });

    it('should not renew the access token while it is valid for more than 10 minutes', async () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() =>
        expiringRegistration({ tokenExpirationDate: '2021-01-02T00:10:01.000Z' })
      );

      await service.renewTokenIfNeeded();

      assert.strictEqual(oIAnalyticsClient.requestAccessToken.mock.calls.length, 0);
      assert.strictEqual(oIAnalyticsRegistrationRepository.updateToken.mock.calls.length, 0);
    });

    it('should renew the access token when it expires within 10 minutes', async () => {
      const registration = expiringRegistration();
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => registration);
      oIAnalyticsClient.requestAccessToken.mock.mockImplementationOnce(async () => token);

      await service.renewTokenIfNeeded();

      assert.deepStrictEqual(oIAnalyticsClient.requestAccessToken.mock.calls[0].arguments, [registration]);
      assert.strictEqual(oIAnalyticsClient.exchangeToken.mock.calls.length, 0);
      assert.deepStrictEqual(oIAnalyticsRegistrationRepository.updateToken.mock.calls[0].arguments, [expectedToken]);
      assert.ok(logger.debug.mock.calls.some((c: { arguments: Array<string> }) => c.arguments[0] === 'OIAnalytics access token renewed'));
    });

    describe('of a registration made by an OIBus 3.x', () => {
      let current: OIAnalyticsRegistration;

      beforeEach(() => {
        current = longLivedRegistration();
        oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => current);
        oIAnalyticsRegistrationRepository.updateSigningKeys.mock.mockImplementation(({ publicKey, privateKey }) => {
          current = { ...current, publicSigningKey: publicKey, privateSigningKey: privateKey };
        });
      });

      it('should register a signing key with the long-lived token, saving it first', async () => {
        oIAnalyticsClient.exchangeToken.mock.mockImplementationOnce(async registration => {
          assert.strictEqual(oIAnalyticsRegistrationRepository.updateSigningKeys.mock.calls.length, 1);
          assert.strictEqual(registration, current);
          return token;
        });

        await service.renewTokenIfNeeded();

        assert.match(current.publicSigningKey!, /^-----BEGIN PUBLIC KEY-----/);
        assert.match(current.privateSigningKey!, /^-----BEGIN PRIVATE KEY-----/);
        assert.strictEqual(oIAnalyticsClient.requestAccessToken.mock.calls.length, 0);
        assert.deepStrictEqual(oIAnalyticsRegistrationRepository.updateToken.mock.calls[0].arguments, [expectedToken]);
      });

      it('should register the same signing key again when the answer of OIAnalytics is lost', async () => {
        oIAnalyticsClient.exchangeToken.mock.mockImplementationOnce(async () => {
          throw new Error('timeout');
        });
        oIAnalyticsClient.exchangeToken.mock.mockImplementationOnce(async () => token, 1);

        await service.renewTokenIfNeeded();
        await service.renewTokenIfNeeded();

        const [first, second] = oIAnalyticsClient.exchangeToken.mock.calls.map(call => call.arguments[0].publicSigningKey);
        assert.strictEqual(first, second);
        assert.strictEqual(oIAnalyticsRegistrationRepository.updateSigningKeys.mock.calls.length, 1);
        assert.strictEqual(oIAnalyticsRegistrationRepository.updateToken.mock.calls.length, 1);
      });

      it('should not register a signing key when the registration changed during its generation', async () => {
        const renewal = service.renewTokenIfNeeded();
        current = testData.oIAnalytics.registration.pending;
        await renewal;

        assert.strictEqual(oIAnalyticsRegistrationRepository.updateSigningKeys.mock.calls.length, 0);
        assert.strictEqual(oIAnalyticsClient.exchangeToken.mock.calls.length, 0);
        assert.strictEqual(logger.warn.mock.calls.length, 0);
      });
    });

    it('should run a single renewal at a time', async () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => expiringRegistration());
      oIAnalyticsClient.requestAccessToken.mock.mockImplementationOnce(async () => token);

      const first = service.renewTokenIfNeeded();
      const second = service.renewTokenIfNeeded();
      assert.strictEqual(first, second);
      await first;
      await service.renewTokenIfNeeded(); // a later call runs a new renewal

      assert.strictEqual(oIAnalyticsClient.requestAccessToken.mock.calls.length, 2);
    });

    it('should unregister when OIAnalytics refuses the signing key', async () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => expiringRegistration());
      oIAnalyticsClient.requestAccessToken.mock.mockImplementationOnce(async () => {
        throw new OIAnalyticsInvalidGrantError('401 - {"error":"invalid_grant"}');
      });
      const updatedListener = mock.fn();
      service.registrationEvent.on('updated', updatedListener);

      await service.renewTokenIfNeeded();

      assert.strictEqual(oIAnalyticsRegistrationRepository.updateToken.mock.calls.length, 0);
      assert.strictEqual(oIAnalyticsRegistrationRepository.unregister.mock.calls.length, 1);
      assert.strictEqual(updatedListener.mock.calls.length, 1);
      assert.ok(
        logger.error.mock.calls.some((c: { arguments: Array<string> }) =>
          c.arguments[0].startsWith('OIAnalytics refused to renew the access token of OIBus: its credentials were revoked.')
        )
      );
    });

    it('should retry later when the renewal fails for another reason', async () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => expiringRegistration());
      oIAnalyticsClient.requestAccessToken.mock.mockImplementationOnce(async () => {
        throw new Error('502 - Bad Gateway');
      });

      await service.renewTokenIfNeeded();

      assert.strictEqual(oIAnalyticsRegistrationRepository.unregister.mock.calls.length, 0);
      assert.ok(
        logger.warn.mock.calls.some(
          (c: { arguments: Array<string> }) =>
            c.arguments[0] === 'Could not renew the OIAnalytics access token, retrying later: 502 - Bad Gateway'
        )
      );
    });

    it('should keep the long-lived token when OIAnalytics cannot exchange it yet', async () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() =>
        expiringRegistration({ tokenExpirationDate: null })
      );
      oIAnalyticsClient.exchangeToken.mock.mockImplementationOnce(async () => {
        throw new OIAnalyticsSigningKeyUnsupportedError('404 - Not Found');
      });

      await service.renewTokenIfNeeded();

      assert.strictEqual(oIAnalyticsRegistrationRepository.updateToken.mock.calls.length, 0);
      assert.strictEqual(oIAnalyticsRegistrationRepository.unregister.mock.calls.length, 0);
      assert.strictEqual(logger.warn.mock.calls.length, 0);
      assert.strictEqual(logger.error.mock.calls.length, 0);
    });

    describe('cipher key rotation', () => {
      // a registration whose access token doesn't need to be renewed yet
      const validRegistration = (overrides: Partial<OIAnalyticsRegistration> = {}): OIAnalyticsRegistration =>
        expiringRegistration({
          tokenExpirationDate: '2021-01-02T01:00:00.000Z',
          ...overrides
        });
      let current: OIAnalyticsRegistration;

      beforeEach(() => {
        oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => current);
        oIAnalyticsRegistrationRepository.rotateKeys.mock.mockImplementation((publicKey, privateKey, rotationDate) => {
          current = {
            ...current,
            publicCipherKey: publicKey,
            privateCipherKey: privateKey,
            previousPrivateCipherKey: current.privateCipherKey,
            cipherKeyRotationDate: rotationDate
          };
        });
        oIAnalyticsClient.requestAccessToken.mock.mockImplementation(async () => token);
      });

      const mockKeyPairGeneration = (error: Error | null = null) =>
        mock.method(
          crypto,
          'generateKeyPair',
          (_type: unknown, _options: unknown, cb: (err: Error | null, pub?: string, priv?: string) => void) => {
            if (error) cb(error);
            else cb(null, 'new public key', 'new private key');
          }
        );

      it('should replace the keys when their rotation date has passed, and send the new public key with a renewal', async () => {
        current = validRegistration({ cipherKeyRotationDate: testData.constants.dates.FAKE_NOW });
        mockKeyPairGeneration();

        await service.renewTokenIfNeeded();

        assert.deepStrictEqual(oIAnalyticsRegistrationRepository.rotateKeys.mock.calls[0].arguments, [
          'new public key',
          'new private key',
          '2021-04-02T00:00:00.000Z' // 90 days later
        ]);
        assert.strictEqual(oIAnalyticsClient.requestAccessToken.mock.calls.length, 1);
        assert.strictEqual(oIAnalyticsClient.requestAccessToken.mock.calls[0].arguments[0].publicCipherKey, 'new public key');
        assert.deepStrictEqual(oIAnalyticsRegistrationRepository.updateToken.mock.calls[0].arguments, [expectedToken]);
        assert.ok(logger.info.mock.calls.some((c: { arguments: Array<string> }) => c.arguments[0] === 'OIAnalytics cipher keys replaced'));
      });

      it('should replace at the first renewal the keys of a registration without rotation date', async () => {
        current = validRegistration({ cipherKeyRotationDate: null });
        mockKeyPairGeneration();

        await service.renewTokenIfNeeded();

        assert.strictEqual(oIAnalyticsRegistrationRepository.rotateKeys.mock.calls.length, 1);
        assert.strictEqual(oIAnalyticsClient.requestAccessToken.mock.calls.length, 1);
      });

      it('should not replace the keys before their rotation date', async () => {
        current = validRegistration({ cipherKeyRotationDate: '2021-01-02T00:00:01.000Z' });
        const generateKeyPair = mockKeyPairGeneration();

        await service.renewTokenIfNeeded();

        assert.strictEqual(generateKeyPair.mock.calls.length, 0);
        assert.strictEqual(oIAnalyticsClient.requestAccessToken.mock.calls.length, 0);
      });

      it('should keep the keys OIAnalytics knows while OIBus is offline, and replace them once it is back', async () => {
        const rotationDate = '2021-01-02T02:00:00.000Z';
        current = validRegistration({ cipherKeyRotationDate: rotationDate });
        const generateKeyPair = mockKeyPairGeneration();
        oIAnalyticsRegistrationRepository.updateToken.mock.mockImplementation(newToken => {
          current = { ...current, ...newToken };
        });
        oIAnalyticsClient.requestAccessToken.mock.mockImplementation(async () => {
          throw new Error('offline');
        });

        // the access token expired, and the rotation is due since then
        for (const date of ['2021-01-02T03:00:00.000Z', '2021-04-02T03:00:00.000Z', '2021-08-02T03:00:00.000Z']) {
          mock.timers.setTime(new Date(date).getTime());
          await service.renewTokenIfNeeded();
        }
        assert.strictEqual(generateKeyPair.mock.calls.length, 0);
        assert.strictEqual(oIAnalyticsClient.requestAccessToken.mock.calls.length, 3);

        oIAnalyticsClient.requestAccessToken.mock.mockImplementation(async () => token);
        await service.renewTokenIfNeeded();
        assert.strictEqual(generateKeyPair.mock.calls.length, 0);
        assert.strictEqual(oIAnalyticsClient.requestAccessToken.mock.calls[3].arguments[0].publicCipherKey, 'public key');

        await service.renewTokenIfNeeded();
        assert.strictEqual(generateKeyPair.mock.calls.length, 1);
        assert.strictEqual(oIAnalyticsClient.requestAccessToken.mock.calls[4].arguments[0].publicCipherKey, 'new public key');
        assert.strictEqual(current.previousPrivateCipherKey, 'private key');
      });

      it('should not replace the keys of a registration with a long-lived token', async () => {
        current = validRegistration({ tokenExpirationDate: null, cipherKeyRotationDate: null });
        oIAnalyticsClient.exchangeToken.mock.mockImplementationOnce(async () => token);
        const generateKeyPair = mockKeyPairGeneration();

        await service.renewTokenIfNeeded();

        assert.strictEqual(generateKeyPair.mock.calls.length, 0);
        assert.strictEqual(oIAnalyticsClient.exchangeToken.mock.calls.length, 1);
      });

      it('should renew the token even when the keys cannot be replaced', async () => {
        current = validRegistration({ cipherKeyRotationDate: null });
        mockKeyPairGeneration(new Error('key pair generation failed'));

        await service.renewTokenIfNeeded();

        assert.strictEqual(oIAnalyticsRegistrationRepository.rotateKeys.mock.calls.length, 0);
        assert.strictEqual(oIAnalyticsClient.requestAccessToken.mock.calls[0].arguments[0].publicCipherKey, 'public key');
        assert.ok(
          logger.warn.mock.calls.some(
            (c: { arguments: Array<string> }) =>
              c.arguments[0] === 'Could not replace the OIAnalytics cipher keys, retrying later: key pair generation failed'
          )
        );
      });

      it('should not replace the keys of a registration changed during their generation', async () => {
        current = validRegistration({ cipherKeyRotationDate: null });
        mock.method(
          crypto,
          'generateKeyPair',
          (_type: unknown, _options: unknown, cb: (err: Error | null, pub?: string, priv?: string) => void) => {
            current = testData.oIAnalytics.registration.pending;
            cb(null, 'new public key', 'new private key');
          }
        );

        await service.renewTokenIfNeeded();

        assert.strictEqual(oIAnalyticsRegistrationRepository.rotateKeys.mock.calls.length, 0);
        assert.strictEqual(oIAnalyticsRegistrationRepository.updateToken.mock.calls.length, 0);
      });
    });

    it('should ignore the renewal outcome when the registration changed meanwhile', async () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(
        seq(
          () => expiringRegistration(),
          () => testData.oIAnalytics.registration.pending,
          () => expiringRegistration(),
          () => expiringRegistration({ privateSigningKey: 'another private signing key' })
        )
      );
      oIAnalyticsClient.requestAccessToken.mock.mockImplementationOnce(async () => token);
      oIAnalyticsClient.requestAccessToken.mock.mockImplementationOnce(async () => {
        throw new OIAnalyticsInvalidGrantError('401 - {"error":"invalid_grant"}');
      }, 1);

      await service.renewTokenIfNeeded();
      await service.renewTokenIfNeeded();

      assert.strictEqual(oIAnalyticsClient.requestAccessToken.mock.calls.length, 2);
      assert.strictEqual(oIAnalyticsRegistrationRepository.updateToken.mock.calls.length, 0);
      assert.strictEqual(oIAnalyticsRegistrationRepository.unregister.mock.calls.length, 0);
    });
  });

  it('should test connection', async () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);

    assert.deepStrictEqual(await service.testConnection(testData.oIAnalytics.registration.command), { items: [] });

    assert.deepStrictEqual(oIAnalyticsClient.retrieveServerIdentity.mock.calls[0].arguments, [
      toFormRegistration(testData.oIAnalytics.registration.command),
      null
    ]);
    assert.deepStrictEqual(oIAnalyticsClient.testConnection.mock.calls[0].arguments, [testData.oIAnalytics.registration.command, false]);
  });

  describe('identity of OIAnalytics', () => {
    const identity: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa', certificate: 'pem' } };

    it('should test the connection with a certificate which validates', async () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.pending);
      oIAnalyticsClient.retrieveServerIdentity.mock.mockImplementation(async () => ({ identity, status: 'trusted' }));
      const command = { ...testData.oIAnalytics.registration.command, serverTrust: { identity } };

      assert.deepStrictEqual(await service.testConnection(command, true), {
        items: [],
        serverIdentity: { identity, status: 'trusted' }
      });
      // the secrets left empty in the form are the saved ones
      const tested = {
        ...command,
        proxy: { ...command.proxy, password: testData.oIAnalytics.registration.pending.proxy.password },
        apiGatewayHeaderValue: testData.oIAnalytics.registration.pending.apiGatewayHeaderValue
      };
      assert.deepStrictEqual(oIAnalyticsClient.retrieveServerIdentity.mock.calls[0].arguments, [toFormRegistration(tested), identity]);
      assert.deepStrictEqual(oIAnalyticsClient.testConnection.mock.calls[0].arguments, [tested, true]);
    });

    it('should test the connection with the secrets of the form encrypted, as they are saved', async () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);
      mockEncryptionService.encryptionService.encryptText.mock.mockImplementation(text => `encrypted ${text}`);

      await service.testConnection({
        ...testData.oIAnalytics.registration.command,
        proxy: { enabled: true, url: 'http://proxy:3128', password: 'pass' },
        apiGatewayHeaderValue: 'key'
      });

      const [tested] = oIAnalyticsClient.testConnection.mock.calls[0].arguments;
      assert.strictEqual(tested.proxy.password, 'encrypted pass');
      assert.strictEqual(tested.apiGatewayHeaderValue, 'encrypted key');
    });

    it('should require the saved secrets again to use them with another host or proxy', async () => {
      const saved = testData.oIAnalytics.registration.completed;
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => ({
        ...saved,
        host: 'https://saved-host',
        apiGatewayHeaderValue: 'saved value',
        proxy: { ...saved.proxy, enabled: true, url: 'http://proxy:3128', username: 'user', password: 'saved password' }
      }));
      const proxy = { enabled: true, url: 'http://proxy:3128', username: 'user', password: '' };
      const command = {
        ...testData.oIAnalytics.registration.command,
        host: 'https://saved-host',
        proxy,
        useApiGateway: true,
        apiGatewayHeaderKey: 'key',
        apiGatewayHeaderValue: '',
        apiGatewayBaseEndpoint: '/api'
      };

      await service.testConnection(command);
      const [tested] = oIAnalyticsClient.testConnection.mock.calls[0].arguments;
      assert.strictEqual(tested.proxy.password, 'saved password');
      assert.strictEqual(tested.apiGatewayHeaderValue, 'saved value');

      await assert.rejects(service.testConnection({ ...command, host: 'https://other' }), /Enter "apiGatewayHeaderValue" again/);
      await assert.rejects(service.testConnection({ ...command, proxy: { ...proxy, url: 'http://other:3128' } }), /Enter "password" again/);
      assert.strictEqual(oIAnalyticsClient.testConnection.mock.calls.length, 1);

      // A proxy without authentication: its saved password is dropped
      await service.testConnection({ ...command, proxy: { ...proxy, url: 'http://other:3128', username: '' } });
      const [withOtherProxy] = oIAnalyticsClient.testConnection.mock.calls[1].arguments;
      assert.strictEqual(withOtherProxy.proxy.password, null);
      assert.strictEqual(withOtherProxy.apiGatewayHeaderValue, 'saved value');
    });

    it('should require the saved header value again when a new proxy would see it', async () => {
      const saved = testData.oIAnalytics.registration.completed;
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => ({
        ...saved,
        host: 'http://saved-host',
        apiGatewayHeaderValue: 'saved value',
        proxy: { ...saved.proxy, enabled: false, url: null }
      }));
      const command = {
        ...testData.oIAnalytics.registration.command,
        host: 'http://saved-host',
        proxy: { enabled: true, url: 'http://proxy:3128', username: '', password: '' },
        useApiGateway: true,
        apiGatewayHeaderKey: 'key',
        apiGatewayHeaderValue: '',
        apiGatewayBaseEndpoint: '/api'
      };
      const enterAgain = /Enter "apiGatewayHeaderValue" again/;
      await assert.rejects(service.testConnection({ ...command }), enterAgain);
      await assert.rejects(service.editRegistrationSettings({ ...command }, 'userId'), enterAgain);
      assert.strictEqual(oIAnalyticsClient.testConnection.mock.calls.length, 0);
      assert.strictEqual(oIAnalyticsRegistrationRepository.update.mock.calls.length, 0);

      await service.editRegistrationSettings({ ...command, proxy: { enabled: false } }, 'userId');
      assert.strictEqual(oIAnalyticsRegistrationRepository.update.mock.calls[0].arguments[0].apiGatewayHeaderValue, 'saved value');
    });

    it('should not test the connection further with a certificate which does not validate', async () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);
      oIAnalyticsClient.retrieveServerIdentity.mock.mockImplementation(async () => ({ identity, status: 'unknown' }));

      assert.deepStrictEqual(await service.testConnection(testData.oIAnalytics.registration.command, true), {
        items: [],
        serverIdentity: { identity, status: 'unknown' }
      });
      await assert.rejects(service.testConnection(testData.oIAnalytics.registration.command, false));
      assert.strictEqual(oIAnalyticsClient.testConnection.mock.calls.length, 0);
    });

    it('should give the trusted certificate of the registration, and the identity refused', () => {
      const pending = { identity, status: 'unknown' as const };
      Object.assign(oIAnalyticsClient, { pendingServerIdentity: pending });
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);

      assert.deepStrictEqual(service.getServerTrustState(), { identity: null, pending });
    });

    it('should give the certificate of the store the registration trusts', async () => {
      const certificate = { ...testData.certificates.list[0], certificate: (await createTestCertificate('OIAnalytics')).certificate };
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => ({
        ...testData.oIAnalytics.registration.completed,
        host: 'https://oianalytics.example.com',
        certificateValidation: 'trusted',
        trustedCertificateId: certificate.id
      }));
      certificateRepository.findById.mock.mockImplementation(() => certificate);

      const state = service.getServerTrustState();

      assert.strictEqual(state.identity!.fingerprint, new crypto.X509Certificate(certificate.certificate).fingerprint256);
      assert.strictEqual(state.identity!.certificateId, certificate.id);
      assert.strictEqual(state.identity!.certificateName, certificate.name);
      assert.strictEqual(state.identity!.trustedBy, certificate.createdBy);
      assert.deepStrictEqual(certificateRepository.findById.mock.calls[0].arguments, [certificate.id]);
    });

    it('should trust no identity when the trusted certificate is missing from the store', () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => ({
        ...testData.oIAnalytics.registration.completed,
        certificateValidation: 'trusted',
        trustedCertificateId: 'missing'
      }));
      certificateRepository.findById.mock.mockImplementation(() => null);

      assert.deepStrictEqual(service.getServerTrustState(), { identity: null, pending: null });
    });

    it('should retrieve the identity OIAnalytics presents with the saved settings', async () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);
      oIAnalyticsClient.retrieveServerIdentity.mock.mockImplementation(async () => ({ identity, status: 'unknown' }));

      assert.deepStrictEqual(await service.retrieveServerIdentity(), { identity, status: 'unknown' });
      assert.deepStrictEqual(oIAnalyticsClient.retrieveServerIdentity.mock.calls[0].arguments, [
        testData.oIAnalytics.registration.completed
      ]);
    });

    it('should trust the certificate OIAnalytics presents, adding it to the store', async () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);
      oIAnalyticsClient.retrieveServerIdentity.mock.mockImplementation(async () => ({ identity, status: 'unknown' }));
      const updated = mock.fn();
      service.registrationEvent.on('updated', updated);

      await service.trustServerIdentity('AB:CD', 'userId', trustCertificate);

      assert.deepStrictEqual(trustCertificate.mock.calls[0].arguments, [identity]);
      assert.deepStrictEqual(oIAnalyticsRegistrationRepository.trustCertificate.mock.calls[0].arguments, [
        'trustedCertificateId',
        'userId'
      ]);
      assert.strictEqual(updated.mock.calls.length, 1);
    });

    it('should not trust another identity than the one reviewed, nor one without certificate', async () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);
      oIAnalyticsClient.retrieveServerIdentity.mock.mockImplementation(async () => ({ identity, status: 'unknown' }));
      await assert.rejects(service.trustServerIdentity('EF:01', 'userId', trustCertificate), /not the one to trust/);

      oIAnalyticsClient.retrieveServerIdentity.mock.mockImplementation(async () => ({
        identity: { ...identity, details: { keyType: 'rsa' } },
        status: 'unknown'
      }));
      await assert.rejects(service.trustServerIdentity('AB:CD', 'userId', trustCertificate), {
        message: 'OIAnalytics does not present a certificate to trust'
      });
      oIAnalyticsClient.retrieveServerIdentity.mock.mockImplementation(async () => ({
        identity: { type: 'ssh-host-key', fingerprint: 'AB:CD', details: { keyType: 'ssh-ed25519', publicKey: 'ssh-ed25519 AAAA' } },
        status: 'unknown'
      }));
      await assert.rejects(service.trustServerIdentity('AB:CD', 'userId', trustCertificate), {
        message: 'OIAnalytics does not present a certificate to trust'
      });
      assert.strictEqual(trustCertificate.mock.calls.length, 0);
      assert.strictEqual(oIAnalyticsRegistrationRepository.trustCertificate.mock.calls.length, 0);
    });

    it('should trust no identity while the registration selects no trusted certificate', () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => ({
        ...testData.oIAnalytics.registration.completed,
        certificateValidation: 'trusted'
      }));

      assert.deepStrictEqual(service.getServerTrustState(), { identity: null, pending: null });
    });

    it('should trust no identity without TLS, whatever certificate the registration selects', () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => ({
        ...testData.oIAnalytics.registration.completed,
        host: 'http://oianalytics.example.com',
        certificateValidation: 'trusted',
        trustedCertificateId: 'trustedCertificateId'
      }));

      assert.deepStrictEqual(service.getServerTrustState(), { identity: null, pending: null });
      assert.strictEqual(certificateRepository.findById.mock.calls.length, 0);
    });

    it('should save the registration trusting the certificate trusted in its form', async () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => ({
        ...testData.oIAnalytics.registration.completed,
        host: 'https://oianalytics.example.com'
      }));
      const command = { ...testData.oIAnalytics.registration.command, serverTrust: { identity } };

      await service.editRegistrationSettings(command, 'userId', trustCertificate);

      assert.deepStrictEqual(trustCertificate.mock.calls[0].arguments, [identity]);
      const saved = oIAnalyticsRegistrationRepository.update.mock.calls[0].arguments[0];
      assert.strictEqual(saved.certificateValidation, 'trusted');
      assert.strictEqual(saved.trustedCertificateId, 'trustedCertificateId');
      assert.ok(!('serverTrust' in saved));
    });

    it('should save the registration without a trusted certificate without TLS', async () => {
      oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => ({
        ...testData.oIAnalytics.registration.completed,
        host: 'http://oianalytics.example.com'
      }));
      const command = {
        ...testData.oIAnalytics.registration.command,
        host: 'https://another-host.example.com',
        certificateValidation: 'trusted' as const,
        trustedCertificateId: 'trustedCertificateId',
        serverTrust: { identity }
      };

      await service.editRegistrationSettings(command, 'userId', trustCertificate);

      // the host is not edited: OIAnalytics is still reached without TLS
      assert.strictEqual(trustCertificate.mock.calls.length, 0);
      const saved = oIAnalyticsRegistrationRepository.update.mock.calls[0].arguments[0];
      assert.strictEqual(saved.certificateValidation, 'standard');
      assert.strictEqual(saved.trustedCertificateId, null);
    });
  });

  it('should give the current private key, then the previous one, to decrypt the secrets from OIAnalytics', () => {
    mockEncryptionService.encryptionService.decryptText.mock.mockImplementation(key => `decrypted ${key}`);

    assert.deepStrictEqual(
      getPrivateCipherKeys({
        ...testData.oIAnalytics.registration.completed,
        privateCipherKey: 'current',
        previousPrivateCipherKey: 'previous'
      }),
      ['decrypted current', 'decrypted previous']
    );
    assert.deepStrictEqual(getPrivateCipherKeys(testData.oIAnalytics.registration.completed), ['decrypted private key']);
  });

  it('should apply the settings sent by OIAnalytics, revoking all the commands of the permissions it revokes', async () => {
    const allowedCommands = testData.oIAnalytics.registration.completed.allowedCommands.filter(type => type !== 'delete-south');
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => ({
      ...testData.oIAnalytics.registration.completed,
      allowedCommands
    }));
    const registrationEvents = mock.fn();
    service.registrationEvent.on('updated', registrationEvents);

    await service.updateFromOIAnalytics({
      commandRefreshInterval: 15,
      commandRetryInterval: 6,
      messageRetryInterval: 7,
      // the partly allowed data flow permission is shown revoked to OIAnalytics: sent back revoked, it forbids all its commands
      commandPermissions: { ...toCommandPermissions(allowedCommands), setpoint: false }
    });

    const registration = testData.oIAnalytics.registration.completed;
    assert.deepStrictEqual(oIAnalyticsRegistrationRepository.update.mock.calls[0].arguments, [
      {
        host: registration.host,
        proxy: registration.proxy,
        useApiGateway: registration.useApiGateway,
        apiGatewayHeaderKey: registration.apiGatewayHeaderKey,
        apiGatewayHeaderValue: registration.apiGatewayHeaderValue,
        apiGatewayBaseEndpoint: registration.apiGatewayBaseEndpoint,
        certificateValidation: registration.certificateValidation,
        trustedCertificateId: registration.trustedCertificateId,
        commandRefreshInterval: 15,
        commandRetryInterval: 6,
        messageRetryInterval: 7,
        allowedCommands: allowedCommands.filter(
          type => !COMMAND_REQUIRED_PERMISSIONS[type].some(permission => permission === 'configureDataFlow' || permission === 'setpoint')
        )
      },
      'oianalytics'
    ]);
    assert.strictEqual(registrationEvents.mock.calls.length, 1);
  });

  /** The service validating the settings for real */
  const createValidatingService = () =>
    new OIAnalyticsRegistrationService(
      new JoiValidator(),
      oIAnalyticsClient,
      oIAnalyticsRegistrationRepository,
      engineRepository as EngineRepository,
      certificateRepository,
      logger
    );

  it('should ignore the fields OIAnalytics sends besides the ones applied', async () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);
    const service = createValidatingService();
    const commandPermissions = toCommandPermissions(testData.oIAnalytics.registration.completed.allowedCommands);

    await service.updateFromOIAnalytics({
      commandRefreshInterval: 15,
      commandRetryInterval: 6,
      messageRetryInterval: 7,
      commandPermissions: { ...commandPermissions, futurePermission: true } as typeof commandPermissions,
      futureSetting: 'value'
    } as Parameters<typeof service.updateFromOIAnalytics>[0]);

    assert.strictEqual(oIAnalyticsRegistrationRepository.update.mock.calls.length, 1);
    assert.deepStrictEqual(
      oIAnalyticsRegistrationRepository.update.mock.calls[0].arguments[0].allowedCommands,
      testData.oIAnalytics.registration.completed.allowedCommands
    );
  });

  it('should not apply settings from OIAnalytics missing a permission', async () => {
    oIAnalyticsRegistrationRepository.get.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);
    const { setpoint: _setpoint, ...commandPermissions } = toCommandPermissions(
      testData.oIAnalytics.registration.completed.allowedCommands
    );
    const service = createValidatingService();

    await assert.rejects(
      service.updateFromOIAnalytics({
        commandRefreshInterval: 15,
        commandRetryInterval: 6,
        messageRetryInterval: 7,
        commandPermissions: commandPermissions as ReturnType<typeof toCommandPermissions>
      })
    );
    assert.strictEqual(oIAnalyticsRegistrationRepository.update.mock.calls.length, 0);
  });

  it('should tell the permissions whose commands are only partly allowed', () => {
    const registration = {
      ...testData.oIAnalytics.registration.completed,
      allowedCommands: testData.oIAnalytics.registration.completed.allowedCommands.filter(type => type !== 'delete-south')
    };

    const dto = toOIAnalyticsRegistrationDTO(registration, id => ({ id, friendlyName: id }));

    assert.strictEqual(dto.commandPermissions.configureDataFlow, false);
    assert.deepStrictEqual(dto.partialCommandPermissions, ['configureDataFlow']);
  });

  it('should properly convert to DTO', () => {
    const getUserInfo = (id: string) => ({ id, friendlyName: id });

    const registration = testData.oIAnalytics.registration.completed;
    assert.deepStrictEqual(toOIAnalyticsRegistrationDTO(registration, getUserInfo), {
      id: registration.id,
      host: registration.host,
      activationCode: registration.activationCode,
      status: registration.status,
      activationDate: registration.activationDate,
      activationExpirationDate: registration.activationExpirationDate,
      checkUrl: registration.checkUrl,
      proxy: { ...registration.proxy, password: '' },
      useApiGateway: registration.useApiGateway,
      apiGatewayHeaderKey: registration.apiGatewayHeaderKey,
      apiGatewayBaseEndpoint: registration.apiGatewayBaseEndpoint,
      certificateValidation: registration.certificateValidation,
      trustedCertificateId: registration.trustedCertificateId,
      commandRefreshInterval: registration.commandRefreshInterval,
      commandRetryInterval: registration.commandRetryInterval,
      messageRetryInterval: registration.messageRetryInterval,
      commandPermissions: toCommandPermissions(registration.allowedCommands),
      partialCommandPermissions: [],
      createdBy: { id: '', friendlyName: '' },
      updatedBy: { id: '', friendlyName: '' },
      createdAt: registration.createdAt,
      updatedAt: registration.updatedAt
    });
  });
});
