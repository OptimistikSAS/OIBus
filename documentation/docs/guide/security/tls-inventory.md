---
title: TLS inventory
sidebar_label: TLS inventory
description: Every connection OIBus accepts or opens, with its TLS versions, cipher suites and certificate validation, for a security assessment.
keywords: [TLS, cipher suites, certificate validation, encryption, OPC UA security policy, SSH algorithms, hardening]
---

# TLS inventory

This page lists every connection OIBus accepts or opens, with its TLS versions, its cipher suites, and how it validates the certificate of the other side. It is meant for the security assessment of an installation. The [security overview](./overview.md) describes the protections themselves.

:::concept[What is TLS?]
TLS is the protocol behind the padlock of a browser and the "s" of `https://`. It encrypts a connection, and lets the client check the identity of the server with its certificate.

Both sides first agree on a **version** of the protocol and on a **cipher suite**, the set of algorithms that protects the connection. Old versions and suites have known flaws: a secure software refuses them.
:::

## Defaults of Node.js {#defaults-of-nodejs}

OIBus runs on Node.js 26, with OpenSSL 3.5. As a client, OIBus uses the defaults of Node.js, unless a table below says otherwise. Its [servers](#servers) set their own values.

| Setting                | Default of Node.js 26                                                                                                                                                                                       |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TLS versions           | TLS 1.2 and TLS 1.3. TLS 1.0 and TLS 1.1 are refused.                                                                                                                                                       |
| TLS 1.3 cipher suites  | `TLS_AES_256_GCM_SHA384`, `TLS_CHACHA20_POLY1305_SHA256`, `TLS_AES_128_GCM_SHA256`                                                                                                                          |
| TLS 1.2 cipher suites  | ECDHE with AES-GCM or ChaCha20-Poly1305 first, then ECDHE with AES-CBC (SHA-256, SHA-384 and SHA-1), and RSA key exchange with AES-GCM or AES-CBC. No RC4, DES, 3DES, MD5, export, anonymous or NULL suite. |
| Certificate validation | On: the certificate chain, its validity period and the host name are checked.                                                                                                                               |
| Trusted authorities    | The certification authorities bundled with Node.js, plus those OIBus adds: see [Standard validation](./overview.md#standard-validation).                                                                    |

Only the environment of OIBus can lower these defaults: Node.js options (such as `--tls-min-v1.0` in `NODE_OPTIONS`) or the OpenSSL configuration of the machine. They have no effect on the servers of OIBus.

## Servers {#servers}

| Component                                                                | TLS versions     | Cipher suites     | Client certificate | HTTPS                                                                                  |
| ------------------------------------------------------------------------ | ---------------- | ----------------- | ------------------ | -------------------------------------------------------------------------------------- |
| [Web server](../administration/engine-settings.mdx#https) (port 2223)    | TLS 1.2, TLS 1.3 | ECDHE + AEAD only | Not requested      | On by default, with a self-signed certificate (RSA 2048) generated at the first start. |
| [Proxy server](../administration/engine-settings.mdx#proxy-server-https) | TLS 1.2, TLS 1.3 | ECDHE + AEAD only | Not requested      | Off by default. It uses a certificate of the store.                                    |

Both servers accept any RSA or EC certificate of the store with its private key, and [warn](./overview.md#security-warnings) while they serve HTTP or a self-signed certificate.

With TLS 1.2, they only accept these suites, which offer forward secrecy and authenticated encryption, in this order:

1. `ECDHE-ECDSA-AES128-GCM-SHA256`
2. `ECDHE-RSA-AES128-GCM-SHA256`
3. `ECDHE-ECDSA-AES256-GCM-SHA384`
4. `ECDHE-RSA-AES256-GCM-SHA384`
5. `ECDHE-ECDSA-CHACHA20-POLY1305`
6. `ECDHE-RSA-CHACHA20-POLY1305`

With TLS 1.3, they accept the three suites of Node.js.

- **When the certificate cannot be loaded**, the web server serves HTTP, so that you can still reach its settings. The proxy server does not start.
- **[`Strict-Transport-Security`](../administration/engine-settings.mdx#strict-transport-security)** is off by default. When it is on, the web server only sends it with a certificate that is not self-signed.
- **Tunnels of the proxy server** (`CONNECT`) carry the TLS of its clients end to end. The proxy server validates the `https://` requests it forwards itself with the defaults of Node.js.

## TLS clients {#tls-clients}

These components use the TLS versions and the cipher suites of Node.js. They validate the certificate of their server with one of these settings:

- **Standard** (the default): against the certification authorities of the [standard validation](./overview.md#standard-validation).
- **Trusted certificate**: against a certification authority or a server certificate of the [certificate store](./certificates.md#importing-a-trusted-certificate).

They always refuse a certificate revoked in the store. When a certificate does not validate, the connection test shows it, so that you can [trust it](./overview.md#server-identity).

| Component                                                         | TLS is used                                                  | By default for a new connector                              |
| ----------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------- |
| Registration with OIAnalytics, and OIAnalytics log export         | With an `https://` host                                      | `https://`                                                  |
| South and North OIAnalytics                                       | With an `https://` host                                      | `https://`                                                  |
| South and North REST                                              | With an `https://` host                                      | South `http://`, North `https://`                           |
| South and North MQTT                                              | With `mqtts://`, `tls://` and `wss://`                       | No URL by default                                           |
| South and North PostgreSQL                                        | When **SSL** is enabled                                      | Off                                                         |
| South and North SQL Server                                        | When **Use encryption** is enabled                           | On                                                          |
| South and North MySQL / MariaDB                                   | When **SSL** is enabled                                      | On                                                          |
| South and North Oracle                                            | When **SSL (TCPS)** is enabled                               | Off: the listener of the database must be configured for it |
| South and North FTP                                               | With explicit (`AUTH TLS`) or implicit FTPS                  | Explicit FTPS                                               |
| South and North InfluxDB                                          | With the `https` protocol (v1) or an `https://` URL (v2, v3) | `http`                                                      |
| North Azure Blob                                                  | With the endpoint of Azure, or an `https://` **Custom URL**  | On                                                          |
| Loki log export                                                   | With an `https://` address                                   | No address by default                                       |
| [Syslog log export](../administration/engine-settings.mdx#syslog) | With the **TLS** protocol (RFC 5425, port 6514)              | UDP, without encryption                                     |
| Proxies of the connectors and of the registration                 | With an `https://` proxy                                     | No proxy by default                                         |
| Upstream proxy of the proxy server                                | With an `https://` upstream proxy                            | No upstream proxy by default                                |

OIBus [warns](./overview.md#credentials-sent-in-clear) when a REST, MQTT, FTP, InfluxDB or Azure Blob connector, the registration or the Loki export sends credentials without TLS.

Details by component:

- **OIAnalytics**: the connectors that use the registration also use its validation. OIBus only installs an update from an OIAnalytics reached over `https://`, with its certificate validated.
- **MQTT**: the client certificate and its private key come from the certificate store.
- **SQL Server**: only TLS 1.2 is used, not TDS 8 (`strict` encryption). Without encryption, the login also crosses the network in clear. A third validation, **No validation (not secure)**, accepts any certificate.
- **Oracle**: in thick mode, the Oracle Client validates the certificate with its own wallet, and the settings of OIBus do not apply.
- **FTP**: the data connections are encrypted too, and reuse the TLS session of the control connection.
- **Azure Blob**: the validation applies to the storage endpoint, whether it is the one of Azure or a **Custom URL** (Azure Stack Hub, Azurite, private endpoint).
- **Loki**: the export never waits for you to trust a certificate. Test the connection in the [logging settings](../administration/engine-settings.mdx#loki) to review it.
- **Syslog**: UDP and TCP send the logs in clear, without warning, because syslog carries no credentials. A **Client certificate** of the store authenticates OIBus on a server that requires mutual TLS. OIBus also checks the revocations every minute on an open connection.
- **Proxies**: they have their own setting, **Proxy certificate validation**. See [HTTPS proxy](./overview.md#https-proxy).

## Other clients {#other-clients}

These clients use TLS with their own settings. You cannot select a trusted certificate of the store for them.

| Component                 | TLS versions and cipher suites | Certificate validation | Notes                                                                                                                                                                                                                              |
| ------------------------- | ------------------------------ | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| South MongoDB             | Defaults of Node.js            | On when TLS is used    | The connection string sets TLS and its validation (`tls=true`, `tlsCAFile`). OIBus [warns](./overview.md#connection-strings-weakening-tls) when it turns them off.                                                                 |
| South ODBC, South OLE DB  | Set by the driver              | Set by the driver      | Set in the connection string and in the configuration of the driver (for example `Encrypt` and `TrustServerCertificate`). OIBus [warns](./overview.md#connection-strings-weakening-tls) when the connection string turns them off. |
| North Amazon S3           | Defaults of Node.js            | Standard               | Always HTTPS, to the endpoints of AWS.                                                                                                                                                                                             |
| North Azure Data Explorer | Defaults of Node.js            | Standard               | HTTPS to the URL of the cluster, and to the storage URLs the cluster gives for the ingestion.                                                                                                                                      |

## SSH {#ssh}

The South and North SFTP connectors only accept these algorithms, and no setting adds others (see [SSH algorithms](../south-connectors/sftp.mdx#ssh-algorithms)):

| Element         | Accepted                                                                            | Refused       |
| --------------- | ----------------------------------------------------------------------------------- | ------------- |
| Key exchange    | Curve25519, ECDH, Diffie-Hellman group exchange or groups 14, 16 and 18, with SHA-2 | SHA-1         |
| Encryption      | AES-GCM, ChaCha20-Poly1305, AES-CTR                                                 | CBC           |
| Integrity       | HMAC-SHA2                                                                           | SHA-1         |
| Host key        | Ed25519, ECDSA, RSA signed with SHA-2                                               | DSA, SHA-1    |
| Server identity | The **Trusted host key** selected in the store. This check cannot be turned off.    | Any other key |

## OPC UA {#opc-ua}

The South and North OPC UA connectors use the security modes and policies of OPC UA, not TLS:

| Setting                      | Values                                                                                                 | Default                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| **Security mode**            | `None`, `Sign`, `Sign and encrypt`                                                                     | `Sign and encrypt`                                      |
| **Security policy**          | `None`, `Basic256`, `Basic128Rsa15`, `Basic256Sha256`, `Aes128_Sha256_RsaOaep`, `Aes256_Sha256_RsaPss` | `Basic256Sha256`                                        |
| **OIBus client certificate** | A certificate of the store with an RSA key, which OIBus presents to the server                         | None: OIBus then generates one at each start, and warns |

- **`Sign` and `Sign and encrypt`**: the certificate of the server must be the **Trusted server certificate**, or be issued by it. The connector refuses any other server.
- **`None`**: nothing is signed nor encrypted, and OIBus does not check the certificate of the server. A password is only protected if the user token policy of the server encrypts it.
- **`Basic256` and `Basic128Rsa15`**: the OPC Foundation deprecated them (SHA-1, RSA PKCS#1 v1.5). Use them only for a server that offers nothing else.

OIBus [warns](./overview.md#security-warnings) about the mode `None`, the deprecated policies and a missing certificate.

## Connections without encryption {#connections-without-encryption}

These protocols have no encryption that OIBus could use. Keep them on a segmented network:

- Modbus (Modbus TCP, South and North), S7, ADS, BACnet and EtherNet/IP;
- OPC Classic (through DCOM) and PI (through the PI AF SDK): Windows and these products secure their connections.

## Hardening recommendations {#hardening-recommendations}

1. **Web server**: use a certificate issued by a certification authority your browsers trust. Then enable **Send Strict-Transport-Security (HSTS)**, unless the same host name serves other services over HTTP.
2. **Proxy server**: enable HTTPS if you use it.
3. **Connectors**: enable TLS wherever it is available, with `https://`, `mqtts://` or `wss://` URLs, **Use encryption** or **SSL** on the databases, and FTPS.
4. **OIAnalytics, Loki, syslog and proxies**: use `https://` addresses, and the TLS protocol for syslog.
5. **Internal servers**: validate them with a **Trusted certificate** of the store. Do not use **No validation (not secure)** on SQL Server, and do not turn off the validation in the connection strings of MongoDB, ODBC and OLE DB.
6. **OPC UA**: use `Sign and encrypt` with `Basic256Sha256` or a more recent policy, and select the certificate OIBus presents.
7. **Certification authorities**: revoke, in the certificate store, the ones your installation must not trust.
8. **Node.js**: do not set options that lower the TLS versions or the cipher suites (`NODE_OPTIONS`).
9. **Industrial protocols**: keep the connections that cannot be encrypted on a segmented network, behind a VPN or in an encrypted tunnel.
