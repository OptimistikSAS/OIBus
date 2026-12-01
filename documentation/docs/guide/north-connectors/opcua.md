# OPC UA®

The **OPC UA® North Connector** enables OIBus to **write data to OPC UA servers**, allowing seamless integration with
industrial systems, PLCs, and other OPC UA-compatible devices. Unlike
the [OPC UA South Connector](../south-connectors/opcua.mdx) which reads data from OPC UA servers, this North connector
**sends data** from OIBus to OPC UA servers.

**Example Use Cases**

- **Process Control**: Write setpoints to PLCs
- **Configuration Management**: Update device parameters from centralized systems

## Specific Settings {#specific-settings}

### Connection Configuration {#connection-configuration}

| Setting                | Description                                                                                                 | Example Value              |
| ---------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------- |
| **URL**                | URL of the OPC UA server.                                                                                   | `opc.tcp://localhost:4840` |
| **Keep session alive** | Ping the server regularly so that it does not delete the session while it is idle. Enabled by default.      | Enabled/Disabled           |
| **Connection timeout** | Maximum time in milliseconds to connect to the server: TCP connection, secure channel and session creation. | `15000`                    |
| **Write timeout**      | Maximum time in milliseconds to wait for the response of a read or write request.                           | `15000`                    |
| **Retry interval**     | Delay between retries (in milliseconds). Default: `10000`.                                                  | `10000`                    |

### Security Settings {#security-settings}

| Setting                        | Description                                                                                                                                                                                                                                                                                                           | Example Value                                       |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| **Security Mode**              | Security mode for the connection.                                                                                                                                                                                                                                                                                     | `None`, `Sign`, `Sign and encrypt`                  |
| **Security Policy**            | Security policy for the connection. Only shown when **Security Mode** is `Sign` or `Sign and encrypt` — not used when Security Mode is `None`. See note below for full list.                                                                                                                                          | `None`, `Basic256-SHA256`, `AES128-SHA256-RSA-OAEP` |
| **Certificate**                | Certificate of OIBus presented to the server, selected from the [certificate store](../engine/certificates.md). Only shown, and required, when **Security Mode** is `Sign` or `Sign and encrypt`. The server must trust it: see [Communication Certificate](../south-connectors/opcua.mdx#communication-certificate). | `OIBus OPC UA`                                      |
| **Trusted server certificate** | Certificate of the [certificate store](../engine/certificates.md#importing-a-trusted-certificate) OIBus validates the certificate of the server against: a certification authority, or the certificate of the server itself. Only shown when **Security Mode** is `Sign` or `Sign and encrypt`.                       | `OPC UA server`                                     |

:::note Security Policy values

| Value                  | Description                                                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| None                   | No security. Data is transmitted unencrypted with no message authentication.                                                |
| Basic128               | AES-128 encryption, HMAC-SHA1 signing, RSA-1024 key exchange.                                                               |
| Basic192               | AES-192 encryption, HMAC-SHA1 signing, RSA-1024 key exchange.                                                               |
| Basic256               | ⚠️ **Deprecated.** AES-256 encryption, HMAC-SHA1 signing. Avoid — SHA-1 is cryptographically weak.                          |
| Basic128-RSA15         | ⚠️ **Deprecated.** AES-128 encryption, HMAC-SHA1 signing, RSA PKCS#1 v1.5 padding. Avoid — both SHA-1 and RSA-1.5 are weak. |
| Basic192-RSA15         | AES-192 encryption, HMAC-SHA1 signing, RSA PKCS#1 v1.5 padding.                                                             |
| Basic256-RSA15         | AES-256 encryption, HMAC-SHA1 signing, RSA PKCS#1 v1.5 padding.                                                             |
| Basic256-SHA256        | AES-256 encryption, HMAC-SHA256 signing, RSA-OAEP padding. **Recommended** for most deployments.                            |
| AES128-SHA256-RSA-OAEP | AES-128 encryption, SHA-256 signing, RSA-OAEP padding. Modern standard (OPC UA Part 2 rev. 1.05).                           |
| PubSub AES-128-CTR     | AES-128-CTR symmetric encryption for OPC UA Pub/Sub mode.                                                                   |
| PubSub AES-256-CTR     | AES-256-CTR symmetric encryption for OPC UA Pub/Sub mode.                                                                   |

:::

In `Sign` or `Sign and encrypt` mode, OIBus also checks the certificate of the server, and only connects to a server whose
certificate validates against the **Trusted server certificate**: see
[Server Certificate](../south-connectors/opcua.mdx#server-certificate) and
[Server Identity](../advanced/oibus-security.md#server-identity).

### Authentication {#authentication}

| Setting              | Description                                                                                                                                  | Example Value                              |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| **Authentication**   | Authentication method.                                                                                                                       | `None`, `Username/Password`, `Certificate` |
| **Username**         | Username for Username/Password authentication.                                                                                               | `opc_user`                                 |
| **Password**         | Password for Username/Password authentication.                                                                                               | `••••••••`                                 |
| **User certificate** | Certificate identifying the user, selected from the [certificate store](../engine/certificates.md). Required for Certificate authentication. | `OIBus user`                               |
