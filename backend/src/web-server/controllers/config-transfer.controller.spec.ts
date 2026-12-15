import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type express from 'express';

import type { ConfigExportDTO } from '../../../shared/model/oia/config-transfer.model';

import type ConfigTransferService from '../../service/config-transfer/config-transfer.service';
import type { Mocked } from '../../tests/utils/test-utils';
import { createMock, createMockServices, reloadModule } from '../../tests/utils/test-utils';
import type { CustomExpressRequest } from '../express';
import type { ConfigTransferController as ConfigTransferControllerShape } from './config-transfer.controller';

const nodeRequire = require;

let ConfigTransferController: typeof ConfigTransferControllerShape;

before(() => {
  const mod = reloadModule<{ ConfigTransferController: typeof ConfigTransferControllerShape }>(nodeRequire, './config-transfer.controller');
  ConfigTransferController = mod.ConfigTransferController;
});

describe('ConfigTransferController', () => {
  let controller: ConfigTransferControllerShape;
  let configTransferService: Mocked<ConfigTransferService>;
  let mockRequest: Partial<CustomExpressRequest>;
  let mockRes: Mocked<express.Response>;

  beforeEach(() => {
    controller = new ConfigTransferController();
    configTransferService = createMock<ConfigTransferService>();
    mockRes = createMock<express.Response>();
    mockRes.status.mock.mockImplementation(() => mockRes);
    mockRequest = {
      services: createMockServices({ configTransferService }),
      user: { id: 'test', login: 'testUser' },
      res: mockRes
    } as Partial<CustomExpressRequest>;
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('should export the configuration as a downloadable, secret-free JSON file', () => {
    const envelope: ConfigExportDTO = {
      oibusVersion: '3.10.0',
      exportedAt: '2026-08-25T00:00:00.000Z',
      config: {} as ConfigExportDTO['config']
    };
    configTransferService.exportConfiguration.mock.mockImplementation(() => envelope);

    controller.exportConfiguration(mockRequest as CustomExpressRequest);

    assert.strictEqual(configTransferService.exportConfiguration.mock.calls.length, 1);
    assert.deepStrictEqual(mockRes.attachment.mock.calls[0].arguments, ['oibus-config-export.json']);
    assert.deepStrictEqual(mockRes.contentType.mock.calls[0].arguments, ['application/json']);
    assert.deepStrictEqual(mockRes.status.mock.calls[0].arguments, [200]);
    assert.deepStrictEqual(mockRes.send.mock.calls[0].arguments, [JSON.stringify(envelope, null, 2)]);
  });
});
