---
title: SFTP North connector
sidebar_label: SFTP
description: Upload the files and the data collected by OIBus to an SFTP server over SSH, with a password or a private key and a trusted host key.
keywords: [SFTP, SSH, SFTP upload, host key, private key, secure file transfer]
---

# SFTP North connector

The SFTP North connector of OIBus uploads files to a folder of an **SFTP server**. The connection is encrypted by SSH, and OIBus only
connects to a server whose host key it trusts.

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| Writes         | One file per content, in a folder of the server                                                                     |
| Data accepted  | Files. Record lists are written in files by the [File](../data-flow/transformers.mdx#file-from-records) transformer |
| Default port   | `22`                                                                                                                |
| Platforms      | Windows, Linux, macOS                                                                                               |

:::concept[What is SFTP?]
SFTP (SSH File Transfer Protocol) exchanges files over SSH, the protocol used to administer Linux servers. A single connection,
encrypted, carries the commands and the files, which makes firewall rules simple. The server proves its identity with a _host key_:
a client which knows this key cannot be fooled by another machine. It is not FTP with encryption: that is
[FTPS](./ftp.md#encryption).
:::

## Prerequisites {#prerequisites}

- An existing folder on the server, where the user can write.
- The host key of the server, or its fingerprint, to check the identity the server presents.

## Connection settings {#specific-settings}

| Setting              | Description                                                                                                                                                                                   | Example value   |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| **Host**             | IP address or hostname of the SFTP server.                                                                                                                                                    | `192.168.1.100` |
| **Port**             | Port of the SFTP server. Default: `22`.                                                                                                                                                       | `22`            |
| **Trusted host key** | Host key of the server, from the [certificate store](../security/certificates.md#adding-an-ssh-host-key). Add it to the store, or trust the one the server presents from the connection test. | `SFTP server`   |

OIBus refuses a server presenting another host key: see [Server host key](../south-connectors/sftp.mdx#server-host-key) and
[Server identity](../security/overview.md#server-identity). The algorithms it accepts are listed in
[SSH algorithms](../south-connectors/sftp.mdx#ssh-algorithms).

### Authentication {#authentication}

| Setting            | Description                                                                                                          | Example value      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------- | ------------------ |
| **Authentication** | `Username/Password` (default) or `Private key`.                                                                      | `Private key`      |
| **Username**       | User of the SFTP server.                                                                                             | `sftp_user`        |
| **Password**       | Password of this user, with `Username/Password`.                                                                     | `••••••••`         |
| **Private key**    | Path of the private key file (PEM format), with `Private key`. The account running OIBus must be allowed to read it. | `/path/to/key.pem` |
| **Passphrase**     | Passphrase of the private key, if it has one.                                                                        | `••••••••`         |

### Remote folder {#file-configuration}

| Setting           | Description                                               | Example value |
| ----------------- | --------------------------------------------------------- | ------------- |
| **Remote folder** | Existing folder of the server where the files are stored. | `/data/oibus` |

The files are written in the folder under the name given by their transformer, without its sub-folder: the **Filename** of the [File](../data-flow/transformers.mdx#file-from-file) transformers, such as `@SourceFilename-@CurrentDate@SourceExtension`. A file with the same name is replaced.

## Data to send {#data-to-send}

The connector sends files. A [transformer](./common-settings.md#transformers) prepares the data of each source:

| Data of the source                                                      | Transformer                                             | What is sent                                                              |
| ----------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------- |
| Record lists (OPC UA, Modbus, SQL databases, OIAnalytics setpoints...)  | [File](../data-flow/transformers.mdx#file-from-records) | A CSV or JSON file holding the records                                    |
| Files and JSON payloads (FTP, folder scanner, REST, MQTT, OIBus API...) | [File](../data-flow/transformers.mdx#file-from-file)    | The file as it is, renamed, compressed, or converted between CSV and JSON |

For another format, write a [custom transformer](../data-flow/transformers.mdx#custom-transformers). The data of a source without a transformer is
not sent.

## Errors and retries {#errors}

Every failure counts as an attempt, including a lost network connection: after the **Number of retries** of the
[error settings](./common-settings.md#errors), the file is moved to the error folder. If the connection is not reliable, raise
the number of retries or the delay between them. Once the cause is fixed, retry the files from the cache explorer.

As long as the host key of the server is not trusted, the files stay in the cache instead.
