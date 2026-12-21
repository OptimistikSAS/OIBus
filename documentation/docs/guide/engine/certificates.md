---
sidebar_position: 5
---

# Certificates

The certificate store (the **Certificate store** card in the general settings of the **Engine** page) holds the certificates OIBus presents, with their
private key, and the certificates and SSH host keys it trusts to validate the identity of the servers it connects to.
The connectors, the history queries, the web server (HTTPS) and the registration with OIAnalytics select their
certificates from it.

## Purposes {#purposes}

Each entry of the store has one or more purposes, which decide where it can be selected:

| Purpose                   | Shown when adding as                            | Entries                                                                                                       | Selected by                                                                                                                                                                                                     |
| ------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Trust**                 | **Trust a server or a certification authority** | A certification authority, the certificate of a server or the host key of an SSH server, without private key. | The **Trusted certificate** of the TLS connectors and of the registration, the **Trusted server certificate** of the OPC UA connectors, the **Trusted host key** of the SFTP connectors.                        |
| **Server authentication** | **OIBus as a server**                           | A certificate with its private key, presented by OIBus to the clients that connect to it.                     | The [web server](./engine-settings.mdx#https) (HTTPS).                                                                                                                                                          |
| **Client authentication** | **OIBus as a client**                           | A certificate with its private key, presented by OIBus to the servers it connects to.                         | The **Certificate** and **User certificate** of the OPC UA connectors, the **Client certificate** of the MQTT connectors, the certificate authentication of the OIAnalytics and Azure Data Explorer connectors. |

A certificate with its private key can have both the server and the client authentication purposes, never the trust
purpose; a trusted certificate or host key only has the trust purpose. The purposes of a certificate with its private
key are changed from its edit dialog, unless something still selects it for a purpose it would lose.

A certificate field only offers the entries of its purpose (and of its format: an SFTP connector only offers SSH host
keys). On save, OIBus refuses a connector, a history query, the web server or the registration selecting a certificate
which does not exist, is revoked, or does not have the purpose (or format) of its field.

## Store Page {#store-page}

The store page lists the entries with their kind (key pair, certification authority, server certificate or SSH host
key), purposes, expiry and usages. They can be searched by name, subject, issuer or fingerprint, filtered by purpose,
format (X.509 certificate or SSH host key), status (active or revoked), [validity](#validity), usage (used or unused)
and key type, and sorted by name, expiry or update date. The filters are kept in the address of the page, so that a filtered view can
be bookmarked or shared.

Selecting an entry shows its details: subject and issuer, subject alternative names, SHA-256 fingerprint, certificate
chain, the connectors and history queries using it, and who created, updated or revoked it, and when. The **Edit**
button of the details edits it.

Below the store, a collapsed list shows the
[certification authorities of Node.js and of the operating system](#certification-authorities), which OIBus can only
revoke.

## Adding a Certificate {#adding-a-certificate}

Click **Add**, choose what the certificate is for (its [purpose](#purposes)), then how it is added:

| Purpose                                         | Methods                                                                                                                                                           |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Trust a server or a certification authority** | [Import a trusted certificate](#importing-a-trusted-certificate), or [add an SSH host key](#adding-an-ssh-host-key).                                              |
| **OIBus as a server**                           | [Generate a self-signed certificate](#generating-a-self-signed-certificate), or [import it with its private key](#importing-a-certificate-signed-by-your-own-ca). |
| **OIBus as a client**                           | [Generate a self-signed certificate](#generating-a-self-signed-certificate), or [import it with its private key](#importing-a-certificate-signed-by-your-own-ca). |

A certificate field of a connector, of the web server or of the registration also creates a certificate from its
selector, of the purpose of the field.

### Generating a Self-Signed Certificate {#generating-a-self-signed-certificate}

Fill in the subject fields (common name, country, state/province, locality, organization), the key type, the number of
days before expiry and the purposes. OIBus generates the key pair, signs the certificate itself and stores the private
key encrypted. The key type is either:

- **RSA**, of the key size chosen (4096 bits by default, from 2048 to 16384 bits);
- **EC (ECDSA)**, on the curve **P-256** or **P-384**: smaller and faster than RSA for the same security, for HTTPS and the TLS
  connections (MQTT, REST...).

OPC UA and the Azure authentication (Azure Data Explorer and OIAnalytics connectors) only accept RSA certificates: their certificate
fields only offer the RSA certificates of the store, and a certificate created from them is an RSA one. Regenerating a certificate keeps
its key type and size by default.

The displayed expiry is the certificate's actual `notAfter` date.

### Importing a Certificate with Its Private Key {#importing-a-certificate-signed-by-your-own-ca}

To present a certificate issued by your own certification authority, import it with its private key. You must supply:

- **Certificate** (required) — the leaf certificate, PEM (`.pem`, `.crt`, `.cer`) or DER (`.der`, `.cer`) encoded.
- **Private key** (required) — the matching private key, PKCS#1 (`-----BEGIN RSA PRIVATE KEY-----`) or PKCS#8
  (`-----BEGIN PRIVATE KEY-----`), PEM or DER encoded. Encrypted keys are accepted — supply the passphrase in the
  **Private key passphrase** field. A key encrypted with a legacy algorithm (DES, RC2) is refused: encrypt it again with
  AES first (`openssl pkcs8 -topk8 -v2 aes-256-cbc -in private-key.pem -out private-key-aes.pem`).
- **Certificate chain** (optional) — the intermediate and root CA certificates. Because a DER file can only hold a single certificate, a
  multi-certificate chain must be supplied as a concatenated PEM bundle.
- **Purposes** — the purpose chosen is checked; check the other one if the certificate is also presented as a server
  (or as a client).

Each of them is chosen or dropped as a file, or pasted as PEM text with its **Paste** switch (a DER content can only be
given as a file).

OIBus verifies that the private key matches the certificate's public key and rejects the import otherwise. The expiry is read from the
certificate itself. RSA and EC keys are supported. The CA chain is stored as provided; OIBus does not verify that it
actually chains up to the leaf certificate.

:::info
PKCS#12 / `.pfx` bundles are not supported. Extract the certificate and key first:

```bash
openssl pkcs12 -in bundle.pfx -clcerts -nokeys -out certificate.pem
openssl pkcs12 -in bundle.pfx -nocerts -nodes -out private-key.pem
```

:::

### Importing a Trusted Certificate {#importing-a-trusted-certificate}

The store holds the certificates OIBus **trusts**, without private key, to validate the certificate a server presents
when it uses an internal or self-signed certificate:

- a **certification authority** (an internal CA): the certificates it issued are validated against it, host name
  included for the TLS connectors;
- the **certificate of a server** (self-signed, or any certificate trusted as is): the server must present exactly this
  certificate, whatever its host name.

Choose the certificate file (PEM, CRT, CER or DER) or paste its PEM text. A trusted certificate is imported alone,
without chain: import each certificate to trust. OIBus tells a certification authority from a server certificate by
its content, and shows the kind in the list. A trusted certificate is never offered where OIBus presents its own
certificate (HTTPS, OPC UA), and it can be neither regenerated nor exported with a private key.

The certificate a server presents can also be trusted when testing the connection of a connector: see
[Server Identity](../advanced/oibus-security.md#server-identity).

An internal certification authority the operating system already trusts (deployed by Group Policy on Windows, in a
macOS keychain, or in `/etc/ssl/certs` on Linux) does not need to be imported: the
[standard validation](./engine-settings.mdx#standard-certificate-validation) trusts it, and the connectors keep the
**Standard** validation. Import
it to trust it on this OIBus only, whatever the machine, or to validate a connector against it alone.

### Adding an SSH Host Key {#adding-an-ssh-host-key}

The SFTP connectors trust the host key of their server, an entry of the store too. Paste the host key of the SSH server,
on one line, as in its `.pub` file (`ssh-ed25519 AAAA...`, the comment being ignored), or a line of a `known_hosts` file
(`sftp.example.com ssh-ed25519 AAAA...`). The `@cert-authority` and `@revoked` lines of a `known_hosts` file are refused.
A host key does not expire, and is only added once to the store.

## Validity {#validity}

Each entry is:

- **Valid**: it expires in more than 30 days;
- **Expiring**: it expires within 30 days;
- **Expired**: its expiry date is past;
- **No expiry**: an SSH host key.

A certificate in use which is expiring or expired is marked in the list with what uses it, and the home page shows a
banner listing these certificates, with a link to the store filtered on them. Renew them (regenerate a generated
certificate, import the new one otherwise) or select other ones before the connections fail: a certificate out of its
validity period is never trusted, and a server does not accept an expired certificate from OIBus. What presents a
regenerated certificate restarts to present the new one at once: the connectors and history queries, the export of the
logs to syslog, the web server and the proxy server.

## Usages {#usages}

The **Used by** column of the list shows how many South connectors, North connectors, history queries and parts of the
engine (the web server, the registration with OIAnalytics, and the export of the logs to Loki over `https://` or to
syslog over TLS) select each entry; selecting it, or the details of the entry, lists them, each with a link to its page. The **Usage** filter shows the entries used, or the unused ones to clean up the store.

## Revoking a Certificate {#revoking-a-certificate}

Revoke a certificate when its private key may have leaked, or when a server certificate, certification authority or
host key must no longer be trusted. Click the **revoke** button of its row, and give a reason if needed. A revoked entry
stays in the store, but:

- it is never presented nor trusted any more: the connectors and history queries using it are restarted, and refuse to
  connect until another certificate is selected, and so is the export of the logs to Loki or syslog using it;
- a server presenting it (its certificate, a certificate of its chain or its host key) is refused, even by the
  connectors validating it with the standard validation;
- it cannot be imported, added or trusted again, under any name, nor selected in a certificate field, where it is
  shown as revoked.

The certificates of the web server (HTTPS) and of the registration with OIAnalytics cannot be revoked: OIBus would no
longer serve HTTPS, or reach OIAnalytics. Select another certificate there first.

A revoked certificate cannot be regenerated: create a new one. Each revocation and reinstatement is logged, and recorded
in the [audit trail](./audit-trail.mdx) with the user who made it.

### Reinstating a Certificate {#reinstating-a-certificate}

A certificate revoked by mistake is reinstated with the **reinstate** button of its row: it is active again, what still
selects it is restarted to use it, and a server presenting it is no longer refused.

## Certification Authorities of Node.js and of the Operating System {#certification-authorities}

The [standard validation](../advanced/oibus-security.md#standard-validation) trusts the certification authorities bundled
with Node.js, and the [ones of the operating system](./engine-settings.mdx#standard-certificate-validation). They are not entries of
the store: the **Certification authorities of Node.js and of the operating system** list of the store page shows them,
collapsed at first. An authority of both is listed once. Each one shows its subject, source (**Node.js**, **OS** or
both), expiry, SHA-256 fingerprint, status (**Trusted**, **Not trusted** when the ones of the operating system could
not be read, or **Revoked**) and the servers OIBus reached through it since it started (the connectors, the
registration with OIAnalytics, a proxy...).

OIBus never changes these lists, nor the operating system. The only actions are:

- **Download**: the certificate of the authority, in PEM.
- **Revoke**: OIBus no longer trusts it. The standard validation leaves it out, so that the Amazon S3, Azure Data
  Explorer and MongoDB clients refuse it too, and every validation refuses a server it issued, even through a trusted
  certificate of the store. A certificate re-issued or cross-signed with the same key is refused too. The connectors
  checking the certificate of their server reconnect. A certification authority through which the registration reached
  OIAnalytics at its last connection, even before a restart, cannot be revoked: OIBus would be cut from OIAnalytics,
  which could then not reinstate it.
- **Reinstate**: a revoked one is trusted again.

A revocation is kept in the store as a revoked entry, which the store list does not show and which is exported with the
[configuration](./config-export-import.mdx): an OIBus importing it refuses the same certification authority. A revoked
authority no longer in the lists of this machine (removed from Node.js, or revoked in an imported configuration) stays
listed, to be reinstated. Reinstating it removes this entry. Each revocation and reinstatement is logged, and recorded in the [audit trail](./audit-trail.mdx).

## Downloading a Certificate {#downloading-a-certificate}

The **download** button on a certificate row opens a dialog offering:

- **Format** — **PEM** (`.pem`) or **DER** (`.cer`). DER is what OPC UA® servers such as Kepware expect, so it can be handed over directly
  without an `openssl` conversion round-trip.
- **Include the CA chain** — appends the stored chain to the exported file. Only available with PEM, since a DER file holds exactly one
  certificate.
- **Include the private key** — see below.

## Downloading the Private Key {#downloading-the-private-key}

The private key can be downloaded only in encrypted form. Tick **Include the private key** and enter a passphrase (at least 8 characters,
repeated for confirmation). OIBus produces a PKCS#8 encrypted PEM file (`-----BEGIN ENCRYPTED PRIVATE KEY-----`, PBES2 with
PBKDF2-HMAC-SHA256 and AES-256-CBC), downloaded alongside the certificate as a separate file.

The passphrase is never stored by OIBus — if you lose it the downloaded file is unusable. Every private key export is recorded in the OIBus
logs together with the user who requested it.

You can inspect or convert the downloaded key with:

```bash
openssl pkcs8 -in private-key.pem -passin pass:yourpassphrase -noout
```

## Deleting a Certificate {#deleting-a-certificate}

A certificate used by a connector, a history query, the web server (HTTPS), the registration or the export of the logs
cannot be deleted: OIBus lists what uses it, so that another certificate is selected there first.

A revoked certificate stays in the store until it expires, so that it cannot be imported or trusted again: it can only
be deleted once expired, or after being reinstated. A revoked SSH host key, which does not expire, stays in the store
for good, unless it is reinstated.
