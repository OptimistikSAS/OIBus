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
const certificateWithKeySize = (keySize: number) => ({
  name: 'certificate',
  description: '',
  regenerateCertificate: true,
  options: { ...options, keySize }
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
});
