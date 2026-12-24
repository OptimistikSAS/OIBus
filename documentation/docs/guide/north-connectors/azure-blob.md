# Azure Blob Storage™

The **Azure Blob Storage™ North Connector** allows you to store files in **Microsoft Azure Blob Storage™** or **Azure
Data Lake Storage**. This connector is ideal for cloud storage, data lakes, or integration with Azure services.

**Example Use Cases**:

- **Cloud Data Storage**: Store large volumes of unstructured data cost-effectively.
- **Backup and Archiving**: Securely archive OIBus data in Azure Blob Storage.
- **Azure Ecosystem Integration**: Use stored data with Azure services like Azure Functions, Logic Apps, or Power BI.

## Specific Settings {#specific-settings}

Configure the following parameters to connect to your Azure Blob Storage:

| Setting                     | Description                                                                       | Example Value    |
| --------------------------- | --------------------------------------------------------------------------------- | ---------------- |
| **Azure Data Lake Storage** | Enable to use **Azure Data Lake Storage** instead of standard Azure Blob Storage. | Enabled/Disabled |
| **Use custom URL**          | Use a custom endpoint URL instead of the account-based standard URL.              | Enabled/Disabled |

### Connection Settings {#connection-settings}

| Setting        | Description                                                                        | Example Value                                    |
| -------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------ |
| **Account**    | Azure storage account name. Used when **Use custom URL** is disabled.              | `mystorageaccount`                               |
| **Custom URL** | Full endpoint URL of the storage service. Used when **Use custom URL** is enabled. | `https://mystorageaccount.blob.core.windows.net` |
| **Container**  | Azure Blob container where files will be stored.                                   | `oibus-data`                                     |
| **Path**       | Folder path within the container where files should be stored.                     | `factory/line1`                                  |

Each file is stored in this folder under its name in the cache, sub-folders included (such as those the Folder Scanner
South keeps), separated by `/`: a `\` in a name separates sub-folders too, on Windows as on Linux. The `.` and `..`
segments, a drive letter and a leading `/` or `\` are removed from the name when the content is cached, so a file never
ends up outside the folder.

With a custom URL and an access key, OIBus takes the name of the account from the URL: its host
(`https://mystorageaccount.blob.core.windows.net`) or the first part of its path (`https://storage.example.com/mystorageaccount`).

### Authentication {#authentication}

| Setting            | Description                                                                                   | Example Value                                                               |
| ------------------ | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| **Authentication** | Authentication method.                                                                        | `Access key`, `SAS token`, `AAD - Application Active Directory`, `External` |
| **Access key**     | Account access key. Required for Access key authentication.                                   | `••••••••`                                                                  |
| **SAS token**      | Shared Access Signature token for time-limited access. Required for SAS token authentication. | `sv=2021-06-08&...`                                                         |
| **Tenant ID**      | Azure Active Directory tenant ID. Required for AAD authentication.                            | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`                                      |
| **Client ID**      | Application (client) ID. Required for AAD authentication.                                     | `xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`                                      |
| **Client secret**  | Application client secret. Required for AAD authentication.                                   | `••••••••`                                                                  |

With **External** authentication, OIBus uses the Azure `DefaultAzureCredential`: the credentials are taken from the
environment of the OIBus process (environment variables, managed identity, Azure CLI login, …), so no secret is stored
in OIBus.

### Certificate Validation {#certificate-validation}

OIBus validates the certificate of the storage endpoint (the custom URL when it starts with `https://`, or the URL of the
account on Azure) with the **Storage certificate validation**:

- **Standard**: the certificate is validated like a browser does, against the public certification authorities.
- **Trusted certificate**: the certificate must be issued by the **Trusted certificate** of the
  [certificate store](../engine/certificates.md#importing-a-trusted-certificate) selected (an internal certification
  authority, such as the one of an Azure Stack Hub, Azurite or a TLS inspection proxy), or be that certificate itself.

A certificate revoked in the store is refused whatever the validation. When the certificate of the storage endpoint does
not validate, the connector sends nothing and keeps the certificate presented for review: the connection test shows it,
to compare it with the certificate of the storage endpoint and trust it. A custom URL starting with `http://` sends the
credentials and the files without TLS.

The credentials of the **AAD** and **External** authentications are requested from Microsoft Entra ID, whose
certificate is always validated with the standard validation.

### Proxy Configuration {#proxy-configuration}

If your network infrastructure requires requests to pass through a proxy server to reach Azure Blob Storage, enable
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

## Best Practices {#best-practices}

- **Monitoring**: Use Azure Monitor to track storage usage, performance, and costs.
