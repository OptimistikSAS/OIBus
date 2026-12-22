import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslateDirective, TranslateService } from '@ngx-translate/core';
import { catchError, forkJoin, map, of } from 'rxjs';

import {
  EngineMetricsPeriodDTO,
  HistoryQueryMetricsPeriodDTO,
  LogCountsPeriodDTO,
  MetricsHistoryDTO,
  NorthMetricsPeriodDTO,
  SouthMetricsPeriodDTO
} from '@oibus/shared/api/metrics-history.model';
import { Page } from '@oibus/shared/common/types';
import { AuditLogDTO } from '@oibus/shared/internal/audit.model';

import { AuditService } from '../services/audit.service';
import { HistoryQueryService } from '../services/history-query.service';
import { MetricsHistoryService, MetricsTimeRange } from '../services/metrics-history.service';
import { NorthConnectorService } from '../services/north-connector.service';
import { SouthConnectorService } from '../services/south-connector.service';
import { injectAuditMarkers } from '../shared/chart/audit-markers';
import {
  ChartDefinition,
  ChartMarker,
  ChartSeries,
  ChartUnit,
  entitySeries,
  hasValues,
  SeriesOptions,
  seriesValues,
  shownEntities,
  timelineOf
} from '../shared/chart/chart';
import { DEFAULT_METRICS_RANGE, isMetricsRangePreset, MetricsRange, resolveMetricsRange } from '../shared/chart/metrics-range';
import { MetricsRangeComponent } from '../shared/chart/metrics-range.component';
import { TimeSeriesChartComponent } from '../shared/chart/time-series-chart.component';
import { EmptyStateComponent } from '../shared/empty-state/empty-state.component';
import { emptyPage } from '../shared/utils/page.utils';

interface Entity {
  id: string;
  label: string;
}

interface MonitoringData {
  range: MetricsTimeRange;
  engine: MetricsHistoryDTO<EngineMetricsPeriodDTO>;
  logCounts: MetricsHistoryDTO<LogCountsPeriodDTO>;
  south: MetricsHistoryDTO<SouthMetricsPeriodDTO>;
  north: MetricsHistoryDTO<NorthMetricsPeriodDTO>;
  historyQueries: MetricsHistoryDTO<HistoryQueryMetricsPeriodDTO>;
  audit: Page<AuditLogDTO>;
  markers: Array<ChartMarker>;
  names: { south: Map<string, string>; north: Map<string, string>; historyQueries: Map<string, string> };
}

export interface MonitoringSection {
  key: 'engine' | 'logs' | 'south' | 'north' | 'history-queries';
  charts: Array<ChartDefinition>;
}

/** The entities of the periods, named after the given names (their id when deleted), sorted by name */
function entitiesOf<T>(periods: Array<T>, idOf: (period: T) => string, names: Map<string, string>): Array<Entity> {
  return [...new Set(periods.map(idOf))]
    .map(id => ({ id, label: names.get(id) ?? id }))
    .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

/**
 * The history of the metrics of OIBus over a time range: the engine and its host, the warnings and errors logged, the
 * throughput and cache of the connectors, the progress of the history queries. The configuration changes of the
 * audit trail are shown as markers on the time axis.
 */
@Component({
  selector: 'oi-monitoring',
  templateUrl: './monitoring.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective, MetricsRangeComponent, TimeSeriesChartComponent, EmptyStateComponent]
})
export class MonitoringComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly translate = inject(TranslateService);
  private readonly metricsHistoryService = inject(MetricsHistoryService);
  private readonly auditService = inject(AuditService);
  private readonly southConnectorService = inject(SouthConnectorService);
  private readonly northConnectorService = inject(NorthConnectorService);
  private readonly historyQueryService = inject(HistoryQueryService);
  private readonly auditMarkers = injectAuditMarkers();

  /** The range of the query params, so that the page can be bookmarked and reloaded */
  private readonly queryParams = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });
  readonly range = computed<MetricsRange>(() => {
    const params = this.queryParams();
    const preset = params.get('range');
    if (!isMetricsRangePreset(preset)) {
      return DEFAULT_METRICS_RANGE;
    }
    return preset === 'custom' ? { preset, start: params.get('start'), end: params.get('end') } : { preset, start: null, end: null };
  });
  /** Incremented by a refresh, which reads the same range again up to now */
  private readonly refreshes = signal(0);

  private readonly data = rxResource({
    params: () => {
      this.refreshes();
      return resolveMetricsRange(this.range());
    },
    stream: ({ params: range }) =>
      forkJoin({
        engine: this.metricsHistoryService.getEngineMetrics(range),
        logCounts: this.metricsHistoryService.getLogCounts(range),
        south: this.metricsHistoryService.getSouthMetrics(range),
        north: this.metricsHistoryService.getNorthMetrics(range),
        historyQueries: this.metricsHistoryService.getHistoryQueryMetrics(range),
        // the markers and names are a bonus: the charts are shown without them
        audit: this.auditService
          .search({ start: range.start, end: range.end, page: 0 })
          .pipe(catchError(() => of(emptyPage<AuditLogDTO>()))),
        souths: this.southConnectorService.list().pipe(catchError(() => of([]))),
        norths: this.northConnectorService.list().pipe(catchError(() => of([]))),
        historyQueryList: this.historyQueryService.list().pipe(catchError(() => of([])))
      }).pipe(
        map(({ souths, norths, historyQueryList, ...history }): MonitoringData => ({
          ...history,
          range,
          markers: this.auditMarkers(history.audit.content, range),
          names: {
            south: new Map(souths.map(south => [south.id, south.name])),
            north: new Map(norths.map(north => [north.id, north.name])),
            historyQueries: new Map(historyQueryList.map(historyQuery => [historyQuery.id, historyQuery.name]))
          }
        }))
      )
  });

  readonly loading = this.data.isLoading;
  private readonly loaded = computed(() => (this.data.hasValue() ? this.data.value() : null));
  readonly timeRange = computed(() => {
    const loaded = this.loaded();
    return loaded ? { start: Date.parse(loaded.range.start), end: Date.parse(loaded.range.end) } : null;
  });
  readonly markers = computed(() => this.loaded()?.markers ?? []);
  /** The configuration changes shown are the latest ones of a page of the audit trail */
  readonly truncatedMarkers = computed(() => {
    const audit = this.loaded()?.audit;
    return audit && audit.totalPages > 1 ? audit.content.length : null;
  });
  readonly sections = computed(() => {
    const loaded = this.loaded();
    return loaded ? this.buildSections(loaded) : [];
  });

  changeRange(range: MetricsRange): void {
    const current = this.range();
    if (range.preset === current.preset && range.start === current.start && range.end === current.end) {
      // the same query params do not navigate
      this.refreshes.update(count => count + 1);
      return;
    }
    this.router.navigate([], {
      queryParams: { range: range.preset, start: range.start ?? undefined, end: range.end ?? undefined }
    });
  }

  private buildSections(data: MonitoringData): Array<MonitoringSection> {
    const title = (key: string) => this.translate.instant(`metrics-history.charts.${key}`);
    const label = (key: string) => this.translate.instant(`metrics-history.series.${key}`);
    const othersLabel = label('others');

    /** A chart of several metrics of the engine */
    const engineChart = (key: string, unit: ChartUnit, series: Array<[string, (period: EngineMetricsPeriodDTO) => number | null]>) => {
      const timestamps = timelineOf(data.engine);
      return {
        key,
        title: title(key),
        unit,
        data: {
          timestamps,
          series: series.map(([seriesKey, value]): ChartSeries => ({
            label: label(seriesKey),
            values: seriesValues(data.engine, timestamps, () => true, value)
          }))
        }
      };
    };

    /** A chart of a metric with a series per entity */
    const entityChart = <T extends { periodStart: string }>(
      key: string,
      unit: ChartUnit,
      history: MetricsHistoryDTO<T>,
      entities: Array<Entity>,
      idOf: (period: T) => string,
      value: (period: T) => number | null,
      options: SeriesOptions & { steps?: boolean; additive?: boolean } = {}
    ): ChartDefinition => {
      const timestamps = timelineOf(history);
      const shown = shownEntities(entities.length, options.additive);
      return {
        key,
        // the entities left out are told (those added up are in the others)
        title:
          options.additive === false && shown < entities.length
            ? this.translate.instant('monitoring.top-entities', { title: title(key), count: shown, total: entities.length })
            : title(key),
        unit,
        steps: options.steps,
        data: { timestamps, series: entitySeries(history, timestamps, entities, idOf, value, { ...options, othersLabel }) }
      };
    };

    const scopeKey = (period: LogCountsPeriodDTO) => `${period.scopeType}:${period.scopeId}`;
    const scopes = entitiesOf(
      data.logCounts.periods,
      scopeKey,
      new Map(
        data.logCounts.periods.map(period => [
          scopeKey(period),
          period.scopeName ?? this.translate.instant(`enums.scope-types.${period.scopeType}`)
        ])
      )
    );
    const souths = entitiesOf(data.south.periods, period => period.southId, data.names.south);
    const norths = entitiesOf(data.north.periods, period => period.northId, data.names.north);
    const historyQueries = entitiesOf(data.historyQueries.periods, period => period.historyQueryId, data.names.historyQueries);

    const filesRetrieved = entityChart(
      'files-retrieved',
      'rate',
      data.south,
      souths,
      period => period.southId,
      period => period.filesRetrieved,
      {
        perMinute: true
      }
    );
    return [
      {
        key: 'engine',
        charts: [
          engineChart('cpu', 'percent', [
            ['process-cpu', period => period.cpuAverage],
            ['system-cpu', period => period.systemCpuAverage]
          ]),
          engineChart('memory', 'bytes', [
            ['rss', period => period.rssAverage],
            ['heap-total', period => period.heapTotalAverage],
            ['heap-used', period => period.heapUsedAverage]
          ]),
          engineChart('event-loop-utilization', 'percent', [['event-loop-utilization', period => period.eventLoopUtilization]]),
          engineChart('event-loop-delay', 'duration', [
            ['p99', period => period.eventLoopDelayP99],
            ['max', period => period.eventLoopDelayMax]
          ]),
          engineChart('disk', 'bytes', [['disk-free', period => period.diskFree]]),
          engineChart('databases', 'bytes', [
            ['config-database', period => period.configDatabaseSize],
            ['cache-database', period => period.cacheDatabaseSize],
            ['logs-database', period => period.logsDatabaseSize],
            ['metrics-database', period => period.metricsDatabaseSize]
          ])
        ]
      },
      {
        key: 'logs',
        charts: [
          // only the periods with warnings or errors are stored
          entityChart('errors', 'count', data.logCounts, scopes, scopeKey, period => period.errorCount, { steps: true, missing: 0 }),
          entityChart('warnings', 'count', data.logCounts, scopes, scopeKey, period => period.warnCount, { steps: true, missing: 0 })
        ]
      },
      {
        key: 'south',
        charts: [
          entityChart(
            'values-retrieved',
            'rate',
            data.south,
            souths,
            period => period.southId,
            period => period.valuesRetrieved,
            {
              perMinute: true
            }
          ),
          ...(hasValues(filesRetrieved.data.series) ? [filesRetrieved] : [])
        ]
      },
      {
        key: 'north',
        charts: [
          entityChart(
            'contents-sent',
            'rate',
            data.north,
            norths,
            period => period.northId,
            period => period.contentsSent,
            {
              perMinute: true
            }
          ),
          entityChart(
            'cache',
            'bytes',
            data.north,
            norths,
            period => period.northId,
            period => period.cacheSize
          ),
          entityChart(
            'backlog',
            'count',
            data.north,
            norths,
            period => period.northId,
            period => period.contentsWaiting
          ),
          entityChart(
            'backlog-to-transform',
            'count',
            data.north,
            norths,
            period => period.northId,
            period => period.contentsToTransform
          ),
          entityChart(
            'delivery-delay',
            'duration',
            data.north,
            norths,
            period => period.northId,
            period => period.deliveryDelayAverage,
            {
              additive: false
            }
          )
        ]
      },
      {
        key: 'history-queries',
        charts: [
          entityChart(
            'progress',
            'percent',
            data.historyQueries,
            historyQueries,
            period => period.historyQueryId,
            period => period.progress,
            {
              additive: false
            }
          ),
          entityChart(
            'values-retrieved',
            'rate',
            data.historyQueries,
            historyQueries,
            period => period.historyQueryId,
            period => period.valuesRetrieved,
            { perMinute: true }
          )
        ]
      }
    ];
  }
}
