import { EVERY_DESTINATION } from '../../../shared/model/domain/engine.model';
import type { OIBusConfigurationDTO } from '../../../shared/model/oia/config-transfer.model';
import type { OIBusEnginePassword } from '../../../shared/model/oia/interactive-session.model';

import type { EngineSettings, EngineSettingsCommand } from '../../model/engine.model';
import { toEngineSettingsCommand } from '../engine-command.utils';

/** The engine settings an import writes, with what differs from its file and the user must know */
export interface ImportedEngineSettings {
  command: EngineSettingsCommand;
  warnings: Array<string>;
  /** Whether the proxy server is enabled in the file, and imported disabled */
  proxyServerDisabled: boolean;
  /** Whether the proxy server is imported enabled, but without the HTTPS it has in the file or has now */
  proxyServerHttpsDisabled: boolean;
  passwordsToEnter: Array<OIBusEnginePassword>;
}

/**
 * The engine settings the import of a file writes, computed without writing them: the import and its preview both use it.
 *
 * HTTPS is never enabled by an import, on the web server nor on the proxy server: the imported certificates have no
 * private key, and certificate files may not exist on this machine. Restarting with a certificate it can't load, the web
 * server would fall back to HTTP anyway; the HTTPS settings are kept for the user to enable them again.
 *
 * A proxy server enabled without authentication or without allowed destination is imported disabled: it cannot be enabled
 * so. One exported before the proxy server had allowed destinations forwards requests to every one, as after an upgrade.
 *
 * Passwords are secrets, so they are never exported. Each local one (Loki, proxy server, forward
 * proxy) is kept as long as the imported settings still target the same endpoint and user, and
 * cleared otherwise rather than reused for a different server; a warning then asks to re-enter it
 * when the imported settings actually need it.
 */
export const toImportedEngineSettings = (
  settings: OIBusConfigurationDTO['engine']['settings'],
  local: EngineSettings
): ImportedEngineSettings => {
  const imported = structuredClone(settings);
  const warnings: Array<string> = [];
  const passwordsToEnter: Array<OIBusEnginePassword> = [];
  const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? '') === (b ?? '');

  const logger = imported.logger;
  const sameLoki = same(logger.loki.address, local.logger.loki.address) && same(logger.loki.username, local.logger.loki.username);
  const lokiPassword = sameLoki ? local.logger.loki.password : '';
  if (!sameLoki && logger.loki.level !== 'silent' && logger.loki.username) {
    passwordsToEnter.push('loki');
    warnings.push(
      `The Loki logging password was not imported (secrets are never exported); re-enter it in the engine logging settings ` +
        `before logs can be sent to "${logger.loki.address}".`
    );
  }

  const proxy = imported.proxyServer;
  const proxyEnabledInFile = proxy.enabled;
  const sameProxyUser = same(proxy.username, local.proxyServer.username);
  const proxyPassword = sameProxyUser ? local.proxyServer.password : null;
  if (!sameProxyUser && proxy.enabled && proxy.username) {
    passwordsToEnter.push('proxy-server');
    warnings.push(
      `The proxy server password of user "${proxy.username}" was not imported (secrets are never exported); re-enter it in the ` +
        `engine proxy server settings.`
    );
  }

  if (proxy.enabled && !proxy.username) {
    proxy.enabled = false;
    warnings.push(
      'The proxy server was imported disabled: it accepted clients without authentication. Set a username and a password ' +
        'in the engine proxy server settings to enable it again.'
    );
  }
  if (!proxy.allowedDestinations) {
    // exported before the proxy server had allowed destinations: it forwarded requests to every one, as after an upgrade
    proxy.allowedDestinations = proxy.enabled ? [{ ...EVERY_DESTINATION }] : [];
    if (proxy.enabled) {
      warnings.push(
        'The proxy server forwards requests to every destination (exported before its allowed destinations): restrict them ' +
          'in the engine proxy server settings.'
      );
    }
  }
  if (proxy.enabled && proxy.allowedDestinations.length === 0) {
    proxy.enabled = false;
    warnings.push(
      'The proxy server was imported disabled: it had no allowed destination. Add the destinations of its clients in the ' +
        'engine proxy server settings to enable it again.'
    );
  }

  const forward = proxy.forward ?? { enabled: false, url: null, username: null, password: null };
  const proxyHttps = proxy.https ?? local.proxyServer.https;
  if (proxy.enabled && proxyHttps.enabled) {
    warnings.push(
      'HTTPS was not enabled on the proxy server by the import (imported certificates have no private key): ' +
        'enable it again in the engine proxy server settings once its certificate is available.'
    );
  }
  proxy.https = { ...proxyHttps, enabled: false };
  const sameForward = same(forward.url, local.proxyServer.forward.url) && same(forward.username, local.proxyServer.forward.username);
  const forwardProxyPassword = sameForward ? local.proxyServer.forward.password : null;
  if (!sameForward && forward.enabled && forward.username) {
    passwordsToEnter.push('forward-proxy');
    warnings.push(
      `The forward proxy password was not imported (secrets are never exported); re-enter it in the engine proxy server settings ` +
        `before requests can be forwarded to "${forward.url}".`
    );
  }
  proxy.forward = forward;

  const https = imported.webServer.https ?? local.webServer.https;
  if (https.enabled) {
    warnings.push(
      'HTTPS was not enabled by the import (imported certificates have no private key): ' +
        'enable it again in the engine web server settings once its certificate is available.'
    );
  }
  imported.webServer.https = { ...https, enabled: false };
  // Browsers keep Strict-Transport-Security per host name: only the users of this OIBus decide to send it from its own
  if (imported.webServer.strictTransportSecurity && !local.webServer.strictTransportSecurity) {
    warnings.push(
      'Strict-Transport-Security was not enabled by the import: enable it in the engine web server settings once this OIBus ' +
        'serves a certificate the browsers trust.'
    );
  }
  imported.webServer.strictTransportSecurity = local.webServer.strictTransportSecurity;

  const command = toEngineSettingsCommand(
    {
      ...imported,
      auditRetentionDuration: logger.auditRetentionDuration,
      metricsRetentionDuration: logger.metricsRetentionDuration
    },
    { proxyPassword, forwardProxyPassword, lokiPassword },
    local
  );
  return {
    command,
    warnings,
    proxyServerDisabled: proxyEnabledInFile && !proxy.enabled,
    proxyServerHttpsDisabled: proxy.enabled && (proxyHttps.enabled || (local.proxyServer.enabled && local.proxyServer.https.enabled)),
    passwordsToEnter
  };
};
