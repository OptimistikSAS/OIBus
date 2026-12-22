import { isDeepStrictEqual } from 'node:util';

import type { OIBusObjectAttribute } from '../../shared/model/connector/form.model';
import { withProxyAsObject } from '../../shared/model/connector/proxy.model';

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

/**
 * A secret as the text to encrypt, empty when there is none. The options of a transformer are not validated against its
 * manifest: one may be a number or a boolean.
 * @throws OIBusValidationError when it is an object or an array
 */
export const toSecretText = (name: string, value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    throw new OIBusValidationError(`"${name}" must be a text`);
  }
  return String(value);
};

/** The name of a secret used by a row, left empty, which a saved row has: null when there is none */
const findMissingSecret = (row: Settings, savedRow: Settings, manifest: OIBusObjectAttribute): string | null => {
  for (const attribute of manifest.attributes.map(withProxyAsObject)) {
    const value = row[attribute.key];
    const saved = savedRow[attribute.key];
    if (attribute.type === 'secret') {
      if (!value && saved && isSecretUsed(attribute.key, row, manifest)) return attribute.key;
    } else if (attribute.type === 'object' && value && saved) {
      const missing = findMissingSecret(value as Settings, saved as Settings, attribute);
      if (missing) return missing;
    } else if (attribute.type === 'array' && Array.isArray(value) && Array.isArray(saved)) {
      for (const element of value as Array<Settings>) {
        for (const savedElement of saved as Array<Settings>) {
          const missing = findMissingSecret(element, savedElement, attribute.rootAttribute);
          if (missing) return missing;
        }
      }
    }
  }
  return null;
};

/**
 * The saved row each row of an array comes from, whose secrets it keeps, `null` for a new one. A row has no id, and its
 * position changes when another one is removed: it comes from the saved row with the same values, secrets apart. One with
 * other values comes from the only saved row it can be an edition of, the rows keeping their order and the new ones being
 * added at the end.
 * @param withoutSecrets a row without its secrets, to compare it
 * @throws OIBusValidationError when a secret left empty may be the one of several saved rows: it must be entered again
 */
export const matchSavedRows = (
  rows: Array<Settings>,
  savedRows: Array<Settings>,
  manifest: OIBusObjectAttribute,
  withoutSecrets: (row: Settings) => Settings
): Array<Settings | null> => {
  if (savedRows.length === 0) return rows.map(() => null);

  const values = rows.map(withoutSecrets);
  const savedValues = savedRows.map(withoutSecrets);
  const indexesOf = (list: Array<Settings>, value: Settings) => [...list.keys()].filter(index => isDeepStrictEqual(list[index], value));
  // The index of the saved row of each row, null for a new one, undefined when it is not known (yet)
  const matches = values.map((value, index): number | null | undefined => {
    const saved = indexesOf(savedValues, value);
    const same = indexesOf(values, value);
    // One of several identical rows was removed: which one is not known
    if (saved.length > same.length) return undefined;
    return saved.length === 0 ? undefined : (saved[same.indexOf(index)] ?? null);
  });
  const known = matches.filter(match => typeof match === 'number');
  const free = [...savedRows.keys()].filter(index => !known.includes(index));
  const inOrder = known.every((match, index) => index === 0 || known[index - 1] < match);
  /** The saved rows a row can come from: between the ones of the rows around it, and not before its own position */
  const candidatesOf = (index: number) => {
    if (!inOrder) return free;
    const previous =
      matches
        .slice(0, index)
        .filter(match => typeof match === 'number')
        .at(-1) ?? -1;
    const next = matches.slice(index + 1).find(match => typeof match === 'number') ?? savedRows.length;
    return free.filter(candidate => candidate > previous && candidate < next && candidate >= index);
  };
  const candidates = matches.map((match, index) => (match === undefined ? candidatesOf(index) : []));

  return matches.map((match, index) => {
    if (match === null) return null;
    if (match !== undefined) return savedRows[match];
    const [candidate, ...others] = candidates[index];
    if (candidate === undefined) return null;
    const isOnlyRow = candidates.every((element, other) => other === index || !element.includes(candidate));
    if (others.length === 0 && isOnlyRow) return savedRows[candidate];
    for (const savedIndex of candidates[index]) {
      const missing = findMissingSecret(rows[index], savedRows[savedIndex], manifest);
      if (missing) {
        throw new OIBusValidationError(
          `Enter "${missing}" again in row ${index + 1}: several rows changed, and the one it was saved for is not known`
        );
      }
    }
    return null;
  });
};
