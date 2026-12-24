# SFTP

**SFTP 北向连接器**可将文件安全上传到 **SFTP（SSH 文件传输协议）服务器**。

## 特定设置 {#specific-settings}

| 设置                 | 说明                                                                                          | 示例值          |
| -------------------- | --------------------------------------------------------------------------------------------- | --------------- |
| **主机**             | SFTP 服务器的 IP 地址或主机名。                                                               | `192.168.1.100` |
| **端口**             | 连接使用的端口（默认：`22`）。                                                                | `22`            |
| **受信任的主机密钥** | SFTP 服务器的主机密钥，从[证书存储](../security/certificates.md#adding-an-ssh-host-key)中选择。 | `SFTP server`   |

### 身份验证 {#authentication}

| 设置         | 说明                                           | 示例值                |
| ------------ | ---------------------------------------------- | --------------------- |
| **认证**     | 身份验证方式。                                 | `用户名/密码`、`私钥` |
| **用户名**   | SFTP 服务器的用户名。                          | `sftp_user`           |
| **密码**     | 密码。用户名/密码身份验证时必填。              | `••••••••`            |
| **私钥**     | 私钥文件路径（PEM 格式）。私钥身份验证时必填。 | `/path/to/key.pem`    |
| **密码短语** | 私钥的密码短语（如果受保护）。                 | `••••••••`            |

OIBus 会检查 SFTP 服务器的主机密钥，并且只连接到提供**受信任的主机密钥**的服务器：参见
[服务器主机密钥](../south-connectors/sftp.mdx#server-host-key)和
[服务器身份](../security/overview.md#server-identity)。它只协商 [SSH 算法](../south-connectors/sftp.mdx#ssh-algorithms)中列出的 SSH 算法，
不包括基于 SHA-1 的算法。

### 文件配置 {#file-configuration}

| 设置           | 说明                          | 示例值        |
| -------------- | ----------------------------- | ------------- |
| **远程文件夹** | SFTP 服务器上存储文件的目录。 | `/data/oibus` |

文件以其转换器给出的名称写入，不含其子文件夹：即
[文件](../data-flow/transformers.mdx#file-from-file)和
[文件](../data-flow/transformers.mdx#file-from-records)转换器的**文件名**（例如 `@SourceFilename-@CurrentDate@SourceExtension`）。
