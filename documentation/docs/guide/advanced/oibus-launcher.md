---
sidebar_position: 5
---

# OIBus Launcher

In production, OIBus runs as a **system service**. The service does not start the `oibus` binary directly
— it starts `oibus-launcher`, which then manages `oibus` as a child process.

This indirection is what makes [remote upgrades from OIAnalytics](../installation/oianalytics.mdx) safe:
the launcher can replace the binary, detect a failed start, and roll back automatically — all without
human intervention.

## Component Overview {#component-overview}

| Component          | Binary           | Role                                                                                     |
| ------------------ | ---------------- | ---------------------------------------------------------------------------------------- |
| **OIBus Launcher** | `oibus-launcher` | Managed by the OS service. Handles updates, crash recovery, and child process lifecycle. |
| **OIBus**          | `oibus`          | The main application. Started and monitored by the launcher.                             |

## Folder Structure {#folder-structure}

The launcher expects the following layout in its working directory (the OIBus installation folder):

```
OIBus/
├── oibus-launcher          ← the launcher binary (run by the OS service)
├── binaries/
│   └── oibus               ← active OIBus binary (oibus.exe on Windows)
├── update/                 ← staged update dropped here by the upgrade process
│   └── binaries/
│       └── oibus
└── backup/                 ← created automatically before an upgrade
    ├── oibus
    └── data-folder/        ← backup of the data folder (see note below)
```

:::info Partial data-folder backup
Only the parts of the data folder matching a configurable pattern are backed up to `data-folder/` —
by default, everything under `cache/`. This is not a full snapshot of the data folder. The pattern can
be overridden by a `backupFolders` entry in `update.json`, dropped alongside the staged update.

The databases that a new version may migrate (`oibus.db`, `crypto.db`, `cache/cache.db`, `logs/metrics.db` and the
`metadata.db` of each North cache) are always backed up, whatever the pattern: the previous version could not use them
once migrated.
:::

When an upgrade command is received from OIAnalytics, OIBus [verifies the release archive](./oibus-security.md#software-integrity)
it downloads, then places the new binary in `update/binaries/`.
The launcher detects it on the next start.

## Startup Sequence {#startup-sequence}

Every time `oibus-launcher` starts, it follows this sequence:

1. **Check for a staged update** — inspect the `update/` folder for new binaries.

2. **Apply the update** (if files are present):
   - Back up the current binary from `binaries/` and the matching parts of the data folder to `backup/`.
   - Replace the binary in `binaries/` with the one from `update/`.

3. **Start OIBus** — launch `oibus` from `binaries/` as a child process, forwarding all CLI arguments.

4. **Monitor for 30 seconds** — if OIBus exits or crashes within 30 seconds of an update, the launcher
   treats it as a failed upgrade:
   - Stops the crashed process.
   - Restores the previous binary and the backed-up parts of the data folder from `backup/`.
   - Restarts OIBus from the restored binary.

5. **Mark as stable** — if OIBus is still running after 30 seconds, the update is considered successful
   and the backup is cleaned up.

:::info No update found
If the `update/` folder is empty, the launcher skips steps 1–2 and goes directly to step 3.
:::

:::tip Crash recovery
The same monitoring logic applies even without an update. If OIBus crashes for any reason, the launcher
restarts it automatically — behaving like a process supervisor.
:::

## Command-Line Arguments {#command-line-arguments}

All arguments passed to `oibus-launcher` (except `--reset-password`) are forwarded to the `oibus` child
process. The launcher also automatically injects `--launcherVersion <version>` so OIBus knows which
launcher version is managing it.

The options that turn something on or off (`--version`, `--reset-password`, `--ignoreIpFilters`,
`--ignoreRemoteUpdate`) are on when given alone or with `true`, and off with `false` (`1` and `0`, `yes` and `no`, `y`
and `n` work too). The launcher stops with an error for another value, or for an option given twice, before starting
OIBus.

### `--config` {#--config}

Path to the OIBus data folder, relative to the folder the launcher runs in. Defaults to that folder if omitted.

```bash
oibus-launcher --config /path/to/OIBusData
```

```batch
oibus-launcher --config C:\OIBusData
```

### `--version` {#--version}

Print the versions of `oibus-launcher` and `oibus`, then exit. The launcher still checks whether a
staged update is present, but does not apply it — the binary/data-folder swap is skipped.

```bash
oibus-launcher --version
```

### `--reset-password` {#--reset-password}

Reset the admin user credentials to the defaults (`admin` / `pass`) and exit immediately.
Always provide `--config` alongside this flag so the launcher finds the correct database.

```bash
oibus-launcher --reset-password --config /path/to/OIBusData
```

**Recovery steps after a forgotten password:**

1. Stop the OIBus service.
2. Run the command above.
3. Restart the service.
4. Log in with `admin` / `pass`: OIBus asks you to change the password right away (see
   [Default Account](./oibus-security.md#default-account)).

:::caution
`--reset-password` is processed by the launcher only and is never forwarded to the `oibus` binary.
:::
