import type { NorthConnectorManifest } from '../../../shared/model/connector/north-manifest.model';

const manifest: NorthConnectorManifest = {
  id: 'mqtt',
  serverIdentity: 'x509',
  category: 'iot',
  types: ['mqtt'],
  settings: {
    type: 'object',
    key: 'settings',
    translationKey: 'configuration.oibus.manifest.north.settings',
    displayProperties: {
      visible: true,
      wrapInBox: false
    },
    enablingConditions: [
      {
        referralPathFromRoot: 'certificateValidation',
        targetPathFromRoot: 'trustedCertificateId',
        values: ['trusted']
      },
      {
        referralPathFromRoot: 'qos',
        targetPathFromRoot: 'persistent',
        values: ['1', '2']
      }
    ],
    validators: [],
    attributes: [
      {
        type: 'string',
        key: 'url',
        translationKey: 'configuration.oibus.manifest.north.mqtt.url',
        defaultValue: null,
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          },
          {
            type: 'PATTERN',
            arguments: ['^(mqtt:\\/\\/|mqtts:\\/\\/|tcp:\\/\\/|tls:\\/\\/|ws:\\/\\/|wss:\\/\\/).*']
          }
        ],
        displayProperties: {
          row: 0,
          columns: 6,
          displayInViewMode: true
        }
      },
      {
        type: 'string-select',
        key: 'qos',
        translationKey: 'configuration.oibus.manifest.north.mqtt.qos',
        defaultValue: '1',
        selectableValues: ['0', '1', '2'],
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
        type: 'boolean',
        key: 'persistent',
        translationKey: 'configuration.oibus.manifest.north.mqtt.persistent',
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
        type: 'object',
        key: 'authentication',
        translationKey: 'configuration.oibus.manifest.north.mqtt.authentication.title',
        displayProperties: {
          visible: true,
          wrapInBox: false
        },
        enablingConditions: [
          {
            referralPathFromRoot: 'type',
            targetPathFromRoot: 'username',
            values: ['basic']
          },
          {
            referralPathFromRoot: 'type',
            targetPathFromRoot: 'password',
            values: ['basic']
          },
          {
            referralPathFromRoot: 'type',
            targetPathFromRoot: 'certificateId',
            values: ['cert']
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
            type: 'string-select',
            key: 'type',
            translationKey: 'configuration.oibus.manifest.north.mqtt.authentication',
            defaultValue: 'none',
            selectableValues: ['none', 'basic', 'cert'],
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
            key: 'username',
            translationKey: 'configuration.oibus.manifest.north.mqtt.authentication.username',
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
            key: 'password',
            translationKey: 'configuration.oibus.manifest.north.mqtt.authentication.password',
            validators: [],
            displayProperties: {
              row: 1,
              columns: 4,
              displayInViewMode: true
            }
          },
          {
            type: 'certificate',
            key: 'certificateId',
            translationKey: 'configuration.oibus.manifest.north.mqtt.authentication.certificate-id',
            purpose: 'client-authentication',
            // not required: a configuration imported (without private keys) selects none, the connector then refusing to connect
            // and the home page warning about it (client-certificate-missing)
            validators: [],
            displayProperties: {
              row: 1,
              columns: 4,
              displayInViewMode: true
            }
          }
        ]
      },
      {
        type: 'string-select',
        key: 'certificateValidation',
        translationKey: 'configuration.oibus.manifest.north.mqtt.certificate-validation',
        defaultValue: 'standard',
        selectableValues: ['standard', 'trusted'],
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          }
        ],
        displayProperties: {
          row: 2,
          columns: 4,
          displayInViewMode: true
        }
      },
      {
        type: 'certificate',
        key: 'trustedCertificateId',
        translationKey: 'configuration.oibus.manifest.north.mqtt.trusted-certificate-id',
        purpose: 'trust',
        validators: [],
        displayProperties: {
          row: 2,
          columns: 4,
          displayInViewMode: true
        }
      },
      {
        type: 'number',
        key: 'reconnectPeriod',
        translationKey: 'configuration.oibus.manifest.north.mqtt.reconnect-period',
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
          row: 2,
          columns: 4,
          displayInViewMode: true
        }
      },
      {
        type: 'number',
        key: 'connectTimeout',
        translationKey: 'configuration.oibus.manifest.north.mqtt.connect-timeout',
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
          row: 2,
          columns: 4,
          displayInViewMode: true
        }
      }
    ]
  }
};
export default manifest;
