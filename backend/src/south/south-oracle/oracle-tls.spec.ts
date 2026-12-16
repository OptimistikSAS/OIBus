import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type net from 'node:net';
import tls from 'node:tls';
import { after, before, describe, it } from 'node:test';

import oracledb from 'oracledb';

import { type RevocationSource, SERVER_REVOKED_ERROR_CODE } from '../../service/utils-server-identity';
import { isCertificateError, REFUSE_EVERY_CERTIFICATE, type TlsTrust, toTlsTrust } from '../../service/utils-tls';
import { createTestCertificate, type TestCertificate } from '../../tests/utils/certificate-utils';
import { toTransportTrust, withOracleTlsTrust } from './oracle-tls';

const nodeRequire = require;

/** The store revoking these certificates */
const revoking = (...revoked: Array<TestCertificate>): RevocationSource => ({
  getRevocationList: () => ({
    findRevoked: fingerprint =>
      revoked.some(certificate => new crypto.X509Certificate(certificate.certificate).fingerprint256 === fingerprint)
        ? { name: 'Revoked' }
        : null
  })
});
const NO_REVOCATION = revoking();

/** The cause of an error, telling why the certificate was refused */
const causeCode = (error: unknown): unknown => ((error as Error).cause as NodeJS.ErrnoException | undefined)?.code;

describe('Oracle TLS', () => {
  let ca: TestCertificate;
  let issued: TestCertificate;
  let other: TestCertificate;
  let server: tls.Server;
  let port: number;
  // what the client sent once the connection is secured (its connect packet), null when refused before
  let securedData: Buffer | null = null;
  const sockets = new Set<net.Socket>();

  before(async () => {
    ca = await createTestCertificate('OIBus test CA', { ca: true });
    issued = await createTestCertificate('localhost', { issuer: ca, dnsNames: ['localhost'] });
    other = await createTestCertificate('other');
    // a fake Oracle listener with TCPS: it records what the client sends once secured, without answering
    server = tls.createServer({ cert: issued.certificate, key: issued.privateKey }, socket => {
      sockets.add(socket);
      socket.on('error', () => undefined);
      socket.on('data', (data: Buffer) => {
        securedData = data;
        socket.destroy();
      });
    });
    server.on('tlsClientError', () => undefined);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as net.AddressInfo).port;
  });

  after(() => {
    sockets.forEach(socket => socket.destroy());
    server.close();
  });

  const attributes = (host: string): oracledb.ConnectionAttributes => ({
    user: 'oibus',
    password: 'secret',
    connectString: `tcps://${host}:${port}/oibus?connect_timeout=2`
  });

  /** Connects through oracledb (the fake listener never answers): sent once secured, or why it was refused */
  const connect = async (trust: TlsTrust, host = 'localhost'): Promise<string> => {
    securedData = null;
    try {
      await withOracleTlsTrust(trust, host, () => oracledb.getConnection(attributes(host)));
      return 'connected';
    } catch (error: unknown) {
      if (securedData) {
        return 'sent';
      }
      if (isCertificateError(error)) {
        return 'certificate refused';
      }
      return causeCode(error) === SERVER_REVOKED_ERROR_CODE ? 'revoked' : (error as Error).message;
    }
  };

  it('should validate the certificate of the server against a trusted certification authority, with its host name', async () => {
    assert.strictEqual(await connect(toTlsTrust(ca.certificate, NO_REVOCATION)), 'sent');
    assert.strictEqual(await connect(toTlsTrust(ca.certificate, NO_REVOCATION), '127.0.0.1'), 'certificate refused');
  });

  it('should trust a server certificate as is, although its issuer is not trusted', async () => {
    assert.strictEqual(await connect(toTlsTrust(issued.certificate, NO_REVOCATION), '127.0.0.1'), 'sent');
    assert.strictEqual(await connect(toTlsTrust(other.certificate, NO_REVOCATION)), 'certificate refused');
  });

  it('should refuse a certificate revoked in the store before sending anything', async () => {
    assert.strictEqual(await connect(toTlsTrust(ca.certificate, revoking(ca))), 'revoked');
    assert.strictEqual(await connect(toTlsTrust(issued.certificate, revoking(issued)), '127.0.0.1'), 'revoked');
  });

  it('should refuse a certificate the public authorities did not issue with the standard validation', async () => {
    assert.strictEqual(await connect(toTlsTrust(null, NO_REVOCATION)), 'certificate refused');
    assert.strictEqual(await connect(REFUSE_EVERY_CERTIFICATE), 'certificate refused');
  });

  it('should validate the connections of a pool with the trust of the connector', async () => {
    securedData = null;
    const pool = await withOracleTlsTrust(toTlsTrust(issued.certificate, NO_REVOCATION), '127.0.0.1', () =>
      oracledb.createPool({ ...attributes('127.0.0.1'), poolMin: 0, poolMax: 1, poolIncrement: 1 })
    );
    try {
      await assert.rejects(pool.getConnection());
      assert.ok(securedData);
    } finally {
      await pool.close(0);
    }

    securedData = null;
    const refusing = await withOracleTlsTrust(toTlsTrust(other.certificate, NO_REVOCATION), '127.0.0.1', () =>
      oracledb.createPool({ ...attributes('127.0.0.1'), poolMin: 0, poolMax: 1, poolIncrement: 1 })
    );
    try {
      await assert.rejects(refusing.getConnection(), error => isCertificateError(error));
      assert.strictEqual(securedData, null);
    } finally {
      await refusing.close(0);
    }
  });

  it('should validate the certificate of a server a listener redirected to with its host name or the one of the listener', () => {
    const presented = new crypto.X509Certificate(issued.certificate).toLegacyObject();
    const trust = toTlsTrust(ca.certificate, NO_REVOCATION);

    // issued for localhost
    assert.strictEqual(toTransportTrust(trust, ['node1.example.com', 'localhost']).checkServerIdentity!('', presented), undefined);
    assert.strictEqual(toTransportTrust(trust, ['localhost', 'scan.example.com']).checkServerIdentity!('', presented), undefined);
    const refused = toTransportTrust(trust, ['node1.example.com', 'scan.example.com']).checkServerIdentity!('', presented);
    assert.match(refused!.message, /node1\.example\.com/);
    // revoked whatever the host
    const revoked = toTransportTrust(toTlsTrust(ca.certificate, revoking(issued)), ['node1.example.com', 'localhost']);
    assert.strictEqual((revoked.checkServerIdentity!('', presented) as NodeJS.ErrnoException).code, SERVER_REVOKED_ERROR_CODE);
    // a single host: the trust as is
    assert.strictEqual(toTransportTrust(trust, ['localhost']), trust);
    assert.strictEqual(toTransportTrust(REFUSE_EVERY_CERTIFICATE, ['a', 'b']), REFUSE_EVERY_CERTIFICATE);
  });

  it('should refuse to connect when oracledb no longer opens its TLS connections through the completed tlsConnect', async t => {
    const transport = nodeRequire('oracledb/lib/thin/sqlnet/ntTcp.js') as { prototype: object };
    const completed: unknown = Reflect.get(transport.prototype, 'tlsConnect');
    t.after(() => Reflect.set(transport.prototype, 'tlsConnect', completed));
    Reflect.set(transport.prototype, 'tlsConnect', async () => undefined);
    const open = t.mock.fn(async () => 'opened');

    await assert.rejects(withOracleTlsTrust(toTlsTrust(null, NO_REVOCATION), 'localhost', open), /oracledb no longer opens its TLS/);
    assert.strictEqual(open.mock.callCount(), 0);
  });

  it('should leave the validation of oracledb to the connections opened without the trust of a connector', async () => {
    securedData = null;
    // oracledb validates against the certification authorities of Node.js: the test certification authority is not one
    await assert.rejects(oracledb.getConnection(attributes('localhost')));
    assert.strictEqual(securedData, null);
  });
});
