---
title: MySQL® and MariaDB™ North connector
sidebar_label: MySQL® / MariaDB™
description: Write the data collected by OIBus in the tables of a MySQL or MariaDB database, by inserting or updating rows, with TLS encryption.
keywords: [MySQL, MariaDB, write to MySQL, insert rows, upsert, InnoDB, industrial database]
---

# MySQL® and MariaDB™ North connector

The MySQL North connector of OIBus writes the data it collects in the tables of a **MySQL** or **MariaDB** database, one row per record or per row of a file.
Use it to gather the values of several machines in one database, to copy rows from one database to another, or to feed a dashboard,
such as Grafana or Power BI.

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Writes         | Rows in existing tables: insert, or insert or update                                                                                                                         |
| Data accepted  | Rows prepared by the **SQL rows** transformers, for [record lists](../data-flow/transformers.mdx#sql-rows) and for [files](../data-flow/transformers.mdx#sql-rows-from-file) |
| Default port   | `3306`                                                                                                                                                                       |
| Versions       | MySQL 5.7 and later, MariaDB 10.2 and later                                                                                                                                  |
| Platforms      | Windows, Linux, macOS                                                                                                                                                        |

:::concept[What are tables, rows and keys?]
A database stores data in _tables_, made of _rows_ and typed _columns_: a number, a text, a date... The _primary key_ is the column, or
the group of columns, which identifies a row: two rows cannot have the same one. For measurements, it is usually the reference of the
sensor and the time of the value. With a key, a database can tell whether a row is new, or replaces an existing one.
:::

## Prerequisites {#prerequisites}

- Existing tables, and a user allowed only to write in the tables needed: `INSERT`, plus `SELECT` and `UPDATE` to update rows.
- Tables using `InnoDB`, the default engine. See [Errors and retries](#errors).

## Connection settings {#specific-settings}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                                  | Example value  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- |
| **Host**                          | IP address or hostname of the server.                                                                                                                                                                                                                                                                                                                                                                        | `192.168.1.10` |
| **Port**                          | Port of the server. Default: `3306`.                                                                                                                                                                                                                                                                                                                                                                         | `3306`         |
| **Connection timeout**            | Time, in milliseconds, given to the connection. Default: `5000`.                                                                                                                                                                                                                                                                                                                                             | `5000`         |
| **SSL**                           | Encrypt the connection with TLS, the credentials included. Turn it off only for a server which does not accept TLS (MariaDB before 11.4 without TLS configured). Default: enabled.                                                                                                                                                                                                                           | Enabled        |
| **Server certificate validation** | With SSL. **Standard** (default): the certificate of the server is validated like a browser does, against the public certification authorities and the ones of the operating system. **Trusted certificate**: it is validated against a certificate of the [certificate store](../security/certificates.md#importing-a-trusted-certificate). See [Server identity](../security/overview.md#server-identity). | `Standard`     |
| **Trusted certificate**           | With the **Trusted certificate** validation, the certification authority or the certificate of the server OIBus trusts. Import it, or trust the certificate the server presents from the connection test.                                                                                                                                                                                                    | `My CA`        |
| **Database**                      | Name of the database.                                                                                                                                                                                                                                                                                                                                                                                        | `production`   |
| **Username**                      | User of the database.                                                                                                                                                                                                                                                                                                                                                                                        | `oibus`        |
| **Password**                      | Password of this user.                                                                                                                                                                                                                                                                                                                                                                                       | `••••••••`     |
| **Idle connection timeout**       | Time, in milliseconds, an unused connection stays open. Default: `30000`.                                                                                                                                                                                                                                                                                                                                    | `30000`        |
| **Request timeout**               | Time, in milliseconds, given to each statement writing rows. Default: `15000`.                                                                                                                                                                                                                                                                                                                               | `15000`        |

:::tip[Certificate generated by MySQL]
Without a configured certificate, MySQL generates its own, issued by an authority of its own: the **Standard** validation refuses it.
Test the connection: OIBus shows the certificate the server presents, and trusting it adds it to the certificate store and selects it.
:::

## Tables and columns {#tables-and-columns}

The table, its columns and the write mode are set in the **SQL rows** transformer of each source, for
[record lists](../data-flow/transformers.mdx#sql-rows) (OPC UA, Modbus, SQL databases, OIAnalytics setpoints...) or for [files](../data-flow/transformers.mdx#sql-rows-from-file)
(CSV and JSON files, MQTT and REST payloads, OIBus API...). With several transformers, a connector writes in several tables. The
data of a source without a transformer is not sent.

The table must already exist: OIBus neither creates nor changes tables.

- Name a table with its database when it is not in the one of the connection, such as `production.measures`.
- Leave out the columns MySQL fills itself: `AUTO_INCREMENT` and generated columns.

### Example {#example}

This table receives the values of any South connector giving point records:

```sql
CREATE TABLE measures (
  reference VARCHAR(200) NOT NULL,
  measured_at DATETIME(3) NOT NULL,
  value DOUBLE,
  PRIMARY KEY (reference, measured_at)
);
```

In the transformer, set the **Table** to `measures`, the **Write mode** to `Insert or update`, and these **Columns**:

| Column        | Field       | Key | Field processing                                                       |
| ------------- | ----------- | --- | ---------------------------------------------------------------------- |
| `reference`   | `pointId`   | Yes | None                                                                   |
| `measured_at` | `timestamp` | Yes | **Date time conversion** to a string, format `yyyy-MM-dd HH:mm:ss.SSS` |
| `value`       | `value`     | No  | None                                                                   |

### Insert or update {#insert-or-update}

| Write mode           | Effect                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------- |
| **Insert**           | Every row is added to the table.                                                          |
| **Insert or update** | A row whose key is not in the table yet is added. Otherwise, the existing row is updated. |

With **Insert or update**:

- The columns checked as **Key** must be exactly the ones of the primary key of the table, or of a unique index. The rows are refused
  otherwise, or when a row has the same value as another row in another unique index of the table.
- When a content holds the same key several times, its last row is written.
- A row with an empty key is not written, with a warning in the logs.

:::warning[Rows written twice]
When the connection is lost just as rows are written, OIBus cannot know whether MySQL has kept them, and sends them again. With
**Insert**, they may then be in the table twice. To avoid duplicates, use **Insert or update** with a key, such as the reference and
the timestamp of a value.
:::

### Values {#values}

MySQL converts each value to the type of its column. It refuses the values it cannot convert, such as a text in a numeric column, an
empty text in a date one, or a text too long. Convert them with the **Field processing** of the column:

| Column type                     | What to write                                                                                                                                                                                                                                      |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATETIME`, `TIMESTAMP`, `DATE` | A **Date time conversion** to a string, with the format `yyyy-MM-dd HH:mm:ss.SSS`: MySQL refuses the ISO date times of the records of the South connectors (`2024-01-15T10:00:00.000Z`). For a `TIMESTAMP` column, convert to the `UTC` time zone. |
| `TIME`                          | A **Date time conversion** to a string, with the format `HH:mm:ss.SSS`.                                                                                                                                                                            |
| `BIGINT`, `DOUBLE`...           | A number, or a text holding one. For dates stored as numbers, add a **Date time conversion** to a UNIX epoch.                                                                                                                                      |
| `INT`, `DECIMAL`...             | A number. The decimals the column cannot hold are rounded: `1.5` becomes `2` in an `INT` column.                                                                                                                                                   |
| `BOOLEAN`, `BIT(1)`             | `true` or `false`, `1` or `0`, not as texts.                                                                                                                                                                                                       |
| `VARCHAR`, `TEXT`               | Any value. An object or an array is written as its JSON text, `true` as `1` and `false` as `0`.                                                                                                                                                    |
| `JSON`                          | An object, an array, or a JSON text. MySQL refuses a number or a boolean.                                                                                                                                                                          |

The fractions of a second are rounded in a `DATETIME` or `TIME` column without precision: use `DATETIME(3)` to keep the milliseconds.

An empty value, or a field missing from a record, is written as `NULL`.

## Errors and retries {#errors}

The rows of a content are written in one transaction: all of them, or none.

- When the server cannot be reached, does not answer in time or cannot write for now (server restarting, table locked, too many
  connections, disk full...), the content stays in the cache and is sent again until it is written.
- When MySQL refuses a row (missing table or column, value of the wrong type, constraint not met, permission denied...), the content is sent again as many times as set in the
  [error settings](./common-settings.md#errors), then moved to the error folder with all its rows. Once the cause is fixed, retry it from the cache
  explorer.

A table which does not support transactions, such as a `MyISAM` one, keeps the rows written before the refused one: use `InnoDB`.

## Troubleshooting {#troubleshooting}

| Message                                                         | What to do                                                                                                     |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `Please check host and port`                                    | Check the address, the firewall of the server and the network between OIBus and the server.                    |
| `Please check username and password`                            | Check the credentials, and that MySQL lets this user connect from the address of OIBus.                        |
| `The server does not accept TLS connections`                    | Enable TLS on the server, or turn **SSL** off.                                                                 |
| `The server only accepts TLS connections`                       | Turn **SSL** on.                                                                                               |
| `The server authenticates this user with caching_sha2_password` | Turn **SSL** on: this authentication, the default of MySQL 8, needs it.                                        |
| `Database "..." has no tables`                                  | The connection test needs a table the user can see: create the table to write in, or give the user its rights. |
| `Rows can't be updated in table "..."`                          | Check as **Key** the columns of the primary key, or of a unique index of the table.                            |
