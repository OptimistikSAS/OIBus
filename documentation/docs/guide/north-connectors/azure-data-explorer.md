---
title: Azure Data Explorer™ North connector
sidebar_label: Azure Data Explorer™
description: Ingest the data collected by OIBus into an Azure Data Explorer (Kusto) table through queued ingestion, to query it with KQL or Power BI.
keywords: [Azure Data Explorer, Kusto, ADX, KQL, queued ingestion, time-series analytics, Microsoft Entra ID]
---

# Azure Data Explorer™ North connector

The Azure Data Explorer™ North connector of OIBus ingests files into a table of an **Azure Data Explorer** (Kusto) cluster. Use it to
analyse large volumes of industrial data with the Kusto Query Language (KQL), or to feed Power BI and Azure dashboards.

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| Writes         | Rows in an existing table, by queued ingestion                                                                      |
| Data accepted  | Files. Record lists are written in files by the [File](../data-flow/transformers.mdx#file-from-records) transformer |
| Network        | Outbound HTTPS, port `443`, to the cluster, its ingestion endpoint, Azure Storage and Microsoft Entra ID            |
| Platforms      | Windows, Linux, macOS                                                                                               |

:::concept[What is queued ingestion?]
Azure Data Explorer is a database made to analyse very large volumes of time-stamped data. It does not insert rows one by one. An
application puts a file in a queue, and Azure Data Explorer loads the files in batches, a few minutes later. Sending succeeds as soon
as the file is in the queue: the rows appear in the table later, and an error in the data only shows on the Azure side.
:::

## Prerequisites {#prerequisites}

- An existing database and table, and the ingestion mapping if you use one: OIBus neither creates nor changes them.
- An identity allowed to ingest data in the table, and to read its schema for the connection test.

## Connection settings {#specific-settings}

| Setting                    | Description                                                                                                                         | Example value                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| **Cluster URL**            | URL of the cluster, without the `ingest-` prefix: OIBus derives the ingestion endpoint from it.                                     | `https://mycluster.westeurope.kusto.windows.net` |
| **Database**               | Name of the database.                                                                                                               | `oibus`                                          |
| **Table**                  | Name of the table.                                                                                                                  | `TimeValues`                                     |
| **Data format**            | `CSV` (default), `JSON` or `Multiline JSON`. It must match the files sent: see [Data format](#important-notes).                     | `CSV`                                            |
| **Ingestion mapping name** | Existing ingestion mapping, giving the column of each field. Without it, Azure Data Explorer applies its default column resolution. | `TimeValuesMapping`                              |

### Authentication {#authentication}

| Setting            | Description                                                                                                                                                                                                | Example value                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| **Authentication** | `AAD application secret` (default), `AAD application certificate` or `Managed identity`.                                                                                                                   | `AAD application secret`               |
| **Tenant ID**      | Identifier of the Microsoft Entra ID (formerly Azure Active Directory) tenant, with an application.                                                                                                        | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` |
| **Client ID**      | Identifier of the application.                                                                                                                                                                             | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` |
| **Client secret**  | Secret of the application, with `AAD application secret`.                                                                                                                                                  | `••••••••`                             |
| **Certificate**    | Certificate of the application, with `AAD application certificate`. Select one of the [certificate store](../security/certificates.md#purposes) with an RSA key and the **Client authentication** purpose. | `Azure application`                    |

With `Managed identity`, OIBus stores no secret: it uses the identity Azure gives to the machine running it, such as an Azure virtual
machine.

### Proxy {#proxy}

When the requests must go through a [proxy](../concepts/industrial-networks.mdx#proxy) to reach Azure Data Explorer, turn on **Use a proxy**.

| Setting                          | Description                                                                                                                                                                                                                                             | Example value                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **Use a proxy**                  | Send the requests through a proxy server. Default: disabled.                                                                                                                                                                                            | Enabled                         |
| **Proxy URL**                    | URL of the proxy, starting with `http://` or `https://`.                                                                                                                                                                                                | `http://proxy.example.com:8080` |
| **Username**                     | Username, if the proxy requires one.                                                                                                                                                                                                                    | `proxy_user`                    |
| **Password**                     | Password, if the proxy requires one.                                                                                                                                                                                                                    | `••••••••`                      |
| **Proxy certificate validation** | With an `https://` proxy. **Standard**: the certificate of the proxy is validated like a browser does. **Trusted certificate**: it is validated against a certificate of the certificate store. See [HTTPS proxy](../security/overview.md#https-proxy). | `Standard`                      |
| **Trusted certificate**          | With the **Trusted certificate** validation, the certificate OIBus trusts for the proxy. Import it from the selector.                                                                                                                                   | `Proxy CA`                      |

The proxy applies to the requests to the cluster and to Microsoft Entra ID, but not to the upload of the files to Azure Storage. If
these uploads must go through the proxy too, also set the `HTTPS_PROXY` environment variable of the machine. The uploads do not use the
**Proxy certificate validation**: the certificate of an `https://` proxy must then be issued by a public certification authority.

## Data to send {#data-to-send}

The connector sends files. A [transformer](./common-settings.md#transformers) prepares the data of each source:

| Data of the source                                                      | Transformer                                             | What is sent                                                              |
| ----------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------- |
| Record lists (OPC UA, Modbus, SQL databases, OIAnalytics setpoints...)  | [File](../data-flow/transformers.mdx#file-from-records) | A CSV or JSON file holding the records                                    |
| Files and JSON payloads (FTP, folder scanner, REST, MQTT, OIBus API...) | [File](../data-flow/transformers.mdx#file-from-file)    | The file as it is, renamed, compressed, or converted between CSV and JSON |

For another format, write a [custom transformer](../data-flow/transformers.mdx#custom-transformers). The data of a source without a transformer is
not sent.

### Data format {#important-notes}

The **Data format** of the connector must match the files its transformers write. Otherwise, OIBus sends the files, and the ingestion
fails on the Azure Data Explorer side.

| Files written by the transformer                                                                                | Data format      |
| --------------------------------------------------------------------------------------------------------------- | ---------------- |
| CSV. Turn off **First row as header** in the transformer: Azure Data Explorer would read the header as a row.   | `CSV`            |
| JSON, as the [File](../data-flow/transformers.mdx#file-from-records) transformer writes it: an array of objects | `Multiline JSON` |
| JSON with one object per line, from a file already in this format or a custom transformer                       | `JSON`           |

## Delay before the rows are visible {#ingestion-delay}

Azure Data Explorer loads the files in batches: the rows can be queried after up to about 5 minutes by default. The ingestion batching
policy of the table sets this delay. In OIBus, a file sent is a file accepted for ingestion.

## Connection test {#testing-the-connection}

The connection test reads the schema of the table (`.show table`). It checks the access to the cluster, the authentication and the
table. It ingests nothing, and does not check the access to the ingestion endpoint nor the data format.

## Errors and retries {#errors}

When OIBus cannot put a file in the queue, it keeps the file in its cache and sends it again until it succeeds: the network connection is
lost, the authentication fails (an expired certificate or client secret, for example), or the service is not available. The files collected
in the meantime wait in the cache. The logs of the connector tell why the last attempt failed.

An empty file, or one OIBus cannot read, is moved to the error folder after the **Number of retries** of the
[error settings](./common-settings.md#errors).

To see why files accepted by Azure Data Explorer do not appear in the table, run `.show ingestion failures` in the cluster.
