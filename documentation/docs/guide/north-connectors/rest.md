# REST API

The **REST API North Connector** enables OIBus to **send data to any HTTP REST endpoint**, making it ideal for
integrating with custom APIs, webhooks, and cloud services that accept JSON payloads or file uploads.

OIBus can transmit:

- **Record lists**: Converted into a JSON file by the [File transformer](../engine/transformers.mdx#file-from-records), then
  sent as a JSON body or a JSON file via FormData.
- **Files**: Forwarded as-is (compressed or uncompressed) via FormData.

**Example Use Cases**:

- **Custom API Integration**: Push OIBus data directly to an internal or third-party REST API.
- **Webhook Delivery**: Trigger external systems with event-driven HTTP calls.
- **Cloud Ingestion**: Forward data to cloud platforms that expose an HTTP ingest endpoint.

## Specific Settings {#specific-settings}

### Connection Configuration {#connection-configuration}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                                                                   | Example Value             |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| **Host**                          | Base URL of the REST API server. Must start with `http://` or `https://`.                                                                                                                                                                                                                                                                                                                                                                     | `https://api.example.com` |
| **Server certificate validation** | **Standard**: the server certificate is validated like a browser does, against the public certification authorities. **Trusted certificate**: it is validated against a certificate of the OIBus [certificate store](../engine/certificates.md#importing-a-trusted-certificate): a certification authority, against which the certificate and the host name are validated, or the certificate of the server itself, which must match exactly. | Standard                  |
| **Trusted certificate**           | With **Trusted certificate** validation, the certificate OIBus trusts. Import an internal certification authority or a self-signed server certificate from the selector, or trust the certificate the server presents from the connection test.                                                                                                                                                                                               | `My CA`                   |
| **Method**                        | HTTP method used when sending data.                                                                                                                                                                                                                                                                                                                                                                                                           | `POST`, `PUT`, `PATCH`    |
| **Endpoint**                      | Path appended to the host to form the full request URL.                                                                                                                                                                                                                                                                                                                                                                                       | `/api/data`               |
| **Request timeout**               | Maximum time (in seconds) to wait for a response before the request is considered failed.                                                                                                                                                                                                                                                                                                                                                     | `30`                      |
| **Send payload as**               | How the payload is sent: as a raw **Body** or as a **File (FormData)** multipart attachment.                                                                                                                                                                                                                                                                                                                                                  | `Body`                    |
| **Expected success code**         | HTTP status code that indicates a successful transmission. Any other `2xx` code is a success as well.                                                                                                                                                                                                                                                                                                                                         | `200`                     |

:::tip Send payload as

- **Body**: The payload (JSON or file content) is sent directly as the request body. OIBus sets the `Content-Type`
  header automatically based on the file extension (`.json`, `.xml`, `.txt`, `.csv`).
- **File (FormData)**: The payload is attached as a file in a `multipart/form-data` request. Use this when the API
  expects a file upload rather than a raw body.
  :::

### Authentication {#authentication}

| Setting          | Description                                                                                                                                    | Example Value                                                  |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **Type**         | Authentication method.                                                                                                                         | `None`, `Basic (username/password)`, `Bearer token`, `API key` |
| **Username**     | Username. Required for Basic authentication.                                                                                                   | `api_user`                                                     |
| **Password**     | Password used with Basic authentication (leave blank when editing to keep the existing password).                                              | `••••••••`                                                     |
| **Bearer token** | Token sent in the `Authorization: Bearer` header, used with Bearer token authentication (leave blank when editing to keep the existing token). | `••••••••`                                                     |
| **API key**      | Name of the API key parameter. Required for API key authentication.                                                                            | `X-API-Key`                                                    |
| **API value**    | Value of the API key, used with API key authentication (leave blank when editing to keep the existing value).                                  | `••••••••`                                                     |
| **Add to**       | Where to attach the API key: `Header` or `Query parameters`. Required for API key.                                                             | `Header`                                                       |

:::caution Credentials in clear
On an `http://` host, the credentials, the token or the API key cross the network in clear: use an `https://` host,
unless the network between OIBus and the server is trusted. OIBus warns about it, without refusing the settings (see
[credentials sent in clear](../advanced/oibus-security.md#credentials-sent-in-clear)).
:::

### Proxy Configuration {#proxy-configuration}

If your network infrastructure requires requests to pass through a proxy server to reach the target REST API, enable
**Use a proxy** and configure the proxy below. With an `https://` proxy, OIBus connects to the proxy itself with TLS
and validates its certificate: see [HTTPS Proxy](../advanced/oibus-security.md#https-proxy).

| Setting                          | Description                                                                                                                                                                                                                                                                                                           | Example Value                   |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **Use a proxy**                  | Route the requests through a proxy server.                                                                                                                                                                                                                                                                            | Enabled/Disabled                |
| **Proxy URL**                    | URL of the proxy server, starting with `http://` or `https://`. Required when **Use a proxy** is enabled.                                                                                                                                                                                                             | `http://proxy.example.com:8080` |
| **Username**                     | Username for proxy authentication (if required).                                                                                                                                                                                                                                                                      | `proxy_user`                    |
| **Password**                     | Password for proxy authentication (if required).                                                                                                                                                                                                                                                                      | `••••••••`                      |
| **Proxy certificate validation** | With an `https://` proxy only. **Standard**: the certificate of the proxy is validated like a browser does, against the public certification authorities. **Trusted certificate**: it is validated against a certificate of the OIBus [certificate store](../engine/certificates.md#importing-a-trusted-certificate). | Standard                        |
| **Trusted certificate** (proxy)  | With **Trusted certificate** proxy validation, the certificate OIBus trusts for the proxy. Import an internal certification authority or a self-signed certificate from the selector.                                                                                                                                 | `Proxy CA`                      |

### Query Parameters {#query-parameters}

Add static query parameters appended to every request URL. Each entry has a **Key** and a **Value**.

| Field     | Description            | Example Value |
| --------- | ---------------------- | ------------- |
| **Key**   | Query parameter name.  | `source`      |
| **Value** | Query parameter value. | `oibus`       |

### Headers {#headers}

Add custom HTTP headers sent with every request. Each entry has a key name and a value.

| Field                    | Description        | Example Value     |
| ------------------------ | ------------------ | ----------------- |
| **HTTP header key name** | HTTP header name.  | `X-Custom-Header` |
| **HTTP header value**    | HTTP header value. | `my-value`        |

:::info Authentication headers
Headers set in the **Headers** section are merged with any headers generated by the authentication configuration.
Authentication headers (e.g., `Authorization`) take precedence if the same header name is defined in both places.
:::

## Connection Test {#connection-test}

Use the **Connection Test** section to verify connectivity before OIBus starts sending real data.

| Setting                   | Description                                                                          | Example Value |
| ------------------------- | ------------------------------------------------------------------------------------ | ------------- |
| **Method**                | HTTP method used for the test request.                                               | `GET`         |
| **Test Endpoint**         | Path used for the test request (appended to the configured **Host**).                | `/health`     |
| **Body**                  | JSON body sent with the test request. Only available when method is `POST` or `PUT`. | `{}`          |
| **Expected success code** | HTTP status code that indicates a successful test response.                          | `200`         |

The test uses the same host, authentication, and proxy settings as the live configuration. It does **not** reuse the
configured query parameters or headers — those are only sent with real data.
