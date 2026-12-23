import type { NorthConnectorManifest } from '../../../shared/model/connector/north-manifest.model';

const manifest: NorthConnectorManifest = {
  id: 'ftp',
  serverIdentity: 'x509',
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
    enablingConditions: [
      {
        referralPathFromRoot: 'encryption',
        targetPathFromRoot: 'certificateValidation',
        values: ['explicit', 'implicit']
      },
      {
        referralPathFromRoot: 'certificateValidation',
        targetPathFromRoot: 'trustedCertificateId',
        values: ['trusted']
      },
      {
        referralPathFromRoot: 'authentication',
        targetPathFromRoot: 'username',
        values: ['password']
      },
      {
        referralPathFromRoot: 'authentication',
        targetPathFromRoot: 'password',
        values: ['password']
      }
    ],
    validators: [],
    attributes: [
      {
        type: 'string',
        key: 'host',
        translationKey: 'configuration.oibus.manifest.north.ftp.host',
        defaultValue: '127.0.0.1',
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          }
        ],
        displayProperties: {
          row: 0,
          columns: 9,
          displayInViewMode: true
        }
      },
      {
        type: 'number',
        key: 'port',
        translationKey: 'configuration.oibus.manifest.north.ftp.port',
        defaultValue: 21,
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
        type: 'string-select',
        key: 'encryption',
        translationKey: 'configuration.oibus.manifest.north.ftp.encryption',
        defaultValue: 'explicit',
        selectableValues: ['none', 'explicit', 'implicit'],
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
        type: 'string-select',
        key: 'certificateValidation',
        translationKey: 'configuration.oibus.manifest.north.ftp.certificate-validation',
        defaultValue: 'standard',
        selectableValues: ['standard', 'trusted'],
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
        type: 'certificate',
        key: 'trustedCertificateId',
        translationKey: 'configuration.oibus.manifest.north.ftp.trusted-certificate-id',
        purpose: 'trust',
        validators: [],
        displayProperties: {
          row: 1,
          columns: 4,
          displayInViewMode: true
        }
      },
      {
        type: 'string-select',
        key: 'authentication',
        translationKey: 'configuration.oibus.manifest.north.ftp.authentication',
        defaultValue: 'password',
        selectableValues: ['none', 'password'],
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
        translationKey: 'configuration.oibus.manifest.north.ftp.username',
        defaultValue: '',
        validators: [],
        displayProperties: {
          row: 3,
          columns: 4,
          displayInViewMode: false
        }
      },
      {
        type: 'secret',
        key: 'password',
        translationKey: 'configuration.oibus.manifest.north.ftp.password',
        validators: [],
        displayProperties: {
          row: 3,
          columns: 4,
          displayInViewMode: false
        }
      },
      {
        type: 'string',
        key: 'remoteFolder',
        translationKey: 'configuration.oibus.manifest.north.ftp.remote-folder',
        defaultValue: '/remote-folder',
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          }
        ],
        displayProperties: {
          row: 4,
          columns: 12,
          displayInViewMode: true
        }
      }
    ]
  }
};
export default manifest;
