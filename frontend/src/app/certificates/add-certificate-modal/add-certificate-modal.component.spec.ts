import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { AddCertificateModalComponent } from './add-certificate-modal.component';

class AddCertificateModalComponentTester {
  readonly fixture = TestBed.createComponent(AddCertificateModalComponent);
  readonly componentInstance = this.fixture.componentInstance;
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly trust = this.root.getByRole('radio', { name: /^Trust a server or a certification authority/ });
  readonly server = this.root.getByRole('radio', { name: /^OIBus as a server/ });
  readonly client = this.root.getByRole('radio', { name: /^OIBus as a client/ });
  readonly generate = this.root.getByRole('radio', { name: /^Generate a self-signed certificate/ });
  readonly importCertificate = this.root.getByRole('radio', { name: /^Import a certificate/ });
  readonly sshHostKey = this.root.getByRole('radio', { name: /^Add an SSH host key/ });
  readonly nextButton = this.root.getByRole('button', { name: 'Next' });
  readonly cancelButton = this.root.getByRole('button', { name: 'Cancel' });
}

describe('AddCertificateModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    TestBed.configureTestingModule({
      providers: [provideI18nTesting(), { provide: NgbActiveModal, useValue: activeModal }]
    });
  });

  test('should ask the purpose first, then how a trusted certificate is added', async () => {
    const tester = new AddCertificateModalComponentTester();

    await expect.element(tester.trust).toBeChecked();
    await expect.element(tester.importCertificate).toBeChecked();
    await expect.element(tester.generate).not.toBeInTheDocument();
    await tester.sshHostKey.click();
    await tester.nextButton.click();

    expect(activeModal.close).toHaveBeenCalledWith({ purpose: 'trust', method: 'ssh-host-key' });
  });

  test('should generate or import a key pair', async () => {
    const tester = new AddCertificateModalComponentTester();

    await tester.server.click();

    await expect.element(tester.generate).toBeChecked();
    await expect.element(tester.sshHostKey).not.toBeInTheDocument();
    await tester.importCertificate.click();
    await tester.nextButton.click();

    expect(activeModal.close).toHaveBeenCalledWith({ purpose: 'server-authentication', method: 'import' });
  });

  test('should only ask how a certificate of the purpose given is added', async () => {
    const tester = new AddCertificateModalComponentTester();
    tester.componentInstance.prepare('client-authentication');

    await expect.element(tester.generate).toBeChecked();
    await expect.element(tester.trust).not.toBeInTheDocument();
    await tester.nextButton.click();

    expect(activeModal.close).toHaveBeenCalledWith({ purpose: 'client-authentication', method: 'generate' });
  });

  test('should cancel', async () => {
    const tester = new AddCertificateModalComponentTester();

    await tester.cancelButton.click();

    expect(activeModal.dismiss).toHaveBeenCalled();
  });
});
