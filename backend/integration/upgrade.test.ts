import assert from 'node:assert/strict';
import { createPrivateKey, randomBytes, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { it, type TestContext } from 'node:test';

import { client as modbus } from 'jsmodbus';
import mqtt from 'mqtt';
import papa from 'papaparse';
import pg from 'pg';

import type { CertificateDTO } from '../shared/model/api/certificate.model';
import type { EngineSettingsDTO } from '../shared/model/api/engine.model';
import type { NorthConnectorDTO } from '../shared/model/api/north-connector.model';
import type { ScanModeDTO } from '../shared/model/api/scan-mode.model';
import type { SouthConnectorDTO } from '../shared/model/api/south-connector.model';
import type { NorthConnectorMetrics } from '../shared/model/domain/engine.model';

import Api, { basicAuthorization } from './harness/api';
import FileOutput from './harness/file-output';
import Gate from './harness/gate';
import { COMMAND_VARIABLE, readVariable, RUN_FOLDER_VARIABLE, SUBSCRIPTION } from './harness/oibus-client';
import OIBusProcess, { ADMIN_USERNAME, findFreePort } from './harness/oibus-process';
import { installPreviousRelease, PREVIOUS_VERSION } from './harness/previous-release';
import { MODBUS, MQTT, OPCUA, POSTGRESQL } from './harness/servers';
import { waitFor } from './harness/wait';

/** The previous release may have to be downloaded, and OIBus starts twice */
const TIMEOUT = 5 * 60_000;

const TABLE = 'upgrade_measures';
/** Not the registers of the Modbus test, which runs at the same time */
const REGISTER = 10;
const REST_ACCOUNT = { username: 'rest', password: randomBytes(8).toString('hex') };
const VALUES_PREFIX = 'values-';

/** The rows of the table as OIBus writes them in its CSV files, which hold texts only */
type Row = Record<'id' | 'label' | 'value' | 'measured_at', string>;

const rows = (firstId: number, count: number): Array<Row> =>
  Array.from({ length: count }, (_, index) => ({
    id: String(firstId + index),
    label: index % 2 ? 'Température "été"' : "Pressure, l'eau; 水",
    value: String((firstId + index) * 1.5),
    measured_at: new Date(Date.now() - (count - index) * 10).toISOString().replace('T', ' ').replace('Z', '')
  }));

interface PointRecord {
  pointId: string;
  timestamp: string;
  value: string | number;
}

/** A content OIBus 3.9 left in the cache of a North connector: its metadata and its content are in two files */
interface CachedContent {
  name: string;
  type: string;
  content: Buffer;
}

const readPreviousCache = async (dataFolder: string, north: { id: string }): Promise<Array<CachedContent>> => {
  const folder = path.join(dataFolder, 'cache', `north-${north.id}`);
  return Promise.all(
    (await fs.readdir(path.join(folder, 'metadata'))).map(async id => {
      const metadata = JSON.parse(await fs.readFile(path.join(folder, 'metadata', id), 'utf8')) as {
        contentFile: string;
        contentType: string;
      };
      return { name: metadata.contentFile, type: metadata.contentType, content: await fs.readFile(path.join(folder, 'content', id)) };
    })
  );
};

/** The file of a multipart form which holds nothing else */
const parseForm = (body: Buffer): { name: string; content: Buffer } => {
  const headersEnd = body.indexOf('\r\n\r\n');
  const [, name] = /filename="([^"]*)"/.exec(body.subarray(0, headersEnd).toString('utf8'))!;
  return { name, content: body.subarray(headersEnd + 4, body.lastIndexOf('\r\n--')) };
};

/** The HTTP server the REST North connector sends its files to: it refuses them until it is made available */
const startFileServer = async (t: TestContext) => {
  const received: Array<{ name: string; content: Buffer; authorization: string | undefined }> = [];
  let available = false;
  const server = http.createServer(async (request, response) => {
    let body: Buffer;
    try {
      body = Buffer.concat(await request.toArray());
    } catch {
      // Interrupted by OIBus (its timeout, or its stop), which sends the file again
      return;
    }
    if (!available) {
      response.writeHead(503).end();
      return;
    }
    received.push({ ...parseForm(body), authorization: request.headers.authorization });
    response.writeHead(200).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`,
    received,
    makeAvailable: () => (available = true)
  };
};

/** What the items and the North connectors of 3.9 have in common: its API is not the one of the shared model */
const previousItem = (name: string, settings: object, scheduling: object) => ({
  id: null,
  enabled: true,
  name,
  settings,
  scanModeId: null,
  scanModeName: null,
  groupId: null,
  groupName: null,
  syncWithGroup: false,
  maxReadInterval: null,
  readDelay: null,
  startTimeOffset: null,
  endTimeOffset: null,
  recoveryStrategy: null,
  ...scheduling
});

const previousNorth = (name: string, type: string, scanMode: { id: string }, settings: object, transformers: Array<object> = []) => ({
  name,
  type,
  description: `${name} of ${PREVIOUS_VERSION}`,
  enabled: true,
  settings,
  caching: {
    trigger: { scanModeId: scanMode.id, scanModeName: null, numberOfElements: 1, numberOfFiles: 1 },
    throttling: { runMinDelay: 100, maxSize: 0, maxNumberOfElements: 0 },
    // Never given up: what cannot be sent stays in the cache
    error: { retryInterval: 500, retryCount: 10_000, retentionDuration: 0 },
    archive: { enabled: false, retentionDuration: 0 }
  },
  transformers
});

it(
  `should upgrade an OIBus ${PREVIOUS_VERSION}: its configuration, its secrets and the contents of its caches`,
  { timeout: TIMEOUT },
  async t => {
    const runFolder = readVariable(RUN_FOLDER_VARIABLE);
    const folder = path.join(runFolder, 'upgrade');
    const dataFolder = path.join(folder, 'data');
    await fs.mkdir(dataFolder, { recursive: true });
    const previousCommand = await installPreviousRelease();

    // The sources
    const database = new pg.Client({ ...POSTGRESQL, user: POSTGRESQL.username });
    await database.connect();
    t.after(() => database.end());
    await database.query(`DROP TABLE IF EXISTS ${TABLE}`);
    await database.query(`CREATE TABLE ${TABLE} (id integer PRIMARY KEY, label text, value double precision, measured_at timestamptz)`);
    // The rows have their instants in UTC, without saying it
    const insert = (added: Array<Row>) =>
      database.query(`INSERT INTO ${TABLE} SELECT * FROM jsonb_populate_recordset(NULL::${TABLE}, $1)`, [
        JSON.stringify(added.map(row => ({ ...row, measured_at: `${row.measured_at}Z` })))
      ]);
    const rowsBefore = rows(1, 100);
    await insert(rowsBefore);
    const socket = net.connect(MODBUS.port, MODBUS.host);
    t.after(() => socket.destroy());
    const device = new modbus.TCP(socket, 1);
    await once(socket, 'connect');
    await device.writeSingleRegister(REGISTER, 1000);

    // The targets, none of which can be reached before the upgrade
    const fileServer = await startFileServer(t);
    const { hostname, port: brokerPort } = new URL(MQTT.url);
    const broker = await Gate.before({ host: hostname, port: Number(brokerPort) });
    t.after(() => broker.close());
    const valuesFolder = path.join(folder, 'values');
    const values = new FileOutput(valuesFolder);
    const published = new Map<string, string>();
    const subscriber = await mqtt.connectAsync(MQTT.url, { username: MQTT.username, password: MQTT.password });
    t.after(() => subscriber.endAsync());
    subscriber.on('message', (topic, payload) => published.set(topic, payload.toString()));
    await subscriber.subscribeAsync('upgrade/#', { qos: 1 });

    // The previous version, configured as its users did
    const port = await findFreePort();
    const password = randomBytes(16).toString('hex');
    const previousOIBus = await OIBusProcess.start(previousCommand, dataFolder, port, path.join(runFolder, 'upgrade-previous.log'), {
      ENGINE_NAME: 'Upgraded OIBus',
      ADMIN_USERNAME,
      ADMIN_PASSWORD: password,
      DEFAULT_PORT: String(port)
    });
    t.after(() => previousOIBus.kill());
    const previous = new Api(previousOIBus.url, basicAuthorization(ADMIN_USERNAME, password));
    const { version: previousVersion } = await previous.request<EngineSettingsDTO>('GET', '/api/engine');
    assert.strictEqual(previousVersion, PREVIOUS_VERSION);

    await previous.request('POST', '/api/ip-filters', { address: '192.168.1.*', description: 'Workshop' });
    const certificateBefore = await previous.request<CertificateDTO>('POST', '/api/certificates', {
      name: 'Upgraded certificate',
      description: '',
      regenerateCertificate: true,
      options: {
        commonName: 'oibus',
        countryName: 'FR',
        stateOrProvinceName: 'Savoie',
        localityName: 'Chambery',
        organizationName: 'OIBus',
        keySize: 2048,
        daysBeforeExpiry: 30
      }
    });
    const scanMode = await previous.request<ScanModeDTO>('POST', '/api/scan-modes', {
      name: 'Upgraded scan mode',
      description: 'Every second',
      cron: '* * * * * *'
    });
    const transformers = await previous.request<Array<{ id: string; functionName?: string }>>('GET', '/api/transformers/list');

    // Without transformer, these two North connectors receive the files of every South connector, and the second one the values
    const restNorth = await previous.request<NorthConnectorDTO>(
      'POST',
      '/api/north',
      previousNorth('REST', 'rest', scanMode, {
        host: fileServer.url,
        acceptUnauthorized: false,
        method: 'POST',
        endpoint: '/files',
        timeout: 5,
        sendAs: 'file',
        successCode: 200,
        authentication: { type: 'basic', ...REST_ACCOUNT },
        proxy: { useProxy: false },
        queryParams: [],
        headers: [],
        test: { testMethod: 'GET', testEndpoint: '/', body: null, testSuccessCode: 200 }
      })
    );
    const fileWriterNorth = await previous.request<NorthConnectorDTO>(
      'POST',
      '/api/north',
      previousNorth('Values', 'file-writer', scanMode, { outputFolder: valuesFolder, prefix: VALUES_PREFIX, suffix: null })
    );
    const mqttNorth = await previous.request<NorthConnectorDTO>(
      'POST',
      '/api/north',
      previousNorth(
        'MQTT',
        'mqtt',
        scanMode,
        {
          url: `mqtt://127.0.0.1:${broker.port}`,
          qos: '1',
          persistent: false,
          authentication: { type: 'basic', username: MQTT.username, password: MQTT.password },
          rejectUnauthorized: true,
          reconnectPeriod: 500,
          connectTimeout: 5000
        },
        [
          {
            id: '',
            source: { type: 'oibus-api', dataSourceId: 'upgrade' },
            transformerId: transformers.find(({ functionName }) => functionName === 'csv-to-mqtt')!.id,
            options: { delimiter: 'SEMI_COLON', hasHeader: true, topicColumn: 'topic', payloadType: 'string', valueColumn: 'value' }
          }
        ]
      )
    );

    const createSouth = (name: string, type: string, settings: object, items: Array<object>) =>
      previous.request<SouthConnectorDTO>('POST', '/api/south', {
        name,
        type,
        description: `${name} of ${PREVIOUS_VERSION}`,
        enabled: true,
        settings,
        items,
        groups: []
      });
    const everySecond = { scanModeId: scanMode.id };
    const query = `SELECT id, label, value, measured_at FROM ${TABLE} WHERE measured_at > @StartTime AND measured_at <= @EndTime ORDER BY id`;
    const postgresqlSouth = await createSouth(
      'PostgreSQL',
      'postgresql',
      {
        host: POSTGRESQL.host,
        port: POSTGRESQL.port,
        sslMode: false,
        database: POSTGRESQL.database,
        connectionTimeout: 5000,
        requestTimeout: 5000,
        username: POSTGRESQL.username,
        password: POSTGRESQL.password
      },
      [
        previousItem(
          'measures',
          {
            query,
            dateTimeFields: [{ fieldName: 'measured_at', useAsReference: true, type: 'timestamptz' }],
            serialization: {
              type: 'csv',
              filename: '@ItemName-@CurrentDate.csv',
              delimiter: 'SEMI_COLON',
              compression: false,
              outputTimestampFormat: 'yyyy-MM-dd HH:mm:ss.SSS',
              outputTimezone: 'UTC'
            }
          },
          everySecond
        )
      ]
    );
    const registerSettings = {
      address: String(REGISTER),
      modbusType: 'holding-register',
      data: { dataType: 'uint16', multiplierCoefficient: 0.5 }
    };
    const modbusSouth = await createSouth(
      'Modbus',
      'modbus',
      {
        host: MODBUS.host,
        port: MODBUS.port,
        connectTimeout: 5000,
        networkTimeout: 5000,
        retryInterval: 1000,
        slaveId: 1,
        addressOffset: 'modbus',
        endianness: 'big-endian',
        swapBytesInWords: false,
        swapWordsInDWords: false,
        batchQuery: false
      },
      [previousItem('disabled register', registerSettings, { ...everySecond, enabled: false })]
    );
    // 3.9 only creates a group in an existing connector
    const group = await previous.request<{ id: string }>('POST', `/api/south/${modbusSouth.id}/groups`, {
      id: null,
      standardSettings: { name: 'registers', scanModeId: scanMode.id },
      historySettings: { startTimeOffset: null, endTimeOffset: null, maxReadInterval: null, readDelay: null, recoveryStrategy: null }
    });
    await previous.request(
      'POST',
      `/api/south/${modbusSouth.id}/items`,
      previousItem('register', registerSettings, { groupId: group.id, syncWithGroup: true })
    );
    const opcuaSouth = await createSouth(
      'OPC UA',
      'opcua',
      {
        url: OPCUA.url,
        keepSessionAlive: true,
        readTimeout: 5000,
        retryInterval: 1000,
        maxNumberOfMessages: 1000,
        flushMessageTimeout: 200,
        securityMode: 'none',
        maxParallelRun: 1,
        authentication: { type: 'basic', username: OPCUA.username, password: OPCUA.password }
      },
      [
        previousItem('temperature', { nodeId: 'ns=3;i=1', mode: 'da', timestampOrigin: 'oibus' }, everySecond),
        previousItem('running', { nodeId: 'ns=3;i=3', mode: 'da', timestampOrigin: 'oibus' }, { scanModeName: SUBSCRIPTION })
      ]
    );

    // Contents pushed through the API: files as they are, and messages to publish
    const push = async (api: Api, north: { id: string }, name: string, content: Buffer) => {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(content)]), name);
      await api.request('POST', `/api/content/file?northId=${north.id}&dataSourceId=upgrade`, form);
    };
    const messages = (first: number) =>
      Array.from({ length: 20 }, (_, index) => ({ topic: `upgrade/${first + index}`, value: `value ${first + index} 水` }));
    const toCsv = (messagesToPush: Array<object>) => Buffer.from(papa.unparse(messagesToPush, { delimiter: ';' }));
    const pushedFiles = [randomBytes(1024), randomBytes(2 * 1024 * 1024)];
    for (const [index, content] of pushedFiles.entries()) {
      await push(previous, restNorth, `pushed-${index}.bin`, content);
    }
    const messagesBefore = [0, 20, 40, 60, 80].map(messages);
    for (const batch of messagesBefore) {
      await push(previous, mqttNorth, 'messages.csv', toCsv(batch));
    }

    const parseRecords = (contents: Array<Buffer>) =>
      contents.flatMap(content => JSON.parse(content.toString('utf8')) as Array<PointRecord>);
    await waitFor(
      async () => {
        const [files, records] = await Promise.all([
          readPreviousCache(dataFolder, restNorth),
          readPreviousCache(dataFolder, fileWriterNorth)
        ]);
        const pointIds = new Set(
          parseRecords(records.filter(({ type }) => type === 'time-values').map(({ content }) => content)).map(({ pointId }) => pointId)
        );
        return (
          (files.some(({ name }) => name.endsWith('.csv')) && ['register', 'temperature', 'running'].every(name => pointIds.has(name))) ||
          null
        );
      },
      () => `data of the three South connectors in the caches of ${dataFolder}`
    );
    assert.strictEqual(await previousOIBus.stop('SIGINT'), null);
    const [restCache, fileWriterCache, mqttCache] = await Promise.all(
      [restNorth, fileWriterNorth, mqttNorth].map(north => readPreviousCache(dataFolder, north))
    );
    assert.ok(mqttCache.length > 0, 'nothing was left in the cache of the MQTT North connector');
    assert.deepStrictEqual([fileServer.received.length, published.size], [0, 0]);

    // What happens while OIBus is upgraded
    const rowsAfter = rows(101, 10);
    await insert(rowsAfter);
    await device.writeSingleRegister(REGISTER, 3000);

    const upgradedAt = new Date().toISOString();
    const oibus = await OIBusProcess.start(
      JSON.parse(readVariable(COMMAND_VARIABLE)) as Array<string>,
      dataFolder,
      port,
      path.join(runFolder, 'upgrade.log')
    );
    t.after(() => oibus.kill());
    // The account of the previous version signs in
    const token = await oibus.createToken(password, ['read:config', 'read:metrics', 'write:certificates', 'push:content']);
    const api = new Api(oibus.url, `Bearer ${token}`);

    await t.test('keeps the configuration', async () => {
      const [engine, scanModes, souths, norths] = await Promise.all([
        api.request<EngineSettingsDTO>('GET', '/api/engine'),
        api.request<Array<ScanModeDTO>>('GET', '/api/scan-modes'),
        Promise.all([postgresqlSouth, modbusSouth, opcuaSouth].map(({ id }) => api.request<SouthConnectorDTO>('GET', `/api/south/${id}`))),
        Promise.all([restNorth, fileWriterNorth, mqttNorth].map(({ id }) => api.request<NorthConnectorDTO>('GET', `/api/north/${id}`)))
      ]);
      assert.strictEqual(engine.general.name, 'Upgraded OIBus');
      assert.strictEqual(engine.webServer.port, port);
      assert.ok(engine.webServer.allowedAddresses.some(({ address }) => address === '192.168.1.0/24'));
      assert.partialDeepStrictEqual(
        scanModes.find(({ id }) => id === scanMode.id),
        { name: 'Upgraded scan mode', description: 'Every second', cron: '* * * * * *' }
      );

      const [postgresql, modbusConnector, opcua] = souths;
      for (const [before, after] of [
        [postgresqlSouth, postgresql],
        [modbusSouth, modbusConnector],
        [opcuaSouth, opcua],
        [restNorth, norths[0]],
        [fileWriterNorth, norths[1]],
        [mqttNorth, norths[2]]
      ]) {
        const { name, type, description, enabled } = before;
        assert.partialDeepStrictEqual(after, { name, type, description, enabled });
      }
      const itemsOf = ({ items }: SouthConnectorDTO) =>
        Object.fromEntries(
          items.map(item => [
            item.name,
            { enabled: item.enabled, scanMode: item.scanMode?.name ?? null, group: item.group?.standardSettings.name ?? null }
          ])
        );
      assert.deepStrictEqual(itemsOf(postgresql), { measures: { enabled: true, scanMode: scanMode.name, group: null } });
      assert.partialDeepStrictEqual(postgresql.items[0].settings, { query });
      assert.partialDeepStrictEqual(itemsOf(modbusConnector), {
        register: { enabled: true, group: 'registers' },
        'disabled register': { enabled: false, scanMode: scanMode.name, group: null }
      });
      assert.partialDeepStrictEqual(modbusConnector.items[0].settings, registerSettings);
      assert.strictEqual(modbusConnector.groups[0].standardSettings.scanMode.id, scanMode.id);
      assert.deepStrictEqual(itemsOf(opcua), {
        temperature: { enabled: true, scanMode: scanMode.name, group: null },
        running: { enabled: true, scanMode: SUBSCRIPTION, group: null }
      });
    });

    await t.test('keeps the certificates, with their private key', async () => {
      const { certificate } = await api.request<CertificateDTO>('GET', `/api/certificates/${certificateBefore.id}`);
      assert.strictEqual(certificate, certificateBefore.certificate);
      const passphrase = randomBytes(8).toString('hex');
      const key = await api.requestText('POST', `/api/certificates/${certificateBefore.id}/export/private-key`, { passphrase });
      assert.ok(new X509Certificate(certificate).checkPrivateKey(createPrivateKey({ key, passphrase })));
    });

    // The secrets of the connectors are checked from here: the data only goes through with them
    const messagesAfter = messages(100);
    await push(api, mqttNorth, 'messages.csv', toCsv(messagesAfter));
    await fs.mkdir(valuesFolder);
    fileServer.makeAvailable();
    broker.open();

    await t.test('sends the files left in the cache once, and only the rows added since', async () => {
      const parse = (content: Buffer) => papa.parse<Row>(content.toString('utf8'), { header: true, delimiter: ';' }).data;
      const receivedRows = () => fileServer.received.filter(({ name }) => name.endsWith('.csv')).flatMap(({ content }) => parse(content));
      const expected = [...rowsBefore, ...rowsAfter];
      await waitFor(
        () =>
          (receivedRows().length >= expected.length &&
            restCache.every(({ name }) => fileServer.received.some(file => file.name === name))) ||
          null,
        () =>
          `${expected.length} rows and ${restCache.length} files, ${receivedRows().length} rows received in ${fileServer.received.length} files`
      );
      for (const cached of restCache) {
        const files = fileServer.received.filter(({ name }) => name === cached.name);
        assert.strictEqual(files.length, 1, `${cached.name} received ${files.length} times`);
        assert.ok(files[0].content.equals(cached.content), `${cached.name} received with another content`);
      }
      assert.ok(pushedFiles.every(content => fileServer.received.some(file => file.content.equals(content))));
      assert.deepStrictEqual(
        receivedRows().sort((a, b) => Number(a.id) - Number(b.id)),
        expected
      );
      assert.deepStrictEqual(
        [...new Set(fileServer.received.map(({ authorization }) => authorization))],
        [basicAuthorization(REST_ACCOUNT.username, REST_ACCOUNT.password)]
      );
    });

    await t.test('sends the values left in the cache, and collects the new ones', async () => {
      const jsonFiles = async () => (await values.list()).filter(name => name.endsWith('.json'));
      const readRecords = async () => parseRecords(await Promise.all((await jsonFiles()).map(name => values.read(name))));
      let last: Array<PointRecord> = [];
      await waitFor(
        async () => {
          last = await readRecords();
          const names = await values.list();
          const collected = last.filter(({ timestamp }) => timestamp > upgradedAt);
          return (
            (fileWriterCache.every(({ name }) => names.includes(`${VALUES_PREFIX}${name}`)) &&
              collected.some(({ pointId, value }) => pointId === 'register' && Number(value) === 1500) &&
              ['temperature', 'running'].every(name => collected.some(({ pointId }) => pointId === name))) ||
            null
          );
        },
        () =>
          `the ${fileWriterCache.length} cached files and new values in ${valuesFolder}. The last values: ${JSON.stringify(last.slice(-5))}`
      );
      // The values cached by 3.9 had their value in a `data` object
      for (const { name, content, type } of fileWriterCache.filter(cached => cached.type === 'time-values')) {
        const records = (JSON.parse(content.toString('utf8')) as Array<{ pointId: string; timestamp: string; data: object }>).map(
          ({ data, ...record }) => ({ ...record, ...data })
        );
        assert.deepStrictEqual(JSON.parse((await values.read(`${VALUES_PREFIX}${name}`)).toString('utf8')), records, `${type} ${name}`);
      }
      assert.deepStrictEqual(
        (await values.list()).filter(name => !name.startsWith(VALUES_PREFIX)),
        []
      );
      assert.deepStrictEqual(
        last.filter(({ pointId }) => pointId === 'disabled register'),
        []
      );
    });

    await t.test('publishes the messages left in the cache, and the ones pushed since', async () => {
      const expected = [...messagesBefore.flat(), ...messagesAfter];
      await waitFor(
        () => published.size >= expected.length || null,
        () => `${expected.length} topics published, ${published.size} were`
      );
      assert.deepStrictEqual(Object.fromEntries(published), Object.fromEntries(expected.map(({ topic, value }) => [topic, value])));
    });

    await t.test('puts nothing in error', async () => {
      const norths = [restNorth, fileWriterNorth, mqttNorth];
      const metrics = await Promise.all(norths.map(({ id }) => api.request<NorthConnectorMetrics>('GET', `/api/north/${id}/metrics`)));
      assert.deepStrictEqual(Object.fromEntries(norths.map(({ name }, index) => [name, metrics[index].currentErrorSize])), {
        REST: 0,
        Values: 0,
        MQTT: 0
      });
    });

    assert.strictEqual(await oibus.stop(), null);
  }
);
