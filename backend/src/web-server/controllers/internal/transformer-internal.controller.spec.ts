import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';

import type { CustomTransformerCommandDTO, TransformerTestRequest } from '../../../../shared/model/api/transformer.model';
import type { InputType, TransformerManifest } from '../../../../shared/model/connector/transformer-manifest.model';
import type { InputTemplate, TransformerTestResponse } from '../../../../shared/model/internal/transformer.model';

import type TransformerService from '../../../service/transformer.service';
import type UserService from '../../../service/user.service';
import testData from '../../../tests/utils/test-data';
import type { Mocked } from '../../../tests/utils/test-utils';
import { createMock, createMockServices, mockModule, reloadModule } from '../../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../../express';
import type { TransformerInternalController as TransformerInternalControllerShape } from './transformer-internal.controller';

const nodeRequire = require;

// The DTO mapper returns the entity as is, after asking for the user info like the real one
const createTransformerServiceModuleMocks = () => ({
  toTransformerDTO: mock.fn((transformer: unknown, getUserInfo: (id: string) => void) => {
    getUserInfo('');
    return transformer;
  })
});
// Same object for the whole file (the controller keeps it): its functions are replaced in beforeEach
const transformerServiceModule = createTransformerServiceModuleMocks();
let TransformerInternalController: typeof TransformerInternalControllerShape;

before(() => {
  mockModule(nodeRequire, '../../../service/transformer.service', transformerServiceModule);
  const mod = reloadModule<{ TransformerInternalController: typeof TransformerInternalControllerShape }>(
    nodeRequire,
    './transformer-internal.controller'
  );
  TransformerInternalController = mod.TransformerInternalController;
});

const isoManifest: TransformerManifest = {
  id: 'file',
  inputType: 'file',
  outputType: 'file',
  settings: {
    type: 'object',
    key: 'options',
    translationKey: 'configuration.oibus.manifest.transformers.options',
    attributes: [],
    enablingConditions: [],
    validators: [],
    displayProperties: {
      visible: true,
      wrapInBox: false
    }
  }
};

describe('TransformerInternalController', () => {
  let controller: TransformerInternalControllerShape;
  let transformerService: Mocked<TransformerService>;
  let userService: Mocked<UserService>;
  let mockRequest: Partial<CustomExpressRequest>;

  beforeEach(() => {
    transformerService = createMock<TransformerService>();
    userService = createMock<UserService>();
    mockRequest = {
      services: createMockServices({ transformerService, userService }),
      user: { id: 'test', login: 'testUser' }
    };
    Object.assign(transformerServiceModule, createTransformerServiceModuleMocks());
    controller = new TransformerInternalController();
  });

  it('should list what uses the transformers', () => {
    const usages = [{ transformerId: 'id', type: 'north' as const, id: 'northId', name: 'North', count: 2 }];
    transformerService.findAllUsages.mock.mockImplementation(() => usages);

    assert.deepStrictEqual(controller.findAllUsages(mockRequest as CustomExpressRequest), usages);
  });

  it('should return transformer types', async () => {
    const mockManifests = [isoManifest];
    transformerService.listManifest.mock.mockImplementation(() => mockManifests);

    const result = await controller.listManifest(mockRequest as CustomExpressRequest);

    assert.strictEqual(transformerService.listManifest.mock.calls.length, 1);
    assert.deepStrictEqual(result, [{ id: 'file', inputType: 'file', outputType: 'file' }]);
  });

  it('should return a transformer manifest', async () => {
    const mockManifest = isoManifest;
    const type = 'file';
    transformerService.getManifest.mock.mockImplementation(() => mockManifest);

    const result = await controller.getManifest(type, mockRequest as CustomExpressRequest);

    assert.strictEqual(transformerService.getManifest.mock.calls.length, 1);
    assert.deepStrictEqual(transformerService.getManifest.mock.calls[0].arguments[0], type);
    assert.deepStrictEqual(result, mockManifest);
  });

  it('should test a transformer', async () => {
    const testRequest: TransformerTestRequest = { inputData: 'record-list', options: {} };
    const transformerCommand: CustomTransformerCommandDTO = testData.transformers.command;
    const body = { transformer: transformerCommand, testRequest };
    transformerService.test.mock.mockImplementation(
      async (_command: CustomTransformerCommandDTO, _testRequest: TransformerTestRequest): Promise<TransformerTestResponse> =>
        ({}) as TransformerTestResponse
    );

    await controller.test(body, mockRequest as CustomExpressRequest);

    assert.strictEqual(transformerService.test.mock.calls.length, 1);
    assert.deepStrictEqual(transformerService.test.mock.calls[0].arguments, [transformerCommand, testRequest]);
  });

  it('should wrap a transformer test failure in an OIBusTestingError', async () => {
    const testRequest: TransformerTestRequest = { inputData: 'record-list', options: {} };
    const transformerCommand: CustomTransformerCommandDTO = testData.transformers.command;
    const body = { transformer: transformerCommand, testRequest };
    transformerService.test.mock.mockImplementation(async () => {
      throw new Error('transformer failed');
    });

    await assert.rejects(controller.test(body, mockRequest as CustomExpressRequest), { message: 'transformer failed' });
  });

  it('should test a field process on values', () => {
    const result = controller.testFieldProcess({
      operations: [{ type: 'number-operation', operator: 'multiply', operand: 10 }],
      values: ['1.5', 'abc', null]
    });

    assert.deepStrictEqual(result, [
      { value: '1.5', result: 15, error: null },
      { value: 'abc', result: null, error: '"abc" is not a number' },
      { value: null, result: null, error: null }
    ]);
  });

  it('should test a transformer with input data by id', async () => {
    const testRequest: TransformerTestRequest = {
      inputData: '[]',
      options: { foo: 'bar' },
      retrieveSecretsFromTransformer: 'link1'
    };
    const testResult = {
      raw: { type: 'file', content: '[]' },
      transformed: { type: 'file', content: 'out' },
      connectionDuration: 0,
      queryDuration: 0
    };
    transformerService.testTransformer.mock.mockImplementation(async () => testResult as never);

    const result = await controller.testTransformer('transformer-id', testRequest, mockRequest as CustomExpressRequest);

    assert.strictEqual(transformerService.testTransformer.mock.calls.length, 1);
    assert.deepStrictEqual(transformerService.testTransformer.mock.calls[0].arguments, ['transformer-id', { foo: 'bar' }, '[]', 'link1']);
    assert.deepStrictEqual(result, testResult);
  });

  it('should wrap testTransformer errors in an OIBusTestingError', async () => {
    transformerService.testTransformer.mock.mockImplementation(async () => {
      throw new Error('boom');
    });

    await assert.rejects(
      () => controller.testTransformer('transformer-id', { inputData: 'x' } as TransformerTestRequest, mockRequest as CustomExpressRequest),
      /boom/
    );
  });

  it('should get a template for transformer', async () => {
    const inputType = 'record-list';
    transformerService.generateTemplate.mock.mockImplementation((_inputType: InputType): InputTemplate => ({}) as InputTemplate);

    await controller.getInputTemplate(inputType, mockRequest as CustomExpressRequest);

    assert.strictEqual(transformerService.generateTemplate.mock.calls.length, 1);
    assert.deepStrictEqual(transformerService.generateTemplate.mock.calls[0].arguments[0], inputType);
  });
});
