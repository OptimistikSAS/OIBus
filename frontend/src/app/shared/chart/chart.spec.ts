import { describe, expect, test } from 'vitest';

import { MetricsHistoryDTO, SouthMetricsPeriodDTO } from '@oibus/shared/internal/metrics-history.model';

import testData from '../../../test/test-data';
import { entitySeries, formatChartValue, hasValues, seriesValues, shownEntities, timelineOf } from './chart';

const history = testData.metricsHistory.south;
const T0 = Date.parse('2026-01-01T00:00:00.000Z');
const T1 = Date.parse('2026-01-01T00:10:00.000Z');

describe('chart', () => {
  test('should build the timeline of the buckets of a history', () => {
    expect(timelineOf(history)).toEqual([T0, T1]);
    expect(timelineOf({ ...history, bucketDuration: 0 })).toEqual([]);
  });

  test('should place the values of the periods selected on the timeline, per minute if asked', () => {
    const timestamps = [T0, T1, T1 + 600_000];
    const south1 = (period: SouthMetricsPeriodDTO) => period.southId === 'southId1';

    expect(seriesValues(history, timestamps, south1, period => period.valuesRetrieved)).toEqual([6000, 3000, null]);
    expect(seriesValues(history, timestamps, south1, period => period.valuesRetrieved, { perMinute: true })).toEqual([600, 300, null]);
    expect(seriesValues(history, timestamps, south1, period => period.valuesRetrieved, { missing: 0 })).toEqual([6000, 3000, 0]);
    expect(
      seriesValues(
        history,
        timestamps,
        () => true,
        period => period.valuesRetrieved
      )
    ).toEqual([6100, 3000, null]);
    expect(seriesValues(history, timestamps, south1, period => period.runDurationMax && null)).toEqual([null, null, null]);
  });

  test('should make a series per entity', () => {
    const series = entitySeries(
      history,
      [T0, T1],
      [
        { id: 'southId1', label: 'South 1' },
        { id: 'southId2', label: 'South 2' }
      ],
      period => period.southId,
      period => period.filesRetrieved,
      { othersLabel: 'Others' }
    );

    expect(series).toEqual([
      { label: 'South 1', values: [0, 0] },
      { label: 'South 2', values: [3, null] }
    ]);
    expect(hasValues(series)).toBe(true);
    expect(hasValues([series[0]])).toBe(false);
  });

  test('should fold the entities beyond the colors into the others, keeping the largest', () => {
    const entities = Array.from({ length: 10 }, (_, index) => ({ id: `south${index}`, label: `South ${index}` }));
    const manyConnectors: MetricsHistoryDTO<SouthMetricsPeriodDTO> = {
      ...history,
      periods: entities.map((entity, index) => ({ ...history.periods[0], southId: entity.id, valuesRetrieved: index }))
    };
    const options = { othersLabel: 'Others' };

    const series = entitySeries(
      manyConnectors,
      [T0, T1],
      entities,
      period => period.southId,
      period => period.valuesRetrieved,
      options
    );

    expect(series.map(s => s.label)).toEqual(['South 3', 'South 4', 'South 5', 'South 6', 'South 7', 'South 8', 'South 9', 'Others']);
    expect(series[7].values).toEqual([0 + 1 + 2, null]);
    expect(
      entitySeries(
        manyConnectors,
        [T0],
        entities,
        period => period.southId,
        period => period.valuesRetrieved,
        { ...options, additive: false }
      )
    ).toHaveLength(8);
    expect(shownEntities(10)).toBe(7);
    expect(shownEntities(10, false)).toBe(8);
    expect(shownEntities(8)).toBe(8);
  });

  test.each([
    { value: null, unit: 'count', expected: '–' },
    { value: 1234, unit: 'count', expected: '1.2k' },
    { value: 12.345, unit: 'rate', expected: '12.3' },
    { value: 0.25, unit: 'percent', expected: '25%' },
    { value: 0.012, unit: 'percent', expected: '1.2%' },
    { value: 512, unit: 'bytes', expected: '512B' },
    { value: 1536, unit: 'bytes', expected: '1.5kB' },
    { value: 3 * 1024 * 1024 * 1024, unit: 'bytes', expected: '3GB' },
    { value: 250, unit: 'duration', expected: '250ms' },
    { value: 90_000, unit: 'duration', expected: '1.5m' },
    { value: 0, unit: 'duration', expected: '0ms' }
  ] as const)('should format $value as $expected for the unit $unit', ({ value, unit, expected }) => {
    expect(formatChartValue(value, unit, 'en-GB')).toBe(expected);
  });
});
