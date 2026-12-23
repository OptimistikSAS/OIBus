# Oracle Database™

The **Oracle North Connector** writes the data collected by OIBus in the tables of an **Oracle database**, one row per record
or per row of a file.

**Example Use Cases**:

- **Plant Database**: Gather the values of several PLCs and servers in a table queried by local applications.
- **Database Replication**: Copy rows of one database to another one, whatever the type of the source.
- **Reporting**: Feed the database behind Grafana, Power BI or a custom dashboard.

:::info Compatibility Notes

- Supports Oracle Database 12.1 and later in thin mode, 11.2 and later in thick mode
- Thick mode requires Oracle Instant Client 18.5 or later (see [Connection Modes](../south-connectors/oracle.mdx#connection-modes))

:::

## Specific Settings {#specific-settings}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Example Value                  |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| **Thick mode**                    | Use Oracle Client Library for database access. Requires Instant Client installation.                                                                                                                                                                                                                                                                                                                                                                                         | Enabled/Disabled               |
| **Oracle Client Library**         | Path to Oracle Instant Client. Required when thick mode is enabled.                                                                                                                                                                                                                                                                                                                                                                                                          | `C:\oracle\instantclient_23_5` |
| **Host**                          | IP address or hostname of the Oracle server.                                                                                                                                                                                                                                                                                                                                                                                                                                 | `192.168.1.10`                 |
| **Port**                          | Server port. Default: `1521`.                                                                                                                                                                                                                                                                                                                                                                                                                                                | `1521`                         |
| **Connection timeout**            | Maximum time in milliseconds to establish connection. Default: `15000`.                                                                                                                                                                                                                                                                                                                                                                                                      | `15000`                        |
| **SSL (TCPS)**                    | Encrypt the connection with TLS (TCPS), the credentials included. Default: disabled. The listener of the database must accept TCPS on the port above, usually `2484`.                                                                                                                                                                                                                                                                                                        | Enabled/Disabled               |
| **Server certificate validation** | With SSL, in thin mode. **Standard**: the certificate of the server is validated like a browser does, against the public certification authorities. **Trusted certificate**: it is validated against a certificate of the OIBus [certificate store](../engine/certificates.md#importing-a-trusted-certificate): a certification authority, against which the certificate and the host name are validated, or the certificate of the server itself, which must match exactly. | Standard                       |
| **Trusted certificate**           | With **Trusted certificate** validation, the certificate OIBus trusts. Import an internal certification authority or a server certificate from the selector, or trust the certificate the server presents from the connection test.                                                                                                                                                                                                                                          | `My CA`                        |
| **Database**                      | Service name of the target database (Oracle Easy Connect format: `host:port/service_name`; the classic SID form is not supported).                                                                                                                                                                                                                                                                                                                                           | `ORCL`                         |
| **Username**                      | Authentication username.                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `oibus`                        |
| **Password**                      | Authentication password.                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `••••••••`                     |
| **Idle connection timeout**       | Time in milliseconds an unused connection of the pool stays open before being closed. Default: `30000`.                                                                                                                                                                                                                                                                                                                                                                      | `30000`                        |
| **Request timeout**               | Maximum time in milliseconds for each statement writing rows. Default: `15000`.                                                                                                                                                                                                                                                                                                                                                                                              | `15000`                        |

:::info TLS (TCPS)
An Oracle listener only accepts TLS once configured for it: a wallet holding the certificate of the server, and a TCPS
endpoint in its `listener.ora`, usually on port `2484`. Set the port of this endpoint when turning **SSL** on. Test the
connection: OIBus shows the certificate the server presents, and **Review and trust** adds it to the certificate store
and selects it as the trusted certificate (the **Standard** validation refuses a certificate signed by an authority of
your own, such as one made with `orapki`). Whatever the validation, a certificate revoked in the store is refused before
the credentials are sent.

In thick mode, the Oracle Client validates the certificate of the server with its own wallet (`WALLET_LOCATION` in its
`sqlnet.ora`): the server certificate validation of OIBus only applies to thin mode.
:::

:::tip Security Best Practices

- Use a database user allowed only to write in the tables needed (`INSERT`, plus `SELECT` and `UPDATE` to update rows)

:::

## Tables and Columns {#tables-and-columns}

The table, its columns and the write mode are set in the [transformer](../engine/transformers.mdx) of each source: the
connector accepts the **SQL rows** transformers, for [record lists](../engine/transformers.mdx#sql-rows) and for
[files](../engine/transformers.mdx#sql-rows-from-file). A connector can write in several tables, with a transformer for
each.

The table must already exist: OIBus neither creates nor changes tables. A table of another schema than the one of the user is
named with it, such as `PLANT.MEASURES`. Leave out the columns Oracle fills itself: identity and virtual columns.

:::caution Upper case names
Write the names of the schema, the table and the columns exactly as Oracle stores them: in upper case, unless they were created
between double quotes. `measures` is not found when the table is `MEASURES`.
:::

### Insert or Update {#insert-or-update}

- **Insert** adds every row to the table.
- **Insert or update** adds the rows whose key is not in the table yet, and updates the other ones. The columns checked as
  **Key** should be the primary key of the table, or have a unique index: without an index, each row reads the whole table. When a content holds the same key several times, its last row is written. A row with an empty key is not
  written, with a warning in the logs.

:::caution Rows written twice
When the connection is lost just as rows are written, OIBus cannot know whether Oracle has kept them, and sends them
again. With **Insert**, they may then be in the table twice. Use **Insert or update** with a key, such as the reference and
the timestamp of a value, not to have duplicates.
:::

### Values {#values}

Oracle converts each value to the type of its column, and refuses the ones it cannot convert, such as a text in a numeric
column, or a text too long. Convert them with the **Field processing** of the column, dates included:

| Column type                  | What to write                                                                                                                                                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATE`                       | A **Date time conversion** to a string with the format `yyyy-MM-dd HH:mm:ss`: the type has no fraction of a second                                                                                                        |
| `TIMESTAMP`                  | A **Date time conversion** to a string with the format `yyyy-MM-dd HH:mm:ss.SSS`                                                                                                                                          |
| `TIMESTAMP WITH TIME ZONE`   | A **Date time conversion** to a string with the format `yyyy-MM-dd HH:mm:ss.SSSZZ`                                                                                                                                        |
| `NUMBER`, `BINARY_DOUBLE`... | A number, or a text holding one with a dot. A boolean is written as `1` or `0`. A **Date time conversion** to a UNIX epoch, if the dates are stored as numbers                                                            |
| `VARCHAR2`, `CLOB`           | Any value, an object or an array being written as its JSON text, `true` as `1` and `false` as `0`. When the character set of the database is not Unicode, the characters missing from it are replaced: prefer `NVARCHAR2` |
| `NVARCHAR2`, `NCLOB`         | The same values, with every character, whatever the character set of the database. Name the table itself, not a synonym                                                                                                   |
| `RAW`, `BLOB`                | Not supported                                                                                                                                                                                                             |

The ISO date times of the records of the South connectors (`2024-01-15T10:00:00.000Z`) are refused in the date columns: convert
them as above.

An empty value, or a field missing from a record, is written as `NULL`. So is an empty text, which Oracle does not distinguish
from it.

:::note Key columns of type CHAR
Oracle fills the values of a `CHAR` column with spaces, and does not find the shorter values a content gives. Use a `VARCHAR2`
column as the key.
:::

## Errors {#errors}

The rows of a content are written in one transaction: all of them, or none.

- When the server cannot be reached, does not answer in time or cannot write for now (server restarting, table locked, too
  many connections, disk full...), the content stays in the cache and is sent again until it is written.
- When Oracle refuses a row (missing table or column, value of the wrong type, constraint not met, permission
  denied...), the content is retried as many times as set in the
  [error settings](./common-settings.md#errors), then moved to the error folder with all its rows. Once the
  cause is fixed, retry it from the cache explorer.
