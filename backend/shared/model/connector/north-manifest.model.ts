import type { OIBusDataType } from '../common/content.model';
import type { OIBusObjectAttribute } from './form.model';
import type { ServerIdentityType } from './server-identity-type.model';

/**
 * List of available categories for OIBus North connectors.
 */
export const OIBUS_NORTH_CATEGORIES = ['debug', 'api', 'file', 'iot', 'database'] as const;

/**
 * Type representing the possible categories for a North connector.
 *
 * @example 'debug'
 */
export type OIBusNorthCategory = (typeof OIBUS_NORTH_CATEGORIES)[number];

/**
 * List of available types for OIBus North connectors.
 */
export const OIBUS_NORTH_TYPES = [
  'azure-blob',
  'azure-data-explorer',
  'aws-s3',
  'console',
  'file-writer',
  'oianalytics',
  'sftp',
  'rest',
  'opcua',
  'mqtt',
  'modbus',
  'postgresql',
  'mssql',
  'mysql',
  'sqlite',
  'oracle',
  'ftp',
  'influxdb'
] as const;

/**
 * Type representing the possible types for a North connector.
 *
 * @example 'console'
 */
export type OIBusNorthType = (typeof OIBUS_NORTH_TYPES)[number];

/**
 * Represents the type metadata for a North connector.
 * Describes the basic characteristics of a North connector type.
 */
export interface NorthType {
  /**
   * The unique identifier of the North connector type.
   *
   * @example "console"
   */
  id: OIBusNorthType;
  /**
   * The category of the North connector.
   *
   * @example "debug"
   */
  category: OIBusNorthCategory;
  /**
   * Whether this connector type is in beta.
   *
   * @example false
   */
  beta?: boolean;
  /**
   * The data types supported by this North connector.
   *
   * @example ["record-list", "file"]
   */
  types: Array<OIBusDataType>;
}

/**
 * Manifest for a North connector type.
 * Describes the configuration schema and capabilities of a North connector type.
 */
export interface NorthConnectorManifest {
  /**
   * The unique identifier of the North connector type.
   *
   * @example "console"
   */
  id: OIBusNorthType;
  /**
   * The category of the North connector.
   *
   * @example "debug"
   */
  category: OIBusNorthCategory;
  /**
   * Whether this connector type is in beta.
   *
   * @example false
   */
  beta?: boolean;
  /**
   * The data types supported by this North connector.
   *
   * @example ["record-list", "file"]
   */
  types: Array<string>;
  /**
   * The kind of identity the server of this connector type presents, when the connector checks it: the connector refuses a
   * server whose identity is not trusted by the entry of the certificate store its settings select (`trustedCertificateId`
   * for a certificate, `trustedHostKeyId` for the host key of an SSH server). UI capability flag — mirrors the connector's `retrieveServerIdentity()` (which
   * may still return none with some settings, as OPC UA with the security mode None).
   *
   * @example "x509"
   */
  serverIdentity?: ServerIdentityType;

  /**
   * The key of the object attribute of the settings holding the entry of the certificate store trusted (with
   * `certificateValidation` for a TLS connector), when they are not at the root of the settings: the specific settings of the OIAnalytics connectors, which use the registration of OIBus
   * with OIAnalytics instead while this attribute is disabled.
   *
   * @example "specificSettings"
   */
  serverTrustSettingsKey?: string;
  /**
   * The configuration schema for the North connector settings.
   */
  settings: OIBusObjectAttribute;
}
