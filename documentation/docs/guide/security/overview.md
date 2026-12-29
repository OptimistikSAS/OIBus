---
title: OIBus security
sidebar_label: Security overview
description: How OIBus protects secrets, users, data and network connections, for the IT security teams who assess an OIBus installation.
keywords: [OIBus security, encryption, authentication, API token, session, TLS, server identity, hardening]
---

# OIBus security

OIBus encrypts the secrets it stores, authenticates every user and script, and checks the identity of the servers it connects to. This page is the reference on these protections, for an IT security team that assesses OIBus.

| Question                                          | Answer                                                                                                                       |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| How are the secrets stored?                       | Encrypted with AES-256-GCM. Passwords of users are hashed with Argon2id. See [Credential storage](#credential-storage).      |
| Who can sign in, and how?                         | Users with a login and a password, scripts with a scoped token. See [Authentication](#web-interface-authentication).         |
| Who can reach OIBus?                              | By default, only the machine OIBus runs on. See [Allowed addresses](#allowed-addresses).                                     |
| Which ports does OIBus open?                      | `2223` (web interface and API, HTTPS), and the port of the [proxy server](#proxy-server) when it is enabled.                 |
| How are the connections encrypted?                | See the [TLS inventory](./tls-inventory.md), which lists every connection OIBus accepts or opens.                            |
| How does OIBus know it talks to the right server? | It validates its certificate or its SSH host key before it sends any credential. See [Server identity](#server-identity).    |
| Under which account does OIBus run?               | An account of its own, without administrator rights. See [Service account](#service-account).                                |
| Where do the binaries come from?                  | Public source code, built by GitHub Actions, with an attestation and an SBOM. See [Software integrity](#software-integrity). |
| Who changed the configuration?                    | The [audit trail](../administration/audit-trail.mdx) records each change with its author.                                    |

## Credential storage {#credential-storage}

### Login passwords {#login-passwords}

OIBus never stores the password of a user, only its hash, in `oibus.db`. It uses **Argon2id** (64 MiB of memory, 3 iterations, 4 lanes, a random 16-byte salt), a function designed to resist brute-force attacks, including on GPUs.

When a new version of OIBus uses stronger parameters, the password is hashed again the next time the user signs in.

### Password policy {#password-policy}

A password has **8 to 128 characters**, of any kind. Following [NIST SP 800-63B](https://pages.nist.gov/800-63-4/sp800-63b.html), OIBus imposes no composition rule: a long passphrase is easier to remember and harder to guess.

Changing a password requires the current password of the user who makes the change, including when they change the password of another user. Users and passwords are managed from the web interface only, never through the public API.

### Default account {#default-account}

At its first start, OIBus creates the user **admin** with the password **pass**, unless the installation sets other credentials:

- with the options `-u` and `-p` of the installation scripts;
- with the environment variables `ADMIN_USERNAME` and `ADMIN_PASSWORD`.

As long as a user has the default password, OIBus only lets them change it. The web interface opens the password change right after the sign-in, and the API refuses any other request with an HTTP 403 response.

The launcher option [`--reset-password`](../administration/launcher.md#--reset-password) gives the default password back to the user **admin**.

### Connector secrets {#connector-secrets}

OIBus encrypts these secrets with **AES-256-GCM** before it stores them in `oibus.db`:

- the passwords, tokens and keys of the connectors, the history queries and their custom transformers;
- the tokens and the keys of the registration with OIAnalytics;
- the passwords of the upstream proxy and of Loki;
- the private keys of the certificates.

| Element    | Detail                                                                                                                                                   |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Key        | 256 bits, generated at the first start with a cryptographically secure generator, stored in `crypto.db`. HKDF-SHA256 derives the encryption key from it. |
| Nonce      | A random 96-bit nonce for each secret: two identical secrets never give the same encrypted value.                                                        |
| Integrity  | An authentication tag: an altered value is rejected, not decrypted.                                                                                      |
| Separation | The key and the encrypted secrets are in two databases. Both are needed to decrypt a secret.                                                             |

:::danger[Protect crypto.db]
Treat `crypto.db` like a private key file. If it is lost, OIBus can no longer decrypt any secret, and you must enter all of them again.
:::

### Memory dumps {#memory-dumps}

A memory dump helps to find a memory leak. A user writes one from the **Engine** page, and [OIAnalytics](../administration/oianalytics-registration.mdx#command-permissions) can request one when it has the permission. OIBus removes the secrets from it:

- The texts held in memory (secrets, settings, data) are replaced with `[redacted]` before the file is written.
- The structure of the memory remains: the objects, their size, what holds them, and the names of classes, functions and properties. A text used as the key of an object, such as an identifier, is one of these names. Check who you share a dump with.

A dump taken by the **operating system** holds the whole memory, secrets included:

- On Linux, the systemd unit written by `oibus-setup.sh` sets `LimitCORE=0`: no core dump is written when OIBus crashes. `systemctl cat oibus` shows whether your unit has this line, in its `[Service]` section.
- With Docker, add `--ulimit core=0` to the command.
- An administrator can always request a dump (`gcore`, Windows Task Manager). Treat such a file like `crypto.db`.

### Database layout {#database-layout}

OIBus stores its configuration and its state in SQLite databases, in its data folder:

| Database          | Contents                                                                                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `oibus.db`        | The configuration: connectors, items, scan modes, allowed addresses, users (hashed passwords), API tokens (hashed secrets), sessions, encrypted secrets. |
| `crypto.db`       | The key that protects the secrets, and the secret that signs the sessions.                                                                               |
| `logs/logs.db`    | The logs.                                                                                                                                                |
| `logs/metrics.db` | The metrics of the connectors and of the history queries.                                                                                                |
| `cache/cache.db`  | The progress of the South connectors: for each item, its last query, its last value and the instant reached.                                             |

The data waiting to be sent is in the folder of each North connector, under `cache/`: files, and a `metadata.db` database that describes them.

To restore an OIBus, you need `oibus.db` **and** `crypto.db`: back them up together.

### Service account {#service-account}

OIBus runs under an account of its own. This account only owns its data folder and the files the launcher replaces in the installation folder during an update. It has neither the rights of an administrator, nor access to the data of another OIBus instance.

| Installation                       | Account                                                                                                                              | To run as root or LocalSystem instead                                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| Linux (`oibus-setup.sh`)           | A system user named after the systemd unit (`oibus`, `oibus-<name>`), without login nor home. `-user <account>` selects another one. | `-user root`                                                                           |
| Windows (installer, `install.bat`) | The virtual account `NT SERVICE\<service name>`                                                                                      | Clear **Run the service under its own virtual account**, or use `-account LocalSystem` |
| Docker                             | The user `nonroot` of the image (uid and gid `65532`)                                                                                | `--user 0 -e OIBUS_RUN_AS=` (empty)                                                    |

Installing an instance again, or updating it, keeps its account. To change it, see [Upgrade OIBus](../getting-started/upgrade.mdx).

The **About** page shows the account in **Running user**. OIBus also sends it to OIAnalytics with its configuration.

#### Files and servers the account must reach {#service-account-access}

Give the account access to what the connectors use outside the data folder:

- **Folders**: the ones of the [Folder Scanner](../south-connectors/folder-scanner.mdx) and [File Writer](../north-connectors/file-writer.md) connectors.
- **Network shares**: on Windows, a virtual account reaches the network as the computer account (`DOMAIN\MACHINE$`), like LocalSystem.
- **Local OPC Classic servers**: when their DCOM permissions only allow `SYSTEM` and the administrators, grant access to the virtual account in `dcomcnfg`.
- **Ports below 1024**: on Linux, the account can listen on them, without any other privilege.

#### Account of the Docker container {#service-account-docker}

| Container started                                     | OIBus runs as                                                                                                              |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Without option                                        | `65532:65532`                                                                                                              |
| As root (`--user 0`)                                  | The account of `OIBUS_RUN_AS` (`uid` or `uid:gid`, `65532:65532` by default). The launcher first gives it the data folder. |
| As another user (`--user`, `runAsUser` of Kubernetes) | That user, who must be able to write the data folder.                                                                      |

Before it starts OIBus, the launcher checks that the account can write the data folder. If not, it stops with a message that explains how to grant the access. The folders mounted inside the data folder are left as they are. Those mounted for the connectors must be readable, or writable, by the account.

### File permissions {#file-permissions}

The data folder holds the configuration, the encrypted secrets and their key. The installers restrict its access:

| System          | Access to the data folder                                                                                                                                                                    |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux           | Mode `700`, owned by the [service account](#service-account).                                                                                                                                |
| Windows         | A new folder grants full control to `SYSTEM`, the administrators and the virtual account only, and inherits nothing from its parent. An existing folder only gets the virtual account added. |
| Linux and macOS | OIBus creates `oibus.db` and `crypto.db` for its user only (mode `600`).                                                                                                                     |

An administrator can then change these permissions, for example to let a backup agent read the folder.

On Windows, restrict an existing data folder the same way from an administrator command prompt:

```bat
icacls "C:\OIBusData" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "NT SERVICE\OIBus:(OI)(CI)F"
```

Running OIBus interactively with `go.bat` then requires an administrator command prompt. Keep `go.bat` for troubleshooting.

## Authentication {#web-interface-authentication}

Users sign in to the web interface and get a session. Scripts and other applications call the API with an API token.

| Method                     | Used by                          | Accepted on                                                    |
| -------------------------- | -------------------------------- | -------------------------------------------------------------- |
| [Session](#sessions)       | The web interface                | The public API (`/api`) and the internal API (`/internal/api`) |
| [API token](#api-tokens)   | Scripts and integrations         | The public API (`/api`) only                                   |
| Login and password (Basic) | The sign-in of the web interface | The sign-in only: any other request gets an HTTP 401 response  |

### Sessions {#sessions}

The sign-in exchanges the login and the password for a session, stored in `oibus.db`. The browser receives a **JWT signed with HS256**, which only carries the identifier of the session. The token is signed with a random 256-bit secret stored in `crypto.db` and used for nothing else. OIBus checks the signature and the session on every request, and rejects any other algorithm.

A session ends when:

- its user **signs out**: the token is refused from then on, even if it was copied;
- it **expires**, after the [authentication duration](../administration/engine-settings.mdx#authentication-duration) (7 days by default, from 1 hour to 30 days);
- the **password** of its user changes: all the sessions of this user end;
- someone **ends** it from the list of sessions, or deletes its user.

The **Sessions** section of the **My account** page lists your active sessions, with their browser, their start and expiry dates, and the date and address of their last use (updated at most once a minute). End any session you do not recognise. **Show the sessions of all users** lists the sessions of every user, which any user can end.

The [audit trail](../administration/audit-trail.mdx) records the sessions that are ended and the sign-outs, not the sign-ins. Behind a reverse proxy, the address shown is the address of the proxy.

### API tokens {#api-tokens}

A script calls the [OIBus API](../../api/index.mdx) with an **API token** rather than with a password. Each user creates and revokes their own tokens in the **API tokens** section of the **My account** page. Send the token in the `Authorization` header:

```bash
curl https://localhost:2223/api/engine/info -H "Authorization: Bearer oibus_…"
```

| Property       | Detail                                                                                                                                                                             |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Rights**     | The token acts as its user, limited to its scopes. A request outside them gets an HTTP 403 response.                                                                               |
| **Reach**      | Public API only. A token can neither sign in, nor manage users and passwords, nor create other tokens.                                                                             |
| **Expiry**     | 30 days, 90 days, 1 year, a date of your choice, or never.                                                                                                                         |
| **Revocation** | Effective from the next request. The tokens of a deleted user are deleted too.                                                                                                     |
| **Secret**     | A random 256-bit value that starts with `oibus_`, shown once. OIBus only stores its SHA-256 hash and its first characters. If you lose it, revoke the token and create another.    |
| **Tracking**   | OIBus records the date and address of the last use (at most once a minute). The audit trail shows the name of the token next to its user, and records its creation and revocation. |

The scopes of a token:

| Group     | Scope                                               | Allows                                                                                                                                               |
| --------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read      | **Configuration** (`read:config`)                   | Read the connectors, history queries, items, scan modes, transformers, certificates, engine settings and registration, and export the configuration. |
| Read      | **Metrics** (`read:metrics`)                        | Read the metrics of the engine, the connectors and the history queries, and their history.                                                           |
| Read      | **Data** (`read:data`)                              | Read the last values of the South items, which are process data.                                                                                     |
| Read      | **Logs** (`read:logs`)                              | Search the logs.                                                                                                                                     |
| Operate   | **Operate OIBus** (`operate:oibus`)                 | Start and stop the connectors and the history queries, restart OIBus.                                                                                |
| Configure | **Data flow** (`write:data-flow`)                   | Create, update and delete the connectors, history queries, items and scan modes, and trust the identity of their servers.                            |
| Configure | **Custom code** (`write:custom-code`)               | Create, update and delete the custom transformers, which run code.                                                                                   |
| Configure | **Engine settings** (`write:engine`)                | Update the general, transformation, proxy and logger settings.                                                                                       |
| Configure | **Access** (`write:access`)                         | Update the web server settings, which decide who can reach OIBus.                                                                                    |
| Configure | **Certificates** (`write:certificates`)             | Change the certificate store, and export the private keys of its certificates.                                                                       |
| Configure | **OIAnalytics registration** (`write:registration`) | Register OIBus with OIAnalytics, and update or remove its registration.                                                                              |
| Push      | **Push content** (`push:content`)                   | Send data to the North connectors with the [content endpoints](../administration/engine-settings.mdx#content-endpoints).                             |

Presets select the usual scopes: **Read only**, **Monitoring** (configuration, metrics, logs, and operating OIBus), **Full configuration** (every scope but **Push content**) and **Push content**, which is enough for the North REST connector of another OIBus. Importing a whole configuration and resetting the metrics are only possible in the web interface.

:::tip
Give each script its own token, with the fewest scopes it needs. Call OIBus over HTTPS, or from the machine it runs on (`localhost`), so that the token never crosses the network in clear.
:::

### Failed authentication limits {#failed-authentication-limits}

OIBus limits the failed sign-ins, to stop password guessing:

| Limit, in 15 minutes                | Failures |
| ----------------------------------- | -------- |
| One IP address, with the same login | 10       |
| One IP address, with any login      | 50       |
| One login, from any address         | 100      |

Beyond a limit, OIBus refuses the sign-ins of the address or of the login without checking the password. The HTTP 429 response has a `Retry-After` header. The block ends 15 minutes after the first failure.

- Successful sign-ins are not counted.
- The two totals (50 and 100) do not apply to a login from an address it already signed in from: the failures of others do not block it there.
- The addresses of the machine itself (loopback) are only limited per login, because all the clients of a local reverse proxy come from them.
- The response, and the time it takes, are the same whether the login exists or not.

The [proxy server](#proxy-server) counts the failures of its clients separately, with the two limits per address, loopback included. Saving its settings resets them.

## Allowed addresses {#allowed-addresses}

A new OIBus only accepts connections from its own machine. To open it to others, list their addresses. The web server, the content endpoints (`/api/content`) and the proxy server each have their own list.

OIBus checks the address before the authentication, and refuses an address that is not in the list with an HTTP 403 response. It accepts IP addresses and CIDR ranges, in IPv4 and IPv6. See [Allowed addresses](./allowed-addresses.mdx).

## Proxy server {#proxy-server}

OIBus can act as a [proxy server](../administration/engine-settings.mdx#proxy-server) for other machines. It is disabled by default. Each request goes through these checks, in this order:

| Check                    | Detail                                                                                                                           |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| **Allowed addresses**    | Only the [allowed addresses](#allowed-addresses) of the proxy server reach it (HTTP 403 otherwise).                              |
| **Authentication**       | Clients authenticate with a username and a password, required to enable the proxy server (HTTP 407 otherwise).                   |
| **Allowed destinations** | Requests only go to the [allowed destinations](../administration/engine-settings.mdx#allowed-destinations) (HTTP 403 otherwise). |
| **Machine of OIBus**     | `localhost` and the loopback addresses are only reached when a destination names them, not with `*` nor a wildcard.              |

OIBus logs each request at the `trace` level, without the credentials (see [Connection logs](../administration/engine-settings.mdx#connection-logs)). Serve the proxy server over [HTTPS](../administration/engine-settings.mdx#proxy-server-https), so that the credentials of its clients do not cross the network in clear.

## Secrets entered in OIAnalytics {#oianalytics-secret-exchange}

A secret entered in OIAnalytics is encrypted **in the browser**, with the public key of the OIBus it is meant for (RSA-OAEP, 4096 bits):

- OIAnalytics never sees nor stores the secret in clear.
- Only this OIBus holds the private key that decrypts it.
- OIBus removes the secrets from the configuration it sends to OIAnalytics.

OIBus generates the key pair when it registers, and replaces it every 90 days. It keeps the previous private key, to decrypt the secrets entered just before a replacement.

This key pair is only used for this exchange: OIBus authenticates on OIAnalytics with [another key](../administration/oianalytics-registration.mdx#authentication-tokens). The certificate OIBus presents to OPC UA servers comes from the [certificate store](./certificates.md).

## Network security {#network-security}

OIBus serves its web interface over [HTTPS](../administration/engine-settings.mdx#https), on port 2223 by default, with a self-signed certificate it generates at its first start. To open the web interface to other machines in production:

1. [Replace the self-signed certificate](../administration/engine-settings.mdx#replacing-the-self-signed-certificate) with one issued by a certification authority your browsers trust.
2. List the machines that may reach port 2223 in the [allowed addresses](./allowed-addresses.mdx).
3. If a **reverse proxy** (nginx, Apache, Caddy) terminates TLS, block the direct access to port 2223 from outside the machine.
4. For an access from outside your network, use a **VPN** rather than exposing OIBus or the reverse proxy to the internet.

[Industrial networks](../concepts/industrial-networks.mdx#firewall-ports) explains which connections to open in the firewalls.

## Security warnings {#security-warnings}

OIBus accepts some insecure settings, because a trusted network, a tunnel or a proxy may already protect the connection. It warns about them in three places: the **Needs attention** list of the home page, the page of the connector or of the engine setting, and the logs.

| Warning                                           | Cause                                                                                                       | Fix                                                                                                    |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| The web server serves HTTP                        | HTTPS is disabled, or its certificate can no longer be loaded.                                              | [Enable HTTPS](../administration/engine-settings.mdx#https)                                            |
| The web server serves a self-signed certificate   | Its certificate is self-signed, like the one generated at the first start.                                  | [Replace it](../administration/engine-settings.mdx#replacing-the-self-signed-certificate)              |
| The proxy server serves HTTP                      | The clients of the proxy server send their credentials in clear.                                            | [Enable HTTPS](../administration/engine-settings.mdx#proxy-server-https)                               |
| The proxy server serves a self-signed certificate | Its clients cannot validate the certificate unless they trust it explicitly.                                | [Replace it](../administration/engine-settings.mdx#replacing-the-self-signed-certificate)              |
| OIAnalytics registration on an `http://` host     | The tokens, the commands and the data are sent in clear.                                                    | [Register on an `https://` host](../administration/oianalytics-registration.mdx#network-configuration) |
| Loki log export on an `http://` address           | The logs are exported with a username or a password.                                                        | [Use an `https://` address](../administration/engine-settings.mdx#loki)                                |
| A connector sends its credentials without TLS     | It authenticates on a connection that is not encrypted.                                                     | [Use a connection with TLS](#credentials-sent-in-clear)                                                |
| An OPC UA connector uses the security mode None   | No signature, no encryption, and the server is not authenticated.                                           | [Select **Sign and encrypt**](../south-connectors/opcua.mdx#security-settings)                         |
| An OPC UA connector uses a deprecated policy      | Basic256 and Basic128-RSA15 are deprecated by the OPC Foundation (SHA-1, RSA PKCS#1 v1.5).                  | [Select a recent policy](../south-connectors/opcua.mdx#security-settings)                              |
| An OPC UA connector selects no certificate        | It presents a certificate generated at each start of OIBus, so the server refuses OIBus after each restart. | [Select its certificate](../south-connectors/opcua.mdx#communication-certificate)                      |
| An OPC UA connector selects no user certificate   | It authenticates its user with a certificate, but none is selected: it cannot connect.                      | [Select its user certificate](../south-connectors/opcua.mdx#authentication-certificate)                |
| An MQTT connector selects no client certificate   | It authenticates with a certificate, but none is selected: it cannot connect.                               | [Select its client certificate](../south-connectors/mqtt.mdx#certificate-authentication)               |
| A connection string weakens TLS                   | A MongoDB, ODBC or OLE DB connection string turns off the validation of the certificate, or the encryption. | [Remove these options](#connection-strings-weakening-tls)                                              |

A connector often selects no certificate after an import of its configuration, which does not contain the private keys.

The home page shows the warnings of the enabled connectors and of the running history queries. OIBus logs a warning when the server starts or when the connector connects.

**Ignore** hides a warning that does not apply, for example the HTTP warning when a reverse proxy serves HTTPS. It is hidden for you only, and OIBus still logs it. It applies to one connector or one certificate: the warning comes back with another self-signed certificate. To see it again, open **Ignored security warnings** under the list, and select **Show again**.

### Credentials sent in clear {#credentials-sent-in-clear}

These settings send credentials without TLS:

| Connector                                                                                                         | Credentials sent in clear                                                                                       | Fix                                     |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| MQTT [South](../south-connectors/mqtt.mdx) and [North](../north-connectors/mqtt.md)                               | A username or a password on an `mqtt://`, `ws://` or `tcp://` URL                                               | Use an `mqtts://` or `wss://` URL       |
| REST [South](../south-connectors/rest.mdx) and [North](../north-connectors/rest.md)                               | An authentication (basic, bearer token or API key) on an `http://` host                                         | Use an `https://` host                  |
| InfluxDB [South](../south-connectors/influxdb.mdx) and [North](../north-connectors/influxdb.md), version 1        | A username or a password with the `http` protocol, which is the default                                         | Select the `https` protocol             |
| InfluxDB [South](../south-connectors/influxdb.mdx) and [North](../north-connectors/influxdb.md), versions 2 and 3 | A token on an `http://` URL                                                                                     | Use an `https://` URL                   |
| FTP [South](../south-connectors/ftp.mdx) and [North](../north-connectors/ftp.md)                                  | A username or a password with the encryption `None (plain FTP)`                                                 | Select explicit or implicit FTPS        |
| [MongoDB South](../south-connectors/mongodb.mdx)                                                                  | A username on a `mongodb://` connection string without `tls=true`, or on any connection string with `tls=false` | Add `tls=true`, or use `mongodb+srv://` |
| [Azure Blob North](../north-connectors/azure-blob.md)                                                             | A SAS token on an `http://` custom URL                                                                          | Use an `https://` custom URL            |

By default, MongoDB does not send the password itself (SCRAM). Without TLS, the authentication exchange, the queries and their results are still readable on the network.

### Connection strings weakening TLS {#connection-strings-weakening-tls}

The [MongoDB](../south-connectors/mongodb.mdx), [ODBC](../south-connectors/odbc.mdx) and [OLE DB](../south-connectors/oledb.mdx) South connectors pass their connection string to a driver. The driver sets up TLS and validates the certificate with its own trust store, not with the certificate store of OIBus. OIBus warns when the connection string contains one of these options, whatever its case:

| Connector and database                                | Option                                                                                              | Effect                                                                        |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| MongoDB                                               | `tlsAllowInvalidCertificates=true`, `tlsInsecure=true`                                              | The certificate of the server is not validated.                               |
| MongoDB                                               | `tlsAllowInvalidHostnames=true`                                                                     | The name of the server is not checked against its certificate.                |
| MongoDB                                               | `tls=false`, `ssl=false`                                                                            | No TLS, even with `mongodb+srv://`.                                           |
| ODBC, OLE DB: SQL Server                              | `TrustServerCertificate=yes` (or `true`, `1`), `Trust Server Certificate=True`                      | The certificate of the server is not validated.                               |
| ODBC, OLE DB: SQL Server                              | `Encrypt=no` (or `false`, `optional`, `0`), `Use Encryption for Data=Optional` (or `False`)         | No encryption, unless the server requires it.                                 |
| ODBC, OLE DB: PostgreSQL, MySQL                       | `SSLMode=disable`, `allow` or `prefer` (`sslmode`, `SSL Mode`, `SSL-MODE`; `DISABLED`, `PREFERRED`) | No TLS, or TLS only when the server offers it, without validation.            |
| ODBC, OLE DB: PostgreSQL, MySQL                       | `SSLMode=require` (`REQUIRED`)                                                                      | TLS, without validation of the certificate.                                   |
| ODBC: Simba drivers (Databricks, Spark, Hive, Impala) | `AllowSelfSignedServerCert=1`, `AllowHostNameCNMismatch=1`, `CAIssuedCertNamesMismatch=1`           | A self-signed certificate is accepted, or the name of the server not checked. |
| ODBC: Snowflake                                       | `insecure_mode=true`                                                                                | The revocation of the certificate is not checked.                             |
| ODBC, OLE DB: Oracle                                  | `SSL_SERVER_DN_MATCH=no` (or `false`, `off`), in an Easy Connect string or a connect descriptor     | The name of the server is not checked against its certificate.                |

Remove these options, and make the driver trust the certification authority of the server instead:

| Database   | Where to add the certification authority                               |
| ---------- | ---------------------------------------------------------------------- |
| SQL Server | The certificate store of the system (the Windows one on Windows)       |
| MongoDB    | The file given by `tlsCAFile`                                          |
| PostgreSQL | The file given by `sslrootcert`, with `sslmode=verify-full`            |
| MySQL      | See the documentation of the driver, and use `SSLMODE=VERIFY_IDENTITY` |

OIBus only looks for these options. It cannot tell whether a driver encrypts the connection by default, and it does not read the settings of a data source named with `DSN=`.

## Server identity {#server-identity}

:::concept[Why check the identity of a server?]
Encryption protects a conversation from the outside, but it does not tell who is at the other end. Another machine could take the address of the server and collect the credentials and the data.

A server therefore presents a certificate, or an SSH host key, that nobody else can present. The client compares it with what it trusts: either this exact certificate or key, or the certification authority that issued it.

Two certificates are easy to compare through their fingerprint, a short code computed from their content.
:::

OIBus checks the identity of a server before it sends any credential. What it checks depends on the connector:

| Connectors                                                                                                                                                                   | Identity                  | Trusted by default                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | -------------------------------------------------------------------------------- |
| OPC UA, with the security mode `Sign` or `Sign and encrypt`                                                                                                                  | Certificate of the server | None: select the **Trusted server certificate**                                  |
| SFTP                                                                                                                                                                         | SSH host key              | None: select the **Trusted host key**                                            |
| REST, OIAnalytics, MQTT, Azure Blob, FTP, InfluxDB, PostgreSQL, SQL Server, MySQL / MariaDB and Oracle (thin mode), when they use TLS, and the registration with OIAnalytics | Certificate of the server | The certification authorities of the [standard validation](#standard-validation) |
| Loki and syslog log exports, when they use TLS                                                                                                                               | Certificate of the server | The certification authorities of the standard validation                         |

The [TLS inventory](./tls-inventory.md) details each connection. A TLS connector can also select a **Trusted certificate** of the [certificate store](./certificates.md#importing-a-trusted-certificate): a certification authority, or the certificate of the server itself.

**Trusting an identity.** When a server presents an identity that is not trusted yet, OIBus shows it as you test, save or start the connector: SHA-256 fingerprint and, for a certificate, subject, issuer, validity and names.

1. Compare the fingerprint with the one the server shows: in its certificate, or with `ssh-keygen -l -f <host key file>` on an SFTP server.
2. Select **Trust this identity**. OIBus adds the certificate or the key to the certificate store and selects it in the connector.

Until then, a connection test stops after this check. You can also save or start the connector without trusting the server: it waits until the server is trusted. The identity of OIAnalytics is reviewed on the page of the registration, and the one of Loki or syslog in the [logging settings](../administration/engine-settings.mdx#loki).

**When the identity changes.** The certificate or the key of the server was renewed, or another machine impersonates it. The connector refuses to connect and stops retrying. The home page lists it, and its page shows the new identity: **Review and trust** accepts it and restarts the connector. OIBus never accepts a new identity by itself.

**When a certificate expires.** When the certificate of the server, or the certification authority you trust, has expired, there is no new identity to review: the connector logs which certificate to renew, and keeps retrying. The connection test gives the same reason. See [Validity](./certificates.md#validity).

**Revocation.** OIBus refuses a certificate or a key [revoked](./certificates.md#revoking-a-certificate) in the store, whatever the validation, until it is reinstated.

**Traceability.** The page of the connector shows the trusted entry, who added it and when. OIBus logs each identity it is told to trust. The trusted entries are part of the [exported configuration](../administration/config-export-import.mdx).

**From OIAnalytics.** OIAnalytics shows the identity of a server when it tests a connection. It can trust it only with the [permissions](../administration/oianalytics-registration.mdx#command-permissions) **Data flow**, **Manage certificates** and **Connect to data sources**.

### Standard validation {#standard-validation}

The **Standard** validation works like a browser: it checks the certificate, its chain up to a trusted certification authority, its validity dates and its host name. It trusts:

- the certification authorities bundled with Node.js (the list of Mozilla, the same on every machine);
- the certification authorities of the operating system;
- the ones of the environment variable `NODE_EXTRA_CA_CERTS`.

| Operating system | Where OIBus reads the certification authorities                                                                                                                                                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows          | The **Trusted Root Certification Authorities**, **Intermediate Certification Authorities** and **Trusted People** stores of the local computer, including the certificates deployed by Group Policy, and the trusted root and intermediate ones of the account running OIBus |
| macOS            | The certificates of the keychains trusted for SSL (**Always Trust**)                                                                                                                                                                                                         |
| Linux            | The file `/etc/ssl/cert.pem` and the folder `/etc/ssl/certs` (filled by `update-ca-certificates` on Debian and Ubuntu, linked to `/etc/pki/tls/certs` on Red Hat), or the ones of the environment variables `SSL_CERT_FILE` and `SSL_CERT_DIR`                               |

- OIBus reads them once, when it starts: restart it after you add one. The [general settings](../administration/engine-settings.mdx#standard-certificate-validation) of the engine show how many were loaded. If the ones of the operating system cannot be read, OIBus logs it and trusts the others.
- OIBus always reads the ones of the operating system, whatever `NODE_USE_SYSTEM_CA`. Ignore an error message that advises to run Node.js with `--use-system-ca`.
- To stop trusting one, [revoke it](./certificates.md#certification-authorities) in the certificate store. The certificates the operating system distrusts (**Untrusted Certificates** on Windows, **Never Trust** on macOS) are not refused for that reason: revoke them in OIBus too.
- The **Trusted certificate** validation only trusts the certificate you select, never these certification authorities.

## Connections through a proxy {#proxy}

The REST, OIAnalytics, Amazon S3, Azure Blob and Azure Data Explorer connectors, and the [registration with OIAnalytics](../administration/oianalytics-registration.mdx#network-configuration), can send their requests through a proxy. Enable **Use a proxy**, then set the **Proxy URL** and, if the proxy requires them, the **Username** and the **Password**. The URL starts with `http://` or `https://`: OIBus refuses any other scheme.

| Proxy URL  | Connection to the proxy                                        | Requests to an `https://` server              | Requests to an `http://` server |
| ---------- | -------------------------------------------------------------- | --------------------------------------------- | ------------------------------- |
| `http://`  | In clear, credentials of the proxy included                    | Encrypted end to end, in a tunnel (`CONNECT`) | In clear                        |
| `https://` | Encrypted, credentials included, and OIBus validates the proxy | Encrypted end to end, in a tunnel (`CONNECT`) | Encrypted up to the proxy       |

[Industrial networks](../concepts/industrial-networks.mdx#proxy) explains what a proxy is.

### HTTPS proxy {#https-proxy}

With an `https://` proxy, OIBus validates the certificate of the proxy with the setting **Proxy certificate validation**:

- **Standard**: against the certification authorities of the [standard validation](#standard-validation).
- **Trusted certificate**: against the certificate you select in the [certificate store](./certificates.md#importing-a-trusted-certificate). This is either the certification authority of the proxy, which also requires the right host name, or the certificate of the proxy itself, which must match exactly.

OIBus refuses a proxy whose certificate is not trusted or is [revoked](./certificates.md#revoking-a-certificate): the requests and the connection tests fail with a certificate error. The connection test does not offer to trust the certificate of a proxy: import it into the certificate store, then select it.

This validation comes in addition to the one of the server behind the proxy.

The [proxy server](../administration/engine-settings.mdx#proxy-server-https) of another OIBus that serves HTTPS is an `https://` proxy: trust its self-signed certificate, or the certification authority that issued it.

## Data source access {#data-source-access}

Give OIBus only the rights it needs on the systems it connects to:

- Create a **dedicated account** for OIBus. Do not reuse an account shared with other tools.
- Grant **read-only permissions** for the South connectors that only query data.
- Restrict the account to the databases, tags or topics it needs.
- Prefer **keys, certificates or tokens** over passwords where the protocol supports them.
- Renew the credentials periodically, and update them in the settings of the connectors.

## Software integrity {#software-integrity}

| Guarantee                      | Detail                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Open source**                | The source code is on [GitHub](https://github.com/OptimistikSAS/OIBus). The team reviews every change before it is merged. You can audit the code and compile OIBus yourself.                                                                                                                                                                          |
| **Official builds**            | GitHub Actions builds the binaries from the tagged source code. The [workflows](https://github.com/OptimistikSAS/OIBus/actions) are public.                                                                                                                                                                                                            |
| **Signed binaries**            | The Windows executables and the installer are signed. The Linux binaries come with detached signatures.                                                                                                                                                                                                                                                |
| **Dependency monitoring**      | Renovate and Dependabot track the versions of the dependencies and their known vulnerabilities.                                                                                                                                                                                                                                                        |
| **Software Bill of Materials** | Each stable release ships a CycloneDX inventory of its components. See [Software Bill of Materials](./sbom.md).                                                                                                                                                                                                                                        |
| **Build provenance**           | Each release archive has a [build provenance attestation](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations/using-artifact-attestations-to-establish-provenance-for-builds), signed with Sigstore. It proves that the release workflow of the OIBus repository built the archive from the tag of its version. |

Check an archive yourself:

```bash
gh attestation verify <archive> --repo OptimistikSAS/OIBus
```

**Remote updates.** Before it sends an update, OIAnalytics checks the attestation of the archive, and sends its SHA-256 digest with the command. OIBus installs the archive only if:

- the digest of the downloaded archive is the one OIAnalytics sent;
- it reached OIAnalytics on an `https://` host whose certificate it validated.

Otherwise it refuses the update: the command fails and the logs give the reason. See [Version upgrade process](../administration/oianalytics-registration.mdx#version-upgrade-process).

## Reporting a vulnerability {#reporting-a-vulnerability}

Report a vulnerability privately, never in a public GitHub issue. See [Vulnerability reporting and security updates](./vulnerability-disclosure.md).
