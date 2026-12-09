/**
 * What an API token may do on the public API (`/api`), each scope covering a kind of request:
 *  - `read`: the `GET` requests, except those of the content endpoints;
 *  - `configure`: the other requests (`POST`, `PUT`, `DELETE`...), except those of the content endpoints;
 *  - `content`: the content endpoints (`/api/content`), which push data into the North connectors.
 *
 * A token holds one or more scopes. It is never accepted on the internal API of the web UI (`/internal/api`).
 */
export const API_TOKEN_SCOPES = ['read', 'configure', 'content'] as const;

/**
 * A scope of an API token.
 * @example 'read'
 */
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

/**
 * The prefix of the secret of every API token, which tells it from the token of a web UI session.
 */
export const API_TOKEN_PREFIX = 'oibus_';

/**
 * The maximum length of the name of an API token.
 */
export const API_TOKEN_NAME_MAX_LENGTH = 100;
