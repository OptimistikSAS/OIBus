import type { NorthConnectorManifest } from '../../../shared/model/connector/north-manifest.model';

const manifest: NorthConnectorManifest = {
  id: 'sqlite',
  category: 'database',
  types: ['sql'],
  settings: {
    type: 'object',
    key: 'settings',
    translationKey: 'configuration.oibus.manifest.north.settings',
    displayProperties: {
      visible: true,
      wrapInBox: false
    },
    enablingConditions: [],
    validators: [],
    attributes: [
      {
        type: 'string',
        key: 'databasePath',
        defaultValue: './test.db',
        translationKey: 'configuration.oibus.manifest.north.sqlite.database-path',
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          }
        ],
        displayProperties: {
          row: 0,
          columns: 12,
          displayInViewMode: true
        }
      },
      {
        type: 'number',
        key: 'lockTimeout',
        translationKey: 'configuration.oibus.manifest.north.sqlite.lock-timeout',
        unit: 'ms',
        defaultValue: 5000,
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          },
          {
            type: 'MINIMUM',
            arguments: ['0']
          },
          {
            type: 'MAXIMUM',
            arguments: ['60000']
          }
        ],
        displayProperties: {
          row: 1,
          columns: 3,
          displayInViewMode: true
        }
      }
    ]
  }
};

export default manifest;
