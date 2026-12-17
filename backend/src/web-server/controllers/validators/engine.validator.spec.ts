import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import JoiValidator from './joi.validator';
import {
  engineGeneralSchema,
  engineLoggerSchema,
  engineProxySchema,
  engineSchema,
  engineTransformationSchema,
  engineWebServerSchema
} from './oibus-validation-schema';

interface DataProvider {
  dto: object;
  isValid: boolean;
  errorMessage: string | null;
}

const dataProviders: Array<DataProvider> = [
  {
    dto: {
      general: { name: null, description: null },
      webServer: { port: null, authTokenDuration: null },
      proxyServer: {
        enabled: null,
        port: null,
        forward: { enabled: null, url: null, username: null, password: null },
        username: null,
        password: null
      },
      logger: null
    },
    isValid: false,
    errorMessage:
      '"general.name" must be a string. "webServer.port" must be a number. "webServer.authTokenDuration" must be one of [1h, 6h, 1d, 3d, 7d, 14d, 30d]. "webServer.authTokenDuration" must be a string. "proxyServer.enabled" must be a boolean. "proxyServer.forward.enabled" must be a boolean. "logger" must be of type object'
  },
  {
    dto: {
      general: { name: 'OIBus', description: 'OIBus of the plant' },
      webServer: { port: 2223, authTokenDuration: '7d' },
      proxyServer: {
        enabled: false,
        port: 9000,
        forward: { enabled: false, url: null, username: null, password: null },
        username: null,
        password: null
      },
      logger: {
        console: null,
        file: null,
        database: null,
        loki: null,
        oia: null
      }
    },
    isValid: false,
    errorMessage:
      '"logger.console" must be of type object. "logger.file" must be of type object. "logger.database" must be of type object. "logger.loki" must be of type object. "logger.oia" must be of type object'
  },
  {
    dto: {
      general: { name: null, description: null },
      webServer: { port: null, authTokenDuration: null },
      proxyServer: {
        enabled: null,
        port: null,
        forward: { enabled: null, url: null, username: null, password: null },
        username: null,
        password: null
      },
      logger: {
        console: {
          level: null
        },
        file: {
          level: null,
          maxFileSize: null,
          numberOfFiles: null
        },
        database: {
          level: null,
          retention: null
        },
        loki: {
          level: null,
          interval: null,
          address: null,
          username: null,
          password: null
        },
        oia: {
          level: null,
          interval: null
        }
      }
    },
    isValid: false,
    errorMessage:
      '"general.name" must be a string. "webServer.port" must be a number. "webServer.authTokenDuration" must be one of [1h, 6h, 1d, 3d, 7d, 14d, 30d]. "webServer.authTokenDuration" must be a string. "proxyServer.enabled" must be a boolean. "proxyServer.forward.enabled" must be a boolean. "logger.console.level" must be a string. "logger.file.level" must be a string. "logger.file.maxFileSize" must be a number. "logger.file.numberOfFiles" must be a number. "logger.database.level" must be a string. "logger.database.retention" must be of type object. "logger.loki.level" must be a string. "logger.loki.interval" must be a number. "logger.oia.level" must be a string. "logger.oia.interval" must be a number'
  },
  {
    dto: {
      general: { name: '', description: '' },
      webServer: { port: '', authTokenDuration: '' },
      proxyServer: {
        enabled: '',
        port: '',
        forward: { enabled: '', url: '', username: '', password: '' },
        username: '',
        password: ''
      },
      logger: {
        console: {
          level: ''
        },
        file: {
          level: '',
          maxFileSize: '',
          numberOfFiles: ''
        },
        database: {
          level: '',
          retention: ''
        },
        loki: {
          level: '',
          interval: '',
          address: '',
          username: '',
          password: ''
        },
        oia: {
          level: '',
          interval: ''
        }
      }
    },
    isValid: false,
    errorMessage:
      '"general.name" is not allowed to be empty. "webServer.port" must be a number. "webServer.authTokenDuration" must be one of [1h, 6h, 1d, 3d, 7d, 14d, 30d]. "webServer.authTokenDuration" is not allowed to be empty. "proxyServer.enabled" must be a boolean. "proxyServer.port" must be a number. "proxyServer.forward.enabled" must be a boolean. "logger.console.level" is not allowed to be empty. "logger.file.level" is not allowed to be empty. "logger.file.maxFileSize" must be a number. "logger.file.numberOfFiles" must be a number. "logger.database.level" is not allowed to be empty. "logger.database.retention" must be of type object. "logger.loki.level" is not allowed to be empty. "logger.loki.interval" must be a number. "logger.oia.level" is not allowed to be empty. "logger.oia.interval" must be a number'
  },
  {
    dto: {
      general: { name: 'OIBus', description: 'OIBus of the plant' },
      webServer: { port: 2223, authTokenDuration: '7d' },
      proxyServer: {
        enabled: false,
        port: 9000,
        forward: { enabled: false, url: null, username: null, password: null },
        username: null,
        password: null
      },
      logger: {
        console: {
          level: 'silent'
        },
        file: {
          level: 'info',
          maxFileSize: 50,
          numberOfFiles: 5
        },
        database: {
          level: 'info',
          retention: { error: 90, info: 30, debug: 7, trace: 1 }
        },
        loki: {
          level: 'silent',
          interval: 60,
          address: '',
          username: '',
          password: ''
        },
        oia: {
          level: 'silent',
          interval: 60
        }
      }
    },
    isValid: true,
    errorMessage: null
  }
];

describe('Engine validator', () => {
  const validator: JoiValidator = new JoiValidator();
  // Required, and checked on its own (see 'Engine transformation validator')
  const transformation = {
    largeFileSize: 16,
    maxConcurrentLargeFiles: 2,
    maxConcurrentCustomTransformers: 3,
    customTransformerMemory: 256
  };

  for (const [index, dataProvider] of dataProviders.entries()) {
    it(`${index} Should be valid: ${dataProvider.isValid}`, async () => {
      const dto = { ...dataProvider.dto, transformation };
      if (dataProvider.isValid) {
        await assert.doesNotReject(validator.validate(engineSchema, dto));
      } else {
        await assert.rejects(validator.validate(engineSchema, dto), {
          message: dataProvider.errorMessage as string
        });
      }
    });
  }
});

describe('Engine transformation validator', () => {
  const validator: JoiValidator = new JoiValidator();
  const valid = { largeFileSize: 16, maxConcurrentLargeFiles: 2, maxConcurrentCustomTransformers: 3, customTransformerMemory: 256 };

  it('should accept the default transformation settings and their bounds', async () => {
    await assert.doesNotReject(validator.validate(engineTransformationSchema, valid));
    await assert.doesNotReject(
      validator.validate(engineTransformationSchema, {
        largeFileSize: 1,
        maxConcurrentLargeFiles: 1,
        maxConcurrentCustomTransformers: 1,
        customTransformerMemory: 32
      })
    );
    await assert.doesNotReject(
      validator.validate(engineTransformationSchema, {
        largeFileSize: 1024 * 1024,
        maxConcurrentLargeFiles: 64,
        maxConcurrentCustomTransformers: 64,
        customTransformerMemory: 16 * 1024
      })
    );
  });

  it('should reject the transformation settings out of their bounds', async () => {
    await assert.rejects(validator.validate(engineTransformationSchema, { ...valid, largeFileSize: 0 }), {
      message: '"largeFileSize" must be greater than or equal to 1'
    });
    await assert.rejects(validator.validate(engineTransformationSchema, { ...valid, maxConcurrentLargeFiles: 65 }), {
      message: '"maxConcurrentLargeFiles" must be less than or equal to 64'
    });
    await assert.rejects(validator.validate(engineTransformationSchema, { ...valid, maxConcurrentCustomTransformers: 1.5 }), {
      message: '"maxConcurrentCustomTransformers" must be an integer'
    });
    await assert.rejects(validator.validate(engineTransformationSchema, { ...valid, customTransformerMemory: 16 }), {
      message: '"customTransformerMemory" must be greater than or equal to 32'
    });
    await assert.rejects(validator.validate(engineTransformationSchema, { ...valid, customTransformerMemory: undefined }), {
      message: '"customTransformerMemory" is required'
    });
  });

  it('should require the transformation settings in the engine settings', async () => {
    const withoutTransformation = dataProviders.find(dataProvider => dataProvider.isValid)!.dto;
    await assert.rejects(validator.validate(engineSchema, withoutTransformation), { message: '"transformation" is required' });
    await assert.doesNotReject(validator.validate(engineSchema, { ...withoutTransformation, transformation: valid }));
    await assert.rejects(validator.validate(engineSchema, { ...withoutTransformation, transformation: { ...valid, largeFileSize: 0 } }), {
      message: '"transformation.largeFileSize" must be greater than or equal to 1'
    });
  });
});

describe('Engine general validator', () => {
  const validator: JoiValidator = new JoiValidator();

  it('should accept a valid name and description', async () => {
    await assert.doesNotReject(validator.validate(engineGeneralSchema, { name: 'OIBus', description: 'OIBus of the plant' }));
  });

  it('should accept the certification authorities of the standard validation, optional', async () => {
    for (const standardCertificateAuthorities of ['bundled', 'bundled-and-system']) {
      await assert.doesNotReject(
        validator.validate(engineGeneralSchema, { name: 'OIBus', description: null, standardCertificateAuthorities })
      );
    }
    await assert.rejects(
      validator.validate(engineGeneralSchema, { name: 'OIBus', description: null, standardCertificateAuthorities: 'system' }),
      {
        message: '"standardCertificateAuthorities" must be one of [bundled, bundled-and-system]'
      }
    );
  });

  it('should accept an empty or null description', async () => {
    await assert.doesNotReject(validator.validate(engineGeneralSchema, { name: 'OIBus', description: '' }));
    await assert.doesNotReject(validator.validate(engineGeneralSchema, { name: 'OIBus', description: null }));
  });

  it('should reject a missing description', async () => {
    await assert.rejects(validator.validate(engineGeneralSchema, { name: 'OIBus' }), {
      message: '"description" is required'
    });
  });

  it('should reject null name', async () => {
    await assert.rejects(validator.validate(engineGeneralSchema, { name: null, description: null }), {
      message: '"name" must be a string'
    });
  });

  it('should reject empty name', async () => {
    await assert.rejects(validator.validate(engineGeneralSchema, { name: '', description: null }), {
      message: '"name" is not allowed to be empty'
    });
  });
});

describe('Engine web server validator', () => {
  const validator: JoiValidator = new JoiValidator();

  it('should accept valid port and auth token duration', async () => {
    await assert.doesNotReject(validator.validate(engineWebServerSchema, { port: 2223, authTokenDuration: '7d' }));
  });

  it('should reject null port', async () => {
    await assert.rejects(validator.validate(engineWebServerSchema, { port: null, authTokenDuration: '7d' }), {
      message: '"port" must be a number'
    });
  });

  it('should reject invalid port number', async () => {
    await assert.rejects(validator.validate(engineWebServerSchema, { port: 99999, authTokenDuration: '7d' }), {
      message: '"port" must be a valid port'
    });
  });

  it('should reject missing auth token duration', async () => {
    await assert.rejects(validator.validate(engineWebServerSchema, { port: 2223 }), {
      message: '"authTokenDuration" is required'
    });
  });

  it('should reject an auth token duration outside the allowed set', async () => {
    await assert.rejects(validator.validate(engineWebServerSchema, { port: 2223, authTokenDuration: '5h' }), {
      message: '"authTokenDuration" must be one of [1h, 6h, 1d, 3d, 7d, 14d, 30d]'
    });
  });

  it('should accept the content endpoint settings, and reject a non-boolean enabled', async () => {
    await assert.doesNotReject(
      validator.validate(engineWebServerSchema, {
        port: 2223,
        authTokenDuration: '7d',
        contentEndpoint: { enabled: true, allowedAddresses: [{ address: '10.0.0.12', description: 'MES' }] }
      })
    );
    await assert.rejects(
      validator.validate(engineWebServerSchema, {
        port: 2223,
        authTokenDuration: '7d',
        contentEndpoint: { enabled: 'yes', allowedAddresses: [] }
      }),
      { message: '"contentEndpoint.enabled" must be a boolean' }
    );
  });

  it('should accept size limits of the content endpoints from 1 MiB to their maximum, in whole MiB', async () => {
    const withLimits = (limits: Record<string, unknown>) => ({
      port: 2223,
      authTokenDuration: '7d',
      contentEndpoint: { enabled: true, allowedAddresses: [], ...limits }
    });
    await assert.doesNotReject(validator.validate(engineWebServerSchema, withLimits({ maxFileSize: 1, maxContentSize: 1 })));
    await assert.rejects(validator.validate(engineWebServerSchema, withLimits({ maxFileSize: 0 })), {
      message: '"contentEndpoint.maxFileSize" must be greater than or equal to 1'
    });
    await assert.rejects(validator.validate(engineWebServerSchema, withLimits({ maxContentSize: 1.5 })), {
      message: '"contentEndpoint.maxContentSize" must be an integer'
    });
    await assert.doesNotReject(validator.validate(engineWebServerSchema, withLimits({ maxFileSize: 1024 * 1024, maxContentSize: 256 })));
    await assert.rejects(validator.validate(engineWebServerSchema, withLimits({ maxFileSize: 1024 * 1024 + 1 })), {
      message: '"contentEndpoint.maxFileSize" must be less than or equal to 1048576'
    });
    await assert.rejects(validator.validate(engineWebServerSchema, withLimits({ maxContentSize: 257 })), {
      message: '"contentEndpoint.maxContentSize" must be less than or equal to 256'
    });
  });

  it('should accept IP addresses and CIDR ranges as allowed addresses', async () => {
    await assert.doesNotReject(
      validator.validate(engineWebServerSchema, {
        port: 2223,
        authTokenDuration: '7d',
        allowedAddresses: [
          { address: '192.168.1.10', description: 'Workstation' },
          { address: '192.168.2.0/24', description: '' },
          { address: '2001:db8::/32', description: 'IPv6 network' },
          { address: '::ffff:10.0.0.1', description: 'Mapped' },
          { address: '0.0.0.0/0', description: 'Any IPv4' },
          { address: '::/0', description: 'Any' }
        ]
      })
    );
  });

  for (const address of ['192.168.1.*', '*', '192.168.1.0/33', '2001:db8::/129', '192.168.1', '256.1.1.1', '1::2::3', 'host', '']) {
    it(`should reject "${address}" as allowed address`, async () => {
      await assert.rejects(
        validator.validate(engineWebServerSchema, {
          port: 2223,
          authTokenDuration: '7d',
          allowedAddresses: [{ address, description: 'description' }]
        })
      );
    });
  }

  it('should accept an allowed address without description', async () => {
    await assert.doesNotReject(
      validator.validate(engineWebServerSchema, {
        port: 2223,
        authTokenDuration: '7d',
        allowedAddresses: [{ address: '10.0.0.1', description: null }]
      })
    );
  });

  it('should reject the same allowed address twice, once trimmed', async () => {
    await assert.rejects(
      validator.validate(engineWebServerSchema, {
        port: 2223,
        authTokenDuration: '7d',
        allowedAddresses: [
          { address: '10.0.0.1', description: 'first' },
          { address: ' 10.0.0.1 ', description: 'second' }
        ]
      }),
      { message: '"allowedAddresses[1]" contains a duplicate value' }
    );
  });

  it('should reject the same allowed address twice', async () => {
    await assert.rejects(
      validator.validate(engineWebServerSchema, {
        port: 2223,
        authTokenDuration: '7d',
        allowedAddresses: [
          { address: '10.0.0.1', description: 'first' },
          { address: '10.0.0.1', description: 'second' }
        ]
      }),
      { message: '"allowedAddresses[1]" contains a duplicate value' }
    );
  });

  const https = { enabled: true, certificateId: null };

  it('should accept disabled https without certificate', async () => {
    await assert.doesNotReject(
      validator.validate(engineWebServerSchema, { port: 2223, authTokenDuration: '7d', https: { ...https, enabled: false } })
    );
  });

  it('should require the certificate of the store when https is enabled', async () => {
    await assert.doesNotReject(
      validator.validate(engineWebServerSchema, { port: 2223, authTokenDuration: '7d', https: { ...https, certificateId: 'id' } })
    );
    await assert.rejects(validator.validate(engineWebServerSchema, { port: 2223, authTokenDuration: '7d', https }), {
      message: '"https.certificateId" must be a string'
    });
  });

  it('should reject certificate and private key files, the certificate being read from the store only', async () => {
    await assert.rejects(
      validator.validate(engineWebServerSchema, {
        port: 2223,
        authTokenDuration: '7d',
        https: { ...https, certificateId: 'id', certificatePath: 'oibus.crt' }
      }),
      { message: '"https.certificatePath" is not allowed' }
    );
  });
});

describe('Engine proxy validator', () => {
  const validator: JoiValidator = new JoiValidator();

  const disabledForward = { enabled: false, url: null, username: null, password: null };

  it('should accept enabled false with null port', async () => {
    await assert.doesNotReject(validator.validate(engineProxySchema, { enabled: false, port: null, forward: disabledForward }));
  });

  it('should accept enabled true with valid port', async () => {
    await assert.doesNotReject(validator.validate(engineProxySchema, { enabled: true, port: 9000, forward: disabledForward }));
  });

  const withDestinations = (allowedDestinations: Array<{ host: string; port?: number | null; description: string | null }>) => ({
    enabled: true,
    port: 9000,
    forward: disabledForward,
    allowedDestinations
  });

  it('should accept host names, wildcards, IP addresses, ranges and * as allowed destinations', async () => {
    await assert.doesNotReject(
      validator.validate(
        engineProxySchema,
        withDestinations([
          { host: 'historian.plant.local', port: 443, description: 'Historian' },
          { host: '*.example.com', port: null, description: '' },
          { host: 'opc_server', description: null },
          { host: '10.0.0.0/8', port: 502, description: 'Plant' },
          { host: '2001:db8::1', port: 443, description: 'IPv6' },
          { host: 'localhost', port: 8080, description: 'Local service' },
          { host: '*', port: 443, description: 'Every HTTPS server' }
        ])
      )
    );
  });

  for (const host of ['', 'example.*', '*example.com', '*.*.example.com', '-bad.example.com', 'a..b', 'http://example.com', 'host:443']) {
    it(`should reject "${host}" as allowed destination`, async () => {
      await assert.rejects(validator.validate(engineProxySchema, withDestinations([{ host, port: null, description: '' }])));
    });
  }

  for (const port of [0, 65536, 1.5]) {
    it(`should reject ${port} as port of an allowed destination`, async () => {
      await assert.rejects(validator.validate(engineProxySchema, withDestinations([{ host: 'example.com', port, description: '' }])));
    });
  }

  it('should reject the same allowed destination twice, without case and once trimmed', async () => {
    await assert.rejects(
      validator.validate(
        engineProxySchema,
        withDestinations([
          { host: 'example.com', port: 443, description: 'first' },
          { host: ' Example.COM ', port: 443, description: 'second' }
        ])
      ),
      { message: '"allowedDestinations[1]" contains a duplicate value' }
    );
  });

  it('should accept a host allowed on several ports', async () => {
    await assert.doesNotReject(
      validator.validate(
        engineProxySchema,
        withDestinations([
          { host: 'example.com', port: 443, description: '' },
          { host: 'example.com', port: 8443, description: '' }
        ])
      )
    );
  });

  it('should reject null enabled', async () => {
    await assert.rejects(validator.validate(engineProxySchema, { enabled: null, port: null, forward: disabledForward }), {
      message: '"enabled" must be a boolean'
    });
  });

  it('should reject invalid port', async () => {
    await assert.rejects(validator.validate(engineProxySchema, { enabled: true, port: 99999, forward: disabledForward }), {
      message: '"port" must be a valid port'
    });
  });

  it('should accept missing forward when proxy is disabled', async () => {
    await assert.doesNotReject(validator.validate(engineProxySchema, { enabled: false, port: null }));
  });

  it('should accept forward enabled with a valid url', async () => {
    await assert.doesNotReject(
      validator.validate(engineProxySchema, {
        enabled: false,
        port: null,
        forward: { enabled: true, url: 'http://forward-proxy:3128', username: null, password: null }
      })
    );
  });

  it('should reject null forward enabled', async () => {
    await assert.rejects(
      validator.validate(engineProxySchema, { enabled: false, port: null, forward: { ...disabledForward, enabled: null } }),
      { message: '"forward.enabled" must be a boolean' }
    );
  });

  it('should accept the allowed addresses, and reject an invalid one', async () => {
    await assert.doesNotReject(
      validator.validate(engineProxySchema, {
        enabled: true,
        port: 9000,
        allowedAddresses: [{ address: '192.168.2.0/24', description: 'Devices' }]
      })
    );
    await assert.rejects(
      validator.validate(engineProxySchema, { enabled: true, port: 9000, allowedAddresses: [{ address: '192.168.*', description: '' }] }),
      { message: '"192.168.*" is not an IP address or a CIDR range' }
    );
  });

  it('should reject a forward url which is not an http:// or https:// one once forwarding, as the proxies of the connectors', async () => {
    const forward = { ...disabledForward, enabled: true };
    for (const url of ['not-a-url', 'socks5://forward-proxy:1080']) {
      await assert.rejects(validator.validate(engineProxySchema, { enabled: true, port: 9000, forward: { ...forward, url } }), {
        message: '"forward.url" must be an http:// or https:// URL'
      });
      // kept while requests are not forwarded, as it may have been saved before it was validated
      await assert.doesNotReject(
        validator.validate(engineProxySchema, { enabled: false, port: null, forward: { ...disabledForward, url } })
      );
    }
    await assert.doesNotReject(
      validator.validate(engineProxySchema, { enabled: true, port: 9000, forward: { ...forward, url: 'HTTPS://forward-proxy' } })
    );
  });

  it('should require the forward url once forwarding', async () => {
    await assert.rejects(
      validator.validate(engineProxySchema, { enabled: true, port: 9000, forward: { ...disabledForward, enabled: true, url: '' } }),
      { message: '"forward.url" is required to forward to an upstream proxy' }
    );
  });
});

describe('Engine logger validator', () => {
  const validator: JoiValidator = new JoiValidator();

  const validLogParameters = {
    console: { level: 'silent' },
    file: { level: 'info', maxFileSize: 50, numberOfFiles: 5 },
    database: { level: 'info', retention: { error: 90, info: 30, debug: 7, trace: 1 } },
    loki: { level: 'silent', interval: 60, address: '', username: '', password: '' },
    oia: { level: 'silent', interval: 10 }
  };

  it('should accept valid log parameters', async () => {
    await assert.doesNotReject(validator.validate(engineLoggerSchema, validLogParameters));
  });

  it('should reject null console', async () => {
    await assert.rejects(validator.validate(engineLoggerSchema, { ...validLogParameters, console: null }), {
      message: '"console" must be of type object'
    });
  });

  it('should reject empty log level', async () => {
    await assert.rejects(validator.validate(engineLoggerSchema, { ...validLogParameters, console: { level: '' } }), {
      message: '"console.level" is not allowed to be empty'
    });
  });

  it('should reject loki interval below minimum', async () => {
    await assert.rejects(
      validator.validate(engineLoggerSchema, { ...validLogParameters, loki: { ...validLogParameters.loki, interval: 5 } }),
      { message: '"loki.interval" must be greater than or equal to 10' }
    );
  });

  it('should reject file maxFileSize below minimum', async () => {
    await assert.rejects(
      validator.validate(engineLoggerSchema, { ...validLogParameters, file: { ...validLogParameters.file, maxFileSize: 0 } }),
      { message: '"file.maxFileSize" must be greater than or equal to 1' }
    );
  });

  it('should keep the logs of each level at least a day, and at most ten years', async () => {
    const retention = { error: 90, info: 30, debug: 7, trace: 1 };
    await assert.rejects(
      validator.validate(engineLoggerSchema, { ...validLogParameters, database: { level: 'info', retention: { ...retention, trace: 0 } } }),
      { message: '"database.retention.trace" must be greater than or equal to 1' }
    );
    await assert.rejects(
      validator.validate(engineLoggerSchema, {
        ...validLogParameters,
        database: { level: 'info', retention: { ...retention, error: 3651 } }
      }),
      { message: '"database.retention.error" must be less than or equal to 3650' }
    );
    await assert.rejects(
      validator.validate(engineLoggerSchema, { ...validLogParameters, database: { level: 'info', maxNumberOfLogs: 100_000 } }),
      { message: '"database.retention" is required. "database.maxNumberOfLogs" is not allowed' }
    );
  });
});
