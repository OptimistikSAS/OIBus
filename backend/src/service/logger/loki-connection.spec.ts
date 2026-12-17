import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterEach, before, beforeEach, describe, it } from 'node:test';

import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import { createTestCertificate, type TestCertificate } from '../../tests/utils/certificate-utils';
import { mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { TrustStore } from '../utils-tls';
import type * as LokiConnection from './loki-connection';

const nodeRequire = require;

interface ReceivedPush {
  url: string;
  authorization: string | undefined;
  body: string;
}

/** A Loki server answering the pushes with `status`, recording them */
const startLokiServer = async (
  answer: { status: number; body?: string },
  certificate: TestCertificate | null = null
): Promise<{ server: http.Server; address: string; received: Array<ReceivedPush> }> => {
  const received: Array<ReceivedPush> = [];
  const handler: http.RequestListener = (req, res) => {
    let body = '';
    req.on('data', chunk => (body += chunk));
    req.on('end', () => {
      received.push({ url: req.url!, authorization: req.headers.authorization, body });
      res.writeHead(answer.status).end(answer.body ?? '');
    });
  };
  const server = certificate
    ? https.createServer({ key: certificate.privateKey, cert: certificate.certificate }, handler)
    : http.createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { server, address: `${certificate ? 'https' : 'http'}://127.0.0.1:${port}`, received };
};

const NO_STORE: TrustStore = {
  getTrustedCertificate: certificateId => {
    throw new Error(`Certificate "${certificateId}" not found`);
  },
  getRevocationList: () => ({ findRevoked: () => null })
};

describe('Loki connection', () => {
  let servers: Array<http.Server>;
  // self-signed: trusted as is, whatever the host name
  let serverCertificate: TestCertificate;
  let LOKI_TEST_TIMEOUT_MS: typeof LokiConnection.LOKI_TEST_TIMEOUT_MS;
  let testLokiConnection: typeof LokiConnection.testLokiConnection;
  let toLokiProbeTarget: typeof LokiConnection.toLokiProbeTarget;
  let toLokiTrust: typeof LokiConnection.toLokiTrust;

  before(async () => {
    serverCertificate = await createTestCertificate('loki', { dnsNames: ['loki'] });
    // the password of the settings is decrypted as it is
    mockModule(nodeRequire, '../encryption.service', { __esModule: true, encryptionService: new EncryptionServiceMock() });
    ({ LOKI_TEST_TIMEOUT_MS, testLokiConnection, toLokiProbeTarget, toLokiTrust } = reloadModule<typeof LokiConnection>(
      nodeRequire,
      './loki-connection'
    ));
  });

  beforeEach(() => {
    servers = [];
  });

  afterEach(async () => {
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  });

  const start = async (answer: { status: number; body?: string }, certificate: TestCertificate | null = null) => {
    const loki = await startLokiServer(answer, certificate);
    servers.push(loki.server);
    return loki;
  };

  it('should read the identity of an https Loki server only', () => {
    assert.deepStrictEqual(toLokiProbeTarget('https://loki:3100'), {
      url: 'https://loki:3100',
      defaultPort: 443,
      proxy: null,
      timeoutMs: LOKI_TEST_TIMEOUT_MS
    });
    assert.strictEqual(toLokiProbeTarget('http://loki:3100'), null);
    assert.strictEqual(toLokiProbeTarget(''), null);
    assert.strictEqual(toLokiProbeTarget(null), null);
  });

  it('should push no log with the credentials of the settings', async () => {
    const loki = await start({ status: 204 });

    await testLokiConnection({ address: loki.address, username: 'oibus', password: 'secret' }, {});

    assert.deepStrictEqual(loki.received, [
      {
        url: '/loki/api/v1/push',
        authorization: `Basic ${Buffer.from('oibus:secret').toString('base64')}`,
        body: JSON.stringify({ streams: [] })
      }
    ]);
  });

  it('should push without credentials when the settings have no username', async () => {
    const loki = await start({ status: 204 });

    await testLokiConnection({ address: loki.address, username: null, password: null }, {});

    assert.strictEqual(loki.received[0].authorization, undefined);
  });

  it('should tell when the Loki server refuses the credentials', async () => {
    const loki = await start({ status: 401, body: 'no org id' });

    await assert.rejects(
      testLokiConnection({ address: loki.address, username: 'oibus', password: 'encrypted-secret' }, {}),
      new Error('The Loki server refused the credentials (401): no org id')
    );
  });

  it('should tell what the Loki server answers when it does not take the push', async () => {
    const loki = await start({ status: 500 });

    await assert.rejects(
      testLokiConnection({ address: loki.address, username: null, password: null }, {}),
      new Error('The Loki server answered 500')
    );
  });

  it('should validate the certificate of an https Loki server with the trust of the settings', async () => {
    const loki = await start({ status: 204 }, serverCertificate);
    const store: TrustStore = { ...NO_STORE, getTrustedCertificate: () => ({ certificate: serverCertificate.certificate }) };

    // the standard validation refuses a certificate no public certification authority issued
    const standard = toLokiTrust({ address: loki.address, certificateValidation: 'standard', trustedCertificateId: null }, NO_STORE);
    await assert.rejects(testLokiConnection({ address: loki.address, username: null, password: null }, standard.tls()));
    assert.strictEqual(loki.received.length, 0);

    const trusted = toLokiTrust({ address: loki.address, certificateValidation: 'trusted', trustedCertificateId: 'certificate-id' }, store);
    await testLokiConnection({ address: loki.address, username: null, password: null }, trusted.tls());
    assert.strictEqual(loki.received.length, 1);
  });

  it('should read the identity the Loki server presents, compared with the one trusted in the form', async () => {
    const loki = await start({ status: 204 }, serverCertificate);
    const formIdentity = {
      type: 'x509' as const,
      fingerprint: 'AB:CD',
      details: { keyType: 'rsa', certificate: serverCertificate.certificate }
    };

    const standard = toLokiTrust({ address: loki.address, certificateValidation: 'standard', trustedCertificateId: null }, NO_STORE);
    const presented = await standard.retrieveServerIdentity();
    assert.strictEqual(standard.status(presented!), 'unknown');

    const trustedInForm = toLokiTrust(
      { address: loki.address, certificateValidation: 'standard', trustedCertificateId: null },
      NO_STORE,
      formIdentity
    );
    assert.strictEqual(trustedInForm.status((await trustedInForm.retrieveServerIdentity())!), 'trusted');

    const clearText = toLokiTrust({ address: 'http://loki:3100', certificateValidation: 'standard', trustedCertificateId: null }, NO_STORE);
    assert.strictEqual(await clearText.retrieveServerIdentity(), null);
  });
});
