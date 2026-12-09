import { MetricsHistoryDTO } from '@oibus/shared/internal/metrics-history.model';

/**
 * How the values of a chart are displayed:
 * - `count`: a number of things during each bucket (warnings, runs…)
 * - `rate`: a number of things per minute
 * - `percent`: a ratio (1 = 100 %)
 * - `bytes`: a size
 * - `duration`: a duration in milliseconds
 */
export type ChartUnit = 'count' | 'rate' | 'percent' | 'bytes' | 'duration';

export interface ChartSeries {
  label: string;
  /** One value per timestamp of the chart, null where there is none (a gap) */
  values: Array<number | null>;
}

/** The series of a chart, sharing its timestamps (epoch milliseconds) */
export interface ChartData {
  timestamps: Array<number>;
  series: Array<ChartSeries>;
}

/** An event shown on the time axis of a chart (a configuration change) */
export interface ChartMarker {
  /** Epoch milliseconds */
  time: number;
  label: string;
}

/**
 * The categorical colors of the series, in this fixed order (validated for color vision deficiencies on adjacent
 * series): a series beyond them is folded into OTHERS_COLOR
 */
export const SERIES_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
export const OTHERS_COLOR = '#8a8a8a';

const MINUTE = 60_000;

/** The start of each bucket of a metrics history, from its start to its end: a bucket without any period is a gap */
export function timelineOf(history: MetricsHistoryDTO<unknown>): Array<number> {
  const start = Date.parse(history.start);
  const end = Date.parse(history.end);
  const timestamps: Array<number> = [];
  for (let time = start; time < end && history.bucketDuration > 0; time += history.bucketDuration) {
    timestamps.push(time);
  }
  return timestamps;
}

export interface SeriesOptions {
  perMinute?: boolean;
  missing?: number;
}

/**
 * The values of a series along the timeline of the history, from the periods it selects. A counter is shown per minute
 * when `perMinute` is set, so that it reads the same whatever the bucket duration. A bucket without any period is a gap
 * (null), or `missing` for the counters only stored when not 0 (the log counts).
 */
export function seriesValues<T extends { periodStart: string }>(
  history: MetricsHistoryDTO<T>,
  timestamps: Array<number>,
  select: (period: T) => boolean,
  value: (period: T) => number | null,
  options: SeriesOptions = {}
): Array<number | null> {
  const index = new Map(timestamps.map((time, i) => [time, i]));
  const values: Array<number | null> = timestamps.map(() => options.missing ?? null);
  const divisor = options.perMinute ? history.bucketDuration / MINUTE : 1;
  for (const period of history.periods) {
    const i = index.get(Date.parse(period.periodStart));
    if (i === undefined || !select(period)) continue;
    const periodValue = value(period);
    if (periodValue !== null) {
      values[i] = (values[i] ?? 0) + periodValue / divisor;
    }
  }
  return values;
}

/**
 * One series per entity (connector, history query, log scope), the entities with the largest values being kept when
 * there are more than colors: the others are folded into a series of their sum when they add up (`additive`), left out
 * otherwise (see shownEntities)
 */
export function entitySeries<T extends { periodStart: string }>(
  history: MetricsHistoryDTO<T>,
  timestamps: Array<number>,
  entities: Array<{ id: string; label: string }>,
  idOf: (period: T) => string,
  value: (period: T) => number | null,
  options: SeriesOptions & { othersLabel: string; additive?: boolean }
): Array<ChartSeries> {
  const all = entities.map(entity => ({
    label: entity.label,
    values: seriesValues(history, timestamps, period => idOf(period) === entity.id, value, options)
  }));
  if (all.length <= SERIES_COLORS.length) {
    return all;
  }
  const total = (series: ChartSeries) => series.values.reduce<number>((sum, v) => sum + Math.abs(v ?? 0), 0);
  const kept = new Set([...all].sort((a, b) => total(b) - total(a)).slice(0, shownEntities(all.length, options.additive)));
  const others = all.filter(series => !kept.has(series));
  const result = all.filter(series => kept.has(series));
  if (options.additive !== false) {
    result.push({
      label: options.othersLabel,
      values: timestamps.map((_, i) =>
        others.some(series => series.values[i] !== null) ? others.reduce((sum, series) => sum + (series.values[i] ?? 0), 0) : null
      )
    });
  }
  return result;
}

/** The number of entities with a series of their own: one color is kept for the others when they add up */
export const shownEntities = (entities: number, additive = true): number =>
  entities <= SERIES_COLORS.length ? entities : additive ? SERIES_COLORS.length - 1 : SERIES_COLORS.length;

/** Whether a series holds a value other than 0 */
export const hasValues = (series: Array<ChartSeries>): boolean => series.some(s => s.values.some(v => v !== null && v !== 0));

const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'];
const DURATION_UNITS: Array<[unit: string, ms: number]> = [
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', MINUTE],
  ['second', 1000],
  ['millisecond', 1]
];

/** A value of a chart, formatted for its unit in the locale given */
export function formatChartValue(value: number | null | undefined, unit: ChartUnit, locale: string): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return '–';
  }
  switch (unit) {
    case 'percent':
      return new Intl.NumberFormat(locale, {
        style: 'percent',
        maximumFractionDigits: value !== 0 && Math.abs(value) < 0.1 ? 1 : 0
      }).format(value);
    case 'bytes': {
      let size = Math.abs(value);
      let exponent = 0;
      while (size >= 1024 && exponent < BYTE_UNITS.length - 1) {
        size /= 1024;
        exponent++;
      }
      return new Intl.NumberFormat(locale, {
        style: 'unit',
        unit: BYTE_UNITS[exponent],
        unitDisplay: 'narrow',
        maximumFractionDigits: 1
      }).format(Math.sign(value) * size);
    }
    case 'duration': {
      const [durationUnit, ms] = DURATION_UNITS.find(([, ms]) => Math.abs(value) >= ms) ?? DURATION_UNITS[DURATION_UNITS.length - 1];
      return new Intl.NumberFormat(locale, { style: 'unit', unit: durationUnit, unitDisplay: 'narrow', maximumFractionDigits: 1 }).format(
        value / ms
      );
    }
    default:
      return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
  }
}

/** A chart of a page, its title and series labels translated */
export interface ChartDefinition {
  key: string;
  title: string;
  unit: ChartUnit;
  data: ChartData;
  /** Counters of each bucket are drawn as steps */
  steps?: boolean;
}
