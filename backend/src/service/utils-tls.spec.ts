import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import { Duplex } from 'node:stream';
import tls from 'node:tls';
import { after, before, describe, it, mock } from 'node:test';

import type { ServerIdentity, X509ServerIdentityDetails } from '../../shared/model/domain/server-identity.model';

import { createTestCertificate, type TestCertificate } from '../tests/utils/certificate-utils';
import { startFakeMySQLServer } from '../tests/utils/fake-mysql-server';
import type { RevocationSource } from './utils-server-identity';
import { SERVER_REVOKED_ERROR_CODE, toX509ServerIdentity } from './utils-server-identity';
import {
  getRevocationSourceId,
  getTrustedCertificate,
  getValidityError,
  isCertificateError,
  probeTlsServer,
  REFUSE_EVERY_CERTIFICATE,
  resolveTlsTrust,
  TLS_NOT_ACCEPTED_ERROR_CODE,
  TlsServerTrust,
  toTlsTrust,
  toTlsTrustStatus
} from './utils-tls';

/** A certificate signed by the issuer (self-signed without), for the host names given */
const createCertificate = (
  commonName: string,
  issuer: TestCertificate | null,
  options: { ca?: boolean; dnsNames?: Array<string>; validTo?: Date } = {}
): Promise<TestCertificate> => {
  const notAfter = options.validTo ?? new Date(Date.now() + 24 * 3600_000);
  return createTestCertificate(commonName, {
    issuer: issuer ?? undefined,
    ca: options.ca ?? false,
    dnsNames: options.dnsNames,
    notBefore: new Date(notAfter.getTime() - 2 * 24 * 3600_000),
    notAfter
  });
};

const fingerprintOf = (pem: string) => new crypto.X509Certificate(pem).fingerprint256;

/** The store revoking these certificates (PEM) */
const revoking = (...revoked: Array<TestCertificate>): RevocationSource => ({
  getRevocationList: () => ({
    findRevoked: fingerprint =>
      revoked.some(certificate => fingerprintOf(certificate.certificate) === fingerprint) ? { name: 'Revoked' } : null
  })
});
const NO_REVOCATION = revoking();

/** A TLS server presenting this certificate, answering nothing */
const startServer = async (keyPair: TestCertificate): Promise<{ server: tls.Server; port: number }> => {
  const server = tls.createServer({ cert: keyPair.certificate, key: keyPair.privateKey }, socket => socket.end());
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as net.AddressInfo).port };
};

/** Connects with these TLS options, validating the certificate: the error code when refused */
const connect = (port: number, trust: object): Promise<string> =>
  new Promise(resolve => {
    const socket = tls.connect({ host: '127.0.0.1', port, servername: 'localhost', ...trust }, () => {
      socket.end();
      resolve('connected');
    });
    socket.on('error', (error: NodeJS.ErrnoException) =>
      resolve(error.code === SERVER_REVOKED_ERROR_CODE ? 'revoked' : isCertificateError(error) ? 'certificate refused' : error.code!)
    );
  });

/** A TDS packet of this type, with this status (MS-TDS 2.2.3) */
const tdsPacket = (type: number, status: number, payload: Buffer): Buffer => {
  const header = Buffer.from([type, status, 0, 0, 0, 0, 1, 0]);
  header.writeUInt16BE(8 + payload.length, 2);
  return Buffer.concat([header, payload]);
};

/**
 * A Microsoft SQL Server answering the PRELOGIN message with this encryption (ON: 0x01, NOT_SUP: 0x02), in two packets, then
 * running the TLS handshake in PRELOGIN packets (TDS 7.x)
 */
const startTdsServer = async (
  keyPair: TestCertificate,
  encryption: number
): Promise<{ server: net.Server; port: number; requests: Array<Buffer> }> => {
  const requests: Array<Buffer> = [];
  const server = net.createServer(socket => {
    socket.once('data', (request: Buffer) => {
      requests.push(request);
      // VERSION (6 bytes at offset 11), ENCRYPTION (1 byte at offset 17)
      const answer = Buffer.from([0x00, 0x00, 0x0b, 0x00, 0x06, 0x01, 0x00, 0x11, 0x00, 0x01, 0xff, 15, 0, 0, 0, 0, 0, encryption]);
      socket.write(Buffer.concat([tdsPacket(0x04, 0x00, answer.subarray(0, 5)), tdsPacket(0x04, 0x01, answer.subarray(5))]));
      if (encryption !== 0x01) {
        socket.end();
        return;
      }
      let received = Buffer.alloc(0);
      const tunnel = new Duplex({
        read: () => undefined,
        write: (chunk: Buffer, _encoding, callback) => socket.write(tdsPacket(0x12, 0x01, chunk), callback)
      });
      socket.on('data', (data: Buffer) => {
        received = Buffer.concat([received, data]);
        while (received.length >= 8 && received.length >= received.readUInt16BE(2)) {
          tunnel.push(received.subarray(8, received.readUInt16BE(2)));
          received = received.subarray(received.readUInt16BE(2));
        }
      });
      socket.on('error', () => undefined);
      const secure = new tls.TLSSocket(tunnel, {
        isServer: true,
        secureContext: tls.createSecureContext({ cert: keyPair.certificate, key: keyPair.privateKey })
      });
      secure.on('error', () => undefined);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as net.AddressInfo).port, requests };
};

describe('Service utils TLS', () => {
  let ca: TestCertificate;
  let issued: TestCertificate;
  let selfSigned: TestCertificate;
  let other: TestCertificate;
  let issuedServer: { server: tls.Server; port: number };
  let selfSignedServer: { server: tls.Server; port: number };

  before(async () => {
    ca = await createCertificate('OIBus test CA', null, { ca: true });
    issued = await createCertificate('localhost', ca, { dnsNames: ['localhost'] });
    selfSigned = await createCertificate('self-signed', null, { dnsNames: ['another-host'] });
    other = await createCertificate('self-signed', null);
    issuedServer = await startServer(issued);
    selfSignedServer = await startServer(selfSigned);
  });

  after(() => {
    issuedServer.server.close();
    selfSignedServer.server.close();
  });

  it('should use the standard validation without trusted certificate, host name included', async () => {
    const trust = toTlsTrust(null, NO_REVOCATION);

    assert.deepStrictEqual(Object.keys(trust), ['checkServerIdentity']);
    // the public authorities, as Node.js validates them (the test authority added, as a public one would be)
    assert.strictEqual(await connect(issuedServer.port, { ...trust, ca: [ca.certificate] }), 'connected');
    assert.strictEqual(await connect(issuedServer.port, trust), 'certificate refused');
    assert.ok(
      trust.checkServerIdentity!('another-host', { subject: { CN: 'localhost' }, subjectaltname: 'DNS:localhost' } as tls.PeerCertificate)
    );
  });

  it('should refuse a server presenting a certificate revoked in the store, even with the standard validation', async () => {
    assert.strictEqual(await connect(issuedServer.port, { ...toTlsTrust(null, revoking(issued)), ca: [ca.certificate] }), 'revoked');
    // the authority which issued it
    assert.strictEqual(await connect(issuedServer.port, { ...toTlsTrust(null, revoking(ca)), ca: [ca.certificate] }), 'revoked');
  });

  it('should validate the certificates a trusted certification authority issued, with their host name', async () => {
    const trust = toTlsTrust(ca.certificate, NO_REVOCATION);

    assert.deepStrictEqual(trust.ca, [ca.certificate]);
    assert.strictEqual(await connect(issuedServer.port, trust), 'connected');
    assert.strictEqual(await connect(selfSignedServer.port, trust), 'certificate refused');
    assert.strictEqual(await connect(issuedServer.port, toTlsTrust(ca.certificate, revoking(issued))), 'revoked');
  });

  it('should only accept a trusted server certificate itself, whatever its host name', async () => {
    assert.strictEqual(await connect(selfSignedServer.port, toTlsTrust(selfSigned.certificate, NO_REVOCATION)), 'connected');
    // trusted as is, although issued by a certification authority the connector does not trust
    assert.strictEqual(await connect(issuedServer.port, toTlsTrust(issued.certificate, NO_REVOCATION)), 'connected');
    // another certificate with the same name
    assert.strictEqual(await connect(selfSignedServer.port, toTlsTrust(other.certificate, NO_REVOCATION)), 'certificate refused');
    assert.strictEqual(await connect(issuedServer.port, toTlsTrust(other.certificate, NO_REVOCATION)), 'certificate refused');
    assert.strictEqual(await connect(selfSignedServer.port, toTlsTrust(selfSigned.certificate, revoking(selfSigned))), 'revoked');
  });

  it('should read the certificates revoked at each handshake, from the source of the options', async () => {
    let revoked: Array<TestCertificate> = [];
    const source: RevocationSource = { getRevocationList: () => revoking(...revoked).getRevocationList() };
    const trust = toTlsTrust(selfSigned.certificate, source);

    assert.strictEqual(await connect(selfSignedServer.port, trust), 'connected');
    // revoked since the options were built
    revoked = [selfSigned];
    assert.strictEqual(await connect(selfSignedServer.port, trust), 'revoked');
    assert.strictEqual(getRevocationSourceId(trust), getRevocationSourceId(toTlsTrust(null, source)));
    assert.notStrictEqual(getRevocationSourceId(trust), getRevocationSourceId(toTlsTrust(selfSigned.certificate, NO_REVOCATION)));
    assert.strictEqual(getRevocationSourceId(REFUSE_EVERY_CERTIFICATE), '');
  });

  it('should refuse every certificate when the trusted certificate is not selected yet', async () => {
    assert.strictEqual(resolveTlsTrust(undefined, NO_REVOCATION), REFUSE_EVERY_CERTIFICATE);
    assert.deepStrictEqual(Object.keys(resolveTlsTrust(null, NO_REVOCATION)), ['checkServerIdentity']);
    assert.strictEqual(await connect(selfSignedServer.port, REFUSE_EVERY_CERTIFICATE), 'certificate refused');
  });

  it('should read the certificate a server presents without validating it, telling whether it validates', async () => {
    const unknown = await probeTlsServer(`https://localhost:${selfSignedServer.port}`, 443, {}, null, 5000);
    const trusted = await probeTlsServer(
      `https://localhost:${selfSignedServer.port}`,
      443,
      toTlsTrust(selfSigned.certificate, NO_REVOCATION),
      null,
      5000
    );
    const issuedProbe = await probeTlsServer(
      `https://localhost:${issuedServer.port}`,
      443,
      toTlsTrust(ca.certificate, NO_REVOCATION),
      null,
      5000
    );

    assert.deepStrictEqual(issuedProbe.chainFingerprints, [fingerprintOf(issued.certificate), fingerprintOf(ca.certificate)]);

    assert.strictEqual(unknown.authorized, false);
    assert.strictEqual(trusted.authorized, true);
    assert.strictEqual(unknown.identity.fingerprint, fingerprintOf(selfSigned.certificate));
    const details = unknown.identity.details as X509ServerIdentityDetails;
    assert.strictEqual(details.subject, 'CN=self-signed');
    assert.strictEqual(details.selfSigned, true);
    assert.strictEqual(fingerprintOf(details.certificate!), fingerprintOf(selfSigned.certificate));
  });

  it('should read the certificate of a PostgreSQL server, after its SSL request', async () => {
    let request: Buffer | null = null;
    // a PostgreSQL server accepting TLS ('S') or not ('N') once it receives the SSL request
    const startPostgreSQL = async (acceptsTls: boolean) => {
      const server = net.createServer(socket => {
        socket.once('data', (data: Buffer) => {
          request = data;
          socket.write(acceptsTls ? 'S' : 'N');
          if (acceptsTls) {
            const secure = new tls.TLSSocket(socket, {
              isServer: true,
              secureContext: tls.createSecureContext({ cert: selfSigned.certificate, key: selfSigned.privateKey })
            });
            secure.on('error', () => undefined);
          } else {
            socket.end();
          }
        });
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      return { server, port: (server.address() as net.AddressInfo).port };
    };
    const accepting = await startPostgreSQL(true);
    const refusing = await startPostgreSQL(false);
    try {
      const { identity, authorized } = await probeTlsServer(`postgresql://127.0.0.1:${accepting.port}`, 5432, {}, null, 5000, 'postgresql');

      assert.deepStrictEqual(request, Buffer.from([0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f]));
      assert.strictEqual(identity.fingerprint, fingerprintOf(selfSigned.certificate));
      assert.strictEqual(authorized, false);
      await assert.rejects(probeTlsServer(`postgresql://127.0.0.1:${refusing.port}`, 5432, {}, null, 5000, 'postgresql'), {
        message: `The server 127.0.0.1:${refusing.port} does not accept TLS connections`
      });
    } finally {
      accepting.server.close();
      refusing.server.close();
    }
  });

  it('should read the certificate of an FTP server, after its welcome and the AUTH TLS command', async () => {
    const commands: Array<string> = [];
    // an FTP server welcoming the client over several packets, then accepting TLS (234) or not (502) on AUTH TLS
    const startFTP = async (acceptsTls: boolean) => {
      const server = net.createServer(socket => {
        socket.write('220-Welcome\r\n');
        setTimeout(() => socket.write('220 Ready\r\n'), 20);
        socket.on('data', (data: Buffer) => {
          commands.push(data.toString());
          socket.removeAllListeners('data');
          if (acceptsTls) {
            socket.write('234 Using authentication type TLS\r\n');
            const secure = new tls.TLSSocket(socket, {
              isServer: true,
              secureContext: tls.createSecureContext({ cert: selfSigned.certificate, key: selfSigned.privateKey })
            });
            secure.on('error', () => undefined);
          } else {
            socket.write('502 Explicit TLS authentication not allowed\r\n');
          }
        });
        socket.on('error', () => undefined);
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      return { server, port: (server.address() as net.AddressInfo).port };
    };
    const accepting = await startFTP(true);
    const refusing = await startFTP(false);
    try {
      const { identity, authorized } = await probeTlsServer(`ftp://127.0.0.1:${accepting.port}`, 21, {}, null, 5000, 'ftp');

      assert.deepStrictEqual(commands, ['AUTH TLS\r\n']);
      assert.strictEqual(identity.fingerprint, fingerprintOf(selfSigned.certificate));
      assert.strictEqual(authorized, false);
      await assert.rejects(probeTlsServer(`ftp://127.0.0.1:${refusing.port}`, 21, {}, null, 5000, 'ftp'), {
        message: `The server 127.0.0.1:${refusing.port} does not accept TLS connections: 502 Explicit TLS authentication not allowed`
      });
    } finally {
      accepting.server.close();
      refusing.server.close();
    }
  });

  it('should read the certificate of a Microsoft SQL Server, after its PRELOGIN message', async () => {
    const accepting = await startTdsServer(selfSigned, 0x01);
    const refusing = await startTdsServer(selfSigned, 0x02);
    try {
      const { identity, authorized } = await probeTlsServer(`mssql://127.0.0.1:${accepting.port}`, 1433, {}, null, 5000, 'tds');

      // PRELOGIN, with VERSION 0 and ENCRYPT_ON
      assert.deepStrictEqual(
        accepting.requests[0],
        Buffer.from([
          0x12, 0x01, 0x00, 0x1a, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x0b, 0x00, 0x06, 0x01, 0x00, 0x11, 0x00, 0x01, 0xff, 0, 0, 0, 0, 0,
          0, 0x01
        ])
      );
      assert.strictEqual(identity.fingerprint, fingerprintOf(selfSigned.certificate));
      assert.strictEqual(authorized, false);
      await assert.rejects(probeTlsServer(`mssql://127.0.0.1:${refusing.port}`, 1433, {}, null, 5000, 'tds'), {
        message: `The server 127.0.0.1:${refusing.port} does not accept TLS connections`,
        code: TLS_NOT_ACCEPTED_ERROR_CODE
      });
    } finally {
      accepting.server.close();
      refusing.server.close();
    }
  });

  it('should fail to read the certificate of an FTP server refusing the connection, closing it, or not answering', async () => {
    const connections = new Set<net.Socket>();
    const busy = net.createServer(socket => socket.end('421 Too many connections\r\n'));
    const closing = net.createServer(socket => socket.end());
    const silent = net.createServer(socket => connections.add(socket));
    const listen = async (server: net.Server) => {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      return (server.address() as net.AddressInfo).port;
    };
    const [busyPort, closingPort, silentPort] = [await listen(busy), await listen(closing), await listen(silent)];
    try {
      await assert.rejects(probeTlsServer(`ftp://127.0.0.1:${busyPort}`, 21, {}, null, 5000, 'ftp'), {
        message: `The FTP server 127.0.0.1:${busyPort} refused the connection: 421 Too many connections`
      });
      await assert.rejects(probeTlsServer(`ftp://127.0.0.1:${closingPort}`, 21, {}, null, 5000, 'ftp'), {
        message: `The FTP server 127.0.0.1:${closingPort} closed the connection before negotiating TLS`
      });
      await assert.rejects(probeTlsServer(`ftp://127.0.0.1:${silentPort}`, 21, {}, null, 100, 'ftp'), {
        message: `Connection timeout: 127.0.0.1:${silentPort} did not answer the AUTH TLS command after 100 ms`
      });
    } finally {
      connections.forEach(socket => socket.destroy());
      busy.close();
      closing.close();
      silent.close();
    }
  });

  it('should fail to read the certificate of a server closing the connection or not sending TDS packets', async () => {
    // a MySQL server greets first: the length of its greeting (3 bytes, little-endian), then its sequence id, 0
    const mysql = net.createServer(socket => socket.write(Buffer.from([0x4a, 0x00, 0x00, 0x00, 0x0a, 0x38, 0x2e, 0x30])));
    const closing = net.createServer(socket => socket.end());
    // answers the PRELOGIN message with ENCRYPT_ON, then sends a packet shorter than its header during the TLS handshake
    const garbled = net.createServer(socket =>
      socket.once('data', () => {
        const answer = Buffer.from([0x01, 0x00, 0x06, 0x00, 0x01, 0xff, 0x01]);
        socket.write(Buffer.concat([tdsPacket(0x04, 0x01, answer), Buffer.from([0x12, 0x01, 0x00, 0x00, 0, 0, 0, 0])]));
      })
    );
    const listen = async (server: net.Server) => {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      return (server.address() as net.AddressInfo).port;
    };
    const [mysqlPort, closingPort, garbledPort] = [await listen(mysql), await listen(closing), await listen(garbled)];
    try {
      await assert.rejects(probeTlsServer(`mssql://127.0.0.1:${mysqlPort}`, 1433, {}, null, 5000, 'tds'), {
        message: `The server 127.0.0.1:${mysqlPort} is not a Microsoft SQL Server`
      });
      await assert.rejects(probeTlsServer(`mssql://127.0.0.1:${closingPort}`, 1433, {}, null, 5000, 'tds'), {
        message: `The server 127.0.0.1:${closingPort} closed the connection before answering the PRELOGIN message`
      });
      await assert.rejects(probeTlsServer(`mssql://127.0.0.1:${garbledPort}`, 1433, {}, null, 5000, 'tds'), {
        message: `The server 127.0.0.1:${garbledPort} is not a Microsoft SQL Server`
      });
    } finally {
      mysql.close();
      closing.close();
      garbled.close();
    }
  });

  it('should time out when a Microsoft SQL Server does not answer the PRELOGIN message', async () => {
    const connections = new Set<net.Socket>();
    const silent = net.createServer(socket => connections.add(socket));
    await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
    const port = (silent.address() as net.AddressInfo).port;
    try {
      await assert.rejects(probeTlsServer(`mssql://127.0.0.1:${port}`, 1433, {}, null, 100, 'tds'), {
        message: `Connection timeout: 127.0.0.1:${port} did not answer the PRELOGIN message after 100 ms`
      });
      await assert.rejects(probeTlsServer('mssql://127.0.0.1:1', 1433, {}, null, 1000, 'tds'));
    } finally {
      connections.forEach(socket => socket.destroy());
      silent.close();
    }
  });

  it('should give the whole probe of a PostgreSQL server the timeout, its SSL request included', async () => {
    // accepts TLS late, then never completes the handshake
    const connections = new Set<net.Socket>();
    const slow = net.createServer(socket => {
      connections.add(socket);
      socket.once('data', () => setTimeout(() => socket.write('S'), 150));
    });
    await new Promise<void>(resolve => slow.listen(0, '127.0.0.1', resolve));
    const port = (slow.address() as net.AddressInfo).port;
    try {
      const start = Date.now();
      await assert.rejects(probeTlsServer(`postgresql://127.0.0.1:${port}`, 5432, {}, null, 300, 'postgresql'), {
        message: `Connection timeout: no certificate received from 127.0.0.1:${port} after 300 ms`
      });
      assert.ok(Date.now() - start < 550);
    } finally {
      connections.forEach(socket => socket.destroy());
      slow.close();
    }
  });

  it('should time out when a PostgreSQL server does not answer the SSL request', async () => {
    const connections = new Set<net.Socket>();
    const silent = net.createServer(socket => connections.add(socket));
    await new Promise<void>(resolve => silent.listen(0, '127.0.0.1', resolve));
    const port = (silent.address() as net.AddressInfo).port;
    try {
      await assert.rejects(probeTlsServer(`postgresql://127.0.0.1:${port}`, 5432, {}, null, 100, 'postgresql'), {
        message: `Connection timeout: 127.0.0.1:${port} did not answer the SSL request after 100 ms`
      });
      await assert.rejects(probeTlsServer('postgresql://127.0.0.1:1', 5432, {}, null, 1000, 'postgresql'));
    } finally {
      connections.forEach(socket => socket.destroy());
      silent.close();
    }
  });

  it('should read the certificate of a MySQL server, after its greeting and the SSL request', async () => {
    const accepting = await startFakeMySQLServer(selfSigned);
    const refusing = await startFakeMySQLServer(selfSigned, false);
    try {
      const { identity, authorized } = await probeTlsServer(`mysql://127.0.0.1:${accepting.port}`, 3306, {}, null, 5000, 'mysql');

      assert.deepStrictEqual(
        accepting.state.sslRequest,
        Buffer.concat([Buffer.from([32, 0, 0, 1, 0x01, 0x8a, 0, 0, 0, 0, 0, 1, 0x21]), Buffer.alloc(23)])
      );
      assert.strictEqual(identity.fingerprint, fingerprintOf(selfSigned.certificate));
      assert.strictEqual(authorized, false);
      await assert.rejects(probeTlsServer(`mysql://127.0.0.1:${refusing.port}`, 3306, {}, null, 5000, 'mysql'), {
        message: `The server 127.0.0.1:${refusing.port} does not accept TLS connections`
      });
      assert.strictEqual(refusing.state.sslRequest, null);
    } finally {
      accepting.close();
      refusing.close();
    }
  });

  it('should report a MySQL server refusing the connection, or not greeting as MySQL does', async () => {
    const errorPacket = Buffer.concat([
      Buffer.from([0xff, 0x6a, 0x04, 0x23]),
      Buffer.from('HY000'),
      Buffer.from("Host 'oibus' is not allowed to connect")
    ]);
    const servers = await Promise.all(
      [
        // an error packet, in two parts
        (socket: net.Socket) => {
          socket.write(Buffer.from([errorPacket.length, 0, 0, 0]));
          setTimeout(() => socket.write(errorPacket), 20);
        },
        (socket: net.Socket) => socket.write(Buffer.from([2, 0, 0, 0, 9, 0])),
        (_socket: net.Socket) => undefined,
        (socket: net.Socket) => socket.destroy()
      ].map(async greet => {
        const sockets = new Set<net.Socket>();
        const server = net.createServer(socket => {
          sockets.add(socket);
          greet(socket);
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        return {
          port: (server.address() as net.AddressInfo).port,
          close: () => {
            sockets.forEach(socket => socket.destroy());
            server.close();
          }
        };
      })
    );
    const [refusing, notMySQL, silent, closing] = servers;
    try {
      await assert.rejects(probeTlsServer(`mysql://127.0.0.1:${refusing.port}`, 3306, {}, null, 5000, 'mysql'), {
        message: `The server 127.0.0.1:${refusing.port} refused the connection: Host 'oibus' is not allowed to connect`
      });
      await assert.rejects(probeTlsServer(`mysql://127.0.0.1:${notMySQL.port}`, 3306, {}, null, 5000, 'mysql'), {
        message: `The server 127.0.0.1:${notMySQL.port} is not a MySQL or MariaDB server`
      });
      await assert.rejects(probeTlsServer(`mysql://127.0.0.1:${silent.port}`, 3306, {}, null, 100, 'mysql'), {
        message: `Connection timeout: 127.0.0.1:${silent.port} did not greet the client after 100 ms`
      });
      // without waiting for the timeout
      await assert.rejects(probeTlsServer(`mysql://127.0.0.1:${closing.port}`, 3306, {}, null, 60_000, 'mysql'), {
        message: `The server 127.0.0.1:${closing.port} closed the connection before greeting the client`
      });
      await assert.rejects(probeTlsServer('mysql://127.0.0.1:1', 3306, {}, null, 1000, 'mysql'));
    } finally {
      servers.forEach(server => server.close());
    }
  });

  it('should read the certificate a server presents through an HTTP proxy', async () => {
    let tunnelled: string | null = null;
    let authorization: string | undefined;
    const proxy = net.createServer(client => {
      client.once('data', data => {
        const request = data.toString();
        tunnelled = request.split(' ')[1];
        authorization = /proxy-authorization: (.*)\r\n/i.exec(request)?.[1];
        const [host, port] = tunnelled.split(':');
        const upstream = net.connect(Number(port), host === 'localhost' ? '127.0.0.1' : host, () => {
          client.write('HTTP/1.1 200 Connection established\r\n\r\n');
          upstream.pipe(client);
          client.pipe(upstream);
        });
        upstream.on('error', () => client.destroy());
      });
    });
    await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
    try {
      const { identity } = await probeTlsServer(
        `https://localhost:${issuedServer.port}/api`,
        443,
        toTlsTrust(ca.certificate, NO_REVOCATION),
        { url: `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`, username: 'user', password: 'pass' },
        5000
      );

      assert.strictEqual(identity.fingerprint, fingerprintOf(issued.certificate));
      assert.strictEqual(tunnelled, `localhost:${issuedServer.port}`);
      assert.strictEqual(authorization, `Basic ${Buffer.from('user:pass').toString('base64')}`);
    } finally {
      proxy.close();
    }
  });

  describe('through an https:// proxy', () => {
    let proxy: tls.Server;
    let proxyUrl: string;

    before(async () => {
      // the proxy presents the certificate issued by the test CA, and tunnels the connection to the server
      proxy = tls.createServer({ cert: issued.certificate, key: issued.privateKey }, client => {
        client.once('data', data => {
          const [host, port] = data.toString().split(' ')[1].split(':');
          const upstream = net.connect(Number(port), host === 'localhost' ? '127.0.0.1' : host, () => {
            client.write('HTTP/1.1 200 Connection established\r\n\r\n');
            upstream.pipe(client);
            client.pipe(upstream);
          });
          upstream.on('error', () => client.destroy());
        });
      });
      await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
      proxyUrl = `https://localhost:${(proxy.address() as net.AddressInfo).port}`;
    });

    after(() => {
      proxy.close();
    });

    it('should read the certificate of the server when the certificate of the proxy validates', async () => {
      const { identity } = await probeTlsServer(
        `https://localhost:${issuedServer.port}/api`,
        443,
        toTlsTrust(ca.certificate, NO_REVOCATION),
        { url: proxyUrl, tls: toTlsTrust(ca.certificate, NO_REVOCATION) },
        5000
      );

      assert.strictEqual(identity.fingerprint, fingerprintOf(issued.certificate));
    });

    it('should not connect to a proxy whose certificate does not validate', async () => {
      await assert.rejects(
        probeTlsServer(
          `https://localhost:${issuedServer.port}/api`,
          443,
          toTlsTrust(ca.certificate, NO_REVOCATION),
          { url: proxyUrl, tls: toTlsTrust(null, NO_REVOCATION) },
          5000
        ),
        (error: Error) => isCertificateError(error)
      );
    });
  });

  it('should fail to read the certificate of an unreachable server', async () => {
    const closed = net.createServer();
    await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as net.AddressInfo).port;
    closed.close();

    await assert.rejects(probeTlsServer(`https://127.0.0.1:${port}`, 443, {}, null, 5000), { code: 'ECONNREFUSED' });
  });

  it('should take the certificate trusted in the form, else the one selected, else the standard validation', () => {
    const findCertificate = mock.fn((_id: string) => ({ certificate: ca.certificate }));
    const formIdentity = toX509ServerIdentity(new crypto.X509Certificate(selfSigned.certificate).raw);

    assert.strictEqual(
      getTrustedCertificate({ certificateValidation: 'trusted', trustedCertificateId: 'ca' }, formIdentity, findCertificate),
      (formIdentity.details as X509ServerIdentityDetails).certificate
    );
    assert.strictEqual(
      getTrustedCertificate({ certificateValidation: 'trusted', trustedCertificateId: 'ca' }, null, findCertificate),
      ca.certificate
    );
    assert.deepStrictEqual(findCertificate.mock.calls[0].arguments, ['ca']);
    assert.strictEqual(
      getTrustedCertificate({ certificateValidation: 'trusted', trustedCertificateId: null }, null, findCertificate),
      undefined
    );
    assert.strictEqual(
      getTrustedCertificate({ certificateValidation: 'standard', trustedCertificateId: 'ca' }, null, findCertificate),
      null
    );
    // an identity trusted in the form without its certificate (an OPC UA one)
    const withoutCertificate: ServerIdentity = { ...formIdentity, details: { ...formIdentity.details, certificate: undefined } };
    assert.strictEqual(getTrustedCertificate({ certificateValidation: 'standard' }, withoutCertificate, findCertificate), null);
  });

  it('should tell how the certificate a server presents compares with the trust of the connector', () => {
    assert.strictEqual(toTlsTrustStatus(true, null), 'trusted');
    assert.strictEqual(toTlsTrustStatus(false, ca.certificate), 'changed');
    assert.strictEqual(toTlsTrustStatus(false, null), 'unknown');
    assert.strictEqual(toTlsTrustStatus(false, undefined), 'unknown');
  });

  it('should tell the errors of a certificate which does not validate', () => {
    assert.ok(isCertificateError(Object.assign(new Error('self-signed'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })));
    // as undici wraps them
    assert.ok(
      isCertificateError(new Error('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }) }))
    );
    // as mssql wraps them
    const tediousError = new Error('Failed to connect', { cause: Object.assign(new Error('x'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }) });
    assert.ok(isCertificateError(Object.assign(new Error('Failed to connect'), { originalError: tediousError })));
    assert.ok(!isCertificateError(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })));
    assert.ok(!isCertificateError('error'));
  });

  describe('TlsServerTrust', () => {
    const create = (url: string | null, trustedCertificateId: string | null, revocationList = NO_REVOCATION) => {
      const refuse = mock.fn();
      const certificates: Record<string, string> = { ca: ca.certificate, selfSigned: selfSigned.certificate };
      const trust = new TlsServerTrust(
        () => ({ certificateValidation: trustedCertificateId ? 'trusted' : 'standard', trustedCertificateId }),
        () => null,
        {
          getTrustedCertificate: id => ({ certificate: certificates[id] }),
          getRevocationList: () => revocationList.getRevocationList()
        },
        () => (url ? { url, defaultPort: 443, proxy: null, timeoutMs: 5000 } : null),
        refuse
      );
      return { trust, refuse };
    };

    it('should not read any certificate without TLS', async () => {
      const { trust } = create(null, null);

      assert.strictEqual(await trust.retrieveServerIdentity(), null);
      assert.deepStrictEqual(Object.keys(trust.tls()), ['checkServerIdentity']);
    });

    it('should refuse to read a certificate revoked in the store, which cannot be trusted', async () => {
      const { trust, refuse } = create(`https://localhost:${selfSignedServer.port}`, null, revoking(selfSigned));

      await assert.rejects(trust.retrieveServerIdentity(), {
        code: SERVER_REVOKED_ERROR_CODE,
        message: `The server presents the certificate ${fingerprintOf(selfSigned.certificate)}, revoked in the certificate store ("Revoked")`
      });
      // the connection refused for it is not kept for review
      assert.strictEqual(await trust.refuseIfNotTrusted(Object.assign(new Error('x'), { code: SERVER_REVOKED_ERROR_CODE })), false);
      assert.strictEqual(refuse.mock.callCount(), 0);
    });

    it('should read the certificate of the server, and tell whether it validates against the trusted one', async () => {
      const trusting = create(`https://localhost:${selfSignedServer.port}`, 'selfSigned');
      const presented = (await trusting.trust.retrieveServerIdentity())!;
      assert.strictEqual(trusting.trust.status(presented), 'trusted');

      const otherCertificate = create(`https://localhost:${selfSignedServer.port}`, 'ca');
      assert.strictEqual(otherCertificate.trust.status((await otherCertificate.trust.retrieveServerIdentity())!), 'changed');
      // an identity it did not read
      assert.strictEqual(otherCertificate.trust.status({ ...presented, fingerprint: 'other' }), 'unknown');
    });

    it('should keep the certificate of a server which does not validate as pending', async () => {
      const { trust, refuse } = create(`https://localhost:${selfSignedServer.port}`, null);

      assert.strictEqual(await trust.refuseIfNotTrusted(Object.assign(new Error('x'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })), true);
      assert.strictEqual(refuse.mock.calls[0].arguments[0].fingerprint, fingerprintOf(selfSigned.certificate));
      assert.strictEqual(refuse.mock.calls[0].arguments[1], 'unknown');

      assert.strictEqual(await trust.refuseIfNotTrusted(Object.assign(new Error('x'), { code: 'ECONNRESET' })), false);
      assert.strictEqual(refuse.mock.calls.length, 1);
    });

    it('should refuse a server trusted when connecting, but not when probing, as changed', async () => {
      // the probe validates the certificate against the trusted authority, the connection failed on it: the server changed
      const { trust, refuse } = create(`https://localhost:${issuedServer.port}`, 'ca');

      await trust.refuseIfNotTrusted(Object.assign(new Error('x'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }));

      assert.strictEqual(refuse.mock.calls[0].arguments[1], 'changed');
    });

    it('should not refuse the trusted certificate itself: trusting it again would not make it validate', async () => {
      const { trust, refuse } = create(`https://localhost:${selfSignedServer.port}`, 'selfSigned');

      // e.g. the certificate expired, or is not meant for a server
      assert.strictEqual(await trust.refuseIfNotTrusted(Object.assign(new Error('x'), { code: 'INVALID_PURPOSE' })), true);

      assert.strictEqual(refuse.mock.calls.length, 0);
      assert.strictEqual(trust.status((await trust.retrieveServerIdentity())!), 'trusted');
    });

    it('should not refuse a certificate out of its validity period: trusting it would not make it validate', async () => {
      const expired = await createCertificate('expired', null, { validTo: new Date(Date.now() - 86_400_000) });
      const expiredServer = await startServer(expired);
      try {
        const refuse = mock.fn(() => true);
        const trust = new TlsServerTrust(
          () => ({ certificateValidation: 'trusted', trustedCertificateId: null }),
          () => null,
          { getTrustedCertificate: () => ({ certificate: '' }), getRevocationList: () => ({ findRevoked: () => null }) },
          () => ({ url: `https://localhost:${expiredServer.port}`, defaultPort: 443, proxy: null, timeoutMs: 5000 }),
          refuse
        );

        const error = Object.assign(new Error('x'), { code: 'CERT_HAS_EXPIRED' });
        assert.strictEqual(getValidityError(error), null);
        assert.strictEqual(await trust.refuseIfNotTrusted(error), true);

        // not kept for review
        assert.strictEqual(refuse.mock.calls.length, 0);
        assert.match(getValidityError(error)!.message, /^The certificate of the server \(CN=expired\) expired on /);
        assert.strictEqual(trust.tls(), REFUSE_EVERY_CERTIFICATE);
      } finally {
        expiredServer.server.close();
      }
    });

    it('should tell that the authority trusted expired, rather than refuse the server as changed', async () => {
      const expiredAuthority = await createTestCertificate('expired CA', {
        ca: true,
        notBefore: new Date(Date.now() - 2 * 86_400_000),
        notAfter: new Date(Date.now() - 86_400_000)
      });
      const { server, port } = await startServer(await createCertificate('localhost', expiredAuthority, { dnsNames: ['localhost'] }));
      try {
        const refuse = mock.fn();
        const trust = new TlsServerTrust(
          () => ({ certificateValidation: 'trusted', trustedCertificateId: 'expired' }),
          () => null,
          { getTrustedCertificate: () => ({ certificate: expiredAuthority.certificate }), ...NO_REVOCATION },
          () => ({ url: `https://localhost:${port}`, defaultPort: 443, proxy: null, timeoutMs: 5000 }),
          refuse
        );
        const error = await new Promise<Error & { code?: string }>(resolve => {
          tls.connect({ port, host: 'localhost', servername: 'localhost', ...trust.tls() }).once('error', resolve);
        });
        assert.strictEqual(error.code, 'CERT_HAS_EXPIRED');

        assert.strictEqual(await trust.refuseIfNotTrusted(error), true);

        assert.strictEqual(refuse.mock.calls.length, 0);
        assert.match(getValidityError(error)!.message, /^The trusted certification authority \(CN=expired CA\) expired on /);
      } finally {
        server.close();
      }
    });

    it('should tell which certificate is out of its validity period from the identity too, keeping the content of the norths', async () => {
      const expiredServer = await startServer(await createCertificate('expired', null, { validTo: new Date(Date.now() - 86_400_000) }));
      try {
        const { trust } = create(`https://localhost:${expiredServer.port}`, null);

        const validityError = getValidityError(await trust.retrieveServerIdentity())!;
        assert.match(validityError.message, /^The certificate of the server \(CN=expired\) expired on /);
        assert.strictEqual(validityError.forceRetry, true);
      } finally {
        expiredServer.server.close();
      }
      // a certificate not trusted, but within its validity period
      const { trust } = create(`https://localhost:${selfSignedServer.port}`, null);
      assert.strictEqual(getValidityError(await trust.retrieveServerIdentity()), null);
    });

    it('should tell with the standard validation that an authority presented by the server expired', async () => {
      const root = await createTestCertificate('Root CA', { ca: true });
      const intermediate = await createTestCertificate('Intermediate CA', {
        ca: true,
        issuer: root,
        notBefore: new Date(Date.now() - 2 * 86_400_000),
        notAfter: new Date(Date.now() - 86_400_000)
      });
      const leaf = await createCertificate('localhost', intermediate, { dnsNames: ['localhost'] });
      const { server, port } = await startServer({ ...leaf, certificate: `${leaf.certificate}\n${intermediate.certificate}` });
      const defaultAuthorities = tls.getCACertificates('default');
      tls.setDefaultCACertificates([...defaultAuthorities, root.certificate]);
      try {
        const { trust, refuse } = create(`https://localhost:${port}`, null);
        const error = Object.assign(new Error('x'), { code: 'CERT_HAS_EXPIRED' });

        assert.strictEqual(await trust.refuseIfNotTrusted(error), true);

        assert.strictEqual(refuse.mock.calls.length, 0);
        assert.match(
          getValidityError(error)!.message,
          /^The certification authority presented by the server \(CN=Intermediate CA\) expired on /
        );
      } finally {
        tls.setDefaultCACertificates(defaultAuthorities);
        server.close();
      }
    });

    it('should find the certificate out of its validity period of a server reviewed elsewhere, without refusing it', async () => {
      const expiredServer = await startServer(await createCertificate('expired', null, { validTo: new Date(Date.now() - 86_400_000) }));
      const targetOf = (port: number) => ({ url: `https://localhost:${port}`, defaultPort: 443, proxy: null, timeoutMs: 5000 });
      const certificateError = () => Object.assign(new Error('x'), { code: 'CERT_HAS_EXPIRED' });
      try {
        const { trust, refuse } = create(null, null);
        const validityErrorOf = async (error: Error, port: number | null) => {
          await trust.findValidityError(error, port === null ? null : targetOf(port));
          return getValidityError(error)?.message ?? null;
        };

        assert.match((await validityErrorOf(certificateError(), expiredServer.port))!, /^The certificate of the server \(CN=expired\)/);
        // not trusted for another reason, not a certificate error, no TLS, not reachable
        assert.strictEqual(await validityErrorOf(certificateError(), selfSignedServer.port), null);
        assert.strictEqual(await validityErrorOf(new Error('x'), expiredServer.port), null);
        assert.strictEqual(await validityErrorOf(certificateError(), null), null);
        assert.strictEqual(await validityErrorOf(certificateError(), 1), null);
        assert.strictEqual(refuse.mock.calls.length, 0);
      } finally {
        expiredServer.server.close();
      }
    });

    it('should tell no certificate to renew for the other errors', () => {
      assert.strictEqual(getValidityError(new Error('x')), null);
      assert.strictEqual(getValidityError('x'), null);
      assert.strictEqual(getValidityError(null), null);
    });

    it('should read the certificate of a server reported failing without a cause, refusing it when it does not validate', async () => {
      const refusing = create(`https://localhost:${selfSignedServer.port}`, null);
      assert.strictEqual(await refusing.trust.refuseIfServerNotTrusted(), true);
      assert.strictEqual(refusing.refuse.mock.calls[0].arguments[0].fingerprint, fingerprintOf(selfSigned.certificate));
      assert.strictEqual(refusing.refuse.mock.calls[0].arguments[1], 'unknown');

      // the certificate validates: the failure has another cause
      const trusting = create(`https://localhost:${selfSignedServer.port}`, 'selfSigned');
      assert.strictEqual(await trusting.trust.refuseIfServerNotTrusted(), false);
      assert.strictEqual(trusting.refuse.mock.calls.length, 0);
    });

    it('should not refuse a server reported failing without a cause when its certificate cannot be read', async () => {
      const closed = net.createServer();
      await new Promise<void>(resolve => closed.listen(0, '127.0.0.1', resolve));
      const port = (closed.address() as net.AddressInfo).port;
      closed.close();

      for (const url of [`https://127.0.0.1:${port}`, null]) {
        const { trust, refuse } = create(url, null);
        assert.strictEqual(await trust.refuseIfServerNotTrusted(), false);
        assert.strictEqual(refuse.mock.calls.length, 0);
      }
    });

    it('should not keep a certificate out of its validity period reported failing without a cause', async () => {
      const expired = await createCertificate('expired', null, { validTo: new Date(Date.now() - 86_400_000) });
      const expiredServer = await startServer(expired);
      try {
        const { trust, refuse } = create(`https://localhost:${expiredServer.port}`, null);

        const error = new Error('unavailable');
        assert.strictEqual(await trust.refuseIfServerNotTrusted(error), true);
        assert.strictEqual(refuse.mock.calls.length, 0);
        assert.match(getValidityError(error)!.message, /expired on /);
      } finally {
        expiredServer.server.close();
      }
    });
  });
});
