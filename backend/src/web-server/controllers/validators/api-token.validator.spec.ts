import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { API_TOKEN_SCOPES } from '../../../../shared/model/domain/api-token.model';

import JoiValidator from './joi.validator';
import { apiTokenSchema } from './oibus-validation-schema';

describe('API token validator', () => {
  const validator = new JoiValidator();

  it('should accept a named token with scopes, expiring or not', async () => {
    await assert.doesNotReject(validator.validate(apiTokenSchema, { name: 'script', scopes: ['read:config'], expiresAt: null }));
    await assert.doesNotReject(
      validator.validate(apiTokenSchema, {
        name: 'script',
        scopes: [...API_TOKEN_SCOPES],
        expiresAt: '2027-01-01T00:00:00.000Z'
      })
    );
  });

  it('should reject a token without name or scope', async () => {
    await assert.rejects(validator.validate(apiTokenSchema, { name: ' ', scopes: [], expiresAt: null }), {
      message: '"name" is not allowed to be empty. "scopes" must contain at least 1 items'
    });
  });

  it('should reject an unknown or repeated scope', async () => {
    await assert.rejects(validator.validate(apiTokenSchema, { name: 'script', scopes: ['users'], expiresAt: null }), {
      message: `"scopes[0]" must be one of [${API_TOKEN_SCOPES.join(', ')}]`
    });
    await assert.rejects(validator.validate(apiTokenSchema, { name: 'script', scopes: ['read:config', 'read:config'], expiresAt: null }), {
      message: '"scopes[1]" contains a duplicate value'
    });
  });

  it('should reject a name longer than 100 characters and an invalid expiry', async () => {
    await assert.rejects(validator.validate(apiTokenSchema, { name: 'a'.repeat(101), scopes: ['read:config'], expiresAt: 'tomorrow' }), {
      message: '"name" length must be less than or equal to 100 characters long. "expiresAt" must be in iso format'
    });
  });
});
