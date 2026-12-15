/**
 * What an API token may do on the public API (`/api`). Each endpoint declares the scopes it requires in the OpenAPI spec
 * (`x-required-scopes`), named `action:resource` as in OAuth 2.0:
 *  - `read:config`: read the configuration (connectors, history queries, items, scan modes, transformers, certificates,
 *    engine settings, registration) and export it;
 *  - `read:metrics`: read the metrics of the engine, the connectors and the history queries, and their history;
 *  - `read:data`: read the last values of the items, which are process data;
 *  - `read:logs`: search the logs;
 *  - `operate:oibus`: start and stop the connectors and history queries, restart OIBus;
 *  - `write:data-flow`: create, update and delete the connectors, history queries, items and scan modes;
 *  - `write:custom-code`: create, update and delete the custom transformers, which run code (in a sandbox);
 *  - `write:engine`: update the general, transformation, proxy and logger settings of the engine;
 *  - `write:access`: update the web server settings, which control who can reach OIBus;
 *  - `write:certificates`: change the certificate store and export the private keys of its certificates;
 *  - `write:registration`: register OIBus to OIAnalytics and update its registration;
 *  - `push:content`: push data into the North connectors through the content endpoints (`/api/content`).
 *
 * A token holds one or more scopes. It is never accepted on the internal API of the web UI (`/internal/api`).
 */
export const API_TOKEN_SCOPES = [
  'read:config',
  'read:metrics',
  'read:data',
  'read:logs',
  'operate:oibus',
  'write:data-flow',
  'write:custom-code',
  'write:engine',
  'write:access',
  'write:certificates',
  'write:registration',
  'push:content'
] as const;

/**
 * A scope of an API token.
 * @example 'read:config'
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
