import { formatNumber, formatPercent } from '@angular/common';

import { beforeAll, describe, expect, test } from 'vitest';

import { registerLocales } from './i18n';

describe('registerLocales', () => {
  beforeAll(() => {
    registerLocales();
  });

  test('should format the numbers in French', () => {
    // a narrow no-break space separates the thousands
    expect(formatNumber(1234.5, 'fr')).toBe('1 234,5');
    expect(formatPercent(0.25, 'fr')).toBe('25 %');
  });

  test('should format the numbers in Chinese', () => {
    expect(formatNumber(1234.5, 'zh')).toBe('1,234.5');
    expect(formatPercent(0.25, 'zh')).toBe('25%');
  });
});
