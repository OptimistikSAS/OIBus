import { delay, generateIntervals } from '../service/utils';
import NorthConnector from '../north/north-connector';
import SouthConnector from '../south/south-connector';
import { SouthItemSettings, SouthSettings } from '../../shared/model/south-settings.model';
import { NorthSettings } from '../../shared/model/north-settings.model';
import {
  CacheContentUpdateCommand,
  CacheMetadata,
  CacheMetadataSource,
  CacheSearchParam,
  CacheSearchResult,
  DataFolderType,
  FileCacheContent,
  OIBusContent,
  OIBusTimeValue
} from '../../shared/model/engine.model';
import { HistoryQueryEntity } from '../model/histor-query.model';
import { EventEmitter } from 'node:events';
import { Instant } from '../model/types';
import { ScanMode } from '../model/scan-mode.model';
import { CacheSize } from '../model/engine.model';
import TypedEventEmitter from '../service/typed-event-emitter';
import type { ILogger } from '../model/logger.model';
import { loggerService } from '../service/logger/logger.service';
import { Interval } from '../../shared/model/types';
import { ScanMode } from '../model/scan-mode.model';
import HistoryQueryStoppedError from './history-query-stopped-error';

const FINISH_INTERVAL = 5000;

/** Events published by a History Query's {@link HistoryQuery.metricsEvent} (relayed from its north/south). */
export interface HistoryMetricsEvents {
  'north-connect': { lastConnection: Instant };
  'north-run-start': { lastRunStart: Instant };
  'north-run-end': { lastRunDuration: number; metadata: CacheMetadata; action: 'sent' | 'errored' | 'archived' };
  'north-cache-size': CacheSize;
  'north-cache-content-size': number;
  'south-connect': { lastConnection: Instant };
  'south-run-start': { lastRunStart: Instant };
  'south-run-end': { lastRunDuration: number };
  'south-history-query-start': { running: boolean };
  'south-history-query-interval': {
    running: boolean;
    intervalProgress: number;
    currentIntervalStart: Instant;
    currentIntervalEnd: Instant;
    currentIntervalNumber: number;
    numberOfIntervals: number;
  };
  'south-history-query-stop': { running: boolean };
  'south-add-values': { numberOfValuesRetrieved: number; lastValueRetrieved: OIBusTimeValue | null };
  'south-add-file': { lastFileRetrieved: string };
}

export default class HistoryQuery {
  private finishInterval: NodeJS.Timeout | null = null;
  // Aborted on stop and renewed on start. Its signal ends the wait for cache space of the run in progress (see
  // cacheContent), and tells a run whether the history query was stopped since it started
  private stopController = new AbortController();
  private logger!: ILogger;
  private intervals: Array<Interval> = [];

  public metricsEvent: TypedEventEmitter<HistoryMetricsEvents> = new TypedEventEmitter<HistoryMetricsEvents>();
  public finishEvent: EventEmitter = new EventEmitter();

  constructor(
    private historyConfiguration: HistoryQueryEntity<SouthSettings, NorthSettings, SouthItemSettings>,
    private north: NorthConnector<NorthSettings>,
    private south: SouthConnector<SouthSettings, SouthItemSettings>
  ) {
    this.logger = loggerService.createChildLogger('history-query', this.historyConfiguration.id, this.historyConfiguration.name);
    this.intervals = generateIntervals(
      historyConfiguration.queryTimeRange.startTime,
      historyConfiguration.queryTimeRange.endTime,
      historyConfiguration.queryTimeRange.maxReadInterval
    );
  }

  /** Live north cache/error/archive folder sizes, read from the cache service (the authoritative source). */
  getNorthCacheSizes(): CacheSize {
    return this.north.getCacheSizes();
  }

  /**
   * Relay a scan-mode tick to the north, which decides whether the scan mode is its caching
   * trigger. Only the north is ticked: the south side of a history query is a one-shot backfill
   * driven by its own completion loop, not by a scan mode.
   */
  triggerNorth(scanMode: ScanMode): void {
    this.north.trigger(scanMode);
  }

  /**
   * Cache the content retrieved by the south, once the north cache is below its maximum size. Unlike a live south, a
   * history query can wait: `cacheContent` would otherwise drop the content, and the south would go on with the next
   * interval, so the history query finished with gaps. Waiting holds the south back until the north catches up.
   */
  async cacheContent(data: OIBusContent, source: CacheMetadataSource): Promise<void> {
    await this.north.waitForCacheSpace(this.stopController.signal);
    await this.north.cacheContent(data, source);
  }

  async start(): Promise<void> {
    this.stopController = new AbortController();
    this.north.metricsEvent.on('connect', (data: { lastConnection: Instant }) => {
      this.metricsEvent.emit('north-connect', data);
    });
    this.north.metricsEvent.on('run-start', (data: { lastRunStart: Instant }) => {
      this.metricsEvent.emit('north-run-start', data);
    });
    this.north.metricsEvent.on(
      'run-end',
      (data: { lastRunDuration: number; metadata: CacheMetadata; action: 'sent' | 'errored' | 'archived' }) => {
        this.metricsEvent.emit('north-run-end', data);
      }
    );
    this.north.metricsEvent.on('cache-size', (cacheSize: { cache: number; error: number; archive: number }) => {
      this.metricsEvent.emit('north-cache-size', cacheSize);
    });
    this.north.metricsEvent.on('cache-content-size', (cachedSize: number) => {
      this.metricsEvent.emit('north-cache-content-size', cachedSize);
    });
    await this.north.start();

    this.south.connectedEvent.on('connected', () => {
      // Kept by this run: a restart of the history query renews the controller, not the retry below (south restart only)
      const stopSignal = this.stopController.signal;
      this.metricsEvent.emit('south-history-query-start', { running: true });
      this.south!.historyQueryHandler(
        this.historyConfiguration.items
          .filter(item => item.enabled)
          .map(item => ({
            ...item,
            group: null,
            syncWithGroup: false,
            scanMode: {
              id: 'history',
              name: 'history',
              description: '',
              type: 'cron',
              cron: '',
              interval: null,
              activationWindow: null,
              createdBy: '',
              updatedBy: '',
              createdAt: '',
              updatedAt: ''
            },
            maxReadInterval: this.historyConfiguration.queryTimeRange.maxReadInterval,
            readDelay: this.historyConfiguration.queryTimeRange.readDelay,
            startTimeOffset: null,
            endTimeOffset: null,
            recoveryStrategy: null
          })),
        this.historyConfiguration.queryTimeRange.startTime,
        this.historyConfiguration.queryTimeRange.endTime
      )
        .then(() => {
          this.metricsEvent.emit('south-history-query-stop', { running: false });
        })
        .catch(async error => {
          if (stopSignal.aborted) {
            // Interrupted by a stop (pause, settings update...): not an error, but no longer running
            this.logger.debug(`History query interrupted by a stop. ${error}`);
            // Unless restarted since (renewed controller): the run of the restart is the one running now
            if (stopSignal === this.stopController.signal) {
              this.metricsEvent.emit('south-history-query-stop', { running: false });
            }
            return;
          }
          this.logger.error(`Error while executing history query. ${error}`);
          await delay(FINISH_INTERVAL);
          // Not when the history query was stopped meanwhile, even if restarted since: the restart already queries
          // again, restarting the south once more would run a second history query alongside it
          if (this.historyConfiguration.status === 'RUNNING' && !stopSignal.aborted) {
            await this.south!.stop();
            await this.south!.start();
          }
        });
      if (this.finishInterval) {
        clearInterval(this.finishInterval);
      }
      this.finishInterval = setInterval(this.finish.bind(this), FINISH_INTERVAL);
    });
    this.south.metricsEvent.on('connect', (data: { lastConnection: Instant }) => {
      this.metricsEvent.emit('south-connect', data);
    });
    this.south.metricsEvent.on('run-start', (data: { lastRunStart: Instant }) => {
      this.metricsEvent.emit('south-run-start', data);
    });
    this.south.metricsEvent.on('run-end', (data: { lastRunDuration: number }) => {
      this.metricsEvent.emit('south-run-end', data);
    });
    this.south.metricsEvent.on('history-query-interval', (data: { currentIntervalStart: Instant; currentIntervalEnd: Instant }) => {
      this.metricsEvent.emit('south-history-query-interval', this.computeCurrentProgress(data));
    });
    this.south.metricsEvent.on('add-values', (data: { numberOfValuesRetrieved: number; lastValueRetrieved: OIBusTimeValue | null }) => {
      this.metricsEvent.emit('south-add-values', data);
    });
    this.south.metricsEvent.on('add-file', (data: { lastFileRetrieved: string }) => {
      this.metricsEvent.emit('south-add-file', data);
    });
    await this.south.start();
  }

  async stop(): Promise<void> {
    // Before stopping the south, which waits for its run: the north cache may never empty (destination down...). The run
    // ends without saving its progress, so the interval is queried again on restart
    this.stopController.abort(new HistoryQueryStoppedError());
    if (this.finishInterval) {
      clearInterval(this.finishInterval);
      this.finishInterval = null;
    }

    this.south.connectedEvent.removeAllListeners();
    await this.south.stop();
    this.south.metricsEvent.removeAllListeners();
    await this.north.stop();
    this.north.metricsEvent.removeAllListeners();
  }

  async resetCache(): Promise<void> {
    await this.south.resetCache();
    await this.north.resetCache();
  }

  async finish(): Promise<void> {
    if (this.north.isCacheEmpty() && !this.south.historyIsRunning) {
      this.logger.info(`Finish History query "${this.historyConfiguration.name}" (${this.historyConfiguration.id})`);
      await this.stop();
      this.finishEvent.emit('finished');
    } else {
      this.logger.trace(`History query "${this.historyConfiguration.name}" is still running`);
    }
  }

  refreshLogger(): void {
    this.logger = loggerService.createChildLogger('history-query', this.historyConfiguration.id, this.historyConfiguration.name);
  }

  get historyQueryConfiguration() {
    return this.historyConfiguration;
  }

  set historyQueryConfiguration(historyQueryConfiguration: HistoryQueryEntity<SouthSettings, NorthSettings, SouthItemSettings>) {
    this.historyConfiguration = historyQueryConfiguration;
    this.south.connectorConfiguration = {
      id: historyQueryConfiguration.id,
      name: historyQueryConfiguration.name,
      description: historyQueryConfiguration.description,
      enabled: historyQueryConfiguration.status === 'RUNNING',
      type: historyQueryConfiguration.southType,
      settings: historyQueryConfiguration.southSettings,
      items: [],
      groups: [],
      createdBy: historyQueryConfiguration.createdBy,
      updatedBy: historyQueryConfiguration.updatedBy,
      createdAt: historyQueryConfiguration.createdAt,
      updatedAt: historyQueryConfiguration.updatedAt
    };
    this.north.connectorConfiguration = {
      id: historyQueryConfiguration.id,
      name: historyQueryConfiguration.name,
      description: historyQueryConfiguration.description,
      enabled: historyQueryConfiguration.status === 'RUNNING',
      type: historyQueryConfiguration.northType,
      settings: historyQueryConfiguration.northSettings,
      caching: historyQueryConfiguration.caching,
      transformers: historyQueryConfiguration.northTransformers.map(element => ({
        id: element.id,
        transformer: element.transformer,
        options: element.options,
        items: element.items,
        source: {
          type: 'south',
          south: {
            id: historyQueryConfiguration.id,
            name: historyQueryConfiguration.name,
            type: historyQueryConfiguration.southType,
            description: historyQueryConfiguration.description,
            enabled: historyQueryConfiguration.status === 'RUNNING',
            createdBy: historyQueryConfiguration.createdBy,
            updatedBy: historyQueryConfiguration.updatedBy,
            createdAt: historyQueryConfiguration.createdAt,
            updatedAt: historyQueryConfiguration.updatedAt
          },
          items: element.items,
          group: undefined
        }
      })),
      createdBy: historyQueryConfiguration.createdBy,
      updatedBy: historyQueryConfiguration.updatedBy,
      createdAt: historyQueryConfiguration.createdAt,
      updatedAt: historyQueryConfiguration.updatedAt
    };
  }

  async searchCacheContent(searchParams: CacheSearchParam): Promise<Omit<CacheSearchResult, 'metrics'>> {
    return await this.north.searchCacheContent(searchParams);
  }

  async getFileFromCache(folder: DataFolderType, filename: string): Promise<FileCacheContent> {
    return await this.north.getFileFromCache(folder, filename);
  }

  async updateCacheContent(updateCommand: CacheContentUpdateCommand): Promise<void> {
    await this.north.updateCacheContent(updateCommand);
  }

  private computeCurrentProgress(data: { currentIntervalStart: Instant; currentIntervalEnd: Instant }): {
    running: boolean;
    intervalProgress: number;
    currentIntervalStart: Instant;
    currentIntervalEnd: Instant;
    currentIntervalNumber: number;
    numberOfIntervals: number;
  } {
    // this.intervals is the full, fixed breakdown of the history query's configured time range
    // (oldest to newest), computed once in the constructor. It's independent of the south
    // connector's own per-run sub-intervals (which vary with recovery strategy and cache state),
    // so counting how many of its slots are fully covered by currentIntervalEnd gives a stable
    // overall progress measure across restarts.
    const numberOfIntervals = this.intervals.length || 1;
    const currentIntervalNumber = this.countIntervalsEndingBefore(data.currentIntervalEnd);
    return {
      running: true,
      intervalProgress: currentIntervalNumber / numberOfIntervals,
      currentIntervalStart: data.currentIntervalStart,
      currentIntervalEnd: data.currentIntervalEnd,
      currentIntervalNumber,
      numberOfIntervals
    };
  }

  /**
   * Count the intervals which end at or before the given instant. This runs on each interval read by the south, and a long
   * time range has hundreds of thousands of them: a binary search is possible because the constructor always generates
   * this.intervals from oldest to newest, whatever the recovery strategy of the items is.
   */
  private countIntervalsEndingBefore(instant: Instant): number {
    let low = 0;
    let high = this.intervals.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (this.intervals[middle].end <= instant) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return low;
  }
}
