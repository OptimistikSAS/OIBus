import type { SslOptions } from 'mysql2';
import { Connection } from 'mysql2';

import type { TlsTrust } from '../../service/utils-tls';
import { connectWithTlsTrust } from '../../service/utils-tls';

/** The trust of the connector, carried by the SSL options of its connections (see `toMySQLSslOptions`) */
const TLS_TRUST = Symbol('tlsTrust');

/** Marks the `startTLS` of mysql2 completed with the trust of the connectors, so that it is completed once */
const COMPLETED = Symbol('completedWithTlsTrust');

interface TrustedSslOptions extends SslOptions {
  [TLS_TRUST]?: { trust: TlsTrust; host: string };
}

type StartTls = (this: { config: { ssl?: TrustedSslOptions | false } }, onSecure: (error?: Error) => void) => void;

/**
 * mysql2 opens the TLS connection itself, once the server accepts it, with a validation of its own: it passes neither the
 * `checkServerIdentity` nor the `allowPartialTrustChain` of the connector on to Node.js. Its `startTLS` (the method of its
 * connections, of a pool too, which calls `tls.connect`) is completed so that the connections whose SSL options carry the trust
 * of a connector validate the certificate of the server with it (see `connectWithTlsTrust`), before the credentials are sent.
 */
const completeStartTls = (): void => {
  const startTLS: unknown = Reflect.get(Connection.prototype, 'startTLS');
  if (typeof startTLS !== 'function' || Reflect.get(startTLS, COMPLETED)) {
    return;
  }
  const startWithTrust: StartTls = function (onSecure) {
    const trusted = this.config.ssl ? this.config.ssl[TLS_TRUST] : undefined;
    if (!trusted) {
      return startTLS.call(this, onSecure);
    }
    // mysql2 replaces the code of the error of the TLS connection: it is kept as its cause, telling why it was refused
    const onSecureWithCause = (error?: Error) => onSecure(error ? new Error(error.message, { cause: error }) : undefined);
    return connectWithTlsTrust(trusted.trust, trusted.host, () => startTLS.call(this, onSecureWithCause));
  };
  Reflect.set(startWithTrust, COMPLETED, true);
  Reflect.set(Connection.prototype, 'startTLS', startWithTrust);
};
completeStartTls();

/**
 * The SSL options of mysql2 validating the certificate of the server with the trust of the connector (see `completeStartTls`).
 * The options of mysql2 itself are the closest it supports (the trusted certificate as the certification authority, and the
 * host name checked unless a server certificate is trusted as is), should mysql2 open a TLS connection otherwise. Fails when
 * the `startTLS` of mysql2 is not completed (a version of mysql2 starting TLS otherwise): the certificates revoked in the store
 * would not be refused.
 */
export const toMySQLSslOptions = (trust: TlsTrust, host: string): SslOptions => {
  if (!Reflect.get(Reflect.get(Connection.prototype, 'startTLS') ?? {}, COMPLETED)) {
    throw new Error('mysql2 no longer starts TLS as OIBus expects: the certificate of the server cannot be validated with the store');
  }
  const options: TrustedSslOptions = {
    rejectUnauthorized: true,
    verifyIdentity: !trust.allowPartialTrustChain,
    [TLS_TRUST]: { trust, host }
  };
  if (trust.ca) {
    options.ca = trust.ca;
  }
  return options;
};
