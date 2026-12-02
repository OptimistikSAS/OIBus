import {
  EngineLoggerCommandDTO,
  EngineProxyCommandDTO,
  EngineSettingsCommandDTO,
  EngineWebServerCommandDTO
} from '../../shared/model/api/engine.model';
import { AllowedAddress } from '../../shared/model/domain/engine.model';

import { EngineLoggerCommand, EngineProxyCommand, EngineSettingsCommand, EngineWebServerCommand } from '../model/engine.model';

/*
 * Maps the engine settings API commands to what the engine repository persists. Secrets are never taken from the
 * API command: each caller resolves them (encrypt/hash a new one, keep the current one, clear it, ...) and passes
 * the value to store.
 */

const DISABLED_FORWARD: EngineProxyCommand['forward'] = { enabled: false, url: null, username: null, password: null };

export interface EngineSecrets {
  proxyPassword: string | null;
  forwardProxyPassword: string | null;
  lokiPassword: string | null;
}

/** Keeps only the fields of the allowed addresses, trimmed */
export const toAllowedAddresses = (allowedAddresses: Array<AllowedAddress>): Array<AllowedAddress> =>
  allowedAddresses.map(({ address, description }) => ({ address: address.trim(), description: description?.trim() ?? '' }));

/**
 * The HTTPS, allowed addresses and content endpoint settings are optional in the API command (callers predating them,
 * like OIAnalytics, don't send them): the current ones are then kept.
 */
export const toEngineWebServerCommand = (command: EngineWebServerCommandDTO, current: EngineWebServerCommand): EngineWebServerCommand => ({
  port: command.port,
  authTokenDuration: command.authTokenDuration,
  https: command.https
    ? {
        enabled: command.https.enabled,
        certificateSource: command.https.certificateSource,
        certificateId: command.https.certificateId || null,
        certificatePath: command.https.certificatePath || null,
        privateKeyPath: command.https.privateKeyPath || null
      }
    : current.https,
  allowedAddresses: command.allowedAddresses ? toAllowedAddresses(command.allowedAddresses) : current.allowedAddresses,
  contentEndpoint: command.contentEndpoint
    ? { enabled: command.contentEndpoint.enabled, allowedAddresses: toAllowedAddresses(command.contentEndpoint.allowedAddresses) }
    : current.contentEndpoint
});

/** The allowed addresses are optional in the API command (callers predating them don't send them): the current ones are then kept */
export const toEngineProxyCommand = (
  command: EngineProxyCommandDTO,
  secrets: Pick<EngineSecrets, 'proxyPassword' | 'forwardProxyPassword'>,
  current: EngineProxyCommand
): EngineProxyCommand => ({
  enabled: command.enabled,
  port: command.port ?? null,
  username: command.username ?? null,
  password: secrets.proxyPassword,
  forward: command.forward
    ? {
        enabled: command.forward.enabled,
        url: command.forward.url ?? null,
        username: command.forward.username ?? null,
        password: secrets.forwardProxyPassword
      }
    : DISABLED_FORWARD,
  allowedAddresses: command.allowedAddresses ? toAllowedAddresses(command.allowedAddresses) : current.allowedAddresses
});

export const toEngineLoggerCommand = (
  command: EngineLoggerCommandDTO,
  secrets: Pick<EngineSecrets, 'lokiPassword'>
): EngineLoggerCommand => ({
  auditRetentionDuration: command.auditRetentionDuration,
  metricsRetentionDuration: command.metricsRetentionDuration,
  console: { level: command.console.level },
  file: { level: command.file.level, maxFileSize: command.file.maxFileSize, numberOfFiles: command.file.numberOfFiles },
  database: { level: command.database.level, maxNumberOfLogs: command.database.maxNumberOfLogs },
  loki: {
    level: command.loki.level,
    interval: command.loki.interval,
    address: command.loki.address ?? null,
    username: command.loki.username ?? null,
    password: secrets.lokiPassword
  },
  oia: { level: command.oia.level, interval: command.oia.interval },
  syslog: { level: command.syslog.level, host: command.syslog.host ?? null, port: command.syslog.port, protocol: command.syslog.protocol }
});

export const toEngineSettingsCommand = (
  command: EngineSettingsCommandDTO,
  secrets: EngineSecrets,
  current: { webServer: EngineWebServerCommand; proxyServer: EngineProxyCommand }
): EngineSettingsCommand => {
  const { auditRetentionDuration: _audit, metricsRetentionDuration: _metrics, ...logger } = toEngineLoggerCommand(command.logger, secrets);
  return {
    auditRetentionDuration: command.auditRetentionDuration,
    metricsRetentionDuration: command.metricsRetentionDuration,
    general: { name: command.general.name, description: command.general.description },
    webServer: toEngineWebServerCommand(command.webServer, current.webServer),
    proxyServer: toEngineProxyCommand(command.proxyServer, secrets, current.proxyServer),
    logger
  };
};
