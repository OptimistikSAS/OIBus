# MySQL® / MariaDB™

The **MySQL/MariaDB North Connector** writes the data collected by OIBus in the tables of a **MySQL or MariaDB database**,
one row per record or per row of a file.

**Example Use Cases**:

- **Plant Database**: Gather the values of several PLCs and servers in a table queried by local applications.
- **Database Replication**: Copy rows of one database to another one, whatever the type of the source.
- **Reporting**: Feed the database behind Grafana, Power BI or a custom dashboard.

:::info Compatibility Notes

- Supports MySQL 5.7 and later
- Supports MariaDB 10.2 and later

:::

## Specific Settings {#specific-settings}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Example Value    |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| **Host**                          | IP address or hostname of the MySQL/MariaDB server.                                                                                                                                                                                                                                                                                                                                                                                                            | `192.168.1.10`   |
| **Port**                          | Server port number. Default: `3306`.                                                                                                                                                                                                                                                                                                                                                                                                                           | `3306`           |
| **Connection timeout**            | Maximum time in milliseconds to establish connection. Default: `5000`.                                                                                                                                                                                                                                                                                                                                                                                         | `5000`           |
| **SSL**                           | Encrypt the connection with TLS, the credentials included. Default: enabled. Turn it off only for a server which does not accept TLS (MariaDB before 11.4 without TLS configured).                                                                                                                                                                                                                                                                             | Enabled/Disabled |
| **Server certificate validation** | With SSL. **Standard**: the certificate of the server is validated like a browser does, against the public certification authorities. **Trusted certificate**: it is validated against a certificate of the OIBus [certificate store](../engine/certificates.md#importing-a-trusted-certificate): a certification authority, against which the certificate and the host name are validated, or the certificate of the server itself, which must match exactly. | Standard         |
| **Trusted certificate**           | With **Trusted certificate** validation, the certificate OIBus trusts. Import an internal certification authority or a server certificate from the selector, or trust the certificate the server presents from the connection test.                                                                                                                                                                                                                            | `My CA`          |
| **Database**                      | Name of the database to connect to.                                                                                                                                                                                                                                                                                                                                                                                                                            | `production`     |
| **Username**                      | Authentication username.                                                                                                                                                                                                                                                                                                                                                                                                                                       | `oibus`          |
| **Password**                      | Authentication password.                                                                                                                                                                                                                                                                                                                                                                                                                                       | `••••••••`       |
| **Idle connection timeout**       | Time in milliseconds an unused connection of the pool stays open before being closed. Default: `30000`.                                                                                                                                                                                                                                                                                                                                                        | `30000`          |
| **Request timeout**               | Maximum time in milliseconds for each statement writing rows. Default: `15000`.                                                                                                                                                                                                                                                                                                                                                                                | `15000`          |

:::tip Certificate of the server
MySQL generates its own certificate when none is configured, issued by an authority of its own: the **Standard**
validation refuses it. Test the connection: OIBus shows the certificate the server presents, and **Review and trust**
adds it to the certificate store and selects it as the trusted certificate. Whatever the validation, a certificate
revoked in the store is refused before the credentials are sent.
:::

:::tip Security Best Practices

- Use a database user allowed only to write in the tables needed (`INSERT`, plus `SELECT` and `UPDATE` to update rows)

:::

## Tables and Columns {#tables-and-columns}

The table, its columns and the write mode are set in the [transformer](../engine/transformers.mdx) of each source: the
connector accepts the **SQL rows** transformers, for [record lists](../engine/transformers.mdx#sql-rows) and for
[files](../engine/transformers.mdx#sql-rows-from-file). A connector can write in several tables, with a transformer for
each.

The table must already exist: OIBus neither creates nor changes tables. A table of another database than the one of the
connection is named with it, such as `production.measures`. Leave out the columns MySQL fills itself: `AUTO_INCREMENT` and
generated columns.

### Insert or Update {#insert-or-update}

- **Insert** adds every row to the table.
- **Insert or update** adds the rows whose key is not in the table yet, and updates the other ones. The columns checked as
  **Key** must be exactly the ones of the primary key of the table or of a unique index: the rows are refused otherwise. They
  are refused too when a row has the same value as another row in another unique index of the table. When a content holds the
  same key several times, its last row is written. A row with an empty key is not written, with a warning in the logs.

:::caution Rows written twice
When the connection is lost just as rows are written, OIBus cannot know whether MySQL has kept them, and sends them
again. With **Insert**, they may then be in the table twice. Use **Insert or update** with a key, such as the reference and
the timestamp of a value, not to have duplicates.
:::

### Values {#values}

MySQL converts each value to the type of its column, and refuses the ones it cannot convert, such as a text in a numeric column,
an empty text in a date one, or a text too long. Convert them with the **Field processing** of the column, dates included:

| Column type                          | What to write                                                                                                                                                                                                                                           |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATETIME`, `TIMESTAMP`, `DATE`      | MySQL refuses the ISO date times of the records of the South connectors (`2024-01-15T10:00:00.000Z`): add a **Date time conversion** to a string with the format `yyyy-MM-dd HH:mm:ss.SSS`. For a `TIMESTAMP` column, convert it to the `UTC` time zone |
| `TIME`                               | A **Date time conversion** to a string with the format `HH:mm:ss.SSS`                                                                                                                                                                                   |
| `BIGINT`, `DOUBLE`...                | A number, or a text holding one. A **Date time conversion** to a UNIX epoch, if the dates are stored as numbers                                                                                                                                         |
| `INT`, `DECIMAL`...                  | The decimals the column cannot hold are rounded: `1.5` becomes `2` in an `INT` column                                                                                                                                                                   |
| `BOOLEAN`, `BIT(1)`                  | `true` or `false`, `1` or `0`, not as texts                                                                                                                                                                                                             |
| `VARCHAR`, `TEXT`                    | Any value, an object or an array being written as its JSON text, `true` as `1` and `false` as `0`                                                                                                                                                       |
| `JSON`                               | An object, an array, or a JSON text. MySQL refuses a number or a boolean                                                                                                                                                                                |
| `DATETIME`, `TIME` without precision | The fractions of a second are rounded: use `DATETIME(3)` to keep the milliseconds                                                                                                                                                                       |

An empty value, or a field missing from a record, is written as `NULL`.

## Errors {#errors}

The rows of a content are written in one transaction: all of them, or none.

- When the server cannot be reached, does not answer in time or cannot write for now (server restarting, table locked, too
  many connections, disk full...), the content stays in the cache and is sent again until it is written.
- When MySQL refuses a row (missing table or column, value of the wrong type, constraint not met, permission
  denied...), the content is retried as many times as set in the
  [error settings](./common-settings.md#errors), then moved to the error folder with all its rows. Once the
  cause is fixed, retry it from the cache explorer.

:::note Storage engine
A table which does not support transactions, such as a `MyISAM` one, keeps the rows written before the refused one: use the
default engine, `InnoDB`.
:::
