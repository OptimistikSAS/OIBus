import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import { DateTime } from 'luxon';

import { createPageFromArray } from '../../../shared/model/common/types';
import type { LogSearchParam } from '../../../shared/model/domain/logs.model';

import type LogService from '../../service/log.service';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createMock, createMockServices, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../express';
import type { LogController as LogControllerShape } from './log.controller';

const nodeRequire = require;

let mockLogServiceModule: Record<string, ReturnType<typeof mock.fn>>;
let LogController: typeof LogControllerShape;

before(() => {
  mockLogServiceModule = { toLogDTO: mock.fn((log: unknown) => log) };
  mockModule(nodeRequire, '../../service/log.service', mockLogServiceModule);
  const mod = reloadModule<{ LogController: typeof LogControllerShape }>(nodeRequire, './log.controller');
  LogController = mod.LogController;
});

describe('LogController', () => {
  let controller: LogControllerShape;
  let logService: Mocked<LogService>;
  let mockRequest: Partial<CustomExpressRequest>;

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });
    logService = createMock<LogService>();
    mockRequest = {
      services: createMockServices({ logService })
    } as Partial<CustomExpressRequest>;
    mockLogServiceModule.toLogDTO = mock.fn((log: unknown) => log);
    controller = new LogController();
  });

  afterEach(() => {
    mock.timers.reset();
  });

  it('should return logs with search parameters', async () => {
    const page = 1;
    const start = testData.constants.dates.DATE_1;
    const end = testData.constants.dates.DATE_2;
    const levels = 'info,debug';
    const scopeTypes = 'south,north';
    const scopeIds = 'scope1,scope2';
    const itemIds = 'item1,item2';
    const groupIds = 'group1,group2';
    const messageContent = 'message';

    const searchParams: LogSearchParam = {
      page: 1,
      start,
      end,
      levels: ['info', 'debug'],
      scopeTypes: ['south', 'north'],
      scopeIds: ['scope1', 'scope2'],
      itemIds: ['item1', 'item2'],
      groupIds: ['group1', 'group2'],
      messageContent
    };

    const expectedResult = createPageFromArray(testData.logs.list, 25, 0);
    logService.search.mock.mockImplementation(() => expectedResult);

    const result = await controller.search(
      start,
      end,
      levels,
      scopeIds,
      scopeTypes,
      itemIds,
      groupIds,
      messageContent,
      page,
      mockRequest as CustomExpressRequest
    );

    assert.strictEqual(logService.search.mock.calls.length, 1);
    assert.deepStrictEqual(logService.search.mock.calls[0].arguments[0], searchParams);
    assert.deepStrictEqual(result, { ...expectedResult, content: expectedResult.content });
  });

  it('should return logs with default search parameters', async () => {
    const now = DateTime.now();
    const dayAgo = now.minus({ days: 1 });

    const searchParams: LogSearchParam = {
      page: 0,
      start: dayAgo.toUTC().toISO(),
      end: testData.constants.dates.FAKE_NOW,
      levels: [],
      scopeTypes: [],
      scopeIds: [],
      itemIds: [],
      groupIds: [],
      messageContent: undefined
    };

    const expectedResult = createPageFromArray(testData.logs.list, 25, 0);
    logService.search.mock.mockImplementation(() => expectedResult);

    const result = await controller.search(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mockRequest as CustomExpressRequest
    );

    assert.strictEqual(logService.search.mock.calls.length, 1);
    assert.deepStrictEqual(logService.search.mock.calls[0].arguments[0], searchParams);
    assert.deepStrictEqual(result, { ...expectedResult, content: expectedResult.content });
  });
});
