import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

import type { ApiTokenCommandDTO } from '../../../../shared/model/internal/api-token.model';

import type { ApiToken } from '../../../model/api-token.model';
import type ApiTokenService from '../../../service/api-token.service';
import { toApiTokenDTO } from '../../../service/api-token.service';
import type { Mocked } from '../../../tests/utils/test-utils';
import { createMock, createMockServices } from '../../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../../express';
import { ApiTokenController } from './api-token.controller';

const token: ApiToken = {
  id: 'token1',
  name: 'script',
  userId: 'user1',
  prefix: 'oibus_secret',
  scopes: ['read:config'],
  expiresAt: null,
  lastUsedAt: null,
  lastUsedAddress: null,
  createdBy: 'user1',
  updatedBy: 'user1',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z'
};

describe('ApiTokenController', () => {
  let controller: ApiTokenController;
  let apiTokenService: Mocked<ApiTokenService>;
  let request: CustomExpressRequest;

  beforeEach(() => {
    apiTokenService = createMock<ApiTokenService>({
      list: mock.fn(() => [token]),
      create: mock.fn(async () => ({ token, secret: 'oibus_secret' }))
    });
    request = { services: createMockServices({ apiTokenService }), user: { id: 'user1', login: 'admin' } } as CustomExpressRequest;
    controller = new ApiTokenController();
  });

  it('should list the tokens of the current user', () => {
    assert.deepStrictEqual(controller.list(request), [toApiTokenDTO(token)]);
    assert.deepStrictEqual(apiTokenService.list.mock.calls[0].arguments, ['user1']);
  });

  it('should create a token for the current user and give its secret', async () => {
    const command: ApiTokenCommandDTO = { name: 'script', scopes: ['read:config'], expiresAt: null };

    assert.deepStrictEqual(await controller.create(command, request), { token: toApiTokenDTO(token), secret: 'oibus_secret' });
    assert.deepStrictEqual(apiTokenService.create.mock.calls[0].arguments, [command, 'user1']);
  });

  it('should revoke a token of the current user', () => {
    controller.delete('token1', request);

    assert.deepStrictEqual(apiTokenService.delete.mock.calls[0].arguments, ['token1', 'user1']);
  });
});
