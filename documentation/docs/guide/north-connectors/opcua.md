---
title: OPC UA® North connector
sidebar_label: OPC UA®
description: Write values from OIBus to the nodes of an OPC UA server, such as setpoints for a PLC, over a signed and encrypted connection.
keywords: [OPC UA, OPC UA write, OPC UA client, write to PLC, setpoint, node ID, security policy]
---

# OPC UA® North connector

The OPC UA® North connector of OIBus writes values in the nodes of an **OPC UA server**. Use it to send setpoints, commands or parameters
to a PLC or a supervision system. To read data from an OPC UA server, use the [South connector](../south-connectors/opcua.mdx).

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Writes         | The value of existing nodes                                                                                                                                                                 |
| Data accepted  | Values prepared by the **OPC UA values** transformers, for [record lists](../data-flow/transformers.mdx#opcua-values) and for [files](../data-flow/transformers.mdx#opcua-values-from-file) |
| Default port   | Usually `4840`, given in the URL                                                                                                                                                            |
| Platforms      | Windows, Linux, macOS                                                                                                                                                                       |

:::concept[What is OPC UA?]
OPC UA is a standard protocol to exchange data with industrial equipment, whatever its manufacturer. A server, in a PLC or in an
application, presents its data as a tree of _nodes_. Each node has an identifier, such as `ns=2;s=Oven1.Setpoint`, and a data type. The
client and the server each have a certificate, and can sign and encrypt their messages.
:::

:::warning
Writing in a node can act on a machine. Check each node with the person in charge of the equipment, and test the data flow on equipment
which can be stopped safely.
:::

## Connection settings {#specific-settings}

### Server {#connection-configuration}

| Setting                | Description                                                                                                  | Example value                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------- |
| **URL**                | URL of the server.                                                                                           | `opc.tcp://192.168.1.10:4840` |
| **Keep session alive** | Ping the server regularly, so that it does not close an idle session. Default: enabled.                      | Enabled                       |
| **Connection timeout** | Time, in milliseconds, given to the whole connection: network, secure channel and session. Default: `15000`. | `15000`                       |
| **Write timeout**      | Time, in milliseconds, given to the server to answer a request. Default: `15000`.                            | `15000`                       |
| **Retry interval**     | Time, in milliseconds, before OIBus connects again. Default: `10000`.                                        | `10000`                       |

### Security settings {#security-settings}

| Setting                        | Description                                                                                                                                                                                                                                                                                                 | Example value      |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| **Security mode**              | `Sign and encrypt` (default), `Sign` or `None`.                                                                                                                                                                                                                                                             | `Sign and encrypt` |
| **Security policy**            | Algorithms used, with `Sign` or `Sign and encrypt`. Default: `Basic256-SHA256`. See the policies below.                                                                                                                                                                                                     | `Basic256-SHA256`  |
| **OIBus client certificate**   | With `Sign` or `Sign and encrypt`, the certificate OIBus presents to the server, from the certificate store. The server must trust it: see [Communication certificate](../south-connectors/opcua.mdx#communication-certificate).                                                                            | `OIBus OPC UA`     |
| **Trusted server certificate** | With `Sign` or `Sign and encrypt`, the certificate of the server, or of its certification authority, from the [certificate store](../security/certificates.md#importing-a-trusted-certificate). OIBus refuses any other server: see [Server certificate](../south-connectors/opcua.mdx#server-certificate). | `OPC UA server`    |

Keep `Sign and encrypt` and a recent policy, unless the server does not offer them.

| Security policy               | Encryption and signature                                          | Use                                                             |
| ----------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------- |
| `Basic256-SHA256`             | AES-256, HMAC-SHA256, RSA-OAEP padding                            | Recommended in most cases                                       |
| `AES256-SHA256-RSA-PSS`       | AES-256, HMAC-SHA256, RSA-PSS signatures, RSA-OAEP-SHA256 padding | The strongest one, when the server supports it                  |
| `AES128-SHA256-RSA-OAEP`      | AES-128, SHA-256, RSA-OAEP padding                                | Modern standard                                                 |
| `Basic256 (deprecated)`       | AES-256, HMAC-SHA1                                                | Only for a server without any other: SHA-1 is weak              |
| `Basic128-RSA15 (deprecated)` | AES-128, HMAC-SHA1, RSA PKCS#1 v1.5 padding                       | Only for a server without any other: SHA-1 and RSA 1.5 are weak |
| `None`                        | None                                                              | Not recommended                                                 |

:::danger[Security mode None]
With `None`, the messages are neither signed nor encrypted, and OIBus does not check the identity of the server. Anyone on the network
can read and change the values, or impersonate the server. A password is only protected if the server asks for its encryption.
:::

OIBus warns about the mode `None` and the deprecated policies: see [Security warnings](../security/overview.md#security-warnings).

### Authentication {#authentication}

| Setting              | Description                                                                                                                                                                                            | Example value       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| **Authentication**   | `None` (default), `Username/Password` or `Certificate`. The user must be allowed to write in the nodes.                                                                                                | `Username/Password` |
| **Username**         | User of the server.                                                                                                                                                                                    | `opc_user`          |
| **Password**         | Password of this user.                                                                                                                                                                                 | `••••••••`          |
| **User certificate** | With `Certificate`, the certificate identifying the user, from the certificate store. It needs an RSA key. See [Authentication certificate](../south-connectors/opcua.mdx#authentication-certificate). | `OIBus user`        |

## Values written {#values}

The node of each value is set in the **OPC UA values** transformer of each source, for [record lists](../data-flow/transformers.mdx#opcua-values)
(OPC UA, Modbus, SQL databases, OIAnalytics setpoints...) or for [files](../data-flow/transformers.mdx#opcua-values-from-file) (CSV and JSON files, MQTT and REST payloads,
OIBus API...). The data of a source without a transformer is not sent.

OIBus reads the data type of each node first. It then writes the values of a content one by one, in order: a setpoint, then the command
which applies it.

## Errors and retries {#errors}

- When the server cannot be reached, or the connection is lost, the content stays in the cache. The whole content is sent again once
  OIBus is connected.
- When a value cannot be written (unknown node, wrong type, permission denied...), an error is logged and the next values are written. The
  value is **not** sent again: check the logs of the connector when you set up a data flow.
- While the certificate of the server is not trusted, the contents stay in the cache. OIBus connects again once you have
  [trusted it](../south-connectors/opcua.mdx#server-certificate).
