import type { Database } from 'better-sqlite3';

import type {
  SouthCachingStrategy,
  SouthCachingThresholdType,
  SouthHistoryEmptyIntervalStrategy,
  SouthHistoryRecoveryStrategy
} from '../../../shared/model/domain/south-connector.model';

import type { ScanMode } from '../../model/scan-mode.model';
import type { SouthItemGroupCommand, SouthItemGroupEntity } from '../../model/south-connector.model';
import type AuditService from '../../service/audit.service';
import { generateRandomId } from '../../service/utils';
import { scanModeAliasedColumns, toScanModeFromPrefixedRow } from './scan-mode.repository';

const SOUTH_ITEM_GROUPS_TABLE = 'south_item_groups';
const SOUTH_ITEMS_TABLE = 'south_items';
const GROUP_ITEMS_TABLE = 'group_items';
const SCAN_MODE_TABLE = 'scan_modes';

/**
 * Repository used for south item groups
 */
export default class SouthItemGroupRepository {
  private readonly database: Database;
  private readonly auditService: AuditService;

  constructor(database: Database, auditService: AuditService) {
    this.database = database;
    this.auditService = auditService;
  }

  findById(id: string): SouthItemGroupEntity | null {
    const query =
      `SELECT g.id, g.created_at, g.updated_at, g.created_by, g.updated_by, g.name, g.south_id, ` +
      `g.scan_mode_id, g.start_time_offset, g.end_time_offset, g.max_read_interval, g.read_delay, g.recovery_strategy, g.empty_interval_strategy, g.caching_strategy, g.threshold_type, g.threshold, g.range_low, g.range_high, g.max_caching_interval, ` +
      `${scanModeAliasedColumns('s', 'sm_')} ` +
      `FROM ${SOUTH_ITEM_GROUPS_TABLE} g JOIN ${SCAN_MODE_TABLE} s ON g.scan_mode_id = s.id WHERE g.id = ?;`;
    const result = this.database.prepare<[string], Record<string, string | number> | undefined>(query).get(id);
    return result ? toSouthItemGroup(result, this.findAllItemsForGroup(result.id as string)) : null;
  }

  findBySouthId(southId: string): Array<SouthItemGroupEntity> {
    const query =
      `SELECT g.id, g.created_at, g.updated_at, g.created_by, g.updated_by, g.name, g.south_id, ` +
      `g.scan_mode_id, g.start_time_offset, g.end_time_offset, g.max_read_interval, g.read_delay, g.recovery_strategy, g.empty_interval_strategy, g.caching_strategy, g.threshold_type, g.threshold, g.range_low, g.range_high, g.max_caching_interval, ` +
      `${scanModeAliasedColumns('s', 'sm_')} ` +
      `FROM ${SOUTH_ITEM_GROUPS_TABLE} g JOIN scan_modes s ON g.scan_mode_id = s.id WHERE g.south_id = ? ORDER BY g.name;`;
    return this.database
      .prepare<[string], Record<string, string | number>>(query)
      .all(southId)
      .map(result => toSouthItemGroup(result, this.findAllItemsForGroup(result.id as string)));
  }

  findByNameAndSouthId(name: string, southId: string): SouthItemGroupEntity | null {
    const query =
      `SELECT g.id, g.created_at, g.updated_at, g.created_by, g.updated_by, g.name, g.south_id, ` +
      `g.scan_mode_id, g.start_time_offset, g.end_time_offset, g.max_read_interval, g.read_delay, g.recovery_strategy, g.empty_interval_strategy, g.caching_strategy, g.threshold_type, g.threshold, g.range_low, g.range_high, g.max_caching_interval, ` +
      `${scanModeAliasedColumns('s', 'sm_')} ` +
      `FROM ${SOUTH_ITEM_GROUPS_TABLE} g JOIN ${SCAN_MODE_TABLE} s ON g.scan_mode_id = s.id WHERE g.name = ? AND g.south_id = ?;`;
    const result = this.database.prepare(query).get(name, southId) as Record<string, string | number> | undefined;
    return result ? toSouthItemGroup(result, this.findAllItemsForGroup(result.id as string)) : null;
  }

  create(command: SouthItemGroupCommand, createdBy: string, id = generateRandomId(6)): SouthItemGroupEntity {
    const insertQuery = `INSERT INTO ${SOUTH_ITEM_GROUPS_TABLE} (id, name, south_id, scan_mode_id, start_time_offset, end_time_offset, max_read_interval, read_delay, recovery_strategy, empty_interval_strategy, caching_strategy, threshold_type, threshold, range_low, range_high, max_caching_interval, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));`;
    this.database
      .prepare(insertQuery)
      .run(
        id,
        command.name,
        command.southId,
        command.scanMode.id,
        command.startTimeOffset ?? null,
        command.endTimeOffset ?? null,
        command.maxReadInterval ?? null,
        command.readDelay,
        command.recoveryStrategy ?? null,
        command.emptyIntervalStrategy ?? null,
        command.cachingStrategy ?? null,
        command.thresholdType ?? null,
        command.threshold ?? null,
        command.rangeLow ?? null,
        command.rangeHigh ?? null,
        command.maxCachingInterval ?? null,
        createdBy,
        createdBy
      );
    const created = this.findById(id);
    if (!created) {
      throw new Error(`Failed to create south item group with id ${id}`);
    }
    this.auditService.record('south_item_group', created.id, 'CREATE', null, created as unknown as Record<string, unknown>, createdBy);
    return created;
  }

  update(id: string, command: Omit<SouthItemGroupCommand, 'southId'>, updatedBy: string): void {
    const before = this.findById(id);
    const query = `UPDATE ${SOUTH_ITEM_GROUPS_TABLE}
      SET name = ?, scan_mode_id = ?, start_time_offset = ?, end_time_offset = ?, max_read_interval = ?, read_delay = ?, recovery_strategy = ?, empty_interval_strategy = ?, caching_strategy = ?, threshold_type = ?, threshold = ?, range_low = ?, range_high = ?, max_caching_interval = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
      WHERE id = ?;`;
    // Also update scan_mode_id on the member items themselves: it is unused for scheduling (south-connector.ts uses
    // item.group.scanMode), but it stays in the DB as a real FK to scan_modes, so it must be kept in sync or it silently
    // blocks deleting the old scan mode.
    const cascadeQuery = `UPDATE ${SOUTH_ITEMS_TABLE}
      SET scan_mode_id = ?, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
      WHERE id IN (SELECT item_id FROM ${GROUP_ITEMS_TABLE} WHERE group_id = ?) AND scan_mode_id IS NOT ?;`;
    const transaction = this.database.transaction(() => {
      this.database
        .prepare(query)
        .run(
          command.name,
          command.scanMode.id,
          command.startTimeOffset ?? null,
          command.endTimeOffset ?? null,
          command.maxReadInterval ?? null,
          command.readDelay,
          command.recoveryStrategy ?? null,
          command.emptyIntervalStrategy ?? null,
          command.cachingStrategy ?? null,
          command.thresholdType ?? null,
          command.threshold ?? null,
          command.rangeLow ?? null,
          command.rangeHigh ?? null,
          command.maxCachingInterval ?? null,
          updatedBy,
          id
        );
      this.database.prepare(cascadeQuery).run(command.scanMode.id, updatedBy, id, command.scanMode.id);
    });
    transaction();
    const after = this.findById(id);
    this.auditService.record(
      'south_item_group',
      id,
      'UPDATE',
      before as unknown as Record<string, unknown> | null,
      after as unknown as Record<string, unknown>,
      updatedBy
    );
  }

  delete(id: string, deletedBy: string): void {
    const before = this.findById(id);
    // Delete the group (cascade in group_items is handled by foreign key)
    this.database.prepare(`DELETE FROM ${SOUTH_ITEM_GROUPS_TABLE} WHERE id = ?;`).run(id);
    if (before) {
      this.auditService.record('south_item_group', id, 'DELETE', before as unknown as Record<string, unknown>, null, deletedBy);
    }
  }

  findAllItemsForGroup(groupId: string): Array<Record<string, string>> {
    const query = `SELECT si.id, si.name, si.enabled, si.created_by, si.updated_by, si.created_at, si.updated_at FROM ${GROUP_ITEMS_TABLE} gi JOIN ${SOUTH_ITEMS_TABLE} si ON si.id = gi.item_id  WHERE gi.group_id = ?;`;
    return this.database.prepare<[string], Record<string, string>>(query).all(groupId);
  }
}

export const toSouthItemGroup = (
  result: Record<string, string | number>,
  items: Array<Record<string, string | number>>
): SouthItemGroupEntity => {
  const scanMode: ScanMode = toScanModeFromPrefixedRow(result, 'sm_');
  return {
    id: result.id as string,
    name: result.name as string,
    southId: result.south_id as string,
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
    updatedAt: result.updated_at as string,
    items: items.map(item => ({
      id: item.id as string,
      name: item.name as string,
      enabled: Boolean(item.enabled),
      createdBy: item.created_by as string,
      updatedBy: item.updated_by as string,
      createdAt: item.created_at as string,
      updatedAt: item.updated_at as string
    }))
  };
};

const nullableNumber = (value: string | number | null | undefined): number | null =>
  value !== null && value !== undefined ? Number(value) : null;
