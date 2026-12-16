# MQTT

The **MQTT North Connector** enables OIBus to **publish data to MQTT brokers**, allowing seamless integration with IoT platforms, message queues, and MQTT-compatible systems.

**Example Use Cases**

- **IoT Platform Integration**: Publish sensor data to cloud IoT platforms
- **Real-time Notifications**: Send alerts and events to subscribed systems
- **Edge Device Control**: Send commands to edge devices via MQTT topics

## Specific Settings {#specific-settings}

### Connection Configuration {#connection-configuration}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Example Value                    |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| **URL**                           | URL of the MQTT broker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `mqtt://broker.example.com:1883` |
| **QoS**                           | Quality of Service level: `0` (at most once), `1` (at least once), `2` (exactly once).                                                                                                                                                                                                                                                                                                                                                                                                                    | `0`, `1`, `2`                    |
| **Server certificate validation** | **Standard**: the certificate of the broker is validated like a browser does, against the public certification authorities. **Trusted certificate**: it is validated against a certificate of the OIBus [certificate store](../engine/certificates.md#importing-a-trusted-certificate): a certification authority, against which the certificate and the host name are validated, or the certificate of the broker itself, which must match exactly. Only used with TLS (`mqtts://`, `tls://`, `wss://`). | Standard                         |
| **Trusted certificate**           | With **Trusted certificate** validation, the certificate OIBus trusts. Import an internal certification authority or a self-signed broker certificate from the selector, or trust the certificate the broker presents from the connection test.                                                                                                                                                                                                                                                           | `My CA`                          |
| **Reconnect period**              | Time interval between reconnection attempts (in milliseconds).                                                                                                                                                                                                                                                                                                                                                                                                                                            | `10000`                          |
| **Connect timeout**               | Maximum time to wait for a connection (in milliseconds).                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `10000`                          |
| **Persistent**                    | Enable for persistent sessions that survive broker restarts. Only available when **QoS** is `1` or `2` — a QoS `0` session cannot be persistent.                                                                                                                                                                                                                                                                                                                                                          | Enabled/Disabled                 |

### Authentication {#authentication}

| Setting            | Description                                                                                                               | Example Value                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| **Authentication** | Authentication method.                                                                                                    | `None`, `Username/Password`, `Certificate` |
| **Username**       | Username for broker authentication. Required for Username/Password.                                                       | `mqtt_user`                                |
| **Password**       | Password for broker authentication. Used with Username/Password (leave blank when editing to keep the existing password). | `••••••••`                                 |
| **Cert file path** | Path to the signed certificate file. Required for Certificate authentication.                                             | `/path/to/cert.pem`                        |
| **Key file path**  | Path to the private key file. Required for Certificate authentication.                                                    | `/path/to/key.pem`                         |

:::caution Credentials in clear
On an `mqtt://`, `ws://` or `tcp://` URL, the username and the password cross the network in clear: use an `mqtts://`
or `wss://` URL, unless the network between OIBus and the broker is trusted. OIBus warns about it, without refusing
the settings (see [credentials sent in clear](../advanced/oibus-security.md#credentials-sent-in-clear)).
:::
