import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import type { Knex } from 'knex';

import { buildSchemaBefore, createMigrationFileCloneHarness } from '../../../../tests/utils/migration-test-utils';
import { down, up } from './v4.0.0_1';

const ENTITY_MIGRATIONS_ROOT = path.resolve(__dirname, '..', '..');
const AUDIT = { created_by: 'admin', updated_by: 'admin', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };

describe('Entity migration v4.0.0_1', () => {
  // File-based SQLite: the schema before this migration is built once, each test getting a copy of it
  const harness = createMigrationFileCloneHarness({ buildSchema: db => buildSchemaBefore(ENTITY_MIGRATIONS_ROOT, 'v4.0.0_1.ts', db) });
  let db: Knex;

  before(() => harness.before());
  after(() => harness.after());
  beforeEach(async () => {
    await harness.beforeEach();
    db = harness.getDb();

    await db('scan_modes').insert([
      { id: 'sm-item', name: 'Item scan mode', description: '', cron: '* * * * * *', ...AUDIT },
      { id: 'sm-group', name: 'Group scan mode', description: '', cron: '0 * * * * *', ...AUDIT }
    ]);
    await db('south_connectors').insert({
      id: 'south1',
      name: 'south',
      type: 'opcua',
      description: '',
      enabled: 1,
      settings: '{}',
      ...AUDIT
    });
    await db('south_item_groups').insert({
      id: 'group1',
      name: 'Group',
      south_id: 'south1',
      scan_mode_id: 'sm-group',
      max_read_interval: 3600,
      read_delay: 200,
      caching_strategy: 'onChange',
      ...AUDIT
    });
    const item = (id: string, syncWithGroup: number) => ({
      id,
      name: id,
      enabled: 1,
      connector_id: 'south1',
      scan_mode_id: 'sm-item',
      settings: '{}',
      sync_with_group: syncWithGroup,
      max_read_interval: 60,
      read_delay: 10,
      start_time_offset: -1000,
      end_time_offset: 0,
      recovery_strategy: 'newest',
      empty_interval_strategy: 'advance',
      caching_strategy: 'allValues',
      threshold_type: 'absolute',
      threshold: 2,
      ...AUDIT
    });
    await db('south_items').insert([item('synced', 1), item('not-synced', 0), item('no-group', 0)]);
    await db('group_items').insert([
      { group_id: 'group1', item_id: 'synced' },
      { group_id: 'group1', item_id: 'not-synced' }
    ]);
  });
  afterEach(() => harness.afterEach());

  const findItem = async (id: string) => db('south_items').where('id', id).first();

  it('keeps every item of a group in it, reading with its scan mode and settings, its own being emptied', async () => {
    await up(db);

    for (const id of ['synced', 'not-synced']) {
      const item = await findItem(id);
      assert.equal(item.scan_mode_id, 'sm-group');
      for (const column of [
        'max_read_interval',
        'read_delay',
        'start_time_offset',
        'end_time_offset',
        'recovery_strategy',
        'empty_interval_strategy',
        'caching_strategy',
        'threshold_type',
        'max_caching_interval'
      ]) {
        assert.equal(item[column], null, `${id}.${column}`);
      }
      // the same threshold as the group's: no longer overridden
      assert.equal(item.threshold, null);
      assert.equal('sync_with_group' in item, false);
    }
    assert.equal((await db('group_items').count({ count: '*' }).first())!.count, 2);
  });

  it('gives a group the caching settings most of its items have, its items overriding the threshold and range they differ in', async () => {
    await db('south_items').where('id', 'synced').update({ threshold: 5, range_low: 0, range_high: 100, max_caching_interval: 1000 });
    await db('south_items').insert({
      ...(await findItem('not-synced')),
      id: 'third',
      name: 'third',
      threshold_type: 'percentage',
      range_low: 0,
      max_caching_interval: 1000
    });
    await db('group_items').insert({ group_id: 'group1', item_id: 'third' });

    await up(db);

    const group = await db('south_item_groups').where('id', 'group1').first();
    assert.deepEqual(
      [group.caching_strategy, group.threshold_type, group.threshold, group.range_low, group.range_high, group.max_caching_interval],
      ['onChange', 'absolute', 2, 0, 100, 1000]
    );
    const overrides = async (id: string) => {
      const item = await findItem(id);
      return [item.threshold, item.range_low, item.range_high];
    };
    assert.deepEqual(await overrides('synced'), [5, null, null]);
    assert.deepEqual(await overrides('not-synced'), [null, null, null]);
    assert.deepEqual(await overrides('third'), [null, null, null]);
    const noGroup = await findItem('no-group');
    assert.deepEqual([noGroup.threshold_type, noGroup.threshold], ['absolute', 2]);
  });

  it('keeps the settings of an item without group', async () => {
    await up(db);

    const item = await findItem('no-group');
    assert.equal(item.scan_mode_id, 'sm-item');
    assert.equal(item.max_read_interval, 60);
    assert.equal(item.caching_strategy, 'allValues');
  });

  it('removes the flag from the mappings of the configuration workflows', async () => {
    const workflow = (id: string, mapping: Record<string, string>) => ({
      id,
      name: id,
      south_id: 'south1',
      discovery_scope: '{}',
      identity_key_fields: '[]',
      eligibility_filter: '[]',
      item_field_mapping: JSON.stringify(mapping),
      created_at: AUDIT.created_at,
      updated_at: AUDIT.updated_at
    });
    await db('configuration_workflows').insert([
      workflow('mapping-with-flag', { name: '{{name}}', groupId: 'group1', syncWithGroup: 'true' }),
      workflow('mapping-without-flag', { name: '{{name}}' })
    ]);

    await up(db);

    const mappings = await db('configuration_workflows').select('id', 'item_field_mapping').orderBy('id');
    assert.deepEqual(
      mappings.map(row => [row.id, JSON.parse(row.item_field_mapping)]),
      [
        ['mapping-with-flag', { name: '{{name}}', groupId: 'group1' }],
        ['mapping-without-flag', { name: '{{name}}' }]
      ]
    );
  });

  it('makes every item of a group sync with it again on down', async () => {
    await up(db);
    await down(db);

    assert.equal((await findItem('synced')).sync_with_group, 1);
    assert.equal((await findItem('not-synced')).sync_with_group, 1);
    assert.equal((await findItem('no-group')).sync_with_group, 0);
    assert.equal('threshold_type' in (await db('south_item_groups').where('id', 'group1').first()), false);
  });

  describe('OPC UA security policies', () => {
    const opcuaSettings = (securityPolicy: string | null) =>
      JSON.stringify({ url: 'opc.tcp://server:4840', securityMode: 'sign', securityPolicy });
    const CACHING = {
      caching_trigger_schedule: 'sm-item',
      caching_trigger_number_of_elements: 1000,
      caching_trigger_number_of_files: 1,
      caching_throttling_cache_max_size: 0,
      caching_throttling_max_number_of_elements: 10000,
      caching_error_retry_interval: 1000,
      caching_error_retry_count: 3,
      caching_archive_enabled: 0,
      caching_archive_retention_duration: 72
    };
    const settingsOf = async (table: string, id: string, column = 'settings') =>
      JSON.parse((await db(table).where('id', id).first())[column]);

    beforeEach(async () => {
      await db('south_connectors').insert([
        {
          id: 'south-basic128',
          name: 'basic128',
          type: 'opcua',
          description: '',
          enabled: 1,
          settings: opcuaSettings('basic128'),
          ...AUDIT
        },
        {
          id: 'south-pub-sub',
          name: 'pub-sub',
          type: 'opcua',
          description: '',
          enabled: 1,
          settings: opcuaSettings('pub-sub-aes-256-ctr'),
          ...AUDIT
        },
        {
          id: 'south-pss',
          name: 'pss',
          type: 'opcua',
          description: '',
          enabled: 1,
          settings: opcuaSettings('aes256-sha256-rsa-pss'),
          ...AUDIT
        },
        { id: 'south-mqtt', name: 'mqtt', type: 'mqtt', description: '', enabled: 1, settings: '{"securityPolicy":"basic128"}', ...AUDIT }
      ]);
      await db('north_connectors').insert([
        {
          id: 'north-basic192-rsa15',
          name: 'basic192-rsa15',
          type: 'opcua',
          description: '',
          enabled: 1,
          settings: opcuaSettings('basic192-rsa15'),
          ...CACHING,
          ...AUDIT
        },
        { id: 'north-none', name: 'none', type: 'opcua', description: '', enabled: 1, settings: opcuaSettings(null), ...CACHING, ...AUDIT }
      ]);
      await db('history_queries').insert({
        id: 'history1',
        name: 'history',
        description: '',
        status: 'PENDING',
        start_time: '2026-01-01T00:00:00.000Z',
        end_time: '2026-01-02T00:00:00.000Z',
        south_type: 'opcua',
        north_type: 'opcua',
        south_settings: opcuaSettings('basic256-rsa15'),
        north_settings: opcuaSettings('basic192'),
        ...CACHING,
        ...AUDIT
      });
    });

    it('switches the connectors and history queries using an unsupported policy to basic256-sha256', async () => {
      await up(db);

      assert.equal((await settingsOf('south_connectors', 'south-basic128')).securityPolicy, 'basic256-sha256');
      assert.equal((await settingsOf('south_connectors', 'south-pub-sub')).securityPolicy, 'basic256-sha256');
      assert.equal((await settingsOf('north_connectors', 'north-basic192-rsa15')).securityPolicy, 'basic256-sha256');
      assert.equal((await settingsOf('history_queries', 'history1', 'south_settings')).securityPolicy, 'basic256-sha256');
      assert.equal((await settingsOf('history_queries', 'history1', 'north_settings')).securityPolicy, 'basic256-sha256');
      assert.deepEqual(await settingsOf('south_connectors', 'south-basic128'), {
        url: 'opc.tcp://server:4840',
        securityMode: 'sign',
        securityPolicy: 'basic256-sha256'
      });
    });

    it('keeps the supported policies and the other connectors', async () => {
      await up(db);

      assert.equal((await settingsOf('south_connectors', 'south-pss')).securityPolicy, 'aes256-sha256-rsa-pss');
      assert.equal((await settingsOf('north_connectors', 'north-none')).securityPolicy, null);
      assert.equal((await settingsOf('south_connectors', 'south-mqtt')).securityPolicy, 'basic128');
    });
  });

  describe('MySQL TLS', () => {
    const settingsOf = async (table: string, id: string, column = 'settings') =>
      JSON.parse((await db(table).where('id', id).first())[column]);

    beforeEach(async () => {
      await db('south_connectors').insert([
        {
          id: 'south-mysql',
          name: 'mysql',
          type: 'mysql',
          description: '',
          enabled: 1,
          settings: JSON.stringify({ connectionSettings: { host: 'h', port: 3306 }, maxParallelRun: 1 }),
          ...AUDIT
        },
        {
          id: 'south-postgresql',
          name: 'postgresql',
          type: 'postgresql',
          description: '',
          enabled: 1,
          settings: JSON.stringify({ connectionSettings: { host: 'h', sslMode: true }, maxParallelRun: 1 }),
          ...AUDIT
        }
      ]);
      await db('history_queries').insert({
        id: 'history-mysql',
        name: 'history',
        description: '',
        status: 'PENDING',
        start_time: '2026-01-01T00:00:00.000Z',
        end_time: '2026-01-02T00:00:00.000Z',
        south_type: 'mysql',
        north_type: 'console',
        south_settings: JSON.stringify({ connectionSettings: { host: 'h' }, maxParallelRun: 1 }),
        north_settings: '{}',
        caching_trigger_schedule: 'sm-item',
        caching_trigger_number_of_elements: 1000,
        caching_trigger_number_of_files: 1,
        caching_throttling_cache_max_size: 0,
        caching_throttling_max_number_of_elements: 10000,
        caching_error_retry_interval: 1000,
        caching_error_retry_count: 3,
        caching_archive_enabled: 0,
        caching_archive_retention_duration: 72,
        ...AUDIT
      });
    });

    it('keeps the MySQL connectors and history queries connecting without TLS', async () => {
      await up(db);

      const tlsOff = { sslMode: false, certificateValidation: 'standard', trustedCertificateId: null };
      assert.deepEqual(await settingsOf('south_connectors', 'south-mysql'), {
        connectionSettings: { host: 'h', port: 3306, ...tlsOff },
        maxParallelRun: 1
      });
      assert.deepEqual(await settingsOf('history_queries', 'history-mysql', 'south_settings'), {
        connectionSettings: { host: 'h', ...tlsOff },
        maxParallelRun: 1
      });
      assert.deepEqual(await settingsOf('south_connectors', 'south-postgresql'), {
        connectionSettings: { host: 'h', sslMode: true },
        maxParallelRun: 1
      });
    });
  });

  describe('Oracle TLS', () => {
    const settingsOf = async (table: string, id: string, column = 'settings') =>
      JSON.parse((await db(table).where('id', id).first())[column]);

    beforeEach(async () => {
      await db('south_connectors').insert([
        {
          id: 'south-oracle',
          name: 'oracle',
          type: 'oracle',
          description: '',
          enabled: 1,
          settings: JSON.stringify({ connectionSettings: { host: 'h', port: 1521 }, maxParallelRun: 1 }),
          ...AUDIT
        },
        {
          id: 'south-postgresql',
          name: 'postgresql',
          type: 'postgresql',
          description: '',
          enabled: 1,
          settings: JSON.stringify({ connectionSettings: { host: 'h', sslMode: true }, maxParallelRun: 1 }),
          ...AUDIT
        }
      ]);
      await db('history_queries').insert({
        id: 'history-oracle',
        name: 'history',
        description: '',
        status: 'PENDING',
        start_time: '2026-01-01T00:00:00.000Z',
        end_time: '2026-01-02T00:00:00.000Z',
        south_type: 'oracle',
        north_type: 'console',
        south_settings: JSON.stringify({ connectionSettings: { host: 'h' }, maxParallelRun: 1 }),
        north_settings: '{}',
        caching_trigger_schedule: 'sm-item',
        caching_trigger_number_of_elements: 1000,
        caching_trigger_number_of_files: 1,
        caching_throttling_cache_max_size: 0,
        caching_throttling_max_number_of_elements: 10000,
        caching_error_retry_interval: 1000,
        caching_error_retry_count: 3,
        caching_archive_enabled: 0,
        caching_archive_retention_duration: 72,
        ...AUDIT
      });
    });

    it('keeps the Oracle connectors and history queries connecting without TLS', async () => {
      await up(db);

      const tlsOff = { sslMode: false, certificateValidation: 'standard', trustedCertificateId: null };
      assert.deepEqual(await settingsOf('south_connectors', 'south-oracle'), {
        connectionSettings: { host: 'h', port: 1521, ...tlsOff },
        maxParallelRun: 1
      });
      assert.deepEqual(await settingsOf('history_queries', 'history-oracle', 'south_settings'), {
        connectionSettings: { host: 'h', ...tlsOff },
        maxParallelRun: 1
      });
      assert.deepEqual(await settingsOf('south_connectors', 'south-postgresql'), {
        connectionSettings: { host: 'h', sslMode: true },
        maxParallelRun: 1
      });
    });
  });

  describe('MSSQL certificate validation', () => {
    const mssqlSettings = (connectionSettings: Record<string, unknown>) =>
      JSON.stringify({ maxParallelRun: 1, connectionSettings: { host: 'server', port: 1433, ...connectionSettings } });
    const settingsOf = async (table: string, id: string, column = 'settings') =>
      JSON.parse((await db(table).where('id', id).first())[column]);
    const south = (id: string, connectionSettings: Record<string, unknown>) => ({
      id,
      name: id,
      type: 'mssql',
      description: '',
      enabled: 1,
      settings: mssqlSettings(connectionSettings),
      ...AUDIT
    });

    beforeEach(async () => {
      await db('south_connectors').insert([
        south('mssql-trusting', { encryption: true, trustServerCertificate: true }),
        south('mssql-validating', { encryption: true, trustServerCertificate: false }),
        south('mssql-clear', { encryption: false, trustServerCertificate: true })
      ]);
      await db('history_queries').insert({
        id: 'history-mssql',
        name: 'history',
        description: '',
        status: 'PENDING',
        start_time: '2026-01-01T00:00:00.000Z',
        end_time: '2026-01-02T00:00:00.000Z',
        south_type: 'mssql',
        north_type: 'console',
        south_settings: mssqlSettings({ encryption: true, trustServerCertificate: true }),
        north_settings: '{}',
        caching_trigger_schedule: 'sm-item',
        caching_trigger_number_of_elements: 1000,
        caching_trigger_number_of_files: 1,
        caching_throttling_cache_max_size: 0,
        caching_throttling_max_number_of_elements: 10000,
        caching_error_retry_interval: 1000,
        caching_error_retry_count: 3,
        caching_archive_enabled: 0,
        caching_archive_retention_duration: 72,
        ...AUDIT
      });
    });

    it('keeps accepting any certificate where the switch trusted it with encryption, and validates it elsewhere', async () => {
      await up(db);

      assert.deepEqual(await settingsOf('south_connectors', 'mssql-trusting'), {
        maxParallelRun: 1,
        connectionSettings: { host: 'server', port: 1433, encryption: true, certificateValidation: 'none', trustedCertificateId: null }
      });
      assert.deepEqual((await settingsOf('south_connectors', 'mssql-validating')).connectionSettings, {
        host: 'server',
        port: 1433,
        encryption: true,
        certificateValidation: 'standard',
        trustedCertificateId: null
      });
      // without encryption, no certificate was validated: turning it on validates it
      assert.deepEqual((await settingsOf('south_connectors', 'mssql-clear')).connectionSettings, {
        host: 'server',
        port: 1433,
        encryption: false,
        certificateValidation: 'standard',
        trustedCertificateId: null
      });
      assert.equal(
        (await settingsOf('history_queries', 'history-mssql', 'south_settings')).connectionSettings.certificateValidation,
        'none'
      );
    });
  });

  describe('API tokens', () => {
    const token = (id: string, name: string) => ({
      id,
      name,
      user_id: 'user1',
      prefix: 'oibus_abcdef',
      secret_hash: `hash-${id}`,
      scopes: '["read"]',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z'
    });

    beforeEach(async () => {
      await db('users').insert({ id: 'user1', login: 'user1', password: 'hash', language: 'en', timezone: 'Europe/Paris' });
    });

    it('creates the api tokens, deleted with their user', async () => {
      await up(db);
      await db('api_tokens').insert(token('token1', 'script'));

      assert.deepEqual(await db('api_tokens').pluck('id'), ['token1']);
      await db('users').where('id', 'user1').delete();
      assert.deepEqual(await db('api_tokens').pluck('id'), []);
    });

    it('refuses two tokens of the same name for a user', async () => {
      await up(db);
      await db('api_tokens').insert(token('token1', 'script'));

      await assert.rejects(db('api_tokens').insert(token('token2', 'script')), /UNIQUE constraint failed/);
    });

    it('records the api token of the audit logs', async () => {
      await up(db);

      assert.ok('api_token_name' in (await db('audit_logs').columnInfo()));
    });

    it('drops the table and the column on down', async () => {
      await up(db);
      await down(db);

      assert.equal(await db.schema.hasTable('api_tokens'), false);
      assert.equal('api_token_name' in (await db('audit_logs').columnInfo()), false);
    });
  });

  describe('proxy server allowed destinations and Strict-Transport-Security', () => {
    const insertEngine = (proxyEnabled: number) =>
      db('engines').insert({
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
        proxy_enabled: proxyEnabled,
        proxy_port: 9000,
        oibus_version: '4.0.0-beta-0',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z'
      });
    const destinations = async () =>
      JSON.parse((await db('engines').where('id', 'engine1').first()).proxy_allowed_destinations) as Array<unknown>;

    it('allows every destination to an enabled proxy server', async () => {
      await insertEngine(1);
      await up(db);

      assert.deepEqual(await destinations(), [
        { host: '*', port: null, description: 'Every destination, allowed by the upgrade to OIBus 4.0' }
      ]);
    });

    it('allows no destination to a disabled proxy server', async () => {
      await insertEngine(0);
      await up(db);

      assert.deepEqual(await destinations(), []);
    });

    it('drops the column on down', async () => {
      await insertEngine(1);
      await up(db);
      await down(db);

      assert.equal('proxy_allowed_destinations' in (await db('engines').columnInfo()), false);
    });

    it('does not send Strict-Transport-Security, until it is enabled', async () => {
      await insertEngine(1);
      await up(db);

      assert.equal((await db('engines').where('id', 'engine1').first()).strict_transport_security, 0);
    });

    it('drops the Strict-Transport-Security column on down', async () => {
      await insertEngine(1);
      await up(db);
      await down(db);

      assert.equal('strict_transport_security' in (await db('engines').columnInfo()), false);
    });
  });

  describe('User sessions', () => {
    const session = (id: string) => ({
      id,
      user_id: 'user1',
      password_fingerprint: 'fingerprint',
      user_agent: 'Firefox',
      created_at: '2026-01-01T00:00:00Z',
      expires_at: '2026-01-08T00:00:00Z'
    });

    beforeEach(async () => {
      await db('users').insert({ id: 'user1', login: 'user1', password: 'hash', language: 'en', timezone: 'Europe/Paris' });
    });

    it('creates the sessions, deleted with their user', async () => {
      await up(db);
      await db('user_sessions').insert([session('session1'), session('session2')]);

      assert.deepEqual(await db('user_sessions').pluck('id'), ['session1', 'session2']);
      await db('users').where('id', 'user1').delete();
      assert.deepEqual(await db('user_sessions').pluck('id'), []);
    });

    it('drops the table on down', async () => {
      await up(db);
      await down(db);

      assert.equal(await db.schema.hasTable('user_sessions'), false);
    });
  });
  describe('User ignored warnings', () => {
    beforeEach(async () => {
      await db('users').insert({ id: 'user1', login: 'user1', password: 'hash', language: 'en', timezone: 'Europe/Paris' });
    });

    it('creates the warnings ignored, once per warning and reference, deleted with their user', async () => {
      await up(db);
      const ignored = (warning: string, reference = '') => ({
        user_id: 'user1',
        warning,
        reference,
        ignored_at: '2026-01-01T00:00:00Z'
      });
      await db('user_ignored_warnings').insert([ignored('web-server-http'), ignored('web-server-self-signed', 'cert1')]);

      assert.deepEqual(await db('user_ignored_warnings').orderBy('warning').pluck('reference'), ['', 'cert1']);
      await assert.rejects(db('user_ignored_warnings').insert(ignored('web-server-http')), /UNIQUE constraint failed/);
      await db('users').where('id', 'user1').delete();
      assert.deepEqual(await db('user_ignored_warnings').pluck('warning'), []);
    });

    it('drops the table on down', async () => {
      await up(db);
      await down(db);

      assert.equal(await db.schema.hasTable('user_ignored_warnings'), false);
    });
  });

  describe('FTP encryption', () => {
    const settingsOf = async (id: string) => JSON.parse((await db('south_connectors').where('id', id).first()).settings);
    const ftp = (id: string, settings: object) => ({
      id,
      name: id,
      type: 'ftp',
      description: '',
      enabled: 1,
      settings: JSON.stringify(settings),
      ...AUDIT
    });

    beforeEach(async () => {
      await db('south_connectors').insert([
        ftp('ftp-plain', { host: 'h', port: 21, authentication: 'password', username: 'u', password: 'p', retryInterval: 10000 }),
        ftp('ftp-converted', { host: 'h', port: 990, encryption: 'implicit', certificateValidation: 'trusted', trustedCertificateId: 'c1' })
      ]);
    });

    it('keeps plain FTP for the existing FTP connectors, with the standard validation once they switch to FTPS', async () => {
      await up(db);

      assert.deepEqual(await settingsOf('ftp-plain'), {
        host: 'h',
        port: 21,
        authentication: 'password',
        username: 'u',
        password: 'p',
        retryInterval: 10000,
        encryption: 'none',
        certificateValidation: 'standard',
        trustedCertificateId: null
      });
    });

    it('keeps the encryption of the FTP connectors which have one, and the other connectors', async () => {
      await up(db);

      assert.deepEqual(await settingsOf('ftp-converted'), {
        host: 'h',
        port: 990,
        encryption: 'implicit',
        certificateValidation: 'trusted',
        trustedCertificateId: 'c1'
      });
      assert.deepEqual(await settingsOf('south1'), {});
    });
  });
});
