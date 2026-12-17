import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { CertificateService } from '../../services/certificate.service';
import { DefaultValidationErrorsComponent } from '../../shared/default-validation-errors/default-validation-errors.component';
import { RevokeCertificateModalComponent } from './revoke-certificate-modal.component';

const [plantCa, sftpServer] = testData.certificates.store;
const [globalRoot, plantRoot] = testData.certificates.authorities;

class RevokeCertificateModalComponentTester {
  readonly fixture = TestBed.createComponent(RevokeCertificateModalComponent);
  readonly componentInstance = this.fixture.componentInstance;
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading');
  readonly usages = this.root.getByCss('#revoked-usages li');
  readonly reachedHosts = this.root.getByCss('#reached-hosts li');
  readonly reason = this.root.getByLabelText('Reason (optional)');
  readonly revokeButton = this.root.getByRole('button', { name: 'Revoke' });
  readonly cancelButton = this.root.getByRole('button', { name: 'Cancel' });
  readonly error = this.root.getByRole('alert');
}

describe('RevokeCertificateModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;
  let certificateService: MockObject<CertificateService>;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    certificateService = createMock(CertificateService);
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        { provide: NgbActiveModal, useValue: activeModal },
        { provide: CertificateService, useValue: certificateService }
      ]
    });
    TestBed.createComponent(DefaultValidationErrorsComponent).detectChanges();
  });

  test('should list what uses the certificate, and revoke it with the reason given', async () => {
    certificateService.revoke.mockReturnValue(of(undefined));
    const tester = new RevokeCertificateModalComponentTester();
    tester.componentInstance.prepare(plantCa);

    await expect.element(tester.title).toHaveTextContent('Revoke Plant CA');
    await expect.element(tester.usages).toHaveLength(2);
    await expect.element(tester.usages.first()).toHaveTextContent('OPC UA south (South)');
    await expect.element(tester.usages.last()).toHaveTextContent('oia.example.com (OIAnalytics registration)');
    await tester.reason.fill('  Private key leaked ');
    await tester.revokeButton.click();

    expect(certificateService.revoke).toHaveBeenCalledWith('ca', { reason: 'Private key leaked' });
    expect(activeModal.close).toHaveBeenCalled();
  });

  test('should list the servers reached through a certification authority of Node.js, and revoke it in OIBus', async () => {
    certificateService.revokeAuthority.mockReturnValue(of(undefined));
    const tester = new RevokeCertificateModalComponentTester();
    tester.componentInstance.prepareAuthority(globalRoot);

    await expect.element(tester.title).toHaveTextContent('Revoke Global Root');
    await expect.element(tester.root.getByText(/Neither Node.js nor the operating system is changed/)).toBeVisible();
    await expect.element(tester.reachedHosts).toHaveLength(1);
    await expect.element(tester.reachedHosts.first()).toHaveTextContent('instance.oianalytics.fr');
    await tester.reason.fill(' Compromised ');
    await tester.revokeButton.click();

    expect(certificateService.revokeAuthority).toHaveBeenCalledWith('01:01', { reason: 'Compromised' });
    expect(certificateService.revoke).not.toHaveBeenCalled();
    expect(activeModal.close).toHaveBeenCalled();
  });

  test('should tell when no server was reached through a certification authority', async () => {
    const tester = new RevokeCertificateModalComponentTester();
    tester.componentInstance.prepareAuthority(plantRoot);

    await expect.element(tester.root.getByText('OIBus reached no server through it since it started.')).toBeVisible();
    await expect.element(tester.usages).toHaveLength(0);
  });

  test('should revoke an unused certificate without reason', async () => {
    certificateService.revoke.mockReturnValue(of(undefined));
    const tester = new RevokeCertificateModalComponentTester();
    tester.componentInstance.prepare(sftpServer);

    await expect.element(tester.root.getByText('Nothing uses this certificate.')).toBeVisible();
    await tester.revokeButton.click();

    expect(certificateService.revoke).toHaveBeenCalledWith('ssh', { reason: null });
  });

  test('should show why the backend refused the revocation, and stay open', async () => {
    certificateService.revoke.mockReturnValue(throwError(() => 'Certificate "Plant CA" validates OIAnalytics'));
    const tester = new RevokeCertificateModalComponentTester();
    tester.componentInstance.prepare(plantCa);

    await tester.revokeButton.click();

    await expect.element(tester.error).toHaveTextContent('Certificate "Plant CA" validates OIAnalytics');
    await expect.element(tester.revokeButton).toBeEnabled();
    expect(activeModal.close).not.toHaveBeenCalled();
  });

  test('should not revoke with a reason too long', async () => {
    const tester = new RevokeCertificateModalComponentTester();
    tester.componentInstance.prepare(plantCa);

    await tester.reason.fill('a'.repeat(1025));
    await tester.revokeButton.click();

    expect(certificateService.revoke).not.toHaveBeenCalled();
  });

  test('should cancel', async () => {
    const tester = new RevokeCertificateModalComponentTester();
    tester.componentInstance.prepare(plantCa);

    await tester.cancelButton.click();

    expect(activeModal.dismiss).toHaveBeenCalled();
  });
});
