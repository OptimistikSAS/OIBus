---
sidebar_position: 3
---

# OIBus Security

## Credential Storage

### Login Passwords

User passwords are hashed with **Argon2** before being stored in `oibus.db`. The plaintext password is
never persisted — only the hash. Argon2 is a memory-hard hashing function designed to resist brute-force
and GPU-accelerated attacks.

### Connector Secrets

Passwords, tokens, and API keys configured in South and North connectors are encrypted at rest using
**AES-256-CBC**:

- A 256-bit key and a 128-bit initialisation vector (IV) are generated with a cryptographically secure
  random number generator during OIBus initialisation.
- The key and IV are stored as base64 strings in **`crypto.db`** — a separate SQLite database from the
  main configuration database.
- Encrypted secrets are stored in **`oibus.db`** and can only be decrypted when both databases are
  present.

:::danger Protect crypto.db
If `crypto.db` is deleted or lost, OIBus can no longer decrypt any connector secret. All secrets must
be re-entered after restarting OIBus. Treat `crypto.db` with the same care as a private key file.
:::

### Database Layout

OIBus uses five SQLite databases:

| Database         | Contents                                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **`oibus.db`**   | All configuration: connectors, items, scan modes, IP filters, users (hashed passwords), encrypted secrets.                 |
| **`crypto.db`**  | AES-256-CBC key and IV used to encrypt/decrypt connector secrets.                                                          |
| **`logs.db`**    | Runtime log entries. Stored under the `logs/` subfolder.                                                                   |
| **`metrics.db`** | South/North/history-query runtime metrics, updated on every scan and every North send. Stored under the `logs/` subfolder. |
| **`cache.db`**   | South connector cache (values pending transmission to North connectors). Stored under the `cache/` subfolder.              |

Backing up both `oibus.db` and `crypto.db` together is necessary for a complete, restorable snapshot.

## Web Interface Authentication

The OIBus web interface supports two authentication methods:

### JWT (Primary)

After a successful login, OIBus issues a **JWT signed with RS256** (RSA-SHA256). The token:

- Has a **7-day lifetime by default**, configurable in engine settings from 1 hour up to 30 days.
- Is signed with an RSA private key held by OIBus.
- Is verified on every API request using the corresponding public key.
- Contains the user's login and a hash of their password — the token is automatically invalidated if the
  password changes.

### Basic Auth (API / CLI)

HTTP Basic Authentication is also accepted on every API endpoint except the public status endpoints
(`/api/status`, `/api/engine/status`), which require no authentication. It is used by curl-based automation scripts
(see [automated installation](../installation/disk-image.mdx)) and by tools that do not support JWT.

:::tip
For scripted access, prefer a dedicated API approach and always run scripts on the OIBus host itself
(`localhost`) so credentials are not transmitted over the network unencrypted.
:::

## IP Filtering

OIBus enforces IP-based access control at the HTTP request level. Requests from unlisted addresses
receive an HTTP 401 response before any authentication is attempted.

Key behaviours:

| Behaviour               | Detail                                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------------------- |
| **Localhost bypass**    | `127.0.0.1`, `::1`, and other loopback addresses are always allowed, regardless of the filter list.           |
| **Wildcard**            | An entry of `*` allows all remote addresses.                                                                  |
| **IPv4 / IPv6**         | Both formats are supported. IPv4-mapped IPv6 addresses (e.g. `::ffff:192.168.1.1`) are handled transparently. |
| **Pattern matching**    | Entries support `*` as a wildcard (compiled internally to a regular expression), allowing subnet-style rules. |
| **Disable for testing** | Pass `--ignore-ip-filters` to `oibus-launcher` to bypass all IP checks without modifying the configuration.   |

See [IP Filters](../engine/ip-filters.mdx) for configuration details.

## OIAnalytics Secret Exchange

When secrets are entered or updated through OIAnalytics, they are encrypted **in the browser** before
being transmitted, using OIBus's RSA public key (RSA-OAEP, 4096-bit). This means:

- OIAnalytics never sees or stores plaintext secrets.
- Only OIBus, holding the matching private key, can decrypt them.
- When OIBus sends its configuration to OIAnalytics, all secret fields are stripped out before
  transmission.

The RSA key pair is generated during OIAnalytics registration and can be rotated with the
**Regenerate cipher keys** remote command. After rotation, any secrets previously entered through
OIAnalytics must be re-entered because the old ciphertext can no longer be decrypted.

Separately, OIBus generates its own 4096-bit RSA certificate/key pair at startup (`private.pem` /
`public.pem` / `cert.pem`) — this is what signs the JWTs described above, and is also used to self-sign
the certificate presented for OPC UA connections. It is a distinct key pair from the one used for
OIAnalytics secret exchange.

## Network Security

OIBus does **not** support HTTPS natively. The web interface runs on plain HTTP (port 2223 by default).

For production environments where the interface is accessed remotely:

1. Place OIBus behind a **reverse proxy** (nginx, Apache, Caddy) that terminates TLS.
2. Configure the proxy to forward requests to `http://localhost:2223`.
3. Use [IP filters](../engine/ip-filters.mdx) to prevent direct access on port 2223 from outside the host.
4. For external access, prefer a **VPN** over exposing the reverse proxy to the public internet.

## Data Source Access

Apply the principle of least privilege for every system OIBus connects to:

- Create a **dedicated account** for OIBus — do not reuse service accounts shared with other tools.
- Grant **read-only permissions** for South connectors that only query data.
- Restrict the account to the specific databases, tags, or topics it needs — nothing broader.
- Prefer **key-based or token-based authentication** over passwords where the protocol supports it.
- Rotate credentials periodically and update them in OIBus connector settings.

## Software Integrity

- **Open source**: The full source code is publicly available on
  [GitHub](https://github.com/OptimistikSAS/OIBus). All commits go through team review before merging.
- **Official builds**: Release binaries are built by GitHub Actions from the tagged source, and
  published only once a maintainer other than the one who started the release, or a repository
  administrator, approves it. The build pipeline is auditable via the repository's Actions workflows.
- **Dependency monitoring**: [Dependabot](https://github.com/OptimistikSAS/OIBus/security/dependabot)
  continuously scans dependencies for known vulnerabilities and opens pull requests to update them.
- **Custom compilation**: The open-source licence and public codebase allow you to compile OIBus from
  source and audit it independently before deploying to sensitive environments.
- **Software Bill of Materials**: Every stable release ships a CycloneDX SBOM (`oibus-sbom.json`)
  listing all components and their versions, ready for vulnerability scanning or licence compliance
  checks. See [Software Bill of Materials](./oibus-sbom.md) for details.
- **Signed Docker image**: from OIBus 3.9.10, the image is signed with Sigstore by the release workflow, once the
  release is approved. See [Docker Image Signature](#docker-image-signature).

### Docker Image Signature

From OIBus 3.9.10, the release workflow signs the multi-arch image it publishes to `ghcr.io/optimistiksas/oibus` with
[Sigstore](https://www.sigstore.dev/), without a key: the short-lived signing certificate names the workflow that signed
and the release tag it ran from, and the signature is recorded in the public Rekor transparency log. The signature
covers the image index, which lists each platform image. Check the image of a version with
[cosign](https://docs.sigstore.dev/cosign/system_config/installation/) 3 or later:

```bash
cosign verify ghcr.io/optimistiksas/oibus:v3.9.10 \
  --certificate-identity https://github.com/OptimistikSAS/OIBus/.github/workflows/build.yml@refs/tags/v3.9.10 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

The command prints the digest of the signed image: deploy this digest rather than the tag, which a later push can move
(`latest` and `beta` move at each release).

To accept any release, for example in the policy of a registry or of a cluster, match the identity with
`--certificate-identity-regexp` instead:

```text
^https://github\.com/OptimistikSAS/OIBus/\.github/workflows/build\.yml@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$
```

This expression leaves out the pre-releases (`v3.9.10-beta-1`), which are not meant for production. Keep it anchored on
`@refs/tags/`: a run of the workflow from a branch gets a certificate of its own, which must not be accepted. In
Kubernetes, an admission controller that verifies Sigstore signatures, such as the Sigstore policy-controller or Kyverno,
can refuse a pod whose image does not match this identity: check that its version supports the Sigstore bundles that
cosign 3 attaches to the image.

The images of OIBus 4 are signed by the `docker.yml` workflow instead: use
`https://github.com/OptimistikSAS/OIBus/.github/workflows/docker.yml@refs/tags/v4.0.0` as identity, and see the
documentation of OIBus 4.
