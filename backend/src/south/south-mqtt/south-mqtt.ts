import { DateTime } from 'luxon';
import mqtt from 'mqtt';
import type { IConnackPacket, QoS } from 'mqtt-packet';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type { Instant } from '../../../shared/model/common/types';
import type { SouthItemSettings, SouthMQTTItemSettings, SouthMQTTSettings } from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';
import type { SouthConnectorItemQueryResult, SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import { toServerNotTrustedError } from '../../service/server-trust.utils';
import { getErrorMessage, workUnitLogCtx } from '../../service/utils';
import { createConnectionOptions, getItem, getMQTTProbeTarget } from '../../service/utils-mqtt';
import { TlsServerTrust } from '../../service/utils-tls';
import SouthConnector from '../south-connector';
import type { SouthSubscription } from '../south-interface';

/**
 * Class SouthMQTT - Subscribe to a data topic from a MQTT broker
 */
export default class SouthMQTT extends SouthConnector<SouthMQTTSettings, SouthMQTTItemSettings> implements SouthSubscription {
  private client: mqtt.MqttClient | null = null;
  private reconnectTimeout: NodeJS.Timeout | null = null;

  private flushTimeout: NodeJS.Timeout | null = null;
  private bufferedMessages: Array<{
    topic: string;
    message: string;
    item: SouthConnectorItemEntity<SouthMQTTItemSettings>;
    timestamp: Instant;
  }> = [];
  private disconnecting = false;

  private readonly certificateService: CertificateService;

  constructor(
    connector: SouthConnectorEntity<SouthMQTTSettings, SouthMQTTItemSettings>,
    engineAddContentCallback: (
      southId: string,
      data: OIBusContent,
      queryTime: Instant,
      items: Array<SouthConnectorItemEntity<SouthItemSettings>>
    ) => Promise<void>,
    southCacheRepository: SouthCacheRepository,
    cacheFolderPath: string,
    certificateService: CertificateService
  ) {
    super(connector, engineAddContentCallback, southCacheRepository, cacheFolderPath);
    this.certificateService = certificateService;
    this.tlsServerTrust = new TlsServerTrust(
      () => this.connector.settings,
      () => this.formServerIdentity,
      this.certificateService,
      () => getMQTTProbeTarget(this.connector.settings),
      (presented, status) => this.serverIdentityVerifier.refuse(presented, status)
    );
  }

  /** The validation of the certificate of the broker (see `TlsServerTrust`) */
  private readonly tlsServerTrust: TlsServerTrust;

  override async retrieveServerIdentity(): Promise<ServerIdentity | null> {
    return await this.tlsServerTrust.retrieveServerIdentity();
  }

  /** Whether the certificate the broker presents validates (see `testConnectionWithServerIdentity`) */
  getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus {
    return this.tlsServerTrust.status(presented);
  }

  /** The options of the MQTT client, validating the certificate of the broker, and presenting a certificate of the store with the certificate authentication */
  private connectionOptions(): mqtt.IClientOptions {
    return createConnectionOptions(
      this.connector.id,
      this.connector.settings,
      this.logger,
      this.tlsServerTrust.tls(),
      this.certificateService
    );
  }

  /**
   * The error of a connection: when the certificate of the broker does not validate, the certificate it presents is kept
   * as pending, for a user to review and trust it, and the error tells how to
   */
  private async toConnectionError(error: unknown): Promise<unknown> {
    return (await this.tlsServerTrust.refuseIfNotTrusted(error)) ? toServerNotTrustedError(this, error) : error;
  }

  override async connect(): Promise<void> {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.flushTimeout) {
      clearTimeout(this.flushTimeout);
      this.flushTimeout = null;
    }
    try {
      // inside the try: the certificate trusted may have been revoked, and a reconnection is not awaited by anything
      const options = this.connectionOptions();
      this.logger.debug(`Connecting to "${this.connector.settings.url}"`);
      const connectStart = DateTime.now().toMillis();
      this.client = await mqtt.connectAsync(this.connector.settings.url, options);
      const connectDuration = DateTime.now().toMillis() - connectStart;
      this.client.once('error', async error => {
        await this.disconnect();
        this.logger.error(`MQTT Client error: ${getErrorMessage(error)}`);
        this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.reconnectPeriod);
      });
      this.client.once('close', () => {
        if (this.disconnecting) {
          this.logger.debug('MQTT Client intentionally disconnected');
        } else {
          this.logger.debug(`MQTT Client closed unintentionally`);
          // Reconnects without disconnecting: the lost connection is reported here
          this.metricsEvent.emit('disconnect', { expected: false });
          this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.reconnectPeriod);
        }
      });
      this.client.on('message', async (topic, message, packet) => {
        // Per-message hot path: gate the template-literal interpolation so we don't
        // pay the cost (including `message.toString()` implicit coercion) when no
        // transport accepts trace.
        if (this.logger.isLevelEnabled('trace')) {
          this.logger.trace(`MQTT message for topic ${topic}: ${message}, dup:${packet.dup}, qos:${packet.qos}, retain:${packet.retain}`);
        }
        try {
          const item = getItem(topic, this.connector.items);
          this.bufferedMessages.push({ topic, message: message.toString(), item, timestamp: DateTime.now().toUTC().toISO() });
          if (this.bufferedMessages.length >= this.connector.settings.maxNumberOfMessages) {
            await this.flushMessages();
          }
        } catch (error: unknown) {
          this.logger.error(`Error for topic ${topic}: ${getErrorMessage(error)}`);
          return;
        }
      });
      this.logger.info(
        `MQTT South connector "${this.connector.name}" connected to "${this.connector.settings.url}" in ${connectDuration} ms`
      );
      this.flushTimeout = setTimeout(this.flushMessages.bind(this), this.connector.settings.flushMessageTimeout);
      await super.connect();
    } catch (error: unknown) {
      this.logger.error(`Error while connecting to the MQTT broker: ${getErrorMessage(await this.toConnectionError(error))}`);
      await this.disconnect();
      if (!this.disconnecting && this.connector.enabled) {
        this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.reconnectPeriod);
      }
    }
  }

  async flushMessages(): Promise<void> {
    // Swap-and-walk: take ownership of the current buffer in O(1) and let the
    // message handler accumulate into a fresh one. Avoids the Array.from copy.
    const messageToParse = this.bufferedMessages;
    this.bufferedMessages = [];
    if (this.flushTimeout) {
      clearTimeout(this.flushTimeout);
      this.flushTimeout = null;
    }
    if (messageToParse.length) {
      this.logger.debug(`Flushing ${messageToParse.length} messages`);
      try {
        // Group buffered messages by item, then emit one content per item. A single batch mixing
        // several items would be routed to a single north transformer (the earliest one matching any
        // item in the batch), so the other items' transformers would never run. Emitting per item
        // keeps each item's data on its own and lets the north route it to its own transformer.
        const messagesByItem = new Map<
          string,
          {
            item: SouthConnectorItemEntity<SouthMQTTItemSettings>;
            payload: Array<{ message: string; timestamp: Instant; item: { id: string; name: string; topic: string } }>;
          }
        >();
        for (const element of messageToParse) {
          let entry = messagesByItem.get(element.item.id);
          if (!entry) {
            entry = { item: element.item, payload: [] };
            messagesByItem.set(element.item.id, entry);
          }
          entry.payload.push({
            message: element.message,
            timestamp: element.timestamp,
            item: { id: element.item.id, name: element.item.name, topic: element.item.settings.topic }
          });
        }
        // The caching decision is made per buffered message, not once for the whole batch —
        // several messages for the same item can arrive within one flush window, and deciding
        // from only the last one would either drop an entire batch containing a real intermediate
        // change (if the batch ends back at the previously-cached value) or forward duplicate
        // messages unfiltered (if the batch ends on a genuine change). applyCachingStrategy keeps
        // its own in-call shadow up to date as messages are accepted, comparing the raw message
        // string (not JSON-parsed — MQTT payloads aren't guaranteed JSON) against the item's last
        // *cached* value, not the stale pre-flush state.
        const flatEntries: Array<{
          item: SouthConnectorItemEntity<SouthMQTTItemSettings>;
          payload: { message: string; timestamp: Instant; item: { id: string; name: string; topic: string } };
        }> = [];
        for (const { item, payload } of messagesByItem.values()) {
          for (const entry of payload) {
            flatEntries.push({ item, payload: entry });
          }
        }
        const cachedFlatEntries = this.applyCachingStrategy(flatEntries, ({ item, payload }) => ({
          item,
          value: payload.message,
          timestamp: payload.timestamp
        }));

        const cachedPayloadsByItem = new Map<
          string,
          { item: SouthConnectorItemEntity<SouthMQTTItemSettings>; payloads: Array<(typeof flatEntries)[number]['payload']> }
        >();
        for (const { item, payload } of cachedFlatEntries) {
          let entry = cachedPayloadsByItem.get(item.id);
          if (!entry) {
            entry = { item, payloads: [] };
            cachedPayloadsByItem.set(item.id, entry);
          }
          entry.payloads.push(payload);
        }
        for (const { item, payloads } of cachedPayloadsByItem.values()) {
          await this.addContent({ type: 'file', content: JSON.stringify(payloads) }, DateTime.now().toUTC().toISO(), [item]);
        }
      } catch (error: unknown) {
        this.logger.error(`Error when flushing messages: ${getErrorMessage(error)}`);
      }
    }
    this.flushTimeout = setTimeout(this.flushMessages.bind(this), this.connector.settings.flushMessageTimeout);
  }

  override async disconnect(): Promise<void> {
    this.disconnecting = true;
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.client) {
      this.client.removeAllListeners();
      this.client.end(true, { cmd: 'disconnect', properties: { sessionExpiryInterval: 60 } });
      this.logger.info(`Disconnected from ${this.connector.settings.url}`);
      this.client = null;
    }
    await this.flushMessages();
    if (this.flushTimeout) {
      clearTimeout(this.flushTimeout);
      this.flushTimeout = null;
    }
    await super.disconnect();
    this.disconnecting = false;
  }

  override async testConnection(): Promise<OIBusConnectionTestResult> {
    const options = this.connectionOptions();
    this.logger.debug(`Connecting to "${this.connector.settings.url}"`);
    const connectStart = DateTime.now().toMillis();
    let connack: IConnackPacket;
    try {
      connack = await new Promise<IConnackPacket>((resolve, reject) => {
        const client = mqtt.connect(this.connector.settings.url, options);
        client.once('connect', (packet: IConnackPacket) => {
          client.end(true, { cmd: 'disconnect', properties: { sessionExpiryInterval: 60 } });
          resolve(packet);
        });
        client.once('error', (error: Error) => {
          client.end(true);
          reject(error);
        });
      });
    } catch (error: unknown) {
      throw await this.toConnectionError(error);
    }
    this.logger.info(`Connected to "${this.connector.settings.url}" in ${DateTime.now().toMillis() - connectStart} ms`);

    const items: Array<{ key: string; value: string }> = [];
    items.push({ key: 'SessionPresent', value: String(connack.sessionPresent) });
    if (connack.properties) {
      const p = connack.properties;
      if (p.maximumQoS !== undefined) items.push({ key: 'MaximumQoS', value: String(p.maximumQoS) });
      if (p.retainAvailable !== undefined) items.push({ key: 'RetainAvailable', value: String(p.retainAvailable) });
      if (p.wildcardSubscriptionAvailable !== undefined)
        items.push({ key: 'WildcardSubscriptions', value: String(p.wildcardSubscriptionAvailable) });
      if (p.sharedSubscriptionAvailable !== undefined)
        items.push({ key: 'SharedSubscriptions', value: String(p.sharedSubscriptionAvailable) });
      if (p.maximumPacketSize !== undefined) items.push({ key: 'MaxPacketSize', value: String(p.maximumPacketSize) });
      if (p.serverKeepAlive !== undefined) items.push({ key: 'ServerKeepAlive', value: `${p.serverKeepAlive}s` });
      if (p.topicAliasMaximum !== undefined) items.push({ key: 'TopicAliasMaximum', value: String(p.topicAliasMaximum) });
    }
    return { items };
  }

  override async testItem(
    item: SouthConnectorItemEntity<SouthMQTTItemSettings>,
    _testingSettings: SouthConnectorItemTestingSettings
  ): Promise<SouthConnectorItemQueryResult> {
    const options = this.connectionOptions();
    // This is a short-lived local client used only for this one-off test, kept fully separate from
    // this.client (the connector's persistent, shared subscription connection). It must be closed here,
    // on every path (success, message-handling error, connect/subscribe error) — never through
    // this.disconnect(), which would tear down the live connector connection instead.
    let client: mqtt.MqttClient | undefined;
    try {
      return await new Promise<SouthConnectorItemQueryResult>((resolve, reject) => {
        (async () => {
          try {
            this.logger.debug(`Connecting to "${this.connector.settings.url}"`);
            const connectStart = DateTime.now().toMillis();
            client = await mqtt.connectAsync(this.connector.settings.url, options);
            const connectionDuration = DateTime.now().toMillis() - connectStart;
            this.logger.info(`Connected to "${this.connector.settings.url}" in ${connectionDuration} ms`);
            const queryStart = DateTime.now().toMillis();
            client.once('message', async (topic, message, _packet) => {
              try {
                const messageTimestamp: Instant = DateTime.now().toUTC().toISO()!;
                await client!.unsubscribeAsync(item.settings.topic);
                resolve({
                  result: {
                    type: 'file',
                    content: JSON.stringify([
                      {
                        message: message.toString(),
                        timestamp: messageTimestamp,
                        item: { id: item.id, name: item.name, topic: item.settings.topic }
                      }
                    ])
                  },
                  connectionDuration,
                  // The "query" here is really "how long we waited for the broker to push a matching
                  // message" — there's no traditional request/response, but this is still the
                  // meaningful span between subscribing and getting data.
                  queryDuration: DateTime.now().toMillis() - queryStart
                });
              } catch (error: unknown) {
                reject(`Error when testing item ${item.settings.topic} (received message "${message}"): ${getErrorMessage(error)}`);
              }
            });
            await client.subscribeAsync(item.settings.topic);
          } catch (error: unknown) {
            reject(`Error when testing item ${item.settings.topic}: ${getErrorMessage(await this.toConnectionError(error))}`);
          }
        })().catch(reject); // Immediately invoke the async IIFE and catch any errors
      });
    } finally {
      // Close only the local test client. Do NOT call this.disconnect() here: it would close
      // this.client, the connector's own live/persistent connection, as an unintended side effect.
      client?.end(true);
    }
  }

  async subscribe(items: Array<SouthConnectorItemEntity<SouthMQTTItemSettings>>): Promise<void> {
    if (!this.client) {
      // Inside the loop to manage client error events that end the client connection
      this.logger.error('MQTT client could not subscribe to items: client not set');
      return;
    }

    try {
      await this.client.subscribeAsync(
        items.map(item => item.settings.topic),
        { qos: parseInt(this.connector.settings.qos) as QoS }
      );
    } catch (error: unknown) {
      this.logger.error(workUnitLogCtx(items), `Subscription error: ${getErrorMessage(error)}`);
    }
  }

  async unsubscribe(items: Array<SouthConnectorItemEntity<SouthMQTTItemSettings>>): Promise<void> {
    if (!this.client) {
      // Inside the loop to manage client error events that end the client connection
      this.logger.warn('MQTT client is not set. Nothing to unsubscribe');
      return;
    }
    try {
      await this.client.unsubscribeAsync(items.map(item => item.settings.topic));
    } catch (error: unknown) {
      this.logger.error(workUnitLogCtx(items), `Unsubscription error: ${getErrorMessage(error)}`);
    }
  }
}
