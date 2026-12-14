import { HttpClient, HttpContext, HttpErrorResponse, HttpStatusCode } from '@angular/common/http';
import { inject, Service } from '@angular/core';

import { catchError, Observable, of, shareReplay, switchMap } from 'rxjs';

import { Timezone } from '@oibus/shared/common/types';
import { UserDTO } from '@oibus/shared/internal/user.model';

import { ignoreErrorIfStatusIs, SHOULD_IGNORE_ERROR_PREDICATE } from './error-interceptor.service';
import { WindowService } from './window.service';

interface Token {
  access_token: string;
}

@Service()
export class CurrentUserService {
  private readonly http = inject(HttpClient);
  private readonly windowService = inject(WindowService);

  private currentUser$: Observable<UserDTO | null>;

  /**
   * The current user timezone. The timezone is handled like the user language: it's read from local storage, or defaulted to
   * Europe/Paris if not present in local storage. And at load time, in the app component, if the actual current user timezone
   * is different from the used one, the actual current user timezone is stored in local storage and the app is reloaded.
   */
  private readonly timezone: Timezone;

  constructor() {
    const storedToken = this.windowService.getStorageItem('oibus-token');
    this.currentUser$ = of(storedToken !== null).pipe(
      switchMap(authenticated => (authenticated ? this.retrieveConnection() : of(null))),
      shareReplay(1)
    );
    this.timezone = this.windowService.timezoneToUse();
  }

  /**
   * Gets a flux emitting the current user or null as soon as it's known, and then re-emits every time it changes.
   */
  get(): Observable<UserDTO | null> {
    return this.currentUser$;
  }

  retrieveConnection(): Observable<UserDTO | null> {
    return this.http.get<UserDTO>('/internal/api/users/current-user').pipe(
      catchError((error: HttpErrorResponse) => {
        if (error.status === 403) {
          // Triggered when password is reset or token expired
          this.logout();
        }
        return of(null);
      })
    );
  }

  /**
   * Signs the current user out: ends their session on OIBus, so that its token is refused from then on, even if it was
   * copied, and then leaves the app (see `logout`), even when the session could not be ended.
   */
  signOut(): void {
    const context = new HttpContext().set(SHOULD_IGNORE_ERROR_PREDICATE, () => true);
    this.http
      .post<void>('/internal/api/sessions/logout', null, { context })
      .pipe(catchError(() => of(null)))
      .subscribe(() => this.logout());
  }

  /**
   * Forgets the token of the session and reloads the app on the login page: the session itself is not ended on OIBus
   * (see `signOut`), when it already has (expired, ended, password changed).
   * @param loginUrl the URL of the login page to reload the app on, with the query parameters it should show a message for
   */
  logout(loginUrl = '/login'): void {
    this.windowService.removeStorageItem('oibus-token');
    // we do not navigate with the router here but instead reload the app to empty some cache data
    // so the easiest and safest way to do that is to reload the app
    this.windowService.redirectTo(loginUrl);
  }

  loginWithPassword(login: string, password: string): Observable<UserDTO | null> {
    const credentials = window.btoa(`${login}:${password}`);
    const headers = { authorization: `Basic ${credentials}` };
    const context = ignoreErrorIfStatusIs(HttpStatusCode.Forbidden, HttpStatusCode.Unauthorized);
    return this.http.post<Token>('/internal/api/users/authentication', null, { headers, context }).pipe(
      switchMap(token => {
        this.windowService.setStorageItem('oibus-token', token.access_token);
        this.currentUser$ = this.retrieveConnection();
        return this.get();
      })
    );
  }

  /**
   * Returns the current user timezone, or the default one found in local storage if no current user yet.
   */
  getTimezone() {
    return this.timezone;
  }
}
