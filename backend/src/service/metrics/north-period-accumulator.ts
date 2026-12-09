import { DateTime } from 'luxon';

import type { NorthPeriodCounters } from '../../model/metrics-history.model';
import type { NorthMetricsEvents } from '../../north/north-connector';

/** What a North sent during a period of the metrics history (its connections are followed apart) */
export type NorthSendCounters = Omit<NorthPeriodCounters, 'disconnections' | 'connectedDuration'>;

type Counters = Omit<NorthSendCounters, 'deliveryDelayAverage'> & { deliveryDelayTotal: number };

const emptyCounters = (): Counters => ({
  runCount: 0,
  runDurationMax: null,
  contentsSent: 0,
  elementsSent: 0,
  bytesSent: 0,
  sendFailures: 0,
  contentsArchived: 0,
  deliveryDelayTotal: 0,
  deliveryDelayCount: 0,
  deliveryDelayMax: null
});

/**
 * Accumulates what a North sends for the metrics history, from its `run-end` events: shared by the North connectors and
 * the North side of the history queries.
 */
export default class NorthPeriodAccumulator {
  private counters: Counters = emptyCounters();

  runEnd(data: NorthMetricsEvents['run-end']): void {
    const counters = this.counters;
    counters.runCount += 1;
    counters.runDurationMax = Math.max(counters.runDurationMax ?? 0, data.lastRunDuration);
    if (data.action === 'errored') {
      counters.sendFailures += 1;
      return;
    }
    // Archived content was sent first
    counters.contentsSent += 1;
    counters.elementsSent += data.metadata.numberOfElement ?? 0;
    counters.bytesSent += data.metadata.contentSize;
    if (data.action === 'archived') counters.contentsArchived += 1;
    const createdAt = DateTime.fromISO(data.metadata.createdAt);
    if (createdAt.isValid) {
      const delay = Math.max(0, DateTime.now().toMillis() - createdAt.toMillis());
      counters.deliveryDelayTotal += delay;
      counters.deliveryDelayCount += 1;
      counters.deliveryDelayMax = Math.max(counters.deliveryDelayMax ?? 0, delay);
    }
  }

  /** Returns what was sent since the previous call, and starts counting again */
  take(): NorthSendCounters {
    const { deliveryDelayTotal, ...counters } = this.counters;
    this.counters = emptyCounters();
    return { ...counters, deliveryDelayAverage: counters.deliveryDelayCount > 0 ? deliveryDelayTotal / counters.deliveryDelayCount : null };
  }
}
