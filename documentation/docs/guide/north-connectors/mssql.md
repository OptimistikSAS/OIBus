# Microsoft SQL Server™

The **SQL Server North Connector** writes the data collected by OIBus in the tables of a **SQL Server database**, one
row per record or per row of a file.

**Example Use Cases**:

- **Plant Database**: Gather the values of several PLCs and servers in a table queried by local applications.
- **Database Replication**: Copy rows of one database to another one, whatever the type of the source.
- **Reporting**: Feed the database behind Grafana, Power BI or a custom dashboard.

:::info Compatibility Notes

- Supports SQL Server 2012 and later
- Requires TCP/IP protocol to be enabled on SQL Server
- Encryption uses TLS 1.2: SQL Server 2016 and later, or an earlier version with its TLS 1.2 update

:::

## Specific Settings {#specific-settings}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Example Value  |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| **Host**                          | IP address or hostname of the SQL Server instance.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `192.168.1.10` |
| **Port**                          | SQL Server port number. Default: `1433`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `1433`         |
| **Connection timeout**            | Maximum time in milliseconds to establish connection. Default: `5000`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `5000`         |
| **Database**                      | Name of the database to connect to.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `production`   |
| **Use encryption**                | Encrypt the connection with TLS, the login included. Without encryption, the username, the password and the data cross the network in clear. Default: enabled.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Enabled        |
| **Server certificate validation** | With encryption. **Standard**: the certificate of the server is validated like a browser does, against the public certification authorities. **Trusted certificate**: it is validated against a certificate of the OIBus [certificate store](../engine/certificates.md#importing-a-trusted-certificate): a certification authority, against which the certificate and the host name are validated, or the certificate of the server itself, which must match exactly. **No validation (not secure)**: any certificate is accepted: the connection is encrypted, but a machine impersonating the server can read the login and the data. | Standard       |
| **Trusted certificate**           | With **Trusted certificate** validation, the certificate OIBus trusts. Import an internal certification authority or a self-signed server certificate from the selector, or trust the certificate the server presents from the connection test.                                                                                                                                                                                                                                                                                                                                                                                         | `My CA`        |
| **Username**                      | Authentication username.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `oibus`        |
| **Password**                      | Authentication password.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `••••••••`     |
| **Domain**                        | Active Directory domain for domain authentication (optional).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `CORP`         |
| **Idle connection timeout**       | Time in milliseconds an unused connection of the pool stays open before being closed. Default: `30000`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `30000`        |
| **Request timeout**               | Maximum time in milliseconds for each statement writing rows. Default: `15000`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `15000`        |

:::caution Certificate generated by SQL Server
A SQL Server without a configured certificate presents a self-signed certificate it generates again at each start
(`CN=SSL_Self_Signed_Fallback`): trusting it only lasts until the service restarts. Configure a certificate in SQL Server,
issued by your certification authority (trust it with **Trusted certificate**) or by a public one (**Standard**), rather
than using **No validation**.
:::

:::tip Security Best Practices

- Use a database user allowed only to write in the tables needed (`INSERT`, plus `SELECT` and `UPDATE` to update rows)

:::

## Tables and Columns {#tables-and-columns}

The table, its columns and the write mode are set in the [transformer](../engine/transformers.mdx) of each source: the
connector accepts the **SQL rows** transformers, for [record lists](../engine/transformers.mdx#sql-rows) and for
[files](../engine/transformers.mdx#sql-rows-from-file). A connector can write in several tables, with a transformer for
each.

The table must already exist: OIBus neither creates nor changes tables. A table of another schema than the default one of the
user is named with it, such as `production.measures`. Leave out the columns SQL Server fills itself: `IDENTITY`, computed and
`rowversion` columns.

### Insert or Update {#insert-or-update}

- **Insert** adds every row to the table.
- **Insert or update** adds the rows whose key is not in the table yet, and updates the other ones. The columns checked as
  **Key** should be the primary key of the table, or have a unique index: without an index, each write reads and locks the
  whole table. When a content holds the same key several times, its last row is written. A row with an empty key is not
  written, with a warning in the logs.

:::caution Rows written twice
When the connection is lost just as rows are written, OIBus cannot know whether SQL Server has kept them, and sends them
again. With **Insert**, they may then be in the table twice. Use **Insert or update** with a key, such as the reference and
the timestamp of a value, not to have duplicates.
:::

### Values {#values}

SQL Server converts each value to the type of its column, and refuses the ones it cannot convert, such as a text in a numeric
column, or `true` in an integer one. Convert them with the **Field processing** of the column, dates included:

| Column type                             | What to write                                                                                                                                                                                                    |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `datetimeoffset`                        | An ISO date time (`2024-01-15T10:00:00.000Z`), as in the records of the South connectors: no processing needed                                                                                                   |
| `datetime2`, `datetime`, `date`, `time` | SQL Server ignores the time zone of an ISO date time: the UTC time is written. For a local time, add a **Date time conversion** to a string in your time zone, with a format such as `yyyy-MM-dd'T'HH:mm:ss.SSS` |
| `bigint`, `float`...                    | A **Date time conversion** to a UNIX epoch, if the dates are stored as numbers                                                                                                                                   |
| `bit`                                   | `true` or `false`, `1` or `0`                                                                                                                                                                                    |
| `nvarchar`, `varchar`                   | Any value, an object or an array being written as its JSON text. In a `varchar` column, the characters missing from its code page are replaced with `?`: prefer `nvarchar`                                       |
| `binary`, `varbinary`                   | Not supported                                                                                                                                                                                                    |

An empty value, or a field missing from a record, is written as `NULL`.

:::caution Empty texts
SQL Server converts an empty text to `0` in a `float` or integer column, and to `1900-01-01` in a date column. Add a conversion
to a number or a date time in the **Field processing** of the column to write `NULL` instead.
:::

## Errors {#errors}

The rows of a content are written in one transaction: all of them, or none.

- When the server cannot be reached, does not answer in time or cannot write for now (server restarting, table locked, too
  many connections, disk full...), the content stays in the cache and is sent again until it is written.
- When SQL Server refuses a row (missing table or column, value of the wrong type, constraint not met, permission
  denied...), the content is retried as many times as set in the
  [error settings](./common-settings.md#errors), then moved to the error folder with all its rows. Once the
  cause is fixed, retry it from the cache explorer.
