import { DateTime } from 'luxon';
import { describe, expect, test } from 'vitest';

import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';

import testData from '../../../test/test-data';
import { executionFormat, isSubSecond, toDisplayedExecutions } from './scan-mode-executions';

const cronScanMode = testData.scanMode.list[0];
const fastScanMode: ScanModeDTO = { ...cronScanMode, type: 'interval', cron: '', interval: { value: 250, unit: 'ms' } };

describe('scan mode executions', () => {
  test('should tell today in the timezone of the user, not in the one of the browser', () => {
    // 20:00 UTC on the 1st is 05:00 on the 2nd in Tokyo
    const now = DateTime.fromISO('2026-01-01T20:00:00.000Z');
    // 23:30 UTC on the 1st (08:30 on the 2nd in Tokyo), 02:00 UTC on the 2nd (11:00 on the 2nd in Tokyo)
    const instants = ['2026-01-01T23:30:00.000Z', '2026-01-02T02:00:00.000Z'];

    expect(toDisplayedExecutions(instants, now, 'UTC').map(execution => execution.today)).toEqual([true, false]);
    expect(toDisplayedExecutions(instants, now, 'Asia/Tokyo').map(execution => execution.today)).toEqual([true, true]);
  });

  test('should format the executions with milliseconds for a scan mode ticking faster than every second', () => {
    expect(isSubSecond(cronScanMode)).toBe(false);
    expect(isSubSecond(fastScanMode)).toBe(true);
    expect(isSubSecond({ ...fastScanMode, interval: { value: 2_000, unit: 'ms' } })).toBe(false);

    expect(executionFormat(cronScanMode, { instant: '', today: true })).toBe('timeWithSeconds');
    expect(executionFormat(cronScanMode, { instant: '', today: false })).toBe('mediumWithSeconds');
    expect(executionFormat(fastScanMode, { instant: '', today: true })).toBe('HH:mm:ss.SSS');
    expect(executionFormat(fastScanMode, { instant: '', today: false })).toBe('mediumWithMillis');
  });
});
