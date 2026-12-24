---
title: Connector manifest
sidebar_label: Manifest
description: Describe the settings of an OIBus connector in its manifest, with the types of fields, the validators and the conditions of the form.
keywords: [connector manifest, settings form, validators, enabling conditions, TypeScript types, South items]
displayed_sidebar: developerSidebar
---

# The manifest

The manifest of an OIBus connector is a TypeScript object that describes the connector and its settings. From this single file:

- the web interface builds the form;
- the backend validates the configuration;
- a generator writes the TypeScript types of the settings, such as `SouthModbusSettings`, `SouthModbusItemSettings` or `NorthConsoleSettings`.

## Structure {#top-level-shape}

### South connector {#south}

```typescript title="backend/src/south/south-folder-scanner/manifest.ts (excerpt)"
import type { SouthConnectorManifest } from '../../../shared/model/connector/south-manifest.model';

const manifest: SouthConnectorManifest = {
  id: 'folder-scanner', // one of OIBUS_SOUTH_TYPES
  category: 'file', // 'file' | 'iot' | 'database' | 'api'
  modes: {
    subscription: false, // implements SouthSubscription
    lastPoint: false, // implements SouthDirectQuery, for points
    lastFile: true, // implements SouthDirectQuery, for files
    history: false // implements SouthHistoryQuery
  },
  explore: true, // implements SouthExplore
  settings: {/* see "Settings" */},
  items: {/* see "Items" */}
};

export default manifest;
```

`modes` and `explore` tell the web interface what the connector can do, for example whether it can be the source of a history query. At run time, the engine looks at the [interfaces](./class.md#capability-interfaces-south-only) that the class implements: keep both consistent.

### North connector {#north}

```typescript title="backend/src/north/north-console/manifest.ts (excerpt)"
import type { NorthConnectorManifest } from '../../../shared/model/connector/north-manifest.model';

const manifest: NorthConnectorManifest = {
  id: 'console', // one of OIBUS_NORTH_TYPES
  category: 'debug', // 'debug' | 'api' | 'file' | 'iot' | 'database'
  types: ['file', 'record-list'], // the content it can send
  settings: {/* see "Settings" */}
};

export default manifest;
```

A North connector has no items. `types` must contain the same values as the method `supportedTypes()` of the class.

### Optional fields {#optional-fields}

| Field                    | For          | Meaning                                                                                                          |
| ------------------------ | ------------ | ---------------------------------------------------------------------------------------------------------------- |
| `beta`                   | South, North | Shows the connector as a beta version                                                                            |
| `explore`                | South        | The user can browse the source                                                                                   |
| `discovery`              | South        | The connector can create items from what it finds in the source, and how                                         |
| `serverIdentity`         | South, North | The connector checks the identity of its server: a certificate (`x509`) or the host key of an SSH server (`ssh`) |
| `serverTrustSettingsKey` | South, North | The settings object that contains the trusted certificate, when it is not at the root of the settings            |

## Settings {#the-settings-object}

`settings` is always an object, whose `attributes` are the fields of the form:

```typescript
{
  type: 'object',
  key: 'settings',
  translationKey: 'configuration.oibus.manifest.south.settings', // or north
  displayProperties: { visible: true, wrapInBox: false },
  enablingConditions: [],
  validators: [],
  attributes: [
    /* the fields */
  ]
}
```

An attribute of the type `object` or `array` contains other attributes, at any depth.

### Types of attributes {#attribute-types}

| `type`          | In the form                                 | Generated type           | Specific fields                                                                  |
| --------------- | ------------------------------------------- | ------------------------ | -------------------------------------------------------------------------------- |
| `string`        | Text                                        | `string`                 | `defaultValue`                                                                   |
| `number`        | Number                                      | `number`                 | `defaultValue`, `unit` (such as `'ms'`, or `null`)                               |
| `boolean`       | Switch                                      | `boolean`                | `defaultValue`                                                                   |
| `secret`        | Masked text, encrypted in the database      | `string`                 |                                                                                  |
| `string-select` | List of choices                             | A union of the values    | `selectableValues`, `defaultValue`, `warnedValues`                               |
| `code`          | Code editor                                 | `string`                 | `contentType` (`'sql'` or `'json'`), `defaultValue`                              |
| `timezone`      | Time zone                                   | `Timezone`               | `defaultValue`                                                                   |
| `scan-mode`     | Scan mode                                   | `ScanMode`               | `acceptableType`, see [Items](#items-south-only)                                 |
| `certificate`   | Entry of the certificate store              | `string` (its ID)        | `purpose` (required), `format`, `keyTypes`, `warnedWhenEmpty`                    |
| `proxy`         | Proxy: address, credentials and certificate | `ProxySettings`          | `displayProperties` of an object                                                 |
| `field-process` | Operations on the values of a field         | `Array<FieldOperation>`  | `fieldKey`, the attribute that names the field                                   |
| `object`        | Group of fields                             | An interface             | `attributes`, `enablingConditions`, `displayProperties` (`visible`, `wrapInBox`) |
| `array`         | Table of rows                               | An array of an interface | `rootAttribute`, `paginate`, `numberOfElementPerPage`                            |

In the generated types, an attribute without the `REQUIRED` validator can be `null`. An attribute that a condition or a platform can hide is optional.

Some specific fields need a word:

- **`warnedValues`**: the choices that show a warning, such as an insecure option. The text of the warning has the key `<translationKey>.<value>-warning`.
- **`purpose`**: the certificates to offer. `trust` for a certificate that OIBus trusts, `client-authentication` or `server-authentication` for one that OIBus presents.
- **`format`**: `ssh` to select the host key of an SSH server instead of a certificate.
- **`keyTypes`**: the accepted keys, `rsa` or `ec`. All are accepted by default.
- **`warnedWhenEmpty`**: shows a warning when no certificate is selected. The text has the key `<translationKey>-missing-warning`.

All attributes share these fields:

| Field               | Content                                                                                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`               | Name of the property in the settings, in camel case                                                                                                   |
| `translationKey`    | Key of the label, see [the translations](./presentation.md#4-translation-keys)                                                                        |
| `validators`        | Rules of the field, see [Validators](#validators)                                                                                                     |
| `displayProperties` | Position of the field: `row` (from 0), `columns` (width, out of 12), and `displayInViewMode` to show it on the page of the connector. Not for `array` |

### Examples {#a-concrete-example}

```typescript title="A text field"
{
  type: 'string',
  key: 'inputFolder',
  translationKey: 'configuration.oibus.manifest.south.folder-scanner.input-folder',
  defaultValue: './input/',
  validators: [{ type: 'REQUIRED', arguments: [] }],
  displayProperties: { row: 0, columns: 12, displayInViewMode: true }
}
```

```typescript title="A list of choices"
{
  type: 'string-select',
  key: 'type',
  translationKey: 'configuration.oibus.manifest.south.mqtt.authentication.type',
  selectableValues: ['none', 'basic', 'cert'],
  defaultValue: 'none',
  validators: [{ type: 'REQUIRED', arguments: [] }],
  displayProperties: { row: 0, columns: 4, displayInViewMode: false }
}
```

### Validators {#validators}

A validator has a `type` and `arguments`, always written as strings:

| `type`               | Rule                                                                | Example of `arguments` |
| -------------------- | ------------------------------------------------------------------- | ---------------------- |
| `REQUIRED`           | The field has a value                                               | `[]`                   |
| `MINIMUM`            | The number is at least this value                                   | `['1']`                |
| `MAXIMUM`            | The number is at most this value                                    | `['65535']`            |
| `POSITIVE_INTEGER`   | The number is a positive integer                                    | `[]`                   |
| `VALID_CRON`         | The text is a cron expression                                       | `[]`                   |
| `PATTERN`            | The text matches a regular expression                               | `['^[A-Z]{3}-\\d+$']`  |
| `UNIQUE`             | The value is unique in its array                                    | `[]`                   |
| `SINGLE_TRUE`        | The switch is on for one row of its array at most                   | `[]`                   |
| `MQTT_TOPIC_OVERLAP` | The MQTT topics of the array do not overlap                         | `[]`                   |
| `PLATFORM`           | The field only exists on these systems: `windows`, `linux`, `macos` | `['windows']`          |

A hidden field is not validated: a required field does not block the form while it is hidden.

### Conditions {#enabling-conditions}

A condition shows a field according to the value of another one. Write it in the object that contains both fields:

```typescript title="Show the user name and the password for the authentication 'basic' only"
{
  type: 'object',
  key: 'authentication',
  translationKey: 'configuration.oibus.manifest.south.mqtt.authentication',
  displayProperties: { visible: true, wrapInBox: true },
  enablingConditions: [
    { referralPathFromRoot: 'type', targetPathFromRoot: 'username', values: ['basic'] },
    { referralPathFromRoot: 'type', targetPathFromRoot: 'password', values: ['basic'] }
  ],
  validators: [],
  attributes: [
    { type: 'string-select', key: 'type' /* ... */ },
    { type: 'string', key: 'username' /* ... */ },
    { type: 'secret', key: 'password' /* ... */ }
  ]
}
```

| Field                  | Content                                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `referralPathFromRoot` | The field whose value is tested. The path starts from the object that holds the condition, not from the settings. |
| `targetPathFromRoot`   | The field to show, with a path from the same object                                                               |
| `values`               | The values that show the field: strings, numbers, booleans, or `null` for an empty field                          |
| `operator`             | `EQUALS` (default), `NOT_EQUAL` or `CONTAINS`                                                                     |

## Items {#items-south-only}

Only South connectors have items. `items` is an array, whose `rootAttribute` describes one item: its name, whether it is enabled, its scan mode, and an object `settings` with the fields of your connector.

```typescript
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
    displayProperties: { visible: true, wrapInBox: false },
    enablingConditions: [],
    validators: [],
    attributes: [
      { type: 'string', key: 'name' /* ... */ },
      { type: 'boolean', key: 'enabled', defaultValue: true /* ... */ },
      { type: 'scan-mode', key: 'scanMode', acceptableType: 'POLL' /* ... */ },
      {
        type: 'object',
        key: 'settings',
        translationKey: 'configuration.oibus.manifest.south.items.settings',
        displayProperties: { visible: true, wrapInBox: true },
        enablingConditions: [],
        validators: [],
        attributes: [
          /* the fields of an item of your connector */
        ]
      }
    ]
  }
}
```

`acceptableType` sets the scan modes that the user can select:

| Value                   | Scan modes offered  | Example        |
| ----------------------- | ------------------- | -------------- |
| `POLL`                  | The periodic ones   | Modbus, SQL    |
| `SUBSCRIPTION`          | Subscription only   | MQTT           |
| `SUBSCRIPTION_AND_POLL` | Both, for each item | OPC UA, BACnet |

For a complete example, copy the first attributes of `backend/src/south/south-folder-scanner/manifest.ts`.

## Generate the types {#generating-the-typescript-types}

After each change of a manifest, run from `backend/`:

```bash
pnpm run generate:settings-interface
```

The command updates `south-settings.model.ts` and `north-settings.model.ts` in `backend/shared/model/connector/`, and the OpenAPI specification. Do not edit these files by hand.

:::caution[Changes to a published connector]
The configuration of a connector is stored with the keys of its manifest. If you rename, remove or change the type of a field, or add a required one, add a migration in `backend/src/migration/entity-migrations/` to convert the existing configurations.
:::
