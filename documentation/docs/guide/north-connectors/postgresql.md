---
title: PostgreSQL North connector
sidebar_label: PostgreSQL
description: Write the data collected by OIBus in the tables of a PostgreSQL database, by inserting or updating rows, with TLS encryption.
keywords: [PostgreSQL, Postgres, write to PostgreSQL, insert rows, upsert, ON CONFLICT, industrial database]
---

# PostgreSQL North connector

The PostgreSQL North connector of OIBus writes the data it collects in the tables of a **PostgreSQL** database, one row per record or per row of a file.
Use it to gather the values of several machines in one database, to copy rows from one database to another, or to feed a dashboard,
such as Grafana or Power BI.

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Writes         | Rows in existing tables: insert, or insert or update                                                                                                                         |
| Data accepted  | Rows prepared by the **SQL rows** transformers, for [record lists](../data-flow/transformers.mdx#sql-rows) and for [files](../data-flow/transformers.mdx#sql-rows-from-file) |
| Default port   | `5432`                                                                                                                                                                       |
| Versions       | PostgreSQL 9.6 and later                                                                                                                                                     |
| Platforms      | Windows, Linux, macOS                                                                                                                                                        |

:::concept[What are tables, rows and keys?]
A database stores data in _tables_, made of _rows_ and typed _columns_: a number, a text, a date... The _primary key_ is the column, or
the group of columns, which identifies a row: two rows cannot have the same one. For measurements, it is usually the reference of the
sensor and the time of the value. With a key, a database can tell whether a row is new, or replaces an existing one.
:::

## Prerequisites {#prerequisites}

- Existing tables, and a user allowed only to write in the tables needed: `INSERT`, plus `SELECT` and `UPDATE` to update rows.

## Connection settings {#specific-settings}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                                  | Example value  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- |
| **Host**                          | IP address or hostname of the server.                                                                                                                                                                                                                                                                                                                                                                        | `192.168.1.10` |
| **Port**                          | Port of the server. Default: `5432`.                                                                                                                                                                                                                                                                                                                                                                         | `5432`         |
| **SSL**                           | Encrypt the connection with TLS. Recommended: without it, the username, the password and the data cross the network in clear. Default: disabled.                                                                                                                                                                                                                                                             | Enabled        |
| **Server certificate validation** | With SSL. **Standard** (default): the certificate of the server is validated like a browser does, against the public certification authorities and the ones of the operating system. **Trusted certificate**: it is validated against a certificate of the [certificate store](../security/certificates.md#importing-a-trusted-certificate). See [Server identity](../security/overview.md#server-identity). | `Standard`     |
| **Trusted certificate**           | With the **Trusted certificate** validation, the certification authority or the certificate of the server OIBus trusts. Import it, or trust the certificate the server presents from the connection test.                                                                                                                                                                                                    | `My CA`        |
| **Database**                      | Name of the database.                                                                                                                                                                                                                                                                                                                                                                                        | `production`   |
| **Connection timeout**            | Time, in milliseconds, given to the connection. Default: `10000`.                                                                                                                                                                                                                                                                                                                                            | `10000`        |
| **Username**                      | User of the database.                                                                                                                                                                                                                                                                                                                                                                                        | `oibus`        |
| **Password**                      | Password of this user.                                                                                                                                                                                                                                                                                                                                                                                       | `••••••••`     |
| **Idle connection timeout**       | Time, in milliseconds, an unused connection stays open. Default: `30000`.                                                                                                                                                                                                                                                                                                                                    | `30000`        |
| **Request timeout**               | Time, in milliseconds, given to each statement writing rows. Default: `15000`.                                                                                                                                                                                                                                                                                                                               | `15000`        |

## Tables and columns {#tables-and-columns}

The table, its columns and the write mode are set in the **SQL rows** transformer of each source, for
[record lists](../data-flow/transformers.mdx#sql-rows) (OPC UA, Modbus, SQL databases, OIAnalytics setpoints...) or for [files](../data-flow/transformers.mdx#sql-rows-from-file)
(CSV and JSON files, MQTT and REST payloads, OIBus API...). With several transformers, a connector writes in several tables. The
data of a source without a transformer is not sent.

The table must already exist: OIBus neither creates nor changes tables.

- Name a table with its schema when it is not in the default one of the user, such as `production.measures`.
- The names of the table and of the columns are case-sensitive: `Measures` and `measures` are different tables. PostgreSQL converts to
  lower case the names given without quotes, so a table created with `CREATE TABLE Measures` is named `measures`.

### Example {#example}

This table receives the values of any South connector giving point records:

```sql
CREATE TABLE measures (
  reference text NOT NULL,
  measured_at timestamptz NOT NULL,
  value double precision,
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

- The columns checked as **Key** must be exactly the ones of the primary key of the table, or of a unique constraint or index.
- When a content holds the same key several times, its last row is written.
- A row with an empty key is not written, with a warning in the logs.

:::warning[Rows written twice]
When the connection is lost just as rows are written, OIBus cannot know whether PostgreSQL has kept them, and sends them again. With
**Insert**, they may then be in the table twice. To avoid duplicates, use **Insert or update** with a key, such as the reference and
the timestamp of a value.
:::

### Values {#values}

PostgreSQL converts each value to the type of its column. It refuses the values it cannot convert, such as a text in a numeric column,
or `true` in an integer one. Convert them with the **Field processing** of the column:

| Column type                     | What to write                                                                                                                                                                                                   |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timestamptz`                   | An ISO date time (`2024-01-15T10:00:00.000Z`), as in the records of the South connectors. No processing is needed.                                                                                              |
| `timestamp`, `date`             | PostgreSQL ignores the time zone of an ISO date time, and writes the UTC time. For a local time, add a **Date time conversion** to a string in your time zone, with a format such as `yyyy-MM-dd HH:mm:ss.SSS`. |
| `time`                          | A **Date time conversion** to a string, with a format such as `HH:mm:ss.SSS`: PostgreSQL refuses an ISO date time.                                                                                              |
| `bigint`, `double precision`... | A number. For dates stored as numbers, add a **Date time conversion** to a UNIX epoch.                                                                                                                          |
| `json`, `jsonb`                 | An object or an array, written as its JSON text. A text alone must be a valid JSON text.                                                                                                                        |

An empty value, or a field missing from a record, is written as `NULL`. The NUL characters of a text, which PostgreSQL cannot store, are removed.

## Errors and retries {#errors}

The rows of a content are written in one transaction: all of them, or none.

- When the server cannot be reached, does not answer in time or cannot write for now (server restarting, table locked, too many
  connections, disk full...), the content stays in the cache and is sent again until it is written.
- When PostgreSQL refuses a row (missing table or column, value of the wrong type, constraint not met, permission denied...), the content is sent again as many times as set in the
  [error settings](./common-settings.md#errors), then moved to the error folder with all its rows. Once the cause is fixed, retry it from the cache
  explorer.

## Troubleshooting {#troubleshooting}

| Message                              | What to do                                                                                   |
| ------------------------------------ | -------------------------------------------------------------------------------------------- |
| `Please check host and port`         | Check the address, the firewall of the server and the network between OIBus and the server.  |
| `Please check username and password` | Check the credentials of the user.                                                           |
| `Database "..." does not exist`      | Check the name of the database, which is case-sensitive.                                     |
| `Database "..." has no tables`       | The connection test needs a table in the default schema of the user, which the user can see. |
