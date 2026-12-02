import { DateTime, Duration } from 'luxon';

import { Instant } from '@oibus/shared/common/types';

import { MetricsTimeRange } from '../../services/metrics-history.service';

/** The time ranges ending now offered for the metrics history */
export const METRICS_RANGE_PRESETS = {
  'last-hour': Duration.fromObject({ hours: 1 }),
  'last-6-hours': Duration.fromObject({ hours: 6 }),
  'last-day': Duration.fromObject({ days: 1 }),
  'last-7-days': Duration.fromObject({ days: 7 }),
  'last-30-days': Duration.fromObject({ days: 30 })
} as const;
export type MetricsRangePreset = keyof typeof METRICS_RANGE_PRESETS | 'custom';
export const METRICS_RANGE_PRESET_KEYS = Object.keys(METRICS_RANGE_PRESETS) as Array<MetricsRangePreset>;

/** A time range of the metrics history: one ending now, or a custom one from `start` to `end` (now when null) */
export interface MetricsRange {
  preset: MetricsRangePreset;
  start: Instant | null;
  end: Instant | null;
}

/** The last day: reading more of the history of many connectors takes longer */
export const DEFAULT_METRICS_RANGE: MetricsRange = { preset: 'last-day', start: null, end: null };

export const isMetricsRangePreset = (value: string | null): value is MetricsRangePreset =>
  value === 'custom' || (value !== null && Object.hasOwn(METRICS_RANGE_PRESETS, value));

/** The instants of a time range, as of now */
export function resolveMetricsRange(range: MetricsRange): MetricsTimeRange {
  const now = DateTime.now().toUTC();
  if (range.preset === 'custom') {
    const end = range.end ? DateTime.fromISO(range.end).toUTC() : now;
    const start = range.start ? DateTime.fromISO(range.start).toUTC() : end.minus(METRICS_RANGE_PRESETS['last-day']);
    // a custom range of an edited URL may be invalid: the default one is read instead
    if (start.isValid && end.isValid && start < end) {
      return { start: start.toISO()!, end: end.toISO()! };
    }
    return resolveMetricsRange(DEFAULT_METRICS_RANGE);
  }
  return { start: now.minus(METRICS_RANGE_PRESETS[range.preset]).toISO()!, end: now.toISO()! };
}
