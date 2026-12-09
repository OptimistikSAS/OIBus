import type { Instant } from '../common/types';

/**
 * Result of validating a cron expression.
 * Includes validation status, error messages, and execution details.
 */
export interface ValidatedCronExpression {
  /**
   * Whether the cron expression is valid.
   * @example true
   */
  isValid: boolean;

  /**
   * Error message if the cron expression is invalid.
   * Empty string if the expression is valid.
   * @example ""
   */
  errorMessage: string;

  /**
   * The next 3 execution times for the cron expression.
   * Empty array if the expression is invalid.
   * @example ["2024-01-01T00:00:00.000Z", "2024-01-02T00:00:00.000Z", "2024-01-03T00:00:00.000Z"]
   */
  nextExecutions: Array<Instant>;

  /**
   * A human-readable description of the cron expression.
   * @example "At 00:00 every day"
   */
  humanReadableForm: string;
}

/**
 * The next executions of a scan mode: the ticks of its schedule that its activation window lets through.
 */
export interface ScanModeNextExecutionsDTO {
  /**
   * The id of the scan mode.
   * @example "scanModeId"
   */
  scanModeId: string;

  /**
   * The next executions, the soonest first. Fewer than asked (possibly none) when the schedule or the activation window
   * lets fewer through in the near future, or when the schedule is invalid.
   * @example ["2024-01-01T00:00:00.000Z", "2024-01-02T00:00:00.000Z", "2024-01-03T00:00:00.000Z"]
   */
  nextExecutions: Array<Instant>;
}
