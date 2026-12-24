// Writes the documentation of the latest OIBus version for the AI assistants, next to the public site: `llms.txt` lists its pages
// with their description (https://llmstxt.org), `llms-full.txt` holds their content. Both come from the pages, so they never
// drift from the site.

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const INTRODUCTION = `# OIBus

> OIBus is a free, open source industrial data collection software. It collects data from PLCs, OPC servers, historians, SQL
> databases, files and APIs (South connectors), stores and transforms it, and sends it to the cloud, databases, brokers, files or
> industrial systems (North connectors).

OIBus is developed by Optimistik under the European Union Public Licence (EUPL). It runs on premises, close to the machines, on
Windows, Linux, macOS and Docker, and is configured from a web interface, without code. It polls or subscribes to data sources,
retrieves their history, and keeps the data on disk while a destination cannot be reached (store and forward).
`;

const LINKS = `## Source code

- [Repository](https://github.com/OptimistikSAS/OIBus): source code, issues and discussions
- [Releases](https://github.com/OptimistikSAS/OIBus/releases): installers, archives and changelogs
- [OpenAPI specification](https://github.com/OptimistikSAS/OIBus/blob/main/documentation/docs/api/openapi.json): public API of OIBus
- [Documentation of OIBus 3.9](https://oibus.optimistik.com/docs/3.9/guide/): previous version
`;

const SECTIONS = {
  guideSidebar: 'Guide',
  connectorsSidebar: 'Connectors',
  useCasesSidebar: 'Use cases',
  developerSidebar: 'Developer guide'
};

/** The ids of the pages of a sidebar, in their order. */
const pagesOf = items =>
  items.flatMap(item => {
    if (item.type === 'category') return pagesOf(item.items);
    return item.type === 'doc' || item.type === 'ref' ? [item.id] : [];
  });

/** The Markdown of a page, without what only the site can render: front matter, imports, heading ids. */
const toMarkdown = source =>
  source
    .replace(/^---\n[\s\S]*?\n---\n/, '')
    .replace(/^import .*;?\n/gm, '')
    .replace(/\s*\{#[\w-]+\}$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

export default function llmsTxtPlugin(context) {
  let sections = [];
  const { siteDir, siteConfig, i18n } = context;

  return {
    name: 'llms-txt-plugin',

    async allContentLoaded({ allContent }) {
      const { loadedVersions } = allContent['docusaurus-plugin-content-docs'].default;
      const { docs, sidebars } = loadedVersions.find(version => version.versionName === 'current');
      const docsById = new Map(docs.map(doc => [doc.id, doc]));
      const api = docs.filter(doc => doc.id.startsWith('api/'));
      sections = [
        ...Object.entries(SECTIONS).map(([sidebar, title]) => ({ title, docs: pagesOf(sidebars[sidebar]).map(id => docsById.get(id)) })),
        { title: 'API', docs: api }
      ];
    },

    async postBuild({ outDir }) {
      if (i18n.currentLocale !== i18n.defaultLocale) return;
      const url = doc => new URL(doc.permalink, siteConfig.url).href;

      const index = sections.map(
        ({ title, docs }) => `## ${title}\n\n${docs.map(doc => `- [${doc.title}](${url(doc)}): ${doc.description}`).join('\n')}\n`
      );
      await writeFile(path.join(outDir, 'llms.txt'), [INTRODUCTION, ...index, LINKS].join('\n'));

      const pages = await Promise.all(
        sections
          .flatMap(({ docs }) => docs)
          .map(async doc => {
            const source = await readFile(doc.source.replace('@site', siteDir), 'utf8');
            const markdown = toMarkdown(source);
            const heading = markdown.startsWith('# ') ? '' : `# ${doc.title}\n\n`;
            return `<!-- ${url(doc)} -->\n\n${heading}${markdown}\n`;
          })
      );
      await writeFile(path.join(outDir, 'llms-full.txt'), [INTRODUCTION, ...pages].join('\n---\n\n'));
    }
  };
}
