import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';

import type { ValidatedCronExpression } from '../../../../shared/model/internal/scan-mode.model';

import type ScanModeService from '../../../service/scan-mode.service';
import type UserService from '../../../service/user.service';
import testData from '../../../tests/utils/test-data';
import type { Mocked } from '../../../tests/utils/test-utils';
import { createMock, createMockServices, mockModule, reloadModule } from '../../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../../express';
import type { ScanModeInternalController as ScanModeInternalControllerShape } from './scan-mode-internal.controller';

const nodeRequire = require;

let mockScanModeServiceModule: Record<string, ReturnType<typeof mock.fn>>;
let ScanModeInternalController: typeof ScanModeInternalControllerShape;

before(() => {
  mockScanModeServiceModule = {
    toScanModeDTO: mock.fn((scanMode: unknown, getUserInfo: (id: string) => void) => {
      getUserInfo('');
      return scanMode;
    })
  };
  mockModule(nodeRequire, '../../../service/scan-mode.service', mockScanModeServiceModule);
  const mod = reloadModule<{ ScanModeInternalController: typeof ScanModeInternalControllerShape }>(
    nodeRequire,
    './scan-mode-internal.controller'
  );
  ScanModeInternalController = mod.ScanModeInternalController;
});

describe('ScanModeInternalController', () => {
  let controller: ScanModeInternalControllerShape;
  let scanModeService: Mocked<ScanModeService>;
  let userService: Mocked<UserService>;
  let mockRequest: Partial<CustomExpressRequest>;

  beforeEach(() => {
    scanModeService = createMock<ScanModeService>();
    userService = createMock<UserService>();
    mockRequest = {
      services: createMockServices({ scanModeService, userService }),
      user: { id: 'test', login: 'testUser' }
    } as Partial<CustomExpressRequest>;
    mockScanModeServiceModule.toScanModeDTO = mock.fn((scanMode: unknown, getUserInfo: (id: string) => void) => {
      getUserInfo('');
      return scanMode;
    });
    controller = new ScanModeInternalController();
  });

  it('should validate a cron expression', async () => {
    const command = { cron: testData.scanMode.command.cron };
    const validatedCronExpression: ValidatedCronExpression = {
      isValid: true,
      errorMessage: '',
      nextExecutions: [],
      humanReadableForm: ''
    };
    scanModeService.verifyCron.mock.mockImplementation(() => validatedCronExpression);

    const result = await controller.verifyCron(command, mockRequest as CustomExpressRequest);

    assert.strictEqual(scanModeService.verifyCron.mock.calls.length, 1);
    assert.deepStrictEqual(scanModeService.verifyCron.mock.calls[0].arguments[0], command);
    assert.deepStrictEqual(result, validatedCronExpression);
  });

  it('should return invalid result when cron expression is not valid', async () => {
    const command = { cron: 'not-a-cron' };
    const validatedCronExpression: ValidatedCronExpression = {
      isValid: false,
      errorMessage: 'Invalid cron expression',
      nextExecutions: [],
      humanReadableForm: ''
    };
    scanModeService.verifyCron.mock.mockImplementation(() => validatedCronExpression);

    const result = await controller.verifyCron(command, mockRequest as CustomExpressRequest);

    assert.strictEqual(scanModeService.verifyCron.mock.calls.length, 1);
    assert.deepStrictEqual(result, validatedCronExpression);
  });

  it('should list what uses the scan modes', () => {
    const usages = [{ scanModeId: 'id', type: 'north' as const, id: 'northId', name: 'North', purpose: 'cache' as const, count: 1 }];
    scanModeService.findAllUsages.mock.mockImplementation(() => usages);

    assert.deepStrictEqual(controller.findAllUsages(mockRequest as CustomExpressRequest), usages);
  });

  it('should list the next executions of the scan modes, between 1 and 10 of them', () => {
    const nextExecutions = [{ scanModeId: 'id', nextExecutions: [] }];
    scanModeService.findAllNextExecutions.mock.mockImplementation(() => nextExecutions);

    assert.deepStrictEqual(controller.findAllNextExecutions(3, mockRequest as CustomExpressRequest), nextExecutions);
    controller.findAllNextExecutions(50, mockRequest as CustomExpressRequest);
    controller.findAllNextExecutions(0, mockRequest as CustomExpressRequest);
    controller.findAllNextExecutions(undefined, mockRequest as CustomExpressRequest);

    assert.deepStrictEqual(
      scanModeService.findAllNextExecutions.mock.calls.map(call => call.arguments[0]),
      [3, 10, 3, 3]
    );
  });
});
