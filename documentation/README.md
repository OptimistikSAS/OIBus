# Website

This website is built using [Docusaurus](https://docusaurus.io/), a modern static website generator.

### Installation

```
$ pnpm install
```

### Local Development

```
$ pnpm start
```

This command starts a local development server and opens up a browser window. Most changes are reflected live without having to restart the
server.

### Build

This site has two build variants, controlled by the `DOCS_BUILD_TARGET` environment variable:

```
$ pnpm run build
```

The default (**public**) build generates static content into the `build` directory, served at
`https://oibus.optimistik.com/` (base URL `/`), with Algolia-hosted search. This is what the deployment
below publishes.

```
$ pnpm run build:embedded
```

The **embedded** build (`DOCS_BUILD_TARGET=embedded`) is what the OIBus backend actually bundles and
serves locally, under the `/documentation` path prefix (see `backend/src/web-server/web-server.ts`) — this
is what powers the in-app **Help** links and the documentation viewable from a running OIBus instance with
no internet access. It differs from the public build in two ways: its base URL is `/documentation/` instead
of `/`, and it uses a local, offline search index (`@easyops-cn/docusaurus-search-local`) instead of
Algolia, since an offline instance can't reach Algolia's cloud service. It also builds straight into
`backend/dist/documentation` instead of `build`, which is exactly where the backend serves it from — so
running this one command is enough to make the "Documentation" link work locally, and it's also all that
`.github/workflows/build.yml`'s `build-documentation` job runs before the backend is packaged.

### Deployment

The public build is published to GitHub Pages (the `gh-pages` branch) by the `deploy-documentation` job of
`.github/workflows/build.yml`, when a release that is not a prerelease is built. The job calls
`.github/workflows/documentation.yml`, which also sets the version the 3.9 installation pages link to
(`src/data/version-3.9.json`) to the latest 3.9 release: never update it by hand. A 3.9 release starts the same workflow on
the tag of the latest release, to publish the site again with this link.

## Writing the documentation

The site documents two versions: `docs/` is OIBus 4, served at `/docs` and embedded in OIBus; `versioned_docs/version-3.9/`
is the frozen OIBus 3.9, served at `/docs/3.9` on the public site only. Only fix the 3.9 pages, never restyle them.

### Where a page goes

| Folder                    | Content                                                                          |
| ------------------------- | -------------------------------------------------------------------------------- |
| `guide/getting-started/`  | Install, open the interface, build a first data flow, upgrade                    |
| `guide/concepts/`         | How OIBus works, industrial networks and protocols, glossary                     |
| `guide/south-connectors/` | One page per South connector type, named after its type id (the app links to it) |
| `guide/north-connectors/` | One page per North connector type, named after its type id (the app links to it) |
| `guide/data-flow/`        | Scan modes, transformers, history queries: what happens to the data              |
| `guide/administration/`   | Engine settings, OIAnalytics registration, monitoring, deployment                |
| `guide/security/`         | Security model, certificates, allowed addresses, inventories                     |

The sidebar is written in `sidebars.js`, the catalogue of connectors (home page, connectors page, tables) in
`src/data/connectors.js`: add a new connector to both. When a page moves, add its former address to `redirects.js`, and
update the help links of the web interface (`frontend/src/app`, search for `DocsUrlService`).

### Style

- **Tone**: friendly and formal. Address the reader as "you", in the present tense and the active voice. No contractions, no
  exclamation marks, no emoji, no humour, no marketing superlatives ("seamless", "powerful", "unparalleled").
- **Answer first**: the first paragraph says what the page is about and when it is useful, in two or three short sentences
  that still make sense when quoted alone, by a search engine or an assistant. Name OIBus and the technology in it.
- **Short sentences**, one idea each. Prefer a list or a table to a long paragraph, and a numbered list for a procedure.
- **Headings** in sentence case, each with its explicit id (`## Item settings {#item-settings}`). Never change an existing id:
  the application, the other languages and other sites link to them.
- **Do not describe the interface pixel by pixel** (icons, colours, where a button is, pagination): say what to do and what
  happens. Put the names of the interface in **bold**, exactly as shown (`frontend/src/i18n/locales/en.json`), and values, paths
  and code in `code`.
- **Vocabulary**: _South connector_, _North connector_, _item_, _group_, _scan mode_, _transformer_, _cache_, _history query_,
  _record list_, _certificate store_, _certification authority_, _web interface_, _data folder_. Write _OPC UA_, _OPC Classic_,
  _OLE DB_, _OIAnalytics_, _SQL Server_. Use the ® and ™ marks in the page title and at the first mention only.
- **British spelling** (synchronise, behaviour, centralise), as the existing pages.
- **Upgrade notes** (what changes for an OIBus 3.9) go to `guide/getting-started/upgrade.mdx` only, never in a feature page.

### Boxes

| Box          | Use it for                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| `:::concept` | Explain a notion a newcomer may not know (a protocol, a network term, a piece of logic). Give it a title |
| `:::info`    | A fact worth knowing which is not in the main path                                                       |
| `:::tip`     | A recommendation                                                                                         |
| `:::warning` | Something that may surprise, or be hard to undo                                                          |
| `:::danger`  | A risk of losing data or of weakening security                                                           |

At most two boxes in a row, and no box for what belongs in the text. A concept box is short (up to 120 words) and stands alone.

### Front matter

Every page has:

```yaml
---
title: MQTT South connector # unique in the site: the browser tab and the search results
sidebar_label: MQTT # when it differs from the title
description: Subscribe to the topics of an MQTT broker with OIBus, … # 110 to 160 characters, a full sentence, unique
keywords: [MQTT, MQTT broker, …] # 4 to 8 terms people search for
---
```

### Connector pages

In this order: the lead paragraph; an **At a glance** table (what it reads or writes, how: polling, subscription, history
queries, the default port, the platforms, the data it gives or takes); a `:::concept` box about the protocol; **Prerequisites**
if any (drivers, accounts and rights, firewall rules); the connection settings; the item settings; the behaviour worth knowing;
**Troubleshooting** when there are known errors. The settings tables have the columns **Setting**, **Description** and
**Example value**, with the default value in the description.

### Images

The documentation is embedded in OIBus: every image adds to the size of its installers, and a screenshot has to be made again for
each language and each change of the interface. Before adding one, ask whether a table or a sentence does the job. Never show a
form: its settings are in a table. Prefer an SVG diagram, whose text can be translated. Images live in `images/` (not `static/`)
so that a page includes only what it uses: `![Alternative text](@site/images/guide/…)`. The alternative text describes the image.
