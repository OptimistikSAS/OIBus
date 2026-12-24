---
title: InfluxDB North connector
sidebar_label: InfluxDB
description: Write the data collected by OIBus as points in an InfluxDB 1, 2 or 3 time-series database, with the measurement, tags and fields you choose.
keywords: [InfluxDB, time-series database, InfluxDB 2, InfluxDB 3, line protocol, measurements and tags, Grafana]
---

# InfluxDB North connector

The InfluxDB North connector of OIBus writes points in an **InfluxDB** time-series database, version 1, 2 or 3. Use it to store the
values of your machines for dashboards, such as Grafana, or for analysis.

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                                                                                                               |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Writes         | Points in an existing database (v1) or bucket (v2), or in a database (v3)                                                                                                                           |
| Data accepted  | Points prepared by the **InfluxDB points** transformers, for [record lists](../data-flow/transformers.mdx#influxdb-points) and for [files](../data-flow/transformers.mdx#influxdb-points-from-file) |
| Default port   | `8086` (v1 and v2), usually `8181` (v3)                                                                                                                                                             |
| Platforms      | Windows, Linux, macOS                                                                                                                                                                               |

:::concept[What are measurements, tags and fields?]
InfluxDB is a database made for values which change over time. It stores _points_. A point belongs to a _measurement_, such as
`temperature`, and has a time, _tags_ and _fields_. The fields hold the values, such as `value=21.5`. The tags are texts describing
them, such as `machine=oven1`: queries use them to filter and group the points.
:::

## Connection settings {#specific-settings}

| Setting                                   | Description                                                                                                                                                                                                                                                                                                                                                                                                    | Example value       |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| **Version**                               | Version of the InfluxDB server: `v1 (InfluxDB 1.x)` (default), `v2 (InfluxDB 2.x)` or `v3 (InfluxDB 3.x)`.                                                                                                                                                                                                                                                                                                     | `v2 (InfluxDB 2.x)` |
| **Server certificate validation (https)** | With HTTPS. **Standard** (default): the certificate of the server is validated like a browser does, against the public certification authorities and the ones of the operating system. **Trusted certificate**: it is validated against a certificate of the [certificate store](../security/certificates.md#importing-a-trusted-certificate). See [Server identity](../security/overview.md#server-identity). | `Standard`          |
| **Trusted certificate**                   | With the **Trusted certificate** validation, the certification authority or the certificate of the server OIBus trusts. Import it, or trust the certificate the server presents from the connection test.                                                                                                                                                                                                      | `My CA`             |
| **Request timeout**                       | Time, in milliseconds, given to the server to answer a request. Default: `15000`.                                                                                                                                                                                                                                                                                                                              | `15000`             |

### InfluxDB v1 {#influxdb-v1}

| Setting      | Description                                                                             | Example value  |
| ------------ | --------------------------------------------------------------------------------------- | -------------- |
| **Host**     | IP address or hostname of the server. Default: `localhost`.                             | `192.168.1.10` |
| **Port**     | Port of the server. Default: `8086`.                                                    | `8086`         |
| **Protocol** | `HTTP` (default) or `HTTPS`.                                                            | `HTTPS`        |
| **Database** | Name of an existing database. The points are written with its default retention policy. | `telegraf`     |
| **Username** | User with the `WRITE` privilege on the database, if the server requires one.            | `writer`       |
| **Password** | Password of this user.                                                                  | `••••••••`     |

### InfluxDB v2 {#influxdb-v2}

| Setting          | Description                                               | Example value           |
| ---------------- | --------------------------------------------------------- | ----------------------- |
| **URL**          | Full URL of the server. Default: `http://localhost:8086`. | `https://influxdb:8086` |
| **API token**    | API token allowed to write in the bucket.                 | `••••••••`              |
| **Organisation** | Name of the organisation owning the bucket.               | `my-org`                |
| **Bucket**       | Name of an existing bucket.                               | `sensors`               |

### InfluxDB v3 {#influxdb-v3}

| Setting       | Description                                                             | Example value           |
| ------------- | ----------------------------------------------------------------------- | ----------------------- |
| **URL**       | Full URL of the server. Default: `http://localhost:8086`.               | `https://influxdb:8181` |
| **API token** | API token allowed to write in the database.                             | `••••••••`              |
| **Database**  | Name of the database. InfluxDB 3 Core creates it with the first points. | `sensors`               |

The connection test checks the credentials. With versions 1 and 2, it also checks the database or the bucket, and the right to write
in it. With version 3, it does not check the database: a write, even empty, would create it.

:::warning
With `HTTP`, or a URL starting with `http://`, the password or the token crosses the network in clear. Prefer HTTPS. See [Credentials sent in clear](../security/overview.md#credentials-sent-in-clear).
:::

## Points written {#points}

The measurement, the tags, the fields and the time of the points are set in the **InfluxDB points** transformer of each source, for
[record lists](../data-flow/transformers.mdx#influxdb-points) (OPC UA, Modbus, SQL databases, OIAnalytics setpoints...) or for [files](../data-flow/transformers.mdx#influxdb-points-from-file) (CSV and
JSON files, MQTT and REST payloads, OIBus API...). The data of a source without a transformer is not sent.

- The points are sent in batches of 10,000 at most, with their time in milliseconds.
- InfluxDB identifies a point by its measurement, its tags and its time. It updates a point it already has, so a content sent again
  does not duplicate its points.
- A field keeps the type of its first value: InfluxDB refuses a text in a field holding numbers. OIBus writes each field with the type
  set in the transformer. The default type, a number, is written as a float, with or without decimals.

## Errors and retries {#errors}

- As long as the server cannot be reached, refuses the credentials, does not know the database or the bucket, or is overloaded (status
  codes `401`, `403`, `404`, `429`, `503`...), the points stay in the cache and are sent again.
- When the server refuses the points (`400`, `422`: wrong type of a field, time out of the retention period...), they are sent again as
  many times as set in the [error settings](./common-settings.md#errors), then moved to the error folder. InfluxDB may have written the
  other points of the batch: its answer, in the logs, gives the reason.
