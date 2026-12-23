import net from 'node:net';

import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';

import type CertificateService from './certificate.service';
import type { ServerTrustConnector } from './server-trust.utils';
import type { TlsTrustSettings } from './utils-tls';
import { TlsServerTrust } from './utils-tls';

// Time given to the server to present its certificate, as long as the ping of the v1 connection test
const PROBE_TIMEOUT_MS = 5000;

/** The settings of the connection, the same in the South and North connectors: the host of v1, the URL of v2 and v3 */
export interface InfluxDBConnectionSettings extends Partial<TlsTrustSettings> {
  version: '1' | '2' | '3';
  host?: string;
  port?: number;
  protocol?: 'http' | 'https';
  url?: string;
}

/** The URL of the server, without its last slash */
export const getInfluxDBUrl = ({ version, host, port, protocol, url }: InfluxDBConnectionSettings): string =>
  version === '1' ? `${protocol ?? 'http'}://${net.isIPv6(host!) ? `[${host}]` : host}:${port}` : (url ?? '').trim().replace(/\/+$/, '');

/** The URL of the server when it is reached over TLS, `null` otherwise */
export const getInfluxDBHttpsUrl = (settings: InfluxDBConnectionSettings): string | null => {
  const url = getInfluxDBUrl(settings);
  return /^https:\/\//i.test(url) ? url : null;
};

/** The validation of the certificate of an `https://` server (see `TlsServerTrust`). The settings are read at each use */
export const createInfluxDBServerTrust = (
  getSettings: () => InfluxDBConnectionSettings,
  getFormIdentity: () => ServerIdentity | null,
  certificateService: CertificateService,
  connector: ServerTrustConnector
): TlsServerTrust =>
  new TlsServerTrust(
    () => ({
      certificateValidation: getSettings().certificateValidation ?? 'standard',
      trustedCertificateId: getSettings().trustedCertificateId
    }),
    getFormIdentity,
    certificateService,
    () => {
      const url = getInfluxDBHttpsUrl(getSettings());
      return url ? { url, defaultPort: 443, proxy: null, timeoutMs: PROBE_TIMEOUT_MS } : null;
    },
    (presented, status) => connector.serverIdentityVerifier.refuse(presented, status)
  );
