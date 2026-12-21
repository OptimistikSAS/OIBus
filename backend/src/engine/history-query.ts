import { EventEmitter } from 'node:events';

import type { OIBusContent, OIBusRecord } from '../../shared/model/common/content.model';
import type { Interval } from '../../shared/model/common/types';
import type { NorthSettings } from '../../shared/model/connector/north-settings.model';
import type { SouthItemSettings, SouthSettings } from '../../shared/model/connector/south-settings.model';
import type {
  CacheContentUpdateCommand,
  CacheMetadata,
  CacheSearchParam,
  CacheSearchResult,
  DataFolderType,
  FileCacheContent,
  HistoryQueryItemStatus
} from '../../shared/model/domain/engine.model';
import { DEFAULT_NORTH_CACHE_QUEUE_LIMITS } from '../../shared/model/domain/engine.model';

import type { CacheQueueState } from '../model/cache.service.model';
import type { CacheMetadataSource, CacheSize } from '../model/engine.model';
import type { HistoryQueryEntity } from '../model/histor-query.model';
import type { ILogger } from '../model/logger.model';
import type { ScanMode } from '../model/scan-mode.model';
import type { SouthConnectorItemEntity } from '../model/south-connector.model';
import type { Instant } from '../model/types';
import type NorthConnector from '../north/north-connector';
import { loggerService } from '../service/logger/logger.service';
import type ServerIdentityVerifier from '../service/server-identity-verifier';
import TypedEventEmitter from '../service/typed-event-emitter';
import { delay, generateIntervals } from '../service/utils';
import type SouthConnector from '../south/south-connector';
import type { SouthMetricsEvents } from '../south/south-connector';
import HistoryQueryStoppedError from './history-query-stopped-error';

const FINISH_INTERVAL = 5000;

// Per-item runtime status is tracked across a history query run, for progress-monitoring UIs, using
// the canonical `HistoryQueryItemStatus` shape from `../../shared/model/engine.model` (shared with
// the frontend). It's seeded at `start()` from the south connector's persisted cache snapshot
// (`getHistoryQuerySnapshot`) so a resumed run reflects the correct starting point instead of
// looking like it starts from scratch, then kept live via the `history-query-item-start` /
// `add-values` / `add-file` / `south-history-query-stop` events.

/** Events published by a History Query's {@link HistoryQuery.metricsEvent} (relayed from its north/south). */
export interface HistoryMetricsEvents {
  'north-connect': { lastConnection: Instant };
  'north-disconnect': { expected: boolean };
  'north-run-start': { lastRunStart: Instant };
  'north-run-end': { lastRunDuration: number; metadata: CacheMetadata; action: 'sent' | 'errored' | 'archived' };
  'north-cache-size': CacheSize;
  'north-cache-content-size': number;
  'south-connect': { lastConnection: Instant };
  'south-disconnect': { expected: boolean };
  'south-run-start': { lastRunStart: Instant };
  'south-run-end': { lastRunDuration: number };
  'south-history-query-start': { running: boolean };
  'south-history-query-interval': {
    running: boolean;
    // Ratcheted progress against the whole, fixed configured time range — never regresses, even
    // when a multi-item connector moves on to an item whose own window starts well before where
    // the previous item left off.
    intervalProgress: number;
    currentIntervalStart: Instant;
    currentIntervalEnd: Instant;
    currentIntervalNumber: number;
    numberOfIntervals: number;
    // Item identity, only set for SOUTH_SINGLE_ITEMS connectors (items queried one at a time).
    itemName?: string;
    currentItemNumber?: number;
    numberOfItems?: number;
    // Progress scoped to the CURRENT item's own interval list (raw, not ratcheted) — resets to
    // (close to) 0 for every new item, unlike `intervalProgress`.
    itemIntervalProgress?: number;
    // Raw pass-through of the current lead's own interval index/total (not ratcheted), for display
    // purposes (e.g. "12 / 34"). Same source data as `itemIntervalProgress`, just surfaced raw.
    itemIntervalNumber?: number;
    itemNumberOfIntervals?: number;
  };
  'south-history-query-stop': { running: boolean };
  // Emitted once per item (SOUTH_SINGLE_ITEMS connectors only), when the run moves to a new item —
  // carries the full up-to-date itemsStatus array so the UI never needs to reconstruct it itself.
  'south-history-query-item': {
    itemName: string;
    currentItemNumber: number;
    numberOfItems: number;
    itemsStatus: Array<HistoryQueryItemStatus>;
  };
  'south-add-values': { numberOfValuesRetrieved: number; lastValueRetrieved: OIBusRecord | null; newestValueTimestamp: Instant | null };
  'south-add-file': { lastFileRetrieved: string };
}

export default class HistoryQuery {
  private finishInterval: NodeJS.Timeout | null = null;
  // Aborted on stop and renewed on start. Its signal ends the wait for cache space of the run in progress (see
  // cacheContent), and tells a run whether the history query was stopped since it started
  private stopController = new AbortController();
  private logger!: ILogger;
  private intervals: Array<Interval> = [];
  // Ratcheted high-water mark of `currentIntervalEnd` seen so far. Never allowed to regress — see
  // `computeCurrentProgress`. Seeded at `start()` from the persisted south cache so a resumed run
  // doesn't visually restart from zero.
  private maxIntervalEndReached: Instant | null = null;
  // Per-item runtime status, keyed by itemId. Seeded at `start()`, then kept live via item-start /
  // add-values / add-file / stop events.
  private itemsStatus: Map<string, HistoryQueryItemStatus> = new Map<string, HistoryQueryItemStatus>();

  public metricsEvent: TypedEventEmitter<HistoryMetricsEvents> = new TypedEventEmitter<HistoryMetricsEvents>();
  public finishEvent: EventEmitter = new EventEmitter();

  private historyConfiguration: HistoryQueryEntity<SouthSettings, NorthSettings, SouthItemSettings>;
  private north: NorthConnector<NorthSettings>;
  private south: SouthConnector<SouthSettings, SouthItemSettings>;

  constructor(
    historyConfiguration: HistoryQueryEntity<SouthSettings, NorthSettings, SouthItemSettings>,
    north: NorthConnector<NorthSettings>,
    south: SouthConnector<SouthSettings, SouthItemSettings>
  ) {
    this.historyConfiguration = historyConfiguration;
    this.north = north;
    this.south = south;
    this.logger = loggerService.createChildLogger('history-query', this.historyConfiguration.id, this.historyConfiguration.name);
    this.intervals = generateIntervals(
      historyConfiguration.queryTimeRange.startTime,
      historyConfiguration.queryTimeRange.endTime,
      historyConfiguration.queryTimeRange.maxReadInterval
    );
  }

  /** What checks the identity of the server of a side of the history query (see `SouthConnector.serverIdentityVerifier`). */
  getServerIdentityVerifier(side: 'south' | 'north'): ServerIdentityVerifier {
    return side === 'south' ? this.south.serverIdentityVerifier : this.north.serverIdentityVerifier;
  }

  /** Live north cache/error/archive folder sizes, read from the cache service (the authoritative source). */
  getNorthCacheSizes(): CacheSize {
    return this.north.getCacheSizes();
  }

  /** The number of contents waiting in the north cache to be sent, and the creation time of the oldest one */
  getNorthCacheQueue(): CacheQueueState {
    return this.north.getCacheQueue();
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
    // The signal also ends the wait for the transformation of a large file
    await this.north.cacheContent(data, source, this.stopController.signal);
  }

  async start(): Promise<void> {
    this.stopController = new AbortController();
    this.north.metricsEvent.on('connect', (data: { lastConnection: Instant }) => {
      this.metricsEvent.emit('north-connect', data);
    });
    this.north.metricsEvent.on('disconnect', (data: { expected: boolean }) => {
      this.metricsEvent.emit('north-disconnect', data);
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

    const southItems = this.buildSouthItems();
    this.seedItemsStatus(southItems);

    this.south.connectedEvent.on('connected', () => {
      // Kept by this run: a restart of the history query renews the controller, not the retry below (south restart only)
      const stopSignal = this.stopController.signal;
      this.metricsEvent.emit('south-history-query-start', { running: true });
      this.south!.historyQueryHandler(
        southItems,
        this.historyConfiguration.queryTimeRange.startTime,
        this.historyConfiguration.queryTimeRange.endTime
      )
        .then(() => {
          // The run completed normally: whichever item was still marked 'running' is done. If we're
          // in the middle of stopping, leave it as 'running' so a resumed run picks it back up.
          if (!stopSignal.aborted) {
            for (const status of this.itemsStatus.values()) {
              if (status.status === 'running') {
                status.status = 'done';
              }
            }
          }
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
    this.south.metricsEvent.on('disconnect', (data: { expected: boolean }) => {
      this.metricsEvent.emit('south-disconnect', data);
    });
    this.south.metricsEvent.on('run-start', (data: { lastRunStart: Instant }) => {
      this.metricsEvent.emit('south-run-start', data);
    });
    this.south.metricsEvent.on('run-end', (data: { lastRunDuration: number }) => {
      this.metricsEvent.emit('south-run-end', data);
    });
    this.south.metricsEvent.on(
      'history-query-interval',
      (data: {
        currentIntervalStart: Instant;
        currentIntervalEnd: Instant;
        currentIntervalNumber?: number;
        numberOfIntervals?: number;
        itemName?: string;
        currentItemNumber?: number;
        numberOfItems?: number;
      }) => {
        this.metricsEvent.emit('south-history-query-interval', this.computeCurrentProgress(data));
      }
    );
    this.south.metricsEvent.on(
      'history-query-item-start',
      (data: { itemName: string; currentItemNumber: number; numberOfItems: number }) => {
        for (const status of this.itemsStatus.values()) {
          if (status.status === 'running') {
            status.status = 'done';
          }
        }
        const currentStatus = Array.from(this.itemsStatus.values()).find(status => status.itemName === data.itemName);
        if (currentStatus) {
          currentStatus.status = 'running';
        }
        this.metricsEvent.emit('south-history-query-item', {
          itemName: data.itemName,
          currentItemNumber: data.currentItemNumber,
          numberOfItems: data.numberOfItems,
          itemsStatus: Array.from(this.itemsStatus.values())
        });
      }
    );
    this.south.metricsEvent.on('add-values', (data: SouthMetricsEvents['add-values']) => {
      // The last record of a point-based source carries its instant
      const lastTimestamp = data.lastValueRetrieved?.timestamp;
      this.updateRunningItemStatus(data.numberOfValuesRetrieved, typeof lastTimestamp === 'string' ? lastTimestamp : null);
      this.metricsEvent.emit('south-add-values', data);
    });
    this.south.metricsEvent.on('add-file', (data: { lastFileRetrieved: string }) => {
      this.updateRunningItemStatus(1, null);
      this.metricsEvent.emit('south-add-file', data);
    });
    await this.south.start();
  }

  /**
   * Build the SouthConnectorItemEntity-shaped item list `historyQueryHandler` / `getHistoryQuerySnapshot`
   * expect, from the history query's own configured items — adding the synthetic 'history' scan mode
   * and the query-time-range-derived interval settings every history query item shares.
   */
  private buildSouthItems(): Array<SouthConnectorItemEntity<SouthItemSettings>> {
    return this.historyConfiguration.items
      .filter(item => item.enabled)
      .map(item => ({
        ...item,
        group: null,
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
        recoveryStrategy: null,
        emptyIntervalStrategy: null,
        cachingStrategy: null,
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null
      }));
  }

  /**
   * Seed `maxIntervalEndReached` and `itemsStatus` from the south connector's persisted cache
   * snapshot, so a resumed run reflects the correct starting point (progress bar, per-item status)
   * instead of visually restarting from zero.
   */
  private seedItemsStatus(items: Array<SouthConnectorItemEntity<SouthItemSettings>>): void {
    const snapshot = this.south.getHistoryQuerySnapshot(items);
    this.maxIntervalEndReached = snapshot.items.reduce<Instant | null>((max, item) => {
      if (!item.trackedInstant) return max;
      return !max || item.trackedInstant > max ? item.trackedInstant : max;
    }, null);
    this.itemsStatus = new Map(
      snapshot.items.map(item => [
        item.itemId,
        {
          itemId: item.itemId,
          itemName: item.itemName,
          status: (item.trackedInstant && item.trackedInstant >= this.historyConfiguration.queryTimeRange.endTime
            ? 'done'
            : 'pending') as HistoryQueryItemStatus['status'],
          lastValueTimestamp: item.trackedInstant,
          recordsCount: 0
        }
      ])
    );
  }

  /** Update whichever item is currently marked `'running'` with newly retrieved records. No-op if no item is running (e.g. batched connectors, which never emit `history-query-item-start`). */
  private updateRunningItemStatus(recordsDelta: number, lastValueTimestamp: Instant | null): void {
    for (const status of this.itemsStatus.values()) {
      if (status.status === 'running') {
        status.recordsCount += recordsDelta;
        if (lastValueTimestamp) {
          status.lastValueTimestamp = lastValueTimestamp;
        }
        break;
      }
    }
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
      // A history query caches its content directly, without the queue of a north
      caching: {
        ...historyQueryConfiguration.caching,
        throttling: { ...historyQueryConfiguration.caching.throttling, ...DEFAULT_NORTH_CACHE_QUEUE_LIMITS }
      },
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

  async removeExpiredCacheContent(errorRetentionDuration: number, archiveRetentionDuration: number): Promise<void> {
    await this.north.removeExpiredCacheContent(errorRetentionDuration, archiveRetentionDuration);
  }

  /** Close the north cache for good, before its folder is removed: it is never opened again. */
  disposeCache(): void {
    this.north.disposeCache();
  }

  private computeCurrentProgress(data: {
    currentIntervalStart: Instant;
    currentIntervalEnd: Instant;
    currentIntervalNumber?: number;
    numberOfIntervals?: number;
    itemName?: string;
    currentItemNumber?: number;
    numberOfItems?: number;
  }): HistoryMetricsEvents['south-history-query-interval'] {
    // this.intervals is the full, fixed breakdown of the history query's configured time range
    // (oldest to newest), computed once in the constructor. It's independent of the south
    // connector's own per-run sub-intervals (which vary with recovery strategy and cache state),
    // so counting how many of its slots are fully covered by the ratcheted `maxIntervalEndReached`
    // gives a stable overall progress measure across restarts.
    //
    // The ratchet itself is what fixes the sawtooth bug: a multi-item connector reports its own,
    // independent `currentIntervalEnd` per item, which is usually much earlier than where the
    // previous item left off when the run moves on to a new item. Recomputing `currentIntervalNumber`
    // fresh from that raw value every call (the old behavior) made the overall progress bar visibly
    // jump backwards on every item transition. Ratcheting the high-water mark forward-only means
    // `currentIntervalNumber` here only ever advances.
    const numberOfIntervals = this.intervals.length || 1;
    if (this.maxIntervalEndReached === null || data.currentIntervalEnd > this.maxIntervalEndReached) {
      this.maxIntervalEndReached = data.currentIntervalEnd;
    }
    const currentIntervalNumber = this.intervals.filter(interval => interval.end <= this.maxIntervalEndReached!).length;

    return {
      running: true,
      intervalProgress: currentIntervalNumber / numberOfIntervals,
      currentIntervalStart: data.currentIntervalStart,
      currentIntervalEnd: data.currentIntervalEnd,
      currentIntervalNumber,
      numberOfIntervals,
      ...(data.itemName !== undefined ? { itemName: data.itemName } : {}),
      ...(data.currentItemNumber !== undefined ? { currentItemNumber: data.currentItemNumber } : {}),
      ...(data.numberOfItems !== undefined ? { numberOfItems: data.numberOfItems } : {}),
      // Scoped to the current item's own raw interval count (NOT ratcheted) so it resets to (near)
      // 0 for each new item, unlike the ratcheted `intervalProgress` above.
      ...(data.numberOfIntervals ? { itemIntervalProgress: (data.currentIntervalNumber ?? 0) / data.numberOfIntervals } : {}),
      itemIntervalNumber: data.currentIntervalNumber,
      itemNumberOfIntervals: data.numberOfIntervals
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
