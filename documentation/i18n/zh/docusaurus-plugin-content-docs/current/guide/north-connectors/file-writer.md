# 文件写入

**文件写入北向连接器**将文件写入磁盘上指定的输出文件夹。此连接器适用于本地存储、数据处理管道或与基于文件的系统集成。

它只接收文件：记录列表（包括 OIAnalytics 设定值）由转换器（例如[文件](../data-flow/transformers.mdx#file-from-records)）
写入文件。

## 特定设置 {#specific-settings}

| 设置           | 描述                                                                 | 示例值            |
| -------------- | -------------------------------------------------------------------- | ----------------- |
| **输出文件夹** | 存储文件的目录。相对路径基于**数据文件夹**解析（参见 _关于_ 部分）。 | `/data/oibus-out` |

:::info OIBus 自身的文件
此连接器从不覆盖 OIBus 自身使用的文件：`oibus.db`、`crypto.db`、[初始化文件](../administration/init-file.mdx)
（`oibus.init.json` 或 `oibus.init.failed.json`）、内存转储（`oibus-memory-dump-*.heapsnapshot`）、`logs` 文件夹中的数据库
和日志文件，以及数据文件夹的 `cache`、`certs` 和 `helpers` 文件夹和安装文件夹的 `binaries` 和 `update` 文件夹中的所有内容。
这五个文件夹不能用作输出文件夹。安装文件夹中启动器的文件（`oibus-launcher`、`update.json` 以及更新期间创建的备份）同样受到保护。
会替换这些文件的内容不会被写入，并按连接器通常的错误管理方式处理。数据文件夹和安装文件夹中的其他文件夹可以使用。
:::

### 网络共享身份验证（仅限 Windows） {#network-share-authentication-windows-only}

要写入 Windows 网络共享，请将**输出文件夹**设置为 UNC 路径（`\\server\share\...`）并提供凭据：

| 设置           | 描述                                                    | 示例值      |
| -------------- | ------------------------------------------------------- | ----------- |
| **SMB 用户名** | 用于对网络共享进行身份验证的用户名。                    | `svc_oibus` |
| **SMB 密码**   | SMB 用户名对应的密码。                                  | `••••••••`  |
| **SMB 域**     | SMB 用户名所在的域（可选，例如用于 Active Directory）。 | `CORP`      |

:::info 仅限 Windows
这些字段仅在 OIBus 运行于 Windows 时出现。OIBus 在写入前会对服务器进行 SMB 会话身份验证（`net use`），并在连接器
断开连接时将其移除。此过程不经过 Windows 凭据管理器，因此即使 OIBus 以 Windows 服务方式运行时也能正常工作——在这种
情况下，仅限交互式会话的凭据管理器即使在原本有权访问该共享的账户下也不可靠。
:::

### 文件名 {#file-names}

文件以其转换器给出的名称写入，不含其子文件夹：即
[文件](../data-flow/transformers.mdx#file-from-file)和
[文件](../data-flow/transformers.mdx#file-from-records)转换器的**文件名**（例如 `@SourceFilename-@CurrentDate@SourceExtension`）。

## 最佳实践 {#best-practices}

- 为输出文件夹使用**绝对路径**，以避免歧义。
- 为每个连接器创建**专用目录**，以保持文件的条理性。
- 结合[转换器](./common-settings.md#transformers)以：
  - 将数据转换为其他格式（例如 JSON、CSV）。
  - 在写入前过滤或丰富数据。
- 监控磁盘空间使用情况，尤其是在处理大量数据时。
