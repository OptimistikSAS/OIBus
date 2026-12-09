import type { Instant, LocalTime, Timezone } from '../common/types';

export const SCAN_MODE_TYPES = ['cron', 'interval'] as const;
/**
 * How a scan mode decides when to tick.
 * - `cron`: driven by a cron expression (the historical behaviour).
 * - `interval`: driven by a fixed period between ticks.
 */
export type ScanModeType = (typeof SCAN_MODE_TYPES)[number];

export const INTERVAL_UNITS = ['ms', 's', 'min', 'hour'] as const;
export type IntervalUnit = (typeof INTERVAL_UNITS)[number];

/**
 * Fixed period between two ticks of an `interval` scan mode.
 */
export interface ScanModeInterval {
  /**
   * How many `unit`s between two ticks.
   * @example 30
   */
  value: number;

  /**
   * The unit `value` is expressed in.
   * @example "s"
   */
  unit: IntervalUnit;
}

/**
 * Absolute bounds of an activation window. Each side is independently optional: an absent bound
 * means the window is open-ended on that side.
 */
export interface ActivationWindowDateRange {
  /**
   * Inclusive start instant, ISO UTC.
   * @example "2026-08-01T00:00:00.000Z"
   */
  start?: Instant | null;

  /**
   * Inclusive end instant, ISO UTC.
   * @example "2026-08-31T00:00:00.000Z"
   */
  end?: Instant | null;
}

/**
 * Local time-of-day bounds. `start` is inclusive, `end` is exclusive. When `end` is earlier than
 * `start` the window is overnight and spans into the following day.
 */
export interface ActivationWindowTimeOfDay {
  /**
   * @example "22:00"
   */
  start: LocalTime;

  /**
   * @example "02:00"
   */
  end: LocalTime;
}

/**
 * A civil-time recurrence rule. Unlike the date range, this is not a pair of instants: "Thursday
 * 12:00" shifts by an hour across DST transitions, so the rule carries the IANA timezone it is
 * expressed in and is re-derived at every evaluation.
 */
export interface ActivationWindowRecurring {
  /**
   * IANA timezone the day and time filters are expressed in, captured from the user's account
   * setting when the scan mode was saved.
   * @example "Europe/Paris"
   */
  timezone: Timezone;

  /**
   * Days on which the window is active, 0 = Sunday … 6 = Saturday.
   * Absent or empty means every day.
   * @example [6, 0]
   */
  daysOfWeek?: Array<number> | null;

  /**
   * Time-of-day bounds. Absent means all day.
   */
  timeOfDay?: ActivationWindowTimeOfDay | null;
}

/**
 * Optional gate applied on top of the schedule. A tick only fires when it satisfies every
 * configured criterion; the two criteria below are combined with AND. A tick falling outside the
 * window is skipped silently — it is never queued or deferred.
 */
export interface ActivationWindow {
  /**
   * Absolute bounds. Absent means unbounded on both sides.
   */
  dateRange?: ActivationWindowDateRange | null;

  /**
   * Recurring day-of-week and time-of-day rule. Absent means no recurrence restriction.
   */
  recurring?: ActivationWindowRecurring | null;
}

/**
 * What uses a scan mode: a south (its items, its item groups or its configuration workflows), or a north or history
 * query (the trigger of its cache).
 */
export const SCAN_MODE_USAGE_TYPES = ['south', 'north', 'history-query'] as const;

/**
 * What uses a scan mode (see `SCAN_MODE_USAGE_TYPES`).
 * @example "south"
 */
export type ScanModeUsageType = (typeof SCAN_MODE_USAGE_TYPES)[number];

/**
 * What of a south, north or history query uses a scan mode: the items or item groups of a south it scans, the
 * configuration workflows of a south it runs, or the cache of a north or history query it sends.
 */
export const SCAN_MODE_USAGE_PURPOSES = ['items', 'groups', 'workflows', 'cache'] as const;

/**
 * What of a south, north or history query uses a scan mode (see `SCAN_MODE_USAGE_PURPOSES`).
 * @example "items"
 */
export type ScanModeUsagePurpose = (typeof SCAN_MODE_USAGE_PURPOSES)[number];

/**
 * A south, north or history query using a scan mode, for one purpose: a south using a scan mode for its items and for
 * one of its groups is listed twice.
 */
export interface ScanModeUsage {
  /**
   * The id of the scan mode used.
   * @example "scanModeId"
   */
  scanModeId: string;

  /**
   * What uses the scan mode.
   * @example "south"
   */
  type: ScanModeUsageType;

  /**
   * The id of the south, north or history query.
   * @example "southId"
   */
  id: string;

  /**
   * The name of the south, north or history query.
   * @example "OPC UA server"
   */
  name: string;

  /**
   * What of it uses the scan mode.
   * @example "items"
   */
  purpose: ScanModeUsagePurpose;

  /**
   * How many of its items, groups or workflows use the scan mode (1 for the cache of a north or history query).
   * @example 12
   */
  count: number;
}
