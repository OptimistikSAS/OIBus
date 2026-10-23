import { ReadStream } from 'node:fs';
import { Readable } from 'node:stream';

import { DateTime } from 'luxon';

import { DateTimeType } from '../../../../shared/model/common/types';
import { TransformerJsonToOianalyticsSettings } from '../../../../shared/model/connector/transformer-settings.model';
import { CacheMetadata } from '../../../../shared/model/domain/engine.model';

import { CacheMetadataSource } from '../../../model/engine.model';
import { Instant } from '../../../model/types';
import { toCompactTimeValues } from '../../../service/oia/compact-time-values';
import { convertDateTime, generateRandomId, injectIndices, streamToString } from '../../../service/utils';
import { createStringFieldProcess } from '../../field-process';
import { resolveJsonPath, resolveJsonPathRows } from '../../json-path';
import OIBusTransformer from '../../oibus-transformer';

export default class JSONToOIAnalyticsTransformer extends OIBusTransformer {
  public static transformerName = 'json-to-oianalytics';

  /**
   * Stream entry point — kept for callers that hand us a stream (e.g. file-on-disk paths), whose content may be large:
   * same result as `transformInMemory`, batch by batch.
   */
  async transform(
    data: ReadStream | Readable,
    _source: CacheMetadataSource,
    _filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    let content: object | string = JSON.parse(await streamToString(data));
    if (typeof content === 'string') {
      content = JSON.parse(content) as object;
    }
    const rows = resolveJsonPathRows(this.options.rowIteratorPath, content);
    const toTimeValue = this.createRowMapper(content);
    const output = new JsonArrayBuilder();
    for (let start = 0; start < rows.length; start += ROWS_PER_BATCH) {
      if (start > 0) await yieldToEventLoop();
      output.add(rows.slice(start, start + ROWS_PER_BATCH).map(toTimeValue));
    }
    return { output: output.toBuffer(), metadata: this.createMetadata(output.length) };
  }

  /**
   * In-memory fast path. The any-content payload reaching the North is already a serialised JSON
   * string, so tolerate both a parsed object and the raw string. Each row matched by
   * `rowIteratorPath` is mapped to an OIAnalytics time-value, and the result is sent in the OIAnalytics compact format
   * `{ timestamps, values, references }`.
   */
  override transformInMemory(
    data: unknown,
    _source: CacheMetadataSource,
    _filename: string | null
  ): Promise<{ metadata: CacheMetadata; output: Buffer }> {
    const content: object = typeof data === 'string' ? (JSON.parse(data) as object) : (data as object);

    const rows = resolveJsonPathRows(this.options.rowIteratorPath, content);
    const referenceProcess = createStringFieldProcess(this.options.referenceProcess);

    const values = rows.map(row => {
      const pointId = resolveJsonPath(injectIndices(this.options.pointId, row.indices), content);
      const value = resolveJsonPath(injectIndices(this.options.value, row.indices), content);
      const rawTimestamp = resolveJsonPath(injectIndices(this.options.timestamp, row.indices), content);

      return {
        pointId: String(pointId),
        timestamp: this.formatInstant(this.toInstant(rawTimestamp), this.options.datetimeSettings?.outputPrecision ?? 'ms'),
        value
      };
    });
  }

  private createRowMapper(content: object) {
    const getPointId = createRowPathResolver(this.options.pointId);
    const getValue = createRowPathResolver(this.options.value);
    const getTimestamp = createRowPathResolver(this.options.timestamp);
    const precision = this.options.datetimeSettings?.outputPrecision ?? 'ms';
    return ({ indices }: { indices: Array<number> }) => ({
      pointId: String(getPointId(indices, content)),
      timestamp: this.formatInstant(this.toInstant(getTimestamp(indices, content)), precision),
      data: { value: getValue(indices, content) }
    });
  }

  private createMetadata(numberOfElement: number): CacheMetadata {
    return {
      contentFile: `${generateRandomId(10)}.json`,
      contentSize: 0, // It will be set outside the transformer, once the file is written
      createdAt: '', // It will be set outside the transformer, once the file is written
      numberOfElement,
      contentType: 'oianalytics'
    };
    return Promise.resolve({
      output: Buffer.from(JSON.stringify(toCompactTimeValues(values, undefined, referenceProcess))),
      metadata
    });
  }

  /**
   * Parse the raw timestamp extracted from the payload into an ISO instant using the configured
   * datetime settings. Falls back to "now" when no timestamp could be resolved.
   */
  private toInstant(rawTimestamp: unknown): Instant {
    if (rawTimestamp === undefined || rawTimestamp === null) {
      return DateTime.now().toUTC().toISO()!;
    }
    const datetimeSettings = this.options.datetimeSettings;
    if (!datetimeSettings) {
      return DateTime.fromISO(String(rawTimestamp)).toUTC().toISO() ?? (DateTime.now().toUTC().toISO() as Instant);
    }
    return convertDateTime(
      rawTimestamp as string | number,
      {
        type: datetimeSettings.inputType as DateTimeType,
        timezone: datetimeSettings.inputTimezone,
        format: datetimeSettings.inputFormat,
        locale: datetimeSettings.inputLocale
      },
      { type: 'iso-string', timezone: 'UTC' }
    ) as Instant;
  }

  get options(): TransformerJsonToOianalyticsSettings {
    return this._options as TransformerJsonToOianalyticsSettings;
  }

  formatInstant(timestamp: Instant, precision: 'ms' | 's' | 'min' | 'hr'): Instant {
    switch (precision) {
      case 'hr':
        return DateTime.fromISO(timestamp).set({ minute: 0, second: 0, millisecond: 0 }).toUTC().toISO()!;
      case 'min':
        return DateTime.fromISO(timestamp).set({ second: 0, millisecond: 0 }).toUTC().toISO()!;
      case 's':
        return DateTime.fromISO(timestamp).set({ millisecond: 0 }).toUTC().toISO()!;
      case 'ms':
      default:
        return timestamp;
    }
  }
}
