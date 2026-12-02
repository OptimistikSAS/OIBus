import { DateTime } from 'luxon';

import {
  EngineMetricsPeriodDTO,
  HistoryQueryMetricsPeriodDTO,
  LogCountsPeriodDTO,
  MetricsHistoryDTO,
  NorthMetricsPeriodDTO,
  SouthMetricsPeriodDTO
} from '../../shared/model/api/metrics-history.model';
import { Instant } from '../../shared/model/common/types';

import { MetricsHistorySearchParam } from '../model/metrics-history.model';
import { OIBusValidationError } from '../model/types';
import MetricsHistoryRepository from '../repository/metrics/metrics-history.repository';

const MINUTE = 60_000;
const DAY = 1_440 * MINUTE;
/** Most points of a series returned: the periods are grouped into larger buckets beyond */
export const MAX_POINTS = 500;
/**
 * The bucket durations, aligned on the epoch: a bucket of an hour starts on the hour, a day at midnight UTC, a week on
 * a Thursday (UTC)
 */
const BUCKET_DURATIONS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1_440, 2_880, 10_080].map(minutes => minutes * MINUTE);
/** Length of a period recorded by the metrics history (see MetricsHistoryService) */
const CONNECTOR_PERIOD = MINUTE;
const ENGINE_PERIOD = 10 * MINUTE;
/** Time range read when none is given */
const DEFAULT_RANGE = DAY;

/**
 * The shortest bucket duration, not shorter than the recorded period, keeping a range under MAX_POINTS buckets (one
 * more bucket is read when the range does not start on a bucket)
 */
export const bucketDurationFor = (range: number, period: number): number =>
  BUCKET_DURATIONS.find(duration => duration >= period && Math.ceil(range / duration) < MAX_POINTS) ??
  Math.ceil(range / (MAX_POINTS - 1) / DAY) * DAY;

/** Reads the metrics history kept by MetricsHistoryService, downsampled for charts. It never changes the history. */
export default class MetricsHistoryReadService {
  constructor(private readonly metricsHistoryRepository: MetricsHistoryRepository) {}

  getEngineMetrics(start: Instant | undefined, end: Instant | undefined): MetricsHistoryDTO<EngineMetricsPeriodDTO> {
    return this.read(start, end, [], ENGINE_PERIOD, searchParams =>
      this.metricsHistoryRepository.findEngineMetrics(searchParams).map(period => ({ ...period }))
    );
  }

  getLogCounts(start: Instant | undefined, end: Instant | undefined, scopeIds: Array<string>): MetricsHistoryDTO<LogCountsPeriodDTO> {
    return this.read(start, end, scopeIds, ENGINE_PERIOD, searchParams =>
      this.metricsHistoryRepository.findLogCounts(searchParams).map(period => ({ ...period }))
    );
  }

  getSouthMetrics(start: Instant | undefined, end: Instant | undefined, southIds: Array<string>): MetricsHistoryDTO<SouthMetricsPeriodDTO> {
    return this.read(start, end, southIds, CONNECTOR_PERIOD, searchParams =>
      this.metricsHistoryRepository.findSouthMetrics(searchParams).map(period => ({ ...period }))
    );
  }

  getNorthMetrics(start: Instant | undefined, end: Instant | undefined, northIds: Array<string>): MetricsHistoryDTO<NorthMetricsPeriodDTO> {
    return this.read(start, end, northIds, CONNECTOR_PERIOD, searchParams =>
      this.metricsHistoryRepository.findNorthMetrics(searchParams).map(period => ({ ...period }))
    );
  }

  getHistoryQueryMetrics(
    start: Instant | undefined,
    end: Instant | undefined,
    historyQueryIds: Array<string>
  ): MetricsHistoryDTO<HistoryQueryMetricsPeriodDTO> {
    return this.read(start, end, historyQueryIds, CONNECTOR_PERIOD, searchParams =>
      this.metricsHistoryRepository.findHistoryQueryMetrics(searchParams).map(period => ({ ...period }))
    );
  }

  /**
   * Reads a range of the history (the last day until now by default), its start rounded down to a bucket so that the
   * first bucket is complete
   */
  private read<T>(
    start: Instant | undefined,
    end: Instant | undefined,
    ids: Array<string>,
    period: number,
    find: (searchParams: MetricsHistorySearchParam) => Array<T>
  ): MetricsHistoryDTO<T> {
    const endTime = end ? DateTime.fromISO(end) : DateTime.now();
    const startTime = start ? DateTime.fromISO(start) : endTime.minus(DEFAULT_RANGE);
    if (!startTime.isValid || !endTime.isValid) {
      throw new OIBusValidationError(`Invalid time range: "${start}" to "${end}"`);
    }
    if (startTime >= endTime) {
      throw new OIBusValidationError(`The start of the time range (${start}) must be before its end (${end})`);
    }
    const bucketDuration = bucketDurationFor(endTime.toMillis() - startTime.toMillis(), period);
    const alignedStart = startTime.toMillis() - (startTime.toMillis() % bucketDuration);
    const searchParams: MetricsHistorySearchParam = {
      start: new Date(alignedStart).toISOString(),
      end: endTime.toUTC().toISO()!,
      bucketDuration,
      ids
    };
    return { start: searchParams.start, end: searchParams.end, bucketDuration, periods: find(searchParams) };
  }
}
