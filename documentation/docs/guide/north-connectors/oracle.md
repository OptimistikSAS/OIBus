---
title: Oracle Database™ North connector
sidebar_label: Oracle Database™
description: Write the data collected by OIBus in the tables of an Oracle database, by inserting or updating rows, in thin or thick mode, with TCPS.
keywords: [Oracle Database, write to Oracle, insert rows, upsert, TCPS, Oracle Instant Client, industrial database]
---

# Oracle Database™ North connector

The Oracle North connector of OIBus writes the data it collects in the tables of an **Oracle** database, one row per record or per row of a file.
Use it to gather the values of several machines in one database, to copy rows from one database to another, or to feed a dashboard,
such as Grafana or Power BI.

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Writes         | Rows in existing tables: insert, or insert or update                                                                                                                         |
| Data accepted  | Rows prepared by the **SQL rows** transformers, for [record lists](../data-flow/transformers.mdx#sql-rows) and for [files](../data-flow/transformers.mdx#sql-rows-from-file) |
| Default port   | `1521`, usually `2484` with TLS (TCPS)                                                                                                                                       |
| Versions       | Oracle Database 12.1 and later in thin mode, 11.2 and later in thick mode                                                                                                    |
| Platforms      | Windows, Linux, macOS                                                                                                                                                        |

:::concept[What are tables, rows and keys?]
A database stores data in _tables_, made of _rows_ and typed _columns_: a number, a text, a date... The _primary key_ is the column, or
the group of columns, which identifies a row: two rows cannot have the same one. For measurements, it is usually the reference of the
sensor and the time of the value. With a key, a database can tell whether a row is new, or replaces an existing one.
:::

## Prerequisites {#prerequisites}

- Existing tables, and a user allowed only to write in the tables needed: `INSERT`, plus `SELECT` and `UPDATE` to update rows.
- For the thick mode only, Oracle Instant Client 18.5 or later on the machine of OIBus. See
  [Connection modes](../south-connectors/oracle.mdx#connection-modes).

## Connection settings {#specific-settings}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                                                | Example value                  |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| **Thick mode**                    | Connect with the Oracle Client libraries, for the databases the thin mode does not support. Default: disabled.                                                                                                                                                                                                                                                                                                             | Disabled                       |
| **Oracle Client Library**         | Path of Oracle Instant Client, with the thick mode.                                                                                                                                                                                                                                                                                                                                                                        | `C:\oracle\instantclient_23_5` |
| **Host**                          | IP address or hostname of the server.                                                                                                                                                                                                                                                                                                                                                                                      | `192.168.1.10`                 |
| **Port**                          | Port of the listener. Default: `1521`.                                                                                                                                                                                                                                                                                                                                                                                     | `1521`                         |
| **Connection timeout**            | Time, in milliseconds, given to the connection. Default: `15000`.                                                                                                                                                                                                                                                                                                                                                          | `15000`                        |
| **Database**                      | Service name of the database (`service_name` in `host:port/service_name`). A SID is not supported.                                                                                                                                                                                                                                                                                                                         | `ORCL`                         |
| **Username**                      | User of the database.                                                                                                                                                                                                                                                                                                                                                                                                      | `oibus`                        |
| **Password**                      | Password of this user.                                                                                                                                                                                                                                                                                                                                                                                                     | `••••••••`                     |
| **Idle connection timeout**       | Time, in milliseconds, an unused connection stays open. Default: `30000`.                                                                                                                                                                                                                                                                                                                                                  | `30000`                        |
| **SSL (TCPS)**                    | Encrypt the connection with TLS, the credentials included. The **Port** must be the one of a TCPS endpoint, usually `2484`. Without it, the data crosses the network in clear. Default: disabled.                                                                                                                                                                                                                          | Enabled                        |
| **Server certificate validation** | With SSL, in thin mode. **Standard** (default): the certificate of the server is validated like a browser does, against the public certification authorities and the ones of the operating system. **Trusted certificate**: it is validated against a certificate of the [certificate store](../security/certificates.md#importing-a-trusted-certificate). See [Server identity](../security/overview.md#server-identity). | `Standard`                     |
| **Trusted certificate**           | With the **Trusted certificate** validation, the certification authority or the certificate of the server OIBus trusts. Import it, or trust the certificate the server presents from the connection test.                                                                                                                                                                                                                  | `My CA`                        |
| **Request timeout**               | Time, in milliseconds, given to each statement writing rows. Default: `15000`.                                                                                                                                                                                                                                                                                                                                             | `15000`                        |

:::info[Encrypted connections (TCPS)]
An Oracle listener only accepts TLS once configured for it: a wallet holding the certificate of the server, and a TCPS endpoint in its
`listener.ora`. The **Standard** validation refuses a certificate signed by an authority of your own, such as one made with `orapki`:
test the connection to see the certificate the server presents, and trust it.

In thick mode, the Oracle Client validates the certificate of the server with its own wallet (`WALLET_LOCATION` in its `sqlnet.ora`).
:::

## Tables and columns {#tables-and-columns}

The table, its columns and the write mode are set in the **SQL rows** transformer of each source, for
[record lists](../data-flow/transformers.mdx#sql-rows) (OPC UA, Modbus, SQL databases, OIAnalytics setpoints...) or for [files](../data-flow/transformers.mdx#sql-rows-from-file)
(CSV and JSON files, MQTT and REST payloads, OIBus API...). With several transformers, a connector writes in several tables. The
data of a source without a transformer is not sent.

The table must already exist: OIBus neither creates nor changes tables.

- Write the names of the schema, the table and the columns exactly as Oracle stores them: in **upper case**, unless they were created
  between double quotes. `measures` is not found when the table is `MEASURES`.
- Name a table with its schema when it is not in the one of the user, such as `PLANT.MEASURES`.
- Leave out the columns Oracle fills itself: identity and virtual columns.

### Example {#example}

This table receives the values of any South connector giving point records:

```sql
CREATE TABLE MEASURES (
  REFERENCE VARCHAR2(200) NOT NULL,
  MEASURED_AT TIMESTAMP(3) NOT NULL,
  VALUE BINARY_DOUBLE,
  PRIMARY KEY (REFERENCE, MEASURED_AT)
);
```

In the transformer, set the **Table** to `MEASURES`, the **Write mode** to `Insert or update`, and these **Columns**:

| Column        | Field       | Key | Field processing                                                       |
| ------------- | ----------- | --- | ---------------------------------------------------------------------- |
| `REFERENCE`   | `pointId`   | Yes | None                                                                   |
| `MEASURED_AT` | `timestamp` | Yes | **Date time conversion** to a string, format `yyyy-MM-dd HH:mm:ss.SSS` |
| `VALUE`       | `value`     | No  | None                                                                   |

### Insert or update {#insert-or-update}

| Write mode           | Effect                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------- |
| **Insert**           | Every row is added to the table.                                                          |
| **Insert or update** | A row whose key is not in the table yet is added. Otherwise, the existing row is updated. |

With **Insert or update**:

- The columns checked as **Key** should be the primary key of the table, or have a unique index: without an index, each row reads the whole
  table.
- Do not use a `CHAR` column as the key: Oracle fills its values with spaces, and does not find the shorter values of a content. Use a
  `VARCHAR2` column.
- When a content holds the same key several times, its last row is written.
- A row with an empty key is not written, with a warning in the logs.

:::warning[Rows written twice]
When the connection is lost just as rows are written, OIBus cannot know whether Oracle has kept them, and sends them again. With
**Insert**, they may then be in the table twice. To avoid duplicates, use **Insert or update** with a key, such as the reference and
the timestamp of a value.
:::

### Values {#values}

Oracle converts each value to the type of its column. It refuses the values it cannot convert, such as a text in a numeric column, a
text too long, or the ISO date times of the records of the South connectors (`2024-01-15T10:00:00.000Z`) in a date column. Convert
them with the **Field processing** of the column:

| Column type                  | What to write                                                                                                                                                                                                           |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATE`                       | A **Date time conversion** to a string, with the format `yyyy-MM-dd HH:mm:ss`: the type has no fraction of a second.                                                                                                    |
| `TIMESTAMP`                  | A **Date time conversion** to a string, with the format `yyyy-MM-dd HH:mm:ss.SSS`.                                                                                                                                      |
| `TIMESTAMP WITH TIME ZONE`   | A **Date time conversion** to a string, with the format `yyyy-MM-dd HH:mm:ss.SSSZZ`.                                                                                                                                    |
| `NUMBER`, `BINARY_DOUBLE`... | A number, or a text holding one with a dot. A boolean is written as `1` or `0`. For dates stored as numbers, add a **Date time conversion** to a UNIX epoch.                                                            |
| `VARCHAR2`, `CLOB`           | Any value. An object or an array is written as its JSON text, `true` as `1` and `false` as `0`. When the character set of the database is not Unicode, the characters missing from it are replaced: prefer `NVARCHAR2`. |
| `NVARCHAR2`, `NCLOB`         | The same values, with every character, whatever the character set of the database. Name the table itself, not a synonym.                                                                                                |
| `RAW`, `BLOB`                | Not supported.                                                                                                                                                                                                          |

An empty value, a field missing from a record, or an empty text is written as `NULL`: Oracle does not distinguish them.

## Errors and retries {#errors}

The rows of a content are written in one transaction: all of them, or none.

- When the server cannot be reached, does not answer in time or cannot write for now (server restarting, table locked, too many
  connections, disk full...), the content stays in the cache and is sent again until it is written.
- When Oracle refuses a row (missing table or column, value of the wrong type, constraint not met, permission denied...), the content is sent again as many times as set in the
  [error settings](./common-settings.md#errors), then moved to the error folder with all its rows. Once the cause is fixed, retry it from the cache
  explorer.

## Troubleshooting {#troubleshooting}

| Message                                                            | What to do                                                                                                                                                      |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Please check host and port`                                       | Check the address, the listener, the firewall and the network between OIBus and the server.                                                                     |
| `Please check username and password`                               | Check the credentials of the user.                                                                                                                              |
| `Please check that the port is the TCPS port of the listener`      | With **SSL (TCPS)**, set the **Port** of the TCPS endpoint, usually `2484`, or turn SSL off.                                                                    |
| `Service is not registered`                                        | Check that **Database** is a service name known to the listener, not a SID.                                                                                     |
| Error when rows are written, although the connection test succeeds | The test does not check the tables. Check that the table exists, that its name, its schema and its columns are in upper case, and the rights of the user on it. |
