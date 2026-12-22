import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type { Database } from 'better-sqlite3';

import type {
  SouthConnectorFolderScannerCommandDTO,
  SouthConnectorFolderScannerItemCommandDTO
} from '../../../shared/model/api/south-connector.model';
import { EVERY_DESTINATION } from '../../../shared/model/domain/engine.model';
import type { ConfigExportDTO } from '../../../shared/model/oia/config-transfer.model';

import { version as currentVersion } from '../../../package.json';
import type { CustomTransformer } from '../../model/transformer.model';
import type { User } from '../../model/user.model';
import ApiTokenRepository from '../../repository/config/api-token.repository';
import CertificateRepository from '../../repository/config/certificate.repository';
import ConfigurationWorkflowRepository from '../../repository/config/configuration-workflow.repository';
import EngineRepository from '../../repository/config/engine.repository';
import HistoryQueryRepository from '../../repository/config/history-query.repository';
import NorthConnectorRepository from '../../repository/config/north-connector.repository';
import ScanModeRepository from '../../repository/config/scan-mode.repository';
import SouthConnectorRepository from '../../repository/config/south-connector.repository';
import TransformerRepository from '../../repository/config/transformer.repository';
import UserRepository from '../../repository/config/user.repository';
import UserSessionRepository from '../../repository/config/user-session.repository';
import type AuditService from '../../service/audit.service';
import { emptyDatabase, initDatabase } from '../../tests/utils/database-utils';
import testData from '../../tests/utils/test-data';
import { createAuditServiceMock, createMock } from '../../tests/utils/test-utils';
import { SECRET_OPTION_MANIFEST } from '../../tests/utils/transformer-utils';
import JoiValidator from '../../web-server/controllers/validators/joi.validator';
import { encryptionService } from '../encryption.service';
import { toEngineLoggerCommand } from '../engine-command.utils';
import type OIAnalyticsRegistrationService from '../oia/oianalytics-registration.service';
import ConfigImportService, { ConfigImportError } from './config-import.service';
import ConfigTransferService from './config-transfer.service';
import ConfigTransferBuilderService from './config-transfer-builder.service';

const TEST_DB_PATH = 'src/tests/test-config-import-write.db';

let database: Database;

/**
 * Exercises `ConfigImportService.importConfiguration` (the transactional wipe+recreate write path)
 * against a real config database seeded with the shared fixture, rather than mocked repositories —
 * the atomicity and id-preservation claims this phase makes can only be proven against a real
 * `better-sqlite3` connection.
 */
describe('ConfigImportService (transactional wipe+recreate)', () => {
  let auditService: AuditService;
  let engineRepository: EngineRepository;
  let scanModeRepository: ScanModeRepository;
  let certificateRepository: CertificateRepository;
  let userRepository: UserRepository;
  let southConnectorRepository: SouthConnectorRepository;
  let northConnectorRepository: NorthConnectorRepository;
  let historyQueryRepository: HistoryQueryRepository;
  let transformerRepository: TransformerRepository;
  let configurationWorkflowRepository: ConfigurationWorkflowRepository;
  let service: ConfigImportService;
  let baselineEnvelope: ConfigExportDTO;

  before(async () => {
    database = await initDatabase('config', true, TEST_DB_PATH);
  });

  after(async () => {
    database.close();
    await emptyDatabase('config', TEST_DB_PATH);
  });

  beforeEach(() => {
    auditService = createAuditServiceMock();
    engineRepository = new EngineRepository(database, auditService, '3.9.9');
    scanModeRepository = new ScanModeRepository(database, auditService);
    certificateRepository = new CertificateRepository(database, auditService);
    userRepository = new UserRepository(database, auditService);
    southConnectorRepository = new SouthConnectorRepository(database, auditService);
    northConnectorRepository = new NorthConnectorRepository(database, auditService);
    historyQueryRepository = new HistoryQueryRepository(database, auditService);
    transformerRepository = new TransformerRepository(database, auditService);
    configurationWorkflowRepository = new ConfigurationWorkflowRepository(database, auditService);

    // The real encryption service (its filterSecrets needs no init) and JoiValidator, so that the secrets are stripped
    // and the settings validated for real, as the export and import endpoints do
    const builderService = new ConfigTransferBuilderService(
      engineRepository,
      scanModeRepository,
      certificateRepository,
      userRepository,
      southConnectorRepository,
      northConnectorRepository,
      historyQueryRepository,
      transformerRepository,
      configurationWorkflowRepository,
      false,
      false
    );
    const oIAnalyticsRegistrationService = createMock<OIAnalyticsRegistrationService>();
    oIAnalyticsRegistrationService.getRegistrationSettings.mock.mockImplementation(() => testData.oIAnalytics.registration.completed);
    const transferService = new ConfigTransferService(builderService, engineRepository, oIAnalyticsRegistrationService as never);

    // Stamped with the running version: the seeded engine row carries an older one
    baselineEnvelope = { ...transferService.exportConfiguration(), oibusVersion: currentVersion };
    // The shared fixture's item settings are test-only placeholders that don't satisfy the real
    // item manifests (see config-import.service.spec.ts's isolateToSingleSouth) — clear them so the
    // envelope passes the same manifest validation the import pipeline runs before ever writing.
    // A south-sourced transformer link's item/group references are cleared alongside, since they'd
    // otherwise point at south items this fixture-sanitizing step just removed.
    for (const south of baselineEnvelope.config.southConnectors) {
      south.settings.items = [];
    }
    for (const historyQuery of baselineEnvelope.config.historyQueries) {
      historyQuery.settings.items = [];
      for (const transformer of historyQuery.settings.northTransformers) {
        transformer.items = [];
      }
    }
    for (const north of baselineEnvelope.config.northConnectors) {
      for (const transformer of north.settings.transformers) {
        if (transformer.source.type === 'south') {
          transformer.source.items = [];
          delete transformer.source.groupId;
          delete transformer.source.excludedItems;
        }
      }
    }

    service = new ConfigImportService(
      new JoiValidator(),
      database,
      scanModeRepository,
      certificateRepository,
      transformerRepository,
      southConnectorRepository,
      northConnectorRepository,
      historyQueryRepository,
      userRepository,
      configurationWorkflowRepository,
      engineRepository
    );
  });

  afterEach(() => {
    mock.restoreAll();
  });

  const cloneEnvelope = (): ConfigExportDTO => structuredClone(baselineEnvelope);

  /**
   * `importConfiguration` requires `importedBy` to be an existing user id (the account running the
   * import is preserved rather than wiped — see the self-lockout protection in `wipeConfiguration`),
   * so tests import as the fixture's real seeded admin user rather than an arbitrary label.
   */
  const importerId = (): string => {
    const admin = userRepository.findByLogin('admin');
    assert.ok(admin, 'expected the fixture to seed an "admin" user');
    return admin.id;
  };

  it('wipes and recreates every in-scope section, preserving every id', async () => {
    const envelope = cloneEnvelope();
    const beforeScanModeIds = scanModeRepository
      .findAll()
      .map(scanMode => scanMode.id)
      .sort();
    const beforeSouthIds = southConnectorRepository
      .findAllSouth()
      .map(south => south.id)
      .sort();
    const beforeNorthIds = northConnectorRepository
      .findAllNorth()
      .map(north => north.id)
      .sort();
    const beforeUserIds = userRepository
      .list()
      .map(user => user.id)
      .sort();

    assert.ok(beforeSouthIds.length > 0, 'expected the fixture to seed at least one south connector');
    assert.ok(beforeNorthIds.length > 0, 'expected the fixture to seed at least one north connector');
    assert.ok(beforeUserIds.length > 0, 'expected the fixture to seed at least one user');

    const result = await service.importConfiguration(envelope, importerId());

    // Every user of the configuration matches a local one, which keeps its password
    assert.ok(
      !result.warnings.some(warning => /random password/i.test(warning)),
      `expected no warning about random user passwords, got ${JSON.stringify(result.warnings)}`
    );

    assert.deepStrictEqual(
      scanModeRepository
        .findAll()
        .map(scanMode => scanMode.id)
        .sort(),
      beforeScanModeIds
    );
    assert.deepStrictEqual(
      southConnectorRepository
        .findAllSouth()
        .map(south => south.id)
        .sort(),
      beforeSouthIds
    );
    assert.deepStrictEqual(
      northConnectorRepository
        .findAllNorth()
        .map(north => north.id)
        .sort(),
      beforeNorthIds
    );
    assert.deepStrictEqual(
      userRepository
        .list()
        .map(user => user.id)
        .sort(),
      beforeUserIds
    );

    // Secrets are never exported, so every imported south/north connector must come back disabled
    // regardless of what it was exported as, rather than running with empty credentials.
    for (const south of southConnectorRepository.findAllSouth()) {
      assert.strictEqual(south.enabled, false, `expected south connector "${south.name}" to be imported disabled`);
    }
    for (const north of northConnectorRepository.findAllNorth()) {
      assert.strictEqual(north.enabled, false, `expected north connector "${north.name}" to be imported disabled`);
    }
  });

  it('preserves a custom transformer under its original id and maps a standard transformer by function name', async () => {
    const envelope = cloneEnvelope();
    const customEntry = envelope.config.transformers.find(transformer => transformer.type === 'custom');
    assert.ok(customEntry, 'expected the fixture to include a custom transformer');

    await service.importConfiguration(envelope, importerId());

    const recreated = transformerRepository.findById(customEntry.oIBusInternalId);
    assert.ok(recreated, 'expected the custom transformer to be recreated under its original id');
    assert.strictEqual(recreated.type, 'custom');
  });

  it('encrypts the secret options of a custom transformer the configuration holds', async () => {
    encryptionService.init({ securityKey: Buffer.alloc(32, 1).toString('base64'), tokenSecret: '' });
    const envelope = cloneEnvelope();
    const customEntry = envelope.config.transformers.find(transformer => transformer.type === 'custom')!;
    customEntry.manifest = SECRET_OPTION_MANIFEST;
    const north = envelope.config.northConnectors.find(candidate => candidate.settings.transformers.length > 0)!;
    const history = envelope.config.historyQueries.find(candidate => candidate.settings.northTransformers.length > 0)!;
    for (const link of [north.settings.transformers[0], history.settings.northTransformers[0]]) {
      link.transformerId = customEntry.oIBusInternalId;
      link.options = { token: 'my token' };
    }

    await service.importConfiguration(envelope, importerId());

    for (const { options } of [
      northConnectorRepository.findNorthById(north.oIBusInternalId)!.transformers[0],
      historyQueryRepository.findHistoryById(history.oIBusInternalId)!.northTransformers[0]
    ]) {
      assert.notStrictEqual(options.token, 'my token');
      assert.strictEqual(encryptionService.decryptText(options.token as string), 'my token');
    }
  });

  it('skips a north connector transformer link that cannot be matched locally, and warns about it', async () => {
    const envelope = cloneEnvelope();
    const north = envelope.config.northConnectors.find(candidate => candidate.settings.transformers.length > 0);
    assert.ok(north, 'expected the fixture to include a north connector with at least one transformer');
    const transformerEntry = north.settings.transformers[0];
    transformerEntry.transformerId = 'does-not-exist-locally';

    const result = await service.importConfiguration(envelope, importerId());

    assert.ok(
      result.warnings.some(
        warning =>
          warning.includes(north.settings.name) && /could not be matched locally/.test(warning) && warning.includes('north connector')
      ),
      `expected a warning about a skipped transformer link, got ${JSON.stringify(result.warnings)}`
    );
    const recreated = northConnectorRepository.findNorthById(north.oIBusInternalId);
    assert.ok(recreated);
    assert.ok(
      !recreated.transformers.some(transformer => transformer.id === transformerEntry.id),
      'expected the unresolved transformer link to have been skipped entirely, not recreated with a null transformer'
    );
  });

  it('recreates a north connector transformer sourced from oianalytics-setpoint', async () => {
    const envelope = cloneEnvelope();
    const north = envelope.config.northConnectors.find(candidate => candidate.settings.transformers.length > 0);
    assert.ok(north, 'expected the fixture to include a north connector with at least one transformer');
    const transformerEntry = north.settings.transformers[0];
    transformerEntry.source = { type: 'oianalytics-setpoint' };

    await service.importConfiguration(envelope, importerId());

    const recreated = northConnectorRepository.findNorthById(north.oIBusInternalId);
    assert.ok(recreated);
    const recreatedTransformer = recreated.transformers.find(transformer => transformer.id === transformerEntry.id);
    assert.ok(recreatedTransformer, 'expected the transformer link to have been recreated');
    assert.deepStrictEqual(recreatedTransformer.source, { type: 'oianalytics-setpoint' });
  });

  it('imports a certificate under its original id but with an empty private key, and warns about it', async () => {
    const envelope = cloneEnvelope();
    assert.ok(envelope.config.certificates.length > 0, 'expected the fixture to include a certificate');
    const certificateEntry = envelope.config.certificates[0];

    const result = await service.importConfiguration(envelope, importerId());

    const recreated = certificateRepository.findById(certificateEntry.oIBusInternalId);
    assert.ok(recreated);
    assert.strictEqual(recreated.privateKey, '');
    assert.ok(
      result.warnings.some(warning => warning.includes(certificateEntry.settings.name) && /private key/i.test(warning)),
      `expected a private-key warning for certificate "${certificateEntry.settings.name}", got ${JSON.stringify(result.warnings)}`
    );
  });

  it('imports a revoked certificate as revoked, with its purposes, and without warning about its private key', async () => {
    const envelope = cloneEnvelope();
    const certificateEntry = envelope.config.certificates[0];
    Object.assign(certificateEntry.settings, {
      purposes: ['client-authentication'],
      status: 'revoked',
      revokedAt: '2026-06-01T00:00:00.000Z',
      revokedBy: 'admin',
      revocationReason: 'leaked',
      // a certification authority of the operating system revoked in the other OIBus
      origin: 'system'
    });

    const result = await service.importConfiguration(envelope, importerId());

    const recreated = certificateRepository.findById(certificateEntry.oIBusInternalId)!;
    assert.strictEqual(recreated.origin, 'system');
    assert.deepStrictEqual(recreated.purposes, ['client-authentication']);
    assert.strictEqual(recreated.status, 'revoked');
    assert.strictEqual(recreated.revokedAt, '2026-06-01T00:00:00.000Z');
    assert.strictEqual(recreated.revokedBy, 'admin');
    assert.strictEqual(recreated.revocationReason, 'leaked');
    assert.ok(!result.warnings.some(warning => warning.includes(`Certificate "${certificateEntry.settings.name}"`)));
  });

  it('imports a certificate of an export predating the store purposes as an active X.509 certificate', async () => {
    const envelope = cloneEnvelope();
    const certificateEntry = envelope.config.certificates[0];
    const settings = certificateEntry.settings as Partial<typeof certificateEntry.settings>;
    delete settings.format;
    delete settings.origin;
    delete settings.purposes;
    delete settings.status;

    await service.importConfiguration(envelope, importerId());

    const recreated = certificateRepository.findById(certificateEntry.oIBusInternalId)!;
    assert.strictEqual(recreated.format, 'x509');
    assert.strictEqual(recreated.origin, 'oibus');
    // not a parsable certificate in the fixture: presented as a server and as a client
    assert.deepStrictEqual(recreated.purposes, ['server-authentication', 'client-authentication']);
    assert.strictEqual(recreated.status, 'active');
  });

  it('imports the engine name, web server, proxy server and logging settings', async () => {
    const beforeEngine = engineRepository.get()!;
    const envelope = cloneEnvelope();
    const importedSettings = envelope.config.engine.settings;
    importedSettings.general.name = 'imported name';
    importedSettings.webServer = { port: beforeEngine.webServer.port + 1, authTokenDuration: '1d' };
    importedSettings.proxyServer = {
      enabled: true,
      port: 8888,
      username: 'proxy-user',
      password: null,
      forward: { enabled: false, url: null, username: null, password: null }
    };
    importedSettings.logger.console.level = 'debug';
    importedSettings.logger.file = { level: 'error', maxFileSize: 12, numberOfFiles: 7 };
    importedSettings.logger.syslog = { level: 'warn', host: 'syslog.example.com', port: 1514, protocol: 'tcp' };
    importedSettings.logger.auditRetentionDuration = 30;

    const result = await service.importConfiguration(envelope, importerId());

    const afterEngine = engineRepository.get()!;
    assert.strictEqual(afterEngine.general.name, 'imported name');
    // an export without https, allowed addresses or content endpoint settings keeps the local ones
    assert.deepStrictEqual(afterEngine.webServer, {
      port: beforeEngine.webServer.port + 1,
      authTokenDuration: '1d',
      https: beforeEngine.webServer.https,
      strictTransportSecurity: beforeEngine.webServer.strictTransportSecurity,
      allowedAddresses: beforeEngine.webServer.allowedAddresses,
      contentEndpoint: beforeEngine.webServer.contentEndpoint
    });
    assert.deepStrictEqual(afterEngine.proxyServer.allowedAddresses, beforeEngine.proxyServer.allowedAddresses);
    assert.strictEqual(afterEngine.proxyServer.enabled, true);
    assert.strictEqual(afterEngine.proxyServer.port, 8888);
    assert.strictEqual(afterEngine.logger.console.level, 'debug');
    assert.deepStrictEqual(afterEngine.logger.file, { level: 'error', maxFileSize: 12, numberOfFiles: 7 });
    // a configuration without the TLS settings of syslog keeps the local ones
    assert.deepStrictEqual(afterEngine.logger.syslog, {
      level: 'warn',
      host: 'syslog.example.com',
      port: 1514,
      protocol: 'tcp',
      certificateValidation: 'standard',
      trustedCertificateId: null,
      clientCertificateId: null
    });
    assert.strictEqual(afterEngine.auditRetentionDuration, 30);
    // The UI must be reached on the new port once OIBus restarts
    assert.strictEqual(result.newPort, beforeEngine.webServer.port + 1);
    assert.strictEqual(result.newProtocol, 'http');
    assert.ok(result.warnings.some(warning => warning.includes(`port ${beforeEngine.webServer.port + 1}`)));
  });

  it('imports the allowed addresses and the content endpoint settings', async () => {
    const envelope = cloneEnvelope();
    const contentEndpoint = {
      enabled: true,
      allowedAddresses: [{ address: '10.0.0.12', description: 'MES' }],
      maxFileSize: 256,
      maxContentSize: 8
    };
    envelope.config.engine.settings.webServer = {
      ...envelope.config.engine.settings.webServer,
      allowedAddresses: [{ address: '192.168.10.0/24', description: 'Imported' }],
      contentEndpoint
    };
    envelope.config.engine.settings.proxyServer = {
      ...envelope.config.engine.settings.proxyServer,
      allowedAddresses: [{ address: 'fd00::/8', description: 'Devices' }]
    };

    await service.importConfiguration(envelope, importerId());

    const engine = engineRepository.get()!;
    assert.deepStrictEqual(engine.webServer.allowedAddresses, [{ address: '192.168.10.0/24', description: 'Imported' }]);
    assert.deepStrictEqual(engine.webServer.contentEndpoint, contentEndpoint);
    assert.deepStrictEqual(engine.proxyServer.allowedAddresses, [{ address: 'fd00::/8', description: 'Devices' }]);
  });

  it('keeps the local size limits of the content endpoints when the configuration has none', async () => {
    const beforeEngine = engineRepository.get()!;
    const envelope = cloneEnvelope();
    envelope.config.engine.settings.webServer = {
      ...envelope.config.engine.settings.webServer,
      contentEndpoint: { enabled: true, allowedAddresses: [] }
    };

    await service.importConfiguration(envelope, importerId());

    const engine = engineRepository.get()!;
    assert.deepStrictEqual(engine.webServer.contentEndpoint, {
      enabled: true,
      allowedAddresses: [],
      maxFileSize: beforeEngine.webServer.contentEndpoint.maxFileSize,
      maxContentSize: beforeEngine.webServer.contentEndpoint.maxContentSize
    });
  });

  it('imports the transformation settings', async () => {
    const envelope = cloneEnvelope();
    const transformation = {
      largeFileSize: 8,
      maxConcurrentLargeFiles: 1,
      maxConcurrentCustomTransformers: 2,
      customTransformerMemory: 128
    };
    envelope.config.engine.settings.transformation = transformation;

    await service.importConfiguration(envelope, importerId());

    assert.deepStrictEqual(engineRepository.get()!.transformation, transformation);
  });

  it('imports the limits of the queue of the north connectors', async () => {
    const envelope = cloneEnvelope();
    const [withLimits, unchanged] = envelope.config.northConnectors;
    withLimits.settings.caching.throttling = { ...withLimits.settings.caching.throttling, maxQueuedContents: 7, maxQueuedContentSize: 9 };

    await service.importConfiguration(envelope, importerId());

    const throttling = (id: string) => northConnectorRepository.findNorthById(id)!.caching.throttling;
    assert.deepStrictEqual(
      [throttling(withLimits.oIBusInternalId).maxQueuedContents, throttling(withLimits.oIBusInternalId).maxQueuedContentSize],
      [7, 9]
    );
    assert.deepStrictEqual(
      [throttling(unchanged.oIBusInternalId).maxQueuedContents, throttling(unchanged.oIBusInternalId).maxQueuedContentSize],
      [100, 64]
    );
  });

  it('imports the maximum input size of the custom transformers', async () => {
    const envelope = cloneEnvelope();
    const customEntry = envelope.config.transformers.find(transformer => transformer.type === 'custom')!;
    (customEntry.settings as { maxInputSize?: number }).maxInputSize = 32;

    await service.importConfiguration(envelope, importerId());

    assert.strictEqual((transformerRepository.findById(customEntry.oIBusInternalId) as CustomTransformer).maxInputSize, 32);
  });

  it('imports the https settings disabled, and redirects to http when the local web server served https', async () => {
    const local = engineRepository.get()!;
    engineRepository.updateWebServer(
      {
        ...local.webServer,
        https: { enabled: true, certificateId: 'local-certificate' }
      },
      'test'
    );
    const envelope = cloneEnvelope();
    const importedHttps = { enabled: true, certificateId: envelope.config.certificates[0].oIBusInternalId };
    envelope.config.engine.settings.webServer = { port: local.webServer.port, authTokenDuration: '7d', https: importedHttps };

    const result = await service.importConfiguration(envelope, importerId());

    assert.deepStrictEqual(engineRepository.get()!.webServer.https, { ...importedHttps, enabled: false });
    assert.strictEqual(result.newPort, local.webServer.port);
    assert.strictEqual(result.newProtocol, 'http');
    assert.ok(result.warnings.some(warning => warning.startsWith('HTTPS was not enabled by the import')));
  });

  it('keeps the local Strict-Transport-Security setting, warning when the export enables it', async () => {
    const local = engineRepository.get()!;
    const envelope = cloneEnvelope();
    envelope.config.engine.settings.webServer = { port: local.webServer.port, authTokenDuration: '7d', strictTransportSecurity: true };

    const result = await service.importConfiguration(envelope, importerId());

    assert.strictEqual(engineRepository.get()!.webServer.strictTransportSecurity, false);
    assert.ok(result.warnings.some(warning => warning.startsWith('Strict-Transport-Security was not enabled by the import')));

    engineRepository.updateWebServer({ ...engineRepository.get()!.webServer, strictTransportSecurity: true }, 'test');
    envelope.config.engine.settings.webServer.strictTransportSecurity = false;

    const second = await service.importConfiguration(envelope, importerId());

    assert.strictEqual(engineRepository.get()!.webServer.strictTransportSecurity, true);
    assert.ok(!second.warnings.some(warning => warning.startsWith('Strict-Transport-Security')));
  });

  it('reports no new port when the web server port is unchanged', async () => {
    const envelope = cloneEnvelope();
    envelope.config.engine.settings.webServer.port = engineRepository.get()!.webServer.port;

    const result = await service.importConfiguration(envelope, importerId());

    assert.strictEqual(result.newPort, null);
    assert.strictEqual(result.newProtocol, null);
  });

  it('imports the https settings of the proxy server disabled, and the validation of the upstream proxy as is', async () => {
    const envelope = cloneEnvelope();
    const importedHttps = { enabled: true, certificateId: envelope.config.certificates[0].oIBusInternalId };
    const forward = {
      enabled: true,
      url: 'https://upstream:8443',
      certificateValidation: 'trusted' as const,
      trustedCertificateId: envelope.config.certificates[0].oIBusInternalId,
      username: null,
      password: null
    };
    envelope.config.engine.settings.proxyServer = { enabled: true, port: 9000, username: 'proxy-user', https: importedHttps, forward };

    const result = await service.importConfiguration(envelope, importerId());

    const proxy = engineRepository.get()!.proxyServer;
    assert.deepStrictEqual(proxy.https, { ...importedHttps, enabled: false });
    assert.strictEqual(proxy.forward.certificateValidation, 'trusted');
    assert.strictEqual(proxy.forward.trustedCertificateId, forward.trustedCertificateId);
    assert.ok(result.warnings.some(warning => warning.startsWith('HTTPS was not enabled on the proxy server by the import')));
  });

  it('keeps the local proxy passwords when the imported proxy settings target the same users and forward proxy', async () => {
    const forward = {
      enabled: true,
      url: 'http://forward:3128',
      certificateValidation: 'standard' as const,
      trustedCertificateId: null,
      username: 'forward-user',
      password: 'encrypted-forward'
    };
    engineRepository.updateProxy(
      {
        enabled: true,
        port: 9000,
        username: 'proxy-user',
        password: 'hashed-proxy-password',
        https: { enabled: false, certificateId: null },
        forward,
        allowedAddresses: [],
        allowedDestinations: [EVERY_DESTINATION]
      },
      importerId()
    );
    const envelope = cloneEnvelope();
    envelope.config.engine.settings.proxyServer = {
      enabled: true,
      port: 9001,
      username: 'proxy-user',
      password: null,
      forward: { ...forward, password: null }
    };

    const result = await service.importConfiguration(envelope, importerId());

    const proxy = engineRepository.get()!.proxyServer;
    assert.strictEqual(proxy.port, 9001);
    assert.strictEqual(proxy.password, 'hashed-proxy-password');
    assert.strictEqual(proxy.forward.password, 'encrypted-forward');
    assert.ok(!result.warnings.some(warning => /proxy password/i.test(warning)));
  });

  it('clears the proxy passwords and warns when the imported proxy settings target other users or another forward proxy', async () => {
    engineRepository.updateProxy(
      {
        enabled: true,
        port: 9000,
        username: 'proxy-user',
        password: 'hashed-proxy-password',
        https: { enabled: false, certificateId: null },
        forward: {
          enabled: true,
          url: 'http://forward:3128',
          certificateValidation: 'standard',
          trustedCertificateId: null,
          username: 'forward-user',
          password: 'encrypted-forward'
        },
        allowedAddresses: [],
        allowedDestinations: [EVERY_DESTINATION]
      },
      importerId()
    );
    const envelope = cloneEnvelope();
    envelope.config.engine.settings.proxyServer = {
      enabled: true,
      port: 9000,
      username: 'another-user',
      password: null,
      forward: { enabled: true, url: 'http://other-forward:3128', username: 'forward-user', password: null }
    };

    const result = await service.importConfiguration(envelope, importerId());

    const proxy = engineRepository.get()!.proxyServer;
    assert.strictEqual(proxy.password, null);
    assert.strictEqual(proxy.forward.password, null);
    assert.ok(result.warnings.some(warning => warning.includes('proxy server password') && warning.includes('another-user')));
    assert.ok(result.warnings.some(warning => warning.includes('forward proxy password') && warning.includes('http://other-forward:3128')));
  });

  it('imports a proxy server enabled without authentication disabled, and warns', async () => {
    const envelope = cloneEnvelope();
    envelope.config.engine.settings.proxyServer = {
      enabled: true,
      port: 9000,
      username: null,
      password: null,
      allowedDestinations: [{ host: '*.example.com', port: 443, description: 'Cloud' }]
    };

    const result = await service.importConfiguration(envelope, importerId());

    const proxy = engineRepository.get()!.proxyServer;
    assert.strictEqual(proxy.enabled, false);
    assert.deepStrictEqual(proxy.allowedDestinations, [{ host: '*.example.com', port: 443, description: 'Cloud' }]);
    assert.ok(result.warnings.some(warning => warning.startsWith('The proxy server was imported disabled')));
  });

  it('imports a proxy server enabled without allowed destination disabled, and warns', async () => {
    const envelope = cloneEnvelope();
    envelope.config.engine.settings.proxyServer = {
      enabled: true,
      port: 9000,
      username: 'proxy-user',
      password: null,
      allowedDestinations: []
    };

    const result = await service.importConfiguration(envelope, importerId());

    assert.strictEqual(engineRepository.get()!.proxyServer.enabled, false);
    assert.ok(
      result.warnings.includes(
        'The proxy server was imported disabled: it had no allowed destination. Add the destinations of its clients in the ' +
          'engine proxy server settings to enable it again.'
      )
    );
  });

  it('allows every destination to a proxy server exported before its allowed destinations, and warns', async () => {
    const envelope = cloneEnvelope();
    envelope.config.engine.settings.proxyServer = { enabled: true, port: 9000, username: 'proxy-user', password: null };

    const result = await service.importConfiguration(envelope, importerId());

    assert.deepStrictEqual(engineRepository.get()!.proxyServer.allowedDestinations, [EVERY_DESTINATION]);
    assert.ok(result.warnings.some(warning => warning.startsWith('The proxy server forwards requests to every destination')));
  });

  it('allows no destination to a disabled proxy server exported before its allowed destinations', async () => {
    const envelope = cloneEnvelope();
    envelope.config.engine.settings.proxyServer = { enabled: false, port: 9000, username: null, password: null };

    const result = await service.importConfiguration(envelope, importerId());

    assert.deepStrictEqual(engineRepository.get()!.proxyServer.allowedDestinations, []);
    assert.ok(!result.warnings.some(warning => warning.includes('every destination')));
  });

  it('rejects a proxy server listening on the web server port without writing anything', async () => {
    const beforeEngine = engineRepository.get();
    const envelope = cloneEnvelope();
    const { webServer, proxyServer } = envelope.config.engine.settings;
    proxyServer.enabled = true;
    proxyServer.port = webServer.port;

    await assert.rejects(
      () => service.importConfiguration(envelope, importerId()),
      (error: unknown) =>
        error instanceof ConfigImportError &&
        error.validationErrors.some(
          validationError => validationError.scope === 'engine' && /can not be the same/.test(validationError.message)
        )
    );
    assert.deepStrictEqual(engineRepository.get(), beforeEngine);
  });

  it('keeps the local Loki password when the imported logging settings target the same Loki endpoint', async () => {
    const localLogger = { ...cloneEnvelope().config.engine.settings.logger };
    localLogger.loki = { level: 'info', interval: 60, address: 'http://loki:3100', username: 'oibus', password: 'encrypted-password' };
    engineRepository.updateLogger(
      toEngineLoggerCommand(localLogger, { lokiPassword: localLogger.loki.password ?? null }, engineRepository.get()!.logger),
      importerId()
    );
    const envelope = cloneEnvelope();
    envelope.config.engine.settings.logger.loki = {
      level: 'info',
      interval: 30,
      address: 'http://loki:3100',
      username: 'oibus',
      password: ''
    };

    const result = await service.importConfiguration(envelope, importerId());

    const loki = engineRepository.get()!.logger.loki;
    assert.strictEqual(loki.interval, 30);
    assert.strictEqual(loki.password, 'encrypted-password');
    assert.ok(!result.warnings.some(warning => warning.includes('Loki')));
  });

  it('clears the Loki password and warns when the imported logging settings target another Loki endpoint', async () => {
    const localLogger = { ...cloneEnvelope().config.engine.settings.logger };
    localLogger.loki = { level: 'info', interval: 60, address: 'http://loki:3100', username: 'oibus', password: 'encrypted-password' };
    engineRepository.updateLogger(
      toEngineLoggerCommand(localLogger, { lokiPassword: localLogger.loki.password ?? null }, engineRepository.get()!.logger),
      importerId()
    );
    const envelope = cloneEnvelope();
    envelope.config.engine.settings.logger.loki = {
      level: 'info',
      interval: 60,
      address: 'http://other-loki:3100',
      username: 'oibus',
      password: ''
    };

    const result = await service.importConfiguration(envelope, importerId());

    const loki = engineRepository.get()!.logger.loki;
    assert.strictEqual(loki.address, 'http://other-loki:3100');
    assert.strictEqual(loki.password, '');
    assert.ok(
      result.warnings.some(warning => warning.includes('Loki') && warning.includes('http://other-loki:3100')),
      `expected a Loki password warning, got ${JSON.stringify(result.warnings)}`
    );
  });

  it('warns when an https Loki server is validated against a certificate missing from the store', async () => {
    const envelope = cloneEnvelope();
    envelope.config.engine.settings.logger.loki = {
      level: 'info',
      interval: 60,
      address: 'https://loki:3100',
      username: '',
      password: '',
      certificateValidation: 'trusted',
      trustedCertificateId: 'missing-certificate'
    };

    const result = await service.importConfiguration(envelope, importerId());

    assert.strictEqual(engineRepository.get()!.logger.loki.trustedCertificateId, 'missing-certificate');
    assert.ok(
      result.warnings.some(warning => warning.includes('https://loki:3100') && warning.includes('not in the certificate store')),
      `expected a Loki certificate warning, got ${JSON.stringify(result.warnings)}`
    );
  });

  it('warns when a syslog server over TLS is validated against, or presented, a certificate missing from the store', async () => {
    const envelope = cloneEnvelope();
    envelope.config.engine.settings.logger.syslog = {
      level: 'info',
      host: 'syslog.example.com',
      port: 6514,
      protocol: 'tls',
      certificateValidation: 'trusted',
      trustedCertificateId: 'missing-certificate',
      clientCertificateId: 'missing-client-certificate'
    };

    const result = await service.importConfiguration(envelope, importerId());

    assert.strictEqual(engineRepository.get()!.logger.syslog.trustedCertificateId, 'missing-certificate');
    assert.strictEqual(engineRepository.get()!.logger.syslog.clientCertificateId, 'missing-client-certificate');
    const syslogWarnings = result.warnings.filter(
      warning => warning.includes('syslog server "syslog.example.com"') && warning.includes('not in the certificate store')
    );
    assert.strictEqual(syslogWarnings.length, 2, `expected two syslog certificate warnings, got ${JSON.stringify(result.warnings)}`);
  });

  it('does not warn about the certificates of a syslog server reached over TCP', async () => {
    const envelope = cloneEnvelope();
    envelope.config.engine.settings.logger.syslog = {
      level: 'info',
      host: 'syslog.example.com',
      port: 514,
      protocol: 'tcp',
      certificateValidation: 'trusted',
      trustedCertificateId: 'missing-certificate',
      clientCertificateId: 'missing-client-certificate'
    };

    const result = await service.importConfiguration(envelope, importerId());

    assert.ok(!result.warnings.some(warning => warning.includes('syslog server')));
  });

  it('rejects engine settings that fail validation without writing anything', async () => {
    const beforeEngine = engineRepository.get();
    const envelope = cloneEnvelope();
    (envelope.config.engine.settings.logger.file as { numberOfFiles: number }).numberOfFiles = 0;
    (envelope.config.engine.settings.webServer as { authTokenDuration: string }).authTokenDuration = 'forever';

    await assert.rejects(
      () => service.importConfiguration(envelope, importerId()),
      (error: unknown) =>
        error instanceof ConfigImportError &&
        error.validationErrors.filter(validationError => validationError.scope === 'engine').length === 2
    );
    assert.deepStrictEqual(engineRepository.get(), beforeEngine);
  });

  it('preserves the account running the import, so it is never locked out of its own session', async () => {
    const admin = userRepository.findByLogin('admin');
    assert.ok(admin);
    const passwordBefore = userRepository.getHashedPasswordByLogin('admin');

    const result = await service.importConfiguration(cloneEnvelope(), admin.id);

    assert.strictEqual(userRepository.getHashedPasswordByLogin('admin'), passwordBefore);
    assert.ok(userRepository.findById(admin.id), 'expected the importing admin user to still exist under the same id');
    assert.ok(
      result.warnings.some(warning => /account you are signed in with/i.test(warning)),
      `expected a warning explaining the importer's own account was preserved, got ${JSON.stringify(result.warnings)}`
    );
  });

  it('preserves the reserved "subscription" scan mode even when the envelope omits it', async () => {
    const envelope = cloneEnvelope();
    envelope.config.scanModes = envelope.config.scanModes.filter(scanMode => scanMode.oIBusInternalId !== 'subscription');

    await service.importConfiguration(envelope, importerId());

    assert.ok(scanModeRepository.findById('subscription'), 'expected the reserved "subscription" scan mode to still exist');
  });

  it('updates the reserved "subscription" scan mode in place when the envelope does describe it', async () => {
    const envelope = cloneEnvelope();
    const subscriptionEntry = envelope.config.scanModes.find(scanMode => scanMode.oIBusInternalId === 'subscription');
    assert.ok(subscriptionEntry, 'expected the fixture to include the reserved "subscription" scan mode');
    subscriptionEntry.settings.description = 'updated via import';

    await service.importConfiguration(envelope, importerId());

    const recreated = scanModeRepository.findById('subscription');
    assert.ok(recreated);
    assert.strictEqual(recreated.description, 'updated via import');
  });

  it('recreates configuration workflows disabled, with the items they own, and replaces the existing ones', async () => {
    const envelope = cloneEnvelope();
    const south = envelope.config.southConnectors.find(candidate => candidate.type === 'folder-scanner');
    assert.ok(south, 'expected the fixture to include a folder-scanner south connector');
    const item = (id: string, name: string): SouthConnectorFolderScannerItemCommandDTO => ({
      id,
      name,
      description: null,
      enabled: false,
      settings: { regex: '.*', minAge: 1000, preserveFiles: true, ignoreModifiedDate: false, maxFiles: 100, maxSize: 0, recursive: false },
      scanModeId: envelope.config.scanModes.find(scanMode => scanMode.oIBusInternalId !== 'subscription')!.oIBusInternalId,
      scanModeName: null,
      groupId: null,
      groupName: null,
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
      maxCachingInterval: null
    });
    // Ownership is exported on the item itself, next to its oIBus* audit fields (not part of the item command DTO)
    const ownedItem = {
      ...item('ownedItem', 'owned'),
      createdByWorkflowId: 'localWorkflow',
      disabledReason: 'not found by the last discovery'
    };
    (south.settings as SouthConnectorFolderScannerCommandDTO).items = [ownedItem, item('manualItem', 'manual')];
    south.settings.configurationWorkflows = [
      {
        id: 'localWorkflow',
        name: 'local',
        description: null,
        discoveryScope: { folder: 'input' },
        identityKeyFields: ['name'],
        fieldProcesses: [],
        addedFields: [],
        eligibilityFilter: [{ field: 'name', operator: 'contains', value: 'csv' }],
        itemFieldMapping: { name: '{{name}}' },
        pushToOIAnalytics: false,
        pushedFields: [],
        scanModeId: south.settings.items[0].scanModeId,
        enabled: true
      },
      {
        id: 'remoteWorkflow',
        name: 'remote',
        description: null,
        discoveryScope: {},
        identityKeyFields: ['ignored for a remote workflow'],
        fieldProcesses: [],
        addedFields: [],
        eligibilityFilter: [],
        itemFieldMapping: null,
        pushToOIAnalytics: true,
        pushedFields: [],
        scanModeId: null,
        enabled: true
      }
    ];
    // A workflow existing before the import, on another south, must be replaced
    const otherSouth = southConnectorRepository.findAllSouth().find(candidate => candidate.id !== south.oIBusInternalId)!;
    configurationWorkflowRepository.create(
      {
        name: 'pre-existing',
        description: null,
        southId: otherSouth.id,
        discoveryScope: {},
        identityKeyFields: [],
        fieldProcesses: [],
        addedFields: [],
        eligibilityFilter: [],
        itemFieldMapping: null,
        pushToOIAnalytics: true,
        pushedFields: [],
        scanMode: null,
        enabled: true
      },
      'someone',
      'preExistingWorkflow'
    );

    const result = await service.importConfiguration(envelope, importerId());

    assert.deepStrictEqual(
      configurationWorkflowRepository.findAll().map(workflow => [workflow.id, workflow.southId, workflow.enabled]),
      [
        ['localWorkflow', south.oIBusInternalId, false],
        ['remoteWorkflow', south.oIBusInternalId, false]
      ]
    );
    const local = configurationWorkflowRepository.findById('localWorkflow')!;
    assert.deepStrictEqual(local.eligibilityFilter, [{ field: 'name', operator: 'contains', value: 'csv' }]);
    assert.strictEqual(local.scanMode?.id, south.settings.items[0].scanModeId);
    assert.deepStrictEqual(configurationWorkflowRepository.findById('remoteWorkflow')!.identityKeyFields, []);
    const items = southConnectorRepository.findSouthById(south.oIBusInternalId)!.items;
    assert.deepStrictEqual(items.map(candidate => [candidate.id, candidate.createdByWorkflowId, candidate.disabledReason]).sort(), [
      ['manualItem', null, null],
      ['ownedItem', 'localWorkflow', 'not found by the last discovery']
    ]);
    assert.ok(
      result.warnings.some(warning => /2 configuration workflow\(s\) were imported disabled/.test(warning)),
      JSON.stringify(result.warnings)
    );
  });

  it('warns that every imported south/north connector was disabled', async () => {
    const envelope = cloneEnvelope();
    assert.ok(envelope.config.southConnectors.length > 0 || envelope.config.northConnectors.length > 0);

    const result = await service.importConfiguration(envelope, importerId());

    assert.ok(
      result.warnings.some(warning => /disabled/i.test(warning)),
      `expected a warning about connectors being disabled, got ${JSON.stringify(result.warnings)}`
    );
  });

  it('rejects an unsupported/malformed import without writing anything', async () => {
    const beforeScanModeIds = scanModeRepository
      .findAll()
      .map(scanMode => scanMode.id)
      .sort();

    await assert.rejects(() => service.importConfiguration({ oibusVersion: '3.10.0' }, importerId()));

    assert.deepStrictEqual(
      scanModeRepository
        .findAll()
        .map(scanMode => scanMode.id)
        .sort(),
      beforeScanModeIds
    );
  });

  it('rolls back the entire wipe+recreate atomically when a failure happens partway through recreation (fault injection)', async () => {
    const envelope = cloneEnvelope();
    assert.ok(envelope.config.northConnectors.length > 0, 'expected the fixture to include a north connector');

    const beforeScanModes = scanModeRepository.findAll();
    const beforeCertificates = certificateRepository.list();
    const beforeSouths = southConnectorRepository.findAllSouth();
    const beforeNorths = northConnectorRepository.findAllNorth();
    const beforeUsers = userRepository.list();
    const beforeTransformers = transformerRepository.list();

    // Every south connector, scan mode, certificate and transformer is wiped and
    // recreated before this throws — proving the fault rolls back everything already done inside
    // the same outer transaction, not just the section that failed.
    mock.method(northConnectorRepository, 'saveNorth', () => {
      throw new Error('injected config import fault');
    });

    await assert.rejects(() => service.importConfiguration(envelope, importerId()), /injected config import fault/);

    assert.deepStrictEqual(scanModeRepository.findAll(), beforeScanModes);
    assert.deepStrictEqual(certificateRepository.list(), beforeCertificates);
    assert.deepStrictEqual(southConnectorRepository.findAllSouth(), beforeSouths);
    assert.deepStrictEqual(northConnectorRepository.findAllNorth(), beforeNorths);
    assert.deepStrictEqual(userRepository.list(), beforeUsers);
    assert.deepStrictEqual(transformerRepository.list(), beforeTransformers);
  });

  it('rejects a write-time id collision (e.g. a duplicate id within the envelope) as a clean ConfigImportError, not a raw DB error', async () => {
    const envelope = cloneEnvelope();
    // Deliberately NOT the reserved "subscription" entry: that one is always `update()`d in place
    // (idempotent, see recreateConfiguration), so duplicating it wouldn't reproduce the collision —
    // every other scan mode goes through `create()`, which does collide on a repeated id.
    const original = envelope.config.scanModes.find(scanMode => scanMode.oIBusInternalId !== 'subscription');
    assert.ok(original, 'expected the fixture to include a non-reserved scan mode');
    const beforeScanModeIds = scanModeRepository
      .findAll()
      .map(scanMode => scanMode.id)
      .sort();

    // Nothing in `validateAndUpgrade` checks id uniqueness within a section, so a hand-edited/corrupted
    // file with two entries sharing an id passes validation cleanly and only fails once
    // `recreateConfiguration` tries to insert the second one under an id the first one just took.
    envelope.config.scanModes.push(structuredClone(original));

    await assert.rejects(
      () => service.importConfiguration(envelope, importerId()),
      (error: unknown) => error instanceof ConfigImportError && /writing the new configuration/.test(error.message)
    );

    assert.deepStrictEqual(
      scanModeRepository
        .findAll()
        .map(scanMode => scanMode.id)
        .sort(),
      beforeScanModeIds,
      'expected the write-time failure to roll back and leave scan modes untouched'
    );
  });

  it('rejects a malformed reserved "subscription" scan mode entry as a clean ConfigImportError, not a raw DB error', async () => {
    const envelope = cloneEnvelope();
    const subscriptionEntry = envelope.config.scanModes.find(scanMode => scanMode.oIBusInternalId === 'subscription');
    assert.ok(subscriptionEntry, 'expected the fixture to include the reserved "subscription" scan mode');
    const beforeSubscription = scanModeRepository.findById('subscription');
    assert.ok(beforeSubscription);

    // The reserved entry is deliberately validated with a shape-less schema (see SCAN_MODE_ENTRY_SCHEMA),
    // so a missing `name` passes validation and only fails at the NOT NULL column when written.
    delete (subscriptionEntry.settings as { name?: string }).name;

    await assert.rejects(
      () => service.importConfiguration(envelope, importerId()),
      (error: unknown) => error instanceof ConfigImportError && /writing the new configuration/.test(error.message)
    );

    assert.deepStrictEqual(
      scanModeRepository.findById('subscription'),
      beforeSubscription,
      'expected the write-time failure to roll back and leave the reserved scan mode untouched'
    );
  });

  it('preserves the importer even when the envelope describes their account under a different (e.g. renamed-since-export) login', async () => {
    const admin = userRepository.findByLogin('admin');
    assert.ok(admin);
    const passwordBefore = userRepository.getHashedPasswordByLogin('admin');
    const beforeUserIds = userRepository
      .list()
      .map(user => user.id)
      .sort();

    const envelope = cloneEnvelope();
    const adminEntry = envelope.config.users.find(user => user.oIBusInternalId === admin.id);
    assert.ok(adminEntry, "expected the envelope to include the importing admin's own user entry");
    // Simulates the envelope having been exported before the importer's login changed: same id,
    // different login. Matching only by login (not id) would fail to exclude this entry from
    // recreation, and `createWithHashedPassword` would then collide on the still-live primary key.
    adminEntry.settings.login = 'renamed-admin';

    await service.importConfiguration(envelope, admin.id);

    assert.strictEqual(userRepository.getHashedPasswordByLogin('admin'), passwordBefore);
    assert.ok(userRepository.findById(admin.id), 'expected the importing admin user to still exist under the same id');
    assert.strictEqual(userRepository.findByLogin('renamed-admin'), null, 'expected no second user to have been created');
    assert.deepStrictEqual(
      userRepository
        .list()
        .map(user => user.id)
        .sort(),
      beforeUserIds
    );
  });

  it('keeps every local user, with its password, when importing a configuration from OIAnalytics', async () => {
    await userRepository.create(
      { login: 'local-operator', firstName: null, lastName: null, email: null, language: 'en', timezone: 'Europe/Paris', theme: 'light' },
      'local-password',
      'test'
    );
    const usersBefore = userRepository
      .list()
      .map(user => ({ ...user, password: userRepository.getHashedPasswordByLogin(user.login) }))
      .sort((a, b) => a.id.localeCompare(b.id));
    const envelope = cloneEnvelope();
    envelope.config.users.push({
      ...envelope.config.users[0],
      oIBusInternalId: 'remote-user-id',
      settings: { ...envelope.config.users[0].settings, login: 'remote-user' }
    });

    const result = await service.importConfigurationFromOIAnalytics(envelope);

    assert.deepStrictEqual(
      userRepository
        .list()
        .map(user => ({ ...user, password: userRepository.getHashedPasswordByLogin(user.login) }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      usersBefore
    );
    assert.strictEqual(userRepository.findByLogin('remote-user'), null);
    assert.ok(
      result.warnings.some(warning => warning.includes(`${envelope.config.users.length} user(s) of the configuration were not imported`)),
      `expected a warning explaining the users were not imported, got ${JSON.stringify(result.warnings)}`
    );
    assert.ok(!result.warnings.some(warning => /random password/i.test(warning)));
    assert.deepStrictEqual(
      southConnectorRepository
        .findAllSouth()
        .map(south => south.id)
        .sort(),
      envelope.config.southConnectors.map(south => south.oIBusInternalId).sort()
    );
  });

  describe('users', () => {
    let apiTokenRepository: ApiTokenRepository;
    let userSessionRepository: UserSessionRepository;

    beforeEach(() => {
      apiTokenRepository = new ApiTokenRepository(database, auditService);
      userSessionRepository = new UserSessionRepository(database, auditService);
    });

    /** A local user created after the export of the baseline configuration, so the configuration does not describe it */
    const createLocalUser = (login: string): Promise<User> =>
      userRepository.create(
        { login, firstName: null, lastName: null, email: null, language: 'en', timezone: 'Europe/Paris', theme: 'light' },
        'local-password',
        'test'
      );

    /** Gives a user an API token and a web UI session, both deleted with the user */
    const giveTokenAndSession = (user: User): void => {
      apiTokenRepository.create(
        { name: 'integration', scopes: ['read:config'], expiresAt: null, prefix: 'oib_abcd', secretHash: `secret-hash-${user.id}` },
        user.id
      );
      userSessionRepository.create({
        userId: user.id,
        passwordFingerprint: 'fingerprint',
        userAgent: null,
        expiresAt: '2100-01-01T00:00:00.000Z',
        address: null
      });
    };

    const toExportedUser = (user: User, settings: Partial<ConfigExportDTO['config']['users'][number]['settings']> = {}) => ({
      oIBusInternalId: user.id,
      oIBusCreatedBy: user.createdBy,
      oIBusUpdatedBy: user.updatedBy,
      oIBusCreatedAt: user.createdAt,
      oIBusUpdatedAt: user.updatedAt,
      settings: {
        login: user.login,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        language: 'en' as const,
        timezone: user.timezone,
        theme: user.theme,
        ...settings
      }
    });

    const assertKeptWithTokenAndSession = (user: User, hashedPassword: string | null, login = user.login): void => {
      assert.ok(userRepository.findById(user.id), `expected user "${login}" to be kept under the same id`);
      assert.strictEqual(userRepository.getHashedPasswordByLogin(login), hashedPassword);
      assert.deepStrictEqual(
        apiTokenRepository.findAllByUser(user.id).map(token => token.name),
        ['integration']
      );
      assert.strictEqual(userSessionRepository.findAll(user.id).length, 1);
    };

    it('keeps a user the configuration describes under the same id, with its password, API tokens and sessions', async () => {
      const user = await createLocalUser('kept-by-id');
      giveTokenAndSession(user);
      const hashedPassword = userRepository.getHashedPasswordByLogin(user.login);
      const envelope = cloneEnvelope();
      // Renamed since: matched by its id
      envelope.config.users.push(toExportedUser(user, { login: 'kept-by-id-renamed', firstName: 'Jane', theme: 'dark' }));

      const result = await service.importConfiguration(envelope, importerId());

      assertKeptWithTokenAndSession(user, hashedPassword, 'kept-by-id-renamed');
      const updated = userRepository.findById(user.id)!;
      assert.strictEqual(updated.login, 'kept-by-id-renamed');
      assert.strictEqual(updated.firstName, 'Jane');
      assert.strictEqual(updated.theme, 'dark');
      assert.ok(!result.warnings.some(warning => /random password/i.test(warning)));
    });

    it('keeps a user of the same login when the configuration comes from another OIBus, where it has another id', async () => {
      const user = await createLocalUser('kept-by-login');
      giveTokenAndSession(user);
      const hashedPassword = userRepository.getHashedPasswordByLogin(user.login);
      const envelope = cloneEnvelope();
      envelope.config.users.push({ ...toExportedUser(user, { firstName: 'John' }), oIBusInternalId: 'id-in-another-oibus' });

      await service.importConfiguration(envelope, importerId());

      assertKeptWithTokenAndSession(user, hashedPassword);
      assert.strictEqual(userRepository.findById(user.id)!.firstName, 'John');
      assert.strictEqual(userRepository.findById('id-in-another-oibus'), null);
    });

    it('matches a local user once, by id before login', async () => {
      const user = await createLocalUser('matched-by-id');
      giveTokenAndSession(user);
      const envelope = cloneEnvelope();
      envelope.config.users.push(
        // Names the local user by login, but the next one names it by id: a new user, created once the local user is renamed
        { ...toExportedUser(user), oIBusInternalId: 'same-login-other-id' },
        toExportedUser(user, { login: 'matched-by-id-renamed' })
      );

      await service.importConfiguration(envelope, importerId());

      assert.strictEqual(userRepository.findById(user.id)!.login, 'matched-by-id-renamed');
      assert.strictEqual(apiTokenRepository.findAllByUser(user.id).length, 1);
      assert.strictEqual(userRepository.findById('same-login-other-id')!.login, 'matched-by-id');
    });

    it('renames kept users taking the login another kept user gives up', async () => {
      const first = await createLocalUser('chain-a');
      const second = await createLocalUser('chain-b');
      giveTokenAndSession(first);
      const envelope = cloneEnvelope();
      // The first user takes the login of the second one, renamed after it in the file
      envelope.config.users.push(toExportedUser(first, { login: 'chain-b' }), toExportedUser(second, { login: 'chain-c' }));

      await service.importConfiguration(envelope, importerId());

      assert.strictEqual(userRepository.findById(first.id)!.login, 'chain-b');
      assert.strictEqual(userRepository.findById(second.id)!.login, 'chain-c');
      assert.strictEqual(apiTokenRepository.findAllByUser(first.id).length, 1);
    });

    it('swaps the logins of two kept users', async () => {
      const first = await createLocalUser('swap-a');
      const second = await createLocalUser('swap-b');
      giveTokenAndSession(first);
      giveTokenAndSession(second);
      const envelope = cloneEnvelope();
      envelope.config.users.push(toExportedUser(first, { login: 'swap-b' }), toExportedUser(second, { login: 'swap-a' }));

      await service.importConfiguration(envelope, importerId());

      assert.strictEqual(userRepository.findById(first.id)!.login, 'swap-b');
      assert.strictEqual(userRepository.findById(second.id)!.login, 'swap-a');
      assert.strictEqual(apiTokenRepository.findAllByUser(first.id).length, 1);
      assert.strictEqual(apiTokenRepository.findAllByUser(second.id).length, 1);
    });

    it('names the local id of a user kept under another id as the one who revoked a certificate', async () => {
      const user = await createLocalUser('revoker');
      const envelope = cloneEnvelope();
      envelope.config.users.push({ ...toExportedUser(user), oIBusInternalId: 'revoker-in-another-oibus' });
      const admin = envelope.config.users.find(entry => entry.oIBusInternalId === importerId())!;
      envelope.config.users.push({ ...admin, oIBusInternalId: 'admin-in-another-oibus' });
      const [revokedByUser, revokedByImporter] = envelope.config.certificates;
      assert.ok(revokedByImporter, 'expected the fixture to include two certificates');
      Object.assign(revokedByUser.settings, {
        status: 'revoked',
        revokedAt: '2026-06-01T00:00:00.000Z',
        revokedBy: 'revoker-in-another-oibus'
      });
      Object.assign(revokedByImporter.settings, {
        status: 'revoked',
        revokedAt: '2026-06-01T00:00:00.000Z',
        revokedBy: 'admin-in-another-oibus'
      });

      await service.importConfiguration(envelope, importerId());

      assert.strictEqual(certificateRepository.findById(revokedByUser.oIBusInternalId)!.revokedBy, user.id);
      assert.strictEqual(certificateRepository.findById(revokedByImporter.oIBusInternalId)!.revokedBy, importerId());
    });

    it('does not update a kept user that did not change', async () => {
      const user = await createLocalUser('unchanged');
      const envelope = cloneEnvelope();
      envelope.config.users.push(toExportedUser(user));
      const update = mock.method(userRepository, 'update');

      await service.importConfiguration(envelope, importerId());

      assert.ok(!update.mock.calls.some(call => call.arguments[0] === user.id));
      assert.deepStrictEqual(userRepository.findById(user.id), user);
    });

    it('deletes a user the configuration does not describe, with its API tokens and sessions', async () => {
      const user = await createLocalUser('removed');
      giveTokenAndSession(user);

      await service.importConfiguration(cloneEnvelope(), importerId());

      assert.strictEqual(userRepository.findById(user.id), null);
      assert.deepStrictEqual(apiTokenRepository.findAllByUser(user.id), []);
      assert.deepStrictEqual(userSessionRepository.findAll(user.id), []);
    });

    it('creates a user the configuration adds, under its id and with a random password', async () => {
      const envelope = cloneEnvelope();
      envelope.config.users.push({
        oIBusInternalId: 'added-user-id',
        oIBusCreatedBy: '',
        oIBusUpdatedBy: '',
        oIBusCreatedAt: '',
        oIBusUpdatedAt: '',
        settings: {
          login: 'added',
          firstName: 'New',
          lastName: null,
          email: null,
          language: 'en',
          timezone: 'Europe/Paris',
          theme: 'light'
        }
      });

      const result = await service.importConfiguration(envelope, importerId());

      const created = userRepository.findById('added-user-id');
      assert.ok(created);
      assert.strictEqual(created.login, 'added');
      assert.strictEqual(created.firstName, 'New');
      assert.ok(userRepository.getHashedPasswordByLogin('added'));
      assert.deepStrictEqual(apiTokenRepository.findAllByUser('added-user-id'), []);
      assert.ok(
        result.warnings.includes(
          '1 user(s) were created with a random password (passwords are never exported); each must be reset before that user can sign in.'
        ),
        `expected a warning about the random password, got ${JSON.stringify(result.warnings)}`
      );
    });
  });
});
