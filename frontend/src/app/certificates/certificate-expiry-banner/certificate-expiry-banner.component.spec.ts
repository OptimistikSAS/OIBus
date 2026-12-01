import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { of } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { CertificateService } from '../../services/certificate.service';
import { provideCurrentUser } from '../../shared/current-user-testing';
import { CertificateExpiryBannerComponent } from './certificate-expiry-banner.component';

const [plantCa, , oldServer, https] = testData.certificates.store;

class CertificateExpiryBannerComponentTester {
  readonly fixture = TestBed.createComponent(CertificateExpiryBannerComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly banner = this.root.getByRole('alert');
  readonly certificates = this.root.getByCss('li');
  readonly storeLink = this.root.getByRole('link', { name: 'Open the certificate store' });
}

describe('CertificateExpiryBannerComponent', () => {
  let certificateService: MockObject<CertificateService>;

  beforeEach(() => {
    certificateService = createMock(CertificateService);
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideCurrentUser(),
        provideRouter([]),
        { provide: CertificateService, useValue: certificateService }
      ]
    });
  });

  test('should list the certificates in use expiring or expired, the expired ones first', async () => {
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
    const tester = new CertificateExpiryBannerComponentTester();

    await expect.element(tester.banner).toHaveClass('alert-danger');
    await expect.element(tester.certificates).toHaveLength(2);
    await expect.element(tester.certificates.first()).toMatchTextContent('Expired HTTPS: expired on');
    await expect.element(tester.certificates.first()).toMatchTextContent('still used by OIBus');
    await expect.element(tester.certificates.last()).toMatchTextContent('Plant CA: expires on');
    await expect.element(tester.certificates.last()).toMatchTextContent('used by OPC UA south, oia.example.com');
    await expect
      .element(tester.storeLink)
      .toHaveAttribute('href', '/certificates?validity=expiring&validity=expired&usage=used&status=active');
  });

  test('should warn when certificates in use only expire soon', async () => {
    certificateService.list.mockReturnValue(of([plantCa]));
    const tester = new CertificateExpiryBannerComponentTester();

    await expect.element(tester.banner).toHaveClass('alert-warning');
  });

  test('should show nothing when no certificate in use is to renew', async () => {
    certificateService.list.mockReturnValue(of([https, testData.certificates.list[0]]));
    const tester = new CertificateExpiryBannerComponentTester();
    await tester.fixture.whenStable();

    await expect.element(tester.banner).not.toBeInTheDocument();
  });
});
