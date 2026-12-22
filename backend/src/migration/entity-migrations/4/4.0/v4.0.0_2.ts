import type { Knex } from 'knex';

import { encryptWithAesGcm, readSecurityKey } from './v4.0.0_1';

const NORTH_TRANSFORMERS_TABLE = 'north_transformers';
const HISTORY_QUERY_TRANSFORMERS_TABLE = 'history_query_transformers';
const TRANSFORMERS_TABLE = 'transformers';
const AUDIT_LOGS_TABLE = 'audit_logs';
const COMMANDS_TABLE = 'commands';

type JsonRecord = Record<string, unknown>;

/** An attribute of the manifest of a custom transformer, which was not validated */
interface ManifestAttribute {
  type?: string;
  key?: string;
  attributes?: Array<ManifestAttribute>;
  rootAttribute?: ManifestAttribute;
}

const isRecord = (value: unknown): value is JsonRecord => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Encrypts the secret options of the custom transformers of the North connectors and of the history queries, which were
 * saved in clear, and removes them from the audit log and from the commands of OIAnalytics already executed.
 */
export async function up(knex: Knex): Promise<void> {
  await encryptSecretOptions(knex);
  await removeSecretOptionsFromAuditLogs(knex);
  await removeSecretOptionsFromCommands(knex);
}

export async function encryptSecretOptions(knex: Knex): Promise<void> {
  let securityKey: Buffer | null | undefined;
  for (const table of [NORTH_TRANSFORMERS_TABLE, HISTORY_QUERY_TRANSFORMERS_TABLE]) {
    const rows = await knex(`${table} as link`)
      .join(`${TRANSFORMERS_TABLE} as transformer`, 'transformer.id', 'link.transformer_id')
      .where('transformer.type', 'custom')
      .select<Array<{ id: string; options: string | null; name: string; custom_manifest: string | null }>>(
        'link.id',
        'link.options',
        'transformer.name',
        'transformer.custom_manifest'
      );
    for (const row of rows) {
      const options: unknown = JSON.parse(row.options || '{}');
      const manifest = JSON.parse(row.custom_manifest || '{}') as ManifestAttribute;
      if (securityKey === undefined && replaceSecrets(options, manifest, () => '')) {
        securityKey = await readSecurityKey(knex);
      }
      const key = securityKey;
      const encrypted = replaceSecrets(options, manifest, secret => (key ? encryptWithAesGcm(key, secret) : ''));
      if (!encrypted) continue;
      if (!key) {
        console.warn(`No crypto settings to encrypt the secret options of the custom transformer "${row.name}": they must be set again`);
      }
      await knex(table)
        .where('id', row.id)
        .update({ options: JSON.stringify(encrypted) });
    }
  }
}

/** The snapshots of a transformer, or of the connector or history query it belongs to, hold its manifest and its options */
export async function removeSecretOptionsFromAuditLogs(knex: Knex): Promise<void> {
  const logs = await knex(AUDIT_LOGS_TABLE)
    .whereIn('entity_type', ['north_transformer', 'history_query_transformer', 'north_connector', 'history_query'])
    .andWhere(builder => builder.where('previous_state', 'like', '%"customManifest"%').orWhere('new_state', 'like', '%"customManifest"%'))
    .select<Array<{ id: string }>>('id');
  // One at a time: a snapshot can be large
  for (const { id } of logs) {
    const log = (await knex(AUDIT_LOGS_TABLE).where('id', id).first('previous_state', 'new_state')) as Record<string, string | null>;
    const update = Object.fromEntries(
      Object.entries(log).flatMap(([column, state]) => {
        const redacted = state ? withoutSecretOptions(JSON.parse(state)) : null;
        return redacted ? [[column, JSON.stringify(redacted)]] : [];
      })
    );
    if (Object.keys(update).length > 0) {
      await knex(AUDIT_LOGS_TABLE).where('id', id).update(update);
    }
  }
}

/**
 * The commands still to be executed keep their content: OIBus removes the secret options once they are executed, or
 * refused. All the options of a transformer which no longer exists are removed, as the secret ones are not known.
 */
export async function removeSecretOptionsFromCommands(knex: Knex): Promise<void> {
  const transformers = await knex(TRANSFORMERS_TABLE).select<Array<{ id: string; custom_manifest: string | null }>>(
    'id',
    'custom_manifest'
  );
  const manifests = new Map(
    transformers.map(({ id, custom_manifest }) => [id, JSON.parse(custom_manifest || '{}') as ManifestAttribute] as const)
  );
  const filterOptions = (transformerId: string, options: unknown): unknown => {
    const manifest = manifests.get(transformerId);
    return manifest ? (replaceSecrets(options, manifest, () => '') ?? options) : {};
  };
  const filter = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(filter);
    if (!isRecord(value)) return value;
    const filtered = Object.fromEntries(Object.entries(value).map(([key, element]) => [key, filter(element)]));
    return typeof value.transformerId === 'string' && isRecord(value.options)
      ? { ...filtered, options: filterOptions(value.transformerId, value.options) }
      : filtered;
  };

  const commands = await knex(COMMANDS_TABLE)
    .whereNotIn('status', ['RETRIEVED', 'RUNNING'])
    .andWhere('command_content', 'like', '%"options"%')
    .select<Array<{ id: string }>>('id');
  // One at a time: a content can be large
  for (const { id } of commands) {
    const command = (await knex(COMMANDS_TABLE).where('id', id).first('type', 'transformer_id', 'command_content')) as Record<
      string,
      string
    >;
    const content: unknown = JSON.parse(command.command_content);
    const filtered = filter(content);
    if (isRecord(content) && isRecord(filtered)) {
      if (command.type === 'test-transformer' && isRecord(content.options)) {
        filtered.options = filterOptions(command.transformer_id, content.options);
      } else if (command.type === 'test-custom-transformer' && isRecord(content.command) && isRecord(content.testRequest)) {
        const { options } = content.testRequest;
        const manifest = (content.command.customManifest ?? {}) as ManifestAttribute;
        filtered.testRequest = { ...content.testRequest, options: replaceSecrets(options, manifest, () => '') ?? options };
      }
    }
    const updated = JSON.stringify(filtered);
    if (updated !== JSON.stringify(content)) {
      await knex(COMMANDS_TABLE).where('id', id).update({ command_content: updated });
    }
  }
}

/** A snapshot without the secret options of its transformers, null when it has none */
function withoutSecretOptions(state: unknown): JsonRecord | null {
  if (!isRecord(state)) return null;
  let changed = false;
  const redact = (element: unknown): unknown => {
    const manifest = isRecord(element) && isRecord(element.transformer) ? element.transformer.customManifest : null;
    const options = isRecord(element) && isRecord(manifest) ? replaceSecrets(element.options, manifest, () => '') : null;
    if (!options) return element;
    changed = true;
    return { ...(element as JsonRecord), options };
  };
  const redacted = redact(state) as JsonRecord;
  for (const key of ['transformers', 'northTransformers']) {
    if (Array.isArray(redacted[key])) {
      redacted[key] = redacted[key].map(redact);
    }
  }
  return changed ? redacted : null;
}

/** The options with their secrets which are not empty replaced, null when there is none */
function replaceSecrets(options: unknown, manifest: ManifestAttribute, replace: (secret: string) => string): JsonRecord | null {
  if (!isRecord(options)) return null;
  const result = { ...options };
  let changed = false;
  for (const attribute of manifest.attributes ?? []) {
    const key = attribute.key ?? '';
    const value = result[key];
    let replaced: unknown = null;
    if (attribute.type === 'secret') {
      // The options are not validated: a secret may be a number or a boolean, saved as a text from now on
      const secret = typeof value === 'string' ? value : JSON.stringify(value ?? null);
      replaced = secret && secret !== 'null' ? replace(secret) : null;
    } else if (attribute.type === 'proxy') {
      replaced = replaceSecrets(value, { attributes: [{ type: 'secret', key: 'password' }] }, replace);
    } else if (attribute.type === 'object') {
      replaced = replaceSecrets(value, attribute, replace);
    } else if (attribute.type === 'array' && Array.isArray(value)) {
      const elements = value.map(element => replaceSecrets(element, attribute.rootAttribute ?? {}, replace));
      replaced = elements.some(Boolean) ? value.map((element, index) => elements[index] ?? element) : null;
    }
    if (replaced !== null) {
      result[key] = replaced;
      changed = true;
    }
  }
  return changed ? result : null;
}

/** The secret options stay encrypted, and are not restored in the audit log */
export async function down(_knex: Knex): Promise<void> {
  // Nothing to do
}
