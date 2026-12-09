import type { NorthConnectorManifest } from '../../../shared/model/connector/north-manifest.model';

const manifest: NorthConnectorManifest = {
  id: 'aws-s3',
  category: 'file',
  types: ['file'],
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
        key: 'bucket',
        translationKey: 'configuration.oibus.manifest.north.aws-s3.bucket',
        defaultValue: null,
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          }
        ],
        displayProperties: {
          row: 0,
          columns: 4,
          displayInViewMode: true
        }
      },
      {
        type: 'string',
        key: 'region',
        translationKey: 'configuration.oibus.manifest.north.aws-s3.region',
        defaultValue: 'eu-west-3',
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          }
        ],
        displayProperties: {
          row: 0,
          columns: 4,
          displayInViewMode: true
        }
      },
      {
        type: 'string',
        key: 'folder',
        translationKey: 'configuration.oibus.manifest.north.aws-s3.folder',
        defaultValue: null,
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          }
        ],
        displayProperties: {
          row: 0,
          columns: 4,
          displayInViewMode: true
        }
      },
      {
        type: 'string',
        key: 'accessKey',
        translationKey: 'configuration.oibus.manifest.north.aws-s3.access-key',
        defaultValue: null,
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          }
        ],
        displayProperties: {
          row: 1,
          columns: 4,
          displayInViewMode: true
        }
      },
      {
        type: 'secret',
        key: 'secretKey',
        translationKey: 'configuration.oibus.manifest.north.aws-s3.secret-key',
        validators: [],
        displayProperties: {
          row: 1,
          columns: 4,
          displayInViewMode: true
        }
      },
      {
        type: 'proxy',
        key: 'proxy',
        translationKey: 'configuration.oibus.manifest.proxy.title',
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          }
        ],
        displayProperties: {
          visible: true,
          wrapInBox: true
        }
      }
    ]
  }
};

export default manifest;
