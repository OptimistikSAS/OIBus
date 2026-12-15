---
sidebar_position: 3.5
---

# TLS Inventory

This page lists every connection OIBus accepts or opens, and how each one is secured: the TLS versions and cipher
suites it allows, how it validates the certificate of the other side, and what a user can change. It is meant for the
security assessment of an OIBus installation; the [OIBus Security](./oibus-security.md) page describes the security
features themselves.

## Defaults of Node.js {#defaults-of-nodejs}

OIBus runs on Node.js 26, with OpenSSL 3.5. OIBus sets no TLS version and no cipher suite on any of its servers or
clients: each one uses the defaults of Node.js, unless the table says otherwise.

| Setting                | Default of Node.js 26                                                                                                                                                                                                                                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TLS versions           | TLS 1.2 and TLS 1.3. TLS 1.0 and TLS 1.1 are refused, by the servers and by the clients.                                                                                                                                                                                         |
| TLS 1.3 cipher suites  | `TLS_AES_256_GCM_SHA384`, `TLS_CHACHA20_POLY1305_SHA256`, `TLS_AES_128_GCM_SHA256`                                                                                                                                                                                               |
| TLS 1.2 cipher suites  | ECDHE with AES-GCM or ChaCha20-Poly1305 first, then ECDHE with AES-CBC (SHA-256, SHA-384 and SHA-1), and RSA key exchange with AES-GCM or AES-CBC. No RC4, DES, 3DES, MD5, export, anonymous or NULL suite.                                                                      |
| Certificate validation | On: the certificate chain, its validity period and the host name are checked                                                                                                                                                                                                     |
| Trusted authorities    | The certification authorities bundled with Node.js (the Mozilla list). The certificate store of the operating system is **not** read: import an internal certification authority in the [certificate store](../engine/certificates.md#importing-a-trusted-certificate) of OIBus. |

These defaults can only be lowered from outside OIBus, by Node.js options (such as `--tls-min-v1.0` in the
`NODE_OPTIONS` environment variable) or by the OpenSSL configuration of the host. OIBus never sets them.

## Servers {#servers}

| Component                                                        | TLS versions        | Cipher suites       | Client certificate | Notes                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------- | ------------------- | ------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Web server](../engine/engine-settings.mdx#https) (port 2223)    | Defaults of Node.js | Defaults of Node.js | Not requested      | HTTPS by default for a new OIBus, with a self-signed certificate (RSA 2048) generated at its first start; an OIBus upgraded from a version before 4.0 keeps serving HTTP. Serves HTTP while its certificate cannot be loaded, so that its settings stay reachable. No `Strict-Transport-Security` header. [Warnings](./oibus-security.md#security-warnings) for HTTP and self-signed certificates. |
| [Proxy server](../engine/engine-settings.mdx#proxy-server-https) | Defaults of Node.js | Defaults of Node.js | Not requested      | HTTP by default, HTTPS with a certificate of the store. Does not start when its certificate cannot be loaded. The `CONNECT` tunnels it opens carry the TLS of its clients end to end; the `https://` requests it forwards itself are validated with the defaults of Node.js. [Warnings](./oibus-security.md#security-warnings) for HTTP and self-signed certificates.                              |

Both servers accept any certificate of the store with its private key (RSA or EC).

## TLS Clients {#tls-clients}

The connectors of this table validate the certificate of their server with a **Server certificate validation** setting:
**Standard** (the authorities bundled with Node.js) or **Trusted certificate**, a certification authority or the
certificate of the server itself, selected in the certificate store. A certificate revoked in the store is refused
whatever the validation. Certificate validation cannot be turned off. See
[Server Identity](./oibus-security.md#server-identity).

| Component                                                     | TLS versions        | Cipher suites       | Validation by default | Notes                                                                                                                                                             |
| ------------------------------------------------------------- | ------------------- | ------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registration with OIAnalytics, and the OIAnalytics log export | Defaults of Node.js | Defaults of Node.js | Standard              | TLS with an `https://` host only: an `http://` host is accepted, without TLS.                                                                                     |
| South and North OIAnalytics                                   | Defaults of Node.js | Defaults of Node.js | Standard              | Use the validation of the registration when they connect through it.                                                                                              |
| South and North REST                                          | Defaults of Node.js | Defaults of Node.js | Standard              | TLS with an `https://` endpoint only.                                                                                                                             |
| South and North MQTT                                          | Defaults of Node.js | Defaults of Node.js | Standard              | TLS with `mqtts://`, `tls://` and `wss://` only. The client certificate and its key, for the certificate authentication, are read from files, not from the store. |
| South PostgreSQL                                              | Defaults of Node.js | Defaults of Node.js | Standard              | TLS only when **SSL** is enabled; it is disabled by default.                                                                                                      |
| Proxies of the connectors and of the registration             | Defaults of Node.js | Defaults of Node.js | Standard              | TLS with an `https://` proxy only, with its own **Proxy certificate validation**. See [HTTPS Proxy](./oibus-security.md#https-proxy).                             |
| Upstream proxy of the proxy server                            | Defaults of Node.js | Defaults of Node.js | Standard              | TLS with an `https://` upstream proxy only.                                                                                                                       |

## Other Clients {#other-clients}

These clients use TLS with the standard validation of their library, or settings of their own.

| Component                 | TLS versions        | Cipher suites       | Certificate validation                             | Notes                                                                                                                                                                                                                      |
| ------------------------- | ------------------- | ------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| South MSSQL               | Defaults of Node.js | Defaults of Node.js | On, unless **Trust server certificate** is enabled | TLS only when **Use encryption** is enabled; it is disabled by default, and the login then crosses the network without TLS too. **Trust server certificate** accepts any certificate. No trusted certificate of the store. |
| South MySQL / MariaDB     | No TLS              | –                   | –                                                  | The connector does not offer TLS: credentials and data cross the network in clear.                                                                                                                                         |
| South Oracle              | No TLS              | –                   | –                                                  | The connector does not offer TLS (TCPS).                                                                                                                                                                                   |
| South MongoDB             | Defaults of Node.js | Defaults of Node.js | On when TLS is used                                | TLS and its validation are set in the connection string (`tls=true`, `tlsCAFile`, ...): its options can also turn the validation off (`tlsAllowInvalidCertificates`, `tlsInsecure`).                                       |
| South ODBC, South OLE DB  | Set by the driver   | Set by the driver   | Set by the driver                                  | Set in the connection string and in the configuration of the driver (for example `Encrypt` and `TrustServerCertificate`).                                                                                                  |
| South InfluxDB            | Defaults of Node.js | Defaults of Node.js | Standard                                           | TLS with the `https` protocol (v1) or an `https://` URL (v2, v3) only; `http` by default. No trusted certificate of the store.                                                                                             |
| North Amazon S3           | Defaults of Node.js | Defaults of Node.js | Standard                                           | Always HTTPS to the endpoints of AWS.                                                                                                                                                                                      |
| North Azure Blob          | Defaults of Node.js | Defaults of Node.js | Standard                                           | HTTPS to Azure; a **Custom URL** can be an `http://` one.                                                                                                                                                                  |
| North Azure Data Explorer | Defaults of Node.js | Defaults of Node.js | Standard                                           | HTTPS to the cluster URL.                                                                                                                                                                                                  |
| Loki log export           | Defaults of Node.js | Defaults of Node.js | Standard                                           | TLS with an `https://` address only. No trusted certificate of the store.                                                                                                                                                  |
| Syslog log export         | No TLS              | –                   | –                                                  | UDP or TCP, without TLS.                                                                                                                                                                                                   |
| South FTP                 | No TLS              | –                   | –                                                  | Plain FTP only (no FTPS): credentials and files cross the network in clear.                                                                                                                                                |

## SSH {#ssh}

| Component            | Algorithms                                                                                                                                                                                                                   | Server identity                                                                                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| South and North SFTP | Defaults of the `ssh2` library: key exchange with Curve25519, ECDH or Diffie-Hellman groups 14 to 18 (SHA-2); AES-GCM, ChaCha20-Poly1305 or AES-CTR; HMAC-SHA2 or HMAC-SHA1. Host keys Ed25519, ECDSA, RSA (SHA-2 or SHA-1). | The host key must be the **Trusted host key** selected in the store: the connector refuses any other one before sending its credentials. It cannot be turned off. |

## OPC UA {#opc-ua}

The South and North OPC UA connectors secure their channel with the OPC UA security modes and policies, not with TLS.

| Setting            | Values offered                                                                                         | Default |
| ------------------ | ------------------------------------------------------------------------------------------------------ | ------- |
| Security mode      | `None`, `Sign`, `Sign and encrypt`                                                                     | `None`  |
| Security policy    | `None`, `Basic256`, `Basic128Rsa15`, `Basic256Sha256`, `Aes128_Sha256_RsaOaep`, `Aes256_Sha256_RsaPss` | `None`  |
| Client certificate | A certificate of the store with an RSA key, or a certificate generated in memory when none is selected | –       |

- With the security mode `None`, nothing is signed nor encrypted, and the certificate of the server is not checked. A
  password is only protected if the user token policy of the server encrypts it.
- With `Sign` or `Sign and encrypt`, the certificate of the server must be the **Trusted server certificate** selected
  in the store, or be issued by it: the connector refuses any other server. See
  [Server Identity](./oibus-security.md#server-identity).
- `Basic256` and `Basic128Rsa15` are deprecated by the OPC Foundation (SHA-1, RSA PKCS #1 v1.5), and marked as such in
  the settings. They are only kept for the servers which offer no other policy: prefer `Basic256Sha256`,
  `Aes128_Sha256_RsaOaep` or `Aes256_Sha256_RsaPss`.
- OIBus 4.0 removed the policies node-opcua does not support (`Basic128`, `Basic192`, `Basic192Rsa15`,
  `Basic256Rsa15`, `PubSub_Aes128_CTR`, `PubSub_Aes256_CTR`): the connectors and history queries using them switch to
  `Basic256Sha256` when OIBus is upgraded.

## Connections Without Encryption {#connections-without-encryption}

These connectors use industrial protocols which OIBus does not secure: keep them on a segmented network.

- South Modbus and North Modbus (Modbus TCP, without Modbus/TCP Security)
- South S7, South ADS, South BACnet, South EtherNet/IP
- South OPC (OPC Classic, through DCOM on Windows) and South PI (through the PI AF SDK on Windows): secured by Windows
  and by these products

## Hardening Recommendations {#hardening-recommendations}

- Serve the web server with HTTPS, with a certificate issued by a certification authority your browsers trust, and
  enable HTTPS on the proxy server.
- Use TLS wherever the connector offers it: `https://`, `mqtts://` or `wss://` URLs, **Use encryption** on MSSQL,
  **SSL** on PostgreSQL, an `https://` OIAnalytics host, Loki address and proxy.
- Leave **Trust server certificate** of the MSSQL connector disabled, and do not turn off the validation in the
  connection strings of MongoDB, ODBC and OLE DB.
- Validate internal servers against a **Trusted certificate** of the store rather than trusting them by other means.
- Use the OPC UA security mode `Sign and encrypt` with `Basic256Sha256` or a newer policy.
- Do not set Node.js options lowering the TLS versions or the cipher suites (`NODE_OPTIONS`).
- Keep the connections which cannot be encrypted (MySQL, MariaDB, Oracle, FTP, syslog and the industrial protocols) on a
  segmented network, or behind a VPN or an encrypted tunnel.
