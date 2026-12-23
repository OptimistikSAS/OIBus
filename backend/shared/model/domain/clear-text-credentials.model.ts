import type {
  NorthAzureBlobSettings,
  NorthFTPSettings,
  NorthInfluxDBSettings,
  NorthMQTTSettings,
  NorthRESTSettings,
  NorthSettings
} from '../connector/north-settings.model';
import type {
  SouthFTPSettings,
  SouthInfluxDBSettings,
  SouthMongoDBSettings,
  SouthMQTTSettings,
  SouthRestSettings,
  SouthSettings
} from '../connector/south-settings.model';
import { parseMongoDBOptions } from './connection-string-tls.model';
import { isClearTextUrl } from './engine.model';

/** Whether an MQTT connector authenticates with a username or a password on a URL without TLS (`mqtt://`, `ws://`, `tcp://`) */
const mqttSendsCredentialsInClear = (settings: Pick<SouthMQTTSettings | NorthMQTTSettings, 'url' | 'authentication'>): boolean =>
  isClearTextUrl(settings.url) &&
  settings.authentication?.type === 'basic' &&
  (!!settings.authentication.username || !!settings.authentication.password);

/** Whether a REST connector authenticates (basic, bearer token or API key) on an `http://` host */
const restSendsCredentialsInClear = (settings: Pick<SouthRestSettings | NorthRESTSettings, 'host' | 'authentication'>): boolean =>
  isClearTextUrl(settings.host) && !!settings.authentication?.type && settings.authentication.type !== 'none';

/**
 * Whether an InfluxDB connector authenticates without TLS: version 1 with a username or a password over the `http`
 * protocol (its default), versions 2 and 3 with a token on an `http://` URL
 */
const influxDBSendsCredentialsInClear = (settings: Pick<SouthInfluxDBSettings | NorthInfluxDBSettings, 'connectionSettings'>): boolean => {
  const connection = settings.connectionSettings;
  if (!connection) {
    return false;
  }
  if (connection.version === '1') {
    return (connection.protocol ?? 'http') === 'http' && (!!connection.username || !!connection.password);
  }
  return isClearTextUrl(connection.url) && !!connection.token;
};

/** Whether an FTP connector authenticates with a username or a password over plain FTP, without FTPS */
const ftpSendsCredentialsInClear = (
  settings: Pick<SouthFTPSettings | NorthFTPSettings, 'encryption' | 'authentication' | 'username' | 'password'>
): boolean => settings.encryption === 'none' && settings.authentication === 'password' && (!!settings.username || !!settings.password);

/**
 * Whether a MongoDB connection string connects with TLS: `tls=true` or `ssl=true` (its legacy alias), the last one written
 * winning, or else its scheme: `mongodb+srv://` connects with TLS by default, `mongodb://` without.
 */
const mongoDBUsesTls = (connectionString: string | null | undefined): boolean => {
  let tls = /^\s*mongodb\+srv:\/\//i.test(connectionString ?? '');
  for (const { key, value } of parseMongoDBOptions(connectionString)) {
    const normalizedKey = key.trim().toLowerCase();
    const normalizedValue = value.trim().toLowerCase();
    if ((normalizedKey === 'tls' || normalizedKey === 'ssl') && (normalizedValue === 'true' || normalizedValue === 'false')) {
      tls = normalizedValue === 'true';
    }
  }
  return tls;
};

/**
 * Whether a MongoDB connector authenticates without TLS: a username in its settings, or a user in its connection string
 * (`mongodb://user:password@host`), on a connection without TLS (see `mongoDBUsesTls`). The SCRAM authentication MongoDB
 * uses by default does not send the password itself, but what it exchanges can be captured to guess the password offline,
 * and the queries and their results cross the network in clear. A connection string other than `mongodb://` or
 * `mongodb+srv://` is not checked: the driver refuses it.
 */
const mongoDBSendsCredentialsInClear = (settings: Pick<SouthMongoDBSettings, 'connectionString' | 'username'>): boolean => {
  const match = /^\s*mongodb(?:\+srv)?:\/\/([^/?#]*)/i.exec(settings.connectionString ?? '');
  if (!match) {
    return false;
  }
  const at = match[1].lastIndexOf('@');
  const hasUser = at > 0;
  return (!!settings.username || hasUser) && !mongoDBUsesTls(settings.connectionString);
};

/**
 * Whether an Azure Blob connector sends its SAS token (in the query of every request) to an `http://` custom URL. The access
 * key only signs the requests, and the storage clients refuse to send an Entra ID token without TLS.
 */
const azureBlobSendsCredentialsInClear = (
  settings: Pick<NorthAzureBlobSettings, 'useCustomUrl' | 'customUrl' | 'authentication' | 'sasToken'>
): boolean =>
  !!settings.useCustomUrl && isClearTextUrl(settings.customUrl) && settings.authentication === 'sas-token' && !!settings.sasToken;

/**
 * Whether a South connector sends its credentials without TLS, so they cross the network in clear: an MQTT connector
 * with a username or a password on an `mqtt://`, `ws://` or `tcp://` URL, a REST connector with authentication on an
 * `http://` host, an InfluxDB connector with credentials over HTTP, an FTP connector with credentials over plain FTP, a
 * MongoDB connector with credentials on a connection string without TLS. The other types are not checked.
 */
export const southSendsCredentialsInClear = (type: string, settings: SouthSettings | null | undefined): boolean => {
  if (!settings) {
    return false;
  }
  switch (type) {
    case 'mqtt':
      return mqttSendsCredentialsInClear(settings as SouthMQTTSettings);
    case 'rest':
      return restSendsCredentialsInClear(settings as SouthRestSettings);
    case 'influxdb':
      return influxDBSendsCredentialsInClear(settings as SouthInfluxDBSettings);
    case 'ftp':
      return ftpSendsCredentialsInClear(settings as SouthFTPSettings);
    case 'mongodb':
      return mongoDBSendsCredentialsInClear(settings as SouthMongoDBSettings);
    default:
      return false;
  }
};

/**
 * Whether a North connector sends its credentials without TLS (see `southSendsCredentialsInClear`): an MQTT, a REST, an
 * InfluxDB or an FTP connector, or an Azure Blob connector with a SAS token on an `http://` custom URL. The other types are not checked.
 */
export const northSendsCredentialsInClear = (type: string, settings: NorthSettings | null | undefined): boolean => {
  if (!settings) {
    return false;
  }
  switch (type) {
    case 'mqtt':
      return mqttSendsCredentialsInClear(settings as NorthMQTTSettings);
    case 'rest':
      return restSendsCredentialsInClear(settings as NorthRESTSettings);
    case 'influxdb':
      return influxDBSendsCredentialsInClear(settings as NorthInfluxDBSettings);
    case 'ftp':
      return ftpSendsCredentialsInClear(settings as NorthFTPSettings);
    case 'azure-blob':
      return azureBlobSendsCredentialsInClear(settings as NorthAzureBlobSettings);
    default:
      return false;
  }
};
