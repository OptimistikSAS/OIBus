---
title: OIBus launcher
sidebar_label: Launcher
description: Understand how the OIBus launcher starts OIBus, restarts it after a crash, installs its updates and restores the previous version on failure.
keywords: [OIBus launcher, command line, OIBus update, rollback, crash recovery, reset password, oibus-launcher]
---

The launcher, `oibus-launcher`, is the program the system service of OIBus runs. It starts OIBus, restarts it when it stops
unexpectedly, and installs its updates. Read this page to understand an update, to change the options of the service, or to reset
the password of the administrator.

## Component overview {#component-overview}

| Component | Program          | Role                                                                                         |
| --------- | ---------------- | -------------------------------------------------------------------------------------------- |
| Launcher  | `oibus-launcher` | Run by the system service. Starts OIBus, restarts it after a crash and installs its updates. |
| OIBus     | `oibus`          | The application: connectors, web interface and API. Started by the launcher.                 |

This is what makes the [updates from OIAnalytics](./oianalytics-registration.mdx#version-upgrade-process) safe: when a new version does
not start, the launcher puts the previous one back without any action on the machine.

## Folder structure {#folder-structure}

The launcher runs from the installation folder of OIBus:

```
OIBus/
├── oibus-launcher          ← the launcher (oibus-launcher.exe on Windows)
├── binaries/
│   └── oibus               ← the current version of OIBus (oibus.exe on Windows)
├── update/                 ← the new version to install, if any
│   └── binaries/
│       └── oibus
├── update.json             ← the settings of this update, if any
└── backup/                 ← created during an update
    ├── oibus               ← the previous version of OIBus
    └── data-folder/        ← a part of the data folder
```

For an update sent by OIAnalytics, OIBus [checks the archive](../security/overview.md#software-integrity) it downloads and extracts it
in `update/`. The launcher installs it at the next start of OIBus.

:::warning[The backup of the data folder is partial]
The launcher saves:

- The databases that a new version may convert: `oibus.db`, `crypto.db`, `cache/cache.db`, `logs/metrics.db` and the `metadata.db` of each
  North cache. Once converted, the previous version cannot use them.
- The files of the data folder matching a regular expression: the content of the cache (`cache/*`), unless `backupFolders` gives another one
  in `update.json`.

Make your own backup of the whole data folder.
:::

## Startup sequence {#startup-sequence}

Each time it starts OIBus, the launcher:

1. Looks for a new version in `update/binaries/`. Without any, it goes to step 3.
2. Saves the current version and a part of the data folder in `backup/`, then replaces the program in `binaries/`.
3. Starts OIBus with the options it received.
4. Watches OIBus for 30 seconds after an update:
   - If OIBus stops during this time, the update has failed. The launcher restores the previous version and what it saved of the data
     folder, then starts OIBus again.
   - Otherwise, the update has succeeded. The launcher deletes the backup.

Whenever OIBus stops, after a crash or a restart asked from the web interface, the launcher follows this sequence again.

## Command-line arguments {#command-line-arguments}

| Option                 | Description                                                                                                                                                    | Example value  |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `--config`             | [Data folder](#--config) of OIBus. The current folder by default.                                                                                              | `C:\OIBusData` |
| `--version`            | [Shows the versions](#--version) of the launcher and of OIBus, then exits.                                                                                     | —              |
| `--reset-password`     | [Resets the password](#--reset-password) of the account `admin`, then exits.                                                                                   | —              |
| `--ignoreIpFilters`    | Does not check the [allowed addresses](../security/allowed-addresses.mdx). Only use it when a firewall or a reverse proxy filters the clients. Off by default. | `true`         |
| `--ignoreRemoteUpdate` | Refuses the updates sent by OIAnalytics. Off by default.                                                                                                       | `true`         |

`--config` takes a folder. The other options are on when given alone or with `true` (`1`, `yes`, `y`), and off with `false` (`0`,
`no`, `n`). The launcher stops with an error for another value, or for an option given twice.

The launcher gives its options to OIBus, except `--reset-password`. The **About** page of OIBus shows the version of the launcher and
the options in use.

### `--config` {#--config}

The path of the data folder, absolute or relative to the current folder. The folder must exist.

```bash
./oibus-launcher --config /path/to/OIBusData
```

```batch
oibus-launcher.exe --config C:\OIBusData
```

### `--version` {#--version}

Shows both versions and exits. An update waiting in `update/` is not installed.

```bash
./oibus-launcher --version
```

### `--reset-password` {#--reset-password}

Gives the account `admin` its default password back, `pass`, and creates this account if it does not exist. To recover access to
OIBus after losing its password:

1. Stop the OIBus service.
2. From the installation folder, in an administrator terminal, run the launcher with the data folder of OIBus:

   ```bash
   ./oibus-launcher --reset-password --config /path/to/OIBusData
   ```

3. Start the OIBus service.
4. Sign in with `admin` and `pass` straight away. OIBus asks for a new password: see
   [Default account](../security/overview.md#default-account).
