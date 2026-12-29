---
title: Certificate store
sidebar_label: Certificates
description: Manage the certificates and SSH host keys of OIBus - create, import, trust, renew, export, revoke or delete them in one place.
keywords: [certificate store, certificate, certification authority, SSH host key, revocation, self-signed, private key, HTTPS]
---

# Certificate store

The certificate store holds the certificates OIBus presents to other machines, and those it trusts to validate the servers it connects to. The connectors, the history queries, the web server, the proxy server, the log exports and the registration with OIAnalytics select their certificates from it.

Open it from the **Certificate store** card, in the general settings of the **Engine** page.

:::concept[What is a certificate?]
A certificate is the identity card of a machine: it links a name to a key. The machine keeps the matching **private key** secret, and uses it to prove that the certificate is its own.

A **certification authority** (CA) issues certificates, like an administration issues identity cards. Whoever trusts the authority trusts the certificates it issued. A **self-signed** certificate has no authority behind it: you must trust it explicitly.

An SSH server has no certificate but a **host key**, which plays the same role.
:::

## Purposes {#purposes}

The purposes of an entry decide where you can select it:

| Purpose                   | Shown when adding as                            | Entry                                                                                   | Selected by                                                                                                                                                                                                                              |
| ------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Trust**                 | **Trust a server or a certification authority** | A certification authority, a server certificate or an SSH host key, without private key | **Trusted certificate** of the TLS connections, **Trusted server certificate** of the OPC UA connectors, **Trusted host key** of the SFTP connectors                                                                                     |
| **Server authentication** | **OIBus as a server**                           | A certificate with its private key, which OIBus presents to its clients                 | [Web server](../administration/engine-settings.mdx#https) and [proxy server](../administration/engine-settings.mdx#proxy-server-https), when they serve HTTPS                                                                            |
| **Client authentication** | **OIBus as a client**                           | A certificate with its private key, which OIBus presents to the servers it connects to  | **OIBus client certificate** and **User certificate** of the OPC UA connectors, **Client certificate** of the MQTT connectors and of the syslog export, certificate authentication of the OIAnalytics and Azure Data Explorer connectors |

A certificate with its private key can have both authentication purposes, but never the trust purpose. You can change its purposes, unless something still uses it for the purpose you remove.

A certificate field only offers the entries that match its purpose and its format. When you save, OIBus refuses an entry that does not exist, is revoked or does not match.

## Find an entry {#store-page}

Search the entries by name, subject, issuer or fingerprint. Filter them by purpose, format, status, [validity](#validity), usage and key type. The address of the page keeps the filters, so you can bookmark or share a filtered list.

Select an entry to see its subject and issuer, subject alternative names, SHA-256 fingerprint and chain, what uses it, and who created, updated or revoked it.

Below the entries, a collapsed list shows the [certification authorities of Node.js and of the operating system](#certification-authorities).

## Add a certificate {#adding-a-certificate}

Click **Add**, choose what the certificate is for, then how to add it:

| What is it for?                                 | How is it added?                                                                                                                                                            |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Trust a server or a certification authority** | [Import a trusted certificate](#importing-a-trusted-certificate), or [add an SSH host key](#adding-an-ssh-host-key)                                                         |
| **OIBus as a server**, **OIBus as a client**    | [Generate a self-signed certificate](#generating-a-self-signed-certificate), or [import a certificate with its private key](#importing-a-certificate-signed-by-your-own-ca) |

You can also add a certificate from a certificate field of a connector or of an engine setting. It gets the purpose of this field.

### Generate a self-signed certificate {#generating-a-self-signed-certificate}

Fill in the subject (common name, country, state or province, locality, organization), the number of days before expiry, the purposes and the key type:

| Key type       | Size                                     | Use it for                                                                                    |
| -------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------- |
| **RSA**        | 4096 bits by default, from 2048 to 16384 | Everything. OPC UA and the authentication of the OIAnalytics and Azure connectors require it. |
| **EC (ECDSA)** | Curve P-256 or P-384                     | HTTPS and TLS connections (MQTT, REST): smaller and faster than RSA for the same security.    |

OIBus generates the key pair, signs the certificate and stores the private key encrypted. When you regenerate a certificate, it keeps its key type and size by default.

### Import a certificate with its private key {#importing-a-certificate-signed-by-your-own-ca}

Import a certificate that your own certification authority issued for OIBus. Choose or drop each part as a file, or paste its PEM text with **Paste**:

| Field                            | Content                                                                                                                                        |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Certificate**                  | The certificate of OIBus, in PEM (`.pem`, `.crt`, `.cer`) or DER (`.der`, `.cer`).                                                             |
| **Private key**                  | The matching RSA or EC private key, in PKCS#1 or PKCS#8, PEM or DER.                                                                           |
| **Private key passphrase**       | The passphrase of the private key, when it is encrypted.                                                                                       |
| **Certificate chain (optional)** | The certificates of the intermediate and root authorities, in one PEM file. OIBus stores the chain as it is, without checking that it matches. |
| **Purposes**                     | The purpose you chose is checked. Check the other one if OIBus also presents the certificate in the other role.                                |

OIBus refuses the import when the private key does not match the certificate.

A private key encrypted with an old algorithm (DES, RC2) is refused. Encrypt it again with AES:

```bash
openssl pkcs8 -topk8 -v2 aes-256-cbc -in private-key.pem -out private-key-aes.pem
```

:::info[PKCS#12 bundles]
OIBus does not import `.pfx` and `.p12` files. Extract the certificate and the key first:

```bash
openssl pkcs12 -in bundle.pfx -clcerts -nokeys -out certificate.pem
openssl pkcs12 -in bundle.pfx -nocerts -nodes -out private-key.pem
```

:::

### Import a trusted certificate {#importing-a-trusted-certificate}

Import a trusted certificate when a server presents an internal or self-signed certificate. Choose a file (PEM, CRT, CER or DER) or paste its PEM text. OIBus recognises its kind from its content:

| Kind                        | What the server must present                                                         |
| --------------------------- | ------------------------------------------------------------------------------------ |
| **Certification authority** | A certificate issued by this authority. The TLS connectors also check the host name. |
| **Server certificate**      | Exactly this certificate, whatever the host name.                                    |

Import each certificate to trust on its own, without chain.

You often do not need to import anything:

- When you test a connection, OIBus shows the certificate of the server and offers to trust it. See [Server identity](./overview.md#server-identity).
- The [standard validation](./overview.md#standard-validation) already trusts the internal authorities that the operating system trusts (Group Policy on Windows, keychain on macOS, `/etc/ssl/certs` on Linux). Import one only to validate a connector against it alone, or to trust it on this OIBus whatever the machine.

### Add an SSH host key {#adding-an-ssh-host-key}

The SFTP connectors trust the host key of their server. Paste the key on one line, in one of these forms:

- the content of its `.pub` file: `ssh-ed25519 AAAA...` (the comment is ignored);
- a line of a `known_hosts` file: `sftp.example.com ssh-ed25519 AAAA...`. The lines with `@cert-authority` or `@revoked` are refused.

A host key does not expire. The store holds each key only once.

## Validity {#validity}

| Validity      | Meaning                      |
| ------------- | ---------------------------- |
| **Valid**     | Expires in more than 30 days |
| **Expiring**  | Expires within 30 days       |
| **Expired**   | The expiry date is past      |
| **No expiry** | An SSH host key              |

The home page and the store show the certificates that are in use and expiring or expired. OIBus also logs a warning when it starts, then every day, for each of them that a running component uses: not for a disabled connector, for example. Renew them in time: a server does not accept an expired certificate from OIBus, and OIBus refuses a server whose certificate, or the authority that issued it, has expired. The connections already open continue: the first failure can come long after the expiry, at the next reconnection.

A connector that refuses its server for this reason logs which certificate to renew, and keeps retrying: it connects by itself once the server presents a valid certificate. The connection test gives the same reason.

When a connection fails while the certificate that OIBus presents has expired, the error names this certificate. The servers often just close the connection.

:::note[Exception: OPC UA]
An OPC UA connector that trusts the **certificate of the server** itself still accepts it once expired, and logs a warning at each connection. Many OPC UA servers keep the self-signed certificate they generated at their installation. To refuse the expired certificates, trust a certification authority instead.
:::

- **Generated certificate**: regenerate it. What presents it (connectors, history queries, syslog export, web server, proxy server) restarts at once with the new one. The servers that trusted the previous one must trust the new one.
- **Imported certificate**: import the new one, then select it where the previous one was used.

## Usages {#usages}

The **Used by** column counts what selects each entry: South and North connectors, history queries, web server, proxy server, upstream proxy, registration with OIAnalytics, Loki and syslog exports. Select it to list them, with a link to each. The **Usage** filter shows the unused entries, which you can delete.

## Revoke a certificate {#revoking-a-certificate}

Revoke an entry when its private key may have leaked, or when you no longer trust the server, the authority or the host key. You can give a reason. A revoked entry stays in the store, and:

- OIBus no longer presents nor trusts it. The connectors, history queries and log exports that use it restart, and refuse to connect until you select another certificate.
- OIBus refuses any server that presents it, alone or in a chain, even with the standard validation.
- Nobody can import, add, trust or select it again.

You cannot revoke the certificate of the web server, of the proxy server or of the registration with OIAnalytics while it is in use: select another one there first.

You cannot regenerate a revoked certificate: create a new one. OIBus logs each revocation and reinstatement, and records it in the [audit trail](../administration/audit-trail.mdx) with its author.

### Reinstate a certificate {#reinstating-a-certificate}

If you revoked a certificate by mistake, reinstate it with the **Reinstate** action of its row. It is active again, and what still selects it restarts to use it.

## Certification authorities of Node.js and of the operating system {#certification-authorities}

The [standard validation](./overview.md#standard-validation) trusts the certification authorities bundled with Node.js and those of the operating system. The store page lists them, with their subject, source (**Node.js**, **OS** or both), expiry and fingerprint, and the servers OIBus reached through each one since it started.

| Status          | Meaning                                                                  |
| --------------- | ------------------------------------------------------------------------ |
| **Trusted**     | The standard validation trusts it.                                       |
| **Not trusted** | The certification authorities of the operating system could not be read. |
| **Revoked**     | You revoked it in OIBus: every server it issued is refused.              |

OIBus never changes these lists, nor the operating system. You can:

- **Export** an authority, in PEM.
- **Revoke** it: OIBus refuses every server it issued, whatever the validation and the connector, including Amazon S3, Azure Data Explorer and MongoDB. This also covers a certificate of the authority issued again or cross-signed with the same key. The connectors that check the certificate of their server reconnect.
- **Reinstate** it.

You cannot revoke the authority through which the registration last reached OIAnalytics: OIBus would lose its connection to OIAnalytics.

The revocations are part of the [exported configuration](../administration/config-export-import.mdx): an OIBus that imports it refuses the same authorities. A revoked authority stays in the list, even when this machine no longer has it, so that you can reinstate it.

## Export a certificate {#downloading-a-certificate}

The **Export certificate** action of a row offers these options:

| Option                  | Effect                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------ |
| **Format**              | **PEM (.pem)** or **DER (.cer)**. OPC UA servers such as Kepware expect DER.                     |
| **Include CA chain**    | Adds the stored chain to the file. Only with PEM, because a DER file holds a single certificate. |
| **Include private key** | Exports the private key in a second file, encrypted (see below).                                 |

### Export the private key {#downloading-the-private-key}

OIBus only exports a private key encrypted. Select **Include private key** and enter a passphrase of at least 8 characters, twice. The file is an encrypted PKCS#8 PEM file (PBES2 with PBKDF2-HMAC-SHA256 and AES-256-CBC).

OIBus does not store the passphrase: if you lose it, the file is unusable. OIBus logs each export of a private key with its author.

To check the exported key:

```bash
openssl pkcs8 -in private-key.pem -passin pass:yourpassphrase -noout
```

## Delete a certificate {#deleting-a-certificate}

- **An entry in use** cannot be deleted: OIBus lists what uses it. Select another certificate there first.
- **A revoked certificate** can be deleted once it has expired, or after you reinstate it. It would otherwise be possible to import it again.
- **A revoked SSH host key** does not expire: reinstate it to delete it.
