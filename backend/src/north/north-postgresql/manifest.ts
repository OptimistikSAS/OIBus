import type { NorthConnectorManifest } from '../../../shared/model/connector/north-manifest.model';

const manifest: NorthConnectorManifest = {
  id: 'postgresql',
  serverIdentity: 'x509',
  serverTrustSettingsKey: 'connectionSettings',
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
        type: 'object',
        key: 'connectionSettings',
        translationKey: 'configuration.oibus.manifest.north.postgresql.connection-settings.title',
        displayProperties: {
          visible: true,
          wrapInBox: true
        },
        enablingConditions: [
          {
            referralPathFromRoot: 'sslMode',
            targetPathFromRoot: 'certificateValidation',
            values: [true]
          },
          {
            referralPathFromRoot: 'certificateValidation',
            targetPathFromRoot: 'trustedCertificateId',
            values: ['trusted']
          }
        ],
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          }
        ],
        attributes: [
          {
            type: 'string',
            key: 'host',
            translationKey: 'configuration.oibus.manifest.north.postgresql.connection-settings.host',
            defaultValue: null,
            validators: [
              {
                type: 'REQUIRED',
                arguments: []
              }
            ],
            displayProperties: {
              row: 0,
              columns: 6,
              displayInViewMode: true
            }
          },
          {
            type: 'number',
            key: 'port',
            translationKey: 'configuration.oibus.manifest.north.postgresql.connection-settings.port',
            defaultValue: 5432,
            unit: null,
            validators: [
              {
                type: 'REQUIRED',
                arguments: []
              },
              {
                type: 'MINIMUM',
                arguments: ['1']
              },
              {
                type: 'MAXIMUM',
                arguments: ['65535']
              }
            ],
            displayProperties: {
              row: 0,
              columns: 3,
              displayInViewMode: true
            }
          },
          {
            type: 'boolean',
            key: 'sslMode',
            translationKey: 'configuration.oibus.manifest.north.postgresql.connection-settings.ssl-mode',
            defaultValue: false,
            validators: [
              {
                type: 'REQUIRED',
                arguments: []
              }
            ],
            displayProperties: {
              row: 0,
              columns: 3,
              displayInViewMode: true
            }
          },
          {
            type: 'string-select',
            key: 'certificateValidation',
            translationKey: 'configuration.oibus.manifest.north.postgresql.connection-settings.certificate-validation',
            defaultValue: 'standard',
            selectableValues: ['standard', 'trusted'],
            validators: [
              {
                type: 'REQUIRED',
                arguments: []
              }
            ],
            displayProperties: {
              row: 3,
              columns: 6,
              displayInViewMode: true
            }
          },
          {
            type: 'certificate',
            key: 'trustedCertificateId',
            translationKey: 'configuration.oibus.manifest.north.postgresql.connection-settings.trusted-certificate-id',
            purpose: 'trust',
            validators: [],
            displayProperties: {
              row: 3,
              columns: 6,
              displayInViewMode: true
            }
          },
          {
            type: 'string',
            key: 'database',
            translationKey: 'configuration.oibus.manifest.north.postgresql.connection-settings.database',
            defaultValue: null,
            validators: [
              {
                type: 'REQUIRED',
                arguments: []
              }
            ],
            displayProperties: {
              row: 1,
              columns: 6,
              displayInViewMode: true
            }
          },
          {
            type: 'number',
            key: 'connectionTimeout',
            translationKey: 'configuration.oibus.manifest.north.postgresql.connection-settings.connection-timeout',
            unit: 'ms',
            defaultValue: 10000,
            validators: [
              {
                type: 'REQUIRED',
                arguments: []
              },
              {
                type: 'MINIMUM',
                arguments: ['100']
              },
              {
                type: 'MAXIMUM',
                arguments: ['30000']
              }
            ],
            displayProperties: {
              row: 1,
              columns: 3,
              displayInViewMode: true
            }
          },
          {
            type: 'string',
            key: 'username',
            translationKey: 'configuration.oibus.manifest.north.postgresql.connection-settings.username',
            defaultValue: null,
            validators: [],
            displayProperties: {
              row: 2,
              columns: 6,
              displayInViewMode: true
            }
          },
          {
            type: 'secret',
            key: 'password',
            translationKey: 'configuration.oibus.manifest.north.postgresql.connection-settings.password',
            validators: [],
            displayProperties: {
              row: 2,
              columns: 6,
              displayInViewMode: false
            }
          },
          {
            type: 'number',
            key: 'idleTimeout',
            translationKey: 'configuration.oibus.manifest.north.postgresql.connection-settings.idle-timeout',
            unit: 'ms',
            defaultValue: 30000,
            validators: [
              {
                type: 'REQUIRED',
                arguments: []
              },
              {
                type: 'MINIMUM',
                arguments: ['1000']
              },
              {
                type: 'MAXIMUM',
                arguments: ['3600000']
              }
            ],
            displayProperties: {
              row: 1,
              columns: 3,
              displayInViewMode: false
            }
          }
        ]
      },
      {
        type: 'number',
        key: 'requestTimeout',
        translationKey: 'configuration.oibus.manifest.north.postgresql.request-timeout',
        unit: 'ms',
        defaultValue: 15000,
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          },
          {
            type: 'MINIMUM',
            arguments: ['100']
          },
          {
            type: 'MAXIMUM',
            arguments: ['3600000']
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
