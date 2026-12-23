import type { NorthConnectorManifest } from '../../shared/model/connector/north-manifest.model';

import amazonManifest from '../north/north-amazon-s3/manifest';
import azureManifest from '../north/north-azure-blob/manifest';
import azureDataExplorerManifest from '../north/north-azure-data-explorer/manifest';
import consoleManifest from '../north/north-console/manifest';
import fileWriterManifest from '../north/north-file-writer/manifest';
import ftpManifest from '../north/north-ftp/manifest';
import influxdbManifest from '../north/north-influxdb/manifest';
import modbusManifest from '../north/north-modbus/manifest';
import mqttManifest from '../north/north-mqtt/manifest';
import mssqlManifest from '../north/north-mssql/manifest';
import mysqlManifest from '../north/north-mysql/manifest';
import oianalyticsManifest from '../north/north-oianalytics/manifest';
import opcuaManifest from '../north/north-opcua/manifest';
import oracleManifest from '../north/north-oracle/manifest';
import postgresqlManifest from '../north/north-postgresql/manifest';
import restManifest from '../north/north-rest/manifest';
import sftpManifest from '../north/north-sftp/manifest';
import sqliteManifest from '../north/north-sqlite/manifest';

export const northManifestList: Array<NorthConnectorManifest> = [
  consoleManifest,
  oianalyticsManifest,
  restManifest,
  fileWriterManifest,
  sftpManifest,
  azureManifest,
  amazonManifest,
  opcuaManifest,
  modbusManifest,
  mqttManifest,
  azureDataExplorerManifest,
  postgresqlManifest,
  mssqlManifest,
  mysqlManifest,
  sqliteManifest,
  oracleManifest,
  ftpManifest,
  influxdbManifest
];
