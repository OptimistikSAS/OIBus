---
title: Amazon S3™ North connector
sidebar_label: Amazon S3™
description: Send files from OIBus to an Amazon S3 bucket, to feed a data lake or archive industrial data, with access keys and an optional proxy.
keywords: [Amazon S3, AWS, S3 bucket, data lake, object storage, file upload, IAM]
---

# Amazon S3™ North connector

The Amazon S3™ North connector of OIBus stores files in a bucket of **Amazon S3** (Simple Storage Service). Use it to feed a data
lake, to archive the data collected on site, or to give it to other AWS services, such as Athena, Redshift or Glue.

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| Writes         | One object per file, in a folder of a bucket                                                                        |
| Data accepted  | Files. Record lists are written in files by the [File](../data-flow/transformers.mdx#file-from-records) transformer |
| Network        | Outbound HTTPS, port `443`, directly or through a proxy                                                             |
| Platforms      | Windows, Linux, macOS                                                                                               |

:::concept[What is object storage?]
Object storage keeps files (the _objects_) in containers called _buckets_. There are no real folders: an object has a name, such as
`oibus/data/values.csv`, and the part before the last `/` is shown as a folder. Applications read and write the objects over
HTTPS, from anywhere, with access keys. It suits large volumes of files which are written once and read later.
:::

## Prerequisites {#prerequisites}

- An existing bucket: OIBus does not create it.
- An access key of an IAM user allowed to write in the bucket (`s3:PutObject`), and to list it (`s3:ListBucket`) for the connection
  test.

## Connection settings {#specific-settings}

| Setting        | Description                                      | Example value          |
| -------------- | ------------------------------------------------ | ---------------------- |
| **Bucket**     | Name of the bucket.                              | `my-oibus-bucket`      |
| **Region**     | AWS region of the bucket. Default: `eu-west-3`.  | `eu-west-3`            |
| **Folder**     | Folder of the bucket where the files are stored. | `oibus/data`           |
| **Access key** | Identifier of the access key.                    | `AKIAIOSFODNN7EXAMPLE` |
| **Secret key** | Secret of the access key.                        | `••••••••`             |

Each file is stored in this folder under the name given by its transformer. A sub-folder in the name is kept, such as the ones
of the [Folder scanner](../south-connectors/folder-scanner.mdx) South connector. Both `/` and `\` separate sub-folders, on every
operating system. The `.` and `..` segments, a drive letter and a leading separator are removed, so a file never ends up outside
the folder.

## Proxy {#proxy-configuration}

When the requests must go through a [proxy](../concepts/industrial-networks.mdx#proxy) to reach Amazon S3, turn on **Use a proxy**.

| Setting                          | Description                                                                                                                                                                                                                                             | Example value                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **Use a proxy**                  | Send the requests through a proxy server. Default: disabled.                                                                                                                                                                                            | Enabled                         |
| **Proxy URL**                    | URL of the proxy, starting with `http://` or `https://`.                                                                                                                                                                                                | `http://proxy.example.com:8080` |
| **Username**                     | Username, if the proxy requires one.                                                                                                                                                                                                                    | `proxy_user`                    |
| **Password**                     | Password, if the proxy requires one.                                                                                                                                                                                                                    | `••••••••`                      |
| **Proxy certificate validation** | With an `https://` proxy. **Standard**: the certificate of the proxy is validated like a browser does. **Trusted certificate**: it is validated against a certificate of the certificate store. See [HTTPS proxy](../security/overview.md#https-proxy). | `Standard`                      |
| **Trusted certificate**          | With the **Trusted certificate** validation, the certificate OIBus trusts for the proxy. Import it from the selector.                                                                                                                                   | `Proxy CA`                      |

## Data to send {#data-to-send}

The connector sends files. A [transformer](./common-settings.md#transformers) prepares the data of each source:

| Data of the source                                                      | Transformer                                             | What is sent                                                              |
| ----------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------- |
| Record lists (OPC UA, Modbus, SQL databases, OIAnalytics setpoints...)  | [File](../data-flow/transformers.mdx#file-from-records) | A CSV or JSON file holding the records                                    |
| Files and JSON payloads (FTP, folder scanner, REST, MQTT, OIBus API...) | [File](../data-flow/transformers.mdx#file-from-file)    | The file as it is, renamed, compressed, or converted between CSV and JSON |

For another format, write a [custom transformer](../data-flow/transformers.mdx#custom-transformers). The data of a source without a transformer is
not sent.

## Errors and retries {#errors}

Every failure counts as an attempt, including a lost network connection: after the **Number of retries** of the
[error settings](./common-settings.md#errors), the file is moved to the error folder. If the connection is not reliable, raise
the number of retries or the delay between them. Once the cause is fixed, retry the files from the cache explorer.

## Best practices {#best-practices}

- Give the access key the rights on this bucket only.
- Follow the size and the cost of the storage in the AWS console: OIBus never deletes the files it has sent.
