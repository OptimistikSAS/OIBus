# Amazon S3™

The **Amazon S3™ North Connector** allows you to store files in **Amazon S3™ (Simple Storage Service)**. It is ideal for
long-term storage, data lakes, or integration with AWS services.

**Example Use Cases**:

- **Data Lake Integration**: Store historical data for analytics or compliance.
- **Backup and Archiving**: Securely archive data from OIBus to Amazon S3.
- **AWS Ecosystem Integration**: Use stored data with AWS services like Athena, Redshift, or Glue.

## Specific Settings {#specific-settings}

Configure the following parameters to connect to your Amazon S3 bucket:

| Setting        | Description                                                     | Example Value          |
| -------------- | --------------------------------------------------------------- | ---------------------- |
| **Bucket**     | Name of the Amazon S3 bucket where files will be stored.        | `my-oibus-bucket`      |
| **Region**     | AWS region where the bucket is located.                         | `eu-west-3`            |
| **Folder**     | Specific folder within the bucket where files should be stored. | `oibus/data`           |
| **Access key** | Authentication key for connecting to the Amazon S3 bucket.      | `AKIAIOSFODNN7EXAMPLE` |
| **Secret key** | Secret key associated with the access key.                      | `••••••••`             |

Each file is stored in this folder under its name in the cache, sub-folders included (such as those the Folder Scanner
South keeps), separated by `/`: a `\` in a name separates sub-folders too, on Windows as on Linux. The `.` and `..`
segments, a drive letter and a leading `/` or `\` are removed from the name when the content is cached, so a file never
ends up outside the folder.

### Proxy Configuration {#proxy-configuration}

If your network infrastructure requires requests to pass through a proxy server to reach Amazon S3, enable
**Use a proxy** and configure the proxy below. With an `https://` proxy, OIBus connects to the proxy itself with TLS
and validates its certificate: see [HTTPS Proxy](../advanced/oibus-security.md#https-proxy).

| Setting                          | Description                                                                                                                                                                                                                                                                                                           | Example Value                   |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| **Use a proxy**                  | Route the requests through a proxy server.                                                                                                                                                                                                                                                                            | Enabled/Disabled                |
| **Proxy URL**                    | URL of the proxy server, starting with `http://` or `https://`. Required when **Use a proxy** is enabled.                                                                                                                                                                                                             | `http://proxy.example.com:8080` |
| **Username**                     | Username for proxy authentication (if required).                                                                                                                                                                                                                                                                      | `proxy_user`                    |
| **Password**                     | Password for proxy authentication (if required).                                                                                                                                                                                                                                                                      | `••••••••`                      |
| **Proxy certificate validation** | With an `https://` proxy only. **Standard**: the certificate of the proxy is validated like a browser does, against the public certification authorities. **Trusted certificate**: it is validated against a certificate of the OIBus [certificate store](../engine/certificates.md#importing-a-trusted-certificate). | Standard                        |
| **Trusted certificate** (proxy)  | With **Trusted certificate** proxy validation, the certificate OIBus trusts for the proxy. Import an internal certification authority or a self-signed certificate from the selector.                                                                                                                                 | `Proxy CA`                      |

## Best Practices {#best-practices}

- **IAM Permissions**: Ensure the provided access key and secret key have the necessary permissions (e.g.,
  `s3:PutObject`).
- **Monitoring**: Monitor storage usage and costs in the AWS S3 console.
