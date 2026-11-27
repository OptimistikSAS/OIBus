import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ServerIdentity, ServerTrust, TrustedServerIdentity } from '../../shared/model/domain/server-identity.model';

import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import ServerIdentityVerifier from './server-identity-verifier';

const presented: ServerIdentity = { type: 'ssh-host-key', fingerprint: 'SHA256:presented', details: { keyType: 'ssh-ed25519' } };
const trusted: TrustedServerIdentity = {
  type: 'ssh-host-key',
  fingerprint: 'SHA256:trusted',
  details: { keyType: 'ssh-ed25519' },
  trustedBy: 'admin',
  trustedAt: '2026-01-01T00:00:00.000Z'
};

describe('ServerIdentityVerifier', () => {
  let trust: ServerTrust;
  let logger: PinoLogger;
  let verifier: ServerIdentityVerifier;

  beforeEach(() => {
    trust = { identity: null };
    logger = new PinoLogger();
    verifier = new ServerIdentityVerifier(
      () => trust,
      () => logger
    );
  });

  it('should go on with the trusted identity', () => {
    trust = { identity: { ...trusted, fingerprint: presented.fingerprint } };

    assert.strictEqual(verifier.verify(presented), true);
    assert.strictEqual(verifier.pendingIdentity, null);
    assert.strictEqual(logger.error.mock.callCount(), 0);
  });

  it('should refuse an identity when none is trusted, and keep it as pending', () => {
    assert.strictEqual(verifier.verify(presented), false);

    assert.deepStrictEqual(verifier.pendingIdentity, { identity: presented, status: 'unknown' });
    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, [
      'Connection refused: the server presents the host key SHA256:presented, which is not trusted. Review it and trust it to connect'
    ]);
  });

  it('should keep as pending an identity a TLS validation refused', () => {
    verifier.refuse(presented, 'changed');
    assert.deepStrictEqual(verifier.pendingIdentity, { identity: presented, status: 'changed' });
    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, [
      'Connection refused: the server presents the host key SHA256:presented, which does not validate against the trusted certificate. Review it and trust it to connect'
    ]);

    verifier.refuse(presented, 'unknown');
    assert.deepStrictEqual(verifier.pendingIdentity, { identity: presented, status: 'unknown' });
  });

  it('should refuse an identity which is not the trusted one', () => {
    trust = { identity: trusted };

    assert.strictEqual(verifier.verify(presented), false);

    assert.deepStrictEqual(verifier.pendingIdentity, { identity: presented, status: 'changed' });
    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, [
      'Connection refused: the server presents the host key SHA256:presented, which is not the trusted one (host key SHA256:trusted). Review it and trust it to connect'
    ]);
  });

  it('should forget the pending identity once the trusted identity is presented, or on reset', () => {
    verifier.verify(presented);
    trust = { identity: { ...trusted, fingerprint: presented.fingerprint } };
    verifier.verify(presented);
    assert.strictEqual(verifier.pendingIdentity, null);

    verifier.verify({ ...presented, fingerprint: 'SHA256:other' });
    assert.notStrictEqual(verifier.pendingIdentity, null);
    verifier.reset();
    assert.strictEqual(verifier.pendingIdentity, null);
  });
});
