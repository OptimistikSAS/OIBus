# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What is OIBus

OIBus is an open-source industrial data collection and forwarding agent. It runs as a self-contained binary on
Windows/Linux/macOS and exposes a web UI for configuration. Data flows from **South connectors** (protocol adapters that
collect data: OPC-UA, Modbus, MQTT, SQL databases, FTP, folder scanners, …) through an **Engine** that buffers and
transforms it, then out via **North connectors** (sinks: OIAnalytics, REST, MQTT, Azure Blob, S3, file writer, …). A
separate **Launcher** process wraps the main binary to handle upgrades and crash recovery.

All configuration is stored in SQLite databases in a configurable data folder (`oibus.db`, `crypto.db`, `logs.db`,
`metrics.db`, `cache.db`).

---

## Repository layout

```
backend/    Node.js backend — engine, connectors, REST API, migrations
frontend/   Angular SPA — compiled into backend/dist/frontend/
launcher/   Minimal Node.js wrapper that spawns the backend process
documentation/  Docusaurus site
build/      Platform build scripts and Windows installer (Inno Setup)
```

Everything that ships runs on the Node version pinned in each subproject's `package.json` `engines` field and the
pnpm version in its `packageManager` field (`backend/`, `frontend/`, `launcher/`) — check there rather than assuming a
version here, since it changes independently of this file.

Dependencies are managed with **pnpm**. `pnpm-workspace.yaml` at the root lists the subprojects, but each keeps its own
`pnpm-lock.yaml` and a flat, npm-style `node_modules` (`nodeLinker: hoisted`, `sharedWorkspaceLockfile: false`): pkg
bundles files through paths relative to the subproject, and the backend imports packages it does not declare. Run
`pnpm install` in a subproject to install it alone, or `pnpm -r install` at the root for all of them. A dependency
runs its install scripts only when `allowBuilds` in `pnpm-workspace.yaml` sets it to `true`: add any new dependency
with install scripts there (`true` only when its native binary is not shipped in the package).

---

## Commands

All commands must be run from the relevant subdirectory (`backend/`, `frontend/`, or `launcher/`), not the repo root.

### Backend

```bash
# Run all unit tests
pnpm test

# Run a single spec file
node --experimental-config-file=test.config.json --test src/path/to/file.spec.ts

# Run the integration tests: a whole OIBus against real servers in Docker (backend/integration), and the upgrade of a
# published 3.9 release (version and digests in harness/previous-release.ts). In CI, only before a release is published,
# or by hand on a branch. --binary <path> tests a packaged binary, --keep leaves the servers running
pnpm run test:integration [mqtt opcua upgrade ...]

# Lint
pnpm run lint
pnpm run lint:fix

# TypeScript compile of the app
pnpm run build

# Type-check everything, specs and mocks included (the tests run without type checking)
pnpm run typecheck

# Generate OpenAPI spec from tsoa decorators (required after changing controllers)
pnpm run generate:openapi

# Start a local multi-service test stack (OPC-UA servers, MQTT broker, SQL DBs, FTP)
pnpm run docker:dev
```

### Frontend

```bash
# Run all tests (requires Chromium — install once with: pnpm exec playwright install chromium)
pnpm test

# Lint
pnpm run lint

# Production build (outputs to ../backend/dist/frontend)
pnpm run build

# Development watch mode
pnpm start
```

### Launcher

```bash
pnpm test      # same single-file pattern as backend
pnpm run lint
pnpm run build
pnpm run typecheck
```

### Documentation

```bash
pnpm start    # local dev server
pnpm run build
```

---

## Architecture

### Data flow

```
South connector(s)
  └─► Engine (DataStreamEngine / HistoryQuery)
        ├── Cache (per-north SQLite + files)
        ├── Transformers (JSON→CSV, record-list→MQTT, …)
        └─► North connector(s)
```

`DataStreamEngine` in `backend/src/engine/data-stream-engine.ts` is the central orchestrator. It starts/stops
connectors, routes data from souths to norths based on subscription mappings, and drives caching. `HistoryQueryFactory`
manages one-shot historical back-fill jobs (`backend/src/engine/history-query-factory.ts`).

### South connector pattern

Every south connector extends `SouthConnector` (`backend/src/south/south-connector.ts`). A connector implements one or
more of three query interfaces declared in `south-interface.ts`:

- `SouthHistoryQuery` — time-range queries (SQL, OPC-UA HA, …)
- `SouthDirectQuery` — file-based or poll-based retrieval
- `SouthSubscription` — push-based (MQTT, OPC-UA DA subscriptions)

`SouthConnectorFactory` (`backend/src/south/south-connector-factory.ts`) instantiates connectors by type string.

### North connector pattern

Every north connector extends `NorthConnector` (`backend/src/north/north-connector.ts`). The base class owns the
send/retry/archive/error cache. Subclasses implement `handleContent()`. `NorthConnectorFactory` does instantiation.

### Transformers

Transformers sit between the engine and north connectors. Standard transformers live in `backend/src/transformers/`
(e.g. `record-list-to-csv`, `json-to-csv`). Custom transformers run inside `isolated-vm` sandboxes via `SandboxService`.
Each transformer has a `manifest.ts` that declares its input/output types.

### Web server & API

The Express 5 server (`backend/src/web-server/`) uses **tsoa** for contract-first REST. Controllers in
`web-server/controllers/` are decorated with tsoa annotations; `pnpm run generate:openapi` regenerates `routes.ts` and
`swagger.json`. Do not hand-edit `routes.ts`.

The API has two parts. The public API (`/api`, controllers in `web-server/controllers/`) is documented in the OpenAPI
spec published with the docs and kept compatible between versions: only add to it. The internal API of the web UI
(`/internal/api`, controllers in `web-server/controllers/internal/`, marked `@Hidden()`, types in
`shared/model/internal/`) is left out of the spec — `scripts/prune-openapi.mjs` drops the schemas only it uses — and
changes with the frontend: put there what only a screen needs (types and manifests, tests, explore sessions, server
trust, caches, suggestions, home and history metrics).

### Shared model

`backend/shared/model/` holds the types shared by backend and frontend, split by purpose:

- `common/` — base types (`Instant`, `Page`, `BaseEntity`, …) and the data content flowing through the engine
  (`OIBusContent`, `OIBusPointRecord`, `OIBusSetpoint`, …)
- `connector/` — connector/transformer type catalogs and manifests (`OIBUS_SOUTH_TYPES`, `SouthConnectorManifest`, …),
  the form model, and the `*-settings.model.ts` files generated from the manifests
  (`pnpm run generate:settings-interface`, do not edit by hand)
- `domain/` — vocabulary and read models shared by the backend internals and the API: enum-like types (`LogLevel`,
  `HistoryQueryStatus`, `SouthCachingStrategy`, …), metrics, cache types, connector results, search params
- `api/` — REST request/response DTOs and commands of the public API: its contract, kept compatible (only add to it)
- `internal/` — request/response DTOs of the internal API of the web UI (`/internal/api`), free to change with it
- `oia/` — the OIAnalytics contract: commands, messages, and the configuration DTOs (also the config export file format)

Layering is `common` ← `connector` ← `domain` ← `api` ← `internal` | `oia`: a folder only imports from itself and the
folders to its left (`oia` never imports `internal`: the OIAnalytics contract only uses public types). It is compiled
into the frontend, so it must stay self-contained — never backend code, Node built-ins or npm packages. Both rules are
enforced by the backend ESLint config.

Backend internals (`src/model`, `src/repository`, `src/engine`, `src/south`, `src/north`, `src/transformers`,
`src/migration`) never import `api/` nor `internal/` (enforced by ESLint; specs and the OIA command entity excepted):
they use `domain/` and `src/model/` types (entities, and repository commands such as `EngineSettingsCommand`). The
public controllers never import `internal/`. Services and controllers map between DTOs and entities/commands (`to*DTO`
functions, `engine-command.utils.ts`) — never pass a DTO to a repository.

The frontend imports it through the `@oibus/shared/*` alias (`frontend/tsconfig.json`), never via a relative path, and
must not import anything else from the backend, specs included (enforced by the frontend ESLint config). The backend
keeps relative imports: tsc does not rewrite path aliases in its CommonJS output.

### Database & migrations

Knex manages schema migrations. Entity migrations live under `backend/src/migration/entity-migrations/3/` grouped by
minor version (e.g. `3.8/v3.8.0.ts`). Data-folder migrations (cache structure, file layout) live under
`backend/src/migration/data-folder-migrations/`. South-cache migrations under
`backend/src/migration/south-cache-migrations/`. The migration service runs all pending migrations at startup via
`getMigrationDirs()` which collects leaf directories recursively.

North-cache migrations (`backend/src/migration/north-cache-migrations/`) own the schema of the `metadata.db` of each
north and history query cache (`cache/north-<id>/`, `cache/history-<id>/north/`): `initNorthCache` and
`initHistoryQueryCache` run them (`migrateNorthCache`) before the cache is used, at startup and when the north or history
query is created. `CacheMetadataStore` never creates a table. A failed one is not recorded and runs again at the next start
of the north, which is still registered in the engine. A migration that moves files and commits rows as it goes (like
`v4.0.0_1`, which imports the cache of the previous versions) sets `config = { transaction: false }` and can run again
after an interruption.

When writing new migrations: use `knex.batchInsert(table, rows, 100)` instead of `knex(table).insert(largeArray)` to
avoid SQLite's `SQLITE_LIMIT_COMPOUND_SELECT` limit (default 500).

### OIAnalytics registration

OIBus can register with an OIAnalytics cloud instance for remote management. The registration creates an RSA key pair;
secrets are stripped before configuration is sent to OIAnalytics and only ever stored encrypted locally. Code lives in
`backend/src/service/oia/`.

### Launcher

`launcher/src/launcher.ts` spawns the backend (`oibus` binary) as a child process. When the child stops, the launcher
checks an `update/` folder for new binaries — if found, it performs an in-place upgrade; otherwise it restarts the
existing binary. This is what enables remote upgrades triggered from OIAnalytics.

---

## Testing conventions

### Backend (Node test runner)

Tests use Node's native `node:test` module with `assert/strict`. Mocking uses `mock.fn()`, `mock.method()`,
`mock.module()`. There is no Jest/Sinon. Key helpers are in `backend/src/tests/utils/test-utils.ts` (`createMock`,
`mockModule`, `reloadModule`, `seq`); database helpers (`initDatabase`, `emptyDatabase`) are in
`backend/src/tests/utils/database-utils.ts`. Keep `test-utils.ts` light (type-only imports): most specs load it.

- Mock services, repositories and SDK clients with `createMock<RealClass>(overrides)` — no hand-written mock classes, no
  `as unknown as` casts: a `Mocked<T>` is assignable to `T`, so constructors take the real classes (no `I*Service`
  interfaces). Every method is a lazy `mock.fn()` returning `undefined`; `overrides` give defaults and property values.
- Create mocks (and the system under test) in `beforeEach` instead of resetting them with `resetCalls()`.
- When mocking an internal module, spread the real one and override only what a test controls or asserts
  (`{ ...nodeRequire('../service/utils'), generateRandomId: mock.fn(() => 'id') }`); never re-implement real functions.

Because tsx compiles ES module `import` statements as namespace access, module-level mocks must be installed **before**
the module under test is loaded — use `mockModule()` then `reloadModule()`. `mockModule()` does not load the real
module (mocking an SDK must not pay its import cost) and refuses Node built-ins (`require` never reads them from the
require cache): use `mock.method(fs, 'readFile', …)` for those. The objects passed to `mockModule()` must stay the same
for the whole file — change their functions per test with `Object.assign`.

### Frontend (Vitest + Playwright)

The frontend uses Vitest in browser mode (Chromium via Playwright). Tests import Angular components and test them via
the DOM. Chromium must be installed before the first run: `pnpm exec playwright install chromium`.

Test fixtures live in `frontend/src/test/test-data.ts`, typed with the DTOs the API returns — never cast a fixture
(`as unknown as …`), and never import the backend test data.

The frontend is zoneless (`provideZonelessChangeDetection()`, no zone.js): template state changed asynchronously
(HTTP responses, modal results, timers, `await`) must live in signals, or call `ChangeDetectorRef.markForCheck()`.

Conventions (tester classes, locators, change detection, mocking helpers) are documented in `frontend/vitest.md`.
Coverage thresholds are enforced by `ng test` (`coverageThresholds` in `frontend/angular.json`): raise them when
coverage improves.

---

## Code style

- **Prettier**: single quotes, 140-char line width, no trailing commas, arrow parens omitted (`x => x`).
- **ESLint**: TypeScript ESLint recommended + stylistic; `@typescript-eslint/no-deprecated` enforced; `console.log` is
  banned (use `console.info/warn/error`); no `fdescribe`/`fit` in tests.
- Unused variables must be prefixed with `_` to suppress the lint error.
- **Imports** are sorted by `eslint-plugin-simple-import-sort` (fix with `pnpm run lint:fix`, don't order them by hand):
  groups separated by a blank line — side-effect imports, Node built-ins (backend/launcher) or `@angular/*` (frontend),
  npm packages, the shared model (`../shared/model/…` / `@oibus/shared/…`), then relative imports — alphabetical
  within each group, names inside braces too. One import statement per module (`no-duplicate-imports`; a separate
  `import type` is allowed).
- **Erasable TypeScript only** (backend/launcher): every file must compile alone with its types simply erased
  (`isolatedModules`, `erasableSyntaxOnly`). Import and re-export types with `import type` / `export type` (enforced by
  `consistent-type-imports`/`consistent-type-exports`, fixed by `pnpm run lint:fix`); no constructor parameter
  properties (declare the field and assign it in the constructor), enums, namespaces or `import x = …` aliases.
- **Modules** (backend/launcher): TypeScript resolves packages like Node (`"module": "node20"`) and the code compiles
  to CommonJS. ESM-only packages can be imported normally: Node loads them with `require()` (unless they use top-level
  `await`). Specs get their `require` as is (`const nodeRequire = require;`), never through `import.meta`. Load a module
  lazily with `require()`, never a dynamic `import()`: tsc keeps it as is, and the binary built by pkg cannot run it
  (enforced by ESLint, except in the backend specs).

---

## Commit format

```
type(scope): message in lower case
```

Types: `feat`, `fix`, `chore`, `docs`, `nit`, `refactor`, `test`.  
Example: `fix(opcua): use appropriate timestamp when retrieving data`

Branches: feature work off `main`; urgent production fixes off `stable`.

---

## Platform builds

Production binaries are built with `@yao-pkg/pkg`, targeting the Node version declared in `backend/package.json`'s
`engines` field (see the `build:*` scripts' `--target nodeXX-<platform>` for the exact pkg target). Each connector's
native dependencies (better-sqlite3, argon2, isolated-vm, oracledb) must be declared in `pkg.assets` or `pkg.scripts` in
`backend/package.json` to be bundled correctly. The frontend is pre-built and embedded. Build scripts for each platform
are in `build/deps/`.

pkg bundles the code the app loads and, for each dependency, every file it publishes: `pkg.ignore` (backend and
launcher) leaves out their type definitions, source maps and TypeScript and C/C++ sources. The `build:*` scripts run pkg
through `build/pkg.mjs`, which also leaves out the native `.node` files built for another platform, CPU, C library or
Node.js ABI than the target's. These patterns match absolute paths without dot segments, so a checkout under a folder
starting with a dot (`.claude/worktrees/…`) builds bigger binaries. A package the app loads at runtime is a `dependency`, even when only the build seems to use it (`typescript`
compiles the TypeScript custom transformers); a package only the build uses is a `devDependency` (`tsoa`, whose CLI
generates the routes: the app imports `@tsoa/runtime`).
