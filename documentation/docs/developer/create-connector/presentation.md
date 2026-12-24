---
title: Create a connector
sidebar_label: Overview
description: Add a South or North connector to OIBus in TypeScript, with its files, the way it works with the engine, and the places to register it.
keywords: [OIBus connector, South connector, North connector, TypeScript, connector development, registration, manifest]
displayed_sidebar: developerSidebar
---

# Create a new OIBus connector

An OIBus connector is a [TypeScript](https://www.typescriptlang.org/) class with a manifest, which describes its settings. A **South connector** collects data from a source, such as a PLC, a database or a folder. A **North connector** sends data to a destination, such as OIAnalytics, a database or an object storage.

This page shows the files of a connector, how it works with the engine, and where to register it. If the terms item, scan mode or cache are new to you, read [How data flows through OIBus](../../guide/concepts/data-flow.mdx) first.

:::tip[Before you start]
Contact the OIBus team, for example in an [issue on GitHub](https://github.com/OptimistikSAS/OIBus/issues). An existing connector may already do what you need, or may only need a new option.
:::

## Files {#file-layout}

Each connector has its own folder in `backend/src/south/` or `backend/src/north/`:

```text
backend/src/south/south-<type>/
├── manifest.ts             settings of the connector and of its items
├── south-<type>.ts         connector class
└── south-<type>.spec.ts    unit tests

backend/src/north/north-<type>/
├── manifest.ts             settings of the connector
├── north-<type>.ts         connector class
└── north-<type>.spec.ts    unit tests
```

Put the code that a South and a North connector of the same protocol share in `backend/src/service/utils-<type>.ts`, such as `utils-opcua.ts`, `utils-mqtt.ts` or `utils-modbus.ts`. The class then only deals with its lifecycle.

## How a connector works {#mental-model}

|              | South connector                                                         | North connector                                                        |
| ------------ | ----------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Role         | Collects data from a source                                             | Sends data to a destination                                            |
| Runs when    | A scan mode triggers, or the source sends data (subscription)           | A scan mode triggers, or the cache holds enough data                   |
| Main method  | `directQuery()`, `historyQuery()` or `subscribe()`                      | `handleContent()`                                                      |
| Data         | Passes what it reads to the engine with `addContent()`                  | Receives the content of its cache, already transformed                 |
| Stored state | For each item, the instant up to which data was read (`trackedInstant`) | A cache on disk, with a folder for the errors and one for the archives |

The engine writes the data of a South connector in the cache of each North connector that receives it. Each North connector then empties its cache at its own pace, so a destination that does not answer never blocks the collection.

## Registration steps {#registration-steps}

A new connector type is declared in the places below. The compiler reports most omissions once the type is in the list of step 1: run `pnpm run typecheck` in `backend/`. The examples add a South connector of the type `my-source`.

### 1. Add the type {#1-add-the-type-id-to-the-shared-list}

Add the type, in kebab case, to `OIBUS_SOUTH_TYPES`:

```typescript title="backend/shared/model/connector/south-manifest.model.ts"
export const OIBUS_SOUTH_TYPES = [
  // ...existing types
  'my-source'
] as const;
```

Two other lists of this file may apply:

- `SOUTH_SINGLE_ITEMS`: the types whose items are queried one at a time, such as the SQL and file connectors.
- `IOT_FAMILY_SOUTH_TYPES`: the types whose items have a caching strategy, such as OPC UA or Modbus.

For a North connector, the list is `OIBUS_NORTH_TYPES`, in `north-manifest.model.ts`.

### 2. Add it to the factory {#2-register-in-the-factory}

The factory creates the connector from its configuration:

```typescript title="backend/src/south/south-connector-factory.ts"
case 'my-source':
  return new SouthMySource(
    settings as SouthConnectorEntity<SouthMySourceSettings, SouthMySourceItemSettings>,
    addContent,
    southCacheRepository,
    southCacheFolder
  );
```

A connector which uses certificates also receives `certificateService`. For a North connector, add the type to `buildNorth()` in `backend/src/north/north-connector-factory.ts`.

### 3. Add its manifest to the list {#add-the-manifest}

Import the [manifest](./manifest.md) in `backend/src/service/south-manifests.ts` and add it to `southManifestList`. For a North connector, use `north-manifests.ts`.

### 4. Generate the types of its settings {#3-map-the-type-id-to-the-generated-settings-interface-name}

The TypeScript types of the settings are generated from the manifests. Name the ones of your connector:

```typescript title="backend/src/settings-interface.generator.ts"
function buildSouthInterfaceName(connectorId: string, itemInterface: boolean): string {
  const prefix = itemInterface ? 'Item' : '';
  switch (connectorId) {
    // ...
    case 'my-source':
      return `SouthMySource${prefix}Settings`;
  }
}
```

For a North connector, the function is `buildNorthInterfaceName()`. Then run from `backend/`:

```bash
pnpm run generate:settings-interface
```

The command updates `south-settings.model.ts` and `north-settings.model.ts` in `backend/shared/model/connector/`, and the OpenAPI specification. Your class only compiles after this step, because it uses the generated types.

### 5. Add it to the API {#add-the-api-types}

The API has a type for each connector type. Add yours next to the existing ones, in `backend/shared/model/api/`:

- `south-connector.model.ts` or `north-connector.model.ts`;
- `history-query.model.ts`.

Then run `pnpm run generate:openapi` from `backend/`.

### 6. Add the translations {#4-translation-keys}

Each `translationKey` of the manifest needs a text in the three languages of the web interface: `en.json`, `fr.json` and `zh.json`, in `frontend/src/i18n/locales/`. The keys follow this pattern:

```text
configuration.oibus.manifest.<south|north>.<type>.<field>
```

### 7. Set the type of its data {#set-the-data-type}

This step is for South connectors only. The web interface proposes the transformers that accept the data of a connector. If yours produces record lists, add it to `getAssociatedInputType()` in `frontend/src/app/shared/utils/utils.ts`. Otherwise, its data is treated as files.

### 8. Update the tests and the documentation {#update-tests-and-documentation}

- Add the type to the specs of the factory, of the list of manifests and of the generator of types.
- Write a page in `documentation/docs/guide/south-connectors/` or `north-connectors/`, and add it to `documentation/sidebars.js` and `documentation/src/data/connectors.js`.

## Next steps {#whats-next}

- [The manifest](./manifest.md): settings, types of fields, validators and conditions.
- [The connector class](./class.md): methods to write, lifecycle and tests.
- [Local test stack](../local-test-stack.md): simulated servers to try your connector.
