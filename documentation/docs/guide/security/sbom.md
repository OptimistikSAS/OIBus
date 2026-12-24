---
title: Software Bill of Materials (SBOM)
sidebar_label: SBOM
description: Download the Software Bill of Materials of OIBus, in CycloneDX JSON, to scan its dependencies for vulnerabilities and check their licences.
keywords: [SBOM, Software Bill of Materials, CycloneDX, dependencies, vulnerability scan, licence compliance]
---

# Software Bill of Materials (SBOM)

Each release of OIBus comes with an SBOM: `oibus-sbom.json`, in the [CycloneDX](https://cyclonedx.org/) JSON format. Use it to look for known vulnerabilities in the dependencies of OIBus, or to check their licences.

:::concept[What is an SBOM?]
A Software Bill of Materials lists the components of a software product, with their versions and their licences, like the list of ingredients on a food product.

When a vulnerability is found in a library, the SBOM tells you at once whether a product you run contains it. Security and compliance teams use tools that read these files automatically.
:::

## Format {#format}

The SBOM follows CycloneDX, an open standard of the OWASP foundation that most security tools read. The tool [`cdxgen`](https://github.com/CycloneDX/cdxgen) generates it for each release, from the whole repository: backend, frontend, launcher and documentation.

## Download the SBOM {#downloading-the-sbom}

### From GitHub (recommended) {#github-releases-recommended}

Each stable release has `oibus-sbom.json` among its files. For the latest one:

```
https://github.com/OptimistikSAS/OIBus/releases/latest/download/oibus-sbom.json
```

For another version, use its tag:

```
https://github.com/OptimistikSAS/OIBus/releases/download/v4.x.y/oibus-sbom.json
```

The [Releases page](https://github.com/OptimistikSAS/OIBus/releases) lists all the files.

### In the archive of OIBus {#bundled-inside-the-binary-archive}

The archive of each platform (`oibus-win_x64-<version>.zip`, `oibus-linux_x64-<version>.zip`, etc.) contains `oibus-sbom.json`. This is where you find the SBOM of a pre-release, which has no separate file on GitHub.

## Use the SBOM {#using-the-sbom}

### Scan for vulnerabilities {#vulnerability-scanning}

| Tool                                                 | Command                              |
| ---------------------------------------------------- | ------------------------------------ |
| [Grype](https://github.com/anchore/grype)            | `grype sbom:oibus-sbom.json`         |
| [Trivy](https://trivy.dev/)                          | `trivy sbom oibus-sbom.json`         |
| [OSV-Scanner](https://google.github.io/osv-scanner/) | `osv-scanner --sbom oibus-sbom.json` |

A vulnerability in a dependency does not always affect OIBus. If you think it does, [report it privately](./vulnerability-disclosure.md#reporting-a-vulnerability).

### Monitor continuously {#continuous-monitoring}

[OWASP Dependency-Track](https://dependencytrack.org/) compares the SBOMs you upload with several vulnerability databases (NVD, OSV, GitHub Advisories). Upload `oibus-sbom.json` with its web interface or its REST API.

### Check the licences {#license-compliance}

[FOSSA](https://fossa.com/) and [CycloneDX CLI](https://github.com/CycloneDX/cyclonedx-cli) read the SBOM to list the licences or produce compliance reports.

### Read the SBOM {#viewing-the-sbom}

Open the file in a text editor, or list the components with `jq`:

```bash
jq '.components[] | {name, version, licenses}' oibus-sbom.json
```

## How the SBOM is generated {#generation-process}

The [build workflow](https://github.com/OptimistikSAS/OIBus/blob/main/.github/workflows/build.yml) generates the SBOM for each release, before it compiles the binaries, with the dependencies of this release:

```bash
cdxgen . -o oibus-sbom.json --recurse
```

With `--recurse`, one file covers all the projects of the repository.
