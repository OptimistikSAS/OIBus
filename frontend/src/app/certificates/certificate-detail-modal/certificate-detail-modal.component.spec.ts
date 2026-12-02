import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { EmptyRouteComponent } from '../../../test/empty-route.component';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { provideCurrentUser } from '../../shared/current-user-testing';
import { CertificateDetailModalComponent } from './certificate-detail-modal.component';

const [plantCa, sftpServer, oldServer] = testData.certificates.store;

class CertificateDetailModalComponentTester {
  readonly fixture = TestBed.createComponent(CertificateDetailModalComponent);
  readonly componentInstance = this.fixture.componentInstance;
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading', { level: 4 });
  readonly revocation = this.root.getByCss('#revocation');
  readonly subject = this.root.getByCss('#subject');
  readonly issuer = this.root.getByCss('#issuer');
  readonly fingerprint = this.root.getByCss('#fingerprint');
  readonly subjectAltNames = this.root.getByCss('#subject-alt-names li');
  readonly chain = this.root.getByCss('#chain li');
  readonly usages = this.root.getByCss('#usages li');
  readonly auditInfo = this.root.getByCss('#audit-info');
  readonly closeButton = this.root.getByRole('button', { name: 'Close' }).last();
}

describe('CertificateDetailModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideCurrentUser(),
        provideRouter([{ path: 'south/:southId', component: EmptyRouteComponent }]),
        { provide: NgbActiveModal, useValue: activeModal }
      ]
    });
  });

  test('should show whom a certificate identifies, its chain, what uses it and who added it', async () => {
    const tester = new CertificateDetailModalComponentTester();
    tester.componentInstance.prepare({ ...plantCa, subjectAltNames: ['DNS:ca.plant.local', 'IP Address:10.0.0.1'] });

    await expect.element(tester.title).toHaveTextContent('Plant CA');
    await expect.element(tester.revocation).not.toBeInTheDocument();
    await expect.element(tester.subject).toHaveTextContent('CN=Plant CA, O=Plant, C=FR');
    await expect.element(tester.issuer).toHaveTextContent('CN=Root CA, O=Plant, C=FR');
    await expect.element(tester.fingerprint).toHaveTextContent('CA:FE');
    await expect.element(tester.subjectAltNames).toHaveLength(2);
    await expect.element(tester.subjectAltNames.last()).toHaveTextContent('IP Address:10.0.0.1');
    await expect.element(tester.chain).toHaveLength(1);
    await expect.element(tester.chain.first()).toMatchTextContent('Issued by CN=Root CA, O=Plant, C=FR');
    await expect.element(tester.chain.first()).toMatchTextContent('01:02');
    await expect.element(tester.usages).toHaveLength(2);
    await expect.element(tester.root.getByTestId('usages-south')).toMatchTextContent('South1');
    await expect.element(tester.usages.first()).toMatchTextContent('OPC UA southTrust');
    await expect.element(tester.root.getByTestId('usages-engine')).toMatchTextContent('oia.example.comOIAnalytics registrationTrust');
    await expect.element(tester.root.getByRole('link', { name: 'OPC UA south' })).toHaveAttribute('href', '/south/southId');
    await expect.element(tester.auditInfo).toBeVisible();
  });

  test('should show who revoked a certificate, when and why', async () => {
    const tester = new CertificateDetailModalComponentTester();
    tester.componentInstance.prepare(oldServer);

    await expect.element(tester.revocation).toMatchTextContent('by Admin');
    await expect.element(tester.revocation).toMatchTextContent('Reason: Private key leaked');
    await expect.element(tester.issuer).toMatchTextContent('Self-signed');
    await expect.element(tester.root.getByText('No chain')).toBeVisible();
  });

  test('should show the host key of an SSH server, which has no subject', async () => {
    const tester = new CertificateDetailModalComponentTester();
    tester.componentInstance.prepare(sftpServer);

    await expect.element(tester.subject).not.toBeInTheDocument();
    await expect.element(tester.fingerprint).toHaveTextContent('SHA256:abcdef');
    await expect.element(tester.root.getByText(sftpServer.publicKey)).toBeVisible();
    await expect.element(tester.root.getByText('Unused')).toBeVisible();
  });

  test('should close, also when following a link', async () => {
    const tester = new CertificateDetailModalComponentTester();
    tester.componentInstance.prepare(plantCa);

    await tester.root.getByRole('link', { name: 'OPC UA south' }).click();
    await tester.closeButton.click();

    expect(activeModal.dismiss).toHaveBeenCalledTimes(2);
    expect(activeModal.close).not.toHaveBeenCalled();
  });

  test('should be closed to edit the certificate', async () => {
    const tester = new CertificateDetailModalComponentTester();
    tester.componentInstance.prepare(plantCa);

    await tester.root.getByRole('button', { name: 'Edit' }).click();

    expect(activeModal.close).toHaveBeenCalledOnce();
  });
});
