import { Controller, Delete, Get, Hidden, Path, Post, Query, Request, Route, SuccessResponse } from '@tsoa/runtime';

import type { UserSessionDTO } from '../../../../shared/model/internal/user-session.model';

import { toUserSessionDTO } from '../../../service/user-session.service';
import type { CustomExpressRequest } from '../../express';

@Route('/internal/api/sessions')
@Hidden()
/**
 * @class UserSessionController
 * @description Endpoints the web UI uses to list and end the sessions of the users, and to sign out: an internal API,
 * changing without notice. Like the users, the sessions of every user can be ended by any user
 */
export class UserSessionController extends Controller {
  /**
   * Lists the active sessions of the current user, of another user (`userId`), or of every user (`allUsers`), the most
   * recently used first. Their tokens are never given
   * @summary List the sessions
   */
  @Get('/')
  list(
    @Query() userId: string | undefined,
    @Query() allUsers: boolean | undefined,
    @Request() request: CustomExpressRequest
  ): Array<UserSessionDTO> {
    const users = new Map<string, ReturnType<typeof request.services.userService.getUserInfo>>();
    const getUserInfo = (id: string) => {
      if (!users.has(id)) {
        users.set(id, request.services.userService.getUserInfo(id));
      }
      return users.get(id)!;
    };
    return request.services.userSessionService
      .list(allUsers ? null : (userId ?? request.user.id))
      .map(session => toUserSessionDTO(session, request.sessionId, getUserInfo));
  }

  /**
   * Signs the current user out: ends the session of the request, whose token is refused from then on
   * @summary Sign out
   */
  @Post('/logout')
  @SuccessResponse(204, 'Signed out')
  logout(@Request() request: CustomExpressRequest): void {
    if (request.sessionId) {
      request.services.userSessionService.end(request.sessionId, request.user.id);
    }
  }

  /**
   * Ends a session, of the current user or of another user: its token is refused from the next request on. Ending the
   * session of the request signs the current user out
   * @summary End a session
   */
  @Delete('/{sessionId}')
  @SuccessResponse(204, 'Session ended')
  end(@Path() sessionId: string, @Request() request: CustomExpressRequest): void {
    request.services.userSessionService.end(sessionId, request.user.id);
  }
}
