import { EventEmitter } from 'node:events';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import zlib from 'node:zlib';

import { DateTime } from 'luxon';

import type { OIBusContent, OIBusFileContent, OIBusRecord } from '../../shared/model/common/content.model';
import type { Instant } from '../../shared/model/common/types';
import type { NorthSettings } from '../../shared/model/connector/north-settings.model';
import type { TransformerFileToFileSettings } from '../../shared/model/connector/transformer-settings.model';
import { northSendsCredentialsInClear } from '../../shared/model/domain/clear-text-credentials.model';
import type {
  CacheContentUpdateCommand,
  CacheMetadata,
  CacheMetadataDataSource,
  CacheSearchParam,
  CacheSearchResult,
  DataFolderType,
  FileCacheContent,
  OIBusConnectionTestResult
} from '../../shared/model/domain/engine.model';
import type { PresentedServerIdentity, ServerIdentity, ServerIdentityTrustStatus } from '../../shared/model/domain/server-identity.model';

import type { CacheContentToSend, CacheQueueState } from '../model/cache.service.model';
import type { CacheMetadataSource, CacheSize } from '../model/engine.model';
import { OIBusError } from '../model/engine.model';
import type { ILogger } from '../model/logger.model';
import type { NorthConnectorEntity } from '../model/north-connector.model';
import type { ScanMode } from '../model/scan-mode.model';
import type { NorthTransformerWithOptions } from '../model/transformer.model';
import type CacheService from '../service/cache/cache.service';
import type { CacheEntry } from '../service/cache/cache-metadata-store';
import DeferredPromise from '../service/deferred-promise';
import { loggerService } from '../service/logger/logger.service';
import ServerIdentityVerifier from '../service/server-identity-verifier';
import { createTransformer, runTransformerOnContent } from '../service/transformer.service';
import TypedEventEmitter from '../service/typed-event-emitter';
import { createOIBusError } from '../service/utils';
import { CONNECTOR_IN_CLEAR_WARNING } from '../service/utils-clear-text';
import FileToFileTransformer, { otherFileName } from '../transformers/file/file-to-file/file-to-file-transformer';

// Id of the queued task that only waits between two sends, see NorthConnector.queueWaitTask
const WAIT_TASK_ID = 'wait';
// Minimum delay between two warnings about content waiting for cache space, see NorthConnector.waitForCacheSpace
const CACHE_SPACE_WARNING_INTERVAL_MS = 60_000;
// Minimum delay between two warnings about content dropped because the queue is full, see NorthConnector.queueContent
const QUEUE_FULL_WARNING_INTERVAL_MS = 60_000;
// Memory counted for each content waiting to be written to disk, on top of its data: the many small contents of a burst, and
// the files on disk, hold memory too, see NorthConnector.queueToDisk
const WAITING_CONTENT_OVERHEAD = 1024;
// Time left to the transformation interrupted by a stop to keep its input on disk, see NorthConnector.flushCacheQueue
const STOP_GRACE_MS = 1_000;

/** A part of a content to cache, transformed by a single transformer (see NorthConnector.buildRoutingGroups) */
interface RoutingGroup {
  transformer: NorthTransformerWithOptions | undefined;
  data: OIBusContent;
  source: CacheMetadataSource;
}

/** The name of a file content, without the folders of its path */
const fileContentName = (data: OIBusFileContent): string => data.filename ?? path.basename(data.filePath ?? '');

/** A queued content, with the time the north received it: the order in which it is cached, even when written to disk */
interface ReceivedContent extends QueuedContent {
  receivedAt: number;
}

/** A content waiting in the queue of a north to be cached, see NorthConnector.queueContent */
export interface QueuedContent {
  data: OIBusContent;
  source: CacheMetadataSource;
  /** The memory the content holds, in bytes (see estimateContentSize) */
  size: number;
  /** The size of the file on disk kept for the content (see keepQueuedFile), in bytes: 0 for content held in memory */
  fileSize: number;
  /** Called once, when the north no longer needs the content: cached, failed, dropped or discarded */
  done: () => void;
}

/** Events published by a North connector's {@link NorthConnector.metricsEvent}. */
export interface NorthMetricsEvents {
  /** Current on-disk cache/error/archive sizes (gauge). Relayed from the cache service. */
  'cache-size': CacheSize;
  /** Size delta of a file just added to the cache (counter increment). */
  'cache-content-size': number;
  connect: { lastConnection: Instant };
  /** The connector disconnects: expected when it is stopping, a lost connection otherwise */
  disconnect: { expected: boolean };
  'run-start': { lastRunStart: Instant };
  'run-end': { lastRunDuration: number; metadata: CacheMetadata; action: 'sent' | 'errored' | 'archived' };
}

/**
 * Base class for every North connector.
 *
 * **Conceptual model**
 *  - North is **pull-based** from a local file cache. South connectors call
 *    `cacheContent(...)` to write payloads (optionally through a transformer);
 *    a `run()` loop, driven by scan-mode ticks the engine forwards via
 *    `trigger()` (cron ownership lives in `DataStreamEngine`, a single
 *    shared cron per scan mode — see `trigger`'s doc), later pulls
 *    files out of the cache and hands them to the subclass's `handleContent()`
 *    for actual delivery.
 *  - This decoupling means a flaky destination doesn't block South ingestion:
 *    files just pile up in the cache and get retried on the next tick.
 *
 * **What a subclass implements**
 *  - `supportedTypes()`: which `OIBusContent.contentType` values this North
 *    can deliver (e.g. `['oianalytics', 'file']`). Unsupported types are
 *    automatically routed to the error folder by `handleContentWrapper`.
 *  - `handleContent(contentStream, metadata)`: the actual delivery of one
 *    content, or of several cache entries grouped into one JSON array. May
 *    throw — the wrapper handles retry + error-folder routing.
 *  - `testConnection()`: probe for the UI's "test" button.
 *  - Optionally override `connect()` / `disconnect()` for protocol setup —
 *    call `super.*` to keep the connection metrics (and the initial send
 *    trigger of `connect()`) correct.
 *
 * **Transformer routing** (in `cacheContent` → `findTransformer`)
 *  - Resolution priority: items-level → group-level → south-level fallback.
 *  - Data no transformer is configured for is dropped.
 *  - The standard `'file-to-file'` transformer short-circuits for other files
 *    (neither CSV nor JSON): they are streamed into the cache, renamed and
 *    possibly gzipped, without reading them in memory.
 *  - Resolution uses a pre-built lookup that's invalidated on the
 *    `connectorConfiguration` setter (see `transformerLookup` doc).
 *
 * **Retry semantics** (in `handleContentWrapper`)
 *  - On `handleContent` failure: increment `errorCount` (which paces the
 *    retries), log, and count a failed attempt on each entry in the cache,
 *    unless the error set `forceRetry`. The entries stay in the cache: the
 *    next tick retries them.
 *  - When the attempts of an entry exceed `caching.error.retryCount` (and the
 *    error didn't set `forceRetry`), the entries are moved to the `error/`
 *    folder so the rest of the cache can keep flowing. Counted in the cache,
 *    the attempts go on across restarts.
 */
export default abstract class NorthConnector<T extends NorthSettings> {
  protected logger!: ILogger;
  private contentBeingSent: CacheContentToSend | null = null;
  private errorCount = 0;

  private runProgress$: DeferredPromise | null = null;
  // The queue is needed to store the task when one is already running. For example, if we have an "Every second" task added
  // while an "Every minute" task is running, the "Every second" task while be queued and executed next, from the run method
  // through the taskRunnerEvent
  private taskJobQueue: Array<{ id: string; name: string }> = [];
  private taskRunnerEvent: EventEmitter = new EventEmitter();
  public metricsEvent: TypedEventEmitter<NorthMetricsEvents> = new TypedEventEmitter<NorthMetricsEvents>();
  // Timer and resolver of the wait task in progress, to cancel it when stopping
  private waitTimeout: NodeJS.Timeout | null = null;
  private resolveWait: (() => void) | null = null;
  // Time of the last warning about content waiting for cache space, see logCacheSpaceWait
  private lastCacheSpaceWarning = -Infinity;
  // Checks the identity of the server, for the connectors which check it (see retrieveServerIdentity)
  public readonly serverIdentityVerifier = new ServerIdentityVerifier(() => this.logger);
  // The identity of the server trusted in the form of the connector, not saved yet: a throwaway connector testing the form
  // trusts it, instead of the entry of the certificate store its settings select
  protected formServerIdentity: ServerIdentity | null = null;

  private stopping = false;

  // The contents waiting in memory to be cached, see queueContent
  private cacheQueue: Array<ReceivedContent> = [];
  // The memory held by the contents of cacheQueue and the content being cached, in bytes
  private cacheQueueSize = 0;
  // The size of the files on disk kept for the contents of cacheQueue, of diskQueue and the content being cached, in bytes
  private cacheQueueFileSize = 0;
  // Set while drainCacheQueue caches the contents of the queue, then those written to disk, with the promise resolved once
  // both are empty
  private cacheQueueRunning = false;
  private cacheQueueRun: Promise<void> = Promise.resolve();
  // Set while contents written to disk wait for their transformation: the next contents are written to disk too, after them,
  // so that the contents are cached in the order received. Reset once they are all transformed, see drainCacheQueue
  private writingToDisk = false;
  // The contents waiting in memory to be written to disk, see queueToDisk, and the memory they hold, in bytes
  private diskQueue: Array<ReceivedContent> = [];
  private diskQueueSize = 0;
  // Set while drainDiskQueue writes the contents of diskQueue, with the promise resolved once it is empty
  private diskQueueRunning = false;
  private diskQueueRun: Promise<void> = Promise.resolve();
  // Set while OIBus stops (see flushCacheQueue): no other content is transformed, and the one being transformed is interrupted
  // once the stop deadline is reached
  private flushing = false;
  private stopTransformation = new AbortController();
  // The receive time of the last content queued (see ReceivedContent): one more millisecond for the next content received in
  // the same millisecond, to order the contents written to disk
  private lastReceivedAt = 0;
  // The inputs being transformed again, after those asked before, see transformInputsAgain
  private inputTransformationRun: Promise<void> = Promise.resolve();
  // Set once the north is deleted: no content is queued any more
  private cacheQueueClosed = false;
  // Contents dropped since the last warning, and time of that warning, see dropQueuedContent
  private droppedContents = 0;
  private lastQueueFullWarning = -Infinity;

  protected connector: NorthConnectorEntity<T>;
  private cacheService: CacheService;

  protected constructor(connector: NorthConnectorEntity<T>, cacheService: CacheService) {
    this.connector = connector;
    this.cacheService = cacheService;
    this.logger = loggerService.createChildLogger('north', this.connector.id, this.connector.name);
  }

  private onCacheSize = (cacheSize: CacheSize) => {
    this.metricsEvent.emit('cache-size', cacheSize);
  };

  private onCacheContentSize = (contentSize: number) => {
    this.metricsEvent.emit('cache-content-size', contentSize);
  };

  private onRun = async (taskDescription: { id: string; name: string }) => {
    await this.run(taskDescription);
  };

  /** Live cache/error/archive folder sizes, read from the cache service (the authoritative source). */
  getCacheSizes(): CacheSize {
    return this.cacheService.getCacheContentSizes();
  }

  /** The number of contents waiting in the cache to be sent, and the creation time of the oldest one */
  getCacheQueue(): CacheQueueState {
    return this.cacheService.getQueueState();
  }

  /**
   * Resolver lookup for findTransformer. Built lazily on first use and rebuilt
   * when the connector configuration changes (via the setter below). Maps:
   *   - "southId\0itemId" → items-level transformer (with its position in the
   *     connector.transformers array so we can preserve list-order priority
   *     when multiple transformers match different items in the same batch)
   *   - "southId\0itemId" → group-level transformer (same shape)
   *   - "southId"          → south-level fallback transformers, in list order, each
   *                          with the items it leaves out (the first one not
   *                          leaving an item out applies to it)
   *   - "dataSourceId"     → oibus-api transformer, plus the one applying to
   *                          every data source (no data source id)
   *   - one entry for the oianalytics-setpoint transformer
   */
  private transformerLookup: {
    itemLevel: Map<string, { transformer: NorthTransformerWithOptions; listIndex: number }>;
    groupLevel: Map<string, { transformer: NorthTransformerWithOptions; listIndex: number }>;
    southLevel: Map<string, Array<{ transformer: NorthTransformerWithOptions; excludedItemIds: Set<string> }>>;
    apiLevel: Map<string, NorthTransformerWithOptions>;
    allApiSources: NorthTransformerWithOptions | undefined;
    oianalyticsSetpoint: NorthTransformerWithOptions | undefined;
  } | null = null;

  set connectorConfiguration(connectorConfiguration: NorthConnectorEntity<T>) {
    this.connector = connectorConfiguration;
    // Invalidate the lookup; rebuilt lazily on the next findTransformer call.
    this.transformerLookup = null;
  }

  get connectorConfiguration() {
    return this.connector;
  }

  /**
   * Force a transformer-lookup rebuild. Used internally when `connectorConfiguration`
   * is reassigned, and exposed for tests that mutate `connector.transformers`
   * in place (which the setter would otherwise miss). Production code reloads
   * the whole connector via the setter and never mutates transformer entries
   * in place, so this is a test/internal hatch only.
   */
  protected rebuildTransformerCache(): void {
    const itemLevel = new Map<string, { transformer: NorthTransformerWithOptions; listIndex: number }>();
    const groupLevel = new Map<string, { transformer: NorthTransformerWithOptions; listIndex: number }>();
    const southLevel = new Map<string, Array<{ transformer: NorthTransformerWithOptions; excludedItemIds: Set<string> }>>();
    const apiLevel = new Map<string, NorthTransformerWithOptions>();
    let allApiSources: NorthTransformerWithOptions | undefined;
    let oianalyticsSetpoint: NorthTransformerWithOptions | undefined;

    // Use the null character as a path separator — guaranteed to never appear
    // in an itemId / southId, so the composite key collapses uniquely.
    const compositeKey = (southId: string, itemId: string) => `${southId}\0${itemId}`;

    this.connector.transformers.forEach((t, listIndex) => {
      const source = t.source;
      if (source.type === 'south') {
        const entry = { transformer: t, listIndex };
        const excludedItemIds = new Set((source.excludedItems ?? []).map(item => item.id));
        // Items-level: every item in the transformer's items list maps to this
        // transformer. First-wins so order in `connector.transformers` matters.
        for (const item of source.items) {
          const key = compositeKey(source.south.id, item.id);
          if (!itemLevel.has(key)) {
            itemLevel.set(key, entry);
          }
        }
        // Group-level: every item in the group maps to this transformer.
        if (source.group) {
          for (const item of source.group.items) {
            if (excludedItemIds.has(item.id)) continue;
            const key = compositeKey(source.south.id, item.id);
            if (!groupLevel.has(key)) {
              groupLevel.set(key, entry);
            }
          }
        }
        // South-level fallback: only for transformers with no items and no group.
        if (!source.group && source.items.length === 0) {
          const southEntries = southLevel.get(source.south.id) ?? [];
          southEntries.push({ transformer: t, excludedItemIds });
          southLevel.set(source.south.id, southEntries);
        }
      } else if (source.type === 'oibus-api') {
        if (source.dataSourceId === undefined) {
          allApiSources ??= t;
        } else if (!apiLevel.has(source.dataSourceId)) {
          apiLevel.set(source.dataSourceId, t);
        }
      } else if (source.type === 'oianalytics-setpoint') {
        if (!oianalyticsSetpoint) {
          oianalyticsSetpoint = t;
        }
      }
    });

    this.transformerLookup = { itemLevel, groupLevel, southLevel, apiLevel, allApiSources, oianalyticsSetpoint };
  }

  private getTransformerLookup() {
    if (!this.transformerLookup) {
      this.rebuildTransformerCache();
    }
    return this.transformerLookup!;
  }

  /**
   * Wire up event listeners and start the cache. Always boots the cache (so
   * the UI can search cached/error/archive even when the connector is
   * disabled); only calls `connect()` when enabled. A disabled north is started again when enabled, without a stop: the
   * listeners are removed before being added, so that they are never added twice.
   */
  async start(): Promise<void> {
    this.cacheService.cacheSizeEventEmitter.off('cache-size', this.onCacheSize);
    this.cacheService.cacheSizeEventEmitter.off('cache-content-size', this.onCacheContentSize);
    this.taskRunnerEvent.off('run', this.onRun);
    this.cacheService.cacheSizeEventEmitter.on('cache-size', this.onCacheSize);
    this.cacheService.cacheSizeEventEmitter.on('cache-content-size', this.onCacheContentSize);
    this.taskRunnerEvent.on('run', this.onRun);
    this.logger.debug(`North connector "${this.connector.name}" enabled`);
    this.serverIdentityVerifier.reset();
    await this.cacheService.start();
    if (this.flushing) {
      // Started again after a stop of OIBus (see flushCacheQueue)
      this.flushing = false;
      this.stopTransformation = new AbortController();
      this.writingToDisk = this.diskQueueRunning;
    }
    // Contents written to disk by the previous run (queue full, or OIBus stopping): cached before the next ones
    if (this.cacheService.hasPendingInputs() && !this.cacheQueueClosed) {
      this.writingToDisk = true;
      this.startCacheQueueRun();
    }
    if (this.isEnabled()) {
      await this.connect();
    }
  }

  isEnabled(): boolean {
    return this.connector.enabled;
  }

  /**
   * Check whether there's already content in the cache to flush.
   *
   * Subclasses MAY override to open a session / socket / HTTP client to the
   * destination. Overrides should call `super.connect()` so the initial
   * trigger sweep runs.
   */
  connect(): Promise<void> {
    if (northSendsCredentialsInClear(this.connector.type, this.connector.settings)) {
      this.logger.warn(CONNECTOR_IN_CLEAR_WARNING);
    }
    this.metricsEvent.emit('connect', {
      lastConnection: DateTime.now().toUTC().toISO()!
    });
    // Check at startup if a run must be triggered
    this.triggerRunIfNecessary();

    this.logger.info(`North connector "${this.connector.name}" of type ${this.connector.type} started`);
    return Promise.resolve();
  }

  /**
   * Handle a scan-mode tick. Called by the engine (`DataStreamEngine`), which owns a single shared
   * cron per scan mode and calls this on every north connector on each tick, regardless of whether
   * that scan mode is the one this connector is configured to use — this method is the one place
   * that decides whether there's anything to do, so the engine doesn't need to track per-connector
   * interest.
   */
  trigger(scanMode: ScanMode): void {
    if (this.isEnabled() && this.connector.caching.trigger.scanMode.id === scanMode.id) {
      this.addTaskToQueue({ id: scanMode.id, name: scanMode.name });
    }
  }

  /**
   * Enqueue a "send" task. Same de-duplication contract as South's
   * `trigger`: identical task ids are coalesced, and an empty queue
   * triggers `'run'` immediately. Tasks come from three sources:
   *   - the cron (scan-mode tick, via `trigger`),
   *   - `triggerRunIfNecessary` (file count / element count threshold reached),
   *   - retry after `errorCount > 0`.
   * The wait tasks pacing the sends are inserted by `queueWaitTask`, not here.
   */
  addTaskToQueue(taskDescription: { id: string; name: string }): void {
    const foundJob = this.taskJobQueue.find(element => element.id === taskDescription.id);
    if (foundJob) {
      // If a job is already scheduled in queue, it will not be added
      this.logger.debug(`Task "${taskDescription.name}" is already in queue`);
      return;
    }

    this.taskJobQueue.push(taskDescription);
    if (this.taskJobQueue.length === 1) {
      // Run right away if a task job is in queue, otherwise the run method will trigger the next run
      this.taskRunnerEvent.emit('run', taskDescription);
    }
  }

  /**
   * Drain one queued task: pull a file from the cache and try to deliver it.
   *
   * Guards: skip entirely if a previous `run()` is still in flight
   * (`runProgress$`) or the connector is shutting down. The deferred is
   * cleared at every exit path — including on an unexpected error outside
   * `handleContentWrapper`'s own try/catch (e.g. a cache read failure) — so
   * `stop()` can be cleanly awaited and this connector is never left
   * permanently locked out of future runs.
   *
   * A send task is followed by a wait task (see `queueWaitTask`), which only
   * waits for the retry interval (if the last attempt errored) or the
   * configured throttling minimum.
   *
   * After the task, decides what to do next:
   *  - more tasks queued → emit `'run'` to keep draining.
   *  - queue empty → call `triggerRunIfNecessary`, which may re-enqueue if
   *    cache thresholds are breached or the last attempt errored.
   */
  async run(taskDescription: { id: string; name: string }): Promise<void> {
    this.logger.trace(`North run triggered by task "${taskDescription.name}" (${taskDescription.id})`);
    if (this.runProgress$ || this.stopping) {
      this.logger.debug(`Task "${taskDescription.name}" not run because the connector is stopping or a run is already in progress`);
      return;
    }
    this.runProgress$ = new DeferredPromise();
    try {
      if (taskDescription.id === WAIT_TASK_ID) {
        await this.wait(this.errorCount ? this.connector.caching.error.retryInterval : this.connector.caching.throttling.runMinDelay);
      } else {
        await this.handleContentWrapper();
        this.queueWaitTask();
      }
      this.taskJobQueue.shift();
      this.runProgress$!.resolve();
      this.runProgress$ = null;
      if (this.taskJobQueue.length > 0) {
        this.taskRunnerEvent.emit('run', this.taskJobQueue[0]);
      } else {
        // If the task queue is empty, add one task if necessary, otherwise, it will be added by the cron
        this.triggerRunIfNecessary();
      }
    } catch (error: unknown) {
      this.logger.error(`Unhandled error in North task runner: ${(error as Error).message}`);
      this.taskJobQueue.shift();
      this.runProgress$!.resolve();
      this.runProgress$ = null;
    }
  }

  /**
   * Pace the next send, whatever triggers it (cron, limit reach, retry): a wait task is queued right after the send task
   * that just ran, so the tasks added meanwhile run after it. Waiting in the queue keeps a single run loop: the delay
   * used to be awaited outside of it, and every trigger arriving while the north was idle started one more loop, so the
   * number of runs per `runMinDelay` kept growing.
   */
  private queueWaitTask(): void {
    const waitTime = this.errorCount ? this.connector.caching.error.retryInterval : this.connector.caching.throttling.runMinDelay;
    if (!waitTime) {
      return;
    }
    this.taskJobQueue.splice(1, 0, { id: WAIT_TASK_ID, name: `Wait ${waitTime} ms before the next run` });
  }

  private wait(waitTime: number): Promise<void> {
    return new Promise(resolve => {
      this.resolveWait = resolve;
      this.waitTimeout = setTimeout(() => this.cancelWait(), waitTime);
    });
  }

  /** End the wait task in progress, if any. */
  private cancelWait(): void {
    if (this.waitTimeout) {
      clearTimeout(this.waitTimeout);
      this.waitTimeout = null;
    }
    if (this.resolveWait) {
      const resolve = this.resolveWait;
      this.resolveWait = null;
      resolve();
    }
  }

  /**
   * One "deliver from cache" attempt. The full lifecycle:
   *  1. Pull the next content to send from the cache (or reuse the one pulled before if we're retrying —
   *     `contentBeingSent` holds the cursor): one entry, or several of the same content type and data source, grouped up to
   *     `caching.throttling.maxNumberOfElements` elements and sent as one JSON array. The cache checks each entry first.
   *  2. Reject unsupported content types straight to the error folder.
   *  3. Stream the content into the subclass's `handleContent()`.
   *  4. On success: archive or remove every entry sent per the connector's archive setting, reset `errorCount`, emit
   *     `'run-end'` with action `'sent'` or `'archived'`.
   *  5. On failure: keep the entries, increment `errorCount`, count a failed attempt on the entries in the cache (unless the
   *     error is `forceRetry`), and (if their attempts pass the retry count and the error wasn't `forceRetry`) move them to
   *     the error folder so the queue can keep flowing. A retry sends the same entries.
   *
   * The metadata structure is `JSON.parse(JSON.stringify(...))`-cloned before
   * use so a subclass that mutates the metadata can't corrupt the in-flight
   * cursor.
   */
  async handleContentWrapper(): Promise<void> {
    if (this.contentBeingSent && !this.cacheService.isStillCached(this.contentBeingSent)) {
      // Entries removed or moved since the last attempt (from the cache explorer...) would fail every send of the others:
      // what is left is selected again, the errors counted so far still count
      this.logger.debug(`Some entries of ${this.describeContent(this.contentBeingSent)} are no longer in the cache: selecting again`);
      this.contentBeingSent = null;
    }
    if (!this.contentBeingSent) {
      const selectionStart = DateTime.now();
      this.contentBeingSent = await this.cacheService.getCacheContentToSend(
        this.connector.caching.throttling.maxNumberOfElements,
        metadata => {
          // Moved to the error folder without being sent: counted as a content that errored
          this.metricsEvent.emit('run-start', { lastRunStart: selectionStart.toUTC().toISO()! });
          this.metricsEvent.emit('run-end', {
            lastRunDuration: DateTime.now().toMillis() - selectionStart.toMillis(),
            metadata,
            action: 'errored'
          });
        }
      );
    }
    if (!this.contentBeingSent) {
      return;
    }

    const runStart = DateTime.now();

    const contentToSend: CacheContentToSend = JSON.parse(JSON.stringify(this.contentBeingSent));
    this.metricsEvent.emit('run-start', {
      lastRunStart: runStart.toUTC().toISO()!
    });

    if (!this.supportedTypes().includes(contentToSend.metadata.contentType)) {
      const reason = `Unsupported data type: ${contentToSend.metadata.contentType}`;
      this.logger.error(`${reason} (${this.describeContent(contentToSend)})`);
      await this.recordSendFailure(contentToSend, reason, true);
      await this.moveUnsendableContentToError(contentToSend, runStart);
      return;
    }
    let contentStream: Readable | null = null;
    try {
      if (this.isServerNotTrusted()) {
        // Kept in the cache, not moved to the error folder: trusting the identity of the server restarts the connector
        throw new OIBusError('The server is not trusted: review its identity and trust it to send the content', true);
      }
      contentStream = this.cacheService.createContentStream(contentToSend);
      await this.handleContent(contentStream, contentToSend.metadata);
      contentStream.destroy();
      const archive = this.connector.caching.archive.enabled;
      await this.updateCacheAndEnforceSizes({
        cache: {
          remove: archive ? [] : contentToSend.filenames,
          move: archive ? contentToSend.filenames.map(filename => ({ to: 'archive' as const, filename })) : []
        },
        archive: { remove: [], move: [] },
        error: { remove: [], move: [] }
      });
      this.metricsEvent.emit('run-end', {
        lastRunDuration: DateTime.now().toMillis() - runStart.toMillis(),
        metadata: contentToSend.metadata,
        action: archive ? 'archived' : 'sent'
      });
      this.contentBeingSent = null;
      this.errorCount = 0;
    } catch (error: unknown) {
      contentStream?.destroy();
      const oibusError = createOIBusError(error);
      this.errorCount += 1;
      this.logger.error(`Could not send ${this.describeContent(contentToSend)} (${this.errorCount}). Error: ${oibusError.message}`);
      this.metricsEvent.emit('run-end', {
        lastRunDuration: DateTime.now().toMillis() - runStart.toMillis(),
        metadata: contentToSend.metadata,
        action: 'errored'
      });
      // A failure retried without end is not counted: once its cause is fixed, a content failing for another reason still gets
      // all its retries
      const attempts = await this.recordSendFailure(contentToSend, oibusError.message, !oibusError.forceRetry);
      if (!oibusError.forceRetry && attempts > this.connector.caching.error.retryCount) {
        this.logger.warn(`Moving content into error after ${attempts} errors`);
        await this.manageErrorContent(this.contentBeingSent!);
        this.contentBeingSent = null;
        this.errorCount = 0;
      }
      // Otherwise keep `contentBeingSent` and `errorCount` (which paces the retries) so the next run retries the same content
    }
  }

  /**
   * Record a failed send in the cache, and return the attempts counted for the content: a content that keeps failing reaches
   * the error folder even if OIBus restarts in between. When the cache cannot record it, the failures counted in memory
   * since the last send decide.
   */
  private async recordSendFailure(content: CacheContentToSend, error: string, counted: boolean): Promise<number> {
    try {
      return await this.cacheService.recordSendFailure(content, error, counted);
    } catch (recordError: unknown) {
      this.logger.error(`Could not record the failed send of ${this.describeContent(content)}: ${(recordError as Error).message}`);
      return this.errorCount;
    }
  }

  private describeContent(content: CacheContentToSend): string {
    const [first] = content.filenames;
    return content.filenames.length === 1
      ? `content "${first}" (${content.metadata.contentFile})`
      : `${content.filenames.length} contents grouped from "${first}" (${content.metadata.numberOfElement} elements)`;
  }

  /** Move to the error folder, without retrying it, a content that can never be sent as it is. */
  private async moveUnsendableContentToError(content: CacheContentToSend, runStart: DateTime): Promise<void> {
    this.metricsEvent.emit('run-end', {
      lastRunDuration: DateTime.now().toMillis() - runStart.toMillis(),
      metadata: content.metadata,
      action: 'errored'
    });
    await this.manageErrorContent(content);
    this.contentBeingSent = null;
    this.errorCount = 0;
  }

  private async manageErrorContent(content: CacheContentToSend) {
    await this.updateCacheAndEnforceSizes({
      cache: {
        remove: [],
        move: content.filenames.map(filename => ({ to: 'error' as const, filename }))
      },
      error: {
        remove: [],
        move: []
      },
      archive: {
        remove: [],
        move: []
      }
    });
  }

  /**
   * Queue content to be cached (see `cacheContent`), in the order received, and return at once: a north slow to
   * transform or cache content does not delay the souths nor the other norths. The content arriving while the queue holds
   * `caching.throttling.maxQueuedContents` contents, or would make the queue and the content being cached hold more than
   * `caching.throttling.maxQueuedContentSize` MiB of memory, is written to disk (see `queueToDisk`), and so is every content
   * after it until the contents written to disk are transformed; an empty queue accepts any content, whatever its size. The
   * limits are read for each content: a change applies at once.
   *
   * The content is cached even while the north is stopped (its settings being updated, for example), as `cacheContent`
   * was. Returns false when the content is dropped. Either way, `done` is called once the north no longer needs it.
   */
  queueContent(content: QueuedContent): boolean {
    if (this.cacheQueueClosed) {
      content.done();
      return false;
    }
    // Contents written to disk are transformed by receive time, then by id, random within a millisecond: never twice the same
    this.lastReceivedAt = Math.max(Date.now(), this.lastReceivedAt + 1);
    const received: ReceivedContent = { ...content, receivedAt: this.lastReceivedAt };
    const { maxQueuedContents, maxQueuedContentSize } = this.connector.caching.throttling;
    if (
      this.writingToDisk ||
      (this.cacheQueue.length > 0 &&
        (this.cacheQueue.length >= maxQueuedContents || this.cacheQueueSize + content.size > maxQueuedContentSize * 1024 * 1024))
    ) {
      return this.queueToDisk(received);
    }
    if (content.fileSize > 0 && this.cacheAndQueuedFilesExceedMaxSize()) {
      this.dropQueuedContent('the cache and the files waiting to be cached reach the maximum storage size');
      content.done();
      return false;
    }
    this.cacheQueue.push(received);
    this.cacheQueueSize += content.size;
    this.cacheQueueFileSize += content.fileSize;
    this.startCacheQueueRun();
    return true;
  }

  /**
   * Write a content to disk instead of queuing it in memory (see `CacheService.queueInput`): the queue is full, or contents
   * written to disk wait for their transformation. Transformed once the queue in memory is empty (see `drainCacheQueue`). The
   * contents to write wait in memory, up to `maxQueuedContentSize` too: beyond, and once the cache reaches its maximum
   * storage size, the content is dropped. Their number has no limit of its own: a south can hand more contents at once than
   * the queue takes (one per item for MQTT), before any of them can be written.
   */
  private queueToDisk(content: ReceivedContent): boolean {
    const { maxQueuedContentSize, maxSize } = this.connector.caching.throttling;
    const waitingSize = this.diskQueueSize + this.diskQueue.length * WAITING_CONTENT_OVERHEAD;
    if (this.diskQueue.length > 0 && waitingSize + content.size > maxQueuedContentSize * 1024 * 1024) {
      this.dropQueuedContent('the queue of content to cache is full, and so is the queue of content to write to disk');
      content.done();
      return false;
    }
    if (
      maxSize > 0 &&
      this.cacheService.getCacheContentSizes().cache + this.cacheQueueFileSize + content.fileSize >= maxSize * 1024 * 1024
    ) {
      this.dropQueuedContent('the cache and the files waiting to be cached reach the maximum storage size');
      content.done();
      return false;
    }
    if (!this.writingToDisk) {
      this.writingToDisk = true;
      this.logger.warn(
        `The queue of content to cache is full (${this.cacheQueue.length} content(s) waiting): the next contents are written to ` +
          'disk, and cached once the queue is empty. The North connector transforms and caches content slower than it receives it'
      );
    }
    this.diskQueue.push(content);
    this.diskQueueSize += content.size;
    this.cacheQueueFileSize += content.fileSize;
    if (!this.diskQueueRunning) {
      this.diskQueueRunning = true;
      this.diskQueueRun = this.drainDiskQueue();
    }
    return true;
  }

  /** Write the contents of diskQueue to disk, in the order received, then let drainCacheQueue transform them */
  private async drainDiskQueue(): Promise<void> {
    let content: ReceivedContent | undefined;
    while ((content = this.diskQueue.shift())) {
      try {
        await this.cacheService.queueInput(content.data, content.source, toCacheDataSource(content.source), content.receivedAt);
      } catch (error: unknown) {
        this.logger.error(`Could not write content to disk, it is dropped: ${(error as Error).message}`);
      } finally {
        this.diskQueueSize -= content.size;
        this.cacheQueueFileSize -= content.fileSize;
        content.done();
      }
    }
    this.diskQueueRunning = false;
    if (!this.flushing) {
      this.startCacheQueueRun();
    }
  }

  private startCacheQueueRun(): void {
    if (!this.cacheQueueRunning) {
      this.cacheQueueRunning = true;
      this.cacheQueueRun = this.drainCacheQueue();
    }
  }

  /** The number of contents waiting to be cached, and the memory they and the content being cached hold, in bytes */
  get queuedContents(): { count: number; size: number } {
    return { count: this.cacheQueue.length + this.diskQueue.length, size: this.cacheQueueSize + this.diskQueueSize };
  }

  /**
   * Called when OIBus stops. The contents waiting in memory are written to disk at once, and so is every content queued
   * after (by the souths stopping): they are cached at the next start, before the contents received then. The content being
   * cached has until `timeout` ms to be cached: then its transformation is interrupted and its input written to disk too.
   * The contents not written to disk by then are discarded with a warning.
   */
  async flushCacheQueue(timeout: number): Promise<void> {
    this.flushing = true;
    if (this.cacheQueue.length > 0) {
      const waiting = this.cacheQueue.splice(0);
      for (const content of waiting) {
        this.cacheQueueSize -= content.size;
        this.diskQueueSize += content.size;
      }
      // Received before the contents already waiting to be written to disk
      this.diskQueue.unshift(...waiting);
      this.logger.info(`${waiting.length} content(s) waiting to be cached written to disk: cached at the next start`);
      if (!this.diskQueueRunning) {
        this.diskQueueRunning = true;
        this.diskQueueRun = this.drainDiskQueue();
      }
    }
    // The contents queued until the north stops are written to disk too
    this.writingToDisk = true;
    const flushed = Promise.all([this.cacheQueueRun, this.diskQueueRun]).then(() => false);
    let timer: NodeJS.Timeout | undefined;
    const timedOut = await Promise.race([
      flushed,
      new Promise<boolean>(resolve => {
        timer = setTimeout(() => resolve(true), timeout);
      })
    ]);
    clearTimeout(timer);
    if (timedOut) {
      this.stopTransformation.abort();
      await Promise.race([flushed, new Promise(resolve => setTimeout(resolve, STOP_GRACE_MS))]);
      this.discardCacheQueue();
    }
  }

  /**
   * Discard the contents waiting to be cached, refuse the next ones and wait for the content being cached: called
   * before the cache of a deleted north is removed.
   */
  async closeCacheQueue(): Promise<void> {
    this.cacheQueueClosed = true;
    this.discardCacheQueue();
    await this.cacheQueueRun;
    await this.diskQueueRun;
    await this.inputTransformationRun;
  }

  /**
   * Transform again inputs kept in the error folder (see `cacheGroup`), moved back to the cache from the cache explorer, one
   * after the other, after those asked before, with the current transformers. An input stays in the error folder until its
   * outputs are cached: they replace it at once. When its transformation fails again, the input stays there with the new
   * error. Returns at once.
   */
  transformInputsAgain(ids: ReadonlyArray<string>): void {
    this.inputTransformationRun = this.inputTransformationRun
      .then(async () => {
        for (const id of ids) {
          if (this.cacheQueueClosed) {
            return;
          }
          await this.transformInputAgain(id);
        }
        if (this.errorCount === 0) {
          this.triggerRunIfNecessary();
        }
      })
      // A rejected run would skip the inputs asked after it
      .catch((error: unknown) => this.logger.error(`Could not transform inputs again: ${(error as Error).message}`));
  }

  private async transformInputAgain(id: string): Promise<void> {
    if (this.cacheExceedsMaxSize()) {
      this.cacheService.recordTransformationFailure(id, 'Not transformed again: the cache reached its maximum size');
      this.logger.warn(`Input "${id}" not transformed again: the cache reached its maximum size, it stays in the error folder`);
      return;
    }
    const written: Array<CacheEntry> = [];
    let kept: { id: string; stateChangedAt: number };
    try {
      const input = await this.cacheService.readTransformationInput(id);
      if (!input) {
        this.logger.debug(`Input "${id}" not found in the cache: not transformed again`);
        return;
      }
      kept = { id, stateChangedAt: input.stateChangedAt };
      const groups = this.buildRoutingGroups(input.data, input.source);
      // Without a transformer, its data would be dropped: the input is kept, to be removed by the user
      if (groups.some(group => !group.transformer)) {
        this.cacheService.recordTransformationFailure(id, 'Not transformed again: no transformer of the North takes its data');
        this.logger.warn(`Input "${id}" not transformed again: no transformer of the North takes its data, it stays in the error folder`);
        return;
      }
      for (const group of groups) {
        written.push(...(await this.transformGroup(group)));
      }
    } catch (error: unknown) {
      await this.cacheService.discardCacheContents(written);
      this.cacheService.recordTransformationFailure(id, `Transformation failed: ${(error as Error).message}`);
      this.logger.error(`Transformation of input "${id}" failed again, it stays in the error folder: ${(error as Error).message}`);
      return;
    }
    try {
      if (await this.cacheService.commitCacheContents(written, kept)) {
        this.logger.info(`Input "${id}" transformed into ${written.length} content(s) to send`);
      } else {
        this.logger.info(`Input "${id}" moved or removed while it was transformed again: its transformation is discarded`);
      }
    } catch (error: unknown) {
      this.logger.error(`Could not cache the transformation of input "${id}", it stays in the error folder: ${(error as Error).message}`);
    }
  }

  /**
   * Cache the contents of the queue, in the order received, then the contents written to disk (see `queueToDisk`), oldest
   * first, until none is left: then the next contents are queued in memory again.
   */
  private async drainCacheQueue(): Promise<void> {
    // Not in the call of the south: the synchronous part of a transformation would delay it
    await setImmediate();
    // No await between the last check of the queues and the reset of cacheQueueRunning: content queued meanwhile is not left
    while (!this.flushing) {
      const content = this.cacheQueue.shift();
      if (content) {
        await this.cacheQueuedContent(content);
        continue;
      }
      if (!this.writingToDisk || this.cacheQueueClosed) {
        break;
      }
      let inputId: string | null;
      try {
        inputId = this.cacheService.nextInput();
      } catch (error: unknown) {
        this.logger.error(`Could not read the contents written to disk: ${(error as Error).message}`);
        break;
      }
      if (inputId) {
        if (await this.cachePendingInput(inputId)) {
          continue;
        }
        // Left in the cache: taken again at the next content, not in a loop
        break;
      }
      // Every content written to disk is cached: unless others are being written, the next contents are queued in memory
      if (this.diskQueue.length === 0 && !this.diskQueueRunning) {
        this.writingToDisk = false;
        this.logger.info('The contents written to disk are cached: the next contents are queued in memory again');
      }
      break;
    }
    this.cacheQueueRunning = false;
  }

  private async cacheQueuedContent(content: ReceivedContent): Promise<void> {
    try {
      await this.cacheContent(content.data, content.source, this.stopTransformation.signal, content.receivedAt);
    } catch (error: unknown) {
      this.logger.error(`Error while caching content: ${(error as Error).message}`);
    } finally {
      this.cacheQueueSize -= content.size;
      this.cacheQueueFileSize -= content.fileSize;
      content.done();
    }
  }

  /**
   * Transform a content written to disk (see `queueToDisk`): its outputs replace it at once. When its transformation fails,
   * it is moved to the error folder, to transform it again once the cause is fixed (see `transformInputsAgain`). Interrupted
   * by a stop, it stays on disk, transformed at the next start. Returns false when it is still waiting in the cache.
   */
  private async cachePendingInput(id: string): Promise<boolean> {
    const written: Array<CacheEntry> = [];
    let kept: { id: string; stateChangedAt: number };
    try {
      const input = await this.cacheService.readTransformationInput(id);
      if (!input) {
        // Not to be read again and again: moved away, unless it is gone
        return this.failPendingInput(id, 'Its source cannot be read');
      }
      kept = { id, stateChangedAt: input.stateChangedAt };
      for (const group of this.buildRoutingGroups(input.data, input.source)) {
        written.push(...(await this.transformGroup(group, this.stopTransformation.signal)));
      }
    } catch (error: unknown) {
      await this.cacheService.discardCacheContents(written);
      if (this.stopTransformation.signal.aborted) {
        this.logger.debug(`Transformation of content "${id}" written to disk interrupted by the stop: cached at the next start`);
        return false;
      }
      return this.failPendingInput(id, `Transformation failed: ${(error as Error).message}`);
    }
    try {
      await this.cacheService.commitCacheContents(written, kept);
    } catch (error: unknown) {
      return this.failPendingInput(id, `Could not cache its transformation: ${(error as Error).message}`);
    }
    if (this.errorCount === 0) {
      this.triggerRunIfNecessary();
    }
    return true;
  }

  /** Move a content written to disk to the error folder, returns false when it could not (still in the cache) */
  private async failPendingInput(id: string, reason: string): Promise<boolean> {
    try {
      await this.cacheService.failInput(id, reason);
      this.logger.error(`Content "${id}" written to disk moved to the error folder: ${reason}`);
      return true;
    } catch (error: unknown) {
      this.logger.error(
        `Content "${id}" written to disk could not be cached (${reason}), nor moved to the error folder: ${(error as Error).message}`
      );
      return false;
    }
  }

  private discardCacheQueue(): void {
    const inMemory = this.cacheQueue.splice(0);
    const toWrite = this.diskQueue.splice(0);
    for (const content of inMemory) {
      this.cacheQueueSize -= content.size;
    }
    for (const content of toWrite) {
      this.diskQueueSize -= content.size;
    }
    const discarded = [...inMemory, ...toWrite];
    for (const content of discarded) {
      this.cacheQueueFileSize -= content.fileSize;
      content.done();
    }
    if (discarded.length > 0) {
      this.logger.warn(`${discarded.length} content(s) waiting to be cached discarded`);
    }
  }

  /**
   * Like `cacheIsFull` (the cache folder at its maximum storage size, no limit when 0), the files on disk waiting in the
   * queue being counted too: the souths have removed or moved their own files, the copies kept for the norths are the
   * only ones left.
   */
  private cacheAndQueuedFilesExceedMaxSize(): boolean {
    const maxSize = this.connector.caching.throttling.maxSize;
    return maxSize > 0 && this.cacheService.getCacheContentSizes().cache + this.cacheQueueFileSize >= maxSize * 1024 * 1024;
  }

  /** Warn at most once a minute, with the number of contents dropped since the last warning */
  private dropQueuedContent(reason: string): void {
    this.droppedContents++;
    const now = Date.now();
    if (now - this.lastQueueFullWarning >= QUEUE_FULL_WARNING_INTERVAL_MS) {
      const sizeMb = Math.floor((this.cacheQueueSize / 1024 / 1024) * 100) / 100;
      const fileSizeMb = Math.floor((this.cacheQueueFileSize / 1024 / 1024) * 100) / 100;
      this.logger.warn(
        `${this.droppedContents} content(s) dropped: ${reason} (${this.cacheQueue.length} content(s) waiting, ${sizeMb} MB in memory, ` +
          `${fileSizeMb} MB of files). The North connector transforms and caches content slower than it receives it`
      );
      this.lastQueueFullWarning = now;
      this.droppedContents = 0;
    }
  }

  /**
   * Cache a content: called by `drainCacheQueue` for every content the engine queued (see `queueContent`), and directly
   * by the history queries, the OIBus API and the OIAnalytics setpoints. The `signal` of a history query ends the wait
   * for the transformation of a large file when it stops (see `largeFileTransformations`).
   *
   * Routing:
   *  - Cache full → drop on the floor (the cache-full warning is debounced
   *    inside `cacheIsFull`).
   *  - No transformer matches → drop.
   *  - Transformer is the standard `'file-to-file'` for other files and the
   *    data a file or a payload → stream it into the cache, without reading it.
   *  - Otherwise → run the transformer and cache its output.
   *
   * After caching, `triggerRunIfNecessary()` is called so a configured
   * trigger threshold (file count, element count) can promote this batch to
   * an immediate send instead of waiting for the next cron tick. Skipped while
   * a send is failing: the retry is paced by `caching.error.retryInterval`.
   *
   * `receivedAt` is when the north received a content of its queue (see `drainCacheQueue`): when OIBus stops, `signal` is then
   * the one of the stop, and the routing groups not cached yet are written to disk instead, cached at the next start (see
   * `flushCacheQueue`).
   */
  async cacheContent(
    data: OIBusContent,
    source: CacheMetadataSource,
    signal?: AbortSignal,
    receivedAt: number | null = null
  ): Promise<void> {
    if (this.cacheService.cacheIsFull(this.connector.caching.throttling.maxSize)) {
      return;
    }

    // A single batch coming from a south can carry values from several items, each potentially
    // routed to a different transformer (per item, per group, or the south-level fallback).
    // `buildRoutingGroups` splits the batch so every group is transformed by the transformer that
    // actually targets it, instead of routing the whole batch to a single (earliest) transformer.
    for (const group of this.buildRoutingGroups(data, source)) {
      await this.cacheGroup(group, signal, receivedAt);
    }

    // While a send is failing, `run()` already schedules the retry after `caching.error.retryInterval`.
    // Triggering here would retry immediately, at the pace data arrives, instead of honouring that interval.
    if (this.errorCount > 0) {
      return;
    }
    // Check for trigger right now, once the cache is updated for every group
    this.triggerRunIfNecessary();
  }

  /**
   * Transform and cache a single routing group. Does NOT trigger a run — `cacheContent` triggers once after all groups have
   * been cached. Its outputs are inserted together once the transformation succeeds. When it fails, the content of a south
   * (or of a history query) is kept in the error folder as it came, to transform it again once the cause is fixed (see
   * `transformInputsAgain`); the content of the OIBus API and of the OIAnalytics setpoints is not kept: its sender gets the
   * error. Neither is the content of a history query stopping. The content of the queue whose transformation is interrupted
   * by the stop of OIBus is written to disk, cached at the next start (see `flushCacheQueue`).
   */
  private async cacheGroup(group: RoutingGroup, signal: AbortSignal | undefined, receivedAt: number | null): Promise<void> {
    let outputs: Array<CacheEntry>;
    try {
      if (receivedAt !== null && signal?.aborted) {
        throw signal.reason;
      }
      outputs = await this.transformGroup(group, signal);
    } catch (error: unknown) {
      if (receivedAt !== null && signal?.aborted) {
        await this.cacheService.queueInput(group.data, group.source, toCacheDataSource(group.source), receivedAt);
        this.logger.debug('Transformation interrupted by the stop: its input is written to disk, cached at the next start');
        return;
      }
      if (group.source.source !== 'south' || signal?.aborted) {
        throw error;
      }
      await this.keepFailedInput(group, (error as Error).message);
      return;
    }
    await this.cacheService.commitCacheContents(outputs);
  }

  private async keepFailedInput(group: RoutingGroup, error: string): Promise<void> {
    const transformerId = group.transformer?.transformer.id ?? null;
    const content = group.data.type === 'record-list' ? `${group.data.content.length} element(s)` : `file "${fileContentName(group.data)}"`;
    try {
      await this.cacheService.keepTransformationInput(group.data, group.source, {
        dataSource: toCacheDataSource(group.source),
        transformerId,
        errorReason: `Transformation failed: ${error}`
      });
      this.logger.error(
        `Transformation of ${content} by transformer "${transformerId}" failed, its input is kept in the error folder: ${error}`
      );
    } catch (keepError: unknown) {
      this.logger.error(
        `Transformation of ${content} by transformer "${transformerId}" failed (${error}), and its input could not be kept: ` +
          (keepError as Error).message
      );
    }
  }

  /**
   * Transform a routing group, and return its outputs, written but not inserted (see `CacheService.writeCacheContent`).
   * When the transformation fails, the outputs already written are removed.
   */
  private async transformGroup(group: RoutingGroup, signal?: AbortSignal): Promise<Array<CacheEntry>> {
    const { data, transformer: transformerConfig, source } = group;
    if (!transformerConfig) {
      this.logger.trace(`No transformer configured for data of type ${data.type}. Data will be ignored.`);
      return [];
    }

    const fileToFileOptions = transformerConfig.options as Partial<TransformerFileToFileSettings>;
    if (
      data.type === 'file' &&
      transformerConfig.transformer.type === 'standard' &&
      transformerConfig.transformer.functionName === FileToFileTransformer.transformerName &&
      fileToFileOptions.input?.fileType === 'other'
    ) {
      return [
        await this.writeOtherFile(data, fileToFileOptions as TransformerFileToFileSettings, source, transformerConfig.transformer.id)
      ];
    }

    this.logger.trace(
      `Transforming data of type ${data.type} into ${transformerConfig.transformer.outputType} using transformer ${transformerConfig.transformer.id}`
    );
    return await this.executeTransformation(data, transformerConfig, source, signal);
  }

  /**
   * Split an incoming batch into groups that each map to a single transformer.
   *
   * Only south-sourced `record-list` batches can both (a) carry several items routed to different
   * transformers and (b) be split safely (each point record references its item via `pointId === item.name`).
   * Every other case — non-south sources, files, or a batch whose items
   * all resolve to the same transformer (e.g. a south-level-only transformer) — is returned as a
   * single group, preserving the previous behaviour with no extra work.
   */
  private buildRoutingGroups(data: OIBusContent, source: CacheMetadataSource): Array<RoutingGroup> {
    const singleGroup = () => [{ transformer: this.findTransformer(source), data, source }];

    if (source.source !== 'south' || data.type !== 'record-list') {
      return singleGroup();
    }

    const lookup = this.getTransformerLookup();
    const resolve = (itemId: string): NorthTransformerWithOptions | undefined => {
      const key = `${source.southId}\0${itemId}`;
      return (
        lookup.itemLevel.get(key)?.transformer ??
        lookup.groupLevel.get(key)?.transformer ??
        lookup.southLevel.get(source.southId)?.find(entry => !entry.excludedItemIds.has(itemId))?.transformer
      );
    };

    // Resolve the transformer of every item in the batch and index it by item name (= pointId).
    const transformerByItemName = new Map<string, NorthTransformerWithOptions | undefined>();
    const distinctTransformers = new Set<NorthTransformerWithOptions | undefined>();
    for (const item of source.items) {
      const transformer = resolve(item.id);
      transformerByItemName.set(item.name, transformer);
      distinctTransformers.add(transformer);
    }

    // All items share the same transformer (incl. south-level-only) → no split needed.
    if (distinctTransformers.size <= 1) {
      return singleGroup();
    }

    // Partition the records by the transformer their point is routed to. If any record cannot be
    // attributed to a known item, fall back to a single group to avoid silently dropping data.
    const contentByTransformer = new Map<NorthTransformerWithOptions | undefined, Array<OIBusRecord>>();
    for (const record of data.content) {
      const pointId = String(record.pointId);
      if (!transformerByItemName.has(pointId)) {
        this.logger.warn(
          `Cannot route point "${pointId}" to a transformer: it does not match any source item. Routing the whole batch to a single transformer`
        );
        return singleGroup();
      }
      const transformer = transformerByItemName.get(pointId);
      const records = contentByTransformer.get(transformer);
      if (records) {
        records.push(record);
      } else {
        contentByTransformer.set(transformer, [record]);
      }
    }

    return Array.from(contentByTransformer.entries()).map(([transformer, content]) => {
      const pointIds = new Set(content.map(record => String(record.pointId)));
      return {
        transformer,
        data: { type: 'record-list', content } as OIBusContent,
        source: { ...source, items: source.items.filter(item => pointIds.has(item.name)) }
      };
    });
  }

  /** Whether a transformer applies to the content of this source: it is dropped otherwise */
  usesContentOf(source: CacheMetadataSource): boolean {
    return this.findTransformer(source) !== undefined;
  }

  private findTransformer(metadataSource: CacheMetadataSource): NorthTransformerWithOptions | undefined {
    const lookup = this.getTransformerLookup();

    if (metadataSource.source === 'south') {
      // For items-level and group-level matches we need to preserve the
      // original `.find()` semantics: among all transformers matching ANY of
      // the batch's items, return the one earliest in `connector.transformers`.
      // We track that via `listIndex` stored at cache build time and pick the
      // smallest one across the batch's items.
      const pickEarliest = (table: Map<string, { transformer: NorthTransformerWithOptions; listIndex: number }>) => {
        let best: { transformer: NorthTransformerWithOptions; listIndex: number } | undefined;
        for (const item of metadataSource.items) {
          const candidate = table.get(`${metadataSource.southId}\0${item.id}`);
          if (candidate && (!best || candidate.listIndex < best.listIndex)) {
            best = candidate;
            // Tiny shortcut: index 0 is the floor, can't beat it.
            if (best.listIndex === 0) break;
          }
        }
        return best?.transformer;
      };

      // 1) Items-level (most specific)
      const byItem = pickEarliest(lookup.itemLevel);
      if (byItem) return byItem;

      // 2) Group-level
      const byGroup = pickEarliest(lookup.groupLevel);
      if (byGroup) return byGroup;

      // 3) South-level fallback
      // The first one which does not leave out every item of the batch
      return lookup.southLevel
        .get(metadataSource.southId)
        ?.find(entry => metadataSource.items.length === 0 || metadataSource.items.some(item => !entry.excludedItemIds.has(item.id)))
        ?.transformer;
    }

    if (metadataSource.source === 'oibus-api') {
      return lookup.apiLevel.get(metadataSource.dataSourceId) ?? lookup.allApiSources;
    }

    if (metadataSource.source === 'oianalytics-setpoints') {
      return lookup.oianalyticsSetpoint;
    }

    return undefined;
  }

  private async executeTransformation(
    data: OIBusContent,
    config: NorthTransformerWithOptions,
    source: CacheMetadataSource,
    signal?: AbortSignal
  ): Promise<Array<CacheEntry>> {
    const transformer = createTransformer(config, this.connector, this.logger);

    // In-memory payloads (record-list / file content) go through
    // `transformInMemory`, which lets specialised transformers (e.g. the
    // OIAnalytics one) bypass the JSON.stringify → stream → collect-chunks →
    // JSON.parse round-trip. The base-class default still streamifies for
    // transformers that haven't been specialised. File-on-disk `any` payloads
    // stay on the stream API. Large time-value batches are chunked.
    // Each output (one per chunk of a large batch) is written before the next one is produced
    const outputs = runTransformerOnContent(transformer, data, source, this.connector.caching.throttling.maxNumberOfElements, signal);
    const written: Array<CacheEntry> = [];
    try {
      for await (const { metadata, output } of outputs) {
        written.push(
          await this.cacheService.writeCacheContent(output, {
            contentType: metadata.contentType,
            contentFilename: metadata.contentFile,
            numberOfElement: metadata.numberOfElement,
            dataSource: toCacheDataSource(source),
            transformerId: config.transformer.id
          })
        );
      }
    } catch (error: unknown) {
      await this.cacheService.discardCacheContents(written);
      throw error;
    }
    return written;
  }

  /**
   * Write a file or a payload through the standard 'file-to-file' transformer for other files: streamed as it is or
   * gzipped, under its new name (see `otherFileName`).
   */
  private async writeOtherFile(
    data: OIBusFileContent,
    options: TransformerFileToFileSettings,
    source: CacheMetadataSource,
    transformerId: string
  ): Promise<CacheEntry> {
    // Use the logical filename when provided (preserves relative sub-paths like "subdir/file.json").
    // Fall back to the basename so that absolute paths are never leaked into cache metadata.
    const sourceFilename = data.filename ?? (data.filePath ? path.basename(data.filePath) : null);
    // A file held in memory (JSON from MQTT or the OIBus API) has no file on disk to stream from
    const content: Readable = data.content !== undefined ? Readable.from(data.content) : createReadStream(data.filePath!);
    let output = content;
    if (options.compression) {
      const gzip = zlib.createGzip();
      content.once('error', error => gzip.destroy(error));
      output = content.pipe(gzip);
    }
    return await this.cacheService.writeCacheContent(output, {
      contentType: 'file',
      contentFilename: otherFileName(options, source, sourceFilename),
      dataSource: toCacheDataSource(source),
      transformerId
    });
  }

  /**
   * Wait until the cache is below its maximum size (`caching.throttling.maxSize`, no limit when 0). Used by history
   * queries: unlike a live south, they can wait for the north to send instead of having their data dropped by
   * `cacheContent` while they go on with the next interval. Like `cacheIsFull`, only the cache folder counts (the error
   * and archive folders have their own limits), checked again on every change of the cache size (send,
   * removal...).
   *
   * Throws when `signal` is aborted while it has to wait, so that a stopping history query does not wait for a cache that
   * may never empty. With space left, it returns even when aborted: the results of the interval ending during the stop
   * are cached instead of being queried again on restart.
   */
  async waitForCacheSpace(signal: AbortSignal): Promise<void> {
    if (!this.cacheExceedsMaxSize()) {
      return;
    }
    signal.throwIfAborted();
    this.logCacheSpaceWait();
    await new Promise<void>((resolve, reject) => {
      const cleanUp = () => {
        this.cacheService.cacheSizeEventEmitter.off('cache-size', onCacheSize);
        signal.removeEventListener('abort', onAbort);
      };
      const onCacheSize = () => {
        if (!this.cacheExceedsMaxSize()) {
          cleanUp();
          resolve();
        }
      };
      const onAbort = () => {
        cleanUp();
        reject(signal.reason);
      };
      this.cacheService.cacheSizeEventEmitter.on('cache-size', onCacheSize);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    this.logger.debug('Cache below its maximum size: resuming');
  }

  /** Same check as `cacheIsFull`, without its warning, which announces data being discarded. */
  private cacheExceedsMaxSize(): boolean {
    const maxSize = this.connector.caching.throttling.maxSize;
    return maxSize > 0 && this.cacheService.getCacheContentSizes().cache >= maxSize * 1024 * 1024;
  }

  /** Warn at most once a minute: a cache kept full makes every new result wait for the next send. */
  private logCacheSpaceWait(): void {
    const cacheSize = Math.floor((this.cacheService.getCacheContentSizes().cache / 1024 / 1024) * 100) / 100;
    const message =
      `Waiting for the cache to go below its maximum size (${this.connector.caching.throttling.maxSize} MB) before caching more ` +
      `content. Cache: ${cacheSize} MB`;
    const now = Date.now();
    if (now - this.lastCacheSpaceWarning >= CACHE_SPACE_WARNING_INTERVAL_MS) {
      this.lastCacheSpaceWarning = now;
      this.logger.warn(message);
    } else {
      this.logger.trace(message);
    }
  }

  /** Apply a cache update, then keep the error and archive folders under their maximum sizes. */
  private async updateCacheAndEnforceSizes(updateCommand: CacheContentUpdateCommand): Promise<void> {
    const inputs = await this.cacheService.updateCacheContent(updateCommand);
    if (inputs.length > 0) {
      this.transformInputsAgain(inputs);
    }
    await this.cacheService.enforceFolderMaxSize('error', this.connector.caching.error.maxSize);
    await this.cacheService.enforceFolderMaxSize('archive', this.connector.caching.archive.maxSize);
  }

  isCacheEmpty(): boolean {
    return this.cacheService.cacheIsEmpty();
  }

  async searchCacheContent(searchParams: CacheSearchParam): Promise<Omit<CacheSearchResult, 'metrics'>> {
    return await this.cacheService.searchCacheContent(searchParams);
  }

  async getFileFromCache(folder: DataFolderType, filename: string): Promise<FileCacheContent> {
    return await this.cacheService.getFileFromCache(folder, filename);
  }

  async updateCacheContent(updateCommand: CacheContentUpdateCommand): Promise<void> {
    await this.updateCacheAndEnforceSizes(updateCommand);
  }

  /** Remove the content errored or archived for longer than its retention duration, in hours (0: kept forever). */
  async removeExpiredCacheContent(errorRetentionDuration: number, archiveRetentionDuration: number): Promise<void> {
    await this.cacheService.removeExpiredContent('error', errorRetentionDuration);
    await this.cacheService.removeExpiredContent('archive', archiveRetentionDuration);
  }

  /** Close the cache for good, before its folder is removed: it is never opened again. */
  disposeCache(): void {
    this.cacheService.dispose();
  }

  /**
   * Release transport resources. Also called on a lost connection before a reconnection, so it leaves the cache
   * running: only `stop()` stops it. Subclasses MAY override to close their HTTP client / socket / session;
   * overrides should call `super.disconnect()` so the disconnection is counted in the metrics.
   */
  disconnect(): Promise<void> {
    this.metricsEvent.emit('disconnect', { expected: this.stopping });
    this.logger.info(`"${this.connector.name}" (${this.connector.id}) disconnected`);
    return Promise.resolve();
  }

  /**
   * Graceful shutdown. Symmetric to South's `stop()`:
   *  1. Flip `stopping` and detach the queue listener.
   *  2. Wait for any in-flight `run()` to finish.
   *  3. Clear the queue, disconnect, stop the cache (started again by `start()`).
   */
  async stop(): Promise<void> {
    this.stopping = true;
    this.logger.debug(`Stopping "${this.connector.name}" (${this.connector.id})...`);
    this.taskRunnerEvent.removeAllListeners();
    // Do not keep the shutdown waiting for the end of a wait task
    this.cancelWait();

    if (this.runProgress$) {
      this.logger.debug('Waiting for task to finish');
      await this.runProgress$.promise;
    }

    this.taskJobQueue = [];

    try {
      await this.disconnect();
    } finally {
      // Also when the disconnection fails: the cache of a deleted north must be closed before its folder is removed
      this.cacheService.stop();
      this.stopping = false;
    }
    this.logger.info(`"${this.connector.name}" stopped`);
  }

  refreshLogger(): void {
    this.logger = loggerService.createChildLogger('north', this.connector.id, this.connector.name);
    this.cacheService.refreshLogger('north', this.connector.id, this.connector.name);
  }

  /**
   * Empty the cache (cache + error + archive folders). Triggered by the
   * operator from the UI. Subclasses do NOT need to override; this only
   * touches files, not transport state.
   */
  async resetCache(): Promise<void> {
    await this.cacheService.removeAllCacheContent();
  }

  /**
   * Check cache state and possibly enqueue an immediate send tick. Three
   * trigger paths, in order:
   *  1. `errorCount > 0` → a retry task so a previously failed send gets
   *     another shot without waiting for the next cron.
   *  2. Raw-file queue depth past `caching.trigger.numberOfFiles` → flush.
   *  3. Element queue depth past `caching.trigger.numberOfElements` → flush.
   *
   * The pace between sends is kept by the wait tasks of the queue, not here.
   */
  private triggerRunIfNecessary(): void {
    // A stopping connector must not re-arm the queue
    if (this.stopping) {
      return;
    }

    if (this.errorCount > 0) {
      this.addTaskToQueue({ id: 'retry', name: `Retry content after ${this.errorCount} errors` });
      return;
    }

    // Trigger because a file is in the queue and it must be sent immediately
    const numberOfFiles = this.cacheService.getNumberOfRawFilesInQueue();
    if (numberOfFiles >= this.connector.caching.trigger.numberOfFiles && this.connector.caching.trigger.numberOfFiles > 0) {
      this.addTaskToQueue({ id: 'limit-reach', name: `${numberOfFiles} files in queue, sending it immediately` });
      return;
    }
    // Trigger because a group count is reach
    const numberOfElement = this.cacheService.getNumberOfElementsInQueue();
    if (numberOfElement >= this.connector.caching.trigger.numberOfElements && this.connector.caching.trigger.numberOfElements > 0) {
      this.addTaskToQueue({
        id: 'limit-reach',
        name: `Limit reach: ${numberOfElement} elements in queue >= ${this.connector.caching.trigger.numberOfElements}`
      });
      return;
    }
  }

  /**
   * Content types this North can deliver, expressed as the `contentType`
   * strings produced by South connectors and transformers (e.g.
   * `'oianalytics'`, `'file'`, `'modbus'`). The wrapper routes any other
   * content type to the error folder so misrouted payloads don't get
   * delivered to a destination that can't handle them.
   */
  abstract supportedTypes(): Array<string>;

  /**
   * The identity the server presents with the connector's current settings, obtained without trusting it and without
   * authenticating to the server (no credential is sent), so that a user can review it before trusting it. `null` when the
   * connector does not check the identity of its server with these settings (the default: a protocol which does not
   * authenticate the server, or OPC UA with the security mode None). The connectors which check it override this method,
   * and refuse a server whose identity is not trusted at each connection (see `ServerIdentityVerifier`).
   */
  retrieveServerIdentity(): Promise<ServerIdentity | null> {
    return Promise.resolve(null);
  }

  /**
   * How the identity the server presented (see `retrieveServerIdentity`) compares with the trust of the connector: the
   * connectors which check the identity of their server override it.
   */
  getServerIdentityTrustStatus(_presented: ServerIdentity): ServerIdentityTrustStatus {
    return 'unknown';
  }

  /**
   * Trusts the identity of the server trusted in the form of the connector, not saved yet, instead of the entry of the store
   * its settings select (a throwaway connector testing the form)
   */
  trustFormServerIdentity(identity: ServerIdentity | null): void {
    this.formServerIdentity = identity;
  }

  /** Whether the connector refused its server at its last connection, its identity being pending until a user trusts it. */
  isServerNotTrusted(): boolean {
    return this.serverIdentityVerifier.pendingIdentity !== null;
  }

  /** The identity of the server the connector refused at its last connection, see `isServerNotTrusted()`. */
  getPendingServerIdentity(): PresentedServerIdentity | null {
    return this.serverIdentityVerifier.pendingIdentity;
  }

  /**
   * Probe the destination with the connector's current settings. Surfaces
   * protocol-specific diagnostics for the UI's "test connection" button.
   * Must not mutate connector state.
   */
  abstract testConnection(): Promise<OIBusConnectionTestResult>;

  /**
   * The actual send. Receives the cached file as a read stream plus its
   * metadata. May throw — `handleContentWrapper` handles retry and
   * error-folder routing. If a thrown error sets `forceRetry`, the file stays
   * in the cache forever (no error-folder fallback); use it when the failure
   * is transient by definition (network blip).
   */
  abstract handleContent(contentStream: Readable, cacheMetadata: CacheMetadata): Promise<void>;

  /** Absolute path of the cache root for this connector. */
  protected getCacheFolder() {
    return this.cacheService.cacheFolder;
  }
}

/**
 * Identify the South connector at the source of cached content, so that content from different South connectors is
 * never merged together and the receiver can know where it comes from. Null for content not coming from a South
 * connector: history queries (one per cache anyway), OIBus API, OIAnalytics setpoints.
 */
export const toCacheDataSource = (source: CacheMetadataSource): CacheMetadataDataSource | null =>
  source.source === 'south' && !source.historyQuery ? { id: source.southId, name: source.southName } : null;
