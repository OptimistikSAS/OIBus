import type { SouthConnectorManifest } from '../../../shared/model/connector/south-manifest.model';

const manifest: SouthConnectorManifest = {
  id: 'osisoft-pi',
  category: 'database',
  modes: {
    subscription: false,
    lastPoint: false,
    lastFile: false,
    history: true
  },
  explore: true,
  discovery: {
    kind: 'tree',
    // The id (the point name, or the full AF path of an AF attribute), the name to give the item (the point name, or the
    // path of the attribute on its PI AF Server, unique there), the full AF path, the PI point, and what PI tells of it
    recordFields: ['id', 'name', 'path', 'piPoint', 'description', 'unit', 'type', 'pointSource'],
    defaults: {
      identityKeyFields: ['id'],
      itemFieldMapping: {
        name: '{{name}}',
        'settings.type': 'point-id',
        'settings.piPoint': '{{piPoint}}'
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
    enablingConditions: [],
    validators: [],
    attributes: [
      {
        type: 'string',
        key: 'serverName',
        translationKey: 'configuration.oibus.manifest.south.osisoft-pi.server-name',
        defaultValue: null,
        validators: [],
        displayProperties: {
          row: 0,
          columns: 8,
          displayInViewMode: false
        }
      },
      {
        type: 'number',
        key: 'retryInterval',
        translationKey: 'configuration.oibus.manifest.south.osisoft-pi.retry-interval',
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
          row: 0,
          columns: 4,
          displayInViewMode: false
        }
      },
      {
        type: 'string',
        key: 'afServerName',
        translationKey: 'configuration.oibus.manifest.south.osisoft-pi.af-server-name',
        defaultValue: null,
        validators: [],
        displayProperties: {
          row: 1,
          columns: 8,
          displayInViewMode: false
        }
      },
      {
        type: 'number',
        key: 'connectionTimeout',
        translationKey: 'configuration.oibus.manifest.south.osisoft-pi.connection-timeout',
        unit: 'ms',
        defaultValue: 120000,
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
          row: 2,
          columns: 4,
          displayInViewMode: false
        }
      },
      {
        type: 'number',
        key: 'readTimeout',
        translationKey: 'configuration.oibus.manifest.south.osisoft-pi.read-timeout',
        unit: 'ms',
        defaultValue: 300000,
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
          row: 2,
          columns: 4,
          displayInViewMode: false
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
              referralPathFromRoot: 'type',
              targetPathFromRoot: 'piPoint',
              values: ['point-id']
            },
            {
              referralPathFromRoot: 'type',
              targetPathFromRoot: 'piQuery',
              values: ['point-query']
            }
          ],
          validators: [],
          attributes: [
            {
              type: 'string-select',
              key: 'type',
              translationKey: 'configuration.oibus.manifest.south.items.osisoft-pi.type',
              defaultValue: 'point-id',
              selectableValues: ['point-id', 'point-query'],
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
              key: 'piPoint',
              translationKey: 'configuration.oibus.manifest.south.items.osisoft-pi.pi-point',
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
                displayInViewMode: false
              }
            },
            {
              type: 'string',
              key: 'piQuery',
              translationKey: 'configuration.oibus.manifest.south.items.osisoft-pi.pi-query',
              defaultValue: '*',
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
              type: 'string',
              key: 'valueFilter',
              translationKey: 'configuration.oibus.manifest.south.items.osisoft-pi.value-filter',
              defaultValue: null,
              validators: [],
              displayProperties: {
                row: 1,
                columns: 8,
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
