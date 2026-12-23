import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import type { DateTimeType } from '../../../../../shared/model/common/types';

import { CONFIG_TRANSFER_FIXTURES_DIR } from '../../../../tests/config-transfer-fixtures/config-transfer-fixture';
import { createTestCertificate } from '../../../../tests/utils/certificate-utils';
import type { FileOutputSettings } from '../../../../transformers/file/file-output';
import { writeFile } from '../../../../transformers/file/file-output';
import { FIELD_OPERATIONS_SCHEMA } from '../../../field-process.utils';
import { convertDateTimeToInstant } from '../../../utils';
import type { JsonObject } from '../config-upgrade';
import {
  addFolderMaxSizes,
  buildRecordListToCsvOptions,
  COMPRESSED_FILE_OPTIONS,
  FILE_AS_IS_OPTIONS,
  getCertificationAuthorityFile,
  getMQTTClientCertificateFiles,
  keepsResolvedTransformer,
  readItemsWithTheirGroup,
  toAllowedAddresses,
  toCertificatePurposes,
  toCertificateValidation,
  toCsvDelimiter,
  toDatabaseSouthSettings,
  toFieldProcessOperations,
  toFileOutputTransformerOptions,
  toFileTransformerOptions,
  toLocalOleDbSettings,
  toMQTTClientCertificateSettings,
  toMSSQLCertificateValidation,
  toNewSqlItemSettings,
  toNoneResamplingItemSettings,
  toOIAnalyticsItemFileOptions,
  toProxySettings,
  toRecordListTransformerOptions,
  upgrade,
  usesRemoteAgent,
  withConnectionAndReadTimeouts,
  withoutOdbcAgentSettings,
  withoutOpcAgentSettings,
  withoutPiAgentSettings,
  withPiValueFilter,
  withPrefixAndSuffix,
  withTrustedServerEntry
} from './v4.0.0';

const fixtureConfig = (version: string): JsonObject =>
  JSON.parse(fs.readFileSync(path.join(CONFIG_TRANSFER_FIXTURES_DIR, version, 'export.json'), 'utf-8')).config;

const standardTransformers = (config: JsonObject, functionName: string): Array<JsonObject> =>
  (config.transformers as Array<JsonObject>).filter(
    transformer => transformer.type === 'standard' && (transformer.settings as JsonObject).functionName === functionName
  );

/** The options of record-list-to-csv and record-list-to-json, once replaced by record-list-to-file */
const csvFileOptions = {
  output: {
    fileType: 'csv',
    encoding: 'UTF_8',
    compression: false,
    header: true,
    delimiter: 'COMMA',
    newline: 'LF',
    quoteChar: 'NONE',
    escapeChar: 'DOUBLE_QUOTE',
    nullValue: ''
  },
  filename: '@CurrentDate.csv',
  keepOtherFields: true,
  fields: []
};
const jsonFileOptions = {
  output: { fileType: 'json', encoding: 'UTF_8', compression: false },
  filename: '@CurrentDate.json',
  keepOtherFields: true,
  fields: []
};

describe('4.0.0 config upgrade', () => {
  it('leaves a configuration already in the 4.0.0 shape untouched, as exported by a 4.0.0 pre-release, but the items of its groups and the MSSQL certificate validation', () => {
    const config = fixtureConfig('4.0.0');
    // 4.0.0-beta-0 exported whether the items of a group synced with it, and the "Trust server certificate" switch of MSSQL
    const expected = structuredClone(config);
    for (const south of expected.southConnectors as Array<JsonObject>) {
      readItemsWithTheirGroup(south.settings as JsonObject);
      if (south.type === 'mssql') {
        const settings = south.settings as JsonObject;
        settings.settings = toMSSQLCertificateValidation(settings.settings as JsonObject) as JsonObject;
      }
    }
    for (const historyQuery of expected.historyQueries as Array<JsonObject>) {
      const settings = historyQuery.settings as JsonObject;
      if (settings.southType === 'mssql') {
        settings.southSettings = toMSSQLCertificateValidation(settings.southSettings as JsonObject) as JsonObject;
      }
    }
    assert.ok(JSON.stringify(expected).includes('"certificateValidation":"none"'));

    assert.deepStrictEqual(upgrade.apply(structuredClone(config)), expected);
  });

  it('is safe to run twice', () => {
    const once = upgrade.apply(fixtureConfig('3.9.3'));

    assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
  });

  it('renames the any data type of the transformers file', () => {
    const config = fixtureConfig('3.9.3');

    upgrade.apply(config);

    const dataTypes = (config.transformers as Array<JsonObject>).flatMap(transformer => [
      (transformer.settings as JsonObject).inputType,
      (transformer.settings as JsonObject).outputType
    ]);
    assert.ok(dataTypes.includes('file'));
    assert.ok(!dataTypes.includes('any'));
  });

  it('adds the record-list-to-csv standard transformer once, replaced by record-list-to-file, and links to it', () => {
    const config = fixtureConfig('3.9.3');
    assert.deepStrictEqual(standardTransformers(config, 'record-list-to-csv'), []);

    upgrade.apply(config);

    const [recordListToCsv, ...others] = standardTransformers(config, 'record-list-to-file');
    assert.ok(recordListToCsv);
    assert.deepStrictEqual(others, []);
    assert.deepStrictEqual(recordListToCsv.settings, { functionName: 'record-list-to-file', inputType: 'record-list', outputType: 'file' });
    assert.strictEqual((recordListToCsv.manifest as JsonObject).key, 'options');
    const links = (config.northConnectors as Array<JsonObject>).flatMap(
      north => (north.settings as JsonObject).transformers as Array<JsonObject>
    );
    assert.ok(links.some(link => link.transformerId === recordListToCsv.oIBusInternalId));
  });

  it('reuses the record-list-to-csv standard transformer the configuration already describes', () => {
    const config = fixtureConfig('3.9.3');
    const existing: JsonObject = { ...standardTransformers(config, 'iso')[0], oIBusInternalId: 'existingId' };
    existing.settings = { ...(existing.settings as JsonObject), functionName: 'record-list-to-csv' };
    (config.transformers as Array<JsonObject>).push(existing);

    upgrade.apply(config);

    assert.deepStrictEqual(
      standardTransformers(config, 'record-list-to-file').map(transformer => transformer.oIBusInternalId),
      ['existingId']
    );
  });

  it('does not add the record-list-to-csv standard transformer when no link needs it', () => {
    const config = fixtureConfig('3.9.3');
    config.southConnectors = (config.southConnectors as Array<JsonObject>).filter(south => south.type !== 'mssql');
    config.historyQueries = [];
    // time-values-to-csv is replaced by record-list-to-csv
    config.transformers = (config.transformers as Array<JsonObject>).filter(
      transformer => (transformer.settings as JsonObject).functionName !== 'time-values-to-csv'
    );

    upgrade.apply(config);

    assert.deepStrictEqual(standardTransformers(config, 'record-list-to-csv'), []);
  });

  it('replaces the raw resampling of OPC UA and OPC items with none', () => {
    const config: JsonObject = {
      southConnectors: [
        {
          type: 'opcua',
          settings: { items: [{ settings: { nodeId: 'ns=1', mode: 'ha', haMode: { aggregate: 'average', resampling: 'raw' } } }] }
        },
        { type: 'opc', settings: { items: [{ settings: { nodeId: 'a', aggregate: 'count', resampling: 'raw' } }] } }
      ],
      historyQueries: [{ settings: { southType: 'opc', items: [{ settings: { nodeId: 'b', aggregate: 'count', resampling: 'raw' } }] } }]
    };

    upgrade.apply(config);

    assert.deepStrictEqual(
      (config.southConnectors as Array<JsonObject>).map(south => ((south.settings as JsonObject).items as Array<JsonObject>)[0].settings),
      [
        { nodeId: 'ns=1', mode: 'ha', haMode: { aggregate: 'average', resampling: 'none' } },
        { nodeId: 'a', aggregate: 'count', resampling: 'none' }
      ]
    );
    assert.deepStrictEqual(
      (((config.historyQueries as Array<JsonObject>)[0].settings as JsonObject).items as Array<JsonObject>)[0].settings,
      { nodeId: 'b', aggregate: 'count', resampling: 'none' }
    );
  });

  it('enables the content endpoints when a North transformer applies to the OIBus API, keeping an existing setting', () => {
    const engine = (webServer: JsonObject) => ({ settings: { webServer } });
    const north = (source: JsonObject) => ({ type: 'console', settings: { transformers: [{ transformerId: 't1', source, options: {} }] } });
    const used: JsonObject = { engine: engine({ port: 2223 }), northConnectors: [north({ type: 'oibus-api', dataSourceId: 'ds' })] };
    const unused: JsonObject = { engine: engine({ port: 2223 }), northConnectors: [north({ type: 'south', southId: 's1', items: [] })] };
    const kept: JsonObject = {
      engine: engine({ port: 2223, enableContentEndpoint: false }),
      northConnectors: [north({ type: 'oibus-api', dataSourceId: 'ds' })]
    };

    const contentEndpoint = (config: JsonObject) => {
      const webServer = ((upgrade.apply(config).engine as JsonObject).settings as JsonObject).webServer as JsonObject;
      assert.strictEqual(webServer.enableContentEndpoint, undefined);
      return (webServer.contentEndpoint as JsonObject).enabled;
    };
    assert.strictEqual(contentEndpoint(used), true);
    assert.strictEqual(contentEndpoint(unused), false);
    assert.strictEqual(contentEndpoint(kept), false);
  });

  it('replaces the IP filters by the allowed addresses of the web server, content endpoints and proxy server', () => {
    const config: JsonObject = {
      engine: { settings: { webServer: { port: 2223, enableContentEndpoint: true }, proxyServer: { enabled: false } } },
      ipFilters: [
        { oIBusInternalId: 'f1', settings: { address: '192.168.1.*', description: 'Plant' } },
        { oIBusInternalId: 'f2', settings: { address: '10.0.0.1', description: null } }
      ]
    };
    const expected = [
      { address: '192.168.1.0/24', description: 'Plant' },
      { address: '10.0.0.1', description: '' }
    ];

    const upgraded = upgrade.apply(config);

    const settings = (upgraded.engine as JsonObject).settings as JsonObject;
    assert.strictEqual(upgraded.ipFilters, undefined);
    assert.deepStrictEqual(settings.webServer, {
      port: 2223,
      allowedAddresses: expected,
      contentEndpoint: { enabled: true, allowedAddresses: expected, maxFileSize: 1024, maxContentSize: 20 }
    });
    assert.deepStrictEqual(settings.proxyServer, {
      enabled: false,
      https: { enabled: false, certificateId: null },
      allowedAddresses: expected
    });
  });

  it('adds the HTTPS settings of the proxy server and the validation of the upstream proxy, keeping the ones set', () => {
    const upgraded = upgrade.apply({
      engine: {
        settings: {
          proxyServer: { enabled: true, forward: { enabled: true, url: 'https://upstream' }, allowedAddresses: [] }
        }
      }
    });
    assert.deepStrictEqual(((upgraded.engine as JsonObject).settings as JsonObject).proxyServer, {
      enabled: true,
      https: { enabled: false, certificateId: null },
      forward: { enabled: true, url: 'https://upstream', certificateValidation: 'standard', trustedCertificateId: null },
      allowedAddresses: []
    });

    const https = { enabled: true, certificateId: 'certificate-id' };
    const forward = { enabled: true, url: 'https://upstream', certificateValidation: 'trusted', trustedCertificateId: 'trusted-id' };
    const kept = upgrade.apply({ engine: { settings: { proxyServer: { https, forward, allowedAddresses: [] } } } });
    assert.deepStrictEqual(((kept.engine as JsonObject).settings as JsonObject).proxyServer, { https, forward, allowedAddresses: [] });
  });

  it('validates the certificate of a Loki server with the standard validation, keeping the validation set', () => {
    const upgraded = upgrade.apply({ engine: { settings: { logger: { loki: { level: 'info', address: 'https://loki' } } } } });
    assert.deepStrictEqual((((upgraded.engine as JsonObject).settings as JsonObject).logger as JsonObject).loki, {
      level: 'info',
      address: 'https://loki',
      certificateValidation: 'standard',
      trustedCertificateId: null
    });

    const loki = { level: 'info', address: 'https://loki', certificateValidation: 'trusted', trustedCertificateId: 'trusted-id' };
    const kept = upgrade.apply({ engine: { settings: { logger: { loki: structuredClone(loki) } } } });
    assert.deepStrictEqual((((kept.engine as JsonObject).settings as JsonObject).logger as JsonObject).loki, loki);
  });

  it('keeps the syslog protocol, with the standard validation and no client certificate, keeping the TLS settings set', () => {
    const upgraded = upgrade.apply({ engine: { settings: { logger: { syslog: { level: 'info', host: 'syslog', protocol: 'tcp' } } } } });
    assert.deepStrictEqual((((upgraded.engine as JsonObject).settings as JsonObject).logger as JsonObject).syslog, {
      level: 'info',
      host: 'syslog',
      protocol: 'tcp',
      certificateValidation: 'standard',
      trustedCertificateId: null,
      clientCertificateId: null
    });

    const syslog = {
      level: 'info',
      host: 'syslog',
      protocol: 'tls',
      certificateValidation: 'trusted',
      trustedCertificateId: 'trusted-id',
      clientCertificateId: 'client-id'
    };
    const kept = upgrade.apply({ engine: { settings: { logger: { syslog: structuredClone(syslog) } } } });
    assert.deepStrictEqual((((kept.engine as JsonObject).settings as JsonObject).logger as JsonObject).syslog, syslog);
  });

  it('keeps the allowed addresses of a configuration exported by a 4.0.0 pre-release', () => {
    const webServer = { port: 2223, allowedAddresses: [], contentEndpoint: { enabled: false, allowedAddresses: [] } };
    const upgraded = upgrade.apply({
      engine: { settings: { webServer: structuredClone(webServer), proxyServer: { allowedAddresses: [] } } }
    });
    assert.deepStrictEqual(((upgraded.engine as JsonObject).settings as JsonObject).webServer, webServer);
  });

  describe('toAllowedAddresses', () => {
    const convert = (address: string, description: string | null = 'description') => toAllowedAddresses([{ address, description }]);

    it('should keep the IP addresses', () => {
      assert.deepStrictEqual(convert(' 192.168.1.10 '), [{ address: '192.168.1.10', description: 'description' }]);
      assert.deepStrictEqual(convert('2001:db8::1'), [{ address: '2001:db8::1', description: 'description' }]);
      assert.deepStrictEqual(convert('::ffff:192.168.1.10', null), [{ address: '192.168.1.10', description: '' }]);
    });

    it('should allow every address for a filter allowing every address', () => {
      for (const pattern of ['*', '*.*.*.*']) {
        assert.deepStrictEqual(convert(pattern), [
          { address: '0.0.0.0/0', description: 'description' },
          { address: '::/0', description: 'description' }
        ]);
      }
    });

    it('should convert the IPv4 patterns ending with wildcards to the range of their leading bytes', () => {
      assert.deepStrictEqual(convert('192.168.1.*'), [{ address: '192.168.1.0/24', description: 'description' }]);
      assert.deepStrictEqual(convert('192.168.*.*'), [{ address: '192.168.0.0/16', description: 'description' }]);
      assert.deepStrictEqual(convert('192.168.*'), [{ address: '192.168.0.0/16', description: 'description' }]);
      assert.deepStrictEqual(convert('10.*'), [{ address: '10.0.0.0/8', description: 'description' }]);
    });

    it('should widen the other IPv4 patterns to the range of their leading bytes, telling the pattern they come from', () => {
      assert.deepStrictEqual(convert('192.168.1*'), [
        { address: '192.168.0.0/16', description: 'description (converted from 192.168.1*)' }
      ]);
      assert.deepStrictEqual(convert('192.168.*.10', ''), [{ address: '192.168.0.0/16', description: 'converted from 192.168.*.10' }]);
      assert.deepStrictEqual(convert('10.0*.*'), [{ address: '10.0.0.0/8', description: 'description (converted from 10.0*.*)' }]);
    });

    it('should drop the patterns it cannot convert', () => {
      for (const pattern of [
        '*.168.1.1',
        '2001:db8::*',
        'fe80::1%eth0',
        '192.168.1.1/24',
        'localhost',
        '1.2.3.4.*',
        // patterns which never matched an address
        '192.168.01.*',
        '192.168.*.300',
        '192.168..*',
        '192.168.1.a*'
      ]) {
        assert.deepStrictEqual(convert(pattern), [], pattern);
      }
    });

    it('should not repeat an address', () => {
      assert.deepStrictEqual(
        toAllowedAddresses([
          { address: '192.168.1.*', description: 'first' },
          { address: '192.168.1.*', description: 'second' },
          { address: '*', description: 'all' },
          { address: '*.*.*.*', description: 'all again' }
        ]),
        [
          { address: '192.168.1.0/24', description: 'first' },
          { address: '0.0.0.0/0', description: 'all' },
          { address: '::/0', description: 'all' }
        ]
      );
    });
  });

  it('adds an empty description to the engine, keeping an existing one', () => {
    const description = (general: JsonObject) =>
      (((upgrade.apply({ engine: { settings: { general } } }).engine as JsonObject).settings as JsonObject).general as JsonObject)
        .description;
    assert.strictEqual(description({ name: 'OIBus' }), null);
    assert.strictEqual(description({ name: 'OIBus', description: 'Kept' }), 'Kept');
  });

  it('keeps the stored logs for a number of days by level instead of a number of logs, keeping an existing retention', () => {
    const database = (databaseSettings: JsonObject) =>
      (
        ((upgrade.apply({ engine: { settings: { logger: { database: databaseSettings } } } }).engine as JsonObject).settings as JsonObject)
          .logger as JsonObject
      ).database;
    assert.deepStrictEqual(database({ level: 'info', maxNumberOfLogs: 100_000 }), {
      level: 'info',
      retention: { error: 90, info: 30, debug: 7, trace: 1 }
    });
    const retention = { error: 10, info: 5, debug: 2, trace: 1 };
    assert.deepStrictEqual(database({ level: 'warn', retention }), { level: 'warn', retention });
  });

  it('keeps the plain FTP of the FTP souths, and the encryption they already have', () => {
    const config: JsonObject = {
      southConnectors: [
        { type: 'ftp', settings: { settings: { host: 'h' }, items: [] } },
        { type: 'ftp', settings: { settings: { host: 'h', encryption: 'explicit', certificateValidation: 'standard' }, items: [] } },
        { type: 'sftp', settings: { settings: { host: 'h' }, items: [] } }
      ]
    };

    upgrade.apply(config);

    const [plain, explicit, sftp] = (config.southConnectors as Array<JsonObject>).map(south => (south.settings as JsonObject).settings);
    assert.deepStrictEqual(plain, { host: 'h', encryption: 'none', certificateValidation: 'standard', trustedCertificateId: null });
    assert.deepStrictEqual(explicit, { host: 'h', encryption: 'explicit', certificateValidation: 'standard' });
    assert.strictEqual((sftp as JsonObject).encryption, undefined);
  });

  it('keeps the standard validation of the storage endpoint of the Azure Blob norths, and the validation they already have', () => {
    const azureBlob = (settings: JsonObject = {}) => ({ useCustomUrl: true, customUrl: 'https://storage', ...settings });
    const config: JsonObject = {
      northConnectors: [
        { type: 'azure-blob', settings: { settings: azureBlob(), caching: {}, transformers: [] } },
        {
          type: 'azure-blob',
          settings: { settings: azureBlob({ certificateValidation: 'trusted', trustedCertificateId: 'c' }), caching: {}, transformers: [] }
        },
        { type: 'aws-s3', settings: { settings: { bucket: 'b' }, caching: {}, transformers: [] } }
      ],
      historyQueries: [
        { settings: { southType: 'mqtt', northType: 'azure-blob', southSettings: {}, northSettings: azureBlob(), items: [] } }
      ]
    };

    upgrade.apply(config);

    const standard = { certificateValidation: 'standard', trustedCertificateId: null };
    const [plain, trusted, s3] = (config.northConnectors as Array<JsonObject>).map(north => (north.settings as JsonObject).settings);
    assert.deepStrictEqual(plain, azureBlob(standard));
    assert.deepStrictEqual(trusted, azureBlob({ certificateValidation: 'trusted', trustedCertificateId: 'c' }));
    assert.strictEqual((s3 as JsonObject).certificateValidation, undefined);
    const historyQuery = (config.historyQueries as Array<JsonObject>)[0].settings as JsonObject;
    assert.deepStrictEqual(historyQuery.northSettings, azureBlob(standard));
    assert.strictEqual((historyQuery.southSettings as JsonObject).certificateValidation, undefined);
  });

  it('adds an empty description to the south and history query items, keeping the existing ones', () => {
    const config: JsonObject = {
      southConnectors: [{ type: 'mqtt', settings: { items: [{ name: 'item1' }, { name: 'item2', description: 'Kept' }] } }],
      historyQueries: [{ settings: { southType: 'mqtt', items: [{ name: 'item3' }] } }]
    };

    upgrade.apply(config);

    const southItems = ((config.southConnectors as Array<JsonObject>)[0].settings as JsonObject).items as Array<JsonObject>;
    assert.deepStrictEqual(
      southItems.map(item => item.description),
      [null, 'Kept']
    );
    const historyItems = ((config.historyQueries as Array<JsonObject>)[0].settings as JsonObject).items as Array<JsonObject>;
    assert.strictEqual(historyItems[0].description, null);
  });

  it('adds the empty interval strategy of the history items and groups, keeping the existing ones', () => {
    const config: JsonObject = {
      southConnectors: [
        {
          type: 'influxdb',
          settings: {
            items: [{ name: 'item1' }, { name: 'item2', emptyIntervalStrategy: 'advance' }],
            groups: [{ historySettings: {} }]
          }
        },
        { type: 'mqtt', settings: { items: [{ name: 'item3' }], groups: [{ historySettings: {} }] } }
      ]
    };

    upgrade.apply(config);

    const [influxdb, mqtt] = (config.southConnectors as Array<JsonObject>).map(south => south.settings as JsonObject);
    assert.deepStrictEqual(
      (influxdb.items as Array<JsonObject>).map(item => item.emptyIntervalStrategy),
      ['keep', 'advance']
    );
    assert.strictEqual(((influxdb.groups as Array<JsonObject>)[0].historySettings as JsonObject).emptyIntervalStrategy, 'keep');
    assert.strictEqual((mqtt.items as Array<JsonObject>)[0].emptyIntervalStrategy, null);
    assert.strictEqual(((mqtt.groups as Array<JsonObject>)[0].historySettings as JsonObject).emptyIntervalStrategy, null);
  });

  it('gives the users the light theme they had, keeping one already set', () => {
    const config: JsonObject = {
      users: [{ settings: { login: 'admin' } }, { settings: { login: 'other', theme: 'dark' } }]
    };

    upgrade.apply(config);

    assert.deepStrictEqual(
      (config.users as Array<JsonObject>).map(user => (user.settings as JsonObject).theme),
      ['light', 'dark']
    );
  });

  it('gives the queues of the norths the limits they had, 100 contents and 64 MiB, but not the history queries', () => {
    const config: JsonObject = {
      northConnectors: [
        { type: 'console', settings: { caching: { throttling: { maxSize: 0 }, error: {}, archive: {} } } },
        { type: 'console', settings: { caching: { throttling: { maxSize: 0, maxQueuedContents: 5, maxQueuedContentSize: 8 } } } }
      ],
      historyQueries: [{ settings: { northType: 'console', caching: { throttling: { maxSize: 0 }, error: {}, archive: {} } } }]
    };

    upgrade.apply(config);

    const throttling = (owner: JsonObject) => ((owner.settings as JsonObject).caching as JsonObject).throttling as JsonObject;
    const [first, second] = config.northConnectors as Array<JsonObject>;
    assert.deepStrictEqual([throttling(first).maxQueuedContents, throttling(first).maxQueuedContentSize], [100, 64]);
    assert.deepStrictEqual([throttling(second).maxQueuedContents, throttling(second).maxQueuedContentSize], [5, 8]);
    assert.strictEqual(throttling((config.historyQueries as Array<JsonObject>)[0]).maxQueuedContents, undefined);
  });

  it('gives the engine the limits of the transformations it had, keeping those already set', () => {
    const config: JsonObject = { engine: { settings: {} } };
    upgrade.apply(config);
    assert.deepStrictEqual(((config.engine as JsonObject).settings as JsonObject).transformation, {
      largeFileSize: 16,
      maxConcurrentLargeFiles: 2,
      maxConcurrentCustomTransformers: 3,
      customTransformerMemory: 256
    });

    const transformation = {
      largeFileSize: 8,
      maxConcurrentLargeFiles: 1,
      maxConcurrentCustomTransformers: 1,
      customTransformerMemory: 64
    };
    const set: JsonObject = { engine: { settings: { transformation: { ...transformation } } } };
    upgrade.apply(set);
    assert.deepStrictEqual(((set.engine as JsonObject).settings as JsonObject).transformation, transformation);
  });

  it('gives the custom transformers the largest content they accepted, 64 MiB', () => {
    const config: JsonObject = {
      transformers: [
        { type: 'custom', settings: { name: 'custom' } },
        { type: 'custom', settings: { name: 'set', maxInputSize: 32 } },
        { type: 'standard', settings: { functionName: 'record-list-to-file' } }
      ]
    };

    upgrade.apply(config);

    assert.deepStrictEqual(
      (config.transformers as Array<JsonObject>).map(transformer => (transformer.settings as JsonObject).maxInputSize),
      [64, 32, undefined]
    );
  });

  it('gives the error and archive folders of the norths and history queries the max size of the cache', () => {
    const caching = (): JsonObject => ({ throttling: { maxSize: 30 }, error: {}, archive: {} });
    const config: JsonObject = {
      northConnectors: [{ type: 'console', settings: { caching: caching() } }],
      historyQueries: [{ settings: { southType: 'mqtt', caching: caching() } }]
    };

    upgrade.apply(config);

    const expected = { throttling: { maxSize: 30 }, error: { maxSize: 30 }, archive: { maxSize: 30 } };
    // the north also gets the limits of its queue
    assert.deepStrictEqual(((config.northConnectors as Array<JsonObject>)[0].settings as JsonObject).caching, {
      ...expected,
      throttling: { maxSize: 30, maxQueuedContents: 100, maxQueuedContentSize: 64 }
    });
    assert.deepStrictEqual(((config.historyQueries as Array<JsonObject>)[0].settings as JsonObject).caching, expected);
  });

  it('keeps the error and archive max sizes already set', () => {
    const caching: JsonObject = { throttling: { maxSize: 30 }, error: { maxSize: 10 }, archive: { maxSize: 0 } };

    addFolderMaxSizes(caching);

    assert.deepStrictEqual(caching, { throttling: { maxSize: 30 }, error: { maxSize: 10 }, archive: { maxSize: 0 } });
  });

  it('leaves the other resamplings untouched', () => {
    assert.strictEqual(toNoneResamplingItemSettings('opcua', { mode: 'ha', haMode: { aggregate: 'count', resampling: '1min' } }), null);
    assert.strictEqual(toNoneResamplingItemSettings('opcua', { mode: 'da', haMode: null }), null);
    assert.strictEqual(toNoneResamplingItemSettings('opc', { aggregate: 'count', resampling: '10s' }), null);
    assert.strictEqual(toNoneResamplingItemSettings('mqtt', { resampling: 'raw' }), null);
  });

  it('keeps a resolved transformer, except none at all or iso', () => {
    assert.strictEqual(keepsResolvedTransformer(undefined), false);
    assert.strictEqual(keepsResolvedTransformer('iso'), false);
    assert.strictEqual(keepsResolvedTransformer('ignore'), true);
    assert.strictEqual(keepsResolvedTransformer('json-to-csv'), true);
    // A custom transformer has no function name
    assert.strictEqual(keepsResolvedTransformer(null), true);
  });

  it('replaces the non-breaking space delimiter by the pipe, keeping the other ones', () => {
    const delimiter = 'NON_BREAKING_SPACE';
    const serialization = {
      type: 'csv' as const,
      filename: 'file.csv',
      delimiter,
      compression: false,
      outputTimestampFormat: 'yyyy-MM-dd',
      outputTimezone: 'UTC'
    };

    assert.equal(buildRecordListToCsvOptions({ serialization }).delimiter, 'PIPE');
    assert.equal((toFileTransformerOptions('csv-to-mqtt', { delimiter }).input as JsonObject).delimiter, 'PIPE');
    assert.equal((toFileOutputTransformerOptions('json-to-csv', { delimiter }).output as JsonObject).delimiter, 'PIPE');
    assert.equal((toOIAnalyticsItemFileOptions(serialization).output as JsonObject).delimiter, 'PIPE');
    assert.equal(toRecordListTransformerOptions('time-values-to-csv', { delimiter }).delimiter, 'PIPE');
    assert.equal(toCsvDelimiter('TAB', 'COMMA'), 'TAB');
    assert.equal(toCsvDelimiter(undefined, 'COMMA'), 'COMMA');
  });

  it('converts the date time fields of a SQL item to its tracking instant and CSV transformer options', () => {
    const oldSettings = {
      query: 'SELECT *',
      dateTimeFields: [
        { fieldName: 'timestamp', useAsReference: true, type: 'iso-string', timezone: null, format: null, locale: null },
        { fieldName: 'other', useAsReference: false, type: 'string', timezone: 'Europe/Paris', format: 'yyyy-MM-dd', locale: 'en-US' }
      ],
      serialization: {
        type: 'csv' as const,
        filename: 'sql.csv',
        delimiter: 'SEMI_COLON',
        compression: true,
        outputTimestampFormat: 'yyyy-MM-dd',
        outputTimezone: 'Europe/Paris'
      }
    };

    assert.deepStrictEqual(toNewSqlItemSettings(oldSettings), {
      query: 'SELECT *',
      trackingInstant: {
        trackInstant: true,
        fieldName: 'timestamp',
        // the settings of the string date times are left out for the other types, as the form does
        dateTimeInput: { type: 'iso-string' }
      }
    });
    assert.deepStrictEqual(
      toNewSqlItemSettings({ ...oldSettings, dateTimeFields: [{ ...oldSettings.dateTimeFields[1], useAsReference: true }] }),
      {
        query: 'SELECT *',
        trackingInstant: {
          trackInstant: true,
          fieldName: 'other',
          dateTimeInput: { type: 'string', timezone: 'Europe/Paris', format: 'yyyy-MM-dd', locale: 'en-US' }
        }
      }
    );
    const options = buildRecordListToCsvOptions(oldSettings);
    assert.strictEqual(options.filename, 'sql.csv');
    assert.strictEqual(options.delimiter, 'SEMI_COLON');
    assert.strictEqual(options.compression, true);
    assert.deepStrictEqual(
      (options.fields as Array<JsonObject>).map(field => [field.fieldName, field.datetimeSettings]),
      [
        ['timestamp', { inputType: 'iso-string', outputType: 'string', outputTimezone: 'Europe/Paris', outputFormat: 'yyyy-MM-dd' }],
        [
          'other',
          {
            inputType: 'string',
            inputTimezone: 'Europe/Paris',
            inputFormat: 'yyyy-MM-dd',
            inputLocale: 'en-US',
            outputType: 'string',
            outputTimezone: 'Europe/Paris',
            outputFormat: 'yyyy-MM-dd'
          }
        ]
      ]
    );
    assert.deepStrictEqual(toNewSqlItemSettings({ query: 'SELECT *' }), { query: 'SELECT *', trackingInstant: { trackInstant: false } });
  });

  describe('SQL items whose fields are returned as dates by the driver', () => {
    const date = new Date('2024-07-01T10:00:00.123Z');
    const buildItem = (type: string, timezone: string | null) => ({
      id: 'itemId',
      name: 'item',
      enabled: true,
      settings: {
        query: 'SELECT *',
        dateTimeFields: [{ fieldName: 'date', useAsReference: true, type, timezone, format: 'yyyy', locale: 'en-En' }],
        serialization: {
          type: 'csv' as const,
          filename: 'sql.csv',
          delimiter: 'COMMA',
          compression: false,
          outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
          outputTimezone: 'UTC'
        }
      }
    });
    const upgradeItem = (southType: string, northType: string, item: JsonObject) => {
      const config: JsonObject = {
        transformers: [],
        northConnectors: [{ oIBusInternalId: 'northId', type: northType, settings: { transformers: [] } }],
        southConnectors: [
          { oIBusInternalId: 'southId', type: southType, settings: { settings: {}, items: [structuredClone(item)], groups: [] } }
        ],
        historyQueries: [
          {
            settings: { southType, northType, southSettings: {}, northSettings: {}, items: [structuredClone(item)], northTransformers: [] }
          }
        ]
      };
      upgrade.apply(config);
      const south = (config.southConnectors as Array<JsonObject>)[0].settings as JsonObject;
      const north = (config.northConnectors as Array<JsonObject>)[0].settings as JsonObject;
      const historyQuery = (config.historyQueries as Array<JsonObject>)[0].settings as JsonObject;
      return {
        trackingInstants: [south, historyQuery].map(
          ({ items }) => ((items as Array<JsonObject>)[0].settings as JsonObject).trackingInstant as JsonObject
        ),
        links: [north.transformers, historyQuery.northTransformers].map(links =>
          (links as Array<JsonObject>).filter(link => (link.source as JsonObject | undefined)?.type !== 'oibus-api')
        )
      };
    };

    for (const [southType, type, timezone, expected] of [
      // A date without time zone, returned as if it were in UTC, is read in the time zone of the field
      ['mssql', 'date', 'Europe/Paris', '2024-07-01 08:00:00.123'],
      ['mssql', 'small-date-time', 'Europe/Paris', '2024-07-01 08:00:00.123'],
      ['mssql', 'date-time', 'Europe/Paris', '2024-07-01 08:00:00.123'],
      ['mssql', 'date-time-2', 'Europe/Paris', '2024-07-01 08:00:00.123'],
      ['mysql', 'date-time', 'Europe/Paris', '2024-07-01 08:00:00.123'],
      ['oracle', 'date-time', 'Europe/Paris', '2024-07-01 08:00:00.123'],
      ['mssql', 'date-time-offset', null, '2024-07-01 10:00:00.123'],
      ['postgresql', 'timestamp', null, '2024-07-01 10:00:00.123'],
      ['postgresql', 'timestamptz', null, '2024-07-01 10:00:00.123']
    ] as const) {
      it(`keeps reading and tracking a ${type} of ${southType}`, () => {
        const { trackingInstants, links } = upgradeItem(southType, 'file-writer', buildItem(type, timezone));

        for (const [index, trackingInstant] of trackingInstants.entries()) {
          // the timezone is only kept for the types using it, as the form does
          assert.deepStrictEqual(trackingInstant, {
            trackInstant: true,
            fieldName: 'date',
            dateTimeInput: { type, ...(timezone ? { timezone } : {}) }
          });
          const tracked = convertDateTimeToInstant(date, trackingInstant.dateTimeInput as { type: DateTimeType; timezone?: string });
          assert.strictEqual(tracked, `${expected.replace(' ', 'T')}Z`);

          assert.strictEqual(links[index].length, 1);
          const options = links[index][0].options as JsonObject;
          // what the API accepts, and the form shows
          const [field] = options.fields as Array<JsonObject>;
          assert.strictEqual(FIELD_OPERATIONS_SCHEMA.validate(field.fieldProcess).error, undefined);
          // as returned by the driver, and as read back from the disk
          for (const value of [date, date.toISOString()]) {
            const { output } = writeFile([{ date: value }], options as FileOutputSettings, { source: 'test' }, null);
            assert.strictEqual(output.toString(), `date\n${expected}`);
          }
        }
      });
    }

    it('reads a date without time zone in UTC when its field has none', () => {
      const { links } = upgradeItem('mssql', 'file-writer', buildItem('date-time', null));
      const [field] = (links[0][0].options as JsonObject).fields as Array<JsonObject>;
      assert.strictEqual((field.fieldProcess as Array<JsonObject>)[0].inputTimezone, 'UTC');
    });

    it('converts the items without sending their files to the norths which do not send files', () => {
      for (const northType of ['mqtt', 'opcua', 'modbus']) {
        const { trackingInstants, links } = upgradeItem('postgresql', northType, buildItem('timestamptz', null));
        assert.deepStrictEqual(links, [[], []], northType);
        assert.ok(trackingInstants.every(({ trackInstant }) => trackInstant === true));
      }
    });
  });

  describe('ODBC and OLEDB items', () => {
    const oldSettings = {
      query: 'SELECT *',
      dateTimeFields: [
        { fieldName: 'timestamp', useAsReference: true, type: 'string', timezone: 'Europe/Paris', format: 'yyyy-MM-dd', locale: 'en-US' },
        { fieldName: 'other', useAsReference: false, type: 'unix-epoch', timezone: null, format: null, locale: null }
      ],
      serialization: {
        type: 'csv' as const,
        filename: 'odbc.csv',
        delimiter: 'COMMA',
        compression: false,
        outputTimestampFormat: 'yyyy-MM-dd HH:mm',
        outputTimezone: 'UTC'
      }
    };
    const fieldInputs = (options: Record<string, unknown>) =>
      // the fields of record-list-to-csv, then of the record-list-to-file replacing it, converting the date times by operations
      (options.fields as Array<JsonObject>).map(field => [
        field.fieldName ?? field.field,
        ((field.datetimeSettings ?? (field.fieldProcess as Array<JsonObject>)[0]) as JsonObject).inputType
      ]);

    it('tells which souths query their database through the remote agent', () => {
      assert.strictEqual(usesRemoteAgent('oledb', {}), true);
      assert.strictEqual(usesRemoteAgent('odbc', { remoteAgent: true }), true);
      assert.strictEqual(usesRemoteAgent('odbc', { remoteAgent: false }), false);
      assert.strictEqual(usesRemoteAgent('odbc', undefined), false);
      assert.strictEqual(usesRemoteAgent('mysql', { remoteAgent: true }), false);
    });

    it('only formats the reference field, sent as an ISO string, through the remote agent with ODBC', () => {
      assert.deepStrictEqual(fieldInputs(buildRecordListToCsvOptions(oldSettings, 'odbc')), [['timestamp', 'iso-string']]);
      assert.deepStrictEqual(fieldInputs(buildRecordListToCsvOptions(oldSettings)), [
        ['timestamp', 'string'],
        ['other', 'unix-epoch']
      ]);
    });

    it('only formats the reference field of OLEDB items, read as a date time of the provider in its old timezone', () => {
      const datetimeSettings = (options: Record<string, unknown>) =>
        (options.fields as Array<JsonObject>).map(field => [field.fieldName, field.datetimeSettings]);
      const output = { outputType: 'string', outputTimezone: 'UTC', outputFormat: 'yyyy-MM-dd HH:mm' };

      assert.deepStrictEqual(datetimeSettings(buildRecordListToCsvOptions(oldSettings, 'oledb')), [
        [
          'timestamp',
          {
            inputType: 'string',
            inputTimezone: 'Europe/Paris',
            inputFormat: "yyyy-MM-dd'T'HH:mm:ss.SSS",
            inputLocale: 'en-US',
            ...output
          }
        ]
      ]);
      // UTC without old timezone
      const isoReference = {
        ...oldSettings,
        dateTimeFields: [{ fieldName: 'timestamp', useAsReference: true, type: 'iso-string', timezone: null, format: null, locale: null }]
      };
      assert.deepStrictEqual(datetimeSettings(buildRecordListToCsvOptions(isoReference, 'oledb')), [
        ['timestamp', { inputType: 'string', inputTimezone: 'UTC', inputFormat: "yyyy-MM-dd'T'HH:mm:ss.SSS", ...output }]
      ]);
      // A UNIX epoch comes as a number
      const epochReference = {
        ...oldSettings,
        dateTimeFields: [
          { fieldName: 'timestamp', useAsReference: true, type: 'unix-epoch-ms', timezone: null, format: null, locale: null }
        ]
      };
      assert.deepStrictEqual(fieldInputs(buildRecordListToCsvOptions(epochReference, 'oledb')), [['timestamp', 'unix-epoch-ms']]);
    });

    it('converts the items of ODBC souths and history queries', () => {
      const item = () => ({ id: 'itemId', name: 'item', enabled: true, settings: structuredClone(oldSettings) });
      const config: JsonObject = {
        transformers: [],
        northConnectors: [{ oIBusInternalId: 'northId', type: 'file-writer', settings: { transformers: [] } }],
        southConnectors: [
          { oIBusInternalId: 'agentId', type: 'odbc', settings: { settings: { remoteAgent: true }, items: [item()], groups: [] } },
          { oIBusInternalId: 'localId', type: 'odbc', settings: { settings: { remoteAgent: false }, items: [item()], groups: [] } }
        ],
        historyQueries: [
          { settings: { southType: 'oledb', northType: 'file-writer', southSettings: {}, items: [item()], northTransformers: [] } }
        ]
      };

      upgrade.apply(config);

      const links = ((config.northConnectors as Array<JsonObject>)[0].settings as JsonObject).transformers as Array<JsonObject>;
      const linkOf = (southId: string) => links.find(link => (link.source as JsonObject).southId === southId)!;
      assert.deepStrictEqual(fieldInputs(linkOf('agentId').options as JsonObject), [['timestamp', 'iso-string']]);
      assert.deepStrictEqual(fieldInputs(linkOf('localId').options as JsonObject), [
        ['timestamp', 'string'],
        ['other', 'unix-epoch']
      ]);
      const historyQuery = (config.historyQueries as Array<JsonObject>)[0].settings as JsonObject;
      const [historyLink] = historyQuery.northTransformers as Array<JsonObject>;
      // An OLEDB history query: the date time of the provider, read as a string (see toRemoteAgentReferenceField)
      assert.deepStrictEqual(fieldInputs(historyLink.options as JsonObject), [['timestamp', 'string']]);
      assert.deepStrictEqual(((historyQuery.items as Array<JsonObject>)[0].settings as JsonObject).trackingInstant, {
        trackInstant: true,
        fieldName: 'timestamp',
        dateTimeInput: { type: 'string', timezone: 'Europe/Paris', format: 'yyyy-MM-dd', locale: 'en-US' }
      });
    });
  });

  describe('CSV and JSON transformers', () => {
    const standard = (id: string, functionName: string, inputType: string, outputType: string): JsonObject => ({
      oIBusInternalId: id,
      type: 'standard',
      settings: { functionName, inputType, outputType }
    });
    const buildConfig = (): JsonObject => ({
      transformers: [
        standard('mqtt', 'csv-to-mqtt', 'any', 'mqtt'),
        standard('oia', 'json-to-oianalytics', 'any', 'oianalytics'),
        standard('records', 'csv-to-record-list', 'any', 'record-list'),
        standard('existing', 'file-to-record-list', 'file', 'record-list')
      ],
      northConnectors: [
        {
          oIBusInternalId: 'northId',
          type: 'console',
          settings: {
            transformers: [
              {
                id: 'l1',
                transformerId: 'mqtt',
                options: { delimiter: 'COMMA', topicColumn: 't', payloadType: 'string', valueColumn: 'v' }
              },
              { id: 'l2', transformerId: 'records', options: null }
            ]
          }
        }
      ],
      historyQueries: [
        {
          settings: {
            southType: 'folder-scanner',
            items: [],
            northTransformers: [
              { id: 'h1', transformerId: 'oia', options: { rowIteratorPath: '$[*]', pointId: 'id', value: 'v', timestamp: 't' } }
            ]
          }
        }
      ]
    });

    it('replaces them by the file transformers and converts the links', () => {
      const config = upgrade.apply(buildConfig());

      const transformers = config.transformers as Array<JsonObject>;
      assert.deepStrictEqual(
        transformers.map(transformer => [transformer.oIBusInternalId, transformer.settings]),
        [
          ['mqtt', { functionName: 'file-to-mqtt', inputType: 'file', outputType: 'mqtt' }],
          ['oia', { functionName: 'file-to-oianalytics', inputType: 'file', outputType: 'oianalytics' }],
          ['existing', { functionName: 'file-to-record-list', inputType: 'file', outputType: 'record-list' }]
        ]
      );
      assert.deepStrictEqual(
        ((transformers[0].manifest as JsonObject).attributes as Array<JsonObject>).map(attribute => attribute.key)[0],
        'input'
      );
      assert.deepStrictEqual(((config.northConnectors as Array<JsonObject>)[0].settings as JsonObject).transformers, [
        {
          id: 'l1',
          transformerId: 'mqtt',
          options: {
            input: { fileType: 'csv', delimiter: 'COMMA', hasHeader: true },
            topicField: 't',
            // a value payload is sent as a text: no operation
            payloadType: 'value',
            valueField: 'v',
            valueProcess: []
          }
        },
        { id: 'l2', transformerId: 'existing', options: { input: { fileType: 'csv', delimiter: 'SEMI_COLON', hasHeader: true } } }
      ]);
      assert.deepStrictEqual(((config.historyQueries as Array<JsonObject>)[0].settings as JsonObject).northTransformers, [
        {
          id: 'h1',
          transformerId: 'oia',
          options: {
            input: { fileType: 'json', rowIteratorPath: '$[*]' },
            reference: { referenceField: 'id', referenceProcess: [] },
            timestamp: { timestampField: 't', timestampProcess: [] },
            value: { valueField: 'v', valueProcess: [] }
          }
        }
      ]);
    });

    it('is safe to run twice', () => {
      const once = upgrade.apply(buildConfig());

      assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
    });
  });

  describe('compression of the folder scanner, FTP and SFTP files', () => {
    const fileTransformer = {
      oIBusInternalId: 'file',
      type: 'standard',
      settings: { functionName: 'file', inputType: 'file', outputType: 'file' }
    };
    const buildConfig = (): JsonObject => ({
      transformers: [fileTransformer],
      southConnectors: [
        {
          oIBusInternalId: 'compressed',
          type: 'folder-scanner',
          settings: { settings: { inputFolder: 'in', compression: true }, items: [] }
        },
        { oIBusInternalId: 'raw', type: 'ftp', settings: { settings: { host: 'h', compression: false }, items: [] } }
      ],
      northConnectors: [
        {
          oIBusInternalId: 'writer',
          type: 'file-writer',
          settings: {
            transformers: [
              { id: 'l1', transformerId: 'file', options: {}, source: { type: 'south', southId: 'compressed', items: [] } },
              { id: 'l2', transformerId: 'file', options: {}, source: { type: 'south', southId: 'raw', items: [] } },
              { id: 'l3', transformerId: 'file', options: {}, source: { type: 'oibus-api' } }
            ]
          }
        }
      ],
      historyQueries: [
        {
          settings: {
            southType: 'sftp',
            northType: 'file-writer',
            southSettings: { host: 'h', compression: true },
            items: [],
            northTransformers: [{ id: 'h1', transformerId: 'file', options: {}, items: [] }]
          }
        }
      ]
    });

    it('compresses the files in file-to-file transformers instead of the souths', () => {
      const config = upgrade.apply(buildConfig());

      const fileToFile = (config.transformers as Array<JsonObject>).find(
        transformer => (transformer.settings as JsonObject).functionName === 'file-to-file'
      )!;
      assert.strictEqual((fileToFile.manifest as JsonObject).key, 'options');
      const links = ((config.northConnectors as Array<JsonObject>)[0].settings as JsonObject).transformers as Array<JsonObject>;
      assert.deepStrictEqual(
        links.map(link => [link.id, link.transformerId, link.options]),
        [
          ['l1', fileToFile.oIBusInternalId, COMPRESSED_FILE_OPTIONS],
          // the other files sent as they are
          ['l2', fileToFile.oIBusInternalId, FILE_AS_IS_OPTIONS],
          ['l3', fileToFile.oIBusInternalId, FILE_AS_IS_OPTIONS]
        ]
      );
      assert.deepStrictEqual(
        (config.southConnectors as Array<JsonObject>).map(south => (south.settings as JsonObject).settings),
        // the FTP south also keeps plain FTP
        [{ inputFolder: 'in' }, { host: 'h', encryption: 'none', certificateValidation: 'standard', trustedCertificateId: null }]
      );
      const historyQuery = (config.historyQueries as Array<JsonObject>)[0].settings as JsonObject;
      // the SFTP south also gains the host key it trusts, none yet
      assert.deepStrictEqual(historyQuery.southSettings, { host: 'h', trustedHostKeyId: null });
      assert.deepStrictEqual((historyQuery.northTransformers as Array<JsonObject>)[0].options, COMPRESSED_FILE_OPTIONS);
    });

    it('is safe to run twice', () => {
      const once = upgrade.apply(buildConfig());

      assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
    });
  });

  describe('filename prefix and suffix of the File Writer and SFTP norths', () => {
    const buildConfig = (): JsonObject => ({
      transformers: [
        {
          oIBusInternalId: 'fileToFile',
          type: 'standard',
          settings: { functionName: 'file-to-file', inputType: 'file', outputType: 'file' }
        },
        { oIBusInternalId: 'custom', type: 'custom', settings: { name: 'custom', inputType: 'file', outputType: 'file' } }
      ],
      northConnectors: [
        {
          oIBusInternalId: 'writer',
          type: 'file-writer',
          settings: {
            name: 'Writer',
            settings: { outputFolder: 'out', prefix: '@ConnectorName-', suffix: '-@CurrentDate' },
            transformers: [
              { id: 'l1', transformerId: 'fileToFile', options: { ...FILE_AS_IS_OPTIONS }, source: { type: 'oibus-api' } },
              { id: 'l2', transformerId: 'custom', options: {}, source: { type: 'oibus-api' } }
            ]
          }
        },
        {
          oIBusInternalId: 'mqtt',
          type: 'mqtt',
          settings: {
            name: 'MQTT',
            settings: { prefix: 'kept' },
            transformers: [{ id: 'l3', transformerId: 'fileToFile', options: { ...FILE_AS_IS_OPTIONS }, source: { type: 'oibus-api' } }]
          }
        }
      ],
      historyQueries: [
        {
          settings: {
            name: 'History',
            southType: 'folder-scanner',
            northType: 'sftp',
            northSettings: { remoteFolder: 'remote', prefix: 'pre_', suffix: null },
            items: [],
            northTransformers: [{ id: 'h1', transformerId: 'fileToFile', options: { ...FILE_AS_IS_OPTIONS }, items: [] }]
          }
        }
      ]
    });

    it('adds them to the filename of the transformers of these norths', () => {
      const config = upgrade.apply(buildConfig());

      const [writer, mqtt] = (config.northConnectors as Array<JsonObject>).map(north => north.settings as JsonObject);
      assert.deepStrictEqual(writer.settings, { outputFolder: 'out' });
      assert.deepStrictEqual(
        (writer.transformers as Array<JsonObject>).map(link => link.options),
        [{ ...FILE_AS_IS_OPTIONS, filename: 'Writer-@SourceFilename-@CurrentDate@SourceExtension' }, {}]
      );
      assert.deepStrictEqual(mqtt.settings, { prefix: 'kept' });
      assert.deepStrictEqual((mqtt.transformers as Array<JsonObject>)[0].options, FILE_AS_IS_OPTIONS);
      const historyQuery = (config.historyQueries as Array<JsonObject>)[0].settings as JsonObject;
      assert.deepStrictEqual(historyQuery.northSettings, { remoteFolder: 'remote', trustedHostKeyId: null });
      assert.deepStrictEqual((historyQuery.northTransformers as Array<JsonObject>)[0].options, {
        ...FILE_AS_IS_OPTIONS,
        filename: 'pre_@SourceFilename@SourceExtension'
      });
    });

    it('is safe to run twice', () => {
      const once = upgrade.apply(buildConfig());

      assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
    });

    it('puts the suffix before the extension of the filename', () => {
      assert.strictEqual(withPrefixAndSuffix('@SourceFilename@SourceExtension', 'p_', '_s', 'N'), 'p_@SourceFilename_s@SourceExtension');
      assert.strictEqual(withPrefixAndSuffix('@CurrentDate.csv', '@ConnectorName-', '', 'North'), 'North-@CurrentDate.csv');
      assert.strictEqual(withPrefixAndSuffix('@ItemName', '', '-@ConnectorName', 'North'), '@ItemName-North');
    });
  });

  describe('OPC UA user certificate', () => {
    const userCertificate = { type: 'cert', certFilePath: 'user.pem', keyFilePath: 'user.key' };
    const buildConfig = (): JsonObject => ({
      southConnectors: [
        { type: 'opcua', settings: { name: 'South', settings: { url: 'u', authentication: userCertificate } } },
        { type: 'mqtt', settings: { name: 'MQTT', settings: { authentication: userCertificate } } }
      ],
      northConnectors: [{ type: 'opcua', settings: { name: 'North', settings: { url: 'u', authentication: { type: 'none' } } } }],
      historyQueries: [
        {
          settings: {
            southType: 'opcua',
            northType: 'opcua',
            southSettings: { url: 'u', authentication: userCertificate },
            northSettings: { url: 'u', authentication: userCertificate }
          }
        }
      ]
    });

    it('removes the paths of the user certificate of the OPC UA connectors and history queries', () => {
      const config = upgrade.apply(buildConfig());

      const authenticationOf = (connectors: unknown) =>
        (connectors as Array<JsonObject>).map(c => ((c.settings as JsonObject).settings as JsonObject).authentication);
      // the MQTT connectors lose their certificate files as well (see "MQTT client certificate")
      assert.deepStrictEqual(authenticationOf(config.southConnectors), [
        { type: 'cert', certificateId: null },
        { type: 'cert', certificateId: null }
      ]);
      // without user certificate, nothing to remove
      assert.deepStrictEqual(authenticationOf(config.northConnectors), [{ type: 'none' }]);
      const [historyQuery] = (config.historyQueries as Array<JsonObject>).map(h => h.settings as JsonObject);
      assert.deepStrictEqual((historyQuery.southSettings as JsonObject).authentication, { type: 'cert', certificateId: null });
      assert.deepStrictEqual((historyQuery.northSettings as JsonObject).authentication, { type: 'cert', certificateId: null });
    });

    it('gives the OPC UA connectors and history queries in a Sign mode a communication certificate to select', () => {
      const config = buildConfig();
      const settingsOf = (connector: JsonObject) => (connector.settings as JsonObject).settings as JsonObject;
      const [opcuaSouth, mqttSouth] = config.southConnectors as Array<JsonObject>;
      const [opcuaNorth] = config.northConnectors as Array<JsonObject>;
      Object.assign(settingsOf(opcuaSouth), { securityMode: 'sign' });
      Object.assign(settingsOf(mqttSouth), { securityMode: 'sign' });
      Object.assign(settingsOf(opcuaNorth), { securityMode: 'sign-and-encrypt', certificateId: 'certificate-id' });
      const [historyQuery] = (config.historyQueries as Array<JsonObject>).map(h => h.settings as JsonObject);
      Object.assign(historyQuery.southSettings as JsonObject, { securityMode: 'sign' });
      Object.assign(historyQuery.northSettings as JsonObject, { securityMode: 'none' });

      upgrade.apply(config);

      // null, as their secrets: the certificate is selected once imported; an existing one is kept, a None mode needs none
      assert.strictEqual(settingsOf(opcuaSouth).certificateId, null);
      assert.strictEqual(settingsOf(mqttSouth).certificateId, undefined);
      assert.strictEqual(settingsOf(opcuaNorth).certificateId, 'certificate-id');
      assert.strictEqual((historyQuery.southSettings as JsonObject).certificateId, null);
      assert.strictEqual((historyQuery.northSettings as JsonObject).certificateId, undefined);
    });

    it('is safe to run twice', () => {
      const once = upgrade.apply(buildConfig());

      assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
    });
  });

  describe('MQTT client certificate', () => {
    const certificateFiles = { certFilePath: 'client.pem', keyFilePath: 'client.key' };
    const buildConfig = (): JsonObject => ({
      southConnectors: [
        { type: 'mqtt', settings: { name: 'MQTT', settings: { url: 'mqtts://b', authentication: { type: 'cert', ...certificateFiles } } } },
        // converted already (exported by a 4.0.0 pre-release with the certificate of the store)
        {
          type: 'mqtt',
          settings: { name: 'Converted', settings: { url: 'mqtts://b', authentication: { type: 'cert', certificateId: 'c1' } } }
        }
      ],
      northConnectors: [
        {
          type: 'mqtt',
          settings: {
            name: 'MQTT',
            settings: { url: 'mqtt://b', authentication: { type: 'basic', username: 'u', password: '', ...certificateFiles } }
          }
        }
      ],
      historyQueries: [
        {
          settings: {
            southType: 'opcua',
            northType: 'mqtt',
            southSettings: { url: 'u', authentication: { type: 'none' } },
            northSettings: { url: 'mqtts://b', authentication: { type: 'cert', ...certificateFiles } }
          }
        }
      ]
    });

    it('removes the certificate files of the MQTT connectors, which select a certificate of the store once imported', () => {
      const config = upgrade.apply(buildConfig());

      const authenticationOf = (connectors: unknown) =>
        (connectors as Array<JsonObject>).map(c => ((c.settings as JsonObject).settings as JsonObject).authentication);
      // an export holds no private key: the certificate is to be selected once imported
      assert.deepStrictEqual(authenticationOf(config.southConnectors), [
        { type: 'cert', certificateId: null },
        { type: 'cert', certificateId: 'c1' }
      ]);
      // without the certificate authentication, the paths are only removed
      assert.deepStrictEqual(authenticationOf(config.northConnectors), [{ type: 'basic', username: 'u', password: '' }]);
      const [historyQuery] = (config.historyQueries as Array<JsonObject>).map(h => h.settings as JsonObject);
      assert.deepStrictEqual((historyQuery.northSettings as JsonObject).authentication, { type: 'cert', certificateId: null });
      assert.deepStrictEqual((historyQuery.southSettings as JsonObject).authentication, { type: 'none' });
    });

    it('is safe to run twice', () => {
      const once = upgrade.apply(buildConfig());

      assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
    });

    it('tells the certificate files of the certificate authentication', () => {
      assert.deepStrictEqual(getMQTTClientCertificateFiles({ authentication: { type: 'cert', ...certificateFiles } }), certificateFiles);
      assert.strictEqual(
        getMQTTClientCertificateFiles({ authentication: { type: 'cert', certFilePath: 'client.pem', keyFilePath: '' } }),
        null
      );
      assert.strictEqual(getMQTTClientCertificateFiles({ authentication: { type: 'basic', ...certificateFiles } }), null);
      assert.strictEqual(getMQTTClientCertificateFiles(null), null);
      assert.strictEqual(toMQTTClientCertificateSettings(null, null), null);
      assert.deepStrictEqual(toMQTTClientCertificateSettings({ authentication: { type: 'cert', ...certificateFiles } }, 'c2'), {
        authentication: { type: 'cert', certificateId: 'c2' }
      });
    });
  });

  describe('OPC UA timeouts and subscription settings', () => {
    const subscription = {
      publishingInterval: 150,
      maxKeepAliveCount: 10,
      numberOfMessageBeforeFlush: 500,
      delayBetweenFlush: 2000
    };
    const buildConfig = (): JsonObject => ({
      southConnectors: [
        {
          type: 'opcua',
          settings: { name: 'South', settings: { url: 'u', readTimeout: 20_000, maxNumberOfMessages: 500, flushMessageTimeout: 2000 } }
        },
        { type: 'mqtt', settings: { name: 'MQTT', settings: { maxNumberOfMessages: 1 } } }
      ],
      northConnectors: [
        { type: 'opcua', settings: { name: 'North', settings: { url: 'u' } } },
        { type: 'mqtt', settings: { name: 'MQTT', settings: { host: 'h' } } }
      ],
      historyQueries: [
        {
          settings: {
            southType: 'opcua',
            northType: 'opcua',
            southSettings: { url: 'u', maxNumberOfMessages: 500, flushMessageTimeout: 2000 },
            northSettings: { url: 'u', connectionTimeout: 5000 }
          }
        },
        { settings: { southType: 'mqtt', northType: 'mqtt', southSettings: { maxNumberOfMessages: 1 }, northSettings: { host: 'h' } } }
      ]
    });

    it('adds them to the OPC UA souths, norths and history queries, moving the flush settings', () => {
      const config = upgrade.apply(buildConfig());

      const settingsOf = (connectors: unknown) => (connectors as Array<JsonObject>).map(c => (c.settings as JsonObject).settings);
      assert.deepStrictEqual(settingsOf(config.southConnectors), [
        { url: 'u', readTimeout: 20_000, connectionTimeout: 15_000, subscription },
        { maxNumberOfMessages: 1 }
      ]);
      assert.deepStrictEqual(settingsOf(config.northConnectors), [
        { url: 'u', connectionTimeout: 15_000, writeTimeout: 15_000 },
        { host: 'h' }
      ]);
      const [opcua, mqtt] = (config.historyQueries as Array<JsonObject>).map(historyQuery => historyQuery.settings as JsonObject);
      assert.deepStrictEqual(opcua.southSettings, { url: 'u', connectionTimeout: 15_000, subscription });
      assert.deepStrictEqual(opcua.northSettings, { url: 'u', connectionTimeout: 5000, writeTimeout: 15_000 });
      assert.deepStrictEqual(mqtt.southSettings, { maxNumberOfMessages: 1 });
      assert.deepStrictEqual(mqtt.northSettings, { host: 'h' });
    });

    it('is safe to run twice', () => {
      const once = upgrade.apply(buildConfig());

      assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
    });
  });

  describe('trusted server entries', () => {
    const buildConfig = (): JsonObject => ({
      southConnectors: [
        { type: 'opcua', settings: { name: 'OPC UA sign', settings: { url: 'u', securityMode: 'sign' } } },
        { type: 'opcua', settings: { name: 'OPC UA none', settings: { url: 'u', securityMode: 'none' } } },
        { type: 'sftp', settings: { name: 'SFTP', settings: { host: 'h' } } },
        { type: 'mqtt', settings: { name: 'MQTT', settings: { url: 'u' } } }
      ],
      northConnectors: [
        { type: 'opcua', settings: { name: 'OPC UA', settings: { url: 'u', securityMode: 'sign-and-encrypt' } } },
        { type: 'opcua', settings: { name: 'OPC UA none', settings: { url: 'u', securityMode: 'none' } } },
        { type: 'sftp', settings: { name: 'SFTP', settings: { host: 'h' } } },
        { type: 'console', settings: { name: 'Console', settings: {} } }
      ],
      historyQueries: [
        {
          settings: {
            southType: 'opcua',
            northType: 'sftp',
            southSettings: { url: 'u', securityMode: 'sign' },
            northSettings: { host: 'h' }
          }
        },
        {
          settings: {
            southType: 'opcua',
            northType: 'console',
            southSettings: { url: 'u', securityMode: 'none' },
            northSettings: {}
          }
        }
      ]
    });
    const entriesOf = (settings: Array<JsonObject>) =>
      settings.map(values => [
        values.trustedCertificateId,
        values.trustedHostKeyId,
        'trustedCertificateId' in values,
        'trustedHostKeyId' in values
      ]);

    it('selects no entry of the store in the settings of the OPC UA connectors in a Sign mode and of the SFTP connectors', () => {
      const config = upgrade.apply(buildConfig());

      const settingsOf = (connectors: unknown) =>
        (connectors as Array<JsonObject>).map(c => (c.settings as JsonObject).settings as JsonObject);
      assert.deepStrictEqual(entriesOf(settingsOf(config.southConnectors)), [
        [null, undefined, true, false],
        [undefined, undefined, false, false],
        [undefined, null, false, true],
        [undefined, undefined, false, false]
      ]);
      assert.deepStrictEqual(entriesOf(settingsOf(config.northConnectors)), [
        [null, undefined, true, false],
        [undefined, undefined, false, false],
        [undefined, null, false, true],
        [undefined, undefined, false, false]
      ]);
      const [opcuaToSftp, opcuaNoneToConsole] = (config.historyQueries as Array<JsonObject>).map(h => h.settings as JsonObject);
      assert.deepStrictEqual(
        entriesOf([
          opcuaToSftp.southSettings,
          opcuaToSftp.northSettings,
          opcuaNoneToConsole.southSettings,
          opcuaNoneToConsole.northSettings
        ] as Array<JsonObject>),
        [
          [null, undefined, true, false],
          [undefined, null, false, true],
          [undefined, undefined, false, false],
          [undefined, undefined, false, false]
        ]
      );
      for (const connector of [...(config.southConnectors as Array<JsonObject>), ...(config.northConnectors as Array<JsonObject>)]) {
        assert.ok(!('serverTrust' in (connector.settings as JsonObject)));
      }
    });

    it('keeps the entry of the store already selected', () => {
      const config = buildConfig();
      const [opcuaSouth, , sftpSouth] = config.southConnectors as Array<JsonObject>;
      ((opcuaSouth.settings as JsonObject).settings as JsonObject).trustedCertificateId = 'certificate';
      ((sftpSouth.settings as JsonObject).settings as JsonObject).trustedHostKeyId = 'key';

      upgrade.apply(config);

      assert.strictEqual(((opcuaSouth.settings as JsonObject).settings as JsonObject).trustedCertificateId, 'certificate');
      assert.strictEqual(((sftpSouth.settings as JsonObject).settings as JsonObject).trustedHostKeyId, 'key');
    });

    it('tells the settings of a connector selecting the entry of the store it trusts', () => {
      assert.deepStrictEqual(withTrustedServerEntry('opcua', { securityMode: 'sign' }), {
        securityMode: 'sign',
        trustedCertificateId: null
      });
      assert.deepStrictEqual(withTrustedServerEntry('opcua', { securityMode: 'sign-and-encrypt' }), {
        securityMode: 'sign-and-encrypt',
        trustedCertificateId: null
      });
      const selected = { securityMode: 'sign', trustedCertificateId: 'certificate' };
      assert.strictEqual(withTrustedServerEntry('opcua', selected), selected);
      assert.strictEqual(withTrustedServerEntry('opcua', { securityMode: 'none' }), null);
      assert.deepStrictEqual(withTrustedServerEntry('sftp', { host: 'h' }), { host: 'h', trustedHostKeyId: null });
      const sftpSelected = { host: 'h', trustedHostKeyId: 'key' };
      assert.strictEqual(withTrustedServerEntry('sftp', sftpSelected), sftpSelected);
      assert.strictEqual(withTrustedServerEntry('mqtt', { url: 'u' }), null);
    });

    it('is safe to run twice', () => {
      const once = upgrade.apply(buildConfig());

      assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
    });
  });

  describe('certificate validation of the TLS connectors', () => {
    it('validates against a trusted certificate, to select, a connector which accepted any certificate', () => {
      assert.deepStrictEqual(toCertificateValidation('rest', 'south', { host: 'https://h', acceptUnauthorized: true }), {
        host: 'https://h',
        certificateValidation: 'trusted',
        trustedCertificateId: null
      });
      assert.deepStrictEqual(toCertificateValidation('rest', 'north', { host: 'https://h', acceptUnauthorized: false }), {
        host: 'https://h',
        certificateValidation: 'standard',
        trustedCertificateId: null
      });
    });

    it('converts the specific settings of the OIAnalytics connectors', () => {
      assert.deepStrictEqual(
        toCertificateValidation('oianalytics', 'south', {
          useOiaModule: false,
          specificSettings: { host: 'https://h', acceptUnauthorized: true }
        }),
        {
          useOiaModule: false,
          specificSettings: { host: 'https://h', certificateValidation: 'trusted', trustedCertificateId: null }
        }
      );
      assert.deepStrictEqual(
        toCertificateValidation('oianalytics', 'north', { useOiaModule: true, specificSettings: { acceptUnauthorized: false } }),
        { useOiaModule: true, specificSettings: { certificateValidation: 'standard', trustedCertificateId: null } }
      );
      assert.strictEqual(toCertificateValidation('oianalytics', 'south', { useOiaModule: true, specificSettings: null }), null);
    });

    it('converts the MQTT connectors, rejecting the certificates which do not validate', () => {
      const authentication = { type: 'cert', certFilePath: 'cert', keyFilePath: 'key', caFilePath: 'ca.pem' };
      const settings = (rejectUnauthorized: boolean, type = 'cert') => ({
        url: 'mqtts://b',
        authentication: { ...authentication, type },
        rejectUnauthorized
      });
      const converted = (certificateValidation: string, trustedCertificateId: string | null, type = 'cert') => ({
        url: 'mqtts://b',
        authentication: { type, certFilePath: 'cert', keyFilePath: 'key' },
        certificateValidation,
        trustedCertificateId
      });

      assert.strictEqual(getCertificationAuthorityFile('mqtt', 'south', settings(true)), 'ca.pem');
      assert.strictEqual(getCertificationAuthorityFile('mqtt', 'south', settings(true, 'basic')), null);
      assert.strictEqual(getCertificationAuthorityFile('rest', 'south', settings(true)), null);
      // the certification authority added to the store
      assert.deepStrictEqual(toCertificateValidation('mqtt', 'south', settings(true), 'caId'), converted('trusted', 'caId'));
      // a certification authority which could not be added: a certificate to select
      assert.deepStrictEqual(toCertificateValidation('mqtt', 'north', settings(true)), converted('trusted', null));
      assert.deepStrictEqual(toCertificateValidation('mqtt', 'south', settings(false), 'caId'), converted('trusted', null));
      assert.deepStrictEqual(toCertificateValidation('mqtt', 'south', settings(true, 'basic')), converted('standard', null, 'basic'));
    });

    it('keeps the TLS switch of the PostgreSQL connectors, with the standard validation', () => {
      const settings = { maxParallelRun: 1, connectionSettings: { host: 'h', sslMode: true } };
      const converted = {
        maxParallelRun: 1,
        connectionSettings: { host: 'h', sslMode: true, certificateValidation: 'standard', trustedCertificateId: null }
      };

      assert.deepStrictEqual(toCertificateValidation('postgresql', 'south', settings), converted);
      assert.strictEqual(toCertificateValidation('postgresql', 'south', converted), null);
    });

    it('leaves the other connectors, and the settings already converted', () => {
      assert.strictEqual(toCertificateValidation('console', 'north', { acceptUnauthorized: true }), null);
      assert.strictEqual(toCertificateValidation('rest', 'south', { host: 'https://h', certificateValidation: 'standard' }), null);
      assert.strictEqual(toCertificateValidation('rest', 'south', null), null);
    });
  });

  describe('proxy settings of the connectors', () => {
    const proxy = (settings: Record<string, unknown>) => ({
      enabled: false,
      url: null,
      username: null,
      password: null,
      certificateValidation: 'standard',
      trustedCertificateId: null,
      ...settings
    });

    it('groups the proxy settings of the connectors at the root of their settings', () => {
      assert.deepStrictEqual(
        toProxySettings('aws-s3', 'north', {
          bucket: 'b',
          useProxy: true,
          proxyUrl: 'https://proxy:3128',
          proxyUsername: 'user',
          proxyPassword: 'encrypted'
        }),
        { bucket: 'b', proxy: proxy({ enabled: true, url: 'https://proxy:3128', username: 'user', password: 'encrypted' }) }
      );
      assert.deepStrictEqual(toProxySettings('azure-data-explorer', 'north', { clusterUrl: 'u', useProxy: false }), {
        clusterUrl: 'u',
        proxy: proxy({})
      });
    });

    it('keeps a URL without scheme as the http:// one it was used as', () => {
      assert.deepStrictEqual(toProxySettings('azure-blob', 'north', { useProxy: true, proxyUrl: 'proxy:3128' }), {
        proxy: proxy({ enabled: true, url: 'http://proxy:3128' })
      });
    });

    it('replaces the proxy group of the REST connectors', () => {
      assert.deepStrictEqual(
        toProxySettings('rest', 'south', { host: 'https://h', proxy: { useProxy: true, proxyUrl: 'http://proxy', proxyUsername: null } }),
        { host: 'https://h', proxy: proxy({ enabled: true, url: 'http://proxy' }) }
      );
      assert.deepStrictEqual(toProxySettings('rest', 'north', { host: 'https://h', proxy: { useProxy: false } }), {
        host: 'https://h',
        proxy: proxy({})
      });
    });

    it('groups the proxy settings in the specific settings of the OIAnalytics connectors', () => {
      assert.deepStrictEqual(
        toProxySettings('oianalytics', 'north', {
          useOiaModule: false,
          specificSettings: { host: 'https://h', useProxy: true, proxyUrl: 'http://proxy' }
        }),
        { useOiaModule: false, specificSettings: { host: 'https://h', proxy: proxy({ enabled: true, url: 'http://proxy' }) } }
      );
      assert.strictEqual(toProxySettings('oianalytics', 'south', { useOiaModule: true, specificSettings: null }), null);
    });

    it('leaves the other connectors, and the settings already converted', () => {
      assert.strictEqual(toProxySettings('console', 'north', { useProxy: true }), null);
      assert.strictEqual(toProxySettings('aws-s3', 'south', { useProxy: true }), null);
      assert.strictEqual(toProxySettings('aws-s3', 'north', { proxy: proxy({}) }), null);
      assert.strictEqual(toProxySettings('rest', 'south', { proxy: proxy({}) }), null);
      assert.strictEqual(toProxySettings('rest', 'south', null), null);
    });
  });

  describe('certificate validation of the MSSQL souths', () => {
    const settings = (connectionSettings: JsonObject): JsonObject => ({ maxParallelRun: 1, connectionSettings });

    it('keeps accepting any certificate where the switch trusted it with encryption, and validates it elsewhere', () => {
      assert.deepStrictEqual(toMSSQLCertificateValidation(settings({ host: 'h', encryption: true, trustServerCertificate: true })), {
        maxParallelRun: 1,
        connectionSettings: { host: 'h', encryption: true, certificateValidation: 'none', trustedCertificateId: null }
      });
      assert.deepStrictEqual(
        toMSSQLCertificateValidation(settings({ encryption: true, trustServerCertificate: false }))!.connectionSettings,
        { encryption: true, certificateValidation: 'standard', trustedCertificateId: null }
      );
      // without encryption, no certificate was validated: turning it on validates it
      assert.deepStrictEqual(
        toMSSQLCertificateValidation(settings({ encryption: false, trustServerCertificate: true }))!.connectionSettings,
        { encryption: false, certificateValidation: 'standard', trustedCertificateId: null }
      );
    });

    it('leaves the settings already converted, or without connection settings', () => {
      assert.strictEqual(toMSSQLCertificateValidation(settings({ encryption: true, certificateValidation: 'none' })), null);
      assert.strictEqual(toMSSQLCertificateValidation({ maxParallelRun: 1 }), null);
      assert.strictEqual(toMSSQLCertificateValidation(null), null);
    });

    it('converts the connectors and history queries, again for a configuration exported by a 4.0.0 pre-release', () => {
      const connectionSettings = { host: 'h', encryption: true, trustServerCertificate: true };
      const config = upgrade.apply({
        southConnectors: [{ type: 'mssql', settings: { name: 'MSSQL', settings: settings(connectionSettings) } }],
        historyQueries: [
          { settings: { southType: 'mssql', northType: 'console', southSettings: settings(connectionSettings), northSettings: {} } }
        ]
      });

      const converted = { ...settings({ host: 'h', encryption: true, certificateValidation: 'none', trustedCertificateId: null }) };
      assert.deepStrictEqual(((config.southConnectors as Array<JsonObject>)[0].settings as JsonObject).settings, {
        ...converted,
        connectionSettings: { ...(converted.connectionSettings as JsonObject), idleTimeout: 30_000 }
      });
      assert.deepStrictEqual(
        (((config.historyQueries as Array<JsonObject>)[0].settings as JsonObject).southSettings as JsonObject).connectionSettings,
        { host: 'h', encryption: true, certificateValidation: 'none', trustedCertificateId: null, idleTimeout: 30_000 }
      );
    });
  });

  describe('connection settings of the database souths', () => {
    const buildConfig = (): JsonObject => ({
      southConnectors: [
        { type: 'mysql', settings: { name: 'MySQL', settings: { host: 'h', port: 3306 } } },
        {
          type: 'mssql',
          settings: { name: 'MSSQL', settings: { host: 'h', requestTimeout: 5000 }, items: [{ name: 'item', settings: { query: 'q' } }] }
        },
        { type: 'odbc', settings: { name: 'ODBC', settings: { remoteAgent: false, maxParallelRun: 4 } } },
        { type: 'oledb', settings: { name: 'OLEDB', settings: { agentUrl: 'u' } } }
      ],
      historyQueries: [
        { settings: { southType: 'influxdb', northType: 'console', southSettings: { version: '2', bucket: 'b' }, northSettings: {} } },
        { settings: { southType: 'mqtt', northType: 'console', southSettings: { host: 'h' }, northSettings: {} } },
        {
          settings: {
            southType: 'postgresql',
            northType: 'console',
            southSettings: { host: 'h' },
            northSettings: {},
            items: [{ name: 'item', settings: { query: 'q' } }]
          }
        }
      ]
    });

    it('moves the request timeout of the MSSQL and PostgreSQL souths to their items, the default one when missing', () => {
      const config = upgrade.apply(buildConfig());

      const [, mssql] = config.southConnectors as Array<JsonObject>;
      assert.deepStrictEqual(((mssql.settings as JsonObject).items as Array<JsonObject>)[0].settings, { query: 'q', requestTimeout: 5000 });
      assert.deepStrictEqual((mssql.settings as JsonObject).settings, {
        connectionSettings: { host: 'h', idleTimeout: 30_000, certificateValidation: 'standard', trustedCertificateId: null },
        maxParallelRun: 1
      });
      const postgresql = (config.historyQueries as Array<JsonObject>)[2].settings as JsonObject;
      assert.deepStrictEqual((postgresql.items as Array<JsonObject>)[0].settings, { query: 'q', requestTimeout: 15_000 });
    });

    it('groups the connection settings and keeps the queries of the database souths and history queries sequential', () => {
      const config = upgrade.apply(buildConfig());

      assert.deepStrictEqual(
        (config.southConnectors as Array<JsonObject>).map(south => (south.settings as JsonObject).settings),
        [
          // MySQL without TLS, as configured before
          {
            connectionSettings: {
              host: 'h',
              port: 3306,
              idleTimeout: 30_000,
              sslMode: false,
              certificateValidation: 'standard',
              trustedCertificateId: null
            },
            maxParallelRun: 1
          },
          {
            connectionSettings: { host: 'h', idleTimeout: 30_000, certificateValidation: 'standard', trustedCertificateId: null },
            maxParallelRun: 1
          },
          { maxParallelRun: 4 },
          // Without the OIBus Agent (see toLocalOleDbSettings)
          { maxParallelRun: 1 }
        ]
      );
      assert.deepStrictEqual(
        (config.historyQueries as Array<JsonObject>).map(historyQuery => (historyQuery.settings as JsonObject).southSettings),
        [
          // InfluxDB with the standard validation of the certificate of an https:// server, as until now
          {
            connectionSettings: { version: '2', bucket: 'b', certificateValidation: 'standard', trustedCertificateId: null },
            maxParallelRun: 1
          },
          { host: 'h' },
          { connectionSettings: { host: 'h', idleTimeout: 30_000 }, maxParallelRun: 1 }
        ]
      );
    });

    it('is safe to run twice', () => {
      const once = upgrade.apply(buildConfig());

      assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
    });

    it('keeps the TLS settings of the MySQL souths exported by a 4.0.0 pre-release', () => {
      const connectionSettings = {
        host: 'h',
        idleTimeout: 30_000,
        sslMode: true,
        certificateValidation: 'trusted',
        trustedCertificateId: 'c'
      };

      assert.deepStrictEqual(toDatabaseSouthSettings('mysql', { connectionSettings, maxParallelRun: 2 }), {
        connectionSettings,
        maxParallelRun: 2
      });
    });

    it('keeps the Oracle souths connecting without TLS, as configured before', () => {
      assert.deepStrictEqual(toDatabaseSouthSettings('oracle', { host: 'h', port: 1521, thickMode: false }), {
        connectionSettings: {
          host: 'h',
          port: 1521,
          thickMode: false,
          idleTimeout: 30_000,
          sslMode: false,
          certificateValidation: 'standard',
          trustedCertificateId: null
        },
        maxParallelRun: 1
      });
    });

    it('keeps the TLS settings of the Oracle souths exported by a 4.0.0 pre-release', () => {
      const connectionSettings = {
        host: 'h',
        idleTimeout: 30_000,
        sslMode: true,
        certificateValidation: 'trusted',
        trustedCertificateId: 'c'
      };

      assert.deepStrictEqual(toDatabaseSouthSettings('oracle', { connectionSettings, maxParallelRun: 2 }), {
        connectionSettings,
        maxParallelRun: 2
      });
    });
  });

  describe('InfluxDB certificate validation', () => {
    it('keeps the validation of the InfluxDB souths exported by a 4.0.0 pre-release', () => {
      const connectionSettings = {
        version: '2',
        url: 'https://influxdb:8086',
        certificateValidation: 'trusted',
        trustedCertificateId: 'c'
      };

      assert.deepStrictEqual(toDatabaseSouthSettings('influxdb', { connectionSettings, maxParallelRun: 2 }), {
        connectionSettings,
        maxParallelRun: 2
      });
    });

    it('gives the standard validation to the InfluxDB souths exported by a 4.0.0 pre-release without one', () => {
      assert.deepStrictEqual(toDatabaseSouthSettings('influxdb', { connectionSettings: { version: '3', url: 'u' }, maxParallelRun: 2 }), {
        connectionSettings: { version: '3', url: 'u', certificateValidation: 'standard', trustedCertificateId: null },
        maxParallelRun: 2
      });
    });
  });

  describe('ODBC agent settings', () => {
    it('removes the settings of the OIBus Agent from the ODBC souths and history queries only', () => {
      const agentSettings = { remoteAgent: true, agentUrl: 'u', retryInterval: 1000, requestTimeout: 2000 };
      const config = upgrade.apply({
        southConnectors: [
          { type: 'odbc', settings: { name: 'ODBC', settings: { ...agentSettings, connectionString: 'c', maxParallelRun: 1 } } },
          { type: 'oledb', settings: { name: 'OLEDB', settings: { agentUrl: 'u', retryInterval: 1000, requestTimeout: 2000 } } }
        ],
        historyQueries: [
          {
            settings: {
              southType: 'odbc',
              northType: 'console',
              southSettings: { ...agentSettings, connectionString: 'c' },
              northSettings: {}
            }
          }
        ]
      });

      assert.deepStrictEqual(
        (config.southConnectors as Array<JsonObject>).map(south => (south.settings as JsonObject).settings),
        [
          { connectionString: 'c', maxParallelRun: 1 },
          // Only the URL of the OIBus Agent is removed (see toLocalOleDbSettings)
          { retryInterval: 1000, requestTimeout: 2000, maxParallelRun: 1 }
        ]
      );
      assert.deepStrictEqual(((config.historyQueries as Array<JsonObject>)[0].settings as JsonObject).southSettings, {
        connectionString: 'c',
        maxParallelRun: 1
      });
    });

    it('leaves settings without the agent ones untouched', () => {
      assert.deepStrictEqual(withoutOdbcAgentSettings({ connectionString: 'c', maxParallelRun: 2 }), {
        connectionString: 'c',
        maxParallelRun: 2
      });
    });
  });

  describe('OPC agent settings', () => {
    it('removes the URL of the OIBus Agent from the OPC souths and history queries only', () => {
      const opcSettings = { retryInterval: 1000, host: 'localhost', serverName: 'Matrikon.OPC.Simulation', mode: 'hda' };
      const config = upgrade.apply({
        southConnectors: [
          { type: 'opc', settings: { name: 'OPC', settings: { agentUrl: 'u', ...opcSettings } } },
          { type: 'oledb', settings: { name: 'OLEDB', settings: { agentUrl: 'u', retryInterval: 1000, requestTimeout: 2000 } } }
        ],
        historyQueries: [
          { settings: { southType: 'opc', northType: 'console', southSettings: { agentUrl: 'u', ...opcSettings }, northSettings: {} } }
        ]
      });

      assert.deepStrictEqual(
        (config.southConnectors as Array<JsonObject>).map(south => (south.settings as JsonObject).settings),
        [
          { ...opcSettings, connectionTimeout: 120_000, readTimeout: 300_000 },
          { retryInterval: 1000, requestTimeout: 2000, maxParallelRun: 1 }
        ]
      );
      assert.deepStrictEqual(((config.historyQueries as Array<JsonObject>)[0].settings as JsonObject).southSettings, {
        ...opcSettings,
        connectionTimeout: 120_000,
        readTimeout: 300_000
      });
    });

    it('leaves settings without the agent URL untouched', () => {
      assert.deepStrictEqual(withoutOpcAgentSettings({ retryInterval: 1000, host: 'h' }), { retryInterval: 1000, host: 'h' });
    });
  });

  describe('OPC and PI timeouts', () => {
    it('keeps the timeouts already set', () => {
      const settings = { retryInterval: 1000, connectionTimeout: 5000, readTimeout: 6000 };
      assert.deepStrictEqual(withConnectionAndReadTimeouts(settings), settings);
      assert.deepStrictEqual(withConnectionAndReadTimeouts({ readTimeout: 6000 }), { connectionTimeout: 120_000, readTimeout: 6000 });
    });
  });

  describe('OLEDB agent settings', () => {
    const oledbSettings = {
      connectionTimeout: 15000,
      retryInterval: 10000,
      requestTimeout: 15000,
      connectionString: 'Provider=MSOLEDBSQL;Data Source=localhost',
      password: null
    };

    it('removes the URL of the OIBus Agent from the OLEDB souths and history queries only, keeping their queries sequential', () => {
      const config = upgrade.apply({
        southConnectors: [
          { type: 'oledb', settings: { name: 'OLEDB', settings: { agentUrl: 'u', ...oledbSettings } } },
          { type: 'opc', settings: { name: 'OPC', settings: { agentUrl: 'u', retryInterval: 1000 } } }
        ],
        historyQueries: [
          { settings: { southType: 'oledb', northType: 'console', southSettings: { agentUrl: 'u', ...oledbSettings }, northSettings: {} } }
        ]
      });

      assert.deepStrictEqual(
        (config.southConnectors as Array<JsonObject>).map(south => (south.settings as JsonObject).settings),
        [
          { ...oledbSettings, maxParallelRun: 1 },
          { retryInterval: 1000, connectionTimeout: 120_000, readTimeout: 300_000 }
        ]
      );
      assert.deepStrictEqual(((config.historyQueries as Array<JsonObject>)[0].settings as JsonObject).southSettings, {
        ...oledbSettings,
        maxParallelRun: 1
      });
    });

    it('keeps the max parallel run already set', () => {
      assert.deepStrictEqual(toLocalOleDbSettings({ ...oledbSettings, maxParallelRun: 4 }), { ...oledbSettings, maxParallelRun: 4 });
    });
  });

  describe('PI agent settings', () => {
    it('replaces the URL of the OIBus Agent by the default PI server in the PI souths and history queries only', () => {
      const config = upgrade.apply({
        southConnectors: [
          { type: 'osisoft-pi', settings: { name: 'PI', settings: { agentUrl: 'u', retryInterval: 10000 } } },
          { type: 'opc', settings: { name: 'OPC', settings: { agentUrl: 'u', retryInterval: 1000 } } }
        ],
        historyQueries: [
          {
            settings: {
              southType: 'osisoft-pi',
              northType: 'console',
              southSettings: { agentUrl: 'u', retryInterval: 10000 },
              northSettings: {}
            }
          }
        ]
      });

      assert.deepStrictEqual(
        (config.southConnectors as Array<JsonObject>).map(south => (south.settings as JsonObject).settings),
        [
          { retryInterval: 10000, serverName: null, afServerName: null, connectionTimeout: 120_000, readTimeout: 300_000 },
          { retryInterval: 1000, connectionTimeout: 120_000, readTimeout: 300_000 }
        ]
      );
      assert.deepStrictEqual(((config.historyQueries as Array<JsonObject>)[0].settings as JsonObject).southSettings, {
        retryInterval: 10000,
        serverName: null,
        afServerName: null,
        connectionTimeout: 120_000,
        readTimeout: 300_000
      });
    });

    it('adds an empty value filter to the PI items of the souths and history queries only', () => {
      const config = upgrade.apply({
        southConnectors: [
          {
            type: 'osisoft-pi',
            settings: {
              name: 'PI',
              settings: { agentUrl: 'u', retryInterval: 10000 },
              items: [{ name: 'item', settings: { type: 'point-id', piPoint: 'SINUSOID' } }]
            }
          },
          {
            type: 'opc',
            settings: {
              name: 'OPC',
              settings: { agentUrl: 'u', retryInterval: 1000 },
              items: [{ name: 'item', settings: { nodeId: 'n' } }]
            }
          }
        ],
        historyQueries: [
          {
            settings: {
              southType: 'osisoft-pi',
              northType: 'console',
              southSettings: { agentUrl: 'u', retryInterval: 10000 },
              northSettings: {},
              items: [{ name: 'item', settings: { type: 'point-query', piQuery: '*' } }]
            }
          }
        ]
      });

      const southItemSettings = (config.southConnectors as Array<JsonObject>).map(
        south => (((south.settings as JsonObject).items as Array<JsonObject>)[0] as JsonObject).settings
      );
      assert.deepStrictEqual(southItemSettings, [{ type: 'point-id', piPoint: 'SINUSOID', valueFilter: null }, { nodeId: 'n' }]);
      assert.deepStrictEqual(
        (((config.historyQueries as Array<JsonObject>)[0].settings as JsonObject).items as Array<JsonObject>)[0].settings,
        { type: 'point-query', piQuery: '*', valueFilter: null }
      );
    });

    it('keeps the value filter already set', () => {
      assert.deepStrictEqual(withPiValueFilter({ type: 'point-id', valueFilter: "'SINUSOID' > 50" }), {
        type: 'point-id',
        valueFilter: "'SINUSOID' > 50"
      });
    });

    it('keeps the server names already set', () => {
      assert.deepStrictEqual(withoutPiAgentSettings({ serverName: 'PISRV1', retryInterval: 10000, afServerName: 'AFSRV1' }), {
        serverName: 'PISRV1',
        retryInterval: 10000,
        afServerName: 'AFSRV1'
      });
    });
  });

  describe('OIAnalytics setpoints', () => {
    const standard = (id: string, functionName: string, inputType: string, outputType: string) => ({
      oIBusInternalId: id,
      type: 'standard',
      settings: { functionName, inputType, outputType }
    });
    const setpointLink = (id: string, transformerId: string, options: JsonObject) => ({
      id,
      transformerId,
      options,
      source: { type: 'oianalytics-setpoint' }
    });
    const buildConfig = (): JsonObject => ({
      transformers: [
        standard('setpointToJson', 'setpoint-to-json', 'setpoint', 'file'),
        standard('setpointToModbus', 'setpoint-to-modbus', 'setpoint', 'modbus'),
        standard('setpointToMqtt', 'setpoint-to-mqtt', 'setpoint', 'mqtt'),
        standard('setpointToOpcua', 'setpoint-to-opcua', 'setpoint', 'opcua'),
        standard('recordListToMqtt', 'record-list-to-mqtt', 'record-list', 'mqtt'),
        { oIBusInternalId: 'custom', type: 'custom', settings: { name: 'custom', inputType: 'setpoint', outputType: 'setpoint' } }
      ],
      northConnectors: [
        {
          oIBusInternalId: 'north',
          type: 'console',
          settings: {
            transformers: [
              setpointLink('json', 'setpointToJson', {}),
              setpointLink('modbus', 'setpointToModbus', { mapping: [{ reference: 'sp1', address: '0x01', modbusType: 'coil' }] }),
              setpointLink('mqtt', 'setpointToMqtt', { mapping: [{ reference: 'sp1', topic: 'topic/sp1' }] }),
              setpointLink('opcua', 'setpointToOpcua', { mapping: [{ reference: 'sp1', nodeId: 'ns=1;s=sp1' }] }),
              {
                id: 'records',
                transformerId: 'recordListToMqtt',
                options: { pointIdColumn: 'pointId', mapping: [] },
                source: { type: 'oibus-api' }
              }
            ]
          }
        }
      ]
    });

    it('replaces the setpoint transformers by the record-list ones, reading the reference and value of the setpoints', () => {
      const config = upgrade.apply(buildConfig());

      assert.deepStrictEqual(
        (config.transformers as Array<JsonObject>).map(transformer => [transformer.oIBusInternalId, transformer.settings]),
        [
          ['setpointToJson', { functionName: 'record-list-to-file', inputType: 'record-list', outputType: 'file' }],
          ['setpointToModbus', { functionName: 'record-list-to-modbus', inputType: 'record-list', outputType: 'modbus' }],
          ['setpointToOpcua', { functionName: 'record-list-to-opcua', inputType: 'record-list', outputType: 'opcua' }],
          ['recordListToMqtt', { functionName: 'record-list-to-mqtt', inputType: 'record-list', outputType: 'mqtt' }],
          ['custom', { name: 'custom', inputType: 'record-list', outputType: 'record-list', maxInputSize: 64 }]
        ]
      );
      assert.strictEqual(((config.transformers as Array<JsonObject>)[1].manifest as JsonObject).key, 'options');
      const links = ((config.northConnectors as Array<JsonObject>)[0].settings as JsonObject).transformers as Array<JsonObject>;
      assert.deepStrictEqual(
        links.map(link => [link.id, link.transformerId, link.options]),
        [
          ['json', 'setpointToJson', jsonFileOptions],
          [
            'modbus',
            'setpointToModbus',
            { pointIdColumn: 'reference', valueColumn: 'value', mapping: [{ pointId: 'sp1', address: '0x01', modbusType: 'coil' }] }
          ],
          [
            'mqtt',
            'recordListToMqtt',
            { pointIdColumn: 'reference', payload: 'value', valueColumn: 'value', mapping: [{ pointId: 'sp1', topic: 'topic/sp1' }] }
          ],
          [
            'opcua',
            'setpointToOpcua',
            { pointIdColumn: 'reference', valueColumn: 'value', mapping: [{ pointId: 'sp1', nodeId: 'ns=1;s=sp1' }] }
          ],
          // record-list-to-mqtt kept publishing the whole record
          ['records', 'recordListToMqtt', { pointIdColumn: 'pointId', mapping: [], payload: 'record' }]
        ]
      );
    });

    it('is safe to run twice', () => {
      const once = upgrade.apply(buildConfig());

      assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
    });
  });

  describe('South OIAnalytics', () => {
    const serialization = {
      type: 'csv',
      filename: 'a.csv',
      delimiter: 'TAB',
      compression: false,
      outputTimestampFormat: 'yyyy',
      outputTimezone: 'UTC'
    };
    const item = (id: string, groupId: string | null = null) => ({
      id,
      name: id,
      enabled: true,
      groupId,
      settings: { endpoint: '/api', serialization }
    });
    const buildConfig = (): JsonObject => ({
      transformers: [
        { oIBusInternalId: 'file', type: 'standard', settings: { functionName: 'file', inputType: 'file', outputType: 'file' } },
        {
          oIBusInternalId: 'records',
          type: 'standard',
          settings: { functionName: 'record-list-to-file', inputType: 'record-list', outputType: 'file' }
        }
      ],
      southConnectors: [{ oIBusInternalId: 'oia', type: 'oianalytics', settings: { items: [item('i1', 'g1'), item('i2')] } }],
      northConnectors: [
        {
          oIBusInternalId: 'writer',
          type: 'file-writer',
          settings: {
            transformers: [
              {
                id: 'l1',
                transformerId: 'file',
                options: {},
                source: { type: 'south', southId: 'oia', items: [], excludedItems: [{ id: 'i1', name: 'i1', enabled: true }] }
              }
            ]
          }
        }
      ],
      historyQueries: [
        {
          settings: {
            southType: 'oianalytics',
            northType: 'file-writer',
            items: [item('h1')],
            northTransformers: [{ id: 'h', transformerId: 'file', options: {}, items: [] }]
          }
        }
      ]
    });

    it('writes the CSV files of the items sent as they are through record-list-to-file', () => {
      const config = upgrade.apply(buildConfig());

      const [link, ...others] = ((config.northConnectors as Array<JsonObject>)[0].settings as JsonObject).transformers as Array<JsonObject>;
      assert.deepStrictEqual(others, []);
      assert.deepStrictEqual(
        { ...link, id: undefined },
        {
          id: undefined,
          transformerId: 'records',
          options: toFieldProcessOperations(toOIAnalyticsItemFileOptions(serialization)),
          source: { type: 'south', southId: 'oia', items: [{ id: 'i2', name: 'i2', enabled: true }] }
        }
      );
      const south = (config.southConnectors as Array<JsonObject>)[0];
      assert.deepStrictEqual(
        ((south.settings as JsonObject).items as Array<JsonObject>).map(candidate => candidate.settings),
        [{ endpoint: '/api' }, { endpoint: '/api' }]
      );
      const historyQuery = (config.historyQueries as Array<JsonObject>)[0].settings as JsonObject;
      assert.deepStrictEqual(
        (historyQuery.northTransformers as Array<JsonObject>).map(candidate => [candidate.transformerId, candidate.items]),
        [['records', [{ id: 'h1', name: 'h1', enabled: true }]]]
      );
    });

    it('adds the record-list-to-file transformer when the configuration does not describe it', () => {
      const config = buildConfig();
      config.transformers = (config.transformers as Array<JsonObject>).slice(0, 1);

      upgrade.apply(config);

      const recordListToFile = (config.transformers as Array<JsonObject>).find(
        transformer => (transformer.settings as JsonObject).functionName === 'record-list-to-file'
      )!;
      assert.strictEqual((recordListToFile.manifest as JsonObject).key, 'options');
    });

    it('is safe to run twice', () => {
      const once = upgrade.apply(buildConfig());

      assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
    });
  });

  describe('File Writer North', () => {
    const buildConfig = (): JsonObject => ({
      transformers: [
        {
          oIBusInternalId: 'records',
          type: 'standard',
          settings: { functionName: 'file-to-record-list', inputType: 'file', outputType: 'record-list' }
        },
        { oIBusInternalId: 'custom', type: 'custom', settings: { name: 'custom', inputType: 'file', outputType: 'setpoint' } }
      ],
      northConnectors: [
        {
          oIBusInternalId: 'writer',
          type: 'file-writer',
          settings: {
            transformers: [
              {
                id: 'l1',
                transformerId: 'records',
                options: { input: { fileType: 'json', rowIteratorPath: '$[*]' } },
                source: { type: 'oibus-api' }
              },
              { id: 'l2', transformerId: 'custom', options: {}, source: { type: 'oibus-api' } }
            ]
          }
        },
        { oIBusInternalId: 'console', type: 'console', settings: { transformers: [{ id: 'l3', transformerId: 'records', options: {} }] } }
      ],
      historyQueries: [
        {
          settings: {
            southType: 'folder-scanner',
            northType: 'file-writer',
            items: [],
            northTransformers: [{ id: 'h1', transformerId: 'custom', options: {} }]
          }
        }
      ]
    });

    it('only sends files to the File Writers', () => {
      const config = upgrade.apply(buildConfig());

      const fileToFile = (config.transformers as Array<JsonObject>).find(
        transformer => (transformer.settings as JsonObject).functionName === 'file-to-file'
      )!;
      assert.strictEqual((fileToFile.manifest as JsonObject).key, 'options');
      const [writer, consoleNorth] = config.northConnectors as Array<JsonObject>;
      assert.deepStrictEqual((writer.settings as JsonObject).transformers, [
        {
          id: 'l1',
          transformerId: fileToFile.oIBusInternalId,
          options: {
            input: { fileType: 'json', rowIteratorPath: '$[*]' },
            output: { fileType: 'json', encoding: 'UTF_8', compression: false },
            filename: '@CurrentDate.json',
            keepOtherFields: true,
            fields: []
          },
          source: { type: 'oibus-api' }
        }
      ]);
      assert.deepStrictEqual((consoleNorth.settings as JsonObject).transformers, [{ id: 'l3', transformerId: 'records', options: {} }]);
      assert.deepStrictEqual(((config.historyQueries as Array<JsonObject>)[0].settings as JsonObject).northTransformers, []);
    });

    it('is safe to run twice', () => {
      const once = upgrade.apply(buildConfig());

      assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
    });
  });

  describe('time-values transformers', () => {
    const standard = (id: string, functionName: string, inputType: string, outputType: string): JsonObject => ({
      oIBusInternalId: id,
      type: 'standard',
      settings: { functionName, inputType, outputType },
      manifest: {}
    });
    const buildConfig = (): JsonObject => ({
      transformers: [
        standard('csv', 'record-list-to-csv', 'record-list', 'any'),
        standard('tvCsv', 'time-values-to-csv', 'time-values', 'any'),
        standard('tvOia', 'time-values-to-oianalytics', 'time-values', 'oianalytics'),
        { oIBusInternalId: 'custom', type: 'custom', settings: { name: 'custom', inputType: 'time-values', outputType: 'time-values' } }
      ],
      northConnectors: [
        {
          oIBusInternalId: 'northId',
          type: 'file-writer',
          settings: {
            transformers: [
              { id: 'l1', transformerId: 'csv', options: { filename: 'sql.csv' } },
              { id: 'l2', transformerId: 'tvCsv', options: { pointIdColumnTitle: 'Ref' } },
              { id: 'l3', transformerId: 'tvOia', options: { precision: 's' } }
            ]
          }
        }
      ],
      historyQueries: [
        { settings: { southType: 'opcua', items: [], northTransformers: [{ id: 'h1', transformerId: 'tvOia', options: null }] } }
      ]
    });

    it('replaces them by their record-list counterparts and converts the links', () => {
      const config = upgrade.apply(buildConfig());

      const transformers = config.transformers as Array<JsonObject>;
      assert.deepStrictEqual(
        transformers.map(transformer => [transformer.oIBusInternalId, (transformer.settings as JsonObject).functionName ?? null]),
        [
          ['csv', 'record-list-to-file'],
          ['tvOia', 'record-list-to-oianalytics'],
          ['custom', null]
        ]
      );
      assert.deepStrictEqual(transformers[1].settings, {
        functionName: 'record-list-to-oianalytics',
        inputType: 'record-list',
        outputType: 'oianalytics'
      });
      assert.strictEqual((transformers[1].manifest as JsonObject).key, 'options');
      assert.deepStrictEqual(transformers[2].settings, {
        name: 'custom',
        inputType: 'record-list',
        outputType: 'record-list',
        maxInputSize: 64
      });

      const [l1, l2, l3] = ((config.northConnectors as Array<JsonObject>)[0].settings as JsonObject).transformers as Array<JsonObject>;
      assert.deepStrictEqual(l1.options, { ...csvFileOptions, filename: 'sql.csv' });
      assert.strictEqual(l2.transformerId, 'csv');
      assert.strictEqual((l2.options as JsonObject).keepOtherFields, false);
      assert.strictEqual(((l2.options as JsonObject).fields as Array<JsonObject>)[0].name, 'Ref');
      assert.strictEqual(l3.transformerId, 'tvOia');
      // grouped by part of the OIAnalytics payload
      assert.deepStrictEqual(l3.options, {
        reference: { referenceField: 'pointId', referenceProcess: [] },
        timestamp: {
          timestampField: 'timestamp',
          timestampProcess: [{ type: 'datetime', inputType: 'iso-string', outputType: 'iso-string', precision: 's' }]
        },
        value: { valueField: 'value', valueProcess: [] }
      });
      const [h1] = ((config.historyQueries as Array<JsonObject>)[0].settings as JsonObject).northTransformers as Array<JsonObject>;
      // in milliseconds: not rounded down
      assert.deepStrictEqual(((h1.options as JsonObject).timestamp as JsonObject).timestampProcess, []);
    });

    it('is safe to run twice', () => {
      const once = upgrade.apply(buildConfig());

      assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
    });
  });

  describe('OIAnalytics North', () => {
    const transformer = (id: string, functionName: string): JsonObject => ({
      oIBusInternalId: id,
      type: 'standard',
      settings: { functionName, inputType: 'any', outputType: 'any' },
      manifest: {}
    });
    const buildConfig = (functionNames: Array<string>): JsonObject => ({
      transformers: functionNames.map(functionName => transformer(functionName, functionName)),
      southConnectors: [
        { oIBusInternalId: 'opcua', type: 'opcua', settings: { items: [] } },
        { oIBusInternalId: 'modbus', type: 'modbus', settings: { items: [] } },
        { oIBusInternalId: 'mysql', type: 'mysql', settings: { items: [] } }
      ],
      northConnectors: [
        {
          oIBusInternalId: 'oia',
          type: 'oianalytics',
          settings: {
            transformers: [
              { id: 'iso', transformerId: 'iso', options: {}, source: { type: 'south', southId: 'opcua', items: [{ id: 'item1' }] } },
              { id: 'ignore', transformerId: 'ignore', options: {}, source: { type: 'south', southId: 'modbus', items: [] } }
            ]
          }
        },
        { oIBusInternalId: 'fileWriter', type: 'file-writer', settings: { transformers: [] } }
      ],
      historyQueries: [
        { settings: { southType: 'opcua', northType: 'oianalytics', items: [], northTransformers: [] } },
        { settings: { southType: 'mysql', northType: 'oianalytics', items: [], northTransformers: [] } }
      ]
    });

    it('sends the point-based souths of an export made before the record-list refactor through record-list-to-oianalytics', () => {
      const config = upgrade.apply(buildConfig(['iso', 'ignore', 'time-values-to-csv']));

      const oiaTransformer = (config.transformers as Array<JsonObject>).find(
        candidate => (candidate.settings as JsonObject).functionName === 'record-list-to-oianalytics'
      )!;
      assert.strictEqual((oiaTransformer.manifest as JsonObject).key, 'options');
      const links = ((config.northConnectors as Array<JsonObject>)[0].settings as JsonObject).transformers as Array<JsonObject>;
      const linksTo = (southId: string) => links.filter(link => (link.source as JsonObject).southId === southId);
      assert.deepStrictEqual(
        linksTo('opcua').map(link => [link.transformerId, (link.source as JsonObject).items]),
        [
          [oiaTransformer.oIBusInternalId, [{ id: 'item1' }]],
          [oiaTransformer.oIBusInternalId, []]
        ]
      );
      assert.deepStrictEqual(((linksTo('opcua')[0].options as JsonObject).reference as JsonObject).referenceField, 'pointId');
      assert.deepStrictEqual(linksTo('modbus'), []);
      assert.deepStrictEqual(linksTo('mysql'), []);
      const [opcuaHistory, mysqlHistory] = (config.historyQueries as Array<JsonObject>).map(
        historyQuery => (historyQuery.settings as JsonObject).northTransformers as Array<JsonObject>
      );
      assert.deepStrictEqual(
        opcuaHistory.map(link => [link.transformerId, link.items]),
        [[oiaTransformer.oIBusInternalId, []]]
      );
      assert.deepStrictEqual(mysqlHistory, []);
    });

    it('is safe to run twice', () => {
      const once = upgrade.apply(buildConfig(['iso', 'ignore', 'time-values-to-csv', 'record-list-to-oianalytics']));

      assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
    });

    it('does not send the point-based souths of an export made after the record-list refactor to OIAnalytics', () => {
      const upgraded = upgrade.apply(buildConfig(['iso', 'ignore', 'record-list-to-csv']));

      const functionNames = (upgraded.transformers as Array<JsonObject>).map(
        transformer => (transformer.settings as JsonObject).functionName
      );
      // The passthroughs are for the other Norths, and for the OIBus API
      // record-list-to-json and setpoint-to-json merged into the record-list-to-file replacing record-list-to-csv
      assert.deepStrictEqual(functionNames, ['record-list-to-file', 'file-to-file']);
      const links = ((upgraded.northConnectors as Array<JsonObject>)[0].settings as JsonObject).transformers as Array<JsonObject>;
      assert.deepStrictEqual(
        links.map(link => link.source),
        [{ type: 'oibus-api' }]
      );
      assert.deepStrictEqual(
        (upgraded.historyQueries as Array<JsonObject>).map(historyQuery => (historyQuery.settings as JsonObject).northTransformers),
        [[], []]
      );
    });
  });

  describe('iso and ignore transformers', () => {
    const transformer = (id: string, functionName: string): JsonObject => ({
      oIBusInternalId: id,
      type: 'standard',
      settings: { functionName, inputType: 'any', outputType: 'any' },
      manifest: {}
    });
    const southLink = (id: string, transformerId: string, southId: string, items: Array<string> = [], groupId?: string) => ({
      id,
      transformerId,
      options: { kept: true },
      source: { type: 'south', southId, groupId, items: items.map(item => ({ id: item, name: item, enabled: true })) }
    });
    const item = (id: string, groupId: string | null = null) => ({ id, name: id, enabled: true, groupId, settings: {} });
    const buildConfig = (): JsonObject => ({
      transformers: [
        transformer('iso', 'iso'),
        transformer('ignore', 'ignore'),
        transformer('csv', 'record-list-to-csv'),
        transformer('json', 'record-list-to-json')
      ],
      southConnectors: [
        { oIBusInternalId: 'opcua', type: 'opcua', settings: { items: [item('i1', 'g1'), item('i2', 'g1'), item('i3')] } },
        { oIBusInternalId: 'folder', type: 'folder-scanner', settings: { items: [item('f1')] } },
        { oIBusInternalId: 'mqtt', type: 'mqtt', settings: { items: [item('m1')] } }
      ],
      northConnectors: [
        {
          oIBusInternalId: 'console',
          type: 'console',
          settings: {
            transformers: [
              southLink('ignoreI2', 'ignore', 'opcua', ['i2']),
              southLink('groupCsv', 'csv', 'opcua', [], 'g1'),
              southLink('ignoreFolder', 'ignore', 'folder'),
              { id: 'ignoreSetpoints', transformerId: 'ignore', options: {}, source: { type: 'oianalytics-setpoint' } }
            ]
          }
        },
        {
          oIBusInternalId: 's3',
          type: 'aws-s3',
          settings: {
            transformers: [
              southLink('isoMqtt', 'iso', 'mqtt'),
              southLink('isoOpcua', 'iso', 'opcua'),
              southLink('orphan', 'iso', 'deleted'),
              { id: 'isoApi', transformerId: 'iso', options: {}, source: { type: 'oibus-api', dataSourceId: 'ds1' } },
              { id: 'ignoreApi', transformerId: 'ignore', options: {}, source: { type: 'oibus-api', dataSourceId: 'ds2' } }
            ]
          }
        },
        { oIBusInternalId: 'fileWriter', type: 'file-writer', settings: { transformers: [] } }
      ],
      historyQueries: [
        {
          settings: {
            southType: 'opcua',
            northType: 'console',
            items: [item('h1'), item('h2')],
            northTransformers: [{ id: 'ignoreH1', transformerId: 'ignore', options: {}, items: [item('h1')] }]
          }
        }
      ]
    });
    const linksOf = (config: JsonObject, index: number) =>
      (((config.northConnectors as Array<JsonObject>)[index].settings as JsonObject).transformers as Array<JsonObject>).map(link => ({
        transformerId: link.transformerId,
        options: link.options,
        source: link.source
      }));
    const idOf = (config: JsonObject, functionName: string) =>
      (config.transformers as Array<JsonObject>).find(candidate => (candidate.settings as JsonObject).functionName === functionName)
        ?.oIBusInternalId;
    const lightItems = (...ids: Array<string>) => ids.map(id => ({ id, name: id, enabled: true }));

    it('replaces them by passthroughs routing the data as before', () => {
      const config = upgrade.apply(buildConfig());

      const fileId = idOf(config, 'file-to-file');
      // The setpoint passthrough (setpoint-to-json) merged into record-list-to-file, the file one replaced by file-to-file
      assert.deepStrictEqual(
        (config.transformers as Array<JsonObject>).map(candidate => (candidate.settings as JsonObject).functionName),
        ['record-list-to-file', 'file-to-file']
      );
      assert.strictEqual(((config.transformers as Array<JsonObject>)[1].manifest as JsonObject).key, 'options');
      assert.deepStrictEqual(linksOf(config, 0), [
        {
          transformerId: 'csv',
          options: csvFileOptions,
          source: { type: 'south', southId: 'opcua', groupId: 'g1', items: [], excludedItems: lightItems('i2') }
        },
        {
          transformerId: 'csv',
          options: jsonFileOptions,
          source: { type: 'south', southId: 'opcua', items: [], excludedItems: lightItems('i2') }
        },
        { transformerId: fileId, options: FILE_AS_IS_OPTIONS, source: { type: 'oibus-api' } }
      ]);
      assert.deepStrictEqual(linksOf(config, 1), [
        { transformerId: fileId, options: FILE_AS_IS_OPTIONS, source: { type: 'south', southId: 'mqtt', groupId: undefined, items: [] } },
        { transformerId: fileId, options: FILE_AS_IS_OPTIONS, source: { type: 'oibus-api', dataSourceId: 'ds1' } },
        { transformerId: fileId, options: FILE_AS_IS_OPTIONS, source: { type: 'south', southId: 'folder', items: [] } }
      ]);
      assert.deepStrictEqual(linksOf(config, 2), [
        { transformerId: 'csv', options: jsonFileOptions, source: { type: 'south', southId: 'opcua', items: [] } },
        { transformerId: fileId, options: FILE_AS_IS_OPTIONS, source: { type: 'south', southId: 'folder', items: [] } },
        { transformerId: fileId, options: FILE_AS_IS_OPTIONS, source: { type: 'oibus-api' } },
        { transformerId: 'csv', options: jsonFileOptions, source: { type: 'oianalytics-setpoint' } }
      ]);
      const historyLinks = ((config.historyQueries as Array<JsonObject>)[0].settings as JsonObject).northTransformers as Array<JsonObject>;
      assert.deepStrictEqual(
        historyLinks.map(link => [link.transformerId, link.options, link.items]),
        [['csv', jsonFileOptions, lightItems('h2')]]
      );
    });

    it('is safe to run twice', () => {
      const once = upgrade.apply(buildConfig());

      assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
    });
  });
  describe('field processes', () => {
    const buildConfig = (): JsonObject => ({
      transformers: [
        {
          oIBusInternalId: 'file',
          type: 'standard',
          settings: { functionName: 'record-list-to-file', inputType: 'record-list', outputType: 'file' }
        },
        {
          oIBusInternalId: 'oia',
          type: 'standard',
          settings: { functionName: 'record-list-to-oianalytics', inputType: 'record-list', outputType: 'oianalytics' }
        }
      ],
      northConnectors: [
        {
          oIBusInternalId: 'northId',
          type: 'console',
          settings: {
            transformers: [
              {
                id: 'l1',
                transformerId: 'file',
                options: {
                  fields: [
                    { field: 'id', fieldProcess: 'value.toUpperCase()' },
                    { field: 'v', fieldProcess: null },
                    { field: 'w', fieldProcess: '  ' },
                    { field: 'x', fieldProcess: "value.split('/').pop()" }
                  ]
                }
              }
            ]
          }
        }
      ],
      historyQueries: [
        {
          settings: {
            southType: 'opcua',
            items: [],
            northTransformers: [
              {
                id: 'h1',
                transformerId: 'oia',
                options: { reference: { referenceField: 'pointId', referenceProcess: 'value.trim()' }, value: { valueField: 'value' } }
              }
            ]
          }
        }
      ]
    });

    it('turns the data types and datetime settings of the file fields into operations, first', () => {
      const datetimeSettings = { inputType: 'unix-epoch', outputType: 'string', outputFormat: 'yyyy', outputTimezone: 'UTC' };
      const fields = [
        { field: 'a', name: null, dataType: 'string', fieldProcess: 'value.trim()' },
        { field: 'b', name: null, dataType: 'number', fieldProcess: null },
        { field: 'c', name: null, dataType: 'boolean', fieldProcess: null },
        { field: 'd', name: null, dataType: 'object', fieldProcess: null },
        { field: 'e', name: null, dataType: 'datetime', datetimeSettings, fieldProcess: null }
      ];
      const operations = (fileType: string) =>
        (toFieldProcessOperations({ output: { fileType }, fields }).fields as Array<JsonObject>).map(field => field.fieldProcess);
      const datetime = {
        type: 'datetime',
        inputType: 'unix-epoch',
        outputType: 'string',
        outputFormat: 'yyyy',
        outputTimezone: 'UTC',
        outputLocale: 'en-En'
      };

      assert.deepStrictEqual(operations('json'), [
        [{ type: 'convert', to: 'string' }, { type: 'trim' }],
        [{ type: 'convert', to: 'number' }],
        [{ type: 'convert', to: 'boolean' }],
        [{ type: 'convert', to: 'json' }],
        [datetime]
      ]);
      // texts need no conversion to be written in a CSV file
      assert.deepStrictEqual(operations('csv'), [
        [{ type: 'trim' }],
        [{ type: 'convert', to: 'number' }],
        [{ type: 'convert', to: 'boolean' }],
        [],
        [datetime]
      ]);
      assert.deepStrictEqual(Object.keys((toFieldProcessOperations({ fields }).fields as Array<JsonObject>)[4]), [
        'field',
        'name',
        'fieldProcess'
      ]);
    });

    it('turns the payload type and datetime settings of an MQTT payload into operations', () => {
      const datetimeSettings = { inputType: 'iso-string', outputType: 'unix-epoch-ms' };

      assert.deepStrictEqual(toFieldProcessOperations({ topicField: 't', payloadType: 'datetime', valueField: 'v', datetimeSettings }), {
        topicField: 't',
        payloadType: 'value',
        valueField: 'v',
        valueProcess: [{ type: 'datetime', inputType: 'iso-string', outputType: 'unix-epoch-ms' }]
      });
      assert.deepStrictEqual(
        toFieldProcessOperations({
          payloadType: 'object',
          objectFields: [
            { key: 'k', field: 'f', dataType: 'string' },
            { key: 'n', field: 'g', dataType: 'number', datetimeSettings: null }
          ]
        }),
        {
          payloadType: 'object',
          valueProcess: [],
          objectFields: [
            { key: 'k', field: 'f', fieldProcess: [{ type: 'convert', to: 'string' }] },
            { key: 'n', field: 'g', fieldProcess: [{ type: 'convert', to: 'number' }] }
          ]
        }
      );
    });

    it('turns the source type and precision of an OIAnalytics timestamp into a date time conversion to an ISO string', () => {
      const timestampOf = (timestamp: JsonObject) => toFieldProcessOperations({ timestamp }).timestamp;

      assert.deepStrictEqual(timestampOf({ timestampField: 't', sourceType: 'iso-string', precision: 'ms' }), {
        timestampField: 't',
        timestampProcess: []
      });
      // an ISO timestamp is rounded down by a conversion added for it
      assert.deepStrictEqual(timestampOf({ timestampField: 't', sourceType: 'iso-string', precision: 's' }), {
        timestampField: 't',
        timestampProcess: [{ type: 'datetime', inputType: 'iso-string', outputType: 'iso-string', precision: 's' }]
      });
      assert.deepStrictEqual(
        timestampOf({
          timestampField: 't',
          sourceType: 'string',
          precision: 'hr',
          timezone: 'Europe/Paris',
          format: 'dd/MM/yyyy',
          locale: 'fr'
        }),
        {
          timestampField: 't',
          timestampProcess: [
            {
              type: 'datetime',
              inputType: 'string',
              inputFormat: 'dd/MM/yyyy',
              inputTimezone: 'Europe/Paris',
              inputLocale: 'fr',
              outputType: 'iso-string',
              precision: 'hr'
            }
          ]
        }
      );
      const converted = timestampOf({ timestampField: 't', sourceType: 'unix-epoch', precision: 'min' }) as JsonObject;
      assert.deepStrictEqual(converted.timestampProcess, [
        { type: 'datetime', inputType: 'unix-epoch', outputType: 'iso-string', precision: 'min' }
      ]);
      assert.deepStrictEqual(timestampOf(converted), converted);
    });

    it('turns the expressions into the operations doing the same, and no expression into no operation', t => {
      const warn = t.mock.method(console, 'warn', () => undefined);
      const config = upgrade.apply(buildConfig());

      const [l1] = ((config.northConnectors as Array<JsonObject>)[0].settings as JsonObject).transformers as Array<JsonObject>;
      assert.deepStrictEqual((l1.options as JsonObject).fields, [
        { field: 'id', fieldProcess: [{ type: 'uppercase' }] },
        { field: 'v', fieldProcess: [] },
        { field: 'w', fieldProcess: [] },
        // no operation does what it did: removed, with a warning
        { field: 'x', fieldProcess: [] }
      ]);
      assert.deepStrictEqual(
        warn.mock.calls.map(call => call.arguments),
        [
          [
            `The field process expression "value.split('/').pop()" does nothing an operation does: it is removed, the field is kept as it is`
          ]
        ]
      );
      const [h1] = ((config.historyQueries as Array<JsonObject>)[0].settings as JsonObject).northTransformers as Array<JsonObject>;
      assert.deepStrictEqual((h1.options as JsonObject).reference, {
        referenceField: 'pointId',
        referenceProcess: [{ type: 'trim' }]
      });
      assert.deepStrictEqual((h1.options as JsonObject).value, { valueField: 'value', valueProcess: [] });
    });

    it('is safe to run twice', t => {
      t.mock.method(console, 'warn', () => undefined);
      const once = upgrade.apply(buildConfig());

      assert.deepStrictEqual(upgrade.apply(structuredClone(once)), once);
    });
  });
});

describe('Config upgrade v4.0.0: certificate purposes', () => {
  const SERVER_AUTH = '1.3.6.1.5.5.7.3.1';

  it('gives the certificates the purposes of their kind, extended key usages and usages', async () => {
    const serverOnly = (await createTestCertificate('server', { extendedKeyUsages: [SERVER_AUTH] })).certificate;
    const noExtendedKeyUsage = (await createTestCertificate('no eku')).certificate;

    assert.deepStrictEqual(toCertificatePurposes('trusted', serverOnly, true, true), ['trust']);
    assert.deepStrictEqual(toCertificatePurposes('key-pair', noExtendedKeyUsage, false, false), [
      'server-authentication',
      'client-authentication'
    ]);
    assert.deepStrictEqual(toCertificatePurposes('key-pair', serverOnly, false, false), ['server-authentication']);
    // a connector presents it as a client
    assert.deepStrictEqual(toCertificatePurposes('key-pair', serverOnly, false, true), ['server-authentication', 'client-authentication']);
    assert.deepStrictEqual(toCertificatePurposes('key-pair', 'not a certificate', false, false), [
      'server-authentication',
      'client-authentication'
    ]);
  });

  it('adds the purposes of the connectors presenting a certificate, as the migration does', async () => {
    const config = fixtureConfig('3.9.3');
    const certificate = (config.certificates as Array<JsonObject>)[0];
    (certificate.settings as JsonObject).certificate = (
      await createTestCertificate('server', { extendedKeyUsages: [SERVER_AUTH] })
    ).certificate;
    const south = (config.southConnectors as Array<JsonObject>)[0];
    ((south.settings as JsonObject).settings as JsonObject).certificateId = certificate.oIBusInternalId;

    const upgraded = upgrade.apply(config);

    const upgradedCertificate = (upgraded.certificates as Array<JsonObject>).find(
      entry => entry.oIBusInternalId === certificate.oIBusInternalId
    )!;
    assert.deepStrictEqual((upgradedCertificate.settings as JsonObject).purposes, ['server-authentication', 'client-authentication']);
  });

  describe('readItemsWithTheirGroup', () => {
    const southSettings = (): JsonObject => ({
      groups: [{ id: 'group1', standardSettings: { name: 'Group', scanModeId: 'sm-group' }, historySettings: {} }],
      items: [
        {
          name: 'synced',
          groupId: 'group1',
          scanModeId: 'sm-item',
          syncWithGroup: true,
          maxReadInterval: 60,
          cachingStrategy: 'allValues',
          threshold: 2
        },
        { name: 'not synced', groupId: 'group1', scanModeId: 'sm-item', syncWithGroup: false, readDelay: 10, recoveryStrategy: 'newest' },
        { name: 'no group', groupId: null, scanModeId: 'sm-item', syncWithGroup: false, maxReadInterval: 60 }
      ]
    });
    const emptied = {
      maxReadInterval: null,
      readDelay: null,
      startTimeOffset: null,
      endTimeOffset: null,
      recoveryStrategy: null,
      emptyIntervalStrategy: null,
      cachingStrategy: null,
      thresholdType: null,
      maxCachingInterval: null
    };

    it('reads every item of a group with its scan mode and settings, and removes the flag', () => {
      const settings = southSettings();
      readItemsWithTheirGroup(settings);

      assert.deepStrictEqual(settings.items, [
        // the same threshold as the one the group takes: no longer overridden
        { name: 'synced', groupId: 'group1', scanModeId: 'sm-group', threshold: null, ...emptied },
        { name: 'not synced', groupId: 'group1', scanModeId: 'sm-group', ...emptied },
        { name: 'no group', groupId: null, scanModeId: 'sm-item', maxReadInterval: 60 }
      ]);
    });

    it('gives a group the caching settings most of its items have, its items overriding the threshold and range they differ in', () => {
      const item = (name: string, caching: JsonObject) => ({ name, groupId: 'group1', scanModeId: 'sm-item', ...caching });
      const settings: JsonObject = {
        groups: [
          { id: 'group1', standardSettings: { name: 'Group', scanModeId: 'sm-group' }, historySettings: { cachingStrategy: 'threshold' } }
        ],
        items: [
          item('a', { thresholdType: 'percentage', threshold: 5, rangeLow: 0, rangeHigh: 100, maxCachingInterval: null }),
          item('b', { thresholdType: 'absolute', threshold: 2, rangeLow: 0, rangeHigh: 50, maxCachingInterval: 1000 }),
          item('c', { thresholdType: 'absolute', threshold: 2, rangeLow: null, rangeHigh: 100, maxCachingInterval: 1000 })
        ]
      };

      readItemsWithTheirGroup(settings);

      assert.deepStrictEqual((settings.groups as Array<JsonObject>)[0].historySettings, {
        cachingStrategy: 'threshold',
        thresholdType: 'absolute',
        threshold: 2,
        rangeLow: 0,
        rangeHigh: 100,
        maxCachingInterval: 1000
      });
      assert.deepStrictEqual(
        (settings.items as Array<JsonObject>).map(element => [element.threshold, element.rangeLow, element.rangeHigh]),
        [
          [5, null, null],
          [null, null, 50],
          [null, null, null]
        ]
      );
    });

    it('can be applied again to a configuration it has upgraded', () => {
      const settings = southSettings();
      readItemsWithTheirGroup(settings);
      const once = structuredClone(settings);
      readItemsWithTheirGroup(settings);

      assert.deepStrictEqual(settings, once);
    });
  });
});
