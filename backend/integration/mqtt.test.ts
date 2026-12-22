import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';

import mqtt from 'mqtt';

import OIBusClient, { southItem, SUBSCRIPTION } from './harness/oibus-client';
import { MQTT } from './harness/servers';
import { waitFor } from './harness/wait';

/** What the South and the North connectors have in common */
const CONNECTION = {
  url: MQTT.url,
  qos: '1',
  persistent: false,
  authentication: { type: 'basic', username: MQTT.username, password: MQTT.password },
  certificateValidation: 'standard',
  reconnectPeriod: 1000,
  connectTimeout: 5000
} as const;

const connect = async (t: TestContext) => {
  const client = await mqtt.connectAsync(MQTT.url, { username: MQTT.username, password: MQTT.password });
  t.after(() => client.endAsync());
  return client;
};

it('should send each message of the subscribed MQTT topics once', async t => {
  const publisher = await connect(t);
  const oibus = new OIBusClient(t);
  const south = await oibus.createSouth('MQTT South', {
    type: 'mqtt',
    settings: { ...CONNECTION, maxNumberOfMessages: 100, flushMessageTimeout: 200 },
    items: [
      southItem('temperatures', { topic: 'south/+/temperature' }, SUBSCRIPTION),
      southItem('state', { topic: 'south/state' }, SUBSCRIPTION)
    ]
  });
  const output = await oibus.writeToFiles(south, 'file');
  await oibus.startSouth(south);

  interface Message {
    message: string;
    item: { name: string };
  }
  // The broker keeps nothing for a client not subscribed yet: publish until OIBus receives a first message
  await waitFor(
    async () => {
      await publisher.publishAsync('south/state', 'ready', { qos: 1 });
      return (await output.readRecords<Message>()).length > 0 || null;
    },
    () => 'a first message'
  );

  const expected = Array.from({ length: 1000 }, (_, index) => JSON.stringify({ index, label: 'été 水' }));
  await Promise.all(expected.map((message, index) => publisher.publishAsync(`south/line${index % 5}/temperature`, message, { qos: 1 })));
  await publisher.publishAsync('elsewhere/line1/temperature', 'not subscribed', { qos: 1 });

  const temperaturesOf = (records: Array<Message>) =>
    records.filter(({ item }) => item.name === 'temperatures').map(({ message }) => message);
  const records = await output.waitForRecords<Message>('the messages', received => temperaturesOf(received).length >= expected.length);
  assert.deepStrictEqual(temperaturesOf(records).sort(), expected.sort());
});

it('should publish to an MQTT broker the content pushed through the API', async t => {
  const received = new Map<string, Array<string>>();
  const subscriber = await connect(t);
  subscriber.on('message', (topic, payload) => received.set(topic, [...(received.get(topic) ?? []), payload.toString()]));
  await subscriber.subscribeAsync('north/#', { qos: 1 });

  const oibus = new OIBusClient(t);
  const north = await oibus.createNorth('MQTT North', { type: 'mqtt', settings: CONNECTION }, { type: 'oibus-api' }, 'file-to-mqtt', {
    input: { fileType: 'json', rowIteratorPath: '$.rows[*]' },
    topicField: 'topic',
    payloadType: 'value',
    valueField: 'value',
    valueProcess: []
  });
  // Right away: the North connector may still be connecting to the broker
  const rows = Array.from({ length: 200 }, (_, index) => ({ topic: `north/${index}`, value: `value ${index} 水` }));
  await oibus.request('POST', `/api/content/content?northId=${north.id}&dataSourceId=integration`, { rows });

  await waitFor(
    () => received.size >= rows.length || null,
    () => `${rows.length} topics published, ${received.size} were`
  );
  assert.deepStrictEqual(Object.fromEntries(received), Object.fromEntries(rows.map(({ topic, value }) => [topic, [value]])));
});
