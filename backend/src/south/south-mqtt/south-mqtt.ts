import { createHash } from 'node:crypto';

import { DateTime } from 'luxon';
import mqtt from 'mqtt';
import type { IConnackPacket, IPublishPacket, QoS } from 'mqtt-packet';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type { Instant } from '../../../shared/model/common/types';
import type { SouthItemSettings, SouthMQTTItemSettings, SouthMQTTSettings } from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';
import type { SouthConnectorItemQueryResult, SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateService from '../../service/certificate.service';
import { explainExpiredCertificates, toServerNotTrustedError } from '../../service/server-trust.utils';
import { getItemCachingSettings, shouldCacheValue } from '../../service/south-caching-strategy.service';
import { getErrorMessage, workUnitLogCtx } from '../../service/utils';
import { createConnectionOptions, getItem, getMQTTProbeTarget, hasWildcard } from '../../service/utils-mqtt';
import { TlsServerTrust } from '../../service/utils-tls';
import SouthConnector from '../south-connector';
import type { SouthSubscription } from '../south-interface';

/** A message as sent in the JSON file of its item */
interface MQTTMessagePayload {
  message: string;
  timestamp: Instant;
  // The topic the message was received on. The one of the item may have wildcards
  topic: string;
  item: { id: string; name: string; topic: string };
}

/** A message sent, or to send, in the content of its item */
interface MQTTItemMessage {
  item: SouthConnectorItemEntity<SouthMQTTItemSettings>;
  payload: MQTTMessagePayload;
}

/** The last message sent for each topic an item with a wildcard received */
interface ItemTopics {
  // The topic of the item when they were received
  itemTopic: string;
  // By topic, the least recently received first. Only the hash of a message is kept, whatever its size
  lastSent: Map<string, { hash: string; instant: Instant }>;
  limitReached: boolean;
}

// Beyond this number of topics for an item, the least recently received are forgotten: their next message is sent
export const MAX_TOPICS_PER_ITEM = 10_000;

/** Whether the item receives several topics, whose messages must not be compared with each other */
const comparesByTopic = (item: SouthConnectorItemEntity<SouthMQTTItemSettings>): boolean =>
  hasWildcard(item) && getItemCachingSettings(item).cachingStrategy !== 'allValues';

/**
 * Class SouthMQTT - Subscribe to a data topic from a MQTT broker
 */
export default class SouthMQTT extends SouthConnector<SouthMQTTSettings, SouthMQTTItemSettings> implements SouthSubscription {
  // The only client, from the opening of its connection (it may not be connected yet) to its end
  private client: mqtt.MqttClient | null = null;
  // Aborted when the connection of the client ends: whatever comes from this connection afterwards is ignored
  private connection = new AbortController();
  private reconnectTimeout: NodeJS.Timeout | null = null;

  private flushTimeout: NodeJS.Timeout | null = null;
  private bufferedMessages: Array<{
    topic: string;
    message: string;
    item: SouthConnectorItemEntity<SouthMQTTItemSettings>;
    timestamp: Instant;
  }> = [];

  // By item ID, for the items comparing the messages of each topic (see `comparesByTopic`). Only in memory: the first message
  // of each topic is sent again once OIBus restarts
  private readonly topicsByItem = new Map<string, ItemTopics>();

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
   * as pending, for a user to review and trust it, and the error tells how to. When the certificate OIBus presents has
   * expired, the error tells it too: most brokers just close the connection.
   */
  private async toConnectionError(error: unknown): Promise<unknown> {
    if (await this.tlsServerTrust.refuseIfNotTrusted(error)) {
      return toServerNotTrustedError(this, error);
    }
    const { type, certificateId } = this.connector.settings.authentication;
    return explainExpiredCertificates(error, [type === 'cert' ? certificateId : null], this.certificateService);
  }

  override async connect(): Promise<void> {
    this.closeConnection();
    if (this.flushTimeout) {
      clearTimeout(this.flushTimeout);
      this.flushTimeout = null;
    }
    this.connection = new AbortController();
    const { signal } = this.connection;
    try {
      // inside the try: the certificate trusted may have been revoked, and a reconnection is not awaited by anything
      const options = this.connectionOptions();
      this.logger.debug(`Connecting to "${this.connector.settings.url}"`);
      const connectStart = DateTime.now().toMillis();
      // Not `connectAsync`, which gives the client once connected only: it could not be ended before
      this.client = mqtt.connect(this.connector.settings.url, options);
      await this.waitForConnection(this.client, signal);
      if (signal.aborted) {
        return;
      }
      const connectDuration = DateTime.now().toMillis() - connectStart;
      this.logger.info(
        `MQTT South connector "${this.connector.name}" connected to "${this.connector.settings.url}" in ${connectDuration} ms`
      );
      this.scheduleFlush(signal);
      await super.connect();
    } catch (error: unknown) {
      const connectionError = signal.aborted ? error : await this.toConnectionError(error);
      // Disconnected while connecting: this connection did not fail, and must not start another one
      if (signal.aborted) {
        return;
      }
      this.logger.error(`Error while connecting to the MQTT broker: ${getErrorMessage(connectionError)}`);
      await this.triggerReconnect();
    }
  }

  /** Wait for the client to be connected, then receive its messages and reconnect when the connection is lost */
  private waitForConnection(client: mqtt.MqttClient, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      let connected = false;
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      client.once('connect', () => {
        connected = true;
        resolve();
      });
      // The listeners are kept once the client is ended: an error without a listener would be thrown
      client.on('error', async error => {
        if (!connected) {
          reject(error);
        } else if (!signal.aborted) {
          this.logger.error(`MQTT Client error: ${getErrorMessage(error)}`);
          await this.triggerReconnect();
        }
      });
      client.on('close', async () => {
        if (!connected) {
          // The broker may close the connection without an error
          reject(new Error('Connection closed by the broker'));
        } else if (!signal.aborted) {
          this.logger.debug('MQTT Client closed unintentionally');
          await this.triggerReconnect();
        }
      });
      client.on('message', async (topic, message, packet) => {
        if (!signal.aborted) {
          await this.onMessage(topic, message, packet);
        }
      });
    });
  }

  private async onMessage(topic: string, message: Buffer, packet: IPublishPacket): Promise<void> {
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
    }
  }

  /**
   * End the current client, connected or not, and cancel the next connection. Synchronous, so that a stop and a
   * reconnection never interleave.
   */
  private closeConnection(): void {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    this.connection.abort(new Error('Connection closed'));
    if (this.client) {
      const wasConnected = this.client.connected;
      this.client.end(true, { cmd: 'disconnect', properties: { sessionExpiryInterval: 60 } });
      this.client = null;
      if (wasConnected) {
        this.logger.info(`Disconnected from ${this.connector.settings.url}`);
      }
    }
  }

  private async triggerReconnect(): Promise<void> {
    this.closeConnection();
    if (this.connector.enabled) {
      this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.reconnectPeriod);
    }
    // Before the flush, which may end after the reconnection
    await super.disconnect();
    await this.flushMessages();
  }

  /** Schedule the next flush of the messages, unless the connection they come from has ended */
  private scheduleFlush(signal: AbortSignal): void {
    if (signal.aborted) {
      return;
    }
    if (this.flushTimeout) {
      clearTimeout(this.flushTimeout);
    }
    this.flushTimeout = setTimeout(this.flushMessages.bind(this), this.connector.settings.flushMessageTimeout);
  }

  async flushMessages(): Promise<void> {
    const { signal } = this.connection;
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
            payload: Array<MQTTMessagePayload>;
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
            topic: element.topic,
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
        // An item with a wildcard receives several topics: their messages are compared topic by topic instead
        // (see applyCachingStrategyByTopic).
        const flatEntries: Array<MQTTItemMessage> = [];
        const entriesByTopic: Array<MQTTItemMessage> = [];
        for (const { item, payload } of messagesByItem.values()) {
          const entries = comparesByTopic(item) ? entriesByTopic : flatEntries;
          for (const entry of payload) {
            entries.push({ item, payload: entry });
          }
        }
        const cachedFlatEntries = this.applyCachingStrategy(flatEntries, ({ item, payload }) => ({
          item,
          value: payload.message,
          timestamp: payload.timestamp
        })).concat(this.applyCachingStrategyByTopic(entriesByTopic));

        const cachedPayloadsByItem = new Map<
          string,
          { item: SouthConnectorItemEntity<SouthMQTTItemSettings>; payloads: Array<MQTTMessagePayload> }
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
        // The last value shown for the items comparing the messages of each topic, whatever its topic. Saved once the contents
        // are added: a failure must not lose messages already recorded as sent
        const lastValues = Array.from(cachedPayloadsByItem.values())
          .filter(({ item }) => comparesByTopic(item))
          .map(({ item, payloads }) => ({ itemId: item.id, value: payloads.at(-1)!.message, instant: payloads.at(-1)!.timestamp }));
        if (lastValues.length > 0) {
          this.saveLastCachedValues(lastValues);
        }
      } catch (error: unknown) {
        this.logger.error(`Error when flushing messages: ${getErrorMessage(error)}`);
      }
    }
    this.scheduleFlush(signal);
  }

  /**
   * The messages to send among the ones of items receiving several topics: each message is compared with the last one sent
   * for its own topic, and the max caching interval applies to each topic.
   */
  private applyCachingStrategyByTopic(entries: Array<MQTTItemMessage>): Array<MQTTItemMessage> {
    return entries.filter(({ item, payload: { topic, message, timestamp } }) => {
      const topics = this.getItemTopics(item);
      const previous = topics.lastSent.get(topic) ?? null;
      const hash = createHash('sha256').update(message).digest('base64');
      const shouldCache = shouldCacheValue({
        ...getItemCachingSettings(item),
        previousCachedValue: previous?.hash ?? null,
        previousCachedInstant: previous?.instant ?? null,
        newValue: hash,
        newQueryTime: timestamp
      });
      // Set again even when it is not sent, to be the last of the topics to forget
      topics.lastSent.delete(topic);
      topics.lastSent.set(topic, previous && !shouldCache ? previous : { hash, instant: timestamp });
      if (topics.lastSent.size > MAX_TOPICS_PER_ITEM) {
        this.forgetOldestTopic(item, topics);
      }
      return shouldCache;
    });
  }

  private getItemTopics(item: SouthConnectorItemEntity<SouthMQTTItemSettings>): ItemTopics {
    let topics = this.topicsByItem.get(item.id);
    if (!topics) {
      topics = { itemTopic: item.settings.topic, lastSent: new Map(), limitReached: false };
      // A message buffered before its item changed must not bring back the topics which were just forgotten
      const currentItem = this.connector.items.find(({ id }) => id === item.id);
      if (this.keepsTopics(currentItem, topics)) {
        this.topicsByItem.set(item.id, topics);
      }
    }
    return topics;
  }

  private keepsTopics(currentItem: SouthConnectorItemEntity<SouthMQTTItemSettings> | undefined, { itemTopic }: ItemTopics): boolean {
    return !!currentItem && currentItem.settings.topic === itemTopic && comparesByTopic(currentItem);
  }

  private forgetOldestTopic(item: SouthConnectorItemEntity<SouthMQTTItemSettings>, topics: ItemTopics): void {
    const [oldestTopic] = topics.lastSent.keys();
    topics.lastSent.delete(oldestTopic);
    if (!topics.limitReached) {
      topics.limitReached = true;
      this.logger.warn(
        `Item "${item.name}" receives more than ${MAX_TOPICS_PER_ITEM} topics: the least recently received are forgotten, ` +
          'and their next message is sent even if it did not change'
      );
    }
  }

  /**
   * Forget the topics of the items which are deleted, subscribed to another topic, or not comparing the messages of each topic
   * anymore: the messages sent since then are not known.
   */
  override set connectorConfiguration(connectorConfiguration: SouthConnectorEntity<SouthMQTTSettings, SouthMQTTItemSettings>) {
    super.connectorConfiguration = connectorConfiguration;
    const items = new Map(connectorConfiguration.items.map(item => [item.id, item]));
    for (const [itemId, topics] of this.topicsByItem) {
      if (!this.keepsTopics(items.get(itemId), topics)) {
        this.topicsByItem.delete(itemId);
      }
    }
  }

  // An accessor overriding only the setter would hide the getter
  override get connectorConfiguration(): SouthConnectorEntity<SouthMQTTSettings, SouthMQTTItemSettings> {
    return super.connectorConfiguration;
  }

  override async resetCache(): Promise<void> {
    this.topicsByItem.clear();
    await super.resetCache();
  }

  override async disconnect(): Promise<void> {
    this.closeConnection();
    await this.flushMessages();
    await super.disconnect();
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
          resolve(packet);
          client.end(true, { cmd: 'disconnect', properties: { sessionExpiryInterval: 60 } });
        });
        client.once('error', (error: Error) => {
          reject(error);
          client.end(true);
        });
        // The broker may close the connection without an error. Ignored once the test has succeeded or failed
        client.once('close', () => reject(new Error('Connection closed by the broker')));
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
        const fail = async (error: unknown) =>
          reject(`Error when testing item ${item.settings.topic}: ${getErrorMessage(await this.toConnectionError(error))}`);
        (async () => {
          try {
            this.logger.debug(`Connecting to "${this.connector.settings.url}"`);
            const connectStart = DateTime.now().toMillis();
            // Without retries (OIBus never lets the client reconnect), it fails when the broker closes the connection before accepting it
            client = await mqtt.connectAsync(this.connector.settings.url, options, false);
            // The connection may be lost before a message is received. Ignored once the test has succeeded or failed
            client.once('error', fail);
            client.once('close', () => fail(new Error('Connection closed by the broker')));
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
                        topic,
                        item: { id: item.id, name: item.name, topic: item.settings.topic }
                      }
                    ] satisfies Array<MQTTMessagePayload>)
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
            await fail(error);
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
    if (!this.client?.connected) {
      // Every item is subscribed to once connected
      this.logger.error('MQTT client could not subscribe to items: client not connected');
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
    if (!this.client?.connected) {
      this.logger.warn('MQTT client is not connected. Nothing to unsubscribe');
      return;
    }
    // The broker knows topics, not items: a topic another item now has must stay subscribed
    const configuredTopics = new Set(this.connector.items.filter(item => item.enabled).map(item => item.settings.topic));
    const topics = items.map(item => item.settings.topic).filter(topic => !configuredTopics.has(topic));
    if (!topics.length) {
      return;
    }
    try {
      await this.client.unsubscribeAsync(topics);
    } catch (error: unknown) {
      this.logger.error(workUnitLogCtx(items), `Unsubscription error: ${getErrorMessage(error)}`);
    }
  }
}
