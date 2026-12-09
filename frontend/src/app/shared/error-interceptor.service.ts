import { HttpContext, HttpContextToken, HttpErrorResponse, HttpInterceptorFn, HttpStatusCode } from '@angular/common/http';
import { inject } from '@angular/core';

import { from, Observable, switchMap, tap, throwError } from 'rxjs';

import { CurrentUserService } from './current-user.service';
import { bodyMessage } from './extract-error-message';
import { NotificationService } from './notification.service';
import { WindowService } from './window.service';

/**
 * Allows to define a predicate to indicate if the error should be ignored by the interceptor.
 * By default, all errors are handled by the interceptor.
 * You can add a context to a specific request to indicate that the interceptor should ignore the error,
 * by defining a predicate that returns true:
 * ```
 * const context = new HttpContext().set(SHOULD_IGNORE_ERROR_PREDICATE, error => error.status === HttpStatusCode.NotFound);
 * return this.http.get('/api/users', { context });
 * ```
 */
export const SHOULD_IGNORE_ERROR_PREDICATE = new HttpContextToken<(error: HttpErrorResponse) => boolean>(() => () => false);

/**
 * Shorthand function to define a SHOULD_IGNORE_ERROR_PREDICATE context that ignore one or several HTTP errors
 * ```
 * const context = ignoreErrorIfStatusIs(HttpStatusCode.NotFound, HttpStatusCode.Forbidden);
 * return this.http.get('/api/users', { context });
 * ```
 */
export function ignoreErrorIfStatusIs(...statusCodes: Array<HttpStatusCode>) {
  return new HttpContext().set(SHOULD_IGNORE_ERROR_PREDICATE, error => statusCodes.includes(error.status));
}

/**
 * Shorthand function to define a SHOULD_IGNORE_ERROR_PREDICATE context that ignores every HTTP error
 * (including network errors) except the given ones. Used by background requests, such as metrics polling,
 * which must not notify the user on every failed tick but must still handle an expired session
 * ```
 * const context = ignoreErrorUnlessStatusIs(HttpStatusCode.Unauthorized);
 * return this.http.get('/internal/api/engine/metrics', { context });
 * ```
 */
export function ignoreErrorUnlessStatusIs(...statusCodes: Array<HttpStatusCode>) {
  return new HttpContext().set(SHOULD_IGNORE_ERROR_PREDICATE, error => !statusCodes.includes(error.status));
}

export function getMessageFromHttpErrorResponse(errorResponse: HttpErrorResponse): string {
  let message = `${errorResponse.status} - ${errorResponse.message}`;
  const detail = bodyMessage(errorResponse.error);
  if (detail) {
    message += ' - ' + detail;
  }
  return message.trim();
}

export const messageFromBody = (body: unknown): string | undefined => bodyMessage(body) ?? undefined;

/**
 * Rethrows the message the backend put in the error body, falling back to the generic HTTP
 * description. Used by services that make blob/file requests (`responseType: 'blob'` or
 * `'text'`), where the JSON error body arrives unparsed inside a `Blob` instead of already parsed
 * onto `errorResponse.error` the way a normal JSON request gets it.
 */
export const rethrowServerMessage = (errorResponse: HttpErrorResponse): Observable<never> => {
  const fallback = getMessageFromHttpErrorResponse(errorResponse);
  if (errorResponse.error instanceof Blob) {
    return from(errorResponse.error.text()).pipe(
      switchMap(text => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = undefined;
        }
        return throwError(() => messageFromBody(parsed) ?? fallback);
      })
    );
  }
  return throwError(() => messageFromBody(errorResponse.error) ?? fallback);
};

/**
 * An HTTP interceptor that detects error responses and emits them,
 * so that the NotificationComponent can display a message to signal the error.
 */
export const errorInterceptor: HttpInterceptorFn = (request, next) => {
  const notificationService = inject(NotificationService);
  const windowService = inject(WindowService);
  const currentUserService = inject(CurrentUserService);

  return next(request).pipe(
    tap({
      error: errorResponse => {
        // if there is a context specifically asking to ignore the error, we don't handle it
        const shouldIgnoreErrorPredicate = request.context.get(SHOULD_IGNORE_ERROR_PREDICATE);
        if (!shouldIgnoreErrorPredicate(errorResponse)) {
          if (errorResponse.error instanceof ProgressEvent) {
            // A client-side or network error occurred.
            notificationService.error(getMessageFromHttpErrorResponse(errorResponse));
          } else {
            // The backend returned an unsuccessful response code.
            if (errorResponse.status === HttpStatusCode.Unauthorized) {
              // we do not navigate with the router here but instead reload the app because the favorites and shared
              // entities (and possibly other stuff) are in memory, and need to disappear
              // so the easiest and safest way to do that is to reload the app
              // we also want to delete the token, because otherwise, the redirect loop will be infinite
              // Once logged out (no token left), the 401 of a request still running or polled during the logout (after a
              // password change, which invalidates the token) is ignored: it must not replace the redirect of the logout
              if (windowService.getStorageItem('oibus-token')) {
                currentUserService.logout('/login?error=401');
              }
            } else if (errorResponse.status === HttpStatusCode.Forbidden) {
              notificationService.error('common.forbidden', { url: errorResponse.url });
            } else if (errorResponse.status === HttpStatusCode.NotFound) {
              notificationService.error('common.not-found', { url: errorResponse.url });
            } else if (errorResponse.error && errorResponse.error.functionalError) {
              notificationService.error(`enums.functional-error.${errorResponse.error.functionalError.code}`);
            } else {
              notificationService.errorMessage(getMessageFromHttpErrorResponse(errorResponse));
            }
          }
        }
      }
    })
  );
};
