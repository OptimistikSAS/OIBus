import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { it } from 'node:test';

import pg from 'pg';

import OIBusClient, { southItem } from './harness/oibus-client';
import { POSTGRESQL } from './harness/servers';

const TABLE = 'measures';

interface Measure {
  id: number;
  label: string;
  value: number | null;
  measured_at: string;
}

/** Rows measured one second apart, the last one `age` seconds ago */
const measures = (firstId: number, count: number, age: number): Array<Measure> =>
  Array.from({ length: count }, (_, index) => ({
    id: firstId + index,
    label: index % 2 ? 'Température "été"' : "Pressure, l'eau; 水",
    value: index === 1 ? null : (firstId + index) * 1.5,
    measured_at: new Date(Date.now() - (age + count - 1 - index) * 1000).toISOString()
  }));

it('should send each row of a PostgreSQL table once, following the last instant retrieved', async t => {
  const client = new pg.Client({ ...POSTGRESQL, user: POSTGRESQL.username });
  await client.connect();
  t.after(() => client.end());
  const insert = (rows: Array<Measure>) =>
    client.query(`INSERT INTO ${TABLE} SELECT * FROM jsonb_populate_recordset(NULL::${TABLE}, $1)`, [JSON.stringify(rows)]);
  await client.query(`DROP TABLE IF EXISTS ${TABLE}`);
  await client.query(`CREATE TABLE ${TABLE} (id integer PRIMARY KEY, label text, value double precision, measured_at timestamptz)`);
  const alreadyThere = measures(1, 1000, 60);
  await insert(alreadyThere);

  const oibus = new OIBusClient(t);
  const south = await oibus.createSouth('PostgreSQL', {
    type: 'postgresql',
    settings: {
      connectionSettings: {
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
      },
      maxParallelRun: 1
    },
    items: [
      southItem('measures', {
        query: `SELECT id, label, value, measured_at FROM ${TABLE} WHERE measured_at > @StartTime AND measured_at <= @EndTime ORDER BY id`,
        requestTimeout: 5000,
        trackingInstant: { trackInstant: true, fieldName: 'measured_at', dateTimeInput: { type: 'timestamptz' } }
      })
    ]
  });
  const output = await oibus.writeToFiles(south, 'record-list');
  await oibus.startSouth(south);
  await output.waitForRecords('the rows already in the table', records => records.length >= alreadyThere.length);

  const added = measures(1001, 10, 0);
  await insert(added);
  await output.waitForRecords<Measure>('the rows added since', records => records.some(record => record.id === 1010));

  // One more query, which must find nothing: a row sent twice, or lost between two queries, shows here
  await sleep(1500);
  const records = (await output.readRecords<Measure>()).sort((a, b) => a.id - b.id);
  assert.deepStrictEqual(records, [...alreadyThere, ...added]);
});
