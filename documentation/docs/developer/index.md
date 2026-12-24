---
title: OIBus developer guide
sidebar_label: Get started
description: Set up a development environment for OIBus, then test, commit and submit your changes to the open-source project on GitHub.
keywords: [contribute, open source, development environment, Node.js, Angular, pull request, tests]
displayed_sidebar: developerSidebar
---

# OIBus developer guide

OIBus is open source, and contributions are welcome. This page shows how to run OIBus from its source code, then how to test and submit a change.

It assumes that you know Git, Node.js and TypeScript.

## Prerequisites {#-getting-started}

### Tools {#prerequisites}

| Tool                      | Purpose                                       | Required    | Installation                                                                 |
| ------------------------- | --------------------------------------------- | ----------- | ---------------------------------------------------------------------------- |
| Git                       | Version control                               | Yes         | [git-scm.com](https://git-scm.com/downloads)                                 |
| Node.js                   | Runtime. The file `.nvmrc` gives the version. | Yes         | [nodejs.org](https://nodejs.org/), or `nvm`                                  |
| pnpm                      | Package manager                               | Yes         | [pnpm.io](https://pnpm.io/installation)                                      |
| nvm                       | Installs the right version of Node.js         | Recommended | [github.com/nvm-sh/nvm](https://github.com/nvm-sh/nvm)                       |
| Docker                    | Runs the [simulators](./local-test-stack.md)  | Optional    | [docs.docker.com](https://docs.docker.com/get-started/get-docker/)           |
| DBeaver or SQLite browser | Reads the databases of OIBus                  | Optional    | [DBeaver](https://dbeaver.io/), [SQLite browser](https://sqlitebrowser.org/) |

The field `packageManager` of each `package.json` gives the version of pnpm.

## Set up your environment {#-setting-up-your-development-environment}

### 1. Get the source code {#1-get-the-source-code}

To contribute, fork [the repository](https://github.com/OptimistikSAS/OIBus) on GitHub, then clone your fork:

```bash
git clone git@github.com:<your-username>/OIBus.git
cd OIBus
# Follow the main repository, to get its changes later
git remote add upstream git@github.com:OptimistikSAS/OIBus.git
```

To only look at the code, clone the main repository: `git clone git@github.com:OptimistikSAS/OIBus.git`.

If you are new to Git, follow [Set up Git](https://docs.github.com/en/get-started/getting-started-with-git/set-up-git) on GitHub first. These URLs need an [SSH key](https://docs.github.com/en/authentication/connecting-to-github-with-ssh). Without one, use `https://github.com/…` URLs.

### 2. Install the dependencies {#2-install-dependencies}

```bash
nvm install       # the version of Node.js in .nvmrc
nvm use
pnpm -r install   # the dependencies of every project
```

You can also run `pnpm install` in the folder of a single project.

### 3. Start the backend {#3-set-up-the-backend}

```bash
cd backend
pnpm start
```

OIBus stores its configuration in `data-folder/`, at the root of the repository.

### 4. Build the frontend {#4-set-up-the-frontend}

```bash
cd frontend
pnpm start
```

This command builds the frontend, and builds it again at each change. The backend serves the result: **refresh your browser** to see it.

### 5. Open OIBus {#7-verify-your-setup}

Open [https://localhost:2223](https://localhost:2223) and accept the self-signed certificate. Sign in with **admin** and **pass**, then choose a new password.

To check the whole chain, create a [Folder Scanner](../guide/south-connectors/folder-scanner.mdx) South connector and a [Console](../guide/north-connectors/console.md) North connector that receives its data. OIBus then prints the files you drop in the scanned folder.

### Start the documentation (optional) {#5-set-up-documentation}

```bash
cd documentation
pnpm start  # http://localhost:3000
```

### Work on the launcher (optional) {#6-optional-set-up-the-launcher}

The launcher starts the OIBus binary, restarts it when it stops, and installs its updates. You only need it to change this behaviour, or the update process:

```bash
cd launcher
pnpm test
pnpm run lint
pnpm run build:macos-arm64  # a binary for your platform
```

The binary is written to `build/bin/<platform>/oibus-launcher`.

## Develop {#-development-workflow}

### Project structure {#project-structure}

```
OIBus/
├── backend/          # Engine, connectors and API (Node.js, TypeScript)
├── frontend/         # Web interface (Angular)
├── launcher/         # Supervisor and updates
├── documentation/    # This site (Docusaurus)
├── build/            # Build scripts, installers, Dockerfile
├── docker/           # Configuration of the simulators
└── data-folder/      # Runtime data, created at the first start
```

In the backend, the main folders are:

| Folder                   | Content                                                                  |
| ------------------------ | ------------------------------------------------------------------------ |
| `src/engine`             | The engine, which routes the data from the South to the North connectors |
| `src/south`, `src/north` | The connectors: one folder each, with a class, a manifest and a test     |
| `src/transformers`       | The standard transformers                                                |
| `src/service`            | Cache, logs, encryption, certificates, exchanges with OIAnalytics        |
| `src/web-server`         | The web server and the controllers of the API                            |
| `src/migration`          | The migrations of the databases and of the data folder                   |
| `shared/model`           | The types shared with the frontend                                       |

### Git workflow {#day-to-day-git-workflow}

```bash
# Start from an up-to-date main
git checkout main
git pull upstream main
git checkout -b feat/my-new-feature#1234

# Commit your work and push it to your fork
git add <files>
git commit -m "feat(south): describe what you did"
git push -u origin feat/my-new-feature#1234
```

Then open a pull request to `OptimistikSAS/OIBus:main`. If `main` moves in the meantime, rebase your branch:

```bash
git fetch upstream
git rebase upstream/main
git push --force-with-lease
```

`--force-with-lease` refuses to overwrite commits that someone else pushed to your branch.

### Quick checks {#quick-test-setup}

Run these commands in each project you change:

| Command              | Backend | Frontend | Launcher | What it does                                                        |
| -------------------- | ------- | -------- | -------- | ------------------------------------------------------------------- |
| `pnpm test`          | Yes     | Yes      | Yes      | Runs the tests, with their coverage                                 |
| `pnpm run lint`      | Yes     | Yes      | Yes      | Checks the code style. `pnpm run lint:fix` corrects it.             |
| `pnpm run typecheck` | Yes     | —        | Yes      | Checks the types, tests included. The tests run without this check. |

After a change in a controller of the API, run `pnpm run generate:openapi` in the backend.

## Guidelines {#-development-guidelines}

### Branch names {#branch-naming}

```
<type>/<descriptive-name>#<issue-number>
```

For example `feat/add-new-connector#1234`, `fix/folder-scanner-bug#5678` or `docs/update-readme#9101`. Create your branch from `main`. Only urgent fixes for production start from `stable`.

### Commit messages {#commit-messages}

OIBus follows [Conventional Commits](https://www.conventionalcommits.org/), because the version number and the changelog are [computed from them](./release.mdx#version-bump-rules):

```
<type>(<scope>): <message in lower case>

[optional body: explain why, not what]

[optional footer: "Closes #1234", "BREAKING CHANGE: ..."]
```

- **Types**: `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `chore`, `nit`.
- **Scope**: the most specific part concerned, such as `opcua`, `south`, `north`, `engine`, `cache`, `oianalytics`, `launcher` or `security`. Leave it out for a change that covers several parts.

The title of the pull request follows the same format.

#### Examples {#examples}

```text title="Feature"
feat(north-influxdb): write points in influxdb 1, 2 and 3

Closes #4231
```

```text title="Bug fix"
fix(cache): write the correct chunk content when a maximum number of elements is set

The full content was written in each chunk file instead of the chunk itself.
```

```text title="Breaking change"
feat(north)!: replace handleValues and handleFile with handleContent

BREAKING CHANGE: a North connector now implements a single handleContent method.
```

### Tests {#testing-requirements}

Every change comes with its tests:

| Project           | Test runner                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Backend, launcher | [`node:test`](https://nodejs.org/api/test.html), the runner of Node.js. [`tsx`](https://tsx.is/) compiles the TypeScript code. |
| Frontend          | [Vitest](https://vitest.dev/) in a real browser, Chromium, driven by [Playwright](https://playwright.dev/)                     |

Before you run the frontend tests for the first time, install Chromium:

```bash
cd frontend
pnpm exec playwright install chromium
```

To run a single test file of the backend:

```bash
cd backend
node --experimental-config-file=test.config.json --test src/path/to/file.spec.ts
```

The file `frontend/vitest.md` describes the conventions of the frontend tests. The [integration tests](./local-test-stack.md#integration-tests) check a whole OIBus against real servers.

## Submit your change {#-submitting-contributions}

### Before you start {#before-you-start}

1. Look for an [existing issue](https://github.com/OptimistikSAS/OIBus/issues) on the subject.
2. For a new feature, create an issue and discuss your approach with the maintainers before you write the code.

### Pull request {#pull-request-process}

Check these points before you open the pull request:

- The [checks](#quick-test-setup) pass in every project you changed.
- The new code has tests, and the coverage does not decrease.
- The documentation is up to date, when users or developers see the change.
- The change is compatible with the existing configurations. Otherwise, mark it with `!` in the title and explain it in a `BREAKING CHANGE:` footer.

Open the pull request to `OptimistikSAS/OIBus:main`, then answer the comments of the review.

Never report a vulnerability in an issue or in a pull request: see [Vulnerability reporting](../guide/security/vulnerability-disclosure.md).

## Where to start {#-first-contributions}

### Documentation {#documentation-fixes}

Correct a typo, add an example or repair a link: the pages are in `documentation/docs/`, in Markdown. The file `documentation/README.md` describes their style. See also the [open documentation issues](https://github.com/OptimistikSAS/OIBus/labels/documentation).

### Bug fixes {#bug-fixes}

The issues labelled [`good first issue`](https://github.com/OptimistikSAS/OIBus/labels/good%20first%20issue) need no deep knowledge of the code. You can also choose a reproducible [bug](https://github.com/OptimistikSAS/OIBus/labels/bug). Comment on the issue before you start, so that nobody else works on it at the same time.

### An existing connector {#improve-an-existing-connector}

A connector is a good way to learn the code: a folder with a class, a manifest and a test, such as `backend/src/south/south-<type>/`. Add a setting, make an error message clearer, or add details to the connection test.

### A new connector {#add-a-new-connector}

See [Create a connector](./create-connector/presentation.md), which explains the files to write, the manifest and the class.

### Performance measurements {#benchmark-the-product}

Measure OIBus under a realistic load, then propose a fix or share your results. The [local test stack](./local-test-stack.md) provides simulated sources and destinations. The most useful measurements are:

- **Throughput**: items per second that a South connector collects, files per second that a North connector sends, without the queue growing.
- **Memory**: its growth over several hours, to find a leak.
- **Start time**: with millions of logs or a large cache.
- **Databases**: the slowest queries on the caches, the logs and the metrics.

Give the figures before and after your change in the pull request, even approximate ones.

## Community {#-community-guidelines}

### Ask for help {#how-to-contribute}

Ask your questions in the [discussions](https://github.com/OptimistikSAS/OIBus/discussions) or the [issues](https://github.com/OptimistikSAS/OIBus/issues) on GitHub.

### Code of conduct {#code-of-conduct}

Everyone who takes part in the project follows the [code of conduct](https://github.com/OptimistikSAS/OIBus/blob/main/CODE_OF_CONDUCT.md).

## Learn more {#-learning-resources}

### Technologies {#technologies-used}

| Subject             | Documentation                                                                                        | Where OIBus uses it                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| TypeScript          | [Handbook](https://www.typescriptlang.org/docs/handbook/intro.html)                                  | Everywhere, in strict mode                                   |
| Angular             | [Guide](https://angular.dev/overview)                                                                | Web interface                                                |
| Node.js streams     | [`node:stream`](https://nodejs.org/api/stream.html)                                                  | Cache, transformers, North connectors                        |
| Node.js test runner | [`node:test`](https://nodejs.org/api/test.html), [mocking](https://nodejs.org/api/test.html#mocking) | Tests of the backend and of the launcher                     |
| better-sqlite3      | [API](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/api.md)                            | Every database of OIBus                                      |
| Knex                | [Migrations](https://knexjs.org/guide/migrations.html)                                               | Changes of the database schemas, in `backend/src/migration/` |
| Pino                | [Documentation](https://getpino.io/)                                                                 | Logs                                                         |
| Docusaurus          | [Documentation](https://docusaurus.io/docs)                                                          | This site                                                    |

### Conventions {#recommended-reading}

- [Conventional Commits](https://www.conventionalcommits.org/), for the commit messages.
- [Semantic Versioning](https://semver.org/), for the version numbers.
