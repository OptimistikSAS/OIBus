import Joi from 'joi';

import {
  CERTIFICATE_FORMATS,
  CERTIFICATE_ORIGINS,
  CERTIFICATE_STATUSES,
  KEY_PAIR_CERTIFICATE_PURPOSES
} from '../../../shared/model/domain/certificate.model';
import { RECORD_FILTER_OPERATORS } from '../../../shared/model/domain/configuration-workflow.model';
import { NORTH_CACHE_QUEUE_LIMITS_BOUNDS } from '../../../shared/model/domain/engine.model';
import { HISTORY_QUERY_STATUS } from '../../../shared/model/domain/history-query.model';

import {
  engineGeneralSchema,
  engineLoggerSchema,
  engineProxySchema,
  engineTransformationSchema,
  engineWebServerSchema,
  scanModeSchema,
  userSchema
} from '../../web-server/controllers/validators/oibus-validation-schema';
import { FIELD_OPERATIONS_SCHEMA } from '../field-process.utils';

/**
 * Structural Joi schema of the configuration (`ConfigExportDTO['config']`) in the CURRENT shape, applied
 * after the upgrade chain: every section, entity and field the import reads must be there with the
 * right type, so a missing upgrade step fails validation instead of crashing the write or importing a
 * half-understood entity. Keys not described here are allowed (validated with `allowUnknown`), so a
 * file carrying extra metadata (e.g. from OIAnalytics) still imports.
 *
 * Connector/item settings blobs are only checked to be objects here: they are validated against their
 * manifests afterwards, like the create/update endpoints do.
 *
 * Must be kept in sync with the DTOs built by `ConfigTransferBuilderService`.
 */

/**
 * The reserved scan mode id push-driven south connectors (MQTT, OPC-UA DA subscriptions, …) and the
 * engine special-case by id. It is seeded with `type: 'cron'` but an empty `cron` (nothing ever
 * schedules it), which `scanModeSchema`'s cron validator rejects, and an import only ever matches it
 * back to the local row by id, so its settings are not validated.
 */
export const RESERVED_SCAN_MODE_ID = 'subscription';

/**
 * The id of an entity. The import keeps it, and some name the folders of their entity (`cache/north-<id>`): only the
 * characters OIBus puts in the ids it generates (now, and with the nanoid of the previous versions) are accepted. The
 * elements of an entity (items, groups, workflows, transformers with their options) name no folder, and the API can set
 * their id: any text is accepted.
 */
const entityId = Joi.string()
  .pattern(/^[A-Za-z0-9_-]+$/, 'identifier')
  .max(64)
  .required();

const auditFields = {
  oIBusInternalId: entityId,
  oIBusCreatedBy: Joi.string().allow(null, ''),
  oIBusUpdatedBy: Joi.string().allow(null, ''),
  oIBusCreatedAt: Joi.string().allow(null, ''),
  oIBusUpdatedAt: Joi.string().allow(null, '')
};

const nullableNumber = Joi.number().allow(null).required();
const nullableString = Joi.string().allow(null, '').required();
const settingsBlob = Joi.object().required();

const itemLight = Joi.object({
  id: Joi.string().required(),
  name: Joi.string().required(),
  enabled: Joi.boolean().required()
});

const scanModeEntry = Joi.object({
  ...auditFields,
  settings: Joi.when('oIBusInternalId', {
    is: RESERVED_SCAN_MODE_ID,
    then: Joi.object().required(),
    otherwise: scanModeSchema.required()
  })
});

const certificateEntry = Joi.object({
  ...auditFields,
  settings: Joi.object({
    name: Joi.string().required(),
    description: nullableString,
    publicKey: Joi.string().allow('').required(),
    certificate: Joi.string().allow('').required(),
    certificateChain: nullableString,
    expiry: nullableString,
    format: Joi.string().valid(...CERTIFICATE_FORMATS),
    // where the entry comes from: `oibus` when added to the store (default), `nodejs` / `system` for a certification authority
    // of Node.js or of the operating system revoked in OIBus
    origin: Joi.string().valid(...CERTIFICATE_ORIGINS),
    // a trusted certificate only trusts, a certificate with its private key is presented
    purposes: Joi.when('kind', {
      is: 'trusted',
      then: Joi.array().items(Joi.string().valid('trust')).min(1),
      otherwise: Joi.array()
        .items(Joi.string().valid(...KEY_PAIR_CERTIFICATE_PURPOSES))
        .min(1)
    }),
    status: Joi.string().valid(...CERTIFICATE_STATUSES)
  }).required()
});

const transformerEntry = Joi.object({
  oIBusInternalId: entityId,
  type: Joi.string().valid('custom', 'standard').required(),
  settings: Joi.when('type', {
    is: 'standard',
    then: Joi.object({
      functionName: Joi.string().required(),
      inputType: Joi.string().required(),
      outputType: Joi.string().required()
    }).required(),
    otherwise: Joi.object({
      name: Joi.string().required(),
      description: nullableString,
      inputType: Joi.string().required(),
      outputType: Joi.string().required(),
      language: Joi.string().required(),
      timeout: Joi.number().integer().min(100).required(),
      maxInputSize: Joi.number().integer().min(1).required(),
      customCode: Joi.string().required()
    }).required()
  }),
  manifest: Joi.object().required()
});

const southItemEntry = Joi.object({
  id: Joi.string().required(),
  name: Joi.string().required(),
  description: Joi.string().allow(null, ''),
  enabled: Joi.boolean().required(),
  settings: settingsBlob,
  scanModeId: Joi.string().allow(null).required(),
  scanModeName: Joi.string().allow(null),
  groupId: Joi.string().allow(null).required(),
  groupName: Joi.string().allow(null),
  maxReadInterval: nullableNumber,
  readDelay: nullableNumber,
  startTimeOffset: nullableNumber,
  endTimeOffset: nullableNumber,
  recoveryStrategy: Joi.string().valid('oldest', 'newest').allow(null).required(),
  emptyIntervalStrategy: Joi.string().valid('keep', 'advance').allow(null).required(),
  cachingStrategy: Joi.string().valid('allValues', 'onChange', 'threshold').allow(null).required(),
  thresholdType: Joi.string().valid('absolute', 'percentage').allow(null).required(),
  threshold: nullableNumber,
  rangeLow: nullableNumber,
  rangeHigh: nullableNumber,
  maxCachingInterval: nullableNumber,
  createdByWorkflowId: Joi.string().allow(null),
  disabledReason: Joi.string().allow(null)
});

const southGroupEntry = Joi.object({
  id: Joi.string().required(),
  standardSettings: Joi.object({
    name: Joi.string().required(),
    scanModeId: Joi.string().required()
  }).required(),
  historySettings: Joi.object({
    startTimeOffset: nullableNumber,
    endTimeOffset: nullableNumber,
    maxReadInterval: nullableNumber,
    readDelay: nullableNumber,
    recoveryStrategy: Joi.string().valid('oldest', 'newest').allow(null).required(),
    emptyIntervalStrategy: Joi.string().valid('keep', 'advance').allow(null).required(),
    cachingStrategy: Joi.string().valid('allValues', 'onChange', 'threshold').allow(null).required(),
    thresholdType: Joi.string().valid('absolute', 'percentage').allow(null).required(),
    threshold: nullableNumber,
    rangeLow: nullableNumber,
    rangeHigh: nullableNumber,
    maxCachingInterval: nullableNumber
  }).required()
});

/**
 * Same rules `ConfigurationWorkflowService` enforces on create/update: a workflow is either local
 * (`itemFieldMapping` set, at least one identity key field) or remote (`pushToOIAnalytics`), never both
 * nor neither.
 */
const configurationWorkflowEntry = Joi.object({
  id: Joi.string().required(),
  name: Joi.string().required(),
  description: Joi.string().allow(null, ''),
  discoveryScope: Joi.object().required(),
  identityKeyFields: Joi.array().items(Joi.string()).required(),
  fieldProcesses: Joi.array()
    .items(Joi.object({ field: Joi.string().required(), operations: FIELD_OPERATIONS_SCHEMA.required() }))
    .required(),
  addedFields: Joi.array()
    .items(Joi.object({ field: Joi.string().required(), value: Joi.string().allow('').required() }))
    .required(),
  eligibilityFilter: Joi.array()
    .items(
      Joi.object({
        field: Joi.string().required(),
        operator: Joi.string()
          .valid(...RECORD_FILTER_OPERATORS)
          .required(),
        value: Joi.string().allow('')
      })
    )
    .required(),
  itemFieldMapping: Joi.object().pattern(Joi.string(), Joi.string().allow('')).allow(null).required(),
  pushToOIAnalytics: Joi.boolean().required(),
  pushedFields: Joi.array().items(Joi.string()).required(),
  scanModeId: Joi.string().allow(null).required(),
  enabled: Joi.boolean().required()
}).custom((workflow: { itemFieldMapping: object | null; pushToOIAnalytics: boolean; identityKeyFields: Array<string> }, helpers) => {
  if (workflow.itemFieldMapping !== null && workflow.pushToOIAnalytics) {
    return helpers.message({ custom: 'A configuration workflow cannot both create/update items and push to OIAnalytics' });
  }
  if (workflow.itemFieldMapping === null && !workflow.pushToOIAnalytics) {
    return helpers.message({ custom: 'A configuration workflow must either create/update items or push to OIAnalytics' });
  }
  if (!workflow.pushToOIAnalytics && workflow.identityKeyFields.length === 0) {
    return helpers.message({ custom: 'A configuration workflow creating/updating items requires at least one identity key field' });
  }
  return workflow;
});

const southEntry = Joi.object({
  ...auditFields,
  type: Joi.string().required(),
  settings: Joi.object({
    type: Joi.string().required(),
    name: Joi.string().required(),
    description: nullableString,
    enabled: Joi.boolean().required(),
    settings: settingsBlob,
    items: Joi.array().items(southItemEntry).required(),
    groups: Joi.array().items(southGroupEntry).required(),
    configurationWorkflows: Joi.array().items(configurationWorkflowEntry).required()
  }).required()
});

const cachingSchema = Joi.object({
  trigger: Joi.object({
    scanModeId: Joi.string().required(),
    scanModeName: Joi.string().allow(null),
    numberOfElements: Joi.number().required(),
    numberOfFiles: Joi.number().required()
  }).required(),
  throttling: Joi.object({
    runMinDelay: Joi.number().required(),
    maxSize: Joi.number().required(),
    maxNumberOfElements: Joi.number().required()
  }).required(),
  error: Joi.object({
    retryInterval: Joi.number().required(),
    retryCount: Joi.number().required(),
    retentionDuration: Joi.number().required(),
    maxSize: Joi.number().required()
  }).required(),
  archive: Joi.object({
    enabled: Joi.boolean().required(),
    retentionDuration: Joi.number().required(),
    maxSize: Joi.number().required()
  }).required()
}).required();

/** The caching of a north connector: the one of a history query, with the limits of the queue of the north */
const northCachingSchema = cachingSchema.keys({
  throttling: Joi.object({
    runMinDelay: Joi.number().required(),
    maxSize: Joi.number().required(),
    maxNumberOfElements: Joi.number().required(),
    maxQueuedContents: Joi.number()
      .integer()
      .min(NORTH_CACHE_QUEUE_LIMITS_BOUNDS.maxQueuedContents.min)
      .max(NORTH_CACHE_QUEUE_LIMITS_BOUNDS.maxQueuedContents.max)
      .required(),
    maxQueuedContentSize: Joi.number()
      .integer()
      .min(NORTH_CACHE_QUEUE_LIMITS_BOUNDS.maxQueuedContentSize.min)
      .max(NORTH_CACHE_QUEUE_LIMITS_BOUNDS.maxQueuedContentSize.max)
      .required()
  }).required()
});

const transformerSourceSchema = Joi.object({
  type: Joi.string().valid('south', 'oianalytics-setpoint', 'oibus-api').required(),
  southId: Joi.when('type', { is: 'south', then: Joi.string().required() }),
  groupId: Joi.string(),
  items: Joi.when('type', { is: 'south', then: Joi.array().items(itemLight).required() }),
  excludedItems: Joi.array().items(itemLight),
  dataSourceId: Joi.string()
}).required();

const northEntry = Joi.object({
  ...auditFields,
  type: Joi.string().required(),
  settings: Joi.object({
    type: Joi.string().required(),
    name: Joi.string().required(),
    description: nullableString,
    enabled: Joi.boolean().required(),
    settings: settingsBlob,
    caching: northCachingSchema,
    transformers: Joi.array()
      .items(
        Joi.object({
          id: Joi.string().required(),
          transformerId: Joi.string().required(),
          options: Joi.object().required(),
          source: transformerSourceSchema
        })
      )
      .required()
  }).required()
});

const historyQueryEntry = Joi.object({
  ...auditFields,
  settings: Joi.object({
    name: Joi.string().required(),
    description: nullableString,
    status: Joi.string()
      .valid(...HISTORY_QUERY_STATUS)
      .required(),
    southType: Joi.string().required(),
    southSettings: settingsBlob,
    queryTimeRange: Joi.object({
      startTime: Joi.string().required(),
      endTime: Joi.string().required(),
      maxReadInterval: Joi.number().required(),
      readDelay: Joi.number().required()
    }).required(),
    northType: Joi.string().required(),
    northSettings: settingsBlob,
    caching: cachingSchema,
    items: Joi.array()
      .items(
        Joi.object({
          id: Joi.string().required(),
          name: Joi.string().required(),
          description: Joi.string().allow(null, ''),
          enabled: Joi.boolean().required(),
          settings: settingsBlob
        })
      )
      .required(),
    northTransformers: Joi.array()
      .items(
        Joi.object({
          id: Joi.string().required(),
          transformerId: Joi.string().required(),
          options: Joi.object().required(),
          items: Joi.array().items(itemLight).required()
        })
      )
      .required()
  }).required()
});

/**
 * The engine's name, web server, transformation, proxy server and logging settings are imported (see
 * `ConfigImportService.importConfiguration`). Every logger sub-section is required here, unlike on the
 * update endpoint, since an import writes all of them at once.
 */
const importedEngineLoggerSchema = engineLoggerSchema.fork(
  ['auditRetentionDuration', 'metricsRetentionDuration', 'console', 'file', 'database', 'loki', 'oia', 'syslog'],
  schema => schema.required()
);

export const CONFIG_SCHEMA = Joi.object({
  engine: Joi.object({
    settings: Joi.object({
      general: engineGeneralSchema.required(),
      webServer: engineWebServerSchema.required(),
      transformation: engineTransformationSchema.required(),
      proxyServer: engineProxySchema.required(),
      logger: importedEngineLoggerSchema.required()
    }).required()
  }).required(),
  registration: Joi.object().required(),
  scanModes: Joi.array().items(scanModeEntry).required(),
  certificates: Joi.array().items(certificateEntry).required(),
  southConnectors: Joi.array().items(southEntry).required(),
  northConnectors: Joi.array().items(northEntry).required(),
  users: Joi.array()
    .items(Joi.object({ ...auditFields, settings: userSchema.required() }))
    .required(),
  transformers: Joi.array().items(transformerEntry).required(),
  historyQueries: Joi.array().items(historyQueryEntry).required()
}).required();

/** Top-level shape of an export file, checked before anything else. */
export const EXPORT_FILE_SCHEMA = Joi.object({
  oibusVersion: Joi.string().required(),
  exportedAt: Joi.string(),
  config: Joi.object().required()
}).required();
