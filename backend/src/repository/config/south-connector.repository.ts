import type { Database } from 'better-sqlite3';

import type { Page } from '../../../shared/model/common/types';
import type { OIBusObjectAttribute } from '../../../shared/model/connector/form.model';
import type { OIBusSouthType } from '../../../shared/model/connector/south-manifest.model';
import type { SouthItemSettings, SouthSettings } from '../../../shared/model/connector/south-settings.model';
import type {
  SouthCachingStrategy,
  SouthCachingThresholdType,
  SouthConnectorItemSearchParam,
  SouthHistoryEmptyIntervalStrategy,
  SouthHistoryRecoveryStrategy
} from '../../../shared/model/domain/south-connector.model';

import type { ConfigurationWorkflowSouthCommand } from '../../model/configuration-workflow.model';
import type { ScanMode } from '../../model/scan-mode.model';
import type {
  SouthConnectorEntity,
  SouthConnectorEntityLight,
  SouthConnectorItemEntity,
  SouthConnectorListEntity,
  SouthItemGroupEntity,
  SouthItemGroupEntityLight
} from '../../model/south-connector.model';
import { NotFoundError } from '../../model/types';
import type AuditService from '../../service/audit.service';
import { redactAuditSnapshots } from '../../service/audit.service';
import { encryptionService } from '../../service/encryption.service';
import { toTrustSettingsUpdate } from '../../service/server-trust.utils';
import { southManifestList } from '../../service/south-manifests';
import { generateRandomId } from '../../service/utils';
import ConfigurationWorkflowRepository from './configuration-workflow.repository';
import { scanModeAliasedColumns, scanModeColumns, toScanMode, toScanModeFromPrefixedRow } from './scan-mode.repository';
import SouthItemGroupRepository from './south-item-group.repository';

const SOUTH_CONNECTORS_TABLE = 'south_connectors';
const USER_IGNORED_WARNINGS_TABLE = 'user_ignored_warnings';
const SOUTH_ITEMS_TABLE = 'south_items';
const NORTH_TRANSFORMERS_TABLE = 'north_transformers';
const NORTH_TRANSFORMERS_ITEMS_TABLE = 'north_transformers_items';
const SCAN_MODE_TABLE = 'scan_modes';
const GROUP_ITEMS_TABLE = 'group_items';
const SOUTH_ITEM_GROUPS_TABLE = 'south_item_groups';
const PAGE_SIZE = 50;

/**
 * SELECT clause and FROM clause shared by all item-fetching queries.
 * Using LEFT JOINs to resolve scan modes and groups in one round-trip.
 */
const ITEM_JOIN_SELECT =
  `SELECT si.id, si.name, si.description, si.enabled, si.scan_mode_id, si.settings, ` +
  `si.max_read_interval, si.read_delay, si.start_time_offset, si.end_time_offset, si.recovery_strategy, si.empty_interval_strategy, ` +
  `si.caching_strategy, si.threshold_type, si.threshold, si.range_low, si.range_high, si.max_caching_interval, ` +
  `si.created_by_workflow_id, si.disabled_reason, ` +
  `si.created_by, si.updated_by, si.created_at, si.updated_at, ` +
  `${scanModeAliasedColumns('sm', 'sm_')}, ` +
  `g.id AS g_id, g.name AS g_name, g.start_time_offset AS g_start_time_offset, g.end_time_offset AS g_end_time_offset, g.max_read_interval AS g_max_read_interval, ` +
  `g.read_delay AS g_read_delay, g.recovery_strategy AS g_recovery_strategy, g.empty_interval_strategy AS g_empty_interval_strategy, g.caching_strategy AS g_caching_strategy, ` +
  `g.threshold_type AS g_threshold_type, g.threshold AS g_threshold, g.range_low AS g_range_low, g.range_high AS g_range_high, g.max_caching_interval AS g_max_caching_interval, ` +
  `g.created_by AS g_created_by, g.updated_by AS g_updated_by, ` +
  `g.created_at AS g_created_at, g.updated_at AS g_updated_at, ` +
  `${scanModeAliasedColumns('gsm', 'gsm_')}`;

const ITEM_JOIN_FROM =
  `FROM ${SOUTH_ITEMS_TABLE} si ` +
  `LEFT JOIN ${SCAN_MODE_TABLE} sm ON si.scan_mode_id = sm.id ` +
  `LEFT JOIN ${GROUP_ITEMS_TABLE} gi ON si.id = gi.item_id ` +
  `LEFT JOIN ${SOUTH_ITEM_GROUPS_TABLE} g ON gi.group_id = g.id ` +
  `LEFT JOIN ${SCAN_MODE_TABLE} gsm ON g.scan_mode_id = gsm.id`;

/** The columns of an item written when it is created or updated, in the order of `toItemColumnValues` */
const ITEM_COLUMNS = [
  'name',
  'description',
  'enabled',
  'scan_mode_id',
  'settings',
  'max_read_interval',
  'read_delay',
  'start_time_offset',
  'end_time_offset',
  'recovery_strategy',
  'empty_interval_strategy',
  'caching_strategy',
  'threshold_type',
  'threshold',
  'range_low',
  'range_high',
  'max_caching_interval'
] as const;

const INSERT_ITEM_QUERY =
  `INSERT INTO ${SOUTH_ITEMS_TABLE} (id, connector_id, ${ITEM_COLUMNS.join(', ')}, created_by, updated_by, created_at, updated_at) ` +
  `VALUES (?, ?, ${ITEM_COLUMNS.map(() => '?').join(', ')}, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));`;

const UPDATE_ITEM_QUERY =
  `UPDATE ${SOUTH_ITEMS_TABLE} SET ${ITEM_COLUMNS.map(column => `${column} = ?`).join(', ')}, ` +
  `updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?;`;

/**
 * The values of the columns of an item, in the order of `ITEM_COLUMNS`. An item of a group reads its data with the settings
 * of the group (its history settings and its caching strategy): its own are not kept, and its scan mode is the one of the
 * group (see `alignGroupItemScanModes`).
 */
function toItemColumnValues(item: SouthConnectorItemEntity<SouthItemSettings>): Array<string | number | null> {
  const ownSetting = <T>(value: T | null | undefined): T | null => (item.group ? null : (value ?? null));
  return [
    item.name,
    item.description ?? null,
    +item.enabled,
    item.scanMode?.id ?? null,
    JSON.stringify(item.settings),
    ownSetting(item.maxReadInterval),
    ownSetting(item.readDelay),
    ownSetting(item.startTimeOffset),
    ownSetting(item.endTimeOffset),
    ownSetting(item.recoveryStrategy),
    ownSetting(item.emptyIntervalStrategy),
    ownSetting(item.cachingStrategy),
    ownSetting(item.thresholdType),
    item.threshold ?? null,
    item.rangeLow ?? null,
    item.rangeHigh ?? null,
    ownSetting(item.maxCachingInterval)
  ];
}

export default class SouthConnectorRepository {
  private groupRepository: SouthItemGroupRepository;
  private configurationWorkflowRepository: ConfigurationWorkflowRepository;

  private readonly database: Database;
  private readonly auditService: AuditService;

  constructor(database: Database, auditService: AuditService) {
    this.database = database;
    this.auditService = auditService;
    this.groupRepository = new SouthItemGroupRepository(database, auditService);
    this.configurationWorkflowRepository = new ConfigurationWorkflowRepository(database, auditService);
  }

  findAllSouth(): Array<SouthConnectorListEntity> {
    const query =
      `SELECT s.id, s.name, s.type, s.description, s.enabled, s.created_by, s.updated_by, s.created_at, s.updated_at, ` +
      `(SELECT COUNT(*) FROM ${SOUTH_ITEMS_TABLE} i WHERE i.connector_id = s.id) AS item_count, ` +
      `(SELECT COUNT(*) FROM ${SOUTH_ITEMS_TABLE} i WHERE i.connector_id = s.id AND i.enabled = 1) AS enabled_item_count ` +
      `FROM ${SOUTH_CONNECTORS_TABLE} s;`;
    return this.database
      .prepare(query)
      .all()
      .map(result => {
        const row = result as Record<string, string | number>;
        return {
          ...toSouthConnectorLight(row as Record<string, string>),
          itemCount: row.item_count as number,
          enabledItemCount: row.enabled_item_count as number
        };
      });
  }

  /**
   * Returns every south connector fully hydrated (settings, items, groups) in one call — for a
   * bulk read (e.g. config export) that would otherwise re-fetch each connector's base row one at a
   * time via `findSouthById`, mirroring `NorthConnectorRepository.findAllNorthFull`. Each
   * connector's items/groups are still fetched per-row inside `toSouthConnector` (same as north
   * still fetches transformers per-row) — only the redundant base-row re-fetch is eliminated here.
   */
  findAllSouthFull(): Array<SouthConnectorEntity<SouthSettings, SouthItemSettings>> {
    const query = `SELECT id, name, type, description, enabled, settings, created_by, updated_by, created_at, updated_at FROM ${SOUTH_CONNECTORS_TABLE};`;
    return this.database
      .prepare(query)
      .all()
      .map(result => this.toSouthConnector(result as Record<string, string | number>));
  }

  /** The settings of a South connector, without loading its items: null when there is no such connector */
  findSouthSettings(id: string): SouthSettings | null {
    const result = this.database
      .prepare<[string], { settings: string }>(`SELECT settings FROM ${SOUTH_CONNECTORS_TABLE} WHERE id = ?;`)
      .get(id);
    return result ? (JSON.parse(result.settings) as SouthSettings) : null;
  }

  findSouthById(id: string): SouthConnectorEntity<SouthSettings, SouthItemSettings> | null {
    const query = `
        SELECT id, name, type, description, enabled, settings, created_by, updated_by, created_at, updated_at
        FROM ${SOUTH_CONNECTORS_TABLE}
        WHERE id = ?;`;

    const result = this.database.prepare(query).get(id);
    if (!result) {
      return null;
    }
    return this.toSouthConnector(result as Record<string, string | number>);
  }

  /**
   * Inserts or updates a south connector. Whether a given `south.id` is treated as "create" or
   * "update" is decided by whether a row for that id already exists — not merely by whether `id` is
   * set — so a caller (e.g. config import) can preserve a specific id for a brand-new row instead of
   * always getting a freshly generated one. Every normal caller only ever passes either no id (new
   * connector from the UI) or the id of a connector it just read back from this repository, so this
   * is not a behavior change for them.
   */
  /**
   * @param configurationWorkflows - when set, the connector's workflows are synced to it in the same
   * transaction (see `ConfigurationWorkflowRepository.syncForSouth`); left untouched when undefined.
   */
  saveSouth(
    south: SouthConnectorEntity<SouthSettings, SouthItemSettings>,
    isNewConnector: boolean,
    configurationWorkflows?: Array<ConfigurationWorkflowSouthCommand>
  ): void {
    const beforeConnector = isNewConnector ? null : this.findSouthById(south.id);
    if (!isNewConnector && !beforeConnector) {
      // The caller believes this is an update of an existing connector, but a fresh check right
      // before writing shows it's gone — most likely deleted by another request during this
      // request's own (awaited) validation. Failing loudly here is the only thing standing between
      // that race and silently resurrecting a deleted connector: `isNewConnector` used to be inferred
      // from this same existence check, which made "doesn't exist" indistinguishable from "is
      // legitimately new" and took the CREATE branch below instead.
      throw new NotFoundError(`South connector "${south.id}" not found`);
    }
    const beforeItemsById = beforeConnector
      ? new Map(this.findAllItemsForSouth(south.id).map(i => [i.id, i]))
      : new Map<string, SouthConnectorItemEntity<SouthItemSettings>>();
    const transaction = this.database.transaction(() => {
      if (isNewConnector) {
        if (!south.id) {
          south.id = generateRandomId(6);
        }
        const insertQuery = `INSERT INTO ${SOUTH_CONNECTORS_TABLE} (id, name, type, description, enabled, settings, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));`;
        this.database
          .prepare(insertQuery)
          .run(
            south.id,
            south.name,
            south.type,
            south.description,
            +south.enabled,
            JSON.stringify(south.settings),
            south.createdBy,
            south.updatedBy
          );
      } else {
        const query = `UPDATE ${SOUTH_CONNECTORS_TABLE} SET name = ?, description = ?, enabled = ?, settings = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?;`;
        this.database
          .prepare(query)
          .run(south.name, south.description, +south.enabled, JSON.stringify(south.settings), south.updatedBy, south.id);
      }

      // Captured before any create/update below, so a group whose id was just preserved into a
      // freshly created row (import case, see below) is correctly excluded from the "update
      // existing" pass that follows.
      const existingGroupIds = new Set(this.findGroupBySouthId(south.id).map(group => group.id));

      // A group is "to create" if it has no id yet (brand-new from the UI, which always mints a
      // `temp_`-prefixed id client-side for a not-yet-persisted group), or if it carries an id that
      // does not correspond to any existing row — the latter is how config import preserves a
      // group's original id across a wipe+recreate instead of always minting a new one.
      const groupsToCreate = south.groups.filter(group => !group.id || group.id.startsWith('temp_') || !existingGroupIds.has(group.id));
      for (const groupToCreate of groupsToCreate) {
        const preservedId = groupToCreate.id && !groupToCreate.id.startsWith('temp_') ? groupToCreate.id : undefined;
        const newGroup = this.groupRepository.create(
          {
            name: groupToCreate.name,
            southId: south.id,
            scanMode: groupToCreate.scanMode,
            startTimeOffset: groupToCreate.startTimeOffset,
            endTimeOffset: groupToCreate.endTimeOffset,
            maxReadInterval: groupToCreate.maxReadInterval,
            readDelay: groupToCreate.readDelay,
            recoveryStrategy: groupToCreate.recoveryStrategy,
            emptyIntervalStrategy: groupToCreate.emptyIntervalStrategy,
            cachingStrategy: groupToCreate.cachingStrategy,
            thresholdType: groupToCreate.thresholdType,
            threshold: groupToCreate.threshold,
            rangeLow: groupToCreate.rangeLow,
            rangeHigh: groupToCreate.rangeHigh,
            maxCachingInterval: groupToCreate.maxCachingInterval
          },
          south.updatedBy,
          preservedId
        );
        for (const item of south.items) {
          if (item.group?.id === groupToCreate.id) {
            item.group.id = newGroup.id;
          }
        }
        // A workflow can map the items it creates to a group created in this same save (a constant groupId)
        for (const workflow of configurationWorkflows ?? []) {
          if (workflow.itemFieldMapping?.groupId === groupToCreate.id) {
            workflow.itemFieldMapping.groupId = newGroup.id;
          }
        }
        south.groups[south.groups.findIndex(group => group.id === groupToCreate.id)] = newGroup;
      }

      // Update existing groups (name, scan mode, history settings may have changed via the connector edit form)
      for (const group of south.groups.filter(g => g.id && existingGroupIds.has(g.id))) {
        this.groupRepository.update(
          group.id,
          {
            name: group.name,
            scanMode: group.scanMode,
            startTimeOffset: group.startTimeOffset,
            endTimeOffset: group.endTimeOffset,
            maxReadInterval: group.maxReadInterval,
            readDelay: group.readDelay,
            recoveryStrategy: group.recoveryStrategy,
            emptyIntervalStrategy: group.emptyIntervalStrategy,
            cachingStrategy: group.cachingStrategy,
            thresholdType: group.thresholdType,
            threshold: group.threshold,
            rangeLow: group.rangeLow,
            rangeHigh: group.rangeHigh,
            maxCachingInterval: group.maxCachingInterval
          },
          south.updatedBy
        );
      }

      if (south.items.length > 0) {
        this.database
          .prepare(
            `DELETE FROM ${NORTH_TRANSFORMERS_ITEMS_TABLE}
                     WHERE id IN (
                       SELECT id FROM ${NORTH_TRANSFORMERS_TABLE} WHERE source_south_south_id = ?
                     ) AND item_id NOT IN (${south.items
                       .filter(item => item.id)
                       .map(() => '?')
                       .join(', ')});`
          )
          .run(
            south.id,
            south.items.filter(item => item.id).map(item => item.id)
          );

        this.database
          .prepare(
            `DELETE FROM ${SOUTH_ITEMS_TABLE} WHERE connector_id = ? AND id NOT IN (${south.items
              .filter(item => item.id)
              .map(() => '?')
              .join(', ')});`
          )
          .run(
            south.id,
            south.items.filter(item => item.id).map(item => item.id)
          );

        const incomingItemIds = new Set(south.items.filter(item => item.id).map(item => item.id));
        for (const [removedItemId, removedItem] of beforeItemsById) {
          if (!incomingItemIds.has(removedItemId)) {
            this.auditService.record(
              'south_item',
              removedItemId,
              'DELETE',
              this.redactItem(removedItem, south.type),
              null,
              south.updatedBy
            );
          }
        }

        const insert = this.database.prepare(INSERT_ITEM_QUERY);
        const update = this.database.prepare(UPDATE_ITEM_QUERY);
        const insertGroup = this.database.prepare(`INSERT INTO ${GROUP_ITEMS_TABLE} (group_id, item_id) VALUES (?, ?);`);
        const deleteGroups = this.database.prepare(`DELETE FROM ${GROUP_ITEMS_TABLE} WHERE item_id = ?;`);
        const existingItemsById = new Map(
          this.database
            .prepare<[string], Record<string, string | number | null>>(
              `SELECT id, ${ITEM_COLUMNS.join(', ')} FROM ${SOUTH_ITEMS_TABLE} WHERE connector_id = ?;`
            )
            .all(south.id)
            .map(row => [row.id as string, row])
        );

        for (const item of south.items) {
          const isNew = !item.id || !existingItemsById.has(item.id);
          if (!item.id) {
            item.id = generateRandomId(6);
          }
          const values = toItemColumnValues(item);
          let hasChanged = true;
          if (isNew) {
            insert.run(item.id, south.id, ...values, item.createdBy, item.updatedBy);
          } else {
            const existing = existingItemsById.get(item.id)!;
            const groupChanged = (beforeItemsById.get(item.id)?.group?.id ?? null) !== (item.group?.id ?? null);
            hasChanged = groupChanged || ITEM_COLUMNS.some((column, index) => existing[column] !== values[index]);
            if (hasChanged) {
              update.run(...values, item.updatedBy, item.id);
            }
          }
          deleteGroups.run(item.id);
          if (item.group) {
            insertGroup.run(item.group.id, item.id);
          }
          if (!hasChanged) continue;

          // recorded once the item is in its group, with the scan mode of the group
          this.alignGroupItemScanModes(south.id, item.id);
          this.auditService.record(
            'south_item',
            item.id,
            isNew ? 'CREATE' : 'UPDATE',
            ...redactAuditSnapshots(isNew ? null : (beforeItemsById.get(item.id) ?? null), this.findItemById(south.id, item.id), entity =>
              this.redactItem(entity, south.type)
            ),
            item.updatedBy
          );
        }
      } else {
        this.database
          .prepare(
            `DELETE FROM ${NORTH_TRANSFORMERS_ITEMS_TABLE}
                     WHERE id IN (
                       SELECT id FROM ${NORTH_TRANSFORMERS_TABLE} WHERE source_south_south_id = ?
                     );`
          )
          .run(south.id);
        this.database.prepare(`DELETE FROM ${SOUTH_ITEMS_TABLE} WHERE connector_id = ?;`).run(south.id);
        for (const [removedItemId, removedItem] of beforeItemsById) {
          this.auditService.record('south_item', removedItemId, 'DELETE', this.redactItem(removedItem, south.type), null, south.updatedBy);
        }
      }

      const existingGroups = this.findGroupBySouthId(south.id);
      if (south.groups.length > 0) {
        const incomingGroupIds = new Set(south.groups.filter(group => group.id).map(group => group.id));
        const removedGroupIds = existingGroups.filter(group => !incomingGroupIds.has(group.id)).map(group => group.id);
        for (const removedGroupId of removedGroupIds) {
          this.groupRepository.delete(removedGroupId, south.updatedBy);
        }
      } else {
        for (const existingGroup of existingGroups) {
          this.groupRepository.delete(existingGroup.id, south.updatedBy);
        }
      }

      if (configurationWorkflows) {
        this.configurationWorkflowRepository.syncForSouth(south.id, configurationWorkflows, south.updatedBy);
      }

      const afterConnector = this.findSouthById(south.id);
      this.auditService.record(
        'south_connector',
        south.id,
        isNewConnector ? 'CREATE' : 'UPDATE',
        ...redactAuditSnapshots(beforeConnector, afterConnector, connector => this.redactConnector(connector)),
        south.updatedBy
      );
    });
    transaction();
  }

  /**
   * Selects the entry of the certificate store trusting the server of the connector in its settings (see
   * `toTrustedEntrySettings`): a user trusting the identity its server presented
   */
  trustCertificate(id: string, values: Record<string, string>, updatedBy: string, settingsKey?: string): void {
    const before = this.findSouthById(id);
    if (!before) {
      throw new NotFoundError(`South connector "${id}" not found`);
    }
    const { expression, parameters } = toTrustSettingsUpdate('settings', settingsKey, values);
    const transaction = this.database.transaction(() => {
      this.database
        .prepare(
          `UPDATE ${SOUTH_CONNECTORS_TABLE} SET settings = ${expression}, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?;`
        )
        .run(...parameters, updatedBy, id);

      this.auditService.record(
        'south_connector',
        id,
        'UPDATE',
        ...redactAuditSnapshots(before, this.findSouthById(id), connector => this.redactConnector(connector)),
        updatedBy
      );
    });
    transaction();
  }

  start(id: string, updatedBy: string): void {
    this.updateEnabled(id, true, updatedBy);
  }

  stop(id: string, updatedBy: string): void {
    this.updateEnabled(id, false, updatedBy);
  }

  private updateEnabled(id: string, enabled: boolean, updatedBy: string): void {
    const before = this.findSouthById(id);
    if (!before || before.enabled === enabled) {
      return;
    }
    const transaction = this.database.transaction(() => {
      this.database
        .prepare(
          `UPDATE ${SOUTH_CONNECTORS_TABLE} SET enabled = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?;`
        )
        .run(+enabled, updatedBy, id);

      this.auditService.record(
        'south_connector',
        id,
        'UPDATE',
        ...redactAuditSnapshots(before, this.findSouthById(id), connector => this.redactConnector(connector)),
        updatedBy
      );
    });
    transaction();
  }

  deleteSouth(id: string, deletedBy: string): void {
    const before = this.findSouthById(id);
    const transaction = this.database.transaction(() => {
      this.database.prepare(`DELETE FROM ${SOUTH_ITEMS_TABLE} WHERE connector_id = ?;`).run(id);
      this.database.prepare(`DELETE FROM ${NORTH_TRANSFORMERS_TABLE} WHERE source_south_south_id = ?;`).run(id);
      this.database.prepare(`DELETE FROM ${SOUTH_CONNECTORS_TABLE} WHERE id = ?;`).run(id);
      // the security warnings the users ignore for this connector (see `IgnoredWarning`)
      this.database.prepare(`DELETE FROM ${USER_IGNORED_WARNINGS_TABLE} WHERE reference = ?;`).run(id);
      if (before) {
        for (const item of before.items) {
          this.auditService.record('south_item', item.id, 'DELETE', this.redactItem(item, before.type), null, deletedBy);
        }
        for (const group of before.groups) {
          this.auditService.record('south_item_group', group.id, 'DELETE', group as unknown as Record<string, unknown>, null, deletedBy);
        }
        this.auditService.record('south_connector', id, 'DELETE', this.redactConnector(before), null, deletedBy);
      }
    });
    transaction();
  }

  /**
   * Deletes a south item group. Its items keep reading their data as they did: they take the scan mode, history settings
   * (when the connector has a history) and caching settings of the group as their own.
   */
  deleteGroupAndUpdateItems(southId: string, group: SouthItemGroupEntity, applyHistorySettings: boolean, deletedBy: string): void {
    const items = this.findAllItemsForSouth(southId).filter(item => item.group?.id === group.id);
    const transaction = this.database.transaction(() => {
      for (const item of items) {
        this.leaveGroup(southId, item, applyHistorySettings);
      }
      this.groupRepository.delete(group.id, deletedBy);
    });
    transaction();
  }

  /**
   * Moves items into a group, where they read their data with its settings, or out of their group (`group` null), taking
   * its settings as their own so that they keep reading their data as they did.
   */
  moveItemsToGroup(
    southId: string,
    itemIds: Array<string>,
    group: SouthItemGroupEntityLight | null,
    applyHistorySettings: boolean,
    updatedBy: string
  ): void {
    const transaction = this.database.transaction(() => {
      for (const itemId of itemIds) {
        const item = this.findItemById(southId, itemId);
        if (!item) {
          throw new NotFoundError(`South item "${itemId}" not found`);
        }
        item.updatedBy = updatedBy;
        if (group) {
          // an item already in the group is left as it is
          if (item.group?.id === group.id) continue;
          item.group = group;
          item.scanMode = group.scanMode;
          this.saveItem(southId, item);
        } else if (item.group) {
          this.leaveGroup(southId, item, applyHistorySettings);
        }
      }
    });
    transaction();
  }

  /** Takes an item out of its group, the item taking the scan mode and settings of the group as its own */
  private leaveGroup(southId: string, item: SouthConnectorItemEntity<SouthItemSettings>, applyHistorySettings: boolean): void {
    const group = item.group!;
    item.scanMode = group.scanMode;
    if (applyHistorySettings) {
      item.startTimeOffset = group.startTimeOffset;
      item.endTimeOffset = group.endTimeOffset;
      item.maxReadInterval = group.maxReadInterval;
      item.readDelay = group.readDelay;
      item.recoveryStrategy = group.recoveryStrategy;
      item.emptyIntervalStrategy = group.emptyIntervalStrategy;
    }
    item.cachingStrategy = group.cachingStrategy;
    item.thresholdType = group.thresholdType;
    item.threshold = item.threshold ?? group.threshold;
    item.rangeLow = item.rangeLow ?? group.rangeLow;
    item.rangeHigh = item.rangeHigh ?? group.rangeHigh;
    item.maxCachingInterval = group.maxCachingInterval;
    item.group = null;
    this.saveItem(southId, item);
  }

  /**
   * Gives the items of a group the scan mode of their group. It is not the one they are scheduled with (the one of the group
   * is), but it stays a real foreign key to `scan_modes`: a stale one would block deleting a scan mode nothing uses.
   */
  private alignGroupItemScanModes(southId: string, itemId?: string): void {
    const groupScanMode = `(SELECT g.scan_mode_id FROM ${GROUP_ITEMS_TABLE} gi JOIN ${SOUTH_ITEM_GROUPS_TABLE} g ON g.id = gi.group_id WHERE gi.item_id = ${SOUTH_ITEMS_TABLE}.id)`;
    const query =
      `UPDATE ${SOUTH_ITEMS_TABLE} SET scan_mode_id = ${groupScanMode} ` +
      `WHERE connector_id = ?${itemId ? ' AND id = ?' : ''} AND id IN (SELECT item_id FROM ${GROUP_ITEMS_TABLE}) ` +
      `AND scan_mode_id IS NOT ${groupScanMode};`;
    const params = itemId ? [southId, itemId] : [southId];
    this.database.prepare(query).run(...params);
  }

  /** The type of a south alone: `findSouthById` reads all its items, too slow to do for each item of a batch */
  findSouthType(southId: string): OIBusSouthType | undefined {
    const result = this.database
      .prepare<[string], { type: OIBusSouthType }>(`SELECT type FROM ${SOUTH_CONNECTORS_TABLE} WHERE id = ?;`)
      .get(southId);
    return result?.type;
  }

  listItems(
    southId: string,
    searchParams: Omit<SouthConnectorItemSearchParam, 'page'>
  ): Array<SouthConnectorItemEntity<SouthItemSettings>> {
    let whereClause = `WHERE si.connector_id = ?`;
    const queryParams = [southId];

    if (searchParams.scanModeId) {
      queryParams.push(searchParams.scanModeId);
      whereClause += ` AND si.scan_mode_id = ?`;
    }
    if (searchParams.enabled !== undefined) {
      queryParams.push(`${+searchParams.enabled}`);
      whereClause += ` AND si.enabled = ?`;
    }
    if (searchParams.name) {
      queryParams.push(searchParams.name);
      whereClause += ` AND si.name like '%' || ? || '%'`;
    }
    const query = `${ITEM_JOIN_SELECT} ${ITEM_JOIN_FROM} ${whereClause};`;

    return this.database
      .prepare(query)
      .all(...queryParams)
      .map(result => toItemEntityFromJoinedRow(result as Record<string, string | number | null>));
  }

  searchItems(southId: string, searchParams: SouthConnectorItemSearchParam): Page<SouthConnectorItemEntity<SouthItemSettings>> {
    let whereClause = `WHERE si.connector_id = ?`;
    let countWhereClause = `WHERE connector_id = ?`;
    const queryParams = [southId];

    const page = searchParams.page;

    if (searchParams.scanModeId) {
      queryParams.push(searchParams.scanModeId);
      whereClause += ` AND si.scan_mode_id = ?`;
      countWhereClause += ` AND scan_mode_id = ?`;
    }
    if (searchParams.enabled !== undefined) {
      queryParams.push(`${+searchParams.enabled}`);
      whereClause += ` AND si.enabled = ?`;
      countWhereClause += ` AND enabled = ?`;
    }
    if (searchParams.name) {
      queryParams.push(searchParams.name);
      whereClause += ` AND si.name like '%' || ? || '%'`;
      countWhereClause += ` AND name like '%' || ? || '%'`;
    }
    const query = `${ITEM_JOIN_SELECT} ${ITEM_JOIN_FROM} ${whereClause} LIMIT ${PAGE_SIZE} OFFSET ${PAGE_SIZE * page};`;
    const results = this.database
      .prepare(query)
      .all(...queryParams)
      .map(result => toItemEntityFromJoinedRow(result as Record<string, string | number | null>));
    const totalElements = (
      this.database.prepare(`SELECT COUNT(*) as count FROM ${SOUTH_ITEMS_TABLE} ${countWhereClause}`).get(...queryParams) as {
        count: number;
      }
    ).count;
    const totalPages = Math.ceil(totalElements / PAGE_SIZE);

    return {
      content: results,
      size: PAGE_SIZE,
      number: page,
      totalElements,
      totalPages
    };
  }

  findAllItemsForSouth(southId: string): Array<SouthConnectorItemEntity<SouthItemSettings>> {
    const query = `${ITEM_JOIN_SELECT} ${ITEM_JOIN_FROM} WHERE si.connector_id = ?;`;
    return this.database
      .prepare(query)
      .all(southId)
      .map(result => toItemEntityFromJoinedRow(result as Record<string, string | number | null>));
  }

  findItemById(southConnectorId: string, itemId: string): SouthConnectorItemEntity<SouthItemSettings> | null {
    const query = `${ITEM_JOIN_SELECT} ${ITEM_JOIN_FROM} WHERE si.id = ? AND si.connector_id = ?;`;
    const result = this.database.prepare(query).get(itemId, southConnectorId);
    if (!result) return null;
    return toItemEntityFromJoinedRow(result as Record<string, string | number | null>);
  }

  saveItem(southConnectorId: string, southItem: SouthConnectorItemEntity<SouthItemSettings>): void {
    const wasNew = !southItem.id;
    const before = wasNew ? null : this.findItemById(southConnectorId, southItem.id);
    const southType = this.findSouthType(southConnectorId);
    if (!southItem.id) {
      southItem.id = generateRandomId(6);
      this.database
        .prepare(INSERT_ITEM_QUERY)
        .run(southItem.id, southConnectorId, ...toItemColumnValues(southItem), southItem.createdBy, southItem.updatedBy);
    } else {
      this.database.prepare(UPDATE_ITEM_QUERY).run(...toItemColumnValues(southItem), southItem.updatedBy, southItem.id);
    }

    this.database.prepare(`DELETE FROM ${GROUP_ITEMS_TABLE} WHERE item_id = ?;`).run(southItem.id);
    if (southItem.group) {
      const insertGroup = this.database.prepare(`INSERT INTO ${GROUP_ITEMS_TABLE} (group_id, item_id) VALUES (?, ?);`);
      insertGroup.run(southItem.group.id, southItem.id);
    }
    this.alignGroupItemScanModes(southConnectorId, southItem.id);

    const after = this.findItemById(southConnectorId, southItem.id);
    this.auditService.record(
      'south_item',
      southItem.id,
      wasNew ? 'CREATE' : 'UPDATE',
      ...redactAuditSnapshots(before, after, entity => this.redactAuditItem(entity, southType)),
      southItem.updatedBy
    );
  }

  saveAllItems(
    southConnectorId: string,
    southItems: Array<SouthConnectorItemEntity<SouthItemSettings>>,
    deleteItemsNotPresent: boolean,
    deletedBy: string
  ): void {
    const transaction = this.database.transaction(() => {
      if (deleteItemsNotPresent) {
        this.deleteAllItemsBySouth(southConnectorId, deletedBy);
      }
      for (const item of southItems) {
        this.saveItem(southConnectorId, item);
      }
    });
    transaction();
  }

  deleteItem(southId: string, id: string, deletedBy: string): void {
    const before = this.findItemById(southId, id);
    const southType = this.findSouthType(southId);
    const transaction = this.database.transaction(() => {
      this.database
        .prepare(
          `DELETE FROM ${NORTH_TRANSFORMERS_ITEMS_TABLE}
                     WHERE id IN (
                       SELECT id FROM ${NORTH_TRANSFORMERS_TABLE} WHERE source_south_south_id = ?
                     ) AND item_id = ?;`
        )
        .run(southId, id);
      this.database.prepare(`DELETE FROM ${SOUTH_ITEMS_TABLE} WHERE connector_id = ? AND id = ?;`).run(southId, id);
      if (before) {
        this.auditService.record(
          'south_item',
          id,
          'DELETE',
          southType ? this.redactItem(before, southType) : (before as unknown as Record<string, unknown>),
          null,
          deletedBy
        );
      }
    });
    transaction();
  }

  deleteAllItemsBySouth(southId: string, deletedBy: string): void {
    const beforeItems = this.findAllItemsForSouth(southId);
    const southType = this.findSouthType(southId);
    const transaction = this.database.transaction(() => {
      this.database
        .prepare(
          `DELETE FROM ${NORTH_TRANSFORMERS_ITEMS_TABLE}
         WHERE id IN (
           SELECT id FROM ${NORTH_TRANSFORMERS_TABLE} WHERE source_south_south_id = ?
         );`
        )
        .run(southId);
      this.database.prepare(`DELETE FROM ${SOUTH_ITEMS_TABLE} WHERE connector_id = ?;`).run(southId);
      for (const item of beforeItems) {
        this.auditService.record(
          'south_item',
          item.id,
          'DELETE',
          southType ? this.redactItem(item, southType) : (item as unknown as Record<string, unknown>),
          null,
          deletedBy
        );
      }
    });
    transaction();
  }

  // Both clear disabled_reason: whatever workflow-diagnosed reason an item may have carried, a
  // person's own manual enable/disable is not that — see disableItemWithReason() below for the one
  // that sets it.
  enableItem(southConnectorId: string, itemId: string, updatedBy: string): void {
    this.setItemEnabled(southConnectorId, itemId, true, updatedBy);
  }

  disableItem(southConnectorId: string, itemId: string, updatedBy: string): void {
    this.setItemEnabled(southConnectorId, itemId, false, updatedBy);
  }

  private setItemEnabled(southConnectorId: string, itemId: string, enabled: boolean, updatedBy: string): void {
    const before = this.findItemById(southConnectorId, itemId);
    if (!before || (before.enabled === enabled && !before.disabledReason)) return;
    const southType = this.findSouthType(southConnectorId);
    const transaction = this.database.transaction(() => {
      this.database
        .prepare(
          `UPDATE ${SOUTH_ITEMS_TABLE} SET enabled = ?, disabled_reason = NULL, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?;`
        )
        .run(+enabled, updatedBy, itemId);
      this.auditService.record(
        'south_item',
        itemId,
        'UPDATE',
        ...redactAuditSnapshots(before, this.findItemById(southConnectorId, itemId), entity => this.redactAuditItem(entity, southType)),
        updatedBy
      );
    });
    transaction();
  }

  /**
   * Claims ownership of an item for a self-scoping Configuration Workflow, right after the workflow
   * creates it — the only way `created_by_workflow_id` is ever set (never part of the normal item
   * create/update path).
   */
  claimItemForWorkflow(southConnectorId: string, itemId: string, workflowId: string, updatedBy: string): void {
    const southType = this.findSouthType(southConnectorId);
    const before = this.findItemById(southConnectorId, itemId);
    this.database
      .prepare(
        `UPDATE ${SOUTH_ITEMS_TABLE} SET created_by_workflow_id = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?;`
      )
      .run(workflowId, updatedBy, itemId);
    const after = this.findItemById(southConnectorId, itemId);
    this.auditService.record(
      'south_item',
      itemId,
      'UPDATE',
      ...redactAuditSnapshots(before, after, entity => this.redactAuditItem(entity, southType)),
      updatedBy
    );
  }

  /**
   * Restores a workflow's ownership of an item (and the reason it auto-disabled it, if any) exactly as
   * exported, when a config import recreates both. Unlike `claimItemForWorkflow`, it is not audited on
   * its own: it only completes the item the same import just created (and audited).
   */
  restoreItemWorkflowOwnership(itemId: string, workflowId: string, disabledReason: string | null): void {
    this.database
      .prepare(`UPDATE ${SOUTH_ITEMS_TABLE} SET created_by_workflow_id = ?, disabled_reason = ? WHERE id = ?;`)
      .run(workflowId, disabledReason, itemId);
  }

  /**
   * Auto-disables an item because a Configuration Workflow's discovery no longer finds the entry it
   * corresponds to — distinct from a person's manual disableItem(), which leaves disabled_reason null
   * so the two are never confused.
   */
  disableItemWithReason(southConnectorId: string, itemId: string, reason: string, updatedBy: string): void {
    const southType = this.findSouthType(southConnectorId);
    const before = this.findItemById(southConnectorId, itemId);
    this.database
      .prepare(
        `UPDATE ${SOUTH_ITEMS_TABLE} SET enabled = 0, disabled_reason = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?;`
      )
      .run(reason, updatedBy, itemId);
    const after = this.findItemById(southConnectorId, itemId);
    this.auditService.record(
      'south_item',
      itemId,
      'UPDATE',
      ...redactAuditSnapshots(before, after, entity => this.redactAuditItem(entity, southType)),
      updatedBy
    );
  }

  findScanModeForSouth(scanModeId: string): ScanMode {
    const query = `SELECT ${scanModeColumns()} FROM ${SCAN_MODE_TABLE} WHERE id = ?;`;
    const result = this.database.prepare(query).get(scanModeId) as Record<string, string>;
    return toScanMode(result);
  }

  findGroupBySouthId(southId: string): Array<SouthItemGroupEntityLight> {
    const query =
      `SELECT g.id, g.created_at, g.updated_at, g.created_by, g.updated_by, g.name, ` +
      `g.scan_mode_id, g.start_time_offset, g.end_time_offset, g.max_read_interval, g.read_delay, g.recovery_strategy, g.empty_interval_strategy, g.caching_strategy, ` +
      `g.threshold_type, g.threshold, g.range_low, g.range_high, g.max_caching_interval, ` +
      `${scanModeAliasedColumns('s', 'sm_')} ` +
      `FROM ${SOUTH_ITEM_GROUPS_TABLE} g JOIN ${SCAN_MODE_TABLE} s ON g.scan_mode_id = s.id WHERE g.south_id = ? ORDER BY g.name;`;
    return this.database
      .prepare<[string], Record<string, string | number>>(query)
      .all(southId)
      .map(result => toSouthItemGroupLight(result));
  }

  /**
   * Returns a shallow copy of the south connector with its settings' secret fields redacted, using the
   * same manifest-driven filtering applied before exposing the connector to the frontend (see
   * toSouthConnectorDTO in south-connector-dto.utils.ts), so real secrets never end up persisted in the
   * audit trail.
   */
  private redactConnector(entity: SouthConnectorEntity<SouthSettings, SouthItemSettings> | null): Record<string, unknown> | null {
    if (!entity) return null;
    const manifest = southManifestList.find(element => element.id === entity.type);
    if (!manifest) return entity as unknown as Record<string, unknown>;
    return { ...entity, settings: encryptionService.filterSecrets(entity.settings, manifest.settings) };
  }

  /**
   * Returns a shallow copy of the south item with its settings' secret fields redacted, using the
   * same item-level manifest lookup as toSouthConnectorItemDTO in south-connector-dto.utils.ts.
   */
  private redactAuditItem(
    entity: SouthConnectorItemEntity<SouthItemSettings>,
    southType: string | undefined
  ): Record<string, unknown> | null {
    return southType ? this.redactItem(entity, southType) : (entity as unknown as Record<string, unknown>);
  }

  private redactItem(entity: SouthConnectorItemEntity<SouthItemSettings> | null, southType: string): Record<string, unknown> | null {
    if (!entity) return null;
    const manifest = southManifestList.find(element => element.id === southType);
    if (!manifest) return entity as unknown as Record<string, unknown>;
    const itemSettingsManifest = manifest.items.rootAttribute.attributes.find(attribute => attribute.key === 'settings') as
      OIBusObjectAttribute | undefined;
    if (!itemSettingsManifest) return entity as unknown as Record<string, unknown>;
    return { ...entity, settings: encryptionService.filterSecrets(entity.settings, itemSettingsManifest) };
  }

  private toSouthConnector(result: Record<string, string | number>): SouthConnectorEntity<SouthSettings, SouthItemSettings> {
    return {
      id: result.id as string,
      name: result.name as string,
      type: result.type as OIBusSouthType,
      description: result.description as string,
      enabled: Boolean(result.enabled),
      settings: JSON.parse(result.settings as string) as SouthSettings,
      items: this.findAllItemsForSouth(result.id as string),
      groups: this.findGroupBySouthId(result.id as string),
      createdBy: result.created_by as string,
      updatedBy: result.updated_by as string,
      createdAt: result.created_at as string,
      updatedAt: result.updated_at as string
    };
  }
}

/**
 * Converts a pre-joined query row (from ITEM_JOIN_SELECT + ITEM_JOIN_FROM) to a SouthConnectorItemEntity.
 * This is the single-trip replacement for the old N+1 toSouthConnectorItemEntity approach.
 */
export function toItemEntityFromJoinedRow(row: Record<string, string | number | null>): SouthConnectorItemEntity<SouthItemSettings> {
  const scanMode: ScanMode | null = row.sm_id ? toScanModeFromPrefixedRow(row, 'sm_') : null;

  const group: SouthItemGroupEntityLight | null = row.g_id
    ? {
        id: row.g_id as string,
        name: row.g_name as string,
        scanMode: toScanModeFromPrefixedRow(row, 'gsm_'),
        startTimeOffset: row.g_start_time_offset !== null && row.g_start_time_offset !== undefined ? Number(row.g_start_time_offset) : null,
        endTimeOffset: row.g_end_time_offset !== null && row.g_end_time_offset !== undefined ? Number(row.g_end_time_offset) : null,
        maxReadInterval: row.g_max_read_interval !== null && row.g_max_read_interval !== undefined ? Number(row.g_max_read_interval) : null,
        readDelay: row.g_read_delay !== null && row.g_read_delay !== undefined ? Number(row.g_read_delay) : null,
        recoveryStrategy: (row.g_recovery_strategy as SouthHistoryRecoveryStrategy) || null,
        emptyIntervalStrategy: (row.g_empty_interval_strategy as SouthHistoryEmptyIntervalStrategy) || null,
        cachingStrategy: (row.g_caching_strategy as SouthCachingStrategy) || null,
        thresholdType: (row.g_threshold_type as SouthCachingThresholdType) || null,
        threshold: nullableNumber(row.g_threshold),
        rangeLow: nullableNumber(row.g_range_low),
        rangeHigh: nullableNumber(row.g_range_high),
        maxCachingInterval: nullableNumber(row.g_max_caching_interval),
        createdBy: row.g_created_by as string,
        updatedBy: row.g_updated_by as string,
        createdAt: row.g_created_at as string,
        updatedAt: row.g_updated_at as string
      }
    : null;

  return {
    id: row.id as string,
    name: row.name as string,
    description: (row.description as string | null) ?? null,
    enabled: Boolean(row.enabled),
    scanMode,
    settings: JSON.parse(row.settings as string) as SouthItemSettings,
    group,
    maxReadInterval: row.max_read_interval !== null && row.max_read_interval !== undefined ? Number(row.max_read_interval) : null,
    readDelay: row.read_delay !== null && row.read_delay !== undefined ? Number(row.read_delay) : null,
    startTimeOffset: row.start_time_offset !== null && row.start_time_offset !== undefined ? Number(row.start_time_offset) : null,
    endTimeOffset: row.end_time_offset !== null && row.end_time_offset !== undefined ? Number(row.end_time_offset) : null,
    recoveryStrategy: (row.recovery_strategy as SouthHistoryRecoveryStrategy) || null,
    emptyIntervalStrategy: (row.empty_interval_strategy as SouthHistoryEmptyIntervalStrategy) || null,
    cachingStrategy: (row.caching_strategy as SouthCachingStrategy) || null,
    thresholdType: (row.threshold_type as SouthCachingThresholdType) || null,
    threshold: row.threshold !== null && row.threshold !== undefined ? Number(row.threshold) : null,
    rangeLow: row.range_low !== null && row.range_low !== undefined ? Number(row.range_low) : null,
    rangeHigh: row.range_high !== null && row.range_high !== undefined ? Number(row.range_high) : null,
    maxCachingInterval:
      row.max_caching_interval !== null && row.max_caching_interval !== undefined ? Number(row.max_caching_interval) : null,
    createdBy: row.created_by as string,
    updatedBy: row.updated_by as string,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    createdByWorkflowId: (row.created_by_workflow_id as string | null) ?? null,
    disabledReason: (row.disabled_reason as string | null) ?? null
  };
}

export const toSouthConnectorLight = (result: Record<string, string>): SouthConnectorEntityLight => {
  return {
    id: result.id,
    name: result.name,
    type: result.type as OIBusSouthType,
    description: result.description,
    enabled: Boolean(result.enabled),
    createdBy: result.created_by,
    updatedBy: result.updated_by,
    createdAt: result.created_at,
    updatedAt: result.updated_at
  };
};

export const toSouthItemGroupLight = (result: Record<string, string | number>): SouthItemGroupEntityLight => {
  const scanMode: ScanMode = toScanModeFromPrefixedRow(result, 'sm_');
  return {
    id: result.id as string,
    name: result.name as string,
    scanMode,
    startTimeOffset:
      result.start_time_offset !== null && result.start_time_offset !== undefined ? (result.start_time_offset as number) : null,
    endTimeOffset: result.end_time_offset !== null && result.end_time_offset !== undefined ? (result.end_time_offset as number) : null,
    maxReadInterval:
      result.max_read_interval !== null && result.max_read_interval !== undefined ? (result.max_read_interval as number) : null,
    readDelay: (result.read_delay as number) || 0,
    recoveryStrategy: (result.recovery_strategy as SouthHistoryRecoveryStrategy) || null,
    emptyIntervalStrategy: (result.empty_interval_strategy as SouthHistoryEmptyIntervalStrategy) || null,
    cachingStrategy: (result.caching_strategy as SouthCachingStrategy) || null,
    thresholdType: (result.threshold_type as SouthCachingThresholdType) || null,
    threshold: nullableNumber(result.threshold),
    rangeLow: nullableNumber(result.range_low),
    rangeHigh: nullableNumber(result.range_high),
    maxCachingInterval: nullableNumber(result.max_caching_interval),
    createdBy: result.created_by as string,
    updatedBy: result.updated_by as string,
    createdAt: result.created_at as string,
    updatedAt: result.updated_at as string
  };
};

const nullableNumber = (value: string | number | null | undefined): number | null =>
  value !== null && value !== undefined ? Number(value) : null;
