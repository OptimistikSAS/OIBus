import { isClearTextUrl } from '../../shared/model/domain/engine.model';

import type { EngineSettings } from '../model/engine.model';
import type { OIAnalyticsRegistration } from '../model/oianalytics-registration.model';

/** Logged while OIBus talks to OIAnalytics on an `http://` host (see `talksToOIAnalyticsInClear`) */
export const OIANALYTICS_IN_CLEAR_WARNING =
  'OIBus talks to OIAnalytics on an http:// host: its tokens, the commands and the data cross the network in clear. Register ' +
  'on an https:// host, unless the network between OIBus and OIAnalytics is trusted';

/** Logged while the logs are exported to Loki with credentials on an `http://` address (see `sendsLokiCredentialsInClear`) */
export const LOKI_IN_CLEAR_WARNING =
  'The logs are exported to Loki on an http:// address with a username or a password: the credentials and the logs cross the ' +
  'network in clear. Use an https:// address, unless the network between OIBus and Loki is trusted';

/**
 * Whether OIBus talks to OIAnalytics without TLS: registering (its activation code sent, waiting for its tokens) or registered
 * on an `http://` host. A registration not started sends nothing, even with an `http://` host in its settings.
 */
export const talksToOIAnalyticsInClear = (registration: Pick<OIAnalyticsRegistration, 'status' | 'host'> | null): boolean =>
  !!registration && registration.status !== 'NOT_REGISTERED' && isClearTextUrl(registration.host);

/**
 * Whether the logs are exported to Loki with credentials (a username or a password) without TLS, on an `http://` address.
 * Without credentials the logs still cross the network in clear, but no secret: no warning.
 */
export const sendsLokiCredentialsInClear = (loki: Pick<EngineSettings['logger']['loki'], 'level' | 'address' | 'username' | 'password'>) =>
  !!loki.address && loki.level !== 'silent' && isClearTextUrl(loki.address) && (!!loki.username || !!loki.password);

/** Logged when a connector connects while it sends its credentials without TLS (see `southSendsCredentialsInClear`) */
export const CONNECTOR_IN_CLEAR_WARNING =
  'Connected without TLS with credentials: they cross the network in clear. Use a URL with TLS (https://, mqtts://, ' +
  'wss://, or the https protocol), FTPS in an FTP connector, or tls=true in a MongoDB connection string, unless the network ' +
  'between OIBus and the server is trusted';

/**
 * Logged when a MongoDB, ODBC or OLE DB connector connects while its connection string turns off the validation of the
 * certificate of the server, or the encryption, with the options doing it (see `southConnectionStringWeakensTls`)
 */
export const connectionStringWeakensTlsWarning = (options: Array<string>): string =>
  `The connection string turns off the validation of the certificate of the server, or the encryption (${options.join(', ')}): ` +
  'another machine could impersonate the server, or read the credentials and the data on the network. Remove these options ' +
  'and trust the certificate of the server on the host of OIBus, unless the network between OIBus and the server is trusted';
