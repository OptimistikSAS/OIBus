import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

import { AddressAllowList } from '../../service/utils';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import AllowedAddressesMiddleware from './allowed-addresses.middleware';

type LooseMiddlewareFn = (req: unknown, res: unknown, next: unknown) => void;

describe('AllowedAddressesMiddleware', () => {
  const allowLists = {
    webServer: new AddressAllowList(['192.168.1.0/24']),
    contentEndpoint: new AddressAllowList(['10.0.0.12'])
  };
  let logger: PinoLogger;
  let mockRes: { status: ReturnType<typeof mock.fn>; send: ReturnType<typeof mock.fn> };
  let mockNext: ReturnType<typeof mock.fn>;

  const run = (ignoreAllowedAddresses: boolean, req: { ip?: string; path: string; method?: string }) => {
    const middleware = new AllowedAddressesMiddleware(
      () => allowLists,
      () => logger,
      ignoreAllowedAddresses
    ).middleware();
    (middleware as LooseMiddlewareFn)({ method: 'GET', ...req }, mockRes, mockNext);
  };

  beforeEach(() => {
    logger = new PinoLogger();
    mockRes = { status: mock.fn(), send: mock.fn() };
    mockRes.status = mock.fn(() => mockRes);
    mockNext = mock.fn();
  });

  it('should let every request through when the allowed addresses are ignored', () => {
    run(true, { ip: '172.16.0.1', path: '/api/engine' });
    assert.strictEqual(mockNext.mock.calls.length, 1);
    assert.strictEqual(mockRes.status.mock.calls.length, 0);
  });

  it('should let a request from an address allowed on the web server through', () => {
    run(false, { ip: '::ffff:192.168.1.12', path: '/api/engine' });
    assert.strictEqual(mockNext.mock.calls.length, 1);
  });

  it('should let a local request through', () => {
    run(false, { ip: '127.0.0.1', path: '/' });
    run(false, { ip: '::1', path: '/api/content/northId' });
    assert.strictEqual(mockNext.mock.calls.length, 2);
  });

  it('should reject a request to the web server from an address only allowed on the content endpoints', () => {
    run(false, { ip: '10.0.0.12', path: '/api/engine', method: 'PUT' });
    assert.strictEqual(mockNext.mock.calls.length, 0);
    assert.deepStrictEqual(mockRes.status.mock.calls[0].arguments, [403]);
    assert.deepStrictEqual(mockRes.send.mock.calls[0].arguments, ['Access denied. IP address 10.0.0.12 is not allowed']);
    assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, [
      'Request PUT /api/engine from 10.0.0.12 rejected: the address is not allowed to reach the web server'
    ]);
  });

  it('should check the addresses allowed on the content endpoints for their requests', () => {
    run(false, { ip: '10.0.0.12', path: '/api/content/northId' });
    assert.strictEqual(mockNext.mock.calls.length, 1);

    run(false, { ip: '192.168.1.12', path: '/api/content' });
    assert.strictEqual(mockNext.mock.calls.length, 1);
    assert.deepStrictEqual(mockRes.status.mock.calls[0].arguments, [403]);
    assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, [
      'Request GET /api/content from 192.168.1.12 rejected: the address is not allowed to reach the content endpoints'
    ]);
  });

  it('should check the addresses allowed on the content endpoints whatever the case of their path', () => {
    run(false, { ip: '192.168.1.12', path: '/API/Content/northId' });
    assert.strictEqual(mockNext.mock.calls.length, 0);
    assert.deepStrictEqual(mockRes.status.mock.calls[0].arguments, [403]);

    run(false, { ip: '10.0.0.12', path: '/Api/CONTENT' });
    assert.strictEqual(mockNext.mock.calls.length, 1);
  });

  it('should not take a path only starting like the content endpoints for them', () => {
    run(false, { ip: '10.0.0.12', path: '/api/contents' });
    assert.strictEqual(mockNext.mock.calls.length, 0);
  });

  it('should reject a request without address', () => {
    run(false, { path: '/api/engine' });
    assert.strictEqual(mockNext.mock.calls.length, 0);
    assert.deepStrictEqual(mockRes.status.mock.calls[0].arguments, [403]);
  });
});
