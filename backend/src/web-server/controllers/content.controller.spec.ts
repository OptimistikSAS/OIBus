import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type OIBusService from '../../service/oibus.service';
import type { Mocked } from '../../tests/utils/test-utils';
import { createMock, createMockServices, reloadModule } from '../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../express';
import type { ContentController as ContentControllerShape } from './content.controller';

const nodeRequire = require;

let ContentController: typeof ContentControllerShape;

before(() => {
  const mod = reloadModule<{ ContentController: typeof ContentControllerShape }>(nodeRequire, './content.controller');
  ContentController = mod.ContentController;
});

describe('ContentController', () => {
  let controller: ContentControllerShape;
  let oIBusService: Mocked<OIBusService>;
  let mockRequest: Partial<CustomExpressRequest>;

  beforeEach(() => {
    oIBusService = createMock<OIBusService>();
    mockRequest = {
      services: createMockServices({ oIBusService })
    } as Partial<CustomExpressRequest>;
    controller = new ContentController();
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should wrap the JSON body as a file held in memory and add it to each north connector', async () => {
    const northId = 'northId1,northId2';
    const dataSourceId = 'dataSourceId';
    const body = { type: 'record-list', content: [] };
    oIBusService.addExternalContent.mock.mockImplementation(async () => undefined);

    await controller.addContent(northId, dataSourceId, body, mockRequest as CustomExpressRequest);

    const expectedContent = { type: 'file', content: JSON.stringify(body) };
    assert.strictEqual(oIBusService.addExternalContent.mock.calls.length, 2);
    assert.deepStrictEqual(oIBusService.addExternalContent.mock.calls[0].arguments, ['northId1', dataSourceId, expectedContent]);
    assert.deepStrictEqual(oIBusService.addExternalContent.mock.calls[1].arguments, ['northId2', dataSourceId, expectedContent]);
  });

  it('should add the file to each north connector under the name sent by the client, then remove it', async () => {
    const mockFile = { path: '/uploads/0123456789abcdef', originalname: 'data.csv' } as Express.Multer.File;
    oIBusService.addExternalContent.mock.mockImplementation(async () => undefined);
    const unlinkMock = mock.method(fs, 'unlink', async () => undefined);

    await controller.addFile('northId1,northId2', 'dataSourceId', mockFile, mockRequest as CustomExpressRequest);

    const expectedContent = { type: 'file', filePath: '/uploads/0123456789abcdef', filename: 'data.csv' };
    assert.deepStrictEqual(
      oIBusService.addExternalContent.mock.calls.map(call => call.arguments),
      [
        ['northId1', 'dataSourceId', expectedContent],
        ['northId2', 'dataSourceId', expectedContent]
      ]
    );
    assert.deepStrictEqual(
      unlinkMock.mock.calls.map(call => call.arguments),
      [['/uploads/0123456789abcdef']]
    );
  });

  it('should add a file sent without a name under the name it is stored under', async () => {
    const mockFile = { path: '/uploads/0123456789abcdef', originalname: '' } as Express.Multer.File;
    oIBusService.addExternalContent.mock.mockImplementation(async () => undefined);
    mock.method(fs, 'unlink', async () => undefined);

    await controller.addFile('northId1', 'dataSourceId', mockFile, mockRequest as CustomExpressRequest);

    assert.deepStrictEqual(oIBusService.addExternalContent.mock.calls[0].arguments, [
      'northId1',
      'dataSourceId',
      { type: 'file', filePath: '/uploads/0123456789abcdef', filename: undefined }
    ]);
  });

  it('should remove the file when a north connector cannot cache it', async () => {
    const mockFile = { path: '/uploads/0123456789abcdef', originalname: 'data.csv' } as Express.Multer.File;
    oIBusService.addExternalContent.mock.mockImplementation(async () => {
      throw new Error('cache error');
    });
    const unlinkMock = mock.method(fs, 'unlink', async () => undefined);

    await assert.rejects(controller.addFile('northId1', 'dataSourceId', mockFile, mockRequest as CustomExpressRequest), {
      message: 'cache error'
    });

    assert.deepStrictEqual(
      unlinkMock.mock.calls.map(call => call.arguments),
      [['/uploads/0123456789abcdef']]
    );
  });

  it('should add file and not throw if unlink fails', async () => {
    const northId = 'northId1';
    const dataSourceId = 'dataSourceId';
    const mockFile = { path: 'filePath' } as Express.Multer.File;
    oIBusService.addExternalContent.mock.mockImplementation(async () => undefined);
    const unlinkMock = mock.method(fs, 'unlink', async () => {
      throw new Error('unlink error');
    });

    await assert.doesNotReject(controller.addFile(northId, dataSourceId, mockFile, mockRequest as CustomExpressRequest));

    assert.strictEqual(oIBusService.addExternalContent.mock.calls.length, 1);
    assert.strictEqual(unlinkMock.mock.calls.length, 1);
  });

  it('should throw an error if file is missing', async () => {
    const northId = 'northId1';
    const dataSourceId = 'dataSourceId';

    await assert.rejects(controller.addFile(northId, dataSourceId, undefined!, mockRequest as CustomExpressRequest), {
      message: 'Missing file'
    });
  });
});
