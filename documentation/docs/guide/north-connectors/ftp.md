# FTP

The **FTP North Connector** uploads files to an **FTP server**, over FTPS (FTP with TLS) or plain FTP. If the server also offers
SFTP, prefer the [SFTP](./sftp.md) connector.

## Specific Settings {#specific-settings}

| Setting  | Description                               | Example Value   |
| -------- | ----------------------------------------- | --------------- |
| **Host** | IP address or hostname of the FTP server. | `192.168.1.100` |
| **Port** | Port for the connection. Default: `21`.   | `21`            |

### Encryption {#encryption}

| Setting                       | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Example Value   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Encryption                    | **Explicit FTPS (AUTH TLS)**: OIBus connects to the FTP port and asks the server to switch to TLS (`AUTH TLS`) before logging in. **Implicit FTPS**: the connection uses TLS from its start, usually on port `990`. **None (plain FTP)**: the username, the password and the files cross the network in clear. Default: `Explicit FTPS (AUTH TLS)`.                                                                                                             | `Explicit FTPS` |
| Server certificate validation | With FTPS. **Standard**: the certificate of the server is validated like a browser does, against the public certification authorities. **Trusted certificate**: it is validated against a certificate of the OIBus [certificate store](../engine/certificates.md#importing-a-trusted-certificate): a certification authority, against which the certificate and the host name are validated, or the certificate of the server itself, which must match exactly. | Standard        |
| Trusted certificate           | With **Trusted certificate** validation, the certificate OIBus trusts. Import an internal certification authority or a self-signed server certificate from the selector, or trust the certificate the server presents from the connection test.                                                                                                                                                                                                                 | `My CA`         |

With FTPS, the transfers are encrypted too: each data connection resumes the TLS session of the control connection, as most FTPS servers require. Explicit FTPS is the standard way: prefer it when the server offers both. A server refusing `AUTH TLS` offers no explicit FTPS: the connection test tells it. Keep **None** only for a server offering no TLS, on a network you trust.

### Authentication {#authentication}

| Setting        | Description                                                                           | Example Value               |
| -------------- | ------------------------------------------------------------------------------------- | --------------------------- |
| Authentication | Authentication type: `None` (anonymous login, as `anonymous`) or `Username/Password`. | `None`, `Username/Password` |
| Username       | Username for FTP server authentication (when using Username/Password).                | `ftp_user`                  |
| Password       | Password for FTP server authentication (when using Username/Password).                | `••••••••`                  |

### File Configuration {#file-configuration}

| Setting           | Description                                                                         | Example Value |
| ----------------- | ----------------------------------------------------------------------------------- | ------------- |
| **Remote folder** | Existing folder of the FTP server where the files are stored, writable by the user. | `/data/oibus` |

The files are written with the name given by their transformer, without their sub-folder: the **Filename** of the
[File](../engine/transformers.mdx#file-from-file) and
[File](../engine/transformers.mdx#file-from-records) transformers (e.g. `@SourceFilename-@CurrentDate@SourceExtension`).
A file with the same name is replaced.

A file is uploaded under a temporary name, ending with `.tmp`, and only gets its final name once it is complete. An application
reading this folder must ignore the `.tmp` files: one may stay in the folder when the connection is lost, until the file is sent
again. The user needs the permission to rename the files of the folder and, to replace a file, to delete them.

Some servers refuse to rename a file over an existing one. The existing file is then renamed first, with a name ending with `.tmp`
too, and deleted once the new one is in place. If it can't be deleted, it stays under this name, with a warning in the logs.

## Errors {#errors}

- As long as the server can't be reached, refuses the login, or can't store the file for now (a reply starting with `4`), the
  file stays in the cache and is sent again.
- When the server refuses the file (a reply starting with `5`: missing folder, no permission...), it is sent again as many times
  as set in the [error settings](./common-settings.md#errors) of the connector, then moved to the error folder.
