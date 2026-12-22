import { JSONPath } from 'jsonpath-plus';

import { injectIndices } from '../service/utils';

// A path made only of property names, array indices and [*], which can be followed without jsonpath-plus. A name starting
// with a digit is left to the library, which handles it as an index.
const SIMPLE_PATH_REGEX = /^\$(?:\.[\p{L}_][\p{L}\p{N}_-]*|\[\d+\]|\[\*\])+$/u;
const SIMPLE_PATH_KEY_REGEX = /\.([^.[\]]+)|\[([^\]]+)\]/g;
const WILDCARD = '*';

/**
 * Keys of a simple path ("$[*].data.value" -> ["*", "data", "value"]), or null for any other path. Following the keys
 * directly gives the same result as jsonpath-plus for a fraction of its cost, on contents with many rows. The library
 * also keeps every path it has parsed forever, that is to say one or several per row and per field.
 */
function getSimplePathKeys(path: string): Array<string> | null {
  if (!SIMPLE_PATH_REGEX.test(path)) return null;
  return Array.from(path.matchAll(SIMPLE_PATH_KEY_REGEX), match => match[1] ?? match[2]);
}

/** Value of `key` in `value`, or undefined, with the rules of jsonpath-plus: own properties only, of strings as well */
function getOwnValue(value: unknown, key: string): unknown {
  return value && Object.hasOwn(value as object, key) ? (value as Record<string, unknown>)[key] : undefined;
}

/** Same as resolveJsonPath, for the keys of a simple path without wildcard */
function resolveKeys(keys: Array<string>, json: unknown): unknown {
  if (typeof json === 'string') {
    try {
      json = JSON.parse(json);
    } catch {
      return undefined;
    }
  }
  if (!json) return undefined;

  let value: unknown = json;
  // Intermediate strings found on the way, with the number of keys which lead to them
  let strings: Array<{ value: string; depth: number }> | null = null;
  for (let i = 0; i < keys.length; i++) {
    value = getOwnValue(value, keys[i]);
    if (typeof value === 'string' && i < keys.length - 1) {
      (strings ??= []).push({ value, depth: i + 1 });
    }
  }
  if (strings) {
    for (let i = strings.length - 1; i >= 0; i--) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(strings[i].value);
      } catch {
        continue;
      }
      const resolved = resolveKeys(keys.slice(strings[i].depth), parsed);
      if (resolved !== undefined && resolved !== null) return resolved;
    }
  }
  return value;
}

/**
 * Prepare the resolution of the path of a field for many rows. For each row, the result is the one of
 * `resolveJsonPath(injectIndices(path, indices), json)`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createRowPathResolver(path: string): (indices: Array<number>, json: unknown) => any {
  const keys = getSimplePathKeys(path);
  const wildcards = keys?.filter(key => key === WILDCARD).length ?? 0;
  return (indices, json) => {
    // Without enough indices, some wildcards remain in the path
    if (!keys || indices.length < wildcards) {
      return resolveJsonPath(injectIndices(path, indices), json);
    }
    let position = 0;
    const rowKeys = wildcards === 0 ? keys : keys.map(key => (key === WILDCARD ? String(indices[position++]) : key));
    return resolveKeys(rowKeys, json);
  };
}

/**
 * Indices of the rows matched by a simple path when all its wildcards iterate over arrays, as resolveJsonPathRows gives
 * them. Returns null when a wildcard is on an object: jsonpath-plus then has its own rules.
 */
function findRows(keys: Array<string>, json: unknown): Array<{ indices: Array<number> }> | null {
  let nodes: Array<{ value: unknown; indices: Array<number> }> = [{ value: json, indices: [] }];
  for (const key of keys) {
    const next: Array<{ value: unknown; indices: Array<number> }> = [];
    for (const { value, indices } of nodes) {
      if (key === WILDCARD) {
        if (Array.isArray(value)) {
          for (let i = 0; i < value.length; i++) {
            next.push({ value: value[i], indices: [...indices, i] });
          }
        } else if (value && typeof value === 'object') {
          return null;
        }
      } else if (value && Object.hasOwn(value as object, key)) {
        // The indices written in the path itself are part of the indices of the row
        next.push({ value: (value as Record<string, unknown>)[key], indices: /^\d/.test(key) ? [...indices, Number(key)] : indices });
      }
    }
    nodes = next;
  }
  return nodes.map(({ indices }) => ({ indices }));
}

/**
 * Splits a JSONPath expression into its individual navigation segments.
 * e.g. "$[0].data.diameters[1].value" -> ["$", "[0]", ".data", ".diameters", "[1]", ".value"]
 */
function splitPathSegments(path: string): Array<string> {
  const segments: Array<string> = [];
  const regex = /\$|\.[^.[\]]+|\[[^\]]+\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(path)) !== null) {
    segments.push(match[0]);
  }
  return segments;
}

/** Extracts every numeric array index found in a JSONPath "path" string, in encounter order. */
function extractIndices(path: string): Array<number> {
  const indices: Array<number> = [];
  const indexRegex = /\[(\d+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = indexRegex.exec(path)) !== null) {
    indices.push(Number(match[1]));
  }
  return indices;
}

/**
 * Resolves a JSONPath expression against a value, automatically parsing any
 * JSON-stringified intermediate node when normal traversal would otherwise fail
 * (e.g. an MQTT message whose payload is a JSON string). Leaf strings are left untouched.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function resolveJsonPath(path: string, json: unknown): any {
  const keys = getSimplePathKeys(path);
  if (keys && !keys.includes(WILDCARD)) {
    return resolveKeys(keys, json);
  }

  if (typeof json === 'string') {
    try {
      json = JSON.parse(json);
    } catch {
      return undefined;
    }
  }
  if (json === null || json === undefined) return undefined;

  // Scan right-to-left through path segments to find the deepest JSON-stringified
  // intermediate node, parse it, then run the remaining suffix path on the parsed value.
  // This takes priority over plain traversal below: jsonpath-plus falls through to native
  // JS property access (e.g. `.length` on a string returns its character count) which can
  // produce a "successful" but wrong result for a leaf that only looks like a string because
  // it hasn't been parsed yet (e.g. an MQTT message payload). A value recovered by actually
  // parsing the embedded JSON is always the one we want when both are available.
  const segments = splitPathSegments(path);
  for (let i = segments.length - 1; i >= 2; i--) {
    const prefix = segments.slice(0, i).join('');
    const suffix = '$' + segments.slice(i).join('');
    const intermediate = JSONPath({ path: prefix, json: json as object, wrap: false });
    if (typeof intermediate !== 'string') continue;
    try {
      const parsed = JSON.parse(intermediate);
      const resolved = resolveJsonPath(suffix, parsed);
      if (resolved !== undefined && resolved !== null) return resolved;
    } catch {
      continue;
    }
  }

  return JSONPath({ path, json: json as object, wrap: false });
}

/**
 * Resolves every row matched by a row-iterator JSONPath, returning the ordered array indices
 * consumed along each match — including indices from *inside* a JSON-stringified intermediate
 * node (e.g. a single MQTT message payload holding several metrics in one string field).
 *
 * This mirrors `resolveJsonPath`'s "auto-parse an embedded JSON string" behavior, but fans out
 * across every match instead of returning one value, so a row-iterator path can cross a string
 * boundary (e.g. `$[*].message.metrics[*]`) and still yield one row per nested match rather than
 * being stuck at one row per top-level element. The returned indices feed `injectIndices` so each
 * column's per-row path resolves to the right specific row.
 */
export function resolveJsonPathRows(path: string, json: unknown): Array<{ indices: Array<number> }> {
  if (typeof json === 'string') {
    try {
      json = JSON.parse(json);
    } catch {
      return [];
    }
  }
  if (json === null || json === undefined) return [];

  const keys = getSimplePathKeys(path);
  const rows = keys && findRows(keys, json);
  if (rows && rows.length > 0) return rows;

  const direct = JSONPath({ path, json: json as object, resultType: 'all' }) as Array<{ path: string }>;
  if (direct.length > 0) {
    return direct.map(node => ({ indices: extractIndices(node.path) }));
  }

  // No direct matches: scan right-to-left for the deepest JSON-stringified intermediate node(s),
  // parse each, and recurse into it with the remaining suffix path. The prefix may itself match
  // several nodes (e.g. one string per top-level array element), each expanded independently.
  const segments = splitPathSegments(path);
  for (let i = segments.length - 1; i >= 2; i--) {
    const prefix = segments.slice(0, i).join('');
    const suffix = '$' + segments.slice(i).join('');
    const prefixMatches = JSONPath({ path: prefix, json: json as object, resultType: 'all' }) as Array<{
      value: unknown;
      path: string;
    }>;
    const rows: Array<{ indices: Array<number> }> = [];
    for (const prefixMatch of prefixMatches) {
      if (typeof prefixMatch.value !== 'string') continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(prefixMatch.value);
      } catch {
        continue;
      }
      const prefixIndices = extractIndices(prefixMatch.path);
      for (const suffixRow of resolveJsonPathRows(suffix, parsed)) {
        rows.push({ indices: [...prefixIndices, ...suffixRow.indices] });
      }
    }
    if (rows.length > 0) return rows;
  }

  return [];
}
