import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { Request } from 'express';

import type { ApiTokenScope } from '../../shared/model/domain/api-token.model';

import { expressAuthentication, MissingScopeError, NotAuthenticatedError, SECURITY_SCHEME } from './authentication';

const USER = { id: 'u1', login: 'alice' };
const requestWith = (apiTokenScopes: Array<ApiTokenScope> | null) => ({ user: USER, apiTokenScopes }) as unknown as Request;

describe('expressAuthentication', () => {
  it('should let an API token holding every scope of the endpoint through', async () => {
    const user = await expressAuthentication(requestWith(['read:config', 'write:engine', 'write:access']), SECURITY_SCHEME, [
      'write:engine',
      'write:access'
    ]);

    assert.deepStrictEqual(user, USER);
  });

  it('should let any API token through an endpoint requiring no scope', async () => {
    assert.deepStrictEqual(await expressAuthentication(requestWith(['push:content']), SECURITY_SCHEME, []), USER);
    assert.deepStrictEqual(await expressAuthentication(requestWith(['push:content']), SECURITY_SCHEME), USER);
  });

  it('should refuse an API token missing a scope of the endpoint, naming the missing ones', async () => {
    await assert.rejects(expressAuthentication(requestWith(['read:config']), SECURITY_SCHEME, ['read:metrics']), (error: unknown) => {
      assert.ok(error instanceof MissingScopeError);
      assert.strictEqual(error.status, 403);
      assert.strictEqual(error.message, 'The API token does not have the "read:metrics" scope this request needs');
      return true;
    });
    await assert.rejects(expressAuthentication(requestWith(['read:config']), SECURITY_SCHEME, ['write:engine', 'write:access']), {
      message: 'The API token does not have the "write:engine", "write:access" scopes this request needs'
    });
  });

  it('should let a session of the web UI through whatever the scopes of the endpoint', async () => {
    assert.deepStrictEqual(await expressAuthentication(requestWith(null), SECURITY_SCHEME, ['write:access']), USER);
  });

  it('should refuse a request the auth middleware did not authenticate', async () => {
    await assert.rejects(expressAuthentication({} as Request, SECURITY_SCHEME, []), (error: unknown) => {
      assert.ok(error instanceof NotAuthenticatedError);
      assert.strictEqual(error.status, 401);
      return true;
    });
  });

  it('should refuse an unknown security scheme', async () => {
    await assert.rejects(expressAuthentication(requestWith(null), 'basic', []), { message: 'Unknown security scheme "basic"' });
  });
});
