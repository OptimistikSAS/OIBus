# InfluxDB

The **InfluxDB North Connector** writes points in an [InfluxDB](https://www.influxdata.com/) time-series database, version 1, 2 or
3.

## Specific Settings {#specific-settings}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Example Value |
| --- | --- | --- |
| **Version** | Version of the InfluxDB server: `1`, `2` or `3`. | `2` |
| **Server certificate validation** | With `https`, or an `https://` URL. **Standard**: the certificate of the server is validated like a browser does, against the public certification authorities. **Trusted certificate**: it is validated against a certificate of the OIBus [certificate store](../engine/certificates.md#importing-a-trusted-certificate): a certification authority, against which the certificate and the host name are validated, or the certificate of the server itself, which must match exactly. | Standard |
| **Trusted certificate** | With **Trusted certificate** validation, the certificate OIBus trusts. Import an internal certification authority or a self-signed server certificate from the selector, or trust the certificate the server presents from the connection test. | `My CA` |
| **Request timeout** | Time given to the server to answer a request. Default: `15000` ms. | `15000` |

### InfluxDB v1 {#influxdb-v1}

| Setting | Description | Example Value |
| --- | --- | --- |
| **Host** | Hostname or IP address of the InfluxDB server. | `localhost` |
| **Port** | Server port. Default: `8086`. | `8086` |
| **Protocol** | Transport protocol: `http` or `https`. | `https` |
| **Database** | Name of an existing database. The points are written with its default retention policy. | `telegraf` |
| **Username** | Optional. User with the `WRITE` privilege on the database. | `writer` |
| **Password** | Optional. Password for authentication. | `••••••••` |

### InfluxDB v2 {#influxdb-v2}

| Setting | Description | Example Value |
| --- | --- | --- |
| **URL** | Full URL of the InfluxDB instance. | `https://influxdb:8086` |
| **API token** | API token with write access to the bucket. | `••••••••` |
| **Organisation** | Name of the InfluxDB organisation that owns the bucket. | `my-org` |
| **Bucket** | Name of an existing bucket. | `sensors` |

### InfluxDB v3 {#influxdb-v3}

| Setting | Description | Example Value |
| --- | --- | --- |
| **URL** | Full URL of the InfluxDB instance. | `https://influxdb:8181` |
| **API token** | API token with write access to the database. | `••••••••` |
| **Database** | Name of the database. InfluxDB 3 Core creates it with the first points. | `sensors` |

The connection test checks the credentials, and with the versions 1 and 2 the database or the bucket and the right to write in it.
With version 3 it doesn't check the database, as a write, even empty, would create it.

:::caution Credentials in clear
With the `http` protocol or an `http://` URL, the username and the password, or the token, cross the network in clear: OIBus warns
about it, without refusing the settings (see [Credentials sent in clear](../advanced/oibus-security.md#credentials-sent-in-clear)).
:::

## Points written {#points}

The measurement, the tags, the fields and the time of the points are set in the
[transformer](../engine/transformers.mdx) of each source: the connector accepts the **InfluxDB points** transformers, for
[record lists](../engine/transformers.mdx#influxdb-points) and for
[files](../engine/transformers.mdx#influxdb-points-from-file).

The points are sent by batches of 10,000 at most, their time in milliseconds. InfluxDB identifies a point by its measurement, its
tags and its time: a point it already has is updated, so a content sent again does not duplicate its points.

A field keeps the type of its first value: InfluxDB refuses a text in a field holding numbers. OIBus writes each field with the type
set in the transformer, a number by default: it is written as a float, with or without decimals.

## Errors {#errors}

- As long as the server can't be reached, refuses the credentials, does not know the database or the bucket, or is overloaded
  (status codes `401`, `403`, `404`, `429`, `5xx`...), the points stay in the cache and are sent again.
- When the server refuses the points (`400`, `422`: wrong type of a field, time out of the retention period...), they are sent again
  as many times as set in the [error settings](./common-settings.md#errors) of the connector, then moved to the error folder.
  InfluxDB may have written the other points of the batch: its answer, in the logs, tells the reason.
