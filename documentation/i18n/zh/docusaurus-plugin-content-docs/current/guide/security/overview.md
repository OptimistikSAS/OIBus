---
sidebar_position: 3
---

# OIBus 安全

## 凭据存储 {#credential-storage}

### 登录密码 {#login-passwords}

用户密码在存储到 `oibus.db` 之前会使用 **Argon2id**（64 MiB 内存、3 次迭代、4 个通道、16 字节随机盐）进行哈希处理。明文密码
永远不会被持久化——只会存储哈希值。Argon2 是一种内存密集型哈希函数，旨在抵御暴力破解
和 GPU 加速攻击。当较新版本的 OIBus 使用更强的参数对密码进行哈希时，用户下次登录时会使用新参数重新哈希其密码。

### 密码策略 {#password-policy}

根据 [NIST SP 800-63B](https://pages.nist.gov/800-63-4/sp800-63b.html)，密码长度必须为 **8 到 128 个字符**，字符类型不限。
OIBus 不强制任何组合规则（大写字母、数字、特殊字符等）：较长的密码短语既更容易记住，也更难被猜到。

修改密码需要提供执行修改的用户的当前密码：修改自己的密码时是其本人的密码，通过 API 修改其他用户的密码时同样是其本人的密码。

### 默认账户 {#default-account}

OIBus 首次启动时会创建一个密码为 **pass** 的 **admin** 账户，除非安装时设置了其他凭据（安装脚本的 `-u` 和 `-p` 选项，
或 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD` 环境变量）。launcher 的 `--reset-password` 选项也会将 **admin** 账户的密码恢复为该默认密码。

只要账户仍使用默认密码，OIBus 就只允许其修改密码：Web 界面会在登录后立即打开密码修改窗口，API 会以 HTTP 403 响应拒绝其他任何请求。
升级 OIBus 时仍使用默认密码的账户同样适用此规则。

### 连接器机密信息 {#connector-secrets}

在南向和北向连接器中配置的密码、令牌和 API 密钥，以及其自定义转换器的机密选项——还有 OIAnalytics 注册的令牌和密钥、
转发代理和 Loki 的密码，以及证书的私钥——在静态存储时会使用 **AES-256-GCM** 进行加密：

- 在 OIBus 初始化期间，使用密码学安全的随机数生成器生成一个 256 位密钥，并以 base64
  字符串的形式存储在 **`crypto.db`** 中——这是一个与主配置数据库分离的独立 SQLite 数据库。
  加密密钥通过 HKDF-SHA256 从该密钥派生。
- 每个机密信息都使用其自身的 96 位随机 nonce 进行加密，因此两个相同的机密信息永远不会
  得到相同的加密值；每个加密值还带有认证标签，因此被篡改的值会被拒绝，而不会被解密。
- 加密后的机密信息存储在 **`oibus.db`** 中，只有在两个数据库都
  存在的情况下才能解密。

:::danger 保护 crypto.db
如果 `crypto.db` 被删除或丢失，OIBus 将无法再解密任何连接器机密信息。所有机密信息都必须
在重启 OIBus 后重新输入。请以对待私钥文件同等的谨慎程度对待 `crypto.db`。
:::

### 内存转储 {#memory-dumps}

为了连接服务器，OIBus 会在内存中解密机密信息。OIBus 从其**引擎**页面或为
[OIAnalytics](../administration/oianalytics-registration.mdx#command-permissions) 写入的内存转储可用于查找内存泄漏，且不包含这些机密信息：

- 内存中的文本（机密信息、设置、数据）在写入文件之前会被替换为 `[redacted]`。
- 内存的结构会保留：对象、对象的大小、持有对象的引用，以及类、函数和属性的名称。用作对象键的文本（例如标识符）也属于这些名称：
  请注意转储的分享对象。

操作系统生成的转储包含全部内存，包括机密信息。在 Linux 上，由 `oibus-setup.sh` 写入的 systemd 单元设置了 `LimitCORE=0`：OIBus
崩溃时不会写入核心转储。如果某个单元没有这一行（可用 `systemctl cat oibus` 查看），请将其添加到 `[Service]` 部分；使用 Docker
时，请在命令中添加 `--ulimit core=0`。管理员主动生成的转储（`gcore` 或 Windows 任务管理器）无法阻止：请像对待 `crypto.db` 一样对待它。

### 数据库布局 {#database-layout}

OIBus 使用五个 SQLite 数据库：

| 数据库           | 内容                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------- |
| **`oibus.db`**   | 所有配置：连接器、项目、扫描模式、允许的地址、用户（哈希后的密码）、会话、加密后的机密信息。 |
| **`crypto.db`**  | 用于派生加密/解密机密信息的 AES-256-GCM 密钥的密钥。                                         |
| **`logs.db`**    | 运行时日志条目，存储在 `logs/` 子文件夹下。                                                  |
| **`metrics.db`** | 南向/北向/历史查询的运行时指标，在每次扫描和每次北向发送时更新，存储在 `logs/` 子文件夹下。  |
| **`cache.db`**   | 南向连接器缓存（等待传输到北向连接器的数值），存储在 `cache/` 子文件夹下。                   |

要获得一份完整的、可恢复的快照，必须同时备份 `oibus.db` 和 `crypto.db`。

### 服务账户 {#service-account}

新安装的 OIBus 在其专属账户下运行，该账户仅拥有其数据文件夹，以及启动器为安装更新而在安装文件夹中修改的内容。因此，
OIBus 中的漏洞既不会授予主机上的管理员权限，也无法访问其他实例的数据。

在 Linux 和 Windows 上，现有实例在重新安装或更新时保留其运行账户（root、LocalSystem）：其连接器可能需要只有该账户才能
访问的文件。只有在明确要求时，它才会切换到专属账户。Docker 镜像以其专属用户运行 OIBus。

| 安装方式                           | 新安装的账户                                                                                               | 将现有实例切换到该账户                                              | 以 root 或 LocalSystem 运行                                                           |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Linux（`oibus-setup.sh`）          | 以 systemd 单元命名的系统用户（`oibus`、`oibus-<名称>`），无登录和主目录，若由安装程序创建则随实例一起删除 | `-user <单元名称>`（`-user oibus`），或 `-user <账户>` 使用其他账户 | `-user root`                                                                          |
| Windows（安装程序、`install.bat`） | 虚拟账户 `NT SERVICE\<服务名称>`                                                                           | 在安装程序询问时回答 **是**，或 `-account virtual`                  | 取消勾选 **Run the service under its own virtual account**，或 `-account LocalSystem` |
| Docker                             | 镜像的 `nonroot` 用户（uid 和 gid 为 `65532`）                                                             | 使用 `--user 0` 启动一次容器                                        | `--user 0 -e OIBUS_RUN_AS=`（空）                                                     |

在 Docker 中，OIBus 以镜像的 `nonroot` 用户（`65532:65532`）运行。启动 OIBus 之前，启动器会检查能否写入数据文件夹：
如果不能（以 root 运行的旧镜像的卷，或属于其他所有者的主机文件夹），它会停止并给出说明如何将文件夹交给该用户的消息。

以 root 启动的容器（`--user 0`）会将数据文件夹交给 `OIBUS_RUN_AS` 的账户（`uid` 或 `uid:gid`，镜像中为
`65532:65532`），然后以该账户运行 OIBus：使用 `--user 0` 启动一次即可迁移旧镜像的卷。挂载在数据文件夹内的文件夹保持
不变。`OIBUS_RUN_AS` 为空时，OIBus 继续以 root 运行。

以其他用户启动的容器（`--user`、Kubernetes 的 `runAsUser`）以该用户运行，该用户必须能够写入数据文件夹。为连接器挂载的
文件夹和文件（扫描或写入的文件夹、证书）必须可由运行 OIBus 的账户读取或写入。

**关于**页面显示 OIBus 的运行账户（**运行账户**），OIBus 也会将其随配置一起发送给 OIAnalytics。

该账户可以修改启动器运行的二进制文件，但不能修改管理员从安装文件夹运行的脚本和程序（`go.sh`、`oibus-uninstall.sh`、
`go.bat`、卸载程序）。在 Linux 上，它仍可监听 1024 以下的端口，但没有其他特权，且两个实例永远不会共享以其命名的
账户。在 Windows 上，`go.bat` 以启动它的管理员身份运行服务账户可以修改的二进制文件：请仅用于故障排查。

该账户必须能够访问连接器在数据文件夹之外读取或写入的内容：

- Folder Scanner South 连接器和 File Writer North 连接器的文件夹，以及网络共享。在 Windows 上，虚拟账户以计算机账户
  （`DOMAIN\MACHINE$`）身份访问网络，与 LocalSystem 相同。
- 在 Windows 上，DCOM 权限仅允许 `SYSTEM` 和管理员访问的本地 OPC Classic 服务器：请在 `dcomcnfg` 中授予虚拟账户访问
  权限，或继续以 LocalSystem 运行。

### 文件权限 {#file-permissions}

数据文件夹包含配置（密码哈希、加密后的机密信息）、机密信息的密钥以及 OIBus 的私钥。安装程序将其访问权限限制为
运行 OIBus 的账户，其余由管理员负责，管理员可以修改这些权限（例如允许备份代理读取）：

- 在 Linux 上，安装程序将数据文件夹（无论新建还是已存在）交给[服务账户](#service-account)，模式为 `700`。
- 在 Windows 上，安装程序创建新的数据文件夹时设置一个访问控制列表，仅授予 `SYSTEM`、管理员和服务的虚拟账户完全
  控制权限，并移除从父文件夹继承的权限。对于已存在的数据文件夹，仅添加虚拟账户。
- 在 Linux 和 macOS 上，OIBus 创建的 `oibus.db` 和 `crypto.db` 仅允许其用户访问（模式 `600`）。升级到 OIBus 4.0 时，
  会对之前创建的这些文件执行一次同样的限制。

在 Windows 上，可在管理员命令提示符中以同样的方式限制已存在的数据文件夹：

```bat
icacls "C:\OIBusData" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "NT SERVICE\OIBus:(OI)(CI)F"
```

此后，以交互方式运行 OIBus（`go.bat`）需要使用管理员命令提示符。

## Web 界面身份验证 {#web-interface-authentication}

OIBus Web 界面和 API 支持三种身份验证方式：

### 会话 {#sessions}

登录 Web 界面会开始一个**会话**，由 OIBus 存储在 `oibus.db` 中。登录是唯一接受用户登录名和密码（通过 HTTP 基本身份验证）
的请求，它用这些凭据换取一个会话：浏览器会收到一个**使用 HS256（HMAC-SHA256）签名的 JWT**，其中只包含会话的标识符。该令牌：

- 使用 OIBus 生成并存储在 `crypto.db` 中的 256 位随机密钥签名，该密钥不作他用，并在每次请求中使用同一密钥进行验证：
  以其他方式或其他算法签名的令牌会被拒绝。
- 只要其会话处于活动状态就会被接受。会话在以下情况下结束：
  - 其用户**注销**时：此后其令牌会被拒绝，即使该令牌之前已被复制；
  - 会话在[身份验证时长](../administration/engine-settings.mdx#authentication-duration)（默认 7 天，可设为 1 小时到 30 天）之后
    **过期**时；
  - 其用户的**密码**变更时：该用户的所有会话都会结束。每个会话保存其用户密码哈希的指纹（绝不保存哈希本身）；
  - 从会话列表中被**结束**时，或其用户被删除时。

**我的账户**页面的**会话**部分列出用户的活动会话：会话开始时所用的浏览器和操作系统（悬停时显示浏览器的完整描述）、开始时间、
最后一次使用的时间和地址（最多每分钟记录一次）以及过期时间。任何会话都可以被结束，包括当前会话（这会注销用户）：
请结束您不认识的会话，或在共享电脑上未关闭的会话。

**显示所有用户的会话**会列出每个用户的会话。与任何用户都可以管理的用户本身一样，任何用户的会话都可以被结束，例如在
删除已离职用户的账户之前将其注销。

结束会话或注销会记录在[审计追踪](../administration/audit-trail.mdx)中，并注明结束该会话的用户。登录不会被记录。显示的地址是
连接到 OIBus 的地址：在反向代理之后，即为代理的地址。

### API 令牌 {#api-tokens}

脚本和集成使用 **API 令牌**而不是用户的密码来调用 [OIBus API](../../api/index.mdx)（`/api`）。每个用户在**我的账户**页面的
**API 令牌**部分创建和撤销自己的令牌。令牌：

- **以其用户的身份操作**，仅限于其**权限范围**，可以是以下一个或多个：

  | 分组 | 权限范围                                     | 允许                                                                                                  |
  | ---- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
  | 读取 | **配置**（`read:config`）                    | 读取连接器、历史查询、数据项、扫描模式、转换器、证书、引擎设置和注册信息，导出配置。                  |
  | 读取 | **指标**（`read:metrics`）                   | 读取引擎、连接器和历史查询的指标及其历史。                                                            |
  | 读取 | **数据**（`read:data`）                      | 读取南向数据项的最新值（属于过程数据）。                                                              |
  | 读取 | **日志**（`read:logs`）                      | 搜索日志。                                                                                            |
  | 操作 | **操作 OIBus**（`operate:oibus`）            | 启动和停止连接器与历史查询，重启 OIBus。                                                              |
  | 配置 | **数据流**（`write:data-flow`）              | 创建、修改和删除连接器、历史查询、数据项和扫描模式，信任其服务器的身份。                              |
  | 配置 | **自定义代码**（`write:custom-code`）        | 创建、修改和删除会运行代码的自定义转换器。                                                            |
  | 配置 | **引擎设置**（`write:engine`）               | 修改引擎的常规、转换、代理和日志设置。                                                                |
  | 配置 | **访问**（`write:access`）                   | 修改决定谁能访问 OIBus 的 Web 服务器设置。                                                            |
  | 配置 | **证书**（`write:certificates`）             | 修改证书存储，导出其中证书的私钥。                                                                    |
  | 配置 | **OIAnalytics 注册**（`write:registration`） | 将 OIBus 注册到 OIAnalytics，修改或删除其注册。                                                       |
  | 推送 | **推送内容**（`push:content`）               | [内容端点](../administration/engine-settings.mdx#content-endpoints)（`/api/content`）：向北向连接器发送数据。 |

  [OIBus API](../../api/index.mdx) 的每个端点都列出了它所需的权限范围，超出其令牌权限范围的请求会以 HTTP 403 响应被拒绝。
  表单为常见令牌提供了预设：**只读**、**监控**（配置、指标和日志，以及操作 OIBus）、**完整配置**（除**推送内容**外的所有
  权限范围）和**推送内容**，另一个 OIBus 中向本 OIBus 发送数据的北向 REST 连接器只需要它。导入完整配置和重置指标仍只能在
  Web 界面中进行。

- **仅在公共 API 上被接受**：Web 界面及其内部 API（`/internal/api`）会拒绝它，因此令牌既不能登录，也不能管理用户及其密码，
  也不能创建其他令牌。
- 在创建时选择的时长（30 天、90 天、1 年或选定的日期）之后**过期**，或永不过期。过期的令牌会被拒绝，并在被撤销之前显示为已过期。
- 一旦被**撤销**，从下一个请求起即被拒绝，并随其用户一起被删除。
- 拥有一个**仅显示一次的密钥**（在创建时显示）：它是一个以 `oibus_` 为前缀的 256 位随机值，OIBus 只存储其 SHA-256 哈希和
  前几个字符（用于区分各个令牌）。丢失的密钥无法找回：请撤销该令牌并创建一个新令牌。

令牌在每个请求的 `Authorization` 请求头中发送：

```bash
curl https://localhost:2223/api/engine/info -H "Authorization: Bearer oibus_…"
```

OIBus 会记录每个令牌最后一次使用的时间和地址（最多每分钟记录一次），[审计追踪](../administration/audit-trail.mdx)会显示使用令牌所做的
更改，并在其用户旁边注明令牌名称，同时也会记录令牌的创建和撤销。

除 Web 界面的登录之外，API 不接受用户的登录名和密码（HTTP 基本身份验证）：发送它们的请求会以 HTTP 401 响应被拒绝，
该响应要求提供 `Bearer` 令牌。

:::tip
只为脚本授予它所需的最少权限范围，并通过 HTTPS 或在 OIBus 主机本身上（`localhost`）调用 OIBus，以避免令牌以未加密的方式
通过网络传输。
:::

### 身份验证失败限制 {#failed-authentication-limits}

验证密码会刻意消耗时间和内存，因此 OIBus 会限制失败的登录：

- 一个 IP 地址使用同一登录名在 **15 分钟内最多失败 10 次**，总计最多失败 **50 次**；
- 一个登录名在 **15 分钟内最多失败 100 次**（来自任意地址）。

超出限制后，该地址或登录名的身份验证会被以 HTTP 429 响应（带有 `Retry-After` 头）拒绝，且不会验证密码，直到距其首次失败已过去 15 分钟。
成功的身份验证不计入：使用正确密码登录的用户永远不会被限速，除非其地址或登录名已被阻止。对登录名设置更高的限制，
可以阻止分散在多个地址上的猜测攻击，同时不会让少数几个地址就能锁定某个账户。
主机自身的地址（回环地址）仅按登录名限制，因为运行在主机上的反向代理的所有客户端都来自这些地址。
对于某个登录名曾经成功登录过的地址，这两个总计限制（每个地址 50 次、每个登录名 100 次）不适用于该登录名：其他人的失败不会在该地址上阻止它。

[代理服务器](#proxy-server)单独统计其客户端的失败次数，使用两个按地址的限制，这些限制也适用于主机自身的地址。保存其设置会重置计数。

无论登录名是否存在，失败的身份验证耗时相同、响应也相同：不会泄露哪些登录名存在。

## 允许的地址 {#allowed-addresses}

OIBus 在 HTTP 请求级别强制执行基于 IP 的访问控制，并对其开放的每个服务分别执行：Web 服务器、内容端点（`/api/content`）
和代理服务器各自拥有允许的地址列表。来自在该服务上未被允许的地址的请求，在尝试任何身份验证之前就会收到 HTTP 403 响应。

主要行为：

| 行为                   | 详情                                                                                          |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| **本地主机绕过**       | `127.0.0.1`、`::1` 及其其他表示形式始终被允许，无论列表如何设置。                             |
| **独立的列表**         | 允许推送内容的地址无法访问 Web 界面，也无法访问代理服务器，反之亦然。                         |
| **IP 地址、CIDR**      | 条目为 IP 地址或 CIDR 范围（`192.168.1.0/24`、`fd00::/8`）；`::/0` 允许所有地址。             |
| **IPv4 / IPv6**        | 两者均受支持。IPv4 映射的 IPv6 地址（如 `::ffff:192.168.1.1`）会透明地匹配 IPv4 条目。        |
| **防止锁定自己**       | 不再允许其用户地址的 Web 服务器设置或导入的配置会被拒绝。                                     |
| **用于测试的禁用方式** | 向 `oibus-launcher` 传递 `--ignoreIpFilters true`，即可在不修改配置的情况下绕过所有地址检查。 |

配置详情请参见[允许的地址](./allowed-addresses.mdx)。

## 代理服务器 {#proxy-server}

OIBus 的[代理服务器](../administration/engine-settings.mdx#proxy-server)为其他机器中转请求：启用后，它不能让任何人访问工厂网络
中的任意主机。其请求按顺序经过以下检查：

| 检查           | 详情                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------- |
| **允许的地址** | 只有代理服务器的[允许的地址](#allowed-addresses)可以访问它（否则返回 HTTP 403）。                     |
| **身份验证**   | 客户端使用代理服务器的用户名和密码进行身份验证（否则返回 HTTP 407），启用代理服务器时必须设置。       |
| **允许的目标** | 请求只能发送到[允许的目标](../administration/engine-settings.mdx#allowed-destinations)（否则返回 HTTP 403）。 |
| **OIBus 主机** | 只有当某个目标明确指定时，才能访问 `localhost` 和环回地址，`*` 或通配符均不可。                       |

每个请求都会以 `trace` 级别记录客户端地址、用户、目标和结果（见[连接日志](../administration/engine-settings.mdx#connection-logs)），
从不记录凭证。请通过 [HTTPS](../administration/engine-settings.mdx#proxy-server-https) 提供代理服务器，使其客户端的凭证不会以
明文形式在网络上传输。

## OIAnalytics 机密信息交换 {#oianalytics-secret-exchange}

当通过 OIAnalytics 输入或更新机密信息时，它们会**在浏览器中**被加密后再
传输，使用的是 OIBus 的 RSA 公钥（RSA-OAEP，4096 位）。这意味着：

- OIAnalytics 永远不会看到或存储明文机密信息。
- 只有持有匹配私钥的 OIBus 才能对其进行解密。
- 当 OIBus 将其配置发送给 OIAnalytics 时，所有机密信息字段都会在
  传输之前被剥离。

RSA 密钥对在 OIAnalytics 注册期间生成，OIBus 每 90 天会随其令牌一起自行更换该密钥对
（参见[身份验证令牌](../administration/oianalytics-registration.mdx#authentication-tokens)）。
OIBus 会保留之前的私钥，以便仍能解密在更换前不久通过 OIAnalytics 输入的机密信息。

OIBus 向 OPC UA® 服务器出示的证书，在每个 OPC UA 连接器中从[证书存储](./certificates.md)中选择，
其私钥与其他机密信息一样经过加密（参见[通信证书](../south-connectors/opcua.mdx#communication-certificate)）。
它与用于 OIAnalytics 机密信息交换的密钥对不同，也与签名会话令牌的密钥不同。

## 网络安全 {#network-security}

新安装的 OIBus 通过 [HTTPS](../administration/engine-settings.mdx#https) 提供 Web 界面（默认端口 2223），并使用其在首次启动时生成的自签名证书。
请将其[替换](../administration/engine-settings.mdx#replacing-the-self-signed-certificate)为由浏览器信任的 CA 签发的证书，以避免浏览器警告；对于从 4.0 之前版本升级、仍通过 HTTP 提供服务的 OIBus，在启用 HTTPS 之前，请勿让其可通过网络访问。

对于需要远程访问界面的生产环境：

1. 使用[允许的地址](./allowed-addresses.mdx)限制可访问 2223 端口的来源。
2. 如果改为在**反向代理**（nginx、Apache、Caddy）中终止 TLS，请将其请求转发到 OIBus，并防止从主机外部直接访问 2223 端口。
3. 对于外部访问，优先使用 **VPN**，而不是将 OIBus 或反向代理暴露到公共互联网。

[TLS 清单](./tls-inventory.md)列出 OIBus 接受或发起的每一个连接，以及每个连接的 TLS 版本、密码套件和证书验证方式。

## 安全警告 {#security-warnings}

只要 OIBus 的某个服务器让凭据和数据以明文在网络上传输，或出示没有任何证书颁发机构担保的证书，或 OIBus 或其某个连接器在没有 TLS 的情况下
发送凭据或令牌，或某个 OPC UA® 连接器未保护其连接或出示每次启动 OIBus 都会改变的证书，或某个 MQTT 或 OPC UA 连接器缺少其用于身份验证的证书，
或某个连接器的连接字符串关闭了其服务器证书验证或加密，OIBus 就会发出警告：

| 警告                                 | 原因                                                                                                                                                                    | 解决方法                                                                          |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Web 服务器通过 HTTP 提供服务         | HTTPS 已禁用（例如从 4.0 之前版本升级的 OIBus），或其证书无法再加载                                                                                                     | [启用 HTTPS](../administration/engine-settings.mdx#https)                                 |
| Web 服务器使用自签名证书             | 其证书是自签名的，例如 OIBus 在首次启动时生成的证书                                                                                                                     | [替换证书](../administration/engine-settings.mdx#replacing-the-self-signed-certificate)   |
| 代理服务器通过 HTTP 提供服务         | 代理服务器已启用但未启用 HTTPS：其客户端以明文发送凭据                                                                                                                  | [启用 HTTPS](../administration/engine-settings.mdx#proxy-server-https)                    |
| 代理服务器使用自签名证书             | 其客户端除非明确信任该证书，否则无法验证它                                                                                                                              | [替换证书](../administration/engine-settings.mdx#replacing-the-self-signed-certificate)   |
| 在 `http://` 主机上注册 OIAnalytics  | OIBus 已在 `http://` 主机上注册或正在等待注册：其令牌和命令以明文传输                                                                                                   | [在 `https://` 主机上注册](../administration/oianalytics-registration.mdx#network-configuration) |
| 通过 `http://` 地址将日志导出到 Loki | 日志通过 `http://` 地址带用户名或密码导出到 Loki                                                                                                                        | [使用 `https://` 地址](../administration/engine-settings.mdx#loki)                        |
| 连接器在没有 TLS 的情况下发送凭据    | MQTT、REST、InfluxDB、FTP 或 MongoDB 连接器在没有 TLS 的情况下进行认证                                                                                                  | [使用带 TLS 的 URL](#credentials-sent-in-clear)                                   |
| OPC UA 连接器使用安全模式 None       | 无签名、无加密，且服务器未经认证                                                                                                                                        | [选择 Sign and encrypt](../south-connectors/opcua.mdx#security-settings)          |
| OPC UA 连接器使用已弃用的策略        | Basic256 或 Basic128-RSA15，已被 OPC 基金会弃用（SHA-1、RSA PKCS#1 v1.5）                                                                                               | [选择较新的策略](../south-connectors/opcua.mdx#security-settings)                 |
| OPC UA 连接器未选择证书              | 在安全模式 Sign 或 Sign and encrypt 下，它未选择要出示的证书（例如，其配置在导入时不含私钥）：它出示的是每次启动 OIBus 时生成的证书，因此每次重启后服务器都会拒绝 OIBus | [选择其证书](../south-connectors/opcua.mdx#communication-certificate)             |
| OPC UA 连接器未选择用户证书          | 它使用证书对用户进行身份验证，但未在证书存储中选择任何证书（例如，其配置在导入时不含私钥）：它无法连接                                                                  | [选择其用户证书](../south-connectors/opcua.mdx#authentication-certificate)        |
| MQTT 连接器未选择客户端证书          | 它使用证书进行身份验证，但未在证书存储中选择任何证书（例如，其配置在导入时不含私钥）：它无法连接                                                                        | [选择其客户端证书](../south-connectors/mqtt.mdx#certificate-authentication)       |
| 连接字符串削弱 TLS                   | MongoDB、ODBC 或 OLE DB 连接器的连接字符串关闭了服务器证书验证或加密                                                                                                    | [删除这些选项](#connection-strings-weakening-tls)                                 |

OIBus 会在相应服务器启动时、开始与 OIAnalytics 通信或开始将日志导出到 Loki 时，或连接器连接时记录每条警告，主页的
**需要处理**列表也会显示该警告，并附有指向设置和解决方法的链接。关于连接器的警告针对已启用的南向和北向连接器以及正在运行的
历史查询显示。注册表单和日志设置在以 `http://` URL 和凭据编辑时也会发出警告。连接器或历史查询的页面会显示其警告，其表单在设置于没有 TLS
的情况下发送凭据时，或其连接字符串削弱 TLS 时，也会发出警告。

对于以明文发送的凭据，OIBus 只发出警告并接受这些设置：OIAnalytics、Loki 或连接器的服务器可能通过受信任的网络访问，或通过
加密连接的代理或隧道访问。

用户可以**忽略**不适用的警告，例如仅通过以 HTTPS 提供服务的反向代理访问的 Web 服务器的 HTTP 警告。该警告仅对此用户隐藏：
其他用户仍然可以看到它，OIBus 也仍会记录它。关于自签名证书的警告仅针对该证书被忽略，选择另一个自签名证书时会再次显示。
关于连接器的警告仅针对该连接器被忽略。
用户忽略的警告仍列在主页列表下方的**已忽略的安全警告**中，点击**重新显示**即可将其放回列表。

### 以明文发送的凭据 {#credentials-sent-in-clear}

连接器在没有 TLS 的连接上进行认证时，会以明文发送其凭据：

| 连接器                                                                                                  | 以明文发送凭据的情况                                                                              | 解决方法                                 |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| [MQTT 南向](../south-connectors/mqtt.mdx)和 [MQTT 北向](../north-connectors/mqtt.md)                    | 在 `mqtt://`、`ws://` 或 `tcp://` URL 上使用用户名或密码                                          | 使用 `mqtts://` 或 `wss://` URL          |
| [REST 南向](../south-connectors/rest.mdx)和 [REST 北向](../north-connectors/rest.md)                    | 在 `http://` 主机上进行认证（basic、bearer 令牌或 API 密钥）                                      | 使用 `https://` 主机                     |
| InfluxDB [南向](../south-connectors/influxdb.mdx)和[北向](../north-connectors/influxdb.md)，版本 1      | 通过 `http` 协议（默认协议）使用用户名或密码                                                      | 选择 `https` 协议                        |
| InfluxDB [南向](../south-connectors/influxdb.mdx)和[北向](../north-connectors/influxdb.md)，版本 2 和 3 | 在 `http://` URL 上使用令牌                                                                       | 使用 `https://` URL                      |
| [FTP 南向](../south-connectors/ftp.mdx)和 [FTP 北向](../north-connectors/ftp.md)                        | 使用加密`无（明文 FTP）`时的用户名或密码                                                          | 选择显式或隐式 FTPS                      |
| [MongoDB 南向](../south-connectors/mongodb.mdx)                                                         | 在不带 `tls=true` 或带有 `tls=false` 的 `mongodb://` 连接字符串上，使用设置或连接字符串中的用户名 | 添加 `tls=true`，或使用 `mongodb+srv://` |
| [Azure Blob 北向](../north-connectors/azure-blob.md)                                                    | 在 `http://` 自定义 URL 上使用 SAS 令牌                                                           | 使用 `https://` 自定义 URL               |

MongoDB 默认使用 SCRAM 进行认证，它不会发送密码本身：但其交换的内容仍可能被截获，用于离线猜测密码，而且查询及其结果以明文在网络上传输。

连接器每次连接时都会记录该警告。

### 削弱 TLS 的连接字符串 {#connection-strings-weakening-tls}

[MongoDB](../south-connectors/mongodb.mdx)、[ODBC](../south-connectors/odbc.mdx) 和 [OLE DB](../south-connectors/oledb.mdx)
南向连接器将其连接字符串原样传给驱动程序：由驱动程序建立 TLS，并使用其自身的信任存储（而不是 OIBus 的证书存储）验证服务器的证书。
只要连接字符串包含以下选项之一，OIBus 就会发出警告，无论键（对于 ODBC 和 OLE DB，还包括其中的空格、连字符和下划线）和值的大小写如何：

| 连接器和数据库                                          | 选项                                                                                                 | 影响                                       |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| MongoDB                                                 | `tlsAllowInvalidCertificates=true`、`tlsInsecure=true`                                               | 不验证服务器的证书                         |
| MongoDB                                                 | `tlsAllowInvalidHostnames=true`                                                                      | 不根据证书检查服务器名称                   |
| MongoDB                                                 | `tls=false`、`ssl=false`                                                                             | 不使用 TLS，即使使用 `mongodb+srv://`      |
| ODBC、OLE DB：SQL Server                                | `TrustServerCertificate=yes`（或 `true`、`1`）、`Trust Server Certificate=True`                      | 不验证服务器的证书                         |
| ODBC、OLE DB：SQL Server                                | `Encrypt=no`（或 `false`、`optional`、`0`）、`Use Encryption for Data=Optional`（或 `False`）        | 不加密，除非服务器要求加密                 |
| ODBC、OLE DB：PostgreSQL、MySQL                         | `SSLMode=disable`、`allow` 或 `prefer`（`sslmode`、`SSL Mode`、`SSL-MODE`；`DISABLED`、`PREFERRED`） | 不使用 TLS，或仅在服务器提供时使用且不验证 |
| ODBC、OLE DB：PostgreSQL、MySQL                         | `SSLMode=require`（`REQUIRED`）                                                                      | 使用 TLS，但不验证服务器证书               |
| ODBC：Simba 驱动程序（Databricks、Spark、Hive、Impala） | `AllowSelfSignedServerCert=1`、`AllowHostNameCNMismatch=1`、`CAIssuedCertNamesMismatch=1`            | 接受自签名证书，或不检查服务器名称         |
| ODBC：Snowflake                                         | `insecure_mode=true`                                                                                 | 不检查服务器证书的吊销状态                 |
| ODBC、OLE DB：Oracle                                    | Easy Connect 字符串或连接描述符中的 `SSL_SERVER_DN_MATCH=no`（或 `false`、`off`）                    | 不根据证书检查服务器名称                   |

请删除这些选项，改为让驱动程序信任服务器的证书：将其证书颁发机构的证书安装到驱动程序读取的信任存储中（SQL Server 驱动程序使用
系统证书存储，在 Windows 上即 Windows 证书存储，MongoDB 使用 `tlsCAFile`，PostgreSQL 使用 `sslrootcert` 并设置 `sslmode=verify-full`……）。OIBus 只发出警告并接受
这些选项，因为某些站点会在受信任网络上对内部服务器使用它们。连接器每次连接时都会记录该警告及找到的选项，其表单在编辑连接字符串时也会显示这些选项。

不包含任何这些选项的连接字符串不会被进一步检查：OIBus 不会判断驱动程序是否使用 TLS（不带 `tls=true` 的 `mongodb://` 连接字符串、
默认不加密的驱动程序），也不会读取以 `DSN=` 指定的数据源的设置。对于 PostgreSQL，请优先使用 `sslmode=verify-full`，对于 MySQL 请优先使用
`SSLMODE=VERIFY_IDENTITY`：它们会验证服务器证书及其名称。

## 服务器身份 {#server-identity}

在发送任何凭据之前，OPC UA®（**安全模式**为 `Sign` 或 `Sign and encrypt`）和 SFTP 的南向与北向连接器，以及使用它们的
历史查询，会检查所连接服务器的身份：OPC UA 服务器的证书、SFTP 服务器的主机密钥。连接器只会连接到提供其所信任身份
的服务器：该身份是[证书存储](./certificates.md)中的一个条目，在其**受信任的服务器证书**（OPC UA：证书颁发机构，
或服务器的证书）或**受信任的主机密钥**（SFTP）设置中选择。这样可以防止其他机器冒充该服务器来获取凭据或数据。

- **信任身份**：测试连接，或保存、启动尚未信任其服务器身份的连接器时，会显示其服务器提供的身份：SHA-256 指纹，以及证书的
  主题、颁发者、有效期和名称。在信任之前，请将该指纹与服务器显示的指纹（其证书，或在 SFTP 服务器上运行
  `ssh-keygen -l -f <主机密钥文件>` 的输出）进行比对。**信任此身份**会将证书或主机密钥以信任用途添加到证书存储（已在
  存储中的条目会被复用），并在连接器的设置中选中它。在身份被信任之前，连接测试会在此检查后停止，不会向服务器发送任何凭据。
- **不信任即保存**：连接器可以在不信任其服务器身份的情况下保存或启动：此时它会等待其服务器被信任。从其他连接器或历史查询
  复制而来的连接器或历史查询信任存储中的同一条目。
- **被拒绝的身份**：当服务器提供连接器不信任的身份，或与已信任身份不同的身份（其证书或主机密钥已更新，或有其他服务器
  冒充它）时，连接器会拒绝连接并停止重试。连接器或历史查询的页面会显示所提供的身份：**查看并信任**会信任该身份并
  重启连接器。主页会列出拒绝其服务器的连接器、历史查询和注册，并附有指向各自页面的链接。OIBus 从不自行信任任何身份。
- **TLS 连接器**：REST、OIAnalytics、MQTT 和 Azure Blob 连接器、启用 SSL 的 PostgreSQL 和 MySQL® / MariaDB™ 连接器、启用 SSL（TCPS，thin 模式）的 Oracle Database™ 连接器、使用 HTTPS 的 InfluxDB 连接器，以及 OIBus 在 OIAnalytics 的注册，
  使用**标准**验证（Node.js 和操作系统的证书颁发机构，参见[标准验证](#standard-validation)）或根据[证书存储](./certificates.md#importing-a-trusted-certificate)中的**受信任的证书**（证书颁发机构，或服务器本身的证书）
  验证其服务器的证书。在连接测试后信任服务器提供的身份会将其证书添加到存储并选中。OIAnalytics 的身份在注册页面中审核和信任。
- **将日志导出到 Loki**：`https://` Loki 服务器在[日志设置](../administration/engine-settings.mdx#loki)中以同样的方式验证，
  其测试会显示其证书以便信任。只要其证书未通过验证，就不会发送任何日志。
- **已吊销的身份**：在存储中被[吊销](./certificates.md#revoking-a-certificate)的证书或主机密钥，无论采用何种验证方式
  都会被拒绝，并且在恢复之前无法再次被信任。
- **可追溯性**：连接器页面会显示存储中受信任的条目、添加者及添加时间。信任身份的操作会被记录在日志中，且在
  [导出和导入](../administration/config-export-import.mdx)配置时会保留证书存储以及选择其条目的设置。
- **OIAnalytics**：OIAnalytics 测试连接时会显示服务器的身份，且只有在拥有
  [**数据流**、**管理证书**和**连接数据源**权限](../administration/oianalytics-registration.mdx#command-permissions)时才能信任该身份。

### 标准验证 {#standard-validation}

**标准**验证像浏览器一样检查服务器的证书、其直到受信任证书颁发机构的证书链、有效期以及主机名。它信任 Node.js 自带的证书
颁发机构（Mozilla 的列表，在每台机器上都相同）以及[操作系统的证书颁发机构](../administration/engine-settings.mdx#standard-certificate-validation)，
后者从以下位置读取：

| 操作系统 | 位置                                                                                                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows  | 本地计算机的**受信任的根证书颁发机构**、**中级证书颁发机构**和**受信任人**存储（包括通过组策略部署的证书和企业存储中的证书），以及运行 OIBus 的帐户（服务为 `LocalSystem`）的受信任根证书颁发机构和中级证书颁发机构 |
| macOS    | 钥匙串中被信任用于 SSL（**始终信任**）的证书                                                                                                                                                                        |
| Linux    | 文件 `/etc/ssl/cert.pem` 和目录 `/etc/ssl/certs`（在 Debian 和 Ubuntu 上由 `update-ca-certificates` 填充，在 Red Hat 上链接到 `/etc/pki/tls/certs`），或环境变量 `SSL_CERT_FILE` 和 `SSL_CERT_DIR` 指定的文件和目录 |

- **读取时机**：它们在 OIBus 启动时读取一次。引擎页面会显示
  加载了多少个、其中有多少个不是 Node.js 自带的（内部证书颁发机构），以及从何处读取。当无法读取任何证书颁发机构时，OIBus
  会记录此情况，并仅信任 Node.js 的证书颁发机构。
- **吊销**：在 OIBus 证书存储中被[吊销](./certificates.md#revoking-a-certificate)的证书会被拒绝，无论其由哪个证书
  颁发机构签发。Node.js 或操作系统的证书颁发机构可以在存储页面中[吊销](./certificates.md#certification-authorities)：
  标准验证将不再信任它，它签发的服务器会被拒绝。操作系统不信任的证书（Windows 的**不信任的证书**存储、钥匙串中的**永不信任**）
  不会因此被拒绝：请在那里吊销它们。
- **受信任的证书**：**受信任的证书**验证只信任所选的证书，从不信任 Node.js 或操作系统的证书颁发机构。
- **环境**：`NODE_EXTRA_CA_CERTS` 环境变量中的证书颁发机构也会被信任。无论 `NODE_USE_SYSTEM_CA` 如何，操作系统的证书颁发机构
  始终被信任：证书错误建议使用 `--use-system-ca` 运行 Node.js 时，这不适用于 OIBus，因为 OIBus 已经这样做了。

## 代理 {#proxy}

REST、OIAnalytics、Amazon S3、Azure Blob 和 Azure Data Explorer 连接器，以及
[OIBus 在 OIAnalytics 的注册](../administration/oianalytics-registration.mdx#network-configuration)，可以通过代理发送请求，代理在其
**代理**设置中配置：**使用代理**、**代理 URL**，以及代理要求身份验证时 OIBus 在代理上使用的**用户名**和**密码**。代理 URL
以 `http://` 或 `https://` 开头：使用其他协议的 URL 在保存时会被拒绝，连接器也会拒绝使用它
（`Proxy URL "..." must start with http:// or https://`）。

使用 `http://` 代理时，OIBus 不通过 TLS 连接代理。发往 `https://` 服务器的请求通过代理打开的隧道（`CONNECT`）保持端到端
加密，但代理凭据以及发往 `http://` 服务器的请求在到达代理之前以明文形式在网络中传输。

### HTTPS 代理 {#https-proxy}

使用 `https://` 代理时，OIBus 通过 TLS 连接代理本身：到代理的连接（包括凭据）是加密的，OIBus 根据**代理证书验证**
验证代理提供的证书：

- **标准**：像浏览器一样，根据[标准验证](#standard-validation)的证书颁发机构验证代理的证书。
- **受信任的证书**：根据[证书存储](./certificates.md#importing-a-trusted-certificate)中所选的**受信任的证书**
  进行验证：可以是代理的证书颁发机构（验证代理的证书和主机名），也可以是代理本身的证书（必须完全一致）。可以从选择器
  导入内部证书颁发机构或自签名证书。

代理的证书是在其后服务器的证书之外额外验证的，服务器的证书保留其自身的验证方式（REST 和 OIAnalytics 连接器以及注册的
**服务器证书验证**，Azure Blob 连接器的**存储证书验证**，Amazon S3 和 Azure Data Explorer SDK 的标准验证）。提供 OIBus 不信任的证书或[已吊销](./certificates.md#revoking-a-certificate)
证书的代理会被拒绝：请求和连接测试会因证书错误而失败。与服务器的证书不同，代理的证书不会在连接测试中提供信任选项：
请将其导入证书存储，然后选中它。

[代理服务器提供 HTTPS](../administration/engine-settings.mdx#proxy-server-https) 的 OIBus 就是一个 `https://` 代理：使用它的
OIBus 实例信任其自签名证书，或签发它的证书颁发机构。

## 数据源访问 {#data-source-access}

对 OIBus 连接的每个系统都应用最小权限原则：

- 为 OIBus 创建**专用账户**——不要复用与其他工具共享的服务账户。
- 对仅查询数据的南向连接器授予**只读权限**。
- 将该账户限制在其所需的特定数据库、标签或主题范围内——不要授予更宽泛的权限。
- 在协议支持的情况下，优先使用**基于密钥或令牌的身份验证**，而不是密码。
- 定期轮换凭据，并在 OIBus 连接器设置中进行更新。

## 软件完整性 {#software-integrity}

- **开源**：完整源代码在
  [GitHub](https://github.com/OptimistikSAS/OIBus) 上公开可用。所有提交在合并前都会经过团队审查。
- **官方构建**：发布的二进制文件由 GitHub Actions 从已打标签的源代码构建而成。构建
  流水线可通过代码仓库的 Actions 工作流进行审计。
- **依赖监控**：[Dependabot](https://github.com/OptimistikSAS/OIBus/security/dependabot)
  持续扫描依赖项中的已知漏洞，并针对更新开启拉取请求。
- **自定义编译**：开源许可证和公开的代码库允许你从源代码编译
  OIBus，并在部署到敏感环境之前独立审计它。
- **软件物料清单**：每个稳定版本都会附带一份 CycloneDX SBOM（`oibus-sbom.json`），
  列出所有组件及其版本，可用于漏洞扫描或许可证合规
  检查。详情参见[软件物料清单](./sbom.md)。
- **经过验证的更新**：每个发布归档都有一份使用 Sigstore 签名的[构建来源证明](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations/using-artifact-attestations-to-establish-provenance-for-builds)，
  证明它是由 OIBus 代码仓库的发布工作流从其版本标签构建的。OIBus 信任 OIAnalytics 只提供真实的发布版本：在发送更新之前，
  OIAnalytics 会检查归档的证明，并随更新命令发送其 SHA-256 摘要。OIBus 只有在下载的归档摘要与之一致时才会安装它，
  并且只接受来自通过 `https://` 主机访问、且其证书经过验证（标准验证或基于受信任证书验证）的 OIAnalytics 的更新。
  否则它会拒绝更新，命令失败，日志中会说明原因。可以使用 `gh attestation verify <archive> --repo OptimistikSAS/OIBus`
  自行验证归档。参见[版本升级流程](../administration/oianalytics-registration.mdx#version-upgrade-process)。

## 报告漏洞 {#reporting-a-vulnerability}

请私下报告漏洞，切勿在公开的 GitHub issue 中报告。有关如何报告、后续流程以及如何获知安全修复，请参见
[漏洞报告与安全更新](./vulnerability-disclosure.md)。
