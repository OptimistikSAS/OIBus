---
sidebar_position: 3.5
---

# TLS Inventory

This page lists every connection OIBus accepts or opens, and how each one is secured: the TLS versions and cipher
suites it allows, how it validates the certificate of the other side, and what a user can change. It is meant for the
security assessment of an OIBus installation; the [OIBus Security](./oibus-security.md) page describes the security
features themselves.

## Defaults of Node.js {#defaults-of-nodejs}

OIBus runs on Node.js 26, with OpenSSL 3.5. OIBus sets no TLS version and no cipher suite on its clients: each one uses
the defaults of Node.js, unless the table says otherwise. Its [servers](#servers) set their own.

| Setting                | Default of Node.js 26                                                                                                                                                                                                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TLS versions           | TLS 1.2 and TLS 1.3. TLS 1.0 and TLS 1.1 are refused, by the servers and by the clients.                                                                                                                                                                                                                                        |
| TLS 1.3 cipher suites  | `TLS_AES_256_GCM_SHA384`, `TLS_CHACHA20_POLY1305_SHA256`, `TLS_AES_128_GCM_SHA256`                                                                                                                                                                                                                                              |
| TLS 1.2 cipher suites  | ECDHE with AES-GCM or ChaCha20-Poly1305 first, then ECDHE with AES-CBC (SHA-256, SHA-384 and SHA-1), and RSA key exchange with AES-GCM or AES-CBC. No RC4, DES, 3DES, MD5, export, anonymous or NULL suite.                                                                                                                     |
| Certificate validation | On: the certificate chain, its validity period and the host name are checked                                                                                                                                                                                                                                                    |
| Trusted authorities    | The certification authorities bundled with Node.js (the Mozilla list) and those of the `NODE_EXTRA_CA_CERTS` environment variable. OIBus adds the ones of the operating system, read when it starts, and leaves out those revoked in its certificate store: see [Standard Validation](./oibus-security.md#standard-validation). |

These defaults can only be lowered from outside OIBus, by Node.js options (such as `--tls-min-v1.0` in the
`NODE_OPTIONS` environment variable) or by the OpenSSL configuration of the host. OIBus never sets them, and the servers
of OIBus keep their own whatever they are.

## Servers {#servers}

| Component                                                        | TLS versions     | Cipher suites     | Client certificate | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------- | ---------------- | ----------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Web server](../engine/engine-settings.mdx#https) (port 2223)    | TLS 1.2, TLS 1.3 | ECDHE + AEAD only | Not requested      | HTTPS by default for a new OIBus, with a self-signed certificate (RSA 2048) generated at its first start; an OIBus upgraded from a version before 4.0 keeps serving HTTP. Serves HTTP while its certificate cannot be loaded, so that its settings stay reachable. [`Strict-Transport-Security`](../engine/engine-settings.mdx#strict-transport-security) when enabled (off by default), with a certificate not self-signed only. [Warnings](./oibus-security.md#security-warnings) for HTTP and self-signed certificates. |
| [Proxy server](../engine/engine-settings.mdx#proxy-server-https) | TLS 1.2, TLS 1.3 | ECDHE + AEAD only | Not requested      | HTTP by default, HTTPS with a certificate of the store. Does not start when its certificate cannot be loaded. The `CONNECT` tunnels it opens carry the TLS of its clients end to end; the `https://` requests it forwards itself are validated with the defaults of Node.js. [Warnings](./oibus-security.md#security-warnings) for HTTP and self-signed certificates.                                                                                                                                                      |

Both servers accept any certificate of the store with its private key (RSA or EC). Whatever the options of Node.js,
they refuse TLS 1.0 and TLS 1.1 and, with TLS 1.2, only accept the suites with forward secrecy (ECDHE) and
authenticated encryption, in this order: `ECDHE-ECDSA-AES128-GCM-SHA256`, `ECDHE-RSA-AES128-GCM-SHA256`,
`ECDHE-ECDSA-AES256-GCM-SHA384`, `ECDHE-RSA-AES256-GCM-SHA384`, `ECDHE-ECDSA-CHACHA20-POLY1305`,
`ECDHE-RSA-CHACHA20-POLY1305`. TLS 1.3 keeps its three suites.

## TLS Clients {#tls-clients}

The components of this table validate the certificate of their server with a **Server certificate validation** setting:
**Standard** (the certification authorities of Node.js and of the operating system, but those
[revoked](../engine/certificates.md#certification-authorities) in the store) or **Trusted certificate**, a certification authority or the
certificate of the server itself, selected in the certificate store. A certificate revoked in the store is refused
whatever the validation. When the certificate does not validate, the connection test shows it so that it can be trusted
from the form, and the server identity waits for a review on the home page. See
[Server Identity](./oibus-security.md#server-identity).

| Component                                                     | TLS versions        | Cipher suites       | Validation by default | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------- | ------------------- | ------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registration with OIAnalytics, and the OIAnalytics log export | Defaults of Node.js | Defaults of Node.js | Standard              | TLS with an `https://` host only: an `http://` host is accepted, without TLS, with a [warning](./oibus-security.md#security-warnings). OIBus installs an update only from an OIAnalytics reached over `https://` with its certificate validated.                                                                                                                                                                                                         |
| South and North OIAnalytics                                   | Defaults of Node.js | Defaults of Node.js | Standard              | Use the validation of the registration when they connect through it.                                                                                                                                                                                                                                                                                                                                                                                     |
| South and North REST                                          | Defaults of Node.js | Defaults of Node.js | Standard              | TLS with an `https://` endpoint only. [Warning](./oibus-security.md#credentials-sent-in-clear) for credentials sent to an `http://` host.                                                                                                                                                                                                                                                                                                                |
| South and North MQTT                                          | Defaults of Node.js | Defaults of Node.js | Standard              | TLS with `mqtts://`, `tls://` and `wss://` only. [Warning](./oibus-security.md#credentials-sent-in-clear) for credentials sent without TLS. The client certificate of the certificate authentication, and its private key, come from the certificate store (purpose client authentication, revocable).                                                                                                                                                   |
| South PostgreSQL                                              | Defaults of Node.js | Defaults of Node.js | Standard              | TLS only when **SSL** is enabled; it is disabled by default.                                                                                                                                                                                                                                                                                                                                                                                             |
| South MSSQL                                                   | TLS 1.2             | Defaults of Node.js | Standard              | **Use encryption** is enabled by default for a new connector; without it, the login crosses the network in clear too. A third validation, **No validation**, labelled not secure, accepts any certificate: connectors which trusted the server certificate before 4.0 use it. TDS 8 (`strict` encryption) is not used.                                                                                                                                   |
| South MySQL / MariaDB                                         | Defaults of Node.js | Defaults of Node.js | Standard              | **SSL** is enabled by default for a new connector, and disabled for the connectors created before 4.0.                                                                                                                                                                                                                                                                                                                                                   |
| South Oracle                                                  | Defaults of Node.js | Defaults of Node.js | Standard              | **SSL (TCPS)** is disabled by default: the listener of the database must be configured for it. In thick mode, the Oracle Client validates the certificate with its own wallet, and these settings do not apply.                                                                                                                                                                                                                                          |
| South and North FTP                                           | Defaults of Node.js | Defaults of Node.js | Standard              | **Encryption**: explicit FTPS (`AUTH TLS`), implicit FTPS or none. Explicit FTPS by default for a new connector; the South connectors created before 4.0 keep plain FTP. The data connections are encrypted too, reusing the TLS session of the control connection.                                                                                                                                                                                      |
| South and North InfluxDB                                                | Defaults of Node.js | Defaults of Node.js | Standard              | TLS with the `https` protocol (v1) or an `https://` URL (v2, v3) only; `http` by default. [Warning](./oibus-security.md#credentials-sent-in-clear) for credentials sent without TLS.                                                                                                                                                                                                                                                                     |
| North Azure Blob                                              | Defaults of Node.js | Defaults of Node.js | Standard              | The validation applies to the storage endpoint, the endpoint of Azure or a **Custom URL** (Azure Stack Hub, Azurite, a private endpoint). A custom URL can be an `http://` one, with a [warning](./oibus-security.md#credentials-sent-in-clear) for a SAS token sent in clear.                                                                                                                                                                           |
| Loki log export                                               | Defaults of Node.js | Defaults of Node.js | Standard              | TLS with an `https://` address only. The test in the logging settings shows a certificate which does not validate, so that it can be trusted: the export itself runs in a worker thread and keeps no identity to review. [Warning](./oibus-security.md#security-warnings) for credentials sent to an `http://` address.                                                                                                                                  |
| [Syslog log export](../engine/engine-settings.mdx#syslog)     | Defaults of Node.js | Defaults of Node.js | Standard              | TLS with the **TLS** protocol only (RFC 5425, port 6514): UDP and TCP send the logs in clear, without warning, since syslog carries no credentials. A **Client certificate** of the store authenticates OIBus to a server requiring mutual TLS. A certificate revoked in the store is refused also on an open connection, checked every minute. The test in the logging settings shows a certificate which does not validate, so that it can be trusted. |
| Proxies of the connectors and of the registration             | Defaults of Node.js | Defaults of Node.js | Standard              | TLS with an `https://` proxy only, with its own **Proxy certificate validation**. See [HTTPS Proxy](./oibus-security.md#https-proxy).                                                                                                                                                                                                                                                                                                                    |
| Upstream proxy of the proxy server                            | Defaults of Node.js | Defaults of Node.js | Standard              | TLS with an `https://` upstream proxy only.                                                                                                                                                                                                                                                                                                                                                                                                              |

## Other Clients {#other-clients}

These clients use TLS with the standard validation of their library, or settings of their own.

| Component                 | TLS versions        | Cipher suites       | Certificate validation | Notes                                                                                                                                                                                                                                                                   |
| ------------------------- | ------------------- | ------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| South MongoDB             | Defaults of Node.js | Defaults of Node.js | On when TLS is used    | TLS and its validation are set in the connection string (`tls=true`, `tlsCAFile`, ...): its options can also turn the validation off (`tlsAllowInvalidCertificates`, `tlsInsecure`). OIBus [warns](./oibus-security.md#connection-strings-weakening-tls) while they do. |
| South ODBC, South OLE DB  | Set by the driver   | Set by the driver   | Set by the driver      | Set in the connection string and in the configuration of the driver (for example `Encrypt` and `TrustServerCertificate`). OIBus [warns](./oibus-security.md#connection-strings-weakening-tls) while the connection string turns off the validation or the encryption.   |
| North Amazon S3           | Defaults of Node.js | Defaults of Node.js | Standard               | Always HTTPS to the endpoints of AWS.                                                                                                                                                                                                                                   |
| North Azure Data Explorer | Defaults of Node.js | Defaults of Node.js | Standard               | HTTPS to the cluster URL. Its queued ingestion uploads the data to storage URLs the cluster hands out, which no setting of OIBus reaches: a trusted certificate of the store would not cover them.                                                                      |
| North PostgreSQL          | Defaults of Node.js | Defaults of Node.js | Standard               | TLS only when **SSL** is enabled; it is disabled by default.                                                                                                                                                                                                            |
| North MSSQL               | TLS 1.2             | Defaults of Node.js | Standard               | **Use encryption** is enabled by default; without it, the login crosses the network in clear too. A third validation, **No validation**, labelled not secure, accepts any certificate. TDS 8 (`strict` encryption) is not used.                                         |
| North MySQL / MariaDB     | Defaults of Node.js | Defaults of Node.js | Standard               | **SSL** is enabled by default.                                                                                                                                                                                                                                          |
| North Oracle              | Defaults of Node.js | Defaults of Node.js | Standard               | **SSL (TCPS)** is disabled by default: the listener of the database must be configured for it. In thick mode, the Oracle Client validates the certificate with its own wallet, and these settings do not apply.                                                         |

## SSH {#ssh}

| Component            | Algorithms                                                                                                                                                                                                                                                                                                                                                                                      | Server identity                                                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| South and North SFTP | Set by OIBus (see [SSH Algorithms](../south-connectors/sftp.mdx#ssh-algorithms)): key exchange with Curve25519, ECDH, Diffie-Hellman group exchange or groups 14, 16 and 18 (SHA-2); AES-GCM, ChaCha20-Poly1305 or AES-CTR; HMAC-SHA2. Host keys Ed25519, ECDSA, or RSA signed with SHA-2. The algorithms based on SHA-1, DSA keys and CBC ciphers are refused, with no setting to accept them. | The host key must be the **Trusted host key** selected in the store: the connector refuses any other one before sending its credentials. It cannot be turned off. |

## OPC UA {#opc-ua}

The South and North OPC UA connectors secure their channel with the OPC UA security modes and policies, not with TLS.

| Setting         | Values offered                                                                                                                                                                                                                                                                                               | Default for a new connector |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| Security mode   | `None`, `Sign`, `Sign and encrypt`                                                                                                                                                                                                                                                                           | `Sign and encrypt`          |
| Security policy | `None`, `Basic256`, `Basic128Rsa15`, `Basic256Sha256`, `Aes128_Sha256_RsaOaep`, `Aes256_Sha256_RsaPss`                                                                                                                                                                                                       | `Basic256Sha256`            |
| Certificate     | A certificate of the store with an RSA key, presented by OIBus to the server. To select with `Sign` and `Sign and encrypt`; otherwise a certificate generated in memory, which changes at each start, and OIBus [warns](./oibus-security.md#security-warnings) while a connector in these modes selects none | –                           |

- The connectors created before 4.0 keep their security mode and policy.
- With the security mode `None`, nothing is signed nor encrypted, and the certificate of the server is not checked. A
  password is only protected if the user token policy of the server encrypts it. OIBus
  [warns](./oibus-security.md#security-warnings) about it in the form, in the logs and on the home page.
- With `Sign` or `Sign and encrypt`, the certificate of the server must be the **Trusted server certificate** selected
  in the store, or be issued by it: the connector refuses any other server. See
  [Server Identity](./oibus-security.md#server-identity).
- `Basic256` and `Basic128Rsa15` are deprecated by the OPC Foundation (SHA-1, RSA PKCS #1 v1.5), and OIBus warns about
  them like the security mode `None`. They are only kept for the servers which offer no other policy: prefer
  `Basic256Sha256`, `Aes128_Sha256_RsaOaep` or `Aes256_Sha256_RsaPss`.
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
  enable HTTPS on the proxy server. Then send **Strict-Transport-Security**, unless other services share the host name
  of OIBus over HTTP.
- Use TLS wherever the connector offers it: `https://`, `mqtts://` or `wss://` URLs, **Use encryption** on MSSQL,
  **SSL** on PostgreSQL, MySQL and Oracle, FTPS on FTP, the TLS protocol for syslog, an `https://` OIAnalytics host, Loki
  address and proxy.
- Validate internal servers against a **Trusted certificate** of the store rather than trusting them by other means, and
  replace **No validation** on the MSSQL connectors which still use it.
- Revoke, in the certificate store, the certification authorities of Node.js or of the operating system your
  installation must not trust.
- Do not turn off the validation in the connection strings of MongoDB, ODBC and OLE DB.
- Use the OPC UA security mode `Sign and encrypt` with `Basic256Sha256` or a newer policy, and select the certificate
  OIBus presents to the server.
- Do not set Node.js options lowering the TLS versions or the cipher suites (`NODE_OPTIONS`).
- Keep the connections which cannot be encrypted (the industrial protocols) on a segmented network, or behind a VPN or
  an encrypted tunnel.
