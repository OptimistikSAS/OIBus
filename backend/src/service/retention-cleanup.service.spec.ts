import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { DateTime } from 'luxon';

import type { EngineSettings } from '../model/engine.model';
import type AuditRepository from '../repository/config/audit.repository';
import type EngineRepository from '../repository/config/engine.repository';
import type MetricsHistoryRepository from '../repository/metrics/metrics-history.repository';
import testData from '../tests/utils/test-data';
import type { Mocked } from '../tests/utils/test-utils';
import { createMock, flushPromises } from '../tests/utils/test-utils';
import RetentionCleanupService from './retention-cleanup.service';

describe('RetentionCleanupService', () => {
  let service: RetentionCleanupService;
  let auditRepository: Mocked<AuditRepository>;
  let metricsHistoryRepository: Mocked<MetricsHistoryRepository>;
  let engineRepository: Mocked<EngineRepository>;

  const givenRetentions = (auditRetentionDuration: number | null, metricsRetentionDuration: number | null) =>
    engineRepository.get.mock.mockImplementation(
      () => ({ ...testData.engine.settings, auditRetentionDuration, metricsRetentionDuration }) as EngineSettings
    );

  beforeEach(() => {
    auditRepository = createMock<AuditRepository>();
    metricsHistoryRepository = createMock<MetricsHistoryRepository>({ deleteOlderThan: () => 0 });
    engineRepository = createMock<EngineRepository>();

    mock.timers.enable({ apis: ['Date', 'setInterval'], now: new Date(testData.constants.dates.FAKE_NOW).getTime() });

    service = new RetentionCleanupService(auditRepository, metricsHistoryRepository, engineRepository);
  });

  afterEach(async () => {
    await service.stop();
    mock.restoreAll();
    mock.timers.reset();
  });

  describe('cleanup()', () => {
    it('should do nothing when engine settings are missing', async () => {
      engineRepository.get.mock.mockImplementationOnce(() => null);

      await service.cleanup();

      assert.strictEqual(auditRepository.deleteOlderThan.mock.calls.length, 0);
      assert.strictEqual(metricsHistoryRepository.deleteOlderThan.mock.calls.length, 0);
    });

    for (const retention of [null, 0, -1]) {
      it(`should keep everything when the retention durations are ${retention}`, async () => {
        givenRetentions(retention, retention);

        await service.cleanup();

        assert.strictEqual(auditRepository.deleteOlderThan.mock.calls.length, 0);
        assert.strictEqual(metricsHistoryRepository.deleteOlderThan.mock.calls.length, 0);
      });
    }

    it('should prune audit logs older than the configured retention duration', async () => {
      givenRetentions(90, null);

      await service.cleanup();

      assert.deepStrictEqual(auditRepository.deleteOlderThan.mock.calls[0].arguments, [DateTime.now().minus({ days: 90 }).toUTC().toISO()]);
      assert.strictEqual(metricsHistoryRepository.deleteOlderThan.mock.calls.length, 0);
    });

    it('should prune the metrics history by chunks until nothing is left to delete', async () => {
      givenRetentions(null, 30);
      const deleted = [5_000, 1_200, 0];
      metricsHistoryRepository.deleteOlderThan.mock.mockImplementation(() => deleted.shift()!);

      await service.cleanup();

      assert.strictEqual(auditRepository.deleteOlderThan.mock.calls.length, 0);
      assert.strictEqual(metricsHistoryRepository.deleteOlderThan.mock.calls.length, 3);
      assert.deepStrictEqual(metricsHistoryRepository.deleteOlderThan.mock.calls[0].arguments, [
        DateTime.now().minus({ days: 30 }).toUTC().toISO(),
        5_000
      ]);
    });

    it('should stop pruning the metrics history when stopped', async () => {
      givenRetentions(null, 30);
      metricsHistoryRepository.deleteOlderThan.mock.mockImplementation(() => 5_000);

      const cleanup = service.cleanup();
      await service.stop();
      await cleanup;

      assert.strictEqual(metricsHistoryRepository.deleteOlderThan.mock.calls.length, 1);
    });
  });

  describe('start()/stop()', () => {
    it('should run cleanup immediately and on each interval tick', async () => {
      const cleanupSpy = mock.method(service, 'cleanup', async () => undefined);

      await service.start();
      assert.strictEqual(cleanupSpy.mock.calls.length, 1);
      await flushPromises();

      mock.timers.tick(3600 * 1000);
      assert.strictEqual(cleanupSpy.mock.calls.length, 2);
      await flushPromises();

      mock.timers.tick(3600 * 1000);
      assert.strictEqual(cleanupSpy.mock.calls.length, 3);
    });

    it('should not start a cleanup while the previous one is still running', async () => {
      let finish: () => void = () => undefined;
      const cleanupSpy = mock.method(service, 'cleanup', () => new Promise<void>(resolve => (finish = resolve)));

      await service.start();
      mock.timers.tick(3600 * 1000);
      assert.strictEqual(cleanupSpy.mock.calls.length, 1);

      finish();
      await flushPromises();
      mock.timers.tick(3600 * 1000);
      assert.strictEqual(cleanupSpy.mock.calls.length, 2);
      finish();
    });

    it('should log a cleanup failure', async () => {
      mock.method(service, 'cleanup', async () => {
        throw new Error('cleanup error');
      });
      const errorSpy = mock.method(service['logger'], 'error');

      await service.start();
      await flushPromises();

      assert.deepStrictEqual(errorSpy.mock.calls[0].arguments, ['Could not prune the audit logs and metrics history: cleanup error']);
    });

    it('should stop running cleanups when stopped, even twice', async () => {
      const cleanupSpy = mock.method(service, 'cleanup', async () => undefined);

      await service.start();
      await service.stop();
      await service.stop();
      mock.timers.tick(3600 * 1000);

      assert.strictEqual(cleanupSpy.mock.calls.length, 1);
    });

    it('should restart the interval cleanly when start() is called again', async () => {
      const cleanupSpy = mock.method(service, 'cleanup', async () => undefined);

      await service.start();
      await flushPromises();
      await service.start();
      await flushPromises();

      mock.timers.tick(3600 * 1000);
      // Only one interval should be active: 2 immediate runs (one per start()) + 1 tick
      assert.strictEqual(cleanupSpy.mock.calls.length, 3);
    });
  });
});
