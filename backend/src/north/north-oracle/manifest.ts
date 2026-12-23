import type { NorthConnectorManifest } from '../../../shared/model/connector/north-manifest.model';

const manifest: NorthConnectorManifest = {
  id: 'oracle',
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
        translationKey: 'configuration.oibus.manifest.north.oracle.connection-settings.title',
        displayProperties: {
          visible: true,
          wrapInBox: true
        },
        enablingConditions: [
          {
            referralPathFromRoot: 'thickMode',
            targetPathFromRoot: 'oracleClient',
            values: [true]
          },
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
            type: 'boolean',
            key: 'thickMode',
            translationKey: 'configuration.oibus.manifest.north.oracle.connection-settings.thick-mode',
            defaultValue: false,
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
            key: 'oracleClient',
            translationKey: 'configuration.oibus.manifest.north.oracle.connection-settings.oracle-client',
            defaultValue: null,
            validators: [
              {
                type: 'REQUIRED',
                arguments: []
              }
            ],
            displayProperties: {
              row: 0,
              columns: 8,
              displayInViewMode: true
            }
          },
          {
            type: 'string',
            key: 'host',
            translationKey: 'configuration.oibus.manifest.north.oracle.connection-settings.host',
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
            key: 'port',
            translationKey: 'configuration.oibus.manifest.north.oracle.connection-settings.port',
            defaultValue: 1521,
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
              row: 1,
              columns: 3,
              displayInViewMode: true
            }
          },
          {
            type: 'number',
            key: 'connectionTimeout',
            translationKey: 'configuration.oibus.manifest.north.oracle.connection-settings.connection-timeout',
            unit: 'ms',
            defaultValue: 15000,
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
            key: 'database',
            translationKey: 'configuration.oibus.manifest.north.oracle.connection-settings.database',
            defaultValue: null,
            validators: [
              {
                type: 'REQUIRED',
                arguments: []
              }
            ],
            displayProperties: {
              row: 2,
              columns: 6,
              displayInViewMode: true
            }
          },
          {
            type: 'string',
            key: 'username',
            translationKey: 'configuration.oibus.manifest.north.oracle.connection-settings.username',
            defaultValue: null,
            validators: [],
            displayProperties: {
              row: 2,
              columns: 3,
              displayInViewMode: true
            }
          },
          {
            type: 'secret',
            key: 'password',
            translationKey: 'configuration.oibus.manifest.north.oracle.connection-settings.password',
            validators: [],
            displayProperties: {
              row: 2,
              columns: 3,
              displayInViewMode: false
            }
          },
          {
            type: 'number',
            key: 'idleTimeout',
            translationKey: 'configuration.oibus.manifest.north.oracle.connection-settings.idle-timeout',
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
              row: 3,
              columns: 3,
              displayInViewMode: false
            }
          },
          {
            type: 'boolean',
            key: 'sslMode',
            translationKey: 'configuration.oibus.manifest.north.oracle.connection-settings.ssl-mode',
            defaultValue: false,
            validators: [
              {
                type: 'REQUIRED',
                arguments: []
              }
            ],
            displayProperties: {
              row: 4,
              columns: 3,
              displayInViewMode: true
            }
          },
          {
            type: 'string-select',
            key: 'certificateValidation',
            translationKey: 'configuration.oibus.manifest.north.oracle.connection-settings.certificate-validation',
            defaultValue: 'standard',
            selectableValues: ['standard', 'trusted'],
            validators: [
              {
                type: 'REQUIRED',
                arguments: []
              }
            ],
            displayProperties: {
              row: 4,
              columns: 3,
              displayInViewMode: true
            }
          },
          {
            type: 'certificate',
            key: 'trustedCertificateId',
            translationKey: 'configuration.oibus.manifest.north.oracle.connection-settings.trusted-certificate-id',
            purpose: 'trust',
            validators: [],
            displayProperties: {
              row: 4,
              columns: 6,
              displayInViewMode: true
            }
          }
        ]
      },
      {
        type: 'number',
        key: 'requestTimeout',
        translationKey: 'configuration.oibus.manifest.north.oracle.request-timeout',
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
