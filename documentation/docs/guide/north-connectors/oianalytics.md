---
title: OIAnalytics® North connector
sidebar_label: OIAnalytics®
description: Send the values and the files collected by OIBus to OIAnalytics, with the OIAnalytics registration or an API key, directly or through a proxy.
keywords: [OIAnalytics, industrial analytics, time values, file upload, API key, OIAnalytics registration]
---

# OIAnalytics® North connector

The OIAnalytics® North connector of OIBus sends time values and files to **OIAnalytics®**, the industrial data analysis application of
Optimistik. When OIBus is registered in OIAnalytics, the connector needs no other credentials.

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------- |
| Writes         | Time values (JSON) and files                                                                             |
| Data accepted  | Values prepared by the **OIAnalytics payload** transformers, and files. See [Data to send](#data-format) |
| Network        | Outbound HTTPS, port `443`, directly or through a proxy                                                  |
| Platforms      | Windows, Linux, macOS                                                                                    |

## Connect OIBus to OIAnalytics {#connecting-oibus-to-oianalytics}

### With the registration (recommended) {#recommended-approach-oianalytics-registration}

1. Register OIBus in OIAnalytics: see [OIAnalytics registration](../administration/oianalytics-registration.mdx#registration-process).
2. Turn on **Use OIAnalytics registration** in the connector.

There is no API key to create, copy or renew.

### With an API key {#alternative-approach-api-key-authentication}

1. In OIAnalytics, open **Configuration → Users**.
2. Select the user, and click the **key icon** to generate an API key.
3. Copy the API key and its password. The password is **displayed only once**: if it is lost, generate another key.
4. In OIBus, turn off **Use OIAnalytics registration**, and enter them as the **Access key** and the **Secret** of the connector.

![Generation of an API key in the user settings of OIAnalytics](@site/images/guide/north/oianalytics/oia-api-key-gen.png)

:::tip
Create a user dedicated to the API in OIAnalytics, and one API key for each OIBus. A key can then be revoked without stopping the others.
:::

## Connection settings {#specific-settings}

| Setting                          | Description                                                                                                                                                                   | Example value |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| **Use OIAnalytics registration** | Use the address, the credentials and the proxy of the [registration](../administration/oianalytics-registration.mdx#using-the-registration-in-connectors). Default: enabled.  | Enabled       |
| **Timeout**                      | Time, in seconds, given to OIAnalytics to answer. Default: `30`.                                                                                                              | `30`          |
| **Compress**                     | Compress the values and the files before they are sent. `.gz` is added to the name of the files. The files already ending with `.gz` are sent as they are. Default: disabled. | Enabled       |

### Without the registration {#manual-configuration-if-registration-is-not-used}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                         | Example value                          |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| **URL**                           | URL of OIAnalytics.                                                                                                                                                                                                                                                                                                                                                                                 | `https://instance_name.oianalytics.fr` |
| **Server certificate validation** | **Standard** (default): the certificate of OIAnalytics is validated like a browser does, against the public certification authorities and the ones of the operating system. **Trusted certificate**: it is validated against a certificate of the [certificate store](../security/certificates.md#importing-a-trusted-certificate). See [Server identity](../security/overview.md#server-identity). | `Standard`                             |
| **Trusted certificate**           | With the **Trusted certificate** validation, the certification authority or the certificate of OIAnalytics OIBus trusts.                                                                                                                                                                                                                                                                            | `My CA`                                |

#### Authentication {#authentication}

| Setting            | Description                                                                                                                                                                                | Example value                          |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| **Authentication** | `Access key/Secret` (default), `Azure Active Directory with client secret` or `Azure Active Directory with certificate`.                                                                   | `Access key/Secret`                    |
| **Access key**     | API key, with `Access key/Secret`.                                                                                                                                                         | `my-access-key`                        |
| **Secret**         | Password of the API key.                                                                                                                                                                   | `••••••••`                             |
| **Tenant ID**      | Identifier of the Microsoft Entra ID (formerly Azure Active Directory) tenant.                                                                                                             | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` |
| **Client ID**      | Identifier of the application.                                                                                                                                                             | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx` |
| **Client secret**  | Secret of the application, with a client secret.                                                                                                                                           | `••••••••`                             |
| **Certificate**    | Certificate of the application, with a certificate. Select one of the [certificate store](../security/certificates.md#purposes) with an RSA key and the **Client authentication** purpose. | `Azure application`                    |
| **Scope**          | OAuth 2.0 scope requested for the application.                                                                                                                                             | `https://example.com/.default`         |

#### Proxy {#proxy-configuration}

When the requests must go through a [proxy](../concepts/industrial-networks.mdx#proxy) to reach OIAnalytics, turn on **Use a proxy**.

| Setting                          | Description                                                                                                                                                                                                                                             | Example value                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **Use a proxy**                  | Send the requests through a proxy server. Default: disabled.                                                                                                                                                                                            | Enabled                         |
| **Proxy URL**                    | URL of the proxy, starting with `http://` or `https://`.                                                                                                                                                                                                | `http://proxy.example.com:8080` |
| **Username**                     | Username, if the proxy requires one.                                                                                                                                                                                                                    | `proxy_user`                    |
| **Password**                     | Password, if the proxy requires one.                                                                                                                                                                                                                    | `••••••••`                      |
| **Proxy certificate validation** | With an `https://` proxy. **Standard**: the certificate of the proxy is validated like a browser does. **Trusted certificate**: it is validated against a certificate of the certificate store. See [HTTPS proxy](../security/overview.md#https-proxy). | `Standard`                      |
| **Trusted certificate**          | With the **Trusted certificate** validation, the certificate OIBus trusts for the proxy. Import it from the selector.                                                                                                                                   | `Proxy CA`                      |

## Data to send {#data-format}

A [transformer](./common-settings.md#transformers) prepares the data of each source:

| Data of the source                                                     | Transformer                                                                        | What is sent                                                       |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Record lists (OPC UA, Modbus, SQL databases, OIAnalytics setpoints...) | [OIAnalytics payload](../data-flow/transformers.mdx#oianalytics-payload)           | Time values, from the point ID, timestamp and value of the records |
| Rows of a CSV or JSON file, MQTT and REST payloads                     | [OIAnalytics payload](../data-flow/transformers.mdx#oianalytics-payload-from-file) | Time values, from the columns you choose                           |
| Any file                                                               | [File](../data-flow/transformers.mdx#file-from-file)                               | The file, read by a file parser set up in OIAnalytics              |
| Record lists, to be read by a file parser                              | [File](../data-flow/transformers.mdx#file-from-records)                            | A CSV or JSON file holding the records                             |

- For time values, the `pointId` is the external reference of the data in OIAnalytics: no file parser is needed.
- OIAnalytics reads CSV, TXT and XLSX files, compressed or not.
- The data of a source without a transformer is not sent.

## Errors and retries {#errors}

- As long as OIAnalytics cannot be reached, refuses the credentials or is overloaded (status codes `401`, `403`, `404`, `407`, `408`, `429`,
  `500`, `502`, `503`, `504` and `511`), the content stays in the cache and is sent again.
- With any other error code, such as `400`, the content is sent again as many times as set in the [error settings](./common-settings.md#errors),
  then moved to the error folder. The answer of OIAnalytics is in the logs.
