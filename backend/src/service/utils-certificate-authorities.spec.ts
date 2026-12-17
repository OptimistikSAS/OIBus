import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import https from 'node:https';
import type net from 'node:net';
import tls from 'node:tls';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type { CertificateAuthoritiesDTO } from '../../shared/model/internal/engine.model';

import type { ILogger } from '../model/logger.model';
import { createTestCertificate, type TestCertificate } from '../tests/utils/certificate-utils';
import { createMock } from '../tests/utils/test-utils';
import { clearProxyAgentCache, HTTPRequest } from './http-request.utils';
import {
  applyStandardCertificateAuthorities,
  describeCertificateAuthorities,
  getAppliedCertificateAuthorities,
  getSystemCertificateLocations,
  getSystemCertificateStore,
  logCertificateAuthorities
} from './utils-certificate-authorities';
import type { RevocationSource } from './utils-server-identity';
import { toTlsTrust } from './utils-tls';

const fingerprintOf = (pem: string) => new crypto.X509Certificate(pem).fingerprint256;

/** The store revoking these certificates (PEM) */
const revoking = (...revoked: Array<string>): RevocationSource => ({
  getRevocationList: () => ({
    findRevoked: fingerprint => (revoked.some(certificate => fingerprintOf(certificate) === fingerprint) ? { name: 'Revoked' } : null)
  })
});

const STATUS: CertificateAuthoritiesDTO = {
  standardCertificateAuthorities: 'bundled-and-system',
  bundled: 118,
  extra: 0,
  system: 12,
  systemNotBundled: 2,
  systemStore: 'macos',
  systemLocations: [],
  error: null
};

describe('utils-certificate-authorities', () => {
  const realGetCACertificates = tls.getCACertificates;
  // the list of this process, which NODE_USE_SYSTEM_CA may have changed: restored after the tests
  const initialDefault = tls.getCACertificates('default');
  let system: Array<string>;

  beforeEach(() => {
    system = [];
    // the certification authorities of the operating system are the ones of the tests
    mock.method(tls, 'getCACertificates', (type?: 'default' | 'system' | 'bundled' | 'extra') =>
      type === 'system' ? system : realGetCACertificates(type)
    );
  });

  afterEach(() => {
    mock.restoreAll();
  });

  after(() => {
    tls.setDefaultCACertificates(initialDefault);
  });

  it('should tell where the certification authorities of the operating system are read', () => {
    assert.strictEqual(getSystemCertificateStore('win32'), 'windows');
    assert.strictEqual(getSystemCertificateStore('darwin'), 'macos');
    assert.strictEqual(getSystemCertificateStore('linux'), 'openssl');
    assert.deepStrictEqual(getSystemCertificateLocations('openssl', {}), ['/etc/ssl/cert.pem', '/etc/ssl/certs']);
    assert.deepStrictEqual(getSystemCertificateLocations('openssl', { SSL_CERT_FILE: '/ca.pem', SSL_CERT_DIR: '/cas' }), [
      '/ca.pem',
      '/cas'
    ]);
    assert.deepStrictEqual(getSystemCertificateLocations('windows', { SSL_CERT_FILE: '/ca.pem' }), []);
  });

  it('should trust the certification authorities of Node.js only', () => {
    system = [tls.getCACertificates('bundled')[0]];

    const status = applyStandardCertificateAuthorities('bundled');

    assert.deepStrictEqual(status, {
      standardCertificateAuthorities: 'bundled',
      bundled: tls.getCACertificates('bundled').length,
      extra: tls.getCACertificates('extra').length,
      system: 0,
      systemNotBundled: 0,
      systemStore: getSystemCertificateStore(),
      systemLocations: getSystemCertificateLocations(getSystemCertificateStore()),
      error: null
    });
    assert.strictEqual(getAppliedCertificateAuthorities(), status);
    assert.deepStrictEqual(
      new Set(realGetCACertificates('default').map(fingerprintOf)),
      new Set([...tls.getCACertificates('bundled'), ...tls.getCACertificates('extra')].map(fingerprintOf))
    );
  });

  it('should count the distinct certification authorities of the operating system, and the ones not bundled', async () => {
    const internal = await createTestCertificate('Internal CA', { ca: true });
    const bundled = tls.getCACertificates('bundled')[0];
    // Node.js leaves out what is not a certificate
    system = [internal.certificate, internal.certificate, bundled, 'not a certificate'];

    const status = applyStandardCertificateAuthorities('bundled-and-system');
    assert.strictEqual(status.error, null);
    assert.strictEqual(status.system, 2);
    assert.strictEqual(status.systemNotBundled, 1);
    assert.strictEqual(realGetCACertificates('default').map(fingerprintOf).includes(fingerprintOf(internal.certificate)), true);
  });

  it('should fall back on the certification authorities of Node.js when the ones of the operating system cannot be read', () => {
    mock.method(tls, 'getCACertificates', (type?: 'default' | 'system' | 'bundled' | 'extra') => {
      if (type === 'system') {
        throw new Error('store not readable');
      }
      return realGetCACertificates(type);
    });

    const status = applyStandardCertificateAuthorities('bundled-and-system');

    assert.strictEqual(status.standardCertificateAuthorities, 'bundled-and-system');
    assert.strictEqual(status.error, 'store not readable');
    assert.strictEqual(status.system, 0);
    assert.strictEqual(
      realGetCACertificates('default').length,
      tls.getCACertificates('bundled').length + tls.getCACertificates('extra').length
    );
  });

  it('should describe and log what the standard validation trusts', () => {
    assert.deepStrictEqual(describeCertificateAuthorities(STATUS), {
      level: 'info',
      message:
        'The standard certificate validation trusts the 118 certification authorities bundled with Node.js, and the 12 of ' +
        'the macOS keychains, 2 of them not bundled with Node.js'
    });
    assert.deepStrictEqual(
      describeCertificateAuthorities({
        ...STATUS,
        systemStore: 'openssl',
        systemLocations: ['/etc/ssl/cert.pem', '/etc/ssl/certs'],
        system: 0
      }),
      {
        level: 'warn',
        message:
          'No certification authority was found in the OpenSSL certificate file and directory (/etc/ssl/cert.pem, /etc/ssl/certs): ' +
          'the standard certificate validation trusts the 118 certification authorities bundled with Node.js only'
      }
    );
    assert.deepStrictEqual(describeCertificateAuthorities({ ...STATUS, standardCertificateAuthorities: 'bundled', system: 0, extra: 1 }), {
      level: 'info',
      message:
        'The standard certificate validation trusts the 118 certification authorities bundled with Node.js and 1 of NODE_EXTRA_CA_CERTS'
    });
    assert.deepStrictEqual(describeCertificateAuthorities({ ...STATUS, systemStore: 'windows', error: 'failed', system: 0 }), {
      level: 'error',
      message:
        'The certification authorities of the operating system could not be read (failed): the standard certificate validation ' +
        'trusts the 118 certification authorities bundled with Node.js only'
    });

    const logger = createMock<ILogger>();
    logCertificateAuthorities({ ...STATUS, systemStore: 'windows', error: 'failed' }, logger);
    assert.strictEqual(logger.error.mock.calls.length, 1);
    logCertificateAuthorities(STATUS, logger);
    assert.strictEqual(logger.info.mock.calls.length, 1);
  });

  describe('with a server whose certification authority the operating system trusts', () => {
    let internalCa: TestCertificate;
    let otherCa: TestCertificate;
    let server: https.Server;
    let port: number;

    before(async () => {
      internalCa = await createTestCertificate('Internal CA', { ca: true });
      otherCa = await createTestCertificate('Other CA', { ca: true });
      const serverCertificate = await createTestCertificate('localhost', { issuer: internalCa, ca: false, dnsNames: ['localhost'] });
      server = https.createServer({ cert: serverCertificate.certificate, key: serverCertificate.privateKey }, (_request, response) =>
        response.end('ok')
      );
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      port = (server.address() as net.AddressInfo).port;
    });

    after(async () => {
      await new Promise(resolve => server.close(resolve));
    });

    beforeEach(() => {
      system = [internalCa.certificate];
      clearProxyAgentCache();
    });

    /** Connects with tls.connect, as the database drivers and MQTT do */
    const connect = (options: tls.ConnectionOptions = {}): Promise<string> =>
      new Promise(resolve => {
        const socket = tls.connect({ host: '127.0.0.1', servername: 'localhost', port, ...options }, () => {
          socket.end();
          resolve('connected');
        });
        socket.on('error', error => resolve((error as NodeJS.ErrnoException).code ?? error.message));
      });

    /** Gets the page with the https agent of Node.js, as the Azure and AWS SDKs do */
    const get = (): Promise<string> =>
      new Promise(resolve => {
        https
          .get(
            { host: '127.0.0.1', servername: 'localhost', port, path: '/', agent: new https.Agent({ maxCachedSessions: 0 }) },
            response => {
              response.resume();
              resolve('connected');
            }
          )
          .on('error', error => resolve((error as NodeJS.ErrnoException).code ?? error.message));
      });

    /**
     * Sends a request with undici, as the REST and OIAnalytics clients do, with the standard validation of the store: the
     * message of the error when it fails
     */
    const request = async (revocationSource = revoking()): Promise<string> => {
      try {
        const response = await HTTPRequest(`https://localhost:${port}/`, { tls: toTlsTrust(null, revocationSource) });
        await response.body.text();
        return 'connected';
      } catch (error: unknown) {
        return (error as Error).message;
      }
    };
    const NOT_VERIFIED = /unable to verify the first certificate/;

    it('should refuse it with the certification authorities of Node.js only', async () => {
      applyStandardCertificateAuthorities('bundled');

      assert.strictEqual(await connect(), 'UNABLE_TO_VERIFY_LEAF_SIGNATURE');
      assert.strictEqual(await get(), 'UNABLE_TO_VERIFY_LEAF_SIGNATURE');
      assert.match(await request(), NOT_VERIFIED);
    });

    it('should accept it with the certification authorities of the operating system, then refuse it again without', async () => {
      applyStandardCertificateAuthorities('bundled-and-system');

      assert.strictEqual(await connect(), 'connected');
      assert.strictEqual(await connect(toTlsTrust(null, revoking())), 'connected');
      assert.strictEqual(await get(), 'connected');
      assert.strictEqual(await request(), 'connected');

      applyStandardCertificateAuthorities('bundled');
      clearProxyAgentCache();
      assert.strictEqual(await connect(), 'UNABLE_TO_VERIFY_LEAF_SIGNATURE');
      assert.match(await request(), NOT_VERIFIED);
    });

    it('should refuse it when its certification authority is revoked in the store, whatever its source', async () => {
      applyStandardCertificateAuthorities('bundled-and-system');

      assert.strictEqual(await connect(toTlsTrust(null, revoking(internalCa.certificate))), 'ERR_OIBUS_SERVER_REVOKED');
      assert.match(await request(revoking(internalCa.certificate)), /revoked in the certificate store/);
    });

    it('should not change the trusted certificate validation', async () => {
      applyStandardCertificateAuthorities('bundled-and-system');

      // another certification authority is trusted: the ones of the operating system are not
      assert.strictEqual(await connect(toTlsTrust(otherCa.certificate, revoking())), 'UNABLE_TO_VERIFY_LEAF_SIGNATURE');
      assert.strictEqual(await connect(toTlsTrust(internalCa.certificate, revoking())), 'connected');
    });
  });
});
