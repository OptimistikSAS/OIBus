import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import { createTestCertificate, type TestCertificate } from '../../tests/utils/certificate-utils';
import { SERVER_REVOKED_ERROR_CODE } from '../utils-server-identity';
import { toTlsTrust } from '../utils-tls';
import {
  createSyslogFormatter,
  SYSLOG_MAX_QUEUED_BYTES,
  SYSLOG_REVOCATION_CHECK_INTERVAL_MS,
  SyslogTlsSender,
  testSyslogConnection,
  toSyslogAddress,
  toSyslogConnectionError,
  toSyslogProbeTarget,
  toSyslogTrust
} from './syslog-connection';

/** A syslog server for the tests, over TLS or TCP, keeping what it receives */
interface TestServer {
  port: number;
  received: () => string;
  connections: Array<net.Socket>;
  close: () => Promise<void>;
}

/**
 * @param closeUnauthorized closes, without telling why, a TLS connection whose client presents no certificate validating (as
 * rsyslog does with `x509/certvalid`), once the handshake is done
 * @param paused reads nothing from the connections, until resumed
 */
const startServer = async (secure: tls.TlsOptions | null, closeUnauthorized = false, paused = false): Promise<TestServer> => {
  const chunks: Array<Buffer> = [];
  const connections: Array<net.Socket> = [];
  const onConnection = (socket: net.Socket) => {
    connections.push(socket);
    if (closeUnauthorized && !(socket as tls.TLSSocket).authorized) {
      socket.destroy();
      return;
    }
    if (paused) {
      socket.pause();
    }
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('error', () => undefined);
  };
  const server = secure ? tls.createServer(secure, onConnection) : net.createServer(onConnection);
  server.on('tlsClientError', () => undefined);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    received: () => Buffer.concat(chunks).toString(),
    connections,
    close: async () => {
      for (const socket of connections) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  };
};

const waitFor = async (condition: () => boolean, timeoutMs = 5000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Timeout waiting for the condition');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

let serverCertificate: TestCertificate;
let clientCertificate: TestCertificate;
// the certificates revoked in the store, by fingerprint (as `toRevocationList` finds them)
const revoked = new Set<string>();
const revocationSource = {
  getRevocationList: () => ({ findRevoked: (fingerprint: string) => (revoked.has(fingerprint) ? { name: 'revoked' } : null) })
};

before(async () => {
  serverCertificate = await createTestCertificate('localhost', { dnsNames: ['localhost'] });
  clientCertificate = await createTestCertificate('oibus', { extendedKeyUsages: ['1.3.6.1.5.5.7.3.2'] });
});

beforeEach(() => {
  revoked.clear();
});

describe('syslog connection', () => {
  describe('createSyslogFormatter', () => {
    const log = { level: 30, time: Date.parse('2026-12-17T10:00:00.000Z'), hostname: 'host', pid: 42, msg: 'é' };

    it('should prefix a message over TLS with its length in octets (RFC 5425)', () => {
      const frame = createSyslogFormatter('OIBus test', 'tls')(log);
      const [length, ...rest] = frame.split(' ');
      const message = rest.join(' ');
      assert.strictEqual(Number(length), Buffer.byteLength(message));
      assert.ok(message.startsWith('<134>1 2026-12-17T10:00:00Z host OIBus-test 42 - - '));
      assert.ok(!message.endsWith('\n'));
    });

    it('should terminate a message over UDP or TCP with a line feed', () => {
      for (const protocol of ['udp4', 'tcp'] as const) {
        const frame = createSyslogFormatter('OIBus', protocol)(log);
        assert.ok(frame.startsWith('<134>1 '));
        assert.ok(frame.endsWith('\n'));
      }
    });
  });

  describe('toSyslogProbeTarget', () => {
    it('should read the identity of a syslog server over TLS only', () => {
      assert.deepStrictEqual(toSyslogProbeTarget({ host: 'syslog', port: 6514, protocol: 'tls' }), {
        url: 'tls://syslog:6514',
        defaultPort: 6514,
        proxy: null,
        timeoutMs: 10_000
      });
      assert.strictEqual(toSyslogProbeTarget({ host: '::1', port: 6514, protocol: 'tls' })!.url, 'tls://[::1]:6514');
      assert.strictEqual(toSyslogProbeTarget({ host: 'syslog', port: 514, protocol: 'tcp' }), null);
      assert.strictEqual(toSyslogProbeTarget({ host: '', port: 6514, protocol: 'tls' }), null);
    });
  });

  describe('toSyslogConnectionError', () => {
    it('should tell what to do when the certificate of the syslog server does not validate', () => {
      assert.match(
        toSyslogConnectionError(Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }), 'syslog:6514')
          .message,
        /^The certificate of the syslog server syslog:6514 does not validate \(self-signed certificate\): test the export to syslog/
      );
      assert.strictEqual(
        toSyslogConnectionError(Object.assign(new Error('revoked'), { code: SERVER_REVOKED_ERROR_CODE }), 'syslog:6514').message,
        'The syslog server syslog:6514 is refused: revoked'
      );
      assert.strictEqual(
        toSyslogConnectionError(new Error('connect ECONNREFUSED'), 'syslog:6514').message,
        'Cannot send the logs to the syslog server syslog:6514: connect ECONNREFUSED'
      );
    });
  });

  describe('toSyslogTrust', () => {
    it('should probe a syslog server over TLS and tell whether its certificate validates', async () => {
      const server = await startServer({ cert: serverCertificate.certificate, key: serverCertificate.privateKey });
      try {
        const store = { ...revocationSource, getTrustedCertificate: () => ({ certificate: serverCertificate.certificate }) };
        const settings = { host: 'localhost', port: server.port, protocol: 'tls' as const, trustedCertificateId: null };

        const standard = toSyslogTrust({ ...settings, certificateValidation: 'standard' }, store);
        const identity = await standard.retrieveServerIdentity();
        assert.strictEqual(identity!.fingerprint, new crypto.X509Certificate(serverCertificate.certificate).fingerprint256);
        assert.strictEqual(standard.status(identity!), 'unknown');

        const trusted = toSyslogTrust({ ...settings, certificateValidation: 'trusted', trustedCertificateId: 'id' }, store);
        assert.strictEqual(trusted.status((await trusted.retrieveServerIdentity())!), 'trusted');

        assert.strictEqual(
          await toSyslogTrust({ ...settings, protocol: 'tcp', certificateValidation: 'standard' }, store).retrieveServerIdentity(),
          null
        );
      } finally {
        await server.close();
      }
    });
  });

  describe('testSyslogConnection', () => {
    let server: TestServer | null = null;

    afterEach(async () => {
      await server?.close();
      server = null;
    });

    it('should send a test message over TLS to a syslog server whose certificate validates', async () => {
      server = await startServer({ cert: serverCertificate.certificate, key: serverCertificate.privateKey });

      await testSyslogConnection(
        { host: 'localhost', port: server.port, protocol: 'tls', appName: 'OIBus' },
        toTlsTrust(serverCertificate.certificate, revocationSource),
        null
      );

      await waitFor(() => server!.received().includes('Test of the export of the logs to syslog'));
      assert.match(server.received(), /^\d+ <134>1 /);
    });

    it('should refuse a syslog server whose certificate does not validate', async () => {
      server = await startServer({ cert: serverCertificate.certificate, key: serverCertificate.privateKey });

      await assert.rejects(
        testSyslogConnection(
          { host: 'localhost', port: server.port, protocol: 'tls', appName: 'OIBus' },
          toTlsTrust(null, revocationSource),
          null
        ),
        /^Error: The certificate of the syslog server localhost:\d+ does not validate/
      );
      assert.strictEqual(server.received(), '');
    });

    it('should present the client certificate to a syslog server requiring one', async () => {
      server = await startServer({
        cert: serverCertificate.certificate,
        key: serverCertificate.privateKey,
        ca: [clientCertificate.certificate],
        requestCert: true,
        rejectUnauthorized: true
      });
      const trust = toTlsTrust(serverCertificate.certificate, revocationSource);
      const syslog = { host: 'localhost', port: server.port, protocol: 'tls' as const, appName: 'OIBus' };

      await assert.rejects(testSyslogConnection(syslog, trust, null), /^Error: Cannot send the logs to the syslog server localhost:\d+/);
      await testSyslogConnection(syslog, trust, { cert: clientCertificate.certificate, key: clientCertificate.privateKey });

      await waitFor(() => server!.received().includes('Test of the export of the logs to syslog'));
    });

    it('should report a syslog server closing the connection once the handshake is done, without a client certificate', async () => {
      server = await startServer(
        {
          cert: serverCertificate.certificate,
          key: serverCertificate.privateKey,
          ca: [clientCertificate.certificate],
          requestCert: true,
          rejectUnauthorized: false
        },
        true
      );
      const trust = toTlsTrust(serverCertificate.certificate, revocationSource);
      const syslog = { host: 'localhost', port: server.port, protocol: 'tls' as const, appName: 'OIBus' };

      await assert.rejects(
        testSyslogConnection(syslog, trust, null),
        /^Error: The syslog server localhost:\d+ closed the connection as soon as it was open: over TLS, it may require a client certificate/
      );
      await testSyslogConnection(syslog, trust, { cert: clientCertificate.certificate, key: clientCertificate.privateKey });

      await waitFor(() => server!.received().includes('Test of the export of the logs to syslog'));
    });

    it('should send a test message over TCP, terminated by a line feed', async () => {
      server = await startServer(null);

      await testSyslogConnection({ host: '127.0.0.1', port: server.port, protocol: 'tcp', appName: 'OIBus' }, {}, null);

      await waitFor(() => server!.received().endsWith('\n'));
      assert.match(server.received(), /^<134>1 .*Test of the export of the logs to syslog/);
    });

    it('should report a syslog server not reached', async () => {
      server = await startServer(null);
      const port = server.port;
      await server.close();
      server = null;

      await assert.rejects(
        testSyslogConnection({ host: '127.0.0.1', port, protocol: 'tcp', appName: 'OIBus' }, {}, null),
        /^Error: Cannot send the logs to the syslog server 127\.0\.0\.1:\d+: connect ECONNREFUSED/
      );
    });
  });

  describe('SyslogTlsSender', () => {
    let server: TestServer | null = null;
    let sender: SyslogTlsSender | null = null;
    let reports: Array<string>;

    beforeEach(() => {
      reports = [];
    });

    afterEach(async () => {
      mock.timers.reset();
      await sender?.close();
      sender = null;
      await server?.close();
      server = null;
    });

    const createSender = (
      port: number,
      getTlsOptions: ConstructorParameters<typeof SyslogTlsSender>[0]['getTlsOptions'],
      acceptanceDelayMs?: number
    ) => new SyslogTlsSender({ host: 'localhost', port, getTlsOptions, report: message => reports.push(message), acceptanceDelayMs });

    it('should send the messages again when the syslog server closes the connection once the handshake is done', async () => {
      server = await startServer(
        {
          cert: serverCertificate.certificate,
          key: serverCertificate.privateKey,
          ca: [clientCertificate.certificate],
          requestCert: true,
          rejectUnauthorized: false
        },
        true
      );
      let attempts = 0;
      sender = createSender(
        server.port,
        () => {
          attempts += 1;
          // the client certificate is selected after the first connection is refused
          return {
            trust: toTlsTrust(serverCertificate.certificate, revocationSource),
            clientCertificate: attempts > 1 ? { cert: clientCertificate.certificate, key: clientCertificate.privateKey } : null
          };
        },
        100
      );
      sender.send('5 first');

      await waitFor(() => server!.received() === '5 first');
      sender.send('6 second');
      await waitFor(() => server!.received() === '5 first6 second');
      assert.strictEqual(attempts, 2);
      assert.strictEqual(reports.length, 1);
      assert.match(reports[0], /^The syslog server localhost:\d+ closed the connection as soon as it was open/);
    });

    it('should tell when the client certificate has expired, as the syslog server just closes the connection', async () => {
      server = await startServer(
        {
          cert: serverCertificate.certificate,
          key: serverCertificate.privateKey,
          ca: [serverCertificate.certificate],
          requestCert: true,
          rejectUnauthorized: false
        },
        true
      );
      sender = createSender(
        server.port,
        () => ({
          trust: toTlsTrust(serverCertificate.certificate, revocationSource),
          clientCertificate: { cert: clientCertificate.certificate, key: clientCertificate.privateKey, expired: 'The certificate expired' }
        }),
        100
      );
      sender.send('5 first');

      await waitFor(() => reports.length > 0);
      assert.match(reports[0], /^The syslog server localhost:\d+ closed the connection .*\. The certificate expired$/);
    });

    it('should keep the messages the syslog server does not read yet, up to a size', async () => {
      server = await startServer({ cert: serverCertificate.certificate, key: serverCertificate.privateKey }, false, true);
      sender = createSender(
        server.port,
        () => ({ trust: toTlsTrust(serverCertificate.certificate, revocationSource), clientCertificate: null }),
        10
      );
      await waitFor(() => server!.connections.length === 1);
      await new Promise(resolve => setTimeout(resolve, 100));
      // far more than the syslog server and the network buffer, beyond the size kept
      const frame = `65536 ${'x'.repeat(65_536)}`;
      const count = Math.ceil((8 * SYSLOG_MAX_QUEUED_BYTES) / frame.length);
      for (let i = 0; i < count; i++) {
        sender.send(frame);
      }
      server.connections[0].resume();

      await waitFor(() => reports.length === 1, 10_000);
      assert.match(reports[0], /^\d+ logs were dropped while they could not be sent to the syslog server localhost:\d+$/);
      const dropped = Number(reports[0].split(' ')[0]);
      await waitFor(() => server!.received().length === (count - dropped) * frame.length, 10_000);
    });

    it('should keep the messages sent before the connection, send them once connected, then send the next ones', async () => {
      server = await startServer({ cert: serverCertificate.certificate, key: serverCertificate.privateKey });
      sender = createSender(server.port, () => ({
        trust: toTlsTrust(serverCertificate.certificate, revocationSource),
        clientCertificate: null
      }));

      sender.send('5 first');
      await waitFor(() => server!.received() === '5 first');
      sender.send('6 second');
      await waitFor(() => server!.received() === '5 first6 second');

      await sender.close();
      sender = null;
      assert.deepStrictEqual(reports, []);
    });

    it('should report a certificate which does not validate once, and connect again', async () => {
      server = await startServer({ cert: serverCertificate.certificate, key: serverCertificate.privateKey });
      let attempts = 0;
      sender = createSender(server.port, () => {
        attempts += 1;
        return { trust: toTlsTrust(null, revocationSource), clientCertificate: null };
      });
      sender.send('4 lost');

      await waitFor(() => attempts >= 2, 5000);
      assert.strictEqual(reports.length, 1);
      assert.match(reports[0], /^The certificate of the syslog server localhost:\d+ does not validate/);
      assert.strictEqual(server.received(), '');
    });

    it('should report TLS options which cannot be read, and not connect', async () => {
      server = await startServer({ cert: serverCertificate.certificate, key: serverCertificate.privateKey });
      sender = createSender(server.port, () => {
        throw new Error('Certificate "client" was revoked');
      });

      await waitFor(() => reports.length === 1);
      assert.match(reports[0], /^Cannot send the logs to the syslog server localhost:\d+: Certificate "client" was revoked$/);
      assert.strictEqual(server.connections.length, 0);
    });

    it('should close the connection once the certificate of the syslog server is revoked in the store', async () => {
      mock.timers.enable({ apis: ['setInterval'] });
      server = await startServer({ cert: serverCertificate.certificate, key: serverCertificate.privateKey });
      sender = createSender(server.port, () => ({
        trust: toTlsTrust(serverCertificate.certificate, revocationSource),
        clientCertificate: null
      }));
      sender.send('5 first');
      await waitFor(() => server!.received() === '5 first');
      const connection = server.connections[0];

      mock.timers.tick(SYSLOG_REVOCATION_CHECK_INTERVAL_MS);
      assert.strictEqual(connection.destroyed, false);
      revoked.add(new crypto.X509Certificate(serverCertificate.certificate).fingerprint256);
      mock.timers.tick(SYSLOG_REVOCATION_CHECK_INTERVAL_MS);

      await waitFor(() => reports.length === 1);
      assert.match(reports[0], /^The syslog server localhost:\d+ is refused: The server presents the certificate .* revoked/);
    });
  });

  it('should write the address of a syslog server with an IPv6 address in brackets', () => {
    assert.strictEqual(toSyslogAddress('syslog', 6514), 'syslog:6514');
    assert.strictEqual(toSyslogAddress('fe80::1', 6514), '[fe80::1]:6514');
  });
});

after(() => {
  mock.timers.reset();
});
