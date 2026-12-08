import { TestBed } from '@angular/core/testing';

import { beforeEach, describe, expect, test } from 'vitest';

import { createMock, MockObject } from '../../test/vitest-create-mock';
import { ThemeService } from './theme.service';
import { WindowService } from './window.service';

/** The preference of the operating system, which can change */
class FakeMediaQueryList extends EventTarget {
  constructor(public matches: boolean) {
    super();
  }

  change(matches: boolean) {
    this.matches = matches;
    this.dispatchEvent(Object.assign(new Event('change'), { matches }));
  }
}

describe('ThemeService', () => {
  let windowService: MockObject<WindowService>;
  let systemPreference: FakeMediaQueryList;
  let root: HTMLElement;

  beforeEach(() => {
    windowService = createMock(WindowService);
    systemPreference = new FakeMediaQueryList(false);
    root = document.createElement('div');
    windowService.prefersDarkColorScheme.mockReturnValue(systemPreference as unknown as MediaQueryList);
    windowService.documentElement.mockReturnValue(root);
    windowService.getStorageItem.mockReturnValue(null);
    TestBed.configureTestingModule({ providers: [{ provide: WindowService, useValue: windowService }] });
  });

  test('should show the light theme when none was chosen before', () => {
    const service = TestBed.inject(ThemeService);

    expect(service.theme()).toBe('light');
    expect(root.getAttribute('data-bs-theme')).toBe('light');
    expect(windowService.getStorageItem).toHaveBeenCalledWith('oibus-theme');
  });

  test('should show the theme of the last user before the current one is known', () => {
    windowService.getStorageItem.mockReturnValue('dark');

    TestBed.inject(ThemeService);

    expect(root.getAttribute('data-bs-theme')).toBe('dark');
  });

  test('should ignore an unknown stored theme', () => {
    windowService.getStorageItem.mockReturnValue('purple');

    expect(TestBed.inject(ThemeService).theme()).toBe('light');
  });

  test('should show the chosen theme and keep it for the next pages', () => {
    const service = TestBed.inject(ThemeService);

    service.use('dark');
    TestBed.tick();

    expect(service.dark()).toBe(true);
    expect(root.getAttribute('data-bs-theme')).toBe('dark');
    expect(windowService.setStorageItem).toHaveBeenCalledWith('oibus-theme', 'dark');
  });

  test('should follow the system when chosen', () => {
    const service = TestBed.inject(ThemeService);
    service.use('system');
    TestBed.tick();
    expect(root.getAttribute('data-bs-theme')).toBe('light');

    systemPreference.change(true);
    TestBed.tick();

    expect(service.dark()).toBe(true);
    expect(root.getAttribute('data-bs-theme')).toBe('dark');
  });

  test('should not follow the system when a theme is chosen', () => {
    const service = TestBed.inject(ThemeService);
    service.use('light');

    systemPreference.change(true);
    TestBed.tick();

    expect(service.dark()).toBe(false);
    expect(root.getAttribute('data-bs-theme')).toBe('light');
  });
});
