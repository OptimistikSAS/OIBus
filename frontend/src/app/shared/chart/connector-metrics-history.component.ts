import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';

import { TranslateDirective, TranslateService } from '@ngx-translate/core';
import { catchError, forkJoin, map, Observable, of } from 'rxjs';

import {
  HistoryQueryMetricsPeriodDTO,
  LogCountsPeriodDTO,
  MetricsHistoryDTO,
  NorthMetricsPeriodDTO,
  SouthMetricsPeriodDTO
} from '@oibus/shared/api/metrics-history.model';
import { AuditEntityType } from '@oibus/shared/domain/audit.model';

import { AuditService } from '../../services/audit.service';
import { MetricsHistoryService, MetricsTimeRange } from '../../services/metrics-history.service';
import { injectAuditMarkers } from './audit-markers';
import { ChartDefinition, ChartMarker, ChartSeries, ChartUnit, hasValues, SeriesOptions, seriesValues, timelineOf } from './chart';
import { DEFAULT_METRICS_RANGE, MetricsRange, resolveMetricsRange } from './metrics-range';
import { MetricsRangeComponent } from './metrics-range.component';
import { TimeSeriesChartComponent } from './time-series-chart.component';

export type MetricsHistoryOwner = 'south' | 'north' | 'history-query';

const AUDIT_ENTITY_TYPES: Record<MetricsHistoryOwner, AuditEntityType> = {
  south: 'south_connector',
  north: 'north_connector',
  'history-query': 'history_query'
};

type ConnectorMetrics =
  | { owner: 'south'; history: MetricsHistoryDTO<SouthMetricsPeriodDTO> }
  | { owner: 'north'; history: MetricsHistoryDTO<NorthMetricsPeriodDTO> }
  | { owner: 'history-query'; history: MetricsHistoryDTO<HistoryQueryMetricsPeriodDTO> };

interface LoadedHistory {
  range: MetricsTimeRange;
  metrics: ConnectorMetrics;
  logCounts: MetricsHistoryDTO<LogCountsPeriodDTO>;
  markers: Array<ChartMarker>;
}

/**
 * The metrics history of a South connector, North connector or history query, as charts over a time range, with the
 * changes of its configuration as markers
 */
@Component({
  selector: 'oi-connector-metrics-history',
  template: `
    <oi-metrics-range [range]="range()" [loading]="loading()" [id]="owner() + '-metrics-range'" (rangeChange)="range.set($event)" />
    @if (timeRange(); as timeRange) {
      <div class="row mt-3">
        @for (chart of charts(); track chart.key) {
          <div class="col-lg-6">
            <oi-time-series-chart
              [title]="chart.title"
              [data]="chart.data"
              [unit]="chart.unit"
              [steps]="chart.steps ?? false"
              [range]="timeRange"
              [markers]="markers()"
            />
          </div>
        }
      </div>
    } @else if (!loading()) {
      <div class="oi-grey-container empty mt-3" translate="chart.no-data"></div>
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MetricsRangeComponent, TimeSeriesChartComponent, TranslateDirective]
})
export class ConnectorMetricsHistoryComponent {
  private readonly metricsHistoryService = inject(MetricsHistoryService);
  private readonly auditService = inject(AuditService);
  private readonly translate = inject(TranslateService);
  private readonly auditMarkers = injectAuditMarkers();

  readonly owner = input.required<MetricsHistoryOwner>();
  readonly ownerId = input.required<string>();
  readonly range = signal<MetricsRange>(DEFAULT_METRICS_RANGE);

  private readonly history = rxResource({
    params: () => ({ owner: this.owner(), id: this.ownerId(), range: resolveMetricsRange(this.range()) }),
    stream: ({ params }) =>
      forkJoin({
        metrics: this.loadMetrics(params.owner, params.id, params.range),
        logCounts: this.metricsHistoryService.getLogCounts(params.range, [params.id]),
        // the markers are a bonus: the charts are shown without them
        audit: this.auditService.getHistory(AUDIT_ENTITY_TYPES[params.owner], params.id).pipe(catchError(() => of([])))
      }).pipe(
        map(({ metrics, logCounts, audit }): LoadedHistory => ({
          range: { start: metrics.history.start, end: metrics.history.end },
          metrics,
          logCounts,
          markers: this.auditMarkers(audit, params.range)
        }))
      )
  });

  readonly loading = this.history.isLoading;
  private readonly loaded = computed(() => (this.history.hasValue() ? this.history.value() : null));
  readonly timeRange = computed(() => {
    const loaded = this.loaded();
    return loaded ? { start: Date.parse(loaded.range.start), end: Date.parse(loaded.range.end) } : null;
  });
  readonly markers = computed(() => this.loaded()?.markers ?? []);
  readonly charts = computed(() => {
    const loaded = this.loaded();
    return loaded ? this.buildCharts(loaded) : [];
  });

  private loadMetrics(owner: MetricsHistoryOwner, id: string, range: MetricsTimeRange): Observable<ConnectorMetrics> {
    switch (owner) {
      case 'south':
        return this.metricsHistoryService.getSouthMetrics(range, [id]).pipe(map(history => ({ owner, history })));
      case 'north':
        return this.metricsHistoryService.getNorthMetrics(range, [id]).pipe(map(history => ({ owner, history })));
      case 'history-query':
        return this.metricsHistoryService.getHistoryQueryMetrics(range, [id]).pipe(map(history => ({ owner, history })));
    }
  }

  private buildCharts(loaded: LoadedHistory): Array<ChartDefinition> {
    const chart = <T extends { periodStart: string }>(
      key: string,
      unit: ChartUnit,
      history: MetricsHistoryDTO<T>,
      series: Array<[label: string, value: (period: T) => number | null]>,
      options: SeriesOptions & { steps?: boolean } = {}
    ): ChartDefinition => {
      const timestamps = timelineOf(history);
      return {
        key,
        title: this.translate.instant(`metrics-history.charts.${key}`),
        unit,
        steps: options.steps,
        data: {
          timestamps,
          series: series.map(([label, value]): ChartSeries => ({
            label: this.translate.instant(`metrics-history.series.${label}`),
            values: seriesValues(history, timestamps, () => true, value, options)
          }))
        }
      };
    };
    const logs = chart(
      'logs',
      'count',
      loaded.logCounts,
      [
        ['warnings', period => period.warnCount],
        ['errors', period => period.errorCount]
      ],
      // only the periods with warnings or errors are stored
      { steps: true, missing: 0 }
    );
    const metrics = loaded.metrics;
    switch (metrics.owner) {
      case 'south': {
        const files = chart('files-retrieved', 'rate', metrics.history, [['files', period => period.filesRetrieved]], { perMinute: true });
        return [
          chart('values-retrieved', 'rate', metrics.history, [['values', period => period.valuesRetrieved]], { perMinute: true }),
          // most connectors retrieve values or files, not both
          ...(hasValues(files.data.series) ? [files] : []),
          chart(
            'runs',
            'count',
            metrics.history,
            [
              ['runs', period => period.runCount],
              ['run-failures', period => period.runFailures]
            ],
            { steps: true }
          ),
          logs
        ];
      }
      case 'north':
        return [
          chart('contents-sent', 'rate', metrics.history, [['contents', period => period.contentsSent]], { perMinute: true }),
          chart('cache', 'bytes', metrics.history, [
            ['cache', period => period.cacheSize],
            ['error', period => period.errorSize],
            ['archive', period => period.archiveSize]
          ]),
          chart('backlog', 'count', metrics.history, [['waiting', period => period.contentsWaiting]]),
          chart('backlog-to-transform', 'count', metrics.history, [['waiting', period => period.contentsToTransform]]),
          chart('delivery-delay', 'duration', metrics.history, [
            ['average', period => period.deliveryDelayAverage],
            ['max', period => period.deliveryDelayMax]
          ]),
          logs
        ];
      case 'history-query':
        return [
          chart('progress', 'percent', metrics.history, [['progress', period => period.progress]]),
          chart('values-retrieved', 'rate', metrics.history, [['values', period => period.valuesRetrieved]], { perMinute: true }),
          chart('contents-sent', 'rate', metrics.history, [['contents', period => period.contentsSent]], { perMinute: true }),
          chart('cache', 'bytes', metrics.history, [
            ['cache', period => period.cacheSize],
            ['error', period => period.errorSize],
            ['archive', period => period.archiveSize]
          ]),
          logs
        ];
    }
  }
}
