import { LOG_LEVELS, LogLevel, LogRetention } from '@oibus/shared/domain/logs.model';

/** The retention of the logs, from the least to the most verbose level: each is named after the least verbose level it applies to */
export const LOG_RETENTIONS: ReadonlyArray<keyof LogRetention> = ['error', 'info', 'debug', 'trace'];

/**
 * Whether OIBus keeps logs a retention applies to at a level: the error retention is used from the error level, the info one
 * from the info level, and so on.
 */
export function isLogRetentionUsed(retention: keyof LogRetention, level: LogLevel): boolean {
  return LOG_LEVELS.indexOf(level) >= LOG_LEVELS.indexOf(retention);
}
