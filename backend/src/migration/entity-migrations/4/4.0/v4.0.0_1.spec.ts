import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import Database from 'better-sqlite3';
import type { Knex } from 'knex';

import EncryptionService from '../../../../service/encryption.service';
import { createTestCertificate, type TestCertificate } from '../../../../tests/utils/certificate-utils';
import {
  buildSchemaBefore,
  createMigrationFileCloneHarness,
  createMigrationSchemaHarness
} from '../../../../tests/utils/migration-test-utils';
import { down, moveMQTTClientCertificatesToStore, up } from './v4.0.0_1';

const ENTITY_MIGRATIONS_ROOT = path.resolve(__dirname, '..', '..');
const AUDIT = { created_by: 'admin', updated_by: 'admin', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };

/** The caching settings of a north connector or a history query */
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

  describe('InfluxDB certificate validation', () => {
    const settingsOf = async (table: string, id: string, column = 'settings') =>
      JSON.parse((await db(table).where('id', id).first())[column]);
    const influxDBSouth = (id: string, connectionSettings: Record<string, unknown>) => ({
      id,
      name: id,
      type: 'influxdb',
      description: '',
      enabled: 1,
      settings: JSON.stringify({ connectionSettings, maxParallelRun: 1 }),
      ...AUDIT
    });

    beforeEach(async () => {
      await db('south_connectors').insert([
        influxDBSouth('south-influxdb', { version: '2', url: 'https://influxdb:8086' }),
        influxDBSouth('south-influxdb-converted', {
          version: '1',
          protocol: 'https',
          certificateValidation: 'trusted',
          trustedCertificateId: 'c1'
        })
      ]);
      await db('history_queries').insert({
        id: 'history-influxdb',
        name: 'history',
        description: '',
        status: 'PENDING',
        start_time: '2026-01-01T00:00:00.000Z',
        end_time: '2026-01-02T00:00:00.000Z',
        south_type: 'influxdb',
        north_type: 'console',
        south_settings: JSON.stringify({ connectionSettings: { version: '3', url: 'https://influxdb:8181' }, maxParallelRun: 1 }),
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

    it('keeps the standard validation of the InfluxDB connectors and history queries, leaving the converted ones', async () => {
      await up(db);

      const standard = { certificateValidation: 'standard', trustedCertificateId: null };
      assert.deepEqual(await settingsOf('south_connectors', 'south-influxdb'), {
        connectionSettings: { version: '2', url: 'https://influxdb:8086', ...standard },
        maxParallelRun: 1
      });
      assert.deepEqual(await settingsOf('history_queries', 'history-influxdb', 'south_settings'), {
        connectionSettings: { version: '3', url: 'https://influxdb:8181', ...standard },
        maxParallelRun: 1
      });
      assert.deepEqual(await settingsOf('south_connectors', 'south-influxdb-converted'), {
        connectionSettings: { version: '1', protocol: 'https', certificateValidation: 'trusted', trustedCertificateId: 'c1' },
        maxParallelRun: 1
      });
    });
  });

  describe('Azure Blob certificate validation', () => {
    const settingsOf = async (table: string, id: string, column = 'settings') =>
      JSON.parse((await db(table).where('id', id).first())[column]);
    const azureBlobSettings = (settings: Record<string, unknown> = {}) =>
      JSON.stringify({ useCustomUrl: true, customUrl: 'https://storage:10000/account', container: 'c', ...settings });
    const azureBlobNorth = (id: string, settings: string) => ({
      id,
      name: id,
      type: 'azure-blob',
      description: '',
      enabled: 1,
      settings,
      ...CACHING,
      ...AUDIT
    });

    beforeEach(async () => {
      await db('north_connectors').insert([
        azureBlobNorth('north-azure-blob', azureBlobSettings()),
        azureBlobNorth('north-azure-blob-converted', azureBlobSettings({ certificateValidation: 'trusted', trustedCertificateId: 'c1' }))
      ]);
      await db('history_queries').insert({
        id: 'history-azure-blob',
        name: 'history',
        description: '',
        status: 'PENDING',
        start_time: '2026-01-01T00:00:00.000Z',
        end_time: '2026-01-02T00:00:00.000Z',
        south_type: 'azure-blob',
        north_type: 'azure-blob',
        south_settings: '{}',
        north_settings: azureBlobSettings({ useCustomUrl: false }),
        ...CACHING,
        ...AUDIT
      });
    });

    it('keeps the standard validation of the Azure Blob connectors and history queries, leaving the converted ones', async () => {
      await up(db);

      const standard = { certificateValidation: 'standard', trustedCertificateId: null };
      assert.deepEqual(await settingsOf('north_connectors', 'north-azure-blob'), {
        useCustomUrl: true,
        customUrl: 'https://storage:10000/account',
        container: 'c',
        ...standard
      });
      assert.deepEqual(await settingsOf('history_queries', 'history-azure-blob', 'north_settings'), {
        useCustomUrl: false,
        customUrl: 'https://storage:10000/account',
        container: 'c',
        ...standard
      });
      // only the north side of a history query is an Azure Blob one
      assert.deepEqual(await settingsOf('history_queries', 'history-azure-blob', 'south_settings'), {});
      assert.deepEqual(await settingsOf('north_connectors', 'north-azure-blob-converted'), {
        useCustomUrl: true,
        customUrl: 'https://storage:10000/account',
        container: 'c',
        certificateValidation: 'trusted',
        trustedCertificateId: 'c1'
      });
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

  describe('proxy server allowed destinations, Strict-Transport-Security, Loki certificate validation and syslog TLS', () => {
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

    it('keeps the certification authorities of Node.js for the standard validation of an upgraded OIBus', async () => {
      await insertEngine(1);
      await up(db);

      assert.equal((await db('engines').where('id', 'engine1').first()).standard_certificate_authorities, 'bundled');
    });

    it('drops the standard certificate authorities column on down', async () => {
      await insertEngine(1);
      await up(db);
      await down(db);

      assert.equal('standard_certificate_authorities' in (await db('engines').columnInfo()), false);
    });

    it('marks every certificate of the store as added to it, and drops the column on down', async () => {
      await insertEngine(1);
      await up(db);

      assert.equal((await db('certificates').columnInfo()).origin.defaultValue, "'oibus'");
      await down(db);
      assert.equal('origin' in (await db('certificates').columnInfo()), false);
    });

    it('keeps the certification authorities the registration last reached OIAnalytics through, and drops them on down', async () => {
      await insertEngine(1);
      await up(db);

      assert.equal('reached_authorities' in (await db('registrations').columnInfo()), true);
      await down(db);
      assert.equal('reached_authorities' in (await db('registrations').columnInfo()), false);
    });

    it('validates the certificate of a Loki server with the standard validation', async () => {
      await insertEngine(0);
      await up(db);

      const engine = await db('engines').where('id', 'engine1').first();
      assert.equal(engine.log_loki_certificate_validation, 'standard');
      assert.equal(engine.log_loki_trusted_certificate_id, null);
    });

    it('drops the Loki certificate validation columns on down', async () => {
      await insertEngine(0);
      await up(db);
      await down(db);

      const columns = await db('engines').columnInfo();
      assert.equal('log_loki_certificate_validation' in columns, false);
      assert.equal('log_loki_trusted_certificate_id' in columns, false);
    });

    it('keeps the syslog protocol, with the standard validation and no client certificate', async () => {
      await insertEngine(0);
      await db('engines').where('id', 'engine1').update({ log_syslog_protocol: 'tcp' });
      await up(db);

      const engine = await db('engines').where('id', 'engine1').first();
      assert.equal(engine.log_syslog_protocol, 'tcp');
      assert.equal(engine.log_syslog_certificate_validation, 'standard');
      assert.equal(engine.log_syslog_trusted_certificate_id, null);
      assert.equal(engine.log_syslog_client_certificate_id, null);
    });

    it('drops the syslog TLS columns on down', async () => {
      await insertEngine(0);
      await up(db);
      await down(db);

      const columns = await db('engines').columnInfo();
      assert.equal('log_syslog_certificate_validation' in columns, false);
      assert.equal('log_syslog_trusted_certificate_id' in columns, false);
      assert.equal('log_syslog_client_certificate_id' in columns, false);
      assert.equal('log_syslog_protocol' in columns, true);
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

describe('Entity migration v4.0.0_1: moveMQTTClientCertificatesToStore', () => {
  // a database file, next to which crypto.db holds the key the private keys are encrypted with
  const harness = createMigrationSchemaHarness({
    buildSchema: db => buildSchemaBefore(ENTITY_MIGRATIONS_ROOT, 'v4.0.0_1.ts', db),
    mode: 'file'
  });
  const securityKey = crypto.randomBytes(32);
  const encryptionService = new EncryptionService();
  let db: Knex;
  let dataFolder: string;
  let warn: ReturnType<typeof mock.fn>;
  let ca: TestCertificate;
  let client: TestCertificate;
  let other: TestCertificate;

  const settingsOf = async (table: string, id: string, column = 'settings') =>
    JSON.parse((await db(table).where('id', id).first(column))[column]);
  const caching = {
    caching_trigger_schedule: 'sm1',
    caching_trigger_number_of_elements: 1000,
    caching_trigger_number_of_files: 1,
    caching_throttling_cache_max_size: 0,
    caching_throttling_max_number_of_elements: 10_000,
    caching_error_retry_interval: 5000,
    caching_error_retry_count: 3,
    caching_archive_enabled: false,
    caching_archive_retention_duration: 0
  };
  const mqttSettings = (authentication: Record<string, unknown>) => JSON.stringify({ url: 'mqtts://broker:8883', authentication });
  const certificateFiles = () => ({ certFilePath: path.join(dataFolder, 'client.pem'), keyFilePath: path.join(dataFolder, 'client.key') });

  before(async () => {
    await harness.before();
    encryptionService.init({ securityKey: securityKey.toString('base64'), tokenSecret: '' });
    ca = await createTestCertificate('CA', { ca: true });
    client = await createTestCertificate('OIBus MQTT client', { issuer: ca });
    other = await createTestCertificate('Other');
  });
  after(() => harness.after());

  beforeEach(async () => {
    await harness.beforeEach();
    db = harness.getDb();
    dataFolder = path.dirname((db.client.config.connection as { filename: string }).filename);
    warn = mock.method(console, 'warn', () => undefined) as unknown as ReturnType<typeof mock.fn>;
    // crypto.db as the crypto migration of 4.0.0 leaves it (without IV), the key being read the same way before it
    const cryptoDatabase = new Database(path.join(dataFolder, 'crypto.db'));
    cryptoDatabase.exec('CREATE TABLE crypto (id TEXT PRIMARY KEY, security_key TEXT, token_secret TEXT);');
    cryptoDatabase.prepare('INSERT INTO crypto VALUES (?, ?, ?);').run('engine1', securityKey.toString('base64'), '');
    cryptoDatabase.close();
    // the certificate followed by its chain, as mosquitto and the brokers take it
    await fs.writeFile(path.join(dataFolder, 'client.pem'), `${client.certificate}\n${ca.certificate}`);
    await fs.writeFile(path.join(dataFolder, 'client.key'), client.privateKey);

    await db('scan_modes').insert({ id: 'sm1', name: 'Every minute', description: '', cron: '0 * * * * *', ...AUDIT });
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
    await db('south_connectors').insert([
      {
        id: 'south-cert',
        name: 'Broker',
        type: 'mqtt',
        description: '',
        enabled: 1,
        settings: mqttSettings({ type: 'cert', ...certificateFiles() }),
        ...AUDIT
      },
      {
        id: 'south-basic',
        name: 'Basic',
        type: 'mqtt',
        description: '',
        enabled: 1,
        settings: mqttSettings({ type: 'basic', username: 'user', password: '', certFilePath: '', keyFilePath: '' }),
        ...AUDIT
      },
      { id: 'south-opcua', name: 'OPC UA', type: 'opcua', description: '', enabled: 1, settings: '{"url":"opc.tcp://server"}', ...AUDIT }
    ]);
    await db('north_connectors').insert({
      ...caching,
      id: 'north-cert',
      name: 'Publisher',
      type: 'mqtt',
      description: '',
      enabled: 1,
      settings: mqttSettings({ type: 'cert', ...certificateFiles() }),
      ...AUDIT
    });
    await db('history_queries').insert({
      ...caching,
      id: 'history-cert',
      name: 'History',
      description: '',
      status: 'PENDING',
      start_time: '2026-01-01T00:00:00.000Z',
      end_time: '2026-01-02T00:00:00.000Z',
      south_type: 'opcua',
      north_type: 'mqtt',
      south_settings: '{"url":"opc.tcp://server"}',
      north_settings: mqttSettings({ type: 'cert', ...certificateFiles() }),
      ...AUDIT
    });
  });

  afterEach(async () => {
    mock.restoreAll();
    for (const file of ['crypto.db', 'client.pem', 'client.key']) {
      await fs.rm(path.join(dataFolder, file), { force: true });
    }
    await harness.afterEach();
  });

  it('imports the certificate files into the store, encrypted, and selects the certificate in every connector using them', async () => {
    await moveMQTTClientCertificatesToStore(db);

    const certificates = await db('certificates').select();
    // once, for the connectors and history queries using the same files
    assert.strictEqual(certificates.length, 1);
    const [certificate] = certificates;
    assert.strictEqual(certificate.name, 'Broker (MQTT client certificate)');
    assert.strictEqual(certificate.kind, 'key-pair');
    assert.strictEqual(certificate.format, 'x509');
    assert.deepStrictEqual(JSON.parse(certificate.purposes), ['client-authentication']);
    assert.strictEqual(certificate.status, 'active');
    assert.strictEqual(certificate.certificate, client.certificate.trim() + '\n');
    assert.strictEqual(certificate.certificate_chain, ca.certificate.trim());
    assert.strictEqual(encryptionService.decryptText(certificate.private_key), client.privateKey);
    assert.strictEqual(certificate.expiry, new crypto.X509Certificate(client.certificate).validToDate.toISOString());
    assert.strictEqual(certificate.created_by, 'system');

    const authentication = { type: 'cert', certificateId: certificate.id };
    assert.deepStrictEqual((await settingsOf('south_connectors', 'south-cert')).authentication, authentication);
    assert.deepStrictEqual((await settingsOf('north_connectors', 'north-cert')).authentication, authentication);
    assert.deepStrictEqual((await settingsOf('history_queries', 'history-cert', 'north_settings')).authentication, authentication);
    // without the certificate authentication, the paths are only removed
    assert.deepStrictEqual((await settingsOf('south_connectors', 'south-basic')).authentication, {
      type: 'basic',
      username: 'user',
      password: ''
    });
    assert.deepStrictEqual(await settingsOf('south_connectors', 'south-opcua'), { url: 'opc.tcp://server' });
    assert.strictEqual(warn.mock.calls.length, 0);
  });

  it('selects the certificate already in the store with its private key, which gains the purpose', async () => {
    await db('certificates').insert({
      id: 'existing',
      name: 'Existing',
      description: '',
      kind: 'key-pair',
      format: 'x509',
      purposes: JSON.stringify(['server-authentication']),
      status: 'active',
      public_key: '',
      private_key: 'encrypted',
      certificate: client.certificate,
      expiry: '2027-01-01T00:00:00Z',
      ...AUDIT
    });

    await moveMQTTClientCertificatesToStore(db);

    assert.strictEqual((await db('certificates').select('id')).length, 1);
    assert.deepStrictEqual(JSON.parse((await db('certificates').where('id', 'existing').first()).purposes), [
      'server-authentication',
      'client-authentication'
    ]);
    assert.strictEqual((await settingsOf('south_connectors', 'south-cert')).authentication.certificateId, 'existing');
  });

  it('imports only the certificates of a file holding the private key too', async () => {
    const combined = path.join(dataFolder, 'client.pem');
    await fs.writeFile(combined, `${client.certificate}\n${ca.certificate}\n${client.privateKey}`);
    for (const [table, id, column] of [
      ['south_connectors', 'south-cert', 'settings'],
      ['north_connectors', 'north-cert', 'settings'],
      ['history_queries', 'history-cert', 'north_settings']
    ]) {
      await db(table)
        .where('id', id)
        .update({ [column]: mqttSettings({ type: 'cert', certFilePath: combined, keyFilePath: combined }) });
    }

    await moveMQTTClientCertificatesToStore(db);

    const [certificate] = await db('certificates').select();
    assert.strictEqual(certificate.certificate, client.certificate.trim() + '\n');
    // no private key left in the chain, stored in clear
    assert.strictEqual(certificate.certificate_chain, ca.certificate.trim());
    assert.strictEqual(encryptionService.decryptText(certificate.private_key), client.privateKey);
    assert.strictEqual((await settingsOf('south_connectors', 'south-cert')).authentication.certificateId, certificate.id);
    assert.strictEqual(warn.mock.calls.length, 0);
  });

  it('gives the private key of the files to the certificate already in the store without it', async () => {
    await db('certificates').insert({
      id: 'imported',
      name: 'Imported',
      description: '',
      kind: 'key-pair',
      format: 'x509',
      purposes: JSON.stringify(['client-authentication']),
      status: 'active',
      public_key: '',
      private_key: '',
      certificate: client.certificate,
      expiry: '2027-01-01T00:00:00Z',
      ...AUDIT
    });

    await moveMQTTClientCertificatesToStore(db);

    assert.strictEqual((await db('certificates').select('id')).length, 1);
    const certificate = await db('certificates').where('id', 'imported').first();
    assert.strictEqual(encryptionService.decryptText(certificate.private_key), client.privateKey);
    assert.deepStrictEqual(JSON.parse(certificate.purposes), ['client-authentication']);
    assert.strictEqual((await settingsOf('south_connectors', 'south-cert')).authentication.certificateId, 'imported');
  });

  const assertNotImported = async (reason: string) => {
    const authentication = { type: 'cert', certificateId: null };
    assert.deepStrictEqual((await settingsOf('south_connectors', 'south-cert')).authentication, authentication);
    assert.deepStrictEqual((await settingsOf('north_connectors', 'north-cert')).authentication, authentication);
    assert.deepStrictEqual((await settingsOf('history_queries', 'history-cert', 'north_settings')).authentication, authentication);
    // the connectors stay as they were, each warned about
    assert.strictEqual((await db('south_connectors').where('id', 'south-cert').first()).enabled, 1);
    const owners = ['South connector "Broker"', 'North connector "Publisher"', 'North of the history query "History"'];
    assert.strictEqual(warn.mock.calls.length, owners.length);
    owners.forEach((owner, index) => {
      const message = warn.mock.calls[index].arguments[0] as string;
      assert.ok(message.startsWith(`The certificate files of the MQTT certificate authentication of ${owner}`), message);
      assert.ok(message.includes(reason), message);
      assert.ok(message.endsWith('it cannot connect until a certificate of the store is selected in its authentication settings'), message);
    });
  };

  it('selects no certificate when a file cannot be read', async () => {
    await fs.rm(path.join(dataFolder, 'client.key'));

    await moveMQTTClientCertificatesToStore(db);

    assert.strictEqual((await db('certificates').select('id')).length, 0);
    await assertNotImported('ENOENT');
  });

  it('selects no certificate when the private key does not match the certificate', async () => {
    await fs.writeFile(path.join(dataFolder, 'client.key'), other.privateKey);

    await moveMQTTClientCertificatesToStore(db);

    assert.strictEqual((await db('certificates').select('id')).length, 0);
    await assertNotImported('The private key does not match the certificate public key');
  });

  it('selects no certificate revoked in the store', async () => {
    await db('certificates').insert({
      id: 'revoked',
      name: 'Revoked',
      description: '',
      kind: 'trusted',
      format: 'x509',
      purposes: JSON.stringify(['trust']),
      status: 'revoked',
      public_key: '',
      private_key: '',
      certificate: client.certificate,
      expiry: '2027-01-01T00:00:00Z',
      ...AUDIT
    });

    await moveMQTTClientCertificatesToStore(db);

    assert.strictEqual((await db('certificates').select('id')).length, 1);
    await assertNotImported('the certificate is revoked in the store, as "Revoked"');
  });

  it('selects no certificate without the key to encrypt its private key', async () => {
    await fs.rm(path.join(dataFolder, 'crypto.db'));

    await moveMQTTClientCertificatesToStore(db);

    assert.strictEqual((await db('certificates').select('id')).length, 0);
    await assertNotImported('no crypto settings to encrypt the private key');
  });

  it('warns about a certificate authentication without its files', async () => {
    await db('south_connectors')
      .where('id', 'south-cert')
      .update({ settings: mqttSettings({ type: 'cert', certFilePath: '', keyFilePath: '' }) });

    await moveMQTTClientCertificatesToStore(db);

    assert.deepStrictEqual((await settingsOf('south_connectors', 'south-cert')).authentication, { type: 'cert', certificateId: null });
    assert.ok((warn.mock.calls[0].arguments[0] as string).startsWith('South connector "Broker" authenticates with a certificate without'));
  });

  it('runs as part of the migration, and is safe to run again', async () => {
    await up(db);
    const settings = await settingsOf('south_connectors', 'south-cert');

    await moveMQTTClientCertificatesToStore(db);

    assert.deepStrictEqual(await settingsOf('south_connectors', 'south-cert'), settings);
    assert.strictEqual((await db('certificates').select('id')).length, 1);
    assert.strictEqual(warn.mock.calls.length, 0);
  });
});
