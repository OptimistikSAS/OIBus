import { TestBed } from '@angular/core/testing';

import { describe, expect, test } from 'vitest';

import { provideI18nTesting } from '../../i18n/mock-i18n';
import { FileSizePipe } from './file-size.pipe';

describe('FileSizePipe', () => {
  test('should display correct size', () => {
    TestBed.configureTestingModule({ providers: [provideI18nTesting()] });
    const pipe = TestBed.runInInjectionContext(() => new FileSizePipe());
    expect(pipe.transform(1024 * 1024 * 1024)).toBe('1024.0 MB');
    expect(pipe.transform(1025)).toBe('1.0 kB');
    expect(pipe.transform(10)).toBe('10 B');
  });

  test('should also accept a stringified size (e.g. from a loosely-typed source like explore metadata)', () => {
    TestBed.configureTestingModule({ providers: [provideI18nTesting()] });
    const pipe = TestBed.runInInjectionContext(() => new FileSizePipe());
    expect(pipe.transform('10')).toBe('10 B');
    expect(pipe.transform('1025')).toBe('1.0 kB');
  });

  test('should display several sizes in the unit of the largest one', () => {
    TestBed.configureTestingModule({ providers: [provideI18nTesting()] });
    const pipe = TestBed.runInInjectionContext(() => new FileSizePipe());
    expect(pipe.transform([512 * 1024, 2 * 1024 * 1024, 3 * 1024 * 1024])).toBe('0.5 / 2.0 / 3.0 MB');
    expect(pipe.transform([10, 20])).toBe('10 / 20 B');
    expect(pipe.transform([0, 2048])).toBe('0.0 / 2.0 kB');
  });

  test('should display a size too small for the unit of the largest one in its own unit', () => {
    TestBed.configureTestingModule({ providers: [provideI18nTesting()] });
    const pipe = TestBed.runInInjectionContext(() => new FileSizePipe());
    expect(pipe.transform([10 * 1024, 22.6 * 1024 * 1024, 23.4 * 1024 * 1024])).toBe('10.0 kB / 22.6 / 23.4 MB');
    expect(pipe.transform([10, 2048])).toBe('10 B / 2.0 kB');
  });
});
