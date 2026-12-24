---
title: Build the OIBus binaries
sidebar_label: Build OIBus
description: Build the OIBus binaries for Windows, Linux and macOS from the source code, start them, and create the Windows installer.
keywords: [build, binary, pkg, Windows installer, Inno Setup, Linux, macOS, Node.js]
displayed_sidebar: developerSidebar
---

# Build the OIBus binaries

A build produces two standalone binaries, `oibus` and `oibus-launcher`, which run without Node.js installed. OIBus uses [`@yao-pkg/pkg`](https://github.com/yao-pkg/pkg) for this: it packs the compiled code, its dependencies and Node.js in one file.

You do not need these binaries to develop: see [Set up your environment](./index.md#-setting-up-your-development-environment). The binaries of each version are on the [Releases page](https://github.com/OptimistikSAS/OIBus/releases).

## Build the binaries {#-building-binaries}

### Steps {#build-process-details}

Build on the platform you target: the native modules are the ones of the machine that builds. On Linux and macOS, first install the development library of unixODBC (`sudo apt-get install unixodbc-dev`, or `brew install unixodbc`).

Install the dependencies with `pnpm -r install`, then run, for example for Linux x64:

```bash
# 1. The web interface, in backend/dist/frontend
cd frontend
pnpm run build

# 2. The launcher
cd ../launcher
pnpm run build:linux-x64

# 3. The backend, which contains the web interface
cd ../backend
pnpm run build:linux-x64
```

To embed the documentation too, run `pnpm run build:embedded` in `documentation/` before the third step.

The result is in `build/bin/<platform>/`, at the root of the repository:

```
build/bin/linux-x64/
├── oibus-launcher
├── binaries/
│   └── oibus
└── ...               # the installation scripts of the platform
```

### Build commands {#available-build-commands}

The same commands exist in `backend/` and in `launcher/`:

| Command                      | Platform                         |
| ---------------------------- | -------------------------------- |
| `pnpm run build:win-x64`     | Windows x64                      |
| `pnpm run build:linux-x64`   | Linux x64                        |
| `pnpm run build:linux-arm64` | Linux ARM64 (Raspberry Pi 3 B+…) |
| `pnpm run build:macos-x64`   | macOS on Intel                   |
| `pnpm run build:macos-arm64` | macOS on Apple silicon           |

## Start a binary {#-starting-the-binary}

### Start commands {#available-start-commands}

| Command                      | Platform               |
| ---------------------------- | ---------------------- |
| `pnpm run start:win-x64`     | Windows x64            |
| `pnpm run start:linux-x64`   | Linux x64              |
| `pnpm run start:linux-arm64` | Linux ARM64            |
| `pnpm run start:macos-x64`   | macOS on Intel         |
| `pnpm run start:macos-arm64` | macOS on Apple silicon |

In `backend/`, these commands start OIBus alone. In `launcher/`, they start the launcher, which starts OIBus, as in production.

### Data folder {#data-folder}

These commands use `data-folder/`, at the root of the repository, for the configuration, the cache and the logs. It is the folder of the development version too: stop one before you start the other.

## Build the Windows installer {#windows-installer}

[Inno Setup](https://jrsoftware.org/isinfo.php) packs the binaries into an installer, described by `build/deps/win-x64/setup.iss`.

### What you need {#prerequisites}

- Windows, with Inno Setup 6.
- The Windows binaries of the [launcher and of the backend](#-building-binaries), already built: the installer does not build them.

### Without signature {#3-build-the-installer}

From the root of the repository, in PowerShell:

```powershell
& "C:\Program Files (x86)\Inno Setup 6\iscc.exe" "build\deps\win-x64\setup.iss" "/DMyAppVersion=4.0.0"
```

The installer is written to `build\bin\win-setup-release\oibus-setup.exe`. Windows warns that its publisher is unknown when it starts: use it for tests only.

### With signature {#certificate-setup}

`pnpm run build:win-setup-x64`, in `backend/`, builds the installer and signs it with the command of the environment variable `SIGN_TOOL_PATH`. This command receives the path of the file to sign. The signed installer also contains the SBOM: copy `oibus-sbom.json` to `build/bin/win-x64/` first (see [Software Bill of Materials](../guide/security/sbom.md)).

The official releases use `build/deps/win-x64/sign-kms.bat`, with the key of Optimistik in Google Cloud KMS. Only the [release workflow](./release.mdx) has access to it. To sign your own builds, give a script that calls `signtool` with your certificate.
