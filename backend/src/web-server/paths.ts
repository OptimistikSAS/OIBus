import { PUBLIC_PATHS } from './authentication';

// Everything that depends on the path of a request recognizes it whatever its case, so that no check depends on the way the
// routes are matched

/**
 * The routes of the API: the public API (`/api`), documented and kept compatible, and the internal API of the web UI
 * (`/internal/api`), which changes with it
 */
export const isApiPath = (path: string): boolean => isPublicApiPath(path) || path.toLowerCase().startsWith('/internal/api/');

export const isPublicApiPath = (path: string): boolean => path.toLowerCase().startsWith('/api/');

/** The routes of both APIs, except the ones that never require authentication (see `PUBLIC_PATHS`) */
export const requiresAuthentication = (path: string): boolean => isApiPath(path) && !PUBLIC_PATHS.includes(path.toLowerCase());

/** The content endpoints, as `app.use('/api/content', …)` matches them */
export const isContentEndpoint = (path: string): boolean => isPathWithin(path, '/api/content');

/** The embedded documentation, as `app.use('/documentation', …)` matches it */
export const isDocumentationPath = (path: string): boolean => isPathWithin(path, '/documentation');

/** Whether `path` is `expected`, in lower case, whatever its own case */
export const isSamePath = (path: string, expected: string): boolean => path.toLowerCase() === expected;

const isPathWithin = (path: string, parent: string): boolean => isSamePath(path, parent) || path.toLowerCase().startsWith(`${parent}/`);
