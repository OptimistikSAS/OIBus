import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { EngineLoggerCommandDTO, EngineProxyCommandDTO } from '../../shared/model/api/engine.model';

import testData from '../tests/utils/test-data';
import {
  toEngineGeneralCommand,
  toEngineLoggerCommand,
  toEngineProxyCommand,
  toEngineSettingsCommand,
  toEngineTransformationCommand,
  toEngineWebServerCommand
} from './engine-command.utils';

const loggerCommand: EngineLoggerCommandDTO = {
  auditRetentionDuration: 30,
  metricsRetentionDuration: 15,
  console: { level: 'info' },
  file: { level: 'debug', maxFileSize: 10, numberOfFiles: 5 },
  database: { level: 'warn', retention: { error: 90, info: 30, debug: 7, trace: 1 } },
  loki: { level: 'error', interval: 60, address: 'http://loki:3100', username: 'oibus', password: 'plain-text' },
  oia: { level: 'silent', interval: 10 },
  syslog: { level: 'trace', host: 'syslog-host', port: 514, protocol: 'udp4' }
};

describe('engine-command utils', () => {
  describe('toEngineGeneralCommand', () => {
    it('should keep the current certification authorities of the standard validation when the command has none', () => {
      const current = { name: 'OIBus', description: null, standardCertificateAuthorities: 'bundled-and-system' as const };

      assert.deepStrictEqual(toEngineGeneralCommand({ name: 'renamed', description: 'plant' }, current), {
        name: 'renamed',
        description: 'plant',
        standardCertificateAuthorities: 'bundled-and-system'
      });
      assert.deepStrictEqual(
        toEngineGeneralCommand({ name: 'renamed', description: null, standardCertificateAuthorities: 'bundled' }, current),
        { name: 'renamed', description: null, standardCertificateAuthorities: 'bundled' }
      );
    });
  });

  describe('toEngineWebServerCommand', () => {
    const current = testData.engine.settings.webServer;

    it('should map the web server settings', () => {
      assert.deepStrictEqual(
        toEngineWebServerCommand(
          {
            port: 2223,
            authTokenDuration: '7d',
            https: { enabled: true, certificateId: 'certificateId' },
            strictTransportSecurity: true,
            allowedAddresses: [{ address: ' 10.0.0.0/8 ', description: ' Plant ' }],
            contentEndpoint: {
              enabled: false,
              allowedAddresses: [{ address: '10.0.0.12', description: 'MES' }],
              maxFileSize: 256,
              maxContentSize: 8
            }
          },
          current
        ),
        {
          port: 2223,
          authTokenDuration: '7d',
          https: { enabled: true, certificateId: 'certificateId' },
          strictTransportSecurity: true,
          allowedAddresses: [{ address: '10.0.0.0/8', description: 'Plant' }],
          contentEndpoint: {
            enabled: false,
            allowedAddresses: [{ address: '10.0.0.12', description: 'MES' }],
            maxFileSize: 256,
            maxContentSize: 8
          }
        }
      );
    });

    it('should keep the current size limits of the content endpoints when the command has none', () => {
      assert.deepStrictEqual(
        toEngineWebServerCommand({ port: 2223, authTokenDuration: '7d', contentEndpoint: { enabled: true, allowedAddresses: [] } }, current)
          .contentEndpoint,
        {
          enabled: true,
          allowedAddresses: [],
          maxFileSize: current.contentEndpoint.maxFileSize,
          maxContentSize: current.contentEndpoint.maxContentSize
        }
      );
    });

    it('should keep the current https, strict transport security, allowed addresses and content endpoint settings when the command has none', () => {
      assert.deepStrictEqual(
        toEngineWebServerCommand({ port: 2223, authTokenDuration: '7d' }, { ...current, strictTransportSecurity: true }),
        {
          port: 2223,
          authTokenDuration: '7d',
          https: current.https,
          strictTransportSecurity: true,
          allowedAddresses: current.allowedAddresses,
          contentEndpoint: current.contentEndpoint
        }
      );
    });
  });

  describe('toEngineProxyCommand', () => {
    const current = {
      ...testData.engine.settings.proxyServer,
      https: { enabled: true, certificateId: 'current-certificate-id' },
      forward: {
        ...testData.engine.settings.proxyServer.forward,
        certificateValidation: 'trusted' as const,
        trustedCertificateId: 'current-trusted-id'
      }
    };

    it('should store the given secrets, never the ones of the API command', () => {
      const command: EngineProxyCommandDTO = {
        enabled: true,
        port: 9000,
        username: 'user',
        password: 'plain-text',
        https: { enabled: true, certificateId: '' },
        forward: {
          enabled: true,
          url: 'https://forward',
          certificateValidation: 'trusted',
          trustedCertificateId: 'trusted-id',
          serverTrust: { identity: { type: 'x509', fingerprint: 'AB:CD', details: { keyType: 'rsa' } } },
          username: 'forward-user',
          password: 'plain-text'
        },
        allowedAddresses: [{ address: '192.168.3.0/24', description: 'Line 3' }],
        allowedDestinations: [{ host: ' Historian.plant.local ', port: 443, description: ' Historian ' }]
      };
      assert.deepStrictEqual(toEngineProxyCommand(command, { proxyPassword: 'hashed', forwardProxyPassword: 'encrypted' }, current), {
        enabled: true,
        port: 9000,
        username: 'user',
        password: 'hashed',
        https: { enabled: true, certificateId: null },
        forward: {
          enabled: true,
          url: 'https://forward',
          certificateValidation: 'trusted',
          trustedCertificateId: 'trusted-id',
          username: 'forward-user',
          password: 'encrypted'
        },
        allowedAddresses: [{ address: '192.168.3.0/24', description: 'Line 3' }],
        allowedDestinations: [{ host: 'Historian.plant.local', port: 443, description: 'Historian' }]
      });
    });

    it('should select no trusted certificate with the standard validation', () => {
      const command: EngineProxyCommandDTO = {
        enabled: true,
        forward: { enabled: true, url: 'https://forward', certificateValidation: 'standard', trustedCertificateId: 'trusted-id' }
      };
      const result = toEngineProxyCommand(command, { proxyPassword: null, forwardProxyPassword: null }, current);
      assert.strictEqual(result.forward.certificateValidation, 'standard');
      assert.strictEqual(result.forward.trustedCertificateId, null);
    });

    it('should turn omitted values into nulls, and keep the current https, validation, allowed addresses and destinations', () => {
      assert.deepStrictEqual(
        toEngineProxyCommand({ enabled: true, forward: { enabled: false } }, { proxyPassword: null, forwardProxyPassword: null }, current),
        {
          enabled: true,
          port: null,
          username: null,
          password: null,
          https: current.https,
          forward: {
            enabled: false,
            url: null,
            certificateValidation: 'trusted',
            trustedCertificateId: 'current-trusted-id',
            username: null,
            password: null
          },
          allowedAddresses: current.allowedAddresses,
          allowedDestinations: current.allowedDestinations
        }
      );
    });

    it('should fall back to a disabled forward proxy when the command has none', () => {
      assert.deepStrictEqual(
        toEngineProxyCommand({ enabled: true, port: 8081 }, { proxyPassword: null, forwardProxyPassword: 'ignored' }, current),
        {
          enabled: true,
          port: 8081,
          username: null,
          password: null,
          https: current.https,
          forward: {
            enabled: false,
            url: null,
            certificateValidation: 'trusted',
            trustedCertificateId: 'current-trusted-id',
            username: null,
            password: null
          },
          allowedAddresses: current.allowedAddresses,
          allowedDestinations: current.allowedDestinations
        }
      );
    });
  });

  describe('toEngineLoggerCommand', () => {
    const current = {
      loki: { certificateValidation: 'trusted' as const, trustedCertificateId: 'current-certificate' },
      syslog: {
        certificateValidation: 'trusted' as const,
        trustedCertificateId: 'current-syslog-certificate',
        clientCertificateId: 'current-client-certificate'
      }
    };

    it('should map every logger section and store the given Loki secret', () => {
      assert.deepStrictEqual(
        toEngineLoggerCommand(
          { ...loggerCommand, loki: { ...loggerCommand.loki, certificateValidation: 'standard', trustedCertificateId: null } },
          { lokiPassword: 'encrypted' },
          current
        ),
        {
          ...loggerCommand,
          loki: { ...loggerCommand.loki, certificateValidation: 'standard', trustedCertificateId: null, password: 'encrypted' },
          // the command predates the TLS settings of syslog: the current ones are kept
          syslog: { ...loggerCommand.syslog, ...current.syslog }
        }
      );
    });

    it('should turn omitted values into nulls, keeping the current certificate validation of Loki and syslog', () => {
      const command: EngineLoggerCommandDTO = {
        ...loggerCommand,
        loki: { level: 'silent', interval: 60 },
        syslog: { level: 'silent', port: 514, protocol: 'tcp' }
      };
      const result = toEngineLoggerCommand(command, { lokiPassword: null }, current);
      assert.deepStrictEqual(result.loki, {
        level: 'silent',
        interval: 60,
        address: null,
        certificateValidation: 'trusted',
        trustedCertificateId: 'current-certificate',
        username: null,
        password: null
      });
      assert.deepStrictEqual(result.syslog, {
        level: 'silent',
        host: null,
        port: 514,
        protocol: 'tcp',
        certificateValidation: 'trusted',
        trustedCertificateId: 'current-syslog-certificate',
        clientCertificateId: 'current-client-certificate'
      });
    });

    it('should map the TLS settings of syslog, the trusted certificate only with the trusted validation', () => {
      const tls = { ...loggerCommand.syslog, protocol: 'tls' as const, host: 'syslog' };
      const trusted = toEngineLoggerCommand(
        {
          ...loggerCommand,
          syslog: { ...tls, certificateValidation: 'trusted', trustedCertificateId: 'certificate', clientCertificateId: 'client' }
        },
        { lokiPassword: null },
        current
      );
      assert.deepStrictEqual(trusted.syslog, {
        ...tls,
        certificateValidation: 'trusted',
        trustedCertificateId: 'certificate',
        clientCertificateId: 'client'
      });
      const standard = toEngineLoggerCommand(
        {
          ...loggerCommand,
          syslog: { ...tls, certificateValidation: 'standard', trustedCertificateId: 'certificate', clientCertificateId: '' }
        },
        { lokiPassword: null },
        current
      );
      assert.deepStrictEqual(standard.syslog, {
        ...tls,
        certificateValidation: 'standard',
        trustedCertificateId: null,
        clientCertificateId: null
      });
    });

    it('should keep the trusted certificate of Loki only with the trusted validation', () => {
      const trusted = toEngineLoggerCommand(
        { ...loggerCommand, loki: { ...loggerCommand.loki, certificateValidation: 'trusted', trustedCertificateId: 'certificate' } },
        { lokiPassword: null },
        current
      );
      assert.equal(trusted.loki.trustedCertificateId, 'certificate');
      const standard = toEngineLoggerCommand(
        { ...loggerCommand, loki: { ...loggerCommand.loki, certificateValidation: 'standard', trustedCertificateId: 'certificate' } },
        { lokiPassword: null },
        current
      );
      assert.equal(standard.loki.trustedCertificateId, null);
    });
  });

  describe('toEngineSettingsCommand', () => {
    it('should map every section, keeping the retention durations at the top level only', () => {
      const command = {
        ...testData.engine.command,
        auditRetentionDuration: 45,
        metricsRetentionDuration: 20,
        logger: { ...loggerCommand, auditRetentionDuration: 12, metricsRetentionDuration: 6 }
      };
      const result = toEngineSettingsCommand(
        command,
        {
          proxyPassword: 'hashed',
          forwardProxyPassword: 'encrypted',
          lokiPassword: 'secret'
        },
        testData.engine.settings
      );

      assert.strictEqual(result.auditRetentionDuration, 45);
      assert.strictEqual(result.metricsRetentionDuration, 20);
      assert.deepStrictEqual(result.general, {
        name: command.general.name,
        description: command.general.description,
        standardCertificateAuthorities: testData.engine.settings.general.standardCertificateAuthorities
      });
      assert.deepStrictEqual(result.webServer, toEngineWebServerCommand(command.webServer, testData.engine.settings.webServer));
      assert.deepStrictEqual(
        result.proxyServer,
        toEngineProxyCommand(
          command.proxyServer,
          { proxyPassword: 'hashed', forwardProxyPassword: 'encrypted' },
          testData.engine.settings.proxyServer
        )
      );
      const {
        auditRetentionDuration: _audit,
        metricsRetentionDuration: _metrics,
        ...logger
      } = toEngineLoggerCommand(loggerCommand, { lokiPassword: 'secret' }, testData.engine.settings.logger);
      assert.deepStrictEqual(result.logger, logger);
      assert.deepStrictEqual(result.transformation, command.transformation);
    });

    it('should map the transformation settings of the command', () => {
      const transformation = {
        largeFileSize: 8,
        maxConcurrentLargeFiles: 1,
        maxConcurrentCustomTransformers: 2,
        customTransformerMemory: 128
      };
      const result = toEngineSettingsCommand(
        { ...testData.engine.command, transformation },
        { proxyPassword: null, forwardProxyPassword: null, lokiPassword: null },
        testData.engine.settings
      );
      assert.deepStrictEqual(result.transformation, transformation);
    });
  });

  describe('toEngineTransformationCommand', () => {
    it('should keep only the transformation settings', () => {
      const transformation = {
        largeFileSize: 8,
        maxConcurrentLargeFiles: 1,
        maxConcurrentCustomTransformers: 2,
        customTransformerMemory: 128
      };
      assert.deepStrictEqual(toEngineTransformationCommand({ ...transformation, other: true } as typeof transformation), transformation);
    });
  });
});
