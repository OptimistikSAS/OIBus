import { DateTime } from 'luxon';

import { Instant } from '../../../shared/model/common/types';
import { NorthSettings } from '../../../shared/model/connector/north-settings.model';
import { CacheMetadata, NorthConnectorMetrics } from '../../../shared/model/domain/engine.model';

import { CacheSize } from '../../model/engine.model';
import { NorthPeriodCounters } from '../../model/metrics-history.model';
import NorthConnector from '../../north/north-connector';
import NorthConnectorMetricsRepository, {
  PersistedNorthConnectorMetrics
} from '../../repository/metrics/north-connector-metrics.repository';
import ConnectionTracker from './connection-tracker';
import { applyNorthCacheContentSize, applyNorthConnect, applyNorthRunEnd, applyNorthRunStart } from './north-metrics-accumulator';

const METRICS_FLUSH_INTERVAL_MS = 1000;

type NorthEventCounters = Omit<NorthPeriodCounters, 'deliveryDelayAverage' | 'disconnections' | 'connectedDuration'> & {
  deliveryDelayTotal: number;
};

const emptyPeriodCounters = (): NorthEventCounters => ({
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

export default class NorthConnectorMetricsService {
  private metricsFlushTimer: NodeJS.Timeout | null = null;

  // Persisted fields only; the current cache/error/archive sizes are added live in snapshot().
  private _metrics: PersistedNorthConnectorMetrics = {
    metricsStart: DateTime.now().toUTC().toISO() as Instant,
    contentSentSize: 0,
    contentCachedSize: 0,
    contentErroredSize: 0,
    contentArchivedSize: 0,
    lastConnection: null,
    lastContentSent: null,
    lastRunStart: null,
    lastRunDuration: null
  };

  // What happened since the metrics history last took the counters (see takePeriodCounters)
  private _periodCounters: NorthEventCounters = emptyPeriodCounters();
  private readonly connections = new ConnectionTracker();

  constructor(
    private readonly northConnector: NorthConnector<NorthSettings>,
    private readonly northConnectorMetricsRepository: NorthConnectorMetricsRepository
  ) {
    this.initMetrics();
    this.northConnector.metricsEvent.on('cache-size', this.onCacheSize);
    this.northConnector.metricsEvent.on('cache-content-size', this.onCacheContentSize);
    this.northConnector.metricsEvent.on('connect', this.onConnect);
    this.northConnector.metricsEvent.on('disconnect', this.onDisconnect);
    this.northConnector.metricsEvent.on('run-start', this.onRunStart);
    this.northConnector.metricsEvent.on('run-end', this.onRunEnd);
  }

  private onCacheSize = () => {
    // Current sizes are read live from the cache service at serialization time
    // (see snapshot()); this listener only triggers a debounced flush so the
    // persisted row reflects a cache-size change promptly.
    this.updateMetrics();
  };

  private onCacheContentSize = (cachedSize: number) => {
    applyNorthCacheContentSize(this._metrics, cachedSize);
    this.updateMetrics();
  };

  private onConnect = (data: { lastConnection: Instant }) => {
    applyNorthConnect(this._metrics, data);
    this.connections.connected();
    this.updateMetrics();
  };

  private onDisconnect = (data: { expected: boolean }) => {
    this.connections.disconnected(data.expected);
  };

  private onRunStart = (data: { lastRunStart: Instant }) => {
    applyNorthRunStart(this._metrics, data);
    this.updateMetrics();
  };

  private onRunEnd = (data: { lastRunDuration: number; metadata: CacheMetadata; action: 'sent' | 'errored' | 'archived' }) => {
    applyNorthRunEnd(this._metrics, data);
    const counters = this._periodCounters;
    counters.runCount += 1;
    counters.runDurationMax = Math.max(counters.runDurationMax ?? 0, data.lastRunDuration);
    if (data.action === 'errored') {
      counters.sendFailures += 1;
    } else {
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
    this.updateMetrics();
  };

  /**
   * The metrics as exposed/persisted: cumulative counters from `_metrics`, with the
   * current cache/error/archive sizes pulled live from the cache service (the
   * authoritative source) so the gauges can never drift or go stale.
   */
  private snapshot(): NorthConnectorMetrics {
    const { cache, error, archive } = this.northConnector.getCacheSizes();
    return { ...this._metrics, currentCacheSize: cache, currentErrorSize: error, currentArchiveSize: archive };
  }

  initMetrics(): void {
    this.northConnectorMetricsRepository.initMetrics(this.northConnector.connectorConfiguration.id);
    this._metrics = this.northConnectorMetricsRepository.getMetrics(this.northConnector.connectorConfiguration.id)!;
  }

  /** The DB write is debounced; the in-memory metrics stay current. */
  updateMetrics(): void {
    if (this.metricsFlushTimer) return;
    this.metricsFlushTimer = setTimeout(() => {
      this.metricsFlushTimer = null;
      this.flushMetrics();
    }, METRICS_FLUSH_INTERVAL_MS);
  }

  private flushMetrics(): void {
    // Persist only the persisted fields; the live cache sizes are added when the metrics are read (snapshot()).
    this.northConnectorMetricsRepository.updateMetrics(this.northConnector.connectorConfiguration.id, this._metrics);
  }

  resetMetrics(): void {
    // Cancel any pending debounced flush — the metrics row is about to be
    // removed and re-initialised, so a stale flush would be wasted work.
    if (this.metricsFlushTimer) {
      clearTimeout(this.metricsFlushTimer);
      this.metricsFlushTimer = null;
    }
    this.northConnectorMetricsRepository.removeMetrics(this.northConnector.connectorConfiguration.id);
    this.initMetrics();
  }

  destroy(): void {
    this.northConnector.metricsEvent.off('cache-size', this.onCacheSize);
    this.northConnector.metricsEvent.off('cache-content-size', this.onCacheContentSize);
    this.northConnector.metricsEvent.off('connect', this.onConnect);
    this.northConnector.metricsEvent.off('disconnect', this.onDisconnect);
    this.northConnector.metricsEvent.off('run-start', this.onRunStart);
    this.northConnector.metricsEvent.off('run-end', this.onRunEnd);
    // Drain any pending flush so the last seen metrics aren't lost on shutdown.
    if (this.metricsFlushTimer) {
      clearTimeout(this.metricsFlushTimer);
      this.metricsFlushTimer = null;
      this.flushMetrics();
    }
  }

  get metrics(): NorthConnectorMetrics {
    return this.snapshot();
  }

  /**
   * Returns what happened since the previous call and starts counting again, for the metrics history. Unlike the
   * metrics, these counters are not reset by resetMetrics().
   */
  takePeriodCounters(): NorthPeriodCounters {
    const { deliveryDelayTotal, ...counters } = this._periodCounters;
    this._periodCounters = emptyPeriodCounters();
    return {
      ...counters,
      deliveryDelayAverage: counters.deliveryDelayCount > 0 ? deliveryDelayTotal / counters.deliveryDelayCount : null,
      ...this.connections.take()
    };
  }

  /** The number of contents waiting in the cache to be sent, and the creation time of the oldest one */
  getCacheQueue(): { contents: number; oldestCreatedAt: Instant | null } {
    return this.northConnector.getCacheQueue();
  }

  /** The current size (in bytes) of the cache, error and archive folders */
  getCacheSizes(): CacheSize {
    return this.northConnector.getCacheSizes();
  }
}
