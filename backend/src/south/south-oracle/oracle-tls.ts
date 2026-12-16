import { AsyncLocalStorage } from 'node:async_hooks';
import type tls from 'node:tls';

import type { TlsTrust } from '../../service/utils-tls';
import { connectWithTlsTrust } from '../../service/utils-tls';

/** The trust of the connector whose connections the thin mode of oracledb opens (see `withOracleTlsTrust`) */
const trustOfConnections = new AsyncLocalStorage<{ trust: TlsTrust; host: string }>();

/** Marks the `tlsConnect` of oracledb completed with the trust of the connectors, so that it is completed once */
const COMPLETED = Symbol('completedWithTlsTrust');

/** The TCP transport of the thin mode of oracledb: its TLS connection once `tlsConnect` called `tls.connect`, and its hosts */
interface OracleTcpTransport {
  stream?: tls.TLSSocket;
  /** The host it connects to: the one of the connect string, or the one a listener redirected the connection to */
  hostName?: string;
  /** The host of the listener which redirected the connection */
  originHost?: string;
}

type TlsConnect = (this: OracleTcpTransport, ...args: Array<unknown>) => Promise<void>;

// the TCP and TCPS transport of the thin mode
// eslint-disable-next-line @typescript-eslint/no-require-imports
const transport = require('oracledb/lib/thin/sqlnet/ntTcp.js') as { prototype?: object } | undefined;

/** Whether the `tlsConnect` of oracledb is completed with the trust of the connectors (see `completeTlsConnect`) */
const isTlsConnectCompleted = (): boolean => {
  const tlsConnect: unknown = transport?.prototype ? Reflect.get(transport.prototype, 'tlsConnect') : undefined;
  return typeof tlsConnect === 'function' && !!Reflect.get(tlsConnect, COMPLETED);
};

/**
 * The trust of a connector for a connection to one of these hosts: the certificate of a server a listener redirected the
 * connection to validates with the host name of this server or the one of the listener, as oracledb validates it. Its
 * error is the one of the first host when it validates with neither.
 */
export const toTransportTrust = (trust: TlsTrust, hostNames: Array<string>): TlsTrust => {
  const checkServerIdentity = trust.checkServerIdentity;
  if (!checkServerIdentity || hostNames.length < 2) {
    return trust;
  }
  return {
    ...trust,
    checkServerIdentity: (_hostname, certificate) => {
      const errors = hostNames.map(hostName => checkServerIdentity(hostName, certificate));
      return errors.includes(undefined) ? undefined : errors[0];
    }
  };
};

/**
 * The thin mode of oracledb opens the TLS connection of a `tcps://` connect string itself, with a validation of its own: the
 * certificate of the server validated against the certification authorities of the wallet (the ones of Node.js without
 * wallet), with its host name or its distinguished name. It can neither trust a certificate without its private key (a wallet
 * holds both), nor a server certificate as is, nor refuse the certificates revoked in the store. Its `tlsConnect` (the method
 * of its TCP transport calling `tls.connect`, again when the server renegotiates or a listener redirects the connection) is
 * completed so that the connections opened in `withOracleTlsTrust` validate the certificate of the server with the trust of
 * the connector (see `connectWithTlsTrust`), before the credentials are sent.
 */
const completeTlsConnect = (): void => {
  const tlsConnect: unknown = transport?.prototype ? Reflect.get(transport.prototype, 'tlsConnect') : undefined;
  if (!transport?.prototype || typeof tlsConnect !== 'function' || Reflect.get(tlsConnect, COMPLETED)) {
    return;
  }
  const tlsConnectWithTrust: TlsConnect = async function (...args) {
    const trusted = trustOfConnections.getStore();
    if (!trusted) {
      return await tlsConnect.apply(this, args);
    }
    const hostNames = [...new Set([this.hostName ?? trusted.host, ...(this.originHost ? [this.originHost] : [])])];
    // tls.connect is called before tlsConnect returns
    const connecting: Promise<void> = connectWithTlsTrust(toTransportTrust(trusted.trust, hostNames), hostNames[0], () =>
      tlsConnect.apply(this, args)
    );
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
 * trust of the connector, for its host (`host` when oracledb gives none, see `completeTlsConnect`). Fails when the
 * `tlsConnect` of oracledb is not completed (a version of oracledb opening its TLS connections otherwise): the certificates
 * revoked in the store would not be refused.
 */
export const withOracleTlsTrust = async <T>(trust: TlsTrust, host: string, open: () => Promise<T>): Promise<T> => {
  if (!isTlsConnectCompleted()) {
    throw new Error(
      'oracledb no longer opens its TLS connections as OIBus expects: the certificate of the server cannot be validated with the store'
    );
  }
  return await trustOfConnections.run({ trust, host }, open);
};
