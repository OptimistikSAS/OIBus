import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { DateTime } from 'luxon';

import type { SouthItemSettings } from '../../shared/model/connector/south-settings.model';

import type DataStreamEngine from '../engine/data-stream-engine';
import type { ScanMode } from '../model/scan-mode.model';
import type { SouthConnectorItemEntity, SouthConnectorListEntity } from '../model/south-connector.model';
import type SouthCacheRepository from '../repository/cache/south-cache.repository';
import type ScanModeRepository from '../repository/config/scan-mode.repository';
import type SouthConnectorRepository from '../repository/config/south-connector.repository';
import LoggerMock from '../tests/__mocks__/service/logger/logger.mock';
import testData from '../tests/utils/test-data';
import { createMock, type Mocked } from '../tests/utils/test-utils';
import type JoiValidator from '../web-server/controllers/validators/joi.validator';
import { scanModeSchema } from '../web-server/controllers/validators/oibus-validation-schema';
import type OIAnalyticsMessageService from './oia/oianalytics-message.service';
import ScanModeService from './scan-mode.service';

describe('Scan Mode Service', () => {
  let validator: Mocked<JoiValidator>;
  let scanModeRepository: Mocked<ScanModeRepository>;
  let southConnectorRepository: Mocked<SouthConnectorRepository>;
  let southCacheRepository: Mocked<SouthCacheRepository>;
  let dataStreamEngine: Mocked<DataStreamEngine>;
  let oIAnalyticsMessageService: Mocked<OIAnalyticsMessageService>;
  let service: ScanModeService;

  beforeEach(() => {
    validator = createMock<JoiValidator>();
    scanModeRepository = createMock<ScanModeRepository>({ findAll: () => [], findUsages: () => [] });
    southConnectorRepository = createMock<SouthConnectorRepository>({ findAllSouth: () => [] });
    southCacheRepository = createMock<SouthCacheRepository>();
    dataStreamEngine = createMock<DataStreamEngine>({ logger: new LoggerMock() });
    oIAnalyticsMessageService = createMock<OIAnalyticsMessageService>();

    service = new ScanModeService(
      validator,
      scanModeRepository,
      southConnectorRepository,
      southCacheRepository,
      oIAnalyticsMessageService,
      dataStreamEngine
    );
  });

  afterEach(() => {
    mock.restoreAll();
  });

  it('findAll() should find all scan modes', () => {
    scanModeRepository.findAll.mock.mockImplementationOnce(() => testData.scanMode.list);

    const result = service.list();

    assert.strictEqual(scanModeRepository.findAll.mock.calls.length, 1);
    assert.deepStrictEqual(result, testData.scanMode.list);
  });

  it('findById() should find a scan mode by id', () => {
    scanModeRepository.findById.mock.mockImplementationOnce(() => testData.scanMode.list[0]);

    const result = service.findById(testData.scanMode.list[0].id);

    assert.deepStrictEqual(scanModeRepository.findById.mock.calls[0].arguments, [testData.scanMode.list[0].id]);
    assert.deepStrictEqual(result, testData.scanMode.list[0]);
  });

  it('findById() should throw not found', () => {
    scanModeRepository.findById.mock.mockImplementationOnce(() => null);

    assert.throws(() => service.findById(testData.scanMode.list[0].id), {
      message: `Scan mode "${testData.scanMode.list[0].id}" not found`
    });
    assert.deepStrictEqual(scanModeRepository.findById.mock.calls[0].arguments, [testData.scanMode.list[0].id]);
  });

  it('create() should create a scan mode', async () => {
    scanModeRepository.findAll.mock.mockImplementationOnce(() => []);
    scanModeRepository.create.mock.mockImplementationOnce(() => testData.scanMode.list[0]);

    const result = await service.create(testData.scanMode.command, 'userTest');

    assert.deepStrictEqual(validator.validate.mock.calls[0].arguments, [scanModeSchema, testData.scanMode.command]);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    assert.deepStrictEqual(result, testData.scanMode.list[0]);
    // The engine installs a shared cron for the new scan mode
    assert.deepStrictEqual(dataStreamEngine.createScanMode.mock.calls[0].arguments, [testData.scanMode.list[0]]);
  });

  it('create() should not create a scan mode with duplicate name', async () => {
    scanModeRepository.findAll.mock.mockImplementationOnce(() => [
      { ...testData.scanMode.list[0], id: 'existing-id', name: testData.scanMode.command.name } satisfies ScanMode
    ]);

    await assert.rejects(() => service.create(testData.scanMode.command, 'userTest'), {
      message: `Scan mode name "${testData.scanMode.command.name}" already exists`
    });
  });

  it('update() should update a scan mode', async () => {
    scanModeRepository.findById.mock.mockImplementationOnce(() => testData.scanMode.list[0], 0);
    scanModeRepository.findById.mock.mockImplementationOnce(() => testData.scanMode.list[1], 1);
    scanModeRepository.findAll.mock.mockImplementationOnce(() => testData.scanMode.list);

    await service.update(testData.scanMode.list[0].id, testData.scanMode.command, 'userTest');

    assert.deepStrictEqual(validator.validate.mock.calls[0].arguments, [scanModeSchema, testData.scanMode.command]);
    assert.deepStrictEqual(scanModeRepository.findById.mock.calls[0].arguments, [testData.scanMode.list[0].id]);
    assert.deepStrictEqual(scanModeRepository.findById.mock.calls[1].arguments, [testData.scanMode.list[0].id]);
    assert.strictEqual(scanModeRepository.findById.mock.calls.length, 2);
    assert.deepStrictEqual(scanModeRepository.update.mock.calls[0].arguments, [
      testData.scanMode.list[0].id,
      testData.scanMode.command,
      'userTest'
    ]);
    assert.deepStrictEqual(dataStreamEngine.updateScanMode.mock.calls[0].arguments, [testData.scanMode.list[1]]);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
  });

  it('update() should update a scan mode without changing the name', async () => {
    const command = JSON.parse(JSON.stringify(testData.scanMode.command));
    command.name = testData.scanMode.list[0].name;
    scanModeRepository.findById.mock.mockImplementationOnce(() => testData.scanMode.list[0], 0);
    scanModeRepository.findById.mock.mockImplementationOnce(() => testData.scanMode.list[1], 1);

    await service.update(testData.scanMode.list[0].id, command, 'userTest');

    assert.deepStrictEqual(scanModeRepository.update.mock.calls[0].arguments, [testData.scanMode.list[0].id, command, 'userTest']);
    assert.deepStrictEqual(dataStreamEngine.updateScanMode.mock.calls[0].arguments, [testData.scanMode.list[1]]);
    assert.strictEqual(scanModeRepository.findAll.mock.calls.length, 0);
  });

  it('update() should update a scan mode with a new unique name', async () => {
    const command = JSON.parse(JSON.stringify(testData.scanMode.command));
    command.name = 'Updated Scan Mode Name';
    scanModeRepository.findById.mock.mockImplementationOnce(() => testData.scanMode.list[0], 0);
    scanModeRepository.findById.mock.mockImplementationOnce(() => testData.scanMode.list[1], 1);
    scanModeRepository.findAll.mock.mockImplementationOnce(() => testData.scanMode.list);

    await service.update(testData.scanMode.list[0].id, command, 'userTest');

    assert.deepStrictEqual(scanModeRepository.update.mock.calls[0].arguments, [testData.scanMode.list[0].id, command, 'userTest']);
    assert.deepStrictEqual(dataStreamEngine.updateScanMode.mock.calls[0].arguments, [testData.scanMode.list[1]]);
  });

  it('update() should update a scan mode and not update engine', async () => {
    scanModeRepository.findById.mock.mockImplementationOnce(() => testData.scanMode.list[0], 0);
    scanModeRepository.findById.mock.mockImplementationOnce(() => testData.scanMode.list[0], 1);
    scanModeRepository.findAll.mock.mockImplementationOnce(() => testData.scanMode.list);

    await service.update(testData.scanMode.list[0].id, testData.scanMode.command, 'userTest');

    assert.deepStrictEqual(scanModeRepository.update.mock.calls[0].arguments, [
      testData.scanMode.list[0].id,
      testData.scanMode.command,
      'userTest'
    ]);
    assert.strictEqual(dataStreamEngine.updateScanMode.mock.calls.length, 0);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
  });

  it('update() should not update if the scan mode is not found', async () => {
    scanModeRepository.findById.mock.mockImplementationOnce(() => null);

    await assert.rejects(() => service.update(testData.scanMode.list[0].id, testData.scanMode.command, 'userTest'), {
      message: `Scan mode "${testData.scanMode.list[0].id}" not found`
    });

    assert.deepStrictEqual(scanModeRepository.findById.mock.calls[0].arguments, [testData.scanMode.list[0].id]);
    assert.strictEqual(scanModeRepository.update.mock.calls.length, 0);
    assert.strictEqual(dataStreamEngine.updateScanMode.mock.calls.length, 0);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 0);
  });

  it('update() should not update a scan mode with duplicate name', async () => {
    const command = JSON.parse(JSON.stringify(testData.scanMode.command));
    command.name = 'Duplicate Name';
    scanModeRepository.findById.mock.mockImplementationOnce(() => testData.scanMode.list[0]);
    scanModeRepository.findAll.mock.mockImplementationOnce(() => [
      { ...testData.scanMode.list[0], id: 'other-id', name: 'Duplicate Name' } satisfies ScanMode
    ]);

    await assert.rejects(() => service.update(testData.scanMode.list[0].id, command, 'userTest'), {
      message: `Scan mode name "Duplicate Name" already exists`
    });
  });

  it('delete() should delete a scan mode', async () => {
    scanModeRepository.findById.mock.mockImplementationOnce(() => testData.scanMode.list[0]);
    southConnectorRepository.findAllSouth.mock.mockImplementationOnce(() => [
      { ...testData.south.listed[0], id: 'south1' } satisfies SouthConnectorListEntity,
      { ...testData.south.listed[0], id: 'south2' } satisfies SouthConnectorListEntity
    ]);

    const mockItem: SouthConnectorItemEntity<SouthItemSettings> = {
      ...testData.south.list[0].items[0],
      id: 'item1',
      scanMode: { ...testData.scanMode.list[0], id: testData.scanMode.list[0].id }
    };
    southConnectorRepository.findAllItemsForSouth.mock.mockImplementation(() => [mockItem]);

    await service.delete(testData.scanMode.list[0].id, 'userTest');

    assert.deepStrictEqual(scanModeRepository.findById.mock.calls[0].arguments, [testData.scanMode.list[0].id]);
    assert.deepStrictEqual(scanModeRepository.delete.mock.calls[0].arguments, [testData.scanMode.list[0].id, 'userTest']);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 1);
    // The engine tears down the scan mode's shared cron
    assert.deepStrictEqual(dataStreamEngine.deleteScanMode.mock.calls[0].arguments, [testData.scanMode.list[0].id]);
  });

  it('delete() should not delete if the scan mode is not found', () => {
    scanModeRepository.findById.mock.mockImplementationOnce(() => null);

    assert.throws(() => service.delete(testData.scanMode.list[0].id, 'userTest'), {
      message: `Scan mode "${testData.scanMode.list[0].id}" not found`
    });

    assert.deepStrictEqual(scanModeRepository.findById.mock.calls[0].arguments, [testData.scanMode.list[0].id]);
    assert.strictEqual(scanModeRepository.delete.mock.calls.length, 0);
    assert.strictEqual(southCacheRepository.deleteItemsBySouth.mock.calls.length, 0);
    assert.strictEqual(oIAnalyticsMessageService.createFullConfigMessageIfNotPending.mock.calls.length, 0);
    assert.strictEqual(dataStreamEngine.deleteScanMode.mock.calls.length, 0);
  });

  it('delete() should not delete a scan mode in use', () => {
    scanModeRepository.findById.mock.mockImplementationOnce(() => testData.scanMode.list[0]);
    scanModeRepository.findUsages.mock.mockImplementationOnce(() => [
      { scanModeId: testData.scanMode.list[0].id, type: 'south', id: 'south1', name: 'South', purpose: 'items', count: 2 },
      { scanModeId: testData.scanMode.list[0].id, type: 'south', id: 'south1', name: 'South', purpose: 'groups', count: 1 },
      { scanModeId: testData.scanMode.list[0].id, type: 'north', id: 'north1', name: 'North', purpose: 'cache', count: 1 }
    ]);

    assert.throws(() => service.delete(testData.scanMode.list[0].id, 'userTest'), {
      message: `Scan mode "${testData.scanMode.list[0].name}" is used by south "South", north "North"`
    });
    assert.deepStrictEqual(scanModeRepository.findUsages.mock.calls[0].arguments, [testData.scanMode.list[0].id]);
    assert.strictEqual(scanModeRepository.delete.mock.calls.length, 0);
    assert.strictEqual(dataStreamEngine.deleteScanMode.mock.calls.length, 0);
  });

  it('findAllUsages() should list what uses the scan modes', () => {
    const usages = [{ scanModeId: 'scanModeId', type: 'north' as const, id: 'north1', name: 'North', purpose: 'cache' as const, count: 1 }];
    scanModeRepository.findAllUsages.mock.mockImplementationOnce(() => usages);

    assert.deepStrictEqual(service.findAllUsages(), usages);
  });

  it('findAllNextExecutions() should compute the next executions of the scan modes but the subscription one', t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2021-01-02T00:00:00.500Z') });
    scanModeRepository.findAll.mock.mockImplementationOnce(() => [
      { ...testData.scanMode.list[0], id: 'cron', type: 'cron', cron: '0 * * * * *', interval: null, activationWindow: null },
      {
        ...testData.scanMode.list[0],
        id: 'interval',
        type: 'interval',
        cron: '',
        interval: { value: 10, unit: 's' },
        activationWindow: null
      },
      { ...testData.scanMode.list[0], id: 'subscription', type: 'cron', cron: '', interval: null, activationWindow: null }
    ]);
    dataStreamEngine.getIntervalOrigin.mock.mockImplementation((id: string) =>
      id === 'interval' ? DateTime.fromISO('2021-01-01T23:59:55.000Z', { zone: 'utc' }) : null
    );

    assert.deepStrictEqual(service.findAllNextExecutions(2), [
      { scanModeId: 'cron', nextExecutions: ['2021-01-02T00:01:00.000Z', '2021-01-02T00:02:00.000Z'] },
      { scanModeId: 'interval', nextExecutions: ['2021-01-02T00:00:05.000Z', '2021-01-02T00:00:15.000Z'] }
    ]);
  });

  it('verifyCron() should verify cron expression of a scan mode', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2021-01-02T00:00:00.000Z') });
    // Use a real valid cron expression
    const result = await service.verifyCron({ cron: '* * * * * *' });

    assert.deepStrictEqual(result, {
      isValid: true,
      errorMessage: '',
      nextExecutions: ['2021-01-02T00:00:01.000Z', '2021-01-02T00:00:02.000Z', '2021-01-02T00:00:03.000Z'],
      humanReadableForm: 'Every second, every minute, every hour, every day'
    });
  });

  it('verifyCron() should return invalid result when cron is not valid', async () => {
    const result = await service.verifyCron({ cron: 'invalid-cron-expression' });

    assert.deepStrictEqual(result, {
      isValid: false,
      errorMessage: 'Cron Expression: Expression has only 1 part. At least 5 parts are required.',
      nextExecutions: [],
      humanReadableForm: ''
    });
  });
});
