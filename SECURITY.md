# Security Policy

OIBus is developed and maintained by [Optimistik](https://optimistik.com). This policy tells you which versions of
OIBus receive security fixes, how to report a vulnerability, and what happens after you report it.

## Supported versions

Security fixes are released for the following versions only. Upgrade to the latest release of a supported line to get
them: fixes are not backported to older patch releases.

| Version              | Branch   | Security fixes                                                    |
| -------------------- | -------- | ----------------------------------------------------------------- |
| 4.x (latest minor)   | `main`   | Yes, from the release of 4.0.0                                    |
| 3.9.x (latest patch) | `stable` | Yes, until 12 months after the release of 4.0.0                   |
| 4.0 pre-releases     | `main`   | No: fixed in the next pre-release, never run them in production   |
| 3.8 and older        | -        | No                                                                |

Within the 4.x line, only the latest minor version is fixed: a vulnerability found while 4.1 is the latest minor
version is fixed in a 4.1 patch, not in a 4.0 patch.

> **TODO(owner):** confirm how long 3.9 keeps receiving security fixes after 4.0.0, and declare the support period
> required by the EU Cyber Resilience Act (at least 5 years, unless the product is expected to be used for less), then
> state it here.

## Reporting a vulnerability

**Do not report a vulnerability through a public GitHub issue, discussion or pull request.**

Report it privately, in one of these ways:

- **GitHub private vulnerability reporting** (preferred): open the
  [Security tab of the repository](https://github.com/OptimistikSAS/OIBus/security) and click **Report a vulnerability**,
  or go directly to the [new advisory form](https://github.com/OptimistikSAS/OIBus/security/advisories/new). Only the
  OIBus maintainers can read the report.
- **Email**: write to [oibus@optimistik.com](mailto:oibus@optimistik.com).

> **TODO(owner):** confirm the security contact address, or replace it with a dedicated one (for example
> `security@optimistik.com`), here, in `documentation/static/.well-known/security.txt` and in the vulnerability
> disclosure page of the documentation (en, fr, zh).

We accept reports in English and French.

To help us confirm and fix the issue quickly, include as much of the following as you can:

- the affected version of OIBus (shown on its About page) and the operating system, or Docker;
- the component concerned (web interface, public API, a connector, the launcher, the installer, …);
- a description of the vulnerability and of its impact: what an attacker can do, and what access they need first;
- the steps to reproduce it, a proof of concept, or the configuration involved (remove any secret first);
- whether you know of it being exploited, or disclosed elsewhere;
- how you want to be credited, if at all.

The same channels apply to a vulnerability in a dependency of OIBus that affects OIBus. For a vulnerability in the
dependency itself, please also report it to its maintainers.

## What to expect

| Step               | Our commitment                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------- |
| Acknowledgement    | Within 3 business days of your report                                                         |
| Initial assessment | Within 10 business days: we confirm or reject the vulnerability and tell you its severity     |
| Fix                | Critical: 30 days. High: 60 days. Medium: 90 days. Low: in a later scheduled release          |
| Public disclosure  | When the fix is released, and no later than 90 days after your report unless agreed otherwise |

> **TODO(owner):** confirm these deadlines (they also appear in the documentation and in
> `.github/vulnerability-handling.md`).

Severity is rated with [CVSS v4](https://www.first.org/cvss/), weighted by the actual exposure of an OIBus installation.
Fix deadlines run from the confirmation of the vulnerability. We keep you informed of our progress at least every
2 weeks, and tell you beforehand if a deadline cannot be met, and why.

If we reject a report, we explain why. The following are usually not considered vulnerabilities:

- an issue that needs administrator access to OIBus, or to the machine it runs on, to begin with;
- a configuration documented as insecure (plain HTTP, a self-signed certificate, a proxy server open to any
  destination, …);
- a vulnerability in a dependency that OIBus does not reach, without a working proof of concept;
- a missing security header or best practice with no demonstrated impact.

## Coordinated disclosure

We follow coordinated vulnerability disclosure:

- Please keep the vulnerability confidential until the fix is released and the advisory published, or until the
  disclosure date agreed with us. Do not access, modify or delete data that is not yours, and do not disrupt OIBus
  installations you do not own.
- We work on the fix in a private GitHub security advisory, where we can invite you to review it.
- When the fix is released, we publish a [GitHub security advisory](https://github.com/OptimistikSAS/OIBus/security/advisories)
  with the affected and fixed versions, the severity, and the workarounds if any. We request a **CVE** identifier
  through GitHub for every vulnerability of medium severity or above. The advisory is also published in the GitHub
  Advisory Database (GHSA), which feeds Dependabot and the vulnerability scanners that use it.
- The release notes of the fixed versions reference the advisory.
- If the vulnerability is actively exploited before a fix is available, we may publish an advisory with mitigations
  first. We tell you beforehand.

We will not take legal action against anyone who reports a vulnerability in good faith and follows this policy.

> **TODO(owner):** have this safe harbor sentence approved by Optimistik's legal counsel, or remove it.

## Credit

Unless you prefer to remain anonymous, we credit you in the security advisory (as a GitHub credit, which also appears
on your profile) and in the release notes, with the name or handle you choose.

We do not run a bug bounty program and do not pay for reports.

## How users learn about security fixes

- **GitHub security advisories**: watch the repository with **Custom → Security alerts** to be notified of new
  advisories, or let Dependabot and your scanners pick them up from the GitHub Advisory Database.
- **Releases**: watch the repository with **Custom → Releases**. The release notes list the security fixes.
- **SBOM**: each stable release ships a CycloneDX SBOM (`oibus-sbom.json`) that vulnerability scanners can check.
- **OIAnalytics**: customers whose OIBus instances are registered with OIAnalytics are informed of the security fixes
  that affect them, and can upgrade these instances remotely from OIAnalytics.

See [Vulnerability Reporting and Security Updates](https://oibus.optimistik.com/docs/guide/advanced/vulnerability-disclosure)
in the documentation.

## Regulatory reporting

As the manufacturer of OIBus, Optimistik notifies actively exploited vulnerabilities and severe incidents affecting
OIBus to the authorities, as required by the EU Cyber Resilience Act (Regulation (EU) 2024/2847, Article 14). This does
not change what you can expect from us as a reporter.

## Repository security

- Write access to the repository is limited to the maintainers who need it, requires multi-factor authentication, and
  is reviewed regularly.
- The `main` and `stable` branches are protected: every change goes through a reviewed pull request.
- Dependencies are monitored for known vulnerabilities and kept up to date by Renovate and Dependabot.
- Release binaries are built by GitHub Actions from the tagged source.
