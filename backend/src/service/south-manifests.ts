import type { SouthConnectorManifest } from '../../shared/model/connector/south-manifest.model';

import adsManifest from '../south/south-ads/manifest';
import bacnetManifest from '../south/south-bacnet/manifest';
import ethernetIpManifest from '../south/south-ethernet-ip/manifest';
import folderScannerManifest from '../south/south-folder-scanner/manifest';
import ftpManifest from '../south/south-ftp/manifest';
import influxdbManifest from '../south/south-influxdb/manifest';
import modbusManifest from '../south/south-modbus/manifest';
import mongodbManifest from '../south/south-mongodb/manifest';
import mqttManifest from '../south/south-mqtt/manifest';
import mssqlManifest from '../south/south-mssql/manifest';
import mysqlManifest from '../south/south-mysql/manifest';
import odbcManifest from '../south/south-odbc/manifest';
import oianalyticsManifest from '../south/south-oianalytics/manifest';
import oledbManifest from '../south/south-oledb/manifest';
import opcManifest from '../south/south-opc/manifest';
import opcuaManifest from '../south/south-opcua/manifest';
import oracleManifest from '../south/south-oracle/manifest';
import piManifest from '../south/south-pi/manifest';
import postgresqlManifest from '../south/south-postgresql/manifest';
import restManifest from '../south/south-rest/manifest';
import s7Manifest from '../south/south-s7/manifest';
import sftpManifest from '../south/south-sftp/manifest';
import sqliteManifest from '../south/south-sqlite/manifest';

export const southManifestList: Array<SouthConnectorManifest> = [
  folderScannerManifest,
  sftpManifest,
  ftpManifest,
  opcuaManifest,
  mqttManifest,
  modbusManifest,
  adsManifest,
  s7Manifest,
  ethernetIpManifest,
  bacnetManifest,
  opcManifest,
  mssqlManifest,
  mysqlManifest,
  oracleManifest,
  postgresqlManifest,
  influxdbManifest,
  sqliteManifest,
  odbcManifest,
  oledbManifest,
  piManifest,
  mongodbManifest,
  restManifest,
  oianalyticsManifest
];
