export const DATA_SOURCE_TYPES = ['south', 'oibus-api', 'oianalytics-setpoint'];
export type DataSourceType = (typeof DATA_SOURCE_TYPES)[number];

export const CUSTOM_TRANSFORMER_LANGUAGES = ['javascript', 'typescript'];
export type TransformerLanguage = (typeof CUSTOM_TRANSFORMER_LANGUAGES)[number];

/**
 * Parameters for searching transformers.
 * Used to query transformers based on type, input/output types, and pagination.
 */
export interface TransformerSearchParam {
  /**
   * The type of transformer to search for ('standard', 'custom', or undefined for all types).
   * @example "custom"
   */
  type: 'standard' | 'custom' | undefined;

  /**
   * The input data type to filter transformers by.
   * Can be `undefined` to ignore this filter.
   * @example "string"
   */
  inputType: string | undefined;

  /**
   * The output data type to filter transformers by.
   * Can be `undefined` to ignore this filter.
   * @example "number"
   */
  outputType: string | undefined;

  /**
   * The page number for paginated results.
   * @example 1
   */
  page: number;
}

/**
 * What uses a custom transformer: a north or a history query, to transform the data it sends.
 */
export const TRANSFORMER_USAGE_TYPES = ['north', 'history-query'] as const;

/**
 * What uses a custom transformer (see `TRANSFORMER_USAGE_TYPES`).
 * @example "north"
 */
export type TransformerUsageType = (typeof TRANSFORMER_USAGE_TYPES)[number];

/**
 * A north or a history query using a transformer.
 */
export interface TransformerUsage {
  /**
   * The id of the transformer used.
   * @example "transformerId"
   */
  transformerId: string;

  /**
   * What uses the transformer.
   * @example "north"
   */
  type: TransformerUsageType;

  /**
   * The id of the north or history query.
   * @example "northId"
   */
  id: string;

  /**
   * The name of the north or history query.
   * @example "OIAnalytics"
   */
  name: string;

  /**
   * How many of its transformations use the transformer (one per source of data it is applied to).
   * @example 2
   */
  count: number;
}
