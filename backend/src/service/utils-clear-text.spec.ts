import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { isClearTextUrl } from '../../shared/model/domain/engine.model';

import testData from '../tests/utils/test-data';
import { sendsLokiCredentialsInClear, talksToOIAnalyticsInClear } from './utils-clear-text';

describe('Clear text utils', () => {
  it('should tell the URLs which connect without TLS, whatever the case of their scheme', () => {
    for (const url of ['http://host', 'HTTP://host:80/path', ' ws://host', 'mqtt://broker:1883', 'tcp://broker']) {
      assert.strictEqual(isClearTextUrl(url), true, url);
    }
    for (const url of ['https://host', 'wss://host', 'mqtts://broker', 'tls://broker', 'host', 'http:host', '', null, undefined]) {
      assert.strictEqual(isClearTextUrl(url), false, String(url));
    }
  });

  it('should tell whether OIBus talks to OIAnalytics in clear, once it registers', () => {
    assert.strictEqual(talksToOIAnalyticsInClear(null), false);
    assert.strictEqual(talksToOIAnalyticsInClear({ status: 'NOT_REGISTERED', host: 'http://oianalytics' }), false);
    assert.strictEqual(talksToOIAnalyticsInClear({ status: 'PENDING', host: 'http://oianalytics' }), true);
    assert.strictEqual(talksToOIAnalyticsInClear({ status: 'REGISTERED', host: 'http://oianalytics' }), true);
    assert.strictEqual(talksToOIAnalyticsInClear({ status: 'REGISTERED', host: 'https://oianalytics' }), false);
  });

  it('should tell whether the logs are exported to Loki with credentials in clear', () => {
    const loki = { ...testData.engine.settings.logger.loki, address: 'http://loki:3100', username: 'user', password: '' };

    assert.strictEqual(sendsLokiCredentialsInClear(loki), true);
    assert.strictEqual(sendsLokiCredentialsInClear({ ...loki, username: '', password: 'encrypted' }), true);
    assert.strictEqual(sendsLokiCredentialsInClear({ ...loki, username: '' }), false);
    assert.strictEqual(sendsLokiCredentialsInClear({ ...loki, level: 'silent' }), false);
    assert.strictEqual(sendsLokiCredentialsInClear({ ...loki, address: 'https://loki:3100' }), false);
    assert.strictEqual(sendsLokiCredentialsInClear({ ...loki, address: '' }), false);
  });
});
