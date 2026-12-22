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
// How long a stop waits for the content being published: a broker may never acknowledge it
const STOP_PUBLISH_TIMEOUT = 5_000;

/**
 * Class NorthOPCUA - Write values in a MQTT broker
 */
export default class NorthMQTT extends NorthConnector<NorthMQTTSettings> {
  // The only client, from the opening of its connection (it may not be connected yet) to its end
  private client: mqtt.MqttClient | null = null;
  // Aborted when the connection of the client ends: whatever comes from this connection afterwards is ignored
  private connection = new AbortController();
  private reconnectTimeout: NodeJS.Timeout | null = null;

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
    this.closeConnection();
    this.connection = new AbortController();
    const { signal } = this.connection;
    try {
      const options = this.connectionOptions();
      this.logger.info(`Connecting to "${this.connector.settings.url}"`);

      // Not `connectAsync`, which gives the client once connected only: it could not be ended before
      this.client = mqtt.connect(this.connector.settings.url, options);
      await this.untilClosed(this.waitForConnection(this.client, signal), signal);
      if (signal.aborted) {
        return;
      }

      this.logger.info(`MQTT North connector "${this.connector.name}" connected`);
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

  /** Wait for the client to be connected, and reconnect when the connection is lost afterwards */
  private waitForConnection(client: mqtt.MqttClient, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      client.once('error', reject);
      // The broker may close the connection without an error
      client.once('close', () => reject(new Error('Connection closed by the broker')));
      client.once('connect', () => {
        client.on('error', async error => {
          if (!signal.aborted) {
            this.logger.error(`MQTT Client error: ${error.message}`);
            await this.triggerReconnect();
          }
        });
        client.on('close', async () => {
          if (!signal.aborted) {
            this.logger.debug('MQTT Client closed unintentionally');
            await this.triggerReconnect();
          }
        });
        resolve();
      });
    });
  }

  /** The result of an operation of the client, failing as soon as its connection ends: the client may never settle it then */
  private async untilClosed(operation: Promise<void>, signal: AbortSignal): Promise<void> {
    let onAbort!: () => void;
    try {
      await new Promise<void>((resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort);
        operation.then(resolve, reject);
      });
    } finally {
      signal.removeEventListener('abort', onAbort);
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
      // The listeners are kept: the client needs its own to release its timers, and the ones of the connector are ignored
      this.client.end(true);
      this.client = null;
      if (wasConnected) {
        this.logger.info(`Disconnected from ${this.connector.settings.url}`);
      }
    }
  }

  override async disconnect(): Promise<void> {
    this.closeConnection();
    await super.disconnect();
  }

  /** The content being published has some time to end, then its connection is closed: it is sent again at the next start */
  override async stop(): Promise<void> {
    const publishTimeout = setTimeout(() => this.closeConnection(), STOP_PUBLISH_TIMEOUT);
    try {
      await super.stop();
    } finally {
      clearTimeout(publishTimeout);
    }
  }

  async handleContent(contentStream: Readable, _cacheMetadata: CacheMetadata): Promise<void> {
    if (this.reconnectTimeout) {
      throw new OIBusError('Connector is reconnecting...', true);
    }
    const client = this.client;
    const { signal } = this.connection;
    if (!client?.connected) {
      // The connection in progress is about to succeed, or to schedule the next one: starting another one would break it
      throw new OIBusError('MQTT client not connected yet. The connector cannot write values', true);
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
    try {
      await this.untilClosed(this.publishValues(client, values, signal), signal);
    } catch (error: unknown) {
      const oibusError = new OIBusError((error as Error).message, true);
      this.logger.error(`MQTT Publish error: ${oibusError.message}`);
      // Otherwise the connection has already ended: the connector is stopping, or the reconnection is scheduled
      if (!signal.aborted) {
        await this.triggerReconnect();
      }
      throw oibusError;
    }
  }

  private async publishValues(client: mqtt.MqttClient, values: Array<OIBusMQTTValue>, signal: AbortSignal): Promise<void> {
    const qos = parseInt(this.connector.settings.qos) as QoS;
    for (const value of values) {
      signal.throwIfAborted();
      await client.publishAsync(value.topic, value.payload, { qos });
    }
  }

  private async triggerReconnect(): Promise<void> {
    this.closeConnection();
    if (this.connector.enabled) {
      this.reconnectTimeout = setTimeout(this.connect.bind(this), this.connector.settings.reconnectPeriod);
    }
    await super.disconnect();
  }
}
