---
title: Microsoft SQL Server™ North connector
sidebar_label: Microsoft SQL Server™
description: Write the data collected by OIBus in the tables of a Microsoft SQL Server database, by inserting or updating rows, with TLS encryption.
keywords: [SQL Server, MSSQL, write to SQL Server, insert rows, upsert, T-SQL, industrial database]
---

# Microsoft SQL Server™ North connector

The SQL Server North connector of OIBus writes the data it collects in the tables of a **Microsoft SQL Server** database, one row per record or per row of a file.
Use it to gather the values of several machines in one database, to copy rows from one database to another, or to feed a dashboard,
such as Grafana or Power BI.

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Writes         | Rows in existing tables: insert, or insert or update                                                                                                                         |
| Data accepted  | Rows prepared by the **SQL rows** transformers, for [record lists](../data-flow/transformers.mdx#sql-rows) and for [files](../data-flow/transformers.mdx#sql-rows-from-file) |
| Default port   | `1433`                                                                                                                                                                       |
| Versions       | SQL Server 2012 and later                                                                                                                                                    |
| Platforms      | Windows, Linux, macOS                                                                                                                                                        |

:::concept[What are tables, rows and keys?]
A database stores data in _tables_, made of _rows_ and typed _columns_: a number, a text, a date... The _primary key_ is the column, or
the group of columns, which identifies a row: two rows cannot have the same one. For measurements, it is usually the reference of the
sensor and the time of the value. With a key, a database can tell whether a row is new, or replaces an existing one.
:::

## Prerequisites {#prerequisites}

- The TCP/IP protocol enabled on SQL Server.
- With encryption, TLS 1.2: SQL Server 2016 and later, or an earlier version with its TLS 1.2 update.
- Existing tables, and a user allowed only to write in the tables needed: `INSERT`, plus `SELECT` and `UPDATE` to update rows.

## Connection settings {#specific-settings}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Example value  |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| **Host**                          | IP address or hostname of the server.                                                                                                                                                                                                                                                                                                                                                                                                                                            | `192.168.1.10` |
| **Port**                          | Port of the server. Default: `1433`.                                                                                                                                                                                                                                                                                                                                                                                                                                             | `1433`         |
| **Connection timeout**            | Time, in milliseconds, given to the connection. Default: `5000`.                                                                                                                                                                                                                                                                                                                                                                                                                 | `5000`         |
| **Database**                      | Name of the database.                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `production`   |
| **Use encryption**                | Encrypt the connection with TLS, the login included. Without it, the username, the password and the data cross the network in clear. Default: enabled.                                                                                                                                                                                                                                                                                                                           | Enabled        |
| **Server certificate validation** | With encryption. **Standard** (default): the certificate of the server is validated like a browser does, against the public certification authorities and the ones of the operating system. **Trusted certificate**: it is validated against a certificate of the [certificate store](../security/certificates.md#importing-a-trusted-certificate). **No validation (not secure)**: any certificate is accepted. See [Server identity](../security/overview.md#server-identity). | `Standard`     |
| **Trusted certificate**           | With the **Trusted certificate** validation, the certification authority or the certificate of the server OIBus trusts. Import it, or trust the certificate the server presents from the connection test.                                                                                                                                                                                                                                                                        | `My CA`        |
| **Username**                      | User of the database.                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `oibus`        |
| **Password**                      | Password of this user.                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `••••••••`     |
| **Domain**                        | Active Directory domain of the user, for a domain account.                                                                                                                                                                                                                                                                                                                                                                                                                       | `CORP`         |
| **Idle connection timeout**       | Time, in milliseconds, an unused connection stays open. Default: `30000`.                                                                                                                                                                                                                                                                                                                                                                                                        | `30000`        |
| **Request timeout**               | Time, in milliseconds, given to each statement writing rows. Default: `15000`.                                                                                                                                                                                                                                                                                                                                                                                                   | `15000`        |

:::warning[Certificate generated by SQL Server]
Without a configured certificate, SQL Server presents a self-signed certificate (`CN=SSL_Self_Signed_Fallback`) it generates again at
each start: trusting it only lasts until the service restarts. Configure a certificate in SQL Server, issued by a public authority
(**Standard**) or by your own (**Trusted certificate**).
:::

:::danger[No validation]
With **No validation (not secure)**, the connection is encrypted, but a machine impersonating the server can read the login and the
data. Configure a certificate in SQL Server rather than using it.
:::

## Tables and columns {#tables-and-columns}

The table, its columns and the write mode are set in the **SQL rows** transformer of each source, for
[record lists](../data-flow/transformers.mdx#sql-rows) (OPC UA, Modbus, SQL databases, OIAnalytics setpoints...) or for [files](../data-flow/transformers.mdx#sql-rows-from-file)
(CSV and JSON files, MQTT and REST payloads, OIBus API...). With several transformers, a connector writes in several tables. The
data of a source without a transformer is not sent.

The table must already exist: OIBus neither creates nor changes tables.

- Name a table with its schema when it is not in the default one of the user, such as `production.measures`.
- Leave out the columns SQL Server fills itself: `IDENTITY`, computed and `rowversion` columns.

### Example {#example}

This table receives the values of any South connector giving point records:

```sql
CREATE TABLE measures (
  reference nvarchar(200) NOT NULL,
  measured_at datetimeoffset(3) NOT NULL,
  value float,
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

- The columns checked as **Key** should be the primary key of the table, or have a unique index: without an index, each write reads and locks
  the whole table.
- When a content holds the same key several times, its last row is written.
- A row with an empty key is not written, with a warning in the logs.

:::warning[Rows written twice]
When the connection is lost just as rows are written, OIBus cannot know whether SQL Server has kept them, and sends them again. With
**Insert**, they may then be in the table twice. To avoid duplicates, use **Insert or update** with a key, such as the reference and
the timestamp of a value.
:::

### Values {#values}

SQL Server converts each value to the type of its column. It refuses the values it cannot convert, such as a text in a numeric column,
or `true` in an integer one. Convert them with the **Field processing** of the column:

| Column type                             | What to write                                                                                                                                                                                                     |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `datetimeoffset`                        | An ISO date time (`2024-01-15T10:00:00.000Z`), as in the records of the South connectors. No processing is needed.                                                                                                |
| `datetime2`, `datetime`, `date`, `time` | SQL Server ignores the time zone of an ISO date time, and writes the UTC time. For a local time, add a **Date time conversion** to a string in your time zone, with a format such as `yyyy-MM-dd'T'HH:mm:ss.SSS`. |
| `bigint`, `float`...                    | A number. For dates stored as numbers, add a **Date time conversion** to a UNIX epoch.                                                                                                                            |
| `bit`                                   | `true` or `false`, `1` or `0`.                                                                                                                                                                                    |
| `nvarchar`, `varchar`                   | Any value. An object or an array is written as its JSON text. In a `varchar` column, the characters missing from its code page are replaced with `?`: prefer `nvarchar`.                                          |
| `binary`, `varbinary`                   | Not supported.                                                                                                                                                                                                    |

An empty value, or a field missing from a record, is written as `NULL`.

:::warning[Empty texts]
SQL Server converts an empty text to `0` in a `float` or integer column, and to `1900-01-01` in a date column. To write `NULL`
instead, add a conversion to a number or a date time in the **Field processing** of the column.
:::

## Errors and retries {#errors}

The rows of a content are written in one transaction: all of them, or none.

- When the server cannot be reached, does not answer in time or cannot write for now (server restarting, table locked, too many
  connections, disk full...), the content stays in the cache and is sent again until it is written.
- When SQL Server refuses a row (missing table or column, value of the wrong type, constraint not met, permission denied...), the content is sent again as many times as set in the
  [error settings](./common-settings.md#errors), then moved to the error folder with all its rows. Once the cause is fixed, retry it from the cache
  explorer.

## Troubleshooting {#troubleshooting}

| Message                                             | What to do                                                                                                       |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `Please check host and port`                        | Check the address, the TCP/IP protocol of SQL Server, its firewall and the network between OIBus and the server. |
| `Please check username, password and database name` | Check the credentials, the **Domain** of a domain account, and the access of the user to the database.           |
| `Database "..." has no tables`                      | The connection test needs a table the user can see: create the table to write in, or give the user its rights.   |
