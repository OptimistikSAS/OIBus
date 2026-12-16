import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import mysql from 'mysql2/promise';

import { type RevocationSource, SERVER_REVOKED_ERROR_CODE } from '../../service/utils-server-identity';
import { isCertificateError, REFUSE_EVERY_CERTIFICATE, type TlsTrust, toTlsTrust } from '../../service/utils-tls';
import { createTestCertificate, type TestCertificate } from '../../tests/utils/certificate-utils';
import { type FakeMySQLServerState, startFakeMySQLServer } from '../../tests/utils/fake-mysql-server';
import { toMySQLSslOptions } from './mysql-tls';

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

describe('MySQL TLS', () => {
  let ca: TestCertificate;
  let issued: TestCertificate;
  let other: TestCertificate;
  let server: { port: number; state: FakeMySQLServerState; close: () => void };

  before(async () => {
    ca = await createTestCertificate('OIBus test CA', { ca: true });
    issued = await createTestCertificate('localhost', { issuer: ca, dnsNames: ['localhost'] });
    other = await createTestCertificate('other');
    server = await startFakeMySQLServer(issued);
  });

  after(() => {
    server.close();
  });

  /** Connects through mysql2 (the fake server never authenticates): the credentials sent once secured, or why it was refused */
  const connect = async (trust: TlsTrust, host = 'localhost'): Promise<string> => {
    server.state.securedData = null;
    try {
      await mysql.createConnection({
        host,
        port: server.port,
        user: 'oibus',
        password: 'secret',
        connectTimeout: 2000,
        ssl: toMySQLSslOptions(trust, host)
      });
      return 'connected';
    } catch (error: unknown) {
      if (server.state.securedData) {
        return 'credentials sent';
      }
      if (isCertificateError(error)) {
        return 'certificate refused';
      }
      return ((error as Error).cause as NodeJS.ErrnoException | undefined)?.code === SERVER_REVOKED_ERROR_CODE
        ? 'revoked'
        : (error as Error).message;
    }
  };

  it('should validate the certificate of the server against a trusted certification authority, with its host name', async () => {
    assert.strictEqual(await connect(toTlsTrust(ca.certificate, NO_REVOCATION)), 'credentials sent');
    assert.strictEqual(await connect(toTlsTrust(ca.certificate, NO_REVOCATION), '127.0.0.1'), 'certificate refused');
  });

  it('should trust a server certificate as is, although its issuer is not trusted', async () => {
    assert.strictEqual(await connect(toTlsTrust(issued.certificate, NO_REVOCATION), '127.0.0.1'), 'credentials sent');
    assert.strictEqual(await connect(toTlsTrust(other.certificate, NO_REVOCATION)), 'certificate refused');
  });

  it('should refuse a certificate revoked in the store before sending the credentials', async () => {
    assert.strictEqual(await connect(toTlsTrust(ca.certificate, revoking(ca))), 'revoked');
    assert.strictEqual(await connect(toTlsTrust(issued.certificate, revoking(issued)), '127.0.0.1'), 'revoked');
  });

  it('should refuse a certificate the public authorities did not issue with the standard validation', async () => {
    assert.strictEqual(await connect(toTlsTrust(null, NO_REVOCATION)), 'certificate refused');
    assert.strictEqual(await connect(REFUSE_EVERY_CERTIFICATE), 'certificate refused');
  });

  it('should give mysql2 the closest options of its own', () => {
    // without the trust of the connector, a symbol
    const plain = (options: object) => JSON.parse(JSON.stringify(options));
    assert.deepStrictEqual(plain(toMySQLSslOptions(toTlsTrust(ca.certificate, NO_REVOCATION), 'h')), {
      rejectUnauthorized: true,
      verifyIdentity: true,
      ca: [ca.certificate]
    });
    assert.deepStrictEqual(plain(toMySQLSslOptions(toTlsTrust(issued.certificate, NO_REVOCATION), 'h')), {
      rejectUnauthorized: true,
      verifyIdentity: false,
      ca: [issued.certificate]
    });
    assert.deepStrictEqual(plain(toMySQLSslOptions(toTlsTrust(null, NO_REVOCATION), 'h')), {
      rejectUnauthorized: true,
      verifyIdentity: true
    });
  });
});
