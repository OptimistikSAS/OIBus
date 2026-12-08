import { EnvironmentInjector, inject } from '@angular/core';
import { NavigationCancel, NavigationEnd, NavigationError, Params, RedirectFunction, Router } from '@angular/router';

import { filter, first } from 'rxjs';

/**
 * Redirects an address which used to be the page of an editor (bookmarked, or shared before the editors became modals) to the page
 * listing what it creates, and opens the editor in a modal there once the page is displayed.
 * @param path the page to display
 * @param openEditor opens the editor with what the query params of the address ask for (a duplicated object, a type…)
 */
export function redirectToEditor(
  path: string,
  openEditor: (injector: EnvironmentInjector, queryParams: Params) => Promise<unknown>
): RedirectFunction {
  return ({ queryParams }) => {
    const router = inject(Router);
    const injector = inject(EnvironmentInjector);
    router.events
      .pipe(
        filter(event => event instanceof NavigationEnd || event instanceof NavigationCancel || event instanceof NavigationError),
        first()
      )
      .subscribe(event => {
        if (event instanceof NavigationEnd) {
          openEditor(injector, queryParams);
        }
      });
    return router.createUrlTree([path]);
  };
}

/** The value of a query param, if it is given once */
export function queryParam(queryParams: Params, name: string): string | undefined {
  const value = queryParams[name];
  return typeof value === 'string' && value ? value : undefined;
}
