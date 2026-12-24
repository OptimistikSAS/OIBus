---
title: Common settings of the North connectors
sidebar_label: Common settings
description: Set when an OIBus North connector sends its data, how much it keeps in its cache, how it retries after an error, and which transformers it uses.
keywords: [North connector, cache, retry, error folder, throttling, archive, transformers, sending schedule]
---

# Common settings of the North connectors

A North connector sends the data collected by OIBus to an application, a database, a device or a folder. This page explains the settings
every North connector has: when it sends the data, what it does after an error, and how much it keeps on disk. The settings of each
type are on its own page.

:::concept[What does a North connector do?]
Each [South connector](../concepts/data-flow.mdx#south-and-north) gives its data to the North connectors. A North connector transforms this
data into the format its target expects, writes it to its own _cache_, on disk, then sends it. If the target cannot be reached, the data
waits in the cache. Each North connector has its own cache: a slow or stopped target does not delay the others.
:::

## Add a North connector {#adding-a-north-connector}

1. On the **North** page, click **+** and select a type.
2. Fill in the settings of the connector, and test them with **Test settings**.
3. Set when the data is sent, and what happens after an error, in the [cache settings](#cache-settings).
4. Add a [transformer](#transformers) for each source: without one, the connector receives nothing.
5. Save, and follow the data on the page of the connector.

## General settings {#general-settings}

| Setting         | Description                                                        | Example value              |
| --------------- | ------------------------------------------------------------------ | -------------------------- |
| **Name**        | Name of the connector, which must be explicit for the other users. | `MQTT broker of the plant` |
| **Description** | Optional details: contact, access rights, purpose...               | `Production broker`        |
| **Status**      | Enable or disable the connector.                                   | Enabled                    |

:::warning
A disabled North connector receives no data. What the South connectors collect meanwhile is not kept for it.
:::

## Settings of the type {#specific-section}

See the page of each connector.

### Connection test {#testing-connection}

**Test settings** connects to the target with the settings of the form, before you save them. When the target presents a certificate or a
host key OIBus does not trust yet, the test shows it, and lets you trust it. See
[Server identity](../security/overview.md#server-identity).

## Cache settings {#cache-settings}

### When the data is sent {#trigger-conditions}

The data is sent at the first of these conditions:

| Setting                | Description                                                                                                                                            | Example value      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| **Schedule**           | The [scan mode](../data-flow/scan-modes.mdx) which sends the data of the cache.                                                                        | `Every 10 seconds` |
| **Number of elements** | Send as soon as the cache holds this number of elements (records, values, messages...), without waiting for the schedule. `0`: never. Default: `1000`. | `1000`             |
| **Number of files**    | Send as soon as the cache holds this number of files, without waiting for the schedule. `0`: never. Default: `1`.                                      | `10`               |

### Throttling {#throttling}

These settings protect the target, the network and the disk of OIBus.

| Setting                                                 | Description                                                                                                                             | Example value |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| **Minimum delay between two transmissions**             | Time, in milliseconds, between two transmissions. Default: `200`.                                                                       | `1000`        |
| **Maximum number of elements**                          | Most elements sent in one transmission. `0`: no limit. Default: `10000`.                                                                | `10000`       |
| **Maximum cache size (0 = no limit)**                   | Size of the cache, in MB, above which new data is **discarded**. The error folder and the archive have their own maximum. Default: `0`. | `1000`        |
| **Maximum contents waiting to be cached**               | Most contents in the [queue](#content-waiting-to-be-cached), from 1 to 100,000. Default: `100`.                                         | `100`         |
| **Maximum memory of the contents waiting to be cached** | Most memory used by this queue, in MiB, from 1 to 16,384. Default: `64`.                                                                | `64`          |

The contents of the same type and of the same source are grouped in one transmission, up to the **Maximum number of elements** and 32 MB.
A content is never split, and files are sent one by one.

### Queue before the cache {#content-waiting-to-be-cached}

The data of the South connectors waits in a queue, in memory, until the North connector has transformed it and written it to its cache. A
slow North connector (long custom transformer, large file to convert, slow disk) therefore delays neither the South connectors nor the
other North connectors. History queries, the OIBus API and the OIAnalytics setpoints do not use this queue.

**When the queue is full**

- The new contents are written to disk as they came, and transformed later, in order. They appear in the cache explorer as
  **Not transformed**, and are never sent as they are.
- A warning is logged. The North connector is slower than the data it receives: check its transformers and the scan modes of the South
  connectors.
- The contents waiting to be written to disk stay in memory, up to **Maximum memory of the contents waiting to be cached**. Beyond, new
  contents are **dropped**. A warning gives their number, at most once a minute.

A change of the two limits applies at once, without restarting the connector. Raise them only if the machine has enough memory for every
North connector. A file only counts for its name, as it stays on disk.

**Files of the South connectors**

- A file is kept in the `cache/queue` folder of the data folder until every North connector has cached it. The South connector removes or
  moves its own file as soon as it is in the queue.
- The files waiting, and the contents of the queue written to disk, count towards the **Maximum cache size**. Once it is reached, a new file
  is dropped, with a warning.
- When no North connector takes the file, the South connector leaves it at its source, and sends it again at a next scan. When at least one
  takes it, it is not sent again to the others.

**When OIBus stops**

- The contents of the queue are written to disk. They are cached at the next start, before the new ones.
- The content being transformed has 5 seconds in all to finish. Its transformation is then interrupted, and the content is written to disk.
- After an unexpected stop, such as a power cut, the contents which were only in memory are lost. The files left in `cache/queue` are
  removed at the next start, with a warning listing them.

:::info[History queries]
A history query does not drop data when the cache is full: it waits until its North connector has cached its content, and until the cache is
below its maximum size.
:::

### Errors {#errors}

| Setting                                         | Description                                                                                   | Example value |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------- |
| **Delay to wait before retry after error**      | Time, in milliseconds, before a content is sent again. Default: `5000`.                       | `5000`        |
| **Number of retries**                           | Number of times a content is sent again before it is moved to the error folder. Default: `3`. | `3`           |
| **Retention duration for errored data**         | Time, in hours, the contents stay in the error folder. `0`: forever. Default: `0`.            | `72`          |
| **Maximum size of errored data (0 = no limit)** | Size of the error folder, in MB, above which the oldest contents are deleted. Default: `0`.   | `1000`        |

Not every error counts as an attempt:

| Error                                                                               | What happens                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The target cannot be reached, or cannot answer for now                              | Most connectors keep the content in the cache and send it again **without limit**. The attempts are not counted. The page of each connector tells which errors are concerned, under **Errors and retries**. |
| The target refuses the content                                                      | The attempts are counted, even across restarts of OIBus. After the last one, the content is moved to the error folder, and the next one is sent.                                                            |
| The type of the content is not accepted by the connector                            | The content is moved to the error folder at once.                                                                                                                                                           |
| The size of the content has changed since it was cached (power cut, file edited...) | The content is moved to the error folder at once.                                                                                                                                                           |
| The transformation fails                                                            | The original content is kept in the error folder, marked **Not transformed**, with the error of the transformer.                                                                                            |

**Send a content of the error folder again**

The cache explorer, opened with **Explore cache** on the page of the connector, shows why each content failed, its number of attempts and the
transformer which produced it. Fix the cause, then move the content back to the cache:

- It gets all its retries again.
- A content edited to fix it is sent as it is now: its new size is recorded.
- A content marked **Not transformed** goes through the current transformers again. If the transformation still fails, it stays in the error
  folder with the new error.

The search returns at most 10,000 contents per folder, the oldest first, and says how many others match, up to 100,000. Search by date, name
or id to narrow it.

:::info
A failed transformation of data received from the OIBus API or from the OIAnalytics setpoints is not kept: their sender gets the error.
:::

### Archive {#archive}

The archive keeps a copy of the data already sent.

| Setting                                          | Description                                                                            | Example value |
| ------------------------------------------------ | -------------------------------------------------------------------------------------- | ------------- |
| **Enabled**                                      | Keep the contents sent in the archive. Default: disabled.                              | Enabled       |
| **Retention duration for archived data**         | Time, in hours, the contents stay in the archive. `0`: forever. Default: `72`.         | `168`         |
| **Maximum size of archived data (0 = no limit)** | Size of the archive, in MB, above which the oldest contents are deleted. Default: `0`. | `1000`        |

:::warning[Disk space]
With a retention of `0` and no maximum size, the error folder and the archive grow until the disk is full. Set at least one of them.
:::

## Transformers {#transformers}

A [transformer](../data-flow/transformers.mdx) converts the data of a source into the format the target expects, **before** it is written to the
cache. It can also filter the data, rename its fields or change its values.

Each transformer applies to a **source**: a South connector (with all or some of its items), the OIBus API, or the OIAnalytics setpoints.
Select the source first: OIBus then lists the transformers which suit both this source and the type of the North connector. See
[Configure a transformer](../data-flow/transformers.mdx#configuring-a-transformer).

| North connector                                                                                                                                                                                                     | Transformers                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Amazon S3](./aws-s3.md), [Azure Blob Storage](./azure-blob.md), [Azure Data Explorer](./azure-data-explorer.md), [File writer](./file-writer.md), [FTP / FTPS](./ftp.md), [REST API](./rest.md), [SFTP](./sftp.md) | File ([records](../data-flow/transformers.mdx#file-from-records), [files](../data-flow/transformers.mdx#file-from-file))                                       |
| [OIAnalytics](./oianalytics.md)                                                                                                                                                                                     | OIAnalytics payload ([records](../data-flow/transformers.mdx#oianalytics-payload), [files](../data-flow/transformers.mdx#oianalytics-payload-from-file)), File |
| [MQTT](./mqtt.md)                                                                                                                                                                                                   | MQTT payloads ([records](../data-flow/transformers.mdx#mqtt-payloads), [files](../data-flow/transformers.mdx#mqtt-payloads-from-file))                         |
| [Modbus](./modbus.mdx)                                                                                                                                                                                              | Modbus values ([records](../data-flow/transformers.mdx#modbus-values), [files](../data-flow/transformers.mdx#modbus-values-from-file))                         |
| [OPC UA](./opcua.md)                                                                                                                                                                                                | OPC UA values ([records](../data-flow/transformers.mdx#opcua-values), [files](../data-flow/transformers.mdx#opcua-values-from-file))                           |
| [InfluxDB](./influxdb.md)                                                                                                                                                                                           | InfluxDB points ([records](../data-flow/transformers.mdx#influxdb-points), [files](../data-flow/transformers.mdx#influxdb-points-from-file))                   |
| [SQL Server](./mssql.md), [MySQL and MariaDB](./mysql.md), [Oracle](./oracle.md), [PostgreSQL](./postgresql.md), [SQLite](./sqlite.md)                                                                              | SQL rows ([records](../data-flow/transformers.mdx#sql-rows), [files](../data-flow/transformers.mdx#sql-rows-from-file))                                        |
| [Console](./console.md)                                                                                                                                                                                             | Records ([files](../data-flow/transformers.mdx#records-from-file)), File                                                                                       |

When none of them suits your need, write a [custom transformer](../data-flow/transformers.mdx#custom-transformers).

## Choose the data to send {#data-filtering}

A North connector only receives the data of the sources and items its transformers are set for. **The data without a transformer is
ignored.**

To send data as it is, use the File transformer, for [files and JSON payloads](../data-flow/transformers.mdx#file-from-file) or for
[record lists](../data-flow/transformers.mdx#file-from-records).
