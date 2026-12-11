import type { SouthCachingStrategy, SouthCachingThresholdType } from './south-connector.model';

export const SOUTH_CACHING_STRATEGIES: ReadonlyArray<SouthCachingStrategy> = ['allValues', 'onChange', 'threshold'];
export const SOUTH_CACHING_THRESHOLD_TYPES: ReadonlyArray<SouthCachingThresholdType> = ['absolute', 'percentage'];

/** The settings the values of a south item, or of the items of a group, are cached with */
export interface SouthCachingSettings {
  cachingStrategy: SouthCachingStrategy | null;
  thresholdType: SouthCachingThresholdType | null;
  threshold: number | null;
  rangeLow: number | null;
  rangeHigh: number | null;
  maxCachingInterval: number | null;
}

/** The keys of the JSON object of the `caching` column of the CSV files of the items and the groups */
const CACHING_CSV_KEYS = ['strategy', 'thresholdType', 'threshold', 'rangeLow', 'rangeHigh', 'maxCachingInterval'] as const;
const CACHING_CSV_NUMBER_KEYS = ['threshold', 'rangeLow', 'rangeHigh', 'maxCachingInterval'] as const;

/**
 * Why a `caching` cell could not be read: not a JSON object, an unknown key, a strategy or threshold type not among the
 * possible ones (listed in `values`), or a number setting which is not a number
 */
export type CachingCsvError =
  | { reason: 'not-an-object'; value: string }
  | { reason: 'unknown-key'; key: string }
  | { reason: 'invalid-value'; key: 'strategy' | 'thresholdType'; value: string; values: ReadonlyArray<string> }
  | { reason: 'not-a-number'; key: string; value: string };

/**
 * The `caching` cell of a CSV file: a JSON object with the caching strategy (`strategy`) and the settings it uses, e.g.
 * `{"strategy":"threshold","thresholdType":"percentage","threshold":5,"rangeLow":0,"rangeHigh":100}`. Empty without caching
 * strategy.
 */
export function toCachingCsvCell(settings: SouthCachingSettings): string {
  if (!settings.cachingStrategy) return '';
  const cell: Record<string, string | number> = { strategy: settings.cachingStrategy };
  const threshold = settings.cachingStrategy === 'threshold';
  const optional: Array<[string, string | number | null, boolean]> = [
    ['thresholdType', settings.thresholdType, threshold],
    ['threshold', settings.threshold, threshold],
    ['rangeLow', settings.rangeLow, threshold],
    ['rangeHigh', settings.rangeHigh, threshold],
    ['maxCachingInterval', settings.maxCachingInterval, settings.cachingStrategy !== 'allValues']
  ];
  for (const [key, value, used] of optional) {
    if (used && value !== null) cell[key] = value;
  }
  return JSON.stringify(cell);
}

/** The caching settings of a `caching` cell of a CSV file (see `toCachingCsvCell`), all null when it is empty */
export function parseCachingCsvCell(cell: string | undefined): { settings: SouthCachingSettings } | { error: CachingCsvError } {
  const settings: SouthCachingSettings = {
    cachingStrategy: null,
    thresholdType: null,
    threshold: null,
    rangeLow: null,
    rangeHigh: null,
    maxCachingInterval: null
  };
  const content = (cell ?? '').trim();
  if (!content) return { settings };

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { error: { reason: 'not-an-object', value: content } };
  }
  const object = parsed as Record<string, unknown>;
  const unknownKey = Object.keys(object).find(key => !(CACHING_CSV_KEYS as ReadonlyArray<string>).includes(key));
  if (unknownKey) return { error: { reason: 'unknown-key', key: unknownKey } };

  const strategy = object['strategy'] ?? null;
  if (strategy !== null && !SOUTH_CACHING_STRATEGIES.includes(strategy as SouthCachingStrategy)) {
    return { error: { reason: 'invalid-value', key: 'strategy', value: String(strategy), values: SOUTH_CACHING_STRATEGIES } };
  }
  settings.cachingStrategy = strategy as SouthCachingStrategy | null;
  const thresholdType = object['thresholdType'] ?? null;
  if (thresholdType !== null && !SOUTH_CACHING_THRESHOLD_TYPES.includes(thresholdType as SouthCachingThresholdType)) {
    return {
      error: { reason: 'invalid-value', key: 'thresholdType', value: String(thresholdType), values: SOUTH_CACHING_THRESHOLD_TYPES }
    };
  }
  settings.thresholdType = thresholdType as SouthCachingThresholdType | null;
  for (const key of CACHING_CSV_NUMBER_KEYS) {
    const value = object[key] ?? null;
    if (value === null) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { error: { reason: 'not-a-number', key, value: JSON.stringify(value) } };
    }
    settings[key] = value;
  }
  return { settings };
}
