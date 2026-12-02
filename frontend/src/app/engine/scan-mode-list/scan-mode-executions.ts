import { DateTime } from 'luxon';

import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { Instant, Timezone } from '@oibus/shared/common/types';

/** A next execution of a scan mode as displayed: its date is shown only when it is not today, for the user */
export interface DisplayedExecution {
  instant: Instant;
  today: boolean;
}

/** Whether a scan mode ticks faster than every second */
export function isSubSecond(scanMode: ScanModeDTO): boolean {
  return scanMode.type === 'interval' && scanMode.interval?.unit === 'ms' && scanMode.interval.value < 1_000;
}

/** The executions as displayed: today or not in the timezone of the user (the one they are displayed in) */
export function toDisplayedExecutions(instants: ReadonlyArray<Instant>, now: DateTime, timezone: Timezone): Array<DisplayedExecution> {
  // hasSame() compares the calendar dates of both sides as they are, each in its own zone: both are set in the one of the user
  const nowForUser = now.setZone(timezone);
  return instants.map(instant => ({ instant, today: DateTime.fromISO(instant, { zone: timezone }).hasSame(nowForUser, 'day') }));
}

/**
 * The format of a next execution (for the datetime pipe): with milliseconds for a scan mode ticking faster than every
 * second, with its date when it is not today
 */
export function executionFormat(scanMode: ScanModeDTO, execution: DisplayedExecution): string {
  const subSecond = isSubSecond(scanMode);
  if (execution.today) {
    return subSecond ? 'HH:mm:ss.SSS' : 'timeWithSeconds';
  }
  return subSecond ? 'mediumWithMillis' : 'mediumWithSeconds';
}
