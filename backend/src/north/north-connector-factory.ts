import path from 'node:path';

import type { OIBusNorthType } from '../../shared/model/connector/north-manifest.model';
import type {
  NorthAmazonS3Settings,
  NorthAzureBlobSettings,
  NorthAzureDataExplorerSettings,
  NorthConsoleSettings,
  NorthFileWriterSettings,
  NorthFTPSettings,
  NorthInfluxDBSettings,
  NorthModbusSettings,
  NorthMQTTSettings,
  NorthMSSQLSettings,
  NorthMySQLSettings,
  NorthOIAnalyticsSettings,
  NorthOPCUASettings,
  NorthOracleSettings,
  NorthPostgreSQLSettings,
  NorthRESTSettings,
  NorthSettings,
  NorthSFTPSettings,
  NorthSQLiteSettings
} from '../../shared/model/connector/north-settings.model';

import { migrateNorthCache } from '../migration/migration-service';
import { CONTENT_FOLDER } from '../model/engine.model';
import type { NorthConnectorEntity } from '../model/north-connector.model';
import type OIAnalyticsRegistrationRepository from '../repository/config/oianalytics-registration.repository';
import CacheService from '../service/cache/cache.service';
import { CACHE_DATABASE_FILE } from '../service/cache/cache-metadata-store';
import type CertificateService from '../service/certificate.service';
import { loggerService } from '../service/logger/logger.service';
import { createFolder, deleteEntityFolder } from '../service/utils';
import NorthAmazonS3 from './north-amazon-s3/north-amazon-s3';
import NorthAzureBlob from './north-azure-blob/north-azure-blob';
import NorthAzureDataExplorer from './north-azure-data-explorer/north-azure-data-explorer';
import type NorthConnector from './north-connector';
import NorthConsole from './north-console/north-console';
import NorthFileWriter from './north-file-writer/north-file-writer';
import NorthFTP from './north-ftp/north-ftp';
import NorthInfluxDB from './north-influxdb/north-influxdb';
import NorthModbus from './north-modbus/north-modbus';
import NorthMQTT from './north-mqtt/north-mqtt';
import NorthMSSQL from './north-mssql/north-mssql';
import NorthMySQL from './north-mysql/north-mysql';
import NorthOIAnalytics from './north-oianalytics/north-oianalytics';
import NorthOPCUA from './north-opcua/north-opcua';
import NorthOracle from './north-oracle/north-oracle';
import NorthPostgreSQL from './north-postgresql/north-postgresql';
import NorthREST from './north-rest/north-rest';
import NorthSFTP from './north-sftp/north-sftp';
import NorthSQLite from './north-sqlite/north-sqlite';

export const buildNorth = (
  settings: NorthConnectorEntity<NorthSettings>,
  certificateService: CertificateService,
  oIAnalyticsRegistrationRepository: OIAnalyticsRegistrationRepository,
  orchestrator: CacheService
): NorthConnector<NorthSettings> => {
  switch (settings.type) {
    case 'aws-s3':
      return new NorthAmazonS3(settings as NorthConnectorEntity<NorthAmazonS3Settings>, orchestrator, certificateService);
    case 'azure-blob':
      return new NorthAzureBlob(settings as NorthConnectorEntity<NorthAzureBlobSettings>, orchestrator, certificateService);
    case 'azure-data-explorer':
      return new NorthAzureDataExplorer(settings as NorthConnectorEntity<NorthAzureDataExplorerSettings>, orchestrator, certificateService);
    case 'console':
      return new NorthConsole(settings as NorthConnectorEntity<NorthConsoleSettings>, orchestrator);
    case 'file-writer':
      return new NorthFileWriter(settings as NorthConnectorEntity<NorthFileWriterSettings>, orchestrator);
    case 'modbus':
      return new NorthModbus(settings as NorthConnectorEntity<NorthModbusSettings>, orchestrator);
    case 'mqtt':
      return new NorthMQTT(settings as NorthConnectorEntity<NorthMQTTSettings>, orchestrator, certificateService);
    case 'oianalytics':
      return new NorthOIAnalytics(
        settings as NorthConnectorEntity<NorthOIAnalyticsSettings>,
        orchestrator,
        certificateService,
        oIAnalyticsRegistrationRepository
      );
    case 'opcua':
      return new NorthOPCUA(settings as NorthConnectorEntity<NorthOPCUASettings>, orchestrator, certificateService);
    case 'mssql':
      return new NorthMSSQL(settings as NorthConnectorEntity<NorthMSSQLSettings>, orchestrator, certificateService);
    case 'mysql':
      return new NorthMySQL(settings as NorthConnectorEntity<NorthMySQLSettings>, orchestrator, certificateService);
    case 'oracle':
      return new NorthOracle(settings as NorthConnectorEntity<NorthOracleSettings>, orchestrator, certificateService);
    case 'sqlite':
      return new NorthSQLite(settings as NorthConnectorEntity<NorthSQLiteSettings>, orchestrator);
    case 'postgresql':
      return new NorthPostgreSQL(settings as NorthConnectorEntity<NorthPostgreSQLSettings>, orchestrator, certificateService);
    case 'rest':
      return new NorthREST(settings as NorthConnectorEntity<NorthRESTSettings>, orchestrator, certificateService);
    case 'influxdb':
      return new NorthInfluxDB(settings as NorthConnectorEntity<NorthInfluxDBSettings>, orchestrator, certificateService);
    case 'ftp':
      return new NorthFTP(settings as NorthConnectorEntity<NorthFTPSettings>, orchestrator, certificateService);
    case 'sftp':
      return new NorthSFTP(settings as NorthConnectorEntity<NorthSFTPSettings>, orchestrator, certificateService);
    default:
      throw Error(`North connector of type "${settings.type}" not installed`);
  }
};

export const initNorthCache = async (id: string, type: OIBusNorthType, baseFolder: string) => {
  // Cache, errored and archived content share one content folder: their state is kept in the metadata.db of the north
  await createFolder(path.join(baseFolder, 'cache', `north-${id}`));
  await createFolder(path.join(baseFolder, 'cache', `north-${id}`, CONTENT_FOLDER));
  await createFolder(path.join(baseFolder, 'cache', `north-${id}`, 'tmp'));
  if (type === 'opcua') {
    await createFolder(path.join(baseFolder, 'cache', `north-${id}`, 'opcua'));
  }
  // Creates or updates the database before the cache uses it
  await migrateNorthCache(path.join(baseFolder, 'cache', `north-${id}`, CACHE_DATABASE_FILE));
};

export const deleteNorthCache = async (id: string, baseFolder: string) => {
  await deleteEntityFolder(path.join(baseFolder, 'cache'), `north-${id}`);
  await deleteEntityFolder(path.join(baseFolder, 'error'), `north-${id}`);
  await deleteEntityFolder(path.join(baseFolder, 'archive'), `north-${id}`);
};

export const createNorthOrchestrator = (baseFolder: string, id: string, name: string): CacheService => {
  const logger = loggerService.createChildLogger('north', id, name);
  return new CacheService(logger, path.join(baseFolder, 'cache', `north-${id}`));
};
