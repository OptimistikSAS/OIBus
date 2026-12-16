import type { SouthConnectorManifest } from '../../../shared/model/connector/south-manifest.model';

const manifest: SouthConnectorManifest = {
  id: 'ftp',
  serverIdentity: 'x509',
  category: 'file',
  modes: {
    subscription: false,
    lastPoint: false,
    lastFile: true,
    history: false
  },
  settings: {
    type: 'object',
    key: 'settings',
    translationKey: 'configuration.oibus.manifest.south.settings',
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
        translationKey: 'configuration.oibus.manifest.south.ftp.host',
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
        translationKey: 'configuration.oibus.manifest.south.ftp.port',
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
        translationKey: 'configuration.oibus.manifest.south.ftp.encryption',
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
        translationKey: 'configuration.oibus.manifest.south.ftp.certificate-validation',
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
        translationKey: 'configuration.oibus.manifest.south.ftp.trusted-certificate-id',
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
        translationKey: 'configuration.oibus.manifest.south.ftp.authentication',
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
        translationKey: 'configuration.oibus.manifest.south.ftp.username',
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
        translationKey: 'configuration.oibus.manifest.south.ftp.password',
        validators: [],
        displayProperties: {
          row: 3,
          columns: 4,
          displayInViewMode: false
        }
      },
      {
        type: 'number',
        key: 'retryInterval',
        translationKey: 'configuration.oibus.manifest.south.ftp.retry-interval',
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
            arguments: ['60000']
          }
        ],
        displayProperties: {
          row: 4,
          columns: 4,
          displayInViewMode: true
        }
      }
    ]
  },
  items: {
    type: 'array',
    key: 'items',
    translationKey: 'configuration.oibus.manifest.south.items',
    paginate: true,
    numberOfElementPerPage: 20,
    validators: [],
    rootAttribute: {
      type: 'object',
      key: 'item',
      translationKey: 'configuration.oibus.manifest.south.items.item',
      displayProperties: {
        visible: true,
        wrapInBox: false
      },
      enablingConditions: [],
      validators: [],
      attributes: [
        {
          type: 'string',
          key: 'name',
          translationKey: 'configuration.oibus.manifest.south.items.name',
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
          type: 'boolean',
          key: 'enabled',
          translationKey: 'configuration.oibus.manifest.south.items.enabled',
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
          type: 'scan-mode',
          key: 'scanMode',
          acceptableType: 'POLL',
          translationKey: 'configuration.oibus.manifest.south.items.scan-mode',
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
          type: 'object',
          key: 'settings',
          translationKey: 'configuration.oibus.manifest.south.items.settings',
          displayProperties: {
            visible: true,
            wrapInBox: true
          },
          enablingConditions: [
            {
              referralPathFromRoot: 'preserveFiles',
              targetPathFromRoot: 'ignoreModifiedDate',
              values: [true]
            }
          ],
          validators: [],
          attributes: [
            {
              type: 'string',
              key: 'remoteFolder',
              translationKey: 'configuration.oibus.manifest.south.items.ftp.remote-folder',
              defaultValue: '/remote-folder',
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
              type: 'string',
              key: 'regex',
              translationKey: 'configuration.oibus.manifest.south.items.ftp.regex',
              defaultValue: '.*.csv',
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
              key: 'minAge',
              translationKey: 'configuration.oibus.manifest.south.items.ftp.min-age',
              defaultValue: 1000,
              unit: 'ms',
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
              type: 'boolean',
              key: 'preserveFiles',
              translationKey: 'configuration.oibus.manifest.south.items.ftp.preserve-files',
              defaultValue: true,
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
              type: 'boolean',
              key: 'ignoreModifiedDate',
              translationKey: 'configuration.oibus.manifest.south.items.ftp.ignore-modified-date',
              defaultValue: false,
              validators: [
                {
                  type: 'REQUIRED',
                  arguments: []
                }
              ],
              displayProperties: {
                row: 1,
                columns: 4,
                displayInViewMode: false
              }
            },
            {
              type: 'number',
              key: 'maxFiles',
              translationKey: 'configuration.oibus.manifest.south.items.ftp.max-files',
              defaultValue: 0,
              unit: null,
              validators: [
                {
                  type: 'REQUIRED',
                  arguments: []
                },
                {
                  type: 'MINIMUM',
                  arguments: ['0']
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
              key: 'maxSize',
              translationKey: 'configuration.oibus.manifest.south.items.ftp.max-size',
              defaultValue: 0,
              unit: 'MB',
              validators: [
                {
                  type: 'REQUIRED',
                  arguments: []
                },
                {
                  type: 'MINIMUM',
                  arguments: ['0']
                }
              ],
              displayProperties: {
                row: 2,
                columns: 4,
                displayInViewMode: true
              }
            },
            {
              type: 'boolean',
              key: 'recursive',
              translationKey: 'configuration.oibus.manifest.south.items.ftp.recursive',
              defaultValue: false,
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
            }
          ]
        }
      ]
    }
  }
};
export default manifest;
