import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type { Group, Item, Scope } from '../../../../shared/model/domain/logs.model';

import type LogService from '../../../service/log.service';
import testData from '../../../tests/utils/test-data';
import type { Mocked } from '../../../tests/utils/test-utils';
import { createMock, createMockServices, mockModule, reloadModule } from '../../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../../express';
import type { LogInternalController as LogInternalControllerShape } from './log-internal.controller';

const nodeRequire = require;

let mockLogServiceModule: Record<string, ReturnType<typeof mock.fn>>;
let LogInternalController: typeof LogInternalControllerShape;

before(() => {
  mockLogServiceModule = { toLogDTO: mock.fn((log: unknown) => log) };
  mockModule(nodeRequire, '../../../service/log.service', mockLogServiceModule);
  const mod = reloadModule<{ LogInternalController: typeof LogInternalControllerShape }>(nodeRequire, './log-internal.controller');
  LogInternalController = mod.LogInternalController;
});

describe('LogInternalController', () => {
  let controller: LogInternalControllerShape;
  let logService: Mocked<LogService>;
  let mockRequest: Partial<CustomExpressRequest>;

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });
    logService = createMock<LogService>();
    mockRequest = {
      services: createMockServices({ logService })
    } as Partial<CustomExpressRequest>;
    mockLogServiceModule.toLogDTO = mock.fn((log: unknown) => log);
    controller = new LogInternalController();
  });

  afterEach(() => {
    mock.timers.reset();
  });

  it('should suggest scopes by name', async () => {
    const scopes: Array<Scope> = [{ scopeId: 'id', scopeName: 'name' }];
    const name = 'name';
    logService.suggestScopes.mock.mockImplementation(() => scopes);

    const result = await controller.suggestScopes(name, mockRequest as CustomExpressRequest);

    assert.strictEqual(logService.suggestScopes.mock.calls.length, 1);
    assert.deepStrictEqual(logService.suggestScopes.mock.calls[0].arguments[0], name);
    assert.deepStrictEqual(result, scopes);
  });

  it('should suggest scopes by name with default parameter', async () => {
    const scopes: Array<Scope> = [{ scopeId: 'id', scopeName: 'name' }];
    logService.suggestScopes.mock.mockImplementation(() => scopes);

    const result = await controller.suggestScopes(undefined, mockRequest as CustomExpressRequest);

    assert.strictEqual(logService.suggestScopes.mock.calls.length, 1);
    assert.deepStrictEqual(logService.suggestScopes.mock.calls[0].arguments[0], '');
    assert.deepStrictEqual(result, scopes);
  });

  it('should get scope by its ID', async () => {
    const scope: Scope = { scopeId: 'id', scopeName: 'name' };
    const scopeId = 'id';
    logService.getScopeById.mock.mockImplementation(() => scope);

    const result = await controller.getScopeById(scopeId, mockRequest as CustomExpressRequest);

    assert.strictEqual(logService.getScopeById.mock.calls.length, 1);
    assert.deepStrictEqual(logService.getScopeById.mock.calls[0].arguments[0], scopeId);
    assert.deepStrictEqual(result, scope);
  });

  it('should suggest items by name', async () => {
    const items: Array<Item> = [{ itemId: 'item-id', itemName: 'Item Name', scopeId: 'scope-id', scopeName: 'Scope Name' }];
    const name = 'Item';
    logService.suggestItems.mock.mockImplementation(() => items);

    const result = await controller.suggestItems(name, undefined, mockRequest as CustomExpressRequest);

    assert.strictEqual(logService.suggestItems.mock.calls.length, 1);
    assert.deepStrictEqual(logService.suggestItems.mock.calls[0].arguments, [name, undefined]);
    assert.deepStrictEqual(result, items);
  });

  it('should suggest items by name with default parameter', async () => {
    const items: Array<Item> = [{ itemId: 'item-id', itemName: 'Item Name', scopeId: 'scope-id', scopeName: 'Scope Name' }];
    logService.suggestItems.mock.mockImplementation(() => items);

    const result = await controller.suggestItems(undefined, undefined, mockRequest as CustomExpressRequest);

    assert.strictEqual(logService.suggestItems.mock.calls.length, 1);
    assert.deepStrictEqual(logService.suggestItems.mock.calls[0].arguments, ['', undefined]);
    assert.deepStrictEqual(result, items);
  });

  it('should suggest items restricted to a scope', async () => {
    const items: Array<Item> = [{ itemId: 'item-id', itemName: 'Item Name', scopeId: 'scope-id', scopeName: 'Scope Name' }];
    logService.suggestItems.mock.mockImplementation(() => items);

    const result = await controller.suggestItems('Item', 'scope-id', mockRequest as CustomExpressRequest);

    assert.strictEqual(logService.suggestItems.mock.calls.length, 1);
    assert.deepStrictEqual(logService.suggestItems.mock.calls[0].arguments, ['Item', 'scope-id']);
    assert.deepStrictEqual(result, items);
  });

  it('should get item by its ID', async () => {
    const item: Item = { itemId: 'item-id', itemName: 'Item Name', scopeId: 'scope-id', scopeName: 'Scope Name' };
    const itemId = 'item-id';
    logService.getItemById.mock.mockImplementation(() => item);

    const result = await controller.getItemById(itemId, mockRequest as CustomExpressRequest);

    assert.strictEqual(logService.getItemById.mock.calls.length, 1);
    assert.deepStrictEqual(logService.getItemById.mock.calls[0].arguments[0], itemId);
    assert.deepStrictEqual(result, item);
  });

  it('should suggest groups by name', async () => {
    const groups: Array<Group> = [{ groupId: 'group-id', groupName: 'Group Name', scopeId: 'scope-id', scopeName: 'Scope Name' }];
    const name = 'Group';
    logService.suggestGroups.mock.mockImplementation(() => groups);

    const result = await controller.suggestGroups(name, undefined, mockRequest as CustomExpressRequest);

    assert.strictEqual(logService.suggestGroups.mock.calls.length, 1);
    assert.deepStrictEqual(logService.suggestGroups.mock.calls[0].arguments, [name, undefined]);
    assert.deepStrictEqual(result, groups);
  });

  it('should suggest groups by name with default parameter', async () => {
    const groups: Array<Group> = [{ groupId: 'group-id', groupName: 'Group Name', scopeId: 'scope-id', scopeName: 'Scope Name' }];
    logService.suggestGroups.mock.mockImplementation(() => groups);

    const result = await controller.suggestGroups(undefined, undefined, mockRequest as CustomExpressRequest);

    assert.strictEqual(logService.suggestGroups.mock.calls.length, 1);
    assert.deepStrictEqual(logService.suggestGroups.mock.calls[0].arguments, ['', undefined]);
    assert.deepStrictEqual(result, groups);
  });

  it('should suggest groups restricted to a scope', async () => {
    const groups: Array<Group> = [{ groupId: 'group-id', groupName: 'Group Name', scopeId: 'scope-id', scopeName: 'Scope Name' }];
    logService.suggestGroups.mock.mockImplementation(() => groups);

    const result = await controller.suggestGroups('Group', 'scope-id', mockRequest as CustomExpressRequest);

    assert.strictEqual(logService.suggestGroups.mock.calls.length, 1);
    assert.deepStrictEqual(logService.suggestGroups.mock.calls[0].arguments, ['Group', 'scope-id']);
    assert.deepStrictEqual(result, groups);
  });

  it('should get group by its ID', async () => {
    const group: Group = { groupId: 'group-id', groupName: 'Group Name', scopeId: 'scope-id', scopeName: 'Scope Name' };
    const groupId = 'group-id';
    logService.getGroupById.mock.mockImplementation(() => group);

    const result = await controller.getGroupById(groupId, mockRequest as CustomExpressRequest);

    assert.strictEqual(logService.getGroupById.mock.calls.length, 1);
    assert.deepStrictEqual(logService.getGroupById.mock.calls[0].arguments[0], groupId);
    assert.deepStrictEqual(result, group);
  });
});
