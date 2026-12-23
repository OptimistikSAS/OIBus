import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { it, type TestContext } from 'node:test';

import pg from 'pg';

import type { NorthPostgreSQLSettings } from '../shared/model/connector/north-settings.model';
import type {
  TransformerFileToSqlSettings,
  TransformerRecordListToSqlSettings
} from '../shared/model/connector/transformer-settings.model';

import OIBusClient, { southItem } from './harness/oibus-client';
import { POSTGRESQL } from './harness/servers';
import { waitFor } from './harness/wait';

const CONNECTION_SETTINGS = {
  host: POSTGRESQL.host,
  port: POSTGRESQL.port,
  sslMode: false,
  certificateValidation: 'standard',
  trustedCertificateId: null,
  database: POSTGRESQL.database,
  connectionTimeout: 5000,
  username: POSTGRESQL.username,
  password: POSTGRESQL.password,
  idleTimeout: 30_000
} as const;
const NORTH_SETTINGS: NorthPostgreSQLSettings = { connectionSettings: CONNECTION_SETTINGS, requestTimeout: 1000 };

const connect = async (t: TestContext) => {
  const client = new pg.Client({ ...POSTGRESQL, user: POSTGRESQL.username });
  await client.connect();
  t.after(() => client.end());
  return client;
};

const column = (name: string, field: string, isKey = false) => ({ column: name, field, isKey, fieldProcess: [] });

/** Creates a North writing in a table the JSON rows pushed through the API, and returns how to push them */
const createNorth = async (oibus: OIBusClient, table: string, mapping: Pick<TransformerFileToSqlSettings, 'writeMode' | 'columns'>) => {
  const options: TransformerFileToSqlSettings = { input: { fileType: 'json', rowIteratorPath: '$.rows[*]' }, table, ...mapping };
  const north = await oibus.createNorth(
    `PostgreSQL ${table}`,
    { type: 'postgresql', settings: NORTH_SETTINGS },
    { type: 'oibus-api' },
    'file-to-sql',
    options
  );
  return (rows: Array<object>) => oibus.request('POST', `/api/content/content?northId=${north.id}&dataSourceId=integration`, { rows });
};

/** The rows of a table, once there are `count` of them */
const waitForRows = async (client: pg.Client, query: string, count: number) => {
  let rows: Array<Record<string, unknown>> = [];
  return await waitFor(
    async () => {
      ({ rows } = await client.query(query));
      return rows.length >= count ? rows : null;
    },
    () => `${count} rows written, ${rows.length} were`
  );
};

it('should insert or update rows of a PostgreSQL table, of any type, and give the same ones when sent twice', async t => {
  const client = await connect(t);
  await client.query('CREATE SCHEMA IF NOT EXISTS north');
  await client.query('DROP TABLE IF EXISTS north."Typed rows"');
  await client.query(`CREATE TABLE north."Typed rows" (
    id integer, "Time" timestamptz, local timestamp, day date, value double precision, exact numeric, label text, state boolean, details jsonb,
    PRIMARY KEY (id, "Time"))`);
  const oibus = new OIBusClient(t);
  const push = await createNorth(oibus, 'north.Typed rows', {
    writeMode: 'upsert',
    columns: [
      column('id', 'id', true),
      { ...column('Time', 'time', true), fieldProcess: [{ type: 'datetime', inputType: 'unix-epoch-ms', outputType: 'iso-string' }] },
      {
        ...column('local', 'time'),
        fieldProcess: [
          {
            type: 'datetime',
            inputType: 'unix-epoch-ms',
            outputType: 'string',
            outputTimezone: 'Europe/Paris',
            outputFormat: 'yyyy-MM-dd HH:mm:ss.SSS'
          }
        ]
      },
      column('day', 'day'),
      column('value', 'value'),
      column('exact', 'value'),
      column('label', 'label'),
      column('state', 'state'),
      column('details', 'details')
    ]
  });

  const time = Date.UTC(2025, 6, 1, 10, 0, 0, 123);
  const full = { id: 1, time, day: '2025-07-01', value: 1.5, label: `l'été "水"\0\0`, state: true, details: { a: [1, null] } };
  // More rows than a statement takes, the first ones being empty: the type of a column does not depend on its first values
  const others = Array.from({ length: 2500 }, (_, index) => ({ id: index + 2, time, value: index % 2 ? index : null }));
  const rows = [{ id: 1, time, label: 'replaced' }, ...others, full, { value: 3, label: 'without key' }];
  await push(rows);
  const select = `SELECT id, "Time", local::text, day::text, value, exact, label, state, details FROM north."Typed rows" ORDER BY id`;
  const written = await waitForRows(client, select, 2501);
  assert.deepStrictEqual(written[0], {
    id: 1,
    Time: new Date(time),
    local: '2025-07-01 12:00:00.123',
    day: '2025-07-01',
    value: 1.5,
    exact: '1.5',
    // Without the NUL characters, which PostgreSQL can't store
    label: `l'été "水"`,
    state: true,
    details: full.details
  });
  const empty = { day: null, value: null, exact: null, label: null, state: null, details: null };
  assert.deepStrictEqual(written[1], { id: 2, Time: new Date(time), local: '2025-07-01 12:00:00.123', ...empty });
  assert.strictEqual(written.length, 2501);

  await push([...rows, { id: 2, time, label: 'updated' }]);
  await waitForRows(client, `SELECT id FROM north."Typed rows" WHERE label = 'updated'`, 1);
  const updated = await waitForRows(client, select, 2501);
  assert.deepStrictEqual(
    updated,
    written.map(row => (row.id === 2 ? { ...row, label: 'updated' } : row))
  );
});

it('should keep the last row of a key written differently, but the same once converted by PostgreSQL', async t => {
  const client = await connect(t);
  await client.query('DROP TABLE IF EXISTS north_daily');
  await client.query('CREATE TABLE north_daily (id integer, day date, value integer, PRIMARY KEY (id, day))');
  const oibus = new OIBusClient(t);
  const push = await createNorth(oibus, 'north_daily', {
    writeMode: 'upsert',
    columns: [column('id', 'id', true), column('day', 'time', true), column('value', 'value')]
  });
  await push([
    { id: 1, time: '2025-07-01T10:00:00.000Z', value: 1 },
    { id: 1, time: '2025-07-01T11:00:00.000Z', value: 2 },
    { id: 1, time: '2025-07-01T10:00:00.000Z', value: 3 },
    { id: 2, time: '2025-07-01T10:00:00.000Z', value: 4 }
  ]);
  assert.deepStrictEqual(await waitForRows(client, 'SELECT id, day::text, value FROM north_daily ORDER BY id', 2), [
    { id: 1, day: '2025-07-01', value: 3 },
    { id: 2, day: '2025-07-01', value: 4 }
  ]);
});

it('should write all the rows of a content or none, and go on with the next one', async t => {
  const client = await connect(t);
  await client.query('DROP TABLE IF EXISTS north_atomic');
  await client.query('CREATE TABLE north_atomic (id integer PRIMARY KEY, value integer NOT NULL)');
  const oibus = new OIBusClient(t);
  const push = await createNorth(oibus, 'north_atomic', { writeMode: 'insert', columns: [column('id', 'id'), column('value', 'value')] });
  await push([{ id: 1, value: 1 }, { id: 2 }]);
  // Moved to the error folder after its retries, then the next content is sent
  await push([{ id: 3, value: 3 }]);
  assert.deepStrictEqual(await waitForRows(client, 'SELECT id, value FROM north_atomic', 1), [{ id: 3, value: 3 }]);
});

it('should keep the rows until the PostgreSQL server can write them', async t => {
  const client = await connect(t);
  await client.query('DROP TABLE IF EXISTS north_unavailable');
  await client.query('CREATE TABLE north_unavailable (id integer)');
  const oibus = new OIBusClient(t);
  const push = await createNorth(oibus, 'north_unavailable', { writeMode: 'insert', columns: [column('id', 'id')] });
  await push([{ id: 1 }]);
  await waitForRows(client, 'SELECT id FROM north_unavailable', 1);

  // The connection of the North is lost
  await client.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query = 'COMMIT' AND state = 'idle' AND pid <> pg_backend_pid()`
  );
  // Then the table can't be written, for longer than the single retry of a refused content
  await client.query('BEGIN');
  await client.query('LOCK TABLE north_unavailable IN SHARE MODE');
  await push([{ id: 2 }]);
  await sleep(6000);
  // The server gives up too: one statement waits at most, not one per retry
  const waiting = await client.query(
    `SELECT pid FROM pg_stat_activity WHERE query LIKE 'INSERT INTO "north_unavailable"%' AND state = 'active'`
  );
  assert.ok(waiting.rows.length <= 1, `${waiting.rows.length} statements are waiting`);
  await client.query('COMMIT');
  await waitForRows(client, 'SELECT id FROM north_unavailable', 2);

  // A statement given up while it was waiting for the lock must not be written too
  await sleep(1500);
  assert.deepStrictEqual((await client.query('SELECT id FROM north_unavailable ORDER BY id')).rows, [{ id: 1 }, { id: 2 }]);
});

it('should write in a PostgreSQL table the records of a South connector', async t => {
  const client = await connect(t);
  await client.query('DROP TABLE IF EXISTS north_source, north_target');
  await client.query('CREATE TABLE north_source (id integer, value double precision, measured_at timestamptz)');
  await client.query('CREATE TABLE north_target (reference text PRIMARY KEY, value double precision, measured_at timestamptz)');
  await client.query(`INSERT INTO north_source SELECT i, i * 1.5, now() - interval '1 minute' + i * interval '1 millisecond'
    FROM generate_series(1, 500) i`);

  const oibus = new OIBusClient(t);
  const south = await oibus.createSouth('PostgreSQL source', {
    type: 'postgresql',
    settings: { connectionSettings: CONNECTION_SETTINGS, maxParallelRun: 1 },
    items: [
      southItem('source', {
        query: 'SELECT id, value, measured_at FROM north_source WHERE measured_at > @StartTime AND measured_at <= @EndTime ORDER BY id',
        requestTimeout: 5000,
        trackingInstant: { trackInstant: true, fieldName: 'measured_at', dateTimeInput: { type: 'timestamptz' } }
      })
    ]
  });
  const options: TransformerRecordListToSqlSettings = {
    table: 'north_target',
    writeMode: 'upsert',
    columns: [
      { ...column('reference', 'id', true), fieldProcess: [{ type: 'convert', to: 'string' }] },
      column('value', 'value'),
      column('measured_at', 'measured_at')
    ]
  };
  await oibus.createNorth(
    'PostgreSQL target',
    { type: 'postgresql', settings: NORTH_SETTINGS },
    { type: 'south', southId: south.id, items: [] },
    'record-list-to-sql',
    options
  );
  await oibus.startSouth(south);

  const source = `SELECT id::text AS reference, value, date_trunc('milliseconds', measured_at) AS measured_at FROM north_source ORDER BY id`;
  const target = await waitForRows(client, 'SELECT * FROM north_target ORDER BY reference::integer', 500);
  assert.deepStrictEqual(target, (await client.query(source)).rows);
});
