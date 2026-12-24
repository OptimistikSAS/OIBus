import type mqtt from 'mqtt';

import type { NorthMQTTSettings } from '../../shared/model/connector/north-settings.model';
import type { SouthMQTTItemSettings, SouthMQTTSettings } from '../../shared/model/connector/south-settings.model';

import type { ILogger } from '../model/logger.model';
import type { SouthConnectorItemEntity } from '../model/south-connector.model';
import type CertificateService from './certificate.service';
import { encryptionService } from './encryption.service';
import type { TlsProbeTarget, TlsTrust } from './utils-tls';

// The MQTT client logs the packets it sends, and the connection packet contains the password
const hidePassword = (key: string, value: unknown): unknown => (key === 'password' && value ? '***' : value);

/** The default port of the MQTT brokers over TLS, by protocol of their URL */
const TLS_DEFAULT_PORTS: Record<string, number> = { 'mqtts:': 8883, 'tls:': 8883, 'wss:': 443 };

/** Whether the broker is reached over WebSocket with TLS (`wss://`) */
const isWebSocketOverTls = (url: string): boolean => {
  try {
    return new URL(url).protocol === 'wss:';
  } catch {
    return false;
  }
};

/** Where the certificate of the broker is read: `null` without TLS (`mqtt://`, `tcp://` or `ws://`) */
export const getMQTTProbeTarget = (connectionSettings: NorthMQTTSettings | SouthMQTTSettings): TlsProbeTarget | null => {
  let protocol: string;
  try {
    protocol = new URL(connectionSettings.url).protocol;
  } catch {
    return null;
  }
  const defaultPort = TLS_DEFAULT_PORTS[protocol];
  return defaultPort ? { url: connectionSettings.url, defaultPort, proxy: null, timeoutMs: connectionSettings.connectTimeout } : null;
};

/**
 * The certificate OIBus presents to the broker with the certificate authentication, followed by its chain, with its
 * private key decrypted: read from the certificate store at each connection, so that a certificate revoked, or no longer
 * with the `client-authentication` purpose, is refused (see `CertificateService.getKeyPair`)
 */
export const getMQTTClientCertificate = (
  connectionSettings: NorthMQTTSettings | SouthMQTTSettings,
  certificateService: CertificateService
): { cert: string; key: string } => {
  const certificateId = connectionSettings.authentication.certificateId;
  if (!certificateId) {
    throw new Error(
      'The certificate authentication selects no certificate: select the certificate OIBus presents to the broker, from the ' +
        'certificate store, in the authentication settings'
    );
  }
  const keyPair = certificateService.getKeyPair(certificateId, 'client-authentication');
  return { cert: [keyPair.certificate, keyPair.certificateChain].filter(Boolean).join('\n'), key: keyPair.privateKey };
};

/**
 * Whether the certificate authentication selects no certificate of the store: the connector cannot connect until a user
 * selects one (the `client-certificate-missing` security warning)
 */
export const selectsNoMQTTClientCertificate = (connectionSettings: NorthMQTTSettings | SouthMQTTSettings): boolean =>
  connectionSettings.authentication?.type === 'cert' && !connectionSettings.authentication.certificateId;

/**
 * The options of the MQTT client: `tls` tells how the certificate of the broker is validated (see `TlsServerTrust`), and
 * the certificate authentication presents a certificate of the store (see `getMQTTClientCertificate`)
 */
export const createConnectionOptions = (
  connectorId: string,
  connectionSettings: NorthMQTTSettings | SouthMQTTSettings,
  logger: ILogger,
  tls: TlsTrust,
  certificateService: CertificateService
): mqtt.IClientOptions => {
  const options: mqtt.IClientOptions = {
    ...tls,
    reconnectPeriod: 0, // managed by OIBus
    connectTimeout: connectionSettings.connectTimeout,
    queueQoSZero: false,
    log: (...args: Array<object | string>) => {
      // The MQTT client calls this on every internal event (chatty). Without
      // the gate, JSON.stringify runs even when no transport accepts trace.
      if (!logger.isLevelEnabled('trace')) return;
      logger.trace(args.map(arg => (typeof arg === 'object' ? JSON.stringify(arg, hidePassword) : arg)).join(' '));
    },
    resubscribe: connectionSettings.persistent || false,
    clientId: connectorId
  };
  if (connectionSettings.authentication.type === 'basic') {
    options.username = connectionSettings.authentication.username;
    options.password = Buffer.from(encryptionService.decryptText(connectionSettings.authentication.password!)).toString();
  } else if (connectionSettings.authentication.type === 'cert') {
    Object.assign(options, getMQTTClientCertificate(connectionSettings, certificateService));
  }
  options.clean = !connectionSettings.persistent;
  if (isWebSocketOverTls(connectionSettings.url)) {
    // over WebSocket, mqtt.js only gives a few TLS options to the connection (not the check of a certificate trusted as is):
    // they are all given here, mqtt.js adding the certificate of OIBus
    // (the typings of ws declare another `checkServerIdentity`: ws gives these options as they are to `tls.connect`)
    Object.assign(options, { wsOptions: { ...tls } });
  }
  return options;
};

// Per-item pre-computed match metadata, cached by item reference. The cache
// auto-evicts when items are GC'd. The `topic` field guards against in-place
// mutation: if the underlying topic string was swapped, we re-derive parts.
interface ItemMqttMeta {
  topic: string;
  parts: ReadonlyArray<string>;
  wildcardCount: number;
}
const itemMetaCache = new WeakMap<SouthConnectorItemEntity<SouthMQTTItemSettings>, ItemMqttMeta>();

const getItemMeta = (item: SouthConnectorItemEntity<SouthMQTTItemSettings>): ItemMqttMeta => {
  const cached = itemMetaCache.get(item);
  const topic = item.settings.topic;
  if (cached && cached.topic === topic) {
    return cached;
  }
  const parts = topic.split('/');
  let wildcardCount = 0;
  for (const p of parts) {
    if (p === '+' || p === '#') wildcardCount++;
  }
  const meta: ItemMqttMeta = { topic, parts, wildcardCount };
  itemMetaCache.set(item, meta);
  return meta;
};

/** Whether an item can receive several topics */
export const hasWildcard = (item: SouthConnectorItemEntity<SouthMQTTItemSettings>): boolean => getItemMeta(item).wildcardCount > 0;

// Equivalent to wildcardTopic's match-length, computed on pre-split parts so the
// caller can split the inbound topic once and reuse it across every item check.
// Returns null on no-match, otherwise the number of wildcard captures (which the
// caller compares against the cached wildcardCount — same correctness check as
// before, just without re-running the [+#] regex per call).
const countWildcardMatches = (
  topicParts: ReadonlyArray<string>,
  wildcardParts: ReadonlyArray<string>,
  topic: string,
  wildcard: string
): number | null => {
  if (topic === wildcard) return 0;
  if (wildcard === '#') return 1;
  let captures = 0;
  for (let i = 0; i < topicParts.length; i++) {
    const w = wildcardParts[i];
    if (w === '+') {
      captures++;
    } else if (w === '#') {
      return captures + 1;
    } else if (w !== topicParts[i]) {
      return null;
    }
  }
  return topicParts.length === wildcardParts.length ? captures : null;
};

// Positions of the items in their array: by topic for those without wildcard, which only match their own topic, and the
// ones with a wildcard, which are checked one by one. Disabled items are included, since `enabled` is checked at each lookup.
interface ItemIndex {
  size: number;
  exact: Map<string, Array<number>>;
  wildcard: Array<number>;
}
// The items of a running connector are replaced by a new array when they change, so an array keeps the same index
const itemIndexCache = new WeakMap<Array<SouthConnectorItemEntity<SouthMQTTItemSettings>>, ItemIndex>();

const getItemIndex = (items: Array<SouthConnectorItemEntity<SouthMQTTItemSettings>>): ItemIndex => {
  const cached = itemIndexCache.get(items);
  if (cached && cached.size === items.length) {
    return cached;
  }
  const index: ItemIndex = { size: items.length, exact: new Map(), wildcard: [] };
  items.forEach((item, position) => {
    const { topic, wildcardCount } = getItemMeta(item);
    if (wildcardCount > 0) {
      index.wildcard.push(position);
      return;
    }
    const positions = index.exact.get(topic);
    if (positions) {
      positions.push(position);
    } else {
      index.exact.set(topic, [position]);
    }
  });
  itemIndexCache.set(items, index);
  return index;
};

export const getItem = (
  topic: string,
  items: Array<SouthConnectorItemEntity<SouthMQTTItemSettings>>
): SouthConnectorItemEntity<SouthMQTTItemSettings> => {
  const topicParts = topic.split('/');
  const matches = (item: SouthConnectorItemEntity<SouthMQTTItemSettings>): boolean => {
    if (!item.enabled) return false;
    const meta = getItemMeta(item);
    const captures = countWildcardMatches(topicParts, meta.parts, topic, meta.topic);
    return captures !== null && captures === meta.wildcardCount;
  };

  const index = getItemIndex(items);
  let matchingItems = [...(index.exact.get(topic) ?? []), ...index.wildcard]
    .filter(position => matches(items[position]))
    .sort((a, b) => a - b)
    .map(position => items[position]);
  if (matchingItems.length === 0) {
    // Should the topic of an item have been changed in place, the index is not up to date
    matchingItems = items.filter(matches);
    if (matchingItems.length > 0) {
      itemIndexCache.delete(items);
    }
  }

  if (matchingItems.length > 1) {
    throw new Error(
      `Topic "${topic}" should be subscribed only once but it has the following subscriptions: ${JSON.stringify(matchingItems)}`
    );
  } else if (matchingItems.length === 0) {
    throw new Error(`Item can't be determined from topic ${topic}`);
  }

  return matchingItems[0];
};

export const wildcardTopic = (topic: string, wildcard: string): Array<string> | null => {
  if (topic === wildcard) {
    return [];
  } else if (wildcard === '#') {
    return [topic];
  }

  const res = [];
  const t = topic.split('/');
  const w = wildcard.split('/');

  for (let i = 0; i < t.length; i++) {
    if (w[i] === '+') {
      res.push(t[i]);
    } else if (w[i] === '#') {
      res.push(t.slice(i).join('/'));
      return res;
    } else if (w[i] !== t[i]) {
      return null;
    }
  }

  if (t.length === w.length) return res;
  else return null;
};
