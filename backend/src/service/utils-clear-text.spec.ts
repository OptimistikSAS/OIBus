import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type {
  NorthAzureBlobSettings,
  NorthFTPSettings,
  NorthInfluxDBSettings,
  NorthMQTTSettings,
  NorthRESTSettings
} from '../../shared/model/connector/north-settings.model';
import type {
  SouthFTPSettings,
  SouthInfluxDBSettings,
  SouthMongoDBSettings,
  SouthMQTTSettings,
  SouthRestSettings
} from '../../shared/model/connector/south-settings.model';
import { northSendsCredentialsInClear, southSendsCredentialsInClear } from '../../shared/model/domain/clear-text-credentials.model';
import { isClearTextUrl } from '../../shared/model/domain/engine.model';

import testData from '../tests/utils/test-data';
import { sendsLokiCredentialsInClear, talksToOIAnalyticsInClear } from './utils-clear-text';

describe('Clear text utils', () => {
  it('should tell the URLs which connect without TLS, whatever the case of their scheme', () => {
    for (const url of ['http://host', 'HTTP://host:80/path', ' ws://host', 'mqtt://broker:1883', 'tcp://broker']) {
      assert.strictEqual(isClearTextUrl(url), true, url);
    }
    for (const url of ['https://host', 'wss://host', 'mqtts://broker', 'tls://broker', 'host', 'http:host', '', null, undefined]) {
      assert.strictEqual(isClearTextUrl(url), false, String(url));
    }
  });

  it('should tell whether OIBus talks to OIAnalytics in clear, once it registers', () => {
    assert.strictEqual(talksToOIAnalyticsInClear(null), false);
    assert.strictEqual(talksToOIAnalyticsInClear({ status: 'NOT_REGISTERED', host: 'http://oianalytics' }), false);
    assert.strictEqual(talksToOIAnalyticsInClear({ status: 'PENDING', host: 'http://oianalytics' }), true);
    assert.strictEqual(talksToOIAnalyticsInClear({ status: 'REGISTERED', host: 'http://oianalytics' }), true);
    assert.strictEqual(talksToOIAnalyticsInClear({ status: 'REGISTERED', host: 'https://oianalytics' }), false);
  });

  it('should tell whether the logs are exported to Loki with credentials in clear', () => {
    const loki = { ...testData.engine.settings.logger.loki, address: 'http://loki:3100', username: 'user', password: '' };

    assert.strictEqual(sendsLokiCredentialsInClear(loki), true);
    assert.strictEqual(sendsLokiCredentialsInClear({ ...loki, username: '', password: 'encrypted' }), true);
    assert.strictEqual(sendsLokiCredentialsInClear({ ...loki, username: '' }), false);
    assert.strictEqual(sendsLokiCredentialsInClear({ ...loki, level: 'silent' }), false);
    assert.strictEqual(sendsLokiCredentialsInClear({ ...loki, address: 'https://loki:3100' }), false);
    assert.strictEqual(sendsLokiCredentialsInClear({ ...loki, address: '' }), false);
  });

  describe('connectors sending their credentials in clear', () => {
    const mqtt: SouthMQTTSettings = {
      url: 'mqtt://broker:1883',
      qos: '1',
      authentication: { type: 'basic', username: 'user', password: '' },
      certificateValidation: 'standard',
      reconnectPeriod: 1000,
      connectTimeout: 1000,
      maxNumberOfMessages: 1000,
      flushMessageTimeout: 1000
    };
    const rest: SouthRestSettings = {
      host: 'http://api',
      certificateValidation: 'standard',
      timeout: 30,
      authentication: { type: 'api-key', apiKey: 'key', apiValue: 'encrypted', addTo: 'header' },
      proxy: { enabled: false },
      test: { method: 'GET', endpoint: '/', successCode: 200 }
    };

    it('should tell the MQTT connectors with a username or a password on a URL without TLS', () => {
      for (const check of [southSendsCredentialsInClear, northSendsCredentialsInClear]) {
        assert.strictEqual(check('mqtt', mqtt), true);
        assert.strictEqual(check('mqtt', { ...mqtt, url: 'ws://broker:8080' }), true);
        assert.strictEqual(check('mqtt', { ...mqtt, authentication: { type: 'basic', username: '', password: 'encrypted' } }), true);
        assert.strictEqual(check('mqtt', { ...mqtt, url: 'mqtts://broker:8883' }), false);
        assert.strictEqual(check('mqtt', { ...mqtt, url: 'wss://broker:443' }), false);
        assert.strictEqual(check('mqtt', { ...mqtt, authentication: { type: 'none' } }), false);
        assert.strictEqual(check('mqtt', { ...mqtt, authentication: { type: 'basic', username: '', password: '' } }), false);
      }
      const north: NorthMQTTSettings = {
        url: mqtt.url,
        qos: '1',
        authentication: mqtt.authentication,
        certificateValidation: 'standard',
        reconnectPeriod: 1,
        connectTimeout: 1
      };
      assert.strictEqual(northSendsCredentialsInClear('mqtt', north), true);
    });

    it('should tell the REST connectors with authentication on an http:// host', () => {
      assert.strictEqual(southSendsCredentialsInClear('rest', rest), true);
      assert.strictEqual(southSendsCredentialsInClear('rest', { ...rest, host: 'https://api' }), false);
      assert.strictEqual(southSendsCredentialsInClear('rest', { ...rest, authentication: { type: 'none' } }), false);
      const north = { ...rest, authentication: { type: 'basic', username: 'user', password: 'encrypted' } } as const;
      const northRest: NorthRESTSettings = {
        ...north,
        method: 'POST',
        endpoint: '/data',
        sendAs: 'body',
        successCode: 200,
        queryParams: [],
        headers: [],
        test: { testMethod: 'GET', testEndpoint: '/', testSuccessCode: 200 }
      };
      assert.strictEqual(northSendsCredentialsInClear('rest', northRest), true);
      assert.strictEqual(northSendsCredentialsInClear('rest', { ...northRest, host: 'HTTPS://api' }), false);
    });

    it('should tell the Azure Blob connectors sending a SAS token to an http:// custom URL', () => {
      const azure: NorthAzureBlobSettings = {
        container: 'container',
        path: '',
        useADLS: false,
        useCustomUrl: true,
        customUrl: 'http://storage:10000/account',
        authentication: 'sas-token',
        sasToken: 'encrypted',
        certificateValidation: 'standard',
        trustedCertificateId: null,
        proxy: { enabled: false }
      };
      assert.strictEqual(northSendsCredentialsInClear('azure-blob', azure), true);
      assert.strictEqual(northSendsCredentialsInClear('azure-blob', { ...azure, customUrl: 'https://storage:10000/account' }), false);
      assert.strictEqual(northSendsCredentialsInClear('azure-blob', { ...azure, useCustomUrl: false }), false);
      assert.strictEqual(northSendsCredentialsInClear('azure-blob', { ...azure, authentication: 'access-key', accessKey: 'key' }), false);
    });

    it('should tell the InfluxDB connectors with credentials over HTTP', () => {
      const v1: SouthInfluxDBSettings = {
        connectionSettings: { version: '1', certificateValidation: 'standard', host: 'influx', port: 8086, username: 'user', password: '' },
        maxParallelRun: 1
      };
      const v2: SouthInfluxDBSettings = {
        connectionSettings: {
          version: '2',
          certificateValidation: 'standard',
          url: 'http://influx:8086',
          token: 'encrypted',
          organisation: 'org',
          bucket: 'bucket'
        },
        maxParallelRun: 1
      };
      const influxDB = (connectionSettings: SouthInfluxDBSettings['connectionSettings']): SouthInfluxDBSettings => ({
        connectionSettings,
        maxParallelRun: 1
      });
      // version 1 without protocol: http, its default
      assert.strictEqual(southSendsCredentialsInClear('influxdb', v1), true);
      assert.strictEqual(southSendsCredentialsInClear('influxdb', influxDB({ ...v1.connectionSettings, protocol: 'https' })), false);
      assert.strictEqual(southSendsCredentialsInClear('influxdb', influxDB({ ...v1.connectionSettings, username: '' })), false);
      assert.strictEqual(southSendsCredentialsInClear('influxdb', v2), true);
      assert.strictEqual(southSendsCredentialsInClear('influxdb', influxDB({ ...v2.connectionSettings, version: '3' })), true);
      assert.strictEqual(
        southSendsCredentialsInClear('influxdb', influxDB({ ...v2.connectionSettings, url: 'https://influx:8086' })),
        false
      );
      assert.strictEqual(
        southSendsCredentialsInClear('influxdb', { ...v2, connectionSettings: { ...v2.connectionSettings, token: '' } }),
        false
      );
      const north = (connectionSettings: SouthInfluxDBSettings['connectionSettings']): NorthInfluxDBSettings => ({
        connectionSettings,
        requestTimeout: 15000
      });
      assert.strictEqual(northSendsCredentialsInClear('influxdb', north(v1.connectionSettings)), true);
      assert.strictEqual(northSendsCredentialsInClear('influxdb', north({ ...v2.connectionSettings, url: 'https://influx:8086' })), false);
    });

    it('should tell the FTP connectors with credentials over plain FTP', () => {
      const connection = { host: 'ftp', port: 21, authentication: 'password', username: 'user', password: 'encrypted' } as const;
      const south: SouthFTPSettings = { ...connection, encryption: 'none', retryInterval: 1000 };
      const north: NorthFTPSettings = { ...connection, encryption: 'none', remoteFolder: '/' };
      assert.strictEqual(southSendsCredentialsInClear('ftp', south), true);
      assert.strictEqual(southSendsCredentialsInClear('ftp', { ...south, encryption: 'explicit' }), false);
      assert.strictEqual(northSendsCredentialsInClear('ftp', north), true);
      assert.strictEqual(northSendsCredentialsInClear('ftp', { ...north, encryption: 'implicit' }), false);
      assert.strictEqual(northSendsCredentialsInClear('ftp', { ...north, authentication: 'none' }), false);
      assert.strictEqual(northSendsCredentialsInClear('ftp', { ...north, username: '', password: null }), false);
    });

    it('should tell the MongoDB connectors with credentials on a connection without TLS', () => {
      const mongoDB = (connectionString: string, username: string | null = 'user'): SouthMongoDBSettings => ({
        connectionString,
        connectionTimeout: 1000,
        username,
        password: username ? 'encrypted' : null
      });
      // mongodb:// connects without TLS unless tls=true or ssl=true, the last one written winning
      for (const connectionString of [
        'mongodb://mongo:27017/db',
        'MONGODB://mongo:27017',
        'mongodb://mongo:27017/db?tls=false',
        'mongodb://mongo:27017/db?ssl=FALSE&appName=oibus',
        'mongodb://mongo:27017/db?tls=true&tls=false',
        'mongodb+srv://cluster.example.com/db?tls=false',
        'mongodb+srv://cluster.example.com/db?ssl=false'
      ]) {
        assert.strictEqual(southSendsCredentialsInClear('mongodb', mongoDB(connectionString)), true, connectionString);
      }
      for (const connectionString of [
        'mongodb://mongo:27017/db?tls=true',
        'mongodb://mongo:27017/db?SSL=True',
        'mongodb://mongo:27017/db?tls=false&tls=true',
        'mongodb+srv://cluster.example.com/db',
        'mongodb+srv://cluster.example.com/db?retryWrites=true',
        'mongodb+srv://cluster.example.com/db?tls=true',
        // not a MongoDB connection string, which the driver refuses
        'http://mongo:27017'
      ]) {
        assert.strictEqual(southSendsCredentialsInClear('mongodb', mongoDB(connectionString)), false, connectionString);
      }
      // the user in the connection string, not in the settings
      assert.strictEqual(southSendsCredentialsInClear('mongodb', mongoDB('mongodb://user:password@mongo:27017/db', null)), true);
      assert.strictEqual(southSendsCredentialsInClear('mongodb', mongoDB('mongodb://user@mongo:27017', null)), true);
      assert.strictEqual(southSendsCredentialsInClear('mongodb', mongoDB('mongodb://user%40corp:p%40ss@mongo:27017', null)), true);
      assert.strictEqual(southSendsCredentialsInClear('mongodb', mongoDB('mongodb+srv://user:password@cluster.example.com', null)), false);
      // without credentials, nothing secret crosses the network
      assert.strictEqual(southSendsCredentialsInClear('mongodb', mongoDB('mongodb://mongo:27017/db', null)), false);
      assert.strictEqual(southSendsCredentialsInClear('mongodb', mongoDB('mongodb://mongo:27017/db?authSource=a@b', null)), false);
      assert.strictEqual(southSendsCredentialsInClear('mongodb', mongoDB('mongodb://mongo:27017/db', '')), false);
    });

    it('should not check the other types, nor missing settings', () => {
      assert.strictEqual(southSendsCredentialsInClear('modbus', mqtt), false);
      assert.strictEqual(northSendsCredentialsInClear('sftp', mqtt), false);
      assert.strictEqual(southSendsCredentialsInClear('mqtt', null), false);
      assert.strictEqual(northSendsCredentialsInClear('rest', undefined), false);
    });
  });
});
