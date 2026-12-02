import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { Settings } from 'luxon';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { provideCurrentUser } from '../current-user-testing';
import { provideNgbConfigTesting } from '../form/oi-ngb-testing';
import { DEFAULT_METRICS_RANGE, isMetricsRangePreset, MetricsRange, resolveMetricsRange } from './metrics-range';
import { MetricsRangeComponent } from './metrics-range.component';

const NOW = '2026-01-02T12:00:00.000Z';
const realNow = Settings.now;

@Component({
  template: `<oib-metrics-range [range]="range()" [loading]="loading()" (rangeChange)="changes.push($event)" />`,
  imports: [MetricsRangeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class TestComponent {
  readonly range = signal<MetricsRange>(DEFAULT_METRICS_RANGE);
  readonly loading = signal(false);
  readonly changes: Array<MetricsRange> = [];
}

class MetricsRangeComponentTester {
  readonly fixture = TestBed.createComponent(TestComponent);
  readonly host = this.fixture.componentInstance;
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly preset = this.root.getByLabelText('Time range');
  readonly start = this.root.getByCss('oib-datetimepicker').nth(0);
  readonly end = this.root.getByCss('oib-datetimepicker').nth(1);
  readonly refresh = this.root.getByRole('button', { name: 'Refresh' });
}

describe('metrics range', () => {
  beforeEach(() => {
    const millis = Date.parse(NOW);
    Settings.now = () => millis;
  });

  afterEach(() => {
    Settings.now = realNow;
  });

  test('should resolve the ranges as of now', () => {
    expect(resolveMetricsRange(DEFAULT_METRICS_RANGE)).toEqual({ start: '2026-01-01T12:00:00.000Z', end: NOW });
    expect(resolveMetricsRange({ preset: 'last-hour', start: null, end: null })).toEqual({ start: '2026-01-02T11:00:00.000Z', end: NOW });
    expect(resolveMetricsRange({ preset: 'custom', start: '2025-12-01T00:00:00.000Z', end: '2025-12-02T00:00:00.000Z' })).toEqual({
      start: '2025-12-01T00:00:00.000Z',
      end: '2025-12-02T00:00:00.000Z'
    });
    expect(resolveMetricsRange({ preset: 'custom', start: null, end: null })).toEqual({ start: '2026-01-01T12:00:00.000Z', end: NOW });
    // an invalid custom range reads the last day
    expect(resolveMetricsRange({ preset: 'custom', start: 'not a date', end: null })).toEqual({
      start: '2026-01-01T12:00:00.000Z',
      end: NOW
    });
    expect(resolveMetricsRange({ preset: 'custom', start: NOW, end: '2025-12-02T00:00:00.000Z' })).toEqual({
      start: '2026-01-01T12:00:00.000Z',
      end: NOW
    });
  });

  test('should recognize the presets', () => {
    expect(isMetricsRangePreset('last-7-days')).toBe(true);
    expect(isMetricsRangePreset('custom')).toBe(true);
    expect(isMetricsRangePreset('toString')).toBe(false);
    expect(isMetricsRangePreset(null)).toBe(false);
  });

  describe('MetricsRangeComponent', () => {
    let tester: MetricsRangeComponentTester;

    beforeEach(() => {
      TestBed.configureTestingModule({
        providers: [provideI18nTesting(), provideNgbConfigTesting(), provideCurrentUser({ ...testData.users.list[0], timezone: 'UTC' })]
      });
      tester = new MetricsRangeComponentTester();
    });

    test('should apply a range ending now as soon as chosen', async () => {
      await expect.element(tester.preset).toHaveDisplayValue('Last 24 hours');

      await tester.preset.selectOptions('Last 7 days');

      expect(tester.host.changes).toEqual([{ preset: 'last-7-days', start: null, end: null }]);
      await expect.element(tester.start).not.toBeInTheDocument();
    });

    test('should apply a custom range starting from the range shown, and refresh it', async () => {
      await tester.preset.selectOptions('Custom');

      await expect.element(tester.start).toHaveDisplayedDate('01/01/2026 12:00');
      await expect.element(tester.end).toHaveDisplayedDate('02/01/2026 12:00');
      expect(tester.host.changes).toEqual([]);

      await tester.start.fillWithDate('31/12/2025', '08', '30');
      await tester.refresh.click();

      expect(tester.host.changes).toEqual([{ preset: 'custom', start: '2025-12-31T08:30:00.000Z', end: NOW }]);
    });

    test('should show the range given, and not refresh while loading', async () => {
      tester.host.range.set({ preset: 'custom', start: '2025-12-01T00:00:00.000Z', end: '2025-12-02T00:00:00.000Z' });
      tester.host.loading.set(true);

      await expect.element(tester.start).toHaveDisplayedDate('01/12/2025 00:00');
      await expect.element(tester.refresh).toBeDisabled();
    });
  });
});
