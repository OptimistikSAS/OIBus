import type { OIBusRecord } from '../../shared/model/common/content.model';
import type { Instant } from '../../shared/model/common/types';
import type { SouthItemSettings } from '../../shared/model/connector/south-settings.model';
import type { SouthConnectorExploreEntry } from '../../shared/model/domain/south-connector.model';

import type { SouthConnectorItemEntity } from '../model/south-connector.model';

export interface SouthDirectQuery {
  directQuery(items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<unknown | null>;
}

export interface SouthHistoryQuery {
  /**
   * @param items
   * @param startTime - the start of the current interval being requested (when the original interval is split)
   * @param endTime - the end of the current interval
   * @param startTimeFromCache - the start of the history query (may differ of start time if split in intervals). The origin start
   * time is used to not skip an interval in case a history query throws an error instead of retrieving values
   */
  historyQuery(
    items: Array<SouthConnectorItemEntity<SouthItemSettings>>,
    startTime: Instant,
    endTime: Instant,
    startTimeFromCache: Instant
  ): Promise<{ trackedInstant: Instant | null; value: unknown | null }>;
}

export interface SouthSubscription {
  /**
   * @returns the items which could not be subscribed to, if any: they are given again after a delay. They all are when it
   * throws
   */
  subscribe(items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<void | Array<SouthConnectorItemEntity<SouthItemSettings>>>;
  unsubscribe(items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<void>;
}

export interface SouthExplore {
  /**
   * Interactively browse the data source one level at a time.
   * @param parentId - the entry to expand, or null to load the root level
   */
  explore(parentId: string | null): Promise<Array<SouthConnectorExploreEntry>>;
}

export interface SouthConfigurationDiscovery {
  /**
   * Retrieve step of a Configuration Workflow run: unlike the interactive, one-level-at-a-time
   * `SouthExplore.explore()`, this returns the *complete* result — for a tree-shaped source (OPC-UA,
   * Folder Scanner), a full recursive walk flattened into one record per leaf; for a query-based
   * source, the rows of a dedicated metadata query. Every connector's result is normalized to the same
   * flat `Array<OIBusRecord>` shape regardless of source, so the workflow's eligibility filter and
   * identity-key matching never need to know which connector produced it.
   * @param scope - the workflow's `discoveryScope`: `{ query }` for SQL; for a tree, `{ rootNodeId }` to walk
   *   everything under one node (the source root when omitted), or `{ nodeIds }` for nodes picked one by one in
   *   the Explore modal - each point recorded itself, each container walked
   */
  discover(scope: Record<string, unknown>): Promise<Array<OIBusRecord>>;
}
