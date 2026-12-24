---
title: File writer North connector
sidebar_label: File writer
description: Write the files and the data collected by OIBus in a local folder or a Windows network share, for applications which read files.
keywords: [file writer, write files, network share, SMB, UNC path, CSV export, JSON export]
---

# File writer North connector

The File writer North connector of OIBus writes files in a folder of the machine or of a Windows network share. Use it to feed an
application which reads files, to keep a local copy of the data, or to check what OIBus collects.

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| Writes         | One file per content, in a folder                                                                                   |
| Data accepted  | Files. Record lists are written in files by the [File](../data-flow/transformers.mdx#file-from-records) transformer |
| Network        | None for a local folder. SMB for a network share, usually port `445`                                                |
| Platforms      | Windows, Linux, macOS. The credentials of a network share are only available on Windows                             |

## Output folder {#specific-settings}

| Setting           | Description                                                                                                                 | Example value     |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| **Output folder** | Existing folder where the files are written. A relative path starts from the data folder of OIBus: prefer an absolute path. | `D:\oibus\output` |

The account running OIBus must be allowed to write in this folder. The connection test writes then deletes a file named
`.oibus-write-test`.

### File names {#file-names}

The files are written in the folder under the name given by their transformer, without its sub-folder: the **Filename** of the [File](../data-flow/transformers.mdx#file-from-file) transformers, such as `@SourceFilename-@CurrentDate@SourceExtension`. A file with the same name is replaced.

### Network share (Windows only) {#network-share-authentication-windows-only}

To write in a network share, set the **Output folder** to a UNC path (`\\server\share\folder`). When the account running OIBus has no
access to the share, give the credentials of another one:

| Setting          | Description                                           | Example value |
| ---------------- | ----------------------------------------------------- | ------------- |
| **SMB username** | User allowed to write in the share.                   | `svc_oibus`   |
| **SMB password** | Password of this user.                                | `••••••••`    |
| **SMB domain**   | Domain of this user, for an Active Directory account. | `CORP`        |

These settings only exist when OIBus runs on Windows. OIBus opens an SMB session with the share before it writes, and closes it when
the connector stops. It does not use the Windows Credential Manager, so the credentials also work when OIBus runs as a service.

### Folders reserved to OIBus {#reserved-folders}

The connector never writes over the files OIBus uses itself, and none of the folders below can be its output folder. A content which
would replace one of these files is not written, and follows the [error settings](./common-settings.md#errors) of the connector.

| Location            | Reserved                                                                                                                                                                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data folder         | The `cache`, `certs` and `helpers` folders, `oibus.db`, `crypto.db`, the databases and log files of the `logs` folder, the [init file](../administration/init-file.mdx) (`oibus.init.json`, `oibus.init.failed.json`) and the memory dumps (`oibus-memory-dump-*.heapsnapshot`) |
| Installation folder | The `binaries` and `update` folders, and the files of the launcher (`oibus-launcher`, `update.json` and the backups made during an update)                                                                                                                                      |

The other folders of the data folder and of the installation folder can be used.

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

## Best practices {#best-practices}

- Use a dedicated folder for each connector.
- Add a variable such as `@CurrentDate` to the **Filename** of the transformer, so that a file does not replace the previous one.
- Watch the free space of the disk: OIBus never deletes the files it has written.
