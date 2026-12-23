import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

import Joi from 'joi';

import type {
  OIBusArrayAttribute,
  OIBusAttributeValidator,
  OIBusBooleanAttribute,
  OIBusCertificateAttribute,
  OIBusCodeAttribute,
  OIBusFieldProcessAttribute,
  OIBusNumberAttribute,
  OIBusObjectAttribute,
  OIBusScanModeAttribute,
  OIBusSecretAttribute,
  OIBusStringAttribute,
  OIBusStringSelectAttribute,
  OIBusTimezoneAttribute
} from '../../../../shared/model/connector/form.model';

import { FIELD_OPERATIONS_SCHEMA } from '../../../service/field-process.utils';
import { createMock } from '../../../tests/utils/test-utils';
import JoiValidator from './joi.validator';

const validator = new JoiValidator();

class JoiValidatorExtend extends JoiValidator {
  override generateJoiSchema(settings: OIBusObjectAttribute): Joi.ObjectSchema {
    return super.generateJoiSchema(settings);
  }
  override generateSingleTrueValidator(fieldKey: string): Joi.CustomValidator {
    return super.generateSingleTrueValidator(fieldKey);
  }
  override applyArrayLevelValidators(schema: Joi.ArraySchema, validators?: Array<OIBusAttributeValidator>): Joi.ArraySchema {
    return super.applyArrayLevelValidators(schema, validators);
  }
  override isMqttItemsArray(formControl: OIBusArrayAttribute): boolean {
    return super.isMqttItemsArray(formControl);
  }
  get mqttTopicOverlapValidatorFn(): Joi.CustomValidator {
    return this.mqttTopicOverlapValidator;
  }
  override doMqttTopicsOverlap(topic1: string, topic2: string): boolean {
    return super.doMqttTopicsOverlap(topic1, topic2);
  }
  override mqttTopicMatches(topic: string, pattern: string): boolean {
    return super.mqttTopicMatches(topic, pattern);
  }
  override getCurrentPlatform(): string {
    return super.getCurrentPlatform();
  }
}

const extendedValidator = new JoiValidatorExtend();

// Only helpers.message() is used by the custom validators under test
const buildHelpers = (message: unknown) => createMock<Joi.CustomHelpers>({ message: () => message });

afterEach(() => {
  mock.restoreAll();
});

describe('Joi validator', () => {
  it('validate should throw exception on invalid schema', async () => {
    const schema = Joi.object({});
    const dto = {};
    const validateAsyncSpy = mock.method(schema, 'validateAsync', () => {
      throw new Error();
    });

    await assert.rejects(validator.validate(schema, dto), new Error());
    assert.deepStrictEqual(validateAsyncSpy.mock.calls[0].arguments, [dto, { abortEarly: false }]);
  });

  it('validate should not throw exception on valid schema', async () => {
    const schema = Joi.object({});
    const dto = {};
    const validateAsyncSpy = mock.method(schema, 'validateAsync');

    await assert.doesNotReject(validator.validate(schema, dto));
    assert.deepStrictEqual(validateAsyncSpy.mock.calls[0].arguments, [dto, { abortEarly: false }]);
  });

  it('validateSettings should properly call validate', async () => {
    const settings: OIBusObjectAttribute = {
      type: 'object',
      key: 'objectSettings',
      translationKey: '',
      attributes: [],
      enablingConditions: [],
      validators: [],
      displayProperties: { visible: true, wrapInBox: false }
    };
    const dto = {};
    const schema = Joi.object({});
    const validateMock = mock.fn<(s: Joi.ObjectSchema, d: object) => Promise<void>>();
    validator.validate = validateMock;
    mock.method(validator, 'generateFormGroupJoiSchema', () => ({ objectSettings: schema }));

    await validator.validateSettings(settings, dto);

    assert.deepStrictEqual(validateMock.mock.calls[0].arguments, [schema, dto]);
  });

  it('validateSettings should build the schema of the same settings only once per platform', async () => {
    const cachingValidator = new JoiValidatorExtend();
    const settings: OIBusObjectAttribute = {
      type: 'object',
      key: 'objectSettings',
      translationKey: '',
      attributes: [
        {
          type: 'string',
          key: 'field',
          translationKey: '',
          defaultValue: null,
          validators: [{ type: 'REQUIRED', arguments: [] }],
          displayProperties: { row: 0, columns: 4, displayInViewMode: true }
        } as OIBusStringAttribute
      ],
      enablingConditions: [],
      validators: [],
      displayProperties: { visible: true, wrapInBox: false }
    };
    const generateSpy = mock.method(cachingValidator, 'generateFormGroupJoiSchema');
    mock.method(cachingValidator, 'getCurrentPlatform', () => 'linux');

    await cachingValidator.validateSettings(settings, { field: 'a' });
    await cachingValidator.validateSettings(settings, { field: 'b' });
    await assert.rejects(cachingValidator.validateSettings(settings, {}));
    assert.equal(generateSpy.mock.callCount(), 1);

    mock.method(cachingValidator, 'getCurrentPlatform', () => 'windows');
    await cachingValidator.validateSettings(settings, { field: 'c' });
    assert.equal(generateSpy.mock.callCount(), 2);

    await cachingValidator.validateSettings({ ...settings }, { field: 'd' });
    assert.equal(generateSpy.mock.callCount(), 3);
  });

  it('generateJoiSchema should generate proper Joi schema for different form controls', async () => {
    const settings: OIBusObjectAttribute = {
      type: 'object',
      key: 'settings',
      translationKey: 'configuration.oibus.manifest.south.items.settings',
      displayProperties: {
        visible: true,
        wrapInBox: true
      },
      enablingConditions: [],
      validators: [],
      attributes: [
        {
          key: 'text',
          type: 'string',
          translationKey: 'OibText'
        } as OIBusStringAttribute,
        {
          key: 'number',
          type: 'number',
          translationKey: 'OibNumber'
        } as OIBusNumberAttribute,
        {
          key: 'select',
          type: 'string-select',
          selectableValues: ['GET', 'POST', 'PUT', 'PATCH'],
          translationKey: 'OibSelect'
        } as OIBusStringSelectAttribute,
        {
          key: 'secret',
          type: 'secret',
          translationKey: 'OibSecret'
        } as OIBusSecretAttribute,
        {
          key: 'block',
          type: 'code',
          contentType: 'json',
          translationKey: 'OibCodeBlock'
        } as OIBusCodeAttribute,
        {
          key: 'checkbox',
          type: 'boolean',
          translationKey: 'OibCheckbox'
        } as OIBusBooleanAttribute,
        {
          key: 'timezone',
          type: 'timezone',
          translationKey: 'OibTimezone'
        } as OIBusTimezoneAttribute,
        {
          key: 'scanMode',
          type: 'scan-mode',
          translationKey: 'OibScanMode',
          acceptableType: 'SUBSCRIPTION_AND_POLL'
        } as OIBusScanModeAttribute,
        {
          key: 'certificate',
          type: 'certificate',
          translationKey: 'OibCertificate'
        } as OIBusCertificateAttribute,
        {
          key: 'valueProcess',
          type: 'field-process',
          translationKey: 'OibFieldProcess',
          fieldKey: 'valueField'
        } as OIBusFieldProcessAttribute
      ]
    };

    const generatedSchema = extendedValidator.generateJoiSchema(settings);

    const expectedSchema = Joi.object({
      settings: Joi.object({
        text: Joi.string().allow(null, ''),
        number: Joi.number().allow(null),
        select: Joi.string().valid('GET', 'POST', 'PUT', 'PATCH'),
        secret: Joi.string().allow(null, ''),
        block: Joi.string().allow(null, ''),
        checkbox: Joi.boolean().falsy(0).truthy(1),
        timezone: Joi.string().allow(null, ''),
        scanMode: Joi.string().allow(null, ''),
        certificate: Joi.string().allow(null, ''),
        valueProcess: FIELD_OPERATIONS_SCHEMA.required()
      })
    });
    assert.deepStrictEqual(expectedSchema.describe(), generatedSchema.describe());
  });

  it('generateJoiSchema should properly generate text Joi schema', async () => {
    const settings: OIBusObjectAttribute = {
      type: 'object',
      key: 'settings',
      translationKey: 'configuration.oibus.manifest.south.items.settings',
      displayProperties: {
        visible: true,
        wrapInBox: true
      },
      enablingConditions: [],
      validators: [],
      attributes: [
        {
          key: 'host',
          type: 'string',
          translationKey: 'Host',
          validators: [
            { type: 'REQUIRED', arguments: [] },
            { type: 'PATTERN', arguments: ['^(http:\\/\\/|https:\\/\\/|HTTP:\\/\\/|HTTPS:\\/\\/).*'] }
          ]
        } as OIBusStringAttribute
      ]
    };

    const generatedSchema = extendedValidator.generateJoiSchema(settings);

    const expectedSchema = Joi.object({
      settings: Joi.object({
        host: Joi.string().required().pattern(new RegExp('^(http:\\/\\/|https:\\/\\/|HTTP:\\/\\/|HTTPS:\\/\\/).*'))
      })
    });
    assert.deepStrictEqual(expectedSchema.describe(), generatedSchema.describe());
  });

  it('generateJoiSchema should properly generate number Joi schema', async () => {
    const settings: OIBusObjectAttribute = {
      type: 'object',
      key: 'settings',
      translationKey: 'configuration.oibus.manifest.south.items.settings',
      displayProperties: {
        visible: true,
        wrapInBox: true
      },
      enablingConditions: [],
      validators: [],
      attributes: [
        {
          key: 'port',
          type: 'number',
          translationKey: 'Port',
          defaultValue: 1883,
          validators: [{ type: 'REQUIRED' }, { type: 'MINIMUM', arguments: ['1'] }, { type: 'MAXIMUM', arguments: ['65535'] }]
        } as OIBusNumberAttribute
      ]
    };

    const generatedSchema = extendedValidator.generateJoiSchema(settings);

    const expectedSchema = Joi.object({
      settings: Joi.object({
        port: Joi.number().required().min(1).max(65535)
      })
    });
    assert.deepStrictEqual(expectedSchema.describe(), generatedSchema.describe());
  });

  it('generateJoiSchema should properly generate select Joi schema', async () => {
    const settings: OIBusObjectAttribute = {
      type: 'object',
      key: 'settings',
      translationKey: 'configuration.oibus.manifest.south.items.settings',
      displayProperties: {
        visible: true,
        wrapInBox: true
      },
      enablingConditions: [],
      validators: [],
      attributes: [
        {
          key: 'requestMethod',
          type: 'string-select',
          selectableValues: ['GET', 'POST', 'PUT', 'PATCH'],
          translationKey: 'HTTP Method',
          defaultValue: 'POST',
          validators: [{ type: 'REQUIRED', arguments: [] }],
          displayProperties: {
            row: 0,
            columns: 1,
            displayInViewMode: true
          }
        } as OIBusStringSelectAttribute
      ]
    };

    const generatedSchema = extendedValidator.generateJoiSchema(settings);

    const expectedSchema = Joi.object({
      settings: Joi.object({
        requestMethod: Joi.string().required().valid('GET', 'POST', 'PUT', 'PATCH')
      })
    });
    assert.deepStrictEqual(expectedSchema.describe(), generatedSchema.describe());
  });

  it('generateJoiSchema should properly generate boolean Joi schema', async () => {
    const settings: OIBusObjectAttribute = {
      type: 'object',
      key: 'settings',
      translationKey: 'configuration.oibus.manifest.south.items.settings',
      displayProperties: {
        visible: true,
        wrapInBox: true
      },
      enablingConditions: [],
      validators: [],
      attributes: [
        {
          key: 'verbose',
          type: 'boolean',
          translationKey: 'Verbose',
          validators: [{ type: 'REQUIRED', arguments: [] }],
          defaultValue: false,
          displayProperties: {
            row: 0,
            columns: 1,
            displayInViewMode: true
          }
        } as OIBusBooleanAttribute
      ]
    };

    const generatedSchema = extendedValidator.generateJoiSchema(settings);

    const expectedSchema = Joi.object({
      settings: Joi.object({
        verbose: Joi.boolean().required().falsy(0).truthy(1)
      })
    });
    assert.deepStrictEqual(expectedSchema.describe(), generatedSchema.describe());
  });

  it('generateJoiSchema should properly handle conditional display', async () => {
    const settings: OIBusObjectAttribute = {
      type: 'object',
      key: 'objectSettings',
      translationKey: '',
      attributes: [
        {
          key: 'driver',
          type: 'string-select',
          translationKey: 'SQL Driver',
          selectableValues: ['MSSQL', 'MySQL', 'PostgreSQL', 'Oracle', 'SQLite'],
          validators: [{ type: 'REQUIRED', arguments: [] }],
          defaultValue: '',
          displayProperties: {
            row: 0,
            columns: 1,
            displayInViewMode: true
          }
        } as OIBusStringSelectAttribute,
        {
          key: 'databasePath',
          type: 'string',
          translationKey: 'Database path',
          validators: [{ type: 'REQUIRED', arguments: [] }],
          displayProperties: {
            row: 0,
            columns: 2,
            displayInViewMode: true
          },
          defaultValue: ''
        } as OIBusStringAttribute,
        {
          key: 'query',
          type: 'string',
          translationKey: 'Query'
        } as OIBusStringAttribute
      ],
      enablingConditions: [{ referralPathFromRoot: 'driver', targetPathFromRoot: 'databasePath', values: ['SQLite'] }],
      validators: [],
      displayProperties: { visible: true, wrapInBox: false }
    };

    const generatedSchema = extendedValidator.generateJoiSchema(settings);

    const expectedSchema = Joi.object({
      objectSettings: Joi.object({
        driver: Joi.string().required().valid('MSSQL', 'MySQL', 'PostgreSQL', 'Oracle', 'SQLite'),
        databasePath: Joi.string()
          .required()
          .when('driver', {
            is: Joi.any().valid('SQLite').required(),
            then: Joi.string().required(),
            otherwise: Joi.string().allow(null, '').optional()
          }),
        query: Joi.string().allow(null, '')
      })
    });
    assert.deepStrictEqual(generatedSchema.describe(), expectedSchema.describe());
  });

  it('generateJoiSchema should generate proper Joi schema for form Groups', async () => {
    const settings: OIBusObjectAttribute = {
      key: 'authentication',
      type: 'object',
      translationKey: 'Authentication',
      validators: [{ type: 'REQUIRED', arguments: [] }],
      enablingConditions: [],
      displayProperties: { visible: true, wrapInBox: false },
      attributes: [
        {
          key: 'type',
          type: 'string-select',
          translationKey: 'Type',
          selectableValues: ['none', 'basic', 'bearer', 'api-key'],
          validators: [{ type: 'REQUIRED', arguments: [] }],
          defaultValue: '',
          displayProperties: {
            row: 0,
            columns: 1,
            displayInViewMode: true
          }
        } as OIBusStringSelectAttribute,
        {
          key: 'username',
          type: 'string',
          translationKey: 'Username',
          defaultValue: ''
        } as OIBusStringAttribute,
        {
          key: 'password',
          type: 'secret',
          translationKey: 'Password'
        } as OIBusSecretAttribute,
        {
          key: 'token',
          type: 'secret',
          translationKey: 'Token'
        } as OIBusSecretAttribute,
        {
          key: 'apiKeyHeader',
          type: 'secret',
          translationKey: 'Api key header'
        } as OIBusSecretAttribute,
        {
          key: 'apiKey',
          type: 'secret',
          translationKey: 'Api key'
        } as OIBusSecretAttribute
      ]
    };

    const generatedSchema = extendedValidator.generateJoiSchema(settings);

    const expectedSchema = Joi.object({
      authentication: Joi.object({
        type: Joi.string().valid('none', 'basic', 'bearer', 'api-key').required(),
        username: Joi.string().allow(null, ''),
        password: Joi.string().allow(null, ''),
        token: Joi.string().allow(null, ''),
        apiKeyHeader: Joi.string().allow(null, ''),
        apiKey: Joi.string().allow(null, '')
      }).required()
    });
    assert.deepStrictEqual(expectedSchema.describe(), generatedSchema.describe());
  });

  it('generateJoiSchema should generate proper Joi schema for form Groups without validators', async () => {
    const settings: OIBusObjectAttribute = {
      key: 'authentication',
      type: 'object',
      translationKey: 'Authentication',
      validators: [],
      enablingConditions: [],
      displayProperties: { visible: true, wrapInBox: false },
      attributes: [
        {
          key: 'type',
          type: 'string-select',
          translationKey: 'Type',
          selectableValues: ['none', 'basic', 'bearer', 'api-key'],
          validators: [],
          defaultValue: '',
          displayProperties: {
            row: 0,
            columns: 1,
            displayInViewMode: true
          }
        } as OIBusStringSelectAttribute,
        {
          key: 'username',
          type: 'string',
          translationKey: 'Username'
        } as OIBusStringAttribute,
        {
          key: 'password',
          type: 'secret',
          translationKey: 'Password'
        } as OIBusSecretAttribute,
        {
          key: 'token',
          type: 'secret',
          translationKey: 'Token'
        } as OIBusSecretAttribute,
        {
          key: 'apiKeyHeader',
          type: 'secret',
          translationKey: 'Api key header'
        } as OIBusSecretAttribute,
        {
          key: 'apiKey',
          type: 'secret',
          translationKey: 'Api key'
        } as OIBusSecretAttribute
      ]
    } as OIBusObjectAttribute;
    const generatedSchema = extendedValidator.generateJoiSchema(settings);

    const expectedSchema = Joi.object({
      authentication: Joi.object({
        type: Joi.string().valid('none', 'basic', 'bearer', 'api-key'),
        username: Joi.string().allow(null, ''),
        password: Joi.string().allow(null, ''),
        token: Joi.string().allow(null, ''),
        apiKeyHeader: Joi.string().allow(null, ''),
        apiKey: Joi.string().allow(null, '')
      })
    });
    assert.deepStrictEqual(expectedSchema.describe(), generatedSchema.describe());
  });

  it('generateJoiSchema should generate proper Joi schema for form Array', async () => {
    const settings: OIBusObjectAttribute = {
      type: 'object',
      key: 'settings',
      translationKey: 'configuration.oibus.manifest.south.items.settings',
      displayProperties: {
        visible: true,
        wrapInBox: true
      },
      enablingConditions: [],
      validators: [],
      attributes: [
        {
          type: 'array',
          key: 'dateTimeFields',
          translationKey: 'Date time fields',
          paginate: true,
          numberOfElementPerPage: 20,
          validators: [{ type: 'REQUIRED', arguments: [] }],
          rootAttribute: {
            type: 'object',
            key: 'item',
            translationKey: 'configuration.oibus.manifest.south.items.item',
            displayProperties: {
              visible: true,
              wrapInBox: false
            },
            enablingConditions: [
              {
                referralPathFromRoot: 'type',
                targetPathFromRoot: 'timezone',
                values: ['string']
              },
              {
                referralPathFromRoot: 'type',
                targetPathFromRoot: 'locale',
                values: ['string']
              },
              {
                referralPathFromRoot: 'type',
                targetPathFromRoot: 'format',
                values: ['string']
              }
            ],
            validators: [],
            attributes: [
              {
                type: 'string',
                key: 'fieldName',
                translationKey: 'date-time-fields.field-name',
                defaultValue: null,
                validators: [
                  {
                    type: 'REQUIRED',
                    arguments: []
                  },
                  {
                    type: 'UNIQUE',
                    arguments: []
                  }
                ],
                displayProperties: {
                  row: 0,
                  columns: 4,
                  displayInViewMode: true
                }
              },
              {
                type: 'boolean',
                key: 'useAsReference',
                translationKey: 'date-time-fields.use-as-reference',
                defaultValue: false,
                validators: [
                  {
                    type: 'REQUIRED',
                    arguments: []
                  },
                  {
                    type: 'SINGLE_TRUE',
                    arguments: []
                  }
                ],
                displayProperties: {
                  row: 0,
                  columns: 4,
                  displayInViewMode: true
                }
              },
              {
                type: 'string-select',
                key: 'type',
                translationKey: 'date-time-fields.type',
                defaultValue: 'string',
                selectableValues: ['iso-string', 'unix-epoch', 'unix-epoch-ms', 'string'],
                validators: [
                  {
                    type: 'REQUIRED',
                    arguments: []
                  }
                ],
                displayProperties: {
                  row: 0,
                  columns: 4,
                  displayInViewMode: false
                }
              },
              {
                type: 'timezone',
                key: 'timezone',
                translationKey: 'date-time-fields.timezone',
                defaultValue: 'UTC',
                validators: [
                  {
                    type: 'REQUIRED',
                    arguments: []
                  }
                ],
                displayProperties: {
                  row: 1,
                  columns: 4,
                  displayInViewMode: false
                }
              },
              {
                type: 'string',
                key: 'format',
                translationKey: 'date-time-fields.format',
                defaultValue: 'yyyy-MM-dd HH:mm:ss',
                validators: [
                  {
                    type: 'REQUIRED',
                    arguments: []
                  }
                ],
                displayProperties: {
                  row: 1,
                  columns: 4,
                  displayInViewMode: false
                }
              },
              {
                type: 'string',
                key: 'locale',
                translationKey: 'date-time-fields.locale',
                defaultValue: 'en-En',
                validators: [
                  {
                    type: 'REQUIRED',
                    arguments: []
                  }
                ],
                displayProperties: {
                  row: 1,
                  columns: 4,
                  displayInViewMode: true
                }
              }
            ]
          }
        }
      ]
    };

    const generatedSchema = extendedValidator.generateJoiSchema(settings);

    const expectedSchema = Joi.object({
      settings: Joi.object({
        dateTimeFields: Joi.array()
          .required()
          .items(
            Joi.object({
              fieldName: Joi.string().required(),
              useAsReference: Joi.boolean().required().falsy(0).truthy(1),
              type: Joi.string().required().valid('iso-string', 'unix-epoch', 'unix-epoch-ms', 'string'),
              timezone: Joi.string()
                .required()
                .when('type', {
                  is: Joi.any().valid('string').required(),
                  then: Joi.string().required(),
                  otherwise: Joi.string().allow(null, '').optional()
                }),
              format: Joi.string()
                .required()
                .when('type', {
                  is: Joi.any().valid('string').required(),
                  then: Joi.string().required(),
                  otherwise: Joi.string().allow(null, '').optional()
                }),
              locale: Joi.string()
                .required()
                .when('type', {
                  is: Joi.any().valid('string').required(),
                  then: Joi.string().required(),
                  otherwise: Joi.string().allow(null, '').optional()
                })
            })
          )
          .unique('fieldName')
          .custom(() => null, 'SINGLE_TRUE validation for useAsReference')
      })
    });
    assert.strictEqual(JSON.stringify(generatedSchema.describe()), JSON.stringify(expectedSchema.describe()));
  });

  it('generateSingleTrueValidator should manage single true fields', async () => {
    const helpers = buildHelpers('error');
    const test = extendedValidator.generateSingleTrueValidator('singleTrueField');
    assert.deepStrictEqual(test([{ singleTrueField: true }, { singleTrueField: true }, { singleTrueField: true }], helpers), 'error');
    assert.deepStrictEqual(helpers.message.mock.calls[0].arguments[0], {
      custom: `Only one item in the array can have "singleTrueField" set to true`
    });

    assert.deepStrictEqual(test([{ singleTrueField: true }, { singleTrueField: false }, { singleTrueField: false }], helpers), [
      { singleTrueField: true },
      { singleTrueField: false },
      { singleTrueField: false }
    ]);

    assert.deepStrictEqual(test({ singleTrueField: true }, helpers), { singleTrueField: true });
  });

  it('applyArrayLevelValidators should return schema if no validators', async () => {
    const schema = Joi.array();
    assert.deepStrictEqual(extendedValidator.applyArrayLevelValidators(schema), schema);
  });

  describe('proxy settings', () => {
    const proxyManifest = (
      validators: OIBusObjectAttribute['validators'] = [{ type: 'REQUIRED', arguments: [] }]
    ): OIBusObjectAttribute => ({
      type: 'object',
      key: 'settings',
      translationKey: '',
      attributes: [{ type: 'proxy', key: 'proxy', translationKey: '', validators, displayProperties: { visible: true, wrapInBox: true } }],
      enablingConditions: [],
      validators: [],
      displayProperties: { visible: true, wrapInBox: false }
    });
    const validate = (proxy: unknown, manifest = proxyManifest()) => new JoiValidator().validateSettings(manifest, { proxy });

    it('should accept a proxy not used, its other settings left out', async () => {
      await assert.doesNotReject(validate({ enabled: false }));
      await assert.doesNotReject(validate({ enabled: 0 }));
    });

    it('should require the settings of a proxy', async () => {
      await assert.rejects(validate(undefined), /"proxy" is required/);
      await assert.doesNotReject(validate(null, proxyManifest([])));
    });

    it('should require the URL of a proxy used', async () => {
      await assert.rejects(validate({ enabled: true }), /"proxy.url" is required when the proxy is used/);
      await assert.rejects(validate({ enabled: true, url: 'proxy:3128' }), /must be an http:\/\/ or https:\/\/ URL/);
      await assert.doesNotReject(validate({ enabled: true, url: 'http://proxy:3128', username: 'user', password: '' }));
    });

    it('should require how the certificate of an https:// proxy is validated', async () => {
      await assert.rejects(validate({ enabled: true, url: 'https://proxy:3128' }), /"proxy.certificateValidation" is required/);
      await assert.rejects(validate({ enabled: true, url: 'https://proxy:3128', certificateValidation: 'any' }), /must be one of/);
      await assert.doesNotReject(validate({ enabled: true, url: 'https://proxy:3128', certificateValidation: 'standard' }));
    });

    it('should require the trusted certificate an https:// proxy is validated against', async () => {
      await assert.rejects(
        validate({ enabled: true, url: 'https://proxy:3128', certificateValidation: 'trusted', trustedCertificateId: null }),
        /"proxy.trustedCertificateId" is required/
      );
      await assert.doesNotReject(
        validate({ enabled: true, url: 'HTTPS://proxy:3128', certificateValidation: 'trusted', trustedCertificateId: 'proxy-ca' })
      );
      // an http:// proxy validates no certificate
      await assert.doesNotReject(
        validate({ enabled: true, url: 'http://proxy:3128', certificateValidation: 'trusted', trustedCertificateId: null })
      );
    });
  });

  describe('conditions on a field itself disabled', () => {
    const connection: OIBusObjectAttribute = {
      type: 'object',
      key: 'connection',
      translationKey: '',
      displayProperties: { visible: true, wrapInBox: false },
      enablingConditions: [
        { referralPathFromRoot: 'tls', targetPathFromRoot: 'certificateValidation', values: [true] },
        { referralPathFromRoot: 'certificateValidation', targetPathFromRoot: 'trustedCertificateId', values: ['trusted'] }
      ],
      validators: [],
      attributes: [
        {
          type: 'boolean',
          key: 'tls',
          translationKey: '',
          defaultValue: false,
          validators: [{ type: 'REQUIRED', arguments: [] }],
          displayProperties: { row: 0, columns: 4, displayInViewMode: true }
        },
        {
          type: 'string-select',
          key: 'certificateValidation',
          translationKey: '',
          defaultValue: 'standard',
          selectableValues: ['standard', 'trusted'],
          validators: [{ type: 'REQUIRED', arguments: [] }],
          displayProperties: { row: 0, columns: 4, displayInViewMode: true }
        },
        {
          type: 'certificate',
          key: 'trustedCertificateId',
          translationKey: '',
          purpose: 'trust',
          validators: [],
          displayProperties: { row: 0, columns: 4, displayInViewMode: true }
        }
      ]
    };
    const connections: OIBusArrayAttribute = {
      type: 'array',
      key: 'connections',
      translationKey: '',
      paginate: false,
      numberOfElementPerPage: 20,
      validators: [],
      rootAttribute: connection
    };
    const settings: OIBusObjectAttribute = {
      ...connection,
      key: 'settings',
      enablingConditions: [],
      attributes: [connection, connections]
    };
    const validate = (value: object) => new JoiValidator().validateSettings(settings, { connection: value, connections: [value] });

    it('should accept the fields the form leaves out', async () => {
      await assert.doesNotReject(validate({ tls: false }));
      await assert.doesNotReject(validate({ tls: true, certificateValidation: 'standard' }));
    });

    it('should require the fields enabled', async () => {
      await assert.rejects(validate({ tls: true }), /"connection.certificateValidation" is required.*certificateValidation" is required/);
      await assert.rejects(
        validate({ tls: true, certificateValidation: 'trusted' }),
        /"connection.trustedCertificateId" is required.*trustedCertificateId" is required/
      );
    });
  });

  describe('MQTT Topic Validation', () => {
    describe('isMqttItemsArray', () => {
      it('should return true when array contains topic field', () => {
        const mqttArrayControl: OIBusArrayAttribute = {
          key: 'items',
          type: 'array',
          translationKey: 'Items',
          paginate: false,
          numberOfElementPerPage: 50,
          validators: [],
          rootAttribute: {
            type: 'object',
            key: 'item',
            translationKey: 'configuration.oibus.manifest.south.items.item',
            displayProperties: {
              visible: true,
              wrapInBox: false
            },
            enablingConditions: [],
            validators: [],
            attributes: [
              {
                type: 'string',
                key: 'topic',
                translationKey: 'mqtt.topic',
                defaultValue: '',
                validators: [
                  {
                    type: 'REQUIRED',
                    arguments: []
                  }
                ],
                displayProperties: {
                  row: 1,
                  columns: 4,
                  displayInViewMode: true
                }
              }
            ]
          }
        };

        const result = extendedValidator.isMqttItemsArray(mqttArrayControl);
        assert.strictEqual(result, true);
      });

      it('should return false when array does not contain topic field', () => {
        const mqttArrayControl: OIBusArrayAttribute = {
          key: 'items',
          type: 'array',
          translationKey: 'Items',
          paginate: false,
          numberOfElementPerPage: 50,
          validators: [],
          rootAttribute: {
            type: 'object',
            key: 'item',
            translationKey: 'configuration.oibus.manifest.south.items.item',
            displayProperties: {
              visible: true,
              wrapInBox: false
            },
            enablingConditions: [],
            validators: [],
            attributes: [
              {
                type: 'string',
                key: 'name',
                translationKey: 'mqtt.name',
                defaultValue: '',
                validators: [
                  {
                    type: 'REQUIRED',
                    arguments: []
                  }
                ],
                displayProperties: {
                  row: 1,
                  columns: 4,
                  displayInViewMode: true
                }
              }
            ]
          }
        };

        const result = extendedValidator.isMqttItemsArray(mqttArrayControl);
        assert.strictEqual(result, false);
      });
    });

    describe('doMqttTopicsOverlap', () => {
      it('should return true for identical topics', () => {
        const result = extendedValidator.doMqttTopicsOverlap('/oibus/counter', '/oibus/counter');
        assert.strictEqual(result, true);
      });

      it('should return true when topic1 matches topic2 pattern', () => {
        const result = extendedValidator.doMqttTopicsOverlap('/oibus/counter', '/oibus/#');
        assert.strictEqual(result, true);
      });

      it('should return true when topic2 matches topic1 pattern', () => {
        const result = extendedValidator.doMqttTopicsOverlap('/oibus/#', '/oibus/counter');
        assert.strictEqual(result, true);
      });

      it('should return false for non-overlapping topics', () => {
        const result = extendedValidator.doMqttTopicsOverlap('/oibus/counter', '/other/topic');
        assert.strictEqual(result, false);
      });
    });

    describe('mqttTopicMatches', () => {
      describe('exact matches', () => {
        it('should match identical topics', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus/counter', '/oibus/counter');
          assert.strictEqual(result, true);
        });

        it('should not match different topics', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus/counter', '/oibus/other');
          assert.strictEqual(result, false);
        });
      });

      describe('single-level wildcard (+)', () => {
        it('should match single level wildcard', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus/counter', '/oibus/+');
          assert.strictEqual(result, true);
        });

        it('should match multiple single level wildcards', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus/counter/value', '/oibus/+/+');
          assert.strictEqual(result, true);
        });

        it('should not match if level count differs', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus/counter', '/oibus/+/value');
          assert.strictEqual(result, false);
        });

        it('should match empty level with + (implementation behavior)', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus//value', '/oibus/+/value');
          assert.strictEqual(result, true);
        });
      });

      describe('multi-level wildcard (#)', () => {
        it('should match everything after # wildcard', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus/counter/value', '/oibus/#');
          assert.strictEqual(result, true);
        });

        it('should not match exact prefix with # when topic is shorter', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus', '/oibus/#');
          assert.strictEqual(result, false);
        });

        it('should match root level with #', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus/counter', '/#');
          assert.strictEqual(result, true);
        });

        it('should match everything with just #', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus/counter/value', '#');
          assert.strictEqual(result, true);
        });

        it('should not match if prefix does not match', () => {
          const result = extendedValidator.mqttTopicMatches('/other/counter', '/oibus/#');
          assert.strictEqual(result, false);
        });

        it('should not match if topic is shorter than prefix', () => {
          const result = extendedValidator.mqttTopicMatches('/oib', '/oibus/#');
          assert.strictEqual(result, false);
        });
      });

      describe('combined wildcards', () => {
        it('should handle combined + and # wildcards based on implementation', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus/counter/value/123', '/oibus/+/#');
          assert.strictEqual(result, false);
        });

        it('should not match if single level part does not match', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus/counter/value', '/other/+/#');
          assert.strictEqual(result, false);
        });
      });

      describe('additional pattern matching', () => {
        it('should not match when # is not at the end of pattern', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus/counter', '/oibus/#/something');
          assert.strictEqual(result, false);
        });

        it('should not match when # is not preceded by / and not at beginning', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus/counter', '/oibus#');
          assert.strictEqual(result, false);
        });

        it('should match when # is at beginning of pattern', () => {
          const result = extendedValidator.mqttTopicMatches('oibus/counter', '#');
          assert.strictEqual(result, true);
        });

        it('should match exact topic and pattern without wildcards - final return', () => {
          const result = extendedValidator.mqttTopicMatches('level1/level2/level3', 'level1/level2/level3');
          assert.strictEqual(result, true);
        });

        it('should match topic with + wildcards in all positions - final return', () => {
          const result = extendedValidator.mqttTopicMatches('level1/level2/level3', '+/+/+');
          assert.strictEqual(result, true);
        });

        it('should handle pattern with # followed by non-empty character', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus/counter', '/oibus/#extra');
          assert.strictEqual(result, false);
        });

        it('should not match when topic is shorter than required parts before #', () => {
          const result = extendedValidator.mqttTopicMatches('a', 'a#/b/#');
          assert.strictEqual(result, false);
        });

        it('should not match when parts before # do not match', () => {
          const result = extendedValidator.mqttTopicMatches('a#/different/extra', 'a#/b/#');
          assert.strictEqual(result, false);
        });

        it('should match when parts before # match correctly', () => {
          const result = extendedValidator.mqttTopicMatches('a#/b/extra/parts', 'a#/b/#');
          assert.strictEqual(result, true);
        });

        it('should match with + wildcard before # in split pattern', () => {
          const result = extendedValidator.mqttTopicMatches('a#/anything/extra', 'a#/+/#');
          assert.strictEqual(result, true);
        });
      });

      describe('edge cases', () => {
        it('should handle empty topics', () => {
          const result = extendedValidator.mqttTopicMatches('', '');
          assert.strictEqual(result, true);
        });

        it('should handle topics with special characters', () => {
          const result = extendedValidator.mqttTopicMatches('/oibus/counter-1_test', '/oibus/+');
          assert.strictEqual(result, true);
        });

        it('should handle topics starting without slash', () => {
          const result = extendedValidator.mqttTopicMatches('oibus/counter', 'oibus/+');
          assert.strictEqual(result, true);
        });
      });
    });

    describe('mqttTopicOverlapValidator', () => {
      it('should pass validation when no overlaps exist', () => {
        const mockHelpers = buildHelpers(undefined);

        const topics = [{ topic: '/oibus/counter' }, { topic: '/other/topic' }, { topic: '/different/path' }];

        const result = extendedValidator.mqttTopicOverlapValidatorFn(topics, mockHelpers);
        assert.strictEqual(result, topics);
        assert.strictEqual(mockHelpers.message.mock.calls.length, 0);
      });

      it('should fail validation when overlaps exist', () => {
        const mockHelpers = buildHelpers('error message');

        const topics = [{ topic: '/oibus/counter' }, { topic: '/oibus/#' }];

        const result = extendedValidator.mqttTopicOverlapValidatorFn(topics, mockHelpers);

        assert.deepStrictEqual(mockHelpers.message.mock.calls[0].arguments[0], {
          custom: 'MQTT topic subscriptions cannot overlap. Conflicting topics: "/oibus/counter" and "/oibus/#"'
        });
        assert.strictEqual(result, 'error message');
      });

      it('should handle non-array input', () => {
        const mockHelpers = buildHelpers(undefined);

        const nonArrayValue = 'not-an-array';
        // intentional wrong-type input to test defensive behavior — Joi.CustomValidator accepts value: any
        const result = extendedValidator.mqttTopicOverlapValidatorFn(nonArrayValue, mockHelpers);
        assert.strictEqual(result, nonArrayValue);
        assert.strictEqual(mockHelpers.message.mock.calls.length, 0);
      });

      it('should filter out empty topics', () => {
        const mockHelpers = buildHelpers(undefined);

        const topics = [{ topic: '/oibus/counter' }, { topic: '' }, { topic: '   ' }, { topic: '/other/topic' }];

        const result = extendedValidator.mqttTopicOverlapValidatorFn(topics, mockHelpers);
        assert.strictEqual(result, topics);
        assert.strictEqual(mockHelpers.message.mock.calls.length, 0);
      });

      it('should handle multiple overlaps', () => {
        const mockHelpers = buildHelpers('error message');

        const topics = [{ topic: '/oibus/counter' }, { topic: '/oibus/+' }, { topic: '/oibus/#' }];

        const result = extendedValidator.mqttTopicOverlapValidatorFn(topics, mockHelpers);

        assert.strictEqual(mockHelpers.message.mock.calls.length, 1);
        assert.ok(String(mockHelpers.message.mock.calls[0].arguments[0].custom).includes('MQTT topic subscriptions cannot overlap'));
        assert.strictEqual(result, 'error message');
      });
    });

    describe('MQTT validation integration', () => {
      it('should apply MQTT validation to arrays with topic field', async () => {
        const settings: OIBusObjectAttribute = {
          type: 'object',
          key: 'objectSettings',
          translationKey: '',
          attributes: [
            {
              key: 'items',
              type: 'array',
              translationKey: 'Items',
              paginate: false,
              numberOfElementPerPage: 50,
              validators: [],
              rootAttribute: {
                type: 'object',
                key: 'item',
                translationKey: 'configuration.oibus.manifest.south.items.item',
                displayProperties: {
                  visible: true,
                  wrapInBox: false
                },
                enablingConditions: [],
                validators: [],
                attributes: [
                  {
                    type: 'string',
                    key: 'topic',
                    translationKey: 'mqtt.topic',
                    defaultValue: '',
                    validators: [
                      {
                        type: 'REQUIRED',
                        arguments: []
                      }
                    ],
                    displayProperties: {
                      row: 1,
                      columns: 4,
                      displayInViewMode: true
                    }
                  },
                  {
                    type: 'string',
                    key: 'qos',
                    translationKey: 'mqtt.qos',
                    defaultValue: '',
                    validators: [
                      {
                        type: 'REQUIRED',
                        arguments: []
                      }
                    ],
                    displayProperties: {
                      row: 1,
                      columns: 4,
                      displayInViewMode: true
                    }
                  }
                ]
              }
            }
          ],
          enablingConditions: [],
          validators: [],
          displayProperties: { visible: true, wrapInBox: false }
        };

        const validData = {
          items: [
            { topic: '/oibus/counter', qos: '0' },
            { topic: '/other/topic', qos: '1' }
          ]
        };

        await assert.doesNotReject(extendedValidator.validateSettings(settings, validData));
      });

      it('should fail validation for overlapping MQTT topics', async () => {
        const settings: OIBusObjectAttribute = {
          type: 'object',
          key: 'objectSettings',
          translationKey: '',
          attributes: [
            {
              key: 'items',
              type: 'array',
              translationKey: 'Items',
              paginate: false,
              numberOfElementPerPage: 50,
              validators: [],
              rootAttribute: {
                type: 'object',
                key: 'item',
                translationKey: 'configuration.oibus.manifest.south.items.item',
                displayProperties: {
                  visible: true,
                  wrapInBox: false
                },
                enablingConditions: [],
                validators: [],
                attributes: [
                  {
                    type: 'string',
                    key: 'topic',
                    translationKey: 'mqtt.topic',
                    defaultValue: '',
                    validators: [
                      {
                        type: 'REQUIRED',
                        arguments: []
                      }
                    ],
                    displayProperties: {
                      row: 1,
                      columns: 4,
                      displayInViewMode: true
                    }
                  },
                  {
                    type: 'string',
                    key: 'qos',
                    translationKey: 'mqtt.qos',
                    defaultValue: '',
                    validators: [
                      {
                        type: 'REQUIRED',
                        arguments: []
                      }
                    ],
                    displayProperties: {
                      row: 1,
                      columns: 4,
                      displayInViewMode: true
                    }
                  }
                ]
              }
            }
          ],
          enablingConditions: [],
          validators: [],
          displayProperties: { visible: true, wrapInBox: false }
        };

        const invalidData = {
          items: [
            { topic: '/oibus/counter', qos: 0 },
            { topic: '/oibus/#', qos: 1 }
          ]
        };

        await assert.rejects(extendedValidator.validateSettings(settings, invalidData));
      });

      it('should pass validation for non-MQTT arrays without topic field', async () => {
        const settings: OIBusObjectAttribute = {
          type: 'object',
          key: 'objectSettings',
          translationKey: '',
          attributes: [
            {
              key: 'items',
              type: 'array',
              translationKey: 'Items',
              paginate: false,
              numberOfElementPerPage: 50,
              validators: [],
              rootAttribute: {
                type: 'object',
                key: 'item',
                translationKey: 'configuration.oibus.manifest.south.items.item',
                displayProperties: {
                  visible: true,
                  wrapInBox: false
                },
                enablingConditions: [],
                validators: [],
                attributes: [
                  {
                    type: 'string',
                    key: 'name',
                    translationKey: 'mqtt.name',
                    defaultValue: '',
                    validators: [
                      {
                        type: 'REQUIRED',
                        arguments: []
                      }
                    ],
                    displayProperties: {
                      row: 1,
                      columns: 4,
                      displayInViewMode: true
                    }
                  }
                ]
              }
            }
          ],
          enablingConditions: [],
          validators: [],
          displayProperties: { visible: true, wrapInBox: false }
        };

        const validData = {
          items: [{ name: 'item1' }, { name: 'item2' }]
        };

        await assert.doesNotReject(extendedValidator.validateSettings(settings, validData));
      });
    });
  });

  describe('OS-specific fields', () => {
    const settings: OIBusObjectAttribute = {
      key: 'settings',
      type: 'object',
      translationKey: 'Settings',
      validators: [],
      enablingConditions: [],
      displayProperties: { visible: true, wrapInBox: false },
      attributes: [
        {
          key: 'winField',
          type: 'string',
          translationKey: 'Windows field',
          defaultValue: '',
          validators: [
            { type: 'REQUIRED', arguments: [] },
            { type: 'PLATFORM', arguments: ['windows'] }
          ],
          displayProperties: { row: 0, columns: 4, displayInViewMode: true }
        } as OIBusStringAttribute
      ]
    };

    it('should enforce the field validators on the matching platform', async () => {
      mock.method(extendedValidator, 'getCurrentPlatform', () => 'windows');
      await assert.rejects(extendedValidator.validateSettings(settings, {}));
      await assert.doesNotReject(extendedValidator.validateSettings(settings, { winField: 'value' }));
    });

    it('should relax the field on a non-matching platform', async () => {
      mock.method(extendedValidator, 'getCurrentPlatform', () => 'linux');
      await assert.doesNotReject(extendedValidator.validateSettings(settings, {}));
      await assert.doesNotReject(extendedValidator.validateSettings(settings, { winField: null }));
      await assert.doesNotReject(extendedValidator.validateSettings(settings, { winField: '' }));
    });
  });
});
