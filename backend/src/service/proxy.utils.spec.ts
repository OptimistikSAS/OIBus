import assert from 'node:assert/strict';
import { before, beforeEach, describe, it, mock } from 'node:test';

import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';

import { DEFAULT_PROXY_SETTINGS, type ProxySettings } from '../../shared/model/connector/proxy.model';

import { createTestCertificate } from '../tests/utils/certificate-utils';
import testData from '../tests/utils/test-data';
import { createMock, type Mocked, mockModule, reloadModule } from '../tests/utils/test-utils';
import type CertificateService from './certificate.service';
import type * as ProxyUtils from './proxy.utils';
import { toRevocationList } from './utils-certificate';
import { REFUSE_EVERY_CERTIFICATE } from './utils-tls';

const nodeRequire = require;

const httpProxy: ProxySettings = {
  enabled: true,
  url: 'http://proxy:3128',
  username: 'user',
  password: 'encrypted password',
  certificateValidation: 'standard',
  trustedCertificateId: null
};
const httpsProxy = (settings: Partial<ProxySettings> = {}): ProxySettings => ({
  ...httpProxy,
  url: 'https://proxy:3128',
  ...settings
});

describe('proxy utils', () => {
  let proxyUtils: typeof ProxyUtils;
  let trustStore: Mocked<CertificateService>;
  // the certification authority of the proxy
  let trustedCertificate: string;

  before(async () => {
    trustedCertificate = (await createTestCertificate('Proxy CA', { ca: true })).certificate;
    mockModule(nodeRequire, './encryption.service', {
      ...nodeRequire('./encryption.service'),
      encryptionService: { decryptText: (text: string) => (text ? `decrypted ${text}` : '') }
    });
    proxyUtils = reloadModule<typeof ProxyUtils>(nodeRequire, './proxy.utils');
  });

  beforeEach(() => {
    trustStore = createMock<CertificateService>({
      getTrustedCertificate: mock.fn(() => ({ ...testData.certificates.list[0], certificate: trustedCertificate })),
      getRevocationList: mock.fn(() => toRevocationList([]))
    });
  });

  describe('toStoredProxySettings', () => {
    it('should store a proxy not given with the default settings', () => {
      assert.deepStrictEqual(proxyUtils.toStoredProxySettings(null), DEFAULT_PROXY_SETTINGS);
    });

    it('should store the settings given, the empty ones as none', () => {
      assert.deepStrictEqual(
        proxyUtils.toStoredProxySettings(
          httpsProxy({ username: '', password: null, certificateValidation: 'trusted', trustedCertificateId: 'ca' })
        ),
        httpsProxy({ username: null, password: null, certificateValidation: 'trusted', trustedCertificateId: 'ca' })
      );
    });

    it('should keep the saved settings left out, for the user to use them again', () => {
      const saved = { ...DEFAULT_PROXY_SETTINGS, ...httpsProxy({ certificateValidation: 'trusted', trustedCertificateId: 'ca' }) };

      // the proxy is no longer used: its URL, credentials and validation are kept
      assert.deepStrictEqual(proxyUtils.toStoredProxySettings({ enabled: false }, saved), {
        ...saved,
        enabled: false,
        trustedCertificateId: null
      });
      assert.deepStrictEqual(proxyUtils.toStoredProxySettings({ enabled: true, url: 'https://other:3128' }, saved), {
        ...saved,
        url: 'https://other:3128'
      });
    });

    it('should not keep the trusted certificate of a proxy which does not validate against one', () => {
      assert.deepStrictEqual(
        proxyUtils.toStoredProxySettings({ ...httpProxy, certificateValidation: 'trusted', trustedCertificateId: 'ca' }),
        {
          ...httpProxy,
          certificateValidation: 'trusted',
          trustedCertificateId: null
        }
      );
      assert.strictEqual(
        proxyUtils.toStoredProxySettings(httpsProxy({ certificateValidation: 'standard', trustedCertificateId: 'ca' }))
          .trustedCertificateId,
        null
      );
    });
  });

  describe('toProxyTlsTrust', () => {
    it('should validate no certificate of an http:// proxy', () => {
      assert.strictEqual(proxyUtils.toProxyTlsTrust(httpProxy, trustStore), null);
    });

    it('should validate the certificate of an https:// proxy with the standard validation', () => {
      const trust = proxyUtils.toProxyTlsTrust(httpsProxy(), trustStore)!;

      assert.strictEqual(trust.ca, undefined);
      assert.ok(trust.checkServerIdentity);
      assert.strictEqual(trustStore.getTrustedCertificate.mock.calls.length, 0);
    });

    it('should validate the certificate of an https:// proxy against the trusted certificate', () => {
      const trust = proxyUtils.toProxyTlsTrust(
        httpsProxy({ certificateValidation: 'trusted', trustedCertificateId: 'proxy-ca' }),
        trustStore
      )!;

      assert.deepStrictEqual(trust.ca, [trustedCertificate]);
      assert.deepStrictEqual(trustStore.getTrustedCertificate.mock.calls[0].arguments, ['proxy-ca']);
    });

    it('should refuse every certificate until a trusted certificate is selected', () => {
      assert.strictEqual(
        proxyUtils.toProxyTlsTrust(httpsProxy({ certificateValidation: 'trusted' }), trustStore),
        REFUSE_EVERY_CERTIFICATE
      );
    });

    it('should ignore the trusted certificate of an http:// proxy', () => {
      assert.strictEqual(
        proxyUtils.toProxyTlsTrust({ ...httpProxy, certificateValidation: 'trusted', trustedCertificateId: 'proxy-ca' }, trustStore),
        null
      );
      assert.strictEqual(trustStore.getTrustedCertificate.mock.calls.length, 0);
    });
  });

  describe('toReqProxyOptions', () => {
    it('should not use a proxy when it is not enabled', () => {
      assert.strictEqual(proxyUtils.toReqProxyOptions({ enabled: false, url: 'http://proxy' }, trustStore), undefined);
      assert.strictEqual(proxyUtils.toReqProxyOptions(null, trustStore), undefined);
    });

    it('should refuse a proxy without URL, or not an http:// or https:// one', () => {
      assert.throws(() => proxyUtils.toReqProxyOptions({ enabled: true, url: '' }, trustStore), new Error('Proxy URL not specified'));
      assert.throws(
        () => proxyUtils.toReqProxyOptions({ enabled: true, url: 'socks5://proxy:1080' }, trustStore),
        new Error('Proxy URL "socks5://proxy:1080" must start with http:// or https://')
      );
    });

    it('should authenticate on an http:// proxy', () => {
      assert.deepStrictEqual(proxyUtils.toReqProxyOptions(httpProxy, trustStore), {
        url: 'http://proxy:3128',
        auth: { type: 'url', username: 'user', password: 'encrypted password' }
      });
    });

    it('should not authenticate without username', () => {
      assert.deepStrictEqual(proxyUtils.toReqProxyOptions({ enabled: true, url: 'http://proxy:3128' }, trustStore), {
        url: 'http://proxy:3128'
      });
    });

    it('should validate the certificate of an https:// proxy', () => {
      const options = proxyUtils.toReqProxyOptions(
        httpsProxy({ certificateValidation: 'trusted', trustedCertificateId: 'proxy-ca' }),
        trustStore
      )!;

      assert.strictEqual(options.url, 'https://proxy:3128');
      assert.deepStrictEqual(options.tls!.ca, [trustedCertificate]);
    });
  });

  describe('toTlsProbeProxy', () => {
    it('should probe without proxy when it is not enabled or has no URL', () => {
      assert.strictEqual(proxyUtils.toTlsProbeProxy({ enabled: false, url: 'http://proxy' }, trustStore), null);
      assert.strictEqual(proxyUtils.toTlsProbeProxy({ enabled: true, url: null }, trustStore), null);
      assert.strictEqual(proxyUtils.toTlsProbeProxy(undefined, trustStore), null);
    });

    it('should refuse a proxy which is not an http:// or https:// one', () => {
      assert.throws(
        () => proxyUtils.toTlsProbeProxy({ enabled: true, url: 'proxy:3128' }, trustStore),
        new Error('Proxy URL "proxy:3128" must start with http:// or https://')
      );
    });

    it('should probe through the proxy with its decrypted password', () => {
      assert.deepStrictEqual(proxyUtils.toTlsProbeProxy(httpProxy, trustStore), {
        url: 'http://proxy:3128',
        username: 'user',
        password: 'decrypted encrypted password',
        tls: null
      });
      assert.strictEqual(proxyUtils.toTlsProbeProxy({ ...httpProxy, password: null }, trustStore)!.password, null);
    });

    it('should validate the certificate of an https:// proxy', () => {
      const proxy = proxyUtils.toTlsProbeProxy(
        httpsProxy({ certificateValidation: 'trusted', trustedCertificateId: 'proxy-ca' }),
        trustStore
      )!;

      assert.deepStrictEqual(proxy.tls!.ca, [trustedCertificate]);
    });
  });

  describe('createProxyAgent', () => {
    it('should not create an agent when the proxy is not enabled', () => {
      assert.strictEqual(proxyUtils.createProxyAgent({ enabled: false, url: 'http://proxy' }, trustStore), undefined);
    });

    it('should refuse a proxy without URL, or not an http:// or https:// one', () => {
      assert.throws(() => proxyUtils.createProxyAgent({ enabled: true, url: null }, trustStore), new Error('Proxy URL not specified'));
      assert.throws(
        () => proxyUtils.createProxyAgent({ enabled: true, url: 'ftp://proxy' }, trustStore),
        new Error('Proxy URL "ftp://proxy" must start with http:// or https://')
      );
    });

    it('should create an agent forwarding the requests to an http:// server, validating the certificate of an https:// proxy', () => {
      const agent = proxyUtils.createProxyAgent(
        httpsProxy({ username: null, certificateValidation: 'trusted', trustedCertificateId: 'proxy-ca' }),
        trustStore,
        'http'
      )!;

      assert.ok(agent instanceof HttpProxyAgent);
      assert.strictEqual(agent.proxy.href, 'https://proxy:3128/');
      assert.deepStrictEqual((agent as HttpProxyAgent<string>).connectOpts.ca, [trustedCertificate]);
      assert.ok(proxyUtils.createProxyAgent(httpProxy, trustStore, 'https') instanceof HttpsProxyAgent);
    });

    it('should create an agent authenticating on an http:// proxy', () => {
      const agent = proxyUtils.createProxyAgent(httpProxy, trustStore)!;

      assert.strictEqual(agent.proxy.href, 'http://user:decrypted%20encrypted%20password@proxy:3128/');
      assert.strictEqual(agent.connectOpts.ca, undefined);
    });

    it('should create an agent without credentials', () => {
      const agent = proxyUtils.createProxyAgent({ enabled: true, url: 'http://proxy:3128', username: 'user', password: null }, trustStore)!;
      assert.strictEqual(agent.proxy.href, 'http://user@proxy:3128/');

      const anonymous = proxyUtils.createProxyAgent({ enabled: true, url: 'http://proxy:3128' }, trustStore)!;
      assert.strictEqual(anonymous.proxy.href, 'http://proxy:3128/');
    });

    it('should create an agent validating the certificate of an https:// proxy', () => {
      const agent = proxyUtils.createProxyAgent(
        httpsProxy({ username: null, certificateValidation: 'trusted', trustedCertificateId: 'proxy-ca' }),
        trustStore
      )!;

      assert.strictEqual(agent.proxy.href, 'https://proxy:3128/');
      assert.deepStrictEqual(agent.connectOpts.ca, [trustedCertificate]);
      assert.ok(agent.connectOpts.checkServerIdentity);
    });

    it('should create an agent validating the certificate of the https:// server behind the proxy as told', async () => {
      const serverTls = { ca: ['server CA'], checkServerIdentity: () => undefined };
      const connect = mock.method(HttpsProxyAgent.prototype, 'connect', async () => ({}));
      const agent = proxyUtils.createProxyAgent(httpsProxy({ username: null }), trustStore, 'https', serverTls)!;
      assert.ok(agent instanceof proxyUtils.TrustingHttpsProxyAgent);
      // the proxy keeps its own validation
      assert.strictEqual(agent.connectOpts.ca, undefined);

      const request = {} as Parameters<HttpsProxyAgent<string>['connect']>[0];
      await agent.connect(request, { secureEndpoint: true, host: 'storage', port: 443, ca: ['request CA'] });
      await agent.connect(request, { secureEndpoint: false, host: 'storage', port: 80 });
      assert.deepStrictEqual(
        connect.mock.calls.map(call => call.arguments),
        [
          [request, { secureEndpoint: true, host: 'storage', port: 443, ...serverTls }],
          [request, { secureEndpoint: false, host: 'storage', port: 80 }]
        ]
      );
      connect.mock.restore();

      // nothing to validate behind the proxy without TLS options, or for an http:// server
      assert.ok(!(proxyUtils.createProxyAgent(httpProxy, trustStore, 'https', null) instanceof proxyUtils.TrustingHttpsProxyAgent));
      assert.ok(proxyUtils.createProxyAgent(httpProxy, trustStore, 'http', serverTls) instanceof HttpProxyAgent);
    });
  });
});
