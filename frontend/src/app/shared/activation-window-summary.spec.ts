import { TestBed } from '@angular/core/testing';

import { beforeEach, describe, expect, test } from 'vitest';

import { provideI18nTesting } from '../../i18n/mock-i18n';
import { ActivationWindowSummaryPipe, isOvernightWindow } from './activation-window-summary';
import { provideCurrentUser } from './current-user-testing';

describe('ActivationWindowSummaryPipe', () => {
  let pipe: ActivationWindowSummaryPipe;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideI18nTesting(), provideCurrentUser(), ActivationWindowSummaryPipe] });
    pipe = TestBed.inject(ActivationWindowSummaryPipe);
  });

  test('should summarize nothing without a window', () => {
    expect(pipe.transform(null)).toBe('');
  });

  test('should summarize the date range, the days and the times of a window, in the timezone of its rule', () => {
    expect(
      pipe.transform({
        dateRange: { start: '2026-01-01T00:00:00.000Z', end: '2026-02-01T00:00:00.000Z' },
        recurring: { timezone: 'America/New_York', daysOfWeek: [5, 1], timeOfDay: { start: '22:00', end: '06:00' } }
      })
    ).toBe('Active 1 Jan 2026, 01:00 - 1 Feb 2026, 01:00, on Mon, Fri, between 22:00 and 06:00 (+1 day) (America/New_York)');
    expect(pipe.transform({ dateRange: { start: '2026-01-01T00:00:00.000Z' }, recurring: null })).toBe(
      'Active from 1 Jan 2026, 01:00, all day'
    );
    expect(pipe.transform({ dateRange: null, recurring: { timezone: 'Europe/Paris', timeOfDay: { start: '08:00', end: '18:00' } } })).toBe(
      'Active, between 08:00 and 18:00 (Europe/Paris)'
    );
  });

  test('should tell an overnight window', () => {
    expect(isOvernightWindow({ timeStart: '22:00', timeEnd: '06:00' })).toBe(true);
    expect(isOvernightWindow({ timeStart: '08:00', timeEnd: '18:00' })).toBe(false);
    expect(isOvernightWindow({ timeStart: null, timeEnd: '18:00' })).toBe(false);
  });
});
