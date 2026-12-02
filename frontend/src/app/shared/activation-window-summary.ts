import { inject, LOCALE_ID, Pipe, PipeTransform } from '@angular/core';

import { TranslateService } from '@ngx-translate/core';
import { DateTime, WeekdayNumbers } from 'luxon';

import { Instant, LocalTime, Timezone } from '@oibus/shared/common/types';
import { ActivationWindow } from '@oibus/shared/domain/scan-mode.model';

import { CurrentUserService } from './current-user.service';
import { formatDateTime } from './datetime.pipe';

/** An activation window as the scan mode form edits it */
export interface ActivationWindowValue {
  start: Instant | null;
  end: Instant | null;
  daysOfWeek: Array<number> | null;
  timeStart: LocalTime | null;
  timeEnd: LocalTime | null;
}

/** The value of an activation window as stored, as the scan mode form edits it */
export function toActivationWindowValue(activationWindow: ActivationWindow): ActivationWindowValue {
  const recurring = activationWindow.recurring ?? null;
  return {
    start: activationWindow.dateRange?.start ?? null,
    end: activationWindow.dateRange?.end ?? null,
    daysOfWeek: recurring?.daysOfWeek ?? null,
    timeStart: recurring?.timeOfDay?.start ?? null,
    timeEnd: recurring?.timeOfDay?.end ?? null
  };
}

/** Whether the time-of-day window wraps past midnight ("HH:mm" times compare as strings) */
export function isOvernightWindow(value: Pick<ActivationWindowValue, 'timeStart' | 'timeEnd'>): boolean {
  return !!value.timeStart && !!value.timeEnd && value.timeEnd < value.timeStart;
}

/**
 * Human-readable rendition of an activation window, assembled from independently translated clauses. Each clause is a
 * whole phrase in its own key so translators can reorder words within it; the clauses themselves are joined with a
 * translatable separator, since which clauses are present varies and ngx-translate cannot express that in a single key.
 * @param dateTimezone the timezone the bounds of the date range are displayed in (the one of the user)
 * @param windowTimezone the timezone the days and the times of day are expressed in
 */
export function summarizeActivationWindow(
  value: ActivationWindowValue,
  translateService: TranslateService,
  locale: string,
  dateTimezone: Timezone,
  windowTimezone: Timezone
): string {
  const clauses: Array<string> = [];

  const formatBound = (instant: Instant) => formatDateTime(instant, locale, dateTimezone, 'medium')!;
  if (value.start && value.end) {
    clauses.push(
      translateService.instant('engine.scan-mode.summary.between-dates', { start: formatBound(value.start), end: formatBound(value.end) })
    );
  } else if (value.start) {
    clauses.push(translateService.instant('engine.scan-mode.summary.from-date', { start: formatBound(value.start) }));
  } else if (value.end) {
    clauses.push(translateService.instant('engine.scan-mode.summary.until-date', { end: formatBound(value.end) }));
  } else {
    clauses.push(translateService.instant('engine.scan-mode.summary.always'));
  }

  const days = [...(value.daysOfWeek ?? [])].sort((a, b) => a - b);
  if (days.length > 0 && days.length < 7) {
    clauses.push(
      translateService.instant('engine.scan-mode.summary.on-days', {
        days: days.map(day => dayLabel(day, locale)).join(translateService.instant('engine.scan-mode.summary.day-separator'))
      })
    );
  }

  if (value.timeStart && value.timeEnd) {
    clauses.push(
      translateService.instant(
        isOvernightWindow(value) ? 'engine.scan-mode.summary.between-times-overnight' : 'engine.scan-mode.summary.between-times',
        { start: value.timeStart, end: value.timeEnd, timezone: windowTimezone }
      )
    );
  } else {
    clauses.push(translateService.instant('engine.scan-mode.summary.all-day'));
  }

  return clauses.join(translateService.instant('engine.scan-mode.summary.separator'));
}

/** Locale-aware short day name, where 0 is Sunday and 6 is Saturday. */
function dayLabel(day: number, locale: string): string {
  return DateTime.fromObject({ weekday: (day === 0 ? 7 : day) as WeekdayNumbers })
    .setLocale(locale === 'en' ? 'en-GB' : locale)
    .toFormat('ccc');
}

/** The summary of the activation window of a scan mode (see `summarizeActivationWindow`), empty when it has none */
@Pipe({ name: 'activationWindowSummary' })
export class ActivationWindowSummaryPipe implements PipeTransform {
  private readonly translateService = inject(TranslateService);
  private readonly locale = inject(LOCALE_ID);
  private readonly currentUserService = inject(CurrentUserService);

  transform(activationWindow: ActivationWindow | null | undefined): string {
    if (!activationWindow) {
      return '';
    }
    const userTimezone = this.currentUserService.getTimezone();
    return summarizeActivationWindow(
      toActivationWindowValue(activationWindow),
      this.translateService,
      this.locale,
      userTimezone,
      activationWindow.recurring?.timezone ?? userTimezone
    );
  }
}
