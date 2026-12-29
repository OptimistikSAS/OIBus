import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import type { ReadStream } from 'node:fs';
import https from 'node:https';
import { afterEach, before, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { BlobServiceClient, BlockBlobClient, ContainerClient } from '@azure/storage-blob';
import type { DataLakeFileClient, DataLakeFileSystemClient, DataLakeServiceClient } from '@azure/storage-file-datalake';
import type { HttpsProxyAgent } from 'https-proxy-agent';

import type { NorthAzureBlobSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type { OIBusError } from '../../model/engine.model';
import type CertificateService from '../../service/certificate.service';
import type * as ProxyUtils from '../../service/proxy.utils';
import type * as Utils from '../../service/utils';
import { setValidityError, type TlsTrust } from '../../service/utils-tls';
import { createCacheServiceMock } from '../../tests/__mocks__/service/cache/cache-service.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { createTestCertificate } from '../../tests/utils/certificate-utils';
import testData from '../../tests/utils/test-data';
import { buildNorthEntity, createMock, type Mocked, mockModule, reloadModule } from '../../tests/utils/test-utils';
import type NorthAzureBlobClass from './north-azure-blob';

const nodeRequire = require;

// The stream is only handed to the (mocked) Azure clients
const readStream = {} as ReadStream;
const metadata = (contentSize: number): CacheMetadata => ({
  contentFile: 'file.csv',
  contentSize,
  numberOfElement: 0,
  createdAt: '',
  contentType: 'file'
});

const buildSettings = (settings: Partial<NorthAzureBlobSettings> = {}): NorthAzureBlobSettings => ({
  useCustomUrl: false,
  useADLS: false,
  account: 'account',
  container: 'container',
  path: '',
  authentication: 'sas-token',
  sasToken: 'sas',
  accessKey: '',
  tenantId: '',
  clientId: '',
  clientSecret: '',
  proxy: { enabled: false },
  certificateValidation: 'standard',
  trustedCertificateId: null,
  ...settings
});

type ConstructorMock = Mock<(...args: Array<unknown>) => object>;
// The Azure SDK classes are called with `new`: the mocks must be regular functions
const constructorMock = (): ConstructorMock =>
  mock.fn(function (..._args: Array<unknown>) {
    return {};
  });

describe('NorthAzureBlob', () => {
  let NorthAzureBlob: typeof NorthAzureBlobClass;
  let north: NorthAzureBlobClass;
  let logger: PinoLogger;

  let BlobServiceClientMock: ConstructorMock;
  let StorageSharedKeyCredentialMock: ConstructorMock;
  let DataLakeServiceClientMock: ConstructorMock;
  let DataLakeStorageSharedKeyCredentialMock: ConstructorMock;
  let ClientSecretCredentialMock: ConstructorMock;
  let DefaultAzureCredentialMock: ConstructorMock;

  const azureStorageBlobExports: Record<string, unknown> = {};
  const azureStorageFileDatalakeExports: Record<string, unknown> = {};
  const azureIdentityExports: Record<string, unknown> = {};
  const utilsExports: typeof Utils = { ...nodeRequire('../../service/utils') };
  const proxyUtilsExports: typeof ProxyUtils = { ...nodeRequire('../../service/proxy.utils') };
  let certificateService: Mocked<CertificateService>;
  let createProxyAgent: Mock<typeof ProxyUtils.createProxyAgent>;
  const proxyAgent = {} as HttpsProxyAgent<string>;
  // The TLS options of the storage endpoint, as the trust of the connector gives them
  const serverTls: TlsTrust = { checkServerIdentity: () => undefined };

  const createNorth = (settings: Partial<NorthAzureBlobSettings> = {}) => {
    north = new NorthAzureBlob(
      buildNorthEntity<NorthAzureBlobSettings>('azure-blob', buildSettings(settings)),
      createCacheServiceMock(),
      certificateService
    );
    mock.method(north['tlsServerTrust'], 'tls', () => serverTls);
  };

  before(() => {
    mockModule(nodeRequire, '@azure/storage-blob', azureStorageBlobExports);
    mockModule(nodeRequire, '@azure/storage-file-datalake', azureStorageFileDatalakeExports);
    mockModule(nodeRequire, '@azure/identity', azureIdentityExports);
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, '../../service/proxy.utils', proxyUtilsExports);
    mockModule(nodeRequire, '../../service/encryption.service', {
      __esModule: true,
      encryptionService: { decryptText: (text: string) => text }
    });
    // No transformation here: don't pay for loading every transformer
    mockModule(nodeRequire, '../../service/transformer.service', {});
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: () => logger },
      default: class {}
    });

    NorthAzureBlob = reloadModule<{ default: typeof NorthAzureBlobClass }>(nodeRequire, './north-azure-blob').default;
  });

  beforeEach(() => {
    logger = new PinoLogger();
    certificateService = createMock<CertificateService>();
    createProxyAgent = mock.fn<typeof ProxyUtils.createProxyAgent>(proxy => (proxy?.enabled ? proxyAgent : undefined));
    Object.assign(proxyUtilsExports, { createProxyAgent });
    BlobServiceClientMock = constructorMock();
    StorageSharedKeyCredentialMock = constructorMock();
    DataLakeServiceClientMock = constructorMock();
    DataLakeStorageSharedKeyCredentialMock = constructorMock();
    ClientSecretCredentialMock = constructorMock();
    DefaultAzureCredentialMock = constructorMock();
    Object.assign(azureStorageBlobExports, {
      BlobServiceClient: BlobServiceClientMock,
      StorageSharedKeyCredential: StorageSharedKeyCredentialMock
    });
    Object.assign(azureStorageFileDatalakeExports, {
      DataLakeServiceClient: DataLakeServiceClientMock,
      StorageSharedKeyCredential: DataLakeStorageSharedKeyCredentialMock
    });
    Object.assign(azureIdentityExports, {
      ClientSecretCredential: ClientSecretCredentialMock,
      DefaultAzureCredential: DefaultAzureCredentialMock
    });
    // start() waits for runMinDelay before checking the cache
    Object.assign(utilsExports, { delay: async () => undefined });
    mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });

    createNorth();
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  /** Gives the connector a Blob Storage client whose containers return this block blob client */
  const setBlobClient = (blockBlobClient: Mocked<BlockBlobClient>) => {
    const containerClient = createMock<ContainerClient>({ getBlockBlobClient: () => blockBlobClient });
    const blobClient = createMock<BlobServiceClient>({ getContainerClient: () => containerClient });
    north['blobClient'] = blobClient;
    return blobClient;
  };

  /** Gives the connector a Data Lake client whose file systems return this file client */
  const setDataLakeClient = (fileClient: Mocked<DataLakeFileClient>) => {
    const fileSystemClient = createMock<DataLakeFileSystemClient>({ getFileClient: () => fileClient });
    const dataLakeClient = createMock<DataLakeServiceClient>({ getFileSystemClient: () => fileSystemClient });
    north['dataLakeClient'] = dataLakeClient;
    return { dataLakeClient, fileSystemClient };
  };

  const assertConnectingLog = (storage: string, settings: NorthAzureBlobSettings) => {
    assert.ok(
      (logger.info.mock.calls[0].arguments[0] as string).includes(
        `Connecting to ${storage} for the account ${settings.account} and the container ${settings.container} using ${settings.authentication} authentication`
      )
    );
  };

  it('should retrieve supported types', () => {
    assert.deepStrictEqual(north.supportedTypes(), ['file']);
  });

  it('should properly start', async () => {
    const prepareConnectionMock = mock.method(north, 'prepareConnection', async () => undefined);
    await north.start();
    assert.strictEqual(prepareConnectionMock.mock.calls.length, 1);
    assert.deepStrictEqual(prepareConnectionMock.mock.calls[0].arguments, [north.connectorConfiguration.settings]);
  });

  it('should properly test connection with Azure Blob Storage', async () => {
    const prepareConnectionMock = mock.method(north, 'prepareConnection', async () => undefined);
    const fileClient = createMock<BlockBlobClient>({
      exists: async () => true,
      deleteIfExists: async () => {
        throw new Error('delete error');
      }
    });
    const blobServiceClient = setBlobClient(fileClient);
    const testResult = await north.testConnection();
    assert.strictEqual(prepareConnectionMock.mock.calls.length, 1);
    assert.deepStrictEqual(prepareConnectionMock.mock.calls[0].arguments, [north.connectorConfiguration.settings]);
    assert.strictEqual(blobServiceClient.getContainerClient.mock.calls.length, 1);
    assert.deepStrictEqual(blobServiceClient.getContainerClient.mock.calls[0].arguments, [north.connectorConfiguration.settings.container]);
    assert.strictEqual(fileClient.upload.mock.calls.length, 1);
    assert.strictEqual(fileClient.exists.mock.calls.length, 1);
    assert.strictEqual(fileClient.deleteIfExists.mock.calls.length, 1);
    assert.strictEqual(logger.error.mock.calls.length, 1);
    assert.ok((logger.error.mock.calls[0].arguments[0] as string).includes('Could not delete file "oibus-azure-test.txt": delete error'));
    assert.deepStrictEqual(testResult, {
      items: [
        { key: 'Account', value: north.connectorConfiguration.settings.account },
        { key: 'Container', value: north.connectorConfiguration.settings.container },
        { key: 'Storage Type', value: 'Azure Blob Storage' }
      ]
    });
  });

  it('should properly test connection with Azure Blob Storage and successful delete', async () => {
    const prepareConnectionMock = mock.method(north, 'prepareConnection', async () => undefined);
    const fileClient = createMock<BlockBlobClient>({ exists: async () => true });
    setBlobClient(fileClient);
    const testResult = await north.testConnection();
    assert.strictEqual(prepareConnectionMock.mock.calls.length, 1);
    assert.strictEqual(fileClient.deleteIfExists.mock.calls.length, 1);
    assert.strictEqual(logger.error.mock.calls.length, 0);
    assert.deepStrictEqual(testResult, {
      items: [
        { key: 'Account', value: north.connectorConfiguration.settings.account },
        { key: 'Container', value: north.connectorConfiguration.settings.container },
        { key: 'Storage Type', value: 'Azure Blob Storage' }
      ]
    });
  });

  it('should properly test connection with Azure Data Lake Storage', async () => {
    createNorth({ useADLS: true, path: 'oibus' });
    const settings = north.connectorConfiguration.settings;
    const prepareConnectionMock = mock.method(north, 'prepareConnection', async () => undefined);
    const fileClient = createMock<DataLakeFileClient>({
      delete: async () => {
        throw new Error('delete error');
      }
    });
    const { dataLakeClient, fileSystemClient } = setDataLakeClient(fileClient);
    await north.testConnection();
    assert.strictEqual(prepareConnectionMock.mock.calls.length, 1);
    assert.deepStrictEqual(prepareConnectionMock.mock.calls[0].arguments, [settings]);
    assert.strictEqual(dataLakeClient.getFileSystemClient.mock.calls.length, 1);
    assert.deepStrictEqual(dataLakeClient.getFileSystemClient.mock.calls[0].arguments, [settings.container]);
    assert.strictEqual(fileSystemClient.getFileClient.mock.calls.length, 1);
    assert.deepStrictEqual(fileSystemClient.getFileClient.mock.calls[0].arguments, ['oibus/oibus-azure-test.txt']);
    assert.strictEqual(fileClient.createIfNotExists.mock.calls.length, 1);
    // sent to the blob endpoint of the account, not the dfs one whose certificate is validated
    assert.strictEqual(fileClient.exists.mock.calls.length, 0);
    assert.strictEqual(fileClient.delete.mock.calls.length, 1);
    assert.ok(
      (logger.error.mock.calls[0].arguments[0] as string).includes('Could not delete file "oibus/oibus-azure-test.txt": delete error')
    );
  });

  it('should properly test connection with Azure Data Lake Storage success and undefined account', async () => {
    createNorth({ useADLS: true, account: undefined, container: 'mycontainer', authentication: 'external', sasToken: '' });
    mock.method(north, 'prepareConnection', async () => undefined);
    setDataLakeClient(createMock<DataLakeFileClient>({ exists: async () => true }));

    const testResult = await north.testConnection();

    assert.deepStrictEqual(testResult, {
      items: [
        { key: 'Account', value: '' },
        { key: 'Container', value: 'mycontainer' },
        { key: 'Storage Type', value: 'Azure Data Lake Storage' }
      ]
    });
  });

  it('should properly prepare Azure Blob Storage connection without proxy and standard url', async () => {
    const settings = buildSettings({ sasToken: 'my token' });
    north.prepareConnection(settings);
    assertConnectingLog('Azure Blob Storage', settings);
    assert.deepStrictEqual(createProxyAgent.mock.calls[0].arguments, [settings.proxy, certificateService, 'https', serverTls]);
    assert.strictEqual(BlobServiceClientMock.mock.calls.length, 1);
    assert.deepStrictEqual(
      BlobServiceClientMock.mock.calls[0].arguments[0],
      `https://${settings.account}.blob.core.windows.net?${settings.sasToken}`
    );
  });

  it('should properly prepare Azure Data Lake Storage connection with proxy and custom url', async () => {
    const settings = buildSettings({
      useCustomUrl: true,
      useADLS: true,
      customUrl: 'https://custom-url',
      sasToken: 'my token',
      proxy: {
        enabled: true,
        url: 'http://localhost:8080',
        username: '',
        password: '',
        certificateValidation: 'standard',
        trustedCertificateId: null
      }
    });
    north.prepareConnection(settings);
    assertConnectingLog('Azure Data Lake Storage', settings);
    assert.deepStrictEqual(createProxyAgent.mock.calls[0].arguments, [settings.proxy, certificateService, 'https', serverTls]);
    assert.strictEqual(DataLakeServiceClientMock.mock.calls.length, 1);
    assert.deepStrictEqual(DataLakeServiceClientMock.mock.calls[0].arguments[0], `${settings.customUrl}?${settings.sasToken}`);
    assert.deepStrictEqual(DataLakeServiceClientMock.mock.calls[0].arguments[2], { agent: proxyAgent });
  });

  it('should forward the requests to an http:// custom url through the proxy, without tunnel', async () => {
    const settings = buildSettings({
      useCustomUrl: true,
      customUrl: 'HTTP://azurite:10000/account',
      sasToken: 'my token',
      proxy: { enabled: true, url: 'http://localhost:8080' }
    });
    north.prepareConnection(settings);
    assert.deepStrictEqual(createProxyAgent.mock.calls[0].arguments, [settings.proxy, certificateService, 'http', null]);
    assert.deepStrictEqual(BlobServiceClientMock.mock.calls[0].arguments[2], { agent: proxyAgent });
  });

  it('should properly prepare Azure Data Lake Storage connection with proxy, standard url and access token', async () => {
    const settings = buildSettings({
      useADLS: true,
      customUrl: 'custom-url',
      authentication: 'access-key',
      sasToken: '',
      accessKey: 'my access key',
      proxy: {
        enabled: true,
        url: 'http://localhost:8080',
        username: 'username',
        password: 'password',
        certificateValidation: 'standard',
        trustedCertificateId: null
      }
    });
    north.prepareConnection(settings);
    assertConnectingLog('Azure Data Lake Storage', settings);
    assert.deepStrictEqual(createProxyAgent.mock.calls[0].arguments, [settings.proxy, certificateService, 'https', serverTls]);
    assert.strictEqual(DataLakeStorageSharedKeyCredentialMock.mock.calls.length, 1);
    assert.deepStrictEqual(DataLakeStorageSharedKeyCredentialMock.mock.calls[0].arguments, [settings.account, settings.accessKey]);
    assert.strictEqual(DataLakeServiceClientMock.mock.calls.length, 1);
    assert.deepStrictEqual(DataLakeServiceClientMock.mock.calls[0].arguments[0], `https://${settings.account}.dfs.core.windows.net`);
    assert.deepStrictEqual(DataLakeServiceClientMock.mock.calls[0].arguments[2], { agent: proxyAgent });
  });

  it('should properly prepare Azure Blob Storage connection without proxy, custom url and access token', async () => {
    const settings = buildSettings({
      useCustomUrl: true,
      customUrl: 'https://custom-url',
      authentication: 'access-key',
      sasToken: '',
      accessKey: 'my access key'
    });
    north.prepareConnection(settings);
    assertConnectingLog('Azure Blob Storage', settings);
    assert.deepStrictEqual(createProxyAgent.mock.calls[0].arguments, [settings.proxy, certificateService, 'https', serverTls]);
    assert.strictEqual(StorageSharedKeyCredentialMock.mock.calls.length, 1);
    assert.deepStrictEqual(StorageSharedKeyCredentialMock.mock.calls[0].arguments, [settings.account, settings.accessKey]);
    assert.strictEqual(BlobServiceClientMock.mock.calls.length, 1);
    assert.deepStrictEqual(BlobServiceClientMock.mock.calls[0].arguments[0], `https://custom-url`);
  });

  // The form does not give the account with a custom url
  for (const [customUrl, account] of [
    ['https://myaccount.blob.core.windows.net', 'myaccount'],
    ['https://myaccount-secondary.blob.core.windows.net/', 'myaccount'],
    ['https://myaccount.privatelink.blob.core.windows.net', 'myaccount'],
    ['https://myaccount.dfs.core.usgovcloudapi.net', 'myaccount'],
    ['http://azurite:10000/devstoreaccount1', 'devstoreaccount1'],
    ['https://storage.example.com/myaccount/', 'myaccount']
  ]) {
    for (const useADLS of [false, true]) {
      it(`should sign with the account of the custom url ${customUrl} (${useADLS ? 'Data Lake' : 'Blob'} Storage)`, () => {
        north.prepareConnection(
          buildSettings({
            useADLS,
            useCustomUrl: true,
            account: undefined,
            customUrl,
            authentication: 'access-key',
            accessKey: 'my access key'
          })
        );

        const credentialMock = useADLS ? DataLakeStorageSharedKeyCredentialMock : StorageSharedKeyCredentialMock;
        assert.deepStrictEqual(credentialMock.mock.calls[0].arguments, [account, 'my access key']);
      });
    }
  }

  it('should tell that the account is missing from the custom url, when testing the connection and when sending a file', async () => {
    createNorth({
      useCustomUrl: true,
      account: undefined,
      customUrl: 'https://storage.example.com',
      authentication: 'access-key',
      accessKey: 'my access key'
    });
    const expected = {
      message:
        'The access key needs the name of the storage account, which the custom URL "https://storage.example.com" does not contain: ' +
        'use a URL such as "https://account.blob.core.windows.net" or "https://host/account"',
      // Every content would fail: they wait in the cache for the settings to be fixed
      forceRetry: true
    };

    await assert.rejects(north.testConnection(), expected);
    await assert.rejects(north.handleContent(readStream, metadata(666)), expected);
    assert.strictEqual(BlobServiceClientMock.mock.calls.length, 0);
  });

  for (const useADLS of [false, true]) {
    it(`should not send files to the previous storage once new settings are refused (${useADLS ? 'Data Lake' : 'Blob'} Storage)`, async () => {
      createNorth({ useADLS, authentication: 'access-key', accessKey: 'my access key' });
      await north.start();
      // The engine starts the same instance again with the new settings
      north.connectorConfiguration = buildNorthEntity<NorthAzureBlobSettings>(
        'azure-blob',
        buildSettings({
          useADLS,
          useCustomUrl: true,
          account: undefined,
          customUrl: 'https://storage.example.com',
          authentication: 'access-key',
          accessKey: 'my access key'
        })
      );
      await assert.rejects(north.start(), /The access key needs the name of the storage account/);

      await assert.rejects(north.handleContent(readStream, metadata(666)), /The access key needs the name of the storage account/);
    });
  }

  const aadSettings: Partial<NorthAzureBlobSettings> = {
    customUrl: 'custom-url',
    authentication: 'aad',
    sasToken: '',
    tenantId: 'tenantId',
    clientId: 'clientId',
    clientSecret: 'secret'
  };

  it('should properly prepare Azure Blob Storage connection without proxy, standard url and aad', async () => {
    const settings = buildSettings(aadSettings);
    north.prepareConnection(settings);
    assertConnectingLog('Azure Blob Storage', settings);
    assert.deepStrictEqual(createProxyAgent.mock.calls[0].arguments, [settings.proxy, certificateService, 'https', serverTls]);
    assert.strictEqual(ClientSecretCredentialMock.mock.calls.length, 1);
    assert.deepStrictEqual(ClientSecretCredentialMock.mock.calls[0].arguments, [
      settings.tenantId,
      settings.clientId,
      settings.clientSecret
    ]);
    assert.strictEqual(BlobServiceClientMock.mock.calls.length, 1);
    assert.deepStrictEqual(BlobServiceClientMock.mock.calls[0].arguments[0], `https://${settings.account}.blob.core.windows.net`);
  });

  it('should properly prepare Azure Data Lake Storage connection without proxy, standard url and aad', async () => {
    const settings = buildSettings({ ...aadSettings, useADLS: true });
    north.prepareConnection(settings);
    assertConnectingLog('Azure Data Lake Storage', settings);
    assert.deepStrictEqual(createProxyAgent.mock.calls[0].arguments, [settings.proxy, certificateService, 'https', serverTls]);
    assert.strictEqual(ClientSecretCredentialMock.mock.calls.length, 1);
    assert.deepStrictEqual(ClientSecretCredentialMock.mock.calls[0].arguments, [
      settings.tenantId,
      settings.clientId,
      settings.clientSecret
    ]);
    assert.strictEqual(DataLakeServiceClientMock.mock.calls.length, 1);
    assert.deepStrictEqual(DataLakeServiceClientMock.mock.calls[0].arguments[0], `https://${settings.account}.dfs.core.windows.net`);
  });

  it('should properly prepare Azure Blob Storage connection without proxy, standard url and external', async () => {
    const settings = buildSettings({ customUrl: 'custom-url', authentication: 'external', sasToken: '' });
    north.prepareConnection(settings);
    assertConnectingLog('Azure Blob Storage', settings);
    assert.deepStrictEqual(createProxyAgent.mock.calls[0].arguments, [settings.proxy, certificateService, 'https', serverTls]);
    assert.strictEqual(DefaultAzureCredentialMock.mock.calls.length, 1);
    assert.strictEqual(BlobServiceClientMock.mock.calls.length, 1);
    assert.deepStrictEqual(BlobServiceClientMock.mock.calls[0].arguments[0], `https://${settings.account}.blob.core.windows.net`);
  });

  it('should properly prepare Azure Data Lake Storage connection without proxy, standard url and external', async () => {
    const settings = buildSettings({ useADLS: true, customUrl: 'custom-url', authentication: 'external', sasToken: '' });
    north.prepareConnection(settings);
    assertConnectingLog('Azure Data Lake Storage', settings);
    assert.deepStrictEqual(createProxyAgent.mock.calls[0].arguments, [settings.proxy, certificateService, 'https', serverTls]);
    assert.strictEqual(DefaultAzureCredentialMock.mock.calls.length, 1);
    assert.strictEqual(DataLakeServiceClientMock.mock.calls.length, 1);
    assert.deepStrictEqual(DataLakeServiceClientMock.mock.calls[0].arguments[0], `https://${settings.account}.dfs.core.windows.net`);
  });

  it('should validate the certificate of an https:// storage endpoint without proxy, without TLS session resumption', () => {
    const settings = buildSettings({ useCustomUrl: true, customUrl: 'https://storage.example.com/account' });
    north.prepareConnection(settings);
    const { agent } = BlobServiceClientMock.mock.calls[0].arguments[2] as { agent: https.Agent };
    assert.ok(agent instanceof https.Agent);
    assert.strictEqual(agent.options.checkServerIdentity, serverTls.checkServerIdentity);
    assert.strictEqual(agent.options.maxCachedSessions, 0);
    // no connection kept open, on which the certificates revoked since would not be checked
    assert.notStrictEqual(agent.options.keepAlive, true);
  });

  it('should destroy the agent of the storage clients when they are replaced, and once stopped', async () => {
    const settings = buildSettings({ useCustomUrl: true, customUrl: 'https://storage.example.com/account' });
    north.prepareConnection(settings);
    const { agent: first } = BlobServiceClientMock.mock.calls[0].arguments[2] as { agent: https.Agent };
    const destroyFirst = mock.method(first, 'destroy');

    north.prepareConnection(settings);
    assert.strictEqual(destroyFirst.mock.calls.length, 1);

    const { agent: second } = BlobServiceClientMock.mock.calls[1].arguments[2] as { agent: https.Agent };
    const destroySecond = mock.method(second, 'destroy');
    await north.stop();
    assert.strictEqual(destroySecond.mock.calls.length, 1);
  });

  it('should connect to an http:// storage endpoint without proxy as is', () => {
    const settings = buildSettings({ useCustomUrl: true, customUrl: 'http://azurite:10000/account' });
    north.prepareConnection(settings);
    assert.deepStrictEqual(createProxyAgent.mock.calls[0].arguments, [settings.proxy, certificateService, 'http', null]);
    assert.deepStrictEqual(BlobServiceClientMock.mock.calls[0].arguments[2], {});
  });

  it('should read the certificate of the storage endpoint through the proxy, the custom url or the one of Azure', () => {
    const probeTarget = () => north['tlsServerTrust']['getProbeTarget']();
    assert.deepStrictEqual(probeTarget(), {
      url: 'https://account.blob.core.windows.net',
      defaultPort: 443,
      proxy: null,
      timeoutMs: 15_000
    });
    createNorth({ useADLS: true });
    assert.strictEqual(probeTarget()?.url, 'https://account.dfs.core.windows.net');
    createNorth({
      useCustomUrl: true,
      customUrl: 'HTTPS://storage.example.com:8443/account',
      proxy: { enabled: true, url: 'http://proxy:3128' }
    });
    assert.deepStrictEqual(probeTarget(), {
      url: 'HTTPS://storage.example.com:8443/account',
      defaultPort: 443,
      proxy: { url: 'http://proxy:3128', username: undefined, password: null, tls: null },
      timeoutMs: 15_000
    });
    createNorth({ useCustomUrl: true, customUrl: 'http://azurite:10000/account' });
    assert.strictEqual(probeTarget(), null);
  });

  it('should tell the identity of the storage endpoint and whether it is trusted', async () => {
    const identity = { type: 'x509', fingerprint: 'AB:CD' } as ServerIdentity;
    const retrieveServerIdentity = mock.method(north['tlsServerTrust'], 'retrieveServerIdentity', async () => identity);
    const status = mock.method(north['tlsServerTrust'], 'status', () => 'unknown' as const);
    assert.strictEqual(await north.retrieveServerIdentity(), identity);
    assert.strictEqual(north.getServerIdentityTrustStatus(identity), 'unknown');
    assert.strictEqual(retrieveServerIdentity.mock.calls.length, 1);
    assert.deepStrictEqual(status.mock.calls[0].arguments, [identity]);
  });

  it('should refuse a storage endpoint whose certificate does not validate, when testing and sending', async () => {
    const certificateError = Object.assign(new Error('unable to verify the first certificate'), {
      code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
    });
    const refuseIfNotTrusted = mock.method(north['tlsServerTrust'], 'refuseIfNotTrusted', async () => true);
    mock.method(north, 'isServerNotTrusted', () => true);
    mock.method(north, 'getPendingServerIdentity', () => ({ identity: { type: 'x509', fingerprint: 'AB:CD', details: {} } }));
    mock.method(north, 'prepareConnection', () => undefined);
    setBlobClient(
      createMock<BlockBlobClient>({
        upload: async () => {
          throw certificateError;
        }
      })
    );

    await assert.rejects(north.testConnection(), /which is not trusted: test the connection to review its identity and trust it/);
    await assert.rejects(north.handleContent(readStream, metadata(1)), /which is not trusted/);
    assert.deepStrictEqual(
      refuseIfNotTrusted.mock.calls.map(call => call.arguments[0]),
      [certificateError, certificateError]
    );
  });

  it('should keep the content when the authority trusted has expired, until it is renewed', async () => {
    const certificateError = Object.assign(new Error('certificate has expired'), { code: 'CERT_HAS_EXPIRED' });
    const { certificate } = await createTestCertificate('Test CA', {
      ca: true,
      notBefore: new Date(Date.now() - 2 * 86_400_000),
      notAfter: new Date(Date.now() - 86_400_000)
    });
    mock.method(north['tlsServerTrust'], 'refuseIfNotTrusted', async (error: unknown) => {
      setValidityError(error, { role: 'trusted', certificate: new X509Certificate(certificate) });
      return true;
    });
    setBlobClient(
      createMock<BlockBlobClient>({
        upload: async () => {
          throw certificateError;
        }
      })
    );

    await assert.rejects(north.handleContent(readStream, metadata(1)), (error: OIBusError) => {
      assert.match(error.message, /^The trusted certification authority \(CN=Test CA\) expired on /);
      return error.forceRetry;
    });
  });

  it('should keep the errors not due to the certificate of the storage endpoint', async () => {
    const error = new Error('container not found');
    mock.method(north['tlsServerTrust'], 'refuseIfNotTrusted', async () => false);
    setBlobClient(
      createMock<BlockBlobClient>({
        upload: async () => {
          throw error;
        }
      })
    );
    await assert.rejects(north.handleContent(readStream, metadata(1)), error);
  });

  it('should properly handle content with Azure Blob Storage', async () => {
    const fileClient = createMock<BlockBlobClient>({ upload: async () => ({ requestId: 'requestId1' }) });
    const blobServiceClient = setBlobClient(fileClient);
    await north.handleContent(readStream, metadata(123));
    assert.strictEqual(blobServiceClient.getContainerClient.mock.calls.length, 1);
    assert.deepStrictEqual(blobServiceClient.getContainerClient.mock.calls[0].arguments, [north.connectorConfiguration.settings.container]);
    assert.strictEqual(fileClient.upload.mock.calls.length, 1);
    assert.deepStrictEqual(fileClient.upload.mock.calls[0].arguments, [readStream, 123]);
    assert.ok(logger.info.mock.calls.some(c => (c.arguments[0] as string).includes('requestId1')));
  });

  it('should properly handle content with Azure Data Lake Storage', async () => {
    createNorth({ useADLS: true, path: 'oibus' });
    const fileClient = createMock<DataLakeFileClient>({
      createIfNotExists: async () => ({ requestId: 'requestId1' }),
      flush: async () => ({ requestId: 'requestId2' })
    });
    const { dataLakeClient, fileSystemClient } = setDataLakeClient(fileClient);
    await north.handleContent(readStream, metadata(123));
    assert.strictEqual(dataLakeClient.getFileSystemClient.mock.calls.length, 1);
    assert.deepStrictEqual(dataLakeClient.getFileSystemClient.mock.calls[0].arguments, ['container']);
    assert.strictEqual(fileSystemClient.getFileClient.mock.calls.length, 1);
    assert.deepStrictEqual(fileSystemClient.getFileClient.mock.calls[0].arguments, ['oibus/file.csv']);
    assert.strictEqual(fileClient.createIfNotExists.mock.calls.length, 1);
    assert.strictEqual(fileClient.append.mock.calls.length, 1);
    assert.strictEqual(fileClient.flush.mock.calls.length, 1);
    assert.ok(logger.info.mock.calls.some(c => (c.arguments[0] as string).includes('requestId2')));
  });

  it('should properly handle content with Azure Data Lake Storage with empty content', async () => {
    createNorth({ useADLS: true });
    const fileClient = createMock<DataLakeFileClient>({ createIfNotExists: async () => ({ requestId: 'requestId1' }) });
    const { dataLakeClient, fileSystemClient } = setDataLakeClient(fileClient);
    await north.handleContent(readStream, metadata(0));
    assert.strictEqual(dataLakeClient.getFileSystemClient.mock.calls.length, 1);
    assert.deepStrictEqual(dataLakeClient.getFileSystemClient.mock.calls[0].arguments, ['container']);
    assert.strictEqual(fileSystemClient.getFileClient.mock.calls.length, 1);
    assert.deepStrictEqual(fileSystemClient.getFileClient.mock.calls[0].arguments, ['file.csv']);
    assert.strictEqual(fileClient.createIfNotExists.mock.calls.length, 1);
    assert.strictEqual(fileClient.append.mock.calls.length, 0);
    assert.strictEqual(fileClient.flush.mock.calls.length, 0);
    assert.ok(logger.info.mock.calls.some(c => (c.arguments[0] as string).includes('requestId1')));
  });
});
