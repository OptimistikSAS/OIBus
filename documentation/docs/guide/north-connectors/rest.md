---
title: REST API North connector
sidebar_label: REST API
description: Send the data collected by OIBus to any HTTP REST API, as a JSON body or a file upload, with a password, a bearer token or an API key.
keywords: [REST API, HTTP POST, webhook, JSON payload, file upload, bearer token, API key]
---

# REST API North connector

The REST API North connector of OIBus sends files to an **HTTP REST API**, one request per file. Use it to push data to the API of an
internal application, to a cloud platform or to a webhook.

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| Writes         | One HTTP request (`POST`, `PUT` or `PATCH`) per file                                                                |
| Data accepted  | Files. Record lists are written in files by the [File](../data-flow/transformers.mdx#file-from-records) transformer |
| Network        | Outbound HTTP or HTTPS, usually port `443`, directly or through a proxy                                             |
| Platforms      | Windows, Linux, macOS                                                                                               |

:::concept[What is a REST API?]
A REST API is the way an application lets other programs use it over HTTP, the protocol of the web. A program sends a _request_ to an
address, with a _method_ such as `POST` (add data) or `GET` (read data), and often a JSON document. The server answers with a status code:
`2xx` means success, `4xx` a problem in the request, `5xx` a problem in the server.
:::

## Request {#specific-settings}

### Server and endpoint {#connection-configuration}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                                    | Example value             |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| **Host**                          | URL of the server, starting with `https://` or `http://`.                                                                                                                                                                                                                                                                                                                                                      | `https://api.example.com` |
| **Server certificate validation** | With HTTPS. **Standard** (default): the certificate of the server is validated like a browser does, against the public certification authorities and the ones of the operating system. **Trusted certificate**: it is validated against a certificate of the [certificate store](../security/certificates.md#importing-a-trusted-certificate). See [Server identity](../security/overview.md#server-identity). | `Standard`                |
| **Trusted certificate**           | With the **Trusted certificate** validation, the certification authority or the certificate of the server OIBus trusts. Import it, or trust the certificate the server presents from the connection test.                                                                                                                                                                                                      | `My CA`                   |
| **Method**                        | HTTP method: `POST` (default), `PUT` or `PATCH`.                                                                                                                                                                                                                                                                                                                                                               | `POST`                    |
| **Endpoint**                      | Path of the request on the host.                                                                                                                                                                                                                                                                                                                                                                               | `/api/data`               |
| **Request timeout**               | Time, in seconds, given to the server to answer. Default: `30`.                                                                                                                                                                                                                                                                                                                                                | `30`                      |
| **Send payload as**               | `Body` (default): the content of the file is the body of the request. `File`: the file is attached to a `multipart/form-data` request, in the field `file`, as a web form does.                                                                                                                                                                                                                                | `Body`                    |
| **Expected success code**         | Status code the server answers when it accepts the file. Default: `200`. Any `2xx` code is a success as well.                                                                                                                                                                                                                                                                                                  | `200`                     |

With `Body`, the `Content-Type` header follows the extension of the file: `.json`, `.xml`, `.txt` or `.csv`. For another one, set it in the
[headers](#headers).

### Authentication {#authentication}

| Setting          | Description                                                                                                                    | Example value  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------- |
| **Type**         | `None`, `Basic (username/password)`, `Bearer token` or `API key`.                                                              | `Bearer token` |
| **Username**     | User, with `Basic`.                                                                                                            | `api_user`     |
| **Password**     | Password of this user.                                                                                                         | `••••••••`     |
| **Bearer token** | Token sent in the `Authorization: Bearer` header.                                                                              | `••••••••`     |
| **API key**      | Name of the header or of the query parameter holding the key.                                                                  | `X-API-Key`    |
| **API value**    | Value of the key.                                                                                                              | `••••••••`     |
| **Add to**       | Where the key is sent: `Header` (default) or `Query parameters`. Prefer the header: many servers write the URLs in their logs. | `Header`       |

:::warning
With an `http://` host, the credentials and the data cross the network in clear. Prefer `https://`. See [Credentials sent in clear](../security/overview.md#credentials-sent-in-clear).
:::

### Proxy {#proxy-configuration}

When the requests must go through a [proxy](../concepts/industrial-networks.mdx#proxy) to reach the API, turn on **Use a proxy**.

| Setting                          | Description                                                                                                                                                                                                                                             | Example value                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **Use a proxy**                  | Send the requests through a proxy server. Default: disabled.                                                                                                                                                                                            | Enabled                         |
| **Proxy URL**                    | URL of the proxy, starting with `http://` or `https://`.                                                                                                                                                                                                | `http://proxy.example.com:8080` |
| **Username**                     | Username, if the proxy requires one.                                                                                                                                                                                                                    | `proxy_user`                    |
| **Password**                     | Password, if the proxy requires one.                                                                                                                                                                                                                    | `••••••••`                      |
| **Proxy certificate validation** | With an `https://` proxy. **Standard**: the certificate of the proxy is validated like a browser does. **Trusted certificate**: it is validated against a certificate of the certificate store. See [HTTPS proxy](../security/overview.md#https-proxy). | `Standard`                      |
| **Trusted certificate**          | With the **Trusted certificate** validation, the certificate OIBus trusts for the proxy. Import it from the selector.                                                                                                                                   | `Proxy CA`                      |

### Query parameters {#query-parameters}

These parameters are added to the URL of every request.

| Setting   | Description             | Example value |
| --------- | ----------------------- | ------------- |
| **Key**   | Name of the parameter.  | `source`      |
| **Value** | Value of the parameter. | `oibus`       |

### Headers {#headers}

These headers are added to every request. The ones of the authentication take precedence over a header with the same name.

| Setting                  | Description          | Example value     |
| ------------------------ | -------------------- | ----------------- |
| **HTTP header key name** | Name of the header.  | `X-Custom-Header` |
| **HTTP header value**    | Value of the header. | `my-value`        |

## Data to send {#data-to-send}

The connector sends files. A [transformer](./common-settings.md#transformers) prepares the data of each source:

| Data of the source                                                      | Transformer                                             | What is sent                                                              |
| ----------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------- |
| Record lists (OPC UA, Modbus, SQL databases, OIAnalytics setpoints...)  | [File](../data-flow/transformers.mdx#file-from-records) | A CSV or JSON file holding the records                                    |
| Files and JSON payloads (FTP, folder scanner, REST, MQTT, OIBus API...) | [File](../data-flow/transformers.mdx#file-from-file)    | The file as it is, renamed, compressed, or converted between CSV and JSON |

For another format, write a [custom transformer](../data-flow/transformers.mdx#custom-transformers). The data of a source without a transformer is
not sent.

To send values as JSON, select the JSON format in the [File](../data-flow/transformers.mdx#file-from-records) transformer, and keep `Body`.

## Connection test {#connection-test}

These settings define the request the connection test sends.

| Setting                   | Description                                                                            | Example value |
| ------------------------- | -------------------------------------------------------------------------------------- | ------------- |
| **Method**                | HTTP method of the test: `GET` (default), `POST` or `PUT`.                             | `GET`         |
| **Test Endpoint**         | Path of the test on the host. Default: `/`.                                            | `/health`     |
| **Body**                  | JSON body of the test, with `POST` or `PUT`.                                           | `{}`          |
| **Expected success code** | Status code the server must answer. The test fails with any other one. Default: `200`. | `200`         |

The test uses the host, the authentication and the proxy of the connector, but neither its query parameters nor its headers.

## Errors and retries {#errors}

- As long as the server cannot be reached, refuses the credentials, does not know the endpoint or is overloaded (status codes `401`, `403`,
  `404`, `407`, `408`, `429`, `500`, `502`, `503`, `504` and `511`), the file stays in the cache and is sent again.
- With any other error code, such as `400`, the file is sent again as many times as set in the [error settings](./common-settings.md#errors),
  then moved to the error folder. The answer of the server is in the logs.
