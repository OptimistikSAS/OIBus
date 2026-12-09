import { setImmediate } from 'node:timers/promises';

import { DateTime } from 'luxon';

import type AuditRepository from '../repository/config/audit.repository';
import type EngineRepository from '../repository/config/engine.repository';
import type MetricsHistoryRepository from '../repository/metrics/metrics-history.repository';
import { loggerService } from './logger/logger.service';

const CLEAN_UP_INTERVAL = 3600 * 1000; // Every hour, matching CleanupService's cadence
/** Rows deleted from each table of the metrics history before letting other work run */
const METRICS_DELETE_CHUNK_SIZE = 5_000;

/**
 * Prunes, on an hourly interval, the audit log rows and the metrics history periods older than their configured
 * retention duration (in days). A `null`/`0`/negative retention duration means "keep forever" and disables pruning.
 */
export default class RetentionCleanupService {
  private readonly logger = loggerService.createChildLogger('internal', 'retention-cleanup');
  private cleanUpInterval: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopping = false;

  private readonly auditRepository: AuditRepository;
  private readonly metricsHistoryRepository: MetricsHistoryRepository;
  private readonly engineRepository: EngineRepository;

  constructor(auditRepository: AuditRepository, metricsHistoryRepository: MetricsHistoryRepository, engineRepository: EngineRepository) {
    this.auditRepository = auditRepository;
    this.metricsHistoryRepository = metricsHistoryRepository;
    this.engineRepository = engineRepository;
  }

  start(): Promise<void> {
    this.stopping = false;
    this.stopInterval();
    this.triggerCleanup();
    this.cleanUpInterval = setInterval(this.triggerCleanup.bind(this), CLEAN_UP_INTERVAL);
    return Promise.resolve();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.stopInterval();
    await this.running;
  }

  private stopInterval(): void {
    if (this.cleanUpInterval) {
      clearInterval(this.cleanUpInterval);
      this.cleanUpInterval = null;
    }
  }

  /** Starts a cleanup, unless the previous one is still pruning a large backlog */
  private triggerCleanup(): void {
    if (this.running) {
      return;
    }
    this.running = this.cleanup()
      .catch((error: unknown) => this.logger.error(`Could not prune the audit logs and metrics history: ${(error as Error).message}`))
      .finally(() => {
        this.running = null;
      });
  }

  async cleanup(): Promise<void> {
    const settings = this.engineRepository.get();
    if (!settings) {
      return;
    }
    const auditCutoff = this.cutoff(settings.auditRetentionDuration);
    if (auditCutoff) {
      this.auditRepository.deleteOlderThan(auditCutoff);
    }
    const metricsCutoff = this.cutoff(settings.metricsRetentionDuration);
    if (metricsCutoff) {
      // By chunks, letting the data flows run in between: lowering the retention may leave millions of rows to delete
      while (!this.stopping && this.metricsHistoryRepository.deleteOlderThan(metricsCutoff, METRICS_DELETE_CHUNK_SIZE) > 0) {
        await setImmediate();
      }
    }
  }

  private cutoff(retentionDays: number | null): string | null {
    if (!retentionDays || retentionDays <= 0) {
      return null;
    }
    return DateTime.now().minus({ days: retentionDays }).toUTC().toISO()!;
  }
}
