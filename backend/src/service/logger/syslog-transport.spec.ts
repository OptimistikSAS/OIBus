import assert from 'node:assert/strict';
import os from 'node:os';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import { createTestCertificate } from '../../tests/utils/certificate-utils';
import { mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { TlsTrust } from '../utils-tls';
import type { SyslogClientCertificate, SyslogTlsSenderOptions } from './syslog-connection';
import type { SyslogTransportOptions } from './syslog-transport';

const nodeRequire = require;

// the certification authorities the thread of the log transports trusts, set as a transport starts
const certificateAuthorities = { applyLogCertificateAuthorities: mock.fn() };

type CreateTransport = (opts: SyslogTransportOptions) => Promise<unknown>;
type ToSyslogField = (value: string | undefined | null) => string;
type ToSyslogTlsTrust = (
  options: SyslogTransportOptions,
  store: { getTrustedCertificate: (id: string) => { certificate: string } }
) => TlsTrust;

let createTransport: CreateTransport;
let toSyslogField: ToSyslogField;
let toSyslogTlsTrust: ToSyslogTlsTrust;
// the certificate of the syslog server, trusted as is
let trustedPem: string;

// Over TLS: the sender, oibus.db, its certificate store and the encryption of the private keys
let senders: Array<{ options: SyslogTlsSenderOptions; send: ReturnType<typeof mock.fn>; close: ReturnType<typeof mock.fn> }>;
let mockDatabase: ReturnType<typeof mock.fn>;
let mockDatabaseClose: ReturnType<typeof mock.fn>;
let mockGetTrustedCertificate: ReturnType<typeof mock.fn>;
let mockGetClientCertificate: ReturnType<typeof mock.fn>;
let mockEncryptionInit: ReturnType<typeof mock.fn>;
let expectedHostname: string;

// Per-test mocks initialised in beforeEach
let mockBuildOptions: ReturnType<typeof mock.fn>;
let mockMessageBuilderFactory: ReturnType<typeof mock.fn>;
let mockFormatMessage: ReturnType<typeof mock.fn>;
let mockSocketWrite: ReturnType<typeof mock.fn>;
let mockSocketDestroy: ReturnType<typeof mock.fn>;
let mockSocketOn: ReturnType<typeof mock.fn>;
let mockSocketTransport: ReturnType<typeof mock.fn>;

// Captured build() handlers
let capturedSourceFn: ((source: AsyncIterable<unknown>) => Promise<void>) | null = null;
let capturedCloseFn: (() => Promise<void>) | null = null;
// Captured `socket.on('error', ...)` handler registered by SyslogTransport.connect()
let capturedSocketErrorHandler: ((error: Error) => void) | null = null;

before(async () => {
  trustedPem = (await createTestCertificate('syslog', { dnsNames: ['syslog'] })).certificate;
  // Mock pino-syslog/lib/utils
  nodeRequire('pino-syslog/lib/utils');
  const utilsPath = nodeRequire.resolve('pino-syslog/lib/utils');
  nodeRequire.cache[utilsPath]!.exports = {
    buildOptions: (...args: Array<unknown>) => mockBuildOptions(...args)
  };

  // Mock pino-syslog/lib/rfc5424
  nodeRequire('pino-syslog/lib/rfc5424');
  const rfc5424Path = nodeRequire.resolve('pino-syslog/lib/rfc5424');
  nodeRequire.cache[rfc5424Path]!.exports = {
    messageBuilderFactory: (...args: Array<unknown>) => mockMessageBuilderFactory(...args)
  };

  // Mock pino-socket
  nodeRequire('pino-socket');
  const pinoSocketPath = nodeRequire.resolve('pino-socket');
  nodeRequire.cache[pinoSocketPath]!.exports = (...args: Array<unknown>) => mockSocketTransport(...args);

  // Mock pino-abstract-transport — captures sourceFn and closeFn
  const buildMock = (sourceFn: (source: AsyncIterable<unknown>) => Promise<void>, opts: { close: () => Promise<void> }) => {
    capturedSourceFn = sourceFn;
    capturedCloseFn = opts.close;
    return {};
  };
  nodeRequire('pino-abstract-transport');
  const pinoAbstractPath = nodeRequire.resolve('pino-abstract-transport');
  nodeRequire.cache[pinoAbstractPath]!.exports = { __esModule: true, default: buildMock };

  mockModule(nodeRequire, 'better-sqlite3', {
    __esModule: true,
    default: function Database(...args: Array<unknown>) {
      return mockDatabase(...args);
    }
  });
  mockModule(nodeRequire, './config-trust-store', {
    __esModule: true,
    toConfigTrustStore: () => ({
      getTrustedCertificate: (id: string) => mockGetTrustedCertificate(id),
      getRevocationList: () => ({ findRevoked: () => null })
    }),
    toConfigClientCertificates: () => (id: string) => mockGetClientCertificate(id),
    applyLogCertificateAuthorities: (...args: Array<unknown>) => certificateAuthorities.applyLogCertificateAuthorities(...args)
  });
  mockModule(nodeRequire, '../encryption.service', {
    __esModule: true,
    encryptionService: { init: (...args: Array<unknown>) => mockEncryptionInit(...args) }
  });
  mockModule(nodeRequire, './syslog-connection', {
    ...nodeRequire('./syslog-connection'),
    SyslogTlsSender: function SyslogTlsSender(this: (typeof senders)[number], options: SyslogTlsSenderOptions) {
      this.options = options;
      this.send = mock.fn();
      this.close = mock.fn(async () => undefined);
      senders.push(this);
    }
  });

  const syslogTransportModule = reloadModule<{
    default: CreateTransport;
    toSyslogField: ToSyslogField;
    toSyslogTlsTrust: ToSyslogTlsTrust;
  }>(nodeRequire, './syslog-transport');
  createTransport = syslogTransportModule.default;
  toSyslogField = syslogTransportModule.toSyslogField;
  toSyslogTlsTrust = syslogTransportModule.toSyslogTlsTrust;
  expectedHostname = toSyslogField(os.hostname());
});

beforeEach(() => {
  Object.assign(certificateAuthorities, { applyLogCertificateAuthorities: mock.fn() });
  mockSocketWrite = mock.fn();
  mockSocketDestroy = mock.fn();
  capturedSocketErrorHandler = null;
  mockSocketOn = mock.fn((event: string, handler: (error: Error) => void) => {
    if (event === 'error') capturedSocketErrorHandler = handler;
  });
  const mockSocket = { write: mockSocketWrite, destroy: mockSocketDestroy, on: mockSocketOn };
  mockSocketTransport = mock.fn(async () => mockSocket);
  mockFormatMessage = mock.fn((log: unknown) => `formatted:${JSON.stringify(log)}`);
  mockMessageBuilderFactory = mock.fn(() => mockFormatMessage);
  mockBuildOptions = mock.fn((opts: unknown) => opts);
  capturedSourceFn = null;
  capturedCloseFn = null;
  senders = [];
  mockDatabaseClose = mock.fn();
  mockDatabase = mock.fn(() => ({ close: mockDatabaseClose }));
  mockGetTrustedCertificate = mock.fn(() => ({ certificate: trustedPem }));
  mockGetClientCertificate = mock.fn((): SyslogClientCertificate => ({ cert: 'CERT', key: 'KEY' }));
  mockEncryptionInit = mock.fn();
});

afterEach(() => {
  mock.restoreAll();
});

describe('SyslogTransport (createTransport)', () => {
  const defaultOpts: SyslogTransportOptions = {
    host: 'syslog.example.com',
    port: 514,
    protocol: 'udp4',
    appName: 'OIBus'
  };

  it('should set the certification authorities of the standard validation of its thread, without the ones revoked in oibus.db', async () => {
    await createTransport(defaultOpts);
    await createTransport({ ...defaultOpts, standardCertificateAuthorities: 'bundled-and-system' });

    assert.deepStrictEqual(
      certificateAuthorities.applyLogCertificateAuthorities.mock.calls.map(call => call.arguments),
      [
        [undefined, undefined],
        ['bundled-and-system', undefined]
      ]
    );
  });

  it('should initialise the formatter and connect the socket on creation', async () => {
    await createTransport(defaultOpts);

    assert.strictEqual(mockBuildOptions.mock.calls.length, 1);
    assert.deepStrictEqual(mockBuildOptions.mock.calls[0].arguments[0], {
      appname: defaultOpts.appName,
      newline: true,
      enablePipelining: false
    });
    assert.strictEqual(mockMessageBuilderFactory.mock.calls.length, 1);
    assert.strictEqual(mockSocketTransport.mock.calls.length, 1);
    assert.deepStrictEqual(mockSocketTransport.mock.calls[0].arguments[0], {
      address: defaultOpts.host,
      port: defaultOpts.port,
      mode: defaultOpts.protocol,
      reconnect: true,
      sourceStream: false
    });
    assert.ok(capturedSourceFn !== null);
    assert.ok(capturedCloseFn !== null);
  });

  it('should sanitize the appName before building syslog options', async () => {
    await createTransport({ ...defaultOpts, appName: 'OIBus dev macOS ARM' });

    assert.deepStrictEqual(mockBuildOptions.mock.calls[0].arguments[0], {
      appname: 'OIBus-dev-macOS-ARM',
      newline: true,
      enablePipelining: false
    });
  });

  it('should register an error listener on the socket, logging (not throwing) on socket errors', async () => {
    await createTransport(defaultOpts);

    assert.strictEqual(mockSocketOn.mock.calls.length, 1);
    assert.strictEqual(mockSocketOn.mock.calls[0].arguments[0], 'error');
    assert.ok(capturedSocketErrorHandler !== null);

    const consoleSpy = mock.method(console, 'error', () => undefined);
    // Simulates pino-socket's UDP mode forwarding a dgram send failure (e.g. ECONNREFUSED when the
    // syslog server is down) as an 'error' event. Without this listener, Node would throw and crash
    // the process — calling it here must not throw.
    assert.doesNotThrow(() => capturedSocketErrorHandler!(new Error('send ECONNREFUSED')));

    assert.strictEqual(consoleSpy.mock.calls.length, 1);
    assert.match(consoleSpy.mock.calls[0].arguments[0] as string, /^Syslog socket error at syslog\.example\.com:514: send ECONNREFUSED/);
    mock.restoreAll();
  });

  it('should log an error and continue when socket connection fails', async () => {
    mockSocketTransport = mock.fn(async () => {
      throw new Error('connection refused');
    });
    const consoleSpy = mock.method(console, 'error', () => undefined);

    await createTransport(defaultOpts);

    assert.strictEqual(consoleSpy.mock.calls.length, 1);
    assert.match(consoleSpy.mock.calls[0].arguments[0] as string, /^Failed to connect to syslog server at syslog\.example\.com:514/);
    mock.restoreAll();
  });

  it('source handler should format and write each log to the socket, mutating time/hostname/pid in place', async () => {
    await createTransport(defaultOpts);

    const isoTime = '2026-07-27T09:20:41.228Z';
    const expectedTime = Date.parse(isoTime);
    const log: Record<string, unknown> = { level: 30, msg: 'hello', time: isoTime };
    async function* makeSource() {
      yield log;
    }
    await capturedSourceFn!(makeSource());

    // Mutated in place rather than replaced with a copy — same object reference throughout.
    assert.strictEqual(mockFormatMessage.mock.calls.length, 1);
    assert.strictEqual(mockFormatMessage.mock.calls[0].arguments[0], log);
    assert.strictEqual(log.level, 30);
    assert.strictEqual(log.msg, 'hello');
    assert.strictEqual(log.time, expectedTime);
    assert.strictEqual(log.hostname, expectedHostname);
    assert.strictEqual(log.pid, process.pid);
    assert.strictEqual(mockSocketWrite.mock.calls.length, 1);
    assert.strictEqual(mockSocketWrite.mock.calls[0].arguments[0], `formatted:${JSON.stringify(log)}`);
  });

  it('source handler should forward itemId/itemName/groupId/groupName untouched, when present', async () => {
    await createTransport(defaultOpts);

    const log: Record<string, unknown> = {
      level: 30,
      msg: 'hello',
      time: '2026-07-27T09:20:41.228Z',
      scopeType: 'south',
      scopeId: 'southId',
      scopeName: 'South connector',
      itemId: 'itemId',
      itemName: 'Item name',
      groupId: 'groupId',
      groupName: 'Group name'
    };
    async function* makeSource() {
      yield log;
    }
    await capturedSourceFn!(makeSource());

    // Not filtered/allow-listed anywhere in this transport — passed through as-is to the formatter.
    assert.strictEqual(mockFormatMessage.mock.calls[0].arguments[0], log);
    assert.strictEqual(log.itemId, 'itemId');
    assert.strictEqual(log.itemName, 'Item name');
    assert.strictEqual(log.groupId, 'groupId');
    assert.strictEqual(log.groupName, 'Group name');
    assert.strictEqual(mockSocketWrite.mock.calls[0].arguments[0], `formatted:${JSON.stringify(log)}`);
  });

  it('source handler should forward null itemId/itemName/groupId/groupName, when absent', async () => {
    await createTransport(defaultOpts);

    const log: Record<string, unknown> = {
      level: 30,
      msg: 'hello',
      time: '2026-07-27T09:20:41.228Z',
      scopeType: 'internal',
      scopeId: null,
      scopeName: null,
      itemId: null,
      itemName: null,
      groupId: null,
      groupName: null
    };
    async function* makeSource() {
      yield log;
    }
    await capturedSourceFn!(makeSource());

    assert.strictEqual(mockSocketWrite.mock.calls[0].arguments[0], `formatted:${JSON.stringify(log)}`);
  });

  it('source handler should log an error and continue when formatting/writing throws', async () => {
    await createTransport(defaultOpts);
    mockFormatMessage.mock.mockImplementationOnce(() => {
      throw new Error('bad message');
    });
    const consoleSpy = mock.method(console, 'error', () => undefined);

    const log = { level: 30, msg: 'hello', time: '2026-07-27T09:20:41.228Z' };
    async function* makeSource() {
      yield log;
    }
    await capturedSourceFn!(makeSource());

    assert.strictEqual(mockSocketWrite.mock.calls.length, 0);
    assert.strictEqual(consoleSpy.mock.calls.length, 1);
    assert.match(consoleSpy.mock.calls[0].arguments[0] as string, /^Failed to write message to syslog server at syslog\.example\.com:514/);
    mock.restoreAll();
  });

  it('source handler should silently skip writes when socket is null (connect failed)', async () => {
    mockSocketTransport = mock.fn(async () => {
      throw new Error('no connection');
    });
    mock.method(console, 'error', () => undefined);

    await createTransport(defaultOpts);

    const log = { level: 30, msg: 'lost' };
    async function* makeSource() {
      yield log;
    }
    await capturedSourceFn!(makeSource());

    assert.strictEqual(mockSocketWrite.mock.calls.length, 0);
    mock.restoreAll();
  });

  it('close handler should destroy the socket and clear the reference', async () => {
    await createTransport(defaultOpts);

    await capturedCloseFn!();

    assert.strictEqual(mockSocketDestroy.mock.calls.length, 1);
  });

  it('close handler should be a no-op when socket is null (connect failed)', async () => {
    mockSocketTransport = mock.fn(async () => {
      throw new Error('no connection');
    });
    mock.method(console, 'error', () => undefined);

    await createTransport(defaultOpts);
    await capturedCloseFn!();

    assert.strictEqual(mockSocketDestroy.mock.calls.length, 0);
    mock.restoreAll();
  });

  it('second call to end() should be a no-op (socket already nulled)', async () => {
    await createTransport(defaultOpts);

    await capturedCloseFn!(); // destroys socket, sets socket = null
    await capturedCloseFn!(); // second call — socket is null, should not throw

    assert.strictEqual(mockSocketDestroy.mock.calls.length, 1);
  });
});

describe('SyslogTransport over TLS (createTransport)', () => {
  const tlsOpts: SyslogTransportOptions = {
    host: 'syslog.example.com',
    port: 6514,
    protocol: 'tls',
    appName: 'OIBus',
    configDatabasePath: '/data/oibus.db',
    certificateValidation: 'standard',
    trustedCertificateId: null,
    clientCertificateId: null
  };

  it('should send the messages framed by their length (RFC 5425) through the TLS sender, not pino-socket', async () => {
    await createTransport(tlsOpts);

    assert.deepStrictEqual(mockBuildOptions.mock.calls[0].arguments[0], { appname: 'OIBus', newline: false, enablePipelining: false });
    assert.strictEqual(mockSocketTransport.mock.calls.length, 0);
    assert.deepStrictEqual(mockDatabase.mock.calls[0].arguments, ['/data/oibus.db', { readonly: true, fileMustExist: true }]);
    assert.strictEqual(senders.length, 1);
    assert.strictEqual(senders[0].options.host, 'syslog.example.com');
    assert.strictEqual(senders[0].options.port, 6514);

    const log: Record<string, unknown> = { level: 30, msg: 'hello', time: '2026-07-27T09:20:41.228Z' };
    async function* makeSource() {
      yield log;
    }
    await capturedSourceFn!(makeSource());
    const message = `formatted:${JSON.stringify(log)}`;
    assert.deepStrictEqual(senders[0].send.mock.calls[0].arguments, [`${Buffer.byteLength(message)} ${message}`]);

    await capturedCloseFn!();
    assert.strictEqual(senders[0].close.mock.calls.length, 1);
    assert.strictEqual(mockDatabaseClose.mock.calls.length, 1);
  });

  it('should validate the certificate of the syslog server with the store, presenting no client certificate', async () => {
    await createTransport(tlsOpts);

    const { trust, clientCertificate } = senders[0].options.getTlsOptions();
    assert.strictEqual(trust.ca, undefined);
    assert.ok(trust.checkServerIdentity);
    assert.strictEqual(clientCertificate, null);
    assert.strictEqual(mockEncryptionInit.mock.calls.length, 0);
  });

  it('should read the trusted certificate and the client certificate of the store at each connection', async () => {
    const cryptoSettings = { securityKey: 'key', tokenSecret: 'secret' };
    await createTransport({
      ...tlsOpts,
      certificateValidation: 'trusted',
      trustedCertificateId: 'trusted-id',
      clientCertificateId: 'client-id',
      cryptoSettings
    });

    assert.deepStrictEqual(mockEncryptionInit.mock.calls[0].arguments, [cryptoSettings]);
    senders[0].options.getTlsOptions();
    const { trust, clientCertificate } = senders[0].options.getTlsOptions();
    assert.deepStrictEqual(trust.ca, [trustedPem]);
    assert.deepStrictEqual(clientCertificate, { cert: 'CERT', key: 'KEY' });
    assert.strictEqual(mockGetTrustedCertificate.mock.calls.length, 2);
    assert.deepStrictEqual(mockGetClientCertificate.mock.calls[1].arguments, ['client-id']);
  });

  it('should send no log while the trusted certificate is not selected or cannot be read', async () => {
    await createTransport({ ...tlsOpts, certificateValidation: 'trusted', trustedCertificateId: null });
    assert.throws(() => senders[0].options.getTlsOptions(), /the validation of its certificate selects no trusted certificate/);

    mockGetTrustedCertificate.mock.mockImplementation(() => {
      throw new Error('Certificate "revoked-id" was revoked');
    });
    await createTransport({ ...tlsOpts, certificateValidation: 'trusted', trustedCertificateId: 'revoked-id' });
    assert.throws(() => senders[1].options.getTlsOptions(), /Certificate "revoked-id" was revoked/);
  });

  it('should refuse every certificate when oibus.db cannot be read', async () => {
    mockDatabase.mock.mockImplementation(() => {
      throw new Error('unable to open database file');
    });
    const consoleSpy = mock.method(console, 'error', () => undefined);

    await createTransport(tlsOpts);

    assert.match(
      consoleSpy.mock.calls[0].arguments[0] as string,
      /^The certificate of the syslog server syslog\.example\.com:6514 cannot be validated, no log is sent: unable to open database file/
    );
    assert.deepStrictEqual(senders[0].options.getTlsOptions(), { trust: { ca: [] }, clientCertificate: null });
    await capturedCloseFn!();
    mock.restoreAll();
  });

  it('should report through the console why the logs cannot be sent', async () => {
    const consoleSpy = mock.method(console, 'error', () => undefined);
    await createTransport(tlsOpts);

    senders[0].options.report('The certificate of the syslog server does not validate');

    assert.deepStrictEqual(consoleSpy.mock.calls[0].arguments, ['The certificate of the syslog server does not validate']);
    mock.restoreAll();
  });
});

describe('toSyslogTlsTrust', () => {
  it('should validate with the standard validation when none is given', () => {
    const trust = toSyslogTlsTrust(
      { host: 'syslog', port: 6514, protocol: 'tls', appName: 'OIBus' },
      { getTrustedCertificate: () => ({ certificate: trustedPem }) }
    );
    assert.strictEqual(trust.ca, undefined);
  });
});

describe('toSyslogField', () => {
  it('should return the NILVALUE for undefined, null or empty input', () => {
    assert.strictEqual(toSyslogField(undefined), '-');
    assert.strictEqual(toSyslogField(null), '-');
    assert.strictEqual(toSyslogField(''), '-');
  });

  it('should leave a valid single-token value unchanged', () => {
    assert.strictEqual(toSyslogField('OIBus'), 'OIBus');
  });

  it('should collapse whitespace runs into a single dash', () => {
    assert.strictEqual(toSyslogField('OIBus dev   macOS ARM'), 'OIBus-dev-macOS-ARM');
  });

  it('should strip non-printable-ASCII characters', () => {
    assert.strictEqual(toSyslogField('café'), 'caf');
  });

  it('should truncate to 48 characters', () => {
    const longValue = 'a'.repeat(60);
    assert.strictEqual(toSyslogField(longValue), 'a'.repeat(48));
  });

  it('should return the NILVALUE when sanitization strips everything', () => {
    assert.strictEqual(toSyslogField('   '), '-');
  });

  it('should return the NILVALUE when the input is only non-printable characters and no whitespace remains to collapse into a dash', () => {
    // Control characters (e.g. \x01, \x02) are not matched by \s, so they reach the
    // non-printable-ASCII strip directly and leave an empty string, exercising the `|| '-'`
    // fallback (as opposed to '   ' above, where whitespace collapsing already yields '-').
    assert.strictEqual(toSyslogField('\x01\x02'), '-');
  });
});
