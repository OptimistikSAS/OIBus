---
sidebar_position: 5
---

# 证书

OIBus 维护一个证书库（**引擎 > 证书**），用于向外部系统验证 OIBus 的身份。其中一种场景是使用指定证书通过**带证书的 Azure Active Directory** 建立 [OIAnalytics](../north-connectors/oianalytics.md) 连接。

证书条目可以由 **OIBus 生成**（自签名），也可以从外部证书颁发机构**导入**。

## 生成自签名证书 {#generating-a-self-signed-certificate}

使用 **+** 按钮并填写主题字段（通用名称、国家、省/州、地区、组织）、密钥类型以及到期前的天数。OIBus 会生成密钥对，
自行签署证书，并将私钥加密存储。密钥类型可以是：

- **RSA**，使用所选的密钥长度（默认 4096 位，范围为 2048 至 16384 位）；
- **EC (ECDSA)**，使用 **P-256** 或 **P-384** 曲线：在相同安全性下比 RSA 更小、更快，适用于 HTTPS 和 TLS 连接（MQTT、REST 等）。

OPC UA 和 Azure 身份验证（Azure Data Explorer 和 OIAnalytics 连接器）仅接受 RSA 证书：它们的证书字段仅提供证书库中的 RSA
证书，从这些字段创建的证书也是 RSA 证书。重新生成证书时，默认保留其密钥类型和长度。

显示的到期时间是证书本身的实际 `notAfter` 日期。

## 导入由您自己的 CA 签署的证书 {#importing-a-certificate-signed-by-your-own-ca}

点击**导入**以导入现有证书，而不是生成新证书。您必须提供：

- **证书**（必填）— 叶证书，PEM（`.pem`、`.crt`、`.cer`）或 DER（`.der`、`.cer`）编码。
- **私钥**（必填）— 匹配的私钥，PKCS#1（`-----BEGIN RSA PRIVATE KEY-----`）或 PKCS#8
  （`-----BEGIN PRIVATE KEY-----`），PEM 或 DER 编码。支持加密密钥 — 在**私钥密码**字段中提供口令。使用旧算法（DES、RC2）
  加密的密钥将被拒绝：请先使用 AES 重新加密（`openssl pkcs8 -topk8 -v2 aes-256-cbc -in private-key.pem -out private-key-aes.pem`）。
- **证书链**（可选）— 中间及根 CA 证书。由于一个 DER 文件只能容纳一个证书，多证书链必须以拼接后的 PEM 包形式提供。

每一项都可以作为文件选择或拖放，也可以通过其**粘贴**开关以 PEM 文本形式粘贴（DER 内容只能以文件形式提供）。

OIBus 会验证私钥是否与证书的公钥匹配，否则将拒绝导入。到期时间从证书本身读取。支持 RSA 和 EC 密钥。

CA 证书链将按提供的原样存储；OIBus 不会验证它是否实际链接到叶证书。

:::info
不支持 PKCS#12 / `.pfx` 包。请先提取证书和密钥：

```bash
openssl pkcs12 -in bundle.pfx -clcerts -nokeys -out certificate.pem
openssl pkcs12 -in bundle.pfx -nocerts -nodes -out private-key.pem
```

:::

## 导入受信任的证书 {#importing-a-trusted-certificate}

存储库还保存 OIBus **信任**的证书（不含私钥），用于在服务器使用内部或自签名证书时验证其提供的证书：

- **证书颁发机构**（内部 CA）：依据它验证其颁发的证书，包括主机名；
- **服务器证书**（自签名，或任何按原样信任的证书）：无论主机名如何，服务器都必须提供与之完全相同的证书。

点击**导入**，选择**由 OIBus 信任的证书**，然后选择证书文件（PEM、CRT、CER 或 DER）或粘贴其 PEM 文本。OIBus 根据证书内容区分证书颁发机构和服务器
证书，并在列表中显示其类型。受信任的证书不会出现在 OIBus 出示其自身证书的地方（HTTPS、OPC UA），也既不能重新生成，也不能连同
私钥导出。

## 下载证书 {#downloading-a-certificate}

证书行上的**下载**按钮会打开一个对话框，提供以下选项：

- **格式** — **PEM**（`.pem`）或 **DER**（`.cer`）。DER 是 Kepware 等 OPC UA® 服务器所期望的格式，因此可以直接使用，
  无需通过 `openssl` 进行转换。
- **包含 CA 链** — 将存储的证书链附加到导出的文件中。仅在选择 PEM 时可用，因为一个 DER 文件只能容纳一个证书。
- **包含私钥** — 见下文。

## 下载私钥 {#downloading-the-private-key}

私钥只能以加密形式下载。勾选**包含私钥**并输入口令（至少 8 个字符，需重复输入以确认）。OIBus 会生成一个 PKCS#8
加密的 PEM 文件（`-----BEGIN ENCRYPTED PRIVATE KEY-----`，采用 PBES2、PBKDF2-HMAC-SHA256 和 AES-256-CBC），
作为与证书分开的单独文件一起下载。

OIBus 从不存储该口令 — 如果您丢失了口令，下载的文件将无法使用。每次私钥导出都会与请求者一起记录在 OIBus 日志中。

您可以使用以下命令检查或转换下载的密钥：

```bash
openssl pkcs8 -in private-key.pem -passin pass:yourpassphrase -noout
```

## 删除证书 {#deleting-a-certificate}

被连接器、历史查询或 Web 服务器（HTTPS）使用的证书无法删除：OIBus 会列出使用它的对象，以便先在其中选择另一个证书。
