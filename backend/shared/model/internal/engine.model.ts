import type {
  DataFolderType,
  EngineMetrics,
  NorthConnectorMetrics,
  SecurityWarning,
  SouthConnectorMetrics,
  StandardCertificateAuthorities,
  SystemCertificateStore
} from '../domain/engine.model';
import type { DataSourceType } from '../domain/transformer.model';

/**
 * Memory dump result Data Transfer Object.
 * Returned after a heap snapshot has been written in the OIBus data folder.
 */
export interface EngineMemoryDumpDTO {
  /**
   * The name of the heap snapshot file, written at the root of the OIBus data folder.
   * @example "oibus-memory-dump-2026-09-28_14-30-00.heapsnapshot"
   */
  filename: string;
}

/**
 * The certification authorities the standard validation of the certificate of a server trusts in this OIBus, as applied at
 * its start or at the last change of the setting.
 */
export interface CertificateAuthoritiesDTO {
  /**
   * The certification authorities the setting asks the standard validation to trust.
   * @example "bundled-and-system"
   */
  standardCertificateAuthorities: StandardCertificateAuthorities;

  /**
   * The number of certification authorities bundled with Node.js (the list of Mozilla).
   * @example 118
   */
  bundled: number;

  /**
   * The number of certification authorities added by the `NODE_EXTRA_CA_CERTS` environment variable, trusted whatever the
   * setting.
   * @example 0
   */
  extra: number;

  /**
   * The number of distinct certification authorities read from the operating system, 0 when they are not trusted.
   * @example 142
   */
  system: number;

  /**
   * The certification authorities read from the operating system which are not bundled with Node.js: the internal
   * certification authorities, among others.
   * @example 2
   */
  systemNotBundled: number;

  /**
   * Where the certification authorities of the operating system are read.
   * @example "windows"
   */
  systemStore: SystemCertificateStore;

  /**
   * The certificate file and directory read with the `openssl` store (the `SSL_CERT_FILE` and `SSL_CERT_DIR` environment
   * variables when set), empty otherwise.
   * @example ["/etc/ssl/cert.pem", "/etc/ssl/certs"]
   */
  systemLocations: Array<string>;

  /**
   * The number of these certification authorities revoked in the certificate store, which the standard validation does not
   * trust.
   * @example 0
   */
  revoked: number;

  /**
   * Why the certification authorities of the operating system could not be trusted: the standard validation then trusts the
   * ones of Node.js only. Null when they are trusted, or not asked for.
   * @example null
   */
  error: string | null;
}

/**
 * Home metrics containing metrics for norths, souths, and the engine.
 */
export interface HomeMetrics {
  /**
   * Metrics for north connectors, keyed by connector ID.
   */
  norths: Record<string, NorthConnectorMetrics>;

  /**
   * Metrics for the engine.
   */
  engine: EngineMetrics;

  /**
   * Metrics for south connectors, keyed by connector ID.
   */
  souths: Record<string, SouthConnectorMetrics>;
}

/**
 * A standard transformer of a data flow link, named by its function in the UI
 */
export interface DataFlowStandardTransformerDTO {
  /**
   * The transformer ID
   * @example "iso"
   */
  id: string;

  type: 'standard';

  /**
   * The function of the standard transformer
   * @example "iso"
   */
  functionName: string;
}

/**
 * A custom transformer of a data flow link
 */
export interface DataFlowCustomTransformerDTO {
  /**
   * The transformer ID
   * @example "transformerId"
   */
  id: string;

  type: 'custom';

  /**
   * The name of the custom transformer
   * @example "My transformer"
   */
  name: string;
}

export type DataFlowTransformerDTO = DataFlowStandardTransformerDTO | DataFlowCustomTransformerDTO;

/**
 * A link of the data flow shown on the home page: the data of a source a north connector takes, through its transformers.
 * A north takes only the data one of its transformers applies to, so there is one link per north and source it has a
 * transformer for.
 */
export interface DataFlowLinkDTO {
  /**
   * The north connector taking the data
   * @example "northId"
   */
  northId: string;

  /**
   * Where the data comes from
   * @example "south"
   */
  sourceType: DataSourceType;

  /**
   * The south connector the data comes from, null for the other sources
   * @example "southId"
   */
  southId: string | null;

  /**
   * The transformers of the north applying to the data of this source
   */
  transformers: Array<DataFlowTransformerDTO>;

  /**
   * The number of enabled items of the south whose data the north takes, null for the other sources
   * @example 12
   */
  itemCount: number | null;
}

export interface CacheMove {
  action: 'move';
  source: DataFolderType;
  destination: DataFolderType;
  filenames: Array<string>;
}

export interface CacheRemove {
  action: 'remove';
  folder: DataFolderType;
  filenames: Array<string>;
}

export interface CacheView {
  action: 'view';
  folder: DataFolderType;
  filename: string;
}

export type CacheOperation = CacheView | CacheRemove | CacheMove;

/**
 * A security warning of the engine, which the web UI shows to a user until its cause is fixed or the user ignores it
 */
export interface SecurityWarningDTO {
  /**
   * The warning
   * @example "web-server-self-signed"
   */
  warning: SecurityWarning;

  /**
   * The certificate of the store a self-signed warning is about, null for the other warnings
   * @example "certificateId"
   */
  certificateId: string | null;

  /**
   * The name of this certificate, null for the warnings about no certificate
   * @example "OIBus web server"
   */
  certificateName: string | null;

  /**
   * The connector, or the side of the history query, a warning about its settings is about, null for the warnings about
   * the servers of the engine
   */
  connector: SecurityWarningConnectorDTO | null;

  /**
   * Whether the user ignores the warning: the web UI hides it from them, until they show it again
   * @example false
   */
  ignored: boolean;
}

/**
 * A security warning a user ignores, or shows again
 */
export interface SecurityWarningCommandDTO {
  /**
   * The warning
   * @example "web-server-self-signed"
   */
  warning: SecurityWarning;

  /**
   * The certificate a self-signed warning is about (ignoring it for this certificate only), null for the other warnings
   * @example "certificateId"
   */
  certificateId: string | null;

  /**
   * The connector a warning about its settings is about (ignoring it for this connector only), absent or null for the
   * other warnings
   */
  connector?: SecurityWarningConnectorReferenceDTO | null;
}

/**
 * The connector, or the side of a history query, a security warning is about
 */
export interface SecurityWarningConnectorReferenceDTO {
  /**
   * A South or a North connector, or a history query
   * @example "south"
   */
  type: 'south' | 'north' | 'history-query';

  /**
   * The id of the connector or of the history query
   * @example "southId"
   */
  id: string;

  /**
   * The side of the history query, null for a connector
   * @example null
   */
  side: 'south' | 'north' | null;
}

/**
 * The connector, or the side of a history query, a security warning is about, with its name
 */
export interface SecurityWarningConnectorDTO extends SecurityWarningConnectorReferenceDTO {
  /**
   * The name of the connector or of the history query
   * @example "OPC UA server"
   */
  name: string;
}
