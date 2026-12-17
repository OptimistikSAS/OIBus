import Database from 'better-sqlite3';
import pinoLoki, { type LokiOptions } from 'pino-loki';
import { Agent, fetch as undiciFetch } from 'undici';

import type { ServerCertificateValidation } from '../../../shared/model/domain/server-identity.model';

import { SERVER_REVOKED_ERROR_CODE } from '../utils-server-identity';
import { getTrustedCertificate, isCertificateError, REFUSE_EVERY_CERTIFICATE, resolveTlsTrust, type TlsTrust } from '../utils-tls';
import { toConfigTrustStore } from './config-trust-store';

export interface LokiTransportOptions extends LokiOptions {
  /** Path of oibus.db, where the trusted certificate and the certificates revoked are read */
  configDatabasePath: string;
  /** How the certificate of an `https://` Loki server is validated */
  certificateValidation: ServerCertificateValidation;
  trustedCertificateId: string | null;
}

/**
 * Sends the requests of pino-loki to the Loki server (`origin`) with `dispatcher`, which validates its certificate: pino-loki
 * sends them with the global `fetch`, without option to give it another HTTP agent. The other requests of the thread of the
 * log transports are left as they are (the OIAnalytics transport sends its own with undici). Returns the restoring function.
 */
const sendToLokiWith = (origin: string, dispatcher: Agent, address: string): (() => void) => {
  const globalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.origin !== origin) {
      return await globalFetch(input, init);
    }
    try {
      return (await undiciFetch(url, { ...(init as Parameters<typeof undiciFetch>[1]), dispatcher })) as unknown as Response;
    } catch (error: unknown) {
      const cause = (error as { cause?: { code?: string; message?: string } }).cause;
      if (cause?.code === SERVER_REVOKED_ERROR_CODE) {
        throw new Error(`The Loki server ${address} is refused: ${cause.message}`);
      }
      if (isCertificateError(error)) {
        throw new Error(
          `The certificate of the Loki server ${address} does not validate (${(error as { cause?: Error }).cause?.message ?? error}): ` +
            'test the export to Loki in the logging settings to review its certificate and trust it'
        );
      }
      throw error;
    }
  };
  return () => {
    globalThis.fetch = globalFetch;
  };
};

/**
 * The TLS options validating the certificate of the Loki server, as the TLS connectors validate the certificate of their
 * server: with the standard validation, or against the trusted certificate of the store, the certificates revoked in the
 * store being refused whatever the validation. A trusted certificate that cannot be read (not selected, removed, revoked)
 * refuses every certificate, instead of falling back on the standard validation.
 */
export const toLokiTlsTrust = (options: LokiTransportOptions, store: ReturnType<typeof toConfigTrustStore>): TlsTrust => {
  try {
    return resolveTlsTrust(
      getTrustedCertificate(options, null, certificateId => store.getTrustedCertificate(certificateId)),
      store
    );
  } catch (error: unknown) {
    console.error(`The certificate of the Loki server ${options.host} cannot be validated, no log is sent: ${(error as Error).message}`);
    return REFUSE_EVERY_CERTIFICATE;
  }
};

/**
 * The export of the logs to Loki (pino-loki), validating the certificate of an `https://` Loki server (see `toLokiTlsTrust`)
 */
const createTransport = (options: LokiTransportOptions) => {
  const { configDatabasePath: _path, certificateValidation: _validation, trustedCertificateId: _certificate, ...lokiOptions } = options;
  const origin = new URL(options.host).origin;
  if (!origin.startsWith('https:')) {
    return pinoLoki(lokiOptions);
  }
  const configDatabase = new Database(options.configDatabasePath, { readonly: true, fileMustExist: true });
  // no TLS session is resumed: a resumed session skips `checkServerIdentity`, which refuses the certificates revoked since
  const dispatcher = new Agent({ connect: { ...toLokiTlsTrust(options, toConfigTrustStore(configDatabase)), maxCachedSessions: 0 } });
  const restoreFetch = sendToLokiWith(origin, dispatcher, options.host);
  const transport = pinoLoki(lokiOptions);
  transport.on('close', () => {
    restoreFetch();
    void dispatcher.close();
    configDatabase.close();
  });
  return transport;
};

export default createTransport;
