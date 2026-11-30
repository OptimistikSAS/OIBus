import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import JoiValidator from './joi.validator';
import { certificateSchema } from './oibus-validation-schema';

const options = {
  commonName: 'OIBus',
  countryName: 'FR',
  localityName: 'Chambéry',
  organizationName: 'Optimistik',
  stateOrProvinceName: 'Savoie',
  daysBeforeExpiry: 365
};
const certificateWithKeySize = (keySize: number, keyType?: string) => ({
  name: 'certificate',
  description: '',
  regenerateCertificate: true,
  options: { ...options, keySize, ...(keyType ? { keyType } : {}) }
});

describe('Certificate validator', () => {
  const validator = new JoiValidator();

  for (const keySize of [2048, 4096, 16384]) {
    it(`should accept a key of ${keySize} bits`, async () => {
      await assert.doesNotReject(validator.validate(certificateSchema, certificateWithKeySize(keySize)));
    });
  }

  for (const [keySize, errorMessage] of [
    [1024, '"options.keySize" must be greater than or equal to 2048'],
    [16385, '"options.keySize" must be less than or equal to 16384'],
    [2048.5, '"options.keySize" must be an integer']
  ] as const) {
    it(`should refuse a key of ${keySize} bits`, async () => {
      await assert.rejects(validator.validate(certificateSchema, certificateWithKeySize(keySize)), { message: errorMessage });
    });
  }

  it('should accept an RSA key asked for explicitly', async () => {
    await assert.doesNotReject(validator.validate(certificateSchema, certificateWithKeySize(3072, 'rsa')));
  });

  for (const keySize of [256, 384]) {
    it(`should accept an EC key on the curve P-${keySize}`, async () => {
      await assert.doesNotReject(validator.validate(certificateSchema, certificateWithKeySize(keySize, 'ec')));
    });
  }

  it('should refuse an EC key on another curve', async () => {
    await assert.rejects(validator.validate(certificateSchema, certificateWithKeySize(521, 'ec')), {
      message: '"options.keySize" must be one of [256, 384]'
    });
  });

  it('should refuse an RSA key of the size of a curve', async () => {
    await assert.rejects(validator.validate(certificateSchema, certificateWithKeySize(256, 'rsa')), {
      message: '"options.keySize" must be greater than or equal to 2048'
    });
  });

  it('should refuse an unknown key type', async () => {
    await assert.rejects(validator.validate(certificateSchema, certificateWithKeySize(2048, 'dsa')), {
      message: '"options.keyType" must be one of [rsa, ec]'
    });
  });
});
