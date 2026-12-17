import Joi from 'joi';
import { DateTime } from 'luxon';

import { THEMES } from '../../../../shared/model/common/types';
import type { ProxySettings } from '../../../../shared/model/connector/proxy.model';
import {
  getApplicableProxyKeys,
  isValidProxyUrl,
  PROXY_CERTIFICATE_VALIDATIONS,
  PROXY_URL_PATTERN
} from '../../../../shared/model/connector/proxy.model';
import { INPUT_TYPES, OUTPUT_TYPES } from '../../../../shared/model/connector/transformer-manifest.model';
import { API_TOKEN_NAME_MAX_LENGTH, API_TOKEN_SCOPES } from '../../../../shared/model/domain/api-token.model';
import { CERTIFICATE_KEY_TYPES, CERTIFICATE_PURPOSES, EC_KEY_SIZES } from '../../../../shared/model/domain/certificate.model';
import {
  AUTH_TOKEN_DURATIONS,
  CONTENT_ENDPOINT_MAX_CONTENT_SIZE,
  CONTENT_ENDPOINT_MAX_FILE_SIZE,
  getAllowedAddressFamily,
  isValidDestinationHost,
  STANDARD_CERTIFICATE_AUTHORITIES,
  SYSLOG_PROTOCOLS,
  TRANSFORMATION_SETTINGS_BOUNDS
} from '../../../../shared/model/domain/engine.model';
import type { ScanModeInterval } from '../../../../shared/model/domain/scan-mode.model';
import { INTERVAL_UNITS, SCAN_MODE_TYPES } from '../../../../shared/model/domain/scan-mode.model';
import { SERVER_CERTIFICATE_VALIDATIONS } from '../../../../shared/model/domain/server-identity.model';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../../../shared/model/domain/user.model';

import { intervalToMs, MAX_INTERVAL_MS, MIN_INTERVAL_MS } from '../../../service/scan-mode.utils';
import { validateCronExpression } from '../../../service/utils';

const TIME_OF_DAY_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

const activationWindowSchema: Joi.ObjectSchema = Joi.object({
  dateRange: Joi.object({
    start: Joi.string().isoDate().allow(null),
    end: Joi.string().isoDate().allow(null)
  }).allow(null),
  recurring: Joi.object({
    timezone: Joi.string().custom(timezoneValidator).required(),
    daysOfWeek: Joi.array().items(Joi.number().integer().min(0).max(6)).unique().allow(null),
    timeOfDay: Joi.object({
      start: Joi.string().pattern(TIME_OF_DAY_REGEX).required().messages({
        'string.pattern.base': '"timeOfDay.start" must be a time of day in HH:mm format'
      }),
      end: Joi.string().pattern(TIME_OF_DAY_REGEX).required().messages({
        'string.pattern.base': '"timeOfDay.end" must be a time of day in HH:mm format'
      })
    }).allow(null)
  }).allow(null)
});

const scanModeSchema: Joi.ObjectSchema = Joi.object({
  name: Joi.string().required(),
  description: Joi.string().required().allow(null, ''),
  type: Joi.string()
    .valid(...SCAN_MODE_TYPES)
    .required(),
  cron: Joi.when('type', {
    is: 'cron',
    then: Joi.string().custom(cronValidator).required(),
    // Interval scan modes still persist an empty cron, so accept and ignore whatever is sent.
    otherwise: Joi.string().allow(null, '').optional()
  }),
  interval: Joi.when('type', {
    is: 'interval',
    then: Joi.object({
      value: Joi.number().integer().positive().required(),
      unit: Joi.string()
        .valid(...INTERVAL_UNITS)
        .required()
    })
      .custom(intervalBoundsValidator)
      .required(),
    otherwise: Joi.valid(null).optional()
  }),
  activationWindow: activationWindowSchema.allow(null)
});

const certificateSchema: Joi.ObjectSchema = Joi.object({
  name: Joi.string().required(),
  description: Joi.string().required().allow(null, ''),
  purposes: Joi.array()
    .items(Joi.string().valid(...CERTIFICATE_PURPOSES))
    .min(1)
    .unique()
    .optional(),
  regenerateCertificate: Joi.boolean(),
  options: Joi.object({
    commonName: Joi.string().required(),
    countryName: Joi.string().required(),
    localityName: Joi.string().required(),
    organizationName: Joi.string().required(),
    stateOrProvinceName: Joi.string().required(),
    daysBeforeExpiry: Joi.number().min(1),
    keyType: Joi.string().valid(...CERTIFICATE_KEY_TYPES),
    keySize: Joi.when('keyType', {
      is: 'ec',
      // the NIST curves P-256 and P-384
      then: Joi.number().valid(...EC_KEY_SIZES),
      // RSA keys of at least 2048 bits, as security policies such as OPC UA Basic256Sha256 require; beyond 16384 bits, the
      // generation takes minutes
      otherwise: Joi.number().integer().min(2048).max(16384)
    })
  }).when('regenerateCertificate', {
    is: true,
    then: Joi.required(),
    otherwise: Joi.optional().allow(null)
  })
});

const certificateImportSchema: Joi.ObjectSchema = Joi.object({
  name: Joi.string().required(),
  description: Joi.string().required().allow(null, '')
});

const certificateRevokeSchema: Joi.ObjectSchema = Joi.object({
  reason: Joi.string().max(1024).allow(null, '')
});

const sshHostKeyImportSchema: Joi.ObjectSchema = Joi.object({
  name: Joi.string().required(),
  description: Joi.string().required().allow(null, ''),
  publicKey: Joi.string().required()
});

const certificatePrivateKeyExportSchema: Joi.ObjectSchema = Joi.object({
  passphrase: Joi.string().min(8).max(1024).required()
});

const logRetentionDays = Joi.number().integer().required().min(1).max(3650);

const engineLoggerSchema = Joi.object({
  auditRetentionDuration: Joi.number().integer().min(0).allow(null),
  metricsRetentionDuration: Joi.number().integer().min(0).allow(null),
  console: Joi.object({
    level: Joi.string().required().allow('silent', 'error', 'warning', 'info', 'debug', 'trace')
  }),
  file: Joi.object({
    level: Joi.string().required().allow('silent', 'error', 'warning', 'info', 'debug', 'trace'),
    maxFileSize: Joi.number().integer().required().min(1),
    numberOfFiles: Joi.number().integer().required().min(1)
  }),
  database: Joi.object({
    level: Joi.string().required().allow('silent', 'error', 'warning', 'info', 'debug', 'trace'),
    // days, by level: at least a day, the logs being only bounded by their retention
    retention: Joi.object({
      error: logRetentionDays,
      info: logRetentionDays,
      debug: logRetentionDays,
      trace: logRetentionDays
    }).required()
  }),
  loki: Joi.object({
    level: Joi.string().required().allow('silent', 'error', 'warning', 'info', 'debug', 'trace'),
    interval: Joi.number().integer().required().min(10),
    address: Joi.string().allow('', null),
    certificateValidation: Joi.string()
      .optional()
      .valid(...SERVER_CERTIFICATE_VALIDATIONS),
    trustedCertificateId: Joi.string().optional().allow(null, ''),
    serverTrust: Joi.object().optional(),
    username: Joi.string().allow('', null),
    password: Joi.string().allow('', null)
  }),
  oia: Joi.object({
    level: Joi.string().required().allow('silent', 'error', 'warning', 'info', 'debug', 'trace'),
    interval: Joi.number().integer().required().min(10)
  }),
  syslog: Joi.object({
    level: Joi.string().required().allow('silent', 'error', 'warning', 'info', 'debug', 'trace'),
    host: Joi.string().allow('', null),
    port: Joi.number().integer().required().min(1).max(65535),
    protocol: Joi.string()
      .valid(...SYSLOG_PROTOCOLS)
      .required(),
    certificateValidation: Joi.string()
      .optional()
      .valid(...SERVER_CERTIFICATE_VALIDATIONS),
    trustedCertificateId: Joi.string().optional().allow(null, ''),
    serverTrust: Joi.object().optional(),
    clientCertificateId: Joi.string().optional().allow(null, '')
  })
});

const engineGeneralSchema: Joi.ObjectSchema = Joi.object({
  name: Joi.string().required(),
  description: Joi.string().required().allow(null, ''),
  standardCertificateAuthorities: Joi.string()
    .valid(...STANDARD_CERTIFICATE_AUTHORITIES)
    .optional()
});

// The certificate of the store is only required when HTTPS is enabled (web server and proxy server)
const engineWebServerHttpsSchema: Joi.ObjectSchema = Joi.object({
  enabled: Joi.boolean().required(),
  certificateId: Joi.when('enabled', { is: true, then: Joi.string().required(), otherwise: Joi.string().allow(null, '') })
});

const allowedAddressesSchema: Joi.ArraySchema = Joi.array()
  .items(
    Joi.object({
      address: Joi.string()
        .required()
        .custom((value: string, helpers) =>
          getAllowedAddressFamily(value.trim()) ? value : helpers.message({ custom: `"${value}" is not an IP address or a CIDR range` })
        ),
      description: Joi.string().required().allow(null, '')
    })
  )
  // the addresses are stored trimmed
  .unique((a: { address: string }, b: { address: string }) => a.address.trim() === b.address.trim());

/** The key of an allowed destination of the proxy server: its host (compared without case) and its port */
const toDestinationKey = (destination: { host: string; port?: number | null }): string =>
  `${destination.host.trim().toLowerCase()}:${destination.port ?? '*'}`;

const allowedDestinationsSchema: Joi.ArraySchema = Joi.array()
  .items(
    Joi.object({
      host: Joi.string()
        .required()
        .custom((value: string, helpers) =>
          isValidDestinationHost(value.trim())
            ? value
            : helpers.message({ custom: `"${value}" is not a host name, a *.domain wildcard, an IP address, a CIDR range or *` })
        ),
      port: Joi.number().port().min(1).allow(null).optional(),
      description: Joi.string().required().allow(null, '')
    })
  )
  // the hosts are stored trimmed
  .unique(
    (a: { host: string; port?: number | null }, b: { host: string; port?: number | null }) => toDestinationKey(a) === toDestinationKey(b)
  );

const engineWebServerSchema: Joi.ObjectSchema = Joi.object({
  port: Joi.number().required().port(),
  authTokenDuration: Joi.string()
    .required()
    .valid(...AUTH_TOKEN_DURATIONS),
  https: engineWebServerHttpsSchema.optional(),
  strictTransportSecurity: Joi.boolean().optional(),
  allowedAddresses: allowedAddressesSchema.optional(),
  contentEndpoint: Joi.object({
    enabled: Joi.boolean().required(),
    allowedAddresses: allowedAddressesSchema.required(),
    // In MiB
    maxFileSize: Joi.number().integer().min(1).max(CONTENT_ENDPOINT_MAX_FILE_SIZE).optional(),
    maxContentSize: Joi.number().integer().min(1).max(CONTENT_ENDPOINT_MAX_CONTENT_SIZE).optional()
  }).optional()
});

const boundedInteger = ({ min, max }: { min: number; max: number }): Joi.NumberSchema => Joi.number().integer().min(min).max(max);

const engineTransformationSchema: Joi.ObjectSchema = Joi.object({
  // In MiB
  largeFileSize: boundedInteger(TRANSFORMATION_SETTINGS_BOUNDS.largeFileSize).required(),
  maxConcurrentLargeFiles: boundedInteger(TRANSFORMATION_SETTINGS_BOUNDS.maxConcurrentLargeFiles).required(),
  maxConcurrentCustomTransformers: boundedInteger(TRANSFORMATION_SETTINGS_BOUNDS.maxConcurrentCustomTransformers).required(),
  // In MiB
  customTransformerMemory: boundedInteger(TRANSFORMATION_SETTINGS_BOUNDS.customTransformerMemory).required()
});

/** The URL of a proxy: an `http://` or `https://` one (see `PROXY_URL_PATTERN`) */
const proxyUrlSchema = (): Joi.StringSchema =>
  Joi.string()
    .pattern(new RegExp(PROXY_URL_PATTERN))
    .allow(null, '')
    .messages({ 'string.pattern.base': '{{#label}} must be an http:// or https:// URL' });

const engineProxySchema: Joi.ObjectSchema = Joi.object({
  enabled: Joi.boolean().required(),
  port: Joi.number().port().optional().allow(null),
  username: Joi.string().optional().allow(null, ''),
  password: Joi.string().optional().allow(null, ''),
  https: engineWebServerHttpsSchema.optional(),
  forward: Joi.object({
    enabled: Joi.boolean().required(),
    // an http:// or https:// URL once requests are forwarded, as the proxies of the connectors and of the registration: the
    // URL kept while they are not may be one saved before it was validated
    url: Joi.string().allow(null, ''),
    certificateValidation: Joi.string()
      .optional()
      .valid(...SERVER_CERTIFICATE_VALIDATIONS),
    trustedCertificateId: Joi.string().optional().allow(null, ''),
    serverTrust: Joi.object().optional(),
    username: Joi.string().optional().allow(null, ''),
    password: Joi.string().optional().allow(null, '')
  })
    .custom((forward: { enabled: boolean; url?: string | null }, helpers: Joi.CustomHelpers) => {
      if (!forward.enabled) {
        return forward;
      }
      if (!forward.url) {
        return helpers.message({ custom: '"forward.url" is required to forward to an upstream proxy' });
      }
      if (!isValidProxyUrl(forward.url)) {
        return helpers.message({ custom: '"forward.url" must be an http:// or https:// URL' });
      }
      return forward;
    })
    .optional(),
  allowedAddresses: allowedAddressesSchema.optional(),
  allowedDestinations: allowedDestinationsSchema.optional()
});

const engineSchema: Joi.ObjectSchema = Joi.object({
  general: engineGeneralSchema.required(),
  webServer: engineWebServerSchema.required(),
  transformation: engineTransformationSchema.required(),
  proxyServer: engineProxySchema.required(),
  logger: engineLoggerSchema.required(),
  // Read from here by the engine settings update (the logger settings update reads those of the logger)
  auditRetentionDuration: Joi.number().integer().min(0).allow(null),
  metricsRetentionDuration: Joi.number().integer().min(0).allow(null)
});

/** The permissions granted to OIAnalytics */
const commandPermissionsSchema: Joi.ObjectSchema = Joi.object({
  updateVersion: Joi.boolean().required(),
  operate: Joi.boolean().required(),
  configureEngine: Joi.boolean().required(),
  configureDataFlow: Joi.boolean().required(),
  manageCertificates: Joi.boolean().required(),
  configureCustomCode: Joi.boolean().required(),
  manageAccess: Joi.boolean().required(),
  manageRegistration: Joi.boolean().required(),
  connectToDataSources: Joi.boolean().required(),
  manageCache: Joi.boolean().required(),
  diagnostics: Joi.boolean().required(),
  setpoint: Joi.boolean().required()
});

/**
 * The settings of a proxy (see `ProxySettings`), under this key: the URL is required once the proxy is used, how its
 * certificate is validated with an `https://` URL, and the trusted certificate with the `trusted` validation. The settings
 * that do not apply may be left out.
 */
export const toProxySettingsSchema = (key: string): Joi.ObjectSchema =>
  Joi.object({
    enabled: Joi.boolean().falsy(0).truthy(1).required(),
    url: proxyUrlSchema(),
    username: Joi.string().allow(null, ''),
    password: Joi.string().allow(null, ''),
    certificateValidation: Joi.string().valid(...PROXY_CERTIFICATE_VALIDATIONS),
    trustedCertificateId: Joi.string().allow(null, '')
  }).custom((proxy: ProxySettings, helpers: Joi.CustomHelpers) => {
    const applicable = getApplicableProxyKeys(proxy);
    if (applicable.has('url') && !proxy.url) {
      return helpers.message({ custom: `"${key}.url" is required when the proxy is used` });
    }
    if (applicable.has('certificateValidation') && !proxy.certificateValidation) {
      return helpers.message({ custom: `"${key}.certificateValidation" is required with an https:// proxy` });
    }
    if (applicable.has('trustedCertificateId') && !proxy.trustedCertificateId) {
      return helpers.message({
        custom: `"${key}.trustedCertificateId" is required to validate the certificate of the proxy against a trusted certificate`
      });
    }
    return proxy;
  }, 'proxy settings');

const registrationSchema: Joi.ObjectSchema = Joi.object({
  host: Joi.string().required(),
  certificateValidation: Joi.string()
    .required()
    .valid(...SERVER_CERTIFICATE_VALIDATIONS),
  trustedCertificateId: Joi.string().optional().allow(null),
  serverTrust: Joi.object().optional(),
  proxy: toProxySettingsSchema('proxy').required(),
  useApiGateway: Joi.boolean().required(),
  apiGatewayHeaderKey: Joi.string().optional().allow('', null),
  apiGatewayHeaderValue: Joi.string().optional().allow('', null),
  apiGatewayBaseEndpoint: Joi.string().optional().allow('', null),
  commandRefreshInterval: Joi.number().integer().required().min(1),
  commandRetryInterval: Joi.number().integer().required().min(1),
  messageRetryInterval: Joi.number().integer().required().min(1),
  commandPermissions: commandPermissionsSchema.required()
});

/** The registration settings OIAnalytics sends, with the permissions it revokes */
const oianalyticsRegistrationSettingsSchema: Joi.ObjectSchema = Joi.object({
  commandRefreshInterval: Joi.number().integer().required().min(1),
  commandRetryInterval: Joi.number().integer().required().min(1),
  messageRetryInterval: Joi.number().integer().required().min(1),
  commandPermissions: commandPermissionsSchema.required()
});

const userSchema: Joi.ObjectSchema = Joi.object({
  login: Joi.string().required().min(4),
  firstName: Joi.optional(),
  lastName: Joi.optional(),
  email: Joi.optional(),
  language: Joi.string().required(),
  timezone: Joi.string().required(),
  theme: Joi.string()
    .valid(...THEMES)
    .required()
});

const passwordSchema = Joi.string().required().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH);

const userPasswordSchema: Joi.ObjectSchema = Joi.object({
  password: passwordSchema
});

const changePasswordSchema: Joi.ObjectSchema = Joi.object({
  currentPassword: Joi.string().required(),
  newPassword: passwordSchema
});

const apiTokenSchema: Joi.ObjectSchema = Joi.object({
  name: Joi.string().trim().required().max(API_TOKEN_NAME_MAX_LENGTH),
  scopes: Joi.array()
    .items(Joi.string().valid(...API_TOKEN_SCOPES))
    .min(1)
    .unique()
    .required(),
  expiresAt: Joi.string().isoDate().required().allow(null)
});

const transformerSchema: Joi.ObjectSchema = Joi.object({
  type: Joi.string().required().allow('custom'),
  name: Joi.string().required(),
  description: Joi.string().required().allow(null, ''),
  inputType: Joi.string()
    .required()
    .valid(...INPUT_TYPES),
  outputType: Joi.string()
    .required()
    .valid(...OUTPUT_TYPES),
  language: Joi.string().required(),
  customCode: Joi.string().required(),
  customManifest: Joi.object().required(),
  timeout: Joi.number().integer().min(100).required(),
  // In MiB, at most half the memory of the sandbox (checked against the engine settings by the transformer service)
  maxInputSize: Joi.number().integer().min(1).required()
});

function cronValidator(value: string, helper: Joi.CustomHelpers) {
  const cronValidation = validateCronExpression(value);
  return cronValidation.isValid ? true : helper.message({ custom: cronValidation.errorMessage });
}

/**
 * The bounds are checked on the resolved millisecond value rather than per unit, so both
 * `{ value: 5, unit: 'ms' }` and an interval overflowing Node's setInterval limit are rejected.
 */
function intervalBoundsValidator(value: ScanModeInterval, helper: Joi.CustomHelpers) {
  const milliseconds = intervalToMs(value);
  if (milliseconds < MIN_INTERVAL_MS) {
    return helper.message({ custom: `"interval" must be at least ${MIN_INTERVAL_MS} ms (got ${milliseconds} ms)` });
  }
  if (milliseconds > MAX_INTERVAL_MS) {
    return helper.message({ custom: `"interval" must not exceed ${MAX_INTERVAL_MS} ms (got ${milliseconds} ms)` });
  }
  return value;
}

/** IANA zone validity is delegated to luxon rather than a hardcoded list. */
function timezoneValidator(value: string, helper: Joi.CustomHelpers) {
  return DateTime.now().setZone(value).isValid ? value : helper.message({ custom: `"${value}" is not a valid IANA timezone` });
}

export {
  apiTokenSchema,
  certificateImportSchema,
  certificatePrivateKeyExportSchema,
  certificateRevokeSchema,
  certificateSchema,
  changePasswordSchema,
  engineGeneralSchema,
  engineLoggerSchema,
  engineProxySchema,
  engineSchema,
  engineTransformationSchema,
  engineWebServerSchema,
  oianalyticsRegistrationSettingsSchema,
  registrationSchema,
  scanModeSchema,
  sshHostKeyImportSchema,
  transformerSchema,
  userPasswordSchema,
  userSchema
};
