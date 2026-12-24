// The sidebars are written by hand: the order of the pages is the order in which a new user needs them. The connectors come from
// src/data/connectors.js. The labels of the categories are translated in i18n/<locale>/docusaurus-plugin-content-docs/current.json;
// the pages use the `sidebar_label` (or the title) of their front matter.

import { NORTH_CONNECTORS, SOUTH_CONNECTORS } from './src/data/connectors.js';

const CONNECTOR_CATEGORIES = [
  { id: 'iot', label: 'Industrial protocols' },
  { id: 'database', label: 'Databases and historians' },
  { id: 'file', label: 'Files and storage' },
  { id: 'api', label: 'Web APIs' },
  { id: 'debug', label: 'Diagnostics' }
];

const connectorCategories = (direction, connectors) =>
  CONNECTOR_CATEGORIES.map(category => ({
    type: 'category',
    label: category.label,
    // The same labels are used for the South and North connectors: their translation keys must be different
    key: `${direction}-${category.id}`,
    items: connectors
      .filter(connector => connector.category === category.id)
      .map(connector => `guide/${direction}-connectors/${connector.id}`)
  })).filter(category => category.items.length > 0);

/** @type {import('@docusaurus/plugin-content-docs').SidebarsConfig} */
export default {
  guideSidebar: [
    'guide/index',
    'guide/whats-new',
    {
      type: 'category',
      label: 'Get started',
      collapsed: false,
      items: [
        'guide/getting-started/installation',
        'guide/getting-started/first-access',
        'guide/getting-started/first-data-flow',
        'guide/getting-started/upgrade'
      ]
    },
    {
      type: 'category',
      label: 'Concepts',
      collapsed: false,
      items: ['guide/concepts/data-flow', 'guide/concepts/industrial-networks', 'guide/concepts/glossary']
    },
    {
      type: 'category',
      label: 'Collect and transform',
      items: [
        'guide/data-flow/scan-modes',
        'guide/data-flow/transformers',
        'guide/data-flow/custom-transformers',
        'guide/data-flow/history-queries',
        'guide/data-flow/history-tuning'
      ]
    },
    {
      type: 'category',
      label: 'Administration',
      items: [
        'guide/administration/engine-settings',
        'guide/administration/oianalytics-registration',
        'guide/administration/monitoring',
        'guide/administration/audit-trail',
        'guide/administration/config-export-import',
        'guide/administration/init-file',
        'guide/administration/mass-deployment',
        'guide/administration/sizing',
        'guide/administration/launcher'
      ]
    },
    {
      type: 'category',
      label: 'Security',
      items: [
        'guide/security/overview',
        'guide/security/certificates',
        'guide/security/allowed-addresses',
        'guide/security/tls-inventory',
        'guide/security/sbom',
        'guide/security/vulnerability-disclosure'
      ]
    },
    'guide/troubleshooting'
  ],
  connectorsSidebar: [
    'guide/connectors',
    {
      type: 'category',
      label: 'South connectors',
      collapsible: false,
      items: [
        'guide/south-connectors/common-settings',
        'guide/south-connectors/explore-and-sync',
        ...connectorCategories('south', SOUTH_CONNECTORS)
      ]
    },
    {
      type: 'category',
      label: 'North connectors',
      collapsible: false,
      items: ['guide/north-connectors/common-settings', ...connectorCategories('north', NORTH_CONNECTORS)]
    }
  ],
  useCasesSidebar: [
    'use-cases/index',
    'use-cases/use-case-opcua',
    'use-cases/use-case-modbus',
    'use-cases/use-case-ads',
    'use-cases/use-case-mssql',
    'use-cases/use-case-pi',
    'use-cases/use-case-ip21',
    'use-cases/use-case-advanced'
  ],
  developerSidebar: [
    'developer/index',
    'developer/building',
    'developer/local-test-stack',
    'developer/docker',
    {
      type: 'category',
      label: 'Create a connector',
      collapsed: false,
      items: ['developer/create-connector/presentation', 'developer/create-connector/manifest', 'developer/create-connector/class']
    },
    'developer/release'
  ]
};
