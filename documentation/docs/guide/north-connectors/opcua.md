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

| Setting                        | Description                                                                                                                                                                                                                                                                                                            | Example Value                                       |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| **Security Mode**              | Security mode for the connection, `Sign and encrypt` for a new connector.                                                                                                                                                                                                                                              | `None`, `Sign`, `Sign and encrypt`                  |
| **Security Policy**            | Security policy for the connection, `Basic256-SHA256` for a new connector. Only shown when **Security Mode** is `Sign` or `Sign and encrypt` — not used when Security Mode is `None`. See note below for full list.                                                                                                    | `None`, `Basic256-SHA256`, `AES128-SHA256-RSA-OAEP` |
| **Certificate**                | Certificate of OIBus presented to the server, selected from the [certificate store](../engine/certificates.md). Only shown, and to select, when **Security Mode** is `Sign` or `Sign and encrypt`. The server must trust it: see [Communication Certificate](../south-connectors/opcua.mdx#communication-certificate). | `OIBus OPC UA`                                      |
| **Trusted server certificate** | Certificate of the [certificate store](../engine/certificates.md#importing-a-trusted-certificate) OIBus validates the certificate of the server against: a certification authority, or the certificate of the server itself. Only shown when **Security Mode** is `Sign` or `Sign and encrypt`.                        | `OPC UA server`                                     |

Keep `Sign and encrypt` and a recent policy unless the server does not offer them.

:::warning Security mode None

With the security mode `None`, the messages are neither signed nor encrypted, and OIBus does not authenticate the server:
anyone on the network can read and change the data, and impersonate the server. A password sent by the **Basic**
authentication is only protected if the user token policy of the server encrypts it. OIBus warns about it in the form,
in its logs when the connector connects, and on the home page (see [Security Warnings](../advanced/oibus-security.md#security-warnings)).

:::

:::note Security Policy values

| Value                  | Description                                                                                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| None                   | No security. Data is transmitted unencrypted with no message authentication.                                                                                                  |
| Basic256               | ⚠️ **Deprecated.** AES-256 encryption, HMAC-SHA1 signing. Avoid — SHA-1 is cryptographically weak.                                                                            |
| Basic128-RSA15         | ⚠️ **Deprecated.** AES-128 encryption, HMAC-SHA1 signing, RSA PKCS#1 v1.5 padding. Avoid — both SHA-1 and RSA-1.5 are weak.                                                   |
| Basic256-SHA256        | AES-256 encryption, HMAC-SHA256 signing, RSA-OAEP padding. **Recommended** for most deployments.                                                                              |
| AES128-SHA256-RSA-OAEP | AES-128 encryption, SHA-256 signing, RSA-OAEP padding. Modern standard (OPC UA Part 2 rev. 1.05).                                                                             |
| AES256-SHA256-RSA-PSS  | AES-256 encryption, HMAC-SHA256 signing, RSA-PSS signatures, RSA-OAEP-SHA256 padding. The strongest RSA policy (OPC UA Part 7 rev. 1.04): use it when the server supports it. |

OIBus warns about the deprecated policies like about the security mode `None`: keep one only for a server offering no
other.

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
