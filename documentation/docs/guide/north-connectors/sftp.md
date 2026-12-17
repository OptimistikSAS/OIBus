# SFTP

The **SFTP North Connector** securely uploads files to an **SFTP (SSH File Transfer Protocol) server**.

## Specific Settings {#specific-settings}

| Setting              | Description                                                                                                           | Example Value   |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------- |
| **Host**             | IP address or hostname of the SFTP server.                                                                            | `192.168.1.100` |
| **Port**             | Port for the connection (default: `22`).                                                                              | `22`            |
| **Trusted host key** | Host key of the SFTP server, selected from the [certificate store](../engine/certificates.md#adding-an-ssh-host-key). | `SFTP server`   |

### Authentication {#authentication}

| Setting            | Description                                                               | Example Value                      |
| ------------------ | ------------------------------------------------------------------------- | ---------------------------------- |
| **Authentication** | Authentication method.                                                    | `Username/Password`, `Private key` |
| **Username**       | Username for the SFTP server.                                             | `sftp_user`                        |
| **Password**       | Password. Required for Username/Password authentication.                  | `••••••••`                         |
| **Private key**    | Path to the private key file (PEM format). Required for Private key auth. | `/path/to/key.pem`                 |
| **Passphrase**     | Passphrase for the private key (if protected).                            | `••••••••`                         |

OIBus checks the host key of the SFTP server, and only connects to a server presenting the **Trusted host key**: see
[Server Host Key](../south-connectors/sftp.mdx#server-host-key) and
[Server Identity](../advanced/oibus-security.md#server-identity). It only negotiates the SSH algorithms listed in
[SSH Algorithms](../south-connectors/sftp.mdx#ssh-algorithms), without those based on SHA-1.

### File Configuration {#file-configuration}

| Setting           | Description                                              | Example Value |
| ----------------- | -------------------------------------------------------- | ------------- |
| **Remote folder** | Directory on the SFTP server where files will be stored. | `/data/oibus` |

The files are written with the name given by their transformer, without their sub-folder: the **Filename** of the
[File](../engine/transformers.mdx#file-from-file) and
[File](../engine/transformers.mdx#file-from-records) transformers (e.g. `@SourceFilename-@CurrentDate@SourceExtension`).
