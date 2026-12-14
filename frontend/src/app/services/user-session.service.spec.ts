import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { expectHttp } from '../../test/http-testing';
import testData from '../../test/test-data';
import { UserSessionService } from './user-session.service';

describe('UserSessionService', () => {
  let http: HttpTestingController;
  let service: UserSessionService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(UserSessionService);
  });

  afterEach(() => http.verify());

  test('should list the sessions of the current user', async () => {
    const result = await expectHttp(
      http,
      service.list(false),
      { method: 'GET', url: '/internal/api/sessions' },
      { response: testData.userSessions.list }
    );

    expect(result).toEqual(testData.userSessions.list);
  });

  test('should list the sessions of every user', async () => {
    await expectHttp(http, service.list(true), { method: 'GET', url: '/internal/api/sessions?allUsers=true' }, { response: [] });
  });

  test('should end a session', async () => {
    await expectHttp(http, service.end('sessionId1'), { method: 'DELETE', url: '/internal/api/sessions/sessionId1' });
  });
});
