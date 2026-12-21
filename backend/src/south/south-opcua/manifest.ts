import type { SouthConnectorManifest } from '../../../shared/model/connector/south-manifest.model';

const manifest: SouthConnectorManifest = {
  id: 'opcua',
  category: 'iot',
  serverIdentity: 'x509',
  modes: {
    subscription: true,
    lastPoint: true,
    lastFile: false,
    history: true
  },
  explore: true,
  discovery: {
    kind: 'tree',
    // The id, the name and the path (the display names from under the Objects folder, joined by `/`) of the node, and its
    // metadata
    recordFields: [
      'id',
      'name',
      'path',
      'nodeId',
      'type',
      'description',
      'unit',
      'min',
      'max',
      'dataType',
      'typeDefinition',
      'accessLevel',
      'historizing',
      'minimumSamplingInterval'
    ],
    defaults: {
      identityKeyFields: ['id'],
      itemFieldMapping: {
        name: '{{path}}',
        'settings.nodeId': '{{nodeId}}',
        'settings.mode': 'ha',
        'settings.haMode.aggregate': 'raw',
        'settings.timestampOrigin': 'oibus'
      }
    }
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
        translationKey: 'configuration.oibus.manifest.south.opcua.url',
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
        translationKey: 'configuration.oibus.manifest.south.opcua.keep-session-alive',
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
        translationKey: 'configuration.oibus.manifest.south.opcua.connection-timeout',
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
          columns: 6,
          displayInViewMode: true
        }
      },
      {
        type: 'number',
        key: 'retryInterval',
        translationKey: 'configuration.oibus.manifest.south.opcua.retry-interval',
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
          columns: 6,
          displayInViewMode: true
        }
      },
      {
        type: 'string-select',
        key: 'securityMode',
        translationKey: 'configuration.oibus.manifest.south.opcua.security-mode',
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
        translationKey: 'configuration.oibus.manifest.south.opcua.security-policy',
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
        translationKey: 'configuration.oibus.manifest.south.opcua.trusted-certificate-id',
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
        translationKey: 'configuration.oibus.manifest.south.opcua.certificate-id',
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
        type: 'number',
        key: 'maxParallelRun',
        translationKey: 'configuration.oibus.manifest.south.opcua.max-parallel-run',
        unit: null,
        defaultValue: 1,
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
            arguments: ['32']
          }
        ],
        displayProperties: {
          row: 3,
          columns: 6,
          displayInViewMode: true
        }
      },
      {
        type: 'number',
        key: 'readTimeout',
        translationKey: 'configuration.oibus.manifest.south.opcua.read-timeout',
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
          row: 3,
          columns: 6,
          displayInViewMode: true
        }
      },
      {
        type: 'object',
        key: 'authentication',
        translationKey: 'configuration.oibus.manifest.south.opcua.authentication.title',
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
            translationKey: 'configuration.oibus.manifest.south.opcua.authentication',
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
            translationKey: 'configuration.oibus.manifest.south.opcua.username',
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
            translationKey: 'configuration.oibus.manifest.south.opcua.password',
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
            translationKey: 'configuration.oibus.manifest.south.opcua.authentication-certificate-id',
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
      },
      {
        type: 'object',
        key: 'subscription',
        translationKey: 'configuration.oibus.manifest.south.opcua.subscription.title',
        displayProperties: {
          visible: true,
          wrapInBox: true
        },
        enablingConditions: [],
        validators: [
          {
            type: 'REQUIRED',
            arguments: []
          }
        ],
        attributes: [
          {
            type: 'number',
            key: 'publishingInterval',
            translationKey: 'configuration.oibus.manifest.south.opcua.subscription.publishing-interval',
            unit: 'ms',
            defaultValue: 150,
            validators: [
              {
                type: 'REQUIRED',
                arguments: []
              },
              {
                type: 'MINIMUM',
                arguments: ['10']
              },
              {
                type: 'MAXIMUM',
                arguments: ['3600000']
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
            key: 'maxKeepAliveCount',
            translationKey: 'configuration.oibus.manifest.south.opcua.subscription.max-keep-alive-count',
            unit: null,
            defaultValue: 10,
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
                arguments: ['1000']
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
            key: 'numberOfMessageBeforeFlush',
            translationKey: 'configuration.oibus.manifest.south.opcua.subscription.number-of-message-before-flush',
            unit: null,
            defaultValue: 1000,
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
                arguments: ['1000000']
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
            key: 'delayBetweenFlush',
            translationKey: 'configuration.oibus.manifest.south.opcua.subscription.delay-between-flush',
            unit: 'ms',
            defaultValue: 1000,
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
                arguments: ['1000000']
              }
            ],
            displayProperties: {
              row: 1,
              columns: 6,
              displayInViewMode: true
            }
          }
        ]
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
          acceptableType: 'SUBSCRIPTION_AND_POLL',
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
              referralPathFromRoot: 'mode',
              targetPathFromRoot: 'haMode',
              values: ['ha']
            },
            {
              referralPathFromRoot: 'mode',
              targetPathFromRoot: 'timestampOrigin',
              values: ['da']
            }
          ],
          validators: [],
          attributes: [
            {
              type: 'string',
              key: 'nodeId',
              translationKey: 'configuration.oibus.manifest.south.items.opcua.node-id',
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
              type: 'string-select',
              key: 'mode',
              translationKey: 'configuration.oibus.manifest.south.items.opcua.mode',
              defaultValue: 'ha',
              selectableValues: ['ha', 'da'],
              validators: [
                {
                  type: 'REQUIRED',
                  arguments: []
                }
              ],
              displayProperties: {
                row: 0,
                columns: 4,
                displayInViewMode: false
              }
            },
            {
              type: 'object',
              key: 'haMode',
              translationKey: 'configuration.oibus.manifest.south.items.opcua.ha-mode.title',
              displayProperties: {
                visible: true,
                wrapInBox: false
              },
              enablingConditions: [
                {
                  referralPathFromRoot: 'aggregate',
                  targetPathFromRoot: 'resampling',
                  values: ['average', 'minimum', 'maximum', 'count']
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
                  key: 'aggregate',
                  translationKey: 'configuration.oibus.manifest.south.items.opcua.ha-mode.aggregate',
                  defaultValue: 'raw',
                  selectableValues: ['raw', 'average', 'minimum', 'maximum', 'count'],
                  validators: [
                    {
                      type: 'REQUIRED',
                      arguments: []
                    }
                  ],
                  displayProperties: {
                    row: 0,
                    columns: 4,
                    displayInViewMode: false
                  }
                },
                {
                  type: 'string-select',
                  key: 'resampling',
                  translationKey: 'configuration.oibus.manifest.south.items.opcua.ha-mode.resampling',
                  defaultValue: 'none',
                  selectableValues: ['none', '1s', '10s', '30s', '1min', '1h', '1d'],
                  validators: [
                    {
                      type: 'REQUIRED',
                      arguments: []
                    }
                  ],
                  displayProperties: {
                    row: 0,
                    columns: 4,
                    displayInViewMode: false
                  }
                }
              ]
            },
            {
              type: 'string-select',
              key: 'timestampOrigin',
              translationKey: 'configuration.oibus.manifest.south.items.opcua.timestamp-origin',
              defaultValue: 'oibus',
              selectableValues: ['oibus', 'point', 'server'],
              validators: [
                {
                  type: 'REQUIRED',
                  arguments: []
                }
              ],
              displayProperties: {
                row: 0,
                columns: 4,
                displayInViewMode: false
              }
            }
          ]
        }
      ]
    }
  }
};
export default manifest;
