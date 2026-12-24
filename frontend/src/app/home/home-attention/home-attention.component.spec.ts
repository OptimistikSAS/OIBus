import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { NorthConnectorLightDTO } from '@oibus/shared/api/north-connector.model';
import { HomeMetrics, SecurityWarningDTO } from '@oibus/shared/internal/engine.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { CertificateService } from '../../services/certificate.service';
import { EngineService } from '../../services/engine.service';
import { provideCurrentUser } from '../../shared/current-user-testing';
import { NotificationService } from '../../shared/notification.service';
import { METRICS_REFRESH_INTERVAL_MS } from '../../shared/polling';
import { HomeAttentionComponent } from './home-attention.component';

const [plantCa, , oldServer, https] = testData.certificates.store;
// the second north is disabled
const [north1, north2] = testData.north.listLight;

class HomeAttentionComponentTester {
  readonly fixture = TestBed.createComponent(HomeAttentionComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly attention = this.root.getByRole('alert');
  readonly title = this.root.getByRole('heading');
  readonly items = this.root.getByCss('li');
  readonly certificates = this.root.getByCss('li.certificate');
  readonly securityWarnings = this.root.getByCss('li.security-warning');
  readonly serverIdentities = this.root.getByCss('li.server-identity');
  readonly northErrors = this.root.getByCss('li.north-errors');
  readonly ignoredToggle = this.root.getByRole('button', { name: /^Ignored security warnings/ });
  readonly ignoredWarnings = this.root.getByCss('li.ignored-warning');

  constructor(norths: Array<NorthConnectorLightDTO> = [], metrics: HomeMetrics | null = null) {
    this.fixture.componentRef.setInput('norths', norths);
    this.fixture.componentRef.setInput('metrics', metrics);
  }
}

describe('HomeAttentionComponent', () => {
  let certificateService: MockObject<CertificateService>;
  let engineService: MockObject<EngineService>;
  let notificationService: MockObject<NotificationService>;

  const metricsWithErrors = (errorSize: number): HomeMetrics => ({
    norths: {
      [north1.id]: { ...testData.north.metrics, currentErrorSize: errorSize },
      [north2.id]: { ...testData.north.metrics, currentErrorSize: errorSize }
    },
    engine: testData.engine.metrics,
    souths: {}
  });

  beforeEach(() => {
    certificateService = createMock(CertificateService);
    engineService = createMock(EngineService);
    certificateService.list.mockReturnValue(of([]));
    engineService.getServerIdentityReviews.mockReturnValue(of([]));
    engineService.getSecurityWarnings.mockReturnValue(of([]));
    notificationService = createMock(NotificationService);
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideCurrentUser(),
        provideRouter([]),
        { provide: CertificateService, useValue: certificateService },
        { provide: EngineService, useValue: engineService },
        { provide: NotificationService, useValue: notificationService }
      ]
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('should show nothing when nothing needs attention', async () => {
    certificateService.list.mockReturnValue(of([https, testData.certificates.list[0]]));
    const tester = new HomeAttentionComponentTester([north1], metricsWithErrors(0));
    await tester.fixture.whenStable();

    await expect.element(tester.attention).not.toBeInTheDocument();
  });

  test('should list the certificates in use expiring or expired, the expired ones first, linking to the store', async () => {
    const expired: CertificateDTO = {
      ...https,
      id: 'expired',
      name: 'Expired HTTPS',
      validity: 'expired',
      expiry: '2026-01-01T00:00:00.000Z'
    };
    certificateService.list.mockReturnValue(
      of([
        plantCa,
        expired,
        // revoked, or unused: not to renew
        { ...oldServer, validity: 'expired' },
        testData.certificates.list[0]
      ])
    );
    const tester = new HomeAttentionComponentTester();

    // an expired certificate already breaks connections
    await expect.element(tester.attention).toHaveClass('alert-danger');
    await expect.element(tester.title).toHaveTextContent('Needs attention (2)');
    await expect.element(tester.certificates).toHaveLength(2);
    await expect.element(tester.certificates.first()).toMatchTextContent('Certificate Expired HTTPS: expired on');
    await expect.element(tester.certificates.first()).toMatchTextContent('still used by OIBus');
    await expect.element(tester.certificates.last()).toMatchTextContent('Certificate Plant CA: expires on');
    await expect.element(tester.certificates.last()).toMatchTextContent('used by OPC UA south, oia.example.com');
    await expect
      .element(tester.certificates.first().getByRole('link'))
      .toHaveAttribute('href', '/certificates?validity=expiring&validity=expired&usage=used&status=active');
  });

  test('should warn when certificates in use only expire soon', async () => {
    certificateService.list.mockReturnValue(of([plantCa]));
    const tester = new HomeAttentionComponentTester();

    await expect.element(tester.attention).toHaveClass('alert-warning');
  });

  test('should list the security warnings the user does not ignore, linking to the settings and the doc', async () => {
    const warnings: Array<SecurityWarningDTO> = [
      { warning: 'web-server-http', certificateId: null, certificateName: null, connector: null, ignored: false },
      {
        warning: 'proxy-server-self-signed',
        certificateId: 'proxy',
        certificateName: 'Proxy certificate',
        connector: null,
        ignored: false
      },
      { warning: 'proxy-server-http', certificateId: null, certificateName: null, connector: null, ignored: true }
    ];
    engineService.getSecurityWarnings.mockReturnValue(of(warnings));
    const tester = new HomeAttentionComponentTester();

    // the web UI stays usable: a warning, not an error
    await expect.element(tester.attention).toHaveClass('alert-warning');
    await expect.element(tester.title).toHaveTextContent('Needs attention (2)');
    await expect.element(tester.securityWarnings).toHaveLength(2);
    const [webServer, proxyServer] = [tester.securityWarnings.first(), tester.securityWarnings.last()];
    await expect
      .element(webServer)
      .toHaveTextContent(
        'Web server: serves HTTP, so passwords, tokens and data cross the network in clear: enable HTTPS, unless a reverse proxy ' +
          'serves OIBus over HTTPS. How to enable itIgnore'
      );
    await expect.element(webServer.getByRole('link', { name: 'Web server' })).toHaveAttribute('href', '/engine');
    const httpHelp = webServer.getByRole('link', { name: 'How to enable it' });
    await expect.element(httpHelp).toHaveAttribute('href', '/documentation/docs/guide/administration/engine-settings#https');
    await expect.element(httpHelp).toHaveAttribute('target', '_blank');
    await expect
      .element(proxyServer)
      .toHaveTextContent(
        "Proxy server: serves HTTPS with the self-signed certificate Proxy certificate, which its clients can't validate unless " +
          'they trust it explicitly: replace it with a certificate issued by a certification authority they trust. How to replace itIgnore'
      );
    await expect
      .element(proxyServer.getByRole('link', { name: 'How to replace it' }))
      .toHaveAttribute('href', '/documentation/docs/guide/administration/engine-settings#proxy-server-https');
  });

  test('should list the credentials sent in clear, linking to where they are set and to the doc', async () => {
    const warnings: Array<SecurityWarningDTO> = [
      { warning: 'oianalytics-http', certificateId: null, certificateName: null, connector: null, ignored: false },
      { warning: 'loki-http', certificateId: null, certificateName: null, connector: null, ignored: false }
    ];
    engineService.getSecurityWarnings.mockReturnValue(of(warnings));
    const tester = new HomeAttentionComponentTester();

    await expect.element(tester.attention).toHaveClass('alert-warning');
    await expect.element(tester.securityWarnings).toHaveLength(2);
    const [oianalytics, loki] = [tester.securityWarnings.first(), tester.securityWarnings.last()];
    await expect
      .element(oianalytics)
      .toHaveTextContent(
        'OIAnalytics registration: uses an http:// host, so the tokens of OIBus, the commands and the data cross the network in ' +
          'clear: register again on an https:// host, unless the network is trusted. How to fix itIgnore'
      );
    await expect
      .element(oianalytics.getByRole('link', { name: 'OIAnalytics registration' }))
      .toHaveAttribute('href', '/engine/oianalytics');
    await expect
      .element(oianalytics.getByRole('link', { name: 'How to fix it' }))
      .toHaveAttribute('href', '/documentation/docs/guide/administration/oianalytics-registration#network-configuration');
    await expect
      .element(loki)
      .toHaveTextContent(
        'Loki log export: the logs are exported on an http:// address with credentials, which cross the network in clear with ' +
          'the logs: use an https:// address, unless the network is trusted. How to fix itIgnore'
      );
    await expect.element(loki.getByRole('link', { name: 'Loki log export' })).toHaveAttribute('href', '/engine');
    await expect
      .element(loki.getByRole('link', { name: 'How to fix it' }))
      .toHaveAttribute('href', '/documentation/docs/guide/administration/engine-settings#loki');
  });

  test('should ignore a security warning, which leaves the list', async () => {
    const [selfSigned] = testData.engine.securityWarnings;
    engineService.getSecurityWarnings.mockReturnValue(of([selfSigned]));
    engineService.ignoreSecurityWarning.mockReturnValue(of(undefined));
    const tester = new HomeAttentionComponentTester();
    await expect.element(tester.securityWarnings).toHaveLength(1);

    engineService.getSecurityWarnings.mockReturnValue(of([{ ...selfSigned, ignored: true }]));
    await tester.securityWarnings.getByRole('button', { name: 'Ignore' }).click();

    expect(engineService.ignoreSecurityWarning).toHaveBeenCalledWith({
      warning: 'web-server-self-signed',
      certificateId: 'web-server-certificate',
      connector: null
    });
    expect(notificationService.success).toHaveBeenCalledWith('security-warnings.ignored');
    await expect.element(tester.attention).not.toBeInTheDocument();
    // still reachable, under the toggle of the ignored warnings
    await expect.element(tester.ignoredToggle).toHaveTextContent('Ignored security warnings (1)');
  });

  test('should list the ignored warnings under a toggle, and show one again in the list', async () => {
    const [selfSigned, ignoredProxy] = testData.engine.securityWarnings;
    engineService.getSecurityWarnings.mockReturnValue(of([selfSigned, ignoredProxy]));
    engineService.restoreSecurityWarning.mockReturnValue(of(undefined));
    const tester = new HomeAttentionComponentTester();

    // only the warning not ignored needs attention
    await expect.element(tester.title).toHaveTextContent('Needs attention (1)');
    await expect.element(tester.ignoredToggle).toHaveAttribute('aria-expanded', 'false');
    await expect.element(tester.ignoredWarnings).not.toBeInTheDocument();

    await tester.ignoredToggle.click();
    await expect.element(tester.ignoredToggle).toHaveAttribute('aria-expanded', 'true');
    await expect.element(tester.ignoredWarnings).toHaveLength(1);
    await expect
      .element(tester.ignoredWarnings.first())
      .toHaveTextContent('Proxy server: serves HTTP, so its clients send their credentials in clear: enable HTTPS. Show again');

    engineService.getSecurityWarnings.mockReturnValue(of([selfSigned, { ...ignoredProxy, ignored: false }]));
    await tester.ignoredWarnings.getByRole('button', { name: 'Show again' }).click();

    expect(engineService.restoreSecurityWarning).toHaveBeenCalledWith({
      warning: 'proxy-server-http',
      certificateId: null,
      connector: null
    });
    expect(notificationService.success).toHaveBeenCalledWith('security-warnings.restored');
    await expect.element(tester.title).toHaveTextContent('Needs attention (2)');
    await expect.element(tester.ignoredToggle).not.toBeInTheDocument();
  });

  test('should list the security warnings of the connectors, linking to their page, and ignore one for its connector', async () => {
    const opcua = (
      warning: SecurityWarningDTO['warning'],
      connector: NonNullable<SecurityWarningDTO['connector']>,
      ignored = false
    ): SecurityWarningDTO => ({ warning, certificateId: null, certificateName: null, connector, ignored });
    const southNone = opcua('opcua-security-none', { type: 'south', id: 'southId', name: 'Plant OPC UA', side: null });
    const historyNone = opcua('opcua-security-none', { type: 'history-query', id: 'historyId', name: 'Backfill', side: 'south' });
    const northDeprecated = opcua('opcua-deprecated-policy', { type: 'north', id: 'northId', name: 'Setpoints', side: null });
    const ignoredHistoryNorth = opcua(
      'opcua-deprecated-policy',
      { type: 'history-query', id: 'historyId', name: 'Backfill', side: 'north' },
      true
    );
    engineService.getSecurityWarnings.mockReturnValue(of([southNone, historyNone, northDeprecated, ignoredHistoryNorth]));
    engineService.ignoreSecurityWarning.mockReturnValue(of(undefined));
    const tester = new HomeAttentionComponentTester();

    // the same warning, once per connector
    await expect.element(tester.securityWarnings).toHaveLength(3);
    const [south, history, north] = [tester.securityWarnings.nth(0), tester.securityWarnings.nth(1), tester.securityWarnings.nth(2)];
    await expect
      .element(south)
      .toHaveTextContent(
        'South Plant OPC UA: uses the OPC UA security mode None: no signature, no encryption, and the server is not authenticated. ' +
          'Select Sign and encrypt if the server supports it. How to secure itIgnore'
      );
    await expect.element(south.getByRole('link', { name: 'South Plant OPC UA' })).toHaveAttribute('href', '/south/southId');
    await expect
      .element(south.getByRole('link', { name: 'How to secure it' }))
      .toHaveAttribute('href', '/documentation/docs/guide/south-connectors/opcua#security-settings');
    await expect
      .element(history.getByRole('link', { name: 'History query Backfill (South)' }))
      .toHaveAttribute('href', '/history-queries/historyId');
    await expect
      .element(north)
      .toHaveTextContent(
        'North Setpoints: uses a deprecated OPC UA security policy (Basic256 or Basic128-RSA15: SHA-1, RSA PKCS#1 v1.5): select ' +
          'Basic256-SHA256 or a more recent one if the server supports it. How to secure itIgnore'
      );
    await expect.element(north.getByRole('link', { name: 'North Setpoints' })).toHaveAttribute('href', '/north/northId');

    await tester.ignoredToggle.click();
    await expect
      .element(tester.ignoredWarnings.first())
      .toHaveTextContent(
        'History query Backfill (North): uses a deprecated OPC UA security policy (Basic256 or Basic128-RSA15: SHA-1, RSA ' +
          'PKCS#1 v1.5): select Basic256-SHA256 or a more recent one if the server supports it. Show again'
      );

    await history.getByRole('button', { name: 'Ignore' }).click();
    expect(engineService.ignoreSecurityWarning).toHaveBeenCalledWith({
      warning: 'opcua-security-none',
      certificateId: null,
      connector: { type: 'history-query', id: 'historyId', side: 'south' }
    });
  });

  test('should list the OPC UA connectors in a Sign mode without certificate, linking to the doc to select one', async () => {
    engineService.getSecurityWarnings.mockReturnValue(
      of([
        {
          warning: 'opcua-certificate-missing',
          certificateId: null,
          certificateName: null,
          connector: { type: 'north', id: 'northId', name: 'Setpoints', side: null },
          ignored: false
        }
      ])
    );
    const tester = new HomeAttentionComponentTester();

    await expect
      .element(tester.securityWarnings)
      .toHaveTextContent(
        'North Setpoints: uses the OPC UA security mode Sign or Sign and encrypt without a certificate selected, so it presents ' +
          'one generated at each start of OIBus: the server refuses OIBus after each restart until it trusts the new one. Select ' +
          'a certificate of the certificate store in its Certificate setting, and have the server trust it. How to select itIgnore'
      );
    await expect.element(tester.securityWarnings.getByRole('link', { name: 'North Setpoints' })).toHaveAttribute('href', '/north/northId');
    await expect
      .element(tester.securityWarnings.getByRole('link', { name: 'How to select it' }))
      .toHaveAttribute('href', '/documentation/docs/guide/south-connectors/opcua#communication-certificate');
  });

  test('should list the OPC UA connectors authenticating the user with a certificate they do not select', async () => {
    engineService.getSecurityWarnings.mockReturnValue(
      of([
        {
          warning: 'opcua-user-certificate-missing',
          certificateId: null,
          certificateName: null,
          connector: { type: 'south', id: 'southId', name: 'Plant', side: null },
          ignored: false
        }
      ])
    );
    const tester = new HomeAttentionComponentTester();

    await expect
      .element(tester.securityWarnings)
      .toHaveTextContent(
        'South Plant: authenticates the user with a certificate but selects none in the certificate store, so it cannot connect: ' +
          'select the certificate identifying the user in its User certificate setting. How to select itIgnore'
      );
    await expect.element(tester.securityWarnings.getByRole('link', { name: 'South Plant' })).toHaveAttribute('href', '/south/southId');
    await expect
      .element(tester.securityWarnings.getByRole('link', { name: 'How to select it' }))
      .toHaveAttribute('href', '/documentation/docs/guide/south-connectors/opcua#authentication-certificate');
  });

  test('should list the connectors sending their credentials without TLS', async () => {
    engineService.getSecurityWarnings.mockReturnValue(
      of([
        {
          warning: 'clear-text-credentials',
          certificateId: null,
          certificateName: null,
          connector: { type: 'north', id: 'northId', name: 'Broker', side: null },
          ignored: false
        }
      ])
    );
    const tester = new HomeAttentionComponentTester();

    await expect
      .element(tester.securityWarnings)
      .toHaveTextContent(
        'North Broker: sends its credentials without TLS, so they cross the network in clear: use a URL with TLS (https://, ' +
          'mqtts://, wss://), FTPS in an FTP connector, or tls=true in a MongoDB connection string, unless the network is trusted. How to fix itIgnore'
      );
    await expect.element(tester.securityWarnings.getByRole('link', { name: 'North Broker' })).toHaveAttribute('href', '/north/northId');
    await expect
      .element(tester.securityWarnings.getByRole('link', { name: 'How to fix it' }))
      .toHaveAttribute('href', '/documentation/docs/guide/security/overview#credentials-sent-in-clear');
  });

  test('should list the connectors whose connection string weakens TLS', async () => {
    engineService.getSecurityWarnings.mockReturnValue(
      of([
        {
          warning: 'connection-string-weakens-tls',
          certificateId: null,
          certificateName: null,
          connector: { type: 'south', id: 'southId', name: 'Historian', side: null },
          ignored: false
        }
      ])
    );
    const tester = new HomeAttentionComponentTester();

    await expect
      .element(tester.securityWarnings)
      .toHaveTextContent(
        'South Historian: its connection string turns off the validation of the certificate of the server, or the encryption: ' +
          'remove the options doing it and trust the certificate of the server on the host of OIBus, unless the network is ' +
          'trusted. How to fix itIgnore'
      );
    await expect.element(tester.securityWarnings.getByRole('link', { name: 'South Historian' })).toHaveAttribute('href', '/south/southId');
    await expect
      .element(tester.securityWarnings.getByRole('link', { name: 'How to fix it' }))
      .toHaveAttribute('href', '/documentation/docs/guide/security/overview#connection-strings-weakening-tls');
  });

  test('should still list what needs attention when the security warnings cannot be read', async () => {
    engineService.getSecurityWarnings.mockReturnValue(throwError(() => new Error('Internal Server Error')));
    certificateService.list.mockReturnValue(of([plantCa]));
    const tester = new HomeAttentionComponentTester();

    await expect.element(tester.certificates).toHaveLength(1);
    await expect.element(tester.securityWarnings).not.toBeInTheDocument();
  });

  test('should list the servers refused, linking to the page where to review their identity', async () => {
    engineService.getServerIdentityReviews.mockReturnValue(of(testData.serverTrust.reviews));
    const tester = new HomeAttentionComponentTester();

    const items = tester.serverIdentities;
    await expect.element(items).toHaveLength(5);
    await expect.element(items.nth(0)).toMatchTextContent('South South 1: refuses to connect: its server presents an identity');
    await expect.element(items.nth(1)).toMatchTextContent('North North 1: refuses to connect: the identity of its server changed');
    await expect.element(items.nth(2)).toMatchTextContent('History query History 1 (South):');
    await expect.element(items.nth(3)).toMatchTextContent('History query History 1 (North):');
    await expect.element(items.nth(4)).toMatchTextContent('Registration with OIAnalytics:');
    expect(
      tester.attention
        .getByRole('link')
        .elements()
        .map(link => link.getAttribute('href'))
    ).toEqual(['/south/southId1', '/north/northId1', '/history-queries/historyId1', '/history-queries/historyId1', '/engine/oianalytics']);
  });

  test('should poll the servers refused', async () => {
    vi.useFakeTimers();
    engineService.getServerIdentityReviews.mockReturnValueOnce(of([]));
    engineService.getServerIdentityReviews.mockReturnValue(of(testData.serverTrust.reviews));
    const tester = new HomeAttentionComponentTester();

    await vi.advanceTimersByTimeAsync(0);
    await expect.element(tester.attention).not.toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(METRICS_REFRESH_INTERVAL_MS);

    await expect.element(tester.serverIdentities).toHaveLength(5);
    tester.fixture.destroy();
  });

  test('should list the enabled norths with data in error, linking to their cache', async () => {
    const tester = new HomeAttentionComponentTester([north1, north2], metricsWithErrors(2048));

    await expect.element(tester.attention).toHaveClass('alert-warning');
    await expect.element(tester.northErrors).toHaveLength(1);
    await expect
      .element(tester.northErrors)
      .toHaveTextContent('North North 1: 2.0 kB of data in error: retry it or remove it from the cache');
    await expect.element(tester.northErrors.getByRole('link')).toHaveAttribute('href', '/north/northId1/cache');
  });

  test('should count everything that needs attention', async () => {
    certificateService.list.mockReturnValue(of([plantCa]));
    engineService.getServerIdentityReviews.mockReturnValue(of([testData.serverTrust.reviews[0]]));
    engineService.getSecurityWarnings.mockReturnValue(of(testData.engine.securityWarnings));
    const tester = new HomeAttentionComponentTester([north1], metricsWithErrors(10));

    await expect.element(tester.items).toHaveLength(4);
    await expect.element(tester.title).toHaveTextContent('Needs attention (4)');
  });
});
