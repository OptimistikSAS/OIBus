# File Writer

The **File Writer North Connector** writes files to a specified output folder on disk. This connector is useful for
local storage, data processing pipelines, or integration with file-based systems.

It only receives files: the record lists (the OIAnalytics setpoints included) are written into files by a transformer
(e.g. [File](../engine/transformers.mdx#file-from-records)).

## Specific Settings {#specific-settings}

| Setting           | Description                                                                                                           | Example Value     |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------- |
| **Output folder** | Directory where files will be stored. Relative paths are resolved based on the **Data folder** (see _About_ section). | `/data/oibus-out` |

:::info OIBus files
The connector never writes over the files OIBus uses itself: `oibus.db`, `crypto.db`, the
[init file](../installation/init-file.mdx) (`oibus.init.json` or `oibus.init.failed.json`), its memory dumps
(`oibus-memory-dump-*.heapsnapshot`), its databases and log files in the `logs` folder, and everything in the `cache`,
`certs` and `helpers` folders of the data folder and in the `binaries` and `update` folders of the installation folder.
These five folders cannot be used as output folder. The files of the launcher in the installation folder
(`oibus-launcher`, `update.json`, and the backups made during an update) are protected too. A content that would replace
one of these files is not written, and follows the usual error management of the connector. The other folders of the data
folder and of the installation folder can be used.
:::

### Network Share Authentication (Windows only) {#network-share-authentication-windows-only}

To write to a Windows network share, set **Output folder** to a UNC path (`\\server\share\...`) and provide credentials
for it:

| Setting          | Description                                                        | Example Value |
| ---------------- | ------------------------------------------------------------------ | ------------- |
| **SMB username** | Username used to authenticate against the network share.           | `svc_oibus`   |
| **SMB password** | Password for the SMB username.                                     | `••••••••`    |
| **SMB domain**   | Domain for the SMB username (optional, e.g. for Active Directory). | `CORP`        |

:::info Windows only
These fields only appear when OIBus runs on Windows. OIBus authenticates an SMB session against the server (`net use`)
before writing, and removes it when the connector disconnects. This does not go through the Windows Credential Manager,
so it also works when OIBus runs as a Windows service, where the interactive-session-only Credential Manager is
unreliable even under an account that otherwise has access to the share.
:::

### File Names {#file-names}

The files are written with the name given by their transformer, without their sub-folder: the **Filename** of the
[File](../engine/transformers.mdx#file-from-file) and
[File](../engine/transformers.mdx#file-from-records) transformers (e.g. `@SourceFilename-@CurrentDate@SourceExtension`).

## Best Practices {#best-practices}

- Use **absolute paths** for the output folder to avoid ambiguity.
- Create a **dedicated directory** for each connector to keep files organized.
- Combine with [transformers](./common-settings#transformers) to:
  - Convert data to other formats (e.g., JSON, CSV).
  - Filter or enrich data before writing.
- Monitor disk space usage, especially when processing large volumes of data.
