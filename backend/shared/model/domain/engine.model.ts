import type { OIBusRecord } from '../common/content.model';
import type { Instant } from '../common/types';
import type { PresentedServerIdentity } from './server-identity.model';

/**
 * List of allowed durations for the authentication token lifetime, in the same
 * format accepted by jsonwebtoken's `expiresIn` (via the `ms` package).
 */
export const AUTH_TOKEN_DURATIONS = ['1h', '6h', '1d', '3d', '7d', '14d', '30d'] as const;
/**
 * Type representing an allowed authentication token duration.
 * @example "7d"
 */
export type AuthTokenDuration = (typeof AUTH_TOKEN_DURATIONS)[number];

/**
 * List of protocols the web server can serve its UI and API with.
 */
export const WEB_SERVER_PROTOCOLS = ['http', 'https'] as const;
/**
 * Type representing a web server protocol.
 * @example "https"
 */
export type WebServerProtocol = (typeof WEB_SERVER_PROTOCOLS)[number];

/**
 * HTTPS settings of a server of OIBus: its web server, or its proxy server.
 */
export interface WebServerHttpsSettings {
  /**
   * Whether the server serves HTTPS instead of HTTP.
   * @example true
   */
  enabled: boolean;

  /**
   * The id of the certificate of the OIBus certificate store presented by the server (with its private key and CA chain).
   * Required when HTTPS is enabled.
   * @example "certificateId"
   */
  certificateId: string | null;
}

/**
 * A remote address allowed to reach a service of OIBus (its web server, content endpoints or proxy server). Local
 * connections (127.0.0.1, ::1) are always allowed.
 */
export interface AllowedAddress {
  /**
   * An IPv4 or IPv6 address, or a range of addresses in CIDR notation. An IPv4 address or range also matches its
   * IPv4-mapped IPv6 form (`::ffff:192.168.1.10`). `0.0.0.0/0` and `::/0` allow every address.
   * @example "192.168.1.0/24"
   */
  address: string;

  /**
   * What the address is allowed for, or who uses it.
   * @example "Workstations of the maintenance team"
   */
  description: string;
}

const IPV4_BYTE = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4_PATTERN = new RegExp(`^${IPV4_BYTE}(?:\\.${IPV4_BYTE}){3}$`);
const HEXTET_PATTERN = /^[0-9a-fA-F]{1,4}$/;
const PREFIX_PATTERN = /^(?:0|[1-9]\d{0,2})$/;

const isIPv6Address = (address: string): boolean => {
  const halves = address.split('::');
  if (halves.length > 2) return false;
  const toGroups = (half: string): Array<string> => (half === '' ? [] : half.split(':'));
  const groups = halves.flatMap(toGroups);
  // An embedded IPv4 address (`::ffff:192.168.1.10`) ends the address and counts as two groups
  const last = groups[groups.length - 1];
  const embeddedIPv4 = last !== undefined && last.includes('.');
  if (embeddedIPv4 && !IPV4_PATTERN.test(last)) return false;
  const hextets = embeddedIPv4 ? groups.slice(0, -1) : groups;
  if (!hextets.every(group => HEXTET_PATTERN.test(group))) return false;
  const groupCount = hextets.length + (embeddedIPv4 ? 2 : 0);
  return halves.length === 2 ? groupCount < 8 : groupCount === 8;
};

/**
 * The IP version of an allowed address (an IPv4 or IPv6 address, or a CIDR range), or null when it is not one.
 */
export const getAllowedAddressFamily = (address: string): 'ipv4' | 'ipv6' | null => {
  const [ip, prefix, ...rest] = address.split('/');
  if (rest.length > 0) return null;
  const family = IPV4_PATTERN.test(ip) ? 'ipv4' : isIPv6Address(ip) ? 'ipv6' : null;
  if (!family || prefix === undefined) return family;
  if (!PREFIX_PATTERN.test(prefix)) return null;
  return Number(prefix) <= (family === 'ipv4' ? 32 : 128) ? family : null;
};

/**
 * A destination the proxy server of OIBus forwards requests to. The proxy server refuses the requests to any other
 * destination: with no destination, it refuses every request.
 */
export interface AllowedDestination {
  /**
   * The host requested by the client: a host name (`historian.plant.local`), every subdomain of a domain
   * (`*.example.com`, which does not match `example.com` itself), an IPv4 or IPv6 address, a range of addresses in CIDR
   * notation, or `*` for every host. The loopback addresses (`localhost`, `127.0.0.0/8`, `::1`) only match an entry
   * naming them: neither `*`, a wildcard nor a range containing them does. Host names are compared without case.
   * @example "*.example.com"
   */
  host: string;

  /**
   * The port allowed on that host, or null for every port.
   * @example 443
   */
  port: number | null;

  /**
   * What the destination is, or why it is allowed.
   * @example "OIAnalytics"
   */
  description: string;
}

/** The host of an allowed destination matching every host but the loopback ones */
export const ANY_DESTINATION_HOST = '*';

/** The allowed destination of a proxy server forwarding requests to every host but the loopback ones, on every port */
export const EVERY_DESTINATION: AllowedDestination = { host: ANY_DESTINATION_HOST, port: null, description: 'Every destination' };

const HOST_LABEL_PATTERN = /^(?!-)[a-zA-Z\d_-]{1,63}(?<!-)$/;

/** Whether `name` is a host name: dot-separated labels of letters, digits, `-` and `_` */
const isHostName = (name: string): boolean => name.length <= 253 && name.split('.').every(label => HOST_LABEL_PATTERN.test(label));

/**
 * Whether `host` is the host of an allowed destination (see `AllowedDestination.host`): `*`, `*.` followed by a host
 * name, a host name, an IP address or a CIDR range
 */
export const isValidDestinationHost = (host: string): boolean => {
  if (host === ANY_DESTINATION_HOST) return true;
  if (getAllowedAddressFamily(host)) return true;
  return isHostName(host.startsWith('*.') ? host.slice(2) : host);
};

/**
 * The largest file size limit of the content endpoints, in MiB (1 TiB): a file is written to the disk as it is received.
 */
export const CONTENT_ENDPOINT_MAX_FILE_SIZE = 1024 * 1024;

/**
 * The largest JSON content size limit of the content endpoints, in MiB: a JSON content is held in memory, parsed and
 * serialized again before it is cached (a JavaScript string cannot hold 512 MiB).
 */
export const CONTENT_ENDPOINT_MAX_CONTENT_SIZE = 256;

/**
 * Settings of the content endpoints of the web server (`/api/content`), through which external systems push data to the
 * North connectors.
 */
export interface ContentEndpointSettings {
  /**
   * Whether the content endpoints accept data.
   * @example false
   */
  enabled: boolean;

  /**
   * The remote addresses allowed to push data. They are checked instead of the ones of the web server.
   */
  allowedAddresses: Array<AllowedAddress>;
  /**
   * The largest file accepted by `POST /api/content/file`, in MiB (at most `CONTENT_ENDPOINT_MAX_FILE_SIZE`). A larger
   * file is rejected (413).
   * @example 1024
   */
  maxFileSize: number;

  /**
   * The largest JSON body accepted by `POST /api/content/content`, in MiB (at most `CONTENT_ENDPOINT_MAX_CONTENT_SIZE`).
   * A larger body is rejected (413).
   * @example 20
   */
  maxContentSize: number;
}

/**
 * Settings of the engine bounding the memory and the concurrency of the transformations, shared by every North and
 * history query. A change applies without restart: to the transformations starting next, the running ones finishing with
 * the previous settings.
 */
export interface EngineTransformationSettings {
  /**
   * The size from which a file on disk is a large file for the custom transformers, in MiB: a custom transformer reads a
   * whole file in memory, so at most `maxConcurrentLargeFiles` large files are transformed by custom transformers at once.
   * The standard transformers do not wait.
   * @example 16
   */
  largeFileSize: number;

  /**
   * The most large files transformed at once by custom transformers, in all the Norths and history queries.
   * @example 2
   */
  maxConcurrentLargeFiles: number;

  /**
   * The most custom transformers running at once, by all the Norths and history queries, each one in a sandbox of
   * `customTransformerMemory`: the others wait their turn.
   * @example 3
   */
  maxConcurrentCustomTransformers: number;

  /**
   * The memory of the sandbox of a custom transformer run, in MiB: a run needing more fails. It must be at least twice
   * the largest content a custom transformer accepts (`maxInputSize`).
   * @example 256
   */
  customTransformerMemory: number;
}

/** The transformation settings OIBus had before they were settings, given to a new OIBus */
export const DEFAULT_TRANSFORMATION_SETTINGS: EngineTransformationSettings = {
  largeFileSize: 16,
  maxConcurrentLargeFiles: 2,
  maxConcurrentCustomTransformers: 3,
  customTransformerMemory: 256
};

/** The bounds of each transformation setting (see `EngineTransformationSettings`) */
export const TRANSFORMATION_SETTINGS_BOUNDS: Record<keyof EngineTransformationSettings, { min: number; max: number }> = {
  // In MiB: 1 TiB
  largeFileSize: { min: 1, max: 1024 * 1024 },
  maxConcurrentLargeFiles: { min: 1, max: 64 },
  maxConcurrentCustomTransformers: { min: 1, max: 64 },
  // In MiB: the sandbox needs some memory for its libraries, and the V8 heap of a sandbox can't reach 16 GiB
  customTransformerMemory: { min: 32, max: 16 * 1024 }
};

/**
 * The largest content a custom transformer can accept, in MiB, with this memory of its sandbox (see
 * `EngineTransformationSettings.customTransformerMemory`): half of it, the sandbox having to hold the content copied as
 * a string, what the code makes of it and the output.
 */
export const maxCustomTransformerInputSize = (customTransformerMemory: number): number => Math.floor(customTransformerMemory / 2);

/**
 * The largest content a custom transformer accepts by default, in MiB (see `CustomTransformerDTO.maxInputSize`), when the
 * memory of its sandbox allows it.
 */
export const DEFAULT_CUSTOM_TRANSFORMER_MAX_INPUT_SIZE = 64;

/**
 * The limits of the queue of a North connector, holding the contents received while it transforms and caches the previous
 * ones: the number of contents, and the memory they hold, in MiB (see `NorthConnectorDTO.caching.throttling`).
 */
export interface NorthCacheQueueLimits {
  maxQueuedContents: number;
  maxQueuedContentSize: number;
}

export const DEFAULT_NORTH_CACHE_QUEUE_LIMITS: NorthCacheQueueLimits = {
  maxQueuedContents: 100,
  maxQueuedContentSize: 64
};

export const NORTH_CACHE_QUEUE_LIMITS_BOUNDS: Record<keyof NorthCacheQueueLimits, { min: number; max: number }> = {
  maxQueuedContents: { min: 1, max: 100_000 },
  // In MiB: 16 GiB
  maxQueuedContentSize: { min: 1, max: 16 * 1024 }
};

/**
 * List of possible registration statuses.
 */
export const REGISTRATION_STATUS = ['NOT_REGISTERED', 'PENDING', 'REGISTERED'] as const;
/**
 * Type representing a registration status.
 * @example 'REGISTERED'
 */
export type RegistrationStatus = (typeof REGISTRATION_STATUS)[number];

/**
 * Whether OIBus reaches OIAnalytics at this host with TLS, validating its certificate (see `ServerCertificateValidation`):
 * not with an `http://` host
 */
export function usesTls(host: string): boolean {
  return /^https:\/\//i.test(host);
}

/**
 * The transports of the export of the logs to a syslog server: `udp4` and `tcp` send them in clear, `tls` over TLS (RFC 5425,
 * usually on port 6514), validating the certificate of the syslog server (see `ServerCertificateValidation`)
 */
export const SYSLOG_PROTOCOLS = ['udp4', 'tcp', 'tls'] as const;
/**
 * The transport of the export of the logs to a syslog server.
 * @example "tls"
 */
export type SyslogProtocol = (typeof SYSLOG_PROTOCOLS)[number];

/**
 * The certification authorities the standard validation of the certificate of a server trusts (see
 * `ServerCertificateValidation`): `bundled`, the ones bundled with Node.js (the list of Mozilla), or `bundled-and-system`,
 * these and the ones the operating system trusts (an internal certification authority deployed on the machine, for example).
 * The trusted certificate validation never uses them, and a certificate revoked in the store is refused whatever its
 * certification authority.
 */
export const STANDARD_CERTIFICATE_AUTHORITIES = ['bundled', 'bundled-and-system'] as const;
/**
 * The certification authorities the standard validation of the certificate of a server trusts.
 * @example "bundled-and-system"
 */
export type StandardCertificateAuthorities = (typeof STANDARD_CERTIFICATE_AUTHORITIES)[number];

/**
 * Where the certification authorities of the operating system are read: the Windows certificate store, the macOS keychains,
 * or the certificate file and directory of OpenSSL (Linux)
 */
export const SYSTEM_CERTIFICATE_STORES = ['windows', 'macos', 'openssl'] as const;
/**
 * Where the certification authorities of the operating system are read.
 * @example "windows"
 */
export type SystemCertificateStore = (typeof SYSTEM_CERTIFICATE_STORES)[number];

/**
 * The permissions granted to OIAnalytics, each one allowing a set of remote commands with the same risk.
 */
export const COMMAND_PERMISSIONS = [
  'updateVersion',
  'operate',
  'configureEngine',
  'configureDataFlow',
  'manageCertificates',
  'configureCustomCode',
  'manageAccess',
  'manageRegistration',
  'connectToDataSources',
  'manageCache',
  'diagnostics',
  'setpoint'
] as const;

/**
 * A permission granted to OIAnalytics.
 * @example 'configureDataFlow'
 */
export type CommandPermission = (typeof COMMAND_PERMISSIONS)[number];

/**
 * Permissions granted to OIAnalytics, scoped by risk. Importing a full configuration is not a permission of its own: it
 * requires every permission changing the configuration (configureEngine, configureDataFlow, manageCertificates,
 * configureCustomCode and manageAccess), as it replaces all of it.
 */
export interface RegistrationCommandPermissions {
  /**
   * Update the version of OIBus, replacing its binaries.
   * @example true
   */
  updateVersion: boolean;

  /**
   * Change what runs without changing the configuration: restart OIBus, start or stop a history query.
   * @example true
   */
  operate: boolean;

  /**
   * Update the general, proxy and logger settings of the engine.
   * @example true
   */
  configureEngine: boolean;

  /**
   * Create, update and delete the South connectors, North connectors, history queries (and their items) and scan modes.
   * Updating a connector is as powerful as creating or deleting one: it can send the data anywhere, or stop collecting it.
   * @example true
   */
  configureDataFlow: boolean;

  /**
   * Create, import, update, delete, revoke and reinstate the certificates of the certificate store, which decide the
   * servers OIBus trusts and the identity it presents.
   * @example true
   */
  manageCertificates: boolean;

  /**
   * Create, update, delete and test custom transformers, which run code sent by OIAnalytics (in a sandbox).
   * @example false
   */
  configureCustomCode: boolean;

  /**
   * Update the web server settings and the IP filters, which control who can reach the OIBus web interface.
   * @example true
   */
  manageAccess: boolean;

  /**
   * Update the registration settings and regenerate the cipher keys of the registration. Permissions can only be revoked
   * remotely, never granted.
   * @example true
   */
  manageRegistration: boolean;

  /**
   * Connect to the data sources and destinations with the settings sent by OIAnalytics, without saving anything: test a
   * connection or an item, test a transformer, open an interactive session to explore a data source.
   * @example true
   */
  connectToDataSources: boolean;

  /**
   * Search, read, move and remove the files of the cache of the North connectors and history queries. Their content is
   * process data, and removing it loses that data.
   * @example true
   */
  manageCache: boolean;

  /**
   * Retrieve a memory dump or the logs database. A memory dump may contain secrets in clear text.
   * @example false
   */
  diagnostics: boolean;

  /**
   * Write setpoints to the equipment through the South connectors.
   * @example false
   */
  setpoint: boolean;
}

/**
 * Crypto settings for encryption.
 */
export interface CryptoSettings {
  /**
   * The security key for encryption.
   * @example "abcdef1234567890abcdef1234567890"
   */
  securityKey: string;

  /**
   * The secret (base64) signing the authentication tokens of the web server.
   * @example "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY="
   */
  tokenSecret: string;
}

/**
 * Base metrics for connectors.
 */
export interface BaseConnectorMetrics {
  /**
   * The start time of metrics collection.
   * @example "2023-01-01T00:00:00Z"
   */
  metricsStart: Instant;

  /**
   * The last connection time.
   * @example "2023-01-01T00:00:00Z"
   */
  lastConnection: Instant | null;

  /**
   * The start time of the last run.
   * @example "2023-01-01T00:00:00Z"
   */
  lastRunStart: Instant | null;

  /**
   * The duration of the last run in milliseconds.
   * @example 1000
   */
  lastRunDuration: number | null;
}

/**
 * Metrics for a north connector.
 */
export interface NorthConnectorMetrics extends BaseConnectorMetrics {
  /**
   * The size of content sent.
   * @example 1024
   */
  contentSentSize: number;

  /**
   * The size of content that errored.
   * @example 0
   */
  contentErroredSize: number;

  /**
   * The size of content archived.
   * @example 0
   */
  contentArchivedSize: number;

  /**
   * The size of content cached.
   * @example 0
   */
  contentCachedSize: number;

  /**
   * The last content sent.
   * @example "file1.json"
   */
  lastContentSent: string | null;

  /**
   * The current size of the cache.
   * @example 0
   */
  currentCacheSize: number;

  /**
   * The current size of errors.
   * @example 0
   */
  currentErrorSize: number;

  /**
   * The current size of the archive.
   * @example 0
   */
  currentArchiveSize: number;
}

/**
 * Metrics for a south connector.
 */
export interface SouthConnectorMetrics extends BaseConnectorMetrics {
  /**
   * The number of values retrieved.
   * @example 100
   */
  numberOfValuesRetrieved: number;

  /**
   * The number of files retrieved.
   * @example 1
   */
  numberOfFilesRetrieved: number;

  /**
   * The last value retrieved.
   * @example { "pointId": "point1", "timestamp": "2023-01-01T00:00:00Z", "data": { "value": 100 } }
   */
  lastValueRetrieved: OIBusRecord | null;

  /**
   * The last file retrieved.
   * @example "file1.json"
   */
  lastFileRetrieved: string | null;
}

/**
 * Metrics for a history query.
 */
export interface HistoryQueryMetrics {
  /**
   * The start time of metrics collection.
   * @example "2023-01-01T00:00:00Z"
   */
  metricsStart: Instant;

  /**
   * Metrics for the north side of the history query.
   */
  north: {
    /**
     * The last connection time.
     * @example "2023-01-01T00:00:00Z"
     */
    lastConnection: Instant | null;

    /**
     * The start time of the last run.
     * @example "2023-01-01T00:00:00Z"
     */
    lastRunStart: Instant | null;

    /**
     * The duration of the last run in milliseconds.
     * @example 1000
     */
    lastRunDuration: number | null;

    /**
     * The size of content sent.
     * @example 1024
     */
    contentSentSize: number;

    /**
     * The size of content that errored.
     * @example 0
     */
    contentErroredSize: number;

    /**
     * The size of content archived.
     * @example 0
     */
    contentArchivedSize: number;

    /**
     * The size of content cached.
     * @example 0
     */
    contentCachedSize: number;

    /**
     * The last content sent.
     * @example "file1.json"
     */
    lastContentSent: string | null;

    /**
     * The current size of the cache.
     * @example 0
     */
    currentCacheSize: number;

    /**
     * The current size of errors.
     * @example 0
     */
    currentErrorSize: number;

    /**
     * The current size of the archive.
     * @example 0
     */
    currentArchiveSize: number;
  };

  /**
   * Metrics for the south side of the history query.
   */
  south: {
    /**
     * The last connection time.
     * @example "2023-01-01T00:00:00Z"
     */
    lastConnection: Instant | null;

    /**
     * The start time of the last run.
     * @example "2023-01-01T00:00:00Z"
     */
    lastRunStart: Instant | null;

    /**
     * The duration of the last run in milliseconds.
     * @example 1000
     */
    lastRunDuration: number | null;

    /**
     * The number of values retrieved.
     * @example 100
     */
    numberOfValuesRetrieved: number;

    /**
     * The number of files retrieved.
     * @example 1
     */
    numberOfFilesRetrieved: number;

    /**
     * The last value retrieved.
     * @example { "pointId": "point1", "timestamp": "2023-01-01T00:00:00Z", "data": { "value": 100 } }
     */
    lastValueRetrieved: OIBusRecord | null;

    /**
     * The last file retrieved.
     * @example "file1.json"
     */
    lastFileRetrieved: string | null;
  };

  /**
   * Metrics for the history query itself.
   */
  historyMetrics: {
    /**
     * Whether the history query is currently running.
     * @example true
     */
    running: boolean;

    /**
     * The progress of the current interval as a fraction [0, 1].
     * @example 0.5
     */
    intervalProgress: number;

    /**
     * The start of the current interval.
     * @example "2023-01-01T00:00:00Z"
     */
    currentIntervalStart: Instant | null;

    /**
     * The end of the current interval.
     * @example "2023-01-02T00:00:00Z"
     */
    currentIntervalEnd: Instant | null;

    /**
     * The number of the current interval.
     * @example 1
     */
    currentIntervalNumber: number;

    /**
     * The maximum number of intervals.
     * @example 2
     */
    numberOfIntervals: number;

    /**
     * The name of the item currently being queried. Only set for connectors that query items one
     * at a time (SOUTH_SINGLE_ITEMS).
     * @example "item1"
     */
    itemName?: string;

    /**
     * The 1-based index of the item currently being queried, among the run's enabled items. Only
     * set for connectors that query items one at a time (SOUTH_SINGLE_ITEMS).
     * @example 3
     */
    currentItemNumber?: number;

    /**
     * The total number of enabled items in the run. Only set for connectors that query items one
     * at a time (SOUTH_SINGLE_ITEMS).
     * @example 10
     */
    numberOfItems?: number;

    /**
     * The progress of the current item's own interval list as a fraction [0, 1], scoped to that
     * item only (not ratcheted, unlike `intervalProgress`). Only set for connectors that query
     * items one at a time (SOUTH_SINGLE_ITEMS).
     * @example 0.25
     */
    itemIntervalProgress?: number;

    /**
     * The 1-based index of the current lead's own interval, within its own interval list (raw, not
     * ratcheted) — same source data as `itemIntervalProgress`, surfaced raw for display. Only set
     * for connectors that query items one at a time (SOUTH_SINGLE_ITEMS).
     * @example 12
     */
    itemIntervalNumber?: number;

    /**
     * The total number of intervals in the current lead's own interval list (raw, not ratcheted).
     * Only set for connectors that query items one at a time (SOUTH_SINGLE_ITEMS).
     * @example 34
     */
    itemNumberOfIntervals?: number;

    /**
     * The runtime status of every item in the run. Only set for connectors that query items one at
     * a time (SOUTH_SINGLE_ITEMS).
     */
    itemsStatus?: Array<HistoryQueryItemStatus>;
  };
}

/**
 * Runtime status of a single item within a history query run, for progress-monitoring UIs.
 */
export interface HistoryQueryItemStatus {
  /**
   * The item ID.
   * @example "e4f7e3f0-1234-4567-8901-abcdef123456"
   */
  itemId: string;

  /**
   * The item name.
   * @example "item1"
   */
  itemName: string;

  /**
   * The item's runtime status within the run.
   * @example "running"
   */
  status: 'pending' | 'running' | 'done';

  /**
   * The timestamp of the last value retrieved for this item.
   * @example "2023-01-01T00:00:00Z"
   */
  lastValueTimestamp: Instant | null;

  /**
   * The number of records (values or files) retrieved for this item so far.
   * @example 42
   */
  recordsCount: number;
}

/**
 * Metrics for the engine.
 */
export interface EngineMetrics {
  /**
   * The start time of metrics collection.
   * @example "2023-01-01T00:00:00Z"
   */
  metricsStart: Instant;

  /**
   * The instantaneous CPU usage of the process.
   * @example 0.5
   */
  processCpuUsageInstant: number;

  /**
   * The average CPU usage of the process.
   * @example 0.3
   */
  processCpuUsageAverage: number;

  /**
   * The uptime of the process in seconds.
   * @example 3600
   */
  processUptime: number;

  /**
   * The amount of free memory in bytes.
   * @example 1073741824
   */
  freeMemory: number;

  /**
   * The total amount of memory in bytes.
   * @example 2147483648
   */
  totalMemory: number;

  /**
   * The minimum resident set size in bytes.
   * @example 104857600
   */
  minRss: number;

  /**
   * The current resident set size in bytes.
   * @example 157286400
   */
  currentRss: number;

  /**
   * The maximum resident set size in bytes.
   * @example 209715200
   */
  maxRss: number;

  /**
   * The minimum heap total size in bytes.
   * @example 52428800
   */
  minHeapTotal: number;

  /**
   * The current heap total size in bytes.
   * @example 73400320
   */
  currentHeapTotal: number;

  /**
   * The maximum heap total size in bytes.
   * @example 94371840
   */
  maxHeapTotal: number;

  /**
   * The minimum heap used size in bytes.
   * @example 31457280
   */
  minHeapUsed: number;

  /**
   * The current heap used size in bytes.
   * @example 47185920
   */
  currentHeapUsed: number;

  /**
   * The maximum heap used size in bytes.
   * @example 62914560
   */
  maxHeapUsed: number;

  /**
   * The minimum external memory size in bytes.
   * @example 1048576
   */
  minExternal: number;

  /**
   * The current external memory size in bytes.
   * @example 2097152
   */
  currentExternal: number;

  /**
   * The maximum external memory size in bytes.
   * @example 3145728
   */
  maxExternal: number;

  /**
   * The minimum ArrayBuffers size in bytes.
   * @example 1048576
   */
  minArrayBuffers: number;

  /**
   * The current ArrayBuffers size in bytes.
   * @example 2097152
   */
  currentArrayBuffers: number;

  /**
   * The maximum ArrayBuffers size in bytes.
   * @example 3145728
   */
  maxArrayBuffers: number;
}

/**
 * Metadata for cached content.
 */
export interface CacheMetadata {
  /**
   * The path to the content file.
   * @example "/path/to/content.json"
   */
  contentFile: string;

  /**
   * The size of the content in bytes.
   * @example 1024
   */
  contentSize: number;

  /**
   * The hash of the content, as `<algorithm>:<hex digest>`, checked before the content is sent or merged to detect a
   * content altered since it was cached. Absent for content cached by a version without it, which is not checked.
   * @example "sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
   */
  contentHash?: string;

  /**
   * The number of elements in the content.
   * @example 10
   */
  numberOfElement: number;

  /**
   * The creation time of the content.
   * @example "2023-01-01T00:00:00Z"
   */
  createdAt: Instant;

  /**
   * The type of the content.
   * @example "record-list"
   */
  contentType: string;

  /**
   * The South connector the content comes from. Content from different South connectors is never merged together, so
   * that the receiver can know where each batch comes from.
   * Absent for content not coming from a South connector (history queries, OIBus API, OIAnalytics setpoints).
   */
  dataSource?: CacheMetadataDataSource | null;
}

export interface CacheMetadataDataSource {
  /**
   * @example "southId1"
   */
  id: string;
  /**
   * @example "My South"
   */
  name: string;
}

/** The most entries a search of the cache returns per folder, whatever it asks: they are read at once and sent together */
export const MAX_CACHE_SEARCH_RESULTS = 10_000;

/** The most entries of a folder a search of the cache counts in its totals: the count reads every row it counts */
export const MAX_CACHE_SEARCH_TOTAL = 100_000;

/**
 * Parameters for searching the cache.
 */
export interface CacheSearchParam {
  /**
   * The start time for the search.
   * @example "2023-01-01T00:00:00Z"
   */
  start: string | undefined;

  /**
   * The end time for the search.
   * @example "2023-01-02T00:00:00Z"
   */
  end: string | undefined;

  /**
   * A string that the content name must contain.
   * @example "example"
   */
  nameContains: string | undefined;

  /**
   * The maximum number of files to return per folder, at most 10,000 (also when 0 or missing)
   * @example 1000
   */
  maxNumberOfFilesReturned: number;
}

export interface CacheSearchResult {
  searchDate: Instant;
  metrics: {
    /**
     * The last connection time.
     * @example "2023-01-01T00:00:00Z"
     */
    lastConnection: Instant | null;

    /**
     * The start time of the last run.
     * @example "2023-01-01T00:00:00Z"
     */
    lastRunStart: Instant | null;

    /**
     * The duration of the last run in milliseconds.
     * @example 1000
     */
    lastRunDuration: number | null;

    /**
     * The current size of the cache.
     * @example 0
     */
    currentCacheSize: number;

    /**
     * The current size of errors.
     * @example 0
     */
    currentErrorSize: number;

    /**
     * The current size of the archive.
     * @example 0
     */
    currentArchiveSize: number;
  };
  error: Array<CacheContentEntry>;
  archive: Array<CacheContentEntry>;
  cache: Array<CacheContentEntry>;
  /**
   * The number of entries of each folder the search matches, including those not returned beyond the limit, counted up to
   * 100,000: a total of 100,000 means at least as many
   */
  totals: CacheSearchTotals;
}

export interface CacheSearchTotals {
  /**
   * @example 12000
   */
  cache: number;
  /**
   * @example 0
   */
  error: number;
  /**
   * @example 0
   */
  archive: number;
}

/** A content of the cache of a North connector, as shown in its cache explorer */
export interface CacheContentEntry {
  /**
   * The name of its content file in the cache.
   * @example "0mjuohs01dkHzQ9f"
   */
  filename: string;
  metadata: CacheMetadata;
  /**
   * The failed send attempts of the content counted toward the retry count of its North connector, since it was cached or
   * moved back to the cache. A failure retried without end (connection lost, for instance) is not counted.
   * @example 3
   */
  attempts: number;
  /**
   * The time of its last failed send attempt, null before the first one.
   * @example "2023-01-01T00:00:00Z"
   */
  lastAttemptAt: Instant | null;
  /**
   * Why the content is in error, or the error of its last send attempt.
   * @example "Error 413: Payload Too Large"
   */
  errorReason: string | null;
  /**
   * The id of the transformer that produced the content, null for content cached by a version before 4.0.
   * @example "record-list-to-csv"
   */
  transformerId: string | null;
}

export type DataFolderType = 'cache' | 'error' | 'archive';

export interface CacheContentUpdateCommand {
  cache: {
    remove: Array<string>;
    move: Array<{ filename: string; to: DataFolderType }>;
  };
  error: {
    remove: Array<string>;
    move: Array<{ filename: string; to: DataFolderType }>;
  };
  archive: {
    remove: Array<string>;
    move: Array<{ filename: string; to: DataFolderType }>;
  };
}

export interface FileCacheContent {
  content: string;
  contentFilename: string;
  contentType: 'csv' | 'xml' | 'json' | 'raw';
  truncated: boolean;
  totalSize: number;
}

export interface OIBusConnectionTestResult {
  items: Array<{ key: string; value: string }>;
  /**
   * The identity the server presented, for the connectors which check it, and how it compares with the identity trusted.
   * When it is not trusted, the connection is not tested further (no credential is sent to the server): `items` is empty.
   */
  serverIdentity?: PresentedServerIdentity;
}

/**
 * The security warnings of the engine the web UI shows until a user fixes their cause or ignores them:
 * - `web-server-http`: the web server serves HTTP, so passwords, tokens and data cross the network in clear
 * - `web-server-self-signed`: the web server serves HTTPS with a self-signed certificate, which browsers can't validate
 * - `proxy-server-http`: the proxy server serves HTTP, so its clients send their credentials in clear
 * - `proxy-server-self-signed`: the proxy server serves HTTPS with a self-signed certificate, which its clients can't
 *   validate unless they trust it explicitly
 * - `oianalytics-http`: OIBus is registered (or registering) with OIAnalytics on an `http://` host, so its tokens, the
 *   commands and the data cross the network in clear
 * - `loki-http`: the logs are exported to Loki on an `http://` address with a username or a password, sent in clear
 * - `opcua-security-none`: an OPC UA connector uses the security mode None: no signature, no encryption, and the server is
 *   not authenticated
 * - `opcua-deprecated-policy`: an OPC UA connector uses a security policy deprecated by the OPC Foundation (Basic256 or
 *   Basic128Rsa15: SHA-1, RSA PKCS#1 v1.5)
 * - `opcua-certificate-missing`: an OPC UA connector with the security mode Sign or Sign and encrypt selects no certificate
 *   to present to the server (its configuration was imported without private keys, for instance), so it presents one
 *   generated at the start of OIBus: the server, which trusts a client by its certificate, refuses OIBus after each restart
 * - `clear-text-credentials`: a connector sends its credentials without TLS (see `southSendsCredentialsInClear`), so they
 *   cross the network in clear
 * - `client-certificate-missing`: an MQTT connector authenticates with a certificate but selects none in the certificate
 *   store (its certificate files could not be imported when upgrading to OIBus 4.0, or its configuration was imported
 *   without private keys), so it cannot connect
 * - `connection-string-weakens-tls`: the connection string of a MongoDB, ODBC or OLE DB connector turns off the
 *   validation of the certificate of the server, or the encryption (see `southConnectionStringWeakensTls`)
 */
export const SECURITY_WARNINGS = [
  'web-server-http',
  'web-server-self-signed',
  'proxy-server-http',
  'proxy-server-self-signed',
  'oianalytics-http',
  'loki-http',
  'opcua-security-none',
  'opcua-deprecated-policy',
  'opcua-certificate-missing',
  'clear-text-credentials',
  'client-certificate-missing',
  'connection-string-weakens-tls'
] as const;
/**
 * A security warning of the engine.
 * @example "web-server-http"
 */
export type SecurityWarning = (typeof SECURITY_WARNINGS)[number];

/** The URL schemes of the connections without TLS: what crosses them, credentials included, can be read on the network */
export const CLEAR_TEXT_URL_SCHEMES = ['http', 'ws', 'mqtt', 'tcp'] as const;

/**
 * Whether a URL connects without TLS (see `CLEAR_TEXT_URL_SCHEMES`), whatever the case of its scheme. A URL without a scheme
 * is not one: the clients refuse it, or add a scheme this function can't tell.
 */
export const isClearTextUrl = (url: string | null | undefined): boolean => {
  const scheme = /^\s*([a-z][a-z0-9+.-]*):\/\//i.exec(url ?? '')?.[1].toLowerCase();
  return (CLEAR_TEXT_URL_SCHEMES as ReadonlyArray<string>).includes(scheme ?? '');
};
