import { describe, expect, test } from 'vitest';

import { CertificateKeyPipe } from './certificate-key.pipe';

describe('CertificateKeyPipe', () => {
  const pipe = new CertificateKeyPipe();

  test('should give the type of the key with its size or its curve', () => {
    expect(pipe.transform({ keyType: 'rsa', keySize: 4096, keyCurve: null })).toBe('RSA 4096');
    expect(pipe.transform({ keyType: 'ec', keySize: 256, keyCurve: 'P-256' })).toBe('EC P-256');
    expect(pipe.transform({ keyType: 'ec', keySize: null, keyCurve: 'brainpoolP256r1' })).toBe('EC brainpoolP256r1');
  });

  test('should give the type of a key without size nor curve', () => {
    expect(pipe.transform({ keyType: 'ed25519', keySize: null, keyCurve: null })).toBe('Ed25519');
    expect(pipe.transform({ keyType: 'x25519', keySize: null, keyCurve: null })).toBe('X25519');
  });

  test('should give the algorithm of an SSH host key as OpenSSH names it', () => {
    expect(pipe.transform({ keyType: 'ssh-ed25519', keySize: null, keyCurve: null })).toBe('ssh-ed25519');
    expect(pipe.transform({ keyType: 'ecdsa-sha2-nistp256', keySize: null, keyCurve: null })).toBe('ecdsa-sha2-nistp256');
  });

  test('should give nothing for a certificate which cannot be read', () => {
    expect(pipe.transform({ keyType: null, keySize: null, keyCurve: null })).toBe('');
  });
});
