# OIAnalytics®

The **OIAnalytics® North Connector** sends files and values to the **OIAnalytics® SaaS application**, supporting both **JSON payloads** and **file-based data**.

OIAnalytics® can process:

- **JSON values payloads**: Values built by the OIAnalytics transformers from the records of South connectors (e.g., OPC UA®, Modbus, SQL).
- **Files**: Transmitted as-is (compressed or uncompressed). Supported formats include CSV, TXT, and XLSX.

OIAnalytics® includes **built-in file parsers**, eliminating the need for pre-processing. Parsing is configured directly in the SaaS application.

**Example Use Cases**:

- **Real-time Analytics**: Send JSON payloads for immediate processing.
- **Historical Data Storage**: Transmit files for archiving and analysis.
- **Integration**: Combine with OIAnalytics® dashboards, alerts, and analysis tools.

## Specific Settings {#specific-settings}

| Setting                          | Description                                                                                          | Example Value    |
| -------------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------- |
| **Use OIAnalytics registration** | Use connection settings from [OIAnalytics registration](../installation/oianalytics.mdx).            | Enabled/Disabled |
| **Timeout**                      | Duration (in seconds) before a connection failure is reported.                                       | `30`             |
| **Compress**                     | Compress data if not already compressed. Adds `.gz` extension to files and compresses JSON payloads. | Enabled/Disabled |

### Manual Configuration (if registration is not used) {#manual-configuration-if-registration-is-not-used}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                                                                            | Example Value                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| **URL**                           | URL of the OIAnalytics® SaaS application.                                                                                                                                                                                                                                                                                                                                                                                                              | `https://optimistik.oianalytics.com` |
| **Server certificate validation** | **Standard**: the certificate of OIAnalytics is validated like a browser does, against the public certification authorities. **Trusted certificate**: it is validated against a certificate of the OIBus [certificate store](../engine/certificates.md#importing-a-trusted-certificate): a certification authority, against which the certificate and the host name are validated, or the certificate of OIAnalytics itself, which must match exactly. | Standard                             |
| **Trusted certificate**           | With **Trusted certificate** validation, the certificate OIBus trusts. Import an internal certification authority or a self-signed certificate from the selector.                                                                                                                                                                                                                                                                                      | `My CA`                              |

#### Authentication {#authentication}

| Setting            | Description                                                                        | Example Value                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| **Authentication** | Authentication method.                                                             | `Access key/Secret`, `Azure Active Directory with client secret`, `Azure Active Directory with certificate` |
| **Access key**     | Access key. Required for Access key/Secret.                                        | `my-access-key`                                                                                             |
| **Secret**         | Secret key. Required for Access key/Secret.                                        | `••••••••`                                                                                                  |
| **Tenant ID**      | Azure AD tenant ID. Required for AAD methods.                                      | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`                                                                      |
| **Client ID**      | Application (client) ID. Required for AAD methods.                                 | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`                                                                      |
| **Client secret**  | Application client secret. Required for Azure Active Directory with client secret. | `••••••••`                                                                                                  |
| **Certificate**    | Application certificate. Required for Azure Active Directory with certificate.     | (selected from list)                                                                                        |
| **Scope**          | OAuth2 scope. Required for AAD methods.                                            | `https://example.com/.default`                                                                              |

#### Proxy Configuration {#proxy-configuration}

If your network infrastructure requires requests to pass through a proxy server to reach OIAnalytics®, enable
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

## Connecting OIBus to OIAnalytics® {#connecting-oibus-to-oianalytics}

### Recommended Approach: OIAnalytics Registration {#recommended-approach-oianalytics-registration}

1. **Register OIBus** on OIAnalytics® for seamless integration and secure communication.
2. Enable **Use OIAnalytics registration** in the North connector settings.
   - This eliminates the need to manually transfer API keys, enhancing security.

:::tip OIBus Registration in OIAnalytics®
For the complete registration procedure, refer to the [OIAnalytics registration guide](../installation/oianalytics.mdx).
:::

### Alternative Approach: API Key Authentication {#alternative-approach-api-key-authentication}

If you choose not to register OIBus on OIAnalytics®, obtain an API key:

1. In OIAnalytics®, navigate to **Configuration → Users**.
2. Select the user and click the **key icon** to generate an API key.
3. Copy and securely store both the **API key** and its associated password.
4. Enter the API key and secret key in OIBus.

![Generating an OIAnalytics API Key](@site/static/img/guide/north/oianalytics/oia-api-key-gen.png)

:::danger Password Retrieval
The password is **only displayed once** during API key generation. If lost, you must generate a new API key.
:::

:::tip API User Management

- Create a **dedicated API user** in OIAnalytics® with exclusive API access.
- Assign a **unique API key** to each OIBus instance for easier management and security.

:::

## Data Format {#data-format}

- Records are sent as **JSON payloads** to OIAnalytics® through the
  [OIAnalytics transformer](../engine/transformers.mdx#oianalytics-payload), which reads their point ID,
  timestamp and value columns. Without transformer, record lists are not sent to OIAnalytics®.
- OIAnalytics® directly references external data in the `pointId` field (no file parser needed).
