import { AsyncLocalStorage } from 'node:async_hooks';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { DateTime } from 'luxon';

import type { OIBusContent, OIBusFileContent, OIBusRecord, OIBusRecordListContent } from '../../shared/model/common/content.model';
import type { Instant, Interval } from '../../shared/model/common/types';
import { IOT_FAMILY_SOUTH_TYPES, SOUTH_SINGLE_ITEMS } from '../../shared/model/connector/south-manifest.model';
import type { SouthItemSettings, SouthSettings } from '../../shared/model/connector/south-settings.model';
import { southSendsCredentialsInClear } from '../../shared/model/domain/clear-text-credentials.model';
import { southConnectionStringWeakensTls } from '../../shared/model/domain/connection-string-tls.model';
import type { OIBusConnectionTestResult } from '../../shared/model/domain/engine.model';
import type { PresentedServerIdentity, ServerIdentity, ServerIdentityTrustStatus } from '../../shared/model/domain/server-identity.model';
import type {
  SouthConnectorItemQueryResult,
  SouthConnectorItemTestingSettings,
  SouthHistoryEmptyIntervalStrategy,
  SouthHistoryRecoveryStrategy
} from '../../shared/model/domain/south-connector.model';

import ServerIdentityVerifier from '../service/server-identity-verifier';
import TypedEventEmitter from '../service/typed-event-emitter';
import type { QueryTimeVariablesUsage } from '../service/utils';
import { delay, generateIntervals, getErrorMessage, groupItemsByGroup, workUnitLogCtx } from '../service/utils';
import type { SouthConfigurationDiscovery, SouthDirectQuery, SouthExplore, SouthHistoryQuery, SouthSubscription } from './south-interface';

type HistoryQueryWarning = 'missing-time-variable' | 'inline-offset';
// State of a run in flight: a scheduled task (with its history query, if any) or a history query driven directly.
// Unlike `stopping`, it stays set once stop() has returned, for the runs that outlived the stop
interface RunState {
  items: Array<SouthConnectorItemEntity<SouthItemSettings>>;
  // Set by stop(): the run ends after its current query
  cancelled: boolean;
  // Set when stop() gave up waiting for the run: the connector may be stopped, deleted or started again when the run
  // ends, so it must not change the scheduling nor the connection of the connector anymore
  abandoned: boolean;
  // Set on an abandoned run whose items may be queried again without waiting for it, or whose cached last values have
  // been reset: it must not save its last value anymore
  forgotten?: boolean;
  // Interval of the history query in progress, which addContent tags the content with (consumed e.g. by the
  // @QueryStartTime/@QueryEndTime filename variables of the file transformers). Kept with the run, since several ones
  // may query at the same time. Empty outside a history query, where content isn't bound to a window
  interval?: Interval;
  // Number of operations in progress which stop() must not interrupt, see SouthConnector.finishBeforeStop
  uninterruptible?: number;
  // Set for the run of a Configuration Workflow, which has no items
  workflowId?: string;
}

/**
 * The newest `timestamp` field of records, as a UTC ISO instant, null when none carries a valid one. Timestamps in UTC
 * (ending with `Z`, as OIBus produces them) are compared as text, so that a large batch is not parsed record by record;
 * a batch with other offsets is parsed with `Date.parse` (several times faster than luxon on large batches).
 */
export const newestTimestamp = (records: Array<OIBusRecord>): Instant | null => {
  let newest: string | null = null;
  let allUtc = true;
  for (const record of records) {
    const timestamp = record.timestamp;
    if (typeof timestamp !== 'string') continue;
    allUtc &&= timestamp.endsWith('Z');
    if (newest === null || timestamp > newest) {
      newest = timestamp;
    }
  }
  if (newest === null) return null;
  let newestMillis = Number.NaN;
  if (allUtc) {
    newestMillis = Date.parse(newest);
  } else {
    for (const record of records) {
      const millis = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : Number.NaN;
      if (!Number.isNaN(millis) && (Number.isNaN(newestMillis) || millis > newestMillis)) {
        newestMillis = millis;
      }
    }
  }
  return Number.isNaN(newestMillis) ? null : new Date(newestMillis).toISOString();
};

// Time stop() waits for the runs in flight which do not add any content, and its limit for the ones which still do, see
// SouthConnector.waitForRuns
const RUN_STOP_TIMEOUT_MS = 10_000;
const RUN_STOP_MAX_DURATION_MS = 60_000;
// Time during which the items of an abandoned run are not queried again, unless it ends before
const ABANDONED_RUN_TIMEOUT_MS = 5 * 60_000;
// Delay before trying again to subscribe to (or unsubscribe from) the items for which it failed, while the connector stays connected
const SUBSCRIPTIONS_RETRY_DELAY_MS = 60_000;
// Maximum number of item names in the log of the runs stop() did not wait for
const MAX_LOGGED_ITEMS = 10;

/** Events published by a South connector's {@link SouthConnector.metricsEvent}. */
export interface SouthMetricsEvents {
  connect: { lastConnection: Instant };
  'run-start': { lastRunStart: Instant };
  'run-end': { lastRunDuration: number };
  // Emitted at the end of every run, even when runs overlap (unlike run-end): failed when a query threw
  'run-complete': { runDuration: number; failed: boolean };
  // Emitted when the connector disconnects: expected when it is stopping, a lost connection otherwise
  disconnect: { expected: boolean };
  'history-query-interval': {
    currentIntervalStart: Instant;
    currentIntervalEnd: Instant;
    // 1-based index of this interval within the current lead/item's own generated interval list.
    currentIntervalNumber: number;
    // Total number of intervals generated for the current lead/item.
    numberOfIntervals: number;
    // Only set for SOUTH_SINGLE_ITEMS connectors, where items are queried one at a time.
    currentItemName?: string;
    currentItemNumber?: number;
    numberOfItems?: number;
  };
  // Emitted once per item, before it is queried, for SOUTH_SINGLE_ITEMS connectors — needed because
  // an item whose window is already caught up may emit zero `history-query-interval` events, so the
  // UI would otherwise have no boundary event to show progress moving to the next item.
  'history-query-item-start': { itemName: string; currentItemNumber: number; numberOfItems: number };
  // a file (e.g. MQTT payloads) has no record, hence the `| null`.
  // newestValueTimestamp: the newest `timestamp` field of the records retrieved, null when none carries one
  'add-values': { numberOfValuesRetrieved: number; lastValueRetrieved: OIBusRecord | null; newestValueTimestamp: Instant | null };
  'add-file': { lastFileRetrieved: string };
}
import type { ILogger } from '../model/logger.model';
import type { ScanMode } from '../model/scan-mode.model';
import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../model/south-connector.model';
import type SouthCacheRepository from '../repository/cache/south-cache.repository';
import type { SouthCacheEntry } from '../repository/cache/south-cache.repository';
import { loggerService } from '../service/logger/logger.service';
import { getItemCachingSettings, shouldCacheValue } from '../service/south-caching-strategy.service';
import { connectionStringWeakensTlsWarning, CONNECTOR_IN_CLEAR_WARNING } from '../service/utils-clear-text';

/**
 * Base class for every South connector.
 *
 * **Responsibilities**
 *  - Run a per-scan-mode cron that calls `run()` (which fans out to
 *    `directQueryHandler` and/or `historyQueryHandler` depending on the
 *    capabilities the subclass implements).
 *  - Persist a per-item `trackedInstant` in the South cache so history queries
 *    are resumable across restarts (no re-querying already-fetched data).
 *  - Manage subscription items (`scanMode.id === 'subscription'`) by diffing
 *    the desired item set against the live subscriptions.
 *  - Forward retrieved content (records / files / opaque payloads) to the
 *    engine via the `addContent*` family.
 *
 * **What a subclass implements**
 *  - One or more capability interfaces from `./south-interface`:
 *      `SouthDirectQuery`     → implement `directQuery(items)` for one-shot reads
 *      `SouthHistoryQuery`    → implement `historyQuery(items, start, end)` for HA
 *      `SouthSubscription`    → implement `subscribe(items)` + `unsubscribe(items)`
 *    Capabilities are discovered via `hasDirectQuery()` / `hasHistoryQuery()` /
 *    `hasSubscription()` which do a structural `in`-check, so subclasses don't
 *    need to declare a flag.
 *  - `testConnection()` and `testItem()` for the UI's "test" buttons.
 *
 * **Run-loop contract**
 *  - Cron ownership lives in the engine (`DataStreamEngine`), which runs a single shared cron per
 *    scan mode and calls `trigger(scanMode)` on every south connector on each tick, regardless
 *    of whether that connector actually uses it — `trigger` itself is the one place that decides
 *    whether there's anything to do, so the engine doesn't need to track per-connector interest.
 *    Enabled items are grouped via `groupItemsByGroup` (so multi-item connectors batch grouped
 *    items into a single request, and single-item connectors get one call per item) into one or
 *    more work-units, bucketed by scan mode ahead of time in `itemGroupsByScanModeId` — rebuilt
 *    once whenever `connector.items` changes, not on every tick — so `trigger()` just looks up
 *    this scan mode's work-units.
 *  - Every enabled item tracks a status: `'pending'` (idle) → `'queued'`
 *    (enqueued by a cron tick, waiting for a free execution slot) →
 *    `'running'` (currently being queried) → back to `'pending'`. A work-unit
 *    whose items are already `'queued'` or `'running'` is dropped when its
 *    scan mode fires again (backpressure signal, throttled to one warning per
 *    hour per work-unit) — the rest of that scan mode's work-units, and any
 *    other scan mode's work-units, are unaffected.
 *  - `dispatch()` drains `taskQueue` into `runTask()` while the number of
 *    in-flight tasks is below `getMaxParallelRun()` (default 1, i.e. today's
 *    fully-sequential behavior; connectors that can safely handle more
 *    concurrent queries override it). It is called synchronously — with no
 *    `await` between checking for a free slot and claiming it — every time
 *    new work is queued or a task finishes, so a freed slot is picked up
 *    immediately.
 *  - `stop()` flips a `stopping` flag and awaits, for a bounded time, every in-flight task from
 *    `runningTasks` and every history query from `historyRuns` (including the
 *    one-shot History Query runs that call `historyQueryHandler` directly,
 *    bypassing this scheduler entirely), so the engine can shut down cleanly
 *    mid-scan regardless of how many queries are running at once.
 */
export default abstract class SouthConnector<T extends SouthSettings, I extends SouthItemSettings> {
  protected logger!: ILogger;
  // Last time a "previous cron still running" warning was emitted per work-unit (group id, or item
  // id for connectors/items that don't group). Used to throttle that warning to once an hour
  // (logging the in-between occurrences as trace) to avoid flooding.
  private lastBackpressureWarnByUnitId: Map<string, DateTime> = new Map<string, DateTime>();
  // History query warnings (see buildIntervals) already emitted per work-unit. Each one is logged as a warning
  // the first time only, then as a trace, until the connector is restarted.
  private historyQueryWarnedByUnitKey: Map<string, Set<HistoryQueryWarning>> = new Map<string, Set<HistoryQueryWarning>>();
  // Per-item scheduling status. Only enabled items are tracked; a missing entry is equivalent to 'pending'.
  private itemStatus = new Map<string, 'pending' | 'queued' | 'running'>();
  // Per-workflow scheduling status, sibling of itemStatus - a Configuration Workflow run is queued
  // on this same connector's queue (see enqueueWorkflowRun) so it's interleaved, never concurrent,
  // with this connector's own scheduled reads on a possibly-shared live session (e.g. OPC-UA).
  private workflowStatus = new Map<string, 'queued' | 'running'>();
  // FIFO queue of work-units waiting for a free slot: either a group of items (or a singleton array
  // for connectors in SOUTH_SINGLE_ITEMS), or a Configuration Workflow run (see enqueueWorkflowRun).
  private taskQueue: Array<
    | { kind: 'items'; scanModeId: string; items: Array<SouthConnectorItemEntity<I>> }
    | { kind: 'workflow'; workflowId: string; run: () => Promise<void>; cancel: () => void }
  > = [];
  // Every currently-running task's promise, with its state. Its size is the current concurrency; stop() cancels and
  // awaits all of them.
  private runningTasks = new Map<Promise<void>, RunState>();
  // Every history query in flight, scheduled or driven directly (see HistoryQuery), with its state. stop() cancels and
  // awaits all of them
  private historyRuns = new Map<Promise<void>, RunState>();
  // Runs stop() did not wait for and which have not ended yet. Their items are not queried until then, so that the same
  // data is not retrieved twice and the next query goes on from the last value they save
  private abandonedRuns = new Map<RunState, { ended: Promise<void>; since: number }>();
  // State of the run on behalf of which the current code is executed, if any
  private readonly runContext = new AsyncLocalStorage<RunState>();
  // Number of contents added by the runs in flight since the connector is stopping, see waitForRuns
  private contentsAddedWhileStopping = 0;
  // Enabled items grouped via `groupItemsByGroup`, bucketed by their effective scan mode id (own
  // scan mode, or the group's when it has one). Rebuilt once whenever `connector.items` changes (see
  // the constructor and the `connectorConfiguration` setter) so `trigger()` — called on every scan
  // mode tick for every south connector, most of which are no-ops — doesn't redo this filter/group
  // work on every single tick.
  private itemGroupsByScanModeId = new Map<string, Array<Array<SouthConnectorItemEntity<I>>>>();
  private stopping = false;
  // Whether the connector has been stopped and not started since, see onAbandonedRunEnd
  private stopped = false;
  // Set once the connector is stopped to be deleted, see markAsDeleted
  private deleted = false;
  private subscribedItems: Array<SouthConnectorItemEntity<I>> = [];
  // Renewed at each connection, null once disconnected: an update of the subscriptions which outlives its connection must not
  // change the ones of the next connection
  private subscriptionSession: symbol | null = null;
  // The last update of the subscriptions, which the next one waits for
  private subscriptionsUpdate: Promise<void> = Promise.resolve();
  private subscriptionsRetryTimeout: NodeJS.Timeout | null = null;
  protected readonly tmpFolder: string;

  public connectedEvent: EventEmitter = new EventEmitter();
  public metricsEvent: TypedEventEmitter<SouthMetricsEvents> = new TypedEventEmitter<SouthMetricsEvents>();
  // Checks the identity of the server, for the connectors which check it (see retrieveServerIdentity)
  public readonly serverIdentityVerifier = new ServerIdentityVerifier(() => this.logger);
  // The identity of the server trusted in the form of the connector, not saved yet: a throwaway connector testing the form
  // trusts it, instead of the entry of the certificate store its settings select
  protected formServerIdentity: ServerIdentity | null = null;

  // Counts concurrently in-flight historyQueryHandler() calls. historyIsRunning below is derived
  // from this counter (rather than being set true/false directly) since more than one work-unit's
  // history query can be running at once — a plain boolean would let one task's completion
  // prematurely clear the flag while a sibling task is still running.
  private historyRunningCount = 0;
  historyIsRunning = false;

  // Start of the most recently started run that has ended, so that the duration of a run ending after a run started
  // later (runs in parallel) does not replace the duration of that later run.
  private lastEndedRunStart: DateTime | null = null;

  protected connector: SouthConnectorEntity<T, I>;
  private engineAddContentCallback: (
    southId: string,
    data: OIBusContent,
    queryTime: Instant,
    items: Array<SouthConnectorItemEntity<SouthItemSettings>>,
    queryStartTime?: Instant | null,
    queryEndTime?: Instant | null
  ) => Promise<void>;
  protected readonly southCacheRepository: SouthCacheRepository;
  protected cacheFolderPath: string;

  protected constructor(
    connector: SouthConnectorEntity<T, I>,
    engineAddContentCallback: (
      southId: string,
      data: OIBusContent,
      queryTime: Instant,
      items: Array<SouthConnectorItemEntity<SouthItemSettings>>,
      queryStartTime?: Instant | null,
      queryEndTime?: Instant | null
    ) => Promise<void>,
    southCacheRepository: SouthCacheRepository,
    cacheFolderPath: string
  ) {
    this.connector = connector;
    this.engineAddContentCallback = engineAddContentCallback;
    this.southCacheRepository = southCacheRepository;
    this.cacheFolderPath = cacheFolderPath;
    this.logger = loggerService.createChildLogger('south', this.connector.id, this.connector.name);
    this.tmpFolder = path.resolve(cacheFolderPath, 'tmp');
    this.rebuildItemGroupsByScanMode();
  }

  /**
   * Recompute `itemGroupsByScanModeId` from the current `connector.items`. Called once from the
   * constructor and again whenever `connectorConfiguration` is reassigned (the only place
   * `connector` itself changes) — never from `trigger()`, which just reads the result.
   */
  private rebuildItemGroupsByScanMode(): void {
    this.itemGroupsByScanModeId.clear();
    const itemsByScanModeId = new Map<string, Array<SouthConnectorItemEntity<I>>>();
    // Some throwaway test fixtures construct a connector entity without `items` (e.g. `{} as
    // SouthConnectorEntity<...>` for a metrics-only mock) — real entities from the repository
    // always populate it, so this is just defensive, not a real production case.
    for (const item of this.connector.items ?? []) {
      if (!item.enabled) continue;
      // An enabled item should always carry either its own scan mode or a group (validated on
      // write by copySouthItemCommandToSouthItemEntity) — but older/corrupted rows written before
      // that guard existed can still have neither. Skip rather than crash: one bad item must not
      // take the whole connector's reload down with it.
      if (!item.group && !item.scanMode) {
        this.logger.error(`Item "${item.name}" (id: ${item.id}) has no scan mode and no group: skipping it`);
        continue;
      }
      const scanModeId = item.group ? item.group.scanMode.id : item.scanMode!.id;
      const items = itemsByScanModeId.get(scanModeId);
      if (items) {
        items.push(item);
      } else {
        itemsByScanModeId.set(scanModeId, [item]);
      }
    }
    for (const [scanModeId, items] of itemsByScanModeId) {
      this.itemGroupsByScanModeId.set(scanModeId, groupItemsByGroup<I>(this.connector.type, items));
    }

    // Drop backpressure-warning timestamps for work-units that no longer exist, so a connector
    // whose items/groups get added, renamed or recreated over its lifetime doesn't accumulate
    // stale entries forever — unlike itemStatus/itemGroupsByScanModeId, this map has no other
    // eviction path.
    const currentUnitKeys = new Set<string>();
    for (const groupedItemsList of this.itemGroupsByScanModeId.values()) {
      for (const items of groupedItemsList) {
        currentUnitKeys.add(this.getUnitKey(items));
      }
    }
    for (const unitKey of this.lastBackpressureWarnByUnitId.keys()) {
      if (!currentUnitKeys.has(unitKey)) {
        this.lastBackpressureWarnByUnitId.delete(unitKey);
      }
    }
    for (const unitKey of this.historyQueryWarnedByUnitKey.keys()) {
      if (!currentUnitKeys.has(unitKey)) {
        this.historyQueryWarnedByUnitKey.delete(unitKey);
      }
    }
  }

  /**
   * Maximum number of work-units this connector may query concurrently. Defaults to 1 (today's
   * fully-sequential behavior). Connectors whose session/connection model can safely support more
   * concurrent queries override this, reading their own settings and applying their own hard
   * ceiling (there's no common `maxParallelRun` field on the `SouthSettings` union, so this stays
   * per-subclass rather than cast against it here).
   */
  protected getMaxParallelRun(): number {
    return 1;
  }

  /**
   * Stable key identifying a work-unit for backpressure dedup/warning purposes.
   *
   * Derived from the ACTUAL shape of `items` (as produced by `groupItemsByGroup`) rather than
   * re-inferring from the lead item's own `group`: a length-1 array is never actually behaving
   * as a merged group in this scheduling context, whether because its connector type doesn't
   * support grouping (`SOUTH_SINGLE_ITEMS`), or it's simply the only currently-eligible item in
   * its group — checking the lead item's group instead would wrongly collide two independent
   * singleton items of a single-item connector that happen to share a group id.
   */
  private getUnitKey(items: Array<SouthConnectorItemEntity<I>>): string {
    const lead = items[0];
    return items.length > 1 && lead.group ? `group:${lead.group.id}` : `item:${lead.id}`;
  }

  /**
   * Connect the south connector if it is enabled. No-op when the connector is
   * disabled — the engine still constructs it so the UI can read settings, but
   * we don't spin up cron jobs or open connections.
   */
  async start(): Promise<void> {
    this.serverIdentityVerifier.reset();
    if (this.isEnabled()) {
      this.logger.debug(`South connector ${this.connector.name} enabled. Starting services...`);
      this.stopped = false;
      this.moveGroupLastValuesToItems();
      await this.connect();
    }
  }

  /**
   * The items of a group of a single-item connector each have their own cache row. A connector which joined
   * `SOUTH_SINGLE_ITEMS` (MongoDB, since 4.0.0-beta-0) may still have the row its former version shared between the items of
   * a group: they resume from its tracked instant instead of missing the data since then.
   */
  private moveGroupLastValuesToItems(): void {
    if (!SOUTH_SINGLE_ITEMS.includes(this.connector.type)) return;
    const itemIdsByGroupId = new Map<string, Array<string>>();
    for (const item of this.connector.items) {
      if (!item.group) continue;
      const itemIds = itemIdsByGroupId.get(item.group.id);
      if (itemIds) {
        itemIds.push(item.id);
      } else {
        itemIdsByGroupId.set(item.group.id, [item.id]);
      }
    }
    for (const [groupId, itemIds] of itemIdsByGroupId) {
      this.southCacheRepository.moveGroupLastValueToItems(this.connector.id, groupId, itemIds);
    }
  }

  /**
   * Signal the connector is ready to schedule work.
   *
   * Subclasses MAY override to establish the underlying transport (TCP, OPC
   * UA session, MQTT client, etc.). Overrides should call `super.connect()` so
   * subscription bookkeeping and the `'connected'` event are kept in sync.
   */
  connect(): Promise<void> {
    if (southSendsCredentialsInClear(this.connector.type, this.connector.settings)) {
      this.logger.warn(CONNECTOR_IN_CLEAR_WARNING);
    }
    const weakeningOptions = southConnectionStringWeakensTls(this.connector.type, this.connector.settings);
    if (weakeningOptions.length) {
      this.logger.warn(connectionStringWeakensTlsWarning(weakeningOptions));
    }
    this.resetSubscriptions(Symbol('connected'));
    this.metricsEvent.emit('connect', {
      lastConnection: DateTime.now().toUTC().toISO()!
    });

    this.connectedEvent.emit('connected');
    return Promise.resolve();
  }

  /** Forget the subscriptions of the previous connection, and its updates which have not ended: nothing waits for them */
  private resetSubscriptions(session: symbol | null): void {
    this.subscriptionSession = session;
    this.subscribedItems = [];
    this.subscriptionsUpdate = Promise.resolve();
    this.clearSubscriptionsRetry();
  }

  private clearSubscriptionsRetry(): void {
    if (this.subscriptionsRetryTimeout) {
      clearTimeout(this.subscriptionsRetryTimeout);
      this.subscriptionsRetryTimeout = null;
    }
  }

  /**
   * Diff the configured subscription items against what we're currently
   * subscribed to and call `subscribe()` / `unsubscribe()` to reconcile. An
   * item whose settings changed is unsubscribed, then subscribed again.
   *
   * "Subscription items" are items whose *effective* scan mode is the
   * reserved `'subscription'` id — push-driven rather than pull-driven, so
   * they don't run through the cron loop. Read straight from
   * `itemGroupsByScanModeId` (the same effective-scan-mode bucketing
   * `trigger()` uses, keyed here by the reserved id instead of a real scan
   * mode), flattened back into one array since grouping doesn't matter for
   * subscriptions. Subclasses must implement `SouthSubscription` for this to
   * do anything; non-subscription connectors get a trace log and return.
   *
   * The updates of a connection run one after the other, each with the items
   * configured when it starts.
   *
   * Errors from `subscribe()` / `unsubscribe()` are logged per-batch but never
   * rethrown — a partial failure on either side leaves the connector running
   * with whatever subscriptions did succeed, and the others are tried again
   * after SUBSCRIPTIONS_RETRY_DELAY_MS.
   */
  async updateSubscriptions(): Promise<void> {
    if (!this.hasSubscription()) {
      this.logger.trace('This connector does not support subscriptions');
      return;
    }
    const session = this.subscriptionSession;
    this.subscriptionsUpdate = this.subscriptionsUpdate.then(() => this.runSubscriptionsUpdate(session));
    await this.subscriptionsUpdate;
  }

  private async runSubscriptionsUpdate(session: symbol | null): Promise<void> {
    if (!this.hasSubscription() || session !== this.subscriptionSession) {
      return;
    }
    this.clearSubscriptionsRetry();
    let failed = false;
    // itemGroupsByScanModeId already buckets enabled items by this same effective scan mode
    // (own, or the group's when it has one) — 'subscription' is just another bucket key in it.
    const subscriptionItems = (this.itemGroupsByScanModeId.get('subscription') ?? []).flat();
    const configuredSettings = new Map(subscriptionItems.map(item => [item.id, item.settings]));

    // Items to unsubscribe: those not to be subscribed anymore, and those whose settings changed. They are the items as they
    // were subscribed, with their previous settings (the topic to unsubscribe from, for example)
    const itemsToUnsubscribe = this.subscribedItems.filter(item => !isDeepStrictEqual(item.settings, configuredSettings.get(item.id)));
    if (itemsToUnsubscribe.length > 0) {
      try {
        this.logger.trace(`Unsubscribing from ${itemsToUnsubscribe.length} items`);
        await this.unsubscribe(itemsToUnsubscribe);
        const unsubscribedIds = new Set(itemsToUnsubscribe.map(item => item.id));
        if (session === this.subscriptionSession) {
          this.subscribedItems = this.subscribedItems.filter(item => !unsubscribedIds.has(item.id));
        }
      } catch (error: unknown) {
        this.logger.error(`Error when unsubscribing from items: ${getErrorMessage(error)}`);
        failed = true;
      }
    }
    // Disconnected in the meantime: every item is subscribed to by the first update of the next connection
    if (session !== this.subscriptionSession) {
      return;
    }
    // Items to subscribe: those not subscribed, once the ones whose settings changed are unsubscribed. An item which could not
    // be unsubscribed is still subscribed with its previous settings: both are tried again at the next update
    const subscribedIds = new Set(this.subscribedItems.map(item => item.id));
    const itemsToSubscribe = subscriptionItems.filter(item => !subscribedIds.has(item.id));
    if (itemsToSubscribe.length > 0) {
      try {
        this.logger.trace(`Subscribing to ${itemsToSubscribe.length} new items`);
        const failedIds = new Set(((await this.subscribe(itemsToSubscribe)) ?? []).map(item => item.id));
        if (session !== this.subscriptionSession) {
          return;
        }
        this.subscribedItems.push(...itemsToSubscribe.filter(item => !failedIds.has(item.id)));
        failed ||= failedIds.size > 0;
      } catch (error: unknown) {
        this.logger.error(`Error when subscribing to new items: ${getErrorMessage(error)}`);
        failed = true;
      }
    }
    // Without a connection, nothing is tried again: every item is subscribed to once connected
    if (failed && session && session === this.subscriptionSession) {
      this.subscriptionsRetryTimeout = setTimeout(() => this.updateSubscriptions(), SUBSCRIPTIONS_RETRY_DELAY_MS);
    }
  }

  isEnabled(): boolean {
    return this.connector.enabled;
  }

  /**
   * Handle a scan-mode tick. Called by the engine (`DataStreamEngine`), which owns a single shared
   * cron per scan mode and fans out to every south connector on each tick — this method is a no-op
   * for a disabled connector or one with no items on this scan mode, so the engine doesn't need to
   * track which connectors currently care about which scan mode.
   *
   * Looks up this scan mode's work-units from `itemGroupsByScanModeId` — enabled items already
   * grouped via `groupItemsByGroup` (so multi-item connectors batch grouped items into a single
   * request, single-item connectors get one call per item) and bucketed by scan mode, computed
   * once in `rebuildItemGroupsByScanMode()` rather than refiltered/regrouped on every tick. A
   * work-unit is dropped (logged but not re-enqueued) when any of its items is already `'queued'`
   * or `'running'` — i.e. the previous tick's work for that same group/item hasn't finished yet.
   * This is a backpressure signal — usually it means the scan interval is too short for the work
   * being done — surfaced as a throttled warning (once per hour per work-unit) so operators see it
   * without flooding the logs. Other work-units for the same scan mode, and any other scan mode,
   * are unaffected.
   *
   * Newly-queued work-units are handed to `dispatch()`, which starts them
   * immediately if a concurrency slot is free.
   */
  trigger(scanMode: ScanMode): void {
    // The engine calls this unconditionally for every south connector on every scan-mode tick
    // (it no longer tracks which connectors are enabled/interested), so a disabled connector must
    // ignore the tick itself rather than relying on a cron that only used to exist while enabled.
    if (!this.isEnabled()) {
      this.logger.trace(`Connector is disabled. Cron "${scanMode.name}" (${scanMode.cron}) not added`);
      return;
    }
    if (this.stopping) {
      this.logger.trace(`Connector is exiting. Cron "${scanMode.name}" (${scanMode.cron}) not added`);
      return;
    }
    const groupedItemsList = this.itemGroupsByScanModeId.get(scanMode.id);
    if (!groupedItemsList || groupedItemsList.length === 0) {
      this.logger.trace(`No items to run for scan mode ${scanMode.name}`);
      return;
    }

    const itemCount = groupedItemsList.reduce((count, items) => count + items.length, 0);
    this.logger.trace(`Queuing ${itemCount} items for scan mode ${scanMode.name}, grouped in ${groupedItemsList.length} groups`);

    const abandonedItemIds = this.getAbandonedItemIds();
    for (const items of groupedItemsList) {
      if (
        items.some(
          item => this.itemStatus.get(item.id) === 'queued' || this.itemStatus.get(item.id) === 'running' || abandonedItemIds.has(item.id)
        )
      ) {
        this.warnBackpressure(scanMode, items);
        continue;
      }
      for (const item of items) {
        this.itemStatus.set(item.id, 'queued');
      }
      this.taskQueue.push({ kind: 'items', scanModeId: scanMode.id, items });
    }
    this.dispatch();
  }

  /**
   * Queues a Configuration Workflow run as another work-unit on this connector's own task queue -
   * so a scheduled or manual run is interleaved with, never literally concurrent with, this
   * connector's own scheduled item reads on a possibly-shared live session (e.g. an OPC-UA
   * session), through the exact same `getMaxParallelRun()` ceiling as everything else. `run` is
   * called once a slot is free; its resolution/rejection is forwarded to the returned promise.
   *
   * Unlike `trigger()`, this does NOT gate on `isEnabled()` - a manual "run now" must work against a
   * disabled connector's live session (the same way `explore()`/discovery already does), so a
   * workflow can be built and tested before its connector is switched on. A scheduled tick must
   * still respect the enabled flag, but that's checked by the caller before this is ever invoked
   * (see ConfigurationWorkflowRunService.runScheduled), exactly like `trigger()` checks it itself
   * before queuing an 'items' work-unit, rather than pushing that decision down here.
   *
   * Returns `null` (without queuing anything) if the connector is exiting, or if this workflow is
   * already queued or running - the same backpressure semantics `trigger()` applies to items, just
   * keyed by `workflowId` instead of a work-unit's items. Callers decide what a `null` means for
   * them: a scheduled tick silently skips it (matching a dropped item work-unit); a manual "run now"
   * surfaces it to the caller as "already running".
   */
  enqueueWorkflowRun<T>(workflowId: string, run: () => Promise<T>): Promise<T> | null {
    if (this.stopping) {
      this.logger.trace(`Connector is exiting. Workflow run for "${workflowId}" not queued`);
      return null;
    }
    const status = this.workflowStatus.get(workflowId);
    this.forgetExpiredRuns();
    // Including a run which has not ended since the connector was stopped
    const abandoned = Array.from(this.abandonedRuns.keys()).some(run => run.workflowId === workflowId);
    if (status === 'queued' || status === 'running' || abandoned) {
      this.logger.warn(`Workflow "${workflowId}" is already queued or running - skipping`);
      return null;
    }
    this.workflowStatus.set(workflowId, 'queued');
    return new Promise<T>((resolve, reject) => {
      this.taskQueue.push({
        kind: 'workflow',
        workflowId,
        run: () => run().then(resolve, reject),
        // Settles the promise without ever calling run() - used by disconnect() to reject anything
        // still sitting in the queue when the connector shuts down, rather than leaving a caller
        // (e.g. a manual "run now" HTTP request) awaiting a promise that would otherwise never settle.
        cancel: () => reject(new Error(`South connector disconnected before workflow "${workflowId}" could run`))
      });
      this.dispatch();
    });
  }

  /**
   * Log (and throttle) the backpressure warning for a work-unit that was skipped because it was
   * already queued or running. Throttled to once an hour per work-unit, with in-between
   * occurrences logged as trace, to avoid flooding the logs when a scan interval is too short.
   */
  private warnBackpressure(scanMode: ScanMode, items: Array<SouthConnectorItemEntity<I>>): void {
    const unitKey = this.getUnitKey(items);
    const now = DateTime.now();
    const lastWarn = this.lastBackpressureWarnByUnitId.get(unitKey);
    const message = `Task job not added in South connector queue for cron "${scanMode.name}" (${scanMode.cron}). The previous cron was still running`;
    if (!lastWarn || now.diff(lastWarn).as('hours') >= 1) {
      this.lastBackpressureWarnByUnitId.set(unitKey, now);
      this.logger.warn(`${message}. The next occurrences will be logged as trace for the next hour`);
    } else {
      this.logger.trace(message);
    }
  }

  /**
   * Drain `taskQueue` into `runTask()` while under the concurrency limit. Synchronous — no `await`
   * between checking for a free slot and claiming it — so this stays race-free under Node's
   * single-threaded execution; this invariant must be preserved if this method is ever changed.
   * Called whenever new work is queued (`trigger`) or a task finishes (below), so a freed slot
   * is picked up immediately.
   */
  private dispatch(): void {
    while (!this.stopping && this.runningTasks.size < this.getMaxParallelRun() && this.taskQueue.length > 0) {
      const task = this.taskQueue.shift()!;
      if (task.kind === 'items') {
        for (const item of task.items) {
          this.itemStatus.set(item.id, 'running');
        }
      } else {
        this.workflowStatus.set(task.workflowId, 'running');
      }
      const state: RunState =
        task.kind === 'items'
          ? { items: task.items, cancelled: false, abandoned: false }
          : { items: [], workflowId: task.workflowId, cancelled: false, abandoned: false };
      const taskPromise: Promise<void> = this.runTask(task, state)
        .catch((error: unknown) => {
          // Safety net for anything unexpected outside runTask's own per-branch try/catch (e.g. a
          // metrics emit throwing synchronously). Logged rather than left as an unhandled
          // rejection; this.taskQueue/itemStatus cleanup below still runs via finally() regardless.
          // A 'workflow' task's own run() never actually rejects here (see enqueueWorkflowRun) -
          // its outcome reaches the caller via the promise enqueueWorkflowRun returned instead.
          this.logger.error(`Unhandled error in South task runner: ${getErrorMessage(error)}`);
        })
        .finally(async () => {
          // The items may already be queried again by the connector started since
          if (state.abandoned) {
            await this.onAbandonedRunEnd(state);
            return;
          }
          this.runningTasks.delete(taskPromise);
          if (task.kind === 'items') {
            for (const item of task.items) {
              this.itemStatus.set(item.id, 'pending');
            }
          } else {
            this.workflowStatus.delete(task.workflowId);
          }
          if (!this.stopping) {
            this.dispatch();
          }
        });
      this.runningTasks.set(taskPromise, state);
    }
  }

  /**
   * Execute one work-unit (group, or single item).
   *
   *  1. If the connector implements `SouthDirectQuery`, run `directQueryHandler`.
   *  2. If the connector implements `SouthHistoryQuery`, run
   *     `historyQueryHandler` with a time window of "now − maxReadInterval"
   *     to "now". The `trackedInstant` cache then narrows this window on
   *     subsequent runs so we don't re-query already-fetched data.
   *
   * Errors from `direct`/`history` are caught and logged here — a single bad
   * work-unit must not abort or hide errors from any other concurrently
   * running work-unit.
   */
  private async runTask(
    task:
      | { kind: 'items'; scanModeId: string; items: Array<SouthConnectorItemEntity<I>> }
      | { kind: 'workflow'; workflowId: string; run: () => Promise<void>; cancel: () => void },
    state: RunState = { items: task.kind === 'items' ? task.items : [], cancelled: false, abandoned: false }
  ): Promise<void> {
    if (task.kind === 'workflow') {
      await this.runContext.run(state, () => task.run());
      return;
    }

    const { items } = task;
    const runStart = DateTime.now();
    this.metricsEvent.emit('run-start', {
      lastRunStart: runStart.toUTC().toISO()!
    });

    let failed = false;
    if (this.hasDirectQuery()) {
      try {
        await this.directQueryHandler(items, state);
      } catch (error: unknown) {
        failed = true;
        this.logRunError(items, state, `Error when querying items with direct access: ${getErrorMessage(error)}`);
      }
    }
    // Not when a stop was requested during the direct query: the history query would only start to be interrupted
    if (this.hasHistoryQuery() && !state.cancelled) {
      try {
        // By default, retrieve the last hour. If the scan mode has already run and retrieves data, the max instant will
        // be retrieved from the South cache inside the history query handler.
        // The settings of the group apply to its items, matching the `settingsSource` rule in runHistoryQueryForLead
        const lead = items[0];
        const maxReadInterval = lead.group ? lead.group.maxReadInterval : lead.maxReadInterval;
        // Capture a single `now` so that endTime - startTime == maxReadInterval exactly.
        // Two separate DateTime.now() calls can differ by 1 ms, making the interval
        // fractionally larger than maxReadInterval and causing generateIntervals to
        // produce a spurious 1 ms second sub-interval.
        const now = DateTime.now().toUTC();
        await this.historyQueryHandler(
          items,
          now.minus((maxReadInterval || 3600) * 1000).toISO() as Instant,
          now.toISO() as Instant,
          state
        );
      } catch (error: unknown) {
        failed = true;
        this.logRunError(items, state, `Error when querying items with history capabilities: ${getErrorMessage(error)}`);
      }
    }

    if (state.abandoned) {
      this.logger.debug(workUnitLogCtx(items), 'A task still running when the connector stopped has ended');
      return;
    }
    const runDuration = DateTime.now().toMillis() - runStart.toMillis();
    this.metricsEvent.emit('run-complete', { runDuration, failed });
    // With runs in parallel, the last run duration is the one of the most recently started run that has ended, as
    // the last run start is the one of the most recently started run
    if (!this.lastEndedRunStart || runStart >= this.lastEndedRunStart) {
      this.lastEndedRunStart = runStart;
      this.metricsEvent.emit('run-end', { lastRunDuration: runDuration });
    }
  }

  /** An abandoned run usually fails because the stop closed its connection: this is not an error of the connector. */
  private logRunError(items: Array<SouthConnectorItemEntity<I>>, state: RunState, message: string): void {
    if (state.abandoned) {
      this.logger.debug(workUnitLogCtx(items), `${message} (task still running when the connector stopped)`);
    } else {
      this.logger.error(workUnitLogCtx(items), message);
    }
  }

  /**
   * One-shot read of the current value(s). Skips the call entirely if
   * `filterDirectItems()` drops every item (subclasses may filter on settings
   * that disable direct reads for some items).
   *
   * The returned value is cached as the item's `value` so the UI can show a
   * "last value" without re-querying. `trackedInstant` stays `null` here —
   * direct reads don't bound a time window; that's what history queries do.
   */
  async directQueryHandler(
    items: Array<SouthConnectorItemEntity<I>>,
    state: RunState = { items, cancelled: false, abandoned: false }
  ): Promise<void> {
    const itemsToRead = this.filterDirectItems(items);
    if (!itemsToRead.length) {
      this.logger.trace('No direct items to read. Ignoring directQuery');
      return;
    }
    this.logger.trace(`Direct querying ${items.length} items`);
    const startTime = DateTime.now().toUTC().toISO()!;
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-expect-error
    const lastValue = await this.runContext.run(state, () => this.directQuery(items));
    if (state.forgotten || this.deleted) return;

    // IoT-family connectors (opcua/modbus/ads/opc/s7/mqtt) already persist their own per-item
    // last-*cached*-value rows via southCacheRepository.saveItemsLastValues() inside directQuery(),
    // gated by each item's cachingStrategy, into the dedicated cached_value/cached_instant columns.
    // The write below targets the legacy value/tracked_instant columns, used only for the
    // pre-existing "show a raw last value in the UI" concern on non-IoT direct-query connectors —
    // skip it entirely here so it isn't spent writing a single raw "last item read" value that has
    // nothing to do with the per-item caching-strategy decision.
    if (IOT_FAMILY_SOUTH_TYPES.includes(this.connector.type)) {
      return;
    }

    const lead = items[0];
    if (lead.group && !SOUTH_SINGLE_ITEMS.includes(this.connector.type)) {
      // Batched group: one shared row keyed by the group, not by whichever item happens to
      // be the lead this time — see saveGroupLastValue for why it can't just be item_id = lead.id.
      this.southCacheRepository.saveGroupLastValue(this.connector.id, lead.group.id, {
        queryTime: startTime,
        value: lastValue,
        trackedInstant: null
      });
    } else {
      this.southCacheRepository.saveItemLastValue(this.connector.id, {
        groupId: null,
        itemId: lead.id,
        queryTime: startTime,
        value: lastValue,
        trackedInstant: null
      });
    }
  }

  /**
   * Run a windowed history read against `items` and persist the most recent
   * timestamp seen so the next call resumes where this one left off.
   *
   * Window construction:
   *  - The effective start is `max(startTime, cache.trackedInstant + startTimeOffset)`.
   *    A negative startTimeOffset extends the window backwards for late-arriving samples.
   *  - The effective end is `endTime + endTimeOffset`; if it is not after the effective
   *    start, the query is skipped until time advances enough.
   *  - The window is then split into sub-intervals of at most
   *    `maxReadInterval` seconds (via `generateIntervals`) so very wide
   *    catch-up reads don't try to fetch hours of data in one round-trip.
   *  - `numberOfIntervalsDone` lets the planner skip intervals that are
   *    entirely older than `trackedInstant` (already fetched).
   *  - With the 'advance' empty interval strategy, an interval returning no new data
   *    moves `trackedInstant` to its end, so a source without new data does not make
   *    the window grow from its last data point on every run.
   *
   * `historyIsRunning` is set for the duration so concurrent triggers and the
   * metrics layer can detect whether a historical pass is in flight.
   */
  async historyQueryHandler(
    items: Array<SouthConnectorItemEntity<I>>,
    startTime: Instant,
    endTime: Instant,
    // Shared with the scheduled task running this history query, if any
    state: RunState = { items, cancelled: false, abandoned: false }
  ): Promise<void> {
    const itemsToRead = this.filterHistoryItems(items);
    if (!itemsToRead.length) {
      this.logger.trace('No history items to read. Ignoring historyQuery');
      return;
    }
    const skipped = items.length - itemsToRead.length;
    if (skipped > 0) {
      this.logger.trace(
        `${skipped} of ${items.length} item(s) were excluded by the connector's history filter and will not be queried: ` +
          items
            .filter(i => !itemsToRead.includes(i))
            .map(i => i.name)
            .join(', ')
      );
    }
    this.logger.trace(`History querying ${itemsToRead.length} items`);
    // A history query driven directly (see HistoryQuery) is not a scheduled task: track it too, so that stop() waits
    // for it. Otherwise the run outlived the stop and kept querying its remaining intervals, writing into a stopped north.
    // Tracked before it starts, so that a stop requested at any point of the run cancels it
    let settle!: () => void;
    const trackedRun = new Promise<void>(resolve => (settle = resolve));
    this.historyRuns.set(trackedRun, state);
    try {
      await this.runHistoryQueries(itemsToRead, startTime, endTime, state);
    } finally {
      this.historyRuns.delete(trackedRun);
      settle();
      if (state.abandoned) await this.onAbandonedRunEnd(state);
    }
  }

  private async runHistoryQueries(
    itemsToRead: Array<SouthConnectorItemEntity<I>>,
    startTime: Instant,
    endTime: Instant,
    state: RunState
  ): Promise<void> {
    this.historyRunningCount++;
    this.historyIsRunning = true;
    try {
      if (this.abandonedRuns.size > 0) {
        await this.waitForAbandonedRuns(itemsToRead, state);
        if (state.cancelled) return;
      }
      if (SOUTH_SINGLE_ITEMS.includes(this.connector.type)) {
        // Each item is queried independently so that each has its own cache entry and trackedInstant.
        // This mirrors how groupItemsByGroup() sends singleton arrays during normal scan flow.
        const numberOfItems = itemsToRead.length;
        for (let i = 0; i < itemsToRead.length; i++) {
          const item = itemsToRead[i];
          const itemContext = { itemName: item.name, currentItemNumber: i + 1, numberOfItems };
          this.metricsEvent.emit('history-query-item-start', itemContext);
          await this.runHistoryQueryForLead(item, [item], null, startTime, endTime, state, itemContext);
          if (state.cancelled) break;
        }
      } else {
        const lead = itemsToRead[0];
        const groupId = lead.group ? lead.group.id : null;
        await this.runHistoryQueryForLead(lead, itemsToRead, groupId, startTime, endTime, state, null);
      }
    } finally {
      // Guaranteed even if runHistoryQueryForLead throws, so a failed history query can't leave
      // historyIsRunning stuck true for other concurrently running work-units. An abandoned run is not counted anymore.
      if (!state.abandoned) {
        this.historyRunningCount--;
        this.historyIsRunning = this.historyRunningCount > 0;
      }
    }
  }

  /**
   * Query one interval-bounded window of history for `items`, using `lead`'s (item- or
   * group-level, whichever applies) throttling/offset/recovery settings and `lead`'s cache entry.
   * Shared by the single-item and grouped code paths of `historyQueryHandler`, which only differ
   * in which item leads the cache lookup and whether other items ride along in the same query.
   */
  private async runHistoryQueryForLead(
    lead: SouthConnectorItemEntity<I>,
    items: Array<SouthConnectorItemEntity<I>>,
    groupId: string | null,
    startTime: Instant,
    endTime: Instant,
    state: RunState,
    itemContext: { itemName: string; currentItemNumber: number; numberOfItems: number } | null
  ): Promise<void> {
    // A non-null groupId means this is a batched group (the only caller that passes one —
    // see historyQueryHandler): the cache is shared by the whole group, keyed by group_id alone, so
    // it's looked up/created without ever tying it back to whichever item happens to be `lead`.
    let southCache = groupId
      ? this.southCacheRepository.getGroupLastValue(this.connector.id, groupId)
      : this.southCacheRepository.getItemLastValue(this.connector.id, lead.id);
    if (!southCache) {
      southCache = {
        itemId: groupId ? null : lead.id,
        groupId,
        trackedInstant: null,
        queryTime: null,
        value: null
      };
    }
    if (!southCache.trackedInstant) {
      southCache.trackedInstant = startTime;
    }

    // The settings of the group apply to its items, an item without group has its own. Groups and items share the same
    // field names/types for all of these.
    const settingsSource = lead.group ?? lead;
    const maxReadInterval = settingsSource.maxReadInterval ?? 0;
    const readDelay = settingsSource.readDelay ?? 0;
    const startTimeOffset = settingsSource.startTimeOffset ?? 0;
    const endTimeOffset = settingsSource.endTimeOffset ?? 0;
    const recoveryStrategy = settingsSource.recoveryStrategy ?? 'oldest';
    const emptyIntervalStrategy = settingsSource.emptyIntervalStrategy ?? 'keep';

    const queryWindow = this.computeQueryWindow(southCache.trackedInstant, endTime, startTimeOffset, endTimeOffset);
    if (!queryWindow) return;
    const { effectiveStartTime, effectiveEndTime } = queryWindow;
    const intervals = this.buildIntervals(lead, items, effectiveStartTime, effectiveEndTime, maxReadInterval, recoveryStrategy);
    this.logIntervals(intervals);
    await this.queryIntervals(intervals, items, southCache, readDelay, recoveryStrategy, emptyIntervalStrategy, state, itemContext);
  }

  /**
   * Split the effective window into sub-intervals of at most `maxReadInterval` seconds, unless the query cannot
   * take advantage of it:
   *  - a query that does not use both @StartTime and @EndTime ignores the interval bounds, so every sub-query
   *    would return the same data again. The whole window is queried in a single call instead.
   *  - a query that shifts @StartTime / @EndTime itself makes every sub-interval re-read the end of the previous
   *    one. The split is kept (the data would be too large otherwise) but a warning points to the offset settings,
   *    which are applied once to the whole window.
   *  - a source which only gives its current values (see `readsCurrentValues`) would give them again for each sub-interval.
   */
  private buildIntervals(
    lead: SouthConnectorItemEntity<I>,
    items: Array<SouthConnectorItemEntity<I>>,
    startTime: Instant,
    endTime: Instant,
    maxReadInterval: number,
    strategy: SouthHistoryRecoveryStrategy
  ): Array<Interval> {
    if (this.readsCurrentValues()) {
      return [{ start: startTime, end: endTime }];
    }
    const intervals = generateIntervals(startTime, endTime, maxReadInterval, strategy);
    if (intervals.length <= 1) {
      return intervals;
    }

    const usage = this.getHistoryQueryTimeVariablesUsage(lead);
    if (!usage.usesStartTime || !usage.usesEndTime) {
      const missing = [usage.usesStartTime ? null : '@StartTime', usage.usesEndTime ? null : '@EndTime'].filter(Boolean).join(' and ');
      this.warnHistoryQueryOnce(
        items,
        'missing-time-variable',
        `The query does not use ${missing}: it cannot be split in ${intervals.length} sub-intervals of ${maxReadInterval} seconds ` +
          `(each one would return the same data again). Max read interval is ignored and [${startTime}, ${endTime}] is queried at once. ` +
          'Use both @StartTime and @EndTime in the query to split it'
      );
      return [{ start: startTime, end: endTime }];
    }
    if (usage.hasInlineOffset) {
      this.warnHistoryQueryOnce(
        items,
        'inline-offset',
        `The query shifts @StartTime or @EndTime itself: each of the ${intervals.length} sub-intervals re-reads data already ` +
          'retrieved by the previous one. Use the Start time offset and End time offset settings instead, they are applied ' +
          'once to the whole window and not to each sub-interval'
      );
    }
    return intervals;
  }

  /**
   * Log a history query warning as a warning the first time it happens for a work-unit, then as a trace, so
   * that a work-unit running every few minutes (or catching up over many runs) does not flood the logs. The
   * state is in memory: the warning is emitted again after a restart of the connector.
   */
  private warnHistoryQueryOnce(items: Array<SouthConnectorItemEntity<I>>, warning: HistoryQueryWarning, message: string): void {
    const unitKey = this.getUnitKey(items);
    const warned = this.historyQueryWarnedByUnitKey.get(unitKey) ?? new Set<HistoryQueryWarning>();
    if (warned.has(warning)) {
      this.logger.trace(workUnitLogCtx(items), message);
      return;
    }
    warned.add(warning);
    this.historyQueryWarnedByUnitKey.set(unitKey, warned);
    this.logger.warn(workUnitLogCtx(items), `${message}. The next occurrences will be logged as trace until the connector restarts`);
  }

  /**
   * How the query of `lead` uses the @StartTime / @EndTime variables. Connectors that hand the interval to the
   * source's own historical read (OPC UA HA, OPC HDA, PI, OIAnalytics) always use both, which is the default.
   * Connectors running a user-written query (SQL, InfluxDB, REST) override this to analyze it.
   */
  protected getHistoryQueryTimeVariablesUsage(_lead: SouthConnectorItemEntity<I>): QueryTimeVariablesUsage {
    return { usesStartTime: true, usesEndTime: true, hasInlineOffset: false };
  }

  /**
   * Whether the source gives its current values whatever the interval queried. A connector with history capabilities
   * overrides this when some of its settings make it read the current values only (OPC Classic in DA mode).
   */
  protected readsCurrentValues(): boolean {
    return false;
  }

  private async queryIntervals(
    intervals: Array<Interval>,
    items: Array<SouthConnectorItemEntity<I>>,
    southCache: SouthCacheEntry,
    readDelay: number,
    strategy: SouthHistoryRecoveryStrategy,
    emptyIntervalStrategy: SouthHistoryEmptyIntervalStrategy,
    state: RunState,
    itemContext: { itemName: string; currentItemNumber: number; numberOfItems: number } | null
  ) {
    // For 'newest' strategy, track the max trackedInstant seen across all intervals. Intervals are
    // queried newest-first (see generateIntervals), so this is expected to resolve on the first
    // interval that has data — the comparison is a safety net, not a substitute for that ordering.
    let latestValue: { trackedInstant: Instant; value: unknown } | null = null;
    // For 'oldest' strategy: the instant to compare each interval's result against. Starts as the
    // cache's pre-run value but is advanced as intervals are saved below, so a later interval is
    // compared against the latest progress made *within this run* — not the stale pre-run snapshot.
    // Without this, a later interval whose max is lower than an earlier interval's (but still above
    // the pre-run value) would pass the check and regress the saved trackedInstant backwards.
    let currentTrackedInstant = southCache.trackedInstant;
    // The value saved when the tracked instant is advanced over an interval without new data: the last value found.
    let currentValue = southCache.value;
    // For 'newest' strategy: how far the intervals have been queried, where the 'advance' empty interval strategy moves
    // the tracked instant when no new data was found.
    let queriedUntil: Instant | null = null;

    for (let index = 0; index < intervals.length; index++) {
      const queryTime = DateTime.now().toUTC().toISO()!;
      const interval = intervals[index];

      this.metricsEvent.emit('history-query-interval', {
        currentIntervalStart: interval.start,
        currentIntervalEnd: interval.end,
        currentIntervalNumber: index + 1,
        numberOfIntervals: intervals.length,
        ...(itemContext ?? {})
      });
      state.interval = interval;
      let lastValue: { trackedInstant: Instant; value: unknown } | null;
      try {
        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-expect-error
        lastValue = await this.runContext.run(state, () => this.historyQuery(items, interval.start, interval.end));
      } finally {
        state.interval = undefined;
      }
      if (state.forgotten || this.deleted) {
        this.logger.debug(workUnitLogCtx(items), `Connector stopped. Ignoring the last value of interval ${index}`);
        return;
      }
      this.logger.debug(
        workUnitLogCtx(items),
        `Retrieved tracked instant "${lastValue?.trackedInstant ?? null}" for interval [${interval.start}, ${interval.end}]`
      );

      if (strategy === 'oldest') {
        // We update the max instant only if the start interval is lower than the lastInstantRetrieved (i.e., we found data)
        // With a negative startTimeOffset the window extends backwards, so lastInstantRetrieved may be below trackedInstant — check both conditions
        if (lastValue && (!currentTrackedInstant || lastValue.trackedInstant > currentTrackedInstant)) {
          this.logger.debug(
            workUnitLogCtx(items),
            `Saving last value ${this.truncateForLog(lastValue.value)}, trackedInstant ${lastValue.trackedInstant}`
          );
          this.saveTrackedValue(southCache, queryTime, lastValue.value, lastValue.trackedInstant);
          currentTrackedInstant = lastValue.trackedInstant;
          currentValue = lastValue.value;
        } else if (emptyIntervalStrategy === 'advance' && !state.cancelled) {
          // The interval was fully queried without new data (a query interrupted by a stop may have returned early,
          // so it does not count): the next run can start after it.
          const intervalEnd = this.queriedIntervalEnd(interval, queryTime);
          if (!currentTrackedInstant || intervalEnd > currentTrackedInstant) {
            this.logger.debug(workUnitLogCtx(items), `No new data in interval, advancing trackedInstant to ${intervalEnd}`);
            this.saveTrackedValue(southCache, queryTime, currentValue, intervalEnd);
            currentTrackedInstant = intervalEnd;
          }
        }
      } else {
        // An interval without data returns a null trackedInstant, which must neither hide the data of another interval nor be saved
        if (lastValue?.trackedInstant && (!latestValue || lastValue.trackedInstant > latestValue.trackedInstant)) {
          latestValue = lastValue;
        }
        const intervalEnd = this.queriedIntervalEnd(interval, queryTime);
        if (!queriedUntil || intervalEnd > queriedUntil) {
          queriedUntil = intervalEnd;
        }
      }

      // The run state and not `stopping`, which is reset once stop() returns: a run that outlived the stop (see
      // stop()) would otherwise go on with every remaining interval
      if (state.cancelled) {
        this.logger.debug(`Connector is stopping. Exiting history query at interval ${index}: [${interval.start}, ${interval.end}]`);
        return;
      }

      if (index !== intervals.length - 1) {
        await delay(readDelay);
        // A stop requested during the delay: do not send another query
        if (state.cancelled) return;
      }
    }

    // For 'newest' strategy: only advance trackedInstant once all intervals have been queried.
    // This prevents a mid-run restart from skipping the not-yet-queried older intervals.
    // Only save if data was actually found — otherwise leave the cache untouched, unless the 'advance' empty interval
    // strategy moves the tracked instant to the end of the queried window.
    if (strategy !== 'newest' || state.cancelled) return;
    const foundNewData = latestValue && (!southCache.trackedInstant || latestValue.trackedInstant > southCache.trackedInstant);
    if (emptyIntervalStrategy === 'advance' && !foundNewData) {
      if (queriedUntil && (!southCache.trackedInstant || queriedUntil > southCache.trackedInstant)) {
        this.logger.debug(workUnitLogCtx(items), `No new data in intervals, advancing trackedInstant to ${queriedUntil}`);
        this.saveTrackedValue(southCache, DateTime.now().toUTC().toISO()!, southCache.value, queriedUntil);
      }
    } else if (latestValue) {
      this.logger.debug(
        workUnitLogCtx(items),
        `Saving last value ${this.truncateForLog(latestValue.value)}, trackedInstant ${latestValue.trackedInstant}`
      );
      this.saveTrackedValue(southCache, DateTime.now().toUTC().toISO()!, latestValue.value, latestValue.trackedInstant);
    }
  }

  /**
   * The instant up to which an interval queried at `queryTime` was read: its end, or `queryTime` when the end is in the
   * future (positive end time offset), since data with a timestamp after the query may still arrive.
   */
  private queriedIntervalEnd(interval: Interval, queryTime: Instant): Instant {
    return interval.end < queryTime ? interval.end : queryTime;
  }

  /**
   * Stringify a value for a log line, truncated to the first 255 characters (with a trailing
   * ellipsis) when longer — history query results can be large payloads that would otherwise
   * flood the logs.
   */
  private truncateForLog(value: unknown): string {
    const stringified = JSON.stringify(value);
    return stringified.length > 255 ? `${stringified.slice(0, 255)}...` : stringified;
  }

  /**
   * Persist a tracked-value update against whichever cache identity `southCache` was looked up
   * with: the shared group row (`groupId` set, `itemId` null) or a plain per-item row.
   */
  private saveTrackedValue(southCache: SouthCacheEntry, queryTime: Instant, value: unknown, trackedInstant: Instant): void {
    if (southCache.groupId) {
      this.southCacheRepository.saveGroupLastValue(this.connector.id, southCache.groupId, { queryTime, value, trackedInstant });
    } else {
      this.southCacheRepository.saveItemLastValue(this.connector.id, {
        groupId: null,
        itemId: southCache.itemId!,
        queryTime,
        value,
        trackedInstant
      });
    }
  }

  private computeQueryWindow(
    startTime: Instant,
    endTime: Instant,
    startTimeOffset: number,
    endTimeOffset: number
  ): { effectiveStartTime: Instant; effectiveEndTime: Instant } | null {
    const effectiveStartTime = DateTime.fromISO(startTime).plus({ milliseconds: startTimeOffset }).toUTC().toISO()!;
    const effectiveEndTime = DateTime.fromISO(endTime).plus({ milliseconds: endTimeOffset }).toUTC().toISO()!;

    if (effectiveEndTime <= effectiveStartTime) {
      this.logger.warn(
        `Skipping history query: effective window [${effectiveStartTime}, ${effectiveEndTime}] does not extend past ` +
          `the tracked instant or the query start ${startTime} (startTimeOffset: ${startTimeOffset} ms, endTimeOffset: ${endTimeOffset} ms)`
      );
      return null;
    }
    return { effectiveStartTime, effectiveEndTime };
  }

  private logIntervals(intervals: Array<Interval>) {
    if (intervals.length > 2) {
      this.logger.trace(
        `Interval split in ${intervals.length} sub-intervals: \r\n` +
          `[${JSON.stringify(intervals[0], null, 2)}\r\n` +
          `${JSON.stringify(intervals[1], null, 2)}\r\n` +
          '...\r\n' +
          `${JSON.stringify(intervals[intervals.length - 1], null, 2)}]`
      );
    } else if (intervals.length === 2) {
      this.logger.trace(
        `Interval split in ${intervals.length} sub-intervals: \r\n` +
          `[${JSON.stringify(intervals[0], null, 2)}\r\n` +
          `${JSON.stringify(intervals[1], null, 2)}]`
      );
    } else {
      this.logger.trace(`Querying interval: ${JSON.stringify(intervals[0], null, 2)}`);
    }
  }

  /**
   * Entry point subclasses call after a successful read. Dispatches by content
   * shape to the engine callback and updates per-shape metrics:
   *   - `'file'`         → a file on disk (folder-scanner, FTP, etc.), or held in memory (MQTT messages, etc.)
   *   - `'record-list'`  → array of flat rows: point records of point-based souths, untouched rows of SQL-like souths
   */
  async addContent(data: OIBusContent, queryTime: Instant, items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<void> {
    const run = this.runContext.getStore();
    // The norths do not have the transformers of a deleted connector anymore: they would send its content as it is
    if (this.deleted) {
      this.logger.debug(`South connector "${this.connector.name}" deleted. Ignoring the content retrieved since`);
      return;
    }
    switch (data.type) {
      case 'file':
        await this.addFile(data, queryTime, items);
        break;
      case 'record-list':
        await this.addRecords(data, queryTime, items);
        break;
    }
    // Only the contents of the runs stop() waits for: a subscription may still push some until the disconnection
    if (this.stopping && run && this.getRunsInFlight().includes(run)) {
      this.contentsAddedWhileStopping++;
    }
  }

  private async addRecords(
    data: OIBusRecordListContent,
    queryTime: Instant,
    items: Array<SouthConnectorItemEntity<SouthItemSettings>>
  ): Promise<void> {
    if (data.content.length > 0) {
      this.logger.debug(`Add ${data.content.length} records to cache from South "${this.connector.name}"`);
      const interval = this.runContext.getStore()?.interval;
      await this.engineAddContentCallback(this.connector.id, data, queryTime, items, interval?.start ?? null, interval?.end ?? null);
      this.metricsEvent.emit('add-values', {
        numberOfValuesRetrieved: data.content.length,
        lastValueRetrieved: data.content[data.content.length - 1],
        newestValueTimestamp: newestTimestamp(data.content)
      });
    }
  }

  private async addFile(
    data: OIBusFileContent,
    queryTime: Instant,
    items: Array<SouthConnectorItemEntity<SouthItemSettings>>
  ): Promise<void> {
    if (data.content !== undefined) {
      this.logger.debug(`Add ${data.content.length} bytes of content to cache from South "${this.connector.name}"`);
    } else {
      this.logger.debug(`Add file "${data.filePath}" to cache from South "${this.connector.name}"`);
    }
    const interval = this.runContext.getStore()?.interval;
    await this.engineAddContentCallback(this.connector.id, data, queryTime, items, interval?.start ?? null, interval?.end ?? null);
    if (data.content !== undefined) {
      // A payload held in memory is not a list of records: count it as one retrieved item (not its byte length) and
      // carry no "last value" (no record).
      this.metricsEvent.emit('add-values', {
        numberOfValuesRetrieved: 1,
        lastValueRetrieved: null,
        newestValueTimestamp: null
      });
    } else {
      this.metricsEvent.emit('add-file', {
        lastFileRetrieved: path.parse(data.filename ?? data.filePath!).base
      });
    }
  }

  /**
   * Drain the queue, release transport resources. Subclasses MAY override to
   * close sessions / sockets; overrides should call `super.disconnect()` so
   * queue state is reset.
   *
   * Idempotent — safe to call when already disconnected.
   */
  disconnect(): Promise<void> {
    this.metricsEvent.emit('disconnect', { expected: this.stopping || this.stopped });
    this.resetSubscriptions(null);
    // Anything still sitting in the queue never got its run() called - settle its promise anyway so
    // a caller awaiting it (e.g. a manual "run now" HTTP request) doesn't hang forever.
    for (const task of this.taskQueue) {
      if (task.kind === 'workflow') {
        task.cancel();
      }
    }
    this.taskQueue = [];
    this.itemStatus.clear();
    this.workflowStatus.clear();

    return Promise.resolve();
  }

  /**
   * Graceful shutdown. Flips `stopping`, cancels the runs in flight, awaits every in-flight scheduled task via
   * `runningTasks` and the history queries (for a bounded time, see `waitForRuns`), then disconnects. Used by the
   * engine on connector delete / config reload / OIBus shutdown.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    this.logger.debug(`Stopping South "${this.connector.name}" (${this.connector.id})...`);
    // History queries end at their next interval
    for (const state of this.getRunsInFlight()) {
      state.cancelled = true;
    }

    if (this.runningTasks.size > 0) {
      this.logger.debug(`Waiting for ${this.runningTasks.size} South task(s) to finish`);
    }
    if (this.historyRuns.size > 0) {
      this.logger.debug(`Waiting for ${this.historyRuns.size} history query(ies) to finish`);
    }
    if (this.runningTasks.size > 0 || this.historyRuns.size > 0) {
      await this.waitForRuns();
    }

    this.stopped = true;
    await this.disconnect();
    this.stopping = false;
    this.logger.info(`South connector "${this.connector.name}" stopped`);
  }

  /** States of the scheduled tasks and of the history queries in flight. A task shares its state with its history query. */
  private getRunsInFlight(): Array<RunState> {
    return Array.from(new Set([...this.runningTasks.values(), ...this.historyRuns.values()]));
  }

  /**
   * Wait for the runs in flight, until they have not added any content for RUN_STOP_TIMEOUT_MS: a slow or hung source
   * request must not block a pause, an update or the shutdown of OIBus. A run which still adds contents (many files to
   * retrieve for example) is given more time, up to RUN_STOP_MAX_DURATION_MS. The operations which must not be
   * interrupted are always waited for, see finishBeforeStop.
   */
  private async waitForRuns(): Promise<void> {
    const allRuns = Promise.all([...this.runningTasks.keys(), ...this.historyRuns.keys()]).then(() => true);
    let waitedMs = 0;
    let contentsAdded: number;
    do {
      contentsAdded = this.contentsAddedWhileStopping;
      let timeout: NodeJS.Timeout | undefined;
      const ended = await Promise.race([
        allRuns,
        new Promise<boolean>(resolve => {
          timeout = setTimeout(() => resolve(false), RUN_STOP_TIMEOUT_MS);
        })
      ]);
      clearTimeout(timeout);
      if (ended) return;
      waitedMs += RUN_STOP_TIMEOUT_MS;
    } while (
      this.getRunsInFlight().some(run => run.uninterruptible) ||
      (this.contentsAddedWhileStopping > contentsAdded && waitedMs < RUN_STOP_MAX_DURATION_MS)
    );
    this.abandonRuns(waitedMs);
  }

  /** Detach the runs in flight from the connector, so that they have no effect on it when they end, see RunState */
  private abandonRuns(waitedMs: number): void {
    const runs = this.getRunsInFlight();
    // Already done by another call of stop()
    if (runs.length === 0) return;
    // The scheduled tasks last, since they end after their history query, with which they share their state
    for (const [ended, state] of [...this.historyRuns, ...this.runningTasks]) {
      state.abandoned = true;
      this.abandonedRuns.set(state, { ended, since: DateTime.now().toMillis() });
    }
    this.runningTasks.clear();
    this.historyRuns.clear();
    this.historyRunningCount = 0;
    this.historyIsRunning = false;

    const names = runs.flatMap(state =>
      state.workflowId ? [`workflow "${state.workflowId}"`] : state.items.map(item => `"${item.name}"`)
    );
    const others = names.length > MAX_LOGGED_ITEMS ? ` and ${names.length - MAX_LOGGED_ITEMS} more` : '';
    this.logger.warn(
      `${runs.length} task(s) still running after ${waitedMs / 1000} s: stopping without waiting for them. ` +
        `Items: ${names.slice(0, MAX_LOGGED_ITEMS).join(', ')}${others}`
    );
  }

  /**
   * Several connectors connect again when a query fails. When the failure is the one of an abandoned run, this must not
   * leave a connection open, or a reconnection scheduled, on a connector which is stopped or deleted.
   */
  private async onAbandonedRunEnd(state: RunState): Promise<void> {
    this.abandonedRuns.delete(state);
    // A workflow may be running on the stopped connector: it uses the connection
    if (!this.stopped || this.runningTasks.size > 0) return;
    try {
      await this.disconnect();
    } catch (error: unknown) {
      this.logger.debug(`Error when disconnecting after the end of a task: ${getErrorMessage(error)}`);
    }
  }

  /** Let the items of an abandoned run be queried again before it ends. Its last value is then ignored */
  private forgetAbandonedRun(state: RunState): void {
    state.forgotten = true;
    this.abandonedRuns.delete(state);
  }

  /** Forget the abandoned runs which have not ended ABANDONED_RUN_TIMEOUT_MS after the stop */
  private forgetExpiredRuns(): void {
    for (const [state, { since }] of this.abandonedRuns) {
      if (DateTime.now().toMillis() - since >= ABANDONED_RUN_TIMEOUT_MS) {
        this.logger.warn(
          workUnitLogCtx(state.items),
          `A task has not ended ${ABANDONED_RUN_TIMEOUT_MS / 60_000} minutes after the stop of the connector: ` +
            `${state.workflowId ? 'its workflow can run' : 'its items are queried'} again without waiting for it`
        );
        this.forgetAbandonedRun(state);
      }
    }
  }

  /** Ids of the items which are not queried until an abandoned run ends, for ABANDONED_RUN_TIMEOUT_MS at most */
  private getAbandonedItemIds(): Set<string> {
    this.forgetExpiredRuns();
    return new Set(Array.from(this.abandonedRuns.keys()).flatMap(state => state.items.map(item => item.id)));
  }

  /**
   * Wait for the abandoned runs of `items`. Only useful for a history query driven directly (see HistoryQuery), which
   * starts as soon as the connector is connected: trigger() does not schedule these items.
   */
  private async waitForAbandonedRuns(items: Array<SouthConnectorItemEntity<I>>, state: RunState): Promise<void> {
    this.logger.debug('Waiting for the end of the queries still running when the connector stopped');
    while (!state.cancelled) {
      const abandonedItemIds = this.getAbandonedItemIds();
      if (!items.some(item => abandonedItemIds.has(item.id))) return;
      let timeout: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.all(Array.from(this.abandonedRuns.values(), run => run.ended)),
        // Also to notice a stop or the end of the maximum time
        new Promise<void>(resolve => {
          timeout = setTimeout(resolve, 1000);
        })
      ]);
      clearTimeout(timeout);
    }
  }

  /** Called once the connector is stopped to be deleted: what its abandoned runs retrieve from now on is ignored */
  markAsDeleted(): void {
    this.deleted = true;
  }

  /** Whether the connector is stopping: a query retrieving many contents one by one must end after the current one */
  protected isRunCancelled(): boolean {
    return this.runContext.getStore()?.cancelled ?? false;
  }

  /**
   * Whether stop() did not wait for the query being executed. The connection it was using is closed, and the current one,
   * if any, belongs to the connector started again since: the query must neither close it nor connect again.
   */
  protected isRunAbandoned(): boolean {
    return this.runContext.getStore()?.abandoned ?? false;
  }

  /**
   * Save the last cached values of items (see applyCachingStrategy), unless the run being executed must not save its last
   * value anymore.
   */
  protected saveLastCachedValues(entries: Array<{ itemId: string; value: unknown; instant: Instant }>): void {
    if (this.deleted || this.runContext.getStore()?.forgotten) return;
    this.southCacheRepository.saveItemsLastValues(this.connector.id, entries);
  }

  /**
   * Execute an operation of a query which stop() always waits for, because interrupting it would lose data: from the
   * removal of a file from its source to its addition to the cache. It must not wait for the source without a timeout.
   */
  protected async finishBeforeStop<R>(operation: () => Promise<R>): Promise<R> {
    const state = this.runContext.getStore();
    if (!state) return await operation();
    state.uninterruptible = (state.uninterruptible ?? 0) + 1;
    try {
      return await operation();
    } finally {
      state.uninterruptible--;
    }
  }

  refreshLogger(): void {
    this.logger = loggerService.createChildLogger('south', this.connector.id, this.connector.name);
  }

  /**
   * Clear every item's `trackedInstant` and `value` for this connector.
   * Triggered by the engine when the operator clicks "reset cache" —
   * subsequent history queries will re-fetch from the connector's configured
   * start window.
   */
  resetCache(): Promise<void> {
    for (const state of this.abandonedRuns.keys()) {
      this.forgetAbandonedRun(state);
    }
    this.southCacheRepository.deleteItemsBySouth(this.connector.id);
    return Promise.resolve();
  }

  /**
   * Snapshot the persisted history-query cache state for `items`, for progress-monitoring UIs.
   * Mirrors the lookup `south.service.ts#getItemLastValue` uses: when an item is read with its
   * group (a connector reading the items of a group together), the cache entry is shared across
   * the whole group, so it's looked up by group id; otherwise it's looked up by the item's own id.
   */
  getHistoryQuerySnapshot(items: Array<SouthConnectorItemEntity<I>>): {
    items: Array<{ itemId: string; itemName: string; trackedInstant: Instant | null; queryTime: Instant | null; value: unknown | null }>;
  } {
    return {
      items: items.map(item => {
        const cacheEntry =
          item.group && !SOUTH_SINGLE_ITEMS.includes(this.connector.type)
            ? this.southCacheRepository.getGroupLastValue(this.connector.id, item.group.id)
            : this.southCacheRepository.getItemLastValue(this.connector.id, item.id);
        return {
          itemId: item.id,
          itemName: item.name,
          trackedInstant: cacheEntry?.trackedInstant ?? null,
          queryTime: cacheEntry?.queryTime ?? null,
          value: cacheEntry?.value ?? null
        };
      })
    };
  }

  /**
   * Shared caching-strategy filter+persist step for the six IoT-family connectors
   * (opcua/modbus/ads/opc/s7/mqtt) — the one thing this base class can't do for subclasses via a
   * default no-op hook (like `filterHistoryItems`/`filterDirectItems` below), since each connector
   * pairs a newly-read value with its item at a different point in its own read path. Call this
   * once per poll/flush cycle with every value read that's a caching-strategy candidate:
   *
   *  1. Batch-reads every involved item's last-*cached*-value/instant in one call.
   *  2. Applies `shouldCacheValue` per entry, gated by each item's caching settings (its group's when it has one) —
   *     updating an in-call shadow as entries are accepted, so multiple entries for the *same* item
   *     within one `entries` array (a resampled OPC batch, several buffered MQTT messages for one
   *     item, …) compare against each other correctly instead of a stale pre-call snapshot.
   *  3. Batch-persists the accepted entries' new last-cached-value/instant in one call.
   *  4. Returns only the entries that passed, in their original order, for the caller to forward to
   *     `addContent(...)`.
   *
   * Writes to the dedicated `cached_value`/`cached_instant` columns via
   * `southCacheRepository.saveItemsLastValues` — never the `value`/`tracked_instant` columns used by
   * the windowed-history cursor or the legacy direct-query "last value" write, so this never
   * collides with either of those pre-existing mechanisms.
   */
  protected applyCachingStrategy<T>(
    entries: Array<T>,
    extract: (entry: T) => { item: SouthConnectorItemEntity<I>; value: unknown; timestamp: Instant }
  ): Array<T> {
    const itemIds = Array.from(new Set(entries.map(entry => extract(entry).item.id)));
    const lastValues = this.southCacheRepository.getItemsLastValues(this.connector.id, itemIds);
    const cachedEntries: Array<{ itemId: string; value: unknown; instant: Instant }> = [];
    const accepted: Array<T> = [];

    for (const entry of entries) {
      const { item, value, timestamp } = extract(entry);
      const previous = lastValues.get(item.id) ?? null;
      const shouldCache = shouldCacheValue({
        ...getItemCachingSettings(item),
        previousCachedValue: previous?.value ?? null,
        previousCachedInstant: previous?.trackedInstant ?? null,
        newValue: value,
        newQueryTime: timestamp
      });
      if (shouldCache) {
        accepted.push(entry);
        cachedEntries.push({ itemId: item.id, value, instant: timestamp });
        lastValues.set(item.id, { value, trackedInstant: timestamp });
      }
    }

    // Always call, even with an empty array — callers/tests rely on one saveItemsLastValues call
    // per cycle to mark that the caching-strategy decision ran; the repository itself already
    // no-ops cheaply on an empty array.
    this.saveLastCachedValues(cachedEntries);
    return accepted;
  }

  /**
   * Hook for subclasses that want to filter which items participate in a
   * history pass (default: all of them). Useful for connectors where some
   * items are direct-only or subscription-only.
   */
  filterHistoryItems(items: Array<SouthConnectorItemEntity<I>>): Array<SouthConnectorItemEntity<I>> {
    return items;
  }

  /**
   * Hook for subclasses that want to filter which items participate in a
   * direct read (default: all of them). Symmetric to `filterHistoryItems`.
   */
  filterDirectItems(items: Array<SouthConnectorItemEntity<I>>): Array<SouthConnectorItemEntity<I>> {
    return items;
  }

  /**
   * Capability check. Returns `true` (with a TypeScript type-guard narrowing)
   * if the subclass implements `SouthDirectQuery`. Discovery is structural —
   * subclasses don't need a flag, just an implementation of `directQuery()`.
   */
  hasDirectQuery(): this is SouthDirectQuery {
    return 'directQuery' in this;
  }

  /** Capability check — true iff the subclass implements `SouthHistoryQuery.historyQuery()`. */
  hasHistoryQuery(): this is SouthHistoryQuery {
    return 'historyQuery' in this;
  }

  /** Capability check — true iff the subclass implements both `subscribe()` and `unsubscribe()` from `SouthSubscription`. */
  hasSubscription(): this is SouthSubscription {
    return 'subscribe' in this && 'unsubscribe' in this;
  }

  /** Capability check — true iff the subclass implements `SouthExplore.explore()`. */
  hasExplore(): this is SouthExplore {
    return 'explore' in this;
  }

  /** Capability check — true iff the subclass implements `SouthConfigurationDiscovery.discover()`. */
  hasConfigurationDiscovery(): this is SouthConfigurationDiscovery {
    return 'discover' in this;
  }

  set connectorConfiguration(connectorConfiguration: SouthConnectorEntity<T, I>) {
    this.connector = connectorConfiguration;
    this.rebuildItemGroupsByScanMode();
  }

  get connectorConfiguration(): SouthConnectorEntity<T, I> {
    return this.connector;
  }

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
   * Probe the source with the connector's current settings. Surfaces protocol-
   * specific diagnostics (server build, response counts, etc.) for the UI's
   * "test connection" button. Must not mutate the connector state.
   */
  abstract testConnection(): Promise<OIBusConnectionTestResult>;

  /**
   * Run a single item through the connector with one-off `testingSettings`
   * (overrides such as history window, sample count, etc.) and return the
   * raw content alongside how long connecting to the source and running the
   * query each took. Backs the UI's per-item test action.
   */
  abstract testItem(
    item: SouthConnectorItemEntity<I>,
    testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult>;
}
