import { HttpErrorResponse } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting, TestRequest } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom, Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { EngineSettingsDTO } from '@oibus/shared/api/engine.model';
import { HomeMetrics } from '@oibus/shared/internal/engine.model';

import { buildEngineSettings } from '../../test/builders';
import { expectHttp } from '../../test/http-testing';
import testData from '../../test/test-data';
import { SHOULD_IGNORE_ERROR_PREDICATE } from '../shared/error-interceptor.service';
import { CertificateService } from './certificate.service';
import { EngineService } from './engine.service';

interface HttpCase {
  name: string;
  call: (service: EngineService) => Observable<unknown>;
  method: string;
  url: string;
  body: unknown;
  response: unknown;
}

/** Background requests must not notify every failure, only an expired session */
function expectErrorsIgnoredUnlessUnauthorized(request: TestRequest) {
  const shouldIgnore = request.request.context.get(SHOULD_IGNORE_ERROR_PREDICATE);
  expect(shouldIgnore(new HttpErrorResponse({ status: 500 }))).toBe(true);
  expect(shouldIgnore(new HttpErrorResponse({ status: 0 }))).toBe(true);
  expect(shouldIgnore(new HttpErrorResponse({ status: 401 }))).toBe(false);
}

const engineCommand = testData.engine.command;
const engineSettings: EngineSettingsDTO = {
  id: 'engineId1',
  createdBy: { id: 'userId1', friendlyName: 'User 1' },
  updatedBy: { id: 'userId1', friendlyName: 'User 1' },
  createdAt: testData.constants.dates.DATE_1,
  updatedAt: testData.constants.dates.DATE_2,
  version: '3.4.9',
  launcherVersion: '3.4.9',
  auditRetentionDuration: null,
  metricsRetentionDuration: null,
  general: { ...engineCommand.general, standardCertificateAuthorities: 'bundled' },
  webServer: {
    ...engineCommand.webServer,
    https: buildEngineSettings().webServer.https,
    strictTransportSecurity: false,
    allowedAddresses: [],
    contentEndpoint: { enabled: false, allowedAddresses: [], maxFileSize: 1024, maxContentSize: 20 }
  },
  transformation: buildEngineSettings().transformation,
  proxyServer: {
    enabled: true,
    port: 9000,
    https: { enabled: false, certificateId: null },
    forward: { enabled: false, url: null, certificateValidation: 'standard', trustedCertificateId: null, username: null, password: null },
    username: null,
    password: null,
    allowedAddresses: [],
    allowedDestinations: []
  },
  logger: {
    console: { level: 'silent' },
    file: { level: 'info', maxFileSize: 50, numberOfFiles: 5 },
    database: { level: 'info', retention: { error: 90, info: 30, debug: 7, trace: 1 } },
    loki: {
      level: 'silent',
      interval: 60,
      address: '',
      certificateValidation: 'standard',
      trustedCertificateId: null,
      username: '',
      password: ''
    },
    oia: { level: 'silent', interval: 10 },
    syslog: {
      level: 'silent',
      host: '',
      port: 514,
      protocol: 'udp4',
      certificateValidation: 'standard',
      trustedCertificateId: null,
      clientCertificateId: null
    }
  }
};
const homeMetrics: HomeMetrics = {
  norths: { northId1: testData.north.metrics },
  engine: testData.engine.metrics,
  souths: { southId1: testData.south.metrics }
};

describe('EngineService', () => {
  let http: HttpTestingController;
  let service: EngineService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClientTesting()]
    });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(EngineService);
  });

  afterEach(() => http.verify());

  const registrationCommand = testData.oIAnalytics.registration.command;

  test('should load the certificates again once OIAnalytics is trusted, adding its certificate to the store', async () => {
    const refreshList = vi.spyOn(TestBed.inject(CertificateService), 'refreshList').mockImplementation(() => undefined);
    const trusting = { ...registrationCommand, serverTrust: { identity: testData.serverTrust.identities.x509 } };

    await expectHttp(http, service.register(registrationCommand), { method: 'POST', url: '/api/oianalytics/register' }, { response: null });
    expect(refreshList).not.toHaveBeenCalled();

    await expectHttp(http, service.register(trusting), { method: 'POST', url: '/api/oianalytics/register' }, { response: null });
    await expectHttp(
      http,
      service.editRegistrationSettings(trusting),
      { method: 'PUT', url: '/api/oianalytics/registration' },
      { response: null }
    );
    await expectHttp(
      http,
      service.trustRegistrationServerIdentity('AB:CD'),
      { method: 'POST', url: '/internal/api/oianalytics/registration/server-trust' },
      { response: null }
    );
    expect(refreshList).toHaveBeenCalledTimes(3);
  });

  test('should load the certificates again once the upstream proxy is trusted, adding its certificate to the store', async () => {
    const refreshList = vi.spyOn(TestBed.inject(CertificateService), 'refreshList').mockImplementation(() => undefined);
    const proxyCommand = testData.engine.proxyCommand;

    await expectHttp(http, service.updateEngineProxy(proxyCommand), { method: 'PUT', url: '/api/engine/proxy' }, { response: null });
    expect(refreshList).not.toHaveBeenCalled();

    const trusting = {
      ...proxyCommand,
      forward: { ...proxyCommand.forward!, serverTrust: { identity: testData.serverTrust.identities.x509 } }
    };
    await expectHttp(http, service.updateEngineProxy(trusting), { method: 'PUT', url: '/api/engine/proxy' }, { response: null });
    expect(refreshList).toHaveBeenCalledTimes(1);
  });

  test.each<HttpCase>([
    {
      name: 'get the engine settings',
      call: s => s.getEngineSettings(),
      method: 'GET',
      url: '/api/engine',
      body: null,
      response: engineSettings
    },
    {
      name: 'update the engine settings',
      call: s => s.updateEngineSettings(engineCommand),
      method: 'PUT',
      url: '/api/engine',
      body: engineCommand,
      response: { needsRedirect: false, newPort: null }
    },
    {
      name: 'update the engine name',
      call: s => s.updateEngineGeneral(testData.engine.generalCommand),
      method: 'PUT',
      url: '/api/engine/general',
      body: testData.engine.generalCommand,
      response: null
    },
    {
      name: 'update the engine web server settings and return the redirect info',
      call: s => s.updateEngineWebServer(testData.engine.webServerCommand),
      method: 'PUT',
      url: '/api/engine/web-server',
      body: testData.engine.webServerCommand,
      response: { needsRedirect: true, newPort: 3333 }
    },
    {
      name: 'update the engine proxy settings',
      call: s => s.updateEngineProxy(testData.engine.proxyCommand),
      method: 'PUT',
      url: '/api/engine/proxy',
      body: testData.engine.proxyCommand,
      response: null
    },
    {
      name: 'test the connection to the upstream proxy',
      call: s => s.testUpstreamProxy(testData.engine.proxyCommand),
      method: 'POST',
      url: '/internal/api/engine/proxy/test-upstream?withServerIdentity=true',
      body: testData.engine.proxyCommand,
      response: { items: [] }
    },
    {
      name: 'update the engine transformation settings',
      call: s => s.updateEngineTransformation(testData.engine.transformationCommand),
      method: 'PUT',
      url: '/api/engine/transformation',
      body: testData.engine.transformationCommand,
      response: null
    },
    {
      name: 'test the export to Loki',
      call: s => s.testLoki(testData.engine.loggerCommand),
      method: 'POST',
      url: '/internal/api/engine/logger/test-loki?withServerIdentity=true',
      body: testData.engine.loggerCommand,
      response: { items: [] }
    },
    {
      name: 'test the export to syslog',
      call: s => s.testSyslog(testData.engine.loggerCommand),
      method: 'POST',
      url: '/internal/api/engine/logger/test-syslog?withServerIdentity=true',
      body: testData.engine.loggerCommand,
      response: { items: [] }
    },
    {
      name: 'update the engine logger settings',
      call: s => s.updateEngineLogger(testData.engine.loggerCommand),
      method: 'PUT',
      url: '/api/engine/logger',
      body: testData.engine.loggerCommand,
      response: null
    },
    {
      name: 'reset the engine metrics',
      call: s => s.resetEngineMetrics(),
      method: 'POST',
      url: '/internal/api/engine/metrics/reset',
      body: null,
      response: null
    },
    { name: 'restart the engine', call: s => s.restart(), method: 'POST', url: '/api/engine/restart', body: null, response: null },
    {
      name: 'ignore a security warning',
      call: s => s.ignoreSecurityWarning({ warning: 'web-server-http', certificateId: null }),
      method: 'POST',
      url: '/internal/api/engine/security-warnings/ignore',
      body: { warning: 'web-server-http', certificateId: null },
      response: null
    },
    {
      name: 'show a security warning again',
      call: s => s.restoreSecurityWarning({ warning: 'web-server-self-signed', certificateId: 'certificateId' }),
      method: 'POST',
      url: '/internal/api/engine/security-warnings/restore',
      body: { warning: 'web-server-self-signed', certificateId: 'certificateId' },
      response: null
    },
    {
      name: 'dump the memory',
      call: s => s.dumpMemory(),
      method: 'POST',
      url: '/internal/api/engine/memory-dump',
      body: null,
      response: { filename: 'oibus-memory-dump.heapsnapshot' }
    },
    {
      name: 'get the data flow',
      call: s => s.getDataFlow(),
      method: 'GET',
      url: '/internal/api/engine/data-flow',
      body: null,
      response: testData.engine.dataFlow
    },
    {
      name: 'fetch the info',
      call: s => s.fetchInfo(),
      method: 'GET',
      url: '/api/engine/info',
      body: null,
      response: testData.engine.oIBusInfo
    },
    {
      name: 'get the registration settings',
      call: s => s.getRegistrationSettings(),
      method: 'GET',
      url: '/api/oianalytics/registration',
      body: null,
      response: testData.oIAnalytics.registration.completed
    },
    {
      name: 'register',
      call: s => s.register(registrationCommand),
      method: 'POST',
      url: '/api/oianalytics/register',
      body: registrationCommand,
      response: null
    },
    {
      name: 'edit the registration settings',
      call: s => s.editRegistrationSettings(registrationCommand),
      method: 'PUT',
      url: '/api/oianalytics/registration',
      body: registrationCommand,
      response: null
    },
    {
      name: 'test the OIAnalytics connection',
      call: s => s.testOIAnalyticsConnection(registrationCommand),
      method: 'POST',
      url: '/internal/api/oianalytics/registration/test-connection?withServerIdentity=true',
      body: registrationCommand,
      response: { items: [] }
    },
    {
      name: 'get the trust of the registration in the identity of OIAnalytics',
      call: s => s.getRegistrationServerTrust(),
      method: 'GET',
      url: '/internal/api/oianalytics/registration/server-trust',
      body: null,
      response: testData.serverTrust.states.none
    },
    {
      name: 'trust the identity of OIAnalytics',
      call: s => s.trustRegistrationServerIdentity('AB:CD'),
      method: 'POST',
      url: '/internal/api/oianalytics/registration/server-trust',
      body: { fingerprint: 'AB:CD' },
      response: null
    },
    {
      name: 'unregister',
      call: s => s.unregister(),
      method: 'POST',
      url: '/api/oianalytics/unregister',
      body: null,
      response: null
    }
  ])('should $name', async ({ call, method, url, body, response }) => {
    const result = await expectHttp(http, call(service), { method, url }, { body, response });

    expect(result).toEqual(response);
  });

  test('should get the info once and share it between subscribers', async () => {
    const info = await expectHttp(
      http,
      service.getInfo(),
      { method: 'GET', url: '/api/engine/info' },
      { response: testData.engine.oIBusInfo }
    );
    expect(info).toEqual(testData.engine.oIBusInfo);

    // no new request: http.verify() fails if one is made
    await expect(firstValueFrom(service.getInfo())).resolves.toEqual(testData.engine.oIBusInfo);
  });

  test('should fetch fresh info each time', async () => {
    await expectHttp(http, service.fetchInfo(), { method: 'GET', url: '/api/engine/info' }, { response: testData.engine.oIBusInfo });
    await expectHttp(http, service.fetchInfo(), { method: 'GET', url: '/api/engine/info' }, { response: testData.engine.oIBusInfo });
  });

  test.each<Omit<HttpCase, 'method' | 'body'>>([
    { name: 'engine metrics', call: s => s.getEngineMetrics(), url: '/api/engine/metrics', response: testData.engine.metrics },
    { name: 'home metrics', call: s => s.getHomeMetrics(), url: '/internal/api/engine/home-metrics', response: homeMetrics },
    {
      name: 'server identities to review',
      call: s => s.getServerIdentityReviews(),
      url: '/internal/api/engine/server-identity-reviews',
      response: testData.serverTrust.reviews
    },
    {
      name: 'security warnings',
      call: s => s.getSecurityWarnings(),
      url: '/internal/api/engine/security-warnings',
      response: testData.engine.securityWarnings
    },
    {
      name: 'certification authorities of the standard validation',
      call: s => s.getCertificateAuthorities(),
      url: '/internal/api/engine/certificate-authorities',
      response: {
        standardCertificateAuthorities: 'bundled-and-system',
        bundled: 118,
        extra: 0,
        system: 12,
        systemNotBundled: 2,
        systemStore: 'macos',
        systemLocations: [],
        revoked: 0,
        error: null
      }
    }
  ])('should get the $name and only notify an expired session', async ({ call, url, response }) => {
    const result = firstValueFrom(call(service));

    const request = http.expectOne({ method: 'GET', url });
    expectErrorsIgnoredUnlessUnauthorized(request);
    request.flush(response as object);

    await expect(result).resolves.toEqual(response);
  });
});
