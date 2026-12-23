import path from 'node:path';

import type { AllowedAddress } from '../../../../../shared/model/domain/engine.model';
import { getAllowedAddressFamily } from '../../../../../shared/model/domain/engine.model';

import fileToFileManifest from '../../../../transformers/file/file-to-file/manifest';
import fileToMqttManifest from '../../../../transformers/file/file-to-mqtt/manifest';
import fileToOianalyticsManifest from '../../../../transformers/file/file-to-oianalytics/manifest';
import fileToRecordListManifest from '../../../../transformers/file/file-to-record-list/manifest';
import recordListToFileManifest from '../../../../transformers/record-list/record-list-to-file/manifest';
import recordListToModbusManifest from '../../../../transformers/record-list/record-list-to-modbus/manifest';
import recordListToMqttManifest from '../../../../transformers/record-list/record-list-to-mqtt/manifest';
import recordListToOianalyticsManifest from '../../../../transformers/record-list/record-list-to-oianalytics/manifest';
import recordListToOpcuaManifest from '../../../../transformers/record-list/record-list-to-opcua/manifest';
import { generateRandomId } from '../../../utils';
import { describeCertificate, purposesFromExtendedKeyUsages } from '../../../utils-certificate';
import type { ConfigUpgrade, JsonObject } from '../config-upgrade';
import { forEachHistoryQuery, forEachHistoryQueryItem, forEachNorth, forEachSouth, forEachSouthItem } from '../config-upgrade';
import { expressionToOperations } from './expression-operations';
import type { Passthrough, RoutingPlan } from './passthrough-transformers';
import {
  FILE_PASSTHROUGH,
  IGNORE_FUNCTION_NAME,
  ISO_FUNCTION_NAME,
  passthroughFor,
  planRouting,
  planSourceRouting,
  sendsFiles,
  SETPOINT_PASSTHROUGH,
  southContentType
} from './passthrough-transformers';

/**
 * The 4.0.0 changes to the configuration, shared with the entity migration doing the same to existing
 * installs (`migration/entity-migrations/4/4.0/v4.0.0.ts`, which documents each of them).
 *
 * Unlike its migration, the step only rewrites what is still in the old shape: an export from a
 * 4.0.0 pre-release is upgraded by it too, and may already have (part of) the new one.
 */

// The SQL-family souths reworked to emit 'record-list' content instead of pre-serialized CSV. With a remote agent
// (always for OLEDB, optional for ODBC), only the reference field was formatted (see `toRemoteAgentReferenceField`).
export const SQL_SOUTH_TYPES = ['mysql', 'postgresql', 'mssql', 'oracle', 'sqlite', 'odbc', 'oledb'];

/**
 * Whether the south queries its database through the OIBus remote agent. The agent only formats the reference date
 * time field (now sent as an ISO string), and leaves the other fields as they are.
 */
export function usesRemoteAgent(southType: string, southSettings: { remoteAgent?: unknown } | null | undefined): boolean {
  return southType === 'oledb' || (southType === 'odbc' && southSettings?.remoteAgent === true);
}

// "IoT family" south connector types at 4.0.0: the only ones for which a per-item caching strategy
// is meaningful, defaulted to 'allValues'.
export const IOT_FAMILY_SOUTH_TYPES = ['opcua', 'modbus', 'ads', 'opc', 's7', 'mqtt'];

/** South types supporting history queries, whose items and groups gain an empty interval strategy. */
export const HISTORY_SOUTH_TYPES = [
  'bacnet',
  'influxdb',
  'mongodb',
  'mssql',
  'mysql',
  'odbc',
  'oianalytics',
  'oledb',
  'opc',
  'opcua',
  'oracle',
  'osisoft-pi',
  'postgresql',
  'rest',
  'sqlite'
];

// Standard transformers producing 'oianalytics' content, which gain the `referenceProcess` option.
export const OIANALYTICS_TRANSFORMER_FUNCTION_NAMES = ['time-values-to-oianalytics', 'json-to-oianalytics'];

export const RECORD_LIST_TO_CSV_FUNCTION_NAME = 'record-list-to-csv';

/**
 * The CSV delimiter of the converted options, the default one when missing. The non-breaking space is no longer a CSV
 * delimiter: the pipe replaces it.
 */
export const toCsvDelimiter = (delimiter: unknown, defaultDelimiter: string): unknown =>
  delimiter === 'NON_BREAKING_SPACE' ? 'PIPE' : (delimiter ?? defaultDelimiter);

interface OldDateTimeField {
  fieldName: string;
  useAsReference: boolean;
  type: string;
  timezone?: string | null;
  format?: string | null;
  locale?: string | null;
}

// The date types without time zone, which the drivers return as if they were in UTC: read in the time zone of the field
const LOCAL_DATE_TIME_TYPES = ['date', 'small-date-time', 'date-time', 'date-time-2'];
// The other date types the drivers return as a date, which are instants
const INSTANT_DATE_TIME_TYPES = ['date-time-offset', 'timestamp', 'timestamptz'];

interface OldSerialization {
  type: 'csv';
  filename: string;
  delimiter: string;
  compression: boolean;
  outputTimestampFormat: string;
  outputTimezone: string;
}

export interface OldSqlItemSettings {
  dateTimeFields?: Array<OldDateTimeField> | null;
  serialization?: OldSerialization;
  [key: string]: unknown;
}

/**
 * Converts one SQL item's old settings: drops `dateTimeFields`/`serialization`, adds `trackingInstant`
 * derived from whichever dateTimeFields entry (if any) had `useAsReference: true`.
 */
export function toNewSqlItemSettings(oldSettings: OldSqlItemSettings): Record<string, unknown> {
  const { dateTimeFields: _dateTimeFields, serialization: _serialization, ...rest } = oldSettings;
  const referenceField = oldSettings.dateTimeFields?.find(field => field.useAsReference) ?? null;
  return {
    ...rest,
    trackingInstant: referenceField
      ? {
          trackInstant: true,
          fieldName: referenceField.fieldName,
          dateTimeInput: {
            type: referenceField.type,
            ...toDateTimeSettings(referenceField, ['timezone', 'format', 'locale'])
          }
        }
      : { trackInstant: false }
  };
}

/**
 * The timezone, format and locale of an old date time field under the given keys: kept only for the types using them (the
 * string type, and the dates without time zone for the timezone), and only when set. The forms leave them out otherwise,
 * and the API rejects them as null.
 */
function toDateTimeSettings(field: OldDateTimeField, keys: [string, string, string]): Record<string, string> {
  const settings: Record<string, string> = {};
  const usesTimezone = field.type === 'string' || LOCAL_DATE_TIME_TYPES.includes(field.type);
  const values = [usesTimezone ? field.timezone : null, ...(field.type === 'string' ? [field.format, field.locale] : [])];
  values.forEach((value, index) => {
    if (value != null) settings[keys[index]] = value;
  });
  return settings;
}

/** The date time format of the dates of the drivers, given to the operations of a field as ISO strings */
const DRIVER_DATE_FORMAT = "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'";

/**
 * How the transformer reads a field the driver returns as a date, given to its operations as an ISO string in UTC. They
 * have no type for the dates:
 * - a date without time zone is read as a string, its `Z` left out, in the timezone of the field;
 * - an instant is read as an ISO string.
 */
function toDriverDateField(field: OldDateTimeField): OldDateTimeField {
  if (LOCAL_DATE_TIME_TYPES.includes(field.type)) {
    return { ...field, type: 'string', format: DRIVER_DATE_FORMAT, timezone: field.timezone ?? 'UTC' };
  }
  return INSTANT_DATE_TIME_TYPES.includes(field.type) ? { ...field, type: 'iso-string' } : field;
}

/**
 * The date time format of the `datetime` columns sent by the OLEDB South (`@oibus/oledb` package): ISO strings without
 * offset, in the time zone of the source.
 */
export const OLEDB_DATE_TIME_FORMAT = "yyyy-MM-dd'T'HH:mm:ss.SSS";

/**
 * How the transformer reads the reference field of a south that went through the remote agent, the only field the agent
 * formatted:
 * - ODBC: as an ISO string;
 * - OLEDB: the connector now sends the value of the provider, without the agent. A date time column, the usual case,
 *   comes as an ISO string without offset: it is read in the old timezone of the field (UTC when it had none), as the
 *   agent did. A UNIX epoch keeps its type: it comes as a number.
 */
function toRemoteAgentReferenceField(southType: string, field: OldDateTimeField): OldDateTimeField {
  if (southType !== 'oledb') {
    return { ...field, type: 'iso-string' };
  }
  if (field.type === 'unix-epoch' || field.type === 'unix-epoch-ms') {
    return field;
  }
  return { ...field, type: 'string', format: OLEDB_DATE_TIME_FORMAT, timezone: field.timezone ?? 'UTC' };
}

/**
 * Builds the options for a `record-list-to-csv` transformer that reproduces one SQL item's old CSV
 * output: same filename/delimiter/compression, and every old dateTimeFields entry (not just the
 * reference one — the original code rendered all of them) becomes a `fields` entry with
 * `dataType: 'datetime'`, sharing the item's old `outputTimestampFormat`/`outputTimezone`. Columns
 * with no entry in `fields` pass through unchanged, same as before.
 * The fields the driver returns as dates are read as strings (see `toDriverDateField`). Through a remote agent
 * (`remoteAgentSouthType`, see `usesRemoteAgent`), only the reference field was formatted (see
 * `toRemoteAgentReferenceField`).
 */
export function buildRecordListToCsvOptions(
  oldSettings: OldSqlItemSettings,
  remoteAgentSouthType: string | null = null
): Record<string, unknown> {
  const serialization = oldSettings.serialization;
  const dateTimeFields = (oldSettings.dateTimeFields ?? [])
    .filter(field => !remoteAgentSouthType || field.useAsReference)
    .map(field => (remoteAgentSouthType ? toRemoteAgentReferenceField(remoteAgentSouthType, field) : toDriverDateField(field)));
  return {
    filename: serialization?.filename ?? '@CurrentDate.csv',
    encoding: 'UTF_8',
    header: true,
    compression: serialization?.compression ?? false,
    delimiter: toCsvDelimiter(serialization?.delimiter, 'COMMA'),
    newline: 'LF',
    quoteChar: 'NONE',
    escapeChar: 'DOUBLE_QUOTE',
    nullValue: '',
    keepOtherFields: true,
    fields: dateTimeFields.map(field => ({
      fieldName: field.fieldName,
      columnName: null,
      dataType: 'datetime',
      fieldProcess: null,
      datetimeSettings: {
        inputType: field.type,
        ...toDateTimeSettings(field, ['inputTimezone', 'inputFormat', 'inputLocale']),
        outputType: 'string',
        // No output locale, as the old CSV export: the default one of the formatting
        outputTimezone: serialization?.outputTimezone ?? 'UTC',
        outputFormat: serialization?.outputTimestampFormat ?? 'yyyy-MM-dd HH:mm:ss.SSS'
      }
    }))
  };
}

/**
 * Whether the transformer an existing (north, item) resolves to keeps it as is once its SQL south emits
 * record lists: 'ignore' and every other transformer are a deliberate choice, but no transformer at
 * all, or 'iso' (which only behaved like the old CSV export because the south itself produced CSV
 * bytes), needs a `record-list-to-csv` transformer.
 */
export function keepsResolvedTransformer(resolvedFunctionName: string | null | undefined): boolean {
  return resolvedFunctionName !== undefined && resolvedFunctionName !== 'iso';
}

// The `time-values` data type is replaced by `record-list`: the point-based souths send point records
// (`{ pointId, timestamp, value, ...extras }`), and the standard transformers taking or producing time values are
// replaced by their record-list counterparts.
export const TIME_VALUES_TRANSFORMER_REPLACEMENTS: Record<string, { functionName: string; inputType: string; outputType: string }> = {
  'csv-to-time-values': { functionName: 'csv-to-record-list', inputType: 'any', outputType: 'record-list' },
  'time-values-to-csv': { functionName: RECORD_LIST_TO_CSV_FUNCTION_NAME, inputType: 'record-list', outputType: 'any' },
  'time-values-to-json': { functionName: 'record-list-to-json', inputType: 'record-list', outputType: 'any' },
  'time-values-to-modbus': { functionName: 'record-list-to-modbus', inputType: 'record-list', outputType: 'modbus' },
  'time-values-to-mqtt': { functionName: 'record-list-to-mqtt', inputType: 'record-list', outputType: 'mqtt' },
  'time-values-to-oianalytics': { functionName: 'record-list-to-oianalytics', inputType: 'record-list', outputType: 'oianalytics' },
  'time-values-to-opcua': { functionName: 'record-list-to-opcua', inputType: 'record-list', outputType: 'opcua' }
};

// The souths which sent time values: the OIAnalytics North sent them without transformer. It now only accepts files and
// OIAnalytics values, so their point records need a record-list-to-oianalytics transformer.
export const POINT_SOUTH_TYPES = ['ads', 'bacnet', 'modbus', 'opc', 'opcua', 'osisoft-pi', 's7'];
export const RECORD_LIST_TO_OIANALYTICS_FUNCTION_NAME = 'record-list-to-oianalytics';

/**
 * Groups the options of a record-list-to-oianalytics transformer by part of the OIAnalytics payload: the reference, the
 * timestamp and the value, each read from a field, the value now processed like the reference (without expression for
 * the existing transformers). Options already grouped are left as they are.
 */
export function toGroupedOIAnalyticsOptions(options: Record<string, unknown>): Record<string, unknown> {
  if (options.reference !== undefined) return options;
  const timestampSettings = (options.timestampSettings ?? {}) as Record<string, unknown>;
  const timestamp: Record<string, unknown> = {
    timestampField: options.timestampColumn ?? 'timestamp',
    sourceType: timestampSettings.type ?? 'iso-string',
    precision: options.precision ?? 'ms'
  };
  // The settings of the string timestamps, kept only when set: the form leaves them out for the other types
  for (const key of ['timezone', 'format', 'locale']) {
    if (timestampSettings[key] !== undefined) timestamp[key] = timestampSettings[key];
  }
  return {
    reference: { referenceField: options.pointIdColumn ?? 'pointId', referenceProcess: options.referenceProcess ?? null },
    timestamp,
    value: { valueField: options.valueColumn ?? 'value', valueProcess: null }
  };
}

/** The file transformers replacing the CSV and JSON ones: each reads both CSV and JSON files */
export const FILE_TRANSFORMER_REPLACEMENTS: Record<string, string> = {
  'csv-to-mqtt': 'file-to-mqtt',
  'csv-to-record-list': 'file-to-record-list',
  'json-to-oianalytics': 'file-to-oianalytics'
};

/**
 * Converts the options of a CSV or JSON transformer for the file transformer replacing it: how the file is read goes in
 * an `input` group, and the columns or JSONPaths become fields. csv-to-record-list sent point records: file-to-record-list
 * sends the rows with all their columns. Options already converted are returned as they are.
 */
export function toFileTransformerOptions(oldFunctionName: string, options: Record<string, unknown>): Record<string, unknown> {
  if (options.input !== undefined) return options;
  const csvInput = { fileType: 'csv', delimiter: toCsvDelimiter(options.delimiter, 'SEMI_COLON'), hasHeader: options.hasHeader ?? true };
  switch (oldFunctionName) {
    case 'csv-to-mqtt': {
      const converted: Record<string, unknown> = {
        input: csvInput,
        topicField: options.topicColumn ?? 'topic',
        payloadType: options.payloadType ?? 'object',
        valueField: options.valueColumn ?? null
      };
      if (options.datetimeSettings !== undefined) converted.datetimeSettings = options.datetimeSettings;
      if (Array.isArray(options.objectFields)) {
        converted.objectFields = (options.objectFields as Array<Record<string, unknown>>).map(({ column, ...field }) => ({
          ...field,
          field: column
        }));
      }
      return converted;
    }
    case 'json-to-oianalytics': {
      const datetimeSettings = (options.datetimeSettings ?? {}) as Record<string, unknown>;
      const timestamp: Record<string, unknown> = {
        timestampField: options.timestamp ?? 'timestamp',
        sourceType: datetimeSettings.inputType ?? 'iso-string',
        precision: datetimeSettings.outputPrecision ?? 'ms'
      };
      for (const [key, oldKey] of [
        ['timezone', 'inputTimezone'],
        ['format', 'inputFormat'],
        ['locale', 'inputLocale']
      ]) {
        if (datetimeSettings[oldKey] !== undefined) timestamp[key] = datetimeSettings[oldKey];
      }
      return {
        input: { fileType: 'json', rowIteratorPath: options.rowIteratorPath ?? '$[*]' },
        reference: { referenceField: options.pointId ?? 'pointId', referenceProcess: options.referenceProcess ?? null },
        timestamp,
        value: { valueField: options.value ?? 'value', valueProcess: null }
      };
    }
    default:
      return { input: csvInput };
  }
}

/** The file transformers replacing the CSV and JSON writers: each writes both CSV and JSON files */
export const FILE_OUTPUT_TRANSFORMER_REPLACEMENTS: Record<string, string> = {
  'json-to-csv': 'file-to-file',
  'record-list-to-csv': 'record-list-to-file',
  'record-list-to-json': 'record-list-to-file'
};

/**
 * Converts the options of a CSV or JSON writer for the file transformer replacing it: the format of the written file
 * goes in an `output` group, and the fields are renamed `field` (the read field, or JSONPath) and `name` (the written
 * column). record-list-to-json sent the records as they are, in a JSON file. Options already converted are returned as
 * they are.
 */
export function toFileOutputTransformerOptions(oldFunctionName: string, options: Record<string, unknown>): Record<string, unknown> {
  if (options.output !== undefined) return options;
  if (oldFunctionName === 'record-list-to-json') {
    return {
      output: { fileType: 'json', encoding: 'UTF_8', compression: false },
      filename: '@CurrentDate.json',
      keepOtherFields: true,
      fields: []
    };
  }
  const fromJson = oldFunctionName === 'json-to-csv';
  const converted: Record<string, unknown> = {
    output: {
      fileType: 'csv',
      encoding: options.encoding ?? 'UTF_8',
      compression: options.compression ?? false,
      header: options.header ?? true,
      delimiter: toCsvDelimiter(options.delimiter, 'COMMA'),
      newline: options.newline ?? 'LF',
      quoteChar: options.quoteChar ?? 'NONE',
      escapeChar: options.escapeChar ?? 'DOUBLE_QUOTE',
      nullValue: options.nullValue ?? ''
    },
    filename: options.filename ?? '@CurrentDate.csv',
    // json-to-csv only wrote its fields
    keepOtherFields: fromJson ? false : (options.keepOtherFields ?? true),
    fields: ((options.fields ?? []) as Array<Record<string, unknown>>).map(({ fieldName, jsonPath, columnName, ...field }) => ({
      ...field,
      field: fromJson ? jsonPath : fieldName,
      name: columnName ?? null
    }))
  };
  if (fromJson) {
    return { input: { fileType: 'json', rowIteratorPath: options.rowIteratorPath ?? '$[*]' }, ...converted };
  }
  return converted;
}

/** The data types the North File Writer no longer accepts: it only writes files */
export const FILE_WRITER_REMOVED_DATA_TYPES = ['record-list', 'setpoint'];

/**
 * The options of the file-to-file transformer replacing a file-to-record-list one on a North File Writer, which only
 * writes files: the rows of the file are written as they are in a JSON file, as the records were.
 */
export const toFileWriterFileToFileOptions = (options: Record<string, unknown>): Record<string, unknown> => ({
  input: options.input ?? { fileType: 'csv', delimiter: 'SEMI_COLON', hasHeader: true },
  output: { fileType: 'json', encoding: 'UTF_8', compression: false },
  filename: '@CurrentDate.json',
  keepOtherFields: true,
  fields: []
});

/**
 * The South OIAnalytics sends record lists (point records with their unit) instead of writing them in CSV files: the
 * `serialization` settings of its items become the options of a record-list-to-file transformer writing the same CSV
 * file (same columns, timestamp format, delimiter, name and compression).
 */
export function toOIAnalyticsItemFileOptions(serialization: Record<string, unknown>): Record<string, unknown> {
  const field = (name: string, extra: Record<string, unknown> = {}) => ({
    field: name,
    name: null,
    dataType: 'string',
    fieldProcess: null,
    ...extra
  });
  return {
    output: {
      fileType: 'csv',
      encoding: 'UTF_8',
      compression: serialization.compression ?? false,
      header: true,
      delimiter: toCsvDelimiter(serialization.delimiter, 'COMMA'),
      newline: 'CRLF',
      quoteChar: 'NONE',
      escapeChar: 'DOUBLE_QUOTE',
      nullValue: ''
    },
    filename: serialization.filename ?? '@ConnectorName-@ItemName-@CurrentDate.csv',
    keepOtherFields: false,
    fields: [
      field('pointId'),
      field('timestamp', {
        dataType: 'datetime',
        datetimeSettings: {
          inputType: 'iso-string',
          outputType: 'string',
          outputTimezone: serialization.outputTimezone ?? 'UTC',
          outputFormat: serialization.outputTimestampFormat ?? 'yyyy-MM-dd HH:mm:ss.SSS',
          outputLocale: 'en-En'
        }
      }),
      field('value'),
      field('unit')
    ]
  };
}

/** A transformer link of a South, as resolved for one of its items */
export interface SouthItemLink {
  groupId: unknown;
  itemIds: Array<unknown>;
  excludedItemIds: Array<unknown>;
}

/**
 * The link (in list order) routing the data of an item, as the North connectors do: the first link of the item, then
 * of its group, then of its whole South, a link leaving the item out being skipped.
 */
export function resolveSouthItemLink<T extends SouthItemLink>(links: Array<T>, itemId: unknown, groupId: unknown): T | undefined {
  const applies = (link: T) => !link.excludedItemIds.includes(itemId);
  return (
    links.find(link => link.itemIds.includes(itemId)) ??
    links.find(link => link.groupId && link.groupId === groupId && link.itemIds.length === 0 && applies(link)) ??
    links.find(link => !link.groupId && link.itemIds.length === 0 && applies(link))
  );
}

/** The South connectors which compressed their files themselves, now compressed by the North transformers */
export const COMPRESSING_SOUTH_TYPES = ['folder-scanner', 'ftp', 'sftp'];

/** The options of the file-to-file transformer replacing the file one: the file is sent as it is, with the same name */
export const FILE_AS_IS_OPTIONS = {
  input: { fileType: 'other' },
  filename: '@SourceFilename@SourceExtension',
  compression: false
};

/**
 * The options of the file-to-file transformer replacing the file one for the files of a South which compressed them:
 * the file is sent with the same name, gzipped (`.gz` being added to its name).
 */
export const COMPRESSED_FILE_OPTIONS = { ...FILE_AS_IS_OPTIONS, compression: true };

/** The 'file' transformer, sending the files as they are, is replaced by file-to-file (see `FILE_AS_IS_OPTIONS`) */
export const FILE_AS_IS_REPLACEMENT: Record<string, string> = { [FILE_PASSTHROUGH.functionName]: 'file-to-file' };

/** The North connectors which added a prefix and a suffix to the name of the files they sent, now added by their transformers */
export const PREFIXING_NORTH_TYPES = ['file-writer', 'sftp'];
/** The standard transformers naming the files they write (`filename` option) */
export const FILENAME_FUNCTION_NAMES = ['file-to-file', 'record-list-to-file'];

/**
 * The filename of a transformer sending files to a North which added a prefix and a suffix to their name: the prefix
 * before it, the suffix before its extension (`@SourceExtension`, or the extension written, e.g. `.csv`). The
 * `@ConnectorName` of the prefix and suffix was the name of the North: it is replaced by it, being the name of the South
 * in a transformer.
 */
export function withPrefixAndSuffix(filename: string, prefix: string, suffix: string, northName: string): string {
  const resolve = (value: string) => value.replaceAll('@ConnectorName', northName);
  const extension = filename.endsWith('@SourceExtension') ? '@SourceExtension' : path.extname(filename);
  return `${resolve(prefix)}${filename.slice(0, filename.length - extension.length)}${resolve(suffix)}${extension}`;
}

/** The default of the OPC UA connection, read and write timeouts, in ms */
const OPCUA_DEFAULT_TIMEOUT = 15_000;

/**
 * The OPC UA South settings gain a connection timeout and a `subscription` group: the number of messages before a flush
 * and the delay between flushes (`maxNumberOfMessages` and `flushMessageTimeout`) move into it, next to the publishing
 * interval and keep alive count of the OPC UA subscription, which were fixed
 * until now.
 */
export function toOPCUASouthSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const { maxNumberOfMessages, flushMessageTimeout, ...rest } = settings;
  return {
    ...rest,
    connectionTimeout: rest.connectionTimeout ?? OPCUA_DEFAULT_TIMEOUT,
    subscription: rest.subscription ?? {
      publishingInterval: 150,
      maxKeepAliveCount: 10,
      numberOfMessageBeforeFlush: maxNumberOfMessages ?? 1000,
      delayBetweenFlush: flushMessageTimeout ?? 1000
    }
  };
}

/** The OPC UA North settings gain a connection timeout and a write timeout (until now the node-opcua defaults) */
export function toOPCUANorthSettings(settings: Record<string, unknown>): Record<string, unknown> {
  return {
    ...settings,
    connectionTimeout: settings.connectionTimeout ?? OPCUA_DEFAULT_TIMEOUT,
    writeTimeout: settings.writeTimeout ?? OPCUA_DEFAULT_TIMEOUT
  };
}

/**
 * The OPC UA connectors authenticating their user with a certificate select it in the certificate store, instead of
 * reading it from two files (the paths of the certificate and of its private key): the paths are removed, the
 * certificate is to be imported into the store and selected again.
 */
export function withoutUserCertificateFiles(settings: Record<string, unknown>): Record<string, unknown> {
  const authentication = settings.authentication as Record<string, unknown> | undefined;
  if (!authentication || !('certFilePath' in authentication || 'keyFilePath' in authentication)) return settings;
  const { certFilePath: _certFilePath, keyFilePath: _keyFilePath, ...rest } = authentication;
  return { ...settings, authentication: { ...rest, certificateId: null } };
}

/**
 * The files of the certificate and of the private key an MQTT connector (or the North MQTT of a history query)
 * authenticating with a certificate read until now (see `toMQTTClientCertificateSettings`), `null` without the certificate
 * authentication or without both files
 */
export function getMQTTClientCertificateFiles(
  settings: Record<string, unknown> | null | undefined
): { certFilePath: string; keyFilePath: string } | null {
  const authentication = settings?.authentication as Record<string, unknown> | null | undefined;
  if (authentication?.type !== 'cert') return null;
  const { certFilePath, keyFilePath } = authentication;
  return typeof certFilePath === 'string' && certFilePath && typeof keyFilePath === 'string' && keyFilePath
    ? { certFilePath, keyFilePath }
    : null;
}

/**
 * The MQTT connectors (and the North MQTT of the history queries) authenticating with a certificate present a certificate
 * of the store, with the `client-authentication` purpose (`certificateId`), instead of reading it and its private key from
 * two files, whose paths are removed: the certificate selected is the one imported from these files, or none (`null`), to
 * select, when they could not be imported. `null` for the settings without these paths (converted already).
 */
export function toMQTTClientCertificateSettings(
  settings: Record<string, unknown> | null | undefined,
  certificateId: string | null
): Record<string, unknown> | null {
  const authentication = settings?.authentication as Record<string, unknown> | null | undefined;
  if (!authentication || typeof authentication !== 'object' || !('certFilePath' in authentication || 'keyFilePath' in authentication)) {
    return null;
  }
  const { certFilePath: _certFilePath, keyFilePath: _keyFilePath, ...rest } = authentication;
  return { ...settings, authentication: rest.type === 'cert' ? { ...rest, certificateId } : rest };
}

/**
 * The settings of the connectors checking the identity of their server through an entry of the certificate store, without
 * the `certificateValidation` of the TLS connectors (see `toCertificateValidation`) gain the entry they trust, none yet: OPC
 * UA (with a security mode other than None) the certificate of its server, SFTP the host key of its server. They refuse
 * their server until a user reviews and trusts the identity it presents. `null` for the other connectors.
 */
export function withTrustedServerEntry(type: string, settings: Record<string, unknown>): Record<string, unknown> | null {
  if (type === 'opcua' && (settings.securityMode === 'sign' || settings.securityMode === 'sign-and-encrypt')) {
    return 'trustedCertificateId' in settings ? settings : { ...settings, trustedCertificateId: null };
  }
  if (type === 'sftp') {
    return 'trustedHostKeyId' in settings ? settings : { ...settings, trustedHostKeyId: null };
  }
  return null;
}

/**
 * The switch a TLS connector accepted any certificate with until now: its key, in the object attribute of its settings named
 * `settingsKey`, or in its settings themselves
 */
interface TrustedCertificateSwitch {
  key: string;
  settingsKey?: string;
  /** Whether the switch rejects the certificates which do not validate (`rejectUnauthorized`), instead of accepting them */
  rejects?: boolean;
  /**
   * Whether the switch only turns TLS on, the certificate of the server being validated with the standard validation
   * (`sslMode`): it stays a setting
   */
  turnsTlsOn?: boolean;
  /**
   * The path of the file of the certification authority the certificate of the server was validated against, in the object
   * attribute of the settings named `settingsKey`, while `type` is `cert` there: it is no longer a setting
   */
  caFile?: { settingsKey: string; key: string };
}

/**
 * The TLS connectors validating the certificate of their server against a certificate of the store, with the switch they
 * accepted any certificate with until now
 */
export const TRUSTED_CERTIFICATE_SWITCHES: Record<
  string,
  { south: TrustedCertificateSwitch | null; north: TrustedCertificateSwitch | null }
> = {
  rest: { south: { key: 'acceptUnauthorized' }, north: { key: 'acceptUnauthorized' } },
  oianalytics: {
    south: { key: 'acceptUnauthorized', settingsKey: 'specificSettings' },
    north: { key: 'acceptUnauthorized', settingsKey: 'specificSettings' }
  },
  postgresql: { south: { key: 'sslMode', settingsKey: 'connectionSettings', turnsTlsOn: true }, north: null },
  mqtt: {
    south: { key: 'rejectUnauthorized', rejects: true, caFile: { settingsKey: 'authentication', key: 'caFilePath' } },
    north: { key: 'rejectUnauthorized', rejects: true, caFile: { settingsKey: 'authentication', key: 'caFilePath' } }
  }
};

/**
 * The file of the certification authority a TLS connector validated the certificate of its server against (see
 * `TrustedCertificateSwitch.caFile`), `null` without one
 */
export function getCertificationAuthorityFile(
  type: string,
  side: 'south' | 'north',
  settings: Record<string, unknown> | null | undefined
): string | null {
  const caFile = TRUSTED_CERTIFICATE_SWITCHES[type]?.[side]?.caFile;
  const caFileSettings = caFile && settings ? (settings[caFile.settingsKey] as Record<string, unknown> | null | undefined) : null;
  const filePath = caFileSettings?.type === 'cert' ? caFileSettings[caFile!.key] : null;
  return typeof filePath === 'string' && filePath ? filePath : null;
}

/**
 * The settings of a TLS connector validating the certificate of its server (see `TRUSTED_CERTIFICATE_SWITCHES`): a
 * connector accepting any certificate until now validates it against a certificate of the store, none being selected yet:
 * it refuses its server until a user reviews and trusts the certificate it presents. A connector validating the certificate
 * against the file of a certification authority trusts this authority, added to the store (`certificationAuthorityId`,
 * see `getCertificationAuthorityFile`), or awaits a review as well when the file could not be added. The others keep the
 * standard validation. `null` for the other connectors.
 */
/**
 * The purposes of a certificate of the store, as the 4.0 upgrade gives them (shared with its migration): `trust` for a
 * trusted certificate; for a certificate presented with its private key, the ones of its extended key usages (both without
 * any, or with neither of them, as the certificates OIBus generates have both), and the ones of what uses it (the web server
 * presents it as a server, a connector as a client)
 */
export function toCertificatePurposes(
  kind: string,
  certificatePem: string,
  usedByWebServer: boolean,
  usedByConnector: boolean
): Array<string> {
  if (kind === 'trusted') {
    return ['trust'];
  }
  const purposes = new Set<string>(purposesFromExtendedKeyUsages(certificatePem));
  if (usedByWebServer) purposes.add('server-authentication');
  if (usedByConnector) purposes.add('client-authentication');
  return ['server-authentication', 'client-authentication'].filter(purpose => purposes.has(purpose));
}

/** The ids of the certificates the settings present, by their `certificateId` keys, at any depth */
export function collectPresentedCertificateIds(value: unknown, ids: Set<string>): void {
  if (Array.isArray(value)) {
    value.forEach(element => collectPresentedCertificateIds(element, ids));
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (key === 'certificateId' && typeof child === 'string') {
        ids.add(child);
      } else {
        collectPresentedCertificateIds(child, ids);
      }
    }
  }
}

/**
 * The certificates gain their purposes (see `toCertificatePurposes`), from what uses them once the connectors are upgraded
 */
function addCertificatePurposes(config: JsonObject): void {
  const https = (((config.engine as JsonObject | undefined)?.settings as JsonObject | undefined)?.webServer as JsonObject | undefined)
    ?.https as JsonObject | undefined;
  const webServerCertificateId = https?.certificateId ?? null;
  const connectorCertificateIds = new Set<string>();
  forEachSouth(config, null, south => collectPresentedCertificateIds((south.settings as JsonObject).settings, connectorCertificateIds));
  forEachNorth(config, null, north => collectPresentedCertificateIds((north.settings as JsonObject).settings, connectorCertificateIds));
  forEachHistoryQuery(config, null, settings => {
    collectPresentedCertificateIds(settings.southSettings, connectorCertificateIds);
    collectPresentedCertificateIds(settings.northSettings, connectorCertificateIds);
  });
  for (const certificate of asObjects(config.certificates)) {
    const id = certificate.oIBusInternalId as string;
    setMissing(
      certificate.settings as JsonObject,
      'purposes',
      toCertificatePurposes(
        String((certificate.settings as JsonObject).kind),
        String((certificate.settings as JsonObject).certificate ?? ''),
        webServerCertificateId === id,
        connectorCertificateIds.has(id)
      )
    );
  }
}

export function toCertificateValidation(
  type: string,
  side: 'south' | 'north',
  settings: Record<string, unknown> | null | undefined,
  certificationAuthorityId: string | null = null
): Record<string, unknown> | null {
  const trustedCertificateSwitch = TRUSTED_CERTIFICATE_SWITCHES[type]?.[side];
  if (!trustedCertificateSwitch || !settings) {
    return null;
  }
  const { key, settingsKey, rejects, turnsTlsOn, caFile } = trustedCertificateSwitch;
  const switchSettings = settingsKey ? settings[settingsKey] : settings;
  if (!switchSettings || typeof switchSettings !== 'object' || !(key in switchSettings)) {
    return null;
  }
  if (turnsTlsOn) {
    if ('certificateValidation' in switchSettings) {
      return null;
    }
    const converted = { ...switchSettings, certificateValidation: 'standard', trustedCertificateId: null };
    return settingsKey ? { ...settings, [settingsKey]: converted } : converted;
  }
  const { [key]: switchValue, ...rest } = switchSettings as Record<string, unknown>;
  const acceptsAnyCertificate = rejects ? !switchValue : !!switchValue;
  const usesCertificationAuthority = !acceptsAnyCertificate && getCertificationAuthorityFile(type, side, settings) !== null;
  const trustedCertificateId = usesCertificationAuthority ? certificationAuthorityId : null;
  const converted = {
    ...rest,
    certificateValidation: acceptsAnyCertificate || usesCertificationAuthority ? 'trusted' : 'standard',
    trustedCertificateId
  };
  let convertedSettings: Record<string, unknown> = settingsKey ? { ...settings, [settingsKey]: converted } : converted;
  if (caFile) {
    const { [caFile.key]: _caFilePath, ...caFileSettings } = (convertedSettings[caFile.settingsKey] ?? {}) as Record<string, unknown>;
    convertedSettings = { ...convertedSettings, [caFile.settingsKey]: caFileSettings };
  }
  return convertedSettings;
}

/**
 * The MSSQL South validates the certificate of its server as the TLS connectors do (`certificateValidation`, with the
 * trusted certificate of the store it selects, none yet) instead of with the "Trust server certificate" switch, removed:
 * a connector encrypting its connections with the switch on keeps accepting any certificate, with the `none` validation;
 * the others validate it with the standard validation, as they did with encryption. Encryption stays as it was. `null`
 * when the settings are converted already.
 */
export function toMSSQLCertificateValidation(settings: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  const connectionSettings = settings?.connectionSettings;
  if (!connectionSettings || typeof connectionSettings !== 'object' || 'certificateValidation' in connectionSettings) {
    return null;
  }
  const { trustServerCertificate, ...rest } = connectionSettings as Record<string, unknown>;
  return {
    ...settings,
    connectionSettings: {
      ...rest,
      certificateValidation: rest.encryption && trustServerCertificate ? 'none' : 'standard',
      trustedCertificateId: null
    }
  };
}

/**
 * The connectors whose proxy settings (`useProxy`, `proxyUrl`, `proxyUsername`, `proxyPassword`) become a `proxy` group, by
 * side and type, with the group of settings holding them (`null` for the root of the settings)
 */
export const PROXY_SETTINGS_HOLDERS: Record<'south' | 'north', Record<string, string | null>> = {
  south: { rest: 'proxy', oianalytics: 'specificSettings' },
  north: { rest: 'proxy', oianalytics: 'specificSettings', 'aws-s3': null, 'azure-blob': null, 'azure-data-explorer': null }
};

/**
 * The URL of a proxy, as the `proxy` settings take it (see `toProxySettings`): a URL without scheme becomes the `http://` one
 * it was used as, a URL with another scheme is kept (refused with a telling error where it is used), none without URL
 */
export const toProxyUrl = (proxyUrl: unknown): string | null =>
  typeof proxyUrl === 'string' && proxyUrl ? (/^[a-z][a-z\d+.-]*:\/\//i.test(proxyUrl) ? proxyUrl : `http://${proxyUrl}`) : null;

/**
 * The proxy settings of a connector become a `proxy` group (`ProxySettings`), in the group holding them (the REST
 * connectors' `proxy` group is replaced): the certificate of an `https://` proxy is validated with the standard validation,
 * as until now. A URL without scheme (accepted by the Azure Blob North) becomes the `http://` one it was used as, not to
 * break the connection; a URL with another scheme is kept, for the connector to refuse it with a telling error. `null`
 * when the settings of the connector have no proxy settings to convert.
 */
export function toProxySettings(
  type: string,
  side: 'south' | 'north',
  settings: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!settings || !(type in PROXY_SETTINGS_HOLDERS[side])) {
    return null;
  }
  const holderKey = PROXY_SETTINGS_HOLDERS[side][type];
  const holder = holderKey ? settings[holderKey] : settings;
  if (!holder || typeof holder !== 'object' || !('useProxy' in holder)) {
    return null;
  }
  const { useProxy, proxyUrl, proxyUsername, proxyPassword, ...rest } = holder as Record<string, unknown>;
  const proxy = {
    enabled: !!useProxy,
    url: toProxyUrl(proxyUrl),
    username: proxyUsername ?? null,
    password: proxyPassword ?? null,
    certificateValidation: 'standard',
    trustedCertificateId: null
  };
  if (holderKey === 'proxy') {
    return { ...settings, proxy };
  }
  return holderKey ? { ...settings, [holderKey]: { ...rest, proxy } } : { ...rest, proxy };
}

/** The database souths whose work-units can now query in parallel, gaining a `maxParallelRun` setting */
export const MAX_PARALLEL_RUN_SOUTH_TYPES = ['influxdb', 'mssql', 'mysql', 'odbc', 'oracle', 'postgresql'];

/** The settings of the database souths moved into their `connectionSettings` group */
const CONNECTION_SETTINGS_KEYS: Record<string, Array<string>> = {
  influxdb: ['version', 'host', 'port', 'protocol', 'database', 'username', 'password', 'url', 'token', 'organisation', 'bucket'],
  mssql: ['host', 'port', 'connectionTimeout', 'database', 'encryption', 'trustServerCertificate', 'username', 'password', 'domain'],
  mysql: ['host', 'port', 'connectionTimeout', 'database', 'username', 'password'],
  oracle: ['thickMode', 'oracleClient', 'host', 'port', 'connectionTimeout', 'database', 'username', 'password'],
  postgresql: ['host', 'port', 'sslMode', 'database', 'connectionTimeout', 'username', 'password']
};

/**
 * The database souths gaining TLS (`sslMode`), off for the connectors and history queries configured before: their servers
 * may not accept it. Mirrors `addMySQLTls` and `addOracleTls` in the entity migration of the same version.
 */
const TLS_OFF_SOUTH_TYPES = ['mysql', 'oracle'];

/** The default time an unused connection of the pool of the SQL souths stays open, in ms */
const POOL_IDLE_TIMEOUT = 30_000;

/** The database souths whose request timeout moves from the connector to the items */
export const ITEM_REQUEST_TIMEOUT_SOUTH_TYPES = ['mssql', 'postgresql'];

/** The request timeout of the connectors missing one, in ms */
const DEFAULT_REQUEST_TIMEOUT = 15_000;

/** The item settings gain the request timeout of their connector settings (see `ITEM_REQUEST_TIMEOUT_SOUTH_TYPES`) */
export function withItemRequestTimeout(
  itemSettings: Record<string, unknown>,
  connectorSettings: Record<string, unknown>
): Record<string, unknown> {
  return { ...itemSettings, requestTimeout: itemSettings.requestTimeout ?? connectorSettings.requestTimeout ?? DEFAULT_REQUEST_TIMEOUT };
}

/**
 * The database South settings gain a `maxParallelRun`, 1 keeping the queries sequential as until now. Their connection
 * settings move into a `connectionSettings` group, with the idle timeout of the connection pool of the SQL souths, the
 * TLS settings of the MySQL and Oracle souths, TLS off (see `TLS_OFF_SOUTH_TYPES`), and the validation of the certificate
 * of an `https://` InfluxDB server, the standard one as until now (mirrors `addInfluxDBCertificateValidation` in the entity
 * migration of the same version).
 */
export function toDatabaseSouthSettings(southType: string, settings: Record<string, unknown>): Record<string, unknown> {
  const keys = CONNECTION_SETTINGS_KEYS[southType];
  if (!keys) {
    return { ...settings, maxParallelRun: settings.maxParallelRun ?? 1 };
  }
  const rest = { ...settings };
  if (ITEM_REQUEST_TIMEOUT_SOUTH_TYPES.includes(southType)) {
    // Moved to the items (see withItemRequestTimeout)
    delete rest.requestTimeout;
  }
  const connectionSettings: Record<string, unknown> = { ...((rest.connectionSettings as Record<string, unknown> | undefined) ?? {}) };
  for (const key of keys) {
    if (key in rest) {
      connectionSettings[key] = rest[key];
      delete rest[key];
    }
  }
  if (southType !== 'influxdb') {
    connectionSettings.idleTimeout ??= POOL_IDLE_TIMEOUT;
  }
  if (TLS_OFF_SOUTH_TYPES.includes(southType) && !('sslMode' in connectionSettings)) {
    Object.assign(connectionSettings, { sslMode: false, certificateValidation: 'standard', trustedCertificateId: null });
  }
  if (southType === 'influxdb' && !('certificateValidation' in connectionSettings)) {
    Object.assign(connectionSettings, { certificateValidation: 'standard', trustedCertificateId: null });
  }
  return { ...rest, connectionSettings, maxParallelRun: rest.maxParallelRun ?? 1 };
}

/**
 * The OPC Classic South no longer goes through the OIBus Agent: it starts its own local helper process from the
 * `@oibus/opc-classic` package. The URL of the agent is removed; the reconnection interval is kept for the helper.
 */
export function withoutOpcAgentSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const { agentUrl: _agentUrl, ...rest } = settings;
  return rest;
}

/**
 * The ODBC South no longer goes through the OIBus Agent: it always uses the local ODBC driver. The settings only used
 * by the agent (its toggle and URL, its reconnection interval and its HTTP request timeout) are removed.
 */
export function withoutOdbcAgentSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const {
    remoteAgent: _remoteAgent,
    agentUrl: _agentUrl,
    retryInterval: _retryInterval,
    requestTimeout: _requestTimeout,
    ...rest
  } = settings;
  return rest;
}

/**
 * The OLEDB South no longer goes through the OIBus Agent: it starts its own local helper process from the
 * `@oibus/oledb` package. The URL of the agent is removed; the timeouts and the reconnection interval are kept for the
 * helper. Its queries can now run in parallel, each on its own connection: it gains a `maxParallelRun`, 1 keeping them
 * sequential as until now.
 */
export function toLocalOleDbSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const { agentUrl: _agentUrl, ...rest } = settings;
  return { ...rest, maxParallelRun: rest.maxParallelRun ?? 1 };
}

/**
 * The PI South no longer goes through the OIBus Agent: it starts its own local helper process from the `@oibus/pi`
 * package, which reads through the PI AF Client installed on the OIBus machine. The URL of the agent is removed; the
 * reconnection interval is kept for the helper. It gains a `serverName`, null keeping the default PI Data Archive of
 * the known servers table, as the agent did, and an `afServerName`, the PI AF Server to explore, null for the default one.
 */
export function withoutPiAgentSettings(settings: Record<string, unknown>): Record<string, unknown> {
  const { agentUrl: _agentUrl, ...rest } = settings;
  return { ...rest, serverName: rest.serverName ?? null, afServerName: rest.afServerName ?? null };
}

/** The South types whose driver runs in a helper process, and had no timeout setting */
export const SOUTH_TYPES_WITH_NEW_TIMEOUTS = ['opc', 'osisoft-pi'];

/**
 * The OPC Classic and PI Souths gain a `connectionTimeout`, and a `readTimeout`: how long the server may go without giving
 * anything. They had none: long ones are given, as a history can take minutes to answer. The ones already set are kept.
 */
export function withConnectionAndReadTimeouts(settings: Record<string, unknown>): Record<string, unknown> {
  return { ...settings, connectionTimeout: settings.connectionTimeout ?? 120_000, readTimeout: settings.readTimeout ?? 300_000 };
}

/**
 * The PI items gain an optional `valueFilter`, a filter expression applied by the PI Data Archive to the values it
 * returns: null keeps every value, as until now.
 */
export function withPiValueFilter(settings: Record<string, unknown>): Record<string, unknown> {
  return { ...settings, valueFilter: settings.valueFilter ?? null };
}

/**
 * The setpoints sent by OIAnalytics are records (`{ reference, value }`): the setpoint transformers are replaced by the
 * record-list ones.
 */
export const SETPOINT_TRANSFORMER_REPLACEMENTS: Record<string, string> = {
  'setpoint-to-json': 'record-list-to-file',
  'setpoint-to-modbus': 'record-list-to-modbus',
  'setpoint-to-mqtt': 'record-list-to-mqtt',
  'setpoint-to-opcua': 'record-list-to-opcua'
};

/**
 * Converts the options of a setpoint transformer for the record-list one replacing it: the point of a setpoint is read
 * from its `reference`, and its value from its `value`. setpoint-to-json sent the setpoints as they are, in a JSON file;
 * setpoint-to-mqtt published the value alone. Options already converted are returned as they are.
 */
export function toSetpointTransformerOptions(oldFunctionName: string, options: Record<string, unknown>): Record<string, unknown> {
  if (oldFunctionName === 'setpoint-to-json') {
    if (options.output !== undefined) return options;
    return {
      output: { fileType: 'json', encoding: 'UTF_8', compression: false },
      filename: '@CurrentDate.json',
      keepOtherFields: true,
      fields: []
    };
  }
  if (options.pointIdColumn !== undefined) return options;
  const mapping = ((options.mapping ?? []) as Array<Record<string, unknown>>).map(({ reference, ...target }) => ({
    pointId: reference,
    ...target
  }));
  if (oldFunctionName === 'setpoint-to-mqtt') {
    return { pointIdColumn: 'reference', payload: 'value', valueColumn: 'value', mapping };
  }
  return { pointIdColumn: 'reference', valueColumn: 'value', mapping };
}

/** The data type of a transformer input or output, `setpoint` becoming `record-list`. */
export const toSetpointFreeDataType = (dataType: string): string => (dataType === 'setpoint' ? 'record-list' : dataType);

/** The data type of a transformer input or output, `any` being renamed `file`. */
export const toFileDataType = (dataType: string): string => (dataType === 'any' ? 'file' : dataType);

/** The data type of a custom transformer input or output, `time-values` becoming `record-list`. */
export const toRecordListDataType = (dataType: string): string => (dataType === 'time-values' ? 'record-list' : dataType);

/**
 * Converts the options of a replaced time-values transformer for its record-list replacement, reading the columns of
 * the point records. `time-values-to-csv` becomes a `record-list-to-csv` writing the same three columns.
 */
export function toRecordListTransformerOptions(oldFunctionName: string, options: Record<string, unknown>): Record<string, unknown> {
  switch (oldFunctionName) {
    case 'time-values-to-csv':
      return {
        filename: options.filename ?? '@CurrentDate.csv',
        encoding: options.encoding ?? 'UTF_8',
        header: options.header ?? true,
        compression: false,
        delimiter: toCsvDelimiter(options.delimiter, 'COMMA'),
        newline: options.newline ?? 'LF',
        quoteChar: options.quoteChar ?? 'NONE',
        escapeChar: options.escapeChar ?? 'DOUBLE_QUOTE',
        nullValue: '',
        keepOtherFields: false,
        fields: [
          {
            fieldName: 'pointId',
            columnName: options.pointIdColumnTitle ?? 'Reference',
            dataType: 'string',
            fieldProcess: options.pointIdProcess ?? null,
            datetimeSettings: null
          },
          {
            fieldName: 'timestamp',
            columnName: options.timestampColumnTitle ?? 'Timestamp',
            dataType: 'datetime',
            fieldProcess: null,
            datetimeSettings: {
              inputType: 'iso-string',
              inputTimezone: null,
              inputFormat: null,
              inputLocale: null,
              outputType: options.timestampType ?? 'iso-string',
              outputTimezone: options.timezone ?? 'UTC',
              outputFormat: options.timestampFormat ?? 'yyyy-MM-dd HH:mm:ss.SSS',
              outputLocale: null
            }
          },
          {
            fieldName: 'value',
            columnName: options.valueColumnTitle ?? 'Value',
            dataType: 'string',
            fieldProcess: null,
            datetimeSettings: null
          }
        ]
      };
    case 'time-values-to-oianalytics':
      return {
        pointIdColumn: 'pointId',
        timestampColumn: 'timestamp',
        valueColumn: 'value',
        timestampSettings: { type: 'iso-string', timezone: 'UTC', format: 'yyyy-MM-dd HH:mm:ss', locale: 'en-En' },
        precision: options.precision ?? 'ms',
        referenceProcess: options.referenceProcess ?? null
      };
    case 'time-values-to-mqtt':
      return { pointIdColumn: 'pointId', ...options };
    case 'time-values-to-modbus':
    case 'time-values-to-opcua':
      return { pointIdColumn: 'pointId', valueColumn: 'value', ...options };
    default:
      return options;
  }
}

/** The options of a record-list-to-oianalytics transformer sending point records as they used to be sent. */
export const defaultRecordListToOIAnalyticsOptions = (): Record<string, unknown> =>
  toRecordListTransformerOptions('time-values-to-oianalytics', {});

// The transformers whose options hold field processes, once the others are replaced by them
export const FIELD_PROCESS_FUNCTION_NAMES = [
  'file-to-file',
  'record-list-to-file',
  'file-to-oianalytics',
  'record-list-to-oianalytics',
  'file-to-mqtt'
];

type JsonRecord = Record<string, unknown>;

/**
 * A JS expression as the operations of a field process doing the same (see `expressionToOperations`), none without
 * expression. An expression doing something no operation does is removed, with a warning: its field is then kept as it is.
 */
function toOperations(process: unknown): Array<unknown> {
  if (Array.isArray(process)) return process;
  if (typeof process !== 'string') return [];
  const operations = expressionToOperations(process);
  if (operations === null) {
    console.warn(`The field process expression "${process}" does nothing an operation does: it is removed, the field is kept as it is`);
    return [];
  }
  return operations;
}

/** The date time conversion of datetime settings (`inputType`, `inputTimezone`...), their format only for a string */
function toDatetimeOperation(settings: JsonRecord | null | undefined): JsonRecord {
  const side = (prefix: 'input' | 'output'): JsonRecord => {
    const type = (settings?.[`${prefix}Type`] as string | undefined) ?? 'iso-string';
    if (type !== 'string') return { [`${prefix}Type`]: type };
    return {
      [`${prefix}Type`]: type,
      [`${prefix}Format`]: settings?.[`${prefix}Format`] ?? 'yyyy-MM-dd HH:mm:ss',
      [`${prefix}Timezone`]: settings?.[`${prefix}Timezone`] ?? 'UTC',
      [`${prefix}Locale`]: settings?.[`${prefix}Locale`] ?? 'en-En'
    };
  };
  return { type: 'datetime', ...side('input'), ...side('output') };
}

/**
 * The operations doing what a data type did: a conversion, or the date time conversion of the datetime settings. A text
 * (or the JSON text of an object) needs none to be written in a CSV file, nor in an MQTT message payload.
 */
function toTypeOperations(dataType: unknown, datetimeSettings: unknown, textOutput: boolean): Array<JsonRecord> {
  switch (dataType) {
    case 'string':
      return textOutput ? [] : [{ type: 'convert', to: 'string' }];
    case 'number':
      return [{ type: 'convert', to: 'number' }];
    case 'boolean':
      return [{ type: 'convert', to: 'boolean' }];
    case 'object':
    case 'array':
      return textOutput ? [] : [{ type: 'convert', to: 'json' }];
    case 'datetime':
      return [toDatetimeOperation(datetimeSettings as JsonRecord | null)];
    default:
      return [];
  }
}

/**
 * A timestamp process rounding down to the precision of an OIAnalytics timestamp: the precision of its last date time
 * conversion, or of a conversion from an ISO string to an ISO string added for it. Milliseconds need no rounding.
 */
function withPrecision(operations: Array<JsonRecord>, precision: unknown): Array<JsonRecord> {
  if (!precision || precision === 'ms') return operations;
  const last = operations.at(-1);
  if (last?.type === 'datetime' && last.outputType === 'iso-string') {
    return [...operations.slice(0, -1), { ...last, precision }];
  }
  return [...operations, { type: 'datetime', inputType: 'iso-string', outputType: 'iso-string', precision }];
}

/** A field with a data type (and datetime settings) and an expression, as a field with the operations doing the same */
function toProcessedField(field: JsonRecord, textOutput: boolean): JsonRecord {
  const { dataType, datetimeSettings, ...kept } = field;
  return { ...kept, fieldProcess: [...toTypeOperations(dataType, datetimeSettings, textOutput), ...toOperations(field.fieldProcess)] };
}

/**
 * The options of a transformer (of `FIELD_PROCESS_FUNCTION_NAMES`) only process their fields with operations:
 *  - a JS expression (of a field, a reference or a value) becomes the operations doing the same;
 *  - the data type and datetime settings of a file field, and of an MQTT payload or object field, become the operations
 *    doing the same (a conversion, a date time conversion), first;
 *  - the source type of an OIAnalytics timestamp (with its timezone, format and locale) becomes a date time conversion to
 *    an ISO string, and its precision the precision of a date time conversion.
 */
export function toFieldProcessOperations(options: JsonRecord): JsonRecord {
  const converted: JsonRecord = { ...options };
  if (Array.isArray(options.fields)) {
    const csvOutput = (options.output as JsonRecord | undefined)?.fileType === 'csv';
    converted.fields = (options.fields as Array<JsonRecord>).map(field => toProcessedField(field, csvOutput));
  }
  const reference = options.reference as JsonRecord | undefined;
  if (reference && typeof reference === 'object') {
    converted.reference = { ...reference, referenceProcess: toOperations(reference.referenceProcess) };
  }
  const timestamp = options.timestamp as JsonRecord | undefined;
  if (timestamp && typeof timestamp === 'object') {
    const { sourceType, timezone, format, locale, precision, ...kept } = timestamp;
    const timestampProcess = Array.isArray(timestamp.timestampProcess)
      ? timestamp.timestampProcess
      : !sourceType || sourceType === 'iso-string'
        ? []
        : [toDatetimeOperation({ inputType: sourceType, inputTimezone: timezone, inputFormat: format, inputLocale: locale })];
    converted.timestamp = { ...kept, timestampProcess: withPrecision(timestampProcess as Array<JsonRecord>, precision) };
  }
  const value = options.value as JsonRecord | undefined;
  if (value && typeof value === 'object') {
    converted.value = { ...value, valueProcess: toOperations(value.valueProcess) };
  }
  if (typeof options.payloadType === 'string') {
    delete converted.datetimeSettings;
    if (options.payloadType !== 'value' && options.payloadType !== 'object') {
      // A value payload is sent as a text
      converted.payloadType = 'value';
      converted.valueProcess = toTypeOperations(options.payloadType, options.datetimeSettings, true);
    } else {
      converted.valueProcess = toOperations(options.valueProcess);
    }
    if (Array.isArray(options.objectFields)) {
      converted.objectFields = (options.objectFields as Array<JsonRecord>).map(field => toProcessedField(field, false));
    }
  }
  return converted;
}

// The south types whose item manifest defaulted the resampling to 'raw', which is not one of its selectable values
// ('none', '1s', ...). 'raw' already meant no resampling at runtime.
export const RAW_RESAMPLING_SOUTH_TYPES = ['opcua', 'opc'];

/**
 * Returns the settings of an OPC UA (`haMode.resampling`) or OPC (`resampling`) item with a 'raw' resampling moved to
 * 'none', or null when there is nothing to change.
 */
export function toNoneResamplingItemSettings(southType: string, settings: JsonObject): JsonObject | null {
  if (southType === 'opcua') {
    const haMode = settings.haMode as JsonObject | null | undefined;
    if (haMode?.resampling !== 'raw') return null;
    return { ...settings, haMode: { ...haMode, resampling: 'none' } };
  }
  if (southType === 'opc' && settings.resampling === 'raw') {
    return { ...settings, resampling: 'none' };
  }
  return null;
}

const asObjects = (value: unknown): Array<JsonObject> => (Array.isArray(value) ? (value as Array<JsonObject>) : []);
const setMissing = (object: JsonObject, key: string, value: unknown): void => {
  if (object[key] === undefined) object[key] = value;
};
// A 3.9 SQL item always has `serialization` (the 3.9 manifests required it); its absence does not mean the
// item already has the 4.0 shape, since `trackingInstant` is optional
const isOldSqlItem = (item: JsonObject): boolean => {
  const settings = item.settings as JsonObject;
  return settings.serialization !== undefined || settings.dateTimeFields !== undefined;
};
const itemLight = (item: JsonObject) => ({ id: item.id, name: item.name, enabled: item.enabled });

/**
 * Resolves transformer links to the function name of the transformer they use — null for a custom (or
 * unknown) transformer — and provides the `record-list-to-csv` standard transformer, added to the
 * configuration the first time it is needed if the configuration does not describe it.
 */
function transformerCatalog(config: JsonObject): {
  functionName: (transformerId: unknown) => string | null;
  recordListToCsvId: () => string;
} {
  const transformers = asObjects(config.transformers);
  const functionName = (transformerId: unknown): string | null => {
    const transformer = transformers.find(candidate => candidate.oIBusInternalId === transformerId);
    return transformer?.type === 'standard' ? ((transformer.settings as JsonObject).functionName as string) : null;
  };
  const recordListToCsvId = (): string => {
    const existing = transformers.find(
      candidate => candidate.type === 'standard' && (candidate.settings as JsonObject).functionName === RECORD_LIST_TO_CSV_FUNCTION_NAME
    );
    if (existing) return existing.oIBusInternalId as string;
    const added = {
      oIBusInternalId: generateRandomId(6),
      type: 'standard',
      settings: { functionName: RECORD_LIST_TO_CSV_FUNCTION_NAME, inputType: 'record-list', outputType: 'any' },
      // record-list-to-csv is replaced by record-list-to-file at the end of the upgrade, with its manifest
      manifest: null
    };
    transformers.push(added);
    config.transformers = transformers;
    return added.oIBusInternalId;
  };
  return { functionName, recordListToCsvId };
}

/**
 * SQL south items: converts their settings, and attaches a `record-list-to-csv` transformer to every north sending files
 * (the others ignored the CSV files) where the transformer they currently resolve to (item, then group, then south
 * level; the first matching link wins, as in `NorthConnector`) does not keep them as is.
 */
function migrateSqlSouthItems(config: JsonObject, catalog: ReturnType<typeof transformerCatalog>): void {
  const norths = asObjects(config.northConnectors).filter(north => sendsFiles(north.type as string));
  for (const south of asObjects(config.southConnectors)) {
    if (!SQL_SOUTH_TYPES.includes(south.type as string)) continue;
    const items = asObjects((south.settings as JsonObject).items).filter(isOldSqlItem);
    if (items.length === 0) continue;

    // Resolved on the links existing before any is added
    const resolutions = norths.map(north => {
      const links = asObjects((north.settings as JsonObject).transformers).filter(link => {
        const source = link.source as JsonObject;
        return source.type === 'south' && source.southId === south.oIBusInternalId;
      });
      const itemLevel = new Map<unknown, JsonObject>();
      const groupLevel = new Map<unknown, JsonObject>();
      let southLevel: JsonObject | undefined;
      for (const link of links) {
        const source = link.source as JsonObject;
        const linkedItems = asObjects(source.items);
        if (source.groupId) {
          if (!groupLevel.has(source.groupId)) groupLevel.set(source.groupId, link);
        } else if (linkedItems.length > 0) {
          for (const linkedItem of linkedItems) {
            if (!itemLevel.has(linkedItem.id)) itemLevel.set(linkedItem.id, link);
          }
        } else {
          southLevel ??= link;
        }
      }
      return {
        north,
        resolve: (item: JsonObject) => itemLevel.get(item.id) ?? (item.groupId ? groupLevel.get(item.groupId) : undefined) ?? southLevel
      };
    });

    const remoteAgentSouthType = usesRemoteAgent(south.type as string, (south.settings as JsonObject).settings as JsonObject)
      ? (south.type as string)
      : null;
    for (const item of items) {
      const oldSettings = item.settings as OldSqlItemSettings;
      for (const { north, resolve } of resolutions) {
        const resolved = resolve(item);
        if (keepsResolvedTransformer(resolved ? catalog.functionName(resolved.transformerId) : undefined)) continue;
        (north.settings as JsonObject).transformers = [
          ...asObjects((north.settings as JsonObject).transformers),
          {
            id: generateRandomId(6),
            transformerId: catalog.recordListToCsvId(),
            options: buildRecordListToCsvOptions(oldSettings, remoteAgentSouthType),
            source: { type: 'south', southId: south.oIBusInternalId, items: [itemLight(item)] }
          }
        ];
      }
      item.settings = toNewSqlItemSettings(oldSettings);
    }
  }
}

/** Same as `migrateSqlSouthItems` for SQL history queries, which have no group level. */
function migrateSqlHistoryQueryItems(config: JsonObject, catalog: ReturnType<typeof transformerCatalog>): void {
  forEachHistoryQuery(config, null, settings => {
    if (!SQL_SOUTH_TYPES.includes(settings.southType as string)) return;
    const items = asObjects(settings.items).filter(isOldSqlItem);
    if (items.length === 0) return;

    const links = asObjects(settings.northTransformers);
    const itemLevel = new Map<unknown, JsonObject>();
    let historyLevel: JsonObject | undefined;
    for (const link of links) {
      const linkedItems = asObjects(link.items);
      if (linkedItems.length > 0) {
        for (const linkedItem of linkedItems) {
          if (!itemLevel.has(linkedItem.id)) itemLevel.set(linkedItem.id, link);
        }
      } else {
        historyLevel ??= link;
      }
    }

    const remoteAgentSouthType = usesRemoteAgent(settings.southType as string, settings.southSettings as JsonObject)
      ? (settings.southType as string)
      : null;
    const northSendsFiles = sendsFiles(settings.northType as string);
    for (const item of items) {
      const oldSettings = item.settings as OldSqlItemSettings;
      const resolved = itemLevel.get(item.id) ?? historyLevel;
      if (northSendsFiles && !keepsResolvedTransformer(resolved ? catalog.functionName(resolved.transformerId) : undefined)) {
        settings.northTransformers = [
          ...asObjects(settings.northTransformers),
          {
            id: generateRandomId(6),
            transformerId: catalog.recordListToCsvId(),
            options: buildRecordListToCsvOptions(oldSettings, remoteAgentSouthType),
            items: [itemLight(item)]
          }
        ];
      }
      item.settings = toNewSqlItemSettings(oldSettings);
    }
  });
}

// csv-to-time-values becomes csv-to-record-list, itself replaced by file-to-record-list (see `FILE_TRANSFORMER_REPLACEMENTS`)
const RECORD_LIST_TRANSFORMER_MANIFESTS = [
  recordListToModbusManifest,
  recordListToMqttManifest,
  recordListToOianalyticsManifest,
  recordListToOpcuaManifest
];

/**
 * Replaces the time-values standard transformers by their record-list counterparts (renamed, or merged into the
 * replacement the configuration already describes), converting the options of their links, and converts the data
 * types of the custom transformers. The existing record-list-to-csv links keep every field.
 * Returns whether the configuration still described time-values transformers (an export carries every standard
 * transformer, so this tells an export made before the record-list refactor).
 */
function migrateTimeValuesTransformers(config: JsonObject): boolean {
  const transformers = asObjects(config.transformers);
  const replacedIds = new Map<unknown, { oldFunctionName: string; newId: unknown }>();
  const keptTransformers: Array<JsonObject> = [];
  for (const transformer of transformers) {
    const settings = transformer.settings as JsonObject;
    if (transformer.type !== 'standard') {
      settings.inputType = toRecordListDataType(settings.inputType as string);
      settings.outputType = toRecordListDataType(settings.outputType as string);
      keptTransformers.push(transformer);
      continue;
    }
    const oldFunctionName = settings.functionName as string;
    const replacement = TIME_VALUES_TRANSFORMER_REPLACEMENTS[oldFunctionName];
    if (!replacement) {
      keptTransformers.push(transformer);
      continue;
    }
    const existingReplacement = transformers.find(
      candidate => candidate.type === 'standard' && (candidate.settings as JsonObject).functionName === replacement.functionName
    );
    if (existingReplacement) {
      replacedIds.set(transformer.oIBusInternalId, { oldFunctionName, newId: existingReplacement.oIBusInternalId });
      continue;
    }
    transformer.settings = { ...replacement };
    transformer.manifest = RECORD_LIST_TRANSFORMER_MANIFESTS.find(manifest => manifest.id === replacement.functionName)?.settings ?? null;
    replacedIds.set(transformer.oIBusInternalId, { oldFunctionName, newId: transformer.oIBusInternalId });
    keptTransformers.push(transformer);
  }
  config.transformers = keptTransformers;

  const recordListToCsvId = keptTransformers.find(
    transformer => transformer.type === 'standard' && (transformer.settings as JsonObject).functionName === RECORD_LIST_TO_CSV_FUNCTION_NAME
  )?.oIBusInternalId;
  const convertLink = (link: JsonObject): void => {
    const replaced = replacedIds.get(link.transformerId);
    if (replaced) {
      link.transformerId = replaced.newId;
      link.options = toRecordListTransformerOptions(replaced.oldFunctionName, (link.options as JsonObject | null) ?? {});
    }
    if (recordListToCsvId !== undefined && link.transformerId === recordListToCsvId) {
      link.options = { ...((link.options as JsonObject | null) ?? {}) };
      setMissing(link.options as JsonObject, 'keepOtherFields', true);
    }
  };
  forEachNorth(config, null, north => asObjects((north.settings as JsonObject).transformers).forEach(convertLink));
  forEachHistoryQuery(config, null, settings => asObjects(settings.northTransformers).forEach(convertLink));
  return replacedIds.size > 0;
}

/**
 * The OIAnalytics North no longer accepts time values: the point-based souths (and history queries) sending to an
 * OIAnalytics North go through a record-list-to-oianalytics transformer, replacing their 'iso' links and added at
 * the south (or history query) level when there is none (see `replaceTimeValuesByRecordLists` in the entity
 * migration). Only applied to an export made before the record-list refactor: afterwards, a point-based south
 * without transformer deliberately sends nothing to the OIAnalytics North.
 */
function addOIAnalyticsTransformers(config: JsonObject): void {
  const pointSouthIds = asObjects(config.southConnectors)
    .filter(south => POINT_SOUTH_TYPES.includes(south.type as string))
    .map(south => south.oIBusInternalId);
  const oiaNorths = asObjects(config.northConnectors).filter(north => north.type === 'oianalytics');
  const oiaHistoryQueries = asObjects(config.historyQueries)
    .map(historyQuery => historyQuery.settings as JsonObject)
    .filter(settings => settings.northType === 'oianalytics' && POINT_SOUTH_TYPES.includes(settings.southType as string));
  if ((oiaNorths.length === 0 || pointSouthIds.length === 0) && oiaHistoryQueries.length === 0) return;

  const transformers = asObjects(config.transformers);
  const standardId = (functionName: string) =>
    transformers.find(transformer => transformer.type === 'standard' && (transformer.settings as JsonObject).functionName === functionName)
      ?.oIBusInternalId;
  let oiaTransformerId = standardId(RECORD_LIST_TO_OIANALYTICS_FUNCTION_NAME);
  if (oiaTransformerId === undefined) {
    oiaTransformerId = generateRandomId(6);
    transformers.push({
      oIBusInternalId: oiaTransformerId,
      type: 'standard',
      settings: { functionName: RECORD_LIST_TO_OIANALYTICS_FUNCTION_NAME, inputType: 'record-list', outputType: 'oianalytics' },
      manifest: recordListToOianalyticsManifest.settings
    });
    config.transformers = transformers;
  }
  const isoId = standardId('iso');
  const replaceIso = (link: JsonObject): void => {
    if (isoId === undefined || link.transformerId !== isoId) return;
    link.transformerId = oiaTransformerId;
    link.options = defaultRecordListToOIAnalyticsOptions();
  };

  for (const north of oiaNorths) {
    const settings = north.settings as JsonObject;
    const links = asObjects(settings.transformers);
    for (const southId of pointSouthIds) {
      const southLinks = links.filter(link => {
        const source = link.source as JsonObject;
        return source.type === 'south' && source.southId === southId;
      });
      southLinks.forEach(replaceIso);
      const hasSouthLevelLink = southLinks.some(link => {
        const source = link.source as JsonObject;
        return !source.groupId && asObjects(source.items).length === 0;
      });
      if (!hasSouthLevelLink) {
        links.push({
          id: generateRandomId(6),
          transformerId: oiaTransformerId,
          options: defaultRecordListToOIAnalyticsOptions(),
          source: { type: 'south', southId, items: [] }
        });
      }
    }
    settings.transformers = links;
  }
  for (const settings of oiaHistoryQueries) {
    const links = asObjects(settings.northTransformers);
    links.forEach(replaceIso);
    if (!links.some(link => asObjects(link.items).length === 0)) {
      links.push({ id: generateRandomId(6), transformerId: oiaTransformerId, options: defaultRecordListToOIAnalyticsOptions(), items: [] });
    }
    settings.northTransformers = links;
  }
}

/**
 * The 'iso' and 'ignore' standard transformers are removed: the links are changed to keep routing the data as before
 * (see `replaceIsoAndIgnoreTransformers` in the entity migration). Only applied to an export describing them (an
 * export carries every standard transformer): afterwards, the data without transformer is deliberately dropped.
 */
function replaceIsoAndIgnoreTransformers(config: JsonObject): void {
  const transformers = asObjects(config.transformers);
  const functionNameOf = (transformerId: unknown): string | undefined => {
    const transformer = transformers.find(candidate => candidate.oIBusInternalId === transformerId);
    return transformer?.type === 'standard' ? ((transformer.settings as JsonObject).functionName as string) : undefined;
  };
  const isRemoved = (transformer: JsonObject) =>
    transformer.type === 'standard' &&
    [ISO_FUNCTION_NAME, IGNORE_FUNCTION_NAME].includes((transformer.settings as JsonObject).functionName as string);
  const removedIds = transformers.filter(isRemoved).map(transformer => transformer.oIBusInternalId);
  if (removedIds.length === 0) return;

  const passthroughId = (passthrough: Passthrough): unknown => {
    const existing = transformers.find(
      transformer => transformer.type === 'standard' && (transformer.settings as JsonObject).functionName === passthrough.functionName
    );
    if (existing) return existing.oIBusInternalId;
    const id = generateRandomId(6);
    transformers.push({
      oIBusInternalId: id,
      type: 'standard',
      settings: { ...passthrough },
      // the passthroughs are replaced by file-to-file and record-list-to-file at the end of the upgrade, with their manifest
      manifest: null
    });
    return id;
  };
  const toPassthrough = (link: JsonObject, passthrough: Passthrough): void => {
    link.transformerId = passthroughId(passthrough);
    link.options = {};
  };
  const routingLink = (link: JsonObject, itemIds: Array<unknown>, groupItemIds?: Array<unknown>) => ({
    id: link.id as string,
    functionName: functionNameOf(link.transformerId),
    itemIds: itemIds as Array<string>,
    groupItemIds: groupItemIds as Array<string> | undefined
  });
  /** Applies a plan to the links of a source, returning the links of the North (or history query) left */
  const applyPlan = (
    links: Array<JsonObject>,
    plan: RoutingPlan,
    isoPassthrough: Passthrough | undefined,
    narrow: (link: JsonObject, itemIds: Array<string>) => void
  ): Array<JsonObject> => {
    for (const link of links) {
      if (plan.toPassthrough.includes(link.id as string)) toPassthrough(link, isoPassthrough!);
      const narrowedItemIds = plan.narrowed.get(link.id as string);
      if (narrowedItemIds) narrow(link, narrowedItemIds);
    }
    return links.filter(link => !plan.removed.includes(link.id as string));
  };
  const sourceOf = (link: JsonObject) => link.source as JsonObject;

  const souths = asObjects(config.southConnectors);
  forEachNorth(config, null, north => {
    const settings = north.settings as JsonObject;
    const northType = north.type as string;
    let links = asObjects(settings.transformers);

    for (const south of souths) {
      const items = asObjects((south.settings as JsonObject).items);
      const southLinks = links.filter(link => sourceOf(link).type === 'south' && sourceOf(link).southId === south.oIBusInternalId);
      const contentType = southContentType(south.type as string);
      const defaultPassthrough = passthroughFor(contentType, northType, false);
      const isoPassthrough = passthroughFor(contentType, northType, true);
      const plan = planRouting(
        southLinks.map(link => {
          const source = sourceOf(link);
          return routingLink(
            link,
            asObjects(source.items).map(item => item.id),
            source.groupId ? items.filter(item => item.groupId === source.groupId).map(item => item.id) : undefined
          );
        }),
        items.map(item => item.id as string),
        defaultPassthrough !== undefined,
        isoPassthrough !== undefined,
        true
      );
      const itemsOf = (itemIds: Array<string>) => items.filter(item => itemIds.includes(item.id as string)).map(itemLight);
      // Only the links listing items are narrowed: they keep listing some of them
      links = applyPlan(links, plan, isoPassthrough, (link, itemIds) => {
        link.source = { ...sourceOf(link), items: itemsOf(itemIds) };
      });
      for (const link of links) {
        const excludedItemIds = plan.excluded.get(link.id as string);
        if (excludedItemIds) link.source = { ...sourceOf(link), excludedItems: itemsOf(excludedItemIds) };
      }
      if (plan.added) {
        const source: JsonObject = { type: 'south', southId: south.oIBusInternalId, items: itemsOf(plan.added.itemIds) };
        if (plan.added.excludedItemIds.length > 0) source.excludedItems = itemsOf(plan.added.excludedItemIds);
        links.push({ id: generateRandomId(6), transformerId: passthroughId(defaultPassthrough!), source, options: {} });
      }
    }

    // OIBus API: each data source is routed by its first link, the others by a new link applying to every data source
    const filePassthrough = passthroughFor('any', northType, true);
    const dataSourceIds = new Set(links.filter(link => sourceOf(link).type === 'oibus-api').map(link => sourceOf(link).dataSourceId));
    let ignoresDataSources = false;
    for (const dataSourceId of dataSourceIds) {
      const dataSourceLinks = links.filter(link => sourceOf(link).type === 'oibus-api' && sourceOf(link).dataSourceId === dataSourceId);
      const plan = planSourceRouting(
        dataSourceLinks.map(link => routingLink(link, [])),
        filePassthrough !== undefined
      );
      ignoresDataSources ||= plan.ignored;
      dataSourceLinks.filter(link => link.id === plan.toPassthrough).forEach(link => toPassthrough(link, FILE_PASSTHROUGH));
      links = links.filter(link => !plan.removed.includes(link.id as string));
    }
    if (filePassthrough && !ignoresDataSources) {
      links.push({ id: generateRandomId(6), transformerId: passthroughId(FILE_PASSTHROUGH), source: { type: 'oibus-api' }, options: {} });
    }

    // OIAnalytics setpoints
    const setpointLinks = links.filter(link => sourceOf(link).type === 'oianalytics-setpoint');
    const setpointPassthrough = passthroughFor('setpoint', northType, true);
    const setpointPlan = planSourceRouting(
      setpointLinks.map(link => routingLink(link, [])),
      setpointPassthrough !== undefined
    );
    setpointLinks.filter(link => link.id === setpointPlan.toPassthrough).forEach(link => toPassthrough(link, SETPOINT_PASSTHROUGH));
    links = links.filter(link => !setpointPlan.removed.includes(link.id as string));
    if (setpointLinks.length === 0 && setpointPassthrough) {
      links.push({
        id: generateRandomId(6),
        transformerId: passthroughId(SETPOINT_PASSTHROUGH),
        source: { type: 'oianalytics-setpoint' },
        options: {}
      });
    }

    // The links left to 'iso' and 'ignore' were never used (e.g. their south was deleted)
    settings.transformers = links.filter(link => !removedIds.includes(link.transformerId));
  });

  forEachHistoryQuery(config, null, settings => {
    const items = asObjects(settings.items);
    const links = asObjects(settings.northTransformers);
    const contentType = southContentType(settings.southType as string);
    const defaultPassthrough = passthroughFor(contentType, settings.northType as string, false);
    const isoPassthrough = passthroughFor(contentType, settings.northType as string, true);
    const plan = planRouting(
      links.map(link =>
        routingLink(
          link,
          asObjects(link.items).map(item => item.id)
        )
      ),
      items.map(item => item.id as string),
      defaultPassthrough !== undefined,
      isoPassthrough !== undefined,
      false
    );
    const newLinks = applyPlan(links, plan, isoPassthrough, (link, itemIds) => {
      link.items = items.filter(item => itemIds.includes(item.id as string)).map(itemLight);
    });
    if (plan.added) {
      newLinks.push({
        id: generateRandomId(6),
        transformerId: passthroughId(defaultPassthrough!),
        options: {},
        items: items.filter(item => plan.added!.itemIds.includes(item.id as string)).map(itemLight)
      });
    }
    settings.northTransformers = newLinks.filter(link => !removedIds.includes(link.transformerId));
  });

  config.transformers = transformers.filter(transformer => !isRemoved(transformer));
}

const REPLACEMENT_TRANSFORMER_MANIFESTS = [
  fileToFileManifest,
  fileToMqttManifest,
  fileToOianalyticsManifest,
  fileToRecordListManifest,
  recordListToFileManifest,
  recordListToModbusManifest,
  recordListToMqttManifest,
  recordListToOpcuaManifest
];

/**
 * Standard transformers are replaced (see `FILE_TRANSFORMER_REPLACEMENTS`, `FILE_OUTPUT_TRANSFORMER_REPLACEMENTS` and
 * `SETPOINT_TRANSFORMER_REPLACEMENTS`): renamed in place, or merged into their replacement when the configuration
 * already describes it, their links' options being converted.
 */
function replaceCsvAndJsonTransformers(
  config: JsonObject,
  replacements: Record<string, string>,
  convertOptions: (oldFunctionName: string, options: Record<string, unknown>) => Record<string, unknown>
): void {
  // In the order of the replacements, as the migrations do: the first replaced transformer is renamed in place
  const replacedIds = new Map<unknown, { oldFunctionName: string; newId: unknown }>();
  for (const [oldFunctionName, newFunctionName] of Object.entries(replacements)) {
    const transformers = asObjects(config.transformers);
    const isStandard = (transformer: JsonObject, functionName: string) =>
      transformer.type === 'standard' && (transformer.settings as JsonObject).functionName === functionName;
    const oldTransformer = transformers.find(transformer => isStandard(transformer, oldFunctionName));
    if (!oldTransformer) continue;
    const existingReplacement = transformers.find(transformer => isStandard(transformer, newFunctionName));
    if (existingReplacement) {
      replacedIds.set(oldTransformer.oIBusInternalId, { oldFunctionName, newId: existingReplacement.oIBusInternalId });
      config.transformers = transformers.filter(transformer => transformer !== oldTransformer);
      continue;
    }
    (oldTransformer.settings as JsonObject).functionName = newFunctionName;
    oldTransformer.manifest = REPLACEMENT_TRANSFORMER_MANIFESTS.find(manifest => manifest.id === newFunctionName)!.settings;
    replacedIds.set(oldTransformer.oIBusInternalId, { oldFunctionName, newId: oldTransformer.oIBusInternalId });
  }

  const convertLink = (link: JsonObject): void => {
    const replaced = replacedIds.get(link.transformerId);
    if (!replaced) return;
    link.transformerId = replaced.newId;
    link.options = convertOptions(replaced.oldFunctionName, (link.options as JsonObject | null) ?? {});
  };
  forEachNorth(config, null, north => asObjects((north.settings as JsonObject).transformers).forEach(convertLink));
  forEachHistoryQuery(config, null, settings => asObjects(settings.northTransformers).forEach(convertLink));
}

/**
 * The North File Writer only writes files: its file-to-record-list links write the rows of the file in a JSON file
 * through file-to-file instead (see `toFileWriterFileToFileOptions`), and its links to the custom transformers sending
 * records or setpoints are removed.
 */
function convertFileWriterLinks(config: JsonObject): void {
  const transformers = asObjects(config.transformers);
  const transformerOf = (id: unknown) => transformers.find(transformer => transformer.oIBusInternalId === id);
  const fileToFileId = (): unknown => {
    const existing = transformers.find(
      transformer => transformer.type === 'standard' && (transformer.settings as JsonObject).functionName === fileToFileManifest.id
    );
    if (existing) return existing.oIBusInternalId;
    const added = {
      oIBusInternalId: generateRandomId(6),
      type: 'standard',
      settings: { functionName: fileToFileManifest.id, inputType: 'file', outputType: 'file' },
      manifest: fileToFileManifest.settings
    };
    transformers.push(added);
    config.transformers = transformers;
    return added.oIBusInternalId;
  };
  const convertLinks = (links: Array<JsonObject>): Array<JsonObject> =>
    links.flatMap(link => {
      const transformer = transformerOf(link.transformerId);
      const settings = (transformer?.settings ?? {}) as JsonObject;
      if (!FILE_WRITER_REMOVED_DATA_TYPES.includes(settings.outputType as string)) return [link];
      if (transformer!.type !== 'standard' || settings.functionName !== fileToRecordListManifest.id) return [];
      return [
        { ...link, transformerId: fileToFileId(), options: toFileWriterFileToFileOptions((link.options as JsonObject | null) ?? {}) }
      ];
    });
  forEachNorth(config, 'file-writer', north => {
    const settings = north.settings as JsonObject;
    settings.transformers = convertLinks(asObjects(settings.transformers));
  });
  forEachHistoryQuery(config, null, settings => {
    if (settings.northType !== 'file-writer') return;
    settings.northTransformers = convertLinks(asObjects(settings.northTransformers));
  });
}

/**
 * The South OIAnalytics sends record lists instead of CSV files: for each of its items sent as is (through the file
 * transformer) to a North or by a history query, a record-list-to-file transformer writes the same CSV file (see
 * `toOIAnalyticsItemFileOptions`). Its links to the transformers reading files are removed, and its items lose their
 * `serialization` settings.
 */
function convertOIAnalyticsSouths(config: JsonObject): void {
  const transformers = asObjects(config.transformers);
  const transformerOf = (id: unknown) => transformers.find(transformer => transformer.oIBusInternalId === id);
  const readsFiles = (link: JsonObject) => (transformerOf(link.transformerId)?.settings as JsonObject | undefined)?.inputType === 'file';
  const sendsAsIs = (link: JsonObject | undefined) => {
    const transformer = link ? transformerOf(link.transformerId) : undefined;
    return transformer?.type === 'standard' && (transformer.settings as JsonObject).functionName === FILE_PASSTHROUGH.functionName;
  };
  const recordListToFileId = (): unknown => {
    const existing = transformers.find(
      transformer => transformer.type === 'standard' && (transformer.settings as JsonObject).functionName === recordListToFileManifest.id
    );
    if (existing) return existing.oIBusInternalId;
    const added = {
      oIBusInternalId: generateRandomId(6),
      type: 'standard',
      settings: { functionName: recordListToFileManifest.id, inputType: 'record-list', outputType: 'file' },
      manifest: recordListToFileManifest.settings
    };
    transformers.push(added);
    config.transformers = transformers;
    return added.oIBusInternalId;
  };
  const serializationOf = (item: JsonObject) => (item.settings as JsonObject).serialization as JsonObject | undefined;
  const removeSerialization = (item: JsonObject) => {
    const { serialization: _serialization, ...settings } = item.settings as JsonObject;
    item.settings = settings;
  };

  forEachSouth(config, 'oianalytics', south => {
    const items = asObjects((south.settings as JsonObject).items).filter(item => serializationOf(item) !== undefined);
    if (items.length === 0) return;
    forEachNorth(config, null, north => {
      const settings = north.settings as JsonObject;
      const allLinks = asObjects(settings.transformers);
      const southLinks = allLinks
        .filter(
          link => (link.source as JsonObject | undefined)?.type === 'south' && (link.source as JsonObject).southId === south.oIBusInternalId
        )
        .map(link => {
          const source = link.source as JsonObject;
          return {
            link,
            groupId: source.groupId ?? null,
            itemIds: asObjects(source.items).map(item => item.id),
            excludedItemIds: asObjects(source.excludedItems).map(item => item.id)
          };
        });
      if (southLinks.length === 0) return;
      const added = items
        .filter(item => sendsAsIs(resolveSouthItemLink(southLinks, item.id, item.groupId)?.link))
        .map(item => ({
          id: generateRandomId(6),
          transformerId: recordListToFileId(),
          options: toOIAnalyticsItemFileOptions(serializationOf(item)!),
          source: { type: 'south', southId: south.oIBusInternalId, items: [itemLight(item)] }
        }));
      const removed = new Set(southLinks.filter(({ link }) => readsFiles(link)).map(({ link }) => link));
      settings.transformers = [...allLinks.filter(link => !removed.has(link)), ...added];
    });
    items.forEach(removeSerialization);
  });

  forEachHistoryQuery(config, 'oianalytics', settings => {
    const items = asObjects(settings.items).filter(item => serializationOf(item) !== undefined);
    if (items.length === 0) return;
    const links = asObjects(settings.northTransformers);
    const historyLinks = links.map(link => ({
      link,
      groupId: null,
      itemIds: asObjects(link.items).map(item => item.id),
      excludedItemIds: []
    }));
    const added = items
      .filter(item => sendsAsIs(resolveSouthItemLink(historyLinks, item.id, null)?.link))
      .map(item => ({
        id: generateRandomId(6),
        transformerId: recordListToFileId(),
        options: toOIAnalyticsItemFileOptions(serializationOf(item)!),
        items: [itemLight(item)]
      }));
    settings.northTransformers = [...links.filter(link => !readsFiles(link)), ...added];
    items.forEach(removeSerialization);
  });
}

/**
 * The folder scanner, FTP and SFTP South connectors no longer compress their files: when they did, their files sent as
 * they are (through the file transformer) are compressed by a file-to-file transformer instead (see
 * `COMPRESSED_FILE_OPTIONS`). The `compression` setting is removed.
 */
function moveCompressionToNorths(config: JsonObject): void {
  const transformers = asObjects(config.transformers);
  const fileId = transformers.find(
    transformer => transformer.type === 'standard' && (transformer.settings as JsonObject).functionName === FILE_PASSTHROUGH.functionName
  )?.oIBusInternalId;
  const fileToFileId = (): unknown => {
    const existing = transformers.find(
      transformer => transformer.type === 'standard' && (transformer.settings as JsonObject).functionName === fileToFileManifest.id
    );
    if (existing) return existing.oIBusInternalId;
    const added = {
      oIBusInternalId: generateRandomId(6),
      type: 'standard',
      settings: { functionName: fileToFileManifest.id, inputType: 'file', outputType: 'file' },
      manifest: fileToFileManifest.settings
    };
    transformers.push(added);
    config.transformers = transformers;
    return added.oIBusInternalId;
  };
  const compress = (link: JsonObject): void => {
    if (fileId === undefined || link.transformerId !== fileId) return;
    link.transformerId = fileToFileId();
    link.options = structuredClone(COMPRESSED_FILE_OPTIONS);
  };
  /** Removes the compression setting of a South, returning whether it was compressing its files */
  const removeCompression = (owner: JsonObject, key: string): boolean => {
    const settings = owner[key] as JsonObject | undefined;
    if (settings?.compression === undefined) return false;
    const { compression, ...rest } = settings;
    owner[key] = rest;
    return compression === true;
  };

  for (const southType of COMPRESSING_SOUTH_TYPES) {
    forEachSouth(config, southType, south => {
      if (!removeCompression(south.settings as JsonObject, 'settings')) return;
      forEachNorth(config, null, north =>
        asObjects((north.settings as JsonObject).transformers)
          .filter(
            link =>
              (link.source as JsonObject | undefined)?.type === 'south' && (link.source as JsonObject).southId === south.oIBusInternalId
          )
          .forEach(compress)
      );
    });
    forEachHistoryQuery(config, southType, settings => {
      if (removeCompression(settings, 'southSettings')) asObjects(settings.northTransformers).forEach(compress);
    });
  }
}

/**
 * The setpoints sent by OIAnalytics are records: the setpoint transformers are replaced by the record-list ones (see
 * `toSetpointTransformerOptions`), and the custom transformers reading or writing setpoints read or write records. The
 * record-list-to-mqtt links without payload publish the whole record, as before.
 */
function mergeSetpointsIntoRecordLists(config: JsonObject): void {
  replaceCsvAndJsonTransformers(config, SETPOINT_TRANSFORMER_REPLACEMENTS, toSetpointTransformerOptions);
  for (const transformer of asObjects(config.transformers)) {
    const settings = transformer.settings as JsonObject;
    settings.inputType = toSetpointFreeDataType(settings.inputType as string);
    settings.outputType = toSetpointFreeDataType(settings.outputType as string);
  }

  const recordListToMqttIds = asObjects(config.transformers)
    .filter(
      transformer => transformer.type === 'standard' && (transformer.settings as JsonObject).functionName === recordListToMqttManifest.id
    )
    .map(transformer => transformer.oIBusInternalId);
  const setRecordPayload = (link: JsonObject): void => {
    if (!recordListToMqttIds.includes(link.transformerId)) return;
    link.options = { ...((link.options as JsonObject | null) ?? {}) };
    setMissing(link.options as JsonObject, 'payload', 'record');
  };
  forEachNorth(config, null, north => asObjects((north.settings as JsonObject).transformers).forEach(setRecordPayload));
  forEachHistoryQuery(config, null, settings => asObjects(settings.northTransformers).forEach(setRecordPayload));
}

/** The 'file' transformer, sending the files as they are, is replaced by file-to-file (see `FILE_AS_IS_OPTIONS`) */
function replaceFileTransformer(config: JsonObject): void {
  replaceCsvAndJsonTransformers(config, FILE_AS_IS_REPLACEMENT, () => structuredClone(FILE_AS_IS_OPTIONS));
}

/**
 * The File Writer and SFTP North connectors no longer add a prefix and a suffix to the name of the files they send: the
 * `prefix` and `suffix` settings are removed, and added to the filename of their file-to-file and record-list-to-file
 * transformers (see `withPrefixAndSuffix`). Their custom transformers name the files themselves.
 */
function moveFilenamePrefixAndSuffixToTransformers(config: JsonObject): void {
  const namesFiles = (transformerId: unknown): boolean =>
    asObjects(config.transformers).some(
      transformer =>
        transformer.oIBusInternalId === transformerId &&
        transformer.type === 'standard' &&
        FILENAME_FUNCTION_NAMES.includes((transformer.settings as JsonObject).functionName as string)
    );
  /** Removes the prefix and suffix settings of a North, adding them to the filename of its transformers */
  const move = (owner: JsonObject, key: string, links: Array<JsonObject>, northName: string): void => {
    const settings = owner[key] as JsonObject | undefined;
    if (settings?.prefix === undefined && settings?.suffix === undefined) return;
    const { prefix, suffix, ...rest } = settings;
    owner[key] = rest;
    if (!prefix && !suffix) return;
    for (const link of links) {
      const options = link.options as JsonObject | null;
      if (!namesFiles(link.transformerId) || typeof options?.filename !== 'string') continue;
      link.options = {
        ...options,
        filename: withPrefixAndSuffix(options.filename, (prefix as string | null) ?? '', (suffix as string | null) ?? '', northName)
      };
    }
  };

  forEachNorth(config, null, north => {
    if (!PREFIXING_NORTH_TYPES.includes(north.type as string)) return;
    const settings = north.settings as JsonObject;
    move(settings, 'settings', asObjects(settings.transformers), settings.name as string);
  });
  forEachHistoryQuery(config, null, settings => {
    if (!PREFIXING_NORTH_TYPES.includes(settings.northType as string)) return;
    move(settings, 'northSettings', asObjects(settings.northTransformers), settings.name as string);
  });
}

/**
 * The OPC UA South and North settings gain connection (and write) timeouts, and the OPC UA South flush settings move into
 * a new `subscription` group (see `toOPCUASouthSettings`).
 */
function addOPCUATimeoutsAndSubscriptionSettings(config: JsonObject): void {
  const update = (owner: JsonObject, key: string, convert: (settings: Record<string, unknown>) => Record<string, unknown>): void => {
    if (owner[key]) owner[key] = convert(owner[key] as JsonObject);
  };
  forEachSouth(config, 'opcua', south => update(south.settings as JsonObject, 'settings', toOPCUASouthSettings));
  forEachNorth(config, 'opcua', north => update(north.settings as JsonObject, 'settings', toOPCUANorthSettings));
  forEachHistoryQuery(config, 'opcua', settings => update(settings, 'southSettings', toOPCUASouthSettings));
  forEachHistoryQuery(config, null, settings => {
    if (settings.northType === 'opcua') update(settings, 'northSettings', toOPCUANorthSettings);
  });
}

/**
 * The OPC UA connectors and history queries no longer read the certificate of their user from files (see
 * `withoutUserCertificateFiles`), and select the certificate they present to the server in the certificate store,
 * required in the Sign modes: a configuration exported before has none to refer to, so it is to be selected once imported
 * (null, as their secrets are empty)
 */
function removeOPCUAUserCertificateFiles(config: JsonObject): void {
  const update = (owner: JsonObject, key: string): void => {
    if (!owner[key]) return;
    const settings = withoutUserCertificateFiles(owner[key] as JsonObject);
    if (settings.securityMode === 'sign' || settings.securityMode === 'sign-and-encrypt') setMissing(settings, 'certificateId', null);
    owner[key] = settings;
  };
  forEachSouth(config, 'opcua', south => update(south.settings as JsonObject, 'settings'));
  forEachNorth(config, 'opcua', north => update(north.settings as JsonObject, 'settings'));
  forEachHistoryQuery(config, 'opcua', settings => update(settings, 'southSettings'));
  forEachHistoryQuery(config, null, settings => {
    if (settings.northType === 'opcua') update(settings, 'northSettings');
  });
}

/**
 * The OPC UA and SFTP connectors and history queries trust their server through an entry of the certificate store, none
 * yet (see `withTrustedServerEntry`)
 */
function addTrustedServerEntries(config: JsonObject): void {
  const update = (owner: JsonObject, key: string, type: unknown): void => {
    const converted = owner[key] ? withTrustedServerEntry(type as string, owner[key] as JsonObject) : null;
    if (converted) owner[key] = converted as JsonObject;
  };
  forEachSouth(config, null, south => update(south.settings as JsonObject, 'settings', south.type));
  forEachNorth(config, null, north => update(north.settings as JsonObject, 'settings', north.type));
  forEachHistoryQuery(config, null, settings => {
    update(settings, 'southSettings', settings.southType);
    update(settings, 'northSettings', settings.northType);
  });
}

/**
 * The TLS connectors validate the certificate of their server against a certificate of the store instead of accepting any
 * certificate (see `toCertificateValidation`), for the connectors and the history queries.
 */
function useTrustedCertificates(config: JsonObject): void {
  const convert = (entry: JsonObject, type: string, side: 'south' | 'north', settingsKey: string): void => {
    const converted = toCertificateValidation(type, side, entry[settingsKey] as JsonObject | undefined);
    if (converted) {
      entry[settingsKey] = converted as JsonObject;
    }
  };
  forEachSouth(config, null, south => convert(south.settings as JsonObject, south.type as string, 'south', 'settings'));
  forEachNorth(config, null, north => convert(north.settings as JsonObject, north.type as string, 'north', 'settings'));
  forEachHistoryQuery(config, null, settings => {
    convert(settings, settings.southType as string, 'south', 'southSettings');
    convert(settings, settings.northType as string, 'north', 'northSettings');
  });
}

/**
 * The MQTT connectors and the North MQTT of the history queries authenticating with a certificate no longer read it from
 * files (see `toMQTTClientCertificateSettings`): an export holds no private key, so they select none, to select once
 * imported (the security warnings of the home page list them). Can be applied again to a configuration it has upgraded
 * (exported by a 4.0.0 pre-release).
 */
function removeMQTTClientCertificateFiles(config: JsonObject): void {
  const update = (owner: JsonObject, key: string): void => {
    const converted = toMQTTClientCertificateSettings(owner[key] as JsonObject | undefined, null);
    if (converted) owner[key] = converted as JsonObject;
  };
  forEachSouth(config, 'mqtt', south => update(south.settings as JsonObject, 'settings'));
  forEachNorth(config, 'mqtt', north => update(north.settings as JsonObject, 'settings'));
  forEachHistoryQuery(config, null, settings => {
    if (settings.northType === 'mqtt') update(settings, 'northSettings');
  });
}

/**
 * The MSSQL South validates the certificate of its server instead of trusting it with a switch (see
 * `toMSSQLCertificateValidation`), for the connectors and the history queries. Can be applied again to a configuration it
 * has upgraded (exported by a 4.0.0 pre-release).
 */
function useMSSQLCertificateValidation(config: JsonObject): void {
  forEachSouth(config, 'mssql', south => {
    const settings = south.settings as JsonObject;
    const converted = toMSSQLCertificateValidation(settings.settings as JsonObject | undefined);
    if (converted) settings.settings = converted as JsonObject;
  });
  forEachHistoryQuery(config, 'mssql', settings => {
    const converted = toMSSQLCertificateValidation(settings.southSettings as JsonObject | undefined);
    if (converted) settings.southSettings = converted as JsonObject;
  });
}

/**
 * The Azure Blob North connectors and history queries validate the certificate of their storage endpoint with the standard
 * validation, as until now (mirrors `addAzureBlobCertificateValidation` in the entity migration of the same version). Can be
 * applied again to a configuration it has upgraded (exported by a 4.0.0 pre-release).
 */
function addAzureBlobCertificateValidation(config: JsonObject): void {
  const addValidation = (settings: JsonObject | undefined): void => {
    if (!settings || 'certificateValidation' in settings) return;
    Object.assign(settings, { certificateValidation: 'standard', trustedCertificateId: null });
  };
  forEachNorth(config, 'azure-blob', north => addValidation((north.settings as JsonObject).settings as JsonObject | undefined));
  forEachHistoryQuery(config, null, settings => {
    if (settings.northType === 'azure-blob') addValidation(settings.northSettings as JsonObject | undefined);
  });
}

/** The proxy settings of the connectors become a `proxy` group (see `toProxySettings`), for the connectors and the history queries */
function groupProxySettings(config: JsonObject): void {
  const convert = (entry: JsonObject, type: string, side: 'south' | 'north', settingsKey: string): void => {
    const converted = toProxySettings(type, side, entry[settingsKey] as JsonObject | undefined);
    if (converted) {
      entry[settingsKey] = converted as JsonObject;
    }
  };
  forEachSouth(config, null, south => convert(south.settings as JsonObject, south.type as string, 'south', 'settings'));
  forEachNorth(config, null, north => convert(north.settings as JsonObject, north.type as string, 'north', 'settings'));
  forEachHistoryQuery(config, null, settings => {
    convert(settings, settings.southType as string, 'south', 'southSettings');
    convert(settings, settings.northType as string, 'north', 'northSettings');
  });
}

/**
 * The database South settings gain a `maxParallelRun` and a `connectionSettings` group (see `toDatabaseSouthSettings`), for
 * the connectors and the history queries. The request timeout of the MSSQL and PostgreSQL ones moves to their items.
 */
function addDatabaseConnectionSettings(config: JsonObject): void {
  for (const southType of ITEM_REQUEST_TIMEOUT_SOUTH_TYPES) {
    forEachSouthItem(config, southType, (item, south) => {
      item.settings = withItemRequestTimeout(item.settings as JsonObject, (south.settings as JsonObject).settings as JsonObject);
    });
    forEachHistoryQueryItem(config, southType, (item, settings) => {
      item.settings = withItemRequestTimeout(item.settings as JsonObject, settings.southSettings as JsonObject);
    });
  }
  for (const southType of MAX_PARALLEL_RUN_SOUTH_TYPES) {
    forEachSouth(config, southType, south => {
      const settings = south.settings as JsonObject;
      if (settings.settings) settings.settings = toDatabaseSouthSettings(southType, settings.settings as JsonObject);
    });
    forEachHistoryQuery(config, southType, settings => {
      if (settings.southSettings) settings.southSettings = toDatabaseSouthSettings(southType, settings.southSettings as JsonObject);
    });
  }
}

/** See `withoutOdbcAgentSettings`, for the connectors and the history queries */
function removeOdbcAgentSettings(config: JsonObject): void {
  forEachSouth(config, 'odbc', south => {
    const settings = south.settings as JsonObject;
    if (settings.settings) settings.settings = withoutOdbcAgentSettings(settings.settings as JsonObject);
  });
  forEachHistoryQuery(config, 'odbc', settings => {
    if (settings.southSettings) settings.southSettings = withoutOdbcAgentSettings(settings.southSettings as JsonObject);
  });
}

/** See `withoutOpcAgentSettings`, for the connectors and the history queries */
function removeOpcAgentSettings(config: JsonObject): void {
  forEachSouth(config, 'opc', south => {
    const settings = south.settings as JsonObject;
    if (settings.settings) settings.settings = withoutOpcAgentSettings(settings.settings as JsonObject);
  });
  forEachHistoryQuery(config, 'opc', settings => {
    if (settings.southSettings) settings.southSettings = withoutOpcAgentSettings(settings.southSettings as JsonObject);
  });
}

/** See `withConnectionAndReadTimeouts`, for the connectors and the history queries */
function addConnectionAndReadTimeouts(config: JsonObject): void {
  for (const southType of SOUTH_TYPES_WITH_NEW_TIMEOUTS) {
    forEachSouth(config, southType, south => {
      const settings = south.settings as JsonObject;
      if (settings.settings) settings.settings = withConnectionAndReadTimeouts(settings.settings as JsonObject);
    });
    forEachHistoryQuery(config, southType, settings => {
      if (settings.southSettings) settings.southSettings = withConnectionAndReadTimeouts(settings.southSettings as JsonObject);
    });
  }
}

/** See `toLocalOleDbSettings`, for the connectors and the history queries */
function useLocalOleDbDriver(config: JsonObject): void {
  forEachSouth(config, 'oledb', south => {
    const settings = south.settings as JsonObject;
    if (settings.settings) settings.settings = toLocalOleDbSettings(settings.settings as JsonObject);
  });
  forEachHistoryQuery(config, 'oledb', settings => {
    if (settings.southSettings) settings.southSettings = toLocalOleDbSettings(settings.southSettings as JsonObject);
  });
}

/** See `withoutPiAgentSettings` and `withPiValueFilter`, for the connectors, the history queries and their items */
function removePiAgentSettings(config: JsonObject): void {
  forEachSouth(config, 'osisoft-pi', south => {
    const settings = south.settings as JsonObject;
    if (settings.settings) settings.settings = withoutPiAgentSettings(settings.settings as JsonObject);
  });
  forEachHistoryQuery(config, 'osisoft-pi', settings => {
    if (settings.southSettings) settings.southSettings = withoutPiAgentSettings(settings.southSettings as JsonObject);
  });
  forEachSouthItem(config, 'osisoft-pi', item => {
    if (item.settings) item.settings = withPiValueFilter(item.settings as JsonObject);
  });
  forEachHistoryQueryItem(config, 'osisoft-pi', item => {
    if (item.settings) item.settings = withPiValueFilter(item.settings as JsonObject);
  });
}

/** See `toFieldProcessOperations`, on the links of the north connectors and of the history queries */
function convertFieldProcessesToOperations(config: JsonObject): void {
  const transformerIds = asObjects(config.transformers)
    .filter(
      transformer =>
        transformer.type === 'standard' &&
        FIELD_PROCESS_FUNCTION_NAMES.includes((transformer.settings as JsonObject).functionName as string)
    )
    .map(transformer => transformer.oIBusInternalId);
  const convert = (link: JsonObject): void => {
    if (transformerIds.includes(link.transformerId)) {
      link.options = toFieldProcessOperations((link.options as JsonObject | null) ?? {}) as JsonObject;
    }
  };
  forEachNorth(config, null, north => asObjects((north.settings as JsonObject).transformers).forEach(convert));
  forEachHistoryQuery(config, null, settings => asObjects(settings.northTransformers).forEach(convert));
}

/** Whether a North transformer applies to the OIBus API */
function usesOIBusApi(config: JsonObject): boolean {
  let used = false;
  forEachNorth(config, null, north => {
    used ||= asObjects((north.settings as JsonObject).transformers).some(
      link => (link.source as JsonObject | undefined)?.type === 'oibus-api'
    );
  });
  return used;
}

const IPV4_MAPPED_ADDRESS = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;
const IPV4_BYTE = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/** Whether a part of an IPv4 pattern (between dots, `*` matching any digits) can match a byte of an address */
const canMatchAByte = (part: string): boolean => {
  if (IPV4_BYTE.test(part)) return true;
  if (!/^[\d*]*\*[\d*]*$/.test(part)) return false;
  const regex = new RegExp(`^${part.replace(/\*/g, '\\d*')}$`);
  return Array.from({ length: 256 }, (_, byte) => String(byte)).some(byte => regex.test(byte));
};

/**
 * The IP filters (patterns where `*` matches any characters) become allowed addresses: IP addresses and CIDR ranges. A
 * filter allowing every address (`*`) allows `0.0.0.0/0` and `::/0`. An IPv4 pattern becomes the range of its leading
 * complete bytes (`192.168.1.*` → `192.168.1.0/24`), wider than the pattern when another byte follows them or one is
 * partly given (`192.168.1*` → `192.168.0.0/16`): its description then tells the pattern it was converted from, for the
 * user to narrow it. A filter that is neither (an IPv6 pattern, a pattern starting with `*`), or which never matched an
 * address (`192.168.01.*`: no byte is written `01`), is dropped, rather than allowing addresses it did not. Mirrors `replaceIpFiltersByAllowedAddresses` in the entity migration of the same version.
 */
export function toAllowedAddresses(ipFilters: Array<{ address: string; description: string | null }>): Array<AllowedAddress> {
  const allowedAddresses: Array<AllowedAddress> = [];
  const add = (address: string, description: string): void => {
    if (!allowedAddresses.some(allowed => allowed.address === address)) {
      allowedAddresses.push({ address, description });
    }
  };
  for (const ipFilter of ipFilters) {
    const pattern = ipFilter.address.trim();
    const description = ipFilter.description ?? '';
    const mapped = pattern.match(IPV4_MAPPED_ADDRESS);
    if (/^[*.]+$/.test(pattern)) {
      add('0.0.0.0/0', description);
      add('::/0', description);
    } else if (mapped && getAllowedAddressFamily(mapped[1])) {
      add(mapped[1], description);
    } else if (getAllowedAddressFamily(pattern) && !pattern.includes('/')) {
      add(pattern, description);
    } else if (pattern.includes('*') && !pattern.includes(':')) {
      const bytes = pattern.split('.');
      const prefixBytes = bytes.findIndex(byte => !IPV4_BYTE.test(byte));
      if (prefixBytes <= 0 || bytes.length > 4 || !bytes.every(canMatchAByte)) continue;
      const network = [...bytes.slice(0, prefixBytes), '0', '0', '0', '0'].slice(0, 4).join('.');
      const exact = bytes.slice(prefixBytes).every(byte => byte === '*');
      const note = `converted from ${pattern}`;
      add(`${network}/${prefixBytes * 8}`, exact ? description : description ? `${description} (${note})` : note);
    }
  }
  return allowedAddresses;
}

/**
 * The IP filters of the engine become the allowed addresses of its web server, content endpoints and proxy server (see
 * `toAllowedAddresses`), which they all applied to, and the setting enabling the content endpoints moves with their
 * allowed addresses: enabled when the OIBus API was used. The content endpoints get the size limits they had.
 */
function replaceIpFiltersByAllowedAddresses(config: JsonObject, engineSettings: JsonObject | undefined): void {
  const ipFilters = asObjects(config.ipFilters).map(ipFilter => ipFilter.settings as { address: string; description: string | null });
  delete config.ipFilters;
  if (!engineSettings) return;
  const allowedAddresses = toAllowedAddresses(ipFilters);
  const webServer = engineSettings.webServer as JsonObject | undefined;
  if (webServer) {
    setMissing(webServer, 'allowedAddresses', allowedAddresses);
    if (!webServer.contentEndpoint) {
      webServer.contentEndpoint = {
        enabled: (webServer.enableContentEndpoint as boolean | undefined) ?? usesOIBusApi(config),
        allowedAddresses,
        // The limits the content endpoints had, in MiB (see `addContentEndpointLimits` in the entity migration)
        maxFileSize: 1024,
        maxContentSize: 20
      };
    }
    delete webServer.enableContentEndpoint;
  }
  if (engineSettings.proxyServer) setMissing(engineSettings.proxyServer as JsonObject, 'allowedAddresses', allowedAddresses);
}

/**
 * The error and archive folders get their own maximum size, starting with the cache one: before, the cache maximum size
 * limited the three folders together. A size already set is kept. Mirrors `addErrorAndArchiveMaxSizes` in the entity
 * migration of the same version.
 */
export function addFolderMaxSizes(caching: JsonObject | undefined): void {
  const throttling = caching?.throttling as JsonObject | undefined;
  if (!throttling) return;
  for (const folder of [caching!.error, caching!.archive] as Array<JsonObject | undefined>) {
    if (folder) setMissing(folder, 'maxSize', throttling.maxSize);
  }
}

/** The settings of an item of a group which are the ones of the group (see `readItemsWithTheirGroup`) */
export const GROUP_ITEM_SETTINGS = [
  'maxReadInterval',
  'readDelay',
  'startTimeOffset',
  'endTimeOffset',
  'recoveryStrategy',
  'emptyIntervalStrategy',
  'cachingStrategy',
  'thresholdType',
  'maxCachingInterval'
];

/** The caching settings a group takes from its items (see `readItemsWithTheirGroup`) */
const GROUP_CACHING_SETTINGS = ['thresholdType', 'threshold', 'rangeLow', 'rangeHigh', 'maxCachingInterval'];

/** The caching settings in which an item of a group overrides its group, when they differ */
const ITEM_CACHING_OVERRIDES = ['threshold', 'rangeLow', 'rangeHigh'];

/**
 * The items of a group are read with its scan mode, history settings and caching settings, whether they synced with it or
 * not: the flag is removed, and the settings of their own are emptied. A group without the caching settings of the
 * threshold caching strategy and the max caching interval takes, for each one, the value most of its items have; its
 * items keep their threshold, range low and range high where they differ from the group's, overriding them. Can be
 * applied again to a configuration it has upgraded (exported by a 4.0.0 pre-release).
 */
export function readItemsWithTheirGroup(southSettings: JsonObject): void {
  const groups = new Map(asObjects(southSettings.groups).map(group => [group.id, group]));
  const items = asObjects(southSettings.items);
  for (const [groupId, group] of groups) {
    const historySettings = group.historySettings as JsonObject | undefined;
    if (!historySettings || 'thresholdType' in historySettings) continue;
    const groupItems = items.filter(item => item.groupId === groupId);
    for (const key of GROUP_CACHING_SETTINGS) {
      historySettings[key] = mostCommonValue(groupItems.map(item => item[key]));
    }
    for (const item of groupItems) {
      for (const key of ITEM_CACHING_OVERRIDES) {
        if (item[key] === historySettings[key]) item[key] = null;
      }
    }
  }
  for (const item of items) {
    delete item.syncWithGroup;
    if (!item.groupId || !groups.has(item.groupId)) continue;
    const group = groups.get(item.groupId)!;
    item.scanModeId = (group.standardSettings as JsonObject | undefined)?.scanModeId ?? item.scanModeId;
    for (const key of GROUP_ITEM_SETTINGS) {
      item[key] = null;
    }
  }
}

/** The value most of the given ones are, the first of them on a tie; null when none is set */
function mostCommonValue(values: Array<unknown>): unknown {
  const counts = new Map<unknown, number>();
  for (const value of values) {
    if (value !== null && value !== undefined) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  let result: unknown = null;
  for (const [value, count] of counts) {
    if (result === null || count > counts.get(result)!) result = value;
  }
  return result;
}

export const upgrade: ConfigUpgrade = {
  version: '4.0.0',
  description:
    'Add scan mode scheduling types, certificate chains, item caching strategies and configuration workflows; ' +
    'move SQL items CSV serialization to record-list-to-csv transformers; replace the raw resampling of OPC UA and OPC items with none; ' +
    'replace the time-values transformers and data type by record-list ones, sending the point-based souths to OIAnalytics through ' +
    'record-list-to-oianalytics transformers; replace the iso and ignore transformers by passthroughs, the data without transformer ' +
    'being dropped; group the options of the record-list-to-oianalytics transformers by reference, timestamp and value; ' +
    'rename the any data type file; replace the csv-to-mqtt, csv-to-record-list and json-to-oianalytics transformers by ' +
    'file-to-mqtt, file-to-record-list and file-to-oianalytics ones, reading both CSV and JSON files; replace the json-to-csv, ' +
    'record-list-to-csv and record-list-to-json transformers by file-to-file and record-list-to-file ones, writing both CSV and JSON files; ' +
    'only send files to the File Writer North; send record lists from the South OIAnalytics, its CSV files being written by ' +
    'record-list-to-file transformers; compress the files of the folder scanner, FTP and SFTP souths in file-to-file transformers; ' +
    'send the OIAnalytics setpoints as record lists, replacing the setpoint transformers by record-list ones; ' +
    'replace the file transformer by file-to-file ones sending the files as they are; ' +
    'move the filename prefix and suffix of the File Writer and SFTP norths to the filename of their transformers; ' +
    'add the connection and write timeouts of the OPC UA norths, and the connection timeout and subscription settings of the OPC UA souths; ' +
    'add the description of the south and history query items; ' +
    'add the empty interval strategy of the history items and groups, keeping the tracked instant when no data is found; ' +
    'add the max parallel runs of the InfluxDB, MSSQL, MySQL, ODBC, Oracle and PostgreSQL souths, keeping their queries sequential, ' +
    'and group the connection settings of the InfluxDB, MSSQL, MySQL, Oracle and PostgreSQL souths, with the idle timeout of their connection pool; ' +
    'move the request timeout of the MSSQL and PostgreSQL souths to their items; ' +
    'add the connection and read timeouts of the OPC and PI souths; ' +
    'add the TLS settings of the MySQL and Oracle souths, TLS off; ' +
    'validate the certificate of an https:// InfluxDB server with the standard validation, or against a certificate of the store; ' +
    'add the setting enabling the content endpoints of the web server, enabled when a North transformer applies to the OIBus API; ' +
    'replace the IP filters by the allowed addresses (IP addresses and CIDR ranges) of the web server, content endpoints and proxy ' +
    'server, each one allowing the former filters; ' +
    'give the error and archive folders of the North connectors and history queries their own maximum size; ' +
    'add the description of the engine; ' +
    'validate the certificate of an https:// Loki server the logs are exported to with the standard validation; ' +
    'keep the protocol of the export of the logs to syslog, with the standard validation and no client certificate for TLS; ' +
    'remove the paths of the user certificate of the OPC UA connectors, which select it in the certificate store, as their ' +
    'communication certificate; ' +
    'add the trust in the identity of the server of the connectors and history queries, none yet: a user trusts the ' +
    'identity of their server; ' +
    'add the kind of the certificates of the store, which are all presented by OIBus with their private key, their format, ' +
    'their purposes (from their extended key usages), their status (active) and their origin (added to the store); ' +
    'validate the certificate of the server of the REST, OIAnalytics, MQTT and PostgreSQL connectors with the standard ' +
    'validation, or against a certificate of the store, to select, for the ones which accepted any certificate; ' +
    'group the proxy settings of the REST, OIAnalytics, Amazon S3, Azure Blob and Azure Data Explorer connectors, validating ' +
    'the certificate of an https:// proxy with the standard validation; ' +
    'validate the certificate of the storage endpoint of the Azure Blob connectors with the standard validation, or against a ' +
    'certificate of the store; ' +
    'read the items of a group with its scan mode, history settings and caching strategy, whether they synced with it or not; ' +
    'keep the plain FTP of the FTP souths, which gain FTPS; ' +
    'remove the paths of the certificate and private key files of the MQTT connectors authenticating with a certificate, ' +
    'which select it in the certificate store',
  apply: config => {
    const catalog = transformerCatalog(config);

    for (const scanMode of asObjects(config.scanModes)) {
      const settings = scanMode.settings as JsonObject;
      setMissing(settings, 'type', 'cron');
      setMissing(settings, 'interval', null);
      setMissing(settings, 'activationWindow', null);
    }
    for (const certificate of asObjects(config.certificates)) {
      const settings = certificate.settings as JsonObject;
      setMissing(settings, 'certificateChain', null);
      // Every certificate exported until now is presented by OIBus, with its private key
      setMissing(settings, 'kind', 'key-pair');
      const { certificationAuthority, fingerprint, keyType, keySize, keyCurve } = describeCertificate(String(settings.certificate ?? ''));
      setMissing(settings, 'certificationAuthority', certificationAuthority);
      setMissing(settings, 'fingerprint', fingerprint);
      setMissing(settings, 'keyType', keyType);
      setMissing(settings, 'keySize', keySize);
      setMissing(settings, 'keyCurve', keyCurve);
      // Every certificate exported until now is an active X.509 certificate, presented as its extended key usages tell
      setMissing(settings, 'format', 'x509');
      // added to the store, not a certification authority of Node.js or of the operating system revoked in OIBus
      setMissing(settings, 'origin', 'oibus');
      // the purposes are given once the connectors using them are upgraded (see `addCertificatePurposes`)
      setMissing(settings, 'status', 'active');
      setMissing(settings, 'revokedAt', null);
      setMissing(settings, 'revokedBy', null);
      setMissing(settings, 'revocationReason', null);
    }

    migrateSqlSouthItems(config, catalog);
    migrateSqlHistoryQueryItems(config, catalog);

    const engineSettings = (config.engine as JsonObject | undefined)?.settings as JsonObject | undefined;
    if (engineSettings) {
      setMissing(engineSettings, 'auditRetentionDuration', 90);
      setMissing(engineSettings, 'metricsRetentionDuration', 30);
      // The limits of the transformations they had (mirrors `addTransformationLimits`): the 64 MiB given to the custom
      // transformers below fit in this memory, whatever the memory of the OIBus importing the configuration
      setMissing(engineSettings, 'transformation', {
        largeFileSize: 16,
        maxConcurrentLargeFiles: 2,
        maxConcurrentCustomTransformers: 3,
        customTransformerMemory: 256
      });
      if (engineSettings.general) setMissing(engineSettings.general as JsonObject, 'description', null);
      // The proxy server can serve HTTPS, and the forward proxy validate the certificate of an https:// upstream proxy
      const proxyServer = engineSettings.proxyServer as JsonObject | undefined;
      if (proxyServer) {
        setMissing(proxyServer, 'https', { enabled: false, certificateId: null });
        if (proxyServer.forward) {
          setMissing(proxyServer.forward as JsonObject, 'certificateValidation', 'standard');
          setMissing(proxyServer.forward as JsonObject, 'trustedCertificateId', null);
        }
      }
      if (engineSettings.logger) {
        setMissing(engineSettings.logger as JsonObject, 'auditRetentionDuration', 90);
        setMissing(engineSettings.logger as JsonObject, 'metricsRetentionDuration', 30);
        // The export of the logs to Loki validates the certificate of an https:// Loki server
        const loki = (engineSettings.logger as JsonObject).loki as JsonObject | undefined;
        if (loki) {
          setMissing(loki, 'certificateValidation', 'standard');
          setMissing(loki, 'trustedCertificateId', null);
        }
        // The export of the logs to syslog may use TLS: the settings keep their protocol (UDP or TCP)
        const syslog = (engineSettings.logger as JsonObject).syslog as JsonObject | undefined;
        if (syslog) {
          setMissing(syslog, 'certificateValidation', 'standard');
          setMissing(syslog, 'trustedCertificateId', null);
          setMissing(syslog, 'clientCertificateId', null);
        }
        // The stored logs were limited by number, they are now kept for a number of days by level
        const database = (engineSettings.logger as JsonObject).database as JsonObject | undefined;
        if (database) {
          delete database.maxNumberOfLogs;
          setMissing(database, 'retention', { error: 90, info: 30, debug: 7, trace: 1 });
        }
      }
    }
    // Before replaceIsoAndIgnoreTransformers adds a transformer applying to the OIBus API to every North
    replaceIpFiltersByAllowedAddresses(config, engineSettings);

    forEachSouth(config, null, south => {
      const settings = south.settings as JsonObject;
      setMissing(settings, 'configurationWorkflows', []);
      // The workflows of a 4.0.0 pre-release add no field to their records
      asObjects(settings.configurationWorkflows).forEach(workflow => setMissing(workflow, 'addedFields', []));
      const defaultCachingStrategy = IOT_FAMILY_SOUTH_TYPES.includes(south.type as string) ? 'allValues' : null;
      const defaultEmptyIntervalStrategy = HISTORY_SOUTH_TYPES.includes(south.type as string) ? 'keep' : null;
      for (const item of asObjects(settings.items)) {
        setMissing(item, 'cachingStrategy', defaultCachingStrategy);
        setMissing(item, 'emptyIntervalStrategy', defaultEmptyIntervalStrategy);
        for (const key of [
          'description',
          'thresholdType',
          'threshold',
          'rangeLow',
          'rangeHigh',
          'maxCachingInterval',
          'createdByWorkflowId',
          'disabledReason'
        ]) {
          setMissing(item, key, null);
        }
      }
      for (const group of asObjects(settings.groups)) {
        setMissing(group.historySettings as JsonObject, 'cachingStrategy', defaultCachingStrategy);
        setMissing(group.historySettings as JsonObject, 'emptyIntervalStrategy', defaultEmptyIntervalStrategy);
      }
    });
    // mirrors `v4.0.0_1` in the entity migrations
    forEachSouth(config, null, south => readItemsWithTheirGroup(south.settings as JsonObject));
    forEachHistoryQueryItem(config, null, item => setMissing(item, 'description', null));

    for (const southType of RAW_RESAMPLING_SOUTH_TYPES) {
      const updateResampling = (item: JsonObject): void => {
        item.settings = toNoneResamplingItemSettings(southType, item.settings as JsonObject) ?? item.settings;
      };
      forEachSouthItem(config, southType, updateResampling);
      forEachHistoryQueryItem(config, southType, updateResampling);
    }

    const addReferenceProcess = (link: JsonObject): void => {
      if (!OIANALYTICS_TRANSFORMER_FUNCTION_NAMES.includes(catalog.functionName(link.transformerId) ?? '')) return;
      link.options = { ...((link.options as JsonObject | null) ?? {}) };
      setMissing(link.options as JsonObject, 'referenceProcess', null);
    };
    forEachNorth(config, null, north => asObjects((north.settings as JsonObject).transformers).forEach(addReferenceProcess));
    forEachHistoryQuery(config, null, settings => asObjects(settings.northTransformers).forEach(addReferenceProcess));

    if (migrateTimeValuesTransformers(config)) {
      addOIAnalyticsTransformers(config);
    }
    replaceIsoAndIgnoreTransformers(config);

    const oiaTransformerIds = asObjects(config.transformers)
      .filter(
        transformer =>
          transformer.type === 'standard' && (transformer.settings as JsonObject).functionName === RECORD_LIST_TO_OIANALYTICS_FUNCTION_NAME
      )
      .map(transformer => transformer.oIBusInternalId);
    const groupOIAnalyticsOptions = (link: JsonObject): void => {
      if (oiaTransformerIds.includes(link.transformerId)) {
        link.options = toGroupedOIAnalyticsOptions((link.options as JsonObject | null) ?? {});
      }
    };
    forEachNorth(config, null, north => asObjects((north.settings as JsonObject).transformers).forEach(groupOIAnalyticsOptions));
    forEachHistoryQuery(config, null, settings => asObjects(settings.northTransformers).forEach(groupOIAnalyticsOptions));

    replaceCsvAndJsonTransformers(config, FILE_TRANSFORMER_REPLACEMENTS, toFileTransformerOptions);
    replaceCsvAndJsonTransformers(config, FILE_OUTPUT_TRANSFORMER_REPLACEMENTS, toFileOutputTransformerOptions);

    for (const transformer of asObjects(config.transformers)) {
      const settings = transformer.settings as JsonObject;
      settings.inputType = toFileDataType(settings.inputType as string);
      settings.outputType = toFileDataType(settings.outputType as string);
    }

    convertFileWriterLinks(config);
    convertOIAnalyticsSouths(config);
    moveCompressionToNorths(config);
    mergeSetpointsIntoRecordLists(config);
    replaceFileTransformer(config);
    moveFilenamePrefixAndSuffixToTransformers(config);
    addOPCUATimeoutsAndSubscriptionSettings(config);
    removeOPCUAUserCertificateFiles(config);
    addDatabaseConnectionSettings(config);
    convertFieldProcessesToOperations(config);
    removeOdbcAgentSettings(config);
    removeOpcAgentSettings(config);
    useLocalOleDbDriver(config);
    removePiAgentSettings(config);
    addConnectionAndReadTimeouts(config);
    addTrustedServerEntries(config);
    useTrustedCertificates(config);
    useMSSQLCertificateValidation(config);
    removeMQTTClientCertificateFiles(config);
    addCertificatePurposes(config);
    groupProxySettings(config);
    addAzureBlobCertificateValidation(config);
    // the FTP souths keep plain FTP, with the standard validation once they switch to FTPS (mirrors `addFTPEncryption` in the
    // entity migration)
    forEachSouth(config, 'ftp', south => {
      const settings = (south.settings as JsonObject).settings as JsonObject | undefined;
      if (!settings || settings.encryption !== undefined) return;
      Object.assign(settings, { encryption: 'none', certificateValidation: 'standard', trustedCertificateId: null });
    });
    forEachNorth(config, null, north => addFolderMaxSizes((north.settings as JsonObject).caching as JsonObject | undefined));
    forEachHistoryQuery(config, null, settings => addFolderMaxSizes(settings.caching as JsonObject | undefined));
    // the users keep the light theme they had (mirrors `addUserTheme` in the entity migration)
    for (const user of asObjects(config.users)) {
      setMissing(user.settings as JsonObject, 'theme', 'light');
    }
    // the queues of the norths keep the limits they had (mirrors `addNorthCacheQueueLimits`)
    forEachNorth(config, null, north => {
      const throttling = ((north.settings as JsonObject).caching as JsonObject | undefined)?.throttling as JsonObject | undefined;
      if (!throttling) return;
      setMissing(throttling, 'maxQueuedContents', 100);
      setMissing(throttling, 'maxQueuedContentSize', 64);
    });
    // the custom transformers keep the largest content they accepted (mirrors `addCustomTransformerMaxInputSize`)
    for (const transformer of asObjects(config.transformers)) {
      if (transformer.type === 'custom') setMissing(transformer.settings as JsonObject, 'maxInputSize', 64);
    }

    return config;
  }
};
