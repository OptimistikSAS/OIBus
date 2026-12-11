import type { OIBusSouthType } from '../../shared/model/connector/south-manifest.model';
import type { SouthItemSettings, SouthSettings } from '../../shared/model/connector/south-settings.model';
import type {
  SouthCachingStrategy,
  SouthCachingThresholdType,
  SouthHistoryEmptyIntervalStrategy,
  SouthHistoryRecoveryStrategy
} from '../../shared/model/domain/south-connector.model';

import type { ScanMode } from './scan-mode.model';
import type { BaseEntity } from './types';

export interface SouthConnectorEntityLight extends BaseEntity {
  name: string;
  type: OIBusSouthType;
  description: string;
  enabled: boolean;
}

/** A South connector as listed, with how many items it has */
export interface SouthConnectorListEntity extends SouthConnectorEntityLight {
  itemCount: number;
  enabledItemCount: number;
}

export interface SouthConnectorItemEntityLight extends BaseEntity {
  name: string;
  enabled: boolean;
}

export interface SouthItemGroupEntityLight extends BaseEntity {
  name: string;
  scanMode: ScanMode;
  startTimeOffset: number | null;
  endTimeOffset: number | null;
  maxReadInterval: number | null;
  readDelay: number | null;
  recoveryStrategy: SouthHistoryRecoveryStrategy | null;
  emptyIntervalStrategy: SouthHistoryEmptyIntervalStrategy | null;
  cachingStrategy: SouthCachingStrategy | null;
  thresholdType: SouthCachingThresholdType | null;
  threshold: number | null;
  rangeLow: number | null;
  rangeHigh: number | null;
  maxCachingInterval: number | null;
}

export interface SouthItemGroupEntity extends BaseEntity {
  name: string;
  southId: string;
  scanMode: ScanMode;
  startTimeOffset: number | null;
  endTimeOffset: number | null;
  maxReadInterval: number | null;
  readDelay: number | null;
  recoveryStrategy: SouthHistoryRecoveryStrategy | null;
  emptyIntervalStrategy: SouthHistoryEmptyIntervalStrategy | null;
  cachingStrategy: SouthCachingStrategy | null;
  thresholdType: SouthCachingThresholdType | null;
  threshold: number | null;
  rangeLow: number | null;
  rangeHigh: number | null;
  maxCachingInterval: number | null;
  items: Array<SouthConnectorItemEntityLight>;
}

export interface SouthItemGroupCommand {
  name: string;
  southId: string;
  scanMode: ScanMode;
  startTimeOffset: number | null;
  endTimeOffset: number | null;
  maxReadInterval: number | null;
  readDelay: number | null;
  recoveryStrategy: SouthHistoryRecoveryStrategy | null;
  emptyIntervalStrategy: SouthHistoryEmptyIntervalStrategy | null;
  cachingStrategy: SouthCachingStrategy | null;
  thresholdType: SouthCachingThresholdType | null;
  threshold: number | null;
  rangeLow: number | null;
  rangeHigh: number | null;
  maxCachingInterval: number | null;
}

export interface SouthConnectorEntity<S extends SouthSettings, I extends SouthItemSettings> extends BaseEntity {
  name: string;
  type: OIBusSouthType;
  description: string;
  enabled: boolean;
  settings: S;
  items: Array<SouthConnectorItemEntity<I>>;
  groups: Array<SouthItemGroupEntityLight>;
}

export interface SouthConnectorItemEntity<I extends SouthItemSettings> extends BaseEntity {
  name: string;
  description: string | null;
  enabled: boolean;
  scanMode: ScanMode | null;
  settings: I;
  /**
   * The group the item is read with, if any: the item then reads its data with the scan mode, history settings and
   * caching settings of the group, its own being null, except its threshold, range low and range high, which override
   * the group's ones when set
   */
  group: SouthItemGroupEntityLight | null;
  maxReadInterval: number | null;
  readDelay: number | null;
  startTimeOffset: number | null;
  endTimeOffset: number | null;
  recoveryStrategy: SouthHistoryRecoveryStrategy | null;
  emptyIntervalStrategy: SouthHistoryEmptyIntervalStrategy | null;
  cachingStrategy: SouthCachingStrategy | null;
  thresholdType: SouthCachingThresholdType | null;
  /** In a group, the item's own threshold, range low and range high override the group's ones, which apply when null */
  threshold: number | null;
  rangeLow: number | null;
  rangeHigh: number | null;
  maxCachingInterval: number | null;

  /**
   * The Configuration Workflow that created this item, for a self-scoping (multi-item) workflow — the
   * sole ownership record, never a group. Null/undefined for an item created by hand, via CSV import,
   * or by a workflow that targets a single pre-existing item rather than owning it. Set only by
   * workflow-specific repository methods, never by the normal item create/update path.
   *
   * Optional (rather than required) specifically so the hundred-plus existing test fixtures across
   * every south connector that build a `SouthConnectorItemEntity` literal don't all need touching for
   * a field that's irrelevant to them — the repository always populates it (as `string | null`) when
   * reading a real item from the database.
   */
  createdByWorkflowId?: string | null;

  /**
   * Set only when a Configuration Workflow auto-disabled this item because its discovery no longer
   * finds the entry it corresponds to. A person's own manual disable leaves this null, so the two are
   * never confused without a second boolean alongside `enabled`. Optional for the same reason as
   * `createdByWorkflowId` above.
   */
  disabledReason?: string | null;
}
