import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import Database from 'better-sqlite3';
import type { Knex } from 'knex';

import EncryptionService from '../../../../service/encryption.service';
import { buildSchemaBefore, createMigrationSchemaHarness } from '../../../../tests/utils/migration-test-utils';
import { down, up } from './v4.0.0_2';

const ENTITY_MIGRATIONS_ROOT = path.resolve(__dirname, '..', '..');
const AUDIT = { created_by: 'admin', updated_by: 'admin', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };

/** The caching settings of a north connector or a history query */
const CACHING = {
  caching_trigger_schedule: 'sm1',
  caching_trigger_number_of_elements: 1000,
  caching_trigger_number_of_files: 1,
  caching_throttling_cache_max_size: 0,
  caching_throttling_max_number_of_elements: 10000,
  caching_error_retry_interval: 1000,
  caching_error_retry_count: 3,
  caching_archive_enabled: 0,
  caching_archive_retention_duration: 72
};

const MANIFEST = {
  type: 'object',
  key: 'options',
  attributes: [
    { type: 'string', key: 'name' },
    { type: 'secret', key: 'token' },
    { type: 'secret', key: 'unused' },
    { type: 'object', key: 'account', attributes: [{ type: 'secret', key: 'password' }] },
    { type: 'array', key: 'keys', rootAttribute: { type: 'object', key: 'key', attributes: [{ type: 'secret', key: 'value' }] } },
    { type: 'proxy', key: 'proxy' }
  ]
};
const OPTIONS = {
  name: 'my name',
  token: 'my token',
  unused: '',
  account: { password: 'my password' },
  keys: [{ value: 'first' }, { value: '' }],
  proxy: { enabled: true, url: 'http://proxy', password: 'proxy password' }
};
const WITHOUT_SECRETS = {
  name: 'my name',
  token: '',
  unused: '',
  account: { password: '' },
  keys: [{ value: '' }, { value: '' }],
  proxy: { enabled: true, url: 'http://proxy', password: '' }
};

describe('Entity migration v4.0.0_2', () => {
  // a database file, next to which crypto.db holds the key the secrets are encrypted with
  const harness = createMigrationSchemaHarness({
    buildSchema: db => buildSchemaBefore(ENTITY_MIGRATIONS_ROOT, 'v4.0.0_2.ts', db),
    mode: 'file'
  });
  const securityKey = crypto.randomBytes(32);
  const encryptionService = new EncryptionService();
  let db: Knex;
  let cryptoDatabasePath: string;
  let warn: ReturnType<typeof mock.fn>;

  const optionsOf = async (table: string, id: string) => JSON.parse((await db(table).where('id', id).first('options')).options);
  const decrypted = (options: typeof OPTIONS) => ({
    ...options,
    token: encryptionService.decryptText(options.token),
    account: { password: encryptionService.decryptText(options.account.password) },
    keys: options.keys.map(({ value }) => ({ value: value && encryptionService.decryptText(value) })),
    proxy: { ...options.proxy, password: encryptionService.decryptText(options.proxy.password) }
  });
  const auditLog = (id: string, entityType: string, previousState: unknown, newState: unknown) => ({
    id,
    entity_type: entityType,
    entity_id: 'entity1',
    action: 'UPDATE',
    previous_state: previousState ? JSON.stringify(previousState) : null,
    new_state: newState ? JSON.stringify(newState) : null,
    user_id: 'admin',
    created_at: '2026-01-01T00:00:00Z'
  });

  before(async () => {
    await harness.before();
    encryptionService.init({ securityKey: securityKey.toString('base64'), tokenSecret: '' });
  });
  after(() => harness.after());

  beforeEach(async () => {
    await harness.beforeEach();
    db = harness.getDb();
    warn = mock.method(console, 'warn', () => undefined) as unknown as ReturnType<typeof mock.fn>;
    cryptoDatabasePath = path.join(path.dirname((db.client.config.connection as { filename: string }).filename), 'crypto.db');
    const cryptoDatabase = new Database(cryptoDatabasePath);
    cryptoDatabase.exec('CREATE TABLE crypto (id TEXT PRIMARY KEY, security_key TEXT, token_secret TEXT);');
    cryptoDatabase.prepare('INSERT INTO crypto VALUES (?, ?, ?);').run('engine1', securityKey.toString('base64'), '');
    cryptoDatabase.close();

    await db('engines').insert({
      id: 'engine1',
      name: 'OIBus',
      port: 2223,
      auth_token_duration: '7d',
      log_console_level: 'silent',
      log_file_level: 'silent',
      log_file_max_file_size: 50,
      log_file_number_of_files: 5,
      log_database_level: 'silent',
      log_loki_level: 'silent',
      log_loki_interval: 60,
      log_oia_level: 'silent',
      log_oia_interval: 10,
      proxy_enabled: 0,
      proxy_port: 9000,
      oibus_version: '4.0.0-beta-0',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z'
    });
    await db('scan_modes').insert({ id: 'sm1', name: 'Every minute', description: '', cron: '0 * * * * *', ...AUDIT });
    const transformer = (id: string, manifest: object) => ({
      id,
      type: 'custom',
      name: id,
      description: '',
      input_type: 'file',
      output_type: 'file',
      custom_code: '',
      custom_manifest: JSON.stringify(manifest),
      ...AUDIT
    });
    await db('transformers').insert([transformer('with-secrets', MANIFEST), transformer('without-secret', { type: 'object' })]);
    await db('north_connectors').insert({
      id: 'north1',
      name: 'north',
      type: 'console',
      description: '',
      enabled: 1,
      settings: '{}',
      ...CACHING,
      ...AUDIT
    });
    await db('history_queries').insert({
      id: 'history1',
      name: 'history',
      description: '',
      status: 'PENDING',
      start_time: '2026-01-01T00:00:00Z',
      end_time: '2026-01-02T00:00:00Z',
      south_type: 'opcua',
      north_type: 'console',
      south_settings: '{}',
      north_settings: '{}',
      ...CACHING,
      ...AUDIT
    });
    const options = JSON.stringify(OPTIONS);
    await db('north_transformers').insert([
      { id: 'north-link', north_id: 'north1', transformer_id: 'with-secrets', options, source_type: 'oibus-api' },
      { id: 'other-link', north_id: 'north1', transformer_id: 'without-secret', options, source_type: 'oibus-api' }
    ]);
    await db('history_query_transformers').insert({ id: 'history-link', history_id: 'history1', transformer_id: 'with-secrets', options });
  });

  afterEach(async () => {
    mock.restoreAll();
    await fs.rm(cryptoDatabasePath, { force: true });
    await harness.afterEach();
  });

  it('encrypts the secret options of the custom transformers', async () => {
    await up(db);

    for (const [table, id] of [
      ['north_transformers', 'north-link'],
      ['history_query_transformers', 'history-link']
    ]) {
      const options = await optionsOf(table, id);
      assert.notStrictEqual(options.token, OPTIONS.token);
      assert.deepStrictEqual(decrypted(options), OPTIONS);
    }
    assert.deepStrictEqual(await optionsOf('north_transformers', 'other-link'), OPTIONS);
    assert.strictEqual(warn.mock.calls.length, 0);
  });

  it('empties the secret options when there is no key to encrypt them with', async () => {
    await fs.rm(cryptoDatabasePath);

    await up(db);

    assert.deepStrictEqual(await optionsOf('north_transformers', 'north-link'), WITHOUT_SECRETS);
    assert.deepStrictEqual(await optionsOf('history_query_transformers', 'history-link'), WITHOUT_SECRETS);
    assert.deepStrictEqual(await optionsOf('north_transformers', 'other-link'), OPTIONS);
    assert.match(warn.mock.calls[0].arguments[0] as string, /secret options of the custom transformer "with-secrets"/);
  });

  it('removes the secret options from the audit log', async () => {
    const link = (options: object) => ({ transformer: { name: 'with-secrets', customManifest: MANIFEST }, options });
    const other = { transformer: { functionName: 'file-to-file' }, options: { token: 'not a secret' } };
    const unchanged = { transformer: { name: 'without-secret', customManifest: { type: 'object' } }, options: OPTIONS };
    await db('audit_logs').insert([
      auditLog('link', 'north_transformer', link(OPTIONS), link({ ...OPTIONS, token: 'another' })),
      auditLog('created-link', 'history_query_transformer', null, link(OPTIONS)),
      auditLog('north', 'north_connector', { name: 'north', transformers: [other, link(OPTIONS)] }, null),
      auditLog('history', 'history_query', null, { name: 'history', northTransformers: [link(OPTIONS)] }),
      auditLog('unchanged', 'north_transformer', null, unchanged)
    ]);

    await up(db);

    const states = Object.fromEntries(
      (await db('audit_logs').select('id', 'previous_state', 'new_state')).map(row => [
        row.id,
        [JSON.parse(row.previous_state), JSON.parse(row.new_state)]
      ])
    );
    assert.deepStrictEqual(states, {
      link: [link(WITHOUT_SECRETS), link(WITHOUT_SECRETS)],
      'created-link': [null, link(WITHOUT_SECRETS)],
      north: [{ name: 'north', transformers: [other, link(WITHOUT_SECRETS)] }, null],
      history: [null, { name: 'history', northTransformers: [link(WITHOUT_SECRETS)] }],
      unchanged: [null, unchanged]
    });
  });

  it('encrypts a secret option which is not a text as one', async () => {
    const options = { ...OPTIONS, token: 1234, account: { password: false } };
    await db('north_transformers')
      .where('id', 'north-link')
      .update({ options: JSON.stringify({ ...options, keys: null }) });

    await up(db);

    const saved = await optionsOf('north_transformers', 'north-link');
    assert.strictEqual(encryptionService.decryptText(saved.token), '1234');
    assert.strictEqual(encryptionService.decryptText(saved.account.password), 'false');
    assert.strictEqual(saved.keys, null);
  });

  it('removes the secret options from the commands already executed', async () => {
    const transformer = (transformerId: string, options: object) => ({ transformerId, options });
    const north = (options: object) => ({ name: 'north', transformers: [transformer('with-secrets', options)] });
    const custom = (options: object) => ({ command: { customManifest: MANIFEST }, testRequest: { inputData: 'data', options } });
    const command = (id: string, type: string, content: unknown, fields: object = {}) => ({
      id,
      type,
      status: 'COMPLETED',
      ack: 1,
      target_version: '4.0.0',
      command_content: content ? JSON.stringify(content) : null,
      ...fields
    });
    await db('commands').insert([
      command('north', 'create-north', north(OPTIONS)),
      command('errored', 'create-north', north(OPTIONS), { status: 'ERRORED' }),
      command('pending', 'create-north', north(OPTIONS), { status: 'RETRIEVED' }),
      command('other', 'create-north', { transformers: [transformer('without-secret', OPTIONS)] }),
      command('removed', 'create-north', { transformers: [transformer('removed', OPTIONS)] }),
      command('test', 'test-transformer', { inputData: 'data', options: OPTIONS }, { transformer_id: 'with-secrets' }),
      command('item', 'test-transformer', { testingSettings: { transformer: transformer('with-secrets', OPTIONS) } }),
      command('custom', 'test-custom-transformer', custom(OPTIONS)),
      command('without-content', 'restart-engine', null)
    ]);

    await up(db);

    const contents = Object.fromEntries(
      (await db('commands').select('id', 'command_content')).map(row => [row.id, JSON.parse(row.command_content)])
    );
    assert.deepStrictEqual(contents, {
      north: north(WITHOUT_SECRETS),
      errored: north(WITHOUT_SECRETS),
      pending: north(OPTIONS),
      other: { transformers: [transformer('without-secret', OPTIONS)] },
      removed: { transformers: [transformer('removed', {})] },
      test: { inputData: 'data', options: WITHOUT_SECRETS },
      item: { testingSettings: { transformer: transformer('with-secrets', WITHOUT_SECRETS) } },
      custom: custom(WITHOUT_SECRETS),
      'without-content': null
    });
  });

  it('keeps the secret options encrypted when rolled back', async () => {
    await up(db);
    await down(db);

    assert.deepStrictEqual(decrypted(await optionsOf('north_transformers', 'north-link')), OPTIONS);
  });
});
