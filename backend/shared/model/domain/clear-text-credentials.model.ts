import type { NorthAzureBlobSettings, NorthMQTTSettings, NorthRESTSettings, NorthSettings } from '../connector/north-settings.model';
import type { SouthInfluxDBSettings, SouthMQTTSettings, SouthRestSettings, SouthSettings } from '../connector/south-settings.model';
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
const influxDBSendsCredentialsInClear = (settings: Pick<SouthInfluxDBSettings, 'connectionSettings'>): boolean => {
  const connection = settings.connectionSettings;
  if (!connection) {
    return false;
  }
  if (connection.version === '1') {
    return (connection.protocol ?? 'http') === 'http' && (!!connection.username || !!connection.password);
  }
  return isClearTextUrl(connection.url) && !!connection.token;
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
 * `http://` host, an InfluxDB connector with credentials over HTTP. The other types are not checked.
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
    default:
      return false;
  }
};

/**
 * Whether a North connector sends its credentials without TLS (see `southSendsCredentialsInClear`): an MQTT or a REST
 * connector, or an Azure Blob connector with a SAS token on an `http://` custom URL. The other types are not checked.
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
    case 'azure-blob':
      return azureBlobSendsCredentialsInClear(settings as NorthAzureBlobSettings);
    default:
      return false;
  }
};
