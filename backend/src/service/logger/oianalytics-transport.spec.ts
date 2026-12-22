import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type tls from 'node:tls';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type { PinoLog } from '../../model/logs.model';
import type { OIAnalyticsRegistration } from '../../model/oianalytics-registration.model';
import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import { createMockResponse } from '../../tests/__mocks__/undici.mock';
import { createTestCertificate } from '../../tests/utils/certificate-utils';
import testData from '../../tests/utils/test-data';
import { mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { EncryptionKeys } from '../encryption.service';
import type * as HttpRequestUtils from '../http-request.utils';
import type { TlsTrust, TrustStore } from '../utils-tls';

const nodeRequire = require;

// the certification authorities the thread of the log transports trusts, set as a transport starts
const certificateAuthorities = { applyLogCertificateAuthorities: mock.fn() };

interface OIAnalyticsOptions {
  registrationSettings: OIAnalyticsRegistration;
  configDatabasePath: string;
  interval: number;
  batchLimit?: number;
  encryptionKeys: EncryptionKeys;
}
type CreateTransport = (opts: OIAnalyticsOptions) => unknown;

let createTransport: CreateTransport;

// Per-test mock functions — reassigned in beforeEach; stable wrappers in cache always delegate to the current one
let mockHTTPRequest: ReturnType<typeof mock.fn>;
let mockBuildHttpOptions: ReturnType<typeof mock.fn>;
let mockGetUrl: ReturnType<typeof mock.fn>;
let mockEncryptionInit: ReturnType<typeof mock.fn>;
let mockDatabase: ReturnType<typeof mock.fn>;
let mockSelectToken: ReturnType<typeof mock.fn>;
let mockSelectRevoked: ReturnType<typeof mock.fn>;
let mockPrepare: ReturnType<typeof mock.fn>;
let mockDatabaseClose: ReturnType<typeof mock.fn>;

let capturedSourceFn: ((source: AsyncIterable<PinoLog>) => Promise<void>) | null = null;
let capturedCloseFn: (() => Promise<void>) | null = null;

const baseRegistration: OIAnalyticsRegistration = JSON.parse(JSON.stringify(testData.oIAnalytics.registration.completed));
const encryptionKeys = new EncryptionServiceMock().keys;

const defaultOpts: OIAnalyticsOptions = {
  registrationSettings: baseRegistration,
  configDatabasePath: '/data/oibus.db',
  interval: 30,
  encryptionKeys
};

// Drain microtasks without using setImmediate (which mock.timers also intercepts)
const drainMicrotasks = async (levels = 8) => {
  for (let i = 0; i < levels; i++) {
    await Promise.resolve();
  }
};

before(() => {
  // pino-abstract-transport: capture source and close handlers
  const buildMock = (sourceFn: (source: AsyncIterable<PinoLog>) => Promise<void>, opts: { close: () => Promise<void> }) => {
    capturedSourceFn = sourceFn;
    capturedCloseFn = opts.close;
    return {};
  };
  nodeRequire('pino-abstract-transport');
  const pinoAbstractPath = nodeRequire.resolve('pino-abstract-transport');
  nodeRequire.cache[pinoAbstractPath]!.exports = { __esModule: true, default: buildMock };

  // encryption.service: stable stub whose init delegates to the per-test mock
  const encryptionStub = { initWithKeys: (...args: Array<unknown>) => mockEncryptionInit(...args) };
  nodeRequire('../encryption.service');
  const encPath = nodeRequire.resolve('../encryption.service');
  nodeRequire.cache[encPath]!.exports = { __esModule: true, encryptionService: encryptionStub };

  // http-request.utils: wrapper that always calls the current per-test mock
  const { readErrorBody }: typeof HttpRequestUtils = nodeRequire('../http-request.utils');
  const httpReqPath = nodeRequire.resolve('../http-request.utils');
  nodeRequire.cache[httpReqPath]!.exports = {
    __esModule: true,
    readErrorBody,
    HTTPRequest: (...args: Array<unknown>) => mockHTTPRequest(...args)
  };

  // utils-oianalytics: wrappers for buildHttpOptions and getUrl
  nodeRequire('../utils-oianalytics');
  const utilsOiaPath = nodeRequire.resolve('../utils-oianalytics');
  nodeRequire.cache[utilsOiaPath]!.exports = {
    __esModule: true,
    buildHttpOptions: (...args: Array<unknown>) => mockBuildHttpOptions(...args),
    getUrl: (...args: Array<unknown>) => mockGetUrl(...args)
  };

  // better-sqlite3: the transport reads the current access token from oibus.db
  mockModule(nodeRequire, 'better-sqlite3', {
    __esModule: true,
    default: function Database(...args: Array<unknown>) {
      return mockDatabase(...args);
    }
  });

  mockModule(nodeRequire, './config-trust-store', {
    ...nodeRequire('./config-trust-store'),
    applyLogCertificateAuthorities: (...args: Array<unknown>) => certificateAuthorities.applyLogCertificateAuthorities(...args)
  });
  createTransport = reloadModule<{ default: CreateTransport }>(nodeRequire, './oianalytics-transport').default;
});

beforeEach(() => {
  Object.assign(certificateAuthorities, { applyLogCertificateAuthorities: mock.fn() });
  mockHTTPRequest = mock.fn(async () => ({ statusCode: 200, body: { text: async () => '', dump: async () => undefined } }));
  mockBuildHttpOptions = mock.fn(async () => ({ headers: {} as Record<string, string>, body: null }));
  mockGetUrl = mock.fn(() => 'http://example.com/api/oianalytics/oibus/logs');
  mockEncryptionInit = mock.fn(async () => undefined);
  mockSelectToken = mock.fn(() => ({ token: 'current token' }));
  mockSelectRevoked = mock.fn(() => []);
  mockPrepare = mock.fn(() => ({ get: mockSelectToken, all: mockSelectRevoked }));
  mockDatabaseClose = mock.fn();
  mockDatabase = mock.fn(() => ({ prepare: mockPrepare, close: mockDatabaseClose }));
  capturedSourceFn = null;
  capturedCloseFn = null;
  mock.timers.enable({ apis: ['setInterval'] });
});

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

const makeLog = (
  msg: string,
  level = '30',
  scopeId: string | null = 'scope-1',
  scopeName: string | null = 'MyScope',
  itemId: string | null = null,
  itemName: string | null = null,
  groupId: string | null = null,
  groupName: string | null = null
): PinoLog => ({
  msg,
  level,
  scopeType: 'internal',
  scopeId,
  scopeName,
  itemId,
  itemName,
  groupId,
  groupName,
  time: '2020-01-01T00:00:00.000Z'
});

async function* makeSource(logs: Array<PinoLog>): AsyncIterable<PinoLog> {
  for (const log of logs) yield log;
}

describe('OianalyticsTransport (createTransport)', () => {
  it('should set the certification authorities of the standard validation of its thread, without the ones revoked in oibus.db', async () => {
    await createTransport(defaultOpts);

    assert.deepStrictEqual(
      certificateAuthorities.applyLogCertificateAuthorities.mock.calls.map(call => call.arguments),
      [['/data/oibus.db']]
    );
  });

  it('should initialise the transport, give the keys to the encryption service, and capture build handlers', async () => {
    await createTransport(defaultOpts);

    assert.ok(capturedSourceFn !== null, 'source handler should be captured');
    assert.ok(capturedCloseFn !== null, 'close handler should be captured');
    assert.deepStrictEqual(mockEncryptionInit.mock.calls[0].arguments, [encryptionKeys]);
  });

  it('should open oibus.db read-only', async () => {
    await createTransport(defaultOpts);

    assert.deepStrictEqual(mockDatabase.mock.calls[0].arguments, ['/data/oibus.db', { readonly: true, fileMustExist: true }]);
  });

  it('should send the logs with the access token currently stored, and close oibus.db at the end', async () => {
    await createTransport(defaultOpts);
    await capturedSourceFn!(makeSource([makeLog('hello')]));
    mock.timers.tick(30000);
    await drainMicrotasks();
    mockSelectToken.mock.mockImplementation(() => ({ token: 'renewed token' }));
    await capturedSourceFn!(makeSource([makeLog('hello again')]));

    await capturedCloseFn!();

    assert.deepStrictEqual(
      mockBuildHttpOptions.mock.calls.map(call => (call.arguments[2] as OIAnalyticsRegistration).token),
      ['current token', 'renewed token']
    );
    assert.strictEqual(mockDatabaseClose.mock.calls.length, 1);
  });

  it('should close oibus.db at the end even without logs to send', async () => {
    await createTransport(defaultOpts);

    await capturedCloseFn!();

    assert.strictEqual(mockDatabaseClose.mock.calls.length, 1);
  });

  it('should trim a trailing slash from the host on construction', async () => {
    const opts: OIAnalyticsOptions = {
      ...defaultOpts,
      registrationSettings: { ...baseRegistration, host: 'https://example.com/' }
    };
    await createTransport(opts);
    assert.ok(capturedSourceFn !== null);
  });

  it('should cap the interval at MAX_BATCH_INTERVAL_S (60s) when interval > 60', async () => {
    const opts: OIAnalyticsOptions = { ...defaultOpts, interval: 120 };
    await createTransport(opts);
    await capturedSourceFn!(makeSource([makeLog('log')]));

    // Tick 60 000 ms — the interval fires and calls sendOIALogs
    // Note: mock.timers also intercepts setImmediate, so we use drainMicrotasks instead
    mock.timers.tick(60000);
    await drainMicrotasks();

    assert.strictEqual(mockHTTPRequest.mock.calls.length, 1);
  });

  it('should use MAX_BATCH_INTERVAL_S when interval is 0 (falsy batchInterval fallback)', async () => {
    const opts: OIAnalyticsOptions = { ...defaultOpts, interval: 0 };
    await createTransport(opts);
    await capturedSourceFn!(makeSource([makeLog('log')]));

    mock.timers.tick(60000);
    await drainMicrotasks();

    assert.strictEqual(mockHTTPRequest.mock.calls.length, 1);
  });

  it('sendOIALogs should POST logs and succeed on 200 response', async () => {
    await createTransport(defaultOpts);
    await capturedSourceFn!(makeSource([makeLog('hello')]));

    await capturedCloseFn!();

    assert.strictEqual(mockHTTPRequest.mock.calls.length, 1);
  });

  it('sendOIALogs should refuse the certificates revoked in the store, whatever the validation', async () => {
    const revoked = await createTestCertificate('revoked');
    mockSelectRevoked.mock.mockImplementation(() => [{ name: 'Revoked', format: 'x509', certificate: revoked.certificate, publicKey: '' }]);
    await createTransport(defaultOpts);
    await capturedSourceFn!(makeSource([makeLog('hello')]));

    await capturedCloseFn!();

    const { tls } = mockHTTPRequest.mock.calls[0].arguments[1] as { tls: TlsTrust };
    const presented = { fingerprint256: new crypto.X509Certificate(revoked.certificate).fingerprint256 } as tls.PeerCertificate;
    assert.match(tls.checkServerIdentity!('host', presented)!.message, /revoked in the certificate store \("Revoked"\)/);
  });

  it('sendOIALogs should not send the logs when the certificate trusted was revoked', async () => {
    mockSelectToken.mock.mockImplementation(() => ({ token: 'current token', certificate: 'pem', status: 'revoked' }));
    const consoleSpy = mock.method(console, 'error', () => undefined);
    await createTransport({
      ...defaultOpts,
      registrationSettings: { ...baseRegistration, certificateValidation: 'trusted', trustedCertificateId: 'trustedId' }
    });
    await capturedSourceFn!(makeSource([makeLog('hello')]));

    await capturedCloseFn!();

    assert.strictEqual(mockHTTPRequest.mock.calls.length, 0);
    assert.ok(consoleSpy.mock.calls.some(c => String(c.arguments[0]).includes('Certificate "trustedId" was revoked')));
    mock.restoreAll();
  });

  it('sendOIALogs should not send the logs when the certificate trusted does not exist anymore', async () => {
    mockSelectToken.mock.mockImplementation((id?: string) => (id === 'trustedId' ? undefined : { token: 'current token' }));
    const consoleSpy = mock.method(console, 'error', () => undefined);
    await createTransport({
      ...defaultOpts,
      registrationSettings: { ...baseRegistration, certificateValidation: 'trusted', trustedCertificateId: 'trustedId' }
    });
    await capturedSourceFn!(makeSource([makeLog('hello')]));

    await capturedCloseFn!();

    assert.strictEqual(mockHTTPRequest.mock.calls.length, 0);
    assert.ok(consoleSpy.mock.calls.some(c => String(c.arguments[0]).includes('Certificate "trustedId" not found')));
    mock.restoreAll();
  });

  it('sendOIALogs should give the trust store of the proxy, refusing a certificate not meant to trust a server', async () => {
    await createTransport(defaultOpts);
    await capturedSourceFn!(makeSource([makeLog('hello')]));
    await capturedCloseFn!();
    // the certificate an https:// proxy is validated against is read from the store
    const trustStore = mockBuildHttpOptions.mock.calls[0].arguments[5] as TrustStore;

    const trusted = { certificate: 'pem', status: 'active', purposes: '["trust"]' };
    mockSelectToken.mock.mockImplementation(() => trusted);
    assert.deepStrictEqual(trustStore.getTrustedCertificate('proxyId'), trusted);
    mockSelectToken.mock.mockImplementation(() => ({ ...trusted, purposes: '["client-authentication"]' }));
    assert.throws(() => trustStore.getTrustedCertificate('proxyId'), new Error('Certificate "proxyId" is not meant for trusting a server'));
  });

  it('sendOIALogs should log console.error on 401 response', async () => {
    mockHTTPRequest = mock.fn(async () => createMockResponse(401, 'Unauthorized'));
    const consoleSpy = mock.method(console, 'error', () => undefined);

    await createTransport(defaultOpts);
    await capturedSourceFn!(makeSource([makeLog('auth fail')]));
    await capturedCloseFn!();

    assert.ok(consoleSpy.mock.calls.some(c => String(c.arguments[0]).endsWith('401 - Unauthorized')));
    mock.restoreAll();
  });

  it('sendOIALogs should log console.error on non-200/non-401 response', async () => {
    mockHTTPRequest = mock.fn(async () => ({
      statusCode: 500,
      body: { text: async () => 'Server Error', dump: async () => undefined }
    }));
    const consoleSpy = mock.method(console, 'error', () => undefined);

    await createTransport(defaultOpts);
    await capturedSourceFn!(makeSource([makeLog('server error')]));
    await capturedCloseFn!();

    assert.ok(consoleSpy.mock.calls.some(c => String(c.arguments[0]).includes('fetch error')));
    mock.restoreAll();
  });

  it('sendOIALogs should log console.error when HTTPRequest throws a network error', async () => {
    mockHTTPRequest = mock.fn(async () => {
      throw new Error('network error');
    });
    const consoleSpy = mock.method(console, 'error', () => undefined);

    await createTransport(defaultOpts);
    await capturedSourceFn!(makeSource([makeLog('net err')]));
    await capturedCloseFn!();

    assert.ok(consoleSpy.mock.calls.some(c => String(c.arguments[0]).includes('Error when sending logs')));
    mock.restoreAll();
  });

  it('should drop a full batch when the address of OIAnalytics is refused, instead of trying it again and again', async () => {
    const consoleSpy = mock.method(console, 'error', () => undefined);
    mockGetUrl = mock.fn(() => {
      throw new Error('The endpoint leads to another host');
    });

    await createTransport({ ...defaultOpts, batchLimit: 2 });
    await capturedSourceFn!(makeSource([makeLog('log1'), makeLog('log2'), makeLog('log3')]));
    await drainMicrotasks(20);

    assert.strictEqual(mockGetUrl.mock.calls.length, 1);
    assert.deepStrictEqual(consoleSpy.mock.calls[0].arguments, [
      'Error when sending logs to OIAnalytics. Error: The endpoint leads to another host'
    ]);
    await capturedCloseFn!();
    mock.restoreAll();
  });

  it('addLogs should return early when the transport is stopping', async () => {
    await createTransport(defaultOpts);
    await capturedCloseFn!(); // sets stopping=true
    const callsAfterClose = mockHTTPRequest.mock.calls.length;

    // Further source logs should be ignored because stopping=true
    await capturedSourceFn!(makeSource([makeLog('ignored')]));
    mock.timers.tick(30000);
    await drainMicrotasks();

    assert.strictEqual(mockHTTPRequest.mock.calls.length, callsAfterClose);
  });

  it('addLogs should use null when scopeId or scopeName is falsy', async () => {
    await createTransport(defaultOpts);
    await capturedSourceFn!(makeSource([makeLog('no scope', '30', null, null)]));
    await capturedCloseFn!();

    assert.strictEqual(mockHTTPRequest.mock.calls.length, 1);
    const payload = JSON.parse((mockHTTPRequest.mock.calls[0].arguments[1] as { body: string }).body) as Array<{
      scopeId: string | null;
      scopeName: string | null;
    }>;
    assert.strictEqual(payload[0].scopeId, null);
    assert.strictEqual(payload[0].scopeName, null);
  });

  it('addLogs should use null when itemId, itemName, groupId or groupName are falsy', async () => {
    await createTransport(defaultOpts);
    await capturedSourceFn!(makeSource([makeLog('no item/group')]));
    await capturedCloseFn!();

    assert.strictEqual(mockHTTPRequest.mock.calls.length, 1);
    const payload = JSON.parse((mockHTTPRequest.mock.calls[0].arguments[1] as { body: string }).body) as Array<{
      itemId: string | null;
      itemName: string | null;
      groupId: string | null;
      groupName: string | null;
    }>;
    assert.strictEqual(payload[0].itemId, null);
    assert.strictEqual(payload[0].itemName, null);
    assert.strictEqual(payload[0].groupId, null);
    assert.strictEqual(payload[0].groupName, null);
  });

  it('addLogs should forward itemId, itemName, groupId and groupName when present', async () => {
    await createTransport(defaultOpts);
    await capturedSourceFn!(makeSource([makeLog('with item/group', '30', 'scope-1', 'MyScope', 'item-1', 'MyItem', 'group-1', 'MyGroup')]));
    await capturedCloseFn!();

    assert.strictEqual(mockHTTPRequest.mock.calls.length, 1);
    const payload = JSON.parse((mockHTTPRequest.mock.calls[0].arguments[1] as { body: string }).body) as Array<{
      itemId: string | null;
      itemName: string | null;
      groupId: string | null;
      groupName: string | null;
    }>;
    assert.strictEqual(payload[0].itemId, 'item-1');
    assert.strictEqual(payload[0].itemName, 'MyItem');
    assert.strictEqual(payload[0].groupId, 'group-1');
    assert.strictEqual(payload[0].groupName, 'MyGroup');
  });

  it('addLogs should send a full batch at once, and the interval nothing when there is no log', async () => {
    const opts: OIAnalyticsOptions = { ...defaultOpts, batchLimit: 2 };
    await createTransport(opts);

    await capturedSourceFn!(makeSource([makeLog('log1'), makeLog('log2')]));
    await drainMicrotasks();
    assert.strictEqual(mockHTTPRequest.mock.calls.length, 1);

    // No empty batch is sent
    mock.timers.tick(30000);
    await drainMicrotasks();
    assert.strictEqual(mockHTTPRequest.mock.calls.length, 1);
  });

  it('addLogs should use default MAX_BATCH_LOG (500) when batchLimit is not provided', async () => {
    await createTransport(defaultOpts);

    const logs499 = Array.from({ length: 499 }, (_, i) => makeLog(`log ${i}`));
    await capturedSourceFn!(makeSource(logs499));
    await drainMicrotasks();
    assert.strictEqual(mockHTTPRequest.mock.calls.length, 0); // not yet at 500

    await capturedSourceFn!(makeSource([makeLog('log 500')]));
    await drainMicrotasks();
    assert.strictEqual(mockHTTPRequest.mock.calls.length, 1); // 500th triggers flush
  });

  it('addLogs should keep reading the logs while a batch is sent, and send the next one right after', async () => {
    const answers: Array<() => void> = [];
    mockHTTPRequest = mock.fn(
      () =>
        new Promise(resolve => {
          answers.push(() => resolve({ statusCode: 200, body: { text: async () => '', dump: async () => undefined } }));
        })
    );
    await createTransport({ ...defaultOpts, batchLimit: 2 });

    await capturedSourceFn!(makeSource([makeLog('log1'), makeLog('log2'), makeLog('log3'), makeLog('log4'), makeLog('log5')]));
    await drainMicrotasks();
    // One request at a time: the logs read meanwhile wait for it
    assert.strictEqual(mockHTTPRequest.mock.calls.length, 1);

    answers[0]();
    await drainMicrotasks(20);
    // The next batch was full already: sent at once
    assert.strictEqual(mockHTTPRequest.mock.calls.length, 2);

    answers[1]();
    await drainMicrotasks(20);
    // log5 alone waits for the interval or the end
    assert.strictEqual(mockHTTPRequest.mock.calls.length, 2);
    assert.deepStrictEqual(
      mockHTTPRequest.mock.calls.map(call =>
        (JSON.parse((call.arguments[1] as { body: string }).body) as Array<{ message: string }>).map(log => log.message)
      ),
      [
        ['log1', 'log2'],
        ['log3', 'log4']
      ]
    );
  });

  it('addLogs should drop the oldest logs beyond what it keeps, and report them with the next send', async () => {
    const consoleErrorSpy = mock.method(console, 'error', () => undefined);
    // OIAnalytics does not answer the first batch while the logs pile up
    let answerFirst: () => void = () => undefined;
    mockHTTPRequest = mock.fn(async () => ({ statusCode: 200, body: { text: async () => '', dump: async () => undefined } }));
    mockHTTPRequest.mock.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          answerFirst = () => resolve({ statusCode: 200, body: { text: async () => '', dump: async () => undefined } });
        })
    );
    await createTransport({ ...defaultOpts, batchLimit: 1000 });

    await capturedSourceFn!(makeSource(Array.from({ length: 12_001 }, (_, i) => makeLog(`log ${i}`))));
    await drainMicrotasks();
    const closing = capturedCloseFn!();
    answerFirst();
    await closing;

    // 1,000 logs in the first batch, then 11,001 kept meanwhile: a batch of the oldest is dropped each time more than
    // 10,000 are kept, twice
    assert.ok(
      consoleErrorSpy.mock.calls.some(
        call => call.arguments[0] === '2000 logs were not sent to OIAnalytics: it did not take them as fast as they came'
      )
    );
    const lastBody = JSON.parse((mockHTTPRequest.mock.calls.at(-1)!.arguments[1] as { body: string }).body) as Array<{ message: string }>;
    assert.strictEqual(lastBody.length, 9001);
    assert.strictEqual(lastBody[0].message, 'log 3000');
  });

  it('close handler should wait for the batch being sent before closing oibus.db', async () => {
    // The request reads oibus.db (certificates) after it starts: it must stay open until the request is done
    let answerFirst: () => void = () => undefined;
    mockHTTPRequest = mock.fn(async () => {
      await new Promise<void>(resolve => {
        answerFirst = resolve;
      });
      return { statusCode: 200, body: { text: async () => '', dump: async () => undefined } };
    });
    await createTransport({ ...defaultOpts, batchLimit: 1 });
    await capturedSourceFn!(makeSource([makeLog('log1')]));
    await drainMicrotasks();

    const closing = capturedCloseFn!();
    await drainMicrotasks();
    assert.strictEqual(mockDatabaseClose.mock.calls.length, 0);

    answerFirst();
    await closing;
    assert.strictEqual(mockDatabaseClose.mock.calls.length, 1);
  });

  it('close handler should not wait more than 5 s for the batch being sent', async () => {
    mock.timers.reset();
    mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    mockHTTPRequest = mock.fn(() => new Promise(() => undefined)); // OIAnalytics never answers
    await createTransport({ ...defaultOpts, batchLimit: 1 });
    await capturedSourceFn!(makeSource([makeLog('log1')]));
    await drainMicrotasks();

    const closing = capturedCloseFn!();
    await drainMicrotasks();
    mock.timers.tick(4_999);
    await drainMicrotasks();
    assert.strictEqual(mockDatabaseClose.mock.calls.length, 0);

    mock.timers.tick(1);
    await closing;
    assert.strictEqual(mockDatabaseClose.mock.calls.length, 1);
  });

  it('close handler should report a failure of the last send and still close oibus.db', async () => {
    const consoleErrorSpy = mock.method(console, 'error', () => undefined);
    await createTransport(defaultOpts);
    await capturedSourceFn!(makeSource([makeLog('final')]));
    mockBuildHttpOptions = mock.fn(async () => {
      throw new Error('options error');
    });

    await capturedCloseFn!();

    assert.ok(consoleErrorSpy.mock.calls.some(call => String(call.arguments[0]).includes('options error')));
    assert.strictEqual(mockDatabaseClose.mock.calls.length, 1);
  });

  it('should report an error of a send without stopping', async () => {
    const consoleErrorSpy = mock.method(console, 'error', () => undefined);
    mockBuildHttpOptions = mock.fn(async () => {
      throw new Error('options error');
    });
    await createTransport({ ...defaultOpts, batchLimit: 1 });

    await capturedSourceFn!(makeSource([makeLog('log1')]));
    await drainMicrotasks(20);

    assert.ok(consoleErrorSpy.mock.calls.some(call => String(call.arguments[0]).includes('options error')));
  });

  it('close handler should call sendOIALogs once and prevent further interval sends', async () => {
    await createTransport(defaultOpts);
    await capturedSourceFn!(makeSource([makeLog('final')]));

    await capturedCloseFn!();

    assert.strictEqual(mockHTTPRequest.mock.calls.length, 1);

    // Interval tick after stop should not trigger more sends
    mock.timers.tick(30000);
    await drainMicrotasks();
    assert.strictEqual(mockHTTPRequest.mock.calls.length, 1);
  });

  it('close handler should send the last logs with a short timeout', async () => {
    await createTransport(defaultOpts);
    await capturedSourceFn!(makeSource([makeLog('final')]));

    await capturedCloseFn!();

    assert.strictEqual(mockBuildHttpOptions.mock.calls.length, 1);
    assert.strictEqual(mockBuildHttpOptions.mock.calls[0]!.arguments[4], 5_000);
  });

  it('close handler should not send anything when there is no log left', async () => {
    await createTransport(defaultOpts);

    await capturedCloseFn!();

    assert.strictEqual(mockHTTPRequest.mock.calls.length, 0);
  });

  it('interval sends should use the regular timeout', async () => {
    await createTransport(defaultOpts);
    await capturedSourceFn!(makeSource([makeLog('periodic')]));

    mock.timers.tick(30000);
    await drainMicrotasks();

    assert.strictEqual(mockBuildHttpOptions.mock.calls[0]!.arguments[4], 30_000);
  });
});
