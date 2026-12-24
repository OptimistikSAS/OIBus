import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';

import type { OIBusAttribute, OIBusObjectAttribute } from '../../shared/model/connector/form.model';
import type { OIBusSouthType } from '../../shared/model/connector/south-manifest.model';

import SouthADS from '../south/south-ads/south-ads';
import SouthBACnet from '../south/south-bacnet/south-bacnet';
import SouthEtherNetIP from '../south/south-ethernet-ip/south-ethernet-ip';
import SouthFolderScanner from '../south/south-folder-scanner/south-folder-scanner';
import SouthFTP from '../south/south-ftp/south-ftp';
import SouthInfluxDB from '../south/south-influxdb/south-influxdb';
import SouthModbus from '../south/south-modbus/south-modbus';
import SouthMongoDB from '../south/south-mongodb/south-mongodb';
import SouthMQTT from '../south/south-mqtt/south-mqtt';
import SouthMSSQL from '../south/south-mssql/south-mssql';
import SouthMySQL from '../south/south-mysql/south-mysql';
import SouthODBC from '../south/south-odbc/south-odbc';
import SouthOIAnalytics from '../south/south-oianalytics/south-oianalytics';
import SouthOLEDB from '../south/south-oledb/south-oledb';
import SouthOPC from '../south/south-opc/south-opc';
import type SouthOPCUAClass from '../south/south-opcua/south-opcua';
import SouthOracle from '../south/south-oracle/south-oracle';
import SouthPI from '../south/south-pi/south-pi';
import SouthPostgreSQL from '../south/south-postgresql/south-postgresql';
import SouthRest from '../south/south-rest/south-rest';
import SouthS7 from '../south/south-s7/south-s7';
import SouthSFTP from '../south/south-sftp/south-sftp';
import SouthSQLite from '../south/south-sqlite/south-sqlite';
import { findDuplicatedLabels, findInvalidSelectDefaults } from '../tests/utils/manifest-test-utils';
import testData from '../tests/utils/test-data';
import { mockModule, reloadModule } from '../tests/utils/test-utils';
import JoiValidator from '../web-server/controllers/validators/joi.validator';
import { southManifestList } from './south-manifests';

const nodeRequire = require;

/**
 * The item attributes a workflow maps, by path (`name`, `scanModeId`, `settings.nodeId`...), and whether each
 * one always applies: false when an enabling condition of the manifest can hide it (or one of its parents).
 */
function itemFieldPaths(
  objectAttribute: OIBusObjectAttribute,
  prefix = '',
  conditional = false,
  paths = new Map<string, { attribute: OIBusAttribute; conditional: boolean }>()
) {
  const targets = new Set(objectAttribute.enablingConditions.map(condition => condition.targetPathFromRoot));
  for (const attribute of objectAttribute.attributes) {
    const key = attribute.key === 'scanMode' ? 'scanModeId' : attribute.key;
    const path = prefix ? `${prefix}.${key}` : key;
    const childConditional = conditional || targets.has(attribute.key);
    if (attribute.type === 'object') {
      itemFieldPaths(attribute, path, childConditional, paths);
    } else {
      paths.set(path, { attribute, conditional: childConditional });
    }
  }
  return paths;
}

/** The connector class of each south type - its prototype tells which capabilities it really implements. */
let connectorClasses: Record<OIBusSouthType, { prototype: object }>;

before(() => {
  // South OPC UA uses node-opcua only at run time: its prototype doesn't need the real one (~0.8 s to load)
  mockModule(nodeRequire, 'node-opcua', {});
  const SouthOPCUA = reloadModule<{ default: typeof SouthOPCUAClass }>(nodeRequire, '../south/south-opcua/south-opcua').default;
  connectorClasses = {
    ads: SouthADS,
    bacnet: SouthBACnet,
    'ethernet-ip': SouthEtherNetIP,
    'folder-scanner': SouthFolderScanner,
    ftp: SouthFTP,
    influxdb: SouthInfluxDB,
    modbus: SouthModbus,
    mongodb: SouthMongoDB,
    mqtt: SouthMQTT,
    mssql: SouthMSSQL,
    mysql: SouthMySQL,
    odbc: SouthODBC,
    oianalytics: SouthOIAnalytics,
    oledb: SouthOLEDB,
    opc: SouthOPC,
    opcua: SouthOPCUA,
    oracle: SouthOracle,
    'osisoft-pi': SouthPI,
    postgresql: SouthPostgreSQL,
    rest: SouthRest,
    s7: SouthS7,
    sftp: SouthSFTP,
    sqlite: SouthSQLite
  };
});

describe('southManifestList', () => {
  it('exports an array', () => {
    assert.ok(Array.isArray(southManifestList));
  });

  it('contains one manifest per registered south connector', () => {
    assert.equal(southManifestList.length, 23);
  });

  it('contains only manifests with a non-empty unique id', () => {
    const ids = southManifestList.map(manifest => manifest.id);
    assert.equal(ids.length, new Set(ids).size);
    for (const id of ids) {
      assert.equal(typeof id, 'string');
      assert.ok(id.length > 0);
    }
  });

  it('includes the expected connector ids', () => {
    const ids: Array<string> = southManifestList.map(manifest => manifest.id);
    for (const expected of [
      'folder-scanner',
      'mqtt',
      'opcua',
      'opc',
      'mssql',
      'mysql',
      'odbc',
      'oledb',
      'oracle',
      'postgresql',
      'sqlite',
      'ads',
      'bacnet',
      'ethernet-ip',
      'modbus',
      'oianalytics',
      'osisoft-pi',
      'rest',
      's7',
      'sftp',
      'ftp',
      'influxdb'
    ]) {
      assert.ok(ids.includes(expected), `expected southManifestList to include '${expected}'`);
    }
  });

  it('every manifest explore flag mirrors whether its connector implements explore()', () => {
    for (const manifest of southManifestList) {
      assert.equal(manifest.explore === true, 'explore' in connectorClasses[manifest.id].prototype, `manifest '${manifest.id}'`);
    }
  });

  it('every manifest discovery flag mirrors whether its connector implements discover()', () => {
    for (const manifest of southManifestList) {
      assert.equal(manifest.discovery !== undefined, 'discover' in connectorClasses[manifest.id].prototype, `manifest '${manifest.id}'`);
    }
  });

  it('every manifest with discovery has explore: the Discover button of the pages leads to both', () => {
    for (const manifest of southManifestList.filter(element => element.discovery)) {
      assert.equal(manifest.explore, true, `manifest '${manifest.id}'`);
    }
  });

  it('every discovery default mapping only maps item settings, with allowed constants, and every required one', () => {
    for (const manifest of southManifestList) {
      const defaults = manifest.discovery?.defaults;
      if (!defaults) continue;
      assert.ok(defaults.identityKeyFields.length > 0, `manifest '${manifest.id}' should have identity key fields`);
      const paths = itemFieldPaths(manifest.items.rootAttribute);
      for (const [path, value] of Object.entries(defaults.itemFieldMapping)) {
        const field = paths.get(path);
        assert.ok(field, `manifest '${manifest.id}' maps unknown item field '${path}'`);
        if (field.attribute.type === 'string-select' && !value.includes('{{')) {
          assert.ok(field.attribute.selectableValues.includes(value), `manifest '${manifest.id}' maps '${path}' to '${value}'`);
        }
      }
      for (const [path, field] of paths) {
        // scan mode and group are picked by the user; a field with a default gets it when left out
        const hasDefault = 'defaultValue' in field.attribute && field.attribute.defaultValue != null;
        if (
          path.startsWith('settings.') &&
          !field.conditional &&
          !hasDefault &&
          field.attribute.validators.some(({ type }) => type === 'REQUIRED')
        ) {
          assert.ok(defaults.itemFieldMapping[path], `manifest '${manifest.id}' should map the required item field '${path}'`);
        }
      }
    }
  });

  it('every manifest exposes an items schema, a category and settings', () => {
    for (const manifest of southManifestList) {
      assert.ok(manifest.settings, `manifest '${manifest.id}' should have settings`);
      assert.ok(manifest.items, `manifest '${manifest.id}' should have an items schema`);
      assert.equal(typeof manifest.category, 'string');
    }
  });

  it('every string-select default value and warned value is one of its selectable values', () => {
    assert.deepStrictEqual(
      southManifestList.flatMap(manifest => findInvalidSelectDefaults(manifest, manifest.id)),
      []
    );
  });

  it('no two attributes of the same object have the same label', () => {
    assert.deepStrictEqual(
      southManifestList.flatMap(manifest => findDuplicatedLabels(manifest, manifest.id)),
      []
    );
  });

  it('opcua takes the certificate of OIBus with the security modes Sign and Sign and encrypt only, none as an import leaves it', async () => {
    const manifest = southManifestList.find(element => element.id === 'opcua')!;
    const settings = testData.south.list.find(element => element.type === 'opcua')!.settings;
    const validate = (securityMode: string, certificateId: string | null) =>
      new JoiValidator().validateSettings(manifest.settings, {
        ...settings,
        securityMode,
        securityPolicy: 'basic256-sha256',
        certificateId,
        trustedCertificateId: null
      });
    await assert.doesNotReject(validate('none', null));
    await assert.doesNotReject(validate('sign-and-encrypt', 'certificateId'));
    // a configuration imported (without private keys) selects none: OIBus then generates one in memory
    await assert.doesNotReject(validate('sign-and-encrypt', null));
    await assert.doesNotReject(validate('sign', ''));
  });

  it('oianalytics shows the scope for both AAD authentications', () => {
    const settings = southManifestList.find(manifest => manifest.id === 'oianalytics')!.settings;
    const specificSettings = settings.attributes.find(attribute => attribute.key === 'specificSettings') as OIBusObjectAttribute;
    const scopeCondition = specificSettings.enablingConditions.find(condition => condition.targetPathFromRoot === 'scope');
    assert.deepStrictEqual(scopeCondition?.values, ['aad-client-secret', 'aad-certificate']);
  });
});
