import net from 'node:net';
import { Duplex } from 'node:stream';
import tls from 'node:tls';

import type { TestCertificate } from './certificate-utils';

/** What a fake MySQL server received from its last client */
export interface FakeMySQLServerState {
  /** The SSL request of the client, before the TLS handshake */
  sslRequest: Buffer | null;
  /** Whether the TLS handshake completed */
  secured: boolean;
  /** What the client sent once the connection is secured: its credentials */
  securedData: Buffer | null;
}

/** The capabilities of the fake server: CLIENT_PROTOCOL_41, CLIENT_SECURE_CONNECTION and CLIENT_PLUGIN_AUTH, CLIENT_SSL if TLS */
const capabilities = (acceptsTls: boolean): number => 0x0200 | 0x8000 | 0x80000 | (acceptsTls ? 0x0800 : 0);

/** The greeting packet of a MySQL 8 server (protocol 10, mysql_native_password) */
export const mysqlGreeting = (acceptsTls: boolean): Buffer => {
  const flags = capabilities(acceptsTls);
  const payload = Buffer.concat([
    Buffer.from([10]),
    Buffer.from('8.4.0-fake\0'),
    Buffer.from([1, 0, 0, 0]),
    Buffer.from('abcdefgh'),
    Buffer.from([0]),
    Buffer.from([flags & 0xff, (flags >> 8) & 0xff]),
    Buffer.from([0x21]),
    Buffer.from([2, 0]),
    Buffer.from([(flags >> 16) & 0xff, (flags >> 24) & 0xff]),
    Buffer.from([21]),
    Buffer.alloc(10),
    Buffer.from('ijklmnopqrst\0'),
    Buffer.from('mysql_native_password\0')
  ]);
  return Buffer.concat([Buffer.from([payload.length & 0xff, (payload.length >> 8) & 0xff, 0, 0]), payload]);
};

/**
 * A fake MySQL server: it greets its clients, then secures the connection with this certificate once it receives an SSL
 * request, and records what the client sends then (its credentials) without answering
 */
export const startFakeMySQLServer = async (
  keyPair: TestCertificate,
  acceptsTls = true
): Promise<{ port: number; state: FakeMySQLServerState; close: () => void }> => {
  const state: FakeMySQLServerState = { sslRequest: null, secured: false, securedData: null };
  const sockets = new Set<net.Socket>();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.write(mysqlGreeting(acceptsTls));
    socket.once('data', (data: Buffer) => {
      // the client starts the TLS handshake right after its SSL request (4 bytes of header and 32 of payload)
      state.sslRequest = data.subarray(0, 36);
      if (!acceptsTls) {
        socket.end();
        return;
      }
      // the TLS socket reads a stream of its own, given what the client sent after its SSL request, and writes to the socket
      const stream = new Duplex({
        read: () => undefined,
        write: (chunk: Buffer, _encoding, callback) => socket.write(chunk, callback)
      });
      const secure = new tls.TLSSocket(stream, {
        isServer: true,
        secureContext: tls.createSecureContext({ cert: keyPair.certificate, key: keyPair.privateKey })
      });
      secure.on('secure', () => {
        state.secured = true;
      });
      secure.on('data', (credentials: Buffer) => {
        state.securedData = credentials;
        secure.destroy();
        socket.destroy();
      });
      secure.on('error', () => undefined);
      stream.push(data.subarray(36));
      socket.on('data', (chunk: Buffer) => stream.push(chunk));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    state,
    close: () => {
      sockets.forEach(socket => socket.destroy());
      server.close();
    }
  };
};
