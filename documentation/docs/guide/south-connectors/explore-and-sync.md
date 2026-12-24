---
title: Explore a data source and synchronise items
sidebar_label: Explore and synchronise items
description: Browse what a data source holds from OIBus, create items from its tags or tables, and keep them up to date on a schedule with an items synchronisation.
keywords: [explore, browse tags, items synchronisation, tag discovery, metadata, OPC UA address space, OIAnalytics]
---

# Explore and synchronise items

OIBus can browse what a data source holds, such as the tags of an OPC UA server or the tables of a database, and create
the items of a [South connector](./common-settings.md#items) from it. You can create the items once, or let an **items
synchronisation** follow the changes of the data source on a schedule.

| You want to                                                   | Use                                                               |
| ------------------------------------------------------------- | ----------------------------------------------------------------- |
| See what the data source holds                                | [Explore](#exploring-the-data-source)                             |
| Create items once, from tags or devices                       | [**Add as items**](#adding-explored-nodes-as-items)               |
| Write the query of a SQL item                                 | [**Add in an item**](#sql-tables-as-items)                        |
| Create an item for each new tag, and disable the removed ones | [An items synchronisation](#items-synchronisation) in local mode  |
| Send the description of the tags to OIAnalytics               | [An items synchronisation](#items-synchronisation) to OIAnalytics |

:::concept[What is discovery?]
An industrial server can hold thousands of tags, and their names are rarely easy to guess. **Discovery** means asking the
server for the list of what it holds, instead of typing it. Each thing found is described by a **record**: a set of fields
such as its identifier, its name, its unit or its type. OIBus builds the items from the fields of these records.
:::

## Exploring the data source {#exploring-the-data-source}

**Explore**, next to the items of a connector, opens a tree of what the data source holds. The tree loads level by level, as
you expand its nodes. Select a node to see its details, and to copy them.

| Connector                                                 | What the tree shows                                                     | What you can do with the selection    |
| --------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------- |
| [OPC UA](./opcua.mdx#node-metadata)                       | The address space of the server, with the metadata of each node         | **Add as items**, **Keep in sync…**   |
| [OPC Classic](./opc.mdx#exploring-the-server)             | The branches and items of the server                                    | **Add as items**, **Keep in sync…**   |
| [OSIsoft PI](./osisoft-pi.mdx#exploring-the-pi-system)    | The points of the PI Data Archive, and the elements of the PI AF Server | **Add as items**, **Keep in sync…**   |
| [BACnet/IP](./bacnet.mdx#discovering-devices-and-objects) | The devices, then the objects of each device                            | **Add as items**, **Keep in sync…**   |
| [EtherNet/IP](./ethernet-ip.mdx#exploring-the-tags)       | The programs and controller-scoped tags, then the tags of each program  | **Add as items**, **Keep in sync…**   |
| MSSQL, MySQL, PostgreSQL, Oracle, SQLite, OLE DB          | The tables, then the columns of each table                              | **Add in an item**, **Metadata sync** |
| [Folder Scanner](./folder-scanner.mdx)                    | The folders and files of the input folder, with their size and dates    | Browse only                           |

You can explore the data source before the connector is saved, or while it is disabled.

:::info[Connection used to explore]
OIBus explores through the open connection of the connector when it runs with the same settings, which spares a session on the
server. Otherwise, it opens a temporary connection, closed with the modal. Exploring never starts the collection of the
connector.
:::

### Selecting nodes {#selecting-nodes}

Check the nodes to use, then choose what to do with them:

- **Add as items** creates items [once](#adding-explored-nodes-as-items).
- **Keep in sync…** creates an [items synchronisation](#items-synchronisation) from the nodes, or adds them to an existing
  one. Its items then follow the data source.

A point (an OPC UA variable, a BACnet object, a SQL column) stands for itself. Any other node (a folder, a device, a table) stands
for everything under it. **Select all the sub-nodes** checks the direct children of a node.

### Adding explored nodes as items {#adding-explored-nodes-as-items}

**Add as items** discovers the points under the checked nodes, and lists the items they give before creating them:

1. Adjust the mapping, which tells how the fields of a record fill an item. It starts with the
   [discovery defaults](#discovery-defaults) of the connector, and works as the
   [item field mapping](#item-field-mapping) of a synchronisation.
2. Check the list of items. It is updated after each change of the mapping. You can rename an item, or uncheck it to leave
   it out.
3. Select **Add items** to create the checked items.

An item whose settings are already read by another one is marked **Already read by** and left unchecked. An item whose name
is taken is marked **Name already used**. When the items cannot be created, the modal stays open and says why.

#### SQL tables in an item {#sql-tables-as-items}

For a SQL connector, **Add in an item** writes the query of **one item** from the checked tables and columns. The item opens for
you to complete: name, schedule, group. Nothing is created before you save it.

- A checked table reads all its columns. Checked columns read only these columns.
- OIBus picks a **date/time column** to [track the table](./common-settings.md#max-instant-tracking), so that each run only
  reads the new rows. It prefers a usual name (`timestamp`, `time`, `date`, `datetime`, or a name ending with `_at`, `_time`,
  `_date` or `timestamp`), then takes the first date/time column. This column is read even when you did not check it.
- A table without date/time column is read whole at each run: review its query before you enable the item.
- Names are quoted as the database expects.

For example, the `tag` and `value` columns of a SQL Server table give:

```sql
SELECT [timestamp], [tag], [value] FROM [dbo].[measures] WHERE [timestamp] > @StartTime AND [timestamp] <= @EndTime
```

**Several tables** give one query that joins them. OIBus suggests each join from the names of the columns, in this order:

1. a foreign key named after the table it refers to: `orders.customer_id` with the primary key `id` of `customers`;
2. a column both tables have, which is the primary key of one of them;
3. any other column both tables have.

Without any of these, the condition is `1 = 1 /* join condition to complete */`: complete it before you use the query. When two
tables have a column of the same name, the second one is renamed after its table (`tags_value`). The time range is the one of
the first table that has a date/time column.

:::tip[Look up a column while writing a query]
**Browse tables**, in the settings of a SQL item, shows the tables and columns next to the query. The details of each table
include its `SELECT` query, ready to copy.
:::

## Items synchronisation {#items-synchronisation}

An **items synchronisation** discovers the points of the data source, on demand or on a schedule, and acts on them in one of
two modes:

- **Create/update items locally**: each point gets an item. The next runs create the items of the new points, update those that
  changed, and disable the items whose point is gone. Items are never deleted.
- **Push to OIAnalytics**: the records are sent to OIAnalytics at each run. No item is created.

| Connectors                                              | Discovers from                                                       | Modes                        |
| ------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------- |
| OPC UA, OPC Classic, OSIsoft PI, BACnet/IP, EtherNet/IP | The nodes checked in the tree, or the whole data source when none is | Local or push to OIAnalytics |
| MSSQL, MySQL, PostgreSQL, Oracle, SQLite, OLE DB        | A metadata query: each row is a record                               | Push to OIAnalytics only     |

A SQL connector has no local mode because a single query can return several points: an item is not a point there. To create an
item from tables, use [**Add in an item**](#sql-tables-as-items).

### Managing the synchronisations {#explore-and-sync}

For the connectors above, **Explore** first shows the synchronisations of the connector, next to **Explore the data source** (**Browse
the database** for a SQL connector). For a SQL connector, they are called **Metadata synchronisations**.

| Action                  | Effect                                                                                 |
| ----------------------- | -------------------------------------------------------------------------------------- |
| **New synchronisation** | Creates a synchronisation.                                                             |
| **Run now**             | [Runs](#running-an-items-synchronisation) the synchronisation immediately.             |
| **Past runs**           | Shows the [runs](#run-history), with their status and counts.                          |
| **Edit**                | Changes the synchronisation, including its nodes.                                      |
| **Duplicate**           | Creates a synchronisation with the same settings.                                      |
| **Delete**              | Removes the synchronisation. The items it created and the metadata it pushed are kept. |

You can also start from the tree: **Keep in sync…** creates a synchronisation from the checked nodes, or adds them to an
existing one. For a SQL connector, **Metadata sync** writes the query from the checked tables, without time range.

In the tree, the nodes that a synchronisation already covers show its name. When you uncheck a node of a synchronisation, the
next run disables the items it gave.

While you create or edit a connector, its synchronisations are saved with it. You can already preview them, but **Run now** and
**Past runs** are only available once the connector is saved.

### Creating a synchronisation {#the-wizard}

| Step                | Connectors | What it sets                                                                                        |
| ------------------- | ---------- | --------------------------------------------------------------------------------------------------- |
| **Explore**         | Tree-based | The nodes to discover from.                                                                         |
| **Source**          | SQL        | The [metadata query](#source) to discover from.                                                     |
| **Filter**          | All        | How the records are [processed](#field-processing), and which ones are [kept](#eligibility-filter). |
| **Items**           | Tree-based | The [mode](#mode), and how a record becomes an item.                                                |
| **Name & schedule** | All        | The name, and [when to run](#schedule).                                                             |
| **Review**          | All        | What is left to fix, and a [preview](#review) of a run.                                             |

A new synchronisation is saved from the last step. An existing one can be saved from any step.

#### Source {#source}

Write a metadata query: each row it returns is a record. It is independent of the queries of the items.

```sql
SELECT tag, description, unit FROM tag_list
```

**Test query** shows the rows. The tables and columns of the database are listed next to the editor. When the connector has
templates, **Start from a template** writes the query for you, in place of the current one. The MSSQL connector has one for the
tags of a Wonderware (AVEVA) Historian.

#### Filter {#filter}

This step discovers the data source and shows the records that match the filter. Select **Refresh preview** after a change.
A preview queries the data source as a run does, without writing anything.

##### Field processing {#field-processing}

**Field processing** changes the value of a field in every record, before anything else uses it: the filter, the identity keys,
the mapping and the push to OIAnalytics. Add operations to a field from its column in the records, or by typing its name. They are
applied in order, each on the result of the previous one:

| Operation                | Description                                                                                                                                                                                                 | Example                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| **Convert**              | Converts the value to a text, a number, a boolean, or the object or array a JSON text holds.                                                                                                                | To number: `"12.5"` → `12.5`                |
| **Upper case**           | Writes the value in upper case.                                                                                                                                                                             | `"temp"` → `"TEMP"`                         |
| **Lower case**           | Writes the value in lower case.                                                                                                                                                                             | `"TEMP"` → `"temp"`                         |
| **Trim spaces**          | Removes the leading and trailing spaces.                                                                                                                                                                    | `" temp "` → `"temp"`                       |
| **Substring**            | Keeps the characters from **Start** to **End** (excluded). A negative position counts from the end. An empty **End** keeps the rest.                                                                        | Start `-4`: `"Plant/Flow"` → `"Flow"`       |
| **Add text**             | Adds a **Prefix** before the value and a **Suffix** after it.                                                                                                                                               | Prefix `site1.`: `"Flow"` → `"site1.Flow"`  |
| **Replace text**         | Replaces every occurrence of a text.                                                                                                                                                                        | `/` by `.`: `"Plant/Flow"` → `"Plant.Flow"` |
| **Number operation**     | Adds, subtracts, multiplies or divides a number, or a text holding one.                                                                                                                                     | Multiply by `0.001`: `1500` → `1.5`         |
| **Round**                | Rounds a number to a number of decimals.                                                                                                                                                                    | 2 decimals: `3.14159` → `3.14`              |
| **Date time conversion** | Converts a date time between an ISO string, a Unix epoch (s or ms) and a formatted string. **Precision** rounds it down to the second, minute, hour or day, in UTC or in the timezone of the output string. | Unix epoch (ms) → ISO string                |

**Test** applies the operations to the first five values of the field, which you can edit. A missing or empty value is left as it
is. During a run, a value on which an operation fails becomes empty, and OIBus logs one warning per field.

:::warning[Processing an identity key]
Processing a field used as an [identity key](#identity-key-fields) changes the keys. The next run then considers all the
previous points as missing, disables their items, and creates new ones.
:::

##### Added fields {#added-fields}

**Added fields** adds a field to every record, after the processing of the discovered ones. Its value is:

- a constant, such as `Lyon`;
- a combination of fields, each written `{{field}}`, such as `{{plant}}.{{name}}`. It can use the fields added before it.

A combination is a text, in which a missing field is empty. A single field, such as `{{max}}`, keeps its type. An added field
can be processed like any other, and replaces a discovered field of the same name.

##### Eligibility filter {#eligibility-filter}

The **Eligibility filter** keeps the records that satisfy **all** its conditions. Without condition, every record is kept. It
uses the processed values and the added fields.

| Setting      | Description                                                                                                                                   | Example value |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| **Field**    | A field of the record.                                                                                                                        | `type`        |
| **Operator** | **equals**, **not equals**, **contains**, **starts with**, **ends with**, **matches (regex)**, **exists**, **greater than** or **less than**. | equals        |
| **Value**    | The value to compare with. Not used by **exists**.                                                                                            | `Variable`    |

#### Items {#items-step}

This step sets the mode, the identity keys, and what is created or pushed. It shows the discovered records, to help you write
the mapping.

##### Mode {#mode}

Choose **Create/update items locally** or **Push to OIAnalytics**. Changing the mode clears the settings of the other one.

With **Push to OIAnalytics**, check the **Fields to push**. When none is checked, every field is sent. The
[identity key fields](#identity-key-fields) are always sent.

:::info[Registration required]
The records are only pushed when OIBus is [registered with OIAnalytics](../administration/oianalytics-registration.mdx). Until
then, a run completes, logs a warning and sends nothing.
:::

##### Item field mapping {#item-field-mapping}

The mapping tells how to fill each setting of an item, in local mode:

- **Not mapped**: a new item gets the default value of the setting, and an updated item keeps its own value;
- a constant, the same for all items;
- an [expression](#mapping-expressions), such as `{{nodeId}}`, which takes a value of the record.

The settings marked **Required** must be mapped. The rules are those of the [items](./common-settings.md#item-fields), with a
few specific ones:

- The group, the schedule and the history settings only take constants.
- An item mapped to a group uses the schedule and the history settings of the group.
- **Enabled** is always required. It also applies to the updated items: an item you disabled is enabled again when its record
  changes.
- A new mapping starts with the [discovery defaults](#discovery-defaults), enabled items, and the default history settings.

**Example item names** shows the names given by the first records.

##### Identity key fields {#identity-key-fields}

The **Identity key fields** are the fields whose values, together, identify a record from one run to the next, such as `id`. At
least one is required. For a SQL connector, they are in the **Filter** step.

- In local mode, OIBus compares the keys with those of the previous run to tell which records are new, changed or missing.
- With **Push to OIAnalytics**, OIAnalytics does this comparison.

When two records of the same run have the same key, the last one is used.

##### Mapping expressions {#mapping-expressions}

| Expression                             | Result                                                          |
| -------------------------------------- | --------------------------------------------------------------- |
| Exactly one field: `{{nodeId}}`        | The value of the field, with its type: a number stays a number. |
| A field in a text: `Sensor {{nodeId}}` | A text.                                                         |
| A field the record does not have       | An empty value. The run does not fail.                          |

##### Discovery defaults {#discovery-defaults}

A new synchronisation, or **Add as items**, starts with these values. You can change them.

| Connector   | Identity key | Item field mapping                                                                                                                                                                                                |
| ----------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OPC UA      | `id`         | Name `{{path}}` (the display names from the `Objects` folder, joined by `/`), Node ID `{{nodeId}}`, mode `HA` with the `Raw` aggregate, timestamp origin `OIBus`. See [Node metadata](./opcua.mdx#node-metadata). |
| OPC Classic | `id`         | Name `{{path}}` (the names from the root, joined by `/`), Node ID `{{nodeId}}`.                                                                                                                                   |
| OSIsoft PI  | `id`         | Name `{{name}}`, a `PI point` item reading `{{piPoint}}`.                                                                                                                                                         |
| BACnet/IP   | `id`         | Name `{{deviceName}} - {{name}}`, address, device, object and routing from the record, property `present-value`, timezone `UTC`.                                                                                  |
| EtherNet/IP | `id`         | Name `{{tagName}}`, tag name `{{tagName}}`.                                                                                                                                                                       |

#### Name & schedule {#schedule}

| Setting         | Description                                                                                                 | Example value    |
| --------------- | ----------------------------------------------------------------------------------------------------------- | ---------------- |
| **Name**        | Unique name among the synchronisations of the connector.                                                    | `Boiler tags`    |
| **Description** | Optional text.                                                                                              | `All the meters` |
| **Schedule**    | [Scan mode](../data-flow/scan-modes.mdx) of the runs. **Manual only** (default) only runs with **Run now**. | Every 24 hours   |
| **Enabled**     | Whether the scheduled runs are active. **Run now** works in all cases.                                      | Enabled          |

#### Review {#review}

This step lists what prevents the synchronisation from being saved, then previews a run without writing anything. **Export CSV**
downloads the whole preview.

In local mode, each record has a status:

| Status          | Meaning                                                                  | Effect of a run   |
| --------------- | ------------------------------------------------------------------------ | ----------------- |
| **New**         | The key was not known.                                                   | Creates an item   |
| **Changed**     | At least one field differs from the previous run.                        | Updates the item  |
| **Unchanged**   | Nothing differs.                                                         | None              |
| **Reactivated** | The key was missing, and is back.                                        | Updates the item  |
| **Missing**     | The key is gone from the data source, or no longer satisfies the filter. | Disables the item |

With **Push to OIAnalytics**, the preview shows the records as they would be pushed.

### Running an items synchronisation {#running-an-items-synchronisation}

A run discovers the data source, processes the records, adds the added fields and keeps the eligible records. Then:

- **Create/update items locally** applies the effects of the table above. A disabled item shows the reason
  `Configuration workflow no longer discovers this entry`. The items are saved in batches: when a run fails, those already saved are kept.
- **Push to OIAnalytics** sends the records in one message. A run still waiting to be sent is replaced by a newer run of the
  same synchronisation.

**Run now** works on a disabled connector, which lets you prepare its items before you enable it. The scheduled runs of a disabled
connector are skipped. A run is also skipped when the previous one of the same synchronisation is not finished.

### Run history {#run-history}

**Past runs** lists every run, manual or scheduled. Filter the runs by date, status and trigger.

| Column                     | Content                                          |
| -------------------------- | ------------------------------------------------ |
| **Status**                 | **Running**, **Completed** or **Errored**.       |
| **Trigger**                | **Manual** or **Scheduled**.                     |
| **Started**, **Completed** | When the run started and ended.                  |
| **Triggered by**           | The user who started a manual run.               |
| **Discovered**             | Number of records discovered, before the filter. |
| **Error**                  | Why the run failed.                              |

**View payload** shows the records of a finished run with their status, as they were at that time, and the number of items
created, updated and disabled, or of records pushed. **Export CSV** downloads them.
