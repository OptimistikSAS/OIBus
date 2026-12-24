import { themes } from 'prism-react-renderer';

import packageInfo from './package.json';
import llmsTxtPlugin from './plugins/llms-txt.js';
import resolveFallbackLink from './plugins/resolve-fallback-link.js';
import redirects from './redirects.js';
import { NORTH_CONNECTORS, SOUTH_CONNECTORS } from './src/data/connectors.js';

const { github: lightCodeTheme, vsDark: darkCodeTheme } = themes;

const docsBuildTarget = process.env.DOCS_BUILD_TARGET === 'embedded' ? 'embedded' : 'public';
const isPublic = docsBuildTarget === 'public';

/** @type {import('@docusaurus/types').Config} */
export default {
  title: 'OIBus',
  url: 'https://oibus.optimistik.com/',
  // The embedded build is served by the OIBus backend under the '/documentation' path prefix
  // (see backend/src/web-server/web-server.ts), so root-absolute asset/link references need that
  // prefix baked in - otherwise they'd resolve against the OIBus app's own root instead.
  baseUrl: isPublic ? '/' : '/documentation/',
  favicon: 'img/favicon.ico',
  // What only the public site needs (domain, robots.txt, image of the shared links) is left out of OIBus
  staticDirectories: isPublic ? ['static', 'static-public'] : ['static'],
  tagline: 'Open source industrial data collection',
  onBrokenLinks: 'throw',
  onBrokenAnchors: 'warn',
  markdown: {
    hooks: {
      onBrokenMarkdownLinks: resolveFallbackLink,
      // Building the fr locale's use-case pages intermittently reports a handful of real,
      // on-disk SVG images (e.g. static/img/use-cases/opcua-oia.svg) as unresolvable - a
      // non-deterministic MDX/webpack asset-resolution race under a multi-locale build (the same
      // exact reference reliably resolves when building the default locale alone). Warn instead
      // of hard-failing, rather than block every build on
      // an intermittent upstream race unrelated to the actual content or image path.
      onBrokenMarkdownImages: 'warn'
    }
  },

  organizationName: 'OptimistikSAS',
  projectName: 'OIBus',

  i18n: {
    defaultLocale: 'en',
    locales: ['en', 'fr', 'zh']
  },

  headTags: [
    // Structured data: what OIBus is, for the search engines and the assistants
    {
      tagName: 'script',
      attributes: { type: 'application/ld+json' },
      innerHTML: JSON.stringify({
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'Organization',
            '@id': 'https://optimistik.com/#organization',
            name: 'Optimistik',
            url: 'https://optimistik.com'
          },
          {
            '@type': 'WebSite',
            '@id': 'https://oibus.optimistik.com/#website',
            name: 'OIBus',
            url: 'https://oibus.optimistik.com/',
            inLanguage: ['en', 'fr', 'zh'],
            publisher: { '@id': 'https://optimistik.com/#organization' }
          },
          {
            '@type': 'SoftwareApplication',
            '@id': 'https://oibus.optimistik.com/#software',
            name: 'OIBus',
            alternateName: 'OIBus industrial data collector',
            description:
              'Open source industrial data collection software. OIBus collects data from PLCs, OPC UA and OPC Classic servers, historians, SQL databases, files, MQTT brokers and REST APIs, and sends it to OIAnalytics, the cloud, databases, brokers and industrial systems.',
            applicationCategory: 'BusinessApplication',
            applicationSubCategory: 'Industrial IoT data collection',
            operatingSystem: 'Windows, Linux, macOS, Docker',
            softwareVersion: packageInfo.version,
            url: 'https://oibus.optimistik.com/',
            downloadUrl: 'https://github.com/OptimistikSAS/OIBus/releases',
            sameAs: ['https://github.com/OptimistikSAS/OIBus', 'https://www.linkedin.com/showcase/oibus-by-optimistik'],
            license: 'https://interoperable-europe.ec.europa.eu/collection/eupl/eupl-text-eupl-12',
            isAccessibleForFree: true,
            offers: { '@type': 'Offer', price: '0', priceCurrency: 'EUR' },
            author: { '@id': 'https://optimistik.com/#organization' },
            featureList: [
              ...SOUTH_CONNECTORS.map(({ name }) => `Collect data from ${name}`),
              ...NORTH_CONNECTORS.map(({ name }) => `Send data to ${name}`)
            ]
          }
        ]
      })
    },
    {
      tagName: 'link',
      attributes: { rel: 'me', href: 'https://github.com/OptimistikSAS/OIBus' }
    }
  ],

  plugins: [
    function noWebpackBarPlugin() {
      return {
        name: 'no-webpackbar-plugin',
        configureWebpack(config) {
          // webpackbar 6.x is incompatible with webpack 5.106+ (ValidationError on ProgressPlugin options).
          // Remove it here until the dependency is updated.
          config.plugins = (config.plugins || []).filter(p => p.constructor?.name !== 'WebpackBarPlugin');
          return {};
        }
      };
    },
    ...(isPublic ? [['@docusaurus/plugin-client-redirects', { redirects }], llmsTxtPlugin] : [])
  ],

  ...(!isPublic
    ? {
        themes: [
          [
            '@easyops-cn/docusaurus-search-local',
            {
              hashed: true,
              indexDocs: true,
              indexBlog: false,
              docsRouteBasePath: '/docs',
              language: ['en', 'fr', 'zh']
            }
          ]
        ]
      }
    : {}),

  presets: [
    [
      '@docusaurus/preset-classic',
      {
        docs: {
          sidebarPath: require.resolve('./sidebars.js'),
          path: 'docs',
          routeBasePath: '/docs',
          editLocalizedFiles: true,
          // The current docs (OIBus 4) are served at /docs, the frozen OIBus 3.9 docs at /docs/3.9. The embedded build
          // only documents the OIBus version it ships with: the latest one.
          lastVersion: 'current',
          versions: {
            current: { label: '4.0' },
            // The banner of an older version, whose text is in i18n/<locale>/code.json, links to the same page of the latest one
            3.9: { label: '3.9', path: '3.9', banner: 'unmaintained' }
          },
          ...(isPublic ? {} : { onlyIncludeVersions: ['current'] }),
          // `:::concept` explains a notion (see src/theme/Admonition/Types.js)
          admonitions: { keywords: ['concept'], extendDefaults: true }
        },
        blog: false,
        sitemap: {
          changefreq: 'weekly',
          priority: 0.5,
          ignorePatterns: ['/tags/**', '/search', '/*/search'],
          // The pages of OIBus 3.9 stay indexed, behind the ones of the latest version
          createSitemapItems: async ({ defaultCreateSitemapItems, ...rest }) => {
            const items = await defaultCreateSitemapItems(rest);
            return items.map(item => {
              const { pathname } = new URL(item.url);
              if (pathname.includes('/docs/3.9')) return { ...item, priority: 0.1 };
              return /^\/(fr\/|zh\/)?$/.test(pathname) ? { ...item, priority: 1 } : item;
            });
          }
        },
        theme: { customCss: [require.resolve('./src/css/custom.css')] }
      }
    ],
    [
      'redocusaurus',
      {
        openapi: {
          path: 'openapi',
          routeBasePath: '/api'
        }
      }
    ]
  ],
  themeConfig:
    /** @type {import('@docusaurus/preset-classic').ThemeConfig} */
    ({
      ...(isPublic ? { image: 'img/oibus-social-card.png' } : {}),
      // Meta tags of every page. The description and the keywords are the ones of the front matter of each page
      metadata: [
        { name: 'author', content: 'Optimistik' },
        { property: 'og:type', content: 'website' },
        { property: 'og:site_name', content: 'OIBus' },
        { name: 'twitter:card', content: 'summary_large_image' },
        { name: 'twitter:site', content: '@optimistik' }
      ],
      colorMode: { respectPrefersColorScheme: true },
      docs: { sidebar: { hideable: true } },
      navbar: {
        logo: {
          alt: 'OIBus',
          src: 'img/oibus.svg',
          width: 50,
          height: 34
        },
        items: [
          { type: 'doc', docId: 'guide/index', position: 'left', label: 'Documentation' },
          // OIBus 3.9 has no such page (see custom.css)
          { type: 'doc', docId: 'guide/connectors', position: 'left', label: 'Connectors', className: 'navbar-connectors' },
          { type: 'doc', docId: 'use-cases/index', position: 'left', label: 'Use cases' },
          { type: 'doc', docId: 'developer/index', position: 'left', label: 'Developer' },
          { type: 'doc', docId: 'api/index', position: 'left', label: 'API' },
          ...(isPublic ? [{ type: 'docsVersionDropdown', position: 'right', dropdownActiveClassDisabled: true }] : []),
          { type: 'localeDropdown', position: 'right' },
          { href: 'https://github.com/OptimistikSAS/OIBus', label: 'GitHub', position: 'right' }
        ]
      },
      footer: {
        style: 'dark',
        links: [
          {
            title: 'Documentation',
            items: [
              { label: 'What is OIBus', to: '/docs/guide/' },
              { label: 'Install OIBus', to: '/docs/guide/getting-started/installation' },
              { label: 'Connectors', to: '/docs/guide/connectors' },
              { label: 'Use cases', to: '/docs/use-cases/' }
            ]
          },
          {
            title: 'Reference',
            items: [
              { label: 'Security', to: '/docs/guide/security/overview' },
              { label: 'Troubleshooting', to: '/docs/guide/troubleshooting' },
              { label: 'Developer guide', to: '/docs/developer/' },
              { label: 'API', to: '/docs/api/' }
            ]
          },
          {
            title: 'Community',
            items: [
              { label: 'GitHub', href: 'https://github.com/OptimistikSAS/OIBus' },
              { label: 'Releases', href: 'https://github.com/OptimistikSAS/OIBus/releases' },
              { label: 'LinkedIn', href: 'https://www.linkedin.com/showcase/oibus-by-optimistik' },
              { label: 'Optimistik', href: 'https://optimistik.com' }
            ]
          }
        ],
        copyright: `Copyright © ${new Date().getFullYear()} Optimistik. Built with Docusaurus. All trademarks, logos and brand names are the property of their respective owners. All company, product and service names used in this website are for identification purposes only. Use of these names, trademarks and brands does not imply endorsement.`
      },
      ...(isPublic
        ? {
            algolia: {
              appId: 'RFGM4OD43Y',
              apiKey: '4d97db82cb5a33edb810b5798335f501',
              indexName: 'oibus-optimistik',
              contextualSearch: true,
              searchParameters: {},
              searchPagePath: 'search'
            }
          }
        : {}),
      prism: {
        theme: lightCodeTheme,
        darkTheme: darkCodeTheme,
        additionalLanguages: ['bash', 'batch', 'powershell', 'docker', 'ini', 'csv']
      }
    })
};
