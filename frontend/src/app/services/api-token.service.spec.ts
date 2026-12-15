import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { ApiTokenCommandDTO, CreatedApiTokenDTO } from '@oibus/shared/internal/api-token.model';

import { expectHttp } from '../../test/http-testing';
import testData from '../../test/test-data';
import { ApiTokenService } from './api-token.service';

describe('ApiTokenService', () => {
  let http: HttpTestingController;
  let service: ApiTokenService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(ApiTokenService);
  });

  afterEach(() => http.verify());

  test('should list the tokens of the current user', async () => {
    const result = await expectHttp(
      http,
      service.list(),
      { method: 'GET', url: '/internal/api/api-tokens' },
      { response: testData.apiTokens.list }
    );

    expect(result).toEqual(testData.apiTokens.list);
  });

  test('should create a token', async () => {
    const command: ApiTokenCommandDTO = { name: 'Export script', scopes: ['read:config'], expiresAt: null };
    const created: CreatedApiTokenDTO = { token: testData.apiTokens.list[0], secret: 'oibus_secret' };

    const result = await expectHttp(
      http,
      service.create(command),
      { method: 'POST', url: '/internal/api/api-tokens' },
      { body: command, response: created }
    );

    expect(result).toEqual(created);
  });

  test('should revoke a token', async () => {
    await expectHttp(http, service.delete('apiTokenId1'), { method: 'DELETE', url: '/internal/api/api-tokens/apiTokenId1' });
  });
});
