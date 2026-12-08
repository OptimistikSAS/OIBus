import { computed, DestroyRef, effect, inject, Service, signal } from '@angular/core';

import { DEFAULT_THEME, Theme, THEMES } from '@oibus/shared/common/types';

import { WindowService } from './window.service';

/** The key of the local storage keeping the theme of the last user, to show the next page in it before the user is known */
const THEME_STORAGE_KEY = 'oibus-theme';

/**
 * The color theme of the interface: the one the user chose in their settings, or the one of their operating system when they
 * chose it. It is set on the root element of the page (`data-bs-theme`), which the design tokens and Bootstrap follow.
 */
@Service()
export class ThemeService {
  private readonly windowService = inject(WindowService);

  /** The theme chosen */
  readonly theme = signal<Theme>(this.storedTheme());
  private readonly systemPrefersDark = signal(false);
  /** Whether the page is dark */
  readonly dark = computed(() => this.theme() === 'dark' || (this.theme() === 'system' && this.systemPrefersDark()));

  constructor() {
    const prefersDark = this.windowService.prefersDarkColorScheme();
    this.systemPrefersDark.set(prefersDark.matches);
    const onChange = (event: MediaQueryListEvent) => this.systemPrefersDark.set(event.matches);
    prefersDark.addEventListener('change', onChange);
    inject(DestroyRef).onDestroy(() => prefersDark.removeEventListener('change', onChange));

    this.apply();
    effect(() => this.apply());
  }

  /** Shows the interface in the given theme, and keeps it for the next pages */
  use(theme: Theme) {
    this.theme.set(theme);
    this.windowService.setStorageItem(THEME_STORAGE_KEY, theme);
  }

  private apply() {
    this.windowService.documentElement().setAttribute('data-bs-theme', this.dark() ? 'dark' : 'light');
  }

  private storedTheme(): Theme {
    const stored = this.windowService.getStorageItem(THEME_STORAGE_KEY);
    return THEMES.find(theme => theme === stored) ?? DEFAULT_THEME;
  }
}
