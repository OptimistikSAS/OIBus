import type { CertificateAuthorityDTO } from '../api/certificate.model';
import type { ConfigurationWorkflowCommandDTO } from '../api/configuration-workflow.model';
import type { EngineLoggerCommandDTO, EngineProxyCommandDTO } from '../api/engine.model';
import type { Instant } from '../common/types';
import type { OIBusSouthType } from '../connector/south-manifest.model';
import type { SouthItemSettings, SouthSettings } from '../connector/south-settings.model';
import type { PresentedServerIdentity, ServerTrustState } from '../domain/server-identity.model';
import type { SouthConnectorExploreEntry, SouthConnectorItemTestingSettings } from '../domain/south-connector.model';
import type { OIBusCommandType } from './command.model';

/**
 * The operations OIAnalytics can request through an interactive session, opened by an `open-interactive-session`
 * command. OIBus polls the requests of an open session at a short interval, executes them and sends their results back.
 */
export const OIBUS_INTERACTIVE_SESSION_REQUEST_TYPES = [
  'START_EXPLORE',
  'BROWSE',
  'CLOSE_EXPLORE',
  'TEST_SOUTH_CONNECTION',
  'TEST_SOUTH_ITEM',
  'PREVIEW_WORKFLOW',
  'GET_SERVER_TRUST',
  'TRUST_SERVER_IDENTITY',
  'LIST_CERTIFICATE_AUTHORITIES',
  'LIST_SCAN_MODE_NEXT_EXECUTIONS',
  'PREVIEW_CONFIGURATION_IMPORT',
  'TEST_LOKI',
  'TEST_SYSLOG',
  'TEST_UPSTREAM_PROXY'
] as const;
export type OIBusInteractiveSessionRequestType = (typeof OIBUS_INTERACTIVE_SESSION_REQUEST_TYPES)[number];

/**
 * The commands a request of an interactive session requires OIAnalytics to be allowed to send, all of them: a request does
 * what these commands do. Trusting the identity of a server adds it to the certificate store, as importing a certificate
 * does, and also requires the command updating its target (see `OIBUS_SERVER_TRUST_TARGET_COMMANDS`), as it changes which
 * server receives the credentials and the data of a connector, as changing its URL does. Testing the engine settings sends
 * their credentials to the server they name, as saving them does. Previewing an import tells what the configuration holds.
 */
export const OIBUS_INTERACTIVE_SESSION_REQUEST_REQUIRED_COMMANDS: Readonly<
  Record<OIBusInteractiveSessionRequestType, ReadonlyArray<OIBusCommandType>>
> = {
  START_EXPLORE: ['open-interactive-session'],
  BROWSE: ['open-interactive-session'],
  CLOSE_EXPLORE: ['open-interactive-session'],
  TEST_SOUTH_CONNECTION: ['open-interactive-session', 'test-south-connection'],
  TEST_SOUTH_ITEM: ['open-interactive-session', 'test-south-item'],
  PREVIEW_WORKFLOW: ['open-interactive-session'],
  GET_SERVER_TRUST: ['open-interactive-session'],
  TRUST_SERVER_IDENTITY: ['open-interactive-session', 'import-certificate'],
  LIST_CERTIFICATE_AUTHORITIES: ['open-interactive-session'],
  LIST_SCAN_MODE_NEXT_EXECUTIONS: ['open-interactive-session'],
  PREVIEW_CONFIGURATION_IMPORT: ['open-interactive-session', 'import-configuration'],
  TEST_LOKI: ['open-interactive-session', 'update-engine-logger'],
  TEST_SYSLOG: ['open-interactive-session', 'update-engine-logger'],
  TEST_UPSTREAM_PROXY: ['open-interactive-session', 'update-engine-proxy']
};

/**
 * The command updating each target of a server trust: trusting the identity of its server changes its configuration.
 */
export const OIBUS_SERVER_TRUST_TARGET_COMMANDS: Readonly<Record<OIBusServerTrustTarget['target'], OIBusCommandType>> = {
  south: 'update-south',
  north: 'update-north',
  'history-query': 'update-history-query'
};

/**
 * A request of an interactive session, as retrieved from OIAnalytics. Its content depends on its type (see the
 * `*RequestContent` interfaces below).
 */
export interface OIBusInteractiveSessionRequestDTO {
  id: string;
  type: OIBusInteractiveSessionRequestType;
  content: unknown;
  creationDate: Instant;
}

/**
 * The South connector a request is executed with: a saved one, or one being edited in OIAnalytics. The secrets of its
 * settings are encrypted with the public key of the OIBus, like in the commands; an empty secret of a saved connector
 * keeps its stored value.
 */
export interface OIBusInteractiveSessionSouthContent {
  /**
   * The ID of the saved South connector, null for a connector not saved yet.
   */
  southId: string | null;
  southType: OIBusSouthType;
  settings: SouthSettings;
  /**
   * The SHA-256 fingerprint of the identity of the server trusted in the form of the connector in OIAnalytics, not saved
   * yet: the request trusts it when the server presents it (as the identity trusted by the saved connector otherwise).
   */
  trustedFingerprint?: string | null;
}

/**
 * Content of a `START_EXPLORE` request: connects the South connector to explore its data source. Its result is a
 * {@link OIBusStartExploreResult}.
 */
export type OIBusStartExploreRequestContent = OIBusInteractiveSessionSouthContent;

/**
 * Result of a `START_EXPLORE` request.
 */
export interface OIBusStartExploreResult {
  /**
   * The ID of the explore, used by the `BROWSE` and `CLOSE_EXPLORE` requests of the same session.
   */
  exploreId: string;
  /**
   * The root entries of the data source.
   */
  entries: Array<SouthConnectorExploreEntry>;
}

/**
 * Content of a `BROWSE` request: lists the children of an entry. Its result is a {@link OIBusBrowseResult}.
 */
export interface OIBusBrowseRequestContent {
  exploreId: string;
  /**
   * The entry to expand, null for the root entries.
   */
  parentId: string | null;
}

/**
 * Result of a `BROWSE` request.
 */
export interface OIBusBrowseResult {
  entries: Array<SouthConnectorExploreEntry>;
}

/**
 * Content of a `CLOSE_EXPLORE` request: disconnects the South connector of an explore. Its result is null.
 */
export interface OIBusCloseExploreRequestContent {
  exploreId: string;
}

/**
 * Content of a `TEST_SOUTH_CONNECTION` request. Its result is an `OIBusConnectionTestResult`, carrying the identity the
 * server presents for the connectors checking it (`serverIdentity`): when it is not trusted, the connection is not tested
 * further (no credential is sent), for the user to review the identity and trust it (`TRUST_SERVER_IDENTITY`, or with the
 * connector saved by a command).
 */
export type OIBusTestSouthConnectionRequestContent = OIBusInteractiveSessionSouthContent;

/**
 * Content of a `TEST_SOUTH_ITEM` request. Its result is a `SouthConnectorItemTestResult`.
 */
export interface OIBusTestSouthItemRequestContent extends OIBusInteractiveSessionSouthContent {
  itemName: string;
  /**
   * The settings of the item, its secrets encrypted like the ones of the connector.
   */
  itemSettings: SouthItemSettings;
  testingSettings: SouthConnectorItemTestingSettings;
}

/**
 * Content of a `PREVIEW_WORKFLOW` request: what the next run of a configuration workflow, as edited, would discover,
 * without writing anything. Its result is a `WorkflowPreviewResultDTO`.
 */
export interface OIBusPreviewWorkflowRequestContent extends OIBusInteractiveSessionSouthContent {
  /**
   * The ID of the saved workflow, whose previous run classifies the discovered records; null for a workflow not saved
   * yet.
   */
  workflowId: string | null;
  workflow: ConfigurationWorkflowCommandDTO;
}

/**
 * The result of a request, sent by OIBus once executed.
 */
export interface OIBusInteractiveSessionRequestCompletionDTO {
  status: 'COMPLETED' | 'ERRORED';
  /**
   * The result of the operation, or the message of the error that prevented it. A result too large to be sent inline is
   * uploaded as a file first, and this one is then a {@link OIBusInteractiveSessionFileResult}.
   */
  result: unknown;
}

/**
 * The result sent inline when the result of a request has been uploaded as a file.
 */
export interface OIBusInteractiveSessionFileResult {
  fileName: string;
  /**
   * The size of the file, in bytes.
   */
  size: number;
}

/**
 * The saved connector, or side of a saved history query, whose trust in the identity of its server is requested.
 */
export interface OIBusServerTrustTarget {
  /**
   * A South connector, a North connector, or a history query (`side` telling which of its connectors).
   */
  target: 'south' | 'north' | 'history-query';
  /**
   * The ID of the connector or of the history query.
   */
  id: string;
  /**
   * For a history query, the side whose server is concerned.
   */
  side?: 'south' | 'north';
}

/**
 * Content of a `GET_SERVER_TRUST` request: the identity a saved connector, or a side of a saved history query, trusts for
 * its server, and the identity it refused at its last connection, waiting to be reviewed. Its result is an
 * `OIBusServerTrustResult`.
 */
export interface OIBusGetServerTrustRequestContent extends OIBusServerTrustTarget {
  /**
   * Whether to also ask the server for the identity it presents now (without sending any credential), to review it when
   * the connector did not refuse it: it is stopped, or has not connected yet.
   */
  withPresented?: boolean;
}

/**
 * The result of a `GET_SERVER_TRUST` request: the identity trusted is the entry of the certificate store the settings select
 * (`trustedBy` as in the configuration sent to OIAnalytics).
 */
export interface OIBusServerTrustResult extends ServerTrustState {
  /**
   * The identity the server presents now, when requested (`withPresented`): `null` when not requested, when the connector
   * does not check it, or when it could not be retrieved (see `presentedError`).
   */
  presented?: PresentedServerIdentity | null;
  /**
   * Why the identity the server presents could not be retrieved (unreachable server...), `null` otherwise.
   */
  presentedError?: string | null;
}

/**
 * Content of a `TRUST_SERVER_IDENTITY` request: trusts the identity the server of a saved connector, or of a side of a saved
 * history query, presents, when its fingerprint is the one the user reviewed (the server is asked for it again, so that
 * only its own identity is trusted): its certificate or host key is added to the certificate store (or the entry of the store
 * with the same fingerprint is reused, a revoked one being refused), and selected in the settings. The connector, or the
 * history query when it is running, restarts with it. Requires the
 * `configureDataFlow` permission. Its result is null.
 */
export interface OIBusTrustServerIdentityRequestContent extends OIBusServerTrustTarget {
  /**
   * The SHA-256 fingerprint of the identity to trust, as the connection test or `GET_SERVER_TRUST` showed it.
   * @example "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s"
   */
  fingerprint: string;
}

/**
 * The result of a `LIST_CERTIFICATE_AUTHORITIES` request, whose content is empty: the certification authorities of Node.js and
 * of the operating system the standard validation can trust. One of them is revoked by a `revoke-certificate-authority`
 * command, and reinstated by a `reinstate-certificate` command.
 */
export type OIBusListCertificateAuthoritiesResult = Array<CertificateAuthorityDTO>;

/**
 * The result of a `LIST_SCAN_MODE_NEXT_EXECUTIONS` request, whose content is empty: the next executions of each scan mode, the
 * soonest first. Only OIBus knows them: a cron runs in the time zone of its machine, and an interval from the moment it
 * started. Fewer executions are listed (possibly none) when the schedule or the activation window lets fewer through.
 */
export type OIBusListScanModeNextExecutionsResult = Array<{ scanModeId: string; nextExecutions: Array<Instant> }>;

/**
 * Content of a `TEST_LOKI` or `TEST_SYSLOG` request: the logging settings of an `update-engine-logger` command, the password
 * of Loki encrypted like in this command. Without password, the saved one is used for the same address and username. Its
 * result is an `OIBusConnectionTestResult`, carrying the identity the server presents (`serverIdentity`): when it is not
 * trusted, the connection is not tested further.
 */
export type OIBusTestLoggerRequestContent = EngineLoggerCommandDTO;

/**
 * Content of a `TEST_UPSTREAM_PROXY` request: the proxy settings of an `update-engine-proxy` command. Only the connection to
 * the upstream proxy is tested, without its credentials. Its result is the one of a `TEST_LOKI` request.
 */
export type OIBusTestUpstreamProxyRequestContent = EngineProxyCommandDTO;

/**
 * The entities a configuration import replaces, all of them.
 */
export const OIBUS_CONFIGURATION_SECTIONS = [
  'southConnectors',
  'northConnectors',
  'historyQueries',
  'transformers',
  'scanModes',
  'certificates'
] as const;
export type OIBusConfigurationSection = (typeof OIBUS_CONFIGURATION_SECTIONS)[number];

/**
 * The groups of engine settings a configuration import replaces.
 */
export const OIBUS_ENGINE_SETTINGS_SECTIONS = ['general', 'webServer', 'proxyServer', 'logger', 'transformation'] as const;
export type OIBusEngineSettingsSection = (typeof OIBUS_ENGINE_SETTINGS_SECTIONS)[number];

/**
 * An entity a configuration import would add, change or remove.
 */
export interface OIBusConfigurationEntityChange {
  id: string;
  name: string;
  /**
   * The type of a South or North connector, `null` for the other entities.
   */
  type: string | null;
  /**
   * How many items of a changed South connector or history query would be added, changed and removed, `null` when none.
   */
  items: { added: number; changed: number; removed: number } | null;
}

/**
 * What a configuration import would do to the entities of a section, compared by their id.
 */
export interface OIBusConfigurationSectionChanges {
  section: OIBusConfigurationSection;
  added: Array<OIBusConfigurationEntityChange>;
  changed: Array<OIBusConfigurationEntityChange>;
  removed: Array<OIBusConfigurationEntityChange>;
}

/**
 * The passwords of the engine settings: of Loki, of the clients of the proxy server, and of the upstream proxy.
 */
export type OIBusEnginePassword = 'loki' | 'proxy-server' | 'forward-proxy';

/**
 * What an import requested by OIAnalytics does besides writing the configuration of the file, which has no secret.
 */
export interface OIBusConfigurationImportConsequences {
  /**
   * The South and North connectors of the file: they are all imported disabled, without their credentials.
   */
  disabledConnectors: number;
  /**
   * The configuration workflows of the file: they are all imported disabled.
   */
  disabledWorkflows: number;
  /**
   * The history queries of the file: they are all imported as not started, without their credentials. One running now stops.
   */
  resetHistoryQueries: number;
  /**
   * The certificates of the file which can't be presented until their private key is imported again.
   */
  certificatesWithoutPrivateKey: number;
  /**
   * The users of the file, not imported: the ones of OIBus are kept.
   */
  ignoredUsers: number;
  /**
   * Whether the web server serves HTTPS now, and would serve HTTP once the configuration is imported.
   */
  webServerHttpsDisabled: boolean;
  /**
   * Whether the proxy server is enabled in the file but would be imported disabled, without authentication or allowed
   * destination.
   */
  proxyServerDisabled: boolean;
  /**
   * Whether the proxy server has HTTPS in the file or now, and would run without it once the configuration is imported.
   */
  proxyServerHttpsDisabled: boolean;
  /**
   * The passwords the engine settings of the file need, to enter again: they are never exported, and the ones of OIBus are
   * only kept for the same server and username.
   */
  passwordsToEnter: Array<OIBusEnginePassword>;
}

/**
 * The result of a `PREVIEW_CONFIGURATION_IMPORT` request, whose content is empty: OIBus downloads the configuration file of
 * the request from OIAnalytics, and tells what the `import-configuration` command would do with it, without writing
 * anything. The request fails with the errors of the file when it can't be imported.
 */
export interface OIBusConfigurationImportPreviewResult {
  /**
   * The version of OIBus the file was exported from.
   */
  fromVersion: string;
  /**
   * The version of OIBus the configuration would be upgraded to and imported into.
   */
  toVersion: string;
  appliedUpgrades: Array<{ version: string; description: string }>;
  /**
   * The groups of engine settings which would change.
   */
  engine: Array<OIBusEngineSettingsSection>;
  sections: Array<OIBusConfigurationSectionChanges>;
  consequences: OIBusConfigurationImportConsequences;
}
