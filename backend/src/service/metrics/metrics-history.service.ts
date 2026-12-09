import fs from 'node:fs';
import os from 'node:os';
import perfHooks, { type ELDHistogram, type EventLoopUtilization, type PerformanceObserver } from 'node:perf_hooks';

import { DateTime } from 'luxon';

import type DataStreamEngine from '../../engine/data-stream-engine';
import type { EngineMetricsPeriod } from '../../model/metrics-history.model';
import type { Instant } from '../../model/types';
import type OIAnalyticsCommandRepository from '../../repository/config/oianalytics-command.repository';
import type OIAnalyticsMessageRepository from '../../repository/config/oianalytics-message.repository';
import type OIAnalyticsRegistrationRepository from '../../repository/config/oianalytics-registration.repository';
import type MetricsHistoryRepository from '../../repository/metrics/metrics-history.repository';
import { loggerService } from '../logger/logger.service';
import type OIAnalyticsClient from '../oia/oianalytics-client.service';

/** Length of a period of the connector metrics */
const CONNECTOR_PERIOD_MINUTES = 1;
/** Length of a period of the engine metrics and log counts */
const ENGINE_PERIOD_MINUTES = 10;
/** Interval between two samples of the engine metrics (CPU, memory, event loop) */
const ENGINE_SAMPLE_INTERVAL_MS = 10_000;
/** Resolution of the event loop delay histogram */
const EVENT_LOOP_RESOLUTION_MS = 20;

/** The OIAnalytics registration, to follow the link with OIAnalytics */
export interface MetricsHistoryOIAnalytics {
  registrationRepository: OIAnalyticsRegistrationRepository;
  messageRepository: OIAnalyticsMessageRepository;
  commandRepository: OIAnalyticsCommandRepository;
  client: OIAnalyticsClient;
}

/** The data folder (for its disk space) and the paths of the databases (for their size) */
export interface MetricsHistoryPaths {
  dataFolder: string;
  databases: { config: string; cache: string; logs: string; metrics: string };
}

interface EngineSample {
  /** CPU time used by the process since the previous sample, per elapsed time (1 = one core fully used) */
  cpu: number;
  /** CPU usage of the whole machine since the previous sample (0 to 1), null when it could not be measured */
  systemCpu: number | null;
  /** Share of the time the event loop was busy since the previous sample */
  eventLoopUtilization: number;
  rss: number;
  heapTotal: number;
  heapUsed: number;
}

/** The start of the period of `minutes` minutes (aligned on the clock) holding `instant` */
const periodStartOf = (instant: DateTime, minutes: number): DateTime => {
  const startOfMinute = instant.toUTC().startOf('minute');
  return startOfMinute.minus({ minutes: startOfMinute.minute % minutes });
};

const toInstant = (instant: DateTime): Instant => instant.toUTC().toISO()!;

const average = (values: Array<number>): number => values.reduce((sum, value) => sum + value, 0) / values.length;

/** The busy and total CPU times (in ms) of all the cores of the machine */
const systemCpuTimes = (): { busy: number; total: number } => {
  let busy = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const { user, nice, sys, irq, idle } = cpu.times;
    busy += user + nice + sys + irq;
    total += user + nice + sys + irq + idle;
  }
  return { busy, total };
};

/** The size of a SQLite database with its write-ahead log, null when it does not exist */
const databaseSize = (filePath: string): number | null => {
  const database = fs.statSync(filePath, { throwIfNoEntry: false });
  if (!database) return null;
  return database.size + (fs.statSync(`${filePath}-wal`, { throwIfNoEntry: false })?.size ?? 0);
};

/**
 * Keeps the metrics history in metrics.db: every minute what each connector and history query did and the state of the
 * North caches, and every 10 minutes the engine and host metrics, the link with OIAnalytics and the warnings and errors
 * logged by each scope. The periods are aligned on the clock (whole minutes, whole 10 minutes) and written when they end, or when OIBus
 * stops (or exits, on a restart) for the ones in progress: every write is synchronous, so that it can run as the process
 * exits.
 */
export default class MetricsHistoryService {
  private readonly logger = loggerService.createChildLogger('internal', 'metrics-history');
  private periodTimer: NodeJS.Timeout | null = null;
  private sampleInterval: NodeJS.Timeout | null = null;
  private eventLoopDelay: ELDHistogram | null = null;
  private gcObserver: PerformanceObserver | null = null;
  private gc = { count: 0, duration: 0 };
  private connectorPeriodStart = periodStartOf(DateTime.now(), CONNECTOR_PERIOD_MINUTES);
  private enginePeriodStart = periodStartOf(DateTime.now(), ENGINE_PERIOD_MINUTES);
  private engineSamples: Array<EngineSample> = [];
  private cpuUsageRef = process.cpuUsage();
  private cpuUsageRefInstant = DateTime.now().toMillis();
  private systemCpuRef = { busy: 0, total: 0 };
  private eventLoopUtilizationRef: EventLoopUtilization | null = null;
  // Writes the periods in progress when the process exits without stopping the history (a restart of OIBus)
  private readonly onExit = () => this.stop();

  private readonly metricsHistoryRepository: MetricsHistoryRepository;
  private readonly engine: DataStreamEngine;
  private readonly oIAnalytics: MetricsHistoryOIAnalytics;
  private readonly paths: MetricsHistoryPaths;

  constructor(
    metricsHistoryRepository: MetricsHistoryRepository,
    engine: DataStreamEngine,
    oIAnalytics: MetricsHistoryOIAnalytics,
    paths: MetricsHistoryPaths
  ) {
    this.metricsHistoryRepository = metricsHistoryRepository;
    this.engine = engine;
    this.oIAnalytics = oIAnalytics;
    this.paths = paths;
  }

  start(): void {
    this.stop();
    const now = DateTime.now();
    this.connectorPeriodStart = periodStartOf(now, CONNECTOR_PERIOD_MINUTES);
    this.enginePeriodStart = periodStartOf(now, ENGINE_PERIOD_MINUTES);
    this.engineSamples = [];
    this.cpuUsageRef = process.cpuUsage();
    this.cpuUsageRefInstant = now.toMillis();
    this.systemCpuRef = systemCpuTimes();
    this.eventLoopUtilizationRef = perfHooks.performance.eventLoopUtilization();
    this.eventLoopDelay = perfHooks.monitorEventLoopDelay({ resolution: EVENT_LOOP_RESOLUTION_MS });
    this.eventLoopDelay.enable();
    this.gc = { count: 0, duration: 0 };
    this.gcObserver = new perfHooks.PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        this.gc.count += 1;
        this.gc.duration += entry.duration;
      }
    });
    this.gcObserver.observe({ entryTypes: ['gc'] });
    this.sampleInterval = setInterval(this.sampleEngine.bind(this), ENGINE_SAMPLE_INTERVAL_MS);
    process.on('exit', this.onExit);
    this.scheduleNextPeriod();
  }

  /** Stops the history and writes the periods in progress, so what happened before the stop is kept */
  stop(): void {
    if (this.periodTimer === null) {
      return;
    }
    clearTimeout(this.periodTimer);
    this.periodTimer = null;
    if (this.sampleInterval) {
      clearInterval(this.sampleInterval);
      this.sampleInterval = null;
    }
    process.off('exit', this.onExit);
    this.writeConnectorPeriod(this.connectorPeriodStart);
    this.writeEnginePeriod(this.enginePeriodStart);
    this.eventLoopDelay?.disable();
    this.eventLoopDelay = null;
    this.gcObserver?.disconnect();
    this.gcObserver = null;
  }

  /** Waits for the end of the current connector period (timers drift, so the delay is computed again each time) */
  private scheduleNextPeriod(): void {
    const delay = Math.max(0, this.connectorPeriodStart.plus({ minutes: CONNECTOR_PERIOD_MINUTES }).toMillis() - DateTime.now().toMillis());
    this.periodTimer = setTimeout(this.endPeriod.bind(this), delay);
  }

  private endPeriod(): void {
    this.writeConnectorPeriod(this.connectorPeriodStart);
    // A timer firing a little early must not write the same period twice
    const nextConnectorPeriod = this.connectorPeriodStart.plus({ minutes: CONNECTOR_PERIOD_MINUTES });
    const currentConnectorPeriod = periodStartOf(DateTime.now(), CONNECTOR_PERIOD_MINUTES);
    this.connectorPeriodStart = currentConnectorPeriod > nextConnectorPeriod ? currentConnectorPeriod : nextConnectorPeriod;
    this.scheduleNextPeriod();

    if (periodStartOf(this.connectorPeriodStart, ENGINE_PERIOD_MINUTES) > this.enginePeriodStart) {
      const endedEnginePeriod = this.enginePeriodStart;
      this.enginePeriodStart = periodStartOf(this.connectorPeriodStart, ENGINE_PERIOD_MINUTES);
      this.writeEnginePeriod(endedEnginePeriod);
    }
  }

  private writeConnectorPeriod(periodStart: DateTime): void {
    try {
      const { souths, norths, historyQueries } = this.engine.takeConnectorPeriodMetrics(toInstant(periodStart));
      this.metricsHistoryRepository.saveSouthMetrics(souths);
      this.metricsHistoryRepository.saveNorthMetrics(norths);
      this.metricsHistoryRepository.saveHistoryQueryMetrics(historyQueries);
    } catch (error: unknown) {
      this.logger.error(`Could not write the connector metrics history: ${(error as Error).message}`);
    }
  }

  private writeEnginePeriod(periodStart: DateTime): void {
    try {
      const instant = toInstant(periodStart);
      const logCounts = loggerService.takeLogCounts().map(counts => ({ ...counts, periodStart: instant }));
      if (logCounts.length > 0) {
        this.metricsHistoryRepository.saveLogCounts(logCounts);
      }
      this.metricsHistoryRepository.saveEngineMetrics(this.takeEngineMetrics(instant));
    } catch (error: unknown) {
      this.logger.error(`Could not write the engine metrics history: ${(error as Error).message}`);
    }
  }

  sampleEngine(): void {
    const now = DateTime.now().toMillis();
    const cpuUsage = process.cpuUsage();
    const elapsed = now - this.cpuUsageRefInstant;
    // cpuUsage is in µs, the elapsed time in ms
    const cpu = elapsed > 0 ? (cpuUsage.user - this.cpuUsageRef.user + cpuUsage.system - this.cpuUsageRef.system) / (elapsed * 1000) : 0;
    this.cpuUsageRef = cpuUsage;
    this.cpuUsageRefInstant = now;

    const systemCpu = systemCpuTimes();
    const systemBusy = systemCpu.busy - this.systemCpuRef.busy;
    const systemTotal = systemCpu.total - this.systemCpuRef.total;
    this.systemCpuRef = systemCpu;

    const eventLoopUtilization = perfHooks.performance.eventLoopUtilization(this.eventLoopUtilizationRef ?? undefined);
    this.eventLoopUtilizationRef = perfHooks.performance.eventLoopUtilization();

    const memoryUsage = process.memoryUsage();
    this.engineSamples.push({
      cpu,
      systemCpu: systemTotal > 0 ? systemBusy / systemTotal : null,
      eventLoopUtilization: eventLoopUtilization.utilization,
      rss: memoryUsage.rss,
      heapTotal: memoryUsage.heapTotal,
      heapUsed: memoryUsage.heapUsed
    });
  }

  private takeEngineMetrics(periodStart: Instant): EngineMetricsPeriod {
    if (this.engineSamples.length === 0) {
      this.sampleEngine();
    }
    const samples = this.engineSamples;
    this.engineSamples = [];
    const systemCpu = samples.map(sample => sample.systemCpu).filter(value => value !== null);
    const gc = this.gc;
    this.gc = { count: 0, duration: 0 };
    const disk = this.readDisk();
    const eventLoop = this.takeEventLoopDelay();
    return {
      periodStart,
      samples: samples.length,
      cpuAverage: average(samples.map(sample => sample.cpu)),
      cpuMax: Math.max(...samples.map(sample => sample.cpu)),
      systemCpuAverage: systemCpu.length > 0 ? average(systemCpu) : null,
      systemCpuMax: systemCpu.length > 0 ? Math.max(...systemCpu) : null,
      loadAverage: process.platform === 'win32' ? null : os.loadavg()[0],
      eventLoopUtilization: average(samples.map(sample => sample.eventLoopUtilization)),
      eventLoopDelayP99: eventLoop?.p99 ?? null,
      eventLoopDelayMax: eventLoop?.max ?? null,
      gcCount: gc.count,
      gcDuration: gc.duration,
      rssAverage: Math.round(average(samples.map(sample => sample.rss))),
      rssMax: Math.max(...samples.map(sample => sample.rss)),
      heapTotalAverage: Math.round(average(samples.map(sample => sample.heapTotal))),
      heapTotalMax: Math.max(...samples.map(sample => sample.heapTotal)),
      heapUsedAverage: Math.round(average(samples.map(sample => sample.heapUsed))),
      heapUsedMax: Math.max(...samples.map(sample => sample.heapUsed)),
      freeMemory: os.freemem(),
      totalMemory: os.totalmem(),
      diskFree: disk?.free ?? null,
      diskTotal: disk?.total ?? null,
      configDatabaseSize: databaseSize(this.paths.databases.config),
      cacheDatabaseSize: databaseSize(this.paths.databases.cache),
      logsDatabaseSize: databaseSize(this.paths.databases.logs),
      metricsDatabaseSize: databaseSize(this.paths.databases.metrics),
      uptime: Math.round(process.uptime()),
      activeResources: process.getActiveResourcesInfo().length,
      ...this.takeOIAnalyticsLink()
    };
  }

  /** The link with OIAnalytics during the period, all null when OIBus is not registered */
  private takeOIAnalyticsLink(): Pick<
    EngineMetricsPeriod,
    'oiaLastContact' | 'oiaRequests' | 'oiaFailedRequests' | 'oiaPendingMessages' | 'oiaPendingCommands'
  > {
    // Taken even when not registered, so that the requests of a previous registration are not counted in the next one
    const statistics = this.oIAnalytics.client.takeLinkStatistics();
    if (this.oIAnalytics.registrationRepository.get()?.status !== 'REGISTERED') {
      return { oiaLastContact: null, oiaRequests: null, oiaFailedRequests: null, oiaPendingMessages: null, oiaPendingCommands: null };
    }
    return {
      oiaLastContact: statistics.lastContact,
      oiaRequests: statistics.requests,
      oiaFailedRequests: statistics.failedRequests,
      oiaPendingMessages: this.oIAnalytics.messageRepository.countPending(),
      oiaPendingCommands: this.oIAnalytics.commandRepository.countPending()
    };
  }

  /** The free and total space of the disk holding the data folder, null when it cannot be read */
  private readDisk(): { free: number; total: number } | null {
    try {
      const stats = fs.statfsSync(this.paths.dataFolder);
      return { free: stats.bavail * stats.bsize, total: stats.blocks * stats.bsize };
    } catch (error: unknown) {
      this.logger.debug(`Could not read the disk space of the data folder: ${(error as Error).message}`);
      return null;
    }
  }

  /** The 99th percentile and maximum (in ms) of the event loop delay since the previous call */
  private takeEventLoopDelay(): { p99: number; max: number } | null {
    if (!this.eventLoopDelay || this.eventLoopDelay.count === 0) {
      return null;
    }
    // The histogram is in ns and records the whole time between two of its timers, its resolution included
    const toDelay = (value: number) => Math.max(0, value / 1e6 - EVENT_LOOP_RESOLUTION_MS);
    const delay = { p99: toDelay(this.eventLoopDelay.percentile(99)), max: toDelay(this.eventLoopDelay.max) };
    this.eventLoopDelay.reset();
    return delay;
  }
}
