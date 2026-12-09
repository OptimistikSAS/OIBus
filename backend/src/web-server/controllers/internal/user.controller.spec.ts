import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';

import type { UserCommandDTO } from '../../../../shared/model/api/user.model';
import { createPageFromArray } from '../../../../shared/model/common/types';
import type { UserSearchParam } from '../../../../shared/model/domain/user.model';
import type { ChangePasswordCommand } from '../../../../shared/model/internal/user.model';

import type UserService from '../../../service/user.service';
import testData from '../../../tests/utils/test-data';
import type { Mocked } from '../../../tests/utils/test-utils';
import { createMock, createMockServices, mockModule, reloadModule } from '../../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../../express';
import type { UserController as UserControllerShape } from './user.controller';

const nodeRequire = require;

let mockUserServiceModule: Record<string, ReturnType<typeof mock.fn>>;
let UserController: typeof UserControllerShape;

before(() => {
  mockUserServiceModule = {
    toUserDTO: mock.fn((user: unknown, getUserInfo: (id: string) => unknown) => {
      getUserInfo('');
      return user;
    })
  };
  mockModule(nodeRequire, '../../../service/user.service', mockUserServiceModule);
  const mod = reloadModule<{ UserController: typeof UserControllerShape }>(nodeRequire, './user.controller');
  UserController = mod.UserController;
});

describe('UserController', () => {
  let controller: UserControllerShape;
  let userService: Mocked<UserService>;
  let mockRequest: Partial<CustomExpressRequest>;

  beforeEach(() => {
    userService = createMock<UserService>();
    mockRequest = {
      user: { id: testData.users.list[0].id, login: testData.users.list[0].login },
      services: createMockServices({ userService })
    } as Partial<CustomExpressRequest>;
    mockUserServiceModule.toUserDTO = mock.fn((user: unknown, getUserInfo: (id: string) => unknown) => {
      getUserInfo('');
      return user;
    });
    controller = new UserController();
  });

  it('should search for users with login parameter', async () => {
    const login = 'login';
    const page = 10;
    const searchParams: UserSearchParam = { page, login };
    const expectedResult = createPageFromArray(testData.users.list, 25, page);
    userService.search.mock.mockImplementation(() => expectedResult);

    const result = await controller.search(login, page, mockRequest as CustomExpressRequest);

    assert.strictEqual(userService.search.mock.calls.length, 1);
    assert.deepStrictEqual(userService.search.mock.calls[0].arguments[0], searchParams);
    assert.deepStrictEqual(result, { ...expectedResult, content: expectedResult.content });
  });

  it('should search for users with default parameters', async () => {
    const searchParams: UserSearchParam = { page: 0, login: undefined };
    const expectedResult = createPageFromArray(testData.users.list, 25, 0);
    userService.search.mock.mockImplementation(() => expectedResult);

    const result = await controller.search(undefined, undefined, mockRequest as CustomExpressRequest);

    assert.strictEqual(userService.search.mock.calls.length, 1);
    assert.deepStrictEqual(userService.search.mock.calls[0].arguments[0], searchParams);
    assert.deepStrictEqual(result, { ...expectedResult, content: expectedResult.content });
  });

  it('should return a user by ID', async () => {
    const mockUser = testData.users.list[0];
    const userId = mockUser.id;
    userService.findById.mock.mockImplementation(() => mockUser);

    const result = await controller.findById(userId, mockRequest as CustomExpressRequest);

    assert.strictEqual(userService.findById.mock.calls.length, 1);
    assert.deepStrictEqual(userService.findById.mock.calls[0].arguments[0], userId);
    assert.deepStrictEqual(result, mockUser);
  });

  it('should create a new user', async () => {
    const command: UserCommandDTO = testData.users.command;
    const userWithPassword = { user: command, password: 'password' };
    const createdUser = testData.users.list[0];
    userService.create.mock.mockImplementation(async () => createdUser);

    const result = await controller.create(userWithPassword, mockRequest as CustomExpressRequest);

    assert.strictEqual(userService.create.mock.calls.length, 1);
    assert.deepStrictEqual(userService.create.mock.calls[0].arguments, [command, 'password', testData.users.list[0].id]);
    assert.deepStrictEqual(result, createdUser);
  });

  it('should update an existing user', async () => {
    const userId = testData.users.list[0].id;
    const command: UserCommandDTO = testData.users.command;
    userService.update.mock.mockImplementation(async () => undefined);

    await controller.update(userId, command, mockRequest as CustomExpressRequest);

    assert.strictEqual(userService.update.mock.calls.length, 1);
    assert.deepStrictEqual(userService.update.mock.calls[0].arguments, [userId, command, testData.users.list[0].id]);
  });

  it('should update user password', async () => {
    const userId = testData.users.list[0].id;
    const command: ChangePasswordCommand = {
      newPassword: 'newPassword',
      currentPassword: 'currentPassword'
    };
    userService.updatePassword.mock.mockImplementation(async () => undefined);

    await controller.updatePassword(userId, command, mockRequest as CustomExpressRequest);

    assert.strictEqual(userService.updatePassword.mock.calls.length, 1);
    assert.deepStrictEqual(userService.updatePassword.mock.calls[0].arguments, [userId, command, testData.users.list[0].id]);
  });

  it('should delete a user', async () => {
    const userId = testData.users.list[0].id;
    userService.delete.mock.mockImplementation(async () => undefined);

    await controller.delete(userId, mockRequest as CustomExpressRequest);

    assert.strictEqual(userService.delete.mock.calls.length, 1);
    assert.deepStrictEqual(userService.delete.mock.calls[0].arguments, [userId, testData.users.list[0].id]);
  });
});
