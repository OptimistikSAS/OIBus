import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';
import type { Knex } from 'knex';

import {
  getMQTTClientCertificateFiles,
  toMQTTClientCertificateSettings,
  toMSSQLCertificateValidation
} from '../../../../service/config-transfer/config-upgrades/4.0/v4.0.0';
import { generateRandomId } from '../../../../service/utils';
import {
  assertKeyMatchesCertificate,
  certificateContentToPem,
  privateKeyContentToPem,
  readCertificate
} from '../../../../service/utils-certificate';

const SOUTH_ITEMS_TABLE = 'south_items';
const GROUP_ITEMS_TABLE = 'group_items';
const SOUTH_ITEM_GROUPS_TABLE = 'south_item_groups';
const CONFIGURATION_WORKFLOWS_TABLE = 'configuration_workflows';
const USERS_TABLE = 'users';
const API_TOKENS_TABLE = 'api_tokens';
const USER_SESSIONS_TABLE = 'user_sessions';
const USER_IGNORED_WARNINGS_TABLE = 'user_ignored_warnings';
const AUDIT_LOGS_TABLE = 'audit_logs';
const SOUTH_CONNECTORS_TABLE = 'south_connectors';
const NORTH_CONNECTORS_TABLE = 'north_connectors';
const HISTORY_QUERIES_TABLE = 'history_queries';
const ENGINES_TABLE = 'engines';
const CERTIFICATES_TABLE = 'certificates';
const REGISTRATIONS_TABLE = 'registrations';

/** The certificates of a PEM file, without anything else it holds (a private key) */
const PEM_CERTIFICATE_BLOCKS = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

/** The OPC UA security policies node-opcua cannot open a secure channel with, removed */
const UNSUPPORTED_OPCUA_SECURITY_POLICIES = [
  'basic128',
  'basic192',
  'basic192-rsa15',
  'basic256-rsa15',
  'pub-sub-aes-128-ctr',
  'pub-sub-aes-256-ctr'
];
/** The security policy the OPC UA connectors and history queries using a removed one switch to */
const OPCUA_SECURITY_POLICY_REPLACEMENT = 'basic256-sha256';

/** The settings of an item of a group which are the ones of the group, the item's own being emptied */
const GROUP_ITEM_COLUMNS = [
  'max_read_interval',
  'read_delay',
  'start_time_offset',
  'end_time_offset',
  'recovery_strategy',
  'empty_interval_strategy',
  'caching_strategy',
  'threshold_type',
  'max_caching_interval'
];

/** The caching settings a group gains, taken from its items */
const GROUP_CACHING_COLUMNS = ['threshold_type', 'threshold', 'range_low', 'range_high', 'max_caching_interval'] as const;

/** The caching settings in which an item of a group overrides its group, when they differ */
const ITEM_OVERRIDE_COLUMNS = ['threshold', 'range_low', 'range_high'] as const;

const GROUP_SCAN_MODE = `(SELECT g.scan_mode_id FROM ${GROUP_ITEMS_TABLE} gi JOIN ${SOUTH_ITEM_GROUPS_TABLE} g ON g.id = gi.group_id WHERE gi.item_id = ${SOUTH_ITEMS_TABLE}.id)`;

/**
 * The items of a group are read with its scan mode, history settings and caching strategy: the "sync with group" flag of
 * the items is removed. An item which did not sync with its group stays in it, and reads its data with the settings of the
 * group from now on (it already had its scan mode). The settings of their own the items of a group had are emptied, and
 * their scan mode is the one of their group, the scan mode they are scheduled with.
 *
 * A group gains the caching settings of the threshold caching strategy and the max caching interval, which were the items'
 * own: it takes, for each one, the value most of its items have. The items of a group keep their threshold, range low and
 * range high where they differ from the group's, overriding them.
 *
 * The mappings of the configuration workflows no longer map the flag either.
 *
 * The API tokens are introduced (see `addApiTokens`), the sessions of the web UI are stored (see `addUserSessions`), and so
 * are the security warnings each user ignores (see `addUserIgnoredWarnings`).
 *
 * The OPC UA connectors and history queries using a security policy OIBus cannot connect with switch to Basic256Sha256
 * (see `replaceUnsupportedOPCUASecurityPolicies`).
 *
 * The proxy server gains its allowed destinations (see `addProxyAllowedDestinations`), and the web server its
 * Strict-Transport-Security setting (see `addStrictTransportSecurity`).
 *
 * The South FTP connectors gain FTPS, the existing ones keeping plain FTP (see `addFTPEncryption`).
 * The MySQL connectors and history queries gain TLS, off for the existing ones (see `addMySQLTls`).
 * The Oracle connectors and history queries gain TLS, off (see `addOracleTls`).
 * The MSSQL connectors and history queries validate the certificate of their server as the TLS connectors do (see
 * `useMSSQLCertificateValidation`).
 * The MQTT connectors authenticating with a certificate present a certificate of the store, imported from the files they
 * read it from (see `moveMQTTClientCertificatesToStore`).
 * The InfluxDB connectors and history queries validate the certificate of an `https://` server with the standard validation
 * or against a trusted certificate of the store (see `addInfluxDBCertificateValidation`).
 * The export of the logs to Loki validates the certificate of an https:// Loki server as the TLS connectors do (see
 * `addLokiCertificateValidation`).
 * The Azure Blob North connectors and history queries validate the certificate of their storage endpoint with the standard
 * validation or against a trusted certificate of the store (see `addAzureBlobCertificateValidation`).
 * The export of the logs to syslog gains TLS (RFC 5425), validating the certificate of the syslog server, and a client
 * certificate (see `addSyslogTls`).
 * The standard validation of the certificate of a server can trust the certification authorities of the operating system
 * too, the existing OIBus keeping the ones of Node.js only (see `addStandardCertificateAuthorities`).
 * A certification authority of Node.js or of the operating system can be revoked in the store (see `addCertificateOrigin`).
 */
export async function up(knex: Knex): Promise<void> {
  await moveCachingSettingsToGroups(knex);

  const groupItemIds = knex(GROUP_ITEMS_TABLE).select('item_id');
  await knex(SOUTH_ITEMS_TABLE)
    .whereIn('id', groupItemIds)
    .update({
      ...Object.fromEntries(GROUP_ITEM_COLUMNS.map(column => [column, null])),
      scan_mode_id: knex.raw(GROUP_SCAN_MODE)
    });
  await knex.raw(`ALTER TABLE "${SOUTH_ITEMS_TABLE}" DROP COLUMN "sync_with_group"`);

  const workflows = await knex(CONFIGURATION_WORKFLOWS_TABLE)
    .select<Array<{ id: string; item_field_mapping: string }>>('id', 'item_field_mapping')
    .whereNotNull('item_field_mapping');
  for (const workflow of workflows) {
    const mapping = JSON.parse(workflow.item_field_mapping) as Record<string, unknown>;
    if (!('syncWithGroup' in mapping)) continue;
    delete mapping.syncWithGroup;
    await knex(CONFIGURATION_WORKFLOWS_TABLE)
      .where('id', workflow.id)
      .update({ item_field_mapping: JSON.stringify(mapping) });
  }

  await addApiTokens(knex);
  await addUserSessions(knex);
  await addUserIgnoredWarnings(knex);
  await replaceUnsupportedOPCUASecurityPolicies(knex);
  await addProxyAllowedDestinations(knex);
  await addStrictTransportSecurity(knex);
  await addFTPEncryption(knex);
  await addMySQLTls(knex);
  await addOracleTls(knex);
  await useMSSQLCertificateValidation(knex);
  await moveMQTTClientCertificatesToStore(knex);
  await addInfluxDBCertificateValidation(knex);
  await addLokiCertificateValidation(knex);
  await addAzureBlobCertificateValidation(knex);
  await addSyslogTls(knex);
  await addStandardCertificateAuthorities(knex);
  await addCertificateOrigin(knex);
  await addRegistrationReachedAuthorities(knex);
}

/**
 * The InfluxDB South connectors and history queries validate the certificate of an `https://` server with the standard
 * validation, as until now, or against a trusted certificate of the store, to select.
 */
export async function addInfluxDBCertificateValidation(knex: Knex): Promise<void> {
  for (const [table, typeColumn, settingsColumn] of [
    [SOUTH_CONNECTORS_TABLE, 'type', 'settings'],
    [HISTORY_QUERIES_TABLE, 'south_type', 'south_settings']
  ] as const) {
    const rows = await knex(table).select<Array<Record<string, string>>>('id', settingsColumn).where(typeColumn, 'influxdb');
    for (const row of rows) {
      const settings = JSON.parse(row[settingsColumn]) as { connectionSettings?: Record<string, unknown> };
      if (!settings.connectionSettings || 'certificateValidation' in settings.connectionSettings) continue;
      settings.connectionSettings = { ...settings.connectionSettings, certificateValidation: 'standard', trustedCertificateId: null };
      await knex(table)
        .where('id', row.id)
        .update({ [settingsColumn]: JSON.stringify(settings) });
    }
  }
}

/**
 * The export of the logs to an `https://` Loki server validates its certificate with the standard validation, or against a
 * trusted certificate of the store (`engines.log_loki_trusted_certificate_id`): the standard one for every OIBus, as before.
 */
export async function addLokiCertificateValidation(knex: Knex): Promise<void> {
  await knex.schema.alterTable(ENGINES_TABLE, table => {
    table.string('log_loki_certificate_validation').notNullable().defaultTo('standard');
    table.string('log_loki_trusted_certificate_id');
  });
}

/**
 * The export of the logs to syslog gains the `tls` protocol (RFC 5425), which validates the certificate of the syslog server
 * with the standard validation or against a trusted certificate of the store (`engines.log_syslog_trusted_certificate_id`),
 * and may present a certificate of the store (`engines.log_syslog_client_certificate_id`). The existing settings keep their
 * protocol (UDP or TCP), with the standard validation and no client certificate for when they switch to TLS.
 */
export async function addSyslogTls(knex: Knex): Promise<void> {
  await knex.schema.alterTable(ENGINES_TABLE, table => {
    table.string('log_syslog_certificate_validation').notNullable().defaultTo('standard');
    table.string('log_syslog_trusted_certificate_id');
    table.string('log_syslog_client_certificate_id');
  });
}

/**
 * The Azure Blob North connectors and history queries validate the certificate of their storage endpoint (an `https://`
 * custom URL, or the one of Azure) with the standard validation, as until now, or against a trusted certificate of the
 * store, to select.
 */
export async function addAzureBlobCertificateValidation(knex: Knex): Promise<void> {
  for (const [table, typeColumn, settingsColumn] of [
    [NORTH_CONNECTORS_TABLE, 'type', 'settings'],
    [HISTORY_QUERIES_TABLE, 'north_type', 'north_settings']
  ] as const) {
    const rows = await knex(table).select<Array<Record<string, string>>>('id', settingsColumn).where(typeColumn, 'azure-blob');
    for (const row of rows) {
      const settings = JSON.parse(row[settingsColumn]) as Record<string, unknown>;
      if ('certificateValidation' in settings) continue;
      await knex(table)
        .where('id', row.id)
        .update({ [settingsColumn]: JSON.stringify({ ...settings, certificateValidation: 'standard', trustedCertificateId: null }) });
    }
  }
}

/**
 * The South FTP connectors gain their encryption (`encryption`: `none`, or FTPS, `explicit` or `implicit`) and the validation
 * of the certificate of their server with FTPS. The existing ones keep plain FTP (`none`), which their server may only
 * offer, with the standard validation once they switch to FTPS. FTP has no history mode: no history query uses it.
 */
export async function addFTPEncryption(knex: Knex): Promise<void> {
  const rows = await knex(SOUTH_CONNECTORS_TABLE).select<Array<{ id: string; settings: string }>>('id', 'settings').where('type', 'ftp');
  for (const row of rows) {
    const settings = JSON.parse(row.settings) as Record<string, unknown>;
    if ('encryption' in settings) continue;
    await knex(SOUTH_CONNECTORS_TABLE)
      .where('id', row.id)
      .update({
        settings: JSON.stringify({ ...settings, encryption: 'none', certificateValidation: 'standard', trustedCertificateId: null })
      });
  }
}

/**
 * The MySQL South connectors and history queries connect to their server with TLS (`sslMode`), validating its certificate
 * with the standard validation or against a trusted certificate of the store. The existing ones keep connecting without TLS,
 * as their servers may not accept it: TLS is only on by default for the new ones.
 */
export async function addMySQLTls(knex: Knex): Promise<void> {
  await addTlsSettings(knex, 'mysql', { sslMode: false, certificateValidation: 'standard', trustedCertificateId: null });
}

/**
 * The Oracle South connectors and history queries connect to their database with TLS (`sslMode`, a `tcps://` connection),
 * validating its certificate with the standard validation or against a trusted certificate of the store. The existing ones
 * keep connecting without TLS, as TLS is off by default: an Oracle listener only accepts TLS once configured for it.
 */
export async function addOracleTls(knex: Knex): Promise<void> {
  await addTlsSettings(knex, 'oracle', { sslMode: false, certificateValidation: 'standard', trustedCertificateId: null });
}

/** Adds these TLS settings to the connection settings of the South connectors and history queries of this type */
async function addTlsSettings(knex: Knex, southType: string, tlsSettings: Record<string, unknown>): Promise<void> {
  const add = async (table: string, typeColumn: string, settingsColumn: string) => {
    const rows = await knex(table).select<Array<Record<string, string>>>('id', settingsColumn).where(typeColumn, southType);
    for (const row of rows) {
      const settings = JSON.parse(row[settingsColumn]) as { connectionSettings?: Record<string, unknown> };
      if (!settings.connectionSettings || 'sslMode' in settings.connectionSettings) continue;
      settings.connectionSettings = { ...settings.connectionSettings, ...tlsSettings };
      await knex(table)
        .where('id', row.id)
        .update({ [settingsColumn]: JSON.stringify(settings) });
    }
  };
  await add(SOUTH_CONNECTORS_TABLE, 'type', 'settings');
  await add(HISTORY_QUERIES_TABLE, 'south_type', 'south_settings');
}

/**
 * The "Trust server certificate" switch of the MSSQL South is replaced by the `certificateValidation` of the TLS connectors
 * (see `toMSSQLCertificateValidation`): the connectors and history queries encrypting their connections with the switch on
 * keep accepting any certificate (`none`), the others keep the standard validation. Encryption stays as it was.
 */
export async function useMSSQLCertificateValidation(knex: Knex): Promise<void> {
  for (const [table, typeColumn, settingsColumn] of [
    [SOUTH_CONNECTORS_TABLE, 'type', 'settings'],
    [HISTORY_QUERIES_TABLE, 'south_type', 'south_settings']
  ] as const) {
    const rows = await knex(table).select<Array<Record<string, string>>>('id', settingsColumn).where(typeColumn, 'mssql');
    for (const row of rows) {
      const converted = toMSSQLCertificateValidation(JSON.parse(row[settingsColumn]));
      if (converted) {
        await knex(table)
          .where('id', row.id)
          .update({ [settingsColumn]: JSON.stringify(converted) });
      }
    }
  }
}

/**
 * The MQTT connectors and the North MQTT of the history queries authenticating with a certificate read it and its private
 * key from two files, unencrypted, out of the certificate store: they now present a certificate of the store, with the
 * `client-authentication` purpose (see `toMQTTClientCertificateSettings`). The files are imported into the store, the
 * private key encrypted, as a certificate named after the first connector using them, and selected by every connector
 * using the same files. A certificate already in the store as a key pair is selected instead (gaining the purpose, and the
 * private key of the files when imported without it); a revoked one is not. Only the certificates of the certificate file
 * are imported, not a private key it may hold too.
 *
 * When the files cannot be imported (missing, unreadable, a key not matching the certificate, a certificate revoked...),
 * the connector selects no certificate, and cannot connect until a user selects one: it was not connecting anyway when
 * the files could not be read, as they are read the same way. The connector stays as it was (enabled or not), the
 * migration warns about it, and so do its logs at each connection and the security warnings of the home page.
 */
export async function moveMQTTClientCertificatesToStore(knex: Knex): Promise<void> {
  // the certificates imported, by their files (several connectors may use the same files), or why they could not be
  const imported = new Map<string, { certificateId: string } | { error: string }>();
  let securityKey: Buffer | null | undefined;
  for (const [table, typeColumn, settingsColumn, owner] of [
    [SOUTH_CONNECTORS_TABLE, 'type', 'settings', 'South connector'],
    [NORTH_CONNECTORS_TABLE, 'type', 'settings', 'North connector'],
    [HISTORY_QUERIES_TABLE, 'north_type', 'north_settings', 'North of the history query']
  ] as const) {
    const rows = await knex(table).select<Array<Record<string, string>>>('id', 'name', settingsColumn).where(typeColumn, 'mqtt');
    for (const row of rows) {
      const settings = JSON.parse(row[settingsColumn]);
      const files = getMQTTClientCertificateFiles(settings);
      let certificateId: string | null = null;
      if (files) {
        const key = `${files.certFilePath}\n${files.keyFilePath}`;
        if (!imported.has(key)) {
          try {
            if (securityKey === undefined) securityKey = await readSecurityKey(knex);
            imported.set(key, {
              certificateId: await importClientCertificate(knex, files, `${row.name} (MQTT client certificate)`, securityKey)
            });
          } catch (error: unknown) {
            imported.set(key, { error: (error as Error).message });
          }
        }
        const result = imported.get(key)!;
        if ('certificateId' in result) {
          certificateId = result.certificateId;
        } else {
          // each connector using these files is named, not only the first one
          console.warn(
            `The certificate files of the MQTT certificate authentication of ${owner} "${row.name}" (${files.certFilePath}, ` +
              `${files.keyFilePath}) could not be imported into the certificate store (${result.error}): ` +
              'it cannot connect until a certificate of the store is selected in its authentication settings'
          );
        }
      } else if (settings.authentication?.type === 'cert' && 'certFilePath' in settings.authentication) {
        console.warn(
          `${owner} "${row.name}" authenticates with a certificate without its files: select a certificate of the store in ` +
            'its authentication settings'
        );
      }
      const converted = toMQTTClientCertificateSettings(settings, certificateId);
      if (converted) {
        await knex(table)
          .where('id', row.id)
          .update({ [settingsColumn]: JSON.stringify(converted) });
      }
    }
  }
}

/**
 * Imports the certificate (followed by its chain or not) and the private key of an MQTT connector into the store, as
 * `CertificateService.import` does: its id, or the one of the same certificate already in the store as a key pair.
 * Throws when the files cannot be read or do not match, or the certificate is revoked in the store.
 */
async function importClientCertificate(
  knex: Knex,
  files: { certFilePath: string; keyFilePath: string },
  name: string,
  securityKey: Buffer | null
): Promise<string> {
  // only the certificate blocks: a file holding the private key too (the same file for both) must not leave it in the chain
  const [leaf, ...chain] = certificateContentToPem(readFileSync(path.resolve(files.certFilePath))).match(PEM_CERTIFICATE_BLOCKS) ?? [];
  if (!leaf) {
    throw new Error(`no certificate in ${files.certFilePath}`);
  }
  const certificate = readCertificate(leaf);
  const privateKey = privateKeyContentToPem(readFileSync(path.resolve(files.keyFilePath)), null);
  assertKeyMatchesCertificate(certificate.pem, privateKey);

  const fingerprint = new crypto.X509Certificate(certificate.pem).fingerprint256;
  const entries = await knex(CERTIFICATES_TABLE)
    .select<Array<Record<string, string | null>>>('id', 'name', 'kind', 'status', 'purposes', 'certificate', 'private_key')
    .where('format', 'x509');
  for (const entry of entries) {
    if (fingerprintOf(entry.certificate!) !== fingerprint) continue;
    if (entry.status === 'revoked') {
      throw new Error(`the certificate is revoked in the store, as "${entry.name}"`);
    }
    if (entry.kind === 'key-pair') {
      const purposes: Array<string> = JSON.parse(entry.purposes!);
      const update: Record<string, string> = {};
      if (!purposes.includes('client-authentication')) {
        update.purposes = JSON.stringify([...purposes, 'client-authentication']);
      }
      // an entry imported without its private key (a configuration import) gains the one of the files
      if (!entry.private_key) {
        if (!securityKey) {
          throw new Error('no crypto settings to encrypt the private key');
        }
        update.private_key = encryptWithAesGcm(securityKey, privateKey);
      }
      if (Object.keys(update).length > 0) {
        await knex(CERTIFICATES_TABLE).where('id', entry.id).update(update);
      }
      return entry.id!;
    }
  }

  if (!securityKey) {
    throw new Error('no crypto settings to encrypt the private key');
  }
  const id = generateRandomId(6);
  await knex(CERTIFICATES_TABLE).insert({
    id,
    name,
    description: `Client certificate of the MQTT certificate authentication, imported from ${files.certFilePath} and ${files.keyFilePath}`,
    kind: 'key-pair',
    format: 'x509',
    purposes: JSON.stringify(['client-authentication']),
    status: 'active',
    public_key: certificate.publicKeyPem,
    private_key: encryptWithAesGcm(securityKey, privateKey),
    certificate: certificate.pem,
    certificate_chain: chain.length > 0 ? chain.join('\n') : null,
    expiry: certificate.expiry,
    created_by: 'system',
    updated_by: 'system'
  });
  return id;
}

/** The SHA-256 fingerprint of a certificate of the store, `null` when it cannot be parsed */
const fingerprintOf = (pem: string): string | null => {
  try {
    return new crypto.X509Certificate(pem).fingerprint256;
  } catch {
    return null;
  }
};

/**
 * The key the secrets are encrypted with, in crypto.db next to oibus.db (whether its crypto migration of 4.0.0 ran or not):
 * `null` when it is missing (an in-memory database, or no crypto.db yet)
 */
async function readSecurityKey(knex: Knex): Promise<Buffer | null> {
  const filename: unknown = (knex.client.config.connection as { filename?: unknown } | undefined)?.filename;
  if (typeof filename !== 'string' || filename === ':memory:') return null;
  const cryptoDatabasePath = path.resolve(path.dirname(filename), 'crypto.db');
  const engine = await knex(ENGINES_TABLE).first('id');
  if (!engine || !existsSync(cryptoDatabasePath)) return null;
  const database = new Database(cryptoDatabasePath, { readonly: true });
  try {
    const settings = database.prepare('SELECT security_key FROM crypto WHERE id = ?;').get(engine.id) as
      { security_key: string } | undefined;
    return settings ? Buffer.from(settings.security_key, 'base64') : null;
  } finally {
    database.close();
  }
}

/**
 * Encrypts a text with AES-256-GCM, as EncryptionService does (it is not initialized while the migrations run): the base64
 * of a random nonce, the ciphertext and the authentication tag, with a key derived from the stored one
 */
const encryptWithAesGcm = (securityKey: Buffer, plainText: string): string => {
  const key = Buffer.from(crypto.hkdfSync('sha256', securityKey, Buffer.alloc(0), 'oibus-secret-encryption-aes-256-gcm', 32));
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, encrypted, cipher.getAuthTag()]).toString('base64');
};

/**
 * The standard validation of the certificate of a server trusts the certification authorities of
 * `engines.standard_certificate_authorities`: the ones bundled with Node.js only for every OIBus upgraded, as before (a new
 * OIBus trusts the ones of the operating system too).
 */
export async function addStandardCertificateAuthorities(knex: Knex): Promise<void> {
  await knex.schema.alterTable(ENGINES_TABLE, table => {
    table.string('standard_certificate_authorities').notNullable().defaultTo('bundled');
  });
}

/**
 * Where an entry of the store comes from (`certificates.origin`): every existing one was added to the store (`oibus`). A
 * certification authority of Node.js or of the operating system revoked in OIBus is an entry of the store too, while it is
 * revoked.
 */
export async function addCertificateOrigin(knex: Knex): Promise<void> {
  await knex.schema.alterTable(CERTIFICATES_TABLE, table => {
    table.string('origin').notNullable().defaultTo('oibus');
  });
}

/**
 * The certification authorities through which the registration last reached OIAnalytics
 * (`registrations.reached_authorities`, JSON), so that they cannot be revoked even before it reaches it again after a restart
 */
export async function addRegistrationReachedAuthorities(knex: Knex): Promise<void> {
  await knex.schema.alterTable(REGISTRATIONS_TABLE, table => {
    table.text('reached_authorities').nullable();
  });
}

/**
 * The web server sends the `Strict-Transport-Security` header only when `engines.strict_transport_security` is set: off for
 * every OIBus, as browsers then refuse to reach its host name without HTTPS, on any port.
 */
export async function addStrictTransportSecurity(knex: Knex): Promise<void> {
  await knex.schema.alterTable(ENGINES_TABLE, table => {
    table.boolean('strict_transport_security').notNullable().defaultTo(false);
  });
}

/**
 * The proxy server forwards requests only to the destinations of `engines.proxy_allowed_destinations` (a JSON array of
 * `{ host, port, description }`), and refuses every request when there is none. A proxy server enabled before keeps
 * forwarding requests to every destination (`*`) instead: the OIBus instances using it keep working.
 */
export async function addProxyAllowedDestinations(knex: Knex): Promise<void> {
  await knex.schema.alterTable(ENGINES_TABLE, table => {
    table.text('proxy_allowed_destinations').notNullable().defaultTo('[]');
  });
  await knex(ENGINES_TABLE)
    .where('proxy_enabled', 1)
    .update({
      proxy_allowed_destinations: JSON.stringify([
        { host: '*', port: null, description: 'Every destination, allowed by the upgrade to OIBus 4.0' }
      ])
    });
}

/**
 * The security policies node-opcua has no implementation of (Basic128, Basic192, Basic192Rsa15 and Basic256Rsa15, which
 * are not OPC UA policies, and the PubSub ones, which do not secure a client/server connection) are removed: it refused
 * to open a secure channel with them. The OPC UA South and North connectors and history queries using one switch to
 * Basic256Sha256, the policy most servers offer.
 */
export async function replaceUnsupportedOPCUASecurityPolicies(knex: Knex): Promise<void> {
  const replace = async (table: string, idColumn: string, typeColumn: string, settingsColumn: string) => {
    const rows = await knex(table).select<Array<Record<string, string>>>(idColumn, settingsColumn).where(typeColumn, 'opcua');
    for (const row of rows) {
      const settings = JSON.parse(row[settingsColumn]) as { securityPolicy?: string | null };
      if (!settings.securityPolicy || !UNSUPPORTED_OPCUA_SECURITY_POLICIES.includes(settings.securityPolicy)) continue;
      settings.securityPolicy = OPCUA_SECURITY_POLICY_REPLACEMENT;
      await knex(table)
        .where(idColumn, row[idColumn])
        .update({ [settingsColumn]: JSON.stringify(settings) });
    }
  };
  await replace(SOUTH_CONNECTORS_TABLE, 'id', 'type', 'settings');
  await replace(NORTH_CONNECTORS_TABLE, 'id', 'type', 'settings');
  await replace(HISTORY_QUERIES_TABLE, 'id', 'south_type', 'south_settings');
  await replace(HISTORY_QUERIES_TABLE, 'id', 'north_type', 'north_settings');
}

/**
 * Introduces the API tokens, with which scripts and integrations call the public API without the password of a user:
 *  1. A new `api_tokens` table. A token belongs to a user (deleted with them) and has a name unique for that user. Its
 *     secret is never stored: only its SHA-256 hash (`secret_hash`, by which a request finds its token) and its first
 *     characters (`prefix`), shown to tell the tokens apart. `scopes` is a JSON array of what the token may do,
 *     `expires_at` is null for a token that never expires, and `last_used_at`/`last_used_address` record its last use.
 *  2. `audit_logs.api_token_name`, the name of the API token a change was made with (null for the other changes).
 */
export async function addApiTokens(knex: Knex): Promise<void> {
  await knex.schema.createTable(API_TOKENS_TABLE, table => {
    table.string('id', 36).primary();
    table.string('name').notNullable();
    table.string('user_id').notNullable().references('id').inTable(USERS_TABLE).onDelete('CASCADE');
    table.string('prefix').notNullable();
    table.string('secret_hash').notNullable().unique();
    table.text('scopes').notNullable();
    table.string('expires_at').nullable();
    table.string('last_used_at').nullable();
    table.string('last_used_address').nullable();
    table.string('created_by');
    table.string('updated_by');
    table.string('created_at').notNullable();
    table.string('updated_at').notNullable();
    table.unique(['user_id', 'name']);
  });
  await knex.schema.alterTable(AUDIT_LOGS_TABLE, table => {
    table.string('api_token_name').nullable();
  });
}

/**
 * Stores the sessions of the web UI, so that a session can be ended (logout, or by a user from the sessions of the
 * users) before its token expires: a new `user_sessions` table. A session belongs to a user (deleted with them), and its
 * token carries its id: a token whose session no longer exists is refused. `password_fingerprint` is the fingerprint of
 * the password hash of the user when the session started: a password changed since ends the session. `user_agent` is
 * the browser the session started from, and `last_used_at`/`last_used_address` record its last use.
 *
 * The tokens issued before have no session: their users sign in again.
 */
export async function addUserSessions(knex: Knex): Promise<void> {
  await knex.schema.createTable(USER_SESSIONS_TABLE, table => {
    table.string('id', 36).primary();
    table.string('user_id').notNullable().references('id').inTable(USERS_TABLE).onDelete('CASCADE');
    table.string('password_fingerprint').notNullable();
    table.string('user_agent').nullable();
    table.string('created_at').notNullable();
    table.string('expires_at').notNullable();
    table.string('last_used_at').nullable();
    table.string('last_used_address').nullable();
  });
}

/**
 * The security warnings of the engine a user ignores, hidden from them in the web UI. A warning about a certificate is
 * ignored for that certificate (`reference`, empty for a warning about no certificate): it shows again for another one.
 */
export async function addUserIgnoredWarnings(knex: Knex): Promise<void> {
  await knex.schema.createTable(USER_IGNORED_WARNINGS_TABLE, table => {
    table.string('user_id').notNullable().references('id').inTable(USERS_TABLE).onDelete('CASCADE');
    table.string('warning').notNullable();
    table.string('reference').notNullable().defaultTo('');
    table.string('ignored_at').notNullable();
    table.primary(['user_id', 'warning', 'reference']);
  });
}

async function moveCachingSettingsToGroups(knex: Knex): Promise<void> {
  await knex.schema.alterTable(SOUTH_ITEM_GROUPS_TABLE, table => {
    table.string('threshold_type').nullable();
    table.float('threshold').nullable();
    table.float('range_low').nullable();
    table.float('range_high').nullable();
    table.integer('max_caching_interval').nullable();
  });

  const rows = await knex(GROUP_ITEMS_TABLE)
    .join(SOUTH_ITEMS_TABLE, `${SOUTH_ITEMS_TABLE}.id`, `${GROUP_ITEMS_TABLE}.item_id`)
    .select<Array<Record<string, string | number | null>>>(
      `${GROUP_ITEMS_TABLE}.group_id`,
      `${SOUTH_ITEMS_TABLE}.id`,
      ...GROUP_CACHING_COLUMNS.map(column => `${SOUTH_ITEMS_TABLE}.${column}`)
    )
    .orderBy(`${SOUTH_ITEMS_TABLE}.id`);
  const rowsByGroup = new Map<string, Array<Record<string, string | number | null>>>();
  for (const row of rows) {
    rowsByGroup.set(row.group_id as string, [...(rowsByGroup.get(row.group_id as string) ?? []), row]);
  }

  for (const [groupId, items] of rowsByGroup) {
    const groupSettings = Object.fromEntries(
      GROUP_CACHING_COLUMNS.map(column => [column, mostCommonValue(items.map(item => item[column]))])
    );
    await knex(SOUTH_ITEM_GROUPS_TABLE).where('id', groupId).update(groupSettings);
    for (const item of items) {
      const sameAsGroup = ITEM_OVERRIDE_COLUMNS.filter(column => item[column] !== null && item[column] === groupSettings[column]);
      if (sameAsGroup.length > 0) {
        await knex(SOUTH_ITEMS_TABLE)
          .where('id', item.id)
          .update(Object.fromEntries(sameAsGroup.map(column => [column, null])));
      }
    }
  }
}

/** The value most of the given ones are, the first of them on a tie; null when none is set */
function mostCommonValue(values: Array<string | number | null>): string | number | null {
  const counts = new Map<string | number, number>();
  for (const value of values) {
    if (value !== null) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  let result: string | number | null = null;
  for (const [value, count] of counts) {
    if (result === null || count > counts.get(result)!) result = value;
  }
  return result;
}

/**
 * The destinations of the proxy server, the warnings ignored, the sessions and the API tokens are removed. Every item of a group syncs with it again. Their own settings, emptied, are not restored.
 * The groups lose their caching settings but the caching strategy. The OPC UA security policies replaced are not
 * restored, the MySQL and Oracle connectors keep their TLS settings, and the "Trust server certificate" switch of the MSSQL
 * connectors is not restored either, nor the certificate files of the MQTT connectors (their certificates stay in the store).
 */
export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(USER_IGNORED_WARNINGS_TABLE);
  await knex.schema.dropTableIfExists(USER_SESSIONS_TABLE);
  await knex.schema.alterTable(ENGINES_TABLE, table => {
    table.dropColumn('standard_certificate_authorities');
    table.dropColumn('strict_transport_security');
    table.dropColumn('proxy_allowed_destinations');
    table.dropColumn('log_loki_certificate_validation');
    table.dropColumn('log_loki_trusted_certificate_id');
    table.dropColumn('log_syslog_certificate_validation');
    table.dropColumn('log_syslog_trusted_certificate_id');
    table.dropColumn('log_syslog_client_certificate_id');
  });
  // the certification authorities of Node.js or of the operating system revoked stay revoked entries of the store
  await knex.schema.alterTable(CERTIFICATES_TABLE, table => {
    table.dropColumn('origin');
  });
  await knex.schema.alterTable(REGISTRATIONS_TABLE, table => {
    table.dropColumn('reached_authorities');
  });
  await knex.schema.alterTable(AUDIT_LOGS_TABLE, table => {
    table.dropColumn('api_token_name');
  });
  await knex.schema.dropTableIfExists(API_TOKENS_TABLE);
  await knex.schema.alterTable(SOUTH_ITEM_GROUPS_TABLE, table => {
    table.dropColumns(...GROUP_CACHING_COLUMNS);
  });
  await knex.schema.alterTable(SOUTH_ITEMS_TABLE, table => {
    table.integer('sync_with_group').notNullable().defaultTo(0);
  });
  await knex(SOUTH_ITEMS_TABLE).whereIn('id', knex(GROUP_ITEMS_TABLE).select('item_id')).update({ sync_with_group: 1 });
}
