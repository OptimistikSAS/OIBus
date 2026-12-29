import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type { EngineLoggerCommandDTO, EngineSettingsCommandDTO } from '../../shared/model/api/engine.model';
import type { NorthOPCUASettings, NorthRESTSettings, NorthSettings } from '../../shared/model/connector/north-settings.model';
import type {
  SouthInfluxDBSettings,
  SouthItemSettings,
  SouthMQTTSettings,
  SouthODBCSettings,
  SouthOPCUASettings,
  SouthSettings
} from '../../shared/model/connector/south-settings.model';
import type { CacheContentUpdateCommand } from '../../shared/model/domain/engine.model';
import type { PresentedServerIdentity, ServerIdentity } from '../../shared/model/domain/server-identity.model';

import type DataStreamEngine from '../engine/data-stream-engine';
import type HistoryQuery from '../engine/history-query';
import type { Certificate, CertificateKeyPair } from '../model/certificate.model';
import type { EngineSettings, ServedProtocol } from '../model/engine.model';
import type { NorthConnectorEntity } from '../model/north-connector.model';
import type { SouthItemGroupEntity } from '../model/south-connector.model';
import type { CustomTransformer, Transformer } from '../model/transformer.model';
import { NotFoundError, OIBusValidationError } from '../model/types';
import type NorthConnector from '../north/north-connector';
import type EngineRepository from '../repository/config/engine.repository';
import type EngineMetricsRepository from '../repository/metrics/engine-metrics.repository';
import type SouthConnector from '../south/south-connector';
import EncryptionServiceMock from '../tests/__mocks__/service/encryption-service.mock';
import LoggerMock from '../tests/__mocks__/service/logger/logger.mock';
import { createTestCertificate } from '../tests/utils/certificate-utils';
import testData from '../tests/utils/test-data';
import { createMock, type Mocked, mockModule, reloadModule } from '../tests/utils/test-utils';
import type JoiValidator from '../web-server/controllers/validators/joi.validator';
import type CertificateService from './certificate.service';
import type HistoryQueryService from './history-query.service';
import type LoggerService from './logger/logger.service';
import type HistoryQueryMetricsService from './metrics/history-query-metrics.service';
import type NorthConnectorMetricsService from './metrics/north-connector-metrics.service';
import type SouthConnectorMetricsService from './metrics/south-connector-metrics.service';
import type NorthService from './north.service';
import type OIAnalyticsMessageService from './oia/oianalytics-message.service';
import type OIAnalyticsRegistrationService from './oia/oianalytics-registration.service';
import type OIBusServiceType from './oibus.service';
import type { toEngineSettingsDTO as toEngineSettingsDTOType } from './oibus.service';
import type ServerIdentityVerifier from './server-identity-verifier';
import type SouthService from './south.service';
import type TransformerService from './transformer.service';
import type UserService from './user.service';
import type * as Utils from './utils';
import type { TlsServerTrust, TlsTrust } from './utils-tls';

const nodeRequire = require;

// ProxyServer mock — OIBusService uses `new ProxyServer(...)` in its constructor
class MockProxyServer {
  static lastInstance: MockProxyServer;
  start = mock.fn(async (_settings: unknown) => undefined);
  stop = mock.fn(async () => undefined);
  served: ServedProtocol | null = null;
  readonly args: Array<unknown>;
  constructor(...args: Array<unknown>) {
    this.args = args;
    MockProxyServer.lastInstance = this;
  }
}
const proxyServerExports = {
  __esModule: true,
  default: MockProxyServer,
  toUpstreamProxyTrust: mock.fn<(...args: Array<unknown>) => Mocked<TlsServerTrust>>(),
  testUpstreamProxyConnection: mock.fn(async (_url: string, _trust: TlsTrust) => undefined)
};

// The validation of the certificate of the Loki server and the test of the export to Loki
const lokiConnectionExports = {
  ...nodeRequire('./logger/loki-connection'),
  toLokiTrust: mock.fn<(...args: Array<unknown>) => Mocked<TlsServerTrust>>(),
  testLokiConnection: mock.fn(async (_loki: unknown, _trust: TlsTrust) => undefined)
};
// The validation of the certificate of the syslog server and the test of the export to syslog
const syslogConnectionExports = {
  ...nodeRequire('./logger/syslog-connection'),
  toSyslogTrust: mock.fn<(...args: Array<unknown>) => Mocked<TlsServerTrust>>(),
  testSyslogConnection: mock.fn(async (_syslog: unknown, _trust: TlsTrust, _clientCertificate: unknown) => undefined)
};

// Mocked module exports: the same objects for the whole file, their functions are replaced before each test
const realUtils: typeof Utils = nodeRequire('./utils');
const utilsExports = { ...realUtils, getOIBusInfo: mock.fn(realUtils.getOIBusInfo) };
const utilsCertificateExports = {
  ...nodeRequire('./utils-certificate'),
  assertTlsCredentials: mock.fn(),
  isSelfSignedCertificate: mock.fn((_pem: string) => false)
};
const encryptionExports = { __esModule: true, encryptionService: new EncryptionServiceMock() };
const writeSnapshotFile = () => mock.fn(async (filePath: string) => fs.writeFileSync(filePath, 'last'));
const heapSnapshotExports = { __esModule: true, writeRedactedHeapSnapshot: writeSnapshotFile() };
// Applies the transformation settings to the transformations: not loaded, it would load every transformer and the sandbox
const transformerServiceExports = { __esModule: true, applyTransformationSettings: mock.fn() };
const loggerExports: { __esModule: true; loggerService: Mocked<LoggerService> } = {
  __esModule: true,
  loggerService: createMock<LoggerService>()
};

/** The key pair the certificate service gives for a certificate of the store (its private key decrypted) */
const toKeyPair = (certificate: Certificate): CertificateKeyPair => ({
  name: certificate.name,
  certificate: certificate.certificate,
  certificateChain: certificate.certificateChain,
  privateKey: certificate.privateKey
});

let OIBusService: typeof OIBusServiceType;
let toEngineSettingsDTO: typeof toEngineSettingsDTOType;

before(() => {
  mockModule(nodeRequire, './utils', utilsExports);
  mockModule(nodeRequire, './utils-certificate', utilsCertificateExports);
  mockModule(nodeRequire, '../web-server/proxy-server', proxyServerExports);
  mockModule(nodeRequire, './encryption.service', encryptionExports);
  mockModule(nodeRequire, './heap-snapshot', heapSnapshotExports);
  mockModule(nodeRequire, './logger/logger.service', loggerExports);
  mockModule(nodeRequire, './logger/loki-connection', lokiConnectionExports);
  mockModule(nodeRequire, './logger/syslog-connection', syslogConnectionExports);
  mockModule(nodeRequire, './transformer.service', transformerServiceExports);
  mockModule(nodeRequire, 'argon2', {
    __esModule: true,
    default: { hash: mock.fn(async (pass: string) => `argon2hash:${pass}`) }
  });

  const mod = reloadModule<{
    default: typeof OIBusServiceType;
    toEngineSettingsDTO: typeof toEngineSettingsDTOType;
  }>(nodeRequire, './oibus.service');
  OIBusService = mod.default;
  toEngineSettingsDTO = mod.toEngineSettingsDTO;
});

describe('OIBus Service', () => {
  let service: OIBusServiceType;
  let engineRepository: Mocked<EngineRepository>;
  let engineMetricsRepository: Mocked<EngineMetricsRepository>;
  let certificateService: Mocked<CertificateService>;
  let oIAnalyticsRegistrationService: Mocked<OIAnalyticsRegistrationService>;
  let loggerService: Mocked<LoggerService>;
  let oIAnalyticsMessageService: Mocked<OIAnalyticsMessageService>;
  let southService: Mocked<SouthService>;
  let northService: Mocked<NorthService>;
  let historyQueryService: Mocked<HistoryQueryService>;
  let transformerService: Mocked<TransformerService>;
  let userService: Mocked<UserService>;
  let logger: LoggerMock;
  let engine: Mocked<DataStreamEngine>;
  let encryptionService: EncryptionServiceMock;

  // Gives access to the private methods replaced by some tests
  const priv = () => service as unknown as Record<string, unknown>;

  beforeEach(() => {
    mock.timers.enable({
      apis: ['Date', 'setInterval', 'setImmediate', 'setTimeout'],
      now: new Date(testData.constants.dates.FAKE_NOW).getTime()
    });

    logger = new LoggerMock();
    engineRepository = createMock<EngineRepository>({ get: () => testData.engine.settings });
    engineMetricsRepository = createMock<EngineMetricsRepository>({ getMetrics: () => testData.engine.metrics });
    certificateService = createMock<CertificateService>({
      getKeyPair: (id: string) => {
        throw new NotFoundError(`Certificate "${id}" not found`);
      }
    });
    oIAnalyticsRegistrationService = createMock<OIAnalyticsRegistrationService>({ registrationEvent: new EventEmitter() });
    loggerService = loggerExports.loggerService = createMock<LoggerService>({ createChildLogger: () => logger });
    oIAnalyticsMessageService = createMock<OIAnalyticsMessageService>();
    southService = createMock<SouthService>();
    northService = createMock<NorthService>();
    historyQueryService = createMock<HistoryQueryService>();
    transformerService = createMock<TransformerService>();
    userService = createMock<UserService>({ findIgnoredWarnings: () => [] });
    engine = createMock<DataStreamEngine>({ logger: new LoggerMock() });

    utilsExports.getOIBusInfo = mock.fn(realUtils.getOIBusInfo);
    utilsCertificateExports.assertTlsCredentials = mock.fn();
    utilsCertificateExports.isSelfSignedCertificate = mock.fn((_pem: string) => false);
    transformerServiceExports.applyTransformationSettings = mock.fn();
    encryptionService = encryptionExports.encryptionService = new EncryptionServiceMock();

    mock.method(process, 'cpuUsage', () => ({ user: 1000, system: 1000 }));
    mock.method(process, 'uptime', () => 10000);
    mock.method(os, 'freemem', () => 2_000_000);
    mock.method(os, 'totalmem', () => 16_000_000);
    mock.method(process, 'memoryUsage', () => ({ rss: 5, heapTotal: 5, heapUsed: 5, external: 5, arrayBuffers: 5 }));

    service = new OIBusService(
      createMock<JoiValidator>(),
      engineRepository,
      engineMetricsRepository,
      certificateService,
      oIAnalyticsRegistrationService,
      oIAnalyticsMessageService,
      southService,
      northService,
      historyQueryService,
      transformerService,
      userService,
      engine,
      false,
      false
    );
  });

  afterEach(() => {
    oIAnalyticsRegistrationService.registrationEvent.removeAllListeners();
    mock.restoreAll();
    mock.timers.reset();
  });

  it('should start OIBus and stop it', async () => {
    northService.list.mock.mockImplementation(() => testData.north.list);
    southService.list.mock.mockImplementation(() => testData.south.listed);
    historyQueryService.list.mock.mockImplementation(() => testData.historyQueries.listLight);
    southService.findById.mock.mockImplementation((id: string) => testData.south.list.find(el => el.id === id) ?? testData.south.list[0]);
    northService.findById.mock.mockImplementation((id: string) => testData.north.list.find(el => el.id === id) ?? testData.north.list[0]);
    historyQueryService.findById.mock.mockImplementation(
      (id: string) => testData.historyQueries.list.find(el => el.id === id) ?? testData.historyQueries.list[0]
    );

    // The transformation settings are applied before the norths and history queries start transforming their data
    let appliedBeforeEngineStart = false;
    engine.start.mock.mockImplementation(async () => {
      appliedBeforeEngineStart = transformerServiceExports.applyTransformationSettings.mock.calls.length === 1;
    });

    await service.start();

    assert.deepStrictEqual(transformerServiceExports.applyTransformationSettings.mock.calls[0].arguments, [
      testData.engine.settings.transformation
    ]);
    assert.ok(appliedBeforeEngineStart);
    assert.strictEqual(engine.start.mock.calls.length, 1);
    assert.deepStrictEqual(engine.start.mock.calls[0].arguments, [
      testData.north.list,
      testData.south.listed,
      testData.historyQueries.listLight
    ]);
    assert.ok((logger.info.mock.calls[0].arguments[0] as string).includes('Starting OIBus...'));
    assert.ok(service.getProxyServer() !== undefined && service.getProxyServer() !== null);
    // The proxy server starts with its settings, its allowed addresses included
    assert.deepStrictEqual(MockProxyServer.lastInstance.start.mock.calls[0].arguments, [testData.engine.settings.proxyServer]);

    const settingsWithoutOIAlog: EngineSettings = JSON.parse(JSON.stringify(testData.engine.settings));
    settingsWithoutOIAlog.logger.oia.level = 'silent';
    engineRepository.get.mock.mockImplementation(() => settingsWithoutOIAlog);
    const resetLogger = mock.fn(async (_settings: EngineSettings) => undefined);
    priv().resetLogger = resetLogger;

    oIAnalyticsRegistrationService.registrationEvent.emit('updated');
    assert.strictEqual(resetLogger.mock.calls.length, 0);

    engineRepository.get.mock.mockImplementation(() => testData.engine.settings);
    oIAnalyticsRegistrationService.registrationEvent.emit('updated');
    assert.strictEqual(resetLogger.mock.calls.length, 1);
    assert.deepStrictEqual(resetLogger.mock.calls[0].arguments, [testData.engine.settings]);

    await service.stop();
    assert.strictEqual(engine.stop.mock.calls.length, 1);
  });

  it('should start OIBus without proxy', async () => {
    northService.list.mock.mockImplementation(() => []);
    southService.list.mock.mockImplementation(() => []);
    historyQueryService.list.mock.mockImplementation(() => []);
    const settingsWithoutProxy: EngineSettings = JSON.parse(JSON.stringify(testData.engine.settings));
    settingsWithoutProxy.proxyServer.enabled = false;
    engineRepository.get.mock.mockImplementation(() => settingsWithoutProxy);

    await service.start();
    assert.strictEqual(MockProxyServer.lastInstance.start.mock.calls.length, 0);
  });

  it('should stop OIBus without starting', async () => {
    await service.stop();
    assert.strictEqual(engine.stop.mock.calls.length, 1);
  });

  it('should add content', async () => {
    await service.addExternalContent('northId', 'dataSourceId', { type: 'record-list', content: [] });
    assert.strictEqual(engine.addExternalContent.mock.calls.length, 1);
    assert.deepStrictEqual(engine.addExternalContent.mock.calls[0].arguments, [
      'northId',
      'dataSourceId',
      { type: 'record-list', content: [] }
    ]);
  });

  it('should correctly update settings and call callback methods', async () => {
    const newEngineSettings: EngineSettings = JSON.parse(JSON.stringify(testData.engine.settings));
    newEngineSettings.general.name = 'updated oibus';
    newEngineSettings.proxyServer.enabled = true;
    newEngineSettings.webServer.port = 999;
    const specificCommand: EngineSettingsCommandDTO = JSON.parse(JSON.stringify(testData.engine.command));
    specificCommand.logger.loki.password = 'updated password';
    specificCommand.webServer.port = 999;

    // first get() = old settings (for comparison), the next ones = new settings (after update)
    engineRepository.get.mock.mockImplementation(() => newEngineSettings);
    engineRepository.get.mock.mockImplementationOnce(() => testData.engine.settings);

    const webServerChangeEmitSpy = mock.method(service.webServerChangeEvent, 'emit', mock.fn());

    // Real timers for setImmediate
    mock.timers.reset();

    const result = await service.updateEngineSettings(specificCommand, testData.users.list[0].id);

    assert.deepStrictEqual(result, {
      needsRedirect: true,
      newPort: 999,
      newProtocol: 'http'
    });
    assert.strictEqual(engineRepository.get.mock.calls.length, 3);
    assert.strictEqual(encryptionService.encryptText.mock.calls.length, 1);
    assert.strictEqual(engineRepository.update.mock.calls.length, 1);
    assert.strictEqual(loggerService.stop.mock.calls.length, 1);
    assert.strictEqual(loggerService.start.mock.calls.length, 1);
    assert.strictEqual(loggerService.createChildLogger.mock.calls.length, 2); // in constructor and 1x at update (resetLogger)
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);

    // Wait for setImmediate callback to execute
    await new Promise(resolve => setImmediate(resolve));

    // Verify web server change event was emitted
    assert.strictEqual(webServerChangeEmitSpy.mock.calls.length, 1);
    assert.deepStrictEqual(webServerChangeEmitSpy.mock.calls[0].arguments, ['updated', newEngineSettings.webServer]);
  });

  it('should throw error if bad port configuration', async () => {
    const badCommand: EngineSettingsCommandDTO = JSON.parse(JSON.stringify(testData.engine.command));
    badCommand.proxyServer.port = badCommand.webServer.port;

    await assert.rejects(
      () => service.updateEngineSettings(badCommand, testData.users.list[0].id),
      new Error('Web server port and proxy port can not be the same')
    );

    assert.strictEqual(engineRepository.update.mock.calls.length, 0);
  });

  it('should correctly update settings without encrypting password', async () => {
    const specificTestCommand: EngineSettingsCommandDTO = JSON.parse(JSON.stringify(testData.engine.command));
    specificTestCommand.logger.loki.password = '';
    specificTestCommand.proxyServer.enabled = false;

    engineRepository.get.mock.mockImplementation(
      () => ({ ...testData.engine.settings, ...specificTestCommand, webServer: testData.engine.settings.webServer }) as EngineSettings
    );
    engineRepository.get.mock.mockImplementationOnce(() => testData.engine.settings);

    const result = await service.updateEngineSettings(specificTestCommand, testData.users.list[0].id);

    assert.deepStrictEqual(result, {
      needsRedirect: false,
      newPort: null,
      newProtocol: null
    });
    assert.strictEqual(engineRepository.get.mock.calls.length, 3);
    assert.strictEqual(encryptionService.encryptText.mock.calls.length, 0);
    assert.strictEqual(engineRepository.update.mock.calls.length, 1);
  });

  it('should encrypt proxy forward password and hash proxy password when both provided', async () => {
    const specificTestCommand: EngineSettingsCommandDTO = JSON.parse(JSON.stringify(testData.engine.command));
    specificTestCommand.proxyServer.forward = {
      enabled: true,
      url: 'http://forward-proxy:3128',
      username: 'proxy-user',
      password: 'new forward password'
    };
    specificTestCommand.proxyServer.password = 'new proxy password';
    engineRepository.get.mock.mockImplementation(() => testData.engine.settings);

    await service.updateEngineSettings(specificTestCommand, testData.users.list[0].id);

    assert.strictEqual(encryptionService.encryptText.mock.calls.length, 1);
    assert.deepStrictEqual(encryptionService.encryptText.mock.calls[0].arguments, ['new forward password']);
    assert.strictEqual(engineRepository.update.mock.calls.length, 1);
    assert.strictEqual(engineRepository.update.mock.calls[0].arguments[0].proxyServer.password, 'argon2hash:new proxy password');
    // the API command itself is left untouched
    assert.strictEqual(specificTestCommand.proxyServer.password, 'new proxy password');
  });

  it('should correctly update settings without reloading logger', async () => {
    const specificTestCommand: EngineSettingsCommandDTO = JSON.parse(JSON.stringify(testData.engine.command));
    specificTestCommand.logger = JSON.parse(JSON.stringify(testData.engine.settings.logger));

    await service.updateEngineSettings(specificTestCommand, testData.users.list[0].id);

    assert.strictEqual(loggerService.stop.mock.calls.length, 0);
    assert.strictEqual(loggerService.start.mock.calls.length, 0);
    assert.strictEqual(loggerService.createChildLogger.mock.calls.length, 1); // in constructor only
  });

  it('should update engine general settings', async () => {
    engineRepository.get.mock.mockImplementation(() => testData.engine.settings);

    await service.updateEngineGeneral(testData.engine.generalCommand, testData.users.list[0].id);

    assert.strictEqual(engineRepository.updateGeneral.mock.calls.length, 1);
    assert.deepStrictEqual(engineRepository.updateGeneral.mock.calls[0].arguments, [
      {
        name: testData.engine.generalCommand.name,
        description: testData.engine.generalCommand.description
      },
      testData.users.list[0].id
    ]);
    assert.strictEqual(loggerService.stop.mock.calls.length, 1);
    assert.strictEqual(loggerService.start.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
  });

  describe('the certification authorities of the standard validation', () => {
    let setDefaultCACertificates: ReturnType<typeof mock.method>;

    beforeEach(() => {
      const realGetCACertificates = tls.getCACertificates;
      // an operating system trusting no certification authority, and the list of this process left as it is
      mock.method(tls, 'getCACertificates', (type?: 'default' | 'system' | 'bundled' | 'extra') =>
        type === 'system' ? [] : realGetCACertificates(type)
      );
      setDefaultCACertificates = mock.method(tls, 'setDefaultCACertificates', () => undefined);
    });

    it('should apply them again without a certification authority revoked or reinstated in the store', async () => {
      engineRepository.get.mock.mockImplementation(() => testData.engine.settings);
      const authority = await createTestCertificate('Revoked CA', { ca: true });
      const server = await createTestCertificate('server', { issuer: authority, ca: false });
      const bundled = tls.getCACertificates('bundled')[0];
      certificateService.getRevocationList.mock.mockImplementation(() =>
        utilsCertificateExports.toRevocationList([{ name: 'Revoked', format: 'x509', certificate: bundled, publicKey: '' }])
      );
      const entry = (certificate: string, format: Certificate['format'] = 'x509'): Certificate => ({
        ...testData.certificates.list[0],
        format,
        certificate
      });

      assert.strictEqual(await service.restartCertificateUsers([], 'revoked', entry(authority.certificate)), true);
      const applied = setDefaultCACertificates.mock.calls[0].arguments[0] as Array<string>;
      assert.strictEqual(applied.length, tls.getCACertificates('bundled').length + tls.getCACertificates('extra').length - 1);
      assert.ok(!applied.includes(bundled));
      assert.strictEqual(service.getCertificateAuthorities().revoked, 1);
      // the operating system trusts none
      assert.match(
        logger.warn.mock.calls.at(-1)!.arguments[0] as string,
        /^No certification authority was found in .*\(but 1 revoked in the certificate store\)$/
      );

      // the log exports restart, to set them in their thread
      assert.strictEqual(loggerService.stop.mock.calls.length, 1);
      assert.strictEqual(loggerService.start.mock.calls.length, 1);

      // neither a certificate of a server nor a host key changes them
      assert.strictEqual(await service.restartCertificateUsers([], 'revoked', entry(server.certificate)), false);
      assert.strictEqual(await service.restartCertificateUsers([], 'reinstated', entry('', 'ssh')), false);
      assert.strictEqual(setDefaultCACertificates.mock.calls.length, 1);
      assert.strictEqual(loggerService.start.mock.calls.length, 1);
    });
  });

  describe('after a certificate of the store changes', () => {
    const certificate: Certificate = { ...testData.certificates.list[0], format: 'x509', certificate: '' };
    const withHttps = (enabled: boolean): EngineSettings => ({
      ...testData.engine.settings,
      webServer: { ...testData.engine.settings.webServer, https: { ...testData.engine.settings.webServer.https, enabled } }
    });

    beforeEach(() => {
      engineRepository.get.mock.mockImplementation(() => withHttps(true));
      mock.timers.reset();
    });

    it('should restart the log exports, the web server and the proxy server using a certificate renewed', async () => {
      const webServerChangeEmitSpy = mock.method(service.webServerChangeEvent, 'emit', mock.fn());
      MockProxyServer.lastInstance.start.mock.resetCalls();

      const authority = await service.restartCertificateUsers(
        [
          { type: 'syslog', id: null, name: 'OIBus', purpose: 'client-authentication' },
          { type: 'web-server', id: null, name: 'OIBus', purpose: 'server-authentication' },
          { type: 'proxy-server', id: null, name: 'OIBus', purpose: 'server-authentication' },
          // restarted by the engine
          { type: 'north', id: 'northId', name: 'MQTT', purpose: 'client-authentication' }
        ],
        'renewed',
        certificate
      );
      await new Promise(resolve => setImmediate(resolve));

      assert.strictEqual(authority, false);
      assert.strictEqual(loggerService.stop.mock.calls.length, 1);
      assert.strictEqual(loggerService.start.mock.calls.length, 1);
      assert.deepStrictEqual(webServerChangeEmitSpy.mock.calls[0].arguments, ['updated', withHttps(true).webServer]);
      assert.strictEqual(MockProxyServer.lastInstance.stop.mock.calls.length, 1);
      assert.deepStrictEqual(MockProxyServer.lastInstance.start.mock.calls[0].arguments, [withHttps(true).proxyServer]);
    });

    it('should restart the log exports using a certificate revoked, and nothing for a certificate the engine does not use', async () => {
      const webServerChangeEmitSpy = mock.method(service.webServerChangeEvent, 'emit', mock.fn());

      await service.restartCertificateUsers([{ type: 'loki', id: null, name: 'OIBus', purpose: 'trust' }], 'revoked', certificate);
      assert.strictEqual(loggerService.start.mock.calls.length, 1);

      // the web server serving HTTP does not serve the certificate it keeps selected
      engineRepository.get.mock.mockImplementation(() => withHttps(false));
      await service.restartCertificateUsers(
        [
          { type: 'south', id: 'southId', name: 'OPC UA', purpose: 'client-authentication' },
          { type: 'web-server', id: null, name: 'OIBus', purpose: 'server-authentication' }
        ],
        'renewed',
        certificate
      );
      await new Promise(resolve => setImmediate(resolve));
      assert.strictEqual(loggerService.start.mock.calls.length, 1);
      assert.strictEqual(webServerChangeEmitSpy.mock.calls.length, 0);
    });
  });

  it('should update the engine transformation settings and apply them without restart', async () => {
    const command = { largeFileSize: 8, maxConcurrentLargeFiles: 1, maxConcurrentCustomTransformers: 2, customTransformerMemory: 128 };
    const updated = { ...testData.engine.settings, transformation: command };
    engineRepository.get.mock.mockImplementation(() => updated);

    await service.updateEngineTransformation(command, testData.users.list[0].id);

    assert.deepStrictEqual(transformerService.assertCustomTransformersFit.mock.calls[0].arguments, [128]);
    assert.deepStrictEqual(engineRepository.updateTransformation.mock.calls[0].arguments, [command, testData.users.list[0].id]);
    assert.deepStrictEqual(transformerServiceExports.applyTransformationSettings.mock.calls[0].arguments, [command]);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
  });

  it('should not update the engine transformation settings when a custom transformer accepts larger contents', async () => {
    const command = { largeFileSize: 8, maxConcurrentLargeFiles: 1, maxConcurrentCustomTransformers: 2, customTransformerMemory: 64 };
    transformerService.assertCustomTransformersFit.mock.mockImplementation(() => {
      throw new OIBusValidationError('too large');
    });

    await assert.rejects(service.updateEngineTransformation(command, testData.users.list[0].id), new OIBusValidationError('too large'));

    assert.strictEqual(engineRepository.updateTransformation.mock.calls.length, 0);
    assert.strictEqual(transformerServiceExports.applyTransformationSettings.mock.calls.length, 0);
  });

  it('should apply the transformation settings of the engine settings updated', async () => {
    const transformation = {
      largeFileSize: 8,
      maxConcurrentLargeFiles: 1,
      maxConcurrentCustomTransformers: 2,
      customTransformerMemory: 128
    };
    const command: EngineSettingsCommandDTO = { ...JSON.parse(JSON.stringify(testData.engine.command)), transformation };
    engineRepository.get.mock.mockImplementation(() => ({ ...testData.engine.settings, transformation }));
    // The settings before the update, with another memory
    engineRepository.get.mock.mockImplementationOnce(() => testData.engine.settings);

    await service.updateEngineSettings(command, testData.users.list[0].id);

    assert.deepStrictEqual(transformerService.assertCustomTransformersFit.mock.calls[0].arguments, [128]);
    assert.deepStrictEqual(engineRepository.update.mock.calls[0].arguments[0].transformation, transformation);
    assert.deepStrictEqual(transformerServiceExports.applyTransformationSettings.mock.calls[0].arguments, [transformation]);
  });

  it('should not check the custom transformers when the engine settings keep their memory', async () => {
    engineRepository.get.mock.mockImplementation(() => testData.engine.settings);

    await service.updateEngineSettings(JSON.parse(JSON.stringify(testData.engine.command)), testData.users.list[0].id);

    assert.strictEqual(transformerService.assertCustomTransformersFit.mock.calls.length, 0);
  });

  it('should update engine web server port without redirect when port unchanged', async () => {
    engineRepository.get.mock.mockImplementation(() => testData.engine.settings);

    const result = await service.updateEngineWebServer(
      { port: testData.engine.settings.webServer.port, authTokenDuration: testData.engine.settings.webServer.authTokenDuration },
      testData.users.list[0].id
    );

    assert.deepStrictEqual(result, { needsRedirect: false, newPort: null, newProtocol: null });
    assert.strictEqual(engineRepository.updateWebServer.mock.calls.length, 1);
    // the https settings are kept when the command has none
    assert.deepStrictEqual(engineRepository.updateWebServer.mock.calls[0].arguments[0].https, testData.engine.settings.webServer.https);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
  });

  it('should apply the allowed addresses and content endpoint settings without restarting the web server', async () => {
    const newSettings: EngineSettings = {
      ...testData.engine.settings,
      webServer: { ...testData.engine.settings.webServer, allowedAddresses: [{ address: '10.0.0.0/8', description: 'Plant' }] }
    };
    engineRepository.get.mock.mockImplementation(() => newSettings);
    engineRepository.get.mock.mockImplementationOnce(() => testData.engine.settings);
    const webServerChangeEmitSpy = mock.method(service.webServerChangeEvent, 'emit', mock.fn());

    const result = await service.updateEngineWebServer(
      {
        port: testData.engine.settings.webServer.port,
        authTokenDuration: testData.engine.settings.webServer.authTokenDuration,
        allowedAddresses: [{ address: '10.0.0.0/8', description: 'Plant' }]
      },
      testData.users.list[0].id,
      '10.1.2.3'
    );

    assert.deepStrictEqual(result, { needsRedirect: false, newPort: null, newProtocol: null });
    assert.deepStrictEqual(engineRepository.updateWebServer.mock.calls[0].arguments[0].allowedAddresses, [
      { address: '10.0.0.0/8', description: 'Plant' }
    ]);
    assert.deepStrictEqual(
      webServerChangeEmitSpy.mock.calls.map(call => call.arguments),
      [['access-updated', newSettings.webServer]]
    );
  });

  it('should reject web server settings no longer allowing the address they are saved from', async () => {
    const command = {
      port: testData.engine.settings.webServer.port,
      authTokenDuration: testData.engine.settings.webServer.authTokenDuration,
      allowedAddresses: [{ address: '10.0.0.0/8', description: 'Plant' }]
    };

    await assert.rejects(service.updateEngineWebServer(command, testData.users.list[0].id, '::ffff:192.168.1.12'), {
      message:
        'The address ::ffff:192.168.1.12 you are connected from would no longer be allowed to reach the web server: add it to the ' +
        'allowed addresses'
    });
    await assert.rejects(
      service.updateEngineSettings(
        { ...testData.engine.command, webServer: command, proxyServer: { ...testData.engine.command.proxyServer, port: 9001 } },
        testData.users.list[0].id,
        '192.168.1.12'
      ),
      { message: /^The address 192.168.1.12 you are connected from would no longer be allowed/ }
    );
    assert.strictEqual(engineRepository.updateWebServer.mock.calls.length, 0);
    assert.strictEqual(engineRepository.update.mock.calls.length, 0);

    // A local connection is always allowed
    await service.updateEngineWebServer(command, testData.users.list[0].id, '127.0.0.1');
    assert.strictEqual(engineRepository.updateWebServer.mock.calls.length, 1);
  });

  it('should not check the address the web server settings are saved from when the allowed addresses are ignored', async () => {
    const ignoringService = new OIBusService(
      createMock<JoiValidator>(),
      engineRepository,
      engineMetricsRepository,
      certificateService,
      oIAnalyticsRegistrationService,
      oIAnalyticsMessageService,
      southService,
      northService,
      historyQueryService,
      transformerService,
      createMock<UserService>(),
      engine,
      true,
      false
    );

    await ignoringService.updateEngineWebServer(
      { port: testData.engine.settings.webServer.port, authTokenDuration: '7d', allowedAddresses: [] },
      testData.users.list[0].id,
      '192.168.1.12'
    );
    assert.strictEqual(engineRepository.updateWebServer.mock.calls.length, 1);
  });

  it('should update engine web server port with redirect when port changed', async () => {
    const newSettings = { ...testData.engine.settings, webServer: { ...testData.engine.settings.webServer, port: 3333 } };
    engineRepository.get.mock.mockImplementation(() => newSettings);
    engineRepository.get.mock.mockImplementationOnce(() => testData.engine.settings);

    mock.timers.reset();
    const result = await service.updateEngineWebServer(testData.engine.webServerCommand, testData.users.list[0].id);
    await new Promise(resolve => setImmediate(resolve));

    assert.deepStrictEqual(result, { needsRedirect: true, newPort: 3333, newProtocol: 'http' });
  });

  describe('web server https', () => {
    const certificate = { ...testData.certificates.list[0], privateKey: 'encrypted key', certificateChain: 'ca chain' };
    const storeHttps = { enabled: true, certificateId: certificate.id };

    const withHttps = (https: EngineSettings['webServer']['https']): EngineSettings => ({
      ...testData.engine.settings,
      webServer: { ...testData.engine.settings.webServer, https }
    });

    it('should generate a self-signed certificate for the web server of a new OIBus when it starts', async () => {
      const newHttps = { ...storeHttps, certificateId: null };
      engineRepository.get.mock.mockImplementation(() => withHttps(newHttps));
      certificateService.createSelfSigned.mock.mockImplementation(async () => certificate);
      mock.method(os, 'hostname', () => 'oibus-host');

      await service.start();

      assert.strictEqual(certificateService.createSelfSigned.mock.calls.length, 1);
      const [name, , options, createdBy] = certificateService.createSelfSigned.mock.calls[0].arguments;
      assert.strictEqual(name, 'OIBus web server');
      assert.strictEqual(options.commonName, 'oibus-host');
      assert.strictEqual(createdBy, 'system');
      assert.deepStrictEqual(engineRepository.updateWebServer.mock.calls[0].arguments, [
        { ...testData.engine.settings.webServer, https: { ...newHttps, certificateId: certificate.id } },
        'system'
      ]);
      assert.strictEqual(engine.start.mock.calls.length, 1);
    });

    it('should start when the certificate of the web server cannot be generated', async () => {
      engineRepository.get.mock.mockImplementation(() => withHttps({ ...storeHttps, certificateId: null }));
      certificateService.createSelfSigned.mock.mockImplementation(async () => {
        throw new Error('key generation failed');
      });

      await service.start();

      assert.strictEqual(engineRepository.updateWebServer.mock.calls.length, 0);
      assert.ok(
        logger.error.mock.calls.some(c => c.arguments[0] === 'Could not generate the certificate of the web server: key generation failed')
      );
      assert.strictEqual(engine.start.mock.calls.length, 1);
    });

    for (const [label, https] of [
      ['https is disabled', { ...storeHttps, enabled: false, certificateId: null }],
      ['a certificate is selected', storeHttps]
    ] as const) {
      it(`should not generate a certificate for the web server when ${label}`, async () => {
        engineRepository.get.mock.mockImplementation(() => withHttps(https));

        await service.start();

        assert.strictEqual(certificateService.createSelfSigned.mock.calls.length, 0);
        assert.strictEqual(engineRepository.updateWebServer.mock.calls.length, 0);
      });
    }

    it('should read the certificate, its chain and its decrypted private key from the store', () => {
      certificateService.getKeyPair.mock.mockImplementation(() => toKeyPair(certificate));

      const credentials = service.getWebServerCredentials(storeHttps);

      assert.deepStrictEqual(credentials, { cert: `${certificate.certificate}\nca chain`, key: 'encrypted key' });
      assert.deepStrictEqual(certificateService.getKeyPair.mock.calls[0].arguments, [certificate.id, 'server-authentication']);
      assert.deepStrictEqual(utilsCertificateExports.assertTlsCredentials.mock.calls[0].arguments, [credentials.cert, credentials.key]);
    });

    it('should reject a certificate of the store that is not found or has no private key', () => {
      assert.throws(
        () => service.getWebServerCredentials(storeHttps),
        new OIBusValidationError(`Certificate "${certificate.id}" not found`)
      );
      assert.throws(
        () => service.getWebServerCredentials({ ...storeHttps, certificateId: null }),
        new OIBusValidationError('Certificate "null" not found')
      );
      certificateService.getKeyPair.mock.mockImplementation(() => toKeyPair({ ...certificate, privateKey: '' }));
      assert.throws(
        () => service.getWebServerCredentials(storeHttps),
        new OIBusValidationError(`Certificate "${certificate.name}" has no private key`)
      );
    });

    it('should reject the settings when the web server would restart with a certificate it cannot load', async () => {
      engineRepository.get.mock.mockImplementation(() => testData.engine.settings);

      await assert.rejects(
        () =>
          service.updateEngineWebServer(
            { port: testData.engine.settings.webServer.port, authTokenDuration: '7d', https: storeHttps },
            testData.users.list[0].id
          ),
        new OIBusValidationError(`Certificate "${certificate.id}" not found`)
      );
      assert.strictEqual(engineRepository.updateWebServer.mock.calls.length, 0);
    });

    it('should enable https and redirect to it', async () => {
      certificateService.getKeyPair.mock.mockImplementation(() => toKeyPair(certificate));
      engineRepository.get.mock.mockImplementation(() => withHttps(storeHttps));
      engineRepository.get.mock.mockImplementationOnce(() => testData.engine.settings);
      const webServerChangeEmitSpy = mock.method(service.webServerChangeEvent, 'emit', mock.fn());

      mock.timers.reset();
      const result = await service.updateEngineWebServer(
        { port: testData.engine.settings.webServer.port, authTokenDuration: '7d', https: storeHttps },
        testData.users.list[0].id
      );
      await new Promise(resolve => setImmediate(resolve));

      assert.deepStrictEqual(result, { needsRedirect: true, newPort: testData.engine.settings.webServer.port, newProtocol: 'https' });
      assert.strictEqual(utilsCertificateExports.assertTlsCredentials.mock.calls.length, 1);
      assert.deepStrictEqual(engineRepository.updateWebServer.mock.calls[0].arguments[0].https, storeHttps);
      assert.deepStrictEqual(webServerChangeEmitSpy.mock.calls[0].arguments, ['updated', withHttps(storeHttps).webServer]);
    });

    it('should restart the web server without redirect when only its certificate changes', async () => {
      const previous = withHttps(storeHttps);
      const next = withHttps({ ...storeHttps, certificateId: 'other' });
      certificateService.getKeyPair.mock.mockImplementation(() => toKeyPair(certificate));
      engineRepository.get.mock.mockImplementation(() => next);
      engineRepository.get.mock.mockImplementationOnce(() => previous);
      const webServerChangeEmitSpy = mock.method(service.webServerChangeEvent, 'emit', mock.fn());

      mock.timers.reset();
      const result = await service.updateEngineWebServer(
        { port: previous.webServer.port, authTokenDuration: '7d', https: next.webServer.https },
        testData.users.list[0].id
      );
      await new Promise(resolve => setImmediate(resolve));

      assert.deepStrictEqual(result, { needsRedirect: false, newPort: null, newProtocol: null });
      assert.deepStrictEqual(webServerChangeEmitSpy.mock.calls[0].arguments, ['updated', next.webServer]);
    });

    it('should not check the certificate when the web server does not restart', async () => {
      engineRepository.get.mock.mockImplementation(() => withHttps(storeHttps));

      const result = await service.updateEngineWebServer(
        { port: testData.engine.settings.webServer.port, authTokenDuration: '1d', https: storeHttps },
        testData.users.list[0].id
      );

      assert.deepStrictEqual(result, { needsRedirect: false, newPort: null, newProtocol: null });
      assert.strictEqual(certificateService.getKeyPair.mock.calls.length, 0);
      assert.strictEqual(engineRepository.updateWebServer.mock.calls.length, 1);
    });
  });

  it('should throw error when web server port equals proxy port', async () => {
    engineRepository.get.mock.mockImplementation(() => testData.engine.settings);

    await assert.rejects(
      () =>
        service.updateEngineWebServer(
          { port: testData.engine.settings.proxyServer.port!, authTokenDuration: testData.engine.settings.webServer.authTokenDuration },
          testData.users.list[0].id
        ),
      new Error('Web server port and proxy port can not be the same')
    );
    assert.strictEqual(engineRepository.updateWebServer.mock.calls.length, 0);
  });

  it('should update engine proxy settings', async () => {
    engineRepository.get.mock.mockImplementation(() => ({
      ...testData.engine.settings,
      proxyServer: { ...testData.engine.settings.proxyServer, enabled: false }
    }));

    await service.updateEngineProxy(
      { enabled: false, port: null, forward: testData.engine.settings.proxyServer.forward },
      testData.users.list[0].id
    );

    assert.strictEqual(engineRepository.updateProxy.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
  });

  it('should throw error when proxy port equals web server port', async () => {
    engineRepository.get.mock.mockImplementation(() => testData.engine.settings);

    await assert.rejects(
      () =>
        service.updateEngineProxy(
          {
            enabled: true,
            port: testData.engine.settings.webServer.port,
            forward: testData.engine.settings.proxyServer.forward
          },
          testData.users.list[0].id
        ),
      new Error('Web server port and proxy port can not be the same')
    );
    assert.strictEqual(engineRepository.updateProxy.mock.calls.length, 0);
  });

  it('should require the password of the forward proxy again for another proxy', async () => {
    engineRepository.get.mock.mockImplementation(() => ({
      ...testData.engine.settings,
      proxyServer: {
        ...testData.engine.settings.proxyServer,
        forward: { ...testData.engine.settings.proxyServer.forward, enabled: true, url: 'http://forward-proxy:3128', password: 'saved' }
      }
    }));
    await assert.rejects(
      service.updateEngineProxy(
        {
          ...testData.engine.command.proxyServer,
          forward: { enabled: true, url: 'http://other:3128', username: 'proxy-user', password: null }
        },
        'userId'
      ),
      new OIBusValidationError(
        'Enter "password" again: the saved one is only kept for the server it was saved for, with the same encryption'
      )
    );
    assert.strictEqual(engineRepository.updateProxy.mock.calls.length, 0);
  });

  it('should preserve old forward password when proxy forward password not provided', async () => {
    engineRepository.get.mock.mockImplementation(() => testData.engine.settings);

    const command = {
      enabled: true,
      port: 9000,
      forward: { enabled: true, url: 'http://forward-proxy:3128', username: 'proxy-user', password: null },
      username: 'proxy-server-user',
      password: null
    };

    await service.updateEngineProxy(command, testData.users.list[0].id);

    assert.strictEqual(engineRepository.updateProxy.mock.calls.length, 1);
    const persisted = engineRepository.updateProxy.mock.calls[0].arguments[0];
    assert.strictEqual(persisted.forward.password, testData.engine.settings.proxyServer.forward.password);
    assert.strictEqual(persisted.password, testData.engine.settings.proxyServer.password);
    assert.strictEqual(command.password, null);
  });

  describe('proxy server restrictions', () => {
    const enabledCommand = {
      enabled: true,
      port: 9000,
      username: 'proxy-server-user',
      password: null,
      forward: testData.engine.settings.proxyServer.forward
    };
    const anonymousSettings: EngineSettings = {
      ...testData.engine.settings,
      proxyServer: { ...testData.engine.settings.proxyServer, username: null, password: null, allowedDestinations: [] }
    };

    it('should refuse to enable a proxy server without username', async () => {
      engineRepository.get.mock.mockImplementation(() => testData.engine.settings);

      await assert.rejects(
        () => service.updateEngineProxy({ ...enabledCommand, username: null }, testData.users.list[0].id),
        new OIBusValidationError('The proxy server requires a username and a password to be enabled')
      );
      assert.strictEqual(engineRepository.updateProxy.mock.calls.length, 0);
    });

    it('should refuse to enable a proxy server without password, when none is saved', async () => {
      engineRepository.get.mock.mockImplementation(() => anonymousSettings);

      await assert.rejects(
        () => service.updateEngineProxy({ ...enabledCommand, allowedDestinations: [{ host: '*', port: null, description: '' }] }, 'user'),
        new OIBusValidationError('The proxy server requires a username and a password to be enabled')
      );
      assert.strictEqual(engineRepository.updateProxy.mock.calls.length, 0);
    });

    it('should refuse to enable a proxy server without allowed destination', async () => {
      engineRepository.get.mock.mockImplementation(() => testData.engine.settings);

      await assert.rejects(
        () => service.updateEngineProxy({ ...enabledCommand, allowedDestinations: [] }, testData.users.list[0].id),
        new OIBusValidationError('The proxy server requires at least one allowed destination to be enabled')
      );
      assert.strictEqual(engineRepository.updateProxy.mock.calls.length, 0);
    });

    it('should save a disabled proxy server without credentials nor destination', async () => {
      engineRepository.get.mock.mockImplementation(() => anonymousSettings);

      await service.updateEngineProxy({ ...enabledCommand, enabled: false, username: null, allowedDestinations: [] }, 'user');

      assert.strictEqual(engineRepository.updateProxy.mock.calls.length, 1);
    });

    it('should save the allowed destinations, trimmed', async () => {
      engineRepository.get.mock.mockImplementation(() => testData.engine.settings);

      await service.updateEngineProxy(
        { ...enabledCommand, allowedDestinations: [{ host: ' *.example.com ', port: 443, description: ' Cloud ' }] },
        testData.users.list[0].id
      );

      assert.deepStrictEqual(engineRepository.updateProxy.mock.calls[0].arguments[0].allowedDestinations, [
        { host: '*.example.com', port: 443, description: 'Cloud' }
      ]);
    });

    it('should keep a proxy server enabled without authentication when the engine settings leave it unchanged', async () => {
      const legacy: EngineSettings = {
        ...testData.engine.settings,
        proxyServer: {
          ...anonymousSettings.proxyServer,
          allowedDestinations: [{ host: '*', port: null, description: 'Every destination' }]
        }
      };
      engineRepository.get.mock.mockImplementation(() => legacy);
      const command: EngineSettingsCommandDTO = JSON.parse(JSON.stringify(testData.engine.command));
      command.proxyServer = {
        ...legacy.proxyServer,
        password: null,
        forward: { ...legacy.proxyServer.forward, password: null }
      };

      await service.updateEngineSettings(command, testData.users.list[0].id);
      assert.strictEqual(engineRepository.update.mock.calls.length, 1);

      // an empty username is none, and the other proxy server settings are not its restrictions
      command.proxyServer = { ...command.proxyServer, username: '', port: 9001, forward: undefined };
      await service.updateEngineSettings(command, testData.users.list[0].id);
      assert.strictEqual(engineRepository.update.mock.calls.length, 2);

      command.proxyServer.allowedDestinations = [{ host: '*.example.com', port: 443, description: '' }];
      await assert.rejects(
        () => service.updateEngineSettings(command, testData.users.list[0].id),
        new OIBusValidationError('The proxy server requires a username and a password to be enabled')
      );
      assert.strictEqual(engineRepository.update.mock.calls.length, 2);
    });

    it('should refuse to enable a proxy server without authentication with the engine settings', async () => {
      const disabled: EngineSettings = {
        ...anonymousSettings,
        proxyServer: { ...anonymousSettings.proxyServer, enabled: false, allowedDestinations: [{ host: '*', port: null, description: '' }] }
      };
      engineRepository.get.mock.mockImplementation(() => disabled);
      const command: EngineSettingsCommandDTO = JSON.parse(JSON.stringify(testData.engine.command));
      command.proxyServer = {
        ...disabled.proxyServer,
        enabled: true,
        password: null,
        forward: { ...disabled.proxyServer.forward, password: null }
      };

      await assert.rejects(
        () => service.updateEngineSettings(command, testData.users.list[0].id),
        new OIBusValidationError('The proxy server requires a username and a password to be enabled')
      );
      assert.strictEqual(engineRepository.update.mock.calls.length, 0);
    });
  });

  it('should build the proxy server serving HTTPS with the certificates of the store', () => {
    const [ignoreIpFilters, getCredentials, trustStore] = MockProxyServer.lastInstance.args as [
      boolean,
      (https: { enabled: boolean; certificateId: string | null }) => unknown,
      unknown
    ];
    assert.strictEqual(ignoreIpFilters, false);
    assert.strictEqual(trustStore, certificateService);
    assert.throws(
      () => getCredentials({ enabled: true, certificateId: 'missing' }),
      new OIBusValidationError('Certificate "missing" not found')
    );
  });

  describe('proxy server TLS', () => {
    const httpsForward = {
      enabled: true,
      url: 'https://upstream-proxy:8443',
      certificateValidation: 'standard' as const,
      trustedCertificateId: null,
      username: null,
      password: null
    };
    const presented: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa', certificate: 'PEM' } };
    let upstreamTrust: Mocked<TlsServerTrust>;

    beforeEach(() => {
      upstreamTrust = createMock<TlsServerTrust>({
        retrieveServerIdentity: async () => presented,
        status: () => 'trusted',
        tls: () => ({ ca: ['PEM'] })
      });
      proxyServerExports.toUpstreamProxyTrust = mock.fn(() => upstreamTrust);
      proxyServerExports.testUpstreamProxyConnection = mock.fn(async () => undefined);
      certificateService.getTrustedCertificate.mock.mockImplementation(() => testData.certificates.list[0]);
    });

    it('should trust the certificate of an https upstream proxy trusted in the form, and select it', async () => {
      const trustCertificate = mock.fn(() => ({ id: 'trusted-certificate-id' }));

      await service.updateEngineProxy(
        { enabled: true, port: 9000, username: 'proxy-server-user', forward: { ...httpsForward, serverTrust: { identity: presented } } },
        testData.users.list[0].id,
        trustCertificate
      );

      assert.deepStrictEqual(trustCertificate.mock.calls[0].arguments, [presented]);
      const persisted = engineRepository.updateProxy.mock.calls[0].arguments[0];
      assert.strictEqual(persisted.forward.certificateValidation, 'trusted');
      assert.strictEqual(persisted.forward.trustedCertificateId, 'trusted-certificate-id');
      assert.deepStrictEqual(certificateService.getTrustedCertificate.mock.calls[0].arguments, ['trusted-certificate-id']);
    });

    it('should trust no certificate for an http upstream proxy', async () => {
      const trustCertificate = mock.fn(() => ({ id: 'trusted-certificate-id' }));

      await service.updateEngineProxy(
        {
          enabled: true,
          port: 9000,
          username: 'proxy-server-user',
          forward: { ...httpsForward, url: 'http://upstream-proxy:3128', serverTrust: { identity: presented } }
        },
        testData.users.list[0].id,
        trustCertificate
      );

      assert.strictEqual(trustCertificate.mock.calls.length, 0);
      assert.strictEqual(engineRepository.updateProxy.mock.calls[0].arguments[0].forward.certificateValidation, 'standard');
    });

    it('should reject a proxy server serving HTTPS with a certificate it cannot load', async () => {
      await assert.rejects(
        service.updateEngineProxy(
          {
            enabled: true,
            port: 9000,
            username: 'proxy-server-user',
            https: { enabled: true, certificateId: 'missing' },
            forward: httpsForward
          },
          testData.users.list[0].id
        ),
        new OIBusValidationError('Certificate "missing" not found')
      );
      assert.strictEqual(engineRepository.updateProxy.mock.calls.length, 0);
    });

    it('should reject an https upstream proxy validated against a certificate not selected or not found', async () => {
      await assert.rejects(
        service.updateEngineProxy(
          {
            enabled: true,
            port: 9000,
            username: 'proxy-server-user',
            forward: { ...httpsForward, certificateValidation: 'trusted', trustedCertificateId: null }
          },
          testData.users.list[0].id
        ),
        new OIBusValidationError('Select the certificate the upstream proxy is validated against')
      );
      certificateService.getTrustedCertificate.mock.mockImplementation(() => {
        throw new NotFoundError('Certificate "missing" not found');
      });
      await assert.rejects(
        service.updateEngineProxy(
          {
            enabled: true,
            port: 9000,
            username: 'proxy-server-user',
            forward: { ...httpsForward, certificateValidation: 'trusted', trustedCertificateId: 'missing' }
          },
          testData.users.list[0].id
        ),
        new OIBusValidationError('Certificate "missing" not found')
      );
      certificateService.getTrustedCertificate.mock.mockImplementation(() => {
        throw new OIBusValidationError('Certificate "revoked" is revoked');
      });
      await assert.rejects(
        service.updateEngineProxy(
          {
            enabled: true,
            port: 9000,
            username: 'proxy-server-user',
            forward: { ...httpsForward, certificateValidation: 'trusted', trustedCertificateId: 'revoked' }
          },
          testData.users.list[0].id
        ),
        new OIBusValidationError('Certificate "revoked" is revoked')
      );
      assert.strictEqual(engineRepository.updateProxy.mock.calls.length, 0);
    });

    it('should not test a forward proxy which is not enabled', async () => {
      await assert.rejects(
        service.testUpstreamProxy({
          enabled: true,
          port: 9000,
          username: 'proxy-server-user',
          forward: { ...httpsForward, enabled: false }
        }),
        new OIBusValidationError('The forward proxy is not enabled')
      );
    });

    it('should test the connection to a trusted upstream proxy', async () => {
      const result = await service.testUpstreamProxy(
        {
          enabled: true,
          port: 9000,
          username: 'proxy-server-user',
          forward: { ...httpsForward, certificateValidation: 'trusted', trustedCertificateId: 'certificate-id' }
        },
        true
      );

      assert.deepStrictEqual(result, { items: [], serverIdentity: { identity: presented, status: 'trusted' } });
      assert.deepStrictEqual(proxyServerExports.toUpstreamProxyTrust.mock.calls[0].arguments, [
        { url: 'https://upstream-proxy:8443', certificateValidation: 'trusted', trustedCertificateId: 'certificate-id' },
        certificateService,
        null
      ]);
      assert.deepStrictEqual(proxyServerExports.testUpstreamProxyConnection.mock.calls[0].arguments, [
        'https://upstream-proxy:8443',
        { ca: ['PEM'] }
      ]);
    });

    it('should give the identity of an upstream proxy not trusted, without testing it further', async () => {
      upstreamTrust.status.mock.mockImplementation(() => 'unknown');

      const result = await service.testUpstreamProxy(
        { enabled: true, port: 9000, username: 'proxy-server-user', forward: { ...httpsForward, serverTrust: { identity: presented } } },
        true
      );

      assert.deepStrictEqual(result, { items: [], serverIdentity: { identity: presented, status: 'unknown' } });
      // the identity trusted in the form is the one tested, the saved validation applies otherwise
      assert.deepStrictEqual(proxyServerExports.toUpstreamProxyTrust.mock.calls[0].arguments, [
        { url: 'https://upstream-proxy:8443', certificateValidation: 'standard', trustedCertificateId: null },
        certificateService,
        presented
      ]);
      assert.strictEqual(proxyServerExports.testUpstreamProxyConnection.mock.calls.length, 0);
    });

    it('should keep the saved validation of the upstream proxy when the command does not tell it', async () => {
      engineRepository.get.mock.mockImplementation(() => ({
        ...testData.engine.settings,
        proxyServer: {
          ...testData.engine.settings.proxyServer,
          forward: { ...httpsForward, certificateValidation: 'trusted', trustedCertificateId: 'saved-certificate-id' }
        }
      }));

      await service.testUpstreamProxy({
        enabled: true,
        port: 9000,
        username: 'proxy-server-user',
        forward: { enabled: true, url: 'https://upstream-proxy:8443' }
      });

      assert.deepStrictEqual(proxyServerExports.toUpstreamProxyTrust.mock.calls[0].arguments[0], {
        url: 'https://upstream-proxy:8443',
        certificateValidation: 'trusted',
        trustedCertificateId: 'saved-certificate-id'
      });
    });

    it('should validate against no certificate when the command trusts one but selects none', async () => {
      engineRepository.get.mock.mockImplementation(() => ({
        ...testData.engine.settings,
        proxyServer: {
          ...testData.engine.settings.proxyServer,
          forward: { ...httpsForward, certificateValidation: 'trusted', trustedCertificateId: 'saved-certificate-id' }
        }
      }));

      await service.testUpstreamProxy({
        enabled: true,
        forward: { enabled: true, url: 'https://upstream-proxy:8443', certificateValidation: 'trusted', trustedCertificateId: null }
      });

      assert.deepStrictEqual(proxyServerExports.toUpstreamProxyTrust.mock.calls[0].arguments[0], {
        url: 'https://upstream-proxy:8443',
        certificateValidation: 'trusted',
        trustedCertificateId: null
      });
    });
  });

  it('should start proxy server when proxy is enabled', async () => {
    const settingsWithProxy = {
      ...testData.engine.settings,
      proxyServer: { ...testData.engine.settings.proxyServer, enabled: true, port: 9000 }
    };
    engineRepository.get.mock.mockImplementation(() => settingsWithProxy);

    await service.updateEngineProxy(settingsWithProxy.proxyServer, testData.users.list[0].id);

    assert.strictEqual(engineRepository.updateProxy.mock.calls.length, 1);
    assert.strictEqual(MockProxyServer.lastInstance.stop.mock.calls.length, 1);
    assert.strictEqual(MockProxyServer.lastInstance.start.mock.calls.length, 1);
    assert.deepStrictEqual(MockProxyServer.lastInstance.start.mock.calls[0].arguments, [settingsWithProxy.proxyServer]);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
  });

  it('should update engine logger settings and encrypt loki password', async () => {
    const command = JSON.parse(JSON.stringify(testData.engine.loggerCommand));
    command.loki.password = 'new password';
    engineRepository.get.mock.mockImplementation(() => testData.engine.settings);

    await service.updateEngineLogger(command, testData.users.list[0].id);

    assert.strictEqual(encryptionService.encryptText.mock.calls.length, 1);
    assert.strictEqual(engineRepository.updateLogger.mock.calls.length, 1);
    assert.strictEqual(loggerService.stop.mock.calls.length, 1);
    assert.strictEqual(loggerService.start.mock.calls.length, 1);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
  });

  it('should update engine logger settings and preserve loki password when empty', async () => {
    const command = JSON.parse(JSON.stringify(testData.engine.loggerCommand));
    command.loki.password = '';
    engineRepository.get.mock.mockImplementation(() => testData.engine.settings);

    await service.updateEngineLogger(command, testData.users.list[0].id);

    assert.strictEqual(encryptionService.encryptText.mock.calls.length, 0);
    assert.strictEqual(engineRepository.updateLogger.mock.calls.length, 1);
    assert.strictEqual(
      engineRepository.updateLogger.mock.calls[0].arguments[0].loki.password,
      testData.engine.settings.logger.loki.password
    );
    assert.strictEqual(command.loki.password, '');
  });

  it('should keep the metrics retention duration when the logger command does not carry it', async () => {
    const command = JSON.parse(JSON.stringify(testData.engine.loggerCommand));
    delete command.metricsRetentionDuration;
    engineRepository.get.mock.mockImplementation(() => testData.engine.settings);

    await service.updateEngineLogger(command, testData.users.list[0].id);

    assert.strictEqual(
      engineRepository.updateLogger.mock.calls[0].arguments[0].metricsRetentionDuration,
      testData.engine.settings.metricsRetentionDuration
    );
  });

  it('should keep the metrics history forever when the logger command sets its retention to null', async () => {
    const command = { ...JSON.parse(JSON.stringify(testData.engine.loggerCommand)), metricsRetentionDuration: null };
    engineRepository.get.mock.mockImplementation(() => testData.engine.settings);

    await service.updateEngineLogger(command, testData.users.list[0].id);

    assert.strictEqual(engineRepository.updateLogger.mock.calls[0].arguments[0].metricsRetentionDuration, null);
  });

  describe('Loki TLS', () => {
    const httpsLoki = {
      level: 'info' as const,
      interval: 60,
      address: 'https://loki:3100',
      certificateValidation: 'standard' as const,
      trustedCertificateId: null,
      username: 'oibus',
      password: ''
    };
    const presented: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa', certificate: 'PEM' } };
    let lokiTrust: Mocked<TlsServerTrust>;
    const loggerCommand = (loki: Partial<EngineLoggerCommandDTO['loki']>): EngineLoggerCommandDTO => ({
      ...testData.engine.loggerCommand,
      loki: { ...httpsLoki, ...loki }
    });

    beforeEach(() => {
      lokiTrust = createMock<TlsServerTrust>({
        retrieveServerIdentity: async () => presented,
        status: () => 'trusted',
        tls: () => ({ ca: ['PEM'] })
      });
      lokiConnectionExports.toLokiTrust = mock.fn(() => lokiTrust);
      lokiConnectionExports.testLokiConnection = mock.fn(async () => undefined);
      certificateService.getTrustedCertificate.mock.mockImplementation(() => testData.certificates.list[0]);
      engineRepository.get.mock.mockImplementation(() => ({
        ...testData.engine.settings,
        logger: { ...testData.engine.settings.logger, loki: { ...httpsLoki, password: 'saved-password' } }
      }));
    });

    it('should trust the certificate of an https Loki server trusted in the form, and select it', async () => {
      const trustCertificate = mock.fn(() => ({ id: 'trusted-certificate-id' }));

      await service.updateEngineLogger(
        loggerCommand({ serverTrust: { identity: presented } }),
        testData.users.list[0].id,
        trustCertificate
      );

      assert.deepStrictEqual(trustCertificate.mock.calls[0].arguments, [presented, 'Loki server']);
      const persisted = engineRepository.updateLogger.mock.calls[0].arguments[0];
      assert.strictEqual(persisted.loki.certificateValidation, 'trusted');
      assert.strictEqual(persisted.loki.trustedCertificateId, 'trusted-certificate-id');
      assert.deepStrictEqual(certificateService.getTrustedCertificate.mock.calls[0].arguments, ['trusted-certificate-id']);
    });

    it('should keep the saved password of Loki for the same server only', async () => {
      engineRepository.get.mock.mockImplementation(() => ({
        ...testData.engine.settings,
        logger: { ...testData.engine.settings.logger, loki: { ...httpsLoki, password: 'saved password' } }
      }));
      await service.updateEngineLogger(loggerCommand({ address: 'https://loki:3100/path' }), 'userId');
      assert.strictEqual(engineRepository.updateLogger.mock.calls[0].arguments[0].loki.password, 'saved password');

      await assert.rejects(
        service.updateEngineLogger(loggerCommand({ address: 'https://other:3100' }), 'userId'),
        new OIBusValidationError(
          'Enter "password" again: the saved one is only kept for the server it was saved for, with the same encryption'
        )
      );
      assert.strictEqual(engineRepository.updateLogger.mock.calls.length, 1);

      // Without a username, no password is sent
      await service.updateEngineLogger(loggerCommand({ address: 'https://other:3100', username: '' }), 'userId');
      assert.strictEqual(engineRepository.updateLogger.mock.calls[1].arguments[0].loki.password, null);
    });

    it('should trust no certificate for an http Loki server', async () => {
      const trustCertificate = mock.fn(() => ({ id: 'trusted-certificate-id' }));

      await service.updateEngineLogger(
        loggerCommand({ address: 'http://loki:3100', password: 'password', serverTrust: { identity: presented } }),
        testData.users.list[0].id,
        trustCertificate
      );

      assert.strictEqual(trustCertificate.mock.calls.length, 0);
      assert.strictEqual(engineRepository.updateLogger.mock.calls[0].arguments[0].loki.certificateValidation, 'standard');
    });

    it('should keep the saved validation of Loki when the command does not tell it', async () => {
      engineRepository.get.mock.mockImplementation(() => ({
        ...testData.engine.settings,
        logger: {
          ...testData.engine.settings.logger,
          loki: { ...httpsLoki, certificateValidation: 'trusted', trustedCertificateId: 'saved-certificate-id' }
        }
      }));

      await service.updateEngineLogger(
        { ...testData.engine.loggerCommand, loki: { level: 'info', interval: 60, address: 'https://loki:3100' } },
        testData.users.list[0].id
      );

      const persisted = engineRepository.updateLogger.mock.calls[0].arguments[0];
      assert.strictEqual(persisted.loki.certificateValidation, 'trusted');
      assert.strictEqual(persisted.loki.trustedCertificateId, 'saved-certificate-id');
    });

    it('should reject an https Loki server validated against a certificate not selected or not found', async () => {
      await assert.rejects(
        service.updateEngineLogger(loggerCommand({ certificateValidation: 'trusted', trustedCertificateId: null }), 'userId'),
        new OIBusValidationError('Select the certificate the Loki server is validated against')
      );
      certificateService.getTrustedCertificate.mock.mockImplementation(() => {
        throw new NotFoundError('Certificate "missing" not found');
      });
      await assert.rejects(
        service.updateEngineLogger(loggerCommand({ certificateValidation: 'trusted', trustedCertificateId: 'missing' }), 'userId'),
        new OIBusValidationError('Certificate "missing" not found')
      );
      certificateService.getTrustedCertificate.mock.mockImplementation(() => {
        throw new OIBusValidationError('Certificate "revoked" is revoked');
      });
      await assert.rejects(
        service.updateEngineLogger(loggerCommand({ certificateValidation: 'trusted', trustedCertificateId: 'revoked' }), 'userId'),
        new OIBusValidationError('Certificate "revoked" is revoked')
      );
      assert.strictEqual(engineRepository.updateLogger.mock.calls.length, 0);
    });

    it('should not check the certificate of a Loki server not exported to, or reached without TLS', async () => {
      await service.updateEngineLogger(
        loggerCommand({ level: 'silent', certificateValidation: 'trusted', trustedCertificateId: null }),
        'userId'
      );
      await service.updateEngineLogger(
        loggerCommand({ address: 'http://loki:3100', password: 'password', certificateValidation: 'trusted', trustedCertificateId: null }),
        'userId'
      );

      assert.strictEqual(engineRepository.updateLogger.mock.calls.length, 2);
      assert.strictEqual(certificateService.getTrustedCertificate.mock.calls.length, 0);
    });

    it('should reject the engine settings validating Loki against a certificate not selected', async () => {
      await assert.rejects(
        service.updateEngineSettings(
          {
            ...testData.engine.command,
            logger: {
              ...testData.engine.command.logger,
              loki: { ...httpsLoki, certificateValidation: 'trusted', trustedCertificateId: null }
            }
          },
          'userId'
        ),
        new OIBusValidationError('Select the certificate the Loki server is validated against')
      );
      assert.strictEqual(engineRepository.update.mock.calls.length, 0);
    });

    it('should not test Loki without a valid address', async () => {
      await assert.rejects(
        service.testLoki(loggerCommand({ address: '' })),
        new OIBusValidationError('The address of the Loki server is not set')
      );
      await assert.rejects(
        service.testLoki(loggerCommand({ address: 'loki:3100' })),
        new OIBusValidationError('The address of the Loki server "loki:3100" must start with http:// or https://')
      );
    });

    it('should test the export to a trusted Loki server, with the saved password when none is given', async () => {
      const result = await service.testLoki(
        loggerCommand({ certificateValidation: 'trusted', trustedCertificateId: 'certificate-id' }),
        true
      );

      assert.deepStrictEqual(result, { items: [], serverIdentity: { identity: presented, status: 'trusted' } });
      assert.deepStrictEqual(lokiConnectionExports.toLokiTrust.mock.calls[0].arguments, [
        { address: 'https://loki:3100', certificateValidation: 'trusted', trustedCertificateId: 'certificate-id' },
        certificateService,
        null
      ]);
      assert.deepStrictEqual(lokiConnectionExports.testLokiConnection.mock.calls[0].arguments, [
        { address: 'https://loki:3100', username: 'oibus', password: 'saved-password' },
        { ca: ['PEM'] }
      ]);
    });

    it('should not send the saved password to another Loki server, or as another user', async () => {
      await service.testLoki(loggerCommand({ address: 'https://other-loki:3100' }), true);
      await service.testLoki(loggerCommand({ username: 'someone' }), true);

      assert.strictEqual((lokiConnectionExports.testLokiConnection.mock.calls[0].arguments[0] as { password: unknown }).password, null);
      assert.strictEqual((lokiConnectionExports.testLokiConnection.mock.calls[1].arguments[0] as { password: unknown }).password, null);
    });

    it('should give the identity of a Loki server not trusted, without sending anything to it', async () => {
      lokiTrust.status.mock.mockImplementation(() => 'unknown');

      const result = await service.testLoki(loggerCommand({ password: 'new-password', serverTrust: { identity: presented } }), true);

      assert.deepStrictEqual(result, { items: [], serverIdentity: { identity: presented, status: 'unknown' } });
      // the identity trusted in the form is the one tested
      assert.deepStrictEqual(lokiConnectionExports.toLokiTrust.mock.calls[0].arguments, [
        { address: 'https://loki:3100', certificateValidation: 'standard', trustedCertificateId: null },
        certificateService,
        presented
      ]);
      assert.strictEqual(lokiConnectionExports.testLokiConnection.mock.calls.length, 0);
    });
  });

  describe('Syslog TLS', () => {
    const tlsSyslog = {
      level: 'info' as const,
      host: 'syslog',
      port: 6514,
      protocol: 'tls' as const,
      certificateValidation: 'standard' as const,
      trustedCertificateId: null,
      clientCertificateId: null
    };
    const presented: ServerIdentity = { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa', certificate: 'PEM' } };
    let syslogTrust: Mocked<TlsServerTrust>;
    const loggerCommand = (syslog: Partial<EngineLoggerCommandDTO['syslog']>): EngineLoggerCommandDTO => ({
      ...testData.engine.loggerCommand,
      syslog: { ...tlsSyslog, ...syslog }
    });

    beforeEach(() => {
      syslogTrust = createMock<TlsServerTrust>({
        retrieveServerIdentity: async () => presented,
        status: () => 'trusted',
        tls: () => ({ ca: ['PEM'] })
      });
      syslogConnectionExports.toSyslogTrust = mock.fn(() => syslogTrust);
      syslogConnectionExports.testSyslogConnection = mock.fn(async () => undefined);
      certificateService.getTrustedCertificate.mock.mockImplementation(() => testData.certificates.list[0]);
      certificateService.getKeyPair.mock.mockImplementation(() => ({
        name: 'client',
        certificate: 'CERT',
        certificateChain: 'CHAIN',
        privateKey: 'KEY'
      }));
      engineRepository.get.mock.mockImplementation(() => ({
        ...testData.engine.settings,
        logger: { ...testData.engine.settings.logger, syslog: tlsSyslog }
      }));
    });

    it('should trust the certificate of a syslog server over TLS trusted in the form, and select it', async () => {
      const trustCertificate = mock.fn(() => ({ id: 'trusted-certificate-id' }));

      await service.updateEngineLogger(
        loggerCommand({ serverTrust: { identity: presented } }),
        testData.users.list[0].id,
        trustCertificate
      );

      assert.deepStrictEqual(trustCertificate.mock.calls[0].arguments, [presented, 'Syslog server']);
      const persisted = engineRepository.updateLogger.mock.calls[0].arguments[0];
      assert.strictEqual(persisted.syslog.certificateValidation, 'trusted');
      assert.strictEqual(persisted.syslog.trustedCertificateId, 'trusted-certificate-id');
      assert.deepStrictEqual(certificateService.getTrustedCertificate.mock.calls[0].arguments, ['trusted-certificate-id']);
    });

    it('should trust no certificate for a syslog server over TCP', async () => {
      const trustCertificate = mock.fn(() => ({ id: 'trusted-certificate-id' }));

      await service.updateEngineLogger(
        loggerCommand({ protocol: 'tcp', serverTrust: { identity: presented } }),
        testData.users.list[0].id,
        trustCertificate
      );

      assert.strictEqual(trustCertificate.mock.calls.length, 0);
      assert.strictEqual(engineRepository.updateLogger.mock.calls[0].arguments[0].syslog.certificateValidation, 'standard');
    });

    it('should keep the saved TLS settings of syslog when the command does not tell them', async () => {
      engineRepository.get.mock.mockImplementation(() => ({
        ...testData.engine.settings,
        logger: {
          ...testData.engine.settings.logger,
          syslog: { ...tlsSyslog, certificateValidation: 'trusted', trustedCertificateId: 'saved-id', clientCertificateId: 'client-id' }
        }
      }));

      await service.updateEngineLogger(
        { ...testData.engine.loggerCommand, syslog: { level: 'info', host: 'syslog', port: 6514, protocol: 'tls' } },
        testData.users.list[0].id
      );

      const persisted = engineRepository.updateLogger.mock.calls[0].arguments[0];
      assert.strictEqual(persisted.syslog.certificateValidation, 'trusted');
      assert.strictEqual(persisted.syslog.trustedCertificateId, 'saved-id');
      assert.strictEqual(persisted.syslog.clientCertificateId, 'client-id');
      assert.deepStrictEqual(certificateService.getKeyPair.mock.calls[0].arguments, ['client-id', 'client-authentication']);
    });

    it('should reject a syslog server validated against a certificate not selected or not found', async () => {
      await assert.rejects(
        service.updateEngineLogger(loggerCommand({ certificateValidation: 'trusted', trustedCertificateId: null }), 'userId'),
        new OIBusValidationError('Select the certificate the syslog server is validated against')
      );
      certificateService.getTrustedCertificate.mock.mockImplementation(() => {
        throw new NotFoundError('Certificate "missing" not found');
      });
      await assert.rejects(
        service.updateEngineLogger(loggerCommand({ certificateValidation: 'trusted', trustedCertificateId: 'missing' }), 'userId'),
        new OIBusValidationError('Certificate "missing" not found')
      );
      certificateService.getTrustedCertificate.mock.mockImplementation(() => {
        throw new OIBusValidationError('Certificate "revoked" is revoked');
      });
      await assert.rejects(
        service.updateEngineLogger(loggerCommand({ certificateValidation: 'trusted', trustedCertificateId: 'revoked' }), 'userId'),
        new OIBusValidationError('Certificate "revoked" is revoked')
      );
      assert.strictEqual(engineRepository.updateLogger.mock.calls.length, 0);
    });

    it('should reject a client certificate not found, not usable or without private key', async () => {
      certificateService.getKeyPair.mock.mockImplementation(() => {
        throw new NotFoundError('Certificate "missing" not found');
      });
      await assert.rejects(
        service.updateEngineLogger(loggerCommand({ clientCertificateId: 'missing' }), 'userId'),
        new OIBusValidationError('Certificate "missing" not found')
      );
      certificateService.getKeyPair.mock.mockImplementation(() => {
        throw new OIBusValidationError('Certificate "server" is not meant for authenticating OIBus as a client');
      });
      await assert.rejects(
        service.updateEngineLogger(loggerCommand({ clientCertificateId: 'server' }), 'userId'),
        new OIBusValidationError('Certificate "server" is not meant for authenticating OIBus as a client')
      );
      certificateService.getKeyPair.mock.mockImplementation(() => ({
        name: 'imported',
        certificate: 'CERT',
        certificateChain: null,
        privateKey: ''
      }));
      await assert.rejects(
        service.updateEngineSettings(
          {
            ...testData.engine.command,
            logger: { ...testData.engine.command.logger, syslog: { ...tlsSyslog, clientCertificateId: 'imported' } }
          },
          'userId'
        ),
        new OIBusValidationError('Certificate "imported" has no private key: import its private key to present it')
      );
      assert.strictEqual(engineRepository.updateLogger.mock.calls.length, 0);
      assert.strictEqual(engineRepository.update.mock.calls.length, 0);
    });

    it('should not check the certificates of a syslog server not exported to, or reached without TLS', async () => {
      await service.updateEngineLogger(
        loggerCommand({ level: 'silent', certificateValidation: 'trusted', trustedCertificateId: null, clientCertificateId: 'client' }),
        'userId'
      );
      await service.updateEngineLogger(
        loggerCommand({ protocol: 'udp4', certificateValidation: 'trusted', trustedCertificateId: null, clientCertificateId: 'client' }),
        'userId'
      );

      assert.strictEqual(engineRepository.updateLogger.mock.calls.length, 2);
      assert.strictEqual(certificateService.getTrustedCertificate.mock.calls.length, 0);
      assert.strictEqual(certificateService.getKeyPair.mock.calls.length, 0);
    });

    it('should not test syslog without a host, or over UDP', async () => {
      await assert.rejects(
        service.testSyslog(loggerCommand({ host: '' })),
        new OIBusValidationError('The host of the syslog server is not set')
      );
      await assert.rejects(
        service.testSyslog(loggerCommand({ protocol: 'udp4' })),
        new OIBusValidationError('The export to syslog over UDP cannot be tested: the syslog server answers nothing over UDP')
      );
    });

    it('should test the export to a trusted syslog server over TLS, presenting the client certificate', async () => {
      const result = await service.testSyslog(
        loggerCommand({ certificateValidation: 'trusted', trustedCertificateId: 'certificate-id', clientCertificateId: 'client-id' }),
        true
      );

      assert.deepStrictEqual(result, { items: [], serverIdentity: { identity: presented, status: 'trusted' } });
      assert.deepStrictEqual(syslogConnectionExports.toSyslogTrust.mock.calls[0].arguments, [
        { host: 'syslog', port: 6514, protocol: 'tls', certificateValidation: 'trusted', trustedCertificateId: 'certificate-id' },
        certificateService,
        null
      ]);
      assert.deepStrictEqual(syslogConnectionExports.testSyslogConnection.mock.calls[0].arguments, [
        { host: 'syslog', port: 6514, protocol: 'tls', appName: testData.engine.settings.general.name },
        { ca: ['PEM'] },
        { cert: 'CERT\nCHAIN', key: 'KEY' }
      ]);
    });

    it('should tell when the client certificate has expired, as the syslog server may not', async () => {
      certificateService.list.mock.mockImplementation(() => [
        { ...testData.certificates.list[0], id: 'client-id', name: 'Syslog client', expiry: '2020-01-01T00:00:00.000Z' }
      ]);
      syslogConnectionExports.testSyslogConnection = mock.fn(async () => {
        throw new Error('The syslog server closed the connection');
      });

      await assert.rejects(service.testSyslog(loggerCommand({ clientCertificateId: 'client-id' }), true), {
        message:
          'The syslog server closed the connection. The certificate "Syslog client" that OIBus presents expired on 2020-01-01T00:00:00.000Z: renew it'
      });
    });

    it('should test the export to syslog over TCP, without TLS', async () => {
      syslogTrust.retrieveServerIdentity.mock.mockImplementation(async () => null);

      const result = await service.testSyslog(loggerCommand({ protocol: 'tcp', port: 514, clientCertificateId: 'client-id' }), true);

      assert.deepStrictEqual(result, { items: [] });
      assert.deepStrictEqual(syslogConnectionExports.testSyslogConnection.mock.calls[0].arguments, [
        { host: 'syslog', port: 514, protocol: 'tcp', appName: testData.engine.settings.general.name },
        {},
        null
      ]);
    });

    it('should give the identity of a syslog server not trusted, without sending anything to it', async () => {
      syslogTrust.status.mock.mockImplementation(() => 'unknown');

      const result = await service.testSyslog(loggerCommand({ serverTrust: { identity: presented } }), true);

      assert.deepStrictEqual(result, { items: [], serverIdentity: { identity: presented, status: 'unknown' } });
      assert.deepStrictEqual(syslogConnectionExports.toSyslogTrust.mock.calls[0].arguments, [
        { host: 'syslog', port: 6514, protocol: 'tls', certificateValidation: 'standard', trustedCertificateId: null },
        certificateService,
        presented
      ]);
      assert.strictEqual(syslogConnectionExports.testSyslogConnection.mock.calls.length, 0);
    });
  });

  it('should stop and exit to restart OIBus, once the HTTP answer is sent', () => {
    const stopAndExit = mock.method(service, 'stopAndExit', async () => undefined);

    service.restart();
    assert.strictEqual(stopAndExit.mock.calls.length, 0);
    mock.timers.tick(100);

    assert.strictEqual(stopAndExit.mock.calls.length, 1);
  });

  it('should stop the engine before exiting', async () => {
    const events: Array<string> = [];
    mock.method(process, 'exit', () => {
      events.push('exit');
    });
    engine.stop.mock.mockImplementation(async () => {
      events.push('engine stopped');
    });

    await service.stopAndExit();

    assert.deepStrictEqual(events, ['engine stopped', 'exit']);
  });

  it('should exit even when the engine fails to stop', async () => {
    const exit = mock.method(process, 'exit', () => undefined as never);
    engine.stop.mock.mockImplementation(async () => {
      throw new Error('stop error');
    });

    await service.stopAndExit();

    assert.strictEqual(exit.mock.calls.length, 1);
    assert.ok(logger.error.mock.calls.some(call => call.arguments[0] === 'Error while stopping OIBus: stop error'));
  });

  describe('memory dump', () => {
    const lastFilename = 'oibus-memory-dump-2021-01-02_00-00-00.heapsnapshot'; // FAKE_NOW
    let dataFolder: string;

    beforeEach(() => {
      dataFolder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oibus-memory-dump-')));
      mock.method(process, 'cwd', () => dataFolder);
      Object.assign(heapSnapshotExports, { writeRedactedHeapSnapshot: writeSnapshotFile() });
    });

    afterEach(() => {
      fs.rmSync(dataFolder, { recursive: true, force: true });
    });

    const create = (...names: Array<string>) => names.forEach(name => fs.writeFileSync(path.join(dataFolder, name), 'old'));
    const dumpOf = (date: string) => `oibus-memory-dump-${date}.heapsnapshot`;

    it('should write the dump in the data folder', async () => {
      assert.deepStrictEqual(await service.dumpMemory(), { filename: lastFilename });
      assert.deepStrictEqual(
        heapSnapshotExports.writeRedactedHeapSnapshot.mock.calls.map(call => call.arguments),
        [[path.join(dataFolder, lastFilename)]]
      );
      assert.deepStrictEqual(fs.readdirSync(dataFolder), [lastFilename]);
      assert.strictEqual(logger.warn.mock.calls.length, 1);
      assert.strictEqual(logger.info.mock.calls.length, 1);
    });

    it('should write one dump at a time', async () => {
      const dumps = await Promise.all([service.dumpMemory(), service.dumpMemory()]);
      assert.deepStrictEqual(dumps, [{ filename: lastFilename }, { filename: lastFilename }]);
      assert.strictEqual(heapSnapshotExports.writeRedactedHeapSnapshot.mock.calls.length, 1);

      await service.dumpMemory();
      assert.strictEqual(heapSnapshotExports.writeRedactedHeapSnapshot.mock.calls.length, 2);
    });

    it('should keep the old dumps when a dump fails, and be able to write another one', async () => {
      const old = [dumpOf('2020-12-28_10-00-00'), dumpOf('2020-12-29_10-00-00'), dumpOf('2020-12-30_10-00-00')];
      create(...old);
      heapSnapshotExports.writeRedactedHeapSnapshot.mock.mockImplementationOnce(async () => {
        throw new Error('no space left');
      });
      await assert.rejects(service.dumpMemory(), { message: 'no space left' });
      assert.deepStrictEqual(fs.readdirSync(dataFolder).sort(), old);
      assert.deepStrictEqual(await service.dumpMemory(), { filename: lastFilename });
    });

    it('should remove at startup the dumps which are not complete, and never another file', async () => {
      const partial = dumpOf('2020-12-31_10-00-00').replace('.heapsnapshot', '.partial.heapsnapshot');
      const kept = [dumpOf('2020-12-30_10-00-00'), 'user.partial.heapsnapshot'];
      create(...kept, partial);

      await service.start();

      assert.deepStrictEqual(fs.readdirSync(dataFolder).sort(), kept);
      assert.ok(logger.info.mock.calls.some(call => call.arguments[0] === `Incomplete memory dump "${partial}" removed`));
      await service.stop();
    });

    it('should start even when the dumps which are not complete cannot be removed', async () => {
      create(dumpOf('2020-12-31_10-00-00').replace('.heapsnapshot', '.partial.heapsnapshot'));
      const rmSync = mock.method(fs, 'rmSync', () => {
        throw new Error('file in use');
      });
      try {
        await service.start();
      } finally {
        rmSync.mock.restore();
      }
      assert.ok(logger.error.mock.calls.some(call => call.arguments[0] === 'Could not remove the incomplete memory dumps: file in use'));
      assert.strictEqual(engine.start.mock.calls.length, 1);
      await service.stop();
    });

    it('should keep the last three dumps, and never remove another file', async () => {
      const kept = [
        dumpOf('2020-12-30_10-00-00'),
        dumpOf('2020-12-31_10-00-00'),
        `copy-${dumpOf('2019-01-01_10-00-00')}`,
        `${dumpOf('2019-01-01_10-00-00')}.zip`,
        'oibus-memory-dump-before-upgrade.heapsnapshot',
        'Heap.20190101.100000.1.0.001.heapsnapshot',
        'oibus.db'
      ];
      create(...kept, dumpOf('2020-12-29_10-00-00'), dumpOf('2020-01-01_10-00-00'));
      fs.mkdirSync(path.join(dataFolder, dumpOf('2018-01-01_10-00-00')));

      await service.dumpMemory();

      assert.deepStrictEqual(fs.readdirSync(dataFolder).sort(), [...kept, lastFilename, dumpOf('2018-01-01_10-00-00')].sort());
    });

    it('should keep the dump just written when the clock was set back', async () => {
      create(dumpOf('2030-01-01_10-00-00'), dumpOf('2030-01-02_10-00-00'), dumpOf('2030-01-03_10-00-00'));
      await service.dumpMemory();
      assert.deepStrictEqual(fs.readdirSync(dataFolder).sort(), [
        lastFilename,
        dumpOf('2030-01-02_10-00-00'),
        dumpOf('2030-01-03_10-00-00')
      ]);
    });

    it('should return the dump even when the old ones cannot be removed', async () => {
      create(dumpOf('2020-12-29_10-00-00'), dumpOf('2020-12-30_10-00-00'), dumpOf('2020-12-31_10-00-00'));
      const rmSync = mock.method(fs, 'rmSync', () => {
        throw new Error('file in use');
      });
      try {
        assert.deepStrictEqual(await service.dumpMemory(), { filename: lastFilename });
      } finally {
        rmSync.mock.restore();
      }
      assert.deepStrictEqual(
        logger.error.mock.calls.map(call => call.arguments),
        [['Could not remove the old memory dumps: file in use']]
      );
    });
  });

  it('should log health signal', async () => {
    northService.list.mock.mockImplementation(() => []);
    southService.list.mock.mockImplementation(() => []);
    historyQueryService.list.mock.mockImplementation(() => []);
    await service.start();
    assert.strictEqual(logger.info.mock.calls.length, 3); // starting, health info, started

    service.logHealthSignal();
    assert.strictEqual(logger.info.mock.calls.length, 4);

    mock.timers.tick(1_800_000);
    assert.strictEqual(logger.info.mock.calls.length, 5);
  });

  it('should check the expiry of the certificates when it starts, then every day, until it stops', async () => {
    northService.list.mock.mockImplementation(() => []);
    southService.list.mock.mockImplementation(() => []);
    historyQueryService.list.mock.mockImplementation(() => []);
    await service.start();
    assert.strictEqual(certificateService.logCertificatesToRenew.mock.calls.length, 1);

    // a failure does not stop OIBus
    certificateService.logCertificatesToRenew.mock.mockImplementation(() => {
      throw new Error('database locked');
    });
    mock.timers.tick(86_400_000);
    assert.strictEqual(certificateService.logCertificatesToRenew.mock.calls.length, 2);
    assert.deepStrictEqual(logger.error.mock.calls.at(-1)!.arguments, ['Could not check the expiry of the certificates: database locked']);

    await service.stop();
    mock.timers.tick(86_400_000);
    assert.strictEqual(certificateService.logCertificatesToRenew.mock.calls.length, 2);
  });

  it('should update and reset metrics', async () => {
    let memCallCount = 0;
    mock.method(
      process,
      'memoryUsage',
      mock.fn(() => {
        memCallCount++;
        if (memCallCount === 1) return { rss: 5, heapTotal: 5, heapUsed: 5, external: 5, arrayBuffers: 5 };
        if (memCallCount === 2) return { rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 };
        if (memCallCount === 3) return { rss: 10, heapTotal: 10, heapUsed: 10, external: 10, arrayBuffers: 10 };
        return { rss: 5, heapTotal: 5, heapUsed: 5, external: 5, arrayBuffers: 5 };
      })
    );

    northService.list.mock.mockImplementation(() => []);
    southService.list.mock.mockImplementation(() => []);
    historyQueryService.list.mock.mockImplementation(() => []);
    await service.start();

    // start() persists a freshly reset metricsStart, so the pre-tick call count is 1, not 0
    assert.strictEqual(engineMetricsRepository.updateMetrics.mock.calls.length, 1);
    mock.timers.tick(5000);
    mock.timers.tick(5000);
    mock.timers.tick(5000);
    mock.timers.tick(5000);

    assert.strictEqual(engineMetricsRepository.updateMetrics.mock.calls.length, 5);
    assert.deepStrictEqual(engineMetricsRepository.updateMetrics.mock.calls[4].arguments[1], {
      metricsStart: testData.constants.dates.FAKE_NOW,
      processCpuUsageInstant: 0,
      processCpuUsageAverage: 0.0000002,
      processUptime: 10000000,
      freeMemory: 2_000_000,
      totalMemory: 16_000_000,
      minRss: 0,
      currentRss: 5,
      maxRss: 10,
      minHeapTotal: 0,
      currentHeapTotal: 5,
      maxHeapTotal: 10,
      minHeapUsed: 0,
      currentHeapUsed: 5,
      maxHeapUsed: 10,
      minExternal: 0,
      currentExternal: 5,
      maxExternal: 10,
      minArrayBuffers: 0,
      currentArrayBuffers: 5,
      maxArrayBuffers: 10
    });

    const updateEngineMetrics = mock.fn();
    priv().updateEngineMetrics = updateEngineMetrics;

    service.resetEngineMetrics();
    assert.strictEqual(engineMetricsRepository.removeMetrics.mock.calls.length, 1);
    assert.deepStrictEqual(engineMetricsRepository.removeMetrics.mock.calls[0].arguments, [testData.engine.settings.id]);
    assert.strictEqual(engineMetricsRepository.initMetrics.mock.calls.length, 2); // once in start(), once in resetEngineMetrics()
    assert.strictEqual(updateEngineMetrics.mock.calls.length, 1);
  });

  it('should get engine metrics', () => {
    assert.deepStrictEqual(service.getEngineMetrics(), testData.engine.metrics);
  });

  it('should get home metrics', () => {
    const northMetrics = { [testData.north.list[0].id]: testData.north.metrics };
    const southMetrics = { [testData.south.list[0].id]: testData.south.metrics };
    engine.getAllNorthMetrics.mock.mockImplementation(() => northMetrics);
    engine.getAllSouthMetrics.mock.mockImplementation(() => southMetrics);

    assert.deepStrictEqual(service.getHomeMetrics(), { norths: northMetrics, engine: testData.engine.metrics, souths: southMetrics });
  });

  describe('getSecurityWarnings', () => {
    const certificate = testData.certificates.list[0];
    const selfSignedHttps = (certificateId: string): ServedProtocol => ({ protocol: 'https', certificateId, selfSigned: true });

    const withLoki = (loki: Partial<EngineSettings['logger']['loki']>): EngineSettings => ({
      ...testData.engine.settings,
      logger: { ...testData.engine.settings.logger, loki: { ...testData.engine.settings.logger.loki, ...loki } }
    });

    beforeEach(() => {
      certificateService.findEntry.mock.mockImplementation(id => testData.certificates.list.find(item => item.id === id) ?? null);
      // the test data export the logs to Loki with a password on an http:// address
      engineRepository.get.mock.mockImplementation(() => withLoki({ address: 'https://loki:3100' }));
      southService.list.mock.mockImplementation(() => []);
      northService.list.mock.mockImplementation(() => []);
      historyQueryService.list.mock.mockImplementation(() => []);
    });

    it('should not warn while the servers do not listen, or serve HTTPS with certificates issued by a certification authority', () => {
      assert.deepStrictEqual(service.getSecurityWarnings('userId'), []);

      service.recordWebServerServed({ protocol: 'https', certificateId: certificate.id, selfSigned: false });
      MockProxyServer.lastInstance.served = { protocol: 'https', certificateId: certificate.id, selfSigned: false };
      assert.deepStrictEqual(service.getSecurityWarnings('userId'), []);
      // read from what the servers recorded at their start: no private key is loaded
      assert.strictEqual(certificateService.getKeyPair.mock.calls.length, 0);
    });

    it('should warn while the web server and the proxy server serve HTTP', () => {
      service.recordWebServerServed({ protocol: 'http' });
      MockProxyServer.lastInstance.served = { protocol: 'http' };

      assert.deepStrictEqual(service.getSecurityWarnings('userId'), [
        { warning: 'web-server-http', certificateId: null, certificateName: null, connector: null, ignored: false },
        { warning: 'proxy-server-http', certificateId: null, certificateName: null, connector: null, ignored: false }
      ]);
      assert.deepStrictEqual(userService.findIgnoredWarnings.mock.calls[0].arguments, ['userId']);
    });

    it('should warn while the servers serve HTTPS with a self-signed certificate, named after the store', () => {
      service.recordWebServerServed(selfSignedHttps(certificate.id));
      // deleted from the store since the proxy server loaded it
      MockProxyServer.lastInstance.served = selfSignedHttps('deleted');

      assert.deepStrictEqual(service.getSecurityWarnings('userId'), [
        {
          warning: 'web-server-self-signed',
          certificateId: certificate.id,
          certificateName: certificate.name,
          connector: null,
          ignored: false
        },
        { warning: 'proxy-server-self-signed', certificateId: 'deleted', certificateName: 'deleted', connector: null, ignored: false }
      ]);
    });

    it('should warn while OIBus talks to OIAnalytics on an http:// host, once it registers', () => {
      for (const [status, host, warned] of [
        ['NOT_REGISTERED', 'http://oianalytics', false],
        ['PENDING', 'http://oianalytics', true],
        ['REGISTERED', 'HTTP://oianalytics', true],
        ['REGISTERED', 'https://oianalytics', false]
      ] as const) {
        oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementation(() => ({
          ...testData.oIAnalytics.registration.completed,
          status,
          host
        }));

        assert.deepStrictEqual(
          service.getSecurityWarnings('userId'),
          warned ? [{ warning: 'oianalytics-http', certificateId: null, certificateName: null, connector: null, ignored: false }] : [],
          `${status} on ${host}`
        );
      }
    });

    it('should warn while the logs are exported to Loki with credentials on an http:// address', () => {
      for (const [loki, warned] of [
        [{ address: 'http://loki:3100', username: 'user', password: '' }, true],
        [{ address: 'http://loki:3100', username: '', password: 'encrypted' }, true],
        [{ address: 'http://loki:3100', username: '', password: '' }, false],
        [{ address: 'http://loki:3100', username: 'user', level: 'silent' as const }, false],
        [{ address: 'https://loki:3100', username: 'user' }, false],
        [{ address: '', username: 'user' }, false]
      ] as const) {
        engineRepository.get.mock.mockImplementation(() => withLoki(loki));

        assert.deepStrictEqual(
          service.getSecurityWarnings('userId'),
          warned ? [{ warning: 'loki-http', certificateId: null, certificateName: null, connector: null, ignored: false }] : [],
          JSON.stringify(loki)
        );
      }
    });

    it('should no longer warn once the web server stopped', () => {
      service.recordWebServerServed({ protocol: 'http' });
      service.recordWebServerServed(null);

      assert.deepStrictEqual(service.getSecurityWarnings('userId'), []);
    });

    it('should tell the warnings the user ignores, a self-signed warning for its certificate only', () => {
      service.recordWebServerServed(selfSignedHttps(certificate.id));
      MockProxyServer.lastInstance.served = selfSignedHttps(testData.certificates.list[1].id);
      userService.findIgnoredWarnings.mock.mockImplementation(() => [
        { warning: 'web-server-self-signed', reference: certificate.id, ignoredAt: testData.constants.dates.DATE_1 },
        { warning: 'proxy-server-self-signed', reference: 'previous', ignoredAt: testData.constants.dates.DATE_1 },
        { warning: 'web-server-http', reference: null, ignoredAt: testData.constants.dates.DATE_1 }
      ]);

      assert.deepStrictEqual(
        service.getSecurityWarnings('userId').map(({ warning, ignored }) => ({ warning, ignored })),
        [
          { warning: 'web-server-self-signed', ignored: true },
          { warning: 'proxy-server-self-signed', ignored: false }
        ]
      );
    });

    it('should ignore a current warning only', () => {
      service.recordWebServerServed(selfSignedHttps(certificate.id));
      const command = { warning: 'web-server-self-signed' as const, certificateId: certificate.id };

      service.ignoreSecurityWarning('userId', command);
      assert.deepStrictEqual(userService.ignoreWarning.mock.calls[0].arguments, ['userId', command]);

      // another certificate, or a warning the engine does not have
      for (const other of [
        { ...command, certificateId: 'other' },
        { warning: 'web-server-http' as const, certificateId: null }
      ]) {
        assert.throws(
          () => service.ignoreSecurityWarning('userId', other),
          new OIBusValidationError(`No security warning "${other.warning}" to ignore`)
        );
      }
      assert.strictEqual(userService.ignoreWarning.mock.calls.length, 1);
    });

    describe('of the connectors', () => {
      const [, , opcuaSouth] = testData.south.list;
      const [north] = testData.north.list;
      const [historyQuery, otherHistoryQuery] = testData.historyQueries.listLight;
      const opcuaSettings = (
        securityMode: NorthOPCUASettings['securityMode'],
        securityPolicy: NorthOPCUASettings['securityPolicy'],
        certificateId: string | null = 'certificateId'
      ): NorthOPCUASettings => ({
        url: 'opc.tcp://localhost:4840',
        keepSessionAlive: false,
        connectionTimeout: 15000,
        writeTimeout: 15000,
        retryInterval: 10000,
        securityMode,
        securityPolicy,
        certificateId,
        authentication: { type: 'none' }
      });

      beforeEach(() => {
        southService.list.mock.mockImplementation(() =>
          testData.south.list.map(entity => ({ ...entity, enabled: entity.id !== 'southId1', itemCount: 0, enabledItemCount: 0 }))
        );
        southService.findSettings.mock.mockImplementation(id => testData.south.list.find(entity => entity.id === id)!.settings);
        northService.list.mock.mockImplementation(() => [
          { ...north, type: 'opcua' as const, enabled: true },
          { ...north, id: 'disabledNorth', type: 'opcua' as const, enabled: false }
        ]);
        northService.findSettings.mock.mockImplementation(() => opcuaSettings('sign-and-encrypt', 'basic128-rsa15'));
        historyQueryService.list.mock.mockImplementation(() => [
          { ...historyQuery, status: 'RUNNING' as const, southType: 'opcua' as const, northType: 'opcua' as const },
          { ...otherHistoryQuery, status: 'PAUSED' as const, southType: 'opcua' as const }
        ]);
        historyQueryService.findSettings.mock.mockImplementation(() => ({
          southSettings: {
            ...(opcuaSouth.settings as SouthOPCUASettings),
            securityMode: 'sign',
            securityPolicy: 'basic256-sha256',
            certificateId: 'certificateId'
          },
          northSettings: opcuaSettings('sign', 'basic256')
        }));
      });

      it('should warn about the OPC UA connectors in security mode None or with a deprecated policy, enabled or running', () => {
        assert.deepStrictEqual(service.getSecurityWarnings('userId'), [
          {
            warning: 'opcua-security-none',
            certificateId: null,
            certificateName: null,
            connector: { type: 'south', id: opcuaSouth.id, name: opcuaSouth.name, side: null },
            ignored: false
          },
          {
            warning: 'opcua-deprecated-policy',
            certificateId: null,
            certificateName: null,
            connector: { type: 'north', id: north.id, name: north.name, side: null },
            ignored: false
          },
          {
            warning: 'opcua-deprecated-policy',
            certificateId: null,
            certificateName: null,
            connector: { type: 'history-query', id: historyQuery.id, name: historyQuery.name, side: 'north' },
            ignored: false
          }
        ]);
        // only the settings of the OPC UA connectors are read (not their items), and those of a history query once
        assert.deepStrictEqual(
          southService.findSettings.mock.calls.map(call => call.arguments[0]),
          [opcuaSouth.id]
        );
        assert.deepStrictEqual(
          northService.findSettings.mock.calls.map(call => call.arguments[0]),
          [north.id]
        );
        assert.deepStrictEqual(
          historyQueryService.findSettings.mock.calls.map(call => call.arguments[0]),
          [historyQuery.id]
        );
        assert.strictEqual(southService.findById.mock.calls.length, 0);
        assert.strictEqual(northService.findById.mock.calls.length, 0);
        assert.strictEqual(historyQueryService.findById.mock.calls.length, 0);
      });

      it('should warn about the OPC UA connectors in a Sign mode without certificate to present, enabled or running', () => {
        northService.findSettings.mock.mockImplementation(() => opcuaSettings('sign-and-encrypt', 'basic256-sha256', null));
        historyQueryService.findSettings.mock.mockImplementation(() => ({
          southSettings: {
            ...(opcuaSouth.settings as SouthOPCUASettings),
            securityMode: 'sign',
            securityPolicy: 'basic256',
            certificateId: null
          },
          northSettings: opcuaSettings('sign', 'basic256-sha256')
        }));

        assert.deepStrictEqual(
          service.getSecurityWarnings('userId').map(({ warning, connector }) => ({ warning, connector })),
          [
            { warning: 'opcua-security-none', connector: { type: 'south', id: opcuaSouth.id, name: opcuaSouth.name, side: null } },
            { warning: 'opcua-certificate-missing', connector: { type: 'north', id: north.id, name: north.name, side: null } },
            {
              warning: 'opcua-deprecated-policy',
              connector: { type: 'history-query', id: historyQuery.id, name: historyQuery.name, side: 'south' }
            },
            {
              warning: 'opcua-certificate-missing',
              connector: { type: 'history-query', id: historyQuery.id, name: historyQuery.name, side: 'south' }
            }
          ]
        );

        userService.findIgnoredWarnings.mock.mockImplementation(() => [
          { warning: 'opcua-certificate-missing', reference: north.id, ignoredAt: testData.constants.dates.DATE_1 }
        ]);
        const command = {
          warning: 'opcua-certificate-missing' as const,
          certificateId: null,
          connector: { type: 'north' as const, id: north.id, side: null }
        };
        assert.deepStrictEqual(
          service
            .getSecurityWarnings('userId')
            .filter(warning => warning.ignored)
            .map(({ warning, connector }) => ({ warning, id: connector?.id })),
          [{ warning: 'opcua-certificate-missing', id: north.id }]
        );
        service.ignoreSecurityWarning('userId', command);
        assert.deepStrictEqual(userService.ignoreWarning.mock.calls[0].arguments, ['userId', command]);
      });

      it('should warn about the OPC UA connectors authenticating the user with a certificate they do not select', () => {
        northService.findSettings.mock.mockImplementation(() => ({
          ...opcuaSettings('sign-and-encrypt', 'basic256-sha256'),
          authentication: { type: 'cert', certificateId: null }
        }));
        historyQueryService.findSettings.mock.mockImplementation(() => ({
          southSettings: {
            ...(opcuaSouth.settings as SouthOPCUASettings),
            securityMode: 'sign',
            securityPolicy: 'basic256-sha256',
            certificateId: 'certificateId',
            authentication: { type: 'cert' }
          },
          northSettings: {
            ...opcuaSettings('sign', 'basic256-sha256'),
            authentication: { type: 'cert', certificateId: 'userCertificateId' }
          }
        }));

        assert.deepStrictEqual(
          service.getSecurityWarnings('userId').map(({ warning, connector }) => ({ warning, connector })),
          [
            { warning: 'opcua-security-none', connector: { type: 'south', id: opcuaSouth.id, name: opcuaSouth.name, side: null } },
            { warning: 'opcua-user-certificate-missing', connector: { type: 'north', id: north.id, name: north.name, side: null } },
            {
              warning: 'opcua-user-certificate-missing',
              connector: { type: 'history-query', id: historyQuery.id, name: historyQuery.name, side: 'south' }
            }
          ]
        );
      });

      it('should warn about the connectors sending their credentials without TLS, enabled or running', () => {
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
        const rest: NorthRESTSettings = {
          host: 'http://api',
          certificateValidation: 'standard',
          method: 'POST',
          endpoint: '/data',
          timeout: 30,
          sendAs: 'body',
          successCode: 200,
          authentication: { type: 'bearer', token: 'encrypted' },
          proxy: { enabled: false },
          queryParams: [],
          headers: [],
          test: { testMethod: 'GET', testEndpoint: '/', testSuccessCode: 200 }
        };
        const influxDB: SouthInfluxDBSettings = {
          connectionSettings: {
            version: '1',
            certificateValidation: 'standard',
            protocol: 'http',
            host: 'influx',
            port: 8086,
            username: 'user',
            password: ''
          },
          maxParallelRun: 1
        };
        southService.list.mock.mockImplementation(() => [
          { ...opcuaSouth, type: 'mqtt' as const, enabled: true, itemCount: 0, enabledItemCount: 0 },
          { ...opcuaSouth, id: 'tlsSouth', type: 'mqtt' as const, enabled: true, itemCount: 0, enabledItemCount: 0 },
          // never read: a type not checked
          { ...opcuaSouth, id: 'modbusSouth', type: 'modbus' as const, enabled: true, itemCount: 0, enabledItemCount: 0 }
        ]);
        southService.findSettings.mock.mockImplementation(id => (id === 'tlsSouth' ? { ...mqtt, url: 'mqtts://broker:8883' } : mqtt));
        northService.list.mock.mockImplementation(() => [{ ...north, type: 'rest' as const, enabled: true }]);
        northService.findSettings.mock.mockImplementation(() => rest);
        historyQueryService.list.mock.mockImplementation(() => [
          { ...historyQuery, status: 'RUNNING' as const, southType: 'influxdb' as const, northType: 'rest' as const }
        ]);
        historyQueryService.findSettings.mock.mockImplementation(() => ({
          southSettings: influxDB,
          northSettings: { ...rest, host: 'https://api' }
        }));

        assert.deepStrictEqual(
          service.getSecurityWarnings('userId').map(({ warning, connector }) => ({ warning, connector })),
          [
            { warning: 'clear-text-credentials', connector: { type: 'south', id: opcuaSouth.id, name: opcuaSouth.name, side: null } },
            { warning: 'clear-text-credentials', connector: { type: 'north', id: north.id, name: north.name, side: null } },
            {
              warning: 'clear-text-credentials',
              connector: { type: 'history-query', id: historyQuery.id, name: historyQuery.name, side: 'south' }
            }
          ]
        );
        assert.deepStrictEqual(
          southService.findSettings.mock.calls.map(call => call.arguments[0]),
          [opcuaSouth.id, 'tlsSouth']
        );
      });

      it('should warn about the MQTT connectors authenticating with a certificate they do not select', () => {
        const mqtt: SouthMQTTSettings = {
          url: 'mqtts://broker:8883',
          qos: '1',
          authentication: { type: 'cert', certificateId: null as unknown as string },
          certificateValidation: 'standard',
          reconnectPeriod: 1000,
          connectTimeout: 1000,
          maxNumberOfMessages: 1000,
          flushMessageTimeout: 1000
        };
        southService.list.mock.mockImplementation(() => [
          { ...opcuaSouth, type: 'mqtt' as const, enabled: true, itemCount: 0, enabledItemCount: 0 },
          { ...opcuaSouth, id: 'selecting', type: 'mqtt' as const, enabled: true, itemCount: 0, enabledItemCount: 0 }
        ]);
        southService.findSettings.mock.mockImplementation(id =>
          id === 'selecting' ? { ...mqtt, authentication: { type: 'cert' as const, certificateId: 'certificateId' } } : mqtt
        );
        northService.list.mock.mockImplementation(() => [{ ...north, type: 'mqtt' as const, enabled: true }]);
        northService.findSettings.mock.mockImplementation(() => mqtt);
        historyQueryService.list.mock.mockImplementation(() => []);

        assert.deepStrictEqual(
          service.getSecurityWarnings('userId').map(({ warning, connector }) => ({ warning, connector })),
          [
            { warning: 'client-certificate-missing', connector: { type: 'south', id: opcuaSouth.id, name: opcuaSouth.name, side: null } },
            { warning: 'client-certificate-missing', connector: { type: 'north', id: north.id, name: north.name, side: null } }
          ]
        );
      });

      it('should warn about the MongoDB, ODBC and OLE DB connectors whose connection string weakens TLS', () => {
        const odbc: SouthODBCSettings = {
          connectionString: 'Driver={ODBC Driver 18 for SQL Server};Server=sql;TrustServerCertificate=yes',
          connectionTimeout: 1000,
          password: null,
          maxParallelRun: 1
        };
        southService.list.mock.mockImplementation(() => [
          { ...opcuaSouth, type: 'odbc' as const, enabled: true, itemCount: 0, enabledItemCount: 0 },
          { ...opcuaSouth, id: 'secure', type: 'odbc' as const, enabled: true, itemCount: 0, enabledItemCount: 0 },
          { ...opcuaSouth, id: 'mongodb', type: 'mongodb' as const, enabled: true, itemCount: 0, enabledItemCount: 0 }
        ]);
        southService.findSettings.mock.mockImplementation(id => {
          switch (id) {
            case 'secure':
              return { ...odbc, connectionString: 'Driver={ODBC Driver 18 for SQL Server};Server=sql;Encrypt=strict' };
            case 'mongodb':
              return { connectionString: 'mongodb://host/?tls=true', connectionTimeout: 1000, username: null, password: null };
            default:
              return odbc;
          }
        });
        northService.list.mock.mockImplementation(() => []);
        historyQueryService.list.mock.mockImplementation(() => [
          { ...historyQuery, status: 'RUNNING' as const, southType: 'oledb' as const, northType: 'console' as const }
        ]);
        historyQueryService.findSettings.mock.mockImplementation(() => ({
          southSettings: { ...odbc, connectionString: 'Provider=MSOLEDBSQL;Use Encryption for Data=Optional' },
          northSettings: { verbose: false }
        }));

        assert.deepStrictEqual(
          service.getSecurityWarnings('userId').map(({ warning, connector }) => ({ warning, connector })),
          [
            {
              warning: 'connection-string-weakens-tls',
              connector: { type: 'south', id: opcuaSouth.id, name: opcuaSouth.name, side: null }
            },
            {
              warning: 'connection-string-weakens-tls',
              connector: { type: 'history-query', id: historyQuery.id, name: historyQuery.name, side: 'south' }
            }
          ]
        );
      });

      it('should not warn about a connector deleted while the warnings are read', () => {
        southService.findSettings.mock.mockImplementation(() => null);
        northService.findSettings.mock.mockImplementation(() => null);
        historyQueryService.findSettings.mock.mockImplementation(() => null);
        assert.deepStrictEqual(service.getSecurityWarnings('userId'), []);
        assert.strictEqual(historyQueryService.findSettings.mock.calls.length, 1);
      });

      it('should tell and ignore the warnings of a connector for this connector only', () => {
        userService.findIgnoredWarnings.mock.mockImplementation(() => [
          { warning: 'opcua-security-none', reference: opcuaSouth.id, ignoredAt: testData.constants.dates.DATE_1 },
          {
            warning: 'opcua-deprecated-policy',
            reference: `${historyQuery.id}:south`,
            ignoredAt: testData.constants.dates.DATE_1
          }
        ]);
        assert.deepStrictEqual(
          service.getSecurityWarnings('userId').map(({ warning, connector, ignored }) => ({ warning, type: connector?.type, ignored })),
          [
            { warning: 'opcua-security-none', type: 'south', ignored: true },
            { warning: 'opcua-deprecated-policy', type: 'north', ignored: false },
            { warning: 'opcua-deprecated-policy', type: 'history-query', ignored: false }
          ]
        );

        const command = {
          warning: 'opcua-deprecated-policy' as const,
          certificateId: null,
          connector: { type: 'history-query' as const, id: historyQuery.id, side: 'north' as const }
        };
        service.ignoreSecurityWarning('userId', command);
        assert.deepStrictEqual(userService.ignoreWarning.mock.calls[0].arguments, ['userId', command]);
        assert.throws(
          () => service.ignoreSecurityWarning('userId', { ...command, connector: { ...command.connector, side: 'south' } }),
          new OIBusValidationError('No security warning "opcua-deprecated-policy" to ignore')
        );
      });
    });
  });

  it('should list what refuses its server until its identity is reviewed', () => {
    const identity: ServerIdentity = { type: 'ssh-host-key', fingerprint: 'SHA256:abc', details: { keyType: 'ssh-ed25519' } };
    const pendingOf = (status: PresentedServerIdentity['status']): PresentedServerIdentity => ({ identity, status });
    const [south, otherSouth] = testData.south.list;
    const [north, otherNorth] = testData.north.list;
    const [historyQuery, otherHistoryQuery] = testData.historyQueries.listLight;
    southService.list.mock.mockImplementation(() =>
      [south, otherSouth].map(entity => ({ ...entity, enabled: true, itemCount: 0, enabledItemCount: 0 }))
    );
    northService.list.mock.mockImplementation(() => [north, otherNorth].map(entity => ({ ...entity, enabled: true })));
    historyQueryService.list.mock.mockImplementation(() =>
      [historyQuery, otherHistoryQuery].map(entity => ({ ...entity, status: 'RUNNING' as const }))
    );
    engine.getSouth.mock.mockImplementation(id => {
      if (id !== south.id) {
        throw new Error('not in the engine');
      }
      return {
        south: createMock<SouthConnector<SouthSettings, SouthItemSettings>>({ getPendingServerIdentity: () => pendingOf('unknown') }),
        metrics: createMock<SouthConnectorMetricsService>()
      };
    });
    engine.getNorth.mock.mockImplementation(id => ({
      north: createMock<NorthConnector<NorthSettings>>({
        getPendingServerIdentity: () => (id === otherNorth.id ? pendingOf('changed') : null)
      }),
      metrics: createMock<NorthConnectorMetricsService>()
    }));
    engine.getHistoryQuery.mock.mockImplementation(id => {
      if (id !== historyQuery.id) {
        throw new Error('not in the engine');
      }
      return {
        historyQuery: createMock<HistoryQuery>({
          getServerIdentityVerifier: side =>
            createMock<ServerIdentityVerifier>({ pendingIdentity: side === 'north' ? pendingOf('unknown') : pendingOf('trusted') })
        }),
        metrics: createMock<HistoryQueryMetricsService>()
      };
    });
    Object.assign(oIAnalyticsRegistrationService, { pendingServerIdentity: pendingOf('changed') });

    assert.deepStrictEqual(service.getServerIdentityReviews(), [
      { type: 'south', id: south.id, name: south.name, side: null, status: 'unknown' },
      { type: 'north', id: otherNorth.id, name: otherNorth.name, side: null, status: 'changed' },
      { type: 'history-query', id: historyQuery.id, name: historyQuery.name, side: 'north', status: 'unknown' },
      { type: 'registration', id: null, name: null, side: null, status: 'changed' }
    ]);
  });

  it('should not list the stopped connectors and history queries, whose page shows no identity refused', () => {
    const [south] = testData.south.list;
    const [north] = testData.north.list;
    const [historyQuery] = testData.historyQueries.listLight;
    southService.list.mock.mockImplementation(() => [{ ...south, enabled: false, itemCount: 0, enabledItemCount: 0 }]);
    northService.list.mock.mockImplementation(() => [{ ...north, enabled: false }]);
    historyQueryService.list.mock.mockImplementation(() => [{ ...historyQuery, status: 'FINISHED' as const }]);
    Object.assign(oIAnalyticsRegistrationService, { pendingServerIdentity: null });

    assert.deepStrictEqual(service.getServerIdentityReviews(), []);
    assert.strictEqual(engine.getSouth.mock.callCount(), 0);
    assert.strictEqual(engine.getNorth.mock.callCount(), 0);
    assert.strictEqual(engine.getHistoryQuery.mock.callCount(), 0);
  });

  it('should list nothing to review when every server is trusted', () => {
    southService.list.mock.mockImplementation(() => []);
    northService.list.mock.mockImplementation(() => []);
    historyQueryService.list.mock.mockImplementation(() => []);
    Object.assign(oIAnalyticsRegistrationService, { pendingServerIdentity: null });

    assert.deepStrictEqual(service.getServerIdentityReviews(), []);
  });

  it('should give the data flow of every north, one link per source with the enabled items taken', () => {
    const [north, disabledNorth] = testData.north.list;
    const [southA, southB] = testData.south.list;
    const itemOf = (id: string, enabled = true) => ({ ...southA.items[0], id, name: id, enabled });
    const light = (item: ReturnType<typeof itemOf>) => ({
      id: item.id,
      name: item.name,
      enabled: item.enabled,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    });
    const southAItems = [itemOf('a1'), itemOf('a2'), itemOf('a3', false), itemOf('a4')];
    const southBItems = [itemOf('b1'), itemOf('b2'), itemOf('b3')];
    const southLight = (south: typeof southA) => ({ ...light(itemOf(south.id)), type: south.type, description: '' });
    const custom = testData.transformers.list[0];
    const iso: Transformer = { id: 'iso', type: 'standard', functionName: 'iso', inputType: 'record-list', outputType: 'record-list' };
    const group: SouthItemGroupEntity = {
      ...light(itemOf('groupId')),
      southId: southB.id,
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
      items: [light(southBItems[0]), light(southBItems[1])]
    };
    const transformersOf: NorthConnectorEntity<NorthSettings>['transformers'] = [
      // south A: a1 by its item, and every item but a2 by the south
      { id: 'nt1', transformer: custom, options: {}, source: { type: 'south', south: southLight(southA), items: [light(southAItems[0])] } },
      {
        id: 'nt2',
        transformer: iso,
        options: {},
        source: { type: 'south', south: southLight(southA), items: [], excludedItems: [light(southAItems[1])] }
      },
      // south B: the items of the group but b2
      {
        id: 'nt3',
        transformer: iso,
        options: {},
        source: { type: 'south', south: southLight(southB), group, items: [], excludedItems: [light(southBItems[1])] }
      },
      { id: 'nt4', transformer: custom, options: {}, source: { type: 'oibus-api', dataSourceId: 'ds1' } },
      { id: 'nt5', transformer: iso, options: {}, source: { type: 'oibus-api', dataSourceId: 'ds2' } },
      { id: 'nt6', transformer: iso, options: {}, source: { type: 'oianalytics-setpoint' } }
    ];
    northService.list.mock.mockImplementation(() => [
      { ...north, enabled: true },
      { ...disabledNorth, enabled: false }
    ]);
    // a disabled north keeps its links: the home page shows them as inactive
    northService.findById.mock.mockImplementation(id =>
      id === north.id ? { ...north, transformers: transformersOf } : { ...disabledNorth, transformers: [transformersOf[2]] }
    );
    southService.listItems.mock.mockImplementation(southId => (southId === southA.id ? southAItems : southBItems));
    oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);

    const customLink = { id: custom.id, type: 'custom', name: (custom as CustomTransformer).name };
    const isoLink = { id: 'iso', type: 'standard', functionName: 'iso' };
    assert.deepStrictEqual(service.getDataFlow(), [
      { northId: north.id, sourceType: 'south', southId: southA.id, transformers: [customLink, isoLink], itemCount: 2 },
      { northId: north.id, sourceType: 'south', southId: southB.id, transformers: [isoLink], itemCount: 1 },
      { northId: north.id, sourceType: 'oibus-api', southId: null, transformers: [customLink, isoLink], itemCount: null },
      { northId: north.id, sourceType: 'oianalytics-setpoint', southId: null, transformers: [isoLink], itemCount: null },
      { northId: disabledNorth.id, sourceType: 'south', southId: southB.id, transformers: [isoLink], itemCount: 1 }
    ]);
    assert.deepStrictEqual(
      northService.findById.mock.calls.map(call => call.arguments),
      [[north.id], [disabledNorth.id]]
    );
    // the items of a south are listed once
    assert.deepStrictEqual(
      southService.listItems.mock.calls.map(call => call.arguments),
      [[southA.id], [southB.id]]
    );
  });

  for (const { title, contentEndpoint, registration, sources } of [
    {
      title: 'without the content endpoints when disabled',
      contentEndpoint: false,
      registration: testData.oIAnalytics.registration.completed,
      sources: ['oianalytics-setpoint']
    },
    {
      title: 'without the setpoints when OIBus is not registered',
      contentEndpoint: true,
      registration: testData.oIAnalytics.registration.pending,
      sources: ['oibus-api']
    },
    {
      title: 'without the setpoints when OIAnalytics is not allowed to send them',
      contentEndpoint: true,
      registration: {
        ...testData.oIAnalytics.registration.completed,
        allowedCommands: testData.oIAnalytics.registration.completed.allowedCommands.filter(command => command !== 'setpoint')
      },
      sources: ['oibus-api']
    }
  ]) {
    it(`should give the data flow ${title}`, () => {
      const [north] = testData.north.list;
      const iso: Transformer = { id: 'iso', type: 'standard', functionName: 'iso', inputType: 'record-list', outputType: 'record-list' };
      engineRepository.get.mock.mockImplementation(() => ({
        ...testData.engine.settings,
        webServer: {
          ...testData.engine.settings.webServer,
          contentEndpoint: { ...testData.engine.settings.webServer.contentEndpoint, enabled: contentEndpoint }
        }
      }));
      oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementation(() => registration);
      northService.list.mock.mockImplementation(() => [north]);
      northService.findById.mock.mockImplementation(() => ({
        ...north,
        transformers: [
          { id: 'nt1', transformer: iso, options: {}, source: { type: 'oibus-api', dataSourceId: 'ds1' } },
          { id: 'nt2', transformer: iso, options: {}, source: { type: 'oianalytics-setpoint' } }
        ]
      }));

      assert.deepStrictEqual(
        service.getDataFlow().map(link => link.sourceType),
        sources
      );
    });
  }

  it('should get OIBus info', () => {
    utilsExports.getOIBusInfo.mock.mockImplementation(() => testData.engine.oIBusInfo);

    assert.deepStrictEqual(service.getInfo(), testData.engine.oIBusInfo);
  });

  it('should update OIBus version', () => {
    service.updateOIBusVersion('3.4.9', '3.4.5');
    assert.strictEqual(engineRepository.updateVersion.mock.calls.length, 1);
    assert.deepStrictEqual(engineRepository.updateVersion.mock.calls[0].arguments, ['3.4.9', '3.4.5']);
  });

  it('should reset North Connector Metrics', () => {
    service.resetNorthMetrics('id');
    assert.strictEqual(engine.resetNorthMetrics.mock.calls.length, 1);
    assert.deepStrictEqual(engine.resetNorthMetrics.mock.calls[0].arguments, ['id']);
  });

  it('should reset South Connector Metrics', () => {
    service.resetSouthMetrics('id');
    assert.strictEqual(engine.resetSouthMetrics.mock.calls.length, 1);
    assert.deepStrictEqual(engine.resetSouthMetrics.mock.calls[0].arguments, ['id']);
  });

  it('should search cache content', async () => {
    await service.searchCacheContent('north', 'northId', { start: '', end: '', nameContains: '', maxNumberOfFilesReturned: 1000 });
    assert.strictEqual(engine.searchCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(engine.searchCacheContent.mock.calls[0].arguments, [
      'north',
      'northId',
      { start: '', end: '', nameContains: '', maxNumberOfFilesReturned: 1000 }
    ]);
  });

  it('should get file from cache', async () => {
    await service.getFileFromCache('north', 'northId', 'cache', 'file');
    assert.strictEqual(engine.getFileFromCache.mock.calls.length, 1);
    assert.deepStrictEqual(engine.getFileFromCache.mock.calls[0].arguments, ['north', 'northId', 'cache', 'file']);
  });

  it('should update cache content', async () => {
    await service.updateCacheContent('north', 'northId', {} as CacheContentUpdateCommand);
    assert.strictEqual(engine.updateCacheContent.mock.calls.length, 1);
    assert.deepStrictEqual(engine.updateCacheContent.mock.calls[0].arguments, ['north', 'northId', {}]);
  });

  it('should properly convert to DTO', () => {
    const engineSettings = testData.engine.settings;
    assert.deepStrictEqual(
      toEngineSettingsDTO(engineSettings, id => ({ id, friendlyName: '' })),
      {
        id: engineSettings.id,
        createdBy: { id: engineSettings.createdBy, friendlyName: '' },
        updatedBy: { id: engineSettings.updatedBy, friendlyName: '' },
        createdAt: engineSettings.createdAt,
        updatedAt: engineSettings.updatedAt,
        version: engineSettings.version,
        launcherVersion: engineSettings.launcherVersion,
        auditRetentionDuration: engineSettings.auditRetentionDuration,
        metricsRetentionDuration: engineSettings.metricsRetentionDuration,
        general: {
          name: engineSettings.general.name,
          description: engineSettings.general.description
        },
        webServer: {
          port: engineSettings.webServer.port,
          authTokenDuration: engineSettings.webServer.authTokenDuration,
          https: engineSettings.webServer.https,
          strictTransportSecurity: engineSettings.webServer.strictTransportSecurity,
          allowedAddresses: engineSettings.webServer.allowedAddresses,
          contentEndpoint: engineSettings.webServer.contentEndpoint
        },
        transformation: engineSettings.transformation,
        proxyServer: {
          enabled: engineSettings.proxyServer.enabled,
          port: engineSettings.proxyServer.port,
          https: engineSettings.proxyServer.https,
          forward: {
            enabled: engineSettings.proxyServer.forward.enabled,
            url: engineSettings.proxyServer.forward.url,
            certificateValidation: engineSettings.proxyServer.forward.certificateValidation,
            trustedCertificateId: engineSettings.proxyServer.forward.trustedCertificateId,
            username: engineSettings.proxyServer.forward.username,
            password: ''
          },
          username: engineSettings.proxyServer.username,
          password: '',
          allowedAddresses: engineSettings.proxyServer.allowedAddresses,
          allowedDestinations: engineSettings.proxyServer.allowedDestinations
        },
        logger: {
          console: {
            level: engineSettings.logger.console.level
          },
          file: {
            level: engineSettings.logger.file.level,
            maxFileSize: engineSettings.logger.file.maxFileSize,
            numberOfFiles: engineSettings.logger.file.numberOfFiles
          },
          database: {
            level: engineSettings.logger.database.level,
            retention: engineSettings.logger.database.retention
          },

          loki: {
            level: engineSettings.logger.loki.level,
            interval: engineSettings.logger.loki.interval,
            address: engineSettings.logger.loki.address,
            certificateValidation: engineSettings.logger.loki.certificateValidation,
            trustedCertificateId: engineSettings.logger.loki.trustedCertificateId,
            username: engineSettings.logger.loki.username,
            password: ''
          },
          oia: {
            level: engineSettings.logger.oia.level,
            interval: engineSettings.logger.oia.interval
          },
          syslog: {
            level: engineSettings.logger.syslog.level,
            host: engineSettings.logger.syslog.host,
            port: engineSettings.logger.syslog.port,
            protocol: engineSettings.logger.syslog.protocol,
            certificateValidation: engineSettings.logger.syslog.certificateValidation,
            trustedCertificateId: engineSettings.logger.syslog.trustedCertificateId,
            clientCertificateId: engineSettings.logger.syslog.clientCertificateId
          }
        }
      }
    );
  });
});
