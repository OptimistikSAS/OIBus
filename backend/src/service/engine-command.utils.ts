import type {
  EngineGeneralCommandDTO,
  EngineLoggerCommandDTO,
  EngineProxyCommandDTO,
  EngineSettingsCommandDTO,
  EngineTransformationCommandDTO,
  EngineWebServerCommandDTO
} from '../../shared/model/api/engine.model';
import type { AllowedAddress, AllowedDestination } from '../../shared/model/domain/engine.model';
import type { ServerCertificateValidation } from '../../shared/model/domain/server-identity.model';

import type {
  EngineGeneralCommand,
  EngineLoggerCommand,
  EngineProxyCommand,
  EngineSettingsCommand,
  EngineTransformationCommand,
  EngineWebServerCommand
} from '../model/engine.model';

/*
 * Maps the engine settings API commands to what the engine repository persists. Secrets are never taken from the
 * API command: each caller resolves them (encrypt/hash a new one, keep the current one, clear it, ...) and passes
 * the value to store.
 */

export interface EngineSecrets {
  proxyPassword: string | null;
  forwardProxyPassword: string | null;
  lokiPassword: string | null;
}

/** Keeps only the fields of the allowed addresses, trimmed */
export const toAllowedAddresses = (allowedAddresses: Array<AllowedAddress>): Array<AllowedAddress> =>
  allowedAddresses.map(({ address, description }) => ({ address: address.trim(), description: description?.trim() ?? '' }));

/** Keeps only the fields of the allowed destinations, trimmed, a missing port allowing every port */
export const toAllowedDestinations = (allowedDestinations: Array<AllowedDestination>): Array<AllowedDestination> =>
  allowedDestinations.map(({ host, port, description }) => ({
    host: host.trim(),
    port: port ?? null,
    description: description?.trim() ?? ''
  }));

/**
 * The standard certificate authorities are optional in the API command (callers predating them, like OIAnalytics, don't send
 * them): the current ones are then kept.
 */
export const toEngineGeneralCommand = (command: EngineGeneralCommandDTO, current: EngineGeneralCommand): EngineGeneralCommand => ({
  name: command.name,
  description: command.description,
  standardCertificateAuthorities: command.standardCertificateAuthorities ?? current.standardCertificateAuthorities
});

/**
 * The HTTPS, Strict-Transport-Security, allowed addresses and content endpoint settings, and the size limits of the content
 * endpoints, are optional in the API command (callers predating them, like OIAnalytics, don't send them): the current ones
 * are then kept.
 */
export const toEngineWebServerCommand = (command: EngineWebServerCommandDTO, current: EngineWebServerCommand): EngineWebServerCommand => ({
  port: command.port,
  authTokenDuration: command.authTokenDuration,
  https: command.https
    ? {
        enabled: command.https.enabled,
        certificateId: command.https.certificateId || null
      }
    : current.https,
  strictTransportSecurity: command.strictTransportSecurity ?? current.strictTransportSecurity,
  allowedAddresses: command.allowedAddresses ? toAllowedAddresses(command.allowedAddresses) : current.allowedAddresses,
  contentEndpoint: command.contentEndpoint
    ? {
        enabled: command.contentEndpoint.enabled,
        allowedAddresses: toAllowedAddresses(command.contentEndpoint.allowedAddresses),
        maxFileSize: command.contentEndpoint.maxFileSize ?? current.contentEndpoint.maxFileSize,
        maxContentSize: command.contentEndpoint.maxContentSize ?? current.contentEndpoint.maxContentSize
      }
    : current.contentEndpoint
});

export const toEngineTransformationCommand = (command: EngineTransformationCommandDTO): EngineTransformationCommand => ({
  largeFileSize: command.largeFileSize,
  maxConcurrentLargeFiles: command.maxConcurrentLargeFiles,
  maxConcurrentCustomTransformers: command.maxConcurrentCustomTransformers,
  customTransformerMemory: command.customTransformerMemory
});

/**
 * The HTTPS settings, the allowed addresses and destinations and the certificate validation of the forward proxy are optional in the API
 * command (callers predating them don't send them): the current ones are then kept. The identity trusted in the form
 * (`forward.serverTrust`) is not persisted: the caller adds it to the store first, and selects it.
 */
export const toEngineProxyCommand = (
  command: EngineProxyCommandDTO,
  secrets: Pick<EngineSecrets, 'proxyPassword' | 'forwardProxyPassword'>,
  current: EngineProxyCommand
): EngineProxyCommand => ({
  enabled: command.enabled,
  port: command.port ?? null,
  username: command.username ?? null,
  password: secrets.proxyPassword,
  https: command.https ? { enabled: command.https.enabled, certificateId: command.https.certificateId || null } : current.https,
  forward: command.forward
    ? {
        enabled: command.forward.enabled,
        url: command.forward.url ?? null,
        certificateValidation: command.forward.certificateValidation ?? current.forward.certificateValidation,
        trustedCertificateId:
          (command.forward.certificateValidation === undefined
            ? current.forward.trustedCertificateId
            : command.forward.certificateValidation === 'trusted'
              ? command.forward.trustedCertificateId
              : null) || null,
        username: command.forward.username ?? null,
        password: secrets.forwardProxyPassword
      }
    : {
        enabled: false,
        url: null,
        certificateValidation: current.forward.certificateValidation,
        trustedCertificateId: current.forward.trustedCertificateId,
        username: null,
        password: null
      },
  allowedAddresses: command.allowedAddresses ? toAllowedAddresses(command.allowedAddresses) : current.allowedAddresses,
  allowedDestinations: command.allowedDestinations ? toAllowedDestinations(command.allowedDestinations) : current.allowedDestinations
});

/**
 * The certificate validation of Loki and syslog, and the client certificate of syslog, are optional in the API command
 * (callers predating them don't send them): the current ones are then kept. The identity trusted in the form
 * (`loki.serverTrust`, `syslog.serverTrust`) is not persisted: the caller adds it to the store first, and selects it.
 */
export const toEngineLoggerCommand = (
  command: EngineLoggerCommandDTO,
  secrets: Pick<EngineSecrets, 'lokiPassword'>,
  current: {
    loki: Pick<EngineLoggerCommand['loki'], 'certificateValidation' | 'trustedCertificateId'>;
    syslog: Pick<EngineLoggerCommand['syslog'], 'certificateValidation' | 'trustedCertificateId' | 'clientCertificateId'>;
  }
): EngineLoggerCommand => ({
  auditRetentionDuration: command.auditRetentionDuration,
  metricsRetentionDuration: command.metricsRetentionDuration,
  console: { level: command.console.level },
  file: { level: command.file.level, maxFileSize: command.file.maxFileSize, numberOfFiles: command.file.numberOfFiles },
  database: { level: command.database.level, retention: { ...command.database.retention } },
  loki: {
    level: command.loki.level,
    interval: command.loki.interval,
    address: command.loki.address ?? null,
    ...toCertificateValidation(command.loki, current.loki),
    username: command.loki.username ?? null,
    password: secrets.lokiPassword
  },
  oia: { level: command.oia.level, interval: command.oia.interval },
  syslog: {
    level: command.syslog.level,
    host: command.syslog.host ?? null,
    port: command.syslog.port,
    protocol: command.syslog.protocol,
    ...toCertificateValidation(command.syslog, current.syslog),
    clientCertificateId:
      (command.syslog.clientCertificateId === undefined ? current.syslog.clientCertificateId : command.syslog.clientCertificateId) || null
  }
});

/**
 * The certificate validation of a log export, the current one when the command omits it: the trusted certificate is only
 * kept with the `trusted` validation
 */
const toCertificateValidation = (
  command: { certificateValidation?: ServerCertificateValidation; trustedCertificateId?: string | null },
  current: { certificateValidation: ServerCertificateValidation; trustedCertificateId: string | null }
): { certificateValidation: ServerCertificateValidation; trustedCertificateId: string | null } => ({
  certificateValidation: command.certificateValidation ?? current.certificateValidation,
  trustedCertificateId:
    (command.certificateValidation === undefined
      ? current.trustedCertificateId
      : command.certificateValidation === 'trusted'
        ? command.trustedCertificateId
        : null) || null
});

export const toEngineSettingsCommand = (
  command: EngineSettingsCommandDTO,
  secrets: EngineSecrets,
  current: {
    general: EngineGeneralCommand;
    webServer: EngineWebServerCommand;
    proxyServer: EngineProxyCommand;
    logger: Pick<EngineLoggerCommand, 'loki' | 'syslog'>;
  }
): EngineSettingsCommand => {
  const {
    auditRetentionDuration: _audit,
    metricsRetentionDuration: _metrics,
    ...logger
  } = toEngineLoggerCommand(command.logger, secrets, current.logger);
  return {
    auditRetentionDuration: command.auditRetentionDuration,
    metricsRetentionDuration: command.metricsRetentionDuration,
    general: toEngineGeneralCommand(command.general, current.general),
    webServer: toEngineWebServerCommand(command.webServer, current.webServer),
    transformation: toEngineTransformationCommand(command.transformation),
    proxyServer: toEngineProxyCommand(command.proxyServer, secrets, current.proxyServer),
    logger
  };
};
