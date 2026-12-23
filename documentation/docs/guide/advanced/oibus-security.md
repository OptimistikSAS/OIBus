---
sidebar_position: 3
---

# OIBus Security

## Credential Storage {#credential-storage}

### Login Passwords {#login-passwords}

User passwords are hashed with **Argon2id** (64 MiB of memory, 3 iterations, 4 lanes, a random 16-byte salt)
before being stored in `oibus.db`. The plaintext password is never persisted — only the hash. Argon2 is a
memory-hard hashing function designed to resist brute-force and GPU-accelerated attacks. When a newer OIBus
hashes passwords with stronger parameters, a password is hashed again with them the next time its user logs in.

### Password Policy {#password-policy}

Following [NIST SP 800-63B](https://pages.nist.gov/800-63-4/sp800-63b.html), a password must have from **8 to 128
characters**, of any kind. OIBus imposes no composition rule (uppercase letter, digit, special character…): a
long passphrase is both easier to remember and harder to guess.

Changing a password requires the current password of the user who changes it: their own, and theirs too when
they change the password of another user. The users and their passwords are managed from the web interface only,
never through the public API.

### Default Account {#default-account}

At its first start, OIBus creates an **admin** account with the password **pass**, unless the installation sets
other credentials (the `-u` and `-p` options of the installation scripts, or the `ADMIN_USERNAME` and
`ADMIN_PASSWORD` environment variables). The launcher option `--reset-password` also gives the **admin** account
this default password back.

As long as an account has the default password, OIBus only lets it change its password: the web interface opens
the password change right after login, and the API refuses any other request with an HTTP 403 response. This also
applies to the accounts that still have the default password when OIBus is upgraded.

### Connector Secrets {#connector-secrets}

Passwords, tokens, and API keys configured in South and North connectors, and the secret options of
their custom transformers — as well as the OIAnalytics registration tokens and keys, the forward proxy
and Loki passwords, and the private keys of the certificates — are encrypted at rest using **AES-256-GCM**:

- A 256-bit key is generated with a cryptographically secure random number generator during OIBus
  initialisation, and stored as a base64 string in **`crypto.db`** — a separate SQLite database from the
  main configuration database. The encryption key is derived from it with HKDF-SHA256.
- Each secret is encrypted with its own random 96-bit nonce, so two identical secrets never give the same
  encrypted value, and carries an authentication tag, so an altered value is rejected instead of being
  decrypted.
- Encrypted secrets are stored in **`oibus.db`** and can only be decrypted when both databases are
  present.

:::danger Protect crypto.db
If `crypto.db` is deleted or lost, OIBus can no longer decrypt any connector secret. All secrets must
be re-entered after restarting OIBus. Treat `crypto.db` with the same care as a private key file.
:::

### Memory Dumps {#memory-dumps}

To connect to its servers, OIBus decrypts secrets in its memory. The memory dumps it writes, from its **Engine** page or
for [OIAnalytics](../installation/oianalytics.mdx#command-permissions), help to find a memory leak without them:

- The texts held in memory (secrets, settings, data) are replaced with `[redacted]` before the file is written.
- The structure of the memory is kept: the objects, their size, what holds them, and the names of the classes, functions
  and properties. A text used as the key of an object, such as an identifier, is one of these names: check who you share
  a dump with.

A dump taken by the operating system holds the whole memory, secrets included. On Linux, the systemd unit written by
`oibus-setup.sh` sets `LimitCORE=0`: no core dump is written when OIBus crashes. Add this line to the `[Service]` section
of a unit which does not have it (`systemctl cat oibus` shows it), or `--ulimit core=0` to the Docker command. A dump
requested by an administrator (`gcore`, or the Windows Task Manager) cannot be prevented: treat it like `crypto.db`.

### Database Layout {#database-layout}

OIBus uses five SQLite databases:

| Database         | Contents                                                                                                                                                 |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`oibus.db`**   | All configuration: connectors, items, scan modes, allowed addresses, users (hashed passwords), API tokens (hashed secrets), sessions, encrypted secrets. |
| **`crypto.db`**  | Key from which the AES-256-GCM key that encrypts/decrypts the secrets is derived.                                                                        |
| **`logs.db`**    | Runtime log entries. Stored under the `logs/` subfolder.                                                                                                 |
| **`metrics.db`** | South/North/history-query runtime metrics, updated on every scan and every North send. Stored under the `logs/` subfolder.                               |
| **`cache.db`**   | South connector cache (values pending transmission to North connectors). Stored under the `cache/` subfolder.                                            |

Backing up both `oibus.db` and `crypto.db` together is necessary for a complete, restorable snapshot.

### Service Account {#service-account}

A new installation runs OIBus under an account of its own, which only owns its data folder and what the launcher
changes in its installation folder to install the updates. A flaw in OIBus then gives neither the rights of an
administrator on the host, nor access to the data of another instance.

On Linux and Windows, an existing instance keeps the account it runs under (root, LocalSystem) when it is installed
again or updated: its connectors may need files that only this account reaches. It moves to an account of its own only
when asked. The Docker image runs OIBus as a user of its own.

| Installation                       | Account of a new installation                                                                                                                         | To move an existing instance to it                                            | To run as root or LocalSystem                                                        |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Linux (`oibus-setup.sh`)           | A system user named after the systemd unit (`oibus`, `oibus-<name>`), without login nor home, removed with the instance when the installer created it | `-user <unit name>` (`-user oibus`), or `-user <account>` for another account | `-user root`                                                                         |
| Windows (installer, `install.bat`) | The virtual account `NT SERVICE\<service name>`                                                                                                       | Answer **Yes** when the installer asks, or `-account virtual`                 | Uncheck **Run the service under its own virtual account**, or `-account LocalSystem` |
| Docker                             | The `nonroot` user of the image (uid and gid `65532`)                                                                                                 | Start the container once with `--user 0`                                      | `--user 0 -e OIBUS_RUN_AS=` (empty)                                                  |

In Docker, OIBus runs as the `nonroot` user of the image (`65532:65532`). Before starting OIBus, the launcher checks it
can write the data folder: when it cannot (the volume of an older image, which ran as root, or a host folder of another
owner), it stops with a message telling how to give it.

A container started as root (`--user 0`) gives the data folder to the account of `OIBUS_RUN_AS` (`uid` or `uid:gid`,
`65532:65532` in the image), then runs OIBus as this account: starting once with `--user 0` moves the volume of an older
image. Folders mounted inside the data folder are left as they are. With `OIBUS_RUN_AS` empty, OIBus keeps running as
root.

A container started as another user (`--user`, `runAsUser` of Kubernetes) runs as that user, which must be able to write
the data folder. The folders and files mounted for the connectors (folders scanned or written, certificates) must be
readable, or writable, by the account running OIBus.

The **About** page shows the account OIBus runs under (**Running user**), and OIBus sends it to OIAnalytics with its
configuration.

The account can change the binaries the launcher runs, but not the scripts and programs an administrator runs from
the installation folder (`go.sh`, `oibus-uninstall.sh`, `go.bat`, the uninstaller). On Linux, it can still listen on
ports below 1024, without any other privilege, and two instances never share the account named after them. On Windows,
`go.bat` runs, as the administrator starting it, binaries the service account can change: keep it for troubleshooting.

The account must reach what the connectors read or write outside the data folder:

- The folders of the Folder Scanner South connector and of the File Writer North connector, and the network shares. On
  Windows, a virtual account reaches the network as the computer account (`DOMAIN\MACHINE$`), as LocalSystem does.
- On Windows, a local OPC Classic server whose DCOM permissions only allow `SYSTEM` and the administrators: grant the
  virtual account access in `dcomcnfg`, or keep running as LocalSystem.

### File Permissions {#file-permissions}

The data folder holds the configuration (password hashes, encrypted secrets), the key of the secrets and the private
key of OIBus. The installers restrict its access to the account running OIBus, and otherwise leave it to the
administrator, who may change it (for instance to let a backup agent read it):

- On Linux, the installer gives the data folder, new or existing, to the [account of the service](#service-account), with
  mode `700`.
- On Windows, the installers create a new data folder with an access control list granting full control to `SYSTEM`,
  the administrators and the virtual account of the service only, without the permissions inherited from its parent
  folder. To an existing data folder, they only add the virtual account.
- On Linux and macOS, OIBus creates `oibus.db` and `crypto.db` for its user only (mode `600`). The upgrade to OIBus 4.0
  restricts those created before once.

On Windows, restrict an existing data folder the same way from an administrator command prompt:

```bat
icacls "C:\OIBusData" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "NT SERVICE\OIBus:(OI)(CI)F"
```

Running OIBus interactively (`go.bat`) then requires an administrator command prompt.

## Web Interface Authentication {#web-interface-authentication}

The OIBus web interface and API support two authentication methods:

### Sessions {#sessions}

Signing in to the web interface starts a **session**, stored by OIBus in `oibus.db`. The sign-in is the only request
that takes the login and the password of a user (with HTTP Basic authentication), which it exchanges for a session: the
browser receives a **JWT signed with HS256** (HMAC-SHA256), which only carries the identifier of the session. The token:

- Is signed with a random 256-bit secret generated by OIBus and stored in `crypto.db`, used for nothing else, and is
  verified on every request with the same secret: a token signed otherwise, or with another algorithm, is rejected.
- Is accepted as long as its session is active. A session ends:
  - when its user **logs out**: its token is refused from then on, even if it was copied before;
  - when it **expires**, after the [authentication duration](../engine/engine-settings.mdx#authentication-duration)
    (7 days by default, from 1 hour up to 30 days);
  - when the **password** of its user changes: every session of the user ends. Each session keeps a fingerprint of the
    password hash of its user (never the hash itself);
  - when it is **ended** from the list of the sessions, or when its user is deleted.

The **Sessions** section of the **My account** page lists the active sessions of the user: the browser and the operating system they
started from (the full description of the browser is shown on hover), when they started, when and from which address
they were last used (at most once a minute), and when they expire. Any of them can be ended, the current one included,
which signs the user out: end a session you do not recognise, or one left open on a shared computer.

**Show the sessions of all users** lists the sessions of every user. Like the users themselves, which any user manages,
the session of any user can be ended, for instance to sign out a user who left, before deleting their account.

Ending a session, or logging out, is recorded in the [audit trail](../engine/audit-trail.mdx) with the user who ended it.
Signing in is not. The address shown is the one connecting to OIBus: behind a reverse proxy, the address of the proxy.

### API Tokens {#api-tokens}

Scripts and integrations call the [OIBus API](../../api/index.mdx) (`/api`) with an **API token**, rather than with the
password of a user. Each user creates and revokes their own tokens from the **API tokens** section of the **My account** page. A token:

- **Acts as its user**, limited to its **scopes**, one or more of:

  | Group     | Scope                                               | Allows                                                                                                                                                 |
  | --------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | Read      | **Configuration** (`read:config`)                   | Reading the connectors, history queries, items, scan modes, transformers, certificates, engine settings and registration, exporting the configuration. |
  | Read      | **Metrics** (`read:metrics`)                        | Reading the metrics of the engine, the connectors and the history queries, and their history.                                                          |
  | Read      | **Data** (`read:data`)                              | Reading the last values of the South items, which are process data.                                                                                    |
  | Read      | **Logs** (`read:logs`)                              | Searching the logs.                                                                                                                                    |
  | Operate   | **Operate OIBus** (`operate:oibus`)                 | Starting and stopping the connectors and the history queries, restarting OIBus.                                                                        |
  | Configure | **Data flow** (`write:data-flow`)                   | Creating, updating and deleting the connectors, history queries, items and scan modes, trusting the identity of their servers.                         |
  | Configure | **Custom code** (`write:custom-code`)               | Creating, updating and deleting the custom transformers, which run code.                                                                               |
  | Configure | **Engine settings** (`write:engine`)                | Updating the general, transformation, proxy and logger settings of the engine.                                                                         |
  | Configure | **Access** (`write:access`)                         | Updating the web server settings, which decide who can reach OIBus.                                                                                    |
  | Configure | **Certificates** (`write:certificates`)             | Changing the certificate store, exporting the private keys of its certificates.                                                                        |
  | Configure | **OIAnalytics registration** (`write:registration`) | Registering OIBus with OIAnalytics, updating or removing its registration.                                                                             |
  | Push      | **Push content** (`push:content`)                   | The [content endpoints](../engine/engine-settings.mdx#content-endpoints) (`/api/content`), sending data to North connectors.                           |

  Each endpoint of the [OIBus API](../../api/index.mdx) lists the scopes it requires, and a request outside the scopes of
  its token is refused with an HTTP 403 response. The form offers presets for the usual tokens: **Read only**,
  **Monitoring** (configuration, metrics and logs, and operating OIBus), **Full configuration** (every scope but
  **Push content**) and **Push content**, which is all a North REST connector of another OIBus sending data to this one
  needs. Importing a whole configuration and resetting the metrics are left to the web interface.

- Is **only accepted on the public API**: the web interface and its internal API (`/internal/api`) refuse it, so a token
  can neither sign in, nor manage the users and their passwords, nor create other tokens.
- **Expires** after the time chosen when creating it (30 days, 90 days, 1 year or a chosen date), or never. An expired
  token is refused, and shown as expired until revoked.
- Is refused from the next request on once **revoked**, and deleted with its user.
- Has a **secret shown once**, when it is created: it is a random 256-bit value, prefixed with `oibus_`, of which OIBus
  only stores a SHA-256 hash and the first characters (to tell the tokens apart). A lost secret cannot be retrieved:
  revoke the token and create a new one.

The token is sent in the `Authorization` header of each request:

```bash
curl https://localhost:2223/api/engine/info -H "Authorization: Bearer oibus_…"
```

OIBus records when and from which address each token was last used (at most once a minute), and the
[audit trail](../engine/audit-trail.mdx) shows the changes made with a token with its name next to its user, as well as
the creation and the revocation of the tokens.

The API does not accept the login and the password of a user (HTTP Basic authentication) apart from the sign-in of the
web interface: a request sending them is refused with an HTTP 401 response, which asks for a `Bearer` token.

:::tip
Give a script a token with the fewest scopes it needs, and call OIBus over HTTPS, or on the OIBus host itself
(`localhost`), so that the token is not transmitted over the network unencrypted.
:::

### Failed Authentication Limits {#failed-authentication-limits}

Verifying a password takes time and memory on purpose, so OIBus limits the failed sign-ins:

- an IP address may fail **10 times in 15 minutes** with the same login, and **50 times** in total;
- a login may fail **100 times in 15 minutes**, from any address.

Beyond that, the authentications of the address or of the login are refused with an HTTP 429 response (with a
`Retry-After` header), without checking the password, until 15 minutes have passed since their first failure.
Successful authentications are not counted: a user signing in with the right password is never slowed down, unless
their address or their login is blocked. The higher limit on a login stops a guessing spread over many addresses,
without letting a few of them lock an account out.
The host's own addresses (loopback) are only limited per login, since all the clients of a reverse proxy running on
the host come from them.
The two totals (50 per address, 100 per login) do not apply to a login from an address it has already signed in from:
the failures of others do not block it there.

The [proxy server](#proxy-server) counts the failures of its clients separately, with the two limits per address, which also
apply to the host's own addresses. Saving its settings resets them.

A failed authentication takes as long, and gets the same response, whether the login exists or not: it does not
tell which logins exist.

## Allowed Addresses {#allowed-addresses}

OIBus enforces IP-based access control at the HTTP request level, separately for each service it exposes: the web
server, the content endpoints (`/api/content`) and the proxy server each have their own list of allowed addresses.
Requests from an address that is not allowed on the service receive an HTTP 403 response before any authentication is
attempted.

Key behaviours:

| Behaviour               | Detail                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Localhost bypass**    | `127.0.0.1`, `::1`, and their other notations are always allowed, regardless of the lists.                          |
| **Separate lists**      | An address allowed to push content does not reach the web interface, nor the proxy server, and the reverse.         |
| **IP addresses, CIDR**  | Entries are IP addresses or CIDR ranges (`192.168.1.0/24`, `fd00::/8`); `::/0` allows every address.                |
| **IPv4 / IPv6**         | Both are supported. IPv4-mapped IPv6 addresses (e.g. `::ffff:192.168.1.1`) match the IPv4 entries transparently.    |
| **No self lock-out**    | Web server settings, or an imported configuration, no longer allowing the address of their user are rejected.       |
| **Disable for testing** | Pass `--ignoreIpFilters true` to `oibus-launcher` to bypass all address checks without modifying the configuration. |

See [Allowed Addresses](../engine/allowed-addresses.mdx) for configuration details.

## Proxy Server {#proxy-server}

The [proxy server](../engine/engine-settings.mdx#proxy-server) of OIBus relays requests from other machines: enabled,
it must not let anyone reach any host of the plant network. Its requests go through these checks, in order:

| Check                    | Detail                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| **Allowed addresses**    | Only the [allowed addresses](#allowed-addresses) of the proxy server reach it (HTTP 403 otherwise).                      |
| **Authentication**       | Clients authenticate with the username and password of the proxy server (HTTP 407 otherwise), required to enable it.     |
| **Allowed destinations** | Requests only go to the [allowed destinations](../engine/engine-settings.mdx#allowed-destinations) (HTTP 403 otherwise). |
| **Host of OIBus**        | `localhost` and the loopback addresses are only reached when a destination names them, not with `*` nor a wildcard.      |

Each request is logged at the `trace` level with the client address, the user, the destination and the result (see
[Connection Logs](../engine/engine-settings.mdx#connection-logs)), never with the credentials. Serve the proxy server
over [HTTPS](../engine/engine-settings.mdx#proxy-server-https) so that the credentials of its clients do not cross the
network in clear text.

## OIAnalytics Secret Exchange {#oianalytics-secret-exchange}

When secrets are entered or updated through OIAnalytics, they are encrypted **in the browser** before
being transmitted, using OIBus's RSA public key (RSA-OAEP, 4096-bit). This means:

- OIAnalytics never sees or stores plaintext secrets.
- Only OIBus, holding the matching private key, can decrypt them.
- When OIBus sends its configuration to OIAnalytics, all secret fields are stripped out before
  transmission.

The RSA key pair is generated during OIAnalytics registration, and OIBus replaces it by itself every
90 days, along with its tokens (see [Authentication Tokens](../installation/oianalytics.mdx#authentication-tokens)).
OIBus keeps the previous private key, so that the secrets entered through OIAnalytics just before a
replacement can still be decrypted.

The certificate OIBus presents to OPC UA® servers is selected in each OPC UA connector from the
[certificate store](../engine/certificates.md), where its private key is encrypted like the other secrets (see
[Communication Certificate](../south-connectors/opcua.mdx#communication-certificate)). It is distinct from the key pair
used for OIAnalytics secret exchange, and from the secret signing the tokens of the sessions.

## Network Security {#network-security}

A new OIBus serves its web interface over [HTTPS](../engine/engine-settings.mdx#https) (port 2223 by default), with
a self-signed certificate it generates at its first start. [Replace it](../engine/engine-settings.mdx#replacing-the-self-signed-certificate)
with a certificate issued by a CA your browsers trust to avoid the browser warnings, and keep an OIBus upgraded from a version before 4.0, which keeps serving HTTP,
from being reached over the network until HTTPS is enabled.

For production environments where the interface is accessed remotely:

1. Use the [allowed addresses](../engine/allowed-addresses.mdx) to restrict who can reach port 2223.
2. To terminate TLS in a **reverse proxy** (nginx, Apache, Caddy) instead, forward its requests to OIBus, and prevent
   direct access to port 2223 from outside the host.
3. For external access, prefer a **VPN** over exposing OIBus or the reverse proxy to the public internet.

The [TLS Inventory](./tls-inventory.md) lists every connection OIBus accepts or opens, with the TLS versions, the
cipher suites and the certificate validation of each.

## Security Warnings {#security-warnings}

OIBus warns while one of its servers lets credentials and data cross the network in clear, or presents a certificate no
certification authority vouches for, while it or one of its connectors sends credentials or tokens without TLS, while
an OPC UA® connector does not secure its connection or presents a certificate which changes at each start of OIBus,
while an MQTT or OPC UA connector lacks the certificate it authenticates with, and while the connection string of a connector turns
off the validation of the certificate of its server, or the encryption:

| Warning                                           | Cause                                                                                                                                                                                                                                                       | Fix                                                                                      |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| The web server serves HTTP                        | HTTPS is disabled (as in an OIBus upgraded from a version before 4.0), or its certificate can no longer be loaded                                                                                                                                           | [Enable HTTPS](../engine/engine-settings.mdx#https)                                      |
| The web server serves a self-signed certificate   | Its certificate is self-signed, like the one OIBus generates at its first start                                                                                                                                                                             | [Replace it](../engine/engine-settings.mdx#replacing-the-self-signed-certificate)        |
| The proxy server serves HTTP                      | The proxy server is enabled without HTTPS: its clients send their credentials in clear                                                                                                                                                                      | [Enable HTTPS](../engine/engine-settings.mdx#proxy-server-https)                         |
| The proxy server serves a self-signed certificate | Its clients can't validate the certificate unless they trust it explicitly                                                                                                                                                                                  | [Replace it](../engine/engine-settings.mdx#replacing-the-self-signed-certificate)        |
| OIAnalytics registration on an `http://` host     | OIBus is registered, or waits for its registration, on an `http://` host: its tokens and the commands are in clear                                                                                                                                          | [Register on an `https://` host](../installation/oianalytics.mdx#network-configuration)  |
| Loki log export on an `http://` address           | The logs are exported to Loki with a username or a password on an `http://` address                                                                                                                                                                         | [Use an `https://` address](../engine/engine-settings.mdx#loki)                          |
| A connector sends its credentials without TLS     | An MQTT, REST, InfluxDB, FTP or MongoDB connector authenticates without TLS                                                                                                                                                                                 | [Use a URL with TLS](#credentials-sent-in-clear)                                         |
| An OPC UA connector uses the security mode None   | No signature, no encryption, and the server is not authenticated                                                                                                                                                                                            | [Select Sign and encrypt](../south-connectors/opcua.mdx#security-settings)               |
| An OPC UA connector uses a deprecated policy      | Basic256 or Basic128-RSA15, deprecated by the OPC Foundation (SHA-1, RSA PKCS#1 v1.5)                                                                                                                                                                       | [Select a recent policy](../south-connectors/opcua.mdx#security-settings)                |
| An OPC UA connector selects no certificate        | With the security mode Sign or Sign and encrypt, it selects no certificate to present (for instance, its configuration was imported without private keys): it presents one generated at each start of OIBus, so the server refuses OIBus after each restart | [Select its certificate](../south-connectors/opcua.mdx#communication-certificate)        |
| An OPC UA connector selects no user certificate   | It authenticates the user with a certificate but selects none in the certificate store (for instance, its configuration was imported without private keys): it can't connect                                                                                | [Select its user certificate](../south-connectors/opcua.mdx#authentication-certificate)  |
| An MQTT connector selects no client certificate   | It authenticates with a certificate but selects none in the certificate store (for instance, its configuration was imported without private keys): it can't connect                                                                                         | [Select its client certificate](../south-connectors/mqtt.mdx#certificate-authentication) |
| A connection string weakens TLS                   | The connection string of a MongoDB, ODBC or OLE DB connector turns off the validation of the certificate of the server, or the encryption                                                                                                                   | [Remove these options](#connection-strings-weakening-tls)                                |

OIBus logs each warning when its server starts, when it starts talking to OIAnalytics or exporting its logs to Loki, or
when the connector connects, and the **Needs attention** list of the home page shows it, with a link to the
settings and one to the fix. The warnings about a connector are listed for the enabled South and North connectors, and
the running history queries. The registration form and the logging settings also warn while they are edited with an
`http://` URL and credentials. The page of a connector or of a history query shows its warnings, and its form warns
while its settings send credentials without TLS, or while its connection string weakens TLS.

OIBus only warns about credentials sent in clear and accepts these settings: OIAnalytics, Loki or the server of a
connector may be reached through a trusted network, or through a proxy or a tunnel which encrypts the connection.

A user can **Ignore** a warning which does not apply, such as the HTTP warning of a web server only reached through a
reverse proxy serving HTTPS. The warning is hidden from this user only: the other users still see it, and OIBus still
logs it. A warning about a self-signed certificate is ignored for this certificate only, and shows again when another
self-signed certificate is selected. A warning about a connector is ignored for this connector only. The warnings the user ignores stay listed under the list of the home page, behind
**Ignored security warnings**, where **Show again** puts one back in the list.

### Credentials Sent in Clear {#credentials-sent-in-clear}

A connector sends its credentials in clear when it authenticates on a connection without TLS:

| Connector                                                                                                         | Sends its credentials in clear with                                                                                               | Fix                                     |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| [MQTT South](../south-connectors/mqtt.mdx) and [MQTT North](../north-connectors/mqtt.md)                          | A username or a password on an `mqtt://`, `ws://` or `tcp://` URL                                                                 | Use an `mqtts://` or `wss://` URL       |
| [REST South](../south-connectors/rest.mdx) and [REST North](../north-connectors/rest.md)                          | An authentication (basic, bearer token or API key) on an `http://` host                                                           | Use an `https://` host                  |
| InfluxDB [South](../south-connectors/influxdb.mdx) and [North](../north-connectors/influxdb.md), version 1        | A username or a password over the `http` protocol, its default                                                                    | Select the `https` protocol             |
| InfluxDB [South](../south-connectors/influxdb.mdx) and [North](../north-connectors/influxdb.md), versions 2 and 3 | A token on an `http://` URL                                                                                                       | Use an `https://` URL                   |
| [FTP South](../south-connectors/ftp.mdx) and [FTP North](../north-connectors/ftp.md)                              | A username or a password with the encryption `None (plain FTP)`                                                                   | Select explicit or implicit FTPS        |
| [MongoDB South](../south-connectors/mongodb.mdx)                                                                  | A username, in the settings or the connection string, on a `mongodb://` connection string without `tls=true`, or with `tls=false` | Add `tls=true`, or use `mongodb+srv://` |
| [Azure Blob North](../north-connectors/azure-blob.md)                                                             | A SAS token on an `http://` custom URL                                                                                            | Use an `https://` custom URL            |

MongoDB authenticates with SCRAM by default, which does not send the password itself: what it exchanges can still be
captured to guess the password offline, and the queries and their results cross the network in clear.

The connector logs the warning each time it connects.

### Connection Strings Weakening TLS {#connection-strings-weakening-tls}

The [MongoDB](../south-connectors/mongodb.mdx), [ODBC](../south-connectors/odbc.mdx) and
[OLE DB](../south-connectors/oledb.mdx) South connectors pass their connection string to their driver as it is: the
driver sets up TLS and validates the certificate of the server with its own trust store, not with the certificate
store of OIBus. OIBus warns while the connection string contains one of these options, whatever the case of the key
(and, for ODBC and OLE DB, its spaces, hyphens and underscores) and of the value:

| Connector and database                                | Option                                                                                              | Effect                                                                       |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| MongoDB                                               | `tlsAllowInvalidCertificates=true`, `tlsInsecure=true`                                              | The certificate of the server is not validated                               |
| MongoDB                                               | `tlsAllowInvalidHostnames=true`                                                                     | The name of the server is not checked against its certificate                |
| MongoDB                                               | `tls=false`, `ssl=false`                                                                            | No TLS, even with `mongodb+srv://`                                           |
| ODBC, OLE DB: SQL Server                              | `TrustServerCertificate=yes` (or `true`, `1`), `Trust Server Certificate=True`                      | The certificate of the server is not validated                               |
| ODBC, OLE DB: SQL Server                              | `Encrypt=no` (or `false`, `optional`, `0`), `Use Encryption for Data=Optional` (or `False`)         | No encryption, unless the server requires it                                 |
| ODBC, OLE DB: PostgreSQL, MySQL                       | `SSLMode=disable`, `allow` or `prefer` (`sslmode`, `SSL Mode`, `SSL-MODE`; `DISABLED`, `PREFERRED`) | No TLS, or TLS only when the server offers it, without validating it         |
| ODBC, OLE DB: PostgreSQL, MySQL                       | `SSLMode=require` (`REQUIRED`)                                                                      | TLS, without validating the certificate of the server                        |
| ODBC: Simba drivers (Databricks, Spark, Hive, Impala) | `AllowSelfSignedServerCert=1`, `AllowHostNameCNMismatch=1`, `CAIssuedCertNamesMismatch=1`           | A self-signed certificate is accepted, or the name of the server not checked |
| ODBC: Snowflake                                       | `insecure_mode=true`                                                                                | The revocation of the certificate of the server is not checked               |
| ODBC, OLE DB: Oracle                                  | `SSL_SERVER_DN_MATCH=no` (or `false`, `off`), in an Easy Connect string or a connect descriptor     | The name of the server is not checked against its certificate                |

Remove these options, and make the driver trust the certificate of the server instead: install the certificate of its
certification authority in the trust store the driver reads (the system certificate store for the SQL Server drivers, the Windows one on Windows,
`tlsCAFile` for MongoDB, `sslrootcert` with `sslmode=verify-full` for PostgreSQL...). OIBus only warns and accepts
these options, as some sites use them with an internal server on a trusted network. The connector logs the warning,
with the options found, each time it connects, and its form shows them while the connection string is edited.

A connection string without any of these options is not checked further: OIBus does not tell whether the driver uses
TLS (a `mongodb://` connection string without `tls=true`, a driver which does not encrypt by default), nor reads the
settings of a data source named with `DSN=`. For PostgreSQL, prefer `sslmode=verify-full`, and for MySQL
`SSLMODE=VERIFY_IDENTITY`: they validate the certificate of the server and its name.

## Server Identity {#server-identity}

Before sending any credential, the OPC UA® connectors (with the **Security Mode** `Sign` or `Sign and encrypt`) and the
SFTP connectors, South and North, and the history queries using them, check the identity of the server they connect
to: the certificate of an OPC UA server, the host key of an SFTP server. A connector only connects to a server
presenting the identity it trusts: an entry of the [certificate store](../engine/certificates.md), selected in its
**Trusted server certificate** (OPC UA: a certification authority, or the certificate of the server) or **Trusted host
key** (SFTP) setting. This prevents another machine from impersonating the server to collect the credentials, or the
data.

- **Trusting an identity**: testing the connection, or saving or starting a connector whose server identity is not
  trusted yet, shows the identity its server presents: its SHA-256 fingerprint and, for a certificate, its subject,
  issuer, validity and names. Compare the fingerprint with the one the server shows (its certificate, or the output of
  `ssh-keygen -l -f <host key file>` on the SFTP server) before trusting it. **Trust this identity** adds the
  certificate or the host key to the certificate store, with the trust purpose (the entry already in the store is
  reused), and selects it in the settings of the connector. Until the identity is trusted, a connection test stops
  after this check, so that no credential is sent to the server.
- **Saving without trusting**: a connector can be saved, or started, without trusting the identity of its server: it
  then waits until its server is trusted. A connector or history query copied from another one trusts the same entry
  of the store.
- **Refused identity**: when the server presents an identity the connector does not trust, or another one than the
  trusted identity (its certificate or host key was renewed, or another server impersonates it), the connector refuses
  to connect, and stops retrying. The page of the connector or history query shows the identity presented: **Review and
  trust** trusts it, and restarts the connector. The home page lists the connectors, history queries and the
  registration refusing their server, each with a link to its page. OIBus never trusts an identity by itself.
- **TLS connectors**: the REST, OIAnalytics, MQTT and Azure Blob connectors, the PostgreSQL and MySQL® / MariaDB™ connectors with SSL, the Oracle Database™ connector with SSL (TCPS, in thin mode), the InfluxDB connector over HTTPS, and the
  registration of OIBus with OIAnalytics validate the certificate of their server with the **Standard** validation (the
  certification authorities of Node.js and of the operating system, see
  [Standard Validation](#standard-validation)), or against a **Trusted certificate** of the [certificate store](../engine/certificates.md#importing-a-trusted-certificate): a
  certification authority, or the certificate of the server itself. Trusting the identity a server presents after a
  connection test adds its certificate to the store and selects it. The identity of OIAnalytics is reviewed and trusted
  from the registration page.
- **Export of the logs to Loki**: an `https://` Loki server is validated the same way, in the
  [logging settings](../engine/engine-settings.mdx#loki), whose test shows its certificate to trust it. No log is sent
  while its certificate does not validate.
- **Revoked identity**: a certificate or a host key [revoked](../engine/certificates.md#revoking-a-certificate) in the
  store is refused, whatever the validation, and cannot be trusted again until it is reinstated.
- **Traceability**: the page of the connector shows the trusted entry of the store, who added it and when. Trusting an
  identity is logged, and the store and the settings selecting its entries are kept when the configuration is
  [exported and imported](../engine/config-export-import.mdx).
- **OIAnalytics**: OIAnalytics shows the identity of the server when it tests a connection, and trusts it only with the
  [**Data flow**, **Manage certificates** and **Connect to data sources** permissions](../installation/oianalytics.mdx#command-permissions).

### Standard Validation {#standard-validation}

The **Standard** validation checks the certificate of the server, its chain up to a trusted certification authority, its
validity dates and its host name, like a browser. It trusts the certification authorities bundled with Node.js (the list
of Mozilla, the same on every machine) and the
[ones of the operating system](../engine/engine-settings.mdx#standard-certificate-validation), read from:

| Operating system | Where                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows          | The **Trusted Root Certification Authorities**, **Intermediate Certification Authorities** and **Trusted People** stores of the local computer (the certificates deployed by Group Policy and in the enterprise stores included), and the trusted root and intermediate ones of the account running OIBus (`LocalSystem` for the service) |
| macOS            | The certificates of the keychains trusted for SSL (**Always Trust**)                                                                                                                                                                                                                                                                      |
| Linux            | The file `/etc/ssl/cert.pem` and the directory `/etc/ssl/certs` (filled by `update-ca-certificates` on Debian and Ubuntu, linked to `/etc/pki/tls/certs` on Red Hat), or the file and the directory of the `SSL_CERT_FILE` and `SSL_CERT_DIR` environment variables                                                                       |

- **When**: they are read once, when OIBus starts. The engine page shows how many were loaded, how many of them Node.js does not
  bundle (the internal ones), and where they were read. When none can be read, OIBus logs it and trusts the
  certification authorities of Node.js only.
- **Revocation**: a certificate [revoked](../engine/certificates.md#revoking-a-certificate) in the certificate store of
  OIBus is refused, whatever the certification authority which issued it. A certification authority of Node.js or of the
  operating system is [revoked](../engine/certificates.md#certification-authorities) from the store page: the standard
  validation no longer trusts it, and a server it issued is refused. The certificates the operating system distrusts
  (the **Untrusted Certificates** store of Windows, **Never Trust** in a keychain) are not refused for it: revoke them
  there.
- **Trusted certificate**: the **Trusted certificate** validation trusts the selected certificate only, never the
  certification authorities of Node.js or of the operating system.
- **Environment**: the certification authorities of the `NODE_EXTRA_CA_CERTS` environment variable are trusted too.
  The ones of the operating system are always trusted, whatever `NODE_USE_SYSTEM_CA`: a certificate error advising to
  run Node.js with `--use-system-ca` does not apply to OIBus, which already does.

## Proxy {#proxy}

The REST, OIAnalytics, Amazon S3, Azure Blob and Azure Data Explorer connectors, and the
[registration of OIBus with OIAnalytics](../installation/oianalytics.mdx#network-configuration), can send their requests
through a proxy, set in their **Proxy** settings: **Use a proxy**, the **Proxy URL**, and the **Username** and
**Password** authenticating OIBus on the proxy when it requires them. The proxy URL starts with `http://` or `https://`:
a URL with another scheme is refused when saving, and a connector refuses to use it (`Proxy URL "..." must start with
http:// or https://`).

With an `http://` proxy, OIBus connects to the proxy without TLS. The requests to an `https://` server stay encrypted
end to end, through a tunnel the proxy opens (`CONNECT`), but the proxy credentials, and the requests to an `http://`
server, cross the network in clear text up to the proxy.

### HTTPS Proxy {#https-proxy}

With an `https://` proxy, OIBus connects to the proxy itself with TLS: the connection to the proxy is encrypted,
credentials included, and OIBus validates the certificate the proxy presents with the **Proxy certificate validation**:

- **Standard**: the certificate of the proxy is validated like a browser does, against the certification authorities
  of the [standard validation](#standard-validation).
- **Trusted certificate**: it is validated against the **Trusted certificate** selected in the
  [certificate store](../engine/certificates.md#importing-a-trusted-certificate): a certification authority of the
  proxy, against which the certificate and the host name of the proxy are validated, or the certificate of the proxy
  itself, which must match exactly. Import an internal certification authority or a self-signed certificate from the
  selector.

The certificate of the proxy is validated in addition to the certificate of the server behind it, which keeps its own
validation (the **Server certificate validation** of the REST and OIAnalytics connectors and of the registration, the **Storage
certificate validation** of the Azure Blob connector, the standard validation of the Amazon S3 and Azure Data Explorer
SDKs). A proxy presenting a certificate OIBus does not trust, or a
[revoked](../engine/certificates.md#revoking-a-certificate) one, is refused: the requests and the connection tests fail
with a certificate error. Unlike the certificate of a server, the certificate of a proxy is not offered for trust by
the connection test: import it into the certificate store, then select it.

An OIBus whose [proxy server serves HTTPS](../engine/engine-settings.mdx#proxy-server-https) is an `https://` proxy: the
OIBus instances using it trust its self-signed certificate, or the certification authority which issued it.

## Data Source Access {#data-source-access}

Apply the principle of least privilege for every system OIBus connects to:

- Create a **dedicated account** for OIBus — do not reuse service accounts shared with other tools.
- Grant **read-only permissions** for South connectors that only query data.
- Restrict the account to the specific databases, tags, or topics it needs — nothing broader.
- Prefer **key-based or token-based authentication** over passwords where the protocol supports it.
- Rotate credentials periodically and update them in OIBus connector settings.

## Software Integrity {#software-integrity}

- **Open source**: The full source code is publicly available on
  [GitHub](https://github.com/OptimistikSAS/OIBus). All commits go through team review before merging.
- **Official builds**: Release binaries are built by GitHub Actions from the tagged source. The build
  pipeline is auditable via the repository's Actions workflows.
- **Dependency monitoring**: [Dependabot](https://github.com/OptimistikSAS/OIBus/security/dependabot)
  continuously scans dependencies for known vulnerabilities and opens pull requests to update them.
- **Custom compilation**: The open-source licence and public codebase allow you to compile OIBus from
  source and audit it independently before deploying to sensitive environments.
- **Software Bill of Materials**: Every stable release ships a CycloneDX SBOM (`oibus-sbom.json`)
  listing all components and their versions, ready for vulnerability scanning or licence compliance
  checks. See [Software Bill of Materials](./oibus-sbom.md) for details.
- **Verified updates**: every release archive has a [build provenance attestation](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations/using-artifact-attestations-to-establish-provenance-for-builds), signed
  with Sigstore, proving it was built by the release workflow of the OIBus repository from the tag of its version.
  OIBus trusts OIAnalytics to offer only genuine releases: before sending an update, OIAnalytics checks the
  attestation of the archive and sends its SHA-256 digest with the update command. OIBus installs the archive it
  downloads only if its digest is that one, and only from an OIAnalytics reached on an `https://` host whose certificate
  it validates, with the standard validation or against a trusted certificate. Otherwise it refuses the update, the
  command fails and the logs tell why. Check an archive yourself with
  `gh attestation verify <archive> --repo OptimistikSAS/OIBus`. See
  [Version Upgrade Process](../installation/oianalytics.mdx#version-upgrade-process).

## Reporting a Vulnerability {#reporting-a-vulnerability}

Report a vulnerability privately, never in a public GitHub issue. See
[Vulnerability Reporting and Security Updates](./vulnerability-disclosure.md) for how to report it, what happens next,
and how you learn about security fixes.
