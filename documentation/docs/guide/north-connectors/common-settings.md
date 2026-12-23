---
sidebar_position: 0
---

# Common settings

A **North connector** sends data from OIBus to a target application. This page explains how to configure and manage
North connectors.

## Adding a North Connector {#adding-a-north-connector}

1. Navigate to the **North** page.
2. Click the **+** button.
3. Select a connector type and configure its settings.
4. Monitor or adjust settings from the connector's display page.

## General Settings {#general-settings}

| Setting         | Description                                                                      | Example Value       |
| --------------- | -------------------------------------------------------------------------------- | ------------------- |
| **Name**        | A user-friendly label to identify the connector's purpose.                       | `My MQTT Connector` |
| **Description** | Optional details about the connection, access rights, or unique characteristics. | `Production broker` |
| **Status**      | Enable or disable the connector (from the list or its display page).             | Enabled/Disabled    |

:::caution Disabled North Connectors
A disabled North connector **will not cache any data**.
:::

## Specific Section {#specific-section}

Refer to each connector’s documentation for type-specific settings.

### Testing Connection {#testing-connection}

Use the **Test settings** button to verify your connection configuration.

## Cache Settings {#cache-settings}

### Trigger Conditions {#trigger-conditions}

Configure when data is sent to the target application:

| Setting                | Description                                                                                                                   | Example Value |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------- |
| **Schedule**           | Define how often data is transmitted. Configure using [scan modes](../engine/scan-modes.mdx).                                 | `Every 10 s`  |
| **Number of elements** | (Record lists) Send data when the specified number of elements is reached, bypassing the schedule. `0` disables this trigger. | `1000`        |
| **Number of files**    | (Files) Send data when the specified number of files is reached, bypassing the schedule. `0` disables this trigger.           | `10`          |

### Throttling {#throttling}

Control data transmission to avoid overwhelming the target or network:

| Setting                                                 | Description                                                                                                                                                                                                                             | Example Value |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| **Minimum delay between transmissions**                 | Time (in milliseconds) to wait between transmissions.                                                                                                                                                                                   | `1000`        |
| **Maximum number of elements**                          | Maximum number of elements sent in a single transmission. `0` means no limit. Cached contents of the same type and data source are grouped into one transmission, up to 32 MB; a content is never split, and files are sent one by one. | `10000`       |
| **Maximum storage size**                                | Maximum size (in MB) for cache + error + archive. Excess data is discarded once the limit is reached. `0` means no limit.                                                                                                               | `1000`        |
| **Maximum contents waiting to be cached**               | Most contents waiting in the [queue](#content-waiting-to-be-cached) of the North connector.                                                                                                                                             | `100`         |
| **Maximum memory of the contents waiting to be cached** | Most memory (in MiB) held by the contents waiting in the [queue](#content-waiting-to-be-cached) of the North connector.                                                                                                                 | `64`          |

### Content waiting to be cached {#content-waiting-to-be-cached}

The content of the South connectors waits in a queue of each North connector until the North connector has
transformed it and written it to its cache. A South connector does not wait for the North connectors, so a North
connector slow to transform or cache its content (a custom transformer running until its timeout, a large file to
convert, a slow disk) does not delay the South connectors nor the other North connectors.

The queue of a North connector holds at most 100 contents and 64 MiB of content held in memory by default (a file read
from disk only counts for its name), set by **Maximum contents waiting to be cached** and **Maximum memory of the
contents waiting to be cached** in its [throttling settings](#throttling), from 1 to 100000 contents and from 1 to
16384 MiB (16 GiB). A change applies at once, without restarting
the North connector. Raise them only if the machine has the memory for them, for each North connector. When it is full,
a new content is written to the cache of the North connector as it came, waiting for its transformation, and so is every
content after it, to keep them in order: the North connector transforms them, oldest first, once its queue is empty, then
queues the next contents in memory again. It logs a warning when it starts writing content to disk. Such a warning means
the North connector transforms and caches content slower than it receives it: check its transformers and the scan modes
of the South connectors. The contents waiting to be written to disk are held in memory, whatever their number, up to
**Maximum memory of the contents waiting to be cached**: beyond, a new content is dropped, with a warning at most once a
minute with the number of contents dropped, as when the **Maximum storage size** is reached.

The contents written to disk count towards the **Maximum storage size**, and the cache explorer shows
them in the cache, marked as not transformed: they are never sent as they are. One whose transformation fails is moved
to the error folder, like the input of any [failed transformation](#errors).

A file of a South connector is kept in the `cache/queue` folder of the data folder until every North connector has
cached it: the South connector removes or moves its own file as soon as it is queued. The files waiting in its queue
count towards the **Maximum storage size** of a North connector: a new file is dropped, with the same warning, once its
cache and the files waiting reach it. When none of the North connectors using the file takes it, the South connector
leaves it at its source and sends it again at a next scan. A file taken by at least one of them is not sent again to the
others.

When OIBus stops or restarts (including a restart from the web interface or OIAnalytics, an upgrade or a configuration
import), the North connectors write to disk the content waiting in their queue, and the content queued while the South
connectors stop: they cache it at the next start, before the content received then. The content being transformed has
up to 5 seconds in all to be cached: then its transformation is interrupted, and it is written to disk too. The content
not written to disk by then, or waiting in memory when OIBus stops unexpectedly, is lost: the files left in
`cache/queue` are removed at the next start, with a warning listing them.

History queries, the OIBus API and the OIAnalytics setpoints do not use this queue. A history query waits for its North
connector to cache its content, and for its cache to go below its **Maximum storage size**, instead of dropping content.

### Errors {#errors}

Manage how OIBus handles transmission failures:

| Setting                                 | Description                                                                    | Example Value |
| --------------------------------------- | ------------------------------------------------------------------------------ | ------------- |
| **Delay to wait before retry**          | Time (in milliseconds) to wait before retrying after a failure.                | `5000`        |
| **Number of retry**                     | Number of retry attempts before moving failed data to the error folder.        | `3`           |
| **Retention duration for errored data** | Duration (in hours) to retain errored data. Set to `0` to retain indefinitely. | `72`          |

The failed attempts of a content are kept in the cache, so a content that keeps failing reaches the error folder even if
OIBus restarts in between. Moving a content back to the cache from the cache explorer gives it all its retries again.
The cache explorer shows the failed attempts of each content waiting to be sent and the error of the last one, why each
content of the error folder is there, and the transformer that produced each content.
A search of the cache explorer returns at most 10,000 contents per folder, the oldest first, and says how many more
recent ones match it, counted up to 100,000: narrow the search by date or name to see them. The name searched is the
name of the content, or its id.

:::note Failed transformations
A content whose transformation fails is not lost: the content the South connector or the history query sent is kept in
the error folder as it came, marked **Not transformed** in the cache explorer, with the error of the transformer. Once
the cause is fixed (a custom transformer corrected, for example), retrying it from the cache explorer transforms it again
with the current transformers, and the contents produced replace it in the cache. If its transformation fails again, it
stays in the error folder with the new error. The content of the OIBus API and of the OIAnalytics setpoints is not kept:
their sender gets the error.
:::

:::tip Retryable Send
Some North connectors, such as the [OIAnalytics North Connector](./oianalytics.md), will **indefinitely retry** sending
data for specific errors, even after the retry count is exceeded. This covers network failures as well as certain HTTP
error responses (e.g. authentication or rate-limiting errors) that are expected to resolve once the underlying issue —
a misconfigured API key, a temporary outage — is fixed, rather than moving the data to the error folder. These
failures are not counted as failed attempts: once their cause is fixed, a content failing for another reason still gets
all its retries.
:::

:::note Size check
OIBus records the size of each content it caches, and checks it before sending the content. A content whose size changed
since it was cached (truncated by a power loss, edited) is moved to the error folder at once, without retry, and an error
is logged. Moving a content back to the cache from the cache explorer records its size again: a content edited to fix it
is sent as it is.
:::

### Archive {#archive}

Enable archiving to retain transmitted data:

| Setting                                  | Description                                                                     | Example Value    |
| ---------------------------------------- | ------------------------------------------------------------------------------- | ---------------- |
| **Enabled**                              | Toggle to enable or disable archiving.                                          | Enabled/Disabled |
| **Retention duration for archived data** | Duration (in hours) to retain archived data. Set to `0` to retain indefinitely. | `168`            |

:::caution Disk Space
If files are retained indefinitely, manually clear the archive folder periodically to avoid excessive disk usage.
:::

## Transformers {#transformers}

Transformers run **before data is cached** — they process incoming data from South connectors and determine what
actually enters the North connector's cache. You can apply one or more transformers to a North connector to:

- **Filter data**: Include or exclude specific data points based on their source.
- **Modify data**: Change values, rename fields, or restructure data.
- **Enrich data**: Add additional context or metadata.
- **Convert formats**: Transform data between different formats (e.g., JSON to CSV).

Each transformer is associated with a **source** (a South connector, the OIBus API or OIAnalytics setpoints) and, for a
South connector, the items it applies to. When adding a transformer, you select the source first, then choose a compatible
transformer for that North connector type. See [Configuring a Transformer](../engine/transformers.mdx#configuring-a-transformer).

:::info Standard Transformers
Standard transformers are pre-built and available based on the source and North connector type. These transformers
cover common use cases and can be configured directly in the UI.
:::

:::tip Custom Transformers
For advanced use cases, you can create custom transformers:

- Go to the [Engine transformers section](../engine/transformers.mdx).
- Create a new transformer with your own code.
- Define configurable options for the transformer.

Your custom transformer will then be available for selection in the North connector settings.

:::

## Data Filtering {#data-filtering}

Transformers are also the mechanism for filtering which data a North connector receives: a North connector only
caches the data of the sources (and items) a transformer is configured for. **Data without transformer is ignored.**

To send data as it is, use a passthrough transformer: [File](../engine/transformers.mdx#file-from-file) for files
and JSON payloads, or [File](../engine/transformers.mdx#file-from-records) for record lists (the OIAnalytics setpoints
included).
