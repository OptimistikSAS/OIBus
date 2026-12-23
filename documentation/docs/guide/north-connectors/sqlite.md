# SQLite™

The **SQLite North Connector** writes the data collected by OIBus in the tables of a **SQLite database file**, one row per
record or per row of a file.

**Example Use Cases**:

- **Local History**: Keep the values collected in a file queried by an application of the same machine.
- **Database Replication**: Copy rows of a database server to a file, whatever the type of the source.

## Specific Settings {#specific-settings}

| Setting           | Description                                                                                                                                     | Example Value                    |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| **Database path** | Path of the database file. A relative path starts from the data folder of OIBus.                                                                | `C:\databases\production.sqlite` |
| **Lock timeout**  | Maximum time in milliseconds to wait for another application which locks the database, before sending the content again later. Default: `5000`. | `5000`                           |

The file must already exist: OIBus does not create it. The databases OIBus uses itself (`oibus.db`, `crypto.db`, `logs.db`,
`metrics.db`, and everything in the `cache`, `certs` and `helpers` folders of the data folder) are refused.

:::tip Best Practices

- Place the database on a local and fast disk: SQLite does not lock reliably the files of a network share
- Use the WAL mode (`PRAGMA journal_mode=WAL`) when other applications read the database while OIBus writes it

:::

## Tables and Columns {#tables-and-columns}

The table, its columns and the write mode are set in the [transformer](../engine/transformers.mdx) of each source: the
connector accepts the **SQL rows** transformers, for [record lists](../engine/transformers.mdx#sql-rows) and for
[files](../engine/transformers.mdx#sql-rows-from-file). A connector can write in several tables, with a transformer for
each.

The table must already exist: OIBus neither creates nor changes tables. Leave out the generated columns, and the
`INTEGER PRIMARY KEY` column when SQLite numbers the rows.

### Insert or Update {#insert-or-update}

- **Insert** adds every row to the table.
- **Insert or update** adds the rows whose key is not in the table yet, and updates the other ones. The columns checked as
  **Key** must be exactly the ones of the primary key of the table or of a unique index: the rows are refused otherwise. When a content holds the
  same key several times, its last row is written. A row with an empty key is not written, with a warning in the logs.

### Values {#values}

Any value can be written in any column: SQLite only converts the texts holding a number in a numeric column, and only refuses the
other values in a `STRICT` table. Convert them with the **Field processing** of the column so that all its rows have the same
type:

| Value         | What is written                                                                                                                                                                                   |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date time     | The ISO date time (`2024-01-15T10:00:00.000Z`) of the records of the South connectors, which the date functions of SQLite read. Add a **Date time conversion** for another format or a UNIX epoch |
| Boolean       | `1` or `0`                                                                                                                                                                                        |
| Object, array | Its JSON text                                                                                                                                                                                     |

An empty value, or a field missing from a record, is written as `NULL`.

## Errors {#errors}

The rows of a content are written in one transaction: all of them, or none.

- When the file is missing, or cannot be written for now (locked by another application, disk full...), the content stays in
  the cache and is sent again until it is written.
- When SQLite refuses a row (missing table or column, constraint not met...), the content is retried as many times as set in
  the [error settings](./common-settings.md#errors), then moved to the error folder with all its rows. Once the cause is
  fixed, retry it from the cache explorer.
