import { HttpClient } from '@angular/common/http';
import { inject, Service } from '@angular/core';

import { Observable } from 'rxjs';

import { Instant } from '@oibus/shared/common/types';
import {
  EngineMetricsPeriodDTO,
  HistoryQueryMetricsPeriodDTO,
  LogCountsPeriodDTO,
  MetricsHistoryDTO,
  NorthMetricsPeriodDTO,
  SouthMetricsPeriodDTO
} from '@oibus/shared/internal/metrics-history.model';

/** A time range of the metrics history: the start is included, the end excluded */
export interface MetricsTimeRange {
  start: Instant;
  end: Instant;
}

/** Reads the metrics history kept by OIBus, downsampled by the backend for charts */
@Service()
export class MetricsHistoryService {
  private readonly http = inject(HttpClient);

  getEngineMetrics(range: MetricsTimeRange): Observable<MetricsHistoryDTO<EngineMetricsPeriodDTO>> {
    return this.http.get<MetricsHistoryDTO<EngineMetricsPeriodDTO>>('/internal/api/metrics-history/engine', { params: { ...range } });
  }

  /** The warnings and errors of the scopes given, of all of them when none is */
  getLogCounts(range: MetricsTimeRange, scopeIds: Array<string> = []): Observable<MetricsHistoryDTO<LogCountsPeriodDTO>> {
    return this.http.get<MetricsHistoryDTO<LogCountsPeriodDTO>>('/internal/api/metrics-history/logs', {
      params: toParams(range, 'scopeIds', scopeIds)
    });
  }

  getSouthMetrics(range: MetricsTimeRange, ids: Array<string> = []): Observable<MetricsHistoryDTO<SouthMetricsPeriodDTO>> {
    return this.http.get<MetricsHistoryDTO<SouthMetricsPeriodDTO>>('/internal/api/metrics-history/south', {
      params: toParams(range, 'ids', ids)
    });
  }

  getNorthMetrics(range: MetricsTimeRange, ids: Array<string> = []): Observable<MetricsHistoryDTO<NorthMetricsPeriodDTO>> {
    return this.http.get<MetricsHistoryDTO<NorthMetricsPeriodDTO>>('/internal/api/metrics-history/north', {
      params: toParams(range, 'ids', ids)
    });
  }

  getHistoryQueryMetrics(range: MetricsTimeRange, ids: Array<string> = []): Observable<MetricsHistoryDTO<HistoryQueryMetricsPeriodDTO>> {
    return this.http.get<MetricsHistoryDTO<HistoryQueryMetricsPeriodDTO>>('/internal/api/metrics-history/history-queries', {
      params: toParams(range, 'ids', ids)
    });
  }
}

const toParams = (range: MetricsTimeRange, idsParam: string, ids: Array<string>): Record<string, string> =>
  ids.length ? { ...range, [idsParam]: ids.join(',') } : { ...range };
