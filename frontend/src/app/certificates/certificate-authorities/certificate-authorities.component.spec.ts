import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { of } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { CertificateAuthorityDTO } from '@oibus/shared/api/certificate.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { CertificateService } from '../../services/certificate.service';
import { ConfirmationService } from '../../shared/confirmation.service';
import { MockModalService, provideModalTesting } from '../../shared/mock-modal.service.testing';
import { NotificationService } from '../../shared/notification.service';
import { RevokeCertificateModalComponent } from '../revoke-certificate-modal/revoke-certificate-modal.component';
import { CertificateAuthoritiesComponent } from './certificate-authorities.component';

const [globalRoot, plantRoot, revokedRoot] = testData.certificates.authorities;

@Component({
  template: '<oi-certificate-authorities [authorities]="authorities()" />',
  imports: [CertificateAuthoritiesComponent]
})
class TestComponent {
  readonly authorities = signal<Array<CertificateAuthorityDTO> | null>(testData.certificates.authorities);
}

class CertificateAuthoritiesComponentTester {
  readonly fixture = TestBed.createComponent(TestComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly toggle = this.root.getByRole('button', { name: /Certification authorities of/ });
  readonly rows = this.root.getByCss('.authority-row');
  readonly names = this.root.getByCss('.authority-row .authority-name');
  readonly search = this.root.getByLabelText('Search by subject or fingerprint');

  row(authority: CertificateAuthorityDTO) {
    return this.root.getByTestId(`authority-${authority.fingerprint}`);
  }

  async expand() {
    await this.toggle.click();
    await expect.element(this.rows.first()).toBeInTheDocument();
  }
}

describe('CertificateAuthoritiesComponent', () => {
  let certificateService: MockObject<CertificateService>;
  let confirmationService: MockObject<ConfirmationService>;
  let notificationService: MockObject<NotificationService>;
  let modalService: MockModalService<RevokeCertificateModalComponent>;

  beforeEach(() => {
    certificateService = createMock(CertificateService);
    confirmationService = createMock(ConfirmationService);
    notificationService = createMock(NotificationService);
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideModalTesting(),
        { provide: CertificateService, useValue: certificateService },
        { provide: ConfirmationService, useValue: confirmationService },
        { provide: NotificationService, useValue: notificationService }
      ]
    });
    modalService = TestBed.inject(MockModalService);
  });

  test('should be collapsed at first, then list them once each, with their sources, status and the servers reached', async () => {
    const tester = new CertificateAuthoritiesComponentTester();

    await expect.element(tester.toggle).toHaveAttribute('aria-expanded', 'false');
    await expect.element(tester.rows).toHaveLength(0);

    await tester.expand();

    await expect.element(tester.toggle).toHaveAttribute('aria-expanded', 'true');
    expect(tester.names.elements().map(element => element.textContent!.trim())).toEqual(['Global Root', 'Plant Root', 'Revoked System CA']);
    await expect.element(tester.row(globalRoot)).toMatchTextContent('CN=Global Root, O=Global Trust');
    // bundled with Node.js and trusted by the operating system: one line
    expect(
      tester
        .row(globalRoot)
        .getByCss('.authority-source')
        .elements()
        .map(element => element.textContent!.trim())
    ).toEqual(['Node.js', 'OS']);
    await expect.element(tester.row(globalRoot)).toMatchTextContent('01:01');
    await expect.element(tester.row(globalRoot)).toMatchTextContent('Trusted');
    await expect.element(tester.row(globalRoot)).toMatchTextContent('instance.oianalytics.fr');
    await expect.element(tester.row(plantRoot).getByCss('.authority-source')).toHaveTextContent('OS');
    await expect.element(tester.row(plantRoot)).toMatchTextContent('Not trusted');
    await expect.element(tester.row(revokedRoot)).toMatchTextContent('Revoked');
    await expect.element(tester.row(revokedRoot)).toHaveClass('revoked-row');

    await tester.toggle.click();
    await expect.element(tester.rows).toHaveLength(0);
  });

  test('should search them by subject or fingerprint', async () => {
    const tester = new CertificateAuthoritiesComponentTester();
    await tester.expand();

    await tester.search.fill('plant');
    await expect.element(tester.rows).toHaveLength(1);
    await tester.search.fill('03:03');
    await expect.element(tester.row(revokedRoot)).toBeInTheDocument();
    await tester.search.fill('unknown');
    await expect.element(tester.root.getByText('No certification authority matches the search')).toBeVisible();
  });

  test('should tell when there is none', async () => {
    const tester = new CertificateAuthoritiesComponentTester();
    tester.fixture.componentInstance.authorities.set([]);

    await tester.toggle.click();

    await expect
      .element(tester.root.getByText('No certification authority of Node.js or of the operating system could be read'))
      .toBeVisible();
  });

  test('should not count them while they are loaded', async () => {
    const tester = new CertificateAuthoritiesComponentTester();
    tester.fixture.componentInstance.authorities.set(null);

    // no count yet
    await expect.element(tester.toggle).toHaveTextContent('Certification authorities of Node.js and of the operating system');
  });

  test('should revoke one in OIBus', async () => {
    const revoke = createMock(RevokeCertificateModalComponent);
    modalService.mockClosedModal(revoke);
    const tester = new CertificateAuthoritiesComponentTester();
    await tester.expand();

    await tester.row(plantRoot).getByRole('button', { name: 'Revoke Plant Root' }).click();

    expect(revoke.prepareAuthority).toHaveBeenCalledWith(plantRoot);
    expect(notificationService.success).toHaveBeenCalledWith('engine.certificate.revoked', { name: 'Plant Root' });
  });

  test('should reinstate a revoked one after confirmation, removing the entry revoking it', async () => {
    confirmationService.confirm.mockReturnValue(of(undefined));
    certificateService.reinstate.mockReturnValue(of(undefined));
    const tester = new CertificateAuthoritiesComponentTester();
    await tester.expand();

    await tester.row(revokedRoot).getByRole('button', { name: 'Reinstate Revoked System CA' }).click();

    expect(confirmationService.confirm).toHaveBeenCalledWith({
      titleKey: 'engine.certificate.reinstate.title',
      messageKey: 'engine.certificate.authorities.reinstate-message',
      yesKey: 'engine.certificate.reinstate.button',
      interpolateParams: { name: 'Revoked System CA' }
    });
    expect(certificateService.reinstate).toHaveBeenCalledWith('revoked-system-ca');
    expect(notificationService.success).toHaveBeenCalledWith('engine.certificate.reinstated', { name: 'Revoked System CA' });
  });

  test('should export one', async () => {
    certificateService.exportAuthority.mockReturnValue(of(undefined));
    const tester = new CertificateAuthoritiesComponentTester();
    await tester.expand();

    await tester.row(globalRoot).getByRole('button', { name: 'Export Global Root' }).click();

    expect(certificateService.exportAuthority).toHaveBeenCalledWith('01:01', 'Global Root.pem');
  });

  test('should name one by its subject without common name', async () => {
    const tester = new CertificateAuthoritiesComponentTester();
    tester.fixture.componentInstance.authorities.set([{ ...plantRoot, subject: 'O=Plant, C=FR' }]);
    await tester.expand();

    await expect.element(tester.names.first()).toHaveTextContent('O=Plant, C=FR');
  });
});
