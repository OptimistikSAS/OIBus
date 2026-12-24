---
title: Connector class
sidebar_label: Connector class
description: Write the class of an OIBus South or North connector, with the methods to implement, its lifecycle, the handling of errors and the tests.
keywords: [NorthConnector, SouthConnector, connector class, handleContent, addContent, lifecycle, retry, unit tests]
displayed_sidebar: developerSidebar
---

# The connector class

The class of an OIBus connector extends `NorthConnector` or `SouthConnector`. The base class deals with the scan modes, the cache, the retries and the logs. Your class only contains the code of the protocol.

This page covers the methods you need. The comments of `backend/src/south/south-connector.ts` and `backend/src/north/north-connector.ts` describe every method in detail.

## North connectors {#north-connectors}

### Example {#minimal-complete-example}

This connector, simplified from the Console connector, writes what it receives to the console:

```typescript title="backend/src/north/north-console/north-console.ts (simplified)"
import type { Readable } from 'node:stream';

import type { OIBusRecord } from '../../../shared/model/common/content.model';
import type { NorthConsoleSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';

import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import { streamToString } from '../../service/utils';
import NorthConnector from '../north-connector';

export default class NorthConsole extends NorthConnector<NorthConsoleSettings> {
  constructor(configuration: NorthConnectorEntity<NorthConsoleSettings>, cacheService: CacheService) {
    super(configuration, cacheService);
  }

  supportedTypes(): Array<string> {
    return ['file', 'record-list'];
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    if (!process.stdout.writable) {
      throw new Error('The console is not writable');
    }
    return { items: [] };
  }

  async handleContent(contentStream: Readable, cacheMetadata: CacheMetadata): Promise<void> {
    switch (cacheMetadata.contentType) {
      case 'record-list':
        console.table(JSON.parse(await streamToString(contentStream)) as Array<OIBusRecord>);
        return;
      case 'file':
        console.table([{ filename: cacheMetadata.contentFile, fileSize: cacheMetadata.contentSize }]);
        return;
    }
  }
}
```

### Required methods {#required-methods}

| Method                                        | What it does                                                                                                                                                                                              |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `supportedTypes()`                            | Returns the types of content that the connector can send: the same list as `types` in the manifest. Other content goes to the error folder.                                                               |
| `testConnection()`                            | Checks the destination with the current settings. Throw an error to report a failure: the user sees its message. On success, return `{ items: [...] }`, with information on the server, or an empty list. |
| `handleContent(contentStream, cacheMetadata)` | Sends one content of the cache. For record lists, the base class can group several entries of the cache in one JSON array. Throw an error when the sending fails.                                         |

### Optional methods {#optional-overrides}

| Method         | When to write it                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `connect()`    | The connector keeps a connection open. Open it, then call `super.connect()`.                                                                |
| `disconnect()` | The same. Close the connection, then call `super.disconnect()`. OIBus can call it several times: closing a closed connection must not fail. |

### Errors and retries {#retry-semantics}

When `handleContent()` throws an error, the content stays in the cache and the base class counts the failed attempt. It tries again after the **Delay to wait before retry after error** of the connector. When the failed attempts exceed the **Number of retry**, the content goes to the error folder, so that it does not block the next ones.

If the failure does not come from the content, such as a lost connection, throw an `OIBusError` with `forceRetry` set to `true`. The content then stays in the cache until it is sent, and the attempt is not counted:

```typescript
import { OIBusError } from '../../model/engine.model';

throw new OIBusError('Connection reset', true);
```

## South connectors {#south-connectors}

### Skeleton {#minimal-skeleton}

```typescript title="A South connector which reads values at each scan mode"
import { DateTime } from 'luxon';

import type { OIBusContent, OIBusPointRecord } from '../../../shared/model/common/content.model';
import type {
  SouthItemSettings,
  SouthMySourceItemSettings,
  SouthMySourceSettings
} from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { SouthConnectorItemQueryResult, SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type { Instant } from '../../model/types';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import SouthConnector from '../south-connector';
import type { SouthDirectQuery } from '../south-interface';

export default class SouthMySource extends SouthConnector<SouthMySourceSettings, SouthMySourceItemSettings> implements SouthDirectQuery {
  constructor(
    connector: SouthConnectorEntity<SouthMySourceSettings, SouthMySourceItemSettings>,
    engineAddContentCallback: (
      southId: string,
      data: OIBusContent,
      queryTime: Instant,
      items: Array<SouthConnectorItemEntity<SouthItemSettings>>
    ) => Promise<void>,
    southCacheRepository: SouthCacheRepository,
    cacheFolderPath: string
  ) {
    super(connector, engineAddContentCallback, southCacheRepository, cacheFolderPath);
  }

  override async connect(): Promise<void> {
    // Open the connection
    await super.connect();
  }

  override async disconnect(): Promise<void> {
    // Close the connection
    await super.disconnect();
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    // Throw an error on failure
    return { items: [{ key: 'Status', value: 'OK' }] };
  }

  async testItem(
    item: SouthConnectorItemEntity<SouthMySourceItemSettings>,
    _testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    const start = DateTime.now().toMillis();
    // Connect
    const connected = DateTime.now().toMillis();
    const values = await this.readValues([item]);
    return {
      result: { type: 'record-list', content: values },
      connectionDuration: connected - start,
      queryDuration: DateTime.now().toMillis() - connected
    };
  }

  async directQuery(items: Array<SouthConnectorItemEntity<SouthMySourceItemSettings>>): Promise<OIBusPointRecord | null> {
    const queryTime = DateTime.now().toUTC().toISO()!;
    const values = await this.readValues(items);
    await this.addContent({ type: 'record-list', content: values }, queryTime, items);
    return values.at(-1) ?? null;
  }

  private async readValues(_items: Array<SouthConnectorItemEntity<SouthMySourceItemSettings>>): Promise<Array<OIBusPointRecord>> {
    // Return { pointId: item.name, timestamp, value } for each item
    return [];
  }
}
```

The base class creates the logger: use `this.logger`.

### Required methods {#required-methods-1}

| Method                            | What it does                                                                                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `testConnection()`                | Checks the source with the current settings. Throw an error to report a failure.                                                                                |
| `testItem(item, testingSettings)` | Reads one item, for the test button of the web interface. Return its content (`result`), with the durations of the connection and of the query in milliseconds. |

Your class also implements at least one of the [interfaces](#capability-interfaces-south-only) below.

### Optional methods {#optional-overrides-1}

`connect()` and `disconnect()` work as in a [North connector](#optional-overrides). Always call the method of the base class at the end of yours: it starts the subscriptions and updates the state of the connector.

These other methods adapt the way the base class queries the items:

| Method                                        | Use                                                                                                                         |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `filterDirectItems()`, `filterHistoryItems()` | Choose the items sent to `directQuery()` and to `historyQuery()`, when the connector has both                               |
| `getMaxParallelRun()`                         | Number of queries run at the same time. The default is 1.                                                                   |
| `applyCachingStrategy()`                      | Applies the caching strategy of the items, for example to keep only the values that changed. Call it before `addContent()`. |
| `isRunCancelled()`                            | Tells whether the connector is stopping. Check it in a long loop, to stop early.                                            |

### Interfaces of a South connector {#capability-interfaces-south-only}

The file `backend/src/south/south-interface.ts` defines five interfaces. The base class detects the ones your class implements: there is nothing to declare, apart from the [manifest](./manifest.md#south). A class can implement several of them.

| Interface                     | Use                                                     | Examples               |
| ----------------------------- | ------------------------------------------------------- | ---------------------- |
| `SouthDirectQuery`            | Read the current values, or files                       | Modbus, folder scanner |
| `SouthHistoryQuery`           | Read the data of a time range                           | OPC UA, SQL databases  |
| `SouthSubscription`           | Receive data when the source sends it                   | MQTT, OPC UA           |
| `SouthExplore`                | Let the user browse the source                          | OPC UA, folder scanner |
| `SouthConfigurationDiscovery` | List the content of the source, to create items from it | OPC UA, SQL databases  |

#### `SouthDirectQuery` {#southdirectquery}

```typescript
interface SouthDirectQuery {
  directQuery(items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<unknown | null>;
}
```

OIBus calls `directQuery()` each time a scan mode triggers. Pass the data to the engine with `addContent()`, then return the last value: the web interface shows it.

#### `SouthHistoryQuery` {#southhistoryquery}

```typescript
interface SouthHistoryQuery {
  historyQuery(
    items: Array<SouthConnectorItemEntity<SouthItemSettings>>,
    startTime: Instant,
    endTime: Instant,
    startTimeFromCache: Instant
  ): Promise<{ trackedInstant: Instant | null; value: unknown | null }>;
}
```

The base class calculates the time range and can split it into intervals:

- `startTime` and `endTime` are the limits of the interval to query.
- `startTimeFromCache` is the start of the whole range, before it was split.

Return the timestamp of the most recent value in `trackedInstant`. OIBus stores it, and the next query starts from there, even after a restart. If there is no data, return `{ trackedInstant: null, value: null }`. When a query fails, throw the error: the interval is not skipped.

#### `SouthSubscription` {#southsubscription}

```typescript
interface SouthSubscription {
  subscribe(items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<void>;
  unsubscribe(items: Array<SouthConnectorItemEntity<SouthItemSettings>>): Promise<void>;
}
```

OIBus calls these methods when the connector connects and when its items change, only with the items to add or to remove. When data arrives, call `addContent()` from your event handler.

The items concerned are the ones with the scan mode **Subscription**. The manifest must [accept it](./manifest.md#items-south-only).

#### `SouthExplore` {#southexplore}

```typescript
interface SouthExplore {
  explore(parentId: string | null): Promise<Array<SouthConnectorExploreEntry>>;
}
```

Return the entries under `parentId`, one level at a time, or the first level when it is `null`.

#### `SouthConfigurationDiscovery` {#southconfigurationdiscovery}

```typescript
interface SouthConfigurationDiscovery {
  discover(scope: Record<string, unknown>): Promise<Array<OIBusRecord>>;
}
```

Return everything the source contains in this scope, as one flat list of records: the points of a tree, or the rows of a metadata query. The field `discovery` of the manifest sets the type of scope.

### Pass data to the engine {#pushing-data--addcontent}

```typescript
await this.addContent(
  content, // the data, see below
  queryTime, // when it was read
  items // the items it comes from
);
```

| Content                                             | Use                                                                                           |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `{ type: 'record-list', content: [...] }`           | Points, as `{ pointId, timestamp, value }` with optional other fields, or the rows of a query |
| `{ type: 'file', filePath: '...' }`                 | A file on the disk                                                                            |
| `{ type: 'file', content: '...', filename: '...' }` | A payload in memory, such as an MQTT message. `filename` is optional.                         |

The engine applies the transformers and writes the result in the cache of the North connectors. Never write in a cache yourself.

## Lifecycle {#lifecycle}

| Step        | South connector                                                                                                                                                    | North connector                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Start       | `start()`, then `connect()`, then `subscribe()`                                                                                                                    | `start()`, then `connect()`                                                                            |
| Run         | At each scan mode, `directQuery()` then `historyQuery()`, for the items of this scan mode, divided by [group](../../guide/concepts/data-flow.mdx#items-and-groups) | At each scan mode or when the cache holds enough data, `handleContent()` for each content of the cache |
| After a run | The base class stores the `trackedInstant`                                                                                                                         | The content is deleted or archived. After an error, it is kept or moved to the error folder.           |
| Stop        | `stop()` waits for the current query, then calls `disconnect()`                                                                                                    | `stop()` waits for the current sending, then calls `disconnect()`                                      |

The engine has one timer for each scan mode, which it shares between the connectors: never create a timer to read or send data.

## Tests {#tests}

Write the tests in `<connector>.spec.ts`, next to the class. The target is 100% coverage, errors and test methods included.

The tests use the test runner of Node.js (`node:test`). The helpers `createMock`, `mockModule` and `reloadModule`, in `backend/src/tests/utils/test-utils.ts`, replace the services and the client library of the protocol. To start, copy the structure of the tests of a connector with the same interfaces.

Run a single file from `backend/`:

```bash
node --experimental-config-file=test.config.json --test src/south/south-modbus/south-modbus.spec.ts
```

To try the connector against a server, use the [local test stack](../local-test-stack.md).
