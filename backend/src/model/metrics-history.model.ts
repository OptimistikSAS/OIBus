import type { HistoryQueryStatus } from '../../shared/model/domain/history-query.model';
import type { ScopeType } from '../../shared/model/domain/logs.model';

import type { Instant } from './types';

/**
 * The metrics of the engine and of its host over a period of the metrics history. Averages and maxima are computed from
 * the samples taken during the period, counters hold what happened during it, the other gauges are their value at its
 * end. CPU usages are ratios of one core for the process (1 = one core fully used) and of all the cores for the system.
 */
export interface EngineMetricsPeriod {
  periodStart: Instant;
  samples: number;
  cpuAverage: number;
  cpuMax: number;
  /** CPU usage of the whole machine (0 to 1), null when it could not be measured */
  systemCpuAverage: number | null;
  systemCpuMax: number | null;
  /** System load average over 1 minute, null on Windows which has none */
  loadAverage: number | null;
  /** Share of the time the event loop was busy (0 to 1), null when nothing was measured */
  eventLoopUtilization: number | null;
  /** 99th percentile and maximum (in ms) of the event loop delay, null when nothing was measured */
  eventLoopDelayP99: number | null;
  eventLoopDelayMax: number | null;
  /** Number and total duration (in ms) of the garbage collections */
  gcCount: number;
  gcDuration: number;
  rssAverage: number;
  rssMax: number;
  heapTotalAverage: number;
  heapTotalMax: number;
  heapUsedAverage: number;
  heapUsedMax: number;
  freeMemory: number;
  totalMemory: number;
  /** Free and total space (in bytes) of the disk holding the data folder, null when it could not be read */
  diskFree: number | null;
  diskTotal: number | null;
  /** Size (in bytes) of the databases with their write-ahead logs, null when missing */
  configDatabaseSize: number | null;
  cacheDatabaseSize: number | null;
  logsDatabaseSize: number | null;
  metricsDatabaseSize: number | null;
  /** Time (in s) since the OIBus process started: it goes back to 0 when OIBus restarts */
  uptime: number;
  /** Number of resources (sockets, timers, file handles...) keeping the process alive */
  activeResources: number;
  /**
   * The requests of the registration to OIAnalytics (commands, messages, tokens: not the logs sent by the OIAnalytics
   * logger nor the data of the North OIAnalytics connectors), all null when OIBus is not registered
   */
  oiaLastContact: Instant | null;
  oiaRequests: number | null;
  oiaFailedRequests: number | null;
  oiaPendingMessages: number | null;
  oiaPendingCommands: number | null;
}

/** The warnings and errors (fatal included) logged by a scope over a period of the metrics history */
export interface LogCountsPeriod {
  periodStart: Instant;
  scopeType: ScopeType;
  /** Empty for the internal scopes logging without an id */
  scopeId: string;
  scopeName: string | null;
  warnCount: number;
  errorCount: number;
}

/** What a South connector did during a period of the metrics history */
export interface SouthMetricsPeriod {
  southId: string;
  periodStart: Instant;
  valuesRetrieved: number;
  filesRetrieved: number;
  runCount: number;
  /** Runs (ended during the period) whose query failed as a whole: errors a connector handles item by item are not counted */
  runFailures: number;
  /** Longest run (in ms) that ended during the period, null without any */
  runDurationMax: number | null;
  /** When the South last retrieved values or files, even before the period, null when it never did since OIBus started */
  lastRetrieval: Instant | null;
  /** Newest `timestamp` of the records retrieved during the period, null when none carries one */
  newestValueTimestamp: Instant | null;
  /** Connections lost during the period (a stop of the connector is not one) */
  disconnections: number;
  /** Time (in ms) the connector was connected during the period */
  connectedDuration: number;
}

/**
 * What a North connector did during a period of the metrics history, and the state of its cache (sizes in bytes) at its
 * end
 */
export interface NorthMetricsPeriod {
  northId: string;
  periodStart: Instant;
  runCount: number;
  runDurationMax: number | null;
  contentsSent: number;
  elementsSent: number;
  bytesSent: number;
  /** Failed attempts to send a content (a content sent after two failures counts two) */
  sendFailures: number;
  contentsArchived: number;
  /** Contents sent during the period whose delivery delay is known (those with a valid creation time) */
  deliveryDelayCount: number;
  /** Average and maximum time (in ms) between the caching of these contents and their sending */
  deliveryDelayAverage: number | null;
  deliveryDelayMax: number | null;
  /** Connections lost during the period (a stop of the connector is not one) */
  disconnections: number;
  /** Time (in ms) the connector was connected during the period */
  connectedDuration: number;
  /** Contents waiting in the cache to be sent, and age (in ms) of the oldest one, null when none waits */
  contentsWaiting: number;
  oldestContentAge: number | null;
  /** Contents written to disk waiting for their transformation, when the queue of the North was full or OIBus stopped */
  contentsToTransform: number;
  cacheSize: number;
  errorSize: number;
  archiveSize: number;
}

/**
 * What a history query did during a period of the metrics history: its South retrieving the data of its time range,
 * its North sending it, and the state of the North cache (sizes in bytes) at its end
 */
export interface HistoryQueryMetricsPeriod {
  historyQueryId: string;
  periodStart: Instant;
  /** The status of the history query at the end of the period: a RUNNING one is kept even when it makes no progress */
  status: HistoryQueryStatus;
  /** Whether the South was querying its time range at some point of the period (not when it cannot connect) */
  running: boolean;
  /** Progress (0 to 1) through the time range at the end of the period, null before the first interval */
  progress: number | null;
  valuesRetrieved: number;
  filesRetrieved: number;
  /** Newest `timestamp` of the records retrieved during the period: how far in the time range the query is */
  newestValueTimestamp: Instant | null;
  /** Connections lost during the period, by the South and by the North (a stop is not one) */
  southDisconnections: number;
  northDisconnections: number;
  northRunCount: number;
  northRunDurationMax: number | null;
  contentsSent: number;
  elementsSent: number;
  bytesSent: number;
  sendFailures: number;
  contentsArchived: number;
  deliveryDelayCount: number;
  deliveryDelayAverage: number | null;
  deliveryDelayMax: number | null;
  contentsWaiting: number;
  oldestContentAge: number | null;
  cacheSize: number;
  errorSize: number;
  archiveSize: number;
}

/**
 * A read of the metrics history over a time range (`start` included, `end` excluded), its periods grouped into buckets
 * of `bucketDuration` milliseconds aligned on the epoch, of the connectors, history queries or log scopes whose id is
 * in `ids` (all when empty)
 */
export interface MetricsHistorySearchParam {
  start: Instant;
  end: Instant;
  bucketDuration: number;
  ids: Array<string>;
}

/** The counters of a connector accumulated from its events, before the period they belong to is known */
export type SouthPeriodCounters = Omit<SouthMetricsPeriod, 'southId' | 'periodStart'>;
export type NorthPeriodCounters = Omit<
  NorthMetricsPeriod,
  'northId' | 'periodStart' | 'contentsWaiting' | 'oldestContentAge' | 'contentsToTransform' | 'cacheSize' | 'errorSize' | 'archiveSize'
>;
export type HistoryQueryPeriodCounters = Omit<
  HistoryQueryMetricsPeriod,
  'historyQueryId' | 'periodStart' | 'status' | 'contentsWaiting' | 'oldestContentAge' | 'cacheSize' | 'errorSize' | 'archiveSize'
>;
