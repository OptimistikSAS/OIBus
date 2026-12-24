---
title: FTP and FTPS North connector
sidebar_label: FTP / FTPS
description: Upload the files and the data collected by OIBus to an FTP server, encrypted with explicit or implicit FTPS, or over plain FTP.
keywords: [FTP, FTPS, FTP upload, AUTH TLS, file transfer, explicit FTPS, implicit FTPS]
---

# FTP and FTPS North connector

The FTP North connector of OIBus uploads files to a folder of an **FTP server**, over FTPS (FTP encrypted with TLS) or plain FTP. If
the server also offers SFTP, prefer the [SFTP](./sftp.md) North connector.

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| Writes         | One file per content, in a folder of the server                                                                     |
| Data accepted  | Files. Record lists are written in files by the [File](../data-flow/transformers.mdx#file-from-records) transformer |
| Default port   | `21` (plain FTP and explicit FTPS), usually `990` for implicit FTPS                                                 |
| Platforms      | Windows, Linux, macOS                                                                                               |

:::concept[What are FTP, FTPS and SFTP?]
FTP is an old and widespread protocol to exchange files with a server. Everything crosses the network in clear, the password
included. FTPS is the same protocol encrypted with TLS, like HTTPS for HTTP. SFTP is another protocol, part of SSH: despite its
name, it has nothing in common with FTP. FTP uses one connection for the commands, and opens another one for each file.
:::

## Prerequisites {#prerequisites}

- An existing folder on the server, where the user can create, rename and delete files.
- A firewall letting OIBus reach the port of the server, and the range of ports of its passive mode, used for the files.

## Connection settings {#specific-settings}

| Setting  | Description                               | Example value   |
| -------- | ----------------------------------------- | --------------- |
| **Host** | IP address or hostname of the FTP server. | `192.168.1.100` |
| **Port** | Port of the FTP server. Default: `21`.    | `21`            |

### Encryption {#encryption}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                                   | Example value              |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| **Encryption**                    | `Explicit FTPS (AUTH TLS)` (default): OIBus connects to the FTP port, and asks the server to switch to TLS before logging in. `Implicit FTPS`: the connection uses TLS from its start. `None (plain FTP)`: no encryption.                                                                                                                                                                                     | `Explicit FTPS (AUTH TLS)` |
| **Server certificate validation** | With FTPS. **Standard** (default): the certificate of the server is validated like a browser does, against the public certification authorities and the ones of the operating system. **Trusted certificate**: it is validated against a certificate of the [certificate store](../security/certificates.md#importing-a-trusted-certificate). See [Server identity](../security/overview.md#server-identity). | `Standard`                 |
| **Trusted certificate**           | With the **Trusted certificate** validation, the certification authority or the certificate of the server OIBus trusts. Import it, or trust the certificate the server presents from the connection test.                                                                                                                                                                                                     | `My CA`                    |

- Prefer explicit FTPS, the standard way, when the server offers both.
- With FTPS, the files are encrypted too: their connections resume the TLS session of the commands, as most servers require.
- The connection test tells when the server does not offer explicit FTPS.

:::warning
With `None (plain FTP)`, the username, the password and the files cross the network in clear. Keep it for a server without TLS, on a
network you trust. See [Credentials sent in clear](../security/overview.md#credentials-sent-in-clear).
:::

### Authentication {#authentication}

| Setting            | Description                                                        | Example value       |
| ------------------ | ------------------------------------------------------------------ | ------------------- |
| **Authentication** | `Username/Password` (default), or `None` to log in as `anonymous`. | `Username/Password` |
| **Username**       | User of the FTP server.                                            | `ftp_user`          |
| **Password**       | Password of this user.                                             | `••••••••`          |

### Remote folder {#file-configuration}

| Setting           | Description                                               | Example value |
| ----------------- | --------------------------------------------------------- | ------------- |
| **Remote folder** | Existing folder of the server where the files are stored. | `/data/oibus` |

The files are written in the folder under the name given by their transformer, without its sub-folder: the **Filename** of the [File](../data-flow/transformers.mdx#file-from-file) transformers, such as `@SourceFilename-@CurrentDate@SourceExtension`. A file with the same name is replaced.

A file is uploaded under a temporary name ending with `.tmp`, and gets its final name once it is complete. An application reading the
folder must ignore the `.tmp` files:

- When the connection is lost, an incomplete `.tmp` file may stay in the folder until the file is sent again.
- Some servers refuse to rename a file over an existing one. The existing file is then renamed first, with a name ending with `.tmp`,
  and deleted once the new one is in place. If it cannot be deleted, it stays under this name, with a warning in the logs.

## Data to send {#data-to-send}

The connector sends files. A [transformer](./common-settings.md#transformers) prepares the data of each source:

| Data of the source                                                      | Transformer                                             | What is sent                                                              |
| ----------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------- |
| Record lists (OPC UA, Modbus, SQL databases, OIAnalytics setpoints...)  | [File](../data-flow/transformers.mdx#file-from-records) | A CSV or JSON file holding the records                                    |
| Files and JSON payloads (FTP, folder scanner, REST, MQTT, OIBus API...) | [File](../data-flow/transformers.mdx#file-from-file)    | The file as it is, renamed, compressed, or converted between CSV and JSON |

For another format, write a [custom transformer](../data-flow/transformers.mdx#custom-transformers). The data of a source without a transformer is
not sent.

## Errors and retries {#errors}

- As long as the server cannot be reached, refuses the login, or cannot store the file for now (a reply starting with `4`), the file
  stays in the cache and is sent again.
- When the server refuses the file (a reply starting with `5`: missing folder, no permission...), it is sent again as many times as
  set in the [error settings](./common-settings.md#errors), then moved to the error folder.
