import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { NorthConnectorLightDTO } from '@oibus/shared/api/north-connector.model';
import { HomeMetrics } from '@oibus/shared/internal/engine.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { CertificateService } from '../../services/certificate.service';
import { EngineService } from '../../services/engine.service';
import { provideCurrentUser } from '../../shared/current-user-testing';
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
  readonly webServerCertificate = this.root.getByCss('li.web-server-certificate');
  readonly serverIdentities = this.root.getByCss('li.server-identity');
  readonly northErrors = this.root.getByCss('li.north-errors');

  constructor(norths: Array<NorthConnectorLightDTO> = [], metrics: HomeMetrics | null = null) {
    this.fixture.componentRef.setInput('norths', norths);
    this.fixture.componentRef.setInput('metrics', metrics);
  }
}

describe('HomeAttentionComponent', () => {
  let certificateService: MockObject<CertificateService>;
  let engineService: MockObject<EngineService>;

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
    engineService.getWebServerCertificate.mockReturnValue(
      of({ ...testData.engine.selfSignedWebServerCertificate, selfSigned: false, certificateName: 'HTTPS' })
    );
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideCurrentUser(),
        provideRouter([]),
        { provide: CertificateService, useValue: certificateService },
        { provide: EngineService, useValue: engineService }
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

  test('should warn while the web server serves HTTPS with a self-signed certificate, linking to its settings and the doc', async () => {
    engineService.getWebServerCertificate.mockReturnValue(of(testData.engine.selfSignedWebServerCertificate));
    const tester = new HomeAttentionComponentTester();

    // the web UI stays usable: a warning, not an error
    await expect.element(tester.attention).toHaveClass('alert-warning');
    await expect.element(tester.title).toHaveTextContent('Needs attention (1)');
    await expect
      .element(tester.webServerCertificate)
      .toHaveTextContent(
        'Web server: serves HTTPS with the self-signed certificate OIBus web server, which browsers warn about: replace it with a ' +
          'certificate issued by a certification authority they trust. How to replace it'
      );
    await expect.element(tester.webServerCertificate.getByRole('link', { name: 'Web server' })).toHaveAttribute('href', '/engine');
    const help = tester.webServerCertificate.getByRole('link', { name: 'How to replace it' });
    await expect
      .element(help)
      .toHaveAttribute('href', '/documentation/docs/guide/engine/engine-settings#replacing-the-self-signed-certificate');
    await expect.element(help).toHaveAttribute('target', '_blank');
  });

  test('should still list what needs attention when the certificate of the web server cannot be read', async () => {
    engineService.getWebServerCertificate.mockReturnValue(throwError(() => new Error('Internal Server Error')));
    certificateService.list.mockReturnValue(of([plantCa]));
    const tester = new HomeAttentionComponentTester();

    await expect.element(tester.certificates).toHaveLength(1);
    await expect.element(tester.webServerCertificate).not.toBeInTheDocument();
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
    engineService.getWebServerCertificate.mockReturnValue(of(testData.engine.selfSignedWebServerCertificate));
    const tester = new HomeAttentionComponentTester([north1], metricsWithErrors(10));

    await expect.element(tester.items).toHaveLength(4);
    await expect.element(tester.title).toHaveTextContent('Needs attention (4)');
  });
});
