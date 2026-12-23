# PostgreSQL

The **PostgreSQL North Connector** writes the data collected by OIBus in the tables of a **PostgreSQL database**, one
row per record or per row of a file.

**Example Use Cases**:

- **Plant Database**: Gather the values of several PLCs and servers in a table queried by local applications.
- **Database Replication**: Copy rows of one database to another one, whatever the type of the source.
- **Reporting**: Feed the database behind Grafana, Power BI or a custom dashboard.

:::info Compatibility Notes

- Supports PostgreSQL 9.6 and later

:::

## Specific Settings {#specific-settings}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Example Value    |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| **Host**                          | IP address or hostname of the PostgreSQL server.                                                                                                                                                                                                                                                                                                                                                                                                               | `192.168.1.10`   |
| **Port**                          | Server port number. Default: `5432`.                                                                                                                                                                                                                                                                                                                                                                                                                           | `5432`           |
| **SSL**                           | Enable encrypted connection. Recommended for production.                                                                                                                                                                                                                                                                                                                                                                                                       | Enabled/Disabled |
| **Server certificate validation** | With SSL. **Standard**: the certificate of the server is validated like a browser does, against the public certification authorities. **Trusted certificate**: it is validated against a certificate of the OIBus [certificate store](../engine/certificates.md#importing-a-trusted-certificate): a certification authority, against which the certificate and the host name are validated, or the certificate of the server itself, which must match exactly. | Standard         |
| **Trusted certificate**           | With **Trusted certificate** validation, the certificate OIBus trusts. Import an internal certification authority or a self-signed server certificate from the selector, or trust the certificate the server presents from the connection test.                                                                                                                                                                                                                | `My CA`          |
| **Database**                      | Name of the database to connect to.                                                                                                                                                                                                                                                                                                                                                                                                                            | `production`     |
| **Connection timeout**            | Maximum time in milliseconds to establish connection. Default: `10000`.                                                                                                                                                                                                                                                                                                                                                                                        | `10000`          |
| **Username**                      | Authentication username.                                                                                                                                                                                                                                                                                                                                                                                                                                       | `db_user`        |
| **Password**                      | Authentication password.                                                                                                                                                                                                                                                                                                                                                                                                                                       | `••••••••`       |
| **Idle connection timeout**       | Time in milliseconds an unused connection of the pool stays open before being closed. Default: `30000`.                                                                                                                                                                                                                                                                                                                                                        | `30000`          |
| **Request timeout**               | Maximum time in milliseconds for each statement writing rows. Default: `15000`.                                                                                                                                                                                                                                                                                                                                                                                | `15000`          |

:::tip Security Best Practices

- Use a database user allowed only to write in the tables needed (`INSERT`, plus `SELECT` and `UPDATE` to update rows)

:::

## Tables and Columns {#tables-and-columns}

The table, its columns and the write mode are set in the [transformer](../engine/transformers.mdx) of each source: the
connector accepts the **SQL rows** transformers, for [record lists](../engine/transformers.mdx#sql-rows) and for
[files](../engine/transformers.mdx#sql-rows-from-file). A connector can write in several tables, with a transformer for
each.

The table must already exist: OIBus neither creates nor changes tables. The names of the table and of the columns are
case-sensitive: `Measures` and `measures` are different tables. PostgreSQL converts to lower case the names given without
quotes, so a table created with `CREATE TABLE Measures` is named `measures`.

### Insert or Update {#insert-or-update}

- **Insert** adds every row to the table.
- **Insert or update** adds the rows whose key is not in the table yet, and updates the other ones. The columns checked as
  **Key** must be the primary key of the table, or have a unique constraint or index on exactly these columns. When a
  content holds the same key several times, its last row is written. A row with an empty key is not written, with a warning
  in the logs.

:::caution Rows written twice
When the connection is lost just as rows are written, OIBus cannot know whether PostgreSQL has kept them, and sends them
again. With **Insert**, they may then be in the table twice. Use **Insert or update** with a key, such as the reference and
the timestamp of a value, not to have duplicates.
:::

### Values {#values}

PostgreSQL converts each value to the type of its column, and refuses the ones it cannot convert, such as a text in a
numeric column, or `true` in an integer one. Convert them with the **Field processing** of the column, dates included:

| Column type                     | What to write                                                                                                                                                                                                  |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timestamptz`                   | An ISO date time (`2024-01-15T10:00:00.000Z`), as in the records of the South connectors: no processing needed                                                                                                 |
| `timestamp`, `date`             | PostgreSQL ignores the time zone of an ISO date time: the UTC time is written. For a local time, add a **Date time conversion** to a string in your time zone, with a format such as `yyyy-MM-dd HH:mm:ss.SSS` |
| `time`                          | A **Date time conversion** to a string with a format such as `HH:mm:ss.SSS`: PostgreSQL refuses an ISO date time                                                                                               |
| `bigint`, `double precision`... | A **Date time conversion** to a UNIX epoch, if the dates are stored as numbers                                                                                                                                 |
| `json`, `jsonb`                 | An object or an array is written as its JSON text. A text alone must be a valid JSON text                                                                                                                      |

An empty value, or a field missing from a record, is written as `NULL`. The NUL characters of a text, which PostgreSQL
cannot store, are removed.

## Errors {#errors}

The rows of a content are written in one transaction: all of them, or none.

- When the server cannot be reached, does not answer in time or cannot write for now (server restarting, table locked, too
  many connections, disk full...), the content stays in the cache and is sent again until it is written.
- When PostgreSQL refuses a row (missing table or column, value of the wrong type, constraint not met, permission
  denied...), the content is retried as many times as set in the
  [error settings](./common-settings.md#errors), then moved to the error folder with all its rows. Once the
  cause is fixed, retry it from the cache explorer.
