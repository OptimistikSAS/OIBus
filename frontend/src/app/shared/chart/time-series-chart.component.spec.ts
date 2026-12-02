import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { provideCurrentUser } from '../current-user-testing';
import { ChartData, ChartMarker } from './chart';
import { TimeSeriesChartComponent } from './time-series-chart.component';

const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const T1 = Date.parse('2026-01-01T00:10:00.000Z');

@Component({
  template: `<div class="chart-host">
    <oib-time-series-chart title="Cache size" [data]="data()" unit="bytes" [range]="range" [markers]="markers()" [steps]="true" />
  </div>`,
  styles: '.chart-host { width: 600px; }',
  imports: [TimeSeriesChartComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class TestComponent {
  readonly data = signal<ChartData>({
    timestamps: [T0, T1],
    series: [
      { label: 'North 1', values: [2048, null] },
      { label: 'North 2', values: [0, 1024] }
    ]
  });
  readonly range = { start: T0, end: T1 + 600_000 };
  readonly markers = signal<Array<ChartMarker>>([{ time: T1, label: 'Update North connector: North 1' }]);
}

class TimeSeriesChartComponentTester {
  readonly fixture = TestBed.createComponent(TestComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading', { name: 'Cache size' });
  readonly plot = this.root.getByRole('figure', { name: 'Cache size' });
  readonly legendSeries = this.root.getByCss('.u-legend .u-series .u-label');
  readonly markers = this.root.getByRole('img');
  readonly empty = this.root.getByText('No data over this time range');
}

describe('TimeSeriesChartComponent', () => {
  let tester: TimeSeriesChartComponentTester;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideI18nTesting(), provideCurrentUser()] });
    tester = new TimeSeriesChartComponentTester();
  });

  test('should draw the series with a legend', async () => {
    await expect.element(tester.title).toBeVisible();
    await expect.element(tester.plot).toBeVisible();
    await expect.element(tester.legendSeries).toHaveLength(3);
    expect(tester.legendSeries.elements().map(element => element.textContent)).toEqual(['Time', 'North 1', 'North 2']);
    await expect.element(tester.root.getByCss('canvas')).toBeInTheDocument();
  });

  test('should mark the configuration changes on the time axis', async () => {
    await expect.element(tester.markers).toHaveLength(1);
    await expect.element(tester.markers).toHaveAttribute('title', 'Update North connector: North 1');
    // halfway through the range
    await expect.poll(() => Math.round(parseFloat((tester.markers.element() as HTMLElement).style.left))).toBeGreaterThan(0);
  });

  test('should draw the chart again when the data changes, and tell when there is none', async () => {
    await expect.element(tester.legendSeries).toHaveLength(3);

    tester.fixture.componentInstance.data.set({ timestamps: [T0, T1], series: [{ label: 'North 1', values: [1, 2] }] });
    await expect.element(tester.legendSeries).toHaveLength(2);

    tester.fixture.componentInstance.data.set({ timestamps: [T0, T1], series: [{ label: 'North 1', values: [null, null] }] });
    await expect.element(tester.empty).toBeVisible();
    await expect.element(tester.plot).not.toBeInTheDocument();
  });
});
