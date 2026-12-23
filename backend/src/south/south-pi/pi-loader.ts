/**
 * `@oibus/pi` is a Windows-only optional dependency (`"os": ["win32"]`): npm skips it on Linux/macOS, so it is never
 * imported statically — these types mirror the part of its API used by the PI south connector, and the module itself is
 * required lazily, only when a connection is opened.
 */
import type { Instant } from '../../../shared/model/common/types';

export interface PiServerInfo {
  name: string;
  version: string;
  uniqueId: string;
}

export type PiValue = string | number | boolean | null;

export interface PiRecordedValue {
  /**
   * A standard OIBus instant (UTC, milliseconds, `2026-01-01T12:00:00.000Z`): the driver formats it so
   * (`FormatInstant` of oibus-pi), and the tracked instant is found by comparing these values as text.
   */
  timestamp: Instant;
  value: PiValue;
  good: boolean;
}

export interface PiPointValues {
  point: string;
  values: Array<PiRecordedValue>;
}

export interface PiReadResult {
  points: Array<PiPointValues & { name: string; filter?: string }>;
  notFound: Array<string>;
  pointsErrors: Array<{ names: Array<string>; filter?: string; error: string }>;
  queries: Array<{ query: string; filter?: string; points: Array<PiPointValues>; error?: string }>;
}

/** A point found, with the point attributes requested (descriptor, engunits...), as text */
export interface PiPoint {
  name: string;
  attributes: Record<string, string>;
}

/** A database, an element or an attribute of a PI AF Server */
export interface AfNode {
  kind: 'database' | 'element' | 'attribute';
  name: string;
  /** Full AF path, such as `\\AFSERVER\Database\Site\Pump 3|Flow` */
  path: string;
  description?: string;
  hasChildren: boolean;
  template?: string;
  unit?: string;
  valueType?: string;
  dataReference?: string;
  excluded?: boolean;
  /** The PI point of an attribute with a PI Point data reference, and the PI Data Archive holding it */
  piPoint?: { name: string; server?: string };
}

export interface AfAttributesResult {
  attributes: Array<AfNode>;
  unresolved: Array<string>;
  errors: Array<{ path: string; error: string }>;
}

export interface PiRequestOptions {
  /** Time of the whole request, in ms */
  timeout?: number;
  /** Time PI may go without giving anything, in ms, however long the whole request takes */
  stallTimeout?: number;
}

export interface PiConnection {
  readonly info: PiServerInfo;
  recordedValues(
    startTime: string,
    endTime: string,
    request: { points?: Array<{ name: string; filter?: string }>; queries?: Array<{ query: string; filter?: string }> },
    options?: PiRequestOptions & { pageSize?: number }
  ): Promise<PiReadResult>;
  findPoints(
    request: { names?: Array<string>; nameFilter?: string; sourceFilter?: string; attributes?: Array<string> },
    options?: PiRequestOptions
  ): Promise<Array<PiPoint>>;
  afServer(): Promise<{ name: string } | null>;
  afChildren(path: string | null, options?: PiRequestOptions): Promise<Array<AfNode>>;
  afAttributes(paths: Array<string>, options?: PiRequestOptions): Promise<AfAttributesResult>;
  disconnect(): Promise<void>;
}

export interface IPi {
  PiConnection: {
    connect(options?: { serverName?: string; connectionTimeout?: number; afServerName?: string }): Promise<PiConnection>;
  };
}

let pi: IPi | null = null;

// eslint-disable-next-line @typescript-eslint/no-require-imports
export function importPi(load: () => unknown = () => require('@oibus/pi')): IPi | null {
  try {
    return (load() as IPi | null) ?? null;
  } catch {
    return null;
  }
}

export function loadPi(load?: () => unknown): IPi | null {
  if (pi) {
    return pi;
  }

  pi = importPi(load);
  return pi;
}
