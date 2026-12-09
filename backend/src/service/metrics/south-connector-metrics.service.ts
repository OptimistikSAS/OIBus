import { DateTime } from 'luxon';

import type { OIBusRecord } from '../../../shared/model/common/content.model';
import type { Instant } from '../../../shared/model/common/types';
import type { SouthItemSettings, SouthSettings } from '../../../shared/model/connector/south-settings.model';
import type { SouthConnectorMetrics } from '../../../shared/model/domain/engine.model';

import type { SouthPeriodCounters } from '../../model/metrics-history.model';
import type SouthConnectorMetricsRepository from '../../repository/metrics/south-connector-metrics.repository';
import type SouthConnector from '../../south/south-connector';
import ConnectionTracker from './connection-tracker';

/**
 * Coalesce DB writes for metrics updates. With a high-rate South (MQTT msg
 * after-flush, OPC UA HA continuation reads), every event used to trigger a
 * synchronous SQLite UPDATE; the in-memory metrics stay live (and are what
 * the web UI polls), while the persisted copy is flushed at most once per interval.
 */
const METRICS_FLUSH_INTERVAL_MS = 1000;

type SouthEventCounters = Omit<SouthPeriodCounters, 'lastRetrieval' | 'disconnections' | 'connectedDuration'>;

const emptyPeriodCounters = (): SouthEventCounters => ({
  valuesRetrieved: 0,
  filesRetrieved: 0,
  runCount: 0,
  runFailures: 0,
  runDurationMax: null,
  newestValueTimestamp: null
});

export default class SouthConnectorMetricsService {
  private metricsFlushTimer: NodeJS.Timeout | null = null;

  private _metrics: SouthConnectorMetrics = {
    metricsStart: DateTime.now().toUTC().toISO()!,
    numberOfValuesRetrieved: 0,
    numberOfFilesRetrieved: 0,
    lastValueRetrieved: null,
    lastFileRetrieved: null,
    lastConnection: null,
    lastRunStart: null,
    lastRunDuration: null
  };

  // What happened since the metrics history last took the counters (see takePeriodCounters)
  private _periodCounters: SouthEventCounters = emptyPeriodCounters();
  private readonly connections = new ConnectionTracker();
  // When values or files were last retrieved (epoch ms, formatted only when taken), kept from one period to the next
  private lastRetrieval: number | null = null;

  private readonly southConnector: SouthConnector<SouthSettings, SouthItemSettings>;
  private readonly southConnectorMetricsRepository: SouthConnectorMetricsRepository;

  constructor(
    southConnector: SouthConnector<SouthSettings, SouthItemSettings>,
    southConnectorMetricsRepository: SouthConnectorMetricsRepository
  ) {
    this.southConnector = southConnector;
    this.southConnectorMetricsRepository = southConnectorMetricsRepository;
    this.initMetrics();
    this.southConnector.metricsEvent.on('connect', this.onConnect);
    this.southConnector.metricsEvent.on('disconnect', this.onDisconnect);
    this.southConnector.metricsEvent.on('run-start', this.onRunStart);
    this.southConnector.metricsEvent.on('run-end', this.onRunEnd);
    this.southConnector.metricsEvent.on('run-complete', this.onRunComplete);
    this.southConnector.metricsEvent.on('add-values', this.onAddValues);
    this.southConnector.metricsEvent.on('add-file', this.onAddFile);
  }

  private onConnect = (data: { lastConnection: Instant }) => {
    this._metrics.lastConnection = data.lastConnection;
    this.connections.connected();
    this.updateMetrics();
  };

  private onDisconnect = (data: { expected: boolean }) => {
    this.connections.disconnected(data.expected);
  };

  private onRunStart = (data: { lastRunStart: Instant }) => {
    this._metrics.lastRunStart = data.lastRunStart;
    this.updateMetrics();
  };

  private onRunEnd = (data: { lastRunDuration: number }) => {
    this._metrics.lastRunDuration = data.lastRunDuration;
    this.updateMetrics();
  };

  private onRunComplete = (data: { runDuration: number; failed: boolean }) => {
    this._periodCounters.runCount += 1;
    if (data.failed) this._periodCounters.runFailures += 1;
    this._periodCounters.runDurationMax = Math.max(this._periodCounters.runDurationMax ?? 0, data.runDuration);
  };

  private onAddValues = (data: {
    numberOfValuesRetrieved: number;
    lastValueRetrieved: OIBusRecord | null;
    newestValueTimestamp: Instant | null;
  }) => {
    this._metrics.numberOfValuesRetrieved += data.numberOfValuesRetrieved;
    this._periodCounters.valuesRetrieved += data.numberOfValuesRetrieved;
    const newest = this._periodCounters.newestValueTimestamp;
    if (data.newestValueTimestamp && (!newest || data.newestValueTimestamp > newest)) {
      this._periodCounters.newestValueTimestamp = data.newestValueTimestamp;
    }
    this.lastRetrieval = DateTime.now().toMillis();
    this._metrics.lastValueRetrieved = data.lastValueRetrieved;
    this.updateMetrics();
  };

  private onAddFile = (data: { lastFileRetrieved: string }) => {
    this._metrics.numberOfFilesRetrieved += 1;
    this._periodCounters.filesRetrieved += 1;
    this.lastRetrieval = DateTime.now().toMillis();
    this._metrics.lastFileRetrieved = data.lastFileRetrieved;
    this.updateMetrics();
  };

  initMetrics(): void {
    this.southConnectorMetricsRepository.initMetrics(this.southConnector.connectorConfiguration.id);
    this._metrics = this.southConnectorMetricsRepository.getMetrics(this.southConnector.connectorConfiguration.id)!;
  }

  /**
   * Called by every metric event handler. The DB write is debounced: the
   * persisted state only gets one snapshot per window. `_metrics` is always
   * current in memory so `get metrics()` callers (REST polls, etc.) never lag.
   */
  updateMetrics(): void {
    if (this.metricsFlushTimer) return;
    this.metricsFlushTimer = setTimeout(() => {
      this.metricsFlushTimer = null;
      this.flushMetrics();
    }, METRICS_FLUSH_INTERVAL_MS);
  }

  private flushMetrics(): void {
    this.southConnectorMetricsRepository.updateMetrics(this.southConnector.connectorConfiguration.id, this._metrics);
  }

  resetMetrics(): void {
    // Cancel any pending debounced flush — the metrics row is about to be
    // removed and re-initialised, so a stale flush against the old state
    // would be wasted work (and could race with the re-init).
    if (this.metricsFlushTimer) {
      clearTimeout(this.metricsFlushTimer);
      this.metricsFlushTimer = null;
    }
    this.southConnectorMetricsRepository.removeMetrics(this.southConnector.connectorConfiguration.id);
    this.initMetrics();
  }

  destroy(): void {
    this.southConnector.metricsEvent.off('connect', this.onConnect);
    this.southConnector.metricsEvent.off('disconnect', this.onDisconnect);
    this.southConnector.metricsEvent.off('run-complete', this.onRunComplete);
    this.southConnector.metricsEvent.off('run-start', this.onRunStart);
    this.southConnector.metricsEvent.off('run-end', this.onRunEnd);
    this.southConnector.metricsEvent.off('add-values', this.onAddValues);
    this.southConnector.metricsEvent.off('add-file', this.onAddFile);
    // Drain any pending flush so the last seen metrics aren't lost on shutdown.
    if (this.metricsFlushTimer) {
      clearTimeout(this.metricsFlushTimer);
      this.metricsFlushTimer = null;
      this.flushMetrics();
    }
  }

  get metrics(): SouthConnectorMetrics {
    return this._metrics;
  }

  /**
   * Returns what happened since the previous call and starts counting again, for the metrics history. Unlike the
   * metrics, these counters are not reset by resetMetrics().
   */
  takePeriodCounters(): SouthPeriodCounters {
    const counters = this._periodCounters;
    this._periodCounters = emptyPeriodCounters();
    const lastRetrieval = this.lastRetrieval === null ? null : new Date(this.lastRetrieval).toISOString();
    return { ...counters, lastRetrieval, ...this.connections.take() };
  }
}
