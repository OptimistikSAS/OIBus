import assert from 'node:assert/strict';
import { ReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { Client as KustoClient } from 'azure-kusto-data';
import type { IngestClient } from 'azure-kusto-ingest';
import type { HttpsProxyAgent } from 'https-proxy-agent';

import type { NorthAzureDataExplorerSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata } from '../../../shared/model/domain/engine.model';

import type { Certificate, CertificateKeyPair } from '../../model/certificate.model';
import { AZURE_CERTIFICATE_KEY_TYPES } from '../../model/certificate.model';
import { NotFoundError } from '../../model/types';
import type CertificateService from '../../service/certificate.service';
import type EncryptionService from '../../service/encryption.service';
import type * as ProxyUtils from '../../service/proxy.utils';
import type * as Utils from '../../service/utils';
import { createCacheServiceMock } from '../../tests/__mocks__/service/cache/cache-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import testData from '../../tests/utils/test-data';
import { assertContains, buildNorthEntity, createMock, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type NorthAzureDataExplorerClass from './north-azure-data-explorer';

const nodeRequire = require;

// A content file stream, never read: the content is ingested from its file
const fileStream: ReadStream = Object.assign(Object.create(ReadStream.prototype) as ReadStream, { path: '/cache/content/file.csv' });
const cacheMetadata: CacheMetadata = {
  contentFile: 'file.csv',
  contentSize: 123,
  numberOfElement: 0,
  createdAt: '',
  contentType: 'file'
};
const proxyWithCredentials: Partial<NorthAzureDataExplorerSettings> = {
  proxy: {
    enabled: true,
    url: 'http://myproxy:8080',
    username: 'proxyUser',
    password: 'proxySecret',
    certificateValidation: 'standard',
    trustedCertificateId: null
  }
};
// The agent of the proxy (see `createProxyAgent`), whose URL carries the credentials
const proxyAgent = createMock<HttpsProxyAgent<string>>({ proxy: new URL('http://proxyUser:proxySecret@myproxy:8080') });
const expectedProxyOptions = { agent: proxyAgent };
const expectedCertificate = { certificate: `${testData.certificates.list[0].certificate}\n${testData.certificates.list[0].privateKey}` };

type ConstructorMock = Mock<(...args: Array<unknown>) => object>;
// The SDK classes are called with `new`: the mocks must be regular functions
const constructorMock = (instance: () => object = () => ({})): ConstructorMock =>
  mock.fn(function (..._args: Array<unknown>) {
    return instance();
  });

type AxiosInstance = KustoClient['axiosInstance'];
/** A Kusto client whose axios instance can receive the proxy agent */
const createKustoClient = (overrides: Partial<Record<'executeMgmt' | 'close', () => unknown>> = {}) =>
  createMock<KustoClient>({ axiosInstance: createMock<AxiosInstance>({ defaults: {} as AxiosInstance['defaults'] }), ...overrides });

/** The key pair the certificate service gives for a certificate of the store (its private key decrypted) */
const toKeyPair = (certificate: Certificate): CertificateKeyPair => ({
  name: certificate.name,
  certificate: certificate.certificate,
  certificateChain: certificate.certificateChain,
  privateKey: certificate.privateKey
});

describe('NorthAzureDataExplorer', () => {
  let NorthAzureDataExplorer: typeof NorthAzureDataExplorerClass;
  let north: NorthAzureDataExplorerClass;

  let logger: PinoLogger;
  let encryptionService: Mocked<EncryptionService>;
  let certificateService: Mocked<CertificateService>;
  let kustoClient: Mocked<KustoClient>;
  let ingestResourceManagerKustoClient: Mocked<KustoClient>;
  let ingestClient: Mocked<IngestClient>;
  let ClientMock: ConstructorMock;
  let withTokenCredentialMock: Mock<(clusterUrl: string, credential: unknown) => object>;
  let IngestClientMock: ConstructorMock;
  let ClientSecretCredentialMock: ConstructorMock;
  let ClientCertificateCredentialMock: ConstructorMock;
  let DefaultAzureCredentialMock: ConstructorMock;
  let createProxyAgent: Mock<typeof ProxyUtils.createProxyAgent>;

  const azureKustoDataExports: Record<string, unknown> = { __esModule: true };
  const azureKustoIngestExports = {
    __esModule: true,
    IngestionProperties: class {
      constructor(props: Record<string, unknown>) {
        Object.assign(this, props);
      }
    },
    DataFormat: { CSV: 'csv', JSON: 'json', MULTIJSON: 'multijson' },
    dataFormatMappingKind: (format: string) => (format === 'csv' ? 'Csv' : 'Json')
  };
  const azureIdentityExports: Record<string, unknown> = { __esModule: true };
  const proxyUtilsExports: typeof ProxyUtils = { ...nodeRequire('../../service/proxy.utils') };
  const encryptionExports: Record<string, unknown> = { __esModule: true };
  const utilsExports: typeof Utils = { ...nodeRequire('../../service/utils') };

  const buildSettings = (settings: Partial<NorthAzureDataExplorerSettings> = {}): NorthAzureDataExplorerSettings => ({
    clusterUrl: 'https://mycluster.westeurope.kusto.windows.net',
    database: 'mydatabase',
    table: 'mytable',
    authentication: 'aad-app-secret',
    tenantId: 'tenantId',
    clientId: 'clientId',
    clientSecret: 'clientSecret',
    certificateId: null,
    dataFormat: 'csv',
    ingestionMappingName: null,
    proxy: { enabled: false },
    ...settings
  });

  const createNorth = (settings: Partial<NorthAzureDataExplorerSettings> = {}) => {
    north = new NorthAzureDataExplorer(
      buildNorthEntity<NorthAzureDataExplorerSettings>('azure-data-explorer', buildSettings(settings)),
      createCacheServiceMock(),
      certificateService
    );
  };

  /** Creates the connector with these settings and prepares its connection */
  const prepareConnection = async (settings: Partial<NorthAzureDataExplorerSettings>) => {
    createNorth(settings);
    north.prepareConnection(north.connectorConfiguration.settings);
  };

  before(() => {
    mockModule(nodeRequire, 'azure-kusto-data', azureKustoDataExports);
    mockModule(nodeRequire, 'azure-kusto-ingest', azureKustoIngestExports);
    mockModule(nodeRequire, '@azure/identity', azureIdentityExports);
    mockModule(nodeRequire, '../../service/proxy.utils', proxyUtilsExports);
    mockModule(nodeRequire, '../../service/encryption.service', encryptionExports);
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    // No transformation here: don't pay for loading every transformer
    mockModule(nodeRequire, '../../service/transformer.service', {});
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    NorthAzureDataExplorer = reloadModule<{ default: typeof NorthAzureDataExplorerClass }>(
      nodeRequire,
      './north-azure-data-explorer'
    ).default;
  });

  beforeEach(() => {
    logger = new PinoLogger();
    encryptionService = createMock<EncryptionService>({ decryptText: text => text });
    certificateService = createMock<CertificateService>();
    kustoClient = createKustoClient();
    ingestResourceManagerKustoClient = createKustoClient();
    ingestClient = createMock<IngestClient>({
      resourceManager: createMock<IngestClient['resourceManager']>({ kustoClient: ingestResourceManagerKustoClient })
    });
    ClientMock = constructorMock(() => kustoClient);
    withTokenCredentialMock = mock.fn(() => ({}));
    IngestClientMock = constructorMock(() => ingestClient);
    ClientSecretCredentialMock = constructorMock();
    ClientCertificateCredentialMock = constructorMock();
    DefaultAzureCredentialMock = constructorMock();
    createProxyAgent = mock.fn<typeof ProxyUtils.createProxyAgent>(proxy => (proxy?.enabled ? proxyAgent : undefined));

    Object.assign(azureKustoDataExports, {
      Client: ClientMock,
      KustoConnectionStringBuilder: { withTokenCredential: withTokenCredentialMock }
    });
    Object.assign(azureKustoIngestExports, { IngestClient: IngestClientMock });
    Object.assign(azureIdentityExports, {
      ClientSecretCredential: ClientSecretCredentialMock,
      ClientCertificateCredential: ClientCertificateCredentialMock,
      DefaultAzureCredential: DefaultAzureCredentialMock
    });
    Object.assign(proxyUtilsExports, { createProxyAgent });
    encryptionExports.encryptionService = encryptionService;
    // start() waits for runMinDelay before checking the cache
    Object.assign(utilsExports, { delay: async () => undefined });
    mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });

    createNorth();
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should retrieve supported types', () => {
    assert.deepStrictEqual(north.supportedTypes(), ['file']);
  });

  it('should properly start', async () => {
    const prepareConnectionMock = mock.method(north, 'prepareConnection', async () => undefined);
    await north.start();
    assert.strictEqual(prepareConnectionMock.mock.calls.length, 1);
    assert.deepStrictEqual(prepareConnectionMock.mock.calls[0].arguments, [north.connectorConfiguration.settings]);
  });

  it('should build credential with aad-app-secret authentication', async () => {
    prepareConnection({ clientSecret: 'mySecret' });
    assert.strictEqual(ClientSecretCredentialMock.mock.calls.length, 1);
    assert.deepStrictEqual(ClientSecretCredentialMock.mock.calls[0].arguments, ['tenantId', 'clientId', 'mySecret']);
  });

  it('should build credential with aad-app-secret authentication through the proxy when it is used', async () => {
    prepareConnection({ clientSecret: 'mySecret', ...proxyWithCredentials });
    assert.strictEqual(ClientSecretCredentialMock.mock.calls.length, 1);
    assert.deepStrictEqual(ClientSecretCredentialMock.mock.calls[0].arguments, ['tenantId', 'clientId', 'mySecret', expectedProxyOptions]);
  });

  it('should build credential with aad-app-certificate authentication', async () => {
    certificateService.getKeyPair.mock.mockImplementationOnce(() => toKeyPair(testData.certificates.list[0]));
    prepareConnection({ authentication: 'aad-app-certificate', clientSecret: undefined, certificateId: 'certificate1' });
    assert.strictEqual(certificateService.getKeyPair.mock.calls.length, 1);
    assert.deepStrictEqual(certificateService.getKeyPair.mock.calls[0].arguments, [
      'certificate1',
      'client-authentication',
      AZURE_CERTIFICATE_KEY_TYPES
    ]);
    assert.strictEqual(ClientCertificateCredentialMock.mock.calls.length, 1);
    assert.deepStrictEqual(ClientCertificateCredentialMock.mock.calls[0].arguments, ['tenantId', 'clientId', expectedCertificate]);
  });

  it('should build credential with aad-app-certificate authentication through the proxy when it is used', async () => {
    certificateService.getKeyPair.mock.mockImplementationOnce(() => toKeyPair(testData.certificates.list[0]));
    prepareConnection({
      authentication: 'aad-app-certificate',
      clientSecret: undefined,
      certificateId: 'certificate1',
      ...proxyWithCredentials
    });
    assert.strictEqual(ClientCertificateCredentialMock.mock.calls.length, 1);
    assert.deepStrictEqual(ClientCertificateCredentialMock.mock.calls[0].arguments, [
      'tenantId',
      'clientId',
      expectedCertificate,
      expectedProxyOptions
    ]);
  });

  it('should reject with aad-app-certificate authentication when certificate is not found', async () => {
    certificateService.getKeyPair.mock.mockImplementationOnce(() => {
      throw new NotFoundError('Certificate "unknownCertificate" not found');
    });
    await assert.rejects(
      prepareConnection({ authentication: 'aad-app-certificate', clientSecret: undefined, certificateId: 'unknownCertificate' }),
      new NotFoundError('Certificate "unknownCertificate" not found')
    );
  });

  const managedIdentity: Partial<NorthAzureDataExplorerSettings> = {
    authentication: 'managed-identity',
    tenantId: undefined,
    clientId: undefined,
    clientSecret: undefined
  };

  it('should build credential with managed-identity authentication', async () => {
    prepareConnection(managedIdentity);
    assert.strictEqual(DefaultAzureCredentialMock.mock.calls.length, 1);
    assert.deepStrictEqual(DefaultAzureCredentialMock.mock.calls[0].arguments, []);
    assert.strictEqual(encryptionService.decryptText.mock.calls.length, 0);
  });

  it('should build credential with managed-identity authentication through the proxy when it is used', async () => {
    prepareConnection({ ...managedIdentity, ...proxyWithCredentials });
    assert.strictEqual(DefaultAzureCredentialMock.mock.calls.length, 1);
    assert.deepStrictEqual(DefaultAzureCredentialMock.mock.calls[0].arguments, [expectedProxyOptions]);
  });

  it('should build credential without proxy when it is not used', async () => {
    prepareConnection(managedIdentity);
    assert.strictEqual(DefaultAzureCredentialMock.mock.calls.length, 1);
    assert.deepStrictEqual(DefaultAzureCredentialMock.mock.calls[0].arguments, []);
  });

  it('should build two distinct connection string builders for management and ingest clients', async () => {
    const settings = north.connectorConfiguration.settings;
    north.prepareConnection(settings);
    assert.strictEqual(withTokenCredentialMock.mock.calls.length, 2);
    assert.strictEqual(withTokenCredentialMock.mock.calls[0].arguments[0], settings.clusterUrl);
    assert.strictEqual(withTokenCredentialMock.mock.calls[1].arguments[0], settings.clusterUrl);
    const firstKcsb = withTokenCredentialMock.mock.calls[0].result;
    const secondKcsb = withTokenCredentialMock.mock.calls[1].result;
    assert.notStrictEqual(firstKcsb, secondKcsb);
    assert.strictEqual(ClientMock.mock.calls.length, 1);
    assert.strictEqual(IngestClientMock.mock.calls.length, 1);
  });

  it('should not apply a proxy agent when the proxy is not used', async () => {
    north.prepareConnection(north.connectorConfiguration.settings);
    assert.deepStrictEqual(createProxyAgent.mock.calls[0].arguments, [north.connectorConfiguration.settings.proxy, certificateService]);
    assert.strictEqual(kustoClient.axiosInstance.defaults.httpsAgent, undefined);
    assert.strictEqual(ingestResourceManagerKustoClient.axiosInstance.defaults.httpsAgent, undefined);
    for (const call of logger.info.mock.calls) {
      assert.ok(!(call.arguments[0] as string).toLowerCase().includes('proxy'));
    }
  });

  it('should build and apply a proxy agent on both clients, logging only the host, when the proxy is used', async () => {
    prepareConnection({ ...managedIdentity, ...proxyWithCredentials });

    assert.deepStrictEqual(createProxyAgent.mock.calls[0].arguments, [proxyWithCredentials.proxy, certificateService]);
    const agent = proxyAgent;
    assert.strictEqual(kustoClient.axiosInstance.defaults.httpsAgent, agent);
    assert.strictEqual(kustoClient.axiosInstance.defaults.proxy, false);
    assert.strictEqual(ingestResourceManagerKustoClient.axiosInstance.defaults.httpsAgent, agent);
    assert.strictEqual(ingestResourceManagerKustoClient.axiosInstance.defaults.proxy, false);

    const proxyLog = logger.info.mock.calls.find(call => (call.arguments[0] as string).toLowerCase().includes('proxy'));
    assert.ok(proxyLog !== undefined);
    const message = proxyLog.arguments[0] as string;
    assert.ok(message.includes('myproxy:8080'));
    assert.ok(!message.includes('proxySecret'));
    assert.ok(!message.includes('proxyUser'));
  });

  it('should properly test connection', async () => {
    const prepareConnectionMock = mock.method(north, 'prepareConnection', async () => undefined);
    north['kustoClient'] = kustoClient;
    const testResult = await north.testConnection();
    assert.strictEqual(prepareConnectionMock.mock.calls.length, 1);
    assert.strictEqual(kustoClient.executeMgmt.mock.calls.length, 1);
    assert.deepStrictEqual(kustoClient.executeMgmt.mock.calls[0].arguments, ['mydatabase', ".show table ['mytable'] cslschema"]);
    assert.deepStrictEqual(testResult, {
      items: [
        { key: 'Cluster', value: 'https://mycluster.westeurope.kusto.windows.net' },
        { key: 'Database', value: 'mydatabase' },
        { key: 'Table', value: 'mytable' },
        { key: 'Data format', value: 'csv' }
      ]
    });
    // both clients are closed at the end of testConnection, on the success path
    assert.strictEqual(kustoClient.close.mock.calls.length, 1);
    assert.strictEqual(north['kustoClient'], null);
    assert.strictEqual(north['ingestClient'], null);
  });

  it('should build the bracket-quoted mgmt command for a table name containing hyphens', async () => {
    createNorth({ table: 'raw-events' });
    mock.method(north, 'prepareConnection', async () => undefined);
    north['kustoClient'] = kustoClient;
    await north.testConnection();
    assert.deepStrictEqual(kustoClient.executeMgmt.mock.calls[0].arguments, ['mydatabase', ".show table ['raw-events'] cslschema"]);
  });

  it('should properly fail testing connection when executeMgmt rejects', async () => {
    mock.method(north, 'prepareConnection', async () => undefined);
    const adHocKustoClient = createKustoClient({
      executeMgmt: async () => {
        throw new Error('connection error');
      }
    });
    north['kustoClient'] = adHocKustoClient;
    await assert.rejects(north.testConnection(), new Error('Error testing Azure Data Explorer connection: connection error'));
    // both clients are closed even when the mgmt command fails
    assert.strictEqual(adHocKustoClient.close.mock.calls.length, 1);
    assert.strictEqual(north['kustoClient'], null);
    assert.strictEqual(north['ingestClient'], null);
  });

  it('should reject testing connection with invalid table name without connecting', async () => {
    createNorth({ table: 'bad name; .drop table' });
    const prepareConnectionMock = mock.method(north, 'prepareConnection', async () => undefined);
    await assert.rejects(north.testConnection(), new Error('Invalid table name "bad name; .drop table"'));
    assert.strictEqual(prepareConnectionMock.mock.calls.length, 0);
    assert.strictEqual(kustoClient.executeMgmt.mock.calls.length, 0);
  });

  it('should properly handle content', async () => {
    north['ingestClient'] = ingestClient;
    await north.handleContent(fileStream, cacheMetadata);
    assert.strictEqual(ingestClient.ingestFromFile.mock.calls.length, 1);
    assert.strictEqual(ingestClient.ingestFromFile.mock.calls[0].arguments[0], '/cache/content/file.csv');
    assertContains(ingestClient.ingestFromFile.mock.calls[0].arguments[1], { database: 'mydatabase', table: 'mytable', format: 'csv' });
  });

  it('should tell when the certificate OIBus authenticates with has expired, whatever the error of the client', async () => {
    const explanation = 'The certificate "Azure" that OIBus presents expired on 2020-01-01T00:00:00.000Z: renew it';
    north['connector'].settings = {
      ...north['connector'].settings,
      authentication: 'aad-app-certificate',
      certificateId: 'azureId'
    };
    certificateService.getKeyPair.mock.mockImplementation(() => toKeyPair(testData.certificates.list[0]));
    certificateService.list.mock.mockImplementation(() => [
      { ...testData.certificates.list[0], id: 'azureId', name: 'Azure', expiry: '2020-01-01T00:00:00.000Z' }
    ]);
    ingestClient.ingestFromFile.mock.mockImplementation(async () => {
      throw new Error('Failed to upload to blob.');
    });
    north['ingestClient'] = ingestClient;
    await assert.rejects(north.handleContent(fileStream, cacheMetadata), { message: `Failed to upload to blob. ${explanation}` });

    kustoClient.executeMgmt.mock.mockImplementation(async () => {
      throw new Error('Failed to get cloud info');
    });
    await assert.rejects(north.testConnection(), {
      message: `Error testing Azure Data Explorer connection: Failed to get cloud info. ${explanation}`
    });
  });

  it('should keep a content which could not be queued, unless its file can never be sent', async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-adx-'));
    try {
      const [file, emptyFile] = [path.join(folder, 'file.csv'), path.join(folder, 'empty.csv')];
      await fs.writeFile(file, 'a,b');
      await fs.writeFile(emptyFile, '');
      ingestClient.ingestFromFile.mock.mockImplementation(async () => {
        throw new Error('AADSTS700027: the certificate has expired');
      });
      north['ingestClient'] = ingestClient;

      for (const [filePath, forceRetry] of [
        [file, true],
        [emptyFile, false],
        [path.join(folder, 'missing.csv'), false]
      ] as const) {
        const stream: ReadStream = Object.assign(Object.create(ReadStream.prototype) as ReadStream, { path: filePath });
        await assert.rejects(north.handleContent(stream, cacheMetadata), {
          message: 'AADSTS700027: the certificate has expired',
          forceRetry
        });
      }
    } finally {
      await fs.rm(folder, { recursive: true, force: true });
    }
  });

  it('should refuse a content that is not a file', async () => {
    north['ingestClient'] = ingestClient;
    await assert.rejects(north.handleContent(Readable.from(['[]']), cacheMetadata), new Error('Azure Data Explorer ingests files only'));
    assert.strictEqual(ingestClient.ingestFromFile.mock.calls.length, 0);
  });

  it('should build ingestion properties without a mapping', () => {
    const properties = north['buildIngestionProperties']();
    assert.strictEqual(properties.database, 'mydatabase');
    assert.strictEqual(properties.table, 'mytable');
    assert.strictEqual(properties.format, 'csv');
    assert.strictEqual('ingestionMappingReference' in properties, false);
    assert.strictEqual('ingestionMappingKind' in properties, false);
  });

  it('should build ingestion properties with a mapping for each data format', () => {
    const cases: Array<{ dataFormat: 'csv' | 'json' | 'multijson'; expectedKind: string }> = [
      { dataFormat: 'csv', expectedKind: 'Csv' },
      { dataFormat: 'json', expectedKind: 'Json' },
      { dataFormat: 'multijson', expectedKind: 'Json' }
    ];
    for (const { dataFormat, expectedKind } of cases) {
      createNorth({ dataFormat, ingestionMappingName: 'myMapping' });
      const properties = north['buildIngestionProperties']();
      assert.strictEqual(properties.ingestionMappingReference, 'myMapping');
      assert.strictEqual(properties.ingestionMappingKind, expectedKind);
    }
  });

  it('should propagate errors from handleContent', async () => {
    north['ingestClient'] = createMock<IngestClient>({
      ingestFromFile: async () => {
        throw new Error('ingest error');
      }
    });
    await assert.rejects(north.handleContent(fileStream, cacheMetadata), new Error('ingest error'));
  });

  it('should properly disconnect and close both clients', async () => {
    north['ingestClient'] = ingestClient;
    north['kustoClient'] = kustoClient;
    await north.disconnect();
    assert.strictEqual(ingestClient.close.mock.calls.length, 1);
    assert.strictEqual(kustoClient.close.mock.calls.length, 1);
    assert.strictEqual(north['ingestClient'], null);
    assert.strictEqual(north['kustoClient'], null);
  });

  it('should resolve disconnect even when close throws', async () => {
    north['ingestClient'] = createMock<IngestClient>({
      close: () => {
        throw new Error('ingest close error');
      }
    });
    north['kustoClient'] = createKustoClient({
      close: () => {
        throw new Error('kusto close error');
      }
    });
    await north.disconnect();
    assert.strictEqual(north['ingestClient'], null);
    assert.strictEqual(north['kustoClient'], null);
    assert.ok(logger.error.mock.calls.some(call => (call.arguments[0] as string).includes('ingest close error')));
    assert.ok(logger.error.mock.calls.some(call => (call.arguments[0] as string).includes('kusto close error')));
  });
});
