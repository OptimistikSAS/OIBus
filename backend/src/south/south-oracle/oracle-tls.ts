import { AsyncLocalStorage } from 'node:async_hooks';
import type tls from 'node:tls';

import type { TlsTrust } from '../../service/utils-tls';
import { connectWithTlsTrust } from '../../service/utils-tls';

/** The trust of the connector whose connections the thin mode of oracledb opens (see `withOracleTlsTrust`) */
const trustOfConnections = new AsyncLocalStorage<{ trust: TlsTrust; host: string }>();

/** Marks the `tlsConnect` of oracledb completed with the trust of the connectors, so that it is completed once */
const COMPLETED = Symbol('completedWithTlsTrust');

/** The TCP transport of the thin mode of oracledb, its TLS connection once `tlsConnect` called `tls.connect` */
interface OracleTcpTransport {
  stream?: tls.TLSSocket;
}

type TlsConnect = (this: OracleTcpTransport, ...args: Array<unknown>) => Promise<void>;

/**
 * The thin mode of oracledb opens the TLS connection of a `tcps://` connect string itself, with a validation of its own: the
 * certificate of the server validated against the certification authorities of the wallet (the ones of Node.js without
 * wallet), with its host name or its distinguished name. It can neither trust a certificate without its private key (a wallet
 * holds both), nor a server certificate as is, nor refuse the certificates revoked in the store. Its `tlsConnect` (the method
 * of its TCP transport calling `tls.connect`, again when the server renegotiates) is completed so that the connections opened
 * in `withOracleTlsTrust` validate the certificate of the server with the trust of the connector (see `connectWithTlsTrust`),
 * before the credentials are sent.
 */
const completeTlsConnect = (): void => {
  // the TCP and TCPS transport of the thin mode
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const transport = require('oracledb/lib/thin/sqlnet/ntTcp.js') as { prototype?: object } | undefined;
  const tlsConnect: unknown = transport?.prototype ? Reflect.get(transport.prototype, 'tlsConnect') : undefined;
  if (!transport?.prototype || typeof tlsConnect !== 'function' || Reflect.get(tlsConnect, COMPLETED)) {
    return;
  }
  const tlsConnectWithTrust: TlsConnect = async function (...args) {
    const trusted = trustOfConnections.getStore();
    if (!trusted) {
      return await tlsConnect.apply(this, args);
    }
    // tls.connect is called before tlsConnect returns
    const connecting: Promise<void> = connectWithTlsTrust(trusted.trust, trusted.host, () => tlsConnect.apply(this, args));
    // oracledb keeps the message of the error of the TLS connection only: the error is kept as its cause, telling why the
    // certificate was refused
    let tlsError: Error | undefined;
    const onError = (error: Error) => {
      tlsError = error;
    };
    const stream = this.stream;
    stream?.once('error', onError);
    try {
      await connecting;
    } catch (error: unknown) {
      if (tlsError && error instanceof Error && !error.cause) {
        Object.defineProperty(error, 'cause', { value: tlsError, configurable: true, writable: true });
      }
      throw error;
    } finally {
      stream?.removeListener('error', onError);
    }
  };
  Reflect.set(tlsConnectWithTrust, COMPLETED, true);
  Reflect.set(transport.prototype, 'tlsConnect', tlsConnectWithTrust);
};
completeTlsConnect();

/**
 * Runs `open`, which opens connections to the database with oracledb (`getConnection`, or `createPool`, whose connections
 * are opened later in the same context): their TLS connections in thin mode validate the certificate of the server with the
 * trust of the connector, for `host` (see `completeTlsConnect`).
 */
export const withOracleTlsTrust = <T>(trust: TlsTrust, host: string, open: () => Promise<T>): Promise<T> =>
  trustOfConnections.run({ trust, host }, open);
