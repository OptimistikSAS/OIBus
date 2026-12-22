import { usesTls } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type { EngineSettings } from '../../model/engine.model';
import { HTTPRequest, readErrorBody } from '../http-request.utils';
import { type TlsProbeTarget, TlsServerTrust, type TlsTrust, type TrustStore } from '../utils-tls';

/** How long the test of the export to Loki waits for the Loki server, to connect and to answer */
export const LOKI_TEST_TIMEOUT_MS = 10_000;
/** The endpoint the logs are pushed to, relative to the address of the Loki server, as pino-loki pushes them */
const LOKI_PUSH_ENDPOINT = 'loki/api/v1/push';

export type LokiTrustSettings = Pick<EngineSettings['logger']['loki'], 'address' | 'certificateValidation' | 'trustedCertificateId'>;

/** Where the identity of an `https://` Loki server is read, `null` without TLS */
export const toLokiProbeTarget = (address: string | null | undefined): TlsProbeTarget | null =>
  address && usesTls(address) ? { url: address, defaultPort: 443, proxy: null, timeoutMs: LOKI_TEST_TIMEOUT_MS } : null;

/**
 * The validation of the certificate of an `https://` Loki server, from the logging settings, and from the identity trusted in
 * their form when testing them (not saved yet). The export of the logs itself validates it in the thread of the log
 * transports (see `loki-transport.ts`).
 */
export const toLokiTrust = (loki: LokiTrustSettings, store: TrustStore, formIdentity: ServerIdentity | null = null): TlsServerTrust =>
  new TlsServerTrust(
    () => ({ certificateValidation: loki.certificateValidation, trustedCertificateId: loki.trustedCertificateId }),
    () => formIdentity,
    store,
    () => toLokiProbeTarget(loki.address),
    // the export to Loki keeps nothing pending: the user tests it in the logging settings to review the identity of the server
    () => undefined
  );

/**
 * Pushes no log to the Loki server (an empty list of streams), with the credentials of the settings: tells whether the
 * Loki server is reached and takes them
 * @param password the encrypted password
 */
export const testLokiConnection = async (
  loki: { address: string; username: string | null; password: string | null },
  tls: TlsTrust
): Promise<void> => {
  const response = await HTTPRequest(new URL(LOKI_PUSH_ENDPOINT, loki.address), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ streams: [] }),
    auth: loki.username ? { type: 'basic', username: loki.username, password: loki.password } : undefined,
    timeout: LOKI_TEST_TIMEOUT_MS,
    tls
  });
  const body = await readErrorBody(response);
  if (response.statusCode === 401 || response.statusCode === 403) {
    throw new Error(`The Loki server refused the credentials (${response.statusCode})${body ? `: ${body}` : ''}`);
  }
  if (!response.ok) {
    throw new Error(`The Loki server answered ${response.statusCode}${body ? `: ${body}` : ''}`);
  }
};
