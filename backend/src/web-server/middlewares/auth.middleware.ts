import { parse as parseBasicAuth } from 'basic-auth';
import type { NextFunction, Request, Response } from 'express';

import type { ApiTokenScope } from '../../../shared/model/domain/api-token.model';
import { API_TOKEN_PREFIX } from '../../../shared/model/domain/api-token.model';

import type ApiTokenService from '../../service/api-token.service';
import type OIBusService from '../../service/oibus.service';
import { runInRequestContext } from '../../service/request-context';
import type UserService from '../../service/user.service';
import type UserSessionService from '../../service/user-session.service';
import type { CustomExpressRequest } from '../express';
import type AuthenticationLimiter from './authentication-limiter';

interface AuthConfig {
  userService: UserService;
  apiTokenService: ApiTokenService;
  userSessionService: UserSessionService;
  oIBusService: OIBusService;
  authenticationLimiter: AuthenticationLimiter;
}

/** The sign-out of the web UI, which ends the session of the request */
export const LOGOUT_PATH = '/internal/api/sessions/logout';

/**
 * The requests a user who must change their password can still make: changing it, reading the OIBus information
 * shown around the form (the current user is answered before), and signing out
 */
const isAllowedBeforePasswordChange = (req: Request, userId: string): boolean =>
  (req.method === 'GET' && req.path === '/api/engine/info') ||
  (req.method === 'POST' && req.path === `/internal/api/users/${userId}/password`) ||
  (req.method === 'POST' && req.path === LOGOUT_PATH);

/** The sign-in of the web UI, which exchanges the credentials for a token, and its current user: internal API */
const AUTHENTICATION_PATH = '/internal/api/users/authentication';
const CURRENT_USER_PATH = '/internal/api/users/current-user';

/** The content endpoints of the public API, which push data into the North connectors */
const isContentEndpoint = (path: string): boolean => path === '/api/content' || path.startsWith('/api/content/');

/** The realm of the `WWW-Authenticate` challenges */
const REALM = 'OIBus';

/**
 * The scope an API token needs for a request of the public API: `content` for the content endpoints, `read` for the
 * other `GET` (and `HEAD`) requests, `configure` for the other requests
 */
export const requiredScope = (method: string, path: string): ApiTokenScope => {
  if (isContentEndpoint(path)) {
    return 'content';
  }
  return method === 'GET' || method === 'HEAD' ? 'read' : 'configure';
};

/**
 * Answers an authentication error. A 401 response challenges with `Bearer` (RFC 6750): the API takes API tokens and
 * sessions, and a browser does not ask for credentials itself for this scheme, as it does for `Basic`. `invalidToken`
 * tells the client that the token it sent is not valid (unknown, revoked, expired, or of an ended session)
 */
const createAuthError = (res: Response, message: string, status: number, invalidToken = false) => {
  if (status === 401) {
    res.set('WWW-Authenticate', invalidToken ? `Bearer realm="${REALM}", error="invalid_token"` : `Bearer realm="${REALM}"`);
  }
  return res.status(status).json({
    error: message,
    status: status
  });
};

const createAuthMiddleware = (config: AuthConfig) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    // The sign-in refuses with 403, which the web UI shows as invalid credentials: it takes a 401 for an ended session
    const signIn = req.path === AUTHENTICATION_PATH;
    const unauthorizedStatus = signIn ? 403 : 401;
    const unauthorizedMessage = signIn ? 'Invalid credentials' : 'Unauthorized';
    try {
      let login: string;
      let sessionId: string | undefined;
      // Basic Auth: only to sign in to the web UI, which exchanges the credentials for a session. The rest of the API
      // takes an API token or a session, so that a script does not send a password, nor get every right of its user
      if (req.headers?.authorization?.startsWith('Basic')) {
        if (!signIn) {
          return createAuthError(res, 'Basic authentication is only accepted to sign in to the web UI: use an API token', 401);
        }
        const basicUser = parseBasicAuth(req.headers.authorization);
        if (!basicUser || !basicUser.name || !basicUser.pass) {
          return createAuthError(res, unauthorizedMessage, unauthorizedStatus);
        }

        // Checked before verifying the password: a blocked address or login does not cost a password verification
        const ip = req.ip ?? '';
        const retryAfter = config.authenticationLimiter.retryAfter(ip, basicUser.name);
        if (retryAfter > 0) {
          res.set('Retry-After', retryAfter.toString());
          return createAuthError(res, 'Too many failed authentications, try again later', 429);
        }

        if (!(await config.userService.verifyPassword(basicUser.name, basicUser.pass))) {
          config.authenticationLimiter.recordFailure(ip, basicUser.name);
          return createAuthError(res, unauthorizedMessage, unauthorizedStatus);
        }

        login = basicUser.name;
      }
      // API token: on the public API only, within its scopes. Its secret is random (256 bits) and checked by a hash lookup,
      // so its failures are not limited like those of the passwords
      else if (req.headers?.authorization?.startsWith(`Bearer ${API_TOKEN_PREFIX}`)) {
        const authentication = config.apiTokenService.authenticate(req.headers.authorization.slice('Bearer '.length), req.ip ?? null);
        if (!authentication) {
          return createAuthError(res, 'Invalid or expired API token', 401, true);
        }
        if (!req.path.startsWith('/api/')) {
          return createAuthError(res, 'API tokens are only accepted on the public API (/api)', 403);
        }
        const scope = requiredScope(req.method, req.path);
        if (!authentication.token.scopes.includes(scope)) {
          return createAuthError(res, `The API token does not have the "${scope}" scope this request needs`, 403);
        }
        if (authentication.user.mustChangePassword) {
          return createAuthError(res, 'The password must be changed first', 403);
        }
        (req as CustomExpressRequest).user = { id: authentication.user.id, login: authentication.user.login };
        (req as CustomExpressRequest).sessionId = null;
        // The changes made by the request are audited with the name of the token
        return runInRequestContext({ userId: authentication.user.id, apiTokenName: authentication.token.name }, next);
      }
      // Session of the web UI: its token is valid as long as its session has not ended
      else if (req.headers?.authorization?.startsWith('Bearer')) {
        const authentication = config.userSessionService.authenticate(req.headers.authorization.slice('Bearer '.length), req.ip ?? null);
        if (!authentication) {
          return createAuthError(res, signIn ? unauthorizedMessage : 'The session has ended', unauthorizedStatus, true);
        }
        if (signIn) {
          // A session does not start another one: signing in takes the credentials
          return createAuthError(res, unauthorizedMessage, unauthorizedStatus);
        }
        login = authentication.user.login;
        sessionId = authentication.session.id;
      }
      // No auth provided
      else {
        return createAuthError(res, unauthorizedMessage, unauthorizedStatus);
      }

      // Handle current user endpoint
      if (req.path === CURRENT_USER_PATH) {
        const currentUser = config.userService.findByLogin(login);
        if (!currentUser) {
          return createAuthError(res, 'User not found', 404);
        }
        return res.status(200).json(currentUser);
      }

      // Handle authentication endpoint: starts a session of the web UI
      if (signIn) {
        const user = config.userService.findByLogin(login);
        const { token } = config.userSessionService.start(
          user,
          req.ip ?? null,
          req.get?.('user-agent') ?? null,
          config.oIBusService.getEngineSettings().webServer.authTokenDuration
        );
        return res.status(200).json({ access_token: token });
      }

      const currentUser = config.userService.findByLogin(login);
      if (currentUser.mustChangePassword && !isAllowedBeforePasswordChange(req, currentUser.id)) {
        return createAuthError(res, 'The password must be changed first', 403);
      }
      (req as CustomExpressRequest).user = { id: currentUser.id, login: currentUser.login };
      (req as CustomExpressRequest).sessionId = sessionId ?? null;
      return next();
    } catch (err) {
      console.error('Authentication error:', err);
      return createAuthError(res, 'Authentication failed', 500);
    }
  };
};

// Factory function to create the middleware with dependencies
export const authMiddleware = (
  userService: UserService,
  apiTokenService: ApiTokenService,
  userSessionService: UserSessionService,
  oIBusService: OIBusService,
  authenticationLimiter: AuthenticationLimiter
) => {
  return createAuthMiddleware({ userService, apiTokenService, userSessionService, oIBusService, authenticationLimiter });
};

export default authMiddleware;
