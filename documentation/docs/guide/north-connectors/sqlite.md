---
title: SQLite™ North connector
sidebar_label: SQLite™
description: Write the data collected by OIBus in the tables of a local SQLite database file, by inserting or updating rows, without a database server.
keywords: [SQLite, write to SQLite, local database, insert rows, upsert, WAL mode]
---

# SQLite™ North connector

The SQLite North connector of OIBus writes the data it collects in the tables of a **SQLite** database file, one row per record or per row of a file.
Use it to keep a local history of the values for an application of the same machine, or to copy rows from a database server to a file.

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Writes         | Rows in existing tables: insert, or insert or update                                                                                                                         |
| Data accepted  | Rows prepared by the **SQL rows** transformers, for [record lists](../data-flow/transformers.mdx#sql-rows) and for [files](../data-flow/transformers.mdx#sql-rows-from-file) |
| Network        | None: OIBus opens the file                                                                                                                                                   |
| Platforms      | Windows, Linux, macOS                                                                                                                                                        |

:::concept[What is SQLite?]
SQLite is a database without a server: the whole database is a single file, which applications open directly. As in any database, data is
stored in _tables_, made of _rows_ and _columns_. The _primary key_ is the column, or the group of columns, which identifies a row,
such as the reference of a sensor and the time of its value. Only one application can write in the file at a time.
:::

## Prerequisites {#prerequisites}

- An existing database file and its tables: OIBus does not create them.
- An account running OIBus which can write in the file and in its folder.
- A local disk, preferably fast: SQLite does not lock reliably the files of a network share.

## Connection settings {#specific-settings}

| Setting           | Description                                                                                                                                | Example value                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| **Database path** | Path of the database file. A relative path starts from the data folder of OIBus.                                                           | `C:\databases\production.sqlite` |
| **Lock timeout**  | Time, in milliseconds, OIBus waits for another application locking the database, before it sends the content again later. Default: `5000`. | `5000`                           |

The databases OIBus uses itself are refused: `oibus.db`, `crypto.db`, `logs.db`, `metrics.db`, and everything in the `cache`, `certs` and
`helpers` folders of the data folder.

:::tip
When other applications read the database while OIBus writes it, turn on its WAL mode (`PRAGMA journal_mode=WAL`): the readers do not
block the writer.
:::

## Tables and columns {#tables-and-columns}

The table, its columns and the write mode are set in the **SQL rows** transformer of each source, for
[record lists](../data-flow/transformers.mdx#sql-rows) (OPC UA, Modbus, SQL databases, OIAnalytics setpoints...) or for [files](../data-flow/transformers.mdx#sql-rows-from-file)
(CSV and JSON files, MQTT and REST payloads, OIBus API...). With several transformers, a connector writes in several tables. The
data of a source without a transformer is not sent.

The table must already exist: OIBus neither creates nor changes tables. Leave out the generated columns, and the `INTEGER PRIMARY KEY`
column when SQLite numbers the rows.

### Example {#example}

This table receives the values of any South connector giving point records:

```sql
CREATE TABLE measures (
  reference TEXT NOT NULL,
  measured_at TEXT NOT NULL,
  value REAL,
  PRIMARY KEY (reference, measured_at)
);
```

In the transformer, set the **Table** to `measures`, the **Write mode** to `Insert or update`, and these **Columns**:

| Column        | Field       | Key | Field processing |
| ------------- | ----------- | --- | ---------------- |
| `reference`   | `pointId`   | Yes | None             |
| `measured_at` | `timestamp` | Yes | None             |
| `value`       | `value`     | No  | None             |

### Insert or update {#insert-or-update}

| Write mode           | Effect                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------- |
| **Insert**           | Every row is added to the table.                                                          |
| **Insert or update** | A row whose key is not in the table yet is added. Otherwise, the existing row is updated. |

With **Insert or update**:

- The columns checked as **Key** must be exactly the ones of the primary key of the table, or of a unique index. The rows are refused
  otherwise.
- When a content holds the same key several times, its last row is written.
- A row with an empty key is not written, with a warning in the logs.

### Values {#values}

SQLite accepts any value in any column, except in a `STRICT` table. It only converts the texts holding a number in a numeric column.
Convert the values with the **Field processing** of the column, so that all its rows have the same type:

| Value         | What is written                                                                                                                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date time     | The ISO date time (`2024-01-15T10:00:00.000Z`) of the records of the South connectors, which the date functions of SQLite read. For another format or a UNIX epoch, add a **Date time conversion**. |
| Boolean       | `1` or `0`.                                                                                                                                                                                         |
| Object, array | Its JSON text.                                                                                                                                                                                      |

An empty value, or a field missing from a record, is written as `NULL`.

## Errors and retries {#errors}

The rows of a content are written in one transaction: all of them, or none.

- When the file is missing, or cannot be written for now (locked by another application, disk full...), the content stays in the cache
  and is sent again until it is written.
- When SQLite refuses a row (missing table or column, constraint not met...), the content is sent again as many times as set in the
  [error settings](./common-settings.md#errors), then moved to the error folder with all its rows. Once the cause is fixed, retry it from the cache
  explorer.

## Troubleshooting {#troubleshooting}

| Message                         | What to do                                                               |
| ------------------------------- | ------------------------------------------------------------------------ |
| `Access error on "..."`         | Check the path of the file, and the rights of the account running OIBus. |
| `Database "..." has no tables`  | Create the table to write in.                                            |
| `"..." is used by OIBus itself` | Choose another file: this one belongs to OIBus.                          |
