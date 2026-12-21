import type { Readable } from 'node:stream';

import mqtt from 'mqtt';
import type { IConnackPacket, QoS } from 'mqtt-packet';

import type { NorthMQTTSettings } from '../../../shared/model/connector/north-settings.model';
import type { CacheMetadata, OIBusConnectionTestResult } from '../../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus } from '../../../shared/model/domain/server-identity.model';

import { OIBusError } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type CacheService from '../../service/cache/cache.service';
import type CertificateService from '../../service/certificate.service';
import { toServerNotTrustedError } from '../../service/server-trust.utils';
import { getErrorMessage, streamToString } from '../../service/utils';
import { createConnectionOptions, getMQTTProbeTarget } from '../../service/utils-mqtt';
import { TlsServerTrust } from '../../service/utils-tls';
import type { OIBusMQTTValue } from '../../transformers/connector-types.model';
import NorthConnector from '../north-connector';

// An MQTT string (here a topic) is prefixed with its length in UTF-8 bytes on two bytes
const MQTT_MAX_TOPIC_BYTES = 65_535;

/**
 * Class NorthOPCUA - Write values in a MQTT broker
 */
export default class NorthMQTT extends NorthConnector<NorthMQTTSettings> {
  private client: mqtt.MqttClient | null = null;
  private reconnectTimeout: NodeJS.Timeout | null = null;
  private disconnecting = false;
  // Fails the publication in progress, if any
  private abortPublish: ((error: Error) => void) | null = null;

  private readonly certificateService: CertificateService;

  constructor(configuration: NorthConnectorEntity<NorthMQTTSettings>, cacheService: CacheService, certificateService: CertificateService) {
    super(configuration, cacheService);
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

  supportedTypes(): Array<string> {
    return ['mqtt'];
  }

  async testConnection(): Promise<OIBusConnectionTestResult> {
    const options = this.connectionOptions();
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

  override async connect(): Promise<void> {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    try {
      const options = this.connectionOptions();
      this.logger.info(`Connecting to "${this.connector.settings.url}"`);

      this.client = await mqtt.connectAsync(this.connector.settings.url, options);

      this.client.once('error', async error => {
        this.logger.error(`MQTT Client error: ${error.message}`);
        await this.triggerReconnect();
      });
      this.client.once('close', async () => {
        if (this.disconnecting) {
          this.logger.debug('MQTT Client intentionally disconnected');
        } else {
          this.logger.debug(`MQTT Client closed unintentionally`);
          await this.triggerReconnect();
        }
      });

      this.logger.info(`MQTT North connector "${this.connector.name}" connected`);
      await super.connect();
    } catch (error: unknown) {
      this.logger.error(`Error while connecting to the MQTT broker: ${getErrorMessage(await this.toConnectionError(error))}`);
      await this.triggerReconnect();
    }
  }

  override async disconnect(): Promise<void> {
    this.disconnecting = true;
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.client) {
      this.client.removeAllListeners();
      this.client.end(true);
      this.logger.info(`Disconnected from ${this.connector.settings.url}`);
      this.client = null;
      // With a persistent session, the MQTT client never settles the publications that were waiting for an acknowledgement
      this.abortPublish?.(new Error('Connection closed'));
    }
    await super.disconnect();
    this.disconnecting = false;
  }

  async handleContent(contentStream: Readable, _cacheMetadata: CacheMetadata): Promise<void> {
    if (this.reconnectTimeout) {
      throw new OIBusError('Connector is reconnecting...', true);
    }
    const values = JSON.parse(await streamToString(contentStream)) as Array<OIBusMQTTValue>;
    // Checked before publishing anything: a retry would publish again the values sent before the oversized one, and would
    // fail the same way, so the content is not retried nor the connection restarted
    const oversizedTopics = values.filter(value => Buffer.byteLength(value.topic, 'utf8') > MQTT_MAX_TOPIC_BYTES);
    if (oversizedTopics.length > 0) {
      throw new OIBusError(
        `${oversizedTopics.length} value(s) of the content have a topic longer than the ${MQTT_MAX_TOPIC_BYTES} bytes MQTT allows ` +
          `(first one starting with "${oversizedTopics[0].topic.slice(0, 100)}"): the content is not sent`,
        false
      );
    }
    for (const value of values) {
      try {
        if (!this.client) {
          throw new OIBusError('MQTT client not set. The connector cannot write values', true);
        }
        await this.client.publishAsync(value.topic, value.payload, { qos: parseInt(this.connector.settings.qos) as QoS });
      } catch (error: unknown) {
        const oibusError = new OIBusError((error as Error).message, true);
        this.logger.error(`MQTT Publish error: ${oibusError.message}`);
        await this.triggerReconnect();
        throw oibusError;
      }
      await this.publishValues(client, values);
    } catch (error: unknown) {
      const oibusError = new OIBusError((error as Error).message, true);
      this.logger.error(`MQTT Publish error: ${oibusError.message}`);
      // When the connection is lost, its 'close' event has already scheduled the reconnection
      if (this.client === client) {
        await this.triggerReconnect();
      }
      throw oibusError;
    }
  }

  /**
   * Publish the values with at most MAX_PUBLISH_IN_FLIGHT of them waiting for their acknowledgement. They are all written
   * on the same connection in the order of the content, so the broker receives the values of a topic in order. Nothing
   * more is published once a value fails: the whole content is sent again.
   */
  private async publishValues(client: mqtt.MqttClient, values: Array<OIBusMQTTValue>): Promise<void> {
    const qos = parseInt(this.connector.settings.qos) as QoS;
    let next = 0;
    let ended = false;
    const publishNextValues = async () => {
      while (!ended && next < values.length) {
        const { topic, payload } = values[next++];
        await client.publishAsync(topic, payload, { qos });
      }
    };

    try {
      await new Promise<void>((resolve, reject) => {
        this.abortPublish = reject;
        Promise.all(Array.from({ length: Math.min(MAX_PUBLISH_IN_FLIGHT, values.length) }, publishNextValues)).then(
          () => resolve(),
          reject
        );
      });
    } finally {
      ended = true;
      this.abortPublish = null;
    }
  }

  private async triggerReconnect(): Promise<void> {
    await this.disconnect();
    // Only schedule if not already disconnecting, enabled, and no timer already active
    if (!this.disconnecting && this.connector.enabled && !this.reconnectTimeout) {
      this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.reconnectPeriod);
    }
  }
}
