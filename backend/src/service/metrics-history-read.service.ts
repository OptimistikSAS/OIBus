import { DateTime } from 'luxon';

import type { Instant } from '../../shared/model/common/types';
import type {
  EngineMetricsPeriodDTO,
  HistoryQueryMetricsPeriodDTO,
  LogCountsPeriodDTO,
  MetricsHistoryDTO,
  NorthMetricsPeriodDTO,
  SouthMetricsPeriodDTO
} from '../../shared/model/internal/metrics-history.model';

import type { MetricsHistorySearchParam } from '../model/metrics-history.model';
import { OIBusValidationError } from '../model/types';
import type MetricsHistoryRepository from '../repository/metrics/metrics-history.repository';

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
 * Longest time range read at once: a longer one is read in several queries, letting the data stream run in between
 * (50 to 90 ms for a day of 50 connectors, where a month at once blocks the event loop for 2 s)
 */
const CHUNK_DURATION = DAY;

/** Lets the other callbacks of the event loop (the data stream) run */
const yieldToEventLoop = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

/**
 * The shortest bucket duration, not shorter than the recorded period, keeping a range under MAX_POINTS buckets (one
 * more bucket is read when the range does not start on a bucket)
 */
export const bucketDurationFor = (range: number, period: number): number =>
  BUCKET_DURATIONS.find(duration => duration >= period && Math.ceil(range / duration) < MAX_POINTS) ??
  Math.ceil(range / (MAX_POINTS - 1) / DAY) * DAY;

/** Reads the metrics history kept by MetricsHistoryService, downsampled for charts. It never changes the history. */
export default class MetricsHistoryReadService {
  /** The turn of the last read queued: the reads of all the requests take turns, one per turn of the event loop */
  private lastTurn: Promise<void> = Promise.resolve();

  private readonly metricsHistoryRepository: MetricsHistoryRepository;

  constructor(metricsHistoryRepository: MetricsHistoryRepository) {
    this.metricsHistoryRepository = metricsHistoryRepository;
  }

  getEngineMetrics(
    start: Instant | undefined,
    end: Instant | undefined,
    signal?: AbortSignal
  ): Promise<MetricsHistoryDTO<EngineMetricsPeriodDTO>> {
    return this.read(start, end, [], ENGINE_PERIOD, signal, searchParams =>
      this.metricsHistoryRepository.findEngineMetrics(searchParams).map(period => ({ ...period }))
    );
  }

  getLogCounts(
    start: Instant | undefined,
    end: Instant | undefined,
    scopeIds: Array<string>,
    signal?: AbortSignal
  ): Promise<MetricsHistoryDTO<LogCountsPeriodDTO>> {
    return this.read(start, end, scopeIds, ENGINE_PERIOD, signal, searchParams =>
      this.metricsHistoryRepository.findLogCounts(searchParams).map(period => ({ ...period }))
    );
  }

  getSouthMetrics(
    start: Instant | undefined,
    end: Instant | undefined,
    southIds: Array<string>,
    signal?: AbortSignal
  ): Promise<MetricsHistoryDTO<SouthMetricsPeriodDTO>> {
    return this.read(start, end, southIds, CONNECTOR_PERIOD, signal, searchParams =>
      this.metricsHistoryRepository.findSouthMetrics(searchParams).map(period => ({ ...period }))
    );
  }

  getNorthMetrics(
    start: Instant | undefined,
    end: Instant | undefined,
    northIds: Array<string>,
    signal?: AbortSignal
  ): Promise<MetricsHistoryDTO<NorthMetricsPeriodDTO>> {
    return this.read(start, end, northIds, CONNECTOR_PERIOD, signal, searchParams =>
      this.metricsHistoryRepository.findNorthMetrics(searchParams).map(period => ({ ...period }))
    );
  }

  getHistoryQueryMetrics(
    start: Instant | undefined,
    end: Instant | undefined,
    historyQueryIds: Array<string>,
    signal?: AbortSignal
  ): Promise<MetricsHistoryDTO<HistoryQueryMetricsPeriodDTO>> {
    return this.read(start, end, historyQueryIds, CONNECTOR_PERIOD, signal, searchParams =>
      this.metricsHistoryRepository.findHistoryQueryMetrics(searchParams).map(period => ({ ...period }))
    );
  }

  /**
   * Reads a range of the history (the last day until now by default), its start rounded down to a bucket so that the
   * first bucket is complete. A long range is read a day at a time (whole buckets), each read taking its turn after
   * those of the other requests (see nextTurn): the history is never read at the expense of the data stream. The reads
   * stop when `signal` is aborted.
   */
  private async read<T>(
    start: Instant | undefined,
    end: Instant | undefined,
    ids: Array<string>,
    period: number,
    signal: AbortSignal | undefined,
    find: (searchParams: MetricsHistorySearchParam) => Array<T>
  ): Promise<MetricsHistoryDTO<T>> {
    const endTime = end ? DateTime.fromISO(end) : DateTime.now();
    const startTime = start ? DateTime.fromISO(start) : endTime.minus(DEFAULT_RANGE);
    if (!startTime.isValid || !endTime.isValid) {
      throw new OIBusValidationError(`Invalid time range: "${start}" to "${end}"`);
    }
    if (startTime >= endTime) {
      throw new OIBusValidationError(`The start of the time range (${start}) must be before its end (${end})`);
    }
    const bucketDuration = bucketDurationFor(endTime.toMillis() - startTime.toMillis(), period);
    // rounded down before the epoch too (where % is negative)
    const alignedStart = Math.floor(startTime.toMillis() / bucketDuration) * bucketDuration;
    const endMillis = endTime.toMillis();
    const chunkDuration = Math.max(1, Math.floor(CHUNK_DURATION / bucketDuration)) * bucketDuration;
    const periods: Array<T> = [];
    for (let chunkStart = alignedStart; chunkStart < endMillis; chunkStart += chunkDuration) {
      await this.nextTurn();
      // nobody waits for the rest (the request was aborted)
      if (signal?.aborted) break;
      const chunk = find({
        start: new Date(chunkStart).toISOString(),
        end: new Date(Math.min(chunkStart + chunkDuration, endMillis)).toISOString(),
        bucketDuration,
        ids
      });
      for (const period of chunk) periods.push(period);
    }
    return { start: new Date(alignedStart).toISOString(), end: endTime.toUTC().toISO()!, bucketDuration, periods };
  }

  /**
   * Resolves at the next turn of the event loop that no other read has taken: whatever the number of requests, a single
   * read runs per turn, the other callbacks (the data stream) running in between
   */
  private nextTurn(): Promise<void> {
    const turn = this.lastTurn.then(yieldToEventLoop);
    this.lastTurn = turn;
    return turn;
  }
}
