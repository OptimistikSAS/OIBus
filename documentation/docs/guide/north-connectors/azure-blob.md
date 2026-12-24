---
title: Azure Blob Storage™ North connector
sidebar_label: Azure Blob Storage™
description: Send files from OIBus to Azure Blob Storage or Azure Data Lake Storage, with an access key, a SAS token or Microsoft Entra ID.
keywords: [Azure Blob Storage, Azure Data Lake Storage, ADLS, SAS token, Microsoft Entra ID, object storage, file upload]
---

# Azure Blob Storage™ North connector

The Azure Blob Storage™ North connector of OIBus stores files in a container of **Azure Blob Storage** or **Azure Data Lake
Storage**. Use it to feed a data lake, to archive the data collected on site, or to give it to other Azure services, such as Azure
Functions, Logic Apps or Power BI.

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| Writes         | One blob per file, in a folder of a container                                                                       |
| Data accepted  | Files. Record lists are written in files by the [File](../data-flow/transformers.mdx#file-from-records) transformer |
| Network        | Outbound HTTPS, port `443`, directly or through a proxy                                                             |
| Platforms      | Windows, Linux, macOS                                                                                               |

:::concept[What is object storage?]
Object storage keeps files (the _blobs_) in _containers_, inside a storage account. In Blob Storage, folders are only a part of the
name of the blob, such as `factory/line1/values.csv`. Azure Data Lake Storage adds real folders and access rights on them, for
analytics tools. Applications read and write the files over HTTPS. It suits large volumes of files which are written once and read
later.
:::

## Prerequisites {#prerequisites}

- An existing storage account and container: OIBus does not create them.
- Credentials allowed to create and write files in the container, and to delete them for the connection test, which writes then
  deletes a file named `oibus-azure-test.txt`.

## Storage {#specific-settings}

| Setting                     | Description                                                                                            | Example value |
| --------------------------- | ------------------------------------------------------------------------------------------------------ | ------------- |
| **Azure Data Lake Storage** | Use the Data Lake Storage endpoint of the account rather than the Blob Storage one. Default: disabled. | Disabled      |
| **Use custom URL**          | Give the full URL of the storage rather than the name of an account. Default: disabled.                | Disabled      |

### Location {#connection-settings}

| Setting        | Description                                                                               | Example value                                    |
| -------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------ |
| **Account**    | Name of the storage account, without a custom URL.                                        | `mystorageaccount`                               |
| **Custom URL** | Full URL of the storage, with **Use custom URL**. It starts with `https://` or `http://`. | `https://mystorageaccount.blob.core.windows.net` |
| **Container**  | Name of the container.                                                                    | `oibus-data`                                     |
| **Path**       | Folder of the container where the files are stored.                                       | `factory/line1`                                  |

With a custom URL and an access key, OIBus finds the name of the account in the URL: at the start of its host
(`https://mystorageaccount.blob.core.windows.net`), or at the start of its path (`https://storage.example.com/mystorageaccount`).

Each file is stored in the **Path** folder under the name given by its transformer. A sub-folder in the name is kept, such as the ones
of the [Folder scanner](../south-connectors/folder-scanner.mdx) South connector. Both `/` and `\` separate sub-folders, on every
operating system. The `.` and `..` segments, a drive letter and a leading separator are removed, so a file never ends up outside
the folder.

### Authentication {#authentication}

| Setting                           | Description                                                                                | Example value                          |
| --------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------- |
| **Authentication**                | `Access key` (default), `SAS token`, `AAD - Application Active Directory` or `External`.   | `Access key`                           |
| **Access key**                    | Key of the storage account, with `Access key`.                                             | `••••••••`                             |
| **Shared Access Signature token** | Token giving limited rights for a limited time, with `SAS token`.                          | `sv=2021-06-08&...`                    |
| **Tenant ID**                     | Identifier of the Microsoft Entra ID (formerly Azure Active Directory) tenant, with `AAD`. | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` |
| **Client ID**                     | Identifier of the application, with `AAD`.                                                 | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` |
| **Client secret**                 | Secret of the application, with `AAD`.                                                     | `••••••••`                             |

With `External`, OIBus stores no secret. It takes the credentials from the environment of its process, with the Azure
`DefaultAzureCredential`: environment variables, managed identity, Azure CLI login...

### Certificate validation {#certificate-validation}

| Setting                                    | Description                                                                                                                                                                                                                                                                                                                                                                                         | Example value |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| **Storage certificate validation (https)** | **Standard** (default): the certificate of the storage is validated like a browser does, against the public certification authorities and the ones of the operating system. **Trusted certificate**: it is validated against a certificate of the [certificate store](../security/certificates.md#importing-a-trusted-certificate). See [Server identity](../security/overview.md#server-identity). | `Standard`    |
| **Trusted certificate**                    | With the **Trusted certificate** validation, the certification authority or the certificate of the storage OIBus trusts. Import it, or trust the certificate the storage presents from the connection test.                                                                                                                                                                                         | `My CA`       |

Use **Trusted certificate** for a storage whose certificate is issued by an internal certification authority, such as Azure Stack
Hub, Azurite, or a network where a proxy inspects the TLS connections. As long as the certificate does not validate, nothing is
sent, and the files stay in the cache.

The certificate of Microsoft Entra ID always goes through the standard validation.

:::warning
A custom URL starting with `http://` sends the credentials and the files without encryption. See
[Credentials sent in clear](../security/overview.md#credentials-sent-in-clear).
:::

## Proxy {#proxy-configuration}

When the requests must go through a [proxy](../concepts/industrial-networks.mdx#proxy) to reach the storage, turn on **Use a proxy**.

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

- Give OIBus the rights on this container only: prefer a SAS token or an application to the access key of the account.
- Note the expiry date of a SAS token or of a client secret, and replace it in time.
- Follow the size and the cost of the storage with Azure Monitor: OIBus never deletes the files it has sent.
