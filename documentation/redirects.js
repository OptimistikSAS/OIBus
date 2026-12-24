// The former addresses of the pages, on the public site: the links of other sites, of the search engines and of the previous
// versions of OIBus keep working. Add an entry when a page moves. The anchors are kept by the redirection.

const guide = path => `/docs/guide/${path}`;

const MOVED_PAGES = {
  // The guide was organised by getting started, engine and advanced until 3.9
  'getting-started/installation': ['installation'],
  'getting-started/first-access': ['installation/first-access'],
  'getting-started/upgrade': ['installation/migrate'],
  'administration/oianalytics-registration': ['installation/oianalytics'],
  'administration/init-file': ['installation/init-file'],
  'administration/mass-deployment': ['installation/disk-image'],
  'administration/engine-settings': ['engine/engine-settings'],
  'administration/monitoring': ['engine/monitoring'],
  'administration/audit-trail': ['engine/audit-trail'],
  'administration/config-export-import': ['engine/config-export-import'],
  'administration/sizing': ['advanced/oibus-data-rate'],
  'administration/launcher': ['advanced/oibus-launcher'],
  'data-flow/transformers': ['engine/transformers'],
  'data-flow/scan-modes': ['engine/scan-modes'],
  'data-flow/history-queries': ['history-queries'],
  'data-flow/history-tuning': ['advanced/history-query-timing'],
  'security/overview': ['advanced/oibus-security'],
  'security/certificates': ['engine/certificates'],
  'security/allowed-addresses': ['engine/allowed-addresses', 'engine/ip-filters'],
  'security/tls-inventory': ['advanced/tls-inventory'],
  'security/sbom': ['advanced/oibus-sbom'],
  'security/vulnerability-disclosure': ['advanced/vulnerability-disclosure']
};

// The generated indexes of the categories
const CATEGORY_INDEXES = {
  '/docs/guide/': ['/docs/category/advanced', '/docs/category/engine'],
  '/docs/guide/getting-started/installation': ['/docs/category/getting-started'],
  '/docs/guide/connectors': ['/docs/category/south-connectors', '/docs/category/north-connectors'],
  '/docs/developer/create-connector/presentation': ['/docs/category/create-a-connector']
};

// The OIBus Agent only exists with OIBus 3
const OIBUS_AGENT_PAGES = ['installation', 'odbc', 'oledb', 'opc', 'osisoft-pi'];

export default [
  ...Object.entries(MOVED_PAGES).map(([to, from]) => ({ to: guide(to), from: from.map(guide) })),
  ...Object.entries(CATEGORY_INDEXES).map(([to, from]) => ({ to, from })),
  ...OIBUS_AGENT_PAGES.map(page => ({ to: `/docs/3.9/guide/oibus-agent/${page}`, from: guide(`oibus-agent/${page}`) })),
  { to: '/docs/3.9/category/oibus-agent', from: '/docs/category/oibus-agent' }
];
