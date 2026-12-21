import type { NorthConnectorManifest } from '../../../shared/model/connector/north-manifest.model';

const manifest: NorthConnectorManifest = {
  id: 'opcua',
  category: 'iot',
  serverIdentity: 'x509',
  types: ['opcua'],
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
        referralPathFromRoot: 'securityMode',
        targetPathFromRoot: 'securityPolicy',
        values: ['sign', 'sign-and-encrypt']
      },
      {
        referralPathFromRoot: 'securityMode',
        targetPathFromRoot: 'certificateId',
        values: ['sign', 'sign-and-encrypt']
      },
      {
        referralPathFromRoot: 'securityMode',
        targetPathFromRoot: 'trustedCertificateId',
        values: ['sign', 'sign-and-encrypt']
      }
    ],
    validators: [],
    attributes: [
      {
        type: 'string',
        key: 'url',
        translationKey: 'configuration.oibus.manifest.north.opcua.url',
        defaultValue: 'opc.tcp://hostname:53530/OPCUA/SimulationServer',
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          },
          {
            type: 'PATTERN',
            arguments: ['^(http:\\/\\/|opc.tcp:\\/\\/).*']
          }
        ],
        displayProperties: {
          row: 0,
          columns: 8,
          displayInViewMode: true
        }
      },
      {
        type: 'boolean',
        key: 'keepSessionAlive',
        translationKey: 'configuration.oibus.manifest.north.opcua.keep-session-alive',
        defaultValue: true,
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
        type: 'number',
        key: 'connectionTimeout',
        translationKey: 'configuration.oibus.manifest.north.opcua.connection-timeout',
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
          columns: 4,
          displayInViewMode: true
        }
      },
      {
        type: 'number',
        key: 'writeTimeout',
        translationKey: 'configuration.oibus.manifest.north.opcua.write-timeout',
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
          columns: 4,
          displayInViewMode: true
        }
      },
      {
        type: 'number',
        key: 'retryInterval',
        translationKey: 'configuration.oibus.manifest.north.opcua.retry-interval',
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
          columns: 4,
          displayInViewMode: true
        }
      },
      {
        type: 'string-select',
        key: 'securityMode',
        translationKey: 'configuration.oibus.manifest.north.opcua.security-mode',
        defaultValue: 'sign-and-encrypt',
        selectableValues: ['none', 'sign', 'sign-and-encrypt'],
        // no signature, no encryption, and the server is not authenticated
        warnedValues: ['none'],
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          }
        ],
        displayProperties: {
          row: 2,
          columns: 3,
          displayInViewMode: true
        }
      },
      {
        type: 'string-select',
        key: 'securityPolicy',
        translationKey: 'configuration.oibus.manifest.north.opcua.security-policy',
        defaultValue: 'basic256-sha256',
        selectableValues: ['none', 'basic256', 'basic128-rsa15', 'basic256-sha256', 'aes128-sha256-rsa-oaep', 'aes256-sha256-rsa-pss'],
        // deprecated by the OPC Foundation: SHA-1, and RSA PKCS#1 v1.5 for Basic128Rsa15
        warnedValues: ['basic256', 'basic128-rsa15'],
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          }
        ],
        displayProperties: {
          row: 2,
          columns: 3,
          displayInViewMode: true
        }
      },
      {
        type: 'certificate',
        key: 'trustedCertificateId',
        translationKey: 'configuration.oibus.manifest.north.opcua.trusted-certificate-id',
        purpose: 'trust',
        validators: [],
        displayProperties: {
          row: 2,
          columns: 3,
          displayInViewMode: true
        }
      },
      {
        type: 'certificate',
        key: 'certificateId',
        translationKey: 'configuration.oibus.manifest.north.opcua.certificate-id',
        purpose: 'client-authentication',
        keyTypes: ['rsa'],
        // to select with the security modes Sign and Sign and encrypt (its enabling condition): the certificate generated in
        // memory without one changes at each start, and the server would no longer trust it. Not required: a configuration
        // imported (without private keys) selects none. The form warns about it, like the home page (opcua-certificate-missing)
        validators: [],
        warnedWhenEmpty: true,
        displayProperties: {
          row: 2,
          columns: 3,
          displayInViewMode: true
        }
      },
      {
        type: 'object',
        key: 'authentication',
        translationKey: 'configuration.oibus.manifest.north.opcua.authentication.title',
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
            translationKey: 'configuration.oibus.manifest.north.opcua.authentication',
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
            translationKey: 'configuration.oibus.manifest.north.opcua.username',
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
            type: 'secret',
            key: 'password',
            translationKey: 'configuration.oibus.manifest.north.opcua.password',
            validators: [],
            displayProperties: {
              row: 0,
              columns: 4,
              displayInViewMode: true
            }
          },
          {
            type: 'certificate',
            key: 'certificateId',
            translationKey: 'configuration.oibus.manifest.north.opcua.authentication-certificate-id',
            purpose: 'client-authentication',
            keyTypes: ['rsa'],
            // to select with the certificate authentication (its enabling condition). Not required: a configuration imported
            // (without private keys) selects none, the connector then refusing to connect. The form warns about it, like the
            // home page (opcua-user-certificate-missing)
            validators: [],
            warnedWhenEmpty: true,
            displayProperties: {
              row: 0,
              columns: 4,
              displayInViewMode: true
            }
          }
        ]
      }
    ]
  }
};
export default manifest;
