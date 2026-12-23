---
sidebar_position: 3.5
---

# TLS 清单

本页列出 OIBus 接受或发起的每一个连接，以及每个连接的安全方式：允许的 TLS 版本和密码套件、如何验证对端的证书，以及用户可以更改的内容。
本页用于评估 OIBus 安装的安全性；[OIBus 安全](./oibus-security.md)页面介绍安全功能本身。

## Node.js 的默认值 {#defaults-of-nodejs}

OIBus 运行在 Node.js 26 上，使用 OpenSSL 3.5。OIBus 没有在其客户端上设置 TLS 版本或密码套件：除非表格另有说明，每个客户端都使用 Node.js 的默认值。其[服务器](#servers)使用自己的设置。

| 设置                 | Node.js 26 的默认值                                                                                                                                                                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| TLS 版本             | TLS 1.2 和 TLS 1.3。服务器和客户端均拒绝 TLS 1.0 和 TLS 1.1。                                                                                                                                                                                          |
| TLS 1.3 密码套件     | `TLS_AES_256_GCM_SHA384`、`TLS_CHACHA20_POLY1305_SHA256`、`TLS_AES_128_GCM_SHA256`                                                                                                                                                                     |
| TLS 1.2 密码套件     | 优先使用 ECDHE 搭配 AES-GCM 或 ChaCha20-Poly1305，其次是 ECDHE 搭配 AES-CBC（SHA-256、SHA-384 和 SHA-1），以及 RSA 密钥交换搭配 AES-GCM 或 AES-CBC。不包含 RC4、DES、3DES、MD5、出口级、匿名或 NULL 套件。                                             |
| 证书验证             | 启用：检查证书链、其有效期和主机名                                                                                                                                                                                                                     |
| 受信任的证书颁发机构 | Node.js 自带的证书颁发机构（Mozilla 列表）以及 `NODE_EXTRA_CA_CERTS` 环境变量中的证书颁发机构。OIBus 会加入操作系统的证书颁发机构（在启动时读取），并排除在其证书存储中已吊销的证书颁发机构：参见[标准验证](./oibus-security.md#standard-validation)。 |

这些默认值只能从 OIBus 外部降低：通过 Node.js 选项（例如 `NODE_OPTIONS` 环境变量中的 `--tls-min-v1.0`）或主机的 OpenSSL 配置。OIBus 从不设置它们，无论它们如何设置，OIBus 的服务器都保持自己的设置。

## 服务器 {#servers}

| 组件                                                           | TLS 版本         | 密码套件        | 客户端证书 | 说明                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------- | ---------------- | --------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Web 服务器](../engine/engine-settings.mdx#https)（端口 2223） | TLS 1.2、TLS 1.3 | 仅 ECDHE + AEAD | 不请求     | 新安装的 OIBus 默认使用 HTTPS，并使用首次启动时生成的自签名证书（RSA 2048）；从 4.0 之前版本升级的 OIBus 继续使用 HTTP。当其证书无法加载时改用 HTTP，以便仍可访问其设置。启用时发送 [`Strict-Transport-Security`](../engine/engine-settings.mdx#strict-transport-security)（默认关闭），且仅在证书不是自签名证书时发送。对 HTTP 和自签名证书发出[警告](./oibus-security.md#security-warnings)。 |
| [代理服务器](../engine/engine-settings.mdx#proxy-server-https) | TLS 1.2、TLS 1.3 | 仅 ECDHE + AEAD | 不请求     | 默认使用 HTTP，可使用证书存储中的证书启用 HTTPS。证书无法加载时不会启动。它打开的 `CONNECT` 隧道端到端传输其客户端的 TLS；它自己转发的 `https://` 请求按 Node.js 默认值验证。对 HTTP 和自签名证书发出[警告](./oibus-security.md#security-warnings)。                                                                                                                                            |

两个服务器都接受证书存储中带私钥的任何证书（RSA 或 EC）。无论 Node.js 选项如何，它们都拒绝 TLS 1.0 和 TLS 1.1，并且在 TLS 1.2 下仅接受具有前向保密（ECDHE）和认证加密的套件，顺序如下：`ECDHE-ECDSA-AES128-GCM-SHA256`、`ECDHE-RSA-AES128-GCM-SHA256`、`ECDHE-ECDSA-AES256-GCM-SHA384`、`ECDHE-RSA-AES256-GCM-SHA384`、`ECDHE-ECDSA-CHACHA20-POLY1305`、`ECDHE-RSA-CHACHA20-POLY1305`。TLS 1.3 保留其三个套件。

## TLS 客户端 {#tls-clients}

此表中的组件通过**服务器证书验证**设置来验证其服务器的证书：**标准**（Node.js 和操作系统的证书颁发机构，在证书存储中[已吊销](../engine/certificates.md#certification-authorities)的除外）或**受信任的证书**，即在证书存储中选择的证书颁发机构或服务器本身的证书。
无论采用哪种验证方式，在证书存储中已吊销的证书都会被拒绝。当证书无法通过验证时，连接测试会显示该证书，以便在表单中信任它，并且服务器身份会在主页上等待审核。参见[服务器身份](./oibus-security.md#server-identity)。

| 组件                                                       | TLS 版本       | 密码套件       | 默认验证 | 说明                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------- | -------------- | -------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 向 OIAnalytics 注册，以及向 OIAnalytics 导出日志           | Node.js 默认值 | Node.js 默认值 | 标准     | 仅在主机为 `https://` 时使用 TLS：也接受 `http://` 主机，此时不使用 TLS，并发出[警告](./oibus-security.md#security-warnings)。OIBus 仅从通过 `https://` 访问且证书已验证的 OIAnalytics 安装更新。                                                                                                                               |
| 南向和北向 OIAnalytics                                     | Node.js 默认值 | Node.js 默认值 | 标准     | 通过注册连接时使用注册的验证方式。                                                                                                                                                                                                                                                                                              |
| 南向和北向 REST                                            | Node.js 默认值 | Node.js 默认值 | 标准     | 仅在端点为 `https://` 时使用 TLS。凭据发送到 `http://` 主机时发出[警告](./oibus-security.md#credentials-sent-in-clear)。                                                                                                                                                                                                        |
| 南向和北向 MQTT                                            | Node.js 默认值 | Node.js 默认值 | 标准     | 仅在使用 `mqtts://`、`tls://` 和 `wss://` 时使用 TLS。凭据不经 TLS 发送时发出[警告](./oibus-security.md#credentials-sent-in-clear)。证书认证所用的客户端证书及其私钥来自证书存储（用途为客户端身份验证，可吊销）。                                                                                                              |
| 南向 PostgreSQL                                            | Node.js 默认值 | Node.js 默认值 | 标准     | 仅在启用 **SSL** 时使用 TLS；默认禁用。                                                                                                                                                                                                                                                                                         |
| 南向 MSSQL                                                 | TLS 1.2        | Node.js 默认值 | 标准     | 新连接器默认启用**使用加密**；不启用时，登录过程也以明文在网络上传输。第三种验证方式**不验证**被标记为不安全，接受任何证书：4.0 之前信任服务器证书的连接器使用该方式。不使用 TDS 8（`strict` 加密）。                                                                                                                           |
| 南向 MySQL / MariaDB                                       | Node.js 默认值 | Node.js 默认值 | 标准     | 新连接器默认启用 **SSL**，4.0 之前创建的连接器默认禁用。                                                                                                                                                                                                                                                                        |
| 南向 Oracle                                                | Node.js 默认值 | Node.js 默认值 | 标准     | **SSL (TCPS)** 默认禁用：必须为此配置数据库的监听器。在 thick 模式下，Oracle Client 使用其自身的 wallet 验证证书，这些设置不适用。                                                                                                                                                                                              |
| 南向 FTP                                                   | Node.js 默认值 | Node.js 默认值 | 标准     | **加密**：显式 FTPS（`AUTH TLS`）、隐式 FTPS 或无。新连接器默认使用显式 FTPS；4.0 之前创建的连接器保留普通 FTP。数据连接同样加密，并复用控制连接的 TLS 会话。                                                                                                                                                                   |
| 南向 InfluxDB                                              | Node.js 默认值 | Node.js 默认值 | 标准     | 仅在使用 `https` 协议（v1）或 `https://` URL（v2、v3）时使用 TLS；默认为 `http`。凭据不经 TLS 发送时发出[警告](./oibus-security.md#credentials-sent-in-clear)。                                                                                                                                                                 |
| 北向 Azure Blob                                            | Node.js 默认值 | Node.js 默认值 | 标准     | 验证适用于存储端点，即 Azure 的端点或**自定义 URL**（Azure Stack Hub、Azurite、专用端点）。自定义 URL 可以是 `http://` URL，此时对以明文发送的 SAS 令牌发出[警告](./oibus-security.md#credentials-sent-in-clear)。                                                                                                              |
| 向 Loki 导出日志                                           | Node.js 默认值 | Node.js 默认值 | 标准     | 仅在地址为 `https://` 时使用 TLS。日志设置中的测试会显示无法通过验证的证书，以便信任它：导出本身在工作线程中运行，不保留待审核的身份。凭据发送到 `http://` 地址时发出[警告](./oibus-security.md#security-warnings)。                                                                                                            |
| [向 Syslog 导出日志](../engine/engine-settings.mdx#syslog) | Node.js 默认值 | Node.js 默认值 | 标准     | 仅在使用 **TLS** 协议时使用 TLS（RFC 5425，端口 6514）：UDP 和 TCP 以明文发送日志，且不发出警告，因为 syslog 不携带凭据。证书存储中的**客户端证书**可向要求双向 TLS 的服务器验证 OIBus 的身份。在证书存储中已吊销的证书会被拒绝，已打开的连接也不例外（每分钟检查一次）。日志设置中的测试会显示无法通过验证的证书，以便信任它。 |
| 连接器和注册的代理                                         | Node.js 默认值 | Node.js 默认值 | 标准     | 仅在代理为 `https://` 时使用 TLS，并使用其自身的**代理证书验证**。参见 [HTTPS 代理](./oibus-security.md#https-proxy)。                                                                                                                                                                                                          |
| 代理服务器的上游代理                                       | Node.js 默认值 | Node.js 默认值 | 标准     | 仅在上游代理为 `https://` 时使用 TLS。                                                                                                                                                                                                                                                                                          |

## 其他客户端 {#other-clients}

这些客户端使用其库的标准验证，或其自身的设置来使用 TLS。

| 组件                     | TLS 版本       | 密码套件       | 证书验证        | 说明                                                                                                                                                                                                                               |
| ------------------------ | -------------- | -------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 南向 MongoDB             | Node.js 默认值 | Node.js 默认值 | 使用 TLS 时启用 | TLS 及其验证在连接字符串中设置（`tls=true`、`tlsCAFile` 等）：其选项也可以关闭验证（`tlsAllowInvalidCertificates`、`tlsInsecure`）。只要这些选项存在，OIBus 就会发出[警告](./oibus-security.md#connection-strings-weakening-tls)。 |
| 南向 ODBC、南向 OLE DB   | 由驱动程序决定 | 由驱动程序决定 | 由驱动程序决定  | 在连接字符串和驱动程序配置中设置（例如 `Encrypt` 和 `TrustServerCertificate`）。只要连接字符串关闭了验证或加密，OIBus 就会发出[警告](./oibus-security.md#connection-strings-weakening-tls)。                                       |
| 北向 Amazon S3           | Node.js 默认值 | Node.js 默认值 | 标准            | 始终通过 HTTPS 连接 AWS 端点。                                                                                                                                                                                                     |
| 北向 Azure Data Explorer | Node.js 默认值 | Node.js 默认值 | 标准            | 通过 HTTPS 连接集群 URL。其排队摄取会将数据上传到集群提供的存储 URL，OIBus 的任何设置都无法作用于这些 URL：证书存储中的受信任证书无法覆盖它们。                                                                                    |
| 北向 PostgreSQL          | Node.js 默认值 | Node.js 默认值 | 标准            | 仅在启用 **SSL** 时使用 TLS；默认禁用。                                                                                                                                                                                            |
| 北向 MSSQL               | TLS 1.2        | Node.js 默认值 | 标准            | 默认启用**使用加密**；不启用时，登录过程也以明文在网络上传输。第三种验证方式**不验证**被标记为不安全，接受任何证书。不使用 TDS 8（`strict` 加密）。                                                                                |
| 北向 MySQL / MariaDB     | Node.js 默认值 | Node.js 默认值 | 标准            | **SSL** 默认启用。                                                                                                                                                                                                                 |
| 北向 Oracle              | Node.js 默认值 | Node.js 默认值 | 标准            | **SSL (TCPS)** 默认禁用：必须为此配置数据库的监听器。在 thick 模式下，Oracle Client 使用其自身的 wallet 验证证书，这些设置不适用。                                                                                                 |

## SSH {#ssh}

| 组件            | 算法                                                                                                                                                                                                                                                                                                                                               | 服务器身份                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 南向和北向 SFTP | 由 OIBus 设定（参见 [SSH 算法](../south-connectors/sftp.mdx#ssh-algorithms)）：使用 Curve25519、ECDH、Diffie-Hellman 组交换或第 14、16、18 组（SHA-2）进行密钥交换；AES-GCM、ChaCha20-Poly1305 或 AES-CTR；HMAC-SHA2。主机密钥为 Ed25519、ECDSA，或以 SHA-2 签名的 RSA。基于 SHA-1 的算法、DSA 密钥和 CBC 加密算法均被拒绝，且没有接受它们的设置。 | 主机密钥必须是在证书存储中选择的**受信任的主机密钥**：连接器在发送凭据之前拒绝任何其他主机密钥。此检查无法关闭。 |

## OPC UA {#opc-ua}

南向和北向 OPC UA 连接器使用 OPC UA 的安全模式和安全策略保护其通道，而不是使用 TLS。

| 设置     | 可选值                                                                                                                                                                                                                                | 新连接器的默认值 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 安全模式 | `无`、`签名`、`签名并加密`                                                                                                                                                                                                            | `签名并加密`     |
| 安全策略 | `无`、`Basic256`、`Basic128Rsa15`、`Basic256Sha256`、`Aes128_Sha256_RsaOaep`、`Aes256_Sha256_RsaPss`                                                                                                                                  | `Basic256Sha256` |
| 证书     | 证书存储中带 RSA 密钥的证书，由 OIBus 向服务器出示。使用 `签名` 和 `签名并加密` 时需选择；否则使用在内存中生成的证书，每次启动时都会更换；处于这些模式的连接器未选择证书时，OIBus 会发出[警告](./oibus-security.md#security-warnings) | –                |

- 4.0 之前创建的连接器保留其安全模式和安全策略。
- 使用安全模式 `无` 时，不进行任何签名或加密，也不检查服务器的证书。仅当服务器的用户令牌策略对密码进行加密时，密码才受到保护。OIBus 会在表单、日志和主页中对此发出[警告](./oibus-security.md#security-warnings)。
- 使用 `签名` 或 `签名并加密` 时，服务器的证书必须是在证书存储中选择的**受信任的服务器证书**，或由其签发：连接器拒绝任何其他服务器。参见[服务器身份](./oibus-security.md#server-identity)。
- `Basic256` 和 `Basic128Rsa15` 已被 OPC 基金会弃用（SHA-1、RSA PKCS #1 v1.5），OIBus 会像对安全模式 `无` 一样对其发出警告。仅为不提供其他策略的服务器保留：请优先使用 `Basic256Sha256`、`Aes128_Sha256_RsaOaep` 或 `Aes256_Sha256_RsaPss`。
- OIBus 4.0 移除了 node-opcua 不支持的策略（`Basic128`、`Basic192`、`Basic192Rsa15`、`Basic256Rsa15`、`PubSub_Aes128_CTR`、`PubSub_Aes256_CTR`）：升级 OIBus 时，使用这些策略的连接器和历史查询会改用 `Basic256Sha256`。

## 不加密的连接 {#connections-without-encryption}

这些连接器使用 OIBus 不加以保护的工业协议：请将它们置于隔离的网络中。

- 南向 Modbus 和北向 Modbus（Modbus TCP，不支持 Modbus/TCP Security）
- 南向 S7、南向 ADS、南向 BACnet、南向 EtherNet/IP
- 南向 OPC（OPC Classic，在 Windows 上通过 DCOM）和南向 PI（在 Windows 上通过 PI AF SDK）：由 Windows 和这些产品提供安全保护

## 加固建议 {#hardening-recommendations}

- 使用 HTTPS 提供 Web 服务器服务，并使用由浏览器信任的证书颁发机构签发的证书；在代理服务器上启用 HTTPS。然后发送 **Strict-Transport-Security**，除非有其他服务通过 HTTP 共享 OIBus 的主机名。
- 只要连接器提供 TLS 就使用它：`https://`、`mqtts://` 或 `wss://` URL，MSSQL 上的**使用加密**，PostgreSQL、MySQL 和 Oracle 上的 **SSL**，FTP 上的 FTPS，syslog 的 TLS 协议，以及 `https://` 的 OIAnalytics 主机、Loki 地址和代理。
- 使用证书存储中的**受信任的证书**验证内部服务器，而不是通过其他方式信任它们，并替换仍在使用**不验证**的 MSSQL 连接器上的该设置。
- 在证书存储中吊销你的安装不应信任的 Node.js 或操作系统的证书颁发机构。
- 不要在 MongoDB、ODBC 和 OLE DB 的连接字符串中关闭验证。
- 使用 OPC UA 安全模式 `签名并加密`，搭配 `Basic256Sha256` 或更新的策略，并选择 OIBus 向服务器出示的证书。
- 不要设置降低 TLS 版本或密码套件的 Node.js 选项（`NODE_OPTIONS`）。
- 将无法加密的连接（工业协议）置于隔离的网络中，或通过 VPN 或加密隧道传输。
