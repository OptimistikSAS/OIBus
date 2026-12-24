---
title: History queries
sidebar_label: History queries
description: Retrieve the past data of a database or historian once with an OIBus history query, over the time range you choose, and send it to a North connector.
keywords: [history query, backfill, historical data, historian, data recovery, time range, export]
---

# History queries

A **history query** retrieves the past data of a source over a time range, and sends it once. OIBus uses it to back-fill the data
from before your installation, or to export a period again. It runs next to your connectors, without changing what they
collect.

:::concept[History query or history-capable connector?]
A South connector that reads history follows the source continuously: it starts from the last data it retrieved, and catches up
after an interruption. A **history query** has a start, an end, and stops when it is done. It works on its own copy of the
connectors, and does not change their progress. See [History](../concepts/data-flow.mdx#history).
:::

## Compatible South connectors {#compatible-south-connectors}

| Family     | Connectors                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Industrial | [OPC UA (HA mode)](../south-connectors/opcua.mdx), [OPC Classic (HDA mode)](../south-connectors/opc.mdx), [OSIsoft PI](../south-connectors/osisoft-pi.mdx), [BACnet/IP (trend logs)](../south-connectors/bacnet.mdx#history-from-trend-logs)                                                                                                                                                                     |
| Databases  | [InfluxDB](../south-connectors/influxdb.mdx), [MongoDB](../south-connectors/mongodb.mdx), [MSSQL](../south-connectors/mssql.mdx), [MySQL / MariaDB](../south-connectors/mysql.mdx), [ODBC](../south-connectors/odbc.mdx), [OLE DB](../south-connectors/oledb.mdx), [Oracle Database](../south-connectors/oracle.mdx), [PostgreSQL](../south-connectors/postgresql.mdx), [SQLite](../south-connectors/sqlite.mdx) |
| Web        | [OIAnalytics](../south-connectors/oianalytics.mdx), [REST](../south-connectors/rest.mdx)                                                                                                                                                                                                                                                                                                                         |

## Creating a history query {#create-a-history-query}

On the **History queries** page, create a history query. The wizard has these steps:

| Step                       | What you set                                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Source and destination** | The [name](#general) and the [time range](#time-range), then the South and North connectors. For each one, choose **New settings** or **Duplicate existing**. |
| **South**                  | The connection to the source.                                                                                                                                 |
| **Items**                  | The [items](#south-and-north-configuration) to read.                                                                                                          |
| **Transformers**           | The [transformers](./transformers.mdx) applied before the data is cached.                                                                                     |
| **North**                  | The connection to the target, and the [cache settings](../north-connectors/common-settings.md#cache-settings).                                                |
| **Review & save**          | A summary, and what is left to fix.                                                                                                                           |

When you duplicate existing connectors, their steps are already filled in and are skipped: with a copied South and a
copied North, you go straight to the review. You can still open these steps to change them. Changing a history query never changes the
connectors it was copied from.

You can also **Duplicate** a history query from the list, with its connectors, items and transformers.

A new history query does not run until you [start](#execution-controls) it.

## Settings {#settings}

### General {#general}

| Setting         | Description                    | Example value            |
| --------------- | ------------------------------ | ------------------------ |
| **Name**        | A label for the history query. | `Backfill January 2024`  |
| **Description** | Optional context.              | `Export after an outage` |

### Time range {#time-range}

| Setting               | Description                                                                                                   | Example value       |
| --------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------- |
| **Start**             | Beginning of the period to retrieve. Default: one day ago.                                                    | `2024-01-01, 00:00` |
| **End**               | End of the period to retrieve. Default: now.                                                                  | `2024-02-01, 00:00` |
| **Max read interval** | Under **Read in chunks**. Longest period asked in one query, in seconds. The range is split. Default: `3600`. | `3600`              |
| **Read delay**        | Under **Read in chunks**. Pause between two queries, in milliseconds. Default: `200`.                         | `200`               |

To choose these last two values, see
[Max read interval](./history-tuning.md#max-read-interval-bounding-how-much-a-single-query-asks-for) and
[Read delay](./history-tuning.md#read-delay-pacing-consecutive-sub-queries).

:::warning[SQL queries need both variables]
For a SQL connector, the query must use `@StartTime` and `@EndTime`. Otherwise, the range is not split and the period you chose is
not applied:

```sql
SELECT * FROM sensor_data
WHERE timestamp > @StartTime
AND timestamp <= @EndTime
```

:::

### Items and transformers {#south-and-north-configuration}

The South and North connectors of a history query have the same connection settings as the others. Three things differ:

- **Items** only have a name, a status, a description and the settings of their connector type. They have no schedule, group,
  offset nor caching strategy: they all use the time range of the history query. Only the enabled items are read.
- **Transformers** have a single source, the South of the history query. Each one applies to all the items or to chosen ones. See
  [Configuring a transformer](./transformers.mdx#configuring-a-transformer). Without transformer, nothing is sent.
- **The North** has no [queue of contents waiting to be cached](../north-connectors/common-settings.md#content-waiting-to-be-cached).
  When its cache is full, the history query waits instead of dropping data.

[Test each item](../south-connectors/common-settings.md#testing-an-item) before you start the query. When the connector supports
it, **Explore** browses the data source and adds
[items from the selected nodes](../south-connectors/explore-and-sync.md#adding-explored-nodes-as-items), or
[writes the query of an item from tables](../south-connectors/explore-and-sync.md#sql-tables-as-items). A history query has no items
synchronisation.

## Running a history query {#execution-controls}

| Action      | Effect                                                                                    |
| ----------- | ----------------------------------------------------------------------------------------- |
| **Start**   | Runs a new history query from its **Start**.                                              |
| **Pause**   | Stops it, and keeps its progress. The period being read is read again on resume.          |
| **Resume**  | Continues a paused history query.                                                         |
| **Restart** | Runs a finished history query again from its **Start**. Its progress and cache are reset. |

A history query is finished once the South has read the whole range, and the North has sent the content of its cache.

When you save the changes of a history query, OIBus asks whether to reset its cache. Answer **Yes** to start over from
**Start**, or **No** to keep the current progress.

:::warning[Resetting sends data again]
After a reset, the data already sent is retrieved and sent again. The target may receive duplicates.
:::

## Following the progress {#monitoring}

The page of a history query shows live metrics. The progress depends on how the connector reads its items:

| Connectors                                                                                       | Progress                                                                                                                                   |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Those that read all the items together, such as OPC UA                                           | **Data retrieved** (share of the time range) and **Interval progress** (current chunk)                                                     |
| Those that read [one item at a time](../south-connectors/common-settings.md#groups), such as SQL | **Items processed**, **Current item progress**, and the **Items status** table: pending, running or done, last value and number of records |

- **South metrics** also show the number of values and files retrieved, their rate, the estimated time remaining, the last
  connection, the last run, and the last value or file.
- **North metrics** show the size of the cache, error and archive folders, the last connection, the last run and the last content sent.

The **Activity** section also has the [history of these metrics](../administration/monitoring.mdx#on-a-connector-or-history-query-page)
and the logs.

## Automatic recovery {#automatic-recovery}

OIBus remembers how far each item, or the whole query, has progressed. After a failure, it tries again by itself. After a restart
of OIBus, it resumes from there. Only the period being read at that time is read again.
