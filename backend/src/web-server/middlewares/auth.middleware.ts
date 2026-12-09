import crypto from 'node:crypto';

import type { Credentials } from 'basic-auth';
import { parse as parseBasicAuth } from 'basic-auth';
import type { NextFunction, Request, Response } from 'express';
import type { JwtPayload } from 'jsonwebtoken';
import jwt from 'jsonwebtoken';

import type { ApiTokenScope } from '../../../shared/model/domain/api-token.model';
import { API_TOKEN_PREFIX } from '../../../shared/model/domain/api-token.model';

import type ApiTokenService from '../../service/api-token.service';
import { encryptionService } from '../../service/encryption.service';
import type OIBusService from '../../service/oibus.service';
import { runInRequestContext } from '../../service/request-context';
import type UserService from '../../service/user.service';
import type { CustomExpressRequest } from '../express';
import type AuthenticationLimiter from './authentication-limiter';

interface AuthConfig {
  userService: UserService;
  apiTokenService: ApiTokenService;
  oIBusService: OIBusService;
  authenticationLimiter: AuthenticationLimiter;
}

/**
 * Fingerprint of the password hash of a user, carried by the tokens: a password change changes the hash (its salt is
 * random), which invalidates the tokens issued before. The hash itself, which holds the salt, never leaves OIBus: the
 * fingerprint cannot be used to test passwords offline.
 */
export const passwordFingerprint = (hashedPassword: string): string =>
  crypto.createHash('sha256').update(hashedPassword).digest('base64url');

/**
 * The requests a user who must change their password can still make: changing it, and reading the OIBus information
 * shown around the form (the current user is answered before)
 */
const isAllowedBeforePasswordChange = (req: Request, userId: string): boolean =>
  (req.method === 'GET' && req.path === '/api/engine/info') ||
  (req.method === 'POST' && req.path === `/internal/api/users/${userId}/password`);

/** The sign-in of the web UI, which exchanges the credentials for a token, and its current user: internal API */
const AUTHENTICATION_PATH = '/internal/api/users/authentication';
const CURRENT_USER_PATH = '/internal/api/users/current-user';

/** The content endpoints of the public API, which push data into the North connectors */
const isContentEndpoint = (path: string): boolean => path === '/api/content' || path.startsWith('/api/content/');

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

// Helper function for authentication errors
const createAuthError = (res: Response, message = 'Unauthorized', status = 401, challenge = true) => {
  if (challenge) {
    const realm = 'Secure Area';
    res.set(
      'WWW-Authenticate',
      `Basic realm="${realm
        .replace(/\\/g, '\\\\') // escape \
        .replace(/"/g, '\\"')}"` // escape "
    );
  } else {
    res.removeHeader('WWW-Authenticate');
  }
  return res.status(status).json({
    error: message,
    status: status
  });
};

const createAuthMiddleware = (config: AuthConfig) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    const shouldChallenge = req.path !== AUTHENTICATION_PATH;
    const unauthorizedStatus = shouldChallenge ? 401 : 403;
    const unauthorizedMessage = shouldChallenge ? 'Unauthorized' : 'Invalid credentials';
    try {
      let headerUser: Credentials | undefined;
      // Basic Auth
      if (req.headers?.authorization?.startsWith('Basic')) {
        const basicUser = parseBasicAuth(req.headers.authorization);
        if (!basicUser || !basicUser.name || !basicUser.pass) {
          return createAuthError(res, unauthorizedMessage, unauthorizedStatus, shouldChallenge);
        }

        // Checked before verifying the password: a blocked address or login does not cost a password verification
        const ip = req.ip ?? '';
        const retryAfter = config.authenticationLimiter.retryAfter(ip, basicUser.name);
        if (retryAfter > 0) {
          res.set('Retry-After', retryAfter.toString());
          return createAuthError(res, 'Too many failed authentications, try again later', 429, false);
        }

        const passwordVerified = await config.userService.verifyPassword(basicUser.name, basicUser.pass);
        const hashedPassword = config.userService.getHashedPasswordByLogin(basicUser.name);
        if (!passwordVerified || !hashedPassword) {
          config.authenticationLimiter.recordFailure(ip, basicUser.name);
          return createAuthError(res, unauthorizedMessage, unauthorizedStatus, shouldChallenge);
        }

        headerUser = { name: basicUser.name, pass: hashedPassword };
      }
      // API token: on the public API only, within its scopes. Its secret is random (256 bits) and checked by a hash lookup,
      // so its failures are not limited like those of the passwords
      else if (req.headers?.authorization?.startsWith(`Bearer ${API_TOKEN_PREFIX}`)) {
        const authentication = config.apiTokenService.authenticate(req.headers.authorization.slice('Bearer '.length), req.ip ?? null);
        if (!authentication) {
          return createAuthError(res, 'Invalid or expired API token', 401, false);
        }
        if (!req.path.startsWith('/api/')) {
          return createAuthError(res, 'API tokens are only accepted on the public API (/api)', 403, false);
        }
        const scope = requiredScope(req.method, req.path);
        if (!authentication.token.scopes.includes(scope)) {
          return createAuthError(res, `The API token does not have the "${scope}" scope this request needs`, 403, false);
        }
        if (authentication.user.mustChangePassword) {
          return createAuthError(res, 'The password must be changed first', 403, false);
        }
        (req as CustomExpressRequest).user = { id: authentication.user.id, login: authentication.user.login };
        // The changes made by the request are audited with the name of the token
        return runInRequestContext({ userId: authentication.user.id, apiTokenName: authentication.token.name }, next);
      }
      // Bearer Token Auth
      else if (req.headers?.authorization?.startsWith('Bearer')) {
        try {
          const token = req.headers.authorization.replace('Bearer ', '');
          const verifiedToken: JwtPayload = jwt.verify(token, encryptionService.getTokenSecret(), {
            algorithms: ['HS256'],
            issuer: 'oibus'
          }) as JwtPayload;

          if (!verifiedToken?.login) {
            return createAuthError(res, unauthorizedMessage, unauthorizedStatus, shouldChallenge);
          }

          const hashedPassword = config.userService.getHashedPasswordByLogin(verifiedToken.login);
          if (!hashedPassword || passwordFingerprint(hashedPassword) !== verifiedToken.passwordFingerprint) {
            return createAuthError(res, unauthorizedMessage, unauthorizedStatus, shouldChallenge);
          }
          headerUser = { name: verifiedToken.login, pass: hashedPassword };
        } catch {
          return createAuthError(res, 'Invalid token', 403, shouldChallenge);
        }
      }
      // No auth provided
      else {
        return createAuthError(res, unauthorizedMessage, unauthorizedStatus, shouldChallenge);
      }

      // Handle current user endpoint
      if (req.path === CURRENT_USER_PATH) {
        const currentUser = config.userService.findByLogin(headerUser.name);
        if (!currentUser) {
          return createAuthError(res, 'User not found', 404, shouldChallenge);
        }
        return res.status(200).json(currentUser);
      }

      // Handle authentication endpoint
      if (req.path === AUTHENTICATION_PATH) {
        const authTokenDuration = config.oIBusService.getEngineSettings().webServer.authTokenDuration;
        const token = jwt.sign(
          { login: headerUser.name, passwordFingerprint: passwordFingerprint(headerUser.pass) },
          encryptionService.getTokenSecret(),
          {
            algorithm: 'HS256',
            expiresIn: authTokenDuration,
            issuer: 'oibus'
          }
        );
        return res.status(200).json({ access_token: token });
      }

      const currentUser = config.userService.findByLogin(headerUser.name);
      if (currentUser.mustChangePassword && !isAllowedBeforePasswordChange(req, currentUser.id)) {
        return createAuthError(res, 'The password must be changed first', 403, false);
      }
      (req as CustomExpressRequest).user = { id: currentUser.id, login: currentUser.login };
      return next();
    } catch (err) {
      console.error('Authentication error:', err);
      return createAuthError(res, 'Authentication failed', 500, shouldChallenge);
    }
  };
};

// Factory function to create the middleware with dependencies
export const authMiddleware = (
  userService: UserService,
  apiTokenService: ApiTokenService,
  oIBusService: OIBusService,
  authenticationLimiter: AuthenticationLimiter
) => {
  return createAuthMiddleware({ userService, apiTokenService, oIBusService, authenticationLimiter });
};

export default authMiddleware;
