import type { Instant } from '../common/types';
import type { HistoryQueryStatus } from '../domain/history-query.model';
import type { ScopeType } from '../domain/logs.model';

/**
 * The metrics history over a time range. The periods recorded by OIBus (1 minute for the connectors and history
 * queries, 10 minutes for the engine and the logs) are grouped into buckets, so that a series never holds more than
 * about 500 points: the counters are added, the maxima kept, the averages weighted, and the gauges are their value at
 * the end of the bucket.
 */
export interface MetricsHistoryDTO<T> {
  /**
   * Start of the first bucket (the start of the range rounded down to a bucket).
   * @example "2026-01-01T00:00:00.000Z"
   */
  start: Instant;
  /**
   * End of the range read (excluded).
   * @example "2026-01-02T00:00:00.000Z"
   */
  end: Instant;
  /**
   * Duration (in ms) of a bucket: what each period of the history covers.
   * @example 300000
   */
  bucketDuration: number;
  /**
   * The buckets holding a period at least, in chronological order (then by id). A bucket without any period (OIBus
   * stopped, connector disabled) is missing.
   */
  periods: Array<T>;
}

/**
 * The metrics of the engine and of its host over a bucket. CPU usages are ratios of one core for the process (1 = one
 * core fully used) and of all the cores for the system (0 to 1). Sizes are in bytes, durations in ms.
 */
export interface EngineMetricsPeriodDTO {
  /** @example "2026-01-01T00:00:00.000Z" */
  periodStart: Instant;
  /** Number of samples (one every 10 s while OIBus runs) taken during the bucket */
  samples: number;
  cpuAverage: number;
  cpuMax: number;
  /** CPU usage of the whole machine, null when it could not be measured */
  systemCpuAverage: number | null;
  systemCpuMax: number | null;
  /** System load average over 1 minute, null on Windows which has none */
  loadAverage: number | null;
  /** Share of the time the event loop was busy (0 to 1), null when nothing was measured */
  eventLoopUtilization: number | null;
  /** 99th percentile and maximum of the event loop delay */
  eventLoopDelayP99: number | null;
  eventLoopDelayMax: number | null;
  /** Number and total duration of the garbage collections */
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
  /** Free and total space of the disk holding the data folder, null when it could not be read */
  diskFree: number | null;
  diskTotal: number | null;
  /** Size of the databases with their write-ahead logs, null when missing */
  configDatabaseSize: number | null;
  cacheDatabaseSize: number | null;
  logsDatabaseSize: number | null;
  metricsDatabaseSize: number | null;
  /** Time (in s) since the OIBus process started: it goes back to 0 when OIBus restarts */
  uptime: number;
  /** Number of resources (sockets, timers, file handles...) keeping the process alive */
  activeResources: number;
  /** The requests of the registration to OIAnalytics, all null when OIBus is not registered */
  oiaLastContact: Instant | null;
  oiaRequests: number | null;
  oiaFailedRequests: number | null;
  oiaPendingMessages: number | null;
  oiaPendingCommands: number | null;
}

/** The warnings and errors (fatal included) logged by a scope over a bucket */
export interface LogCountsPeriodDTO {
  /** @example "2026-01-01T00:00:00.000Z" */
  periodStart: Instant;
  /** @example "south" */
  scopeType: ScopeType;
  /** Id of the connector or history query, empty for the internal scopes logging without an id */
  scopeId: string;
  /** @example "My South connector" */
  scopeName: string | null;
  warnCount: number;
  errorCount: number;
}

/** What a South connector did during a bucket. Durations are in ms. */
export interface SouthMetricsPeriodDTO {
  southId: string;
  /** @example "2026-01-01T00:00:00.000Z" */
  periodStart: Instant;
  valuesRetrieved: number;
  filesRetrieved: number;
  runCount: number;
  /** Runs whose query failed as a whole */
  runFailures: number;
  /** Longest run that ended during the bucket, null without any */
  runDurationMax: number | null;
  /** When the South last retrieved values or files, null when it never did since OIBus started */
  lastRetrieval: Instant | null;
  /** Newest timestamp of the records retrieved during the bucket, null when none carries one */
  newestValueTimestamp: Instant | null;
  /** Connections lost during the bucket */
  disconnections: number;
  /** Time the connector was connected during the bucket */
  connectedDuration: number;
}

/** What a North connector did during a bucket, and the state of its cache at its end. Sizes are in bytes, durations in ms. */
export interface NorthMetricsPeriodDTO {
  northId: string;
  /** @example "2026-01-01T00:00:00.000Z" */
  periodStart: Instant;
  runCount: number;
  runDurationMax: number | null;
  contentsSent: number;
  elementsSent: number;
  bytesSent: number;
  /** Failed attempts to send a content */
  sendFailures: number;
  contentsArchived: number;
  /** Contents sent whose delivery delay is known */
  deliveryDelayCount: number;
  /** Average and maximum time between the caching of these contents and their sending */
  deliveryDelayAverage: number | null;
  deliveryDelayMax: number | null;
  disconnections: number;
  connectedDuration: number;
  /** Contents waiting in the cache to be sent, and age of the oldest one (null when none waits) */
  contentsWaiting: number;
  oldestContentAge: number | null;
  /** Contents written to disk waiting for their transformation, when the queue of the North was full or OIBus stopped */
  contentsToTransform: number;
  cacheSize: number;
  errorSize: number;
  archiveSize: number;
}

/**
 * What a history query did during a bucket: its South retrieving the data of its time range, its North sending it,
 * and the state of the North cache at its end. Sizes are in bytes, durations in ms.
 */
export interface HistoryQueryMetricsPeriodDTO {
  historyQueryId: string;
  /** @example "2026-01-01T00:00:00.000Z" */
  periodStart: Instant;
  /** Status at the end of the bucket */
  status: HistoryQueryStatus;
  /** Whether the South was querying its time range at some point of the bucket */
  running: boolean;
  /** Progress (0 to 1) through the time range at the end of the bucket, null before the first interval */
  progress: number | null;
  valuesRetrieved: number;
  filesRetrieved: number;
  /** Newest timestamp of the records retrieved: how far in the time range the query is */
  newestValueTimestamp: Instant | null;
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
