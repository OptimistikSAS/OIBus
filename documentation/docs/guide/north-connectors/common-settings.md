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

| Setting                                 | Description                                                                                                                                                                                                                             | Example Value |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| **Minimum delay between transmissions** | Time (in milliseconds) to wait between transmissions.                                                                                                                                                                                   | `1000`        |
| **Maximum number of elements**          | Maximum number of elements sent in a single transmission. `0` means no limit. Cached contents of the same type and data source are grouped into one transmission, up to 32 MB; a content is never split, and files are sent one by one. | `10000`       |
| **Maximum storage size**                | Maximum size (in MB) for cache + error + archive. Excess data is discarded once the limit is reached. `0` means no limit.                                                                                                               | `1000`        |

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

:::tip Retryable Send
Some North connectors, such as the [OIAnalytics North Connector](./oianalytics.md), will **indefinitely retry** sending
data for specific errors, even after the retry count is exceeded. This covers network failures as well as certain HTTP
error responses (e.g. authentication or rate-limiting errors) that are expected to resolve once the underlying issue —
a misconfigured API key, a temporary outage — is fixed, rather than moving the data to the error folder. These
failures are not counted as failed attempts: once their cause is fixed, a content failing for another reason still gets
all its retries.
:::

:::note Integrity check
OIBus records the SHA-256 hash of each content it caches, and checks it before sending the content. A content altered since it was cached (disk error, truncation after a power loss, manual edit) is
moved to the error folder at once, without retry, and an error is logged. Content cached by a version without this check
is not checked.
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

To send data as it is, use a passthrough transformer: [File (as is, renamed or converted)](../engine/transformers.mdx#file-as-is-renamed-or-converted) for files
and JSON payloads, or [File](../engine/transformers.mdx#file-from-records) for record lists (the OIAnalytics setpoints
included).
