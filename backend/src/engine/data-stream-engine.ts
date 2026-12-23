import path from 'node:path';

import { CronJob } from 'cron';
import { DateTime } from 'luxon';

import type { OIBusContent } from '../../shared/model/common/content.model';
import type { NorthSettings } from '../../shared/model/connector/north-settings.model';
import type { SouthItemSettings, SouthSettings } from '../../shared/model/connector/south-settings.model';
import type { CertificateUsage } from '../../shared/model/domain/certificate.model';
import type {
  CacheContentUpdateCommand,
  CacheSearchParam,
  CacheSearchResult,
  DataFolderType,
  FileCacheContent,
  HistoryQueryMetrics,
  NorthConnectorMetrics,
  SouthConnectorMetrics
} from '../../shared/model/domain/engine.model';
import type { HistoryQueryStatus } from '../../shared/model/domain/history-query.model';

import type { CertificateChange } from '../model/certificate.model';
import type { ConfigurationWorkflowEntity } from '../model/configuration-workflow.model';
import type { CacheMetadataSource } from '../model/engine.model';
import type { HistoryQueryEntity, HistoryQueryEntityLight, HistoryQueryItemEntity } from '../model/histor-query.model';
import type {
  HistoryQueryMetricsPeriod,
  HistoryQueryPeriodCounters,
  NorthMetricsPeriod,
  SouthMetricsPeriod,
  SouthPeriodCounters
} from '../model/metrics-history.model';
import type { NorthConnectorEntity, NorthConnectorEntityLight } from '../model/north-connector.model';
import type { ScanMode } from '../model/scan-mode.model';
import type { SouthConnectorEntity, SouthConnectorEntityLight, SouthConnectorItemEntity } from '../model/south-connector.model';
import type { Instant } from '../model/types';
import { NotFoundError } from '../model/types';
import type NorthConnector from '../north/north-connector';
import { buildNorth, createNorthOrchestrator, deleteNorthCache, initNorthCache } from '../north/north-connector-factory';
import type SouthCacheRepository from '../repository/cache/south-cache.repository';
import type ConfigurationWorkflowRepository from '../repository/config/configuration-workflow.repository';
import type HistoryQueryRepository from '../repository/config/history-query.repository';
import type NorthConnectorRepository from '../repository/config/north-connector.repository';
import type OIAnalyticsRegistrationRepository from '../repository/config/oianalytics-registration.repository';
import type ScanModeRepository from '../repository/config/scan-mode.repository';
import type SouthConnectorRepository from '../repository/config/south-connector.repository';
import type HistoryQueryMetricsRepository from '../repository/metrics/history-query-metrics.repository';
import type NorthConnectorMetricsRepository from '../repository/metrics/north-connector-metrics.repository';
import type SouthConnectorMetricsRepository from '../repository/metrics/south-connector-metrics.repository';
import type CertificateService from '../service/certificate.service';
import { clearProxyAgentCache, resetDefaultAgents } from '../service/http-request.utils';
import { loggerService } from '../service/logger/logger.service';
import HistoryQueryMetricsService from '../service/metrics/history-query-metrics.service';
import NorthConnectorMetricsService from '../service/metrics/north-connector-metrics.service';
import SouthConnectorMetricsService from '../service/metrics/south-connector-metrics.service';
import { northManifestList } from '../service/north-manifests';
import type OIAnalyticsMessageService from '../service/oia/oianalytics-message.service';
import {
  intervalToMs,
  isActivationWindowExpired,
  isWithinActivationWindow,
  MAX_INTERVAL_MS,
  MIN_INTERVAL_MS
} from '../service/scan-mode.utils';
import { southManifestList } from '../service/south-manifests';
import { validateCronExpression } from '../service/utils';
import { clearOIAnalyticsCredentialCache } from '../service/utils-oianalytics';
import type SouthConnector from '../south/south-connector';
import { buildSouth, deleteSouthCache, initSouthCache } from '../south/south-connector-factory';
import {
  estimateContentSize,
  getContentQueueFolder,
  initContentQueueFolder,
  keepQueuedFile,
  releaseQueuedFileAfter
} from './content-queue';
import type HistoryQuery from './history-query';
import { buildHistoryQuery, createHistoryQueryOrchestrator, deleteHistoryQueryCache, initHistoryQueryCache } from './history-query-factory';

/** Whether a South did something during a period: a disabled South is written to the metrics history only then */
const southPeriodHasActivity = (counters: SouthPeriodCounters): boolean =>
  counters.runCount > 0 || counters.valuesRetrieved > 0 || counters.filesRetrieved > 0 || counters.connectedDuration > 0;

/**
 * Whether a history query is written to the metrics history for a period: when it is started (RUNNING status), even
 * stuck (its South cannot connect...), or when it ran or sent something during the period
 */
const historyQueryPeriodHasActivity = (status: HistoryQueryStatus, counters: HistoryQueryPeriodCounters): boolean =>
  status === 'RUNNING' || counters.running || counters.valuesRetrieved > 0 || counters.filesRetrieved > 0 || counters.northRunCount > 0;

/** The age (in ms) of the oldest content waiting in a cache, null when none waits */
const oldestContentAge = (oldestCreatedAt: Instant | null, now: number): number | null => {
  const oldest = oldestCreatedAt ? DateTime.fromISO(oldestCreatedAt) : null;
  return oldest?.isValid ? Math.max(0, now - oldest.toMillis()) : null;
};

// How long the engine waits, when it stops, for the Norths to cache the content queued for them: short enough for the stop
// timeouts of Docker (10 s by default) and of the service managers
const QUEUE_FLUSH_TIMEOUT_MS = 5_000;

/**
 * The connectors validating the certificate of their server with the standard validation, with no `serverIdentity` in their
 * manifest: Amazon S3 and Azure Data Explorer (their SDK keeps its own connections), and MongoDB (TLS set in its connection string)
 */
const STANDARD_VALIDATION_TYPES: ReadonlyArray<string> = ['aws-s3', 'azure-data-explorer', 'mongodb'];
/** Why what uses a certificate restarts, in the logs of a restart which fails (see `restartCertificateUsers`) */
const CHANGE_DESCRIPTIONS: Record<CertificateChange, string> = {
  revoked: 'the revocation of a certificate',
  reinstated: 'the reinstatement of a certificate',
  renewed: 'the renewal of a certificate'
};

export default class DataStreamEngine {
  private northConnectors = new Map<string, { north: NorthConnector<NorthSettings>; metrics: NorthConnectorMetricsService }>();
  private southConnectors = new Map<
    string,
    { south: SouthConnector<SouthSettings, SouthItemSettings>; metrics: SouthConnectorMetricsService }
  >();
  private historyQueries = new Map<string, { historyQuery: HistoryQuery; metrics: HistoryQueryMetricsService }>();
  // The period counters of the connectors deleted since the metrics history last took them (see takeConnectorPeriodMetrics)
  private deletedSouthPeriods: Array<Omit<SouthMetricsPeriod, 'periodStart'>> = [];
  private deletedNorthPeriods: Array<Omit<NorthMetricsPeriod, 'periodStart'>> = [];
  private deletedHistoryQueryPeriods: Array<Omit<HistoryQueryMetricsPeriod, 'periodStart'>> = [];
  // One shared cron per scan mode, regardless of whether any connector currently uses it — see
  // start()/onScanModeTriggered() for why this replaced per-connector cron ownership.
  private cronByScanModeId = new Map<string, CronJob>();
  // Sibling of cronByScanModeId for `type: 'interval'` scan modes. A scan mode lives in exactly one
  // of the two maps, keyed by id, so it can switch mechanism without leaking a timer.
  private intervalByScanModeId = new Map<string, NodeJS.Timeout>();
  /** When the timer of each interval scan mode was started: its ticks are a whole number of periods after */
  private intervalOriginByScanModeId = new Map<string, DateTime>();
  // Enabled, scan-mode-attached workflows, bucketed by scan mode id - the workflow analogue of
  // SouthConnector's own itemGroupsByScanModeId, but kept here rather than per-connector since
  // workflows have no existing coupling to SouthConnector and this is the one place with global
  // visibility across every south. Rebuilt via reloadWorkflows() whenever a south's workflows
  // change, and seeded for every south once start() has registered them all.
  private workflowsByScanModeId = new Map<string, Array<ConfigurationWorkflowEntity>>();
  // Set lazily by ConfigurationWorkflowRunService (via setWorkflowRunCallback, from index.ts) right
  // after it's constructed - it depends on this engine (to reach the live south instance discovery
  // must run against), so this engine can't take it as a constructor dependency without a cycle.
  private workflowRunCallback: ((southId: string, workflowId: string) => Promise<void>) | null = null;

  private readonly _logger = loggerService.createChildLogger('internal', 'engine');
  readonly baseFolder: string;
  // The files of the Souths waiting to be cached by the Norths, see addContent
  private readonly contentQueueFolder: string;

  private northConnectorRepository: NorthConnectorRepository;
  private northConnectorMetricsRepository: NorthConnectorMetricsRepository;
  private southConnectorRepository: SouthConnectorRepository;
  private southConnectorMetricsRepository: SouthConnectorMetricsRepository;
  private historyQueryRepository: HistoryQueryRepository;
  private historyQueryMetricsRepository: HistoryQueryMetricsRepository;
  private southCacheRepository: SouthCacheRepository;
  private certificateService: CertificateService;
  private oIAnalyticsRegistrationRepository: OIAnalyticsRegistrationRepository;
  private oianalyticsMessageService: OIAnalyticsMessageService;
  private scanModeRepository: ScanModeRepository;
  private configurationWorkflowRepository: ConfigurationWorkflowRepository;

  constructor(
    northConnectorRepository: NorthConnectorRepository,
    northConnectorMetricsRepository: NorthConnectorMetricsRepository,
    southConnectorRepository: SouthConnectorRepository,
    southConnectorMetricsRepository: SouthConnectorMetricsRepository,
    historyQueryRepository: HistoryQueryRepository,
    historyQueryMetricsRepository: HistoryQueryMetricsRepository,
    southCacheRepository: SouthCacheRepository,
    certificateService: CertificateService,
    oIAnalyticsRegistrationRepository: OIAnalyticsRegistrationRepository,
    oianalyticsMessageService: OIAnalyticsMessageService,
    scanModeRepository: ScanModeRepository,
    configurationWorkflowRepository: ConfigurationWorkflowRepository
  ) {
    this.northConnectorRepository = northConnectorRepository;
    this.northConnectorMetricsRepository = northConnectorMetricsRepository;
    this.southConnectorRepository = southConnectorRepository;
    this.southConnectorMetricsRepository = southConnectorMetricsRepository;
    this.historyQueryRepository = historyQueryRepository;
    this.historyQueryMetricsRepository = historyQueryMetricsRepository;
    this.southCacheRepository = southCacheRepository;
    this.certificateService = certificateService;
    this.oIAnalyticsRegistrationRepository = oIAnalyticsRegistrationRepository;
    this.oianalyticsMessageService = oianalyticsMessageService;
    this.scanModeRepository = scanModeRepository;
    this.configurationWorkflowRepository = configurationWorkflowRepository;
    this.baseFolder = path.resolve('./');
    this.contentQueueFolder = getContentQueueFolder(this.baseFolder);
  }

  async start(
    northConnectorList: Array<NorthConnectorEntityLight>,
    southConnectorList: Array<SouthConnectorEntityLight>,
    historyQueryList: Array<HistoryQueryEntityLight>
  ): Promise<void> {
    /**
     * Create one shared cron per scan mode present in the `scan_modes` table, regardless of whether
     * any south/north connector currently uses it — connectors decide for themselves, on each tick,
     * whether they have anything to do (see `SouthConnector.trigger` / `NorthConnector.trigger`).
     * The `'subscription'` sentinel is excluded: it's a real seeded row with an empty cron string
     * (subscription items are push-driven, never polled), which would otherwise fail cron validation
     * on every startup.
     */
    for (const scanMode of this.scanModeRepository.findAll()) {
      this.scheduleScanMode(scanMode);
    }

    try {
      await initContentQueueFolder(this.contentQueueFolder, this._logger);
    } catch (error: unknown) {
      this._logger.error(`Could not prepare the folder of the files waiting to be cached: ${(error as Error).message}`);
    }

    for (const northLight of northConnectorList) {
      try {
        const north = await this.createNorth(northLight.id);
        this.startNorth(north.connectorConfiguration.id);
      } catch (error: unknown) {
        this._logger.error(
          `Error while creating North connector "${northLight.name}" of type "${northLight.type}" (${northLight.id}): ${(error as Error).message}`
        );
      }
    }

    for (const southLight of southConnectorList) {
      try {
        const south = await this.createSouth(southLight.id);
        this.startSouth(south.connectorConfiguration.id);
      } catch (error: unknown) {
        this._logger.error(
          `Error while creating South connector "${southLight.name}" of type "${southLight.type}" (${southLight.id}): ${(error as Error).message}`
        );
      }
    }

    // Seed workflowsByScanModeId for every south now registered above - after the loop, not inside
    // it, since a south's own creation doesn't depend on this and one pass over the finished map is
    // simpler than threading it through the per-south try/catch.
    for (const southId of this.southConnectors.keys()) {
      this.reloadWorkflows(southId);
    }

    for (const historyLight of historyQueryList) {
      try {
        const historyQuery = await this.createHistoryQuery(historyLight.id);
        this.startHistoryQuery(historyQuery.historyQueryConfiguration.id);
      } catch (error: unknown) {
        this._logger.error(
          `Error while creating History query "${historyLight.name}" of South type "${historyLight.southType}" and North type "${historyLight.northType}" (${historyLight.id}): ${(error as Error).message}`
        );
      }
    }
    this._logger.info('OIBus engine started');
  }

  /**
   * Stop every South, North, and History query. The Souths and the History queries stop concurrently, the Norths once
   * the Souths are stopped and the content queued for them is cached (see QUEUE_FLUSH_TIMEOUT_MS), and within each group
   * every connector stops concurrently too. Each individual stop is caught so one connector failing
   * to stop cleanly never blocks or fails the others.
   */
  async stop(): Promise<void> {
    for (const job of this.cronByScanModeId.values()) {
      job.stop();
    }
    this.cronByScanModeId.clear();
    for (const timer of this.intervalByScanModeId.values()) {
      clearInterval(timer);
    }
    this.intervalByScanModeId.clear();
    this.intervalOriginByScanModeId.clear();

    const stopAllSouths = Promise.all(
      Array.from(this.southConnectors.keys()).map(id =>
        this.stopSouth(id).catch((error: unknown) => {
          this._logger.error(`Error while stopping South "${id}": ${(error as Error).message}`);
        })
      )
    );

    // The Norths cache the content queued for them while the Souths stop, then what the Souths queued while stopping,
    // within QUEUE_FLUSH_TIMEOUT_MS in all (the rest is discarded), then they stop
    const flushDeadline = Date.now() + QUEUE_FLUSH_TIMEOUT_MS;
    const flushAllQueues = () =>
      Promise.all(
        Array.from(this.northConnectors.values()).map(({ north }) => north.flushCacheQueue(Math.max(0, flushDeadline - Date.now())))
      );
    const stopAllNorths = Promise.all([stopAllSouths, flushAllQueues()])
      .then(flushAllQueues)
      .then(() =>
        Promise.all(
          Array.from(this.northConnectors.keys()).map(id =>
            this.stopNorth(id).catch((error: unknown) => {
              this._logger.error(`Error while stopping North "${id}": ${(error as Error).message}`);
            })
          )
        )
      );

    const stopAllHistoryQueries = Promise.all(
      Array.from(this.historyQueries.keys()).map(id =>
        this.stopHistoryQuery(id).catch((error: unknown) => {
          this._logger.error(`Error while stopping History query "${id}": ${(error as Error).message}`);
        })
      )
    );

    await Promise.all([stopAllNorths, stopAllHistoryQueries]);

    clearProxyAgentCache();
    clearOIAnalyticsCredentialCache();
  }

  /**
   * Replace (or create) the shared scheduler entry for one scan mode. Invalid schedules are logged
   * and skipped rather than thrown, so one bad scan mode cannot stop the engine from starting.
   *
   * The `'subscription'` sentinel is excluded here rather than at each call site: it is a real
   * seeded row with an empty cron (subscription items are push-driven, never polled).
   */
  private scheduleScanMode(scanMode: ScanMode): void {
    this.unscheduleScanMode(scanMode.id);
    if (scanMode.id === 'subscription') {
      return;
    }

    if (isActivationWindowExpired(scanMode.activationWindow, DateTime.utc())) {
      // Non-blocking: the schedule is still installed, but no tick will ever pass the gate.
      this._logger.warn(
        `Scan mode "${scanMode.name}" (${scanMode.id}) has an activation window that can never be active again; it will never trigger`
      );
    }

    try {
      if (scanMode.type === 'interval') {
        const periodMs = scanMode.interval ? intervalToMs(scanMode.interval) : 0;
        // Re-checked here and not only in the request validator: the engine reads scan modes
        // straight from the database at startup, where rows may predate the current schema.
        if (periodMs < MIN_INTERVAL_MS || periodMs > MAX_INTERVAL_MS) {
          throw new Error(`Interval must be between ${MIN_INTERVAL_MS} ms and ${MAX_INTERVAL_MS} ms, got ${periodMs} ms`);
        }
        // The global setInterval on purpose, so node:test's mock.timers can intercept it. Not
        // unref'd: like the CronJob below, a scheduled scan mode keeps the process alive, and
        // stop() clears every timer for a clean shutdown. Unlike cron this drifts under event-loop
        // pressure, which is acceptable for a polling trigger.
        this.intervalByScanModeId.set(
          scanMode.id,
          setInterval(() => this.onScanModeTriggered(scanMode), periodMs)
        );
        this.intervalOriginByScanModeId.set(scanMode.id, DateTime.utc());
      } else {
        validateCronExpression(scanMode.cron);
        const newCron = new CronJob(scanMode.cron, () => this.onScanModeTriggered(scanMode), null, true);
        this.cronByScanModeId.set(scanMode.id, newCron);
      }
    } catch (error: unknown) {
      this._logger.error(`Error when scheduling scan mode "${scanMode.name}" (${scanMode.id}): ${(error as Error).message}`);
    }
  }

  /** Stop and forget whichever scheduler entry — cron or interval — a scan mode currently owns. */
  private unscheduleScanMode(scanModeId: string): void {
    const existingCron = this.cronByScanModeId.get(scanModeId);
    if (existingCron) {
      existingCron.stop();
      this.cronByScanModeId.delete(scanModeId);
    }
    const existingInterval = this.intervalByScanModeId.get(scanModeId);
    if (existingInterval) {
      clearInterval(existingInterval);
      this.intervalByScanModeId.delete(scanModeId);
      this.intervalOriginByScanModeId.delete(scanModeId);
    }
  }

  /**
   * Fan out one scan-mode tick to every south, north and history query; each decides for itself
   * whether it applies.
   *
   * A scan mode with an activation window only fans out while the window is open. The scheduler
   * keeps ticking and the tick is simply dropped, so nothing has to be rescheduled when the window
   * opens or closes, and no run is recorded for a skipped tick.
   */
  private onScanModeTriggered(scanMode: ScanMode): void {
    if (!isWithinActivationWindow(scanMode, DateTime.utc())) {
      this._logger.trace(`Scan mode "${scanMode.name}" tick skipped: outside its activation window`);
      return;
    }
    for (const { south } of this.southConnectors.values()) {
      south.trigger(scanMode);
    }
    for (const { north } of this.northConnectors.values()) {
      north.trigger(scanMode);
    }
    for (const { historyQuery } of this.historyQueries.values()) {
      historyQuery.triggerNorth(scanMode);
    }
    for (const workflow of this.workflowsByScanModeId.get(scanMode.id) ?? []) {
      this.triggerWorkflow(workflow);
    }
  }

  /**
   * Dispatches to whatever ConfigurationWorkflowRunService.runScheduled() was wired in via
   * setWorkflowRunCallback() - it, not this engine, owns actually queuing the run onto the target
   * south connector's own task queue (SouthConnector.enqueueWorkflowRun), so a scheduled workflow
   * run is interleaved with, never concurrent with, that connector's own scheduled reads. Silently
   * a no-op if nothing has been wired yet (shouldn't happen post-startup) - errors from the run
   * itself are the callback's own responsibility to log; this only guards against never awaiting it.
   */
  private triggerWorkflow(workflow: ConfigurationWorkflowEntity): void {
    if (!this.workflowRunCallback) {
      return;
    }
    this.workflowRunCallback(workflow.southId, workflow.id).catch((error: unknown) => {
      this._logger.error(`Error running scheduled configuration workflow "${workflow.name}" (${workflow.id}): ${(error as Error).message}`);
    });
  }

  setWorkflowRunCallback(callback: (southId: string, workflowId: string) => Promise<void>): void {
    this.workflowRunCallback = callback;
  }

  /**
   * Recomputes one south connector's contribution to workflowsByScanModeId from the database -
   * called once per south from start(), and again whenever that south's workflows change (create/
   * update/delete), mirroring reloadSouthItems' role for item-scan-mode grouping.
   */
  reloadWorkflows(southId: string): void {
    for (const [scanModeId, workflows] of this.workflowsByScanModeId) {
      const remaining = workflows.filter(workflow => workflow.southId !== southId);
      if (remaining.length > 0) {
        this.workflowsByScanModeId.set(scanModeId, remaining);
      } else {
        this.workflowsByScanModeId.delete(scanModeId);
      }
    }
    for (const workflow of this.configurationWorkflowRepository.findBySouthId(southId)) {
      if (!workflow.enabled || !workflow.scanMode) {
        continue;
      }
      const existing = this.workflowsByScanModeId.get(workflow.scanMode.id);
      if (existing) {
        existing.push(workflow);
      } else {
        this.workflowsByScanModeId.set(workflow.scanMode.id, [workflow]);
      }
    }
  }

  async createNorth(northId: string): Promise<NorthConnector<NorthSettings>> {
    const configuration = this.northConnectorRepository.findNorthById(northId)!;
    const north = buildNorth(
      configuration,
      this.certificateService,
      this.oIAnalyticsRegistrationRepository,
      createNorthOrchestrator(this.baseFolder, northId, configuration.name)
    );
    try {
      await initNorthCache(configuration.id, configuration.type, this.baseFolder);
    } catch (error: unknown) {
      // Still registered: its cache fails, but it can be managed and deleted. Its cache is prepared again at the next start
      this._logger.error(`Could not prepare the cache of North "${configuration.name}" (${configuration.id}): ${(error as Error).message}`);
    }
    if (this.northConnectors.has(configuration.id)) {
      this.northConnectors.get(configuration.id)!.metrics.destroy();
    }
    this.northConnectors.set(configuration.id, {
      north,
      metrics: new NorthConnectorMetricsService(north, this.northConnectorMetricsRepository)
    });
    return north;
  }

  startNorth(northId: string): void {
    const north = this.getNorth(northId).north;
    north.connectorConfiguration = this.northConnectorRepository.findNorthById(northId)!;
    north // Do not await here, so it can start all connectors without blocking the thread
      .start()
      .catch(error => {
        this._logger.error(
          `Error while starting North connector "${north.connectorConfiguration.name}" of type "${north.connectorConfiguration.type}" (${north.connectorConfiguration.id}): ${error.message}`
        );
      });
  }

  getNorth(northId: string): { north: NorthConnector<NorthSettings>; metrics: NorthConnectorMetricsService } {
    const north = this.northConnectors.get(northId);
    if (!north) {
      throw new NotFoundError(`Could not find North "${northId}" in engine`);
    }
    return north;
  }

  getNorthMetrics(northId: string): NorthConnectorMetrics {
    return this.getNorth(northId).metrics.metrics;
  }

  getAllNorthMetrics(): Record<string, NorthConnectorMetrics> {
    const metricsList: Record<string, NorthConnectorMetrics> = {};
    for (const [id, value] of this.northConnectors.entries()) {
      metricsList[id] = value.metrics.metrics;
    }
    return metricsList;
  }

  resetNorthMetrics(northId: string): void {
    return this.getNorth(northId).metrics.resetMetrics();
  }

  async reloadNorth(northEntity: NorthConnectorEntity<NorthSettings>) {
    await this.stopNorth(northEntity.id);
    const north = this.getNorth(northEntity.id).north;
    north.refreshLogger();
    this.startNorth(northEntity.id);
  }

  async stopNorth(northId: string): Promise<void> {
    const north = this.getNorth(northId).north;
    north.connectorConfiguration = this.northConnectorRepository.findNorthById(northId)!;
    await north.stop();
  }

  async deleteNorth(northEntity: NorthConnectorEntity<NorthSettings>): Promise<void> {
    const northConnector = this.getNorth(northEntity.id);
    await this.stopNorth(northEntity.id);
    // Nothing is cached any more into the cache removed below
    await northConnector.north.closeCacheQueue();
    // What the North did during the current period is still written to the metrics history, with an empty cache
    const counters = northConnector.metrics.takePeriodCounters();
    if (counters.runCount > 0) {
      this.deletedNorthPeriods.push({
        northId: northEntity.id,
        ...counters,
        contentsWaiting: 0,
        oldestContentAge: null,
        contentsToTransform: 0,
        cacheSize: 0,
        errorSize: 0,
        archiveSize: 0
      });
    }
    // Not opened again by a cache search or a retention still running: its folder could not be removed on Windows
    northConnector.north.disposeCache();
    await deleteNorthCache(northEntity.id, this.baseFolder);
    northConnector.metrics.destroy();
    this.northConnectors.delete(northEntity.id);
  }

  async createSouth(southId: string): Promise<SouthConnector<SouthSettings, SouthItemSettings>> {
    const configuration = this.southConnectorRepository.findSouthById(southId)!;
    const south = buildSouth(
      configuration,
      this.addContent.bind(this),
      path.join(this.baseFolder, 'cache', `south-${configuration.id}`),
      this.southCacheRepository,
      this.certificateService,
      this.oIAnalyticsRegistrationRepository
    );
    await initSouthCache(configuration.id, configuration.type, this.baseFolder);
    if (this.southConnectors.has(configuration.id)) {
      this.southConnectors.get(configuration.id)!.metrics.destroy();
    }
    this.southConnectors.set(configuration.id, {
      south,
      metrics: new SouthConnectorMetricsService(south, this.southConnectorMetricsRepository)
    });
    return south;
  }

  startSouth(southId: string): void {
    const south = this.getSouth(southId).south;
    south.connectorConfiguration = this.southConnectorRepository.findSouthById(southId)!;
    south.connectedEvent.removeAllListeners();
    south.connectedEvent.on('connected', async () => {
      if (south.hasSubscription()) {
        await south.updateSubscriptions();
      }
    });
    // Do not await here, so it can start all connectors without blocking the thread
    south.start().catch(error => {
      this._logger.error(
        `Error while starting South connector "${south.connectorConfiguration.name}" of type "${south.connectorConfiguration.type}" (${south.connectorConfiguration.id}): ${error.message}`
      );
    });
  }

  getSouth(southId: string): { south: SouthConnector<SouthSettings, SouthItemSettings>; metrics: SouthConnectorMetricsService } {
    const south = this.southConnectors.get(southId);
    if (!south) {
      throw new Error(`Could not find South "${southId}" in engine`);
    }
    return south;
  }

  hasSouth(southId: string): boolean {
    return this.southConnectors.has(southId);
  }

  getSouthMetrics(southId: string): SouthConnectorMetrics {
    return this.getSouth(southId).metrics.metrics;
  }

  getAllSouthMetrics(): Record<string, SouthConnectorMetrics> {
    const metricsList: Record<string, SouthConnectorMetrics> = {};
    for (const [id, value] of this.southConnectors.entries()) {
      metricsList[id] = value.metrics.metrics;
    }
    return metricsList;
  }

  /**
   * The metrics history of the period starting at `periodStart`, which just ended: what each connector and history query
   * did since the previous call (the deleted ones included), and the state of the North caches. Disabled connectors are
   * left out unless something happened, history queries unless they ran or sent something.
   */
  takeConnectorPeriodMetrics(periodStart: Instant): {
    souths: Array<SouthMetricsPeriod>;
    norths: Array<NorthMetricsPeriod>;
    historyQueries: Array<HistoryQueryMetricsPeriod>;
  } {
    const now = DateTime.now().toMillis();
    const souths: Array<SouthMetricsPeriod> = this.deletedSouthPeriods.map(deleted => ({ ...deleted, periodStart }));
    this.deletedSouthPeriods = [];
    for (const [southId, { south, metrics }] of this.southConnectors.entries()) {
      const counters = metrics.takePeriodCounters();
      if (south.connectorConfiguration.enabled || southPeriodHasActivity(counters)) {
        souths.push({ southId, periodStart, ...counters });
      }
    }
    const norths: Array<NorthMetricsPeriod> = this.deletedNorthPeriods.map(deleted => ({ ...deleted, periodStart }));
    this.deletedNorthPeriods = [];
    for (const [northId, { north, metrics }] of this.northConnectors.entries()) {
      const counters = metrics.takePeriodCounters();
      if (north.connectorConfiguration.enabled || counters.runCount > 0) {
        const { cache, error, archive } = metrics.getCacheSizes();
        const queue = metrics.getCacheQueue();
        norths.push({
          northId,
          periodStart,
          ...counters,
          contentsWaiting: queue.contents,
          oldestContentAge: oldestContentAge(queue.oldestCreatedAt, now),
          contentsToTransform: queue.contentsToTransform,
          cacheSize: cache,
          errorSize: error,
          archiveSize: archive
        });
      }
    }
    const historyQueries: Array<HistoryQueryMetricsPeriod> = this.deletedHistoryQueryPeriods.map(deleted => ({ ...deleted, periodStart }));
    this.deletedHistoryQueryPeriods = [];
    // The statuses are read from the configuration: the engine copy of a history query is only refreshed when it stops
    const statuses =
      this.historyQueries.size > 0
        ? new Map(this.historyQueryRepository.findAllStatuses().map(history => [history.id, history.status]))
        : new Map<string, HistoryQueryStatus>();
    for (const [historyQueryId, { metrics }] of this.historyQueries.entries()) {
      const counters = metrics.takePeriodCounters();
      const status = statuses.get(historyQueryId);
      if (status && historyQueryPeriodHasActivity(status, counters)) {
        const { cache, error, archive } = metrics.getNorthCacheSizes();
        const queue = metrics.getNorthCacheQueue();
        historyQueries.push({
          historyQueryId,
          periodStart,
          status,
          ...counters,
          contentsWaiting: queue.contents,
          oldestContentAge: oldestContentAge(queue.oldestCreatedAt, now),
          cacheSize: cache,
          errorSize: error,
          archiveSize: archive
        });
      }
    }
    return { souths, norths, historyQueries };
  }

  resetSouthMetrics(southId: string): void {
    return this.getSouth(southId).metrics.resetMetrics();
  }

  async reloadSouth(southConnector: SouthConnectorEntity<SouthSettings, SouthItemSettings>) {
    await this.stopSouth(southConnector.id);
    const south = this.getSouth(southConnector.id).south;
    south.refreshLogger();
    this.startSouth(southConnector.id);
  }

  /**
   * Restarts the connectors and history queries using a certificate which was just revoked (or reinstated), so that they stop
   * presenting or trusting it: they read it again as they start, and refuse it. Or renewed: they read and present its new
   * content. The registration reads its certificate at each use, the web server, the proxy server and the log exports are
   * restarted by `OIBusService.restartCertificateUsers`. After a revocation, the connectors and history queries checking the identity of their
   * server also reconnect, as they may be connected to a server presenting it (see `checkServerNotRevoked`), and the HTTP
   * connections kept open are closed.
   * @param authoritiesChanged a certification authority was revoked or reinstated, changing the ones the standard validation
   * trusts: the HTTP connections of the default agents are closed, and the clients using the standard validation reconnect too
   * (see `STANDARD_VALIDATION_TYPES`)
   */
  async restartCertificateUsers(usages: Array<CertificateUsage>, change: CertificateChange, authoritiesChanged = false): Promise<void> {
    const toRestart = usages.filter(usage => usage.id).map(usage => ({ type: usage.type, id: usage.id!, name: usage.name }));
    if (change === 'revoked' || authoritiesChanged) {
      clearProxyAgentCache();
      if (authoritiesChanged) {
        resetDefaultAgents();
      }
      const restarted = new Set(toRestart.map(usage => `${usage.type}:${usage.id}`));
      for (const usage of this.findServerIdentityCheckers(authoritiesChanged)) {
        if (!restarted.has(`${usage.type}:${usage.id}`)) {
          toRestart.push(usage);
        }
      }
    }
    await this.restartUsages(toRestart, CHANGE_DESCRIPTIONS[change]);
  }

  private async restartUsages(usages: Array<{ type: string; id: string; name: string }>, reason: string): Promise<void> {
    for (const usage of usages) {
      try {
        if (usage.type === 'south' && this.hasSouth(usage.id)) {
          await this.reloadSouth(this.southConnectorRepository.findSouthById(usage.id)!);
        } else if (usage.type === 'north' && this.northConnectors.has(usage.id)) {
          await this.reloadNorth(this.northConnectorRepository.findNorthById(usage.id)!);
        } else if (usage.type === 'history-query' && this.historyQueries.has(usage.id)) {
          await this.reloadHistoryQuery(this.historyQueryRepository.findHistoryById(usage.id)!, false);
        }
      } catch (error: unknown) {
        this._logger.error(`Error while restarting ${usage.type} "${usage.name}" after ${reason}: ${(error as Error).message}`);
      }
    }
  }

  /**
   * The running connectors and history queries checking the identity of their server (see the `serverIdentity` of manifests)
   * @param withStandardValidation also the ones validating the certificate of their server with the standard validation only
   * (see `STANDARD_VALIDATION_TYPES`)
   */
  private findServerIdentityCheckers(
    withStandardValidation = false
  ): Array<{ type: 'south' | 'north' | 'history-query'; id: string; name: string }> {
    const checks = (manifests: Array<{ id: string; serverIdentity?: string }>, type: string) =>
      (withStandardValidation && STANDARD_VALIDATION_TYPES.includes(type)) ||
      !!manifests.find(manifest => manifest.id === type)?.serverIdentity;
    return [
      ...Array.from(this.southConnectors.values())
        .map(({ south }) => south.connectorConfiguration)
        .filter(connector => connector.enabled && checks(southManifestList, connector.type))
        .map(connector => ({ type: 'south' as const, id: connector.id, name: connector.name })),
      ...Array.from(this.northConnectors.values())
        .map(({ north }) => north.connectorConfiguration)
        .filter(connector => connector.enabled && checks(northManifestList, connector.type))
        .map(connector => ({ type: 'north' as const, id: connector.id, name: connector.name })),
      ...Array.from(this.historyQueries.keys())
        .map(id => this.historyQueryRepository.findHistoryById(id))
        .filter(
          history =>
            !!history &&
            history.status === 'RUNNING' &&
            (checks(southManifestList, history.southType) || checks(northManifestList, history.northType))
        )
        .map(history => ({ type: 'history-query' as const, id: history!.id, name: history!.name }))
    ];
  }

  async reloadSouthItems(southConnector: Pick<SouthConnectorEntity<SouthSettings, SouthItemSettings>, 'id'>): Promise<void> {
    const south = this.getSouth(southConnector.id).south;
    // Only reload the items list — the connector's other settings (type, name, etc.) haven't
    // changed. Reassigned through the setter (rather than mutating .items in place) so South's
    // scan-mode-grouped-items cache is rebuilt from the new list.
    south.connectorConfiguration = {
      ...south.connectorConfiguration,
      items: this.southConnectorRepository.findAllItemsForSouth(southConnector.id)
    };
    if (south.isEnabled() && south.hasSubscription()) {
      await south.updateSubscriptions();
    }
  }

  async stopSouth(southId: string): Promise<void> {
    const south = this.getSouth(southId).south;
    south.connectorConfiguration = this.southConnectorRepository.findSouthById(southId)!;
    await south.stop();
    south.connectedEvent.removeAllListeners();
  }

  async deleteSouth(southEntity: SouthConnectorEntity<SouthSettings, SouthItemSettings>): Promise<void> {
    const southConnector = this.getSouth(southEntity.id);
    await this.stopSouth(southEntity.id);
    southConnector.south.markAsDeleted();
    // What the South did during the current period is still written to the metrics history
    const counters = southConnector.metrics.takePeriodCounters();
    if (southPeriodHasActivity(counters)) {
      this.deletedSouthPeriods.push({ southId: southEntity.id, ...counters });
    }
    this.updateNorthTransformerBySouth(southEntity.id);
    await deleteSouthCache(southEntity.id, this.baseFolder);
    southConnector.metrics.destroy();
    this.southConnectors.delete(southEntity.id);
  }

  async createHistoryQuery(historyId: string): Promise<HistoryQuery> {
    const configuration = this.historyQueryRepository.findHistoryById(historyId)!;
    const historyQuery = buildHistoryQuery(
      configuration,
      this.addContent.bind(this),
      this.baseFolder,
      this.southCacheRepository,
      this.certificateService,
      this.oIAnalyticsRegistrationRepository,
      createHistoryQueryOrchestrator(this.baseFolder, configuration.id, configuration.name)
    );
    try {
      await initHistoryQueryCache(configuration.id, configuration.northType, configuration.southType, this.baseFolder);
    } catch (error: unknown) {
      // Still registered: its cache fails, but it can be managed and deleted. Its cache is prepared again at the next start
      this._logger.error(
        `Could not prepare the cache of History query "${configuration.name}" (${configuration.id}): ${(error as Error).message}`
      );
    }

    if (this.historyQueries.has(configuration.id)) {
      this.historyQueries.get(configuration.id)!.metrics.destroy();
    }
    this.historyQueries.set(configuration.id, {
      historyQuery,
      metrics: new HistoryQueryMetricsService(historyQuery, this.historyQueryMetricsRepository)
    });
    return historyQuery;
  }

  getHistoryQuery(historyId: string): { historyQuery: HistoryQuery; metrics: HistoryQueryMetricsService } {
    const historyQuery = this.historyQueries.get(historyId);
    if (!historyQuery) {
      throw new Error(`Could not find History "${historyId}" in engine`);
    }
    return historyQuery;
  }

  startHistoryQuery(historyId: string): void {
    const historyQuery = this.getHistoryQuery(historyId).historyQuery;
    historyQuery.historyQueryConfiguration = this.historyQueryRepository.findHistoryById(historyId)!;
    historyQuery.finishEvent.removeAllListeners();
    historyQuery.finishEvent.on('finished', () => {
      this.historyQueryRepository.updateHistoryStatus(historyId, 'FINISHED');
      historyQuery.historyQueryConfiguration = this.historyQueryRepository.findHistoryById(historyId)!;
      this.oianalyticsMessageService.createFullHistoryQueriesMessageIfNotPending();
    });
    // Do not await here, so it can start all connectors without blocking the thread
    historyQuery.start().catch(error => {
      this._logger.error(
        `Error while starting History query "${historyQuery.historyQueryConfiguration.name}" of South type "${historyQuery.historyQueryConfiguration.southType}" and North type ${historyQuery.historyQueryConfiguration.northType} (${historyQuery.historyQueryConfiguration.id}): ${error.message}`
      );
    });
  }

  getHistoryMetrics(historyId: string): HistoryQueryMetrics {
    return this.getHistoryQuery(historyId).metrics.metrics;
  }

  async reloadHistoryQuery(historyQueryConfig: HistoryQueryEntity<SouthSettings, NorthSettings, SouthItemSettings>, resetCache: boolean) {
    const historyQuery = this.getHistoryQuery(historyQueryConfig.id).historyQuery;
    await this.stopHistoryQuery(historyQueryConfig.id);
    historyQuery.refreshLogger();
    if (resetCache) {
      await this.resetHistoryQueryCache(historyQueryConfig.id);
    }
    this.startHistoryQuery(historyQueryConfig.id);
  }

  async stopHistoryQuery(historyId: string): Promise<void> {
    const historyQuery = this.getHistoryQuery(historyId).historyQuery;
    historyQuery.historyQueryConfiguration = this.historyQueryRepository.findHistoryById(historyId)!;
    await historyQuery.stop();
    historyQuery.finishEvent.removeAllListeners();
  }

  async deleteHistoryQuery(historyEntity: HistoryQueryEntity<SouthSettings, NorthSettings, SouthItemSettings>): Promise<void> {
    const historyQuery = this.getHistoryQuery(historyEntity.id);
    await this.stopHistoryQuery(historyEntity.id);
    // What the history query did during the current period is still written to the metrics history, with an empty cache
    const counters = historyQuery.metrics.takePeriodCounters();
    if (historyQueryPeriodHasActivity(historyEntity.status, counters)) {
      this.deletedHistoryQueryPeriods.push({
        historyQueryId: historyEntity.id,
        status: historyEntity.status,
        ...counters,
        contentsWaiting: 0,
        oldestContentAge: null,
        cacheSize: 0,
        errorSize: 0,
        archiveSize: 0
      });
    }
    // Not opened again by a cache search or a retention still running: its folder could not be removed on Windows
    historyQuery.historyQuery.disposeCache();
    await deleteHistoryQueryCache(historyEntity.id, this.baseFolder);
    historyQuery.metrics.destroy();
    this.historyQueries.delete(historyEntity.id);
  }

  async resetHistoryQueryCache(historyId: string) {
    const history = this.getHistoryQuery(historyId);
    await history.historyQuery.resetCache();
    history.metrics.resetMetrics();
  }

  get logger() {
    return this._logger;
  }

  /**
   * Method called by South connectors to add content to the appropriate Norths: queued for every enabled North (see
   * `NorthConnector.queueContent`), the South only waits for the content to be queued, not for the Norths to cache it.
   * A file on disk is kept in the queue folder until every North has cached it: the South removes or moves its file once
   * this returns. It throws when the file cannot be kept, or when none of the Norths which use it takes it (their caches
   * are full): the South must then leave the file at its source, to send it again later. A file taken by some of them only is
   * not sent again.
   */
  async addContent(
    southId: string,
    data: OIBusContent,
    queryTime: Instant,
    items: Array<SouthConnectorItemEntity<SouthItemSettings>> | Array<HistoryQueryItemEntity<SouthItemSettings>>,
    queryStartTime?: Instant | null,
    queryEndTime?: Instant | null
  ) {
    const norths = Array.from(this.northConnectors.values())
      .map(({ north }) => north)
      .filter(north => north.isEnabled());
    if (norths.length === 0) {
      return;
    }
    const source: CacheMetadataSource = {
      source: 'south',
      southId,
      southName: this.southConnectors.get(southId)?.south.connectorConfiguration.name ?? '',
      queryTime,
      queryStartTime: queryStartTime ?? null,
      queryEndTime: queryEndTime ?? null,
      items
    };
    let content = data;
    let fileSize = 0;
    let done = () => undefined as void;
    if (data.type === 'file' && data.content === undefined) {
      const keptFile = await keepQueuedFile(data.filePath!, this.contentQueueFolder);
      // The name of the file of the South is still used for the cache
      content = { type: 'file', filePath: keptFile.path, filename: data.filename ?? path.basename(data.filePath!) };
      fileSize = keptFile.size;
      done = releaseQueuedFileAfter(keptFile.path, norths.length, this._logger);
    }
    const size = estimateContentSize(content);
    // Every North is given the content, whether the others take it or not
    const taken = new Set(norths.filter(north => north.queueContent({ data: content, source, size, fileSize, done })));
    if (data.type !== 'file' || data.content !== undefined) {
      return;
    }
    // A North without transformer for this content takes it too, but does not cache it
    const users = norths.filter(north => north.usesContentOf(source));
    if (users.length > 0 && !users.some(north => taken.has(north))) {
      throw new Error(`No North connector can cache the file "${data.filename ?? path.basename(data.filePath!)}": their cache is full`);
    }
  }

  /**
   * Add content to a north connector from the OIBus API endpoints
   */
  async addExternalContent(northId: string, dataSourceId: string, data: OIBusContent): Promise<void> {
    const north = this.northConnectors.get(northId);
    if (north && north.north.isEnabled()) {
      await north.north.cacheContent(data, { source: 'oibus-api', dataSourceId });
    }
  }

  async searchCacheContent(type: 'north' | 'history', id: string, searchParams: CacheSearchParam): Promise<CacheSearchResult> {
    if (type === 'north') {
      const result = await this.getNorth(id).north.searchCacheContent(searchParams);
      return {
        metrics: this.getNorthMetrics(id)!,
        ...result
      };
    }
    const result = await this.getHistoryQuery(id).historyQuery.searchCacheContent(searchParams);
    return {
      metrics: this.getHistoryMetrics(id)!.north,
      ...result
    };
  }

  async getFileFromCache(type: 'north' | 'history', id: string, folder: DataFolderType, filename: string): Promise<FileCacheContent> {
    if (type === 'north') {
      return await this.getNorth(id).north.getFileFromCache(folder, filename);
    }
    return await this.getHistoryQuery(id).historyQuery.getFileFromCache(folder, filename);
  }

  async updateCacheContent(type: 'north' | 'history', id: string, updateCommand: CacheContentUpdateCommand): Promise<void> {
    if (type === 'north') {
      return await this.getNorth(id).north.updateCacheContent(updateCommand);
    }
    await this.getHistoryQuery(id).historyQuery.updateCacheContent(updateCommand);
  }

  /** Remove the content errored or archived for longer than its retention duration, in hours (0: kept forever). */
  async removeExpiredCacheContent(
    type: 'north' | 'history',
    id: string,
    errorRetentionDuration: number,
    archiveRetentionDuration: number
  ): Promise<void> {
    if (type === 'north') {
      return await this.getNorth(id).north.removeExpiredCacheContent(errorRetentionDuration, archiveRetentionDuration);
    }
    await this.getHistoryQuery(id).historyQuery.removeExpiredCacheContent(errorRetentionDuration, archiveRetentionDuration);
  }

  /** Called by ScanModeService.create() — install the new scan mode's shared schedule. */
  createScanMode(scanMode: ScanMode): void {
    this.scheduleScanMode(scanMode);
  }

  /** Called by ScanModeService.update() when the schedule changed — replace the one affected entry. */
  updateScanMode(scanMode: ScanMode): void {
    this.scheduleScanMode(scanMode);
  }

  /** Called by ScanModeService.delete() — stop and remove the scan mode's shared schedule. */
  deleteScanMode(scanModeId: string): void {
    this.unscheduleScanMode(scanModeId);
  }

  /** When the timer of an interval scan mode was started, null when it is not scheduled (or is a cron one) */
  getIntervalOrigin(scanModeId: string): DateTime | null {
    return this.intervalOriginByScanModeId.get(scanModeId) ?? null;
  }

  /**
   * When a South connector is removed, it has also been removed from the subscription list.
   * The North configuration must thus be reloaded
   */
  updateNorthTransformerBySouth(southId: string) {
    for (const north of this.northConnectors.values()) {
      if (
        north.north.connectorConfiguration.transformers.find(
          element => element.source.type === 'south' && element.source.south.id === southId
        )
      ) {
        north.north.connectorConfiguration = this.northConnectorRepository.findNorthById(north.north.connectorConfiguration.id)!;
      }
    }
  }

  updateNorthConfiguration(northId: string) {
    const north = this.getNorth(northId);
    north.north.connectorConfiguration = this.northConnectorRepository.findNorthById(northId)!;
  }

  async reloadTransformer(transformerId: string): Promise<void> {
    for (const north of this.northConnectors.values()) {
      if (north.north.connectorConfiguration.transformers.some(t => t.transformer.id === transformerId)) {
        this.logger.debug(
          `Custom transformer "${transformerId}" code changed; reloading north connector "${north.north.connectorConfiguration.name}"`
        );
        north.north.connectorConfiguration = this.northConnectorRepository.findNorthById(north.north.connectorConfiguration.id)!;
      }
    }
    for (const { historyQuery } of this.historyQueries.values()) {
      if (historyQuery.historyQueryConfiguration.northTransformers.some(t => t.transformer.id === transformerId)) {
        this.logger.debug(
          `Custom transformer "${transformerId}" code changed; reloading history query "${historyQuery.historyQueryConfiguration.name}"`
        );
        await this.reloadHistoryQuery(historyQuery.historyQueryConfiguration, false);
      }
    }
  }

  async removeAndReloadTransformer(transformerId: string, updatedBy: string): Promise<void> {
    const affectedNorthIds: Array<string> = [];
    for (const north of this.northConnectors.values()) {
      if (north.north.connectorConfiguration.transformers.some(t => t.transformer.id === transformerId)) {
        affectedNorthIds.push(north.north.connectorConfiguration.id);
      }
    }
    const affectedHistoryConfigs: Array<HistoryQueryEntity<SouthSettings, NorthSettings, SouthItemSettings>> = [];
    for (const { historyQuery } of this.historyQueries.values()) {
      if (historyQuery.historyQueryConfiguration.northTransformers.some(t => t.transformer.id === transformerId)) {
        affectedHistoryConfigs.push(historyQuery.historyQueryConfiguration);
      }
    }

    if (affectedNorthIds.length > 0 || affectedHistoryConfigs.length > 0) {
      this.logger.debug(
        `Custom transformer "${transformerId}" manifest changed; removing transformer from ` +
          `${affectedNorthIds.length} north connector(s) and ${affectedHistoryConfigs.length} history query(ies)`
      );
    }

    this.northConnectorRepository.removeTransformersByTransformerId(transformerId, updatedBy);
    this.historyQueryRepository.removeTransformersByTransformerId(transformerId, updatedBy);

    for (const northId of affectedNorthIds) {
      this.updateNorthConfiguration(northId);
    }
    for (const config of affectedHistoryConfigs) {
      await this.reloadHistoryQuery(config, false);
    }
  }
}
