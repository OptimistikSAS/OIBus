import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';

import type { UserSession } from '../../../model/user-session.model';
import type UserService from '../../../service/user.service';
import type UserSessionService from '../../../service/user-session.service';
import { toUserSessionDTO } from '../../../service/user-session.service';
import type { Mocked } from '../../../tests/utils/test-utils';
import { createMock, createMockServices } from '../../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../../express';
import { UserSessionController } from './user-session.controller';

const session = (id: string, userId: string): UserSession => ({
  id,
  userId,
  passwordFingerprint: 'fingerprint',
  userAgent: 'Firefox',
  createdAt: '2026-12-14T08:00:00.000Z',
  expiresAt: '2026-12-21T08:00:00.000Z',
  lastUsedAt: null,
  lastUsedAddress: '1.2.3.4'
});

describe('UserSessionController', () => {
  let controller: UserSessionController;
  let userSessionService: Mocked<UserSessionService>;
  let userService: Mocked<UserService>;
  let request: CustomExpressRequest;
  const getUserInfo = (id: string) => ({ id, friendlyName: `name of ${id}` });

  beforeEach(() => {
    userSessionService = createMock<UserSessionService>({
      list: mock.fn(() => [session('session1', 'user1'), session('session2', 'user1'), session('session3', 'user2')])
    });
    userService = createMock<UserService>({ getUserInfo: mock.fn(getUserInfo) });
    request = {
      services: createMockServices({ userSessionService, userService }),
      user: { id: 'user1', login: 'admin' },
      sessionId: 'session2'
    } as CustomExpressRequest;
    controller = new UserSessionController();
  });

  it('should list the sessions of the current user, telling the session of the request', () => {
    assert.deepStrictEqual(controller.list(undefined, undefined, request), [
      toUserSessionDTO(session('session1', 'user1'), 'session2', getUserInfo),
      toUserSessionDTO(session('session2', 'user1'), 'session2', getUserInfo),
      toUserSessionDTO(session('session3', 'user2'), 'session2', getUserInfo)
    ]);
    assert.deepStrictEqual(userSessionService.list.mock.calls[0].arguments, ['user1']);
    // each user resolved once
    assert.strictEqual(userService.getUserInfo.mock.calls.length, 2);
  });

  it('should list the sessions of another user, or of every user', () => {
    controller.list('user2', undefined, request);
    controller.list('user2', true, request);

    assert.deepStrictEqual(
      userSessionService.list.mock.calls.map(call => call.arguments),
      [['user2'], [null]]
    );
  });

  it('should sign out by ending the session of the request', () => {
    controller.logout(request);

    assert.deepStrictEqual(userSessionService.end.mock.calls[0].arguments, ['session2', 'user1']);
  });

  it('should not end anything when the request has no session', () => {
    controller.logout({ ...request, sessionId: null } as CustomExpressRequest);

    assert.strictEqual(userSessionService.end.mock.calls.length, 0);
  });

  it('should end a session, recorded with the current user', () => {
    controller.end('session3', request);

    assert.deepStrictEqual(userSessionService.end.mock.calls[0].arguments, ['session3', 'user1']);
  });
});
