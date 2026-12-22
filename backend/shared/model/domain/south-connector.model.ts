import type { OIBusContent } from '../common/content.model';
import type { Instant } from '../common/types';

/**
 * Recovery strategy used when a south connector reconnects after a long disconnection.
 * - 'oldest': fill the gap from oldest to newest (default behaviour).
 * - 'newest': fill the gap from newest to oldest so that recent data arrives first.
 */
export type SouthHistoryRecoveryStrategy = 'oldest' | 'newest';

/**
 * What a history query does with the tracked instant when a queried interval returns no new data.
 * - 'keep': the tracked instant only moves when data is found (default behaviour). Nothing is ever skipped, but a
 *   source without new data is queried again from its last data point on every run.
 * - 'advance': the tracked instant moves to the end of the queried interval, so the next run only covers what is new.
 *   Data arriving later with an older timestamp is only read back if it falls within the start time offset.
 */
export type SouthHistoryEmptyIntervalStrategy = 'keep' | 'advance';

/**
 * Per-item caching strategy for IoT-family south connectors.
 * - 'allValues': every value read/received is cached (default behaviour).
 * - 'onChange': a value is only cached when it differs from the last cached value.
 * - 'threshold': a value is only cached when it differs from the last cached value by more than a threshold.
 */
export type SouthCachingStrategy = 'allValues' | 'onChange' | 'threshold';

/**
 * The kind of threshold used by the 'threshold' caching strategy.
 * - 'absolute': the threshold is an absolute numeric difference.
 * - 'percentage': the threshold is a percentage of the value's configured range (rangeHigh - rangeLow).
 */
export type SouthCachingThresholdType = 'absolute' | 'percentage';

/**
 * Settings for testing a South connector item.
 * Used when manually testing data collection for an item.
 *
 * @example
 * {
 *   "history": undefined
 * }
 */
export interface SouthConnectorItemTestingSettings {
  /**
   * Historical data range for testing.
   * Undefined when testing real-time data collection (which for folder-scanner means last file).
   */
  history:
    | {
        /**
         * Start time for historical data test (ISO 8601 format).
         * Not applicable for folder-scanner as it doesn't support history mode.
         */
        startTime: string;

        /**
         * End time for historical data test (ISO 8601 format).
         * Not applicable for folder-scanner as it doesn't support history mode.
         */
        endTime: string;
      }
    | undefined;

  /**
   * Optional transformer to run the raw test result through before returning it.
   * When omitted, the raw collected value is returned (default behavior).
   * `transformerId` references a transformer in the global catalog; `options` are the
   * per-binding options to apply. `retrieveSecretsFromTransformer` is the id of the transformer configured in a north
   * connector or a history query whose secrets replace the secret options left empty, as they are never returned.
   */
  transformer?: {
    transformerId: string;
    options: Record<string, unknown>;
    retrieveSecretsFromTransformer?: string;
  };
}

/**
 * What a South connector's `testItem()` returns: the collected content, plus how long it took to
 * connect to the source (0 when an already-open connection was reused) and how long the query/read
 * itself took. Lets the UI/OIAnalytics distinguish a slow connection from a slow query.
 */
export interface SouthConnectorItemQueryResult {
  result: OIBusContent;
  connectionDuration: number;
  queryDuration: number;
  /** Set when the file of `result` is shown truncated, from its first bytes only */
  truncated?: FileTruncation;
}

/**
 * A file shown truncated when a South item is tested: only its first `size` bytes are read, out of `totalSize` (null
 * when it is not known)
 */
export interface FileTruncation {
  size: number;
  totalSize: number | null;
}

/**
 * A single entry returned while exploring/discovering a South connector's data source.
 * Represents an OPC UA node or a file-system entry. Kept intentionally generic and
 * extensible so item creation and item synchronisation can build on it later.
 */
export interface SouthConnectorExploreEntry {
  /**
   * Stable identifier of the entry, passed back to expand it.
   * OPC UA node id (e.g. "ns=1;s=Temperature") or a folder-relative path.
   */
  id: string;

  /**
   * Human-readable label (OPC UA display name or file/folder name).
   */
  name: string;

  /**
   * Additional data linked to the entry
   */
  metadata: Record<string, string | number | boolean>;

  /**
   * Optional per-field rendering hint for {@link metadata} — a `metadata` key listed here should be
   * displayed with the matching format (e.g. a localized date/time, a human-readable byte size) instead
   * of as plain text. A key with no entry here (the common case — units, counts, types, ...) just
   * renders as-is.
   */
  metadataKinds?: Partial<Record<string, SouthConnectorExploreFieldKind>>;

  /**
   * Whether the entry can be expanded to reveal children in the explore tree.
   */
  hasChildren: boolean;
}

/**
 * How a {@link SouthConnectorExploreEntry.metadata} field should be displayed — see
 * {@link SouthConnectorExploreEntry.metadataKinds}.
 */
export type SouthConnectorExploreFieldKind = 'instant' | 'size';

/**
 * Why a data source could not be explored, when it can be told: `connection` when it could not be reached (host, port,
 * credentials, database or folder not found...), `permission` when it was reached but its user may not list what it holds
 * (e.g. the system tables listing the tables of a database).
 */
export type SouthExploreErrorKind = 'connection' | 'permission';

/**
 * Last value information for a South connector item.
 * Stores the last received value and metadata per item.
 */
export interface SouthItemLastValue {
  /**
   * The ID of the item.
   *
   * @example "item-123"
   */
  itemId: string;

  /**
   * The name of the item.
   *
   * @example "Temperature Sensor 1"
   */
  itemName: string;

  /**
   * The ID of the group.
   *
   * @example "group-123"
   */
  groupId: string | null;

  /**
   * The name of the group.
   *
   * @example "Temperature Group"
   */
  groupName: string;

  /**
   * The timestamp when the data was last queried (ISO 8601 format).
   *
   * @example "2024-02-02T12:00:00.000Z"
   */
  queryTime: Instant | null;

  /**
   * The cached value (JSON-serialized, structure depends on connector type).
   * For file-based connectors: array of {filename, modifiedTime}
   * For history connectors: {maxInstant}
   */
  value: unknown;

  /**
   * The tracked instant from group/item (ISO 8601 format).
   * Can be null for non-history connectors.
   *
   * @example "2024-02-02T12:00:00.000Z"
   */
  trackedInstant: Instant | null;
}

/**
 * Search parameters for South connector items.
 * Used for filtering and paginating item lists.
 */
export interface SouthConnectorItemSearchParam {
  /**
   * Name filter for items (partial match).
   * Undefined means no name filtering.
   *
   * @example "temperature"
   */
  name?: string;

  /**
   * Filter by scan mode ID.
   * Undefined means no filtering by scan mode.
   *
   * @example "periodic-5min"
   */
  scanModeId?: string;

  /**
   * Filter by enabled status.
   * Undefined means no filtering by enabled status.
   *
   * @example true
   */
  enabled?: boolean;

  /**
   * Page number for pagination (0-based index).
   *
   * @example 0
   */
  page: number;
}
