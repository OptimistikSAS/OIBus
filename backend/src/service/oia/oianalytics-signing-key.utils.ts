import crypto from 'node:crypto';
import { promisify } from 'node:util';

import type { OIAnalyticsRegistration, OIAnalyticsSigningKeys } from '../../model/oianalytics-registration.model';
import { encryptionService } from '../encryption.service';

/** The type of the assertions, so that OIAnalytics accepts nothing else signed with the same key */
const ASSERTION_TYPE = 'oibus-token-request+jwt';

const toBase64Url = (value: Record<string, unknown>): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/**
 * Generate the key pair (elliptic curve P-256) with which OIBus signs its requests for access tokens. OIAnalytics only knows
 * its public key, which it receives on registration: nothing it stores, or OIBus sends, allows to request a token.
 */
export const generateSigningKeys = async (): Promise<OIAnalyticsSigningKeys> => {
  const { publicKey, privateKey } = await promisify(crypto.generateKeyPair)('ec', {
    namedCurve: 'P-256',
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  return { publicKey, privateKey: encryptionService.encryptText(privateKey) };
};

/**
 * The SHA-256 fingerprint (hex) of a public key, which tells OIAnalytics which key signed a request
 */
export const getKeyFingerprint = (publicKey: string): string =>
  crypto
    .createHash('sha256')
    .update(crypto.createPublicKey(publicKey).export({ type: 'spki', format: 'der' }))
    .digest('hex');

/**
 * Create the assertion with which OIBus requests an access token: a JWT signed with its signing key (ES256). It contains
 * - the challenge OIAnalytics created just before: signing it proves that OIBus holds the key now, whatever its clock
 * - the current public cipher key, so that OIAnalytics gets the new one after a rotation, even if a request is lost
 */
export const createTokenAssertion = (registration: OIAnalyticsRegistration, challenge: string): string => {
  const header = { alg: 'ES256', typ: ASSERTION_TYPE, kid: getKeyFingerprint(registration.publicSigningKey!) };
  const content = `${toBase64Url(header)}.${toBase64Url({ challenge, publicKey: registration.publicCipherKey })}`;
  const signature = crypto.sign('sha256', Buffer.from(content), {
    key: encryptionService.decryptText(registration.privateSigningKey!),
    dsaEncoding: 'ieee-p1363'
  });
  return `${content}.${signature.toString('base64url')}`;
};
