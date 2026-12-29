import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';

import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import ServerIdentityVerifier from './server-identity-verifier';

const presented: ServerIdentity = { type: 'ssh-host-key', fingerprint: 'SHA256:presented', details: { keyType: 'ssh-ed25519' } };
const trusted: ServerIdentity = { type: 'ssh-host-key', fingerprint: 'SHA256:trusted', details: { keyType: 'ssh-ed25519' } };

describe('ServerIdentityVerifier', () => {
  let logger: PinoLogger;
  let verifier: ServerIdentityVerifier;

  beforeEach(() => {
    logger = new PinoLogger();
    verifier = new ServerIdentityVerifier(() => logger);
  });

  it('should go on with the trusted identity', () => {
    assert.strictEqual(verifier.verify(presented, { ...trusted, fingerprint: presented.fingerprint }), true);
    assert.strictEqual(verifier.pendingIdentity, null);
    assert.strictEqual(logger.error.mock.callCount(), 0);
  });

  it('should accept an identity, with a warning when there is something to do about it', () => {
    verifier.refuse(presented, 'changed');
    verifier.accept();
    assert.strictEqual(verifier.pendingIdentity, null);
    assert.strictEqual(logger.warn.mock.callCount(), 0);

    verifier.accept('expired');
    assert.deepStrictEqual(logger.warn.mock.calls[0].arguments, ['expired']);
  });

  it('should keep nothing pending when a certificate is out of its validity period, for the connector to retry', () => {
    verifier.refuse(presented, 'changed');
    verifier.refuseOutOfValidity('the certificate expired');

    assert.strictEqual(verifier.pendingIdentity, null);
    assert.deepStrictEqual(logger.error.mock.calls[1].arguments, ['Connection refused: the certificate expired']);
  });

  it('should refuse an identity when none is trusted, and keep it as pending', () => {
    assert.strictEqual(verifier.verify(presented, null), false);

    assert.deepStrictEqual(verifier.pendingIdentity, { identity: presented, status: 'unknown' });
    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, [
      'Connection refused: the server presents the host key SHA256:presented, which is not trusted. Review it and trust it to connect'
    ]);
  });

  it('should keep as pending an identity the validation of its certificate refused', () => {
    verifier.refuse(presented, 'changed');
    assert.deepStrictEqual(verifier.pendingIdentity, { identity: presented, status: 'changed' });
    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, [
      'Connection refused: the server presents the host key SHA256:presented, which does not validate against the trusted certificate. Review it and trust it to connect'
    ]);

    verifier.refuse(presented, 'unknown');
    assert.deepStrictEqual(verifier.pendingIdentity, { identity: presented, status: 'unknown' });

    verifier.accept();
    assert.strictEqual(verifier.pendingIdentity, null);
  });

  it('should refuse an identity which is not the trusted one', () => {
    assert.strictEqual(verifier.verify(presented, trusted), false);

    assert.deepStrictEqual(verifier.pendingIdentity, { identity: presented, status: 'changed' });
    assert.deepStrictEqual(logger.error.mock.calls[0].arguments, [
      'Connection refused: the server presents the host key SHA256:presented, which is not the trusted one (host key SHA256:trusted). Review it and trust it to connect'
    ]);
  });

  it('should refuse a revoked identity without keeping it as pending: it cannot be trusted', () => {
    verifier.verify(presented, null);

    verifier.refuseRevoked(new Error('The server presents the host key SHA256:presented, revoked in the certificate store ("Key")'));

    assert.strictEqual(verifier.pendingIdentity, null);
    assert.deepStrictEqual(logger.error.mock.calls[1].arguments, [
      'The server presents the host key SHA256:presented, revoked in the certificate store ("Key"): connection refused'
    ]);
  });

  it('should forget the pending identity once the trusted identity is presented, or on reset', () => {
    verifier.verify(presented, null);
    verifier.verify(presented, { ...trusted, fingerprint: presented.fingerprint });
    assert.strictEqual(verifier.pendingIdentity, null);

    verifier.verify({ ...presented, fingerprint: 'SHA256:other' }, trusted);
    assert.notStrictEqual(verifier.pendingIdentity, null);
    verifier.reset();
    assert.strictEqual(verifier.pendingIdentity, null);
  });
});
