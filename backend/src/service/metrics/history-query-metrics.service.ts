import { DateTime } from 'luxon';

import type { OIBusRecord } from '../../../shared/model/common/content.model';
import type { CacheMetadata, HistoryQueryItemStatus, HistoryQueryMetrics } from '../../../shared/model/domain/engine.model';

import type HistoryQuery from '../../engine/history-query';
import type { CacheQueueState } from '../../model/cache.service.model';
import type { CacheSize } from '../../model/engine.model';
import type { HistoryQueryPeriodCounters } from '../../model/metrics-history.model';
import type { Instant } from '../../model/types';
import type HistoryQueryMetricsRepository from '../../repository/metrics/history-query-metrics.repository';
import type { PersistedHistoryQueryMetrics } from '../../repository/metrics/history-query-metrics.repository';
import ConnectionTracker from './connection-tracker';
import { applyNorthCacheContentSize, applyNorthConnect, applyNorthRunEnd, applyNorthRunStart } from './north-metrics-accumulator';
import NorthPeriodAccumulator from './north-period-accumulator';

/**
 * Coalesce DB writes. Same rationale as south/north metrics services:
 * high-rate HA reads emit many metric events per second; we collapse them into
 * a single coalesced write per window. In-memory `_metrics` is always current.
 */
const METRICS_FLUSH_INTERVAL_MS = 1000;

const emptySouthCounters = () => ({ valuesRetrieved: 0, filesRetrieved: 0, newestValueTimestamp: null as Instant | null, running: false });

export default class HistoryQueryMetricsService {
  private metricsFlushTimer: NodeJS.Timeout | null = null;
  // Persisted fields only; the north current cache/error/archive sizes are added live in snapshot().
  private _metrics: PersistedHistoryQueryMetrics = {
    metricsStart: DateTime.now().toUTC().toISO()!,
    north: {
      contentSentSize: 0,
      contentCachedSize: 0,
      contentErroredSize: 0,
      contentArchivedSize: 0,
      lastContentSent: null,
      lastConnection: null,
      lastRunStart: null,
      lastRunDuration: null
    },
    south: {
      numberOfValuesRetrieved: 0,
      numberOfFilesRetrieved: 0,
      lastValueRetrieved: null,
      lastFileRetrieved: null,
      lastConnection: null,
      lastRunStart: null,
      lastRunDuration: null
    },
    historyMetrics: {
      running: false,
      intervalProgress: 0,
      currentIntervalStart: null,
      currentIntervalEnd: null,
      currentIntervalNumber: 0,
      numberOfIntervals: 0,
      itemsStatus: []
    }
  };

  // What happened since the metrics history last took the counters (see takePeriodCounters)
  private southCounters = emptySouthCounters();
  // Whether the South is querying the time range, from the events of this process only: the running flag of the metrics
  // is persisted, and stays true after a crash during a run
  private querying = false;
  private readonly northSends = new NorthPeriodAccumulator();
  private readonly southConnections = new ConnectionTracker();
  private readonly northConnections = new ConnectionTracker();

  private readonly historyQuery: HistoryQuery;
  private readonly historyQueryMetricsRepository: HistoryQueryMetricsRepository;

  constructor(historyQuery: HistoryQuery, historyQueryMetricsRepository: HistoryQueryMetricsRepository) {
    this.historyQuery = historyQuery;
    this.historyQueryMetricsRepository = historyQueryMetricsRepository;
    this.initMetrics();
    this.historyQuery.metricsEvent.on('north-connect', this.onNorthConnect);
    this.historyQuery.metricsEvent.on('north-disconnect', this.onNorthDisconnect);
    this.historyQuery.metricsEvent.on('north-run-start', this.onNorthRunStart);
    this.historyQuery.metricsEvent.on('north-run-end', this.onNorthRunEnd);
    this.historyQuery.metricsEvent.on('north-cache-size', this.onNorthCacheSize);
    this.historyQuery.metricsEvent.on('north-cache-content-size', this.onNorthCacheContentSize);

    this.historyQuery.metricsEvent.on('south-connect', this.onSouthConnect);
    this.historyQuery.metricsEvent.on('south-disconnect', this.onSouthDisconnect);
    this.historyQuery.metricsEvent.on('south-run-start', this.onSouthRunStart);
    this.historyQuery.metricsEvent.on('south-run-end', this.onSouthRunEnd);
    this.historyQuery.metricsEvent.on('south-history-query-start', this.onSouthHistoryQueryStart);
    this.historyQuery.metricsEvent.on('south-history-query-interval', this.onSouthHistoryQueryInterval);
    this.historyQuery.metricsEvent.on('south-history-query-item', this.onSouthHistoryQueryItem);
    this.historyQuery.metricsEvent.on('south-history-query-stop', this.onSouthHistoryQueryStop);
    this.historyQuery.metricsEvent.on('south-add-values', this.onSouthAddValues);
    this.historyQuery.metricsEvent.on('south-add-file', this.onSouthAddFile);
  }

  private onNorthConnect = (data: { lastConnection: Instant }) => {
    applyNorthConnect(this._metrics.north, data);
    this.northConnections.connected();
    this.updateMetrics();
  };

  private onNorthDisconnect = (data: { expected: boolean }) => {
    this.northConnections.disconnected(data.expected);
  };

  private onNorthRunStart = (data: { lastRunStart: Instant }) => {
    applyNorthRunStart(this._metrics.north, data);
    this.updateMetrics();
  };

  private onNorthRunEnd = (data: { lastRunDuration: number; metadata: CacheMetadata; action: 'sent' | 'errored' | 'archived' }) => {
    applyNorthRunEnd(this._metrics.north, data);
    this.northSends.runEnd(data);
    this.updateMetrics();
  };

  private onNorthCacheSize = () => {
    // Current sizes are read live from the cache service at serialization time
    // (see snapshot()); this listener only triggers a debounced flush so the
    // persisted row reflects a cache-size change promptly.
    this.updateMetrics();
  };

  private onNorthCacheContentSize = (cachedSize: number) => {
    applyNorthCacheContentSize(this._metrics.north, cachedSize);
    this.updateMetrics();
  };

  private onSouthConnect = (data: { lastConnection: Instant }) => {
    this._metrics.south.lastConnection = data.lastConnection;
    this.southConnections.connected();
    this.updateMetrics();
  };

  private onSouthDisconnect = (data: { expected: boolean }) => {
    this.southConnections.disconnected(data.expected);
  };

  private onSouthRunStart = (data: { lastRunStart: Instant }) => {
    this._metrics.south.lastRunStart = data.lastRunStart;
    this.updateMetrics();
  };

  private onSouthRunEnd = (data: { lastRunDuration: number }) => {
    this._metrics.south.lastRunDuration = data.lastRunDuration;
    this.updateMetrics();
  };

  private onSouthHistoryQueryStart = (data: { running: boolean }) => {
    this._metrics.historyMetrics.running = data.running;
    this.querying = data.running;
    this.southCounters.running ||= data.running;
    this.updateMetrics();
  };

  private onSouthHistoryQueryInterval = (data: {
    running: boolean;
    intervalProgress: number;
    currentIntervalStart: Instant;
    currentIntervalEnd: Instant;
    currentIntervalNumber: number;
    numberOfIntervals: number;
    itemName?: string;
    currentItemNumber?: number;
    numberOfItems?: number;
    itemIntervalProgress?: number;
    itemIntervalNumber?: number;
    itemNumberOfIntervals?: number;
  }) => {
    this._metrics.historyMetrics.running = data.running;
    this._metrics.historyMetrics.intervalProgress = data.intervalProgress;
    this._metrics.historyMetrics.currentIntervalStart = data.currentIntervalStart;
    this._metrics.historyMetrics.currentIntervalEnd = data.currentIntervalEnd;
    this._metrics.historyMetrics.currentIntervalNumber = data.currentIntervalNumber;
    this._metrics.historyMetrics.numberOfIntervals = data.numberOfIntervals;
    this._metrics.historyMetrics.itemName = data.itemName;
    this._metrics.historyMetrics.currentItemNumber = data.currentItemNumber;
    this._metrics.historyMetrics.numberOfItems = data.numberOfItems;
    this._metrics.historyMetrics.itemIntervalProgress = data.itemIntervalProgress;
    this._metrics.historyMetrics.itemIntervalNumber = data.itemIntervalNumber;
    this._metrics.historyMetrics.itemNumberOfIntervals = data.itemNumberOfIntervals;
    this.updateMetrics();
  };

  private onSouthHistoryQueryItem = (data: {
    itemName: string;
    currentItemNumber: number;
    numberOfItems: number;
    itemsStatus: Array<HistoryQueryItemStatus>;
  }) => {
    this._metrics.historyMetrics.itemName = data.itemName;
    this._metrics.historyMetrics.currentItemNumber = data.currentItemNumber;
    this._metrics.historyMetrics.numberOfItems = data.numberOfItems;
    this._metrics.historyMetrics.itemsStatus = data.itemsStatus;
    this.updateMetrics();
  };

  private onSouthHistoryQueryStop = (data: { running: boolean }) => {
    this._metrics.historyMetrics.running = data.running;
    this.querying = data.running;
    this.updateMetrics();
  };

  private onSouthAddValues = (data: {
    numberOfValuesRetrieved: number;
    lastValueRetrieved: OIBusRecord | null;
    newestValueTimestamp: Instant | null;
  }) => {
    this._metrics.south.numberOfValuesRetrieved += data.numberOfValuesRetrieved;
    this.southCounters.valuesRetrieved += data.numberOfValuesRetrieved;
    const newest = this.southCounters.newestValueTimestamp;
    if (data.newestValueTimestamp && (!newest || data.newestValueTimestamp > newest)) {
      this.southCounters.newestValueTimestamp = data.newestValueTimestamp;
    }
    this._metrics.south.lastValueRetrieved = data.lastValueRetrieved;
    this.updateMetrics();
  };

  private onSouthAddFile = (data: { lastFileRetrieved: string }) => {
    this._metrics.south.numberOfFilesRetrieved += 1;
    this.southCounters.filesRetrieved += 1;
    this._metrics.south.lastFileRetrieved = data.lastFileRetrieved;
    this.updateMetrics();
  };

  /**
   * The metrics as exposed/persisted: cumulative counters from `_metrics`, with the
   * north's current cache/error/archive sizes pulled live from the cache service (the
   * authoritative source) so the gauges can never drift or go stale.
   */
  private snapshot(): HistoryQueryMetrics {
    const { cache, error, archive } = this.historyQuery.getNorthCacheSizes();
    return {
      ...this._metrics,
      north: { ...this._metrics.north, currentCacheSize: cache, currentErrorSize: error, currentArchiveSize: archive }
    };
  }

  initMetrics(): void {
    this.historyQueryMetricsRepository.initMetrics(this.historyQuery.historyQueryConfiguration.id);
    this._metrics = this.historyQueryMetricsRepository.getMetrics(this.historyQuery.historyQueryConfiguration.id)!;
  }

  /** Debounced flush. See METRICS_FLUSH_INTERVAL_MS. */
  updateMetrics(): void {
    if (this.metricsFlushTimer) return;
    this.metricsFlushTimer = setTimeout(() => {
      this.metricsFlushTimer = null;
      this.flushMetrics();
    }, METRICS_FLUSH_INTERVAL_MS);
  }

  private flushMetrics(): void {
    // Persist only the persisted fields; the live cache sizes are added when the metrics are read (snapshot()).
    this.historyQueryMetricsRepository.updateMetrics(this.historyQuery.historyQueryConfiguration.id, this._metrics);
  }

  resetMetrics(): void {
    // Cancel any pending flush — the row is about to be removed and re-init'd.
    if (this.metricsFlushTimer) {
      clearTimeout(this.metricsFlushTimer);
      this.metricsFlushTimer = null;
    }
    this.historyQueryMetricsRepository.removeMetrics(this.historyQuery.historyQueryConfiguration.id);
    this.initMetrics();
  }

  destroy(): void {
    this.historyQuery.metricsEvent.off('north-connect', this.onNorthConnect);
    this.historyQuery.metricsEvent.off('north-disconnect', this.onNorthDisconnect);
    this.historyQuery.metricsEvent.off('north-run-start', this.onNorthRunStart);
    this.historyQuery.metricsEvent.off('north-run-end', this.onNorthRunEnd);
    this.historyQuery.metricsEvent.off('north-cache-size', this.onNorthCacheSize);
    this.historyQuery.metricsEvent.off('north-cache-content-size', this.onNorthCacheContentSize);

    this.historyQuery.metricsEvent.off('south-connect', this.onSouthConnect);
    this.historyQuery.metricsEvent.off('south-disconnect', this.onSouthDisconnect);
    this.historyQuery.metricsEvent.off('south-run-start', this.onSouthRunStart);
    this.historyQuery.metricsEvent.off('south-run-end', this.onSouthRunEnd);
    this.historyQuery.metricsEvent.off('south-history-query-start', this.onSouthHistoryQueryStart);
    this.historyQuery.metricsEvent.off('south-history-query-interval', this.onSouthHistoryQueryInterval);
    this.historyQuery.metricsEvent.off('south-history-query-item', this.onSouthHistoryQueryItem);
    this.historyQuery.metricsEvent.off('south-history-query-stop', this.onSouthHistoryQueryStop);
    this.historyQuery.metricsEvent.off('south-add-values', this.onSouthAddValues);
    this.historyQuery.metricsEvent.off('south-add-file', this.onSouthAddFile);
    // Drain any pending flush so the last seen metrics aren't lost on shutdown.
    if (this.metricsFlushTimer) {
      clearTimeout(this.metricsFlushTimer);
      this.metricsFlushTimer = null;
      this.flushMetrics();
    }
  }

  get metrics(): HistoryQueryMetrics {
    return this.snapshot();
  }

  /**
   * Returns what happened since the previous call and starts counting again, for the metrics history. Unlike the
   * metrics, these counters are not reset by resetMetrics().
   */
  takePeriodCounters(): HistoryQueryPeriodCounters {
    const { running, ...south } = this.southCounters;
    this.southCounters = emptySouthCounters();
    const { runCount, runDurationMax, ...sends } = this.northSends.take();
    const history = this._metrics.historyMetrics;
    return {
      // Querying at some point of the period: when it ends, or when it started during it
      running: running || this.querying,
      progress: history.numberOfIntervals > 0 ? history.intervalProgress : null,
      ...south,
      southDisconnections: this.southConnections.take().disconnections,
      northDisconnections: this.northConnections.take().disconnections,
      northRunCount: runCount,
      northRunDurationMax: runDurationMax,
      ...sends
    };
  }

  /** The number of contents waiting in the north cache to be sent, and the creation time of the oldest one */
  getNorthCacheQueue(): CacheQueueState {
    return this.historyQuery.getNorthCacheQueue();
  }

  /** The current size (in bytes) of the north cache, error and archive folders */
  getNorthCacheSizes(): CacheSize {
    return this.historyQuery.getNorthCacheSizes();
  }
}
