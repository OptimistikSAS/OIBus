import { setImmediate } from 'node:timers/promises';

import type { Database } from 'better-sqlite3';

import type {
  ConfigurationWorkflowCommandDTO,
  WorkflowPreviewEntryDTO,
  WorkflowPreviewResultDTO
} from '../../shared/model/api/configuration-workflow.model';
import type { SouthConnectorItemCommandDTO } from '../../shared/model/api/south-connector.model';
import type { OIBusRecord } from '../../shared/model/common/content.model';
import type { Page } from '../../shared/model/common/types';
import type { RecordFieldValue } from '../../shared/model/connector/field-process.model';
import type { OIBusObjectAttribute } from '../../shared/model/connector/form.model';
import type { OIBusSouthType } from '../../shared/model/connector/south-manifest.model';
import type { SouthItemSettings, SouthSettings } from '../../shared/model/connector/south-settings.model';
import type { WorkflowPreviewEntryStatus } from '../../shared/model/domain/configuration-workflow.model';
import type { OIBusSyncMetadataCommandDTO } from '../../shared/model/oia/oianalytics-sync-metadata.model';

import type DataStreamEngine from '../engine/data-stream-engine';
import type { ConfigurationWorkflowEntity } from '../model/configuration-workflow.model';
import type { ItemPointMetadataEntity } from '../model/item-point-metadata.model';
import type { ILogger } from '../model/logger.model';
import type { SouthConnectorItemEntity } from '../model/south-connector.model';
import { NotFoundError, OIBusValidationError } from '../model/types';
import type { WorkflowRunCounts, WorkflowRunEntity, WorkflowRunSearchParam, WorkflowRunTriggerType } from '../model/workflow-run.model';
import type ItemPointMetadataRepository from '../repository/config/item-point-metadata.repository';
import type SouthConnectorRepository from '../repository/config/south-connector.repository';
import type WorkflowRunRepository from '../repository/config/workflow-run.repository';
import type ConfigurationWorkflowService from './configuration-workflow.service';
import {
  checkAddedFields,
  checkPushedIdentityKeyFields,
  checkWorkflowMode,
  computeIdentityKey,
  isEligible,
  prepareRecords,
  resolveFieldMapping,
  resolveIdentityKeyFields,
  resolvePushedFields,
  selectPushedFields
} from './configuration-workflow.utils';
import type OIAnalyticsMessageService from './oia/oianalytics-message.service';
import type OIAnalyticsRegistrationService from './oia/oianalytics-registration.service';
import type SouthService from './south.service';
import type { SouthItemReferences } from './south.service';
import { southManifestList } from './south-manifests';

const ZERO_COUNTS: WorkflowRunCounts = {
  discoveredCount: 0,
  eligibleCount: 0,
  createdCount: 0,
  updatedCount: 0,
  disabledCount: 0,
  pushedCount: 0
};

/** How many items a run saves in one transaction, before leaving the event loop to the rest of OIBus */
const ACT_BATCH_SIZE = 50;

// Every itemFieldMapping value is written as a mapping expression (a literal constant, or a
// {{field}} template) - i.e. a string - regardless of what type the target field actually needs.
// resolveFieldMapping already preserves a discovered field's own type for an exact {{field}} match,
// but a typed-in constant ("true", "42") stays a string unless it's coerced back to the field's real
// type here. Only 'boolean' and 'number' need this: every other manifest attribute type (string,
// string-select, scan-mode, secret, ...) is genuinely string-shaped already, so coercing it would do
// nothing (or actively corrupt a string value that happens to look numeric/boolean).
type ItemFieldKind = 'boolean' | 'number' | 'other';

// Historian item fields exist on every south item but aren't part of the manifest's own item
// attribute tree (see buildItemMappableFields's frontend counterpart) - their types are hardcoded
// here to match. groupId/recoveryStrategy/emptyIntervalStrategy are left out on purpose: they are already
// string-shaped (an id, and enum values), so 'other' (the default) is correct for them.
const HISTORIAN_ITEM_FIELD_KINDS: Record<string, ItemFieldKind> = {
  maxReadInterval: 'number',
  readDelay: 'number',
  startTimeOffset: 'number',
  endTimeOffset: 'number'
};

/** What the local Act of a run works on, and what it did so far */
interface LocalAct {
  southId: string;
  workflow: ConfigurationWorkflowEntity;
  actingUser: string;
  connectorType: OIBusSouthType;
  itemFieldKinds: Record<string, ItemFieldKind>;
  counts: WorkflowRunCounts;
  /** Whether items were saved or disabled, so that the engine must reload the items of the south */
  changed: boolean;
}

/** A new or changed record, with the item to save for it */
interface PreparedRecord {
  key: string;
  record: OIBusRecord;
  /** null for a new record */
  previous: ItemPointMetadataEntity | null;
  existingItem: SouthConnectorItemEntity<SouthItemSettings> | null;
  item: SouthConnectorItemEntity<SouthItemSettings>;
}

/**
 * Runs a Configuration Workflow: Trigger (manual, or a scan mode tick) -> Retrieve (the connector's
 * `discover()`) -> Decide (`isEligible`, plus - local mode only - an identity-key diff against the
 * previous run's `item_point_metadata`) -> Act, exactly one of two modes -> a `workflow_runs` record
 * either way. `ConfigurationWorkflowService` stays CRUD-only; this is the "elsewhere" its own doc
 * comment refers to.
 *
 * Local mode (`itemFieldMapping` set): creates/updates/orphans a south item per discovered record, on
 * the engine's live, already-connected south instance - never a throwaway one, since a workflow's side
 * effects (real item creation) make an about-to-vanish connection the wrong model, and reusing the live
 * instance is required for any connector that only opens a session once (e.g. OPC-UA).
 *
 * Remote mode (`pushToOIAnalytics` true): forwards every eligible record - only its `pushedFields`, every field when
 * none - as one message queued
 * onto OIAnalyticsMessageService's own retry/registration-aware delivery - no local item, no per-record
 * diffing, no `item_point_metadata` involvement at all.
 */
export default class ConfigurationWorkflowRunService {
  private readonly configurationWorkflowService: ConfigurationWorkflowService;
  private readonly workflowRunRepository: WorkflowRunRepository;
  private readonly itemPointMetadataRepository: ItemPointMetadataRepository;
  private readonly southConnectorRepository: SouthConnectorRepository;
  private readonly southService: SouthService;
  private readonly engine: DataStreamEngine;
  private readonly oIAnalyticsMessageService: OIAnalyticsMessageService;
  private readonly oIAnalyticsRegistrationService: OIAnalyticsRegistrationService;
  private readonly database: Database;

  constructor(
    configurationWorkflowService: ConfigurationWorkflowService,
    workflowRunRepository: WorkflowRunRepository,
    itemPointMetadataRepository: ItemPointMetadataRepository,
    southConnectorRepository: SouthConnectorRepository,
    southService: SouthService,
    engine: DataStreamEngine,
    oIAnalyticsMessageService: OIAnalyticsMessageService,
    oIAnalyticsRegistrationService: OIAnalyticsRegistrationService,
    /** The configuration database, to save the items of a run in batches, each in one transaction */
    database: Database
  ) {
    this.configurationWorkflowService = configurationWorkflowService;
    this.workflowRunRepository = workflowRunRepository;
    this.itemPointMetadataRepository = itemPointMetadataRepository;
    this.southConnectorRepository = southConnectorRepository;
    this.southService = southService;
    this.engine = engine;
    this.oIAnalyticsMessageService = oIAnalyticsMessageService;
    this.oIAnalyticsRegistrationService = oIAnalyticsRegistrationService;
    this.database = database;
  }

  /**
   * Manual "run now". Queued onto the target south connector's own task queue (see
   * SouthConnector.enqueueWorkflowRun) rather than run directly against the live instance, exactly
   * like a scheduled tick - so a manual run is never literally concurrent with either the
   * connector's own scheduled reads or another run of this same workflow. Deliberately allowed even
   * when the south connector is disabled (unlike a scheduled tick, see runScheduled below) - a
   * workflow needs to be built and tested against a live discovery/read session before its connector
   * is switched on, the same way the interactive Explore feature already works on a disabled
   * connector. Rejects immediately (before anything is queued) if the south connector doesn't exist,
   * or if this workflow is already queued/running.
   */
  async runNow(southId: string, workflowId: string, triggeredBy: string): Promise<WorkflowRunEntity> {
    const workflow = this.configurationWorkflowService.findById(southId, workflowId); // Ownership check
    if (!this.engine.hasSouth(southId)) {
      throw new OIBusValidationError(`South connector "${southId}" not found`);
    }
    const south = this.engine.getSouth(southId).south;
    const queued = south.enqueueWorkflowRun(workflowId, () => this.executeRun(southId, workflow, 'manual', triggeredBy));
    if (queued === null) {
      throw new OIBusValidationError(`Configuration workflow "${workflow.name}" is already running`);
    }
    return await queued;
  }

  /**
   * Scheduled trigger, called from DataStreamEngine.onScanModeTriggered (via the callback wired
   * through setWorkflowRunCallback). Fire-and-forget from the engine's perspective - silently a
   * no-op if the south connector isn't registered, is disabled, or if this workflow is already
   * queued/running, mirroring SouthConnector.trigger()'s own silent backpressure/disabled-connector
   * handling for items, rather than surfacing any of those as an error nobody is watching for.
   * Checked here rather than in enqueueWorkflowRun itself, since a manual "run now" deliberately
   * does NOT apply this same disabled-connector gate (see runNow above).
   */
  async runScheduled(southId: string, workflowId: string): Promise<void> {
    const workflow = this.configurationWorkflowService.findById(southId, workflowId);
    if (!this.engine.hasSouth(southId)) {
      return;
    }
    const south = this.engine.getSouth(southId).south;
    if (!south.isEnabled()) {
      return;
    }
    const queued = south.enqueueWorkflowRun(workflowId, () => this.executeRun(southId, workflow, 'scheduled', null));
    if (queued === null) {
      return;
    }
    await queued;
  }

  /** Retrieve + Decide + Act + record - the actual run, executed once SouthConnector.enqueueWorkflowRun dispatches it. */
  private async executeRun(
    southId: string,
    workflow: ConfigurationWorkflowEntity,
    triggerType: WorkflowRunTriggerType,
    triggeredBy: string | null
  ): Promise<WorkflowRunEntity> {
    const run = this.workflowRunRepository.start(workflow.id, triggerType, triggeredBy);
    const counts: WorkflowRunCounts = { ...ZERO_COUNTS };
    // The full discovered payload behind those counts - built up as Decide/Act progress, so whatever
    // was actually classified survives even if a later record in the loop throws (see the catch below).
    const entries: Array<WorkflowPreviewEntryDTO> = [];
    let records: Array<OIBusRecord> = [];
    // workflow_runs.triggeredBy stays null for a scheduled run (whose column means "the user who
    // triggered a MANUAL run"), but the item/point mutations Act performs still need a real
    // createdBy/updatedBy string - 'system' is the codebase's existing sentinel for that (see
    // AuditService.NON_AUDITABLE_USER_IDS / UserService.getUserInfo).
    const actingUser = triggeredBy ?? 'system';

    try {
      const retrieved = await this.retrieve(southId, workflow);
      counts.discoveredCount = retrieved.discoveredCount;

      if (workflow.pushToOIAnalytics) {
        checkPushedIdentityKeyFields(workflow);
        // Two records with the same identity key are one for OIAnalytics: the last one wins, as it does locally
        records = selectPushedFields(
          Array.from(keyByIdentity(retrieved.eligible, workflow.identityKeyFields).values()),
          workflow.pushedFields,
          workflow.identityKeyFields
        );
        counts.eligibleCount = records.length;
        this.actRemote(southId, workflow, run, records, counts);
      } else {
        const eligibleByKey = keyByIdentity(retrieved.eligible, workflow.identityKeyFields);
        counts.eligibleCount = eligibleByKey.size;
        // Computed once per run, from this connector's own manifest, so a mapped constant lands on the
        // item command with the type the manifest actually declares (a boolean checkbox field, a
        // numeric setting, ...) instead of the raw string every mapping expression is written as.
        const connectorType = this.engine.getSouth(southId).south.connectorConfiguration.type;
        const itemFieldKinds = buildItemFieldKinds(connectorType);
        const act: LocalAct = { southId, workflow, actingUser, connectorType, itemFieldKinds, counts, changed: false };
        try {
          await this.actLocal(act, eligibleByKey, entries);
        } finally {
          // What was saved before a failure is applied too
          if (act.changed) {
            await this.southService.applyItemChanges(southId);
          }
        }
      }

      this.workflowRunRepository.complete(run.id, counts, { entries, records });
    } catch (error) {
      this.workflowRunRepository.fail(run.id, error instanceof Error ? error.message : String(error), counts, { entries, records });
      throw error;
    }

    return this.workflowRunRepository.findById(run.id)!;
  }

  /**
   * A dry run: identical Retrieve + Decide as `runNow`, but Act never runs and nothing is persisted -
   * no items, no point metadata, no `workflow_runs` record, no OIAnalytics push. Discovery itself is a
   * real round-trip to the data source, so this costs what a real run costs, minus the writes.
   */
  async preview(southId: string, workflowId: string): Promise<WorkflowPreviewResultDTO> {
    const workflow = this.configurationWorkflowService.findById(southId, workflowId); // Ownership check
    const retrieved = await this.retrieve(southId, workflow);
    return this.classifyForPreview(workflow, workflow.id, retrieved);
  }

  /**
   * The same dry run as `preview`, but for a workflow as currently edited - possibly never saved - against
   * connector settings as currently edited: discovery goes through `SouthService.discover`, so the
   * connector itself doesn't need to be saved or running. `workflowId` classifies entries against that
   * saved workflow's previous run; null (a workflow not saved yet) classifies every entry as new.
   */
  async previewCommand(
    southId: string,
    southType: OIBusSouthType,
    southSettings: SouthSettings,
    workflowId: string | null,
    command: ConfigurationWorkflowCommandDTO,
    // The fingerprint of the identity of the server trusted in the form of the connector, not saved yet
    trustedFingerprint: string | null = null
  ): Promise<WorkflowPreviewResultDTO> {
    checkWorkflowMode(command);
    checkAddedFields(command);
    if (workflowId !== null) {
      this.configurationWorkflowService.findById(southId, workflowId); // Ownership check
    }
    const records = await this.southService.discover(southId, southType, southSettings, command.discoveryScope, trustedFingerprint);
    return this.classifyForPreview(
      {
        pushToOIAnalytics: command.pushToOIAnalytics,
        identityKeyFields: resolveIdentityKeyFields(command),
        pushedFields: resolvePushedFields(command)
      },
      workflowId,
      decide(records, command)
    );
  }

  /**
   * The items a discovery scope would give, with no workflow - the "Add as items" of the Explore modal: every
   * discovered record becomes one new item through `itemFieldMapping`, exactly as a workflow run creates it.
   * Nothing is saved: the caller reviews the items, then creates them as any others.
   */
  async discoverItems(
    southId: string,
    southType: OIBusSouthType,
    southSettings: SouthSettings,
    discoveryScope: Record<string, unknown>,
    itemFieldMapping: Record<string, string>,
    // The fingerprint of the identity of the server trusted in the form of the connector, not saved yet
    trustedFingerprint: string | null = null
  ): Promise<Array<SouthConnectorItemCommandDTO>> {
    const records = await this.southService.discover(southId, southType, southSettings, discoveryScope, trustedFingerprint);
    const itemFieldKinds = buildItemFieldKinds(southType);
    return records.map(record => {
      const command = buildItemCommand(
        coerceResolvedItemFields(resolveFieldMapping(record, itemFieldMapping), itemFieldKinds),
        null,
        southType
      );
      // A complete command for the caller to review: the caching settings a workflow never maps are left unset
      return {
        ...command,
        cachingStrategy: command.cachingStrategy ?? null,
        thresholdType: command.thresholdType ?? null,
        threshold: command.threshold ?? null,
        rangeLow: command.rangeLow ?? null,
        rangeHigh: command.rangeHigh ?? null,
        maxCachingInterval: command.maxCachingInterval ?? null
      };
    });
  }

  /** Decide without Act - shared by `preview` and `previewCommand`. */
  private classifyForPreview(
    workflow: Pick<ConfigurationWorkflowEntity, 'pushToOIAnalytics' | 'identityKeyFields' | 'pushedFields'>,
    workflowId: string | null,
    retrieved: RetrievedRecords
  ): WorkflowPreviewResultDTO {
    if (workflow.pushToOIAnalytics) {
      return {
        discoveredCount: retrieved.discoveredCount,
        eligibleCount: retrieved.eligible.length,
        entries: [],
        // As pushed to OIAnalytics: the samples keep every field, for the field processes and filter to be tested on
        records: selectPushedFields(retrieved.eligible, workflow.pushedFields, workflow.identityKeyFields),
        samples: retrieved.samples
      };
    }

    const eligibleByKey = keyByIdentity(retrieved.eligible, workflow.identityKeyFields);

    const previousPoints = workflowId !== null ? this.itemPointMetadataRepository.findAllByWorkflow(workflowId) : [];
    const previousByKey = new Map(previousPoints.map(point => [point.discoveredEntryKey, point]));

    const entries: Array<WorkflowPreviewEntryDTO> = [];
    for (const [key, record] of eligibleByKey) {
      const previous = previousByKey.get(key) ?? null;
      entries.push({ key, status: classifyEntry(previous, record), record, previousMetadata: previous?.discoveredMetadata ?? null });
    }
    for (const point of previousPoints) {
      if (point.status === 'orphaned' || eligibleByKey.has(point.discoveredEntryKey)) {
        continue;
      }
      entries.push({ key: point.discoveredEntryKey, status: 'missing', record: null, previousMetadata: point.discoveredMetadata });
    }

    return {
      discoveredCount: retrieved.discoveredCount,
      eligibleCount: eligibleByKey.size,
      entries,
      records: [],
      samples: retrieved.samples
    };
  }

  findRuns(southId: string, workflowId: string, searchParams: WorkflowRunSearchParam): Page<WorkflowRunEntity> {
    this.configurationWorkflowService.findById(southId, workflowId); // Ownership check
    return this.workflowRunRepository.findByWorkflowId(workflowId, searchParams);
  }

  /**
   * One run's full detail, including its full discovered payload - fetched on demand (unlike
   * `findRuns`' paginated list, which stays lean) since a heavily-discovered run's payload can be
   * sizeable.
   */
  findRunById(southId: string, workflowId: string, runId: string): WorkflowRunEntity {
    this.configurationWorkflowService.findById(southId, workflowId); // Ownership check
    const run = this.workflowRunRepository.findById(runId);
    if (!run || run.workflowId !== workflowId) {
      throw new NotFoundError(`Configuration workflow run "${runId}" not found`);
    }
    return run;
  }

  /** Trigger + Retrieve + Decide's field processes and eligibility filter - shared by `runNow`, `preview` and remote Act. */
  private async retrieve(southId: string, workflow: ConfigurationWorkflowEntity): Promise<RetrievedRecords> {
    if (!this.engine.hasSouth(southId)) {
      throw new OIBusValidationError(`South connector "${southId}" is not running - start it before running a workflow`);
    }
    const south = this.engine.getSouth(southId).south;
    if (!south.hasConfigurationDiscovery()) {
      throw new OIBusValidationError(`South connector "${southId}" does not support configuration discovery`);
    }

    const records = await south.discover(workflow.discoveryScope);
    return decide(records, workflow, this.engine.logger);
  }

  /**
   * Remote Act: forward every eligible record (already reduced to the workflow's `pushedFields`) as one message.
   * Registration is checked again here (not just at save time in ConfigurationWorkflowService) since it could have been revoked
   * since - but unlike the save-time check, an unregistered OIBus no longer fails the run: discovery
   * and eligibility filtering still succeeded, so the run still completes (with pushedCount left at
   * 0), just with a warning logged that this run's result was never actually sent.
   */
  private actRemote(
    southId: string,
    workflow: ConfigurationWorkflowEntity,
    run: WorkflowRunEntity,
    records: Array<OIBusRecord>,
    counts: WorkflowRunCounts
  ): void {
    if (this.oIAnalyticsRegistrationService.getRegistrationSettings()?.status !== 'REGISTERED') {
      this.engine.logger.warn(
        `Configuration workflow "${workflow.name}" (${workflow.id}) is set to push to OIAnalytics, but OIBus is not registered with ` +
          'OIAnalytics - skipping the push for this run'
      );
      return;
    }
    const south = this.southConnectorRepository.findSouthById(southId)!;
    const payload: OIBusSyncMetadataCommandDTO = {
      syncId: workflow.id,
      syncName: workflow.name,
      southId,
      southName: south.name,
      southType: south.type,
      runId: run.id,
      runAt: run.startedAt,
      identityKeyFields: workflow.identityKeyFields,
      records: records.map(record => ({ key: computeIdentityKey(record, workflow.identityKeyFields), fields: record }))
    };
    this.oIAnalyticsMessageService.createSyncMetadataMessage(workflow.id, run.id, JSON.stringify(payload));
    counts.pushedCount = records.length;
  }

  /**
   * Local Act: creates or updates the item of every new or changed record, then disables the items whose record is gone.
   * The items are saved in batches, each in one transaction, and the event loop runs between two of them: a workflow can
   * discover thousands of records. A record which fails stops the run, the ones before it being saved.
   */
  private async actLocal(act: LocalAct, eligibleByKey: Map<string, OIBusRecord>, entries: Array<WorkflowPreviewEntryDTO>): Promise<void> {
    const previousPoints = this.itemPointMetadataRepository.findAllByWorkflow(act.workflow.id);
    const previousByKey = new Map(previousPoints.map(point => [point.discoveredEntryKey, point]));

    let references: SouthItemReferences | null = null;
    let batch: Array<PreparedRecord> = [];
    const saveBatch = () => {
      const preparedRecords = batch;
      batch = [];
      references = null; // Read again for the next batch: they may change in between
      this.saveRecords(act, preparedRecords);
    };
    try {
      for (const [key, record] of eligibleByKey) {
        const previous = previousByKey.get(key) ?? null;
        const status = classifyEntry(previous, record);
        entries.push({ key, status, record, previousMetadata: previous?.discoveredMetadata ?? null });
        if (status === 'unchanged') {
          continue; // Nothing to act on, not even a metadata-snapshot refresh.
        }
        references ??= this.southService.getItemReferences(act.southId);
        const preparedRecord = await this.prepareRecord(act, references, key, record, previous);
        if (!preparedRecord) {
          continue;
        }
        batch.push(preparedRecord);
        if (batch.length === ACT_BATCH_SIZE) {
          saveBatch();
          await setImmediate();
        }
      }
    } finally {
      saveBatch();
    }

    const missingPoints = previousPoints.filter(point => point.status !== 'orphaned' && !eligibleByKey.has(point.discoveredEntryKey));
    for (let i = 0; i < missingPoints.length; i += ACT_BATCH_SIZE) {
      const points = missingPoints.slice(i, i + ACT_BATCH_SIZE);
      entries.push(
        ...points.map(point => ({
          key: point.discoveredEntryKey,
          status: 'missing' as const,
          record: null,
          previousMetadata: point.discoveredMetadata
        }))
      );
      this.orphanPoints(act, points);
      await setImmediate();
    }
  }

  /** @returns null when the item to update was deleted during the run: the next run creates it again */
  private async prepareRecord(
    act: LocalAct,
    references: SouthItemReferences,
    key: string,
    record: OIBusRecord,
    previous: ItemPointMetadataEntity | null
  ): Promise<PreparedRecord | null> {
    const resolved = coerceResolvedItemFields(resolveFieldMapping(record, act.workflow.itemFieldMapping!), act.itemFieldKinds);
    // Re-discovered entry: update the item this workflow previously created for it.
    const existingItem = previous ? this.southConnectorRepository.findItemById(act.southId, previous.southItemId) : null;
    if (previous && !existingItem) {
      return null;
    }
    const command = buildItemCommand(resolved, existingItem, act.connectorType);
    const item = await this.southService.prepareItem(references, command, existingItem, act.actingUser);
    return { key, record, previous, existingItem, item };
  }

  /** Saves a batch, or its records one by one when one of them is refused, so that the ones before it are saved */
  private saveRecords(act: LocalAct, preparedRecords: Array<PreparedRecord>): void {
    if (preparedRecords.length === 0) return;
    try {
      this.saveRecordsInTransaction(act, preparedRecords);
    } catch (error: unknown) {
      if (preparedRecords.length === 1) throw error;
      for (const preparedRecord of preparedRecords) {
        // Without the id given by the save which was rolled back: the item would be updated instead of created
        const item = preparedRecord.existingItem ? preparedRecord.item : { ...preparedRecord.item, id: '' };
        this.saveRecords(act, [{ ...preparedRecord, item }]);
      }
      return;
    }
    // Counted once the transaction is committed: a failure saves none of them
    act.changed = true;
    const updatedItems = preparedRecords.flatMap(({ existingItem, item }) =>
      existingItem ? [{ before: existingItem, afterGroupId: item.group?.id ?? null }] : []
    );
    act.counts.updatedCount += updatedItems.length;
    act.counts.createdCount += preparedRecords.length - updatedItems.length;
    // Not at the end of the run: the south can be reloaded with these items in the meantime
    this.southService.carryOverTrackedInstant({ id: act.southId, type: act.connectorType }, updatedItems);
  }

  private saveRecordsInTransaction(act: LocalAct, preparedRecords: Array<PreparedRecord>): void {
    this.database.transaction(() => {
      for (const { key, record, previous, item } of preparedRecords) {
        this.southConnectorRepository.saveItem(act.southId, item);
        if (previous) {
          this.itemPointMetadataRepository.update(previous.id, { discoveredEntryKey: key, discoveredMetadata: record });
        } else {
          // Brand new entry: claim ownership.
          this.southConnectorRepository.claimItemForWorkflow(act.southId, item.id, act.workflow.id, act.actingUser);
          this.itemPointMetadataRepository.create({
            workflowId: act.workflow.id,
            southItemId: item.id,
            discoveredEntryKey: key,
            discoveredMetadata: record
          });
        }
      }
    })();
  }

  private orphanPoints(act: LocalAct, points: Array<ItemPointMetadataEntity>): void {
    let disabledCount = 0;
    this.database.transaction(() => {
      for (const point of points) {
        this.itemPointMetadataRepository.markOrphaned(point.id);
        // An item only auto-disables once *all* of its entries have orphaned - re-querying after marking
        // this one lets a single findBySouthItemId check cover the (now-only) 1:1 case cleanly too.
        const siblings = this.itemPointMetadataRepository.findBySouthItemId(point.southItemId);
        // There is none left when the item was deleted during the run.
        if (siblings.length > 0 && siblings.every(sibling => sibling.status === 'orphaned')) {
          this.southConnectorRepository.disableItemWithReason(
            act.southId,
            point.southItemId,
            'Configuration workflow no longer discovers this entry',
            act.actingUser
          );
          disabledCount++;
        }
      }
    })();
    act.counts.disabledCount += disabledCount;
    act.changed ||= disabledCount > 0;
  }
}

// Mirrors runNow's Decide-step logic exactly, but as a pure classification instead of driving actions -
// `preview` uses this; `runNow` only needs the unchanged/not-unchanged split, computed inline.
function classifyEntry(previous: ItemPointMetadataEntity | null, record: OIBusRecord): WorkflowPreviewEntryStatus {
  if (previous === null) {
    return 'new';
  }
  if (previous.status === 'orphaned') {
    return 'reactivated';
  }
  return isSameMetadata(previous.discoveredMetadata, record) ? 'unchanged' : 'changed';
}

function isSameMetadata(previous: Record<string, unknown>, current: OIBusRecord): boolean {
  const previousKeys = Object.keys(previous).sort();
  const currentKeys = Object.keys(current).sort();
  if (previousKeys.length !== currentKeys.length || previousKeys.some((key, index) => key !== currentKeys[index])) {
    return false;
  }
  return previousKeys.every(key => previous[key] === current[key]);
}

function buildItemCommandBase(existingItem: SouthConnectorItemEntity<SouthItemSettings> | null): Record<string, unknown> {
  if (existingItem) {
    return {
      id: existingItem.id,
      enabled: existingItem.enabled,
      name: existingItem.name,
      description: existingItem.description,
      settings: { ...existingItem.settings },
      scanModeId: existingItem.scanMode?.id ?? null,
      scanModeName: null,
      groupId: existingItem.group?.id ?? null,
      groupName: null,
      maxReadInterval: existingItem.maxReadInterval,
      readDelay: existingItem.readDelay,
      startTimeOffset: existingItem.startTimeOffset,
      endTimeOffset: existingItem.endTimeOffset,
      recoveryStrategy: existingItem.recoveryStrategy,
      emptyIntervalStrategy: existingItem.emptyIntervalStrategy,
      // kept as they are: a workflow does not map them
      cachingStrategy: existingItem.cachingStrategy,
      thresholdType: existingItem.thresholdType,
      threshold: existingItem.threshold,
      rangeLow: existingItem.rangeLow,
      rangeHigh: existingItem.rangeHigh,
      maxCachingInterval: existingItem.maxCachingInterval
    };
  }
  return {
    id: null,
    enabled: true,
    name: '',
    description: null,
    settings: {},
    scanModeId: null,
    scanModeName: null,
    groupId: null,
    groupName: null,
    maxReadInterval: null,
    readDelay: null,
    startTimeOffset: null,
    endTimeOffset: null,
    recoveryStrategy: null,
    emptyIntervalStrategy: null
  };
}

// `itemFieldMapping` keys are dot paths into the item command shape (`name`, `settings.nodeId`, ...) -
// only `settings` nests, so one level of splitting is all this needs.
function setDeep(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    const next = cursor[key];
    if (typeof next !== 'object' || next === null) {
      cursor[key] = {};
    }
    cursor = cursor[key] as Record<string, unknown>;
  }
  cursor[parts[parts.length - 1]] = value;
}

// Mirrors the frontend's buildItemMappableFields (edit-workflow-modal.component.ts): every top-level
// item attribute, the connector-specific settings.* fields nested one level under the manifest's own
// settings object, plus the historian fields hardcoded above - each reduced down to just the
// boolean/number/other distinction coerceResolvedItemFields actually needs.
function buildItemFieldKinds(connectorType: string): Record<string, ItemFieldKind> {
  const manifest = southManifestList.find(candidate => candidate.id === connectorType);
  const kinds: Record<string, ItemFieldKind> = { ...HISTORIAN_ITEM_FIELD_KINDS };
  for (const attribute of manifest?.items.rootAttribute.attributes ?? []) {
    if (attribute.type === 'object' && attribute.key === 'settings') {
      for (const settingsAttribute of attribute.attributes) {
        kinds[`settings.${settingsAttribute.key}`] = toItemFieldKind(settingsAttribute.type);
      }
    } else if (attribute.key !== 'scanMode') {
      kinds[attribute.key] = toItemFieldKind(attribute.type);
    }
  }
  return kinds;
}

function toItemFieldKind(attributeType: string): ItemFieldKind {
  if (attributeType === 'boolean') return 'boolean';
  if (attributeType === 'number') return 'number';
  return 'other';
}

// Parses each resolved itemFieldMapping value back into the type its target field actually needs -
// see the ItemFieldKind comment above for why only boolean/number need this. Values resolveFieldMapping
// already returned non-string (an exact {{field}} match preserving the discovered field's own type)
// are left untouched; only a still-string constant gets parsed, and only if it's a clean instance of
// the target type - an unrecognizable one (e.g. a boolean field mapped to "yes" instead of "true") is
// passed through as-is rather than silently guessed at, so SouthService's own validation catches it.
function coerceResolvedItemFields(resolved: Record<string, unknown>, kinds: Record<string, ItemFieldKind>): Record<string, unknown> {
  const coerced: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(resolved)) {
    coerced[path] = coerceItemFieldValue(kinds[path] ?? 'other', value);
  }
  return coerced;
}

function coerceItemFieldValue(kind: ItemFieldKind, value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  if (kind === 'boolean') {
    if (value === 'true') return true;
    if (value === 'false') return false;
    return value;
  }
  if (kind === 'number') {
    return toNumberOrNull(value);
  }
  return value;
}

// The resulting object is cast to SouthConnectorItemCommandDTO - a union typed per connector's own
// settings shape - because a workflow's mapping is inherently dynamic across connector types; the same
// validation every hand-built command goes through (SouthService.prepareItem's
// validateSettings against the connector's manifest) still applies on the way in.
function buildItemCommand(
  resolved: Record<string, unknown>,
  existingItem: SouthConnectorItemEntity<SouthItemSettings> | null,
  connectorType: string
): SouthConnectorItemCommandDTO {
  const base = buildItemCommandBase(existingItem);
  for (const [path, value] of Object.entries(resolved)) {
    setDeep(base, path, value);
  }
  const rootAttribute = southManifestList.find(manifest => manifest.id === connectorType)?.items.rootAttribute;
  if (rootAttribute) {
    // An updated item keeps its own values for what the mapping leaves out (see buildItemCommandBase)
    if (!existingItem) {
      fillManifestDefaults(rootAttribute, base);
    }
    removeHiddenFields(rootAttribute, base);
  }
  return base as unknown as SouthConnectorItemCommandDTO;
}

/**
 * Whether a field of an object applies: when its enabling condition, if any, passes against the values of the
 * object - as the item validator checks it.
 */
function isFieldEnabled(objectAttribute: OIBusObjectAttribute, values: Record<string, unknown>, key: string): boolean {
  const condition = objectAttribute.enablingConditions.find(candidate => candidate.targetPathFromRoot === key);
  return !condition || condition.values.includes((values[condition.referralPathFromRoot] ?? null) as string | number | boolean | null);
}

/**
 * Removes the fields that don't apply to an item, as the item form never sends them: a mapping sets its fields for
 * every record, while a field another one enables only applies to some of them - e.g. the date format of the
 * tracking instant of a SQL table without time column, whose empty value the validator would refuse.
 */
function removeHiddenFields(objectAttribute: OIBusObjectAttribute, values: Record<string, unknown>): void {
  for (const attribute of objectAttribute.attributes) {
    if (!isFieldEnabled(objectAttribute, values, attribute.key)) {
      delete values[attribute.key];
    } else if (attribute.type === 'object' && typeof values[attribute.key] === 'object' && values[attribute.key] !== null) {
      removeHiddenFields(attribute, values[attribute.key] as Record<string, unknown>);
    }
  }
}

/**
 * Gives every field of a new item the mapping leaves out its manifest default, as the item form does - the
 * workflow form counts such a field as filled (see its isMandatoryFieldMissing). A field only gets it where it
 * applies: when its enabling condition passes against the values of its object, as the item validator checks
 * them. A default can enable other fields (OPC-UA's mode enables its HA settings), so the object is filled again
 * until nothing changes.
 */
function fillManifestDefaults(objectAttribute: OIBusObjectAttribute, values: Record<string, unknown>): void {
  const applies = (key: string): boolean => isFieldEnabled(objectAttribute, values, key);
  let filled = true;
  while (filled) {
    filled = false;
    for (const attribute of objectAttribute.attributes) {
      // The schedule is the scanModeId of a command, never defaulted: a new item takes the one mapped, or its group's
      if (attribute.type === 'scan-mode' || !applies(attribute.key)) {
        continue;
      }
      if (attribute.type === 'object') {
        const current = values[attribute.key];
        const nested = typeof current === 'object' && current !== null ? (current as Record<string, unknown>) : {};
        const before = JSON.stringify(nested);
        fillManifestDefaults(attribute, nested);
        if (current === undefined ? Object.keys(nested).length > 0 : JSON.stringify(nested) !== before) {
          values[attribute.key] = nested;
          filled = true;
        }
      } else if (values[attribute.key] === undefined && 'defaultValue' in attribute && attribute.defaultValue != null) {
        values[attribute.key] = attribute.defaultValue;
        filled = true;
      }
    }
  }
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const numericValue = Number(value);
  return Number.isNaN(numericValue) ? null : numericValue;
}

/** The records a run or a preview acts on, out of what was discovered. */
interface RetrievedRecords {
  /** The processed records the eligibility filter keeps */
  eligible: Array<OIBusRecord>;
  discoveredCount: number;
  /** The first values of each field, as discovered or added: what a field process is tested on */
  samples: Record<string, Array<RecordFieldValue>>;
}

/** Decide's first part: the discovered records are processed and completed, then filtered on their processed values. */
function decide(
  records: Array<OIBusRecord>,
  workflow: Pick<ConfigurationWorkflowEntity, 'fieldProcesses' | 'addedFields' | 'eligibilityFilter'>,
  logger?: ILogger
): RetrievedRecords {
  const prepared = prepareRecords(records, workflow, logger);
  const eligible = prepared.records.filter(record => isEligible(record, workflow.eligibilityFilter));
  return { eligible, discoveredCount: records.length, samples: prepared.samples };
}

/**
 * Local mode only: eligible records keyed by their identity key, for the diff against the previous run.
 * Later duplicates of the same key overwrite earlier ones - a workflow's identityKeyFields are expected
 * to actually identify records uniquely; a collision is a misconfiguration, not something worth failing
 * the whole run over.
 */
function keyByIdentity(records: Array<OIBusRecord>, identityKeyFields: Array<string>): Map<string, OIBusRecord> {
  return new Map(records.map(record => [computeIdentityKey(record, identityKeyFields), record]));
}
