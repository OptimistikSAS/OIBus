import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  LOCALE_ID,
  untracked,
  viewChild,
  ViewEncapsulation
} from '@angular/core';

import { TranslateDirective } from '@ngx-translate/core';
import { DateTime } from 'luxon';
import uPlot from 'uplot';

import { CurrentUserService } from '../current-user.service';
import { formatDateTime } from '../datetime.pipe';
import { ThemeService } from '../theme.service';
import { ChartData, ChartMarker, ChartUnit, formatChartValue, OTHERS_COLOR, SERIES_COLORS } from './chart';

/** A color of the theme, as uPlot draws on a canvas which does not read the CSS variables */
function themeColor(element: HTMLElement, token: string): string {
  return getComputedStyle(element).getPropertyValue(token).trim();
}

/** Shows the configuration changes as vertical marks on the time axis, their description as tooltip */
function markersPlugin(markers: Array<ChartMarker>): uPlot.Plugin {
  let elements: Array<HTMLElement> = [];
  return {
    hooks: {
      init: plot => {
        elements = markers.map(marker => {
          const element = document.createElement('div');
          element.className = 'oi-chart-marker';
          element.title = marker.label;
          element.setAttribute('aria-label', marker.label);
          element.setAttribute('role', 'img');
          plot.over.appendChild(element);
          return element;
        });
      },
      draw: plot => {
        markers.forEach((marker, index) => {
          const left = plot.valToPos(marker.time, 'x');
          elements[index].style.left = `${left}px`;
          elements[index].hidden = left < 0 || left > plot.over.clientWidth;
        });
      }
    }
  };
}

/**
 * A time series chart (uPlot): one line per series over a fixed time range, with a legend showing the values under
 * the cursor, and configuration changes as markers on the time axis. The values are formatted for their unit, the
 * instants in the timezone of the user.
 */
@Component({
  selector: 'oi-time-series-chart',
  template: `
    <div class="oi-chart">
      <h6 class="oi-chart-title">{{ title() }}</h6>
      @if (empty()) {
        <div class="oi-chart-empty text-muted" [style.height.px]="height()" translate="chart.no-data"></div>
      } @else {
        <div #plot class="oi-chart-plot" role="figure" [attr.aria-label]="title()"></div>
      }
    </div>
  `,
  styleUrl: './time-series-chart.component.scss',
  // the elements created by uPlot are styled too
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective]
})
export class TimeSeriesChartComponent {
  private readonly locale = inject(LOCALE_ID);
  private readonly timezone = inject(CurrentUserService).getTimezone();
  private readonly themeService = inject(ThemeService);

  readonly title = input.required<string>();
  readonly data = input.required<ChartData>();
  readonly unit = input<ChartUnit>('count');
  /** The time range shown (epoch milliseconds), whatever the data covers */
  readonly range = input.required<{ start: number; end: number }>();
  readonly markers = input<Array<ChartMarker>>([]);
  readonly height = input(180);
  /** Draws the series as steps (counters of each bucket) rather than lines */
  readonly steps = input(false);

  readonly empty = computed(() => this.data().series.every(series => series.values.every(value => value === null)));

  private readonly plotElement = viewChild<ElementRef<HTMLElement>>('plot');
  private plot: uPlot | null = null;
  private readonly resizeObserver = new ResizeObserver(() => this.plot?.setSize({ width: this.width(), height: this.height() }));

  constructor() {
    afterRenderEffect(() => {
      const element = this.plotElement()?.nativeElement;
      const data = this.data();
      const unit = this.unit();
      const range = this.range();
      const markers = this.markers();
      const height = this.height();
      const steps = this.steps();
      // drawn again in the colors of another theme
      this.themeService.dark();
      untracked(() => this.render(element, data, unit, range, markers, height, steps));
    });
    inject(DestroyRef).onDestroy(() => {
      this.resizeObserver.disconnect();
      this.plot?.destroy();
    });
  }

  private width(): number {
    return this.plotElement()?.nativeElement.clientWidth ?? 0;
  }

  private render(
    element: HTMLElement | undefined,
    data: ChartData,
    unit: ChartUnit,
    range: { start: number; end: number },
    markers: Array<ChartMarker>,
    height: number,
    steps: boolean
  ) {
    this.resizeObserver.disconnect();
    this.plot?.destroy();
    this.plot = null;
    if (!element) {
      return;
    }
    const locale = this.locale === 'en' ? 'en-GB' : this.locale;
    const formatValue = (value: number | null) => formatChartValue(value, unit, locale);
    const paths = steps ? uPlot.paths.stepped!({ align: 1 }) : undefined;
    const axisColor = themeColor(element, '--oib-color-ink-500');
    const gridColor = themeColor(element, '--oib-color-border');
    const options: uPlot.Options = {
      width: element.clientWidth,
      height,
      ms: 1,
      tzDate: time => uPlot.tzDate(new Date(time), this.timezone),
      cursor: { drag: { x: false, y: false } },
      scales: {
        x: { time: true, range: () => [range.start, range.end] },
        y: {
          range: (_plot, min, max) => {
            const top = unit === 'percent' ? Math.max(max ?? 0, 1) : max || 1;
            return [Math.min(min ?? 0, 0), top * 1.05];
          }
        }
      },
      axes: [
        {
          stroke: axisColor,
          grid: { stroke: gridColor, width: 1 },
          ticks: { stroke: gridColor, width: 1 },
          values: (_plot, splits) => splits.map(time => this.formatTick(time, locale))
        },
        {
          stroke: axisColor,
          size: 70,
          grid: { stroke: gridColor, width: 1 },
          ticks: { stroke: gridColor, width: 1 },
          values: (_plot, splits) => splits.map(value => formatValue(value))
        }
      ],
      series: [
        { value: (_plot, time) => (time === null ? '–' : (formatDateTime(time, this.locale, this.timezone, 'short') ?? '')) },
        ...data.series.map((series, index) => ({
          label: series.label,
          stroke: index < SERIES_COLORS.length ? SERIES_COLORS[index] : OTHERS_COLOR,
          width: 2,
          paths,
          value: (_plot: uPlot, value: number | null) => formatValue(value)
        }))
      ],
      plugins: [markersPlugin(markers)]
    };
    this.plot = new uPlot(options, [data.timestamps, ...data.series.map(series => series.values)], element);
    this.resizeObserver.observe(element);
  }

  /** A tick of the time axis: the date at midnight, the time otherwise */
  private formatTick(time: number, locale: string): string {
    const dateTime = DateTime.fromMillis(time, { zone: this.timezone }).setLocale(locale);
    return dateTime.hour === 0 && dateTime.minute === 0
      ? dateTime.toLocaleString({ day: 'numeric', month: 'short' })
      : dateTime.toLocaleString(DateTime.TIME_SIMPLE);
  }
}
