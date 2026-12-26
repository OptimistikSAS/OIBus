import assert from 'node:assert/strict';
import type { PathLike } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { DateTime } from 'luxon';

import type { NorthSettings } from '../../../shared/model/connector/north-settings.model';
import type { SouthItemSettings, SouthSettings } from '../../../shared/model/connector/south-settings.model';

import type DataStreamEngine from '../../engine/data-stream-engine';
import type { HistoryQueryEntity } from '../../model/histor-query.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type HistoryQueryRepository from '../../repository/config/history-query.repository';
import type NorthConnectorRepository from '../../repository/config/north-connector.repository';
import type OIAnalyticsCommandRepository from '../../repository/config/oianalytics-command.repository';
import type OIAnalyticsMessageRepository from '../../repository/config/oianalytics-message.repository';
import type SouthConnectorRepository from '../../repository/config/south-connector.repository';
import LoggerMock from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import type { Mocked } from '../../tests/utils/test-utils';
import { createMock } from '../../tests/utils/test-utils';
import CleanupService from './cleanup.service';

describe('CleanupService', () => {
  let service: CleanupService;
  let logger: LoggerMock;
  let anotherLogger: LoggerMock;
  let northConnectorRepository: Mocked<NorthConnectorRepository>;
  let southConnectorRepository: Mocked<SouthConnectorRepository>;
  let historyQueryRepository: Mocked<HistoryQueryRepository>;
  let oianalyticsMessageRepository: Mocked<OIAnalyticsMessageRepository>;
  let oianalyticsCommandRepository: Mocked<OIAnalyticsCommandRepository>;
  let engine: Mocked<DataStreamEngine>;

  /** Replaces the cleanup steps run by `cleanup()` by mocks. */
  const mockCleanupSteps = () => {
    const steps = {
      cleanOrphans: mock.fn(async () => undefined),
      cleanNorthConnectors: mock.fn(async () => undefined),
      cleanHistoryQueries: mock.fn(async () => undefined),
      cleanOIAnalyticsData: mock.fn()
    };
    Object.assign(service, steps);
    return steps;
  };

  beforeEach(() => {
    logger = new LoggerMock();
    anotherLogger = new LoggerMock();
    northConnectorRepository = createMock<NorthConnectorRepository>();
    southConnectorRepository = createMock<SouthConnectorRepository>();
    historyQueryRepository = createMock<HistoryQueryRepository>();
    oianalyticsMessageRepository = createMock<OIAnalyticsMessageRepository>();
    oianalyticsCommandRepository = createMock<OIAnalyticsCommandRepository>();
    engine = createMock<DataStreamEngine>({ logger: new LoggerMock() });

    mock.timers.enable({ apis: ['Date', 'setInterval'], now: new Date(testData.constants.dates.FAKE_NOW).getTime() });

    service = new CleanupService(
      logger,
      'baseFolder',
      historyQueryRepository,
      northConnectorRepository,
      southConnectorRepository,
      oianalyticsMessageRepository,
      oianalyticsCommandRepository,
      engine
    );
  });

  afterEach(() => {
    mock.restoreAll();
    mock.timers.reset();
  });

  it('should start and schedule cleanup', async () => {
    const clearIntervalSpy = mock.method(global, 'clearInterval', mock.fn());
    const steps = mockCleanupSteps();

    await service.start();

    assert.strictEqual(steps.cleanOrphans.mock.calls.length, 1);

    // Verify setInterval was called with 3600s interval by ticking the clock
    mock.timers.tick(3600 * 1000);
    assert.strictEqual(steps.cleanOrphans.mock.calls.length, 2);

    service.stop();
    assert.strictEqual(clearIntervalSpy.mock.calls.length, 1);
  });

  it('should run full cleanup process', async () => {
    const steps = mockCleanupSteps();

    await service.cleanup();

    assert.deepStrictEqual(logger.debug.mock.calls[0].arguments, ['Cleaning up data folder...']);
    assert.strictEqual(steps.cleanOrphans.mock.calls.length, 1);
    assert.strictEqual(steps.cleanNorthConnectors.mock.calls.length, 1);
    assert.strictEqual(steps.cleanHistoryQueries.mock.calls.length, 1);
    assert.strictEqual(steps.cleanOIAnalyticsData.mock.calls.length, 1);
  });

  describe('cleanOrphans', () => {
    it('should remove orphan folders in all main directories', async () => {
      mock.method(fs, 'readdir', async (p: unknown) => {
        const pathStr = String(p);
        if (pathStr.includes('cache')) return ['south-1', 'south-2', 'random.db', 'random.db-shm', 'random.db-wal'];
        if (pathStr.includes('error')) return ['north-1', 'north-2'];
        if (pathStr.includes('archive')) return ['history-1', 'history-2'];
        return [];
      });

      const rm = mock.method(fs, 'rm', async (_path: PathLike) => {
        if (rm.mock.callCount() === 0) throw new Error('rm error');
      });

      southConnectorRepository.findSouthById.mock.mockImplementation((id: string) => (id === '1' ? testData.south.list[0] : null));
      northConnectorRepository.findNorthById.mock.mockImplementation((id: string) => (id === '1' ? testData.north.list[0] : null));
      historyQueryRepository.findHistoryById.mock.mockImplementation((id: string) => (id === '1' ? testData.historyQueries.list[0] : null));

      await service['cleanOrphans']();

      const rmCalls = rm.mock.calls.map(c => c.arguments[0]);

      assert.ok(rmCalls.includes(path.resolve('baseFolder', 'cache', 'south-2')));
      assert.ok(rmCalls.includes(path.resolve('baseFolder', 'error', 'north-2')));
      assert.ok(rmCalls.includes(path.resolve('baseFolder', 'archive', 'history-2')));

      assert.ok(!rmCalls.includes(path.resolve('baseFolder', 'cache', 'south-1')));
      assert.ok(!rmCalls.includes(path.resolve('baseFolder', 'error', 'north-1')));
      assert.ok(!rmCalls.includes(path.resolve('baseFolder', 'archive', 'history-1')));

      assert.strictEqual(logger.error.mock.calls.length, 1);
      assert.ok(
        (logger.error.mock.calls[0].arguments[0] as string).includes(
          `Could not remove orphan "${path.resolve('baseFolder', 'cache', 'south-2')}": rm error`
        )
      );
    });

    it('should manage other folders gracefully', async () => {
      mock.method(fs, 'readdir', async (p: unknown) => {
        const pathStr = String(p);
        if (pathStr.includes('cache')) return ['south-1', 'south-2', 'random.db', 'other_folder', 'other_folder-withId'];
        if (pathStr.includes('error')) return ['north-1', 'north-2', 'other_folder', 'other_folder-withId'];
        if (pathStr.includes('archive')) return ['history-1', 'history-2', 'other_folder', 'other_folder-withId'];
        return [];
      });
      mock.method(fs, 'rm', async () => undefined);

      await assert.doesNotReject(() => service['cleanOrphans']());
    });

    it('should handle fs errors gracefully', async () => {
      mock.method(fs, 'readdir', async () => {
        throw new Error('Read Error');
      });

      await assert.doesNotReject(() => service['cleanOrphans']());
    });

    it('should handle removal errors gracefully', async () => {
      mock.method(fs, 'readdir', async (p: unknown) => {
        if (String(p).includes('cache')) return ['south-2'];
        return [];
      });
      southConnectorRepository.findSouthById.mock.mockImplementation(() => null);
      const rm = mock.method(fs, 'rm', async (_path: PathLike) => {
        throw new Error('Remove Error');
      });

      await service['cleanOrphans']();

      assert.ok(rm.mock.calls.some(c => String(c.arguments[0]).includes('south-2')));
      assert.ok(logger.error.mock.calls.some(c => String(c.arguments[0]).includes('Could not remove orphan')));
    });
  });

  describe('cleanNorthConnectors (Retention Policy)', () => {
    const northWithRetention = (errorRetention: number, archiveRetention: number): NorthConnectorEntity<NorthSettings> => ({
      ...testData.north.list[0],
      id: 'n1',
      caching: {
        ...testData.north.list[0].caching,
        error: { ...testData.north.list[0].caching.error, retentionDuration: errorRetention },
        archive: { ...testData.north.list[0].caching.archive, retentionDuration: archiveRetention }
      }
    });

    it('should remove the expired content of each north', async () => {
      northConnectorRepository.findAllNorthFull.mock.mockImplementation(() => [northWithRetention(1, 5)]);

      await service['cleanNorthConnectors']();

      assert.deepStrictEqual(engine.removeExpiredCacheContent.mock.calls[0].arguments, ['north', 'n1', 1, 5]);
    });

    it('should skip a north whose content is kept forever', async () => {
      northConnectorRepository.findAllNorthFull.mock.mockImplementation(() => [northWithRetention(0, 0)]);

      await service['cleanNorthConnectors']();

      assert.strictEqual(engine.removeExpiredCacheContent.mock.calls.length, 0);
    });

    it('should log a north whose expired content cannot be removed, and go on', async () => {
      northConnectorRepository.findAllNorthFull.mock.mockImplementation(() => [
        northWithRetention(1, 0),
        { ...northWithRetention(1, 0), id: 'n2' }
      ]);
      engine.removeExpiredCacheContent.mock.mockImplementationOnce(async () => {
        throw new Error('north not found');
      });

      await service['cleanNorthConnectors']();

      assert.strictEqual(engine.removeExpiredCacheContent.mock.calls.length, 2);
      assert.deepStrictEqual(logger.error.mock.calls[0].arguments, [
        'Could not remove the expired cache content of north "n1": north not found'
      ]);
    });
  });

  describe('cleanHistoryQueries (Retention Policy)', () => {
    it('should remove the expired content of each history query', async () => {
      const history: HistoryQueryEntity<SouthSettings, NorthSettings, SouthItemSettings> = {
        ...testData.historyQueries.list[0],
        id: 'h1',
        caching: {
          ...testData.historyQueries.list[0].caching,
          error: { ...testData.historyQueries.list[0].caching.error, retentionDuration: 24 },
          archive: { ...testData.historyQueries.list[0].caching.archive, retentionDuration: 0 }
        }
      };
      historyQueryRepository.findAllHistoriesFull.mock.mockImplementation(() => [history]);

      await service['cleanHistoryQueries']();

      assert.deepStrictEqual(engine.removeExpiredCacheContent.mock.calls[0].arguments, ['history', 'h1', 24, 0]);
    });
  });

  describe('cleanOIAnalyticsData', () => {
    it('should delete old messages and old acknowledged commands', () => {
      const messages = [
        { ...testData.oIAnalytics.messages.oIBusList[0], id: 'm1' },
        { ...testData.oIAnalytics.messages.oIBusList[0], id: 'm2' }
      ];
      const commands = [{ ...testData.oIAnalytics.commands.oIBusList[0], id: 'c1' }];

      oianalyticsMessageRepository.list.mock.mockImplementation(() => messages);
      oianalyticsCommandRepository.list.mock.mockImplementation(() => commands);

      service['cleanOIAnalyticsData']();

      const expectedEnd = DateTime.fromISO(testData.constants.dates.FAKE_NOW).minus({ days: 7 }).toUTC().toISO();

      assert.deepStrictEqual(oianalyticsMessageRepository.list.mock.calls[0].arguments, [
        {
          types: [],
          status: ['ERRORED', 'COMPLETED'],
          start: undefined,
          end: expectedEnd
        }
      ]);
      assert.ok(oianalyticsMessageRepository.delete.mock.calls.some(c => c.arguments[0] === 'm1'));
      assert.ok(oianalyticsMessageRepository.delete.mock.calls.some(c => c.arguments[0] === 'm2'));

      assert.deepStrictEqual(oianalyticsCommandRepository.list.mock.calls[0].arguments, [
        {
          types: [],
          status: ['ERRORED', 'COMPLETED', 'CANCELLED', 'DELETED'],
          start: undefined,
          ack: true,
          end: expectedEnd
        }
      ]);
      assert.ok(oianalyticsCommandRepository.delete.mock.calls.some(c => c.arguments[0] === 'c1'));
    });
  });

  it('should use another logger', async () => {
    service.setLogger(anotherLogger);
    mockCleanupSteps();
    await service.cleanup();
    assert.ok(anotherLogger.debug.mock.calls.length > 0);
  });
});
