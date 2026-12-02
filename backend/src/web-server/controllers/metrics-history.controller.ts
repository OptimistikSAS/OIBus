import { Controller, Get, Query, Request, Route, Tags } from 'tsoa';

import {
  EngineMetricsPeriodDTO,
  HistoryQueryMetricsPeriodDTO,
  LogCountsPeriodDTO,
  MetricsHistoryDTO,
  NorthMetricsPeriodDTO,
  SouthMetricsPeriodDTO
} from '../../../shared/model/api/metrics-history.model';
import { Instant } from '../../../shared/model/common/types';

import { CustomExpressRequest } from '../express';

/** The ids of a comma-separated list, none when it is missing or empty */
const toIds = (ids: string | undefined): Array<string> =>
  ids
    ? ids
        .split(',')
        .map(id => id.trim())
        .filter(id => id !== '')
    : [];

@Route('/api/metrics-history')
@Tags('Metrics history')
/**
 * Metrics History API
 * @description Endpoints reading the history of the metrics of the engine, the connectors and the history queries, and
 * of the warnings and errors logged. The periods recorded are grouped into larger buckets on long time ranges, so that a
 * series never holds more than about 500 points.
 */
export class MetricsHistoryController extends Controller {
  /**
   * Retrieves the metrics of the engine and of its host (CPU, memory, event loop, disk, databases, link with
   * OIAnalytics) over a time range, recorded every 10 minutes.
   * @summary Get the engine metrics history
   * @param start ISO 8601 start of the time range. Defaults to a day before its end.
   * @param end ISO 8601 end of the time range (excluded). Defaults to now.
   * @returns {MetricsHistoryDTO<EngineMetricsPeriodDTO>} The engine metrics, by bucket
   */
  @Get('/engine')
  getEngineMetrics(
    @Request() request: CustomExpressRequest,
    @Query() start?: Instant,
    @Query() end?: Instant
  ): Promise<MetricsHistoryDTO<EngineMetricsPeriodDTO>> {
    return request.services.metricsHistoryReadService.getEngineMetrics(start, end);
  }

  /**
   * Retrieves the number of warnings and errors logged by each scope (connector, history query, internal service)
   * over a time range, recorded every 10 minutes.
   * @summary Get the history of the warnings and errors logged
   * @param start ISO 8601 start of the time range. Defaults to a day before its end.
   * @param end ISO 8601 end of the time range (excluded). Defaults to now.
   * @param scopeIds Comma-separated list of the scope ids to read (e.g. `connector123,connector456`). All by default.
   * @returns {MetricsHistoryDTO<LogCountsPeriodDTO>} The warnings and errors, by bucket and scope
   */
  @Get('/logs')
  getLogCounts(
    @Request() request: CustomExpressRequest,
    @Query() start?: Instant,
    @Query() end?: Instant,
    @Query() scopeIds?: string
  ): Promise<MetricsHistoryDTO<LogCountsPeriodDTO>> {
    return request.services.metricsHistoryReadService.getLogCounts(start, end, toIds(scopeIds));
  }

  /**
   * Retrieves what the South connectors did (values and files retrieved, runs, connection) over a time range,
   * recorded every minute.
   * @summary Get the South connectors metrics history
   * @param start ISO 8601 start of the time range. Defaults to a day before its end.
   * @param end ISO 8601 end of the time range (excluded). Defaults to now.
   * @param ids Comma-separated list of the South connector ids to read. All by default.
   * @returns {MetricsHistoryDTO<SouthMetricsPeriodDTO>} The South metrics, by bucket and connector
   */
  @Get('/south')
  getSouthMetrics(
    @Request() request: CustomExpressRequest,
    @Query() start?: Instant,
    @Query() end?: Instant,
    @Query() ids?: string
  ): Promise<MetricsHistoryDTO<SouthMetricsPeriodDTO>> {
    return request.services.metricsHistoryReadService.getSouthMetrics(start, end, toIds(ids));
  }

  /**
   * Retrieves what the North connectors did (contents sent, delivery delay, connection) and the state of their cache
   * over a time range, recorded every minute.
   * @summary Get the North connectors metrics history
   * @param start ISO 8601 start of the time range. Defaults to a day before its end.
   * @param end ISO 8601 end of the time range (excluded). Defaults to now.
   * @param ids Comma-separated list of the North connector ids to read. All by default.
   * @returns {MetricsHistoryDTO<NorthMetricsPeriodDTO>} The North metrics, by bucket and connector
   */
  @Get('/north')
  getNorthMetrics(
    @Request() request: CustomExpressRequest,
    @Query() start?: Instant,
    @Query() end?: Instant,
    @Query() ids?: string
  ): Promise<MetricsHistoryDTO<NorthMetricsPeriodDTO>> {
    return request.services.metricsHistoryReadService.getNorthMetrics(start, end, toIds(ids));
  }

  /**
   * Retrieves the progress of the history queries, what their South retrieved and their North sent, and the state of
   * their cache over a time range, recorded every minute.
   * @summary Get the history queries metrics history
   * @param start ISO 8601 start of the time range. Defaults to a day before its end.
   * @param end ISO 8601 end of the time range (excluded). Defaults to now.
   * @param ids Comma-separated list of the history query ids to read. All by default.
   * @returns {MetricsHistoryDTO<HistoryQueryMetricsPeriodDTO>} The history query metrics, by bucket and history query
   */
  @Get('/history-queries')
  getHistoryQueryMetrics(
    @Request() request: CustomExpressRequest,
    @Query() start?: Instant,
    @Query() end?: Instant,
    @Query() ids?: string
  ): Promise<MetricsHistoryDTO<HistoryQueryMetricsPeriodDTO>> {
    return request.services.metricsHistoryReadService.getHistoryQueryMetrics(start, end, toIds(ids));
  }
}
