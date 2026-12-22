import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';

import { AttributeIds, type ClientSession, DataType, OPCUACertificateManager, OPCUAClient, StatusCodes, UserTokenType } from 'node-opcua';

import type { SouthOPCUAItemSettings } from '../shared/model/connector/south-settings.model';

import OIBusClient, { southItem, SUBSCRIPTION } from './harness/oibus-client';
import { OPCUA } from './harness/servers';

/** The nodes of `servers/opcua-nodes.json` */
const TEMPERATURE = 'ns=3;i=1';
const COUNTER = 'ns=3;i=2';
const RUNNING = 'ns=3;i=3';

const read = (nodeId: string): SouthOPCUAItemSettings => ({ nodeId, mode: 'da', timestampOrigin: 'point' });

let lastWrite = 0;

const write = async (session: ClientSession, nodeId: string, dataType: DataType, value: number | boolean): Promise<void> => {
  // The server keeps the history by source timestamp, to the millisecond: each value has its own
  lastWrite = Math.max(Date.now(), lastWrite + 1);
  const status = await session.write({
    nodeId,
    attributeId: AttributeIds.Value,
    value: { value: { dataType, value }, sourceTimestamp: new Date(lastWrite) }
  });
  assert.strictEqual(status, StatusCodes.Good, `${nodeId} not written: ${status.toString()}`);
};

interface OPCUARecord {
  pointId: string;
  value: string | number | boolean;
}

it('should send the values of OPC UA nodes: read, subscribed to, and from their history', async t => {
  // The client certificate node-opcua generates: not in the folder of the user, shared with the other clients
  const rootFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-integration-opcua-'));
  t.after(() => fs.rm(rootFolder, { recursive: true, force: true }));
  const client = OPCUAClient.create({
    endpointMustExist: false,
    connectionStrategy: { maxRetry: 3 },
    clientCertificateManager: new OPCUACertificateManager({ rootFolder })
  });
  await client.connect(OPCUA.url);
  t.after(() => client.disconnect());
  const session = await client.createSession({ type: UserTokenType.UserName, userName: OPCUA.username, password: OPCUA.password });
  t.after(() => session.close());
  await write(session, TEMPERATURE, DataType.Double, 21.5);
  await write(session, RUNNING, DataType.Boolean, true);

  const oibus = new OIBusClient(t);
  const south = await oibus.createSouth('OPC UA', {
    type: 'opcua',
    settings: {
      url: OPCUA.url,
      keepSessionAlive: true,
      connectionTimeout: 5000,
      retryInterval: 1000,
      securityMode: 'none',
      maxParallelRun: 1,
      readTimeout: 5000,
      authentication: { type: 'basic', username: OPCUA.username, password: OPCUA.password },
      subscription: { publishingInterval: 100, maxKeepAliveCount: 10, numberOfMessageBeforeFlush: 1000, delayBetweenFlush: 200 }
    },
    items: [
      southItem('temperature', read(TEMPERATURE)),
      southItem('running', read(RUNNING), SUBSCRIPTION),
      southItem<SouthOPCUAItemSettings>('counter', { nodeId: COUNTER, mode: 'ha', haMode: { aggregate: 'raw', resampling: 'none' } })
    ]
  });
  const output = await oibus.writeToFiles(south, 'record-list');
  await oibus.startSouth(south);

  const valuesOf = (records: Array<OPCUARecord>, pointId: string) =>
    records.filter(record => record.pointId === pointId).map(({ value }) => Number(value));
  await output.waitForRecords<OPCUARecord>(
    'the first values',
    records => valuesOf(records, 'temperature').includes(21.5) && valuesOf(records, 'running').includes(1)
  );

  // Faster than OIBus reads: it must find every one of them in the history, in order. The history also holds the values of
  // the previous runs when the servers are kept: these ones are greater
  const firstCount = (Math.floor(Date.now() / 1000) % 1_000_000) * 1000;
  const counts = Array.from({ length: 50 }, (_, index) => firstCount + index);
  for (const count of counts) {
    await write(session, COUNTER, DataType.Int32, count);
  }
  await write(session, TEMPERATURE, DataType.Double, -3.25);
  await write(session, RUNNING, DataType.Boolean, false);
  const records = await output.waitForRecords<OPCUARecord>(
    'the values written since',
    received =>
      valuesOf(received, 'temperature').includes(-3.25) &&
      valuesOf(received, 'running').includes(0) &&
      valuesOf(received, 'counter').includes(counts.at(-1)!)
  );
  // The history is read from the last instant retrieved, included: the last value is sent again until there is another one
  const counted = new Set(valuesOf(records, 'counter').filter(value => value >= firstCount));
  assert.deepStrictEqual([...counted], counts);
});
