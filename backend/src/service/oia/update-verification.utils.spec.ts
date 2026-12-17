import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { ServerCertificateValidation } from '../../../shared/model/domain/server-identity.model';

import { getUpdateChannelRefusal, getUpdateDigestRefusal, isExpectedDigest } from './update-verification.utils';

const SHA256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

describe('update verification utils', () => {
  describe('getUpdateChannelRefusal', () => {
    it('should accept an https:// host whose certificate is validated', () => {
      assert.strictEqual(
        getUpdateChannelRefusal({ host: 'https://oia.example.com', certificateValidation: 'standard', trustedCertificateId: null }),
        null
      );
      assert.strictEqual(
        getUpdateChannelRefusal({
          host: 'HTTPS://oia.example.com',
          certificateValidation: 'trusted',
          trustedCertificateId: 'certificate-id'
        }),
        null
      );
    });

    it('should refuse an http:// host', () => {
      assert.match(
        getUpdateChannelRefusal({ host: 'HTTP://oia.example.com', certificateValidation: 'standard', trustedCertificateId: null })!,
        /^OIBus talks to OIAnalytics on an http:\/\/ host \(HTTP:\/\/oia.example.com\)/
      );
    });

    it('should refuse a host that is not an https:// URL', () => {
      assert.strictEqual(
        getUpdateChannelRefusal({ host: 'oia.example.com', certificateValidation: 'standard', trustedCertificateId: null }),
        'The host of OIAnalytics (oia.example.com) is not an https:// URL: updates are only received over https://'
      );
    });

    it('should refuse a registration that does not validate the certificate of OIAnalytics', () => {
      assert.strictEqual(
        getUpdateChannelRefusal({
          host: 'https://oia.example.com',
          certificateValidation: 'none' as ServerCertificateValidation,
          trustedCertificateId: null
        }),
        'The registration does not validate the certificate of OIAnalytics (validation none): updates are only received from an ' +
          'OIAnalytics whose certificate is validated'
      );
    });

    it('should refuse a validation against a trusted certificate not selected', () => {
      assert.match(
        getUpdateChannelRefusal({ host: 'https://oia.example.com', certificateValidation: 'trusted', trustedCertificateId: null })!,
        /^The registration validates the certificate of OIAnalytics against a trusted certificate, but none is selected/
      );
    });
  });

  describe('getUpdateDigestRefusal', () => {
    it('should accept a sha-256 digest, in lower or upper case', () => {
      assert.strictEqual(getUpdateDigestRefusal(SHA256), null);
      assert.strictEqual(getUpdateDigestRefusal(SHA256.toUpperCase()), null);
    });

    it('should refuse a missing digest', () => {
      for (const digest of [null, undefined, '']) {
        assert.match(getUpdateDigestRefusal(digest)!, /^OIAnalytics sent no SHA-256 digest of the release archive/);
      }
    });

    it('should refuse what is not a sha-256 digest', () => {
      for (const digest of [SHA256.slice(1), `${SHA256}0`, `sha256:${SHA256}`, SHA256.replace('a', 'g')]) {
        assert.strictEqual(
          getUpdateDigestRefusal(digest),
          `The SHA-256 digest OIAnalytics sent for the release archive (${digest}) is not a SHA-256 digest`
        );
      }
    });
  });

  describe('isExpectedDigest', () => {
    it('should compare digests whatever the case of their hexadecimal digits', () => {
      assert.strictEqual(isExpectedDigest(SHA256, SHA256.toUpperCase()), true);
      assert.strictEqual(isExpectedDigest(SHA256, 'f'.repeat(64)), false);
    });
  });
});
