/**
 * `@oibus/opc-classic` is a Windows-only optional dependency (`"os": ["win32"]`): npm skips it on Linux/macOS, so it is
 * never imported statically — these types mirror the part of its API used by the OPC south connector, and the module
 * itself is required lazily, only when a connection is opened.
 */
import type { Instant } from '../../../shared/model/common/types';

export type OpcMode = 'da' | 'hda';

export interface OpcServerInfo {
  vendorInfo: string;
  productVersion: string;
  serverState: string;
}

export interface OpcRawValue {
  nodeId: string;
  /**
   * A standard OIBus instant (UTC, milliseconds, `2026-01-01T12:00:00.000Z`): the driver formats it so
   * (`FormatInstant` of oibus-opc-classic), and the tracked instant is found by comparing these values as text.
   */
  timestamp: Instant;
  value: string;
  quality: string;
}

export interface OpcConnectOptions {
  /** Time to connect to the server, in ms */
  connectionTimeout?: number;
}

export interface OpcRequestOptions {
  /** Time the server may take to answer, in ms: each time, for a request made of several calls (pages of an HDA read, branches of a browse) */
  timeout?: number;
}

export interface OpcHdaReadOptions extends OpcRequestOptions {
  aggregate?: string;
  resampling?: string;
  maxReadValues?: number;
  intervalReadDelay?: number;
}

/**
 * A node of the address space: an item (`isItem`), a branch (`hasChildren`) or both. `nodeId` is passed back as the server
 * returned it to browse the children of a branch, or to read an item. `nodes` holds the children of a recursive browse only.
 */
export interface OpcNode {
  name: string;
  nodeId: string;
  isItem: boolean;
  hasChildren: boolean;
  nodes: Array<OpcNode>;
}

export interface OpcConnection {
  readonly serverInfo: OpcServerInfo;
  read(startTime: string, endTime: string, nodeIds: Array<string>, options?: OpcHdaReadOptions): Promise<Array<OpcRawValue>>;
  /** The children of `nodeId` (`''` for the root), and their own descendants with `recursive` */
  browse(nodeId: string, recursive: boolean, options?: OpcRequestOptions): Promise<Array<OpcNode>>;
  disconnect(): Promise<void>;
}

export interface IOpcClassic {
  OpcConnection: {
    connect(host: string, serverName: string, mode: OpcMode, options?: OpcConnectOptions): Promise<OpcConnection>;
  };
}

let opcClassic: IOpcClassic | null = null;

// eslint-disable-next-line @typescript-eslint/no-require-imports
export function importOpcClassic(load: () => unknown = () => require('@oibus/opc-classic')): IOpcClassic | null {
  try {
    return (load() as IOpcClassic | null) ?? null;
  } catch {
    return null;
  }
}

export function loadOpcClassic(load?: () => unknown): IOpcClassic | null {
  if (opcClassic) {
    return opcClassic;
  }

  opcClassic = importOpcClassic(load);
  return opcClassic;
}
