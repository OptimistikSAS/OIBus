import { Body, Controller, Delete, Get, Hidden, Path, Post, Put, Query, Request, Route, SuccessResponse } from '@tsoa/runtime';

import type { UserCommandDTO } from '../../../../shared/model/api/user.model';
import type { Page } from '../../../../shared/model/common/types';
import type { UserSearchParam } from '../../../../shared/model/domain/user.model';
import type { ChangePasswordCommand, UserDTO } from '../../../../shared/model/internal/user.model';

import { toUserDTO } from '../../../service/user.service';
import type { CustomExpressRequest } from '../../express';

interface UserWithPassword {
  user: UserCommandDTO;
  password: string;
}

@Route('/internal/api/users')
@Hidden()
/**
 * @class UserController
 * @description Endpoints the web UI uses to manage the users: an internal API, changing without notice. The users are not
 * managed through the public API: an integration authenticated with an API token must not create a user or change a
 * password, which would give it every right
 */
export class UserController extends Controller {
  /**
   * Searches for users with optional filtering by login name
   * @summary Search users
   * @returns {Promise<Page<UserDTO>>} Paginated list of user accounts
   */
  @Get('/')
  search(@Query() login: string | undefined, @Query() page: number | undefined, @Request() request: CustomExpressRequest): Page<UserDTO> {
    const searchParams: UserSearchParam = {
      page: page ? parseInt(page.toString(), 10) : 0,
      login: login
    };

    const userService = request.services.userService;
    const pageResult = userService.search(searchParams);

    return {
      content: pageResult.content.map(element => toUserDTO(element, id => request.services.userService.getUserInfo(id))),
      totalElements: pageResult.totalElements,
      size: pageResult.size,
      number: pageResult.number,
      totalPages: pageResult.totalPages
    };
  }

  /**
   * Retrieves a specific user by their unique identifier
   * @summary Get user details
   * @returns {Promise<UserDTO>} The user account details
   */
  @Get('/{userId}')
  findById(@Path() userId: string, @Request() request: CustomExpressRequest): UserDTO {
    const userService = request.services.userService;
    return toUserDTO(userService.findById(userId), id => request.services.userService.getUserInfo(id));
  }

  /**
   * Creates a new user account with the provided details and password (from 8 to 128 characters)
   * @summary Create user
   * @returns {Promise<UserDTO>} The created user account
   */
  @Post('/')
  @SuccessResponse(201, 'User created successfully')
  async create(@Body() command: UserWithPassword, @Request() request: CustomExpressRequest): Promise<UserDTO> {
    const userService = request.services.userService;
    return toUserDTO(await userService.create(command.user, command.password, request.user.id), id =>
      request.services.userService.getUserInfo(id)
    );
  }

  /**
   * Updates an existing user account with new details
   * @summary Update user
   */
  @Put('/{userId}')
  @SuccessResponse(204, 'User updated successfully')
  async update(@Path() userId: string, @Body() command: UserCommandDTO, @Request() request: CustomExpressRequest): Promise<void> {
    const userService = request.services.userService;
    await userService.update(userId, command, request.user.id);
  }

  /**
   * Updates a user's password, from 8 to 128 characters. The current password is the one of the authenticated user: their
   * own when they change it, and theirs too when they change the password of another user
   * @summary Change password
   */
  @Post('/{userId}/password')
  @SuccessResponse(204, 'Password updated successfully')
  async updatePassword(
    @Path() userId: string,
    @Body() command: ChangePasswordCommand,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const userService = request.services.userService;
    await userService.updatePassword(userId, command, request.user.id);
  }

  /**
   * Deletes a user account by its unique identifier
   * @summary Delete user
   */
  @Delete('/{userId}')
  @SuccessResponse(204, 'User deleted successfully')
  delete(@Path() userId: string, @Request() request: CustomExpressRequest): void {
    const userService = request.services.userService;
    userService.delete(userId, request.user.id);
  }
}
