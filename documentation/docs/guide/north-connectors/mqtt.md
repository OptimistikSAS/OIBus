---
title: MQTT North connector
sidebar_label: MQTT
description: Publish the data collected by OIBus to the topics of an MQTT broker, with TLS, a password or a client certificate, and the QoS you choose.
keywords: [MQTT, MQTT publish, MQTT broker, topic, QoS, IoT platform, MQTTS]
---

# MQTT North connector

The MQTT North connector of OIBus publishes messages to an **MQTT broker**. Use it to share the data of your machines with several
applications at once, to feed an IoT platform, or to send commands to devices.

## At a glance {#at-a-glance}

| Characteristic | Value                                                                                                                                                                                           |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Writes         | MQTT messages, on the topics given by the transformers                                                                                                                                          |
| Data accepted  | Messages prepared by the **MQTT payloads** transformers, for [record lists](../data-flow/transformers.mdx#mqtt-payloads) and for [files](../data-flow/transformers.mdx#mqtt-payloads-from-file) |
| Default port   | `1883`, or `8883` with TLS (`mqtts://`)                                                                                                                                                         |
| Platforms      | Windows, Linux, macOS                                                                                                                                                                           |

:::concept[What is MQTT?]
MQTT is a light messaging protocol. Applications do not talk to each other, but to a server in the middle, the _broker_. A publisher
sends a message on a _topic_, such as `factory/oven1/temperature`. The broker passes it to every application subscribed to this topic.
The publisher does not need to know who reads its messages.
:::

## Connection settings {#specific-settings}

### Broker {#connection-configuration}

| Setting                           | Description                                                                                                                                                                                                                                                                                                                                                                                                  | Example value                     |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| **URL**                           | URL of the broker, starting with `mqtt://` or `tcp://`, `mqtts://` or `tls://` (TLS), `ws://`, or `wss://` (TLS).                                                                                                                                                                                                                                                                                            | `mqtts://broker.example.com:8883` |
| **QoS**                           | Quality of service: `0` (at most once), `1` (at least once, default) or `2` (exactly once). See [Quality of service](../south-connectors/mqtt.mdx#quality-of-service).                                                                                                                                                                                                                                       | `1`                               |
| **Persistent**                    | With QoS `1` or `2`, the broker keeps the session of OIBus between two connections. Default: disabled.                                                                                                                                                                                                                                                                                                       | Disabled                          |
| **Server certificate validation** | With TLS. **Standard** (default): the certificate of the broker is validated like a browser does, against the public certification authorities and the ones of the operating system. **Trusted certificate**: it is validated against a certificate of the [certificate store](../security/certificates.md#importing-a-trusted-certificate). See [Server identity](../security/overview.md#server-identity). | `Standard`                        |
| **Trusted certificate**           | With the **Trusted certificate** validation, the certification authority or the certificate of the broker OIBus trusts. Import it, or trust the certificate the broker presents from the connection test.                                                                                                                                                                                                    | `My CA`                           |
| **Reconnect period**              | Time, in milliseconds, before OIBus connects again after a lost connection. Default: `10000`.                                                                                                                                                                                                                                                                                                                | `10000`                           |
| **Connect timeout**               | Time, in milliseconds, given to the connection. Default: `10000`.                                                                                                                                                                                                                                                                                                                                            | `10000`                           |

### Authentication {#authentication}

| Setting                | Description                                                                                                                                                                                                                                  | Example value       |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| **Authentication**     | `None` (default), `Username/Password` or `Certificate`.                                                                                                                                                                                      | `Username/Password` |
| **Username**           | User of the broker.                                                                                                                                                                                                                          | `mqtt_user`         |
| **Password**           | Password of this user.                                                                                                                                                                                                                       | `••••••••`          |
| **Client certificate** | With `Certificate`, the certificate OIBus presents to the broker. Select one of the certificate store with the **Client authentication** purpose. See [Certificate authentication](../south-connectors/mqtt.mdx#certificate-authentication). | `MQTT client`       |

:::warning
With an `mqtt://`, `tcp://` or `ws://` URL, the username, the password and the messages cross the network in clear. Prefer `mqtts://` or
`wss://`. See [Credentials sent in clear](../security/overview.md#credentials-sent-in-clear).
:::

## Messages published {#messages}

The topic and the payload of the messages are set in the **MQTT payloads** transformer of each source, for
[record lists](../data-flow/transformers.mdx#mqtt-payloads) (OPC UA, Modbus, SQL databases, OIAnalytics setpoints...) or for [files](../data-flow/transformers.mdx#mqtt-payloads-from-file) (CSV and JSON
files, REST payloads, OIBus API...). The data of a source without a transformer is not sent.

- The messages of a topic are published in order.
- The messages are not retained: an application subscribing later does not receive the last value.

## Errors and retries {#errors}

- When the broker cannot be reached, or the connection is lost, the content stays in the cache, and is sent again once OIBus is
  connected. All its messages are then published again: a subscriber may receive some of them twice.
- A content with an invalid topic is not published. A topic is invalid when it is empty, longer than 65,535 bytes, or contains `#`, `+`
  or a null character. The content is retried as many times as set in the [error settings](./common-settings.md#errors), then moved to the
  error folder: correct the topic in the transformer.
