---
title: South connector common settings
sidebar_label: Common settings
description: Create a South connector in OIBus, organise its items in groups, schedule and test them, filter the values to cache and track the history already read.
keywords: [South connector, items, item group, caching strategy, tracked instant, CSV import, data collection]
---

# Common settings

A **South connector** collects data from one source, such as an MQTT broker, a PLC or a SQL database, and hands it to the
North connectors of OIBus. This page explains what all South connectors share: items, groups, schedules, tests, CSV files,
caching strategies and the tracking of the history already read. The settings of each type are on its own page.

:::concept[Connector, item and group]
A **connector** holds the connection to a source: its address, its credentials, its timeouts. An **item** is one thing to
read from this source: a tag, a topic, a query or a set of files. A **group** gathers items read on the same schedule, with
the same settings. One connector usually has many items. See
[South and North](../concepts/data-flow.mdx#south-and-north) and [Items and groups](../concepts/data-flow.mdx#items-and-groups).
:::

## Adding a South connector {#adding-a-south-connector}

1. On the **South** page, create a connector.
2. In the **Connector** step, choose **New settings** and a connector type, or **Duplicate existing** to start from the
   settings, groups and items of another connector.
3. In the **Settings** step, fill in the [settings of the connector](#specific-section) and test them.
4. In the **Items** step, add the [items](#items) to read. You can also add them later.
5. In the **General** step, give the connector a [name](#general-settings).
6. In the **Review & save** step, check the summary and save.

A new connector is saved from the last step. When you edit a connector, you can save from any step. Its items, groups and
[items synchronisations](./explore-and-sync.md#items-synchronisation) are saved together with it.

## General settings {#general-settings}

| Setting         | Description                                                               | Example value         |
| --------------- | ------------------------------------------------------------------------- | --------------------- |
| **Name**        | A label to recognise the connector in the lists, the logs and the charts. | `Packaging line PLC`  |
| **Status**      | Whether the connector runs. A disabled connector collects nothing.        | Enabled               |
| **Description** | Optional context: location, access rights, person to contact.             | `Production database` |

## Specific settings {#specific-section}

The connection settings depend on the type of the connector: see the page of each connector.

### Testing the connection {#testing-connection}

**Test settings** connects to the source with the settings as you typed them, saved or not. Test the connection before you
test individual items.

## Groups {#groups}

A group gives several items the same schedule and the same reading settings.

| Setting              | Description                                                                                                                                                | Example value |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| **Group name**       | Unique name of the group in the connector.                                                                                                                 | `Boiler room` |
| **Schedule**         | [Scan mode](../data-flow/scan-modes.mdx) of all the items of the group.                                                                                    | Every minute  |
| **Reading settings** | _History-capable connectors._ The [history settings](#item-fields) of all the items of the group, from **Max read interval** to **When no data is found**. | `3600` s      |
| **Caching**          | _IoT connectors._ The [caching strategy](#caching-strategy) of all the items of the group.                                                                 | On change     |

- An item of a group always uses the schedule, the history settings and the caching settings of its group. To change them,
  edit the group. An item can only override the **Threshold**, **Range low** and **Range high** of its group.
- An item without group has its own schedule and settings.
- An item that leaves its group, or whose group is deleted, keeps the settings of the group as its own, and the threshold and
  range it had overridden.
- A North connector can apply a [transformer](../data-flow/transformers.mdx#configuring-a-transformer) to a whole group.

:::info[Connectors that query one item at a time]
Folder Scanner, FTP, SFTP, InfluxDB, OIAnalytics, REST and the SQL connectors run one query per item, even in a group. The
group then only shares its schedule and settings. The other connectors read all the items of a group together.
:::

### Managing groups {#group-actions}

The groups are listed beside the items of the connector. Create one with **New group**, or from the **Group** field of an item.
Edit a group to change its settings or to delete it. Deleting a group does not delete its items.

### Importing and exporting groups {#importexport-groups}

**More actions on the groups** exports the groups to a CSV file, and imports them from one. Each row is a group:

| Column                                                                                                          | Connectors      | Content                                               | When empty                                 |
| --------------------------------------------------------------------------------------------------------------- | --------------- | ----------------------------------------------------- | ------------------------------------------ |
| `name`                                                                                                          | All             | Name of the group                                     | The row is refused                         |
| `scanMode`                                                                                                      | All             | Name of an existing scan mode                         | The row is refused                         |
| `startTimeOffset`, `endTimeOffset`, `maxReadInterval`, `readDelay`, `recoveryStrategy`, `emptyIntervalStrategy` | History-capable | [History settings](#item-fields)                      | `0`, `0`, `3600`, `200`, `oldest`, `keep`  |
| `caching`                                                                                                       | IoT             | [Caching settings, as a JSON object](#caching-column) | No caching strategy: every value is cached |

- The import only creates groups: a row whose name is already used, whatever the case, is refused.
- A row with an unknown scan mode, a text in a number column, or caching settings the connector does not support is refused.
- The refused rows are listed with their reason, and the other groups are created.
- The columns of settings the connector does not have are ignored.

## Concurrent execution {#concurrent-execution}

By default, a South connector runs one query at a time. When several scan modes fire together, the other items and groups wait
for their turn.

When a scan mode fires while the previous run of the same item or group is still running or waiting, the new run is skipped.
OIBus logs a warning, at most once an hour for each item or group. Frequent warnings mean that the schedule is too fast for
the source.

Some connectors have a **Max parallel queries** setting (`1` by default) to run several queries at once: OPC UA, BACnet/IP,
InfluxDB, MSSQL, MySQL, ODBC, OLE DB, Oracle and PostgreSQL. See for example
[OPC UA parallel queries](./opcua.mdx#parallel-queries).

## Items {#items}

An item reads one data point, one query or one set of files. There are three ways to create items:

- one by one, as explained below;
- from a [CSV file](#importexport-items);
- from what the source holds, with [Explore](./explore-and-sync.md#exploring-the-data-source), or automatically with an
  [items synchronisation](./explore-and-sync.md#items-synchronisation).

### Creating and editing an item {#creating-and-editing-an-item}

1. Give the item a name, a group or a schedule, and the settings of its connector type.
2. [Test the item](#testing-an-item) until it returns what you expect.
3. Under **Sent to**, choose the [North connectors](#where-the-data-of-an-item-is-sent) that receive its data.
4. Save. **Save & add another** saves the item and starts the next one with the same group, schedule and history settings.

While you create or edit a whole connector, the button is **OK** instead of **Save**: the items are saved with the connector.

### Item fields {#item-fields}

| Setting         | Description                                                                                              | Example value               |
| --------------- | -------------------------------------------------------------------------------------------------------- | --------------------------- |
| **Name**        | Unique name of the item in the connector. North connectors and transformers use it to identify the data. | `Reactor1.Temperature`      |
| **Status**      | Whether the item is read.                                                                                | Enabled                     |
| **Group**       | [Group](#groups) of the item, or **None** (default).                                                     | `Boiler room`               |
| **Schedule**    | [Scan mode](../data-flow/scan-modes.mdx) that triggers the reading. Set by the group when there is one.  | Every minute                |
| **Description** | Optional text about the item.                                                                            | `Reactor inlet temperature` |

The connectors that read history also have **Reading settings**. They bound and pace the queries, and are explained with
examples in [History tuning](../data-flow/history-tuning.md):

| Setting                   | Description                                                                                                                                                                                  | Example value                         |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| **Max read interval**     | Longest period asked in one query, in seconds. A longer period is split. Default: `3600`. `0` does not split.                                                                                | `3600`                                |
| **Read delay**            | Pause between two consecutive queries of a split period, in milliseconds. Default: `200`.                                                                                                    | `200`                                 |
| **Start time offset**     | Milliseconds added to the start of the period. A negative value reads again the end of the previous period, to catch late data. Default: `0`.                                                | `-60000`                              |
| **End time offset**       | Milliseconds added to the end of the period. A negative value leaves the most recent data for the next run. Default: `0`.                                                                    | `-5000`                               |
| **Recovery strategy**     | Order in which a split period is read. Default: **From oldest to newest**.                                                                                                                   | From oldest to newest                 |
| **When no data is found** | Whether an empty period is read again. Default: **Query the same period again next time**. See [When no data is found](../data-flow/history-tuning.md#when-no-data-is-found-sparse-sources). | Query the same period again next time |

The IoT connectors have [caching settings](#caching-strategy). The other settings of an item depend on its connector type.

### Testing an item {#testing-an-item}

**Run test** queries the source with the settings as you typed them, saved or not. Nothing is cached nor sent.

- **Raw** shows the data as the item gets it. You can also choose a North connector, to see the data after its transformer.
  See [Testing a transformer against a real South item](../data-flow/transformers.mdx#testing-a-transformer-against-a-real-south-item).
- For a history-capable connector, **Query data from** and **Query data until** set the period to read: the last 10 minutes by
  default.
- The test ignores the [activation window](../data-flow/scan-modes.mdx#activation-window) of the scan mode.
- A file larger than 1 MB is only read up to its first megabyte, and the test tells which part is shown. This applies to the
  files downloaded by the REST connector, and to those the Folder Scanner, FTP and SFTP connectors give to a transformer.

### Where the data of an item is sent {#where-the-data-of-an-item-is-sent}

The data of an item only reaches a North connector through a [transformer](../concepts/data-flow.mdx#transformers) of this North
connector. **Sent to** lists the North connectors, with the transformer each one applies to the item.

- **Send** starts sending the item to a North connector that does not receive it yet.
- **Change** sends the item through another transformer.

In both cases, choose the transformer, its options, and what it applies to:

| **For**                        | Effect                                                                            |
| ------------------------------ | --------------------------------------------------------------------------------- |
| **This item**                  | Only this item. Takes precedence over a transformer of its group or connector.    |
| **Its group**                  | All the items of the group. Takes precedence over a transformer of the connector. |
| **All the items of the south** | Every item of the South connector.                                                |

OIBus tells how many other items the choice sends too. The transformers are saved with the item, in one operation: if the
item cannot be saved, no transformer is added.

### Item actions {#item-actions}

- Select the name of an item to see its settings and its [last retrieved value](#inspecting-the-last-retrieved-value), and to
  test it.
- The menu of an item offers **Duplicate**, **Audit trail** (the changes made to the item) and **Delete…**.
- Select several items to use **Enable selected**, **Disable selected**, **Delete selected** or **Move to group**.

### Importing and exporting items {#importexport-items}

Export the items of a connector to a CSV file to edit them in bulk, or to get a template with the right columns:

| Column                                                                                                          | Connectors      | Content                                                        |
| --------------------------------------------------------------------------------------------------------------- | --------------- | -------------------------------------------------------------- |
| `name`, `description`, `enabled`                                                                                | All             | General settings of the item                                   |
| `scanMode`                                                                                                      | All             | Name of an existing scan mode. Optional for an item of a group |
| `group`                                                                                                         | All             | Name of the group. Empty for an item without group             |
| `maxReadInterval`, `readDelay`, `startTimeOffset`, `endTimeOffset`, `recoveryStrategy`, `emptyIntervalStrategy` | History-capable | [History settings](#item-fields)                               |
| `caching`                                                                                                       | IoT             | [Caching settings, as a JSON object](#caching-column)          |
| `settings_*`                                                                                                    | All             | One column per setting of the connector type                   |

The items of a group are exported with the settings of the group, and with the threshold and range they override.

The import checks the file first, and lists the items to create and the items in error with their reason. Only the valid ones
are created.

- An import creates items, it does not update them: an item whose name is already used is in error. To replace all the items,
  check **Erase existing elements**.
- A group that does not exist is created from the first of its rows that has a scan mode, with the history and caching
  settings of this row. When none has a scan mode, its items are in error.
- An item of a group keeps the threshold and range of its `caching` cell that differ from the group's, as overrides.
- An empty cell leaves the setting unset.
- An item is in error when one of its `settings_*` cells must hold JSON and does not.

:::warning[Erase existing elements]
This option deletes all the items of the connector, then creates those of the file. The new items start without
[tracked instant](#max-instant-tracking) of their own, and the transformers applied to specific items must be set again.
:::

#### The caching column {#caching-column}

The `caching` cell holds the [caching strategy](#caching-strategy) and the settings it uses, as a JSON object. It is empty
without caching strategy.

```json
{ "strategy": "onChange" }
```

```json
{ "strategy": "threshold", "thresholdType": "percentage", "threshold": 5, "rangeLow": 0, "rangeHigh": 100, "maxCachingInterval": 60000 }
```

## Caching strategy {#caching-strategy}

A caching strategy keeps only the useful values of an item, to reduce the size of the cache and the traffic of the North
connectors. It suits stable or slowly changing points. It is available for the IoT connectors: OPC UA, OPC Classic, Modbus, ADS,
Siemens S7, EtherNet/IP, MQTT and BACnet/IP.

| Setting                       | Description                                                                                                                                             | Example value |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| **Caching strategy**          | **All values** (default), **On change** or **Threshold**. See below.                                                                                    | On change     |
| **Threshold type**            | _Threshold only._ **Absolute** compares the difference itself. **Percentage** compares it with a percentage of the range.                               | Percentage    |
| **Threshold**                 | _Threshold only._ The value is cached when it moves by more than this difference, or this percentage of the range.                                      | `5`           |
| **Range low**, **Range high** | _Percentage only._ Bounds of the expected values.                                                                                                       | `0`, `100`    |
| **Max caching interval**      | _On change and Threshold._ A value is cached anyway once this time has elapsed since the last cached one, in milliseconds. Empty (default) disables it. | `3600000`     |

- **All values** caches every value.
- **On change** caches a value when it differs from the last cached one. It accepts any type of value, including objects.
- **Threshold** caches a number when it moves enough from the last cached one. Values that are not numbers are always cached. This
  strategy is not available for MQTT, whose messages are not always numbers.

For example, with a range from `0` to `200` and a threshold of `5` %, a value is cached when it moves by more than `10`.

The first value of an item is always cached. OIBus remembers the last cached value when it restarts, except for the
[MQTT items with a wildcard](./mqtt.mdx#on-change), which compare the messages of each topic.

:::tip
Set a **Max caching interval** to tell a stable point from a point that is no longer read.
:::

## Tracked instant {#max-instant-tracking}

A history-capable connector remembers the timestamp of the last data it retrieved, called the **tracked instant**. The next
run starts from it, so that only new data is read, and nothing is missed after an interruption.

:::concept[Why track an instant?]
A historian or a database keeps past data. OIBus could read all of it at each run, or only the last minutes, but the first is
slow and the second loses data when the network is down for an hour. By remembering where it stopped, OIBus reads exactly what
is missing, whether the last run was ten seconds or two days ago.
:::

- The connectors that [query one item at a time](#groups) track one instant per item, even in a group.
- The other connectors read a group as a whole, and track one instant for the whole group. An item without group tracks its own.
- When **When no data is found** is set to **Skip this period next time**, a period without data also moves the tracked instant.

### Behaviour when the configuration changes {#behaviour-when-configuration-changes}

| Change                                          | Effect on the tracked instant                                                                                                                                   |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An item joins a group                           | The item resumes from the instant of the group. A group without instant yet starts from the oldest instant of the items that join it, so that none misses data. |
| An item leaves a group, or the group is deleted | The item takes over the instant of the group. The last cached value is not taken over: the next query fills it.                                                 |
| The scan mode of a group changes                | The instant is kept.                                                                                                                                            |
| An item is deleted                              | Its own instant is deleted. The instant of a group is kept as long as the group has other items.                                                                |
| The connector is deleted                        | All its instants are deleted.                                                                                                                                   |

The first two rows concern the instant shared by a group. An item that tracks its own instant keeps it in all cases.

:::warning[Changing the reading settings]
A new **Max read interval**, **Start time offset** or **End time offset** applies from the current tracked instant. A very
different offset can cause a small gap or duplicates at the boundary.
:::

### Inspecting the last retrieved value {#inspecting-the-last-retrieved-value}

Select the name of an item to see what OIBus keeps for it:

| Field               | Content                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| **Last Query Time** | When the item was last read.                                                                            |
| **Tracked Instant** | The instant the next run starts from. Empty when no data was retrieved yet.                             |
| **Cached Value**    | The last value cached or, for the file connectors, the files already seen with their modification time. |

For an item whose group shares one tracked instant, **Group last tracked value** shows what OIBus keeps for the group.

Use it to:

- check that a new item has started to collect data;
- see how far behind an item is, by comparing the tracked instant with the current time;
- check whether a file connector has already seen a file.
