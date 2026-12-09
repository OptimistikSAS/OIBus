import type { TransformerRecordListToOianalyticsSettings } from '../../../shared/model/connector/transformer-settings.model';

import type { ILogger } from '../../model/logger.model';
import type { PointValueLike } from '../../service/oia/compact-time-values';
import { toCompactTimeValues } from '../../service/oia/compact-time-values';
import { createFieldProcess, createStringFieldProcess } from '../field-process';
import type { Row } from './point-record';
import { readInstant, readPointId, readValue } from './point-record';

/** The options of an OIAnalytics payload: where to read its references, timestamps and values */
export type OIAnalyticsPayloadSettings = Pick<TransformerRecordListToOianalyticsSettings, 'reference' | 'timestamp' | 'value'>;

/**
 * Reads the reference, timestamp and value fields of each row, for the OIAnalytics compact format
 * `{ timestamps, values, references }`: the references, timestamps and values processed by their operations - the
 * timestamps must then be ISO date times, rounded down by their date time conversion if needed. Rows without reference,
 * value or valid timestamp, or whose value the operations fail on, are skipped, with a single warning; a reference the
 * operations fail on is kept as is.
 */
export function toOIAnalyticsPayload(
  rows: Iterable<Row>,
  settings: OIAnalyticsPayloadSettings,
  logger: ILogger
): { content: ReturnType<typeof toCompactTimeValues>; numberOfElement: number } {
  const { reference, timestamp: timestampOptions, value: valueOptions } = settings;
  const processTimestamp = createFieldProcess(timestampOptions.timestampProcess, `timestamp "${timestampOptions.timestampField}"`, logger);
  const processValue = createFieldProcess(valueOptions.valueProcess, `value "${valueOptions.valueField}"`, logger);
  const values: Array<PointValueLike> = [];
  let skippedRows = 0;
  for (const row of rows) {
    const pointId = readPointId(row, reference.referenceField);
    const timestamp = readInstant(row, timestampOptions.timestampField, processTimestamp);
    const value = readValue(row, valueOptions.valueField);
    if (pointId === null || timestamp === null || value === null) {
      skippedRows++;
      continue;
    }
    const processedValue = processValue(value);
    if (processedValue === null) {
      skippedRows++;
      continue;
    }
    values.push({ pointId, timestamp, value: processedValue });
  }
  if (skippedRows > 0) {
    logger.warn(
      `${skippedRows} record(s) skipped: missing "${reference.referenceField}", "${timestampOptions.timestampField}" or "${valueOptions.valueField}" value, or invalid timestamp`
    );
  }
  return {
    content: toCompactTimeValues(
      values,
      undefined,
      createStringFieldProcess(reference.referenceProcess, `reference "${reference.referenceField}"`, logger)
    ),
    numberOfElement: values.length
  };
}
