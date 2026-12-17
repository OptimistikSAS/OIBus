import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import { createTestCertificate } from '../../tests/utils/certificate-utils';
import { mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { TlsTrust } from '../utils-tls';
import type { LokiTransportOptions } from './loki-transport';

const nodeRequire = require;

// the certification authorities the thread of the log transports trusts, set as a transport starts
const certificateAuthorities = { applyLogCertificateAuthorities: mock.fn() };

type CreateTransport = (options: LokiTransportOptions) => EventEmitter;

let createTransport: CreateTransport;
// the certificate of the Loki server, trusted as is
let trustedPem: string;

let mockDatabase: ReturnType<typeof mock.fn>;
let mockDatabaseClose: ReturnType<typeof mock.fn>;
let mockSelectCertificate: ReturnType<typeof mock.fn>;
let mockSelectRevoked: ReturnType<typeof mock.fn>;
let mockPinoLoki: ReturnType<typeof mock.fn>;
let mockUndiciFetch: ReturnType<typeof mock.fn>;
let agents: Array<{
  options: { connect: TlsTrust & { maxCachedSessions?: number }; keepAliveTimeout?: number; keepAliveMaxTimeout?: number };
  close: ReturnType<typeof mock.fn>;
}>;
let transport: EventEmitter;
let globalFetch: typeof fetch;
let mockGlobalFetch: ReturnType<typeof mock.fn>;

const options = (overrides: Partial<LokiTransportOptions> = {}): LokiTransportOptions => ({
  host: 'https://loki:3100',
  basicAuth: { username: 'oibus', password: 'secret' },
  labels: { name: 'OIBus' },
  batching: { interval: 60, maxBufferSize: 50000 },
  configDatabasePath: '/data/oibus.db',
  certificateValidation: 'standard',
  trustedCertificateId: null,
  ...overrides
});

before(async () => {
  trustedPem = (await createTestCertificate('loki', { dnsNames: ['loki'] })).certificate;
  mockModule(nodeRequire, 'better-sqlite3', {
    __esModule: true,
    default: function Database(...args: Array<unknown>) {
      return mockDatabase(...args);
    }
  });
  mockModule(nodeRequire, 'pino-loki', {
    __esModule: true,
    default: (...args: Array<unknown>) => mockPinoLoki(...args)
  });
  mockModule(nodeRequire, 'undici', {
    __esModule: true,
    Agent: function Agent(this: (typeof agents)[number], agentOptions: (typeof agents)[number]['options']) {
      this.options = agentOptions;
      this.close = mock.fn(async () => undefined);
      agents.push(this);
    },
    fetch: (...args: Array<unknown>) => mockUndiciFetch(...args)
  });
  mockModule(nodeRequire, './config-trust-store', {
    ...nodeRequire('./config-trust-store'),
    applyLogCertificateAuthorities: (...args: Array<unknown>) => certificateAuthorities.applyLogCertificateAuthorities(...args)
  });
  createTransport = reloadModule<{ default: CreateTransport }>(nodeRequire, './loki-transport').default;
});

beforeEach(() => {
  Object.assign(certificateAuthorities, { applyLogCertificateAuthorities: mock.fn() });
  agents = [];
  transport = new EventEmitter();
  mockPinoLoki = mock.fn(() => transport);
  mockUndiciFetch = mock.fn(async () => ({ ok: true }));
  mockSelectCertificate = mock.fn(() => ({
    certificate: trustedPem,
    status: 'active',
    purposes: '["trust"]'
  }));
  mockSelectRevoked = mock.fn(() => []);
  mockDatabaseClose = mock.fn();
  mockDatabase = mock.fn(() => ({
    prepare: (query: string) => (query.includes('WHERE id = ?') ? { get: mockSelectCertificate } : { all: mockSelectRevoked }),
    close: mockDatabaseClose
  }));
  globalFetch = globalThis.fetch;
  mockGlobalFetch = mock.fn(async () => ({ ok: true, global: true }));
  globalThis.fetch = mockGlobalFetch as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = globalFetch;
  mock.restoreAll();
});

describe('Loki transport', () => {
  it('should set the certification authorities of the standard validation of its thread, without the ones revoked in oibus.db, not passed to pino-loki', () => {
    createTransport(options());
    createTransport(options({ standardCertificateAuthorities: 'bundled-and-system' }));

    assert.deepStrictEqual(
      certificateAuthorities.applyLogCertificateAuthorities.mock.calls.map(call => call.arguments),
      [
        [undefined, '/data/oibus.db'],
        ['bundled-and-system', '/data/oibus.db']
      ]
    );
    assert.ok(!('standardCertificateAuthorities' in (mockPinoLoki.mock.calls[1].arguments[0] as object)));
  });

  it('should export the logs to an http Loki server with pino-loki as it is', () => {
    const result = createTransport(options({ host: 'http://loki:3100' }));

    assert.strictEqual(result, transport);
    assert.deepStrictEqual(mockPinoLoki.mock.calls[0].arguments, [
      {
        host: 'http://loki:3100',
        basicAuth: { username: 'oibus', password: 'secret' },
        labels: { name: 'OIBus' },
        batching: { interval: 60, maxBufferSize: 50000 }
      }
    ]);
    assert.strictEqual(mockDatabase.mock.calls.length, 0);
    assert.strictEqual(agents.length, 0);
    assert.strictEqual(globalThis.fetch, mockGlobalFetch);
  });

  it('should send the logs to an https Loki server validating its certificate with the standard validation', async () => {
    createTransport(options());

    assert.deepStrictEqual(mockDatabase.mock.calls[0].arguments, ['/data/oibus.db', { readonly: true, fileMustExist: true }]);
    assert.deepStrictEqual(Object.keys(mockPinoLoki.mock.calls[0].arguments[0] as object).sort(), [
      'basicAuth',
      'batching',
      'host',
      'labels'
    ]);
    // no TLS session resumed, the certificates revoked in the store refused
    assert.strictEqual(agents[0].options.connect.maxCachedSessions, 0);
    // no connection kept from one push to the next, which would skip the check of the revocations
    assert.strictEqual(agents[0].options.keepAliveTimeout, 1000);
    assert.strictEqual(agents[0].options.keepAliveMaxTimeout, 1000);
    assert.strictEqual(agents[0].options.connect.ca, undefined);
    assert.ok(agents[0].options.connect.checkServerIdentity);

    const init = { method: 'POST', body: '{}' };
    assert.deepStrictEqual(await fetch(new URL('loki/api/v1/push', 'https://loki:3100'), init), { ok: true });
    assert.deepStrictEqual(mockUndiciFetch.mock.calls[0].arguments, [
      new URL('https://loki:3100/loki/api/v1/push'),
      { ...init, dispatcher: agents[0] }
    ]);
    // the other requests of the thread are left as they are
    assert.deepStrictEqual(await fetch('https://elsewhere/api'), { ok: true, global: true });
    assert.strictEqual(mockGlobalFetch.mock.calls.length, 1);
    assert.strictEqual(mockUndiciFetch.mock.calls.length, 1);
  });

  it('should leave an address which is not a URL to pino-loki, the other log transports going on', () => {
    const result = createTransport(options({ host: '192.168.1.10:3100' }));

    assert.strictEqual(result, transport);
    assert.strictEqual((mockPinoLoki.mock.calls[0].arguments[0] as { host: string }).host, '192.168.1.10:3100');
    assert.strictEqual(mockDatabase.mock.calls.length, 0);
    assert.strictEqual(globalThis.fetch, mockGlobalFetch);
  });

  it('should refuse every certificate when the store cannot be opened', () => {
    const consoleError = mock.method(console, 'error', () => undefined);
    mockDatabase.mock.mockImplementation(() => {
      throw new Error('unable to open database file');
    });

    const result = createTransport(options());

    assert.strictEqual(result, transport);
    assert.deepStrictEqual(agents[0].options.connect.ca, []);
    assert.strictEqual(
      consoleError.mock.calls[0].arguments[0],
      'The certificate of the Loki server https://loki:3100 cannot be validated, no log is sent: unable to open database file'
    );
    transport.emit('close');
    assert.strictEqual(agents[0].close.mock.calls.length, 1);
  });

  it('should send a request given as a Request with its method, headers and body', async () => {
    createTransport(options());

    await fetch(new Request('https://loki:3100/loki/api/v1/push', { method: 'POST', headers: { 'x-scope': 'a' }, body: '{}' }));

    const [url, init] = mockUndiciFetch.mock.calls[0].arguments as [URL, { method: string; headers: Headers; body: unknown }];
    assert.deepStrictEqual(url, new URL('https://loki:3100/loki/api/v1/push'));
    assert.strictEqual(init.method, 'POST');
    assert.strictEqual(init.headers.get('x-scope'), 'a');
    assert.ok(init.body);
  });

  it('should validate the certificate of the Loki server against the trusted certificate of the store', () => {
    createTransport(options({ certificateValidation: 'trusted', trustedCertificateId: 'certificate-id' }));

    assert.deepStrictEqual(mockSelectCertificate.mock.calls[0].arguments, ['certificate-id']);
    assert.deepStrictEqual(agents[0].options.connect.ca, [trustedPem]);
  });

  it('should refuse every certificate when the trusted certificate cannot be read', () => {
    const consoleError = mock.method(console, 'error', () => undefined);
    mockSelectCertificate.mock.mockImplementation(() => ({ certificate: 'PEM', status: 'revoked', purposes: '["trust"]' }));

    createTransport(options({ certificateValidation: 'trusted', trustedCertificateId: 'certificate-id' }));

    assert.deepStrictEqual(agents[0].options.connect.ca, []);
    assert.strictEqual(
      consoleError.mock.calls[0].arguments[0],
      'The certificate of the Loki server https://loki:3100 cannot be validated, no log is sent: Certificate "certificate-id" was revoked'
    );
  });

  it('should refuse every certificate when the trusted validation selects no certificate', () => {
    createTransport(options({ certificateValidation: 'trusted', trustedCertificateId: null }));

    assert.deepStrictEqual(agents[0].options.connect.ca, []);
    assert.strictEqual(mockSelectCertificate.mock.calls.length, 0);
  });

  it('should tell how to trust the certificate of a Loki server which does not validate, or why it is refused', async () => {
    createTransport(options());
    const certificateError = Object.assign(new Error('self-signed certificate'), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    mockUndiciFetch.mock.mockImplementationOnce(async () => {
      throw new TypeError('fetch failed', { cause: certificateError });
    });
    await assert.rejects(
      fetch('https://loki:3100/loki/api/v1/push'),
      new Error(
        'The certificate of the Loki server https://loki:3100 does not validate (self-signed certificate): test the export to ' +
          'Loki in the logging settings to review its certificate and trust it'
      )
    );

    const revokedError = Object.assign(new Error('The server presents the certificate AB:CD, revoked in the certificate store ("Loki")'), {
      code: 'ERR_OIBUS_SERVER_REVOKED'
    });
    mockUndiciFetch.mock.mockImplementationOnce(async () => {
      throw new TypeError('fetch failed', { cause: revokedError });
    });
    await assert.rejects(
      fetch('https://loki:3100/loki/api/v1/push'),
      new Error(
        'The Loki server https://loki:3100 is refused: The server presents the certificate AB:CD, revoked in the certificate store ("Loki")'
      )
    );

    const otherError = new TypeError('fetch failed', { cause: new Error('ECONNREFUSED') });
    mockUndiciFetch.mock.mockImplementationOnce(async () => {
      throw otherError;
    });
    await assert.rejects(fetch(new Request('https://loki:3100/loki/api/v1/push')), otherError);
  });

  it('should restore the global fetch and release the store and the agent once closed', () => {
    createTransport(options());
    assert.notStrictEqual(globalThis.fetch, mockGlobalFetch);

    transport.emit('close');

    assert.strictEqual(globalThis.fetch, mockGlobalFetch);
    assert.strictEqual(agents[0].close.mock.calls.length, 1);
    assert.strictEqual(mockDatabaseClose.mock.calls.length, 1);
  });
});
