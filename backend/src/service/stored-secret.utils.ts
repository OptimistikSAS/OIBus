import type { OIBusObjectAttribute } from '../../shared/model/connector/form.model';

import { OIBusValidationError } from '../model/types';

/**
 * The settings telling which server the secrets next to them, or in an object next to them, are sent to. A manifest with a
 * secret and a new setting of this kind must have it here (see the tests).
 */
const SERVER_KEYS: ReadonlyArray<string> = [
  'host',
  'port',
  'url',
  'clusterUrl',
  'customUrl',
  'account',
  'connectionString',
  'inputFolder',
  'outputFolder'
];
const FOLDER_KEYS: ReadonlyArray<string> = ['inputFolder', 'outputFolder'];

/**
 * The settings telling how the connection to the server is encrypted, when its address does not, and their values without
 * encryption. A manifest with a secret and a new setting of this kind must have it here (see the tests).
 */
const ENCRYPTION_KEYS: ReadonlyArray<string> = ['encryption', 'sslMode', 'protocol', 'securityMode'];
const NOT_ENCRYPTED_VALUES: ReadonlyArray<unknown> = [false, 'none', 'http'];

/** A connection string which needs no other password: it holds one, even empty, or uses the account running OIBus */
const PASSWORDLESS_CONNECTION_STRING =
  /(?:^|;)\s*(?:(?:pwd|password)\s*=|(?:trusted_connection|integrated security)\s*=\s*(?:yes|true|sspi)\s*(?:;|$))/i;

/** The passphrase of a private key opens the key on this machine: it is sent to no server */
const NEVER_SENT_KEYS: ReadonlyArray<string> = ['passphrase'];

type Settings = Record<string, unknown>;

/** The server of a setting: neither the path of a URL, nor the folders of a share, change where a secret is sent */
const toServer = (key: string, value: unknown): string => {
  const text = String(value ?? '').trim();
  if (FOLDER_KEYS.includes(key)) {
    // A network share (\\server\share), any other folder being on this machine
    const share = /^[\\/]{2}([^\\/]+)/.exec(text);
    return share ? share[1].toLowerCase() : '';
  }
  // The options of a connection string may name other servers: compared as a whole
  if (key !== 'connectionString' && text.includes('://')) {
    try {
      const { protocol, host } = new URL(text);
      return `${protocol}//${host}`.toLowerCase();
    } catch {
      // Not a URL: compared as it is
    }
  }
  return key === 'connectionString' ? text : text.toLowerCase();
};

/**
 * Whether a setting names another server than the saved one. Left empty, it names none: the secret is sent nowhere, and
 * naming a server later is a change.
 */
export const namesAnotherServer = (key: string, value: unknown, savedValue: unknown): boolean => {
  const server = toServer(key, value);
  return server !== '' && server !== toServer(key, savedValue);
};

/** Whether a new proxy sees the requests to a server, reached in clear (http://) */
export const isSeenByNewProxy = (
  serverUrl: unknown,
  proxy: { enabled?: unknown; url?: unknown } | null | undefined,
  savedProxy: { enabled?: unknown; url?: unknown } | null | undefined
): boolean =>
  /^\s*http:\/\//i.test(String(serverUrl ?? '')) &&
  proxy?.enabled === true &&
  namesAnotherServer('url', proxy.url, savedProxy?.enabled === true ? savedProxy.url : null);

/**
 * Whether settings send their secrets to another server than the saved ones, or let others read them: their own server is
 * another one, its connection is no longer encrypted, or a new proxy sees the requests to a server reached in clear.
 */
export const sendsSecretsElsewhere = (settings: Settings, savedSettings: Settings, manifest: OIBusObjectAttribute): boolean => {
  const serverKeys = manifest.attributes.map(attribute => attribute.key).filter(key => SERVER_KEYS.includes(key));
  if (serverKeys.some(key => namesAnotherServer(key, settings[key], savedSettings[key]))) {
    return true;
  }
  const noLongerEncrypted = manifest.attributes.some(
    ({ key }) =>
      ENCRYPTION_KEYS.includes(key) && NOT_ENCRYPTED_VALUES.includes(settings[key]) && !NOT_ENCRYPTED_VALUES.includes(savedSettings[key])
  );
  return (
    noLongerEncrypted ||
    manifest.attributes.some(
      ({ type, key }) =>
        type === 'proxy' &&
        serverKeys.some(serverKey =>
          isSeenByNewProxy(
            settings[serverKey],
            settings[key] as Settings | null | undefined,
            savedSettings[key] as Settings | null | undefined
          )
        )
    )
  );
};

/** Whether an attribute applies, given the values of the others (see `OIBusEnablingCondition`) */
export const isApplicable = (key: string, settings: Settings, manifest: OIBusObjectAttribute): boolean =>
  manifest.enablingConditions
    .filter(condition => condition.targetPathFromRoot === key)
    .every(({ referralPathFromRoot, values, operator }) => {
      const value = settings[referralPathFromRoot] ?? null;
      switch (operator) {
        case 'CONTAINS':
          return values.some(expected => String(value ?? '').includes(String(expected)));
        case 'NOT_EQUAL':
          return !values.includes(value as string);
        default:
          return values.includes(value as string);
      }
    });

/**
 * Whether settings use a secret: it applies (see `isApplicable`), and a password goes with a username, or with a connection
 * string which needs one. A server without authentication can then replace one with a saved password.
 */
export const isSecretUsed = (key: string, settings: Settings, manifest: OIBusObjectAttribute): boolean => {
  if (!isApplicable(key, settings, manifest)) {
    return false;
  }
  const hasAttribute = (name: string) => manifest.attributes.some(attribute => attribute.key === name);
  if (key !== 'password') {
    return true;
  }
  if (hasAttribute('username')) {
    return String(settings.username ?? '').trim() !== '';
  }
  return !hasAttribute('connectionString') || !PASSWORDLESS_CONNECTION_STRING.test(String(settings.connectionString ?? ''));
};

/**
 * The saved secret to keep when settings leave it empty: a secret belongs to the server it was saved for. `sentElsewhere` tells
 * whether the settings send it to another server, or no longer encrypted (see `sendsSecretsElsewhere`): the secret must then
 * be entered again, or is dropped when the settings do not use it.
 * @throws OIBusValidationError when it must be entered again
 */
export const keepSavedSecret = <T extends string | null>(name: string, saved: T, sentElsewhere: boolean, used: boolean): T | null => {
  if (!saved || !sentElsewhere || NEVER_SENT_KEYS.includes(name)) {
    return saved;
  }
  if (used) {
    throw new OIBusValidationError(
      `Enter "${name}" again: the saved one is only kept for the server it was saved for, with the same encryption`
    );
  }
  return null;
};

/** Same, for a secret sent to the server of a URL (or of a host) which is not in the manifest of a connector */
export const keepSavedSecretOfUrl = (
  name: string,
  saved: string | null,
  url: string | null | undefined,
  savedUrl: string | null | undefined,
  used = true
): string | null => keepSavedSecret(name, saved, namesAnotherServer('url', url, savedUrl), used);
