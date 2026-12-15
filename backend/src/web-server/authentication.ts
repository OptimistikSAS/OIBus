import type { Request } from 'express';

import type { ApiTokenScope } from '../../shared/model/domain/api-token.model';

import type { CustomExpressRequest } from './express';

/**
 * The security scheme of the public API: `Authorization: Bearer <API token or token of a web UI session>`. Each endpoint
 * of the public API declares it with the scopes it requires, `@Security(SECURITY_SCHEME, ['read:config'])`, except the
 * status, which needs no authentication.
 */
export const SECURITY_SCHEME = 'bearer';

/**
 * The endpoints that never require authentication: the status checks of the monitoring tools and load balancers, made
 * before any credentials could be presented. Every other endpoint of the public API declares `@Security`.
 */
export const PUBLIC_PATHS: ReadonlyArray<string> = ['/api/engine/status', '/api/status'];

/** An API token without a scope the endpoint requires */
export class MissingScopeError extends Error {
  readonly status = 403;
  readonly missingScopes: ReadonlyArray<ApiTokenScope>;

  constructor(missingScopes: ReadonlyArray<ApiTokenScope>) {
    super(
      `The API token does not have the ${missingScopes.map(scope => `"${scope}"`).join(', ')} scope${missingScopes.length > 1 ? 's' : ''} ` +
        'this request needs'
    );
    this.missingScopes = missingScopes;
  }
}

/** A request the auth middleware did not authenticate: never expected, as it runs before every route of the API */
export class NotAuthenticatedError extends Error {
  readonly status = 401;

  constructor() {
    super('Authentication required');
  }
}

/**
 * Run by the routes tsoa generates for each endpoint declaring `@Security`, once the auth middleware has authenticated the
 * request: an API token must hold every scope the endpoint requires. A session of the web UI is not limited by scopes, as
 * its user has every right.
 * @returns the user of the request, which tsoa sets again on it
 * @throws MissingScopeError when the API token misses a scope, NotAuthenticatedError when the request was not
 * authenticated (the promise is rejected)
 */
export const expressAuthentication = (
  request: Request,
  securityName: string,
  scopes: Array<string> = []
): Promise<CustomExpressRequest['user']> =>
  new Promise(resolve => {
    if (securityName !== SECURITY_SCHEME) {
      throw new Error(`Unknown security scheme "${securityName}"`);
    }
    const { apiTokenScopes, user } = request as CustomExpressRequest;
    if (!user || apiTokenScopes === undefined) {
      throw new NotAuthenticatedError();
    }
    if (apiTokenScopes) {
      const missingScopes = (scopes as Array<ApiTokenScope>).filter(scope => !apiTokenScopes.includes(scope));
      if (missingScopes.length > 0) {
        throw new MissingScopeError(missingScopes);
      }
    }
    resolve(user);
  });
