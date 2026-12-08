import { registerLocaleData } from '@angular/common';
import localeFr from '@angular/common/locales/fr';
import localeZh from '@angular/common/locales/zh';
import { inject, LOCALE_ID, provideEnvironmentInitializer } from '@angular/core';

import { provideTranslateService, TranslateLoader, TranslateService } from '@ngx-translate/core';

import { DEFAULT_TZ, Language, Timezone } from '@oibus/shared/common/types';

import { ModuleTranslateLoader } from './module-translate-loader';

const languageKey = 'oibus-language';
const timezoneKey = 'oibus-timezone';

/**
 * Retrieves the language from the local storage or return 'en'.
 */
export function languageToUse(): Language {
  return (localStorage.getItem(languageKey) || 'en') as Language;
}

export function storeLanguage(language: Language) {
  localStorage.setItem(languageKey, language);
}

export function timezoneToUse(): Timezone {
  return localStorage.getItem(timezoneKey) || DEFAULT_TZ;
}

export function storeTimezone(timezone: Timezone) {
  localStorage.setItem(timezoneKey, timezone);
}

/**
 * Registers the formats (numbers, percentages...) of the languages other than English, which Angular includes: without them,
 * the pipes formatting a number fail in these languages.
 */
export function registerLocales() {
  registerLocaleData(localeFr);
  registerLocaleData(localeZh);
}

/**
 * Returns the necessary providers for i18n from ngx-translate.
 * Gets the locale to use from local storage on startup.
 */
export const provideI18n = () => {
  registerLocales();
  return [
    provideTranslateService({
      // Pass an explicit provider instead of provideTranslateLoader(ModuleTranslateLoader): the helper
      // detects class-vs-factory via /^class\s/ on the stringified function, which breaks under prod
      // minification (esbuild emits an anonymous `class{…}` with no space) and wrongly uses useFactory.
      loader: { provide: TranslateLoader, useClass: ModuleTranslateLoader }
    }),
    { provide: LOCALE_ID, useValue: languageToUse() },
    // provideEnvironmentInitializer allows us to run code when the app starts
    provideEnvironmentInitializer(() => {
      const translateService = inject(TranslateService);
      // this language will be used as a fallback when a translation isn't found in the current language
      translateService.setFallbackLang('en');
      // the lang to use, if the lang isn't available, it will use the current loader to get them
      const locale = inject(LOCALE_ID);
      translateService.use(locale);
    })
  ];
};
