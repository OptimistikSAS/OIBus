import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import type { Database } from 'better-sqlite3';

import type { EngineLoggerCommandDTO, EngineSettingsCommandDTO } from '../../../shared/model/api/engine.model';

import { version } from '../../../package.json';
import type { EngineSettings } from '../../model/engine.model';
import type AuditService from '../../service/audit.service';
import { toEngineLoggerCommand, toEngineSettingsCommand, toEngineWebServerCommand } from '../../service/engine-command.utils';
import { emptyDatabase, initDatabase } from '../../tests/utils/database-utils';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createAuditServiceMock, stripAuditFields } from '../../tests/utils/test-utils';
import EngineRepository from './engine.repository';

type EngineSection = 'engine_general' | 'engine_web_server' | 'engine_transformation' | 'engine_proxy_server' | 'engine_logging';

/** The repository stores the secrets it is given: these build its commands from the API fixtures, secrets as-is. */
const toSettingsCommand = (command: EngineSettingsCommandDTO) =>
  toEngineSettingsCommand(
    command,
    {
      proxyPassword: command.proxyServer.password ?? null,
      forwardProxyPassword: command.proxyServer.forward?.password ?? null,
      lokiPassword: command.logger.loki.password ?? null
    },
    testData.engine.settings
  );
const toLoggerCommand = (command: EngineLoggerCommandDTO) =>
  toEngineLoggerCommand(command, { lokiPassword: command.loki.password ?? null }, testData.engine.settings.logger);

/**
 * Mirrors EngineRepository's audited sections: the audit trail must never carry proxyServer.password,
 * proxyServer.forward.password or logger.loki.password in the clear.
 */
function auditedSection(settings: EngineSettings | null, section: EngineSection): Record<string, unknown> {
  switch (section) {
    case 'engine_general':
      return { ...settings!.general };
    case 'engine_web_server':
      return { ...settings!.webServer };
    case 'engine_transformation':
      return { ...settings!.transformation };
    case 'engine_proxy_server':
      return { ...settings!.proxyServer, password: '', forward: { ...settings!.proxyServer.forward, password: '' } };
    case 'engine_logging':
      return {
        ...settings!.logger,
        loki: { ...settings!.logger.loki, password: '' },
        auditRetentionDuration: settings!.auditRetentionDuration,
        metricsRetentionDuration: settings!.metricsRetentionDuration
      };
  }
}

const TEST_DB_PATH = 'src/tests/test-config-engine.db';

let database: Database;
describe('EngineRepository with populated database', () => {
  before(async () => {
    database = await initDatabase('config', true, TEST_DB_PATH);
  });

  after(async () => {
    database.close();
    await emptyDatabase('config', TEST_DB_PATH);
  });

  describe('Engine', () => {
    let repository: EngineRepository;
    let auditService: Mocked<AuditService>;

    beforeEach(() => {
      auditService = createAuditServiceMock();
      repository = new EngineRepository(database, auditService, '3.5.0');
    });

    /** The arguments of every audit record made in the test. */
    const recorded = () => auditService.record.mock.calls.map(call => call.arguments);

    it('should properly get the engine settings', () => {
      assert.deepStrictEqual(repository.get(), testData.engine.settings);
    });

    it('should update engine settings', () => {
      const command = { ...testData.engine.command, general: { name: 'updated engine', description: 'updated description' } };
      const {
        auditRetentionDuration: _loggerAuditRetentionDuration,
        metricsRetentionDuration: _loggerMetricsRetentionDuration,
        ...loggerOnly
      } = command.logger;
      const before = repository.get();
      repository.update(toSettingsCommand(command), testData.users.list[0].id);
      const after = repository.get();
      assert.deepStrictEqual(stripAuditFields(after), {
        id: testData.engine.settings.id,
        version: testData.engine.settings.version,
        launcherVersion: testData.engine.settings.launcherVersion,
        auditRetentionDuration: null,
        metricsRetentionDuration: null,
        general: { name: 'updated engine', description: 'updated description', standardCertificateAuthorities: 'bundled' },
        webServer: {
          port: command.webServer.port,
          authTokenDuration: command.webServer.authTokenDuration,
          https: testData.engine.settings.webServer.https,
          strictTransportSecurity: false,
          allowedAddresses: testData.engine.settings.webServer.allowedAddresses,
          contentEndpoint: testData.engine.settings.webServer.contentEndpoint
        },
        // Not in the command: kept
        transformation: testData.engine.settings.transformation,
        proxyServer: {
          enabled: command.proxyServer.enabled,
          port: command.proxyServer.port,
          https: testData.engine.settings.proxyServer.https,
          forward: {
            enabled: command.proxyServer.forward!.enabled,
            url: command.proxyServer.forward!.url,
            certificateValidation: testData.engine.settings.proxyServer.forward.certificateValidation,
            trustedCertificateId: testData.engine.settings.proxyServer.forward.trustedCertificateId,
            username: command.proxyServer.forward!.username,
            password: command.proxyServer.forward!.password
          },
          username: command.proxyServer.username,
          password: command.proxyServer.password,
          allowedAddresses: testData.engine.settings.proxyServer.allowedAddresses,
          allowedDestinations: testData.engine.settings.proxyServer.allowedDestinations
        },
        logger: loggerOnly
      });

      // One audit entry per changed section: the web server settings are unchanged, so not recorded
      const calls = recorded();
      assert.deepStrictEqual(
        calls.map(call => call[0]),
        ['engine_general', 'engine_proxy_server', 'engine_logging']
      );
      assert.deepStrictEqual(calls[0], [
        'engine_general',
        after!.id,
        'UPDATE',
        { ...before!.general },
        { name: 'updated engine', description: 'updated description', standardCertificateAuthorities: 'bundled' },
        testData.users.list[0].id
      ]);
      // Passwords are never recorded, but their change is (they are cleared by this command)
      assert.deepStrictEqual(calls[1], [
        'engine_proxy_server',
        after!.id,
        'UPDATE',
        auditedSection(before, 'engine_proxy_server'),
        {
          ...auditedSection(after, 'engine_proxy_server'),
          password: '<changed>',
          forward: { ...after!.proxyServer.forward, password: '<changed>' }
        },
        testData.users.list[0].id
      ]);
      assert.deepStrictEqual(calls[2], [
        'engine_logging',
        after!.id,
        'UPDATE',
        auditedSection(before, 'engine_logging'),
        { ...auditedSection(after, 'engine_logging'), loki: { ...after!.logger.loki, password: '<changed>' } },
        testData.users.list[0].id
      ]);
    });

    it('should round-trip auditRetentionDuration on update', () => {
      const command = { ...testData.engine.command, auditRetentionDuration: 45 };
      repository.update(toSettingsCommand(command), testData.users.list[0].id);
      const after = repository.get();
      assert.strictEqual(after!.auditRetentionDuration, 45);

      // Reset back to null so subsequent tests relying on the default fixture are unaffected
      repository.update(toSettingsCommand(testData.engine.command), testData.users.list[0].id);
      assert.strictEqual(repository.get()!.auditRetentionDuration, null);
    });

    it('should round-trip metricsRetentionDuration on update', () => {
      repository.update(toSettingsCommand({ ...testData.engine.command, metricsRetentionDuration: 7 }), testData.users.list[0].id);
      assert.strictEqual(repository.get()!.metricsRetentionDuration, 7);

      // Reset back to the fixture value so subsequent tests are unaffected
      repository.update(
        toSettingsCommand({ ...testData.engine.command, metricsRetentionDuration: testData.engine.settings.metricsRetentionDuration }),
        testData.users.list[0].id
      );
      assert.strictEqual(repository.get()!.metricsRetentionDuration, testData.engine.settings.metricsRetentionDuration);
    });

    it('should update general settings only', () => {
      const before = repository.get();
      repository.updateGeneral(
        { name: 'my new name', description: null, standardCertificateAuthorities: 'bundled-and-system' },
        testData.users.list[0].id
      );
      const after = repository.get();
      assert.deepStrictEqual(after!.general, {
        name: 'my new name',
        description: null,
        standardCertificateAuthorities: 'bundled-and-system'
      });

      assert.deepStrictEqual(recorded(), [
        [
          'engine_general',
          after!.id,
          'UPDATE',
          auditedSection(before, 'engine_general'),
          auditedSection(after, 'engine_general'),
          testData.users.list[0].id
        ]
      ]);
    });

    it('should update web server port only', () => {
      const before = repository.get();
      repository.updateWebServer(
        toEngineWebServerCommand(testData.engine.webServerCommand, testData.engine.settings.webServer),
        testData.users.list[0].id
      );
      const after = repository.get();
      assert.strictEqual(after!.webServer.port, testData.engine.webServerCommand.port);
      assert.deepStrictEqual(after!.webServer.https, testData.engine.webServerCommand.https);
      assert.deepStrictEqual(after!.webServer.allowedAddresses, testData.engine.webServerCommand.allowedAddresses);
      assert.deepStrictEqual(after!.webServer.contentEndpoint, testData.engine.webServerCommand.contentEndpoint);

      assert.deepStrictEqual(recorded(), [
        [
          'engine_web_server',
          after!.id,
          'UPDATE',
          auditedSection(before, 'engine_web_server'),
          auditedSection(after, 'engine_web_server'),
          testData.users.list[0].id
        ]
      ]);
    });

    it('should update the transformation settings in the engine settings', () => {
      const transformation = {
        largeFileSize: 8,
        maxConcurrentLargeFiles: 1,
        maxConcurrentCustomTransformers: 2,
        customTransformerMemory: 128
      };
      repository.update(toSettingsCommand({ ...testData.engine.command, transformation }), testData.users.list[0].id);
      assert.deepStrictEqual(repository.get()!.transformation, transformation);

      repository.update(
        toSettingsCommand({ ...testData.engine.command, transformation: testData.engine.settings.transformation }),
        testData.users.list[0].id
      );
      assert.deepStrictEqual(repository.get()!.transformation, testData.engine.settings.transformation);
    });

    it('should update transformation settings only', () => {
      const before = repository.get();
      const transformation = {
        largeFileSize: 64,
        maxConcurrentLargeFiles: 1,
        maxConcurrentCustomTransformers: 8,
        customTransformerMemory: 1024
      };
      repository.updateTransformation(transformation, testData.users.list[0].id);
      const after = repository.get();
      assert.deepStrictEqual(after!.transformation, transformation);
      assert.deepStrictEqual({ ...after!, transformation: before!.transformation, updatedAt: before!.updatedAt }, before);

      assert.deepStrictEqual(recorded(), [
        [
          'engine_transformation',
          after!.id,
          'UPDATE',
          auditedSection(before, 'engine_transformation'),
          auditedSection(after, 'engine_transformation'),
          testData.users.list[0].id
        ]
      ]);
      repository.updateTransformation(testData.engine.settings.transformation, testData.users.list[0].id);
    });

    it('should update proxy settings with proxy disabled', () => {
      const disabledForward = {
        enabled: false,
        url: null,
        certificateValidation: 'standard' as const,
        trustedCertificateId: null,
        username: null,
        password: null
      };
      const before = repository.get();
      repository.updateProxy(
        {
          enabled: false,
          port: null,
          username: null,
          password: null,
          https: { enabled: false, certificateId: null },
          forward: disabledForward,
          allowedAddresses: [],
          allowedDestinations: []
        },
        testData.users.list[0].id
      );
      const result = repository.get()!;
      assert.strictEqual(result.proxyServer.enabled, false);
      assert.strictEqual(result.proxyServer.port, null);
      assert.deepStrictEqual(result.proxyServer.allowedAddresses, []);

      assert.deepStrictEqual(recorded(), [
        [
          'engine_proxy_server',
          result.id,
          'UPDATE',
          auditedSection(before, 'engine_proxy_server'),
          auditedSection(result, 'engine_proxy_server'),
          testData.users.list[0].id
        ]
      ]);
    });

    it('should update proxy settings with proxy enabled', () => {
      const disabledForward = {
        enabled: false,
        url: null,
        certificateValidation: 'standard' as const,
        trustedCertificateId: null,
        username: null,
        password: null
      };
      repository.updateProxy(
        {
          enabled: true,
          port: 8080,
          username: null,
          password: null,
          https: { enabled: true, certificateId: 'certificate-id' },
          forward: {
            ...disabledForward,
            enabled: true,
            url: 'https://upstream:8443',
            certificateValidation: 'trusted',
            trustedCertificateId: 'trusted-certificate-id'
          },
          allowedAddresses: [{ address: '10.0.0.0/8', description: 'Plant' }],
          allowedDestinations: [{ host: 'historian.plant.local', port: 443, description: 'Historian' }]
        },
        testData.users.list[0].id
      );
      const result = repository.get()!;
      assert.strictEqual(result.proxyServer.enabled, true);
      assert.strictEqual(result.proxyServer.port, 8080);
      assert.deepStrictEqual(result.proxyServer.https, { enabled: true, certificateId: 'certificate-id' });
      assert.deepStrictEqual(result.proxyServer.forward, {
        ...disabledForward,
        enabled: true,
        url: 'https://upstream:8443',
        certificateValidation: 'trusted',
        trustedCertificateId: 'trusted-certificate-id'
      });
      assert.deepStrictEqual(result.proxyServer.allowedAddresses, [{ address: '10.0.0.0/8', description: 'Plant' }]);
      assert.deepStrictEqual(result.proxyServer.allowedDestinations, [
        { host: 'historian.plant.local', port: 443, description: 'Historian' }
      ]);
    });

    it('should update logger settings only', () => {
      const before = repository.get();
      repository.updateLogger(toLoggerCommand(testData.engine.loggerCommand), testData.users.list[0].id);
      const after = repository.get();
      const { auditRetentionDuration, metricsRetentionDuration, ...loggerOnly } = testData.engine.loggerCommand;
      assert.deepStrictEqual(after!.logger, loggerOnly);
      assert.strictEqual(after!.auditRetentionDuration, auditRetentionDuration);
      assert.strictEqual(after!.metricsRetentionDuration, metricsRetentionDuration);

      assert.deepStrictEqual(recorded(), [
        [
          'engine_logging',
          after!.id,
          'UPDATE',
          auditedSection(before, 'engine_logging'),
          auditedSection(after, 'engine_logging'),
          testData.users.list[0].id
        ]
      ]);
    });

    it('should persist and return the audit retention duration set through updateLogger', () => {
      const loggerCommandWithRetention = { ...testData.engine.loggerCommand, auditRetentionDuration: 30 };
      repository.updateLogger(toLoggerCommand(loggerCommandWithRetention), testData.users.list[0].id);
      const after = repository.get();
      assert.strictEqual(after!.auditRetentionDuration, 30);

      // Reset back to the shared fixture so subsequent tests are unaffected
      repository.updateLogger(toLoggerCommand(testData.engine.loggerCommand), testData.users.list[0].id);
    });

    it('should never persist a real loki password in the audit trail', () => {
      const loggerCommandWithRealPassword = {
        ...testData.engine.loggerCommand,
        loki: { ...testData.engine.loggerCommand.loki, password: 'super-secret-loki-password' }
      };
      repository.updateLogger(toLoggerCommand(loggerCommandWithRealPassword), testData.users.list[0].id);
      const after = repository.get();
      // The password is genuinely stored (readable back through get())...
      assert.strictEqual(after!.logger.loki.password, 'super-secret-loki-password');

      // ...but never persisted in clear in the audit trail: only its change is
      const calls = recorded();
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0][0], 'engine_logging');
      assert.deepStrictEqual((calls[0][3] as { loki: { password: string } }).loki.password, '');
      assert.deepStrictEqual((calls[0][4] as { loki: { password: string } }).loki.password, '<changed>');

      // Reset back to the shared fixture so subsequent tests are unaffected
      repository.updateLogger(toLoggerCommand(testData.engine.loggerCommand), testData.users.list[0].id);
    });

    it('should not record anything when a section is saved without changes', () => {
      const current = repository.get()!;
      repository.updateGeneral(current.general, testData.users.list[0].id);
      repository.updateWebServer(current.webServer, testData.users.list[0].id);
      assert.deepStrictEqual(recorded(), []);
    });

    it('should record a proxy password only change without the password', () => {
      const current = repository.get()!;
      repository.updateProxy({ ...current.proxyServer, password: 'new-hashed-password' }, testData.users.list[0].id);
      assert.deepStrictEqual(recorded(), [
        [
          'engine_proxy_server',
          current.id,
          'UPDATE',
          auditedSection(current, 'engine_proxy_server'),
          { ...auditedSection(current, 'engine_proxy_server'), password: '<changed>' },
          testData.users.list[0].id
        ]
      ]);
    });

    it('should not call the audit service when updating the version', () => {
      repository.updateVersion('9.9.100', '9.9.100');
      assert.deepStrictEqual(recorded(), []);
    });

    it('should update version', () => {
      repository.updateVersion('9.9.99', '9.9.99');
      assert.strictEqual(repository.get()!.version, '9.9.99');
    });
  });
});

describe('EngineRepository with empty database', () => {
  before(async () => {
    database = await initDatabase('config', false, TEST_DB_PATH);
  });

  after(async () => {
    database.close();
    await emptyDatabase('config', TEST_DB_PATH);
  });

  describe('Engine', () => {
    it('should properly init engine settings table with default port', () => {
      const repository = new EngineRepository(database, createAuditServiceMock(), '3.5.0');
      const result = stripAuditFields(repository.get());

      assert.ok(result);
      assert.ok(result.id);
      assert.strictEqual(result.version, version);
      assert.strictEqual(result.launcherVersion, '3.5.0');
      assert.strictEqual(result.auditRetentionDuration, 90);
      assert.strictEqual(result.general.name, 'OIBus');
      assert.strictEqual(result.webServer.port, 2223);
      // A new OIBus serves HTTPS, with a certificate generated when it starts
      assert.deepStrictEqual(result.webServer.https, {
        enabled: true,
        certificateId: null
      });
      // Only the local connections are allowed, and the content endpoints are disabled
      assert.deepStrictEqual(result.webServer.allowedAddresses, []);
      assert.deepStrictEqual(result.webServer.contentEndpoint, {
        enabled: false,
        allowedAddresses: [],
        maxFileSize: 1024,
        maxContentSize: 20
      });
      // The limits the transformations had before they were settings
      assert.deepStrictEqual(result.transformation, {
        largeFileSize: 16,
        maxConcurrentLargeFiles: 2,
        maxConcurrentCustomTransformers: 3,
        customTransformerMemory: 256
      });
      assert.deepStrictEqual(result.proxyServer.allowedAddresses, []);
      assert.strictEqual(result.proxyServer.enabled, false);
      assert.strictEqual(result.proxyServer.port, 9000);
      assert.strictEqual(result.proxyServer.username, null);
      assert.strictEqual(result.proxyServer.password, null);
      assert.strictEqual(result.proxyServer.forward.enabled, false);
      assert.strictEqual(result.proxyServer.forward.url, null);
      assert.strictEqual(result.proxyServer.forward.username, null);
      assert.strictEqual(result.proxyServer.forward.password, null);
      assert.deepStrictEqual(result.logger, {
        console: { level: 'silent' },
        file: { level: 'info', maxFileSize: 50, numberOfFiles: 5 },
        database: { level: 'info', retention: { error: 90, info: 30, debug: 7, trace: 1 } },
        loki: {
          level: 'silent',
          interval: 60,
          address: '',
          certificateValidation: 'standard',
          trustedCertificateId: null,
          username: '',
          password: ''
        },
        oia: { level: 'silent', interval: 10 },
        syslog: {
          level: 'silent',
          host: '',
          port: 514,
          protocol: 'udp4',
          certificateValidation: 'standard',
          trustedCertificateId: null,
          clientCertificateId: null
        }
      });
    });

    it('should use a custom port when provided', () => {
      const repository = new EngineRepository(database, createAuditServiceMock(), '3.5.0', 3000);
      // createDefault is a no-op because the record already exists from the previous test
      assert.strictEqual(repository.get()!.webServer.port, 2223);
    });
  });
});

describe('EngineRepository with custom default port', () => {
  const CUSTOM_PORT_DB_PATH = 'src/tests/test-config-engine-custom.db';
  let db: Database;

  before(async () => {
    db = await initDatabase('config', false, CUSTOM_PORT_DB_PATH);
  });

  after(async () => {
    db.close();
    await emptyDatabase('config', CUSTOM_PORT_DB_PATH);
  });

  it('should seed engine settings with a custom port, name and https', () => {
    const repository = new EngineRepository(db, createAuditServiceMock(), '3.5.0', 3000, 'My OIBus', false);
    assert.strictEqual(repository.get()!.webServer.port, 3000);
    assert.strictEqual(repository.get()!.general.name, 'My OIBus');
    assert.strictEqual(repository.get()!.webServer.https.enabled, false);
  });
});
