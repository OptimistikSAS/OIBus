import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { isObservable, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { CertificateService } from '../../services/certificate.service';
import { DefaultValidationErrorsComponent } from '../../shared/default-validation-errors/default-validation-errors.component';
import { UnsavedChangesConfirmationService } from '../../shared/unsaved-changes-confirmation.service';
import { ImportCertificateModalComponent } from './import-certificate-modal.component';

class ImportCertificateModalComponentTester {
  readonly fixture = TestBed.createComponent(ImportCertificateModalComponent);
  readonly componentInstance = this.fixture.componentInstance;
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly name = this.root.getByLabelText('Name');
  readonly description = this.root.getByLabelText('Description');
  readonly privateKeyPassphrase = this.root.getByLabelText('Private key passphrase');
  readonly title = this.root.getByRole('heading');
  readonly serverAuthentication = this.root.getByLabelText('Server authentication');
  readonly clientAuthentication = this.root.getByLabelText('Client authentication');
  readonly privateKeyFileButton = this.root.getByCss('#private-key-file-button');
  readonly certificateFile = this.root.getByCss('#certificate-file');
  readonly certificateFileButton = this.root.getByCss('#certificate-file-button');
  readonly privateKeyFile = this.root.getByCss('#private-key-file');
  readonly certificateChainFile = this.root.getByCss('#certificate-chain-file');
  readonly certificateSourceFile = this.root.getByCss('label[for="certificate-source-file"]');
  readonly certificateSourceText = this.root.getByCss('label[for="certificate-source-text"]');
  readonly privateKeySourceText = this.root.getByCss('label[for="private-key-source-text"]');
  readonly certificateChainSourceText = this.root.getByCss('label[for="certificate-chain-source-text"]');
  readonly certificateText = this.root.getByRole('textbox', { name: 'Certificate', exact: true });
  readonly privateKeyText = this.root.getByRole('textbox', { name: 'Private key', exact: true });
  readonly certificateChainText = this.root.getByRole('textbox', { name: 'Certificate chain (optional)' });
  readonly validationErrors = this.root.getByCss('val-errors div');
  readonly save = this.root.getByRole('button', { name: 'Save' });
  readonly cancel = this.root.getByRole('button', { name: 'Cancel' });
  readonly error = this.root.getByCss('.alert-danger');
  readonly fileError = this.root.getByRole('alert');
}

const certificateFile = new File(['cert'], 'cert.pem');
const privateKeyFile = new File(['key'], 'key.pem');
const certificatePem = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';
const privateKeyPem = '-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----';

/** The files sent by the last import, with their names and contents */
async function importedFiles(certificateService: MockObject<CertificateService>) {
  const files = certificateService.importCertificate.mock.lastCall![1];
  const describe = async (file: File | null) => (file ? { name: file.name, content: await file.text() } : null);
  return {
    certificate: await describe(files.certificate),
    privateKey: await describe(files.privateKey),
    certificateChain: await describe(files.certificateChain)
  };
}

describe('ImportCertificateModalComponent', () => {
  let tester: ImportCertificateModalComponentTester;
  let activeModal: MockObject<NgbActiveModal>;
  let certificateService: MockObject<CertificateService>;
  let unsavedChangesConfirmationService: MockObject<UnsavedChangesConfirmationService>;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    certificateService = createMock(CertificateService, { created: signal([]) });
    unsavedChangesConfirmationService = createMock(UnsavedChangesConfirmationService);

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        { provide: NgbActiveModal, useValue: activeModal },
        { provide: CertificateService, useValue: certificateService },
        { provide: UnsavedChangesConfirmationService, useValue: unsavedChangesConfirmationService }
      ]
    });

    TestBed.createComponent(DefaultValidationErrorsComponent).detectChanges();
    tester = new ImportCertificateModalComponentTester();
    tester.componentInstance.prepare('client-authentication');
  });

  test('should not save when files are missing', async () => {
    await tester.name.fill('my cert');

    // the save button is force-disabled until both required files are chosen, so it cannot be clicked at all
    await expect.element(tester.save).toBeDisabled();

    await tester.certificateFile.upload(certificateFile);
    await expect.element(tester.save).toBeDisabled();

    await tester.privateKeyFile.upload(privateKeyFile);
    await expect.element(tester.save).toBeEnabled();
  });

  test('should save with the right command and files', async () => {
    const importedCertificate: CertificateDTO = { ...testData.certificates.list[0], name: 'my cert' };
    certificateService.importCertificate.mockReturnValue(of(importedCertificate));

    await tester.name.fill('my cert');
    await tester.description.fill('my desc');
    await tester.certificateFile.upload(certificateFile);
    await tester.privateKeyFile.upload(privateKeyFile);
    await tester.save.click();

    expect(certificateService.importCertificate).toHaveBeenCalledWith(
      { name: 'my cert', description: 'my desc', privateKeyPassphrase: null, purposes: ['client-authentication'] },
      {
        certificate: expect.objectContaining({ name: 'cert.pem' }),
        privateKey: expect.objectContaining({ name: 'key.pem' }),
        certificateChain: null
      }
    );
    expect(activeModal.close).toHaveBeenCalledWith(importedCertificate);
  });

  test('should import a trusted certificate, without private key, chain or passphrase', async () => {
    certificateService.importCertificate.mockReturnValue(of(testData.certificates.list[0]));

    tester.componentInstance.prepare('trust');
    await expect.element(tester.privateKeyFileButton).not.toBeInTheDocument();
    await expect.element(tester.privateKeyPassphrase).not.toBeInTheDocument();
    await tester.name.fill('my CA');
    await tester.certificateFile.upload(certificateFile);
    await expect.element(tester.save).toBeEnabled();
    await tester.save.click();

    expect(certificateService.importCertificate).toHaveBeenCalledWith(
      { name: 'my CA', description: '', privateKeyPassphrase: null, purposes: null },
      { certificate: expect.objectContaining({ name: 'cert.pem' }), privateKey: null, certificateChain: null }
    );
  });

  test('should import a trusted certificate when prepared for one', async () => {
    tester.componentInstance.prepare('trust');

    await expect.element(tester.title).toHaveTextContent('Import a trusted certificate');
    await expect.element(tester.privateKeyFileButton).not.toBeInTheDocument();
    await expect.element(tester.clientAuthentication).not.toBeInTheDocument();
  });

  test('should import a key pair with the purposes checked, the one of the field it is imported for kept', async () => {
    certificateService.importCertificate.mockReturnValue(of(testData.certificates.list[0]));
    tester.componentInstance.prepare('server-authentication', true);

    await expect.element(tester.title).toHaveTextContent('Import a certificate');
    await expect.element(tester.serverAuthentication).toBeChecked();
    await expect.element(tester.serverAuthentication).toBeDisabled();
    await tester.clientAuthentication.click();
    await tester.name.fill('my cert');
    await tester.certificateFile.upload(certificateFile);
    await tester.privateKeyFile.upload(privateKeyFile);
    await tester.save.click();

    expect(certificateService.importCertificate.mock.lastCall![0].purposes).toEqual(['server-authentication', 'client-authentication']);
  });

  test('should not import a key pair without purpose', async () => {
    await tester.clientAuthentication.click();
    await tester.name.fill('my cert');
    await tester.certificateFile.upload(certificateFile);
    await tester.privateKeyFile.upload(privateKeyFile);

    await expect.element(tester.save).toBeDisabled();
  });

  test('should include the certificate chain and passphrase when provided', async () => {
    certificateService.importCertificate.mockReturnValue(of(testData.certificates.list[0]));

    await tester.name.fill('my cert');
    await tester.certificateFile.upload(certificateFile);
    await tester.privateKeyFile.upload(privateKeyFile);
    await tester.certificateChainFile.upload(new File(['chain'], 'chain.pem'));
    await tester.privateKeyPassphrase.fill('secret');
    await tester.save.click();

    expect(certificateService.importCertificate).toHaveBeenCalledWith(
      { name: 'my cert', description: '', privateKeyPassphrase: 'secret', purposes: ['client-authentication'] },
      {
        certificate: expect.objectContaining({ name: 'cert.pem' }),
        privateKey: expect.objectContaining({ name: 'key.pem' }),
        certificateChain: expect.objectContaining({ name: 'chain.pem' })
      }
    );
  });

  test('should show the backend error message when the import fails', async () => {
    certificateService.importCertificate.mockReturnValue(throwError(() => 'boom'));

    await tester.name.fill('my cert');
    await tester.certificateFile.upload(certificateFile);
    await tester.privateKeyFile.upload(privateKeyFile);
    await tester.save.click();

    await expect.element(tester.error).toMatchTextContent('boom');
    expect(activeModal.close).not.toHaveBeenCalled();
  });

  test('should reject a file that is too large', async () => {
    await tester.certificateFile.upload(new File([new Uint8Array(1024 * 1024 + 1)], 'big.pem'));

    await expect.element(tester.fileError).toHaveTextContent('The selected file is too large. Maximum size is 1 MB');
    await expect.element(tester.certificateFileButton).toHaveTextContent('Choose a file');
  });

  describe('pasted contents', () => {
    test('should import the PEM texts pasted, as files', async () => {
      certificateService.importCertificate.mockReturnValue(of(testData.certificates.list[0]));

      await tester.name.fill('my cert');
      await tester.certificateSourceText.click();
      await tester.certificateText.fill(`  ${certificatePem}  `);
      await tester.privateKeySourceText.click();
      await tester.privateKeyText.fill(privateKeyPem);
      await tester.certificateChainSourceText.click();
      await tester.certificateChainText.fill(certificatePem);
      await tester.privateKeyPassphrase.fill('secret');
      await tester.save.click();

      expect(certificateService.importCertificate.mock.lastCall![0]).toEqual({
        name: 'my cert',
        description: '',
        privateKeyPassphrase: 'secret',
        purposes: ['client-authentication']
      });
      expect(await importedFiles(certificateService)).toEqual({
        certificate: { name: 'certificate.pem', content: `${certificatePem}\n` },
        privateKey: { name: 'private-key.pem', content: `${privateKeyPem}\n` },
        certificateChain: { name: 'certificate-chain.pem', content: `${certificatePem}\n` }
      });
    });

    test('should not save until the pasted texts are given', async () => {
      await tester.name.fill('my cert');
      await tester.certificateFile.upload(certificateFile);
      await tester.privateKeyFile.upload(privateKeyFile);
      await expect.element(tester.save).toBeEnabled();

      // pasting replaces the file chosen
      await tester.certificateSourceText.click();
      await expect.element(tester.save).toBeDisabled();
      await tester.certificateText.fill('   ');
      await expect.element(tester.save).toBeDisabled();
      await tester.certificateText.fill(certificatePem);
      await expect.element(tester.save).toBeEnabled();
    });

    test('should import the file chosen again when switching back to it', async () => {
      certificateService.importCertificate.mockReturnValue(of(testData.certificates.list[0]));

      await tester.name.fill('my cert');
      await tester.certificateFile.upload(certificateFile);
      await tester.certificateSourceText.click();
      await tester.certificateText.fill(certificatePem);
      await tester.certificateSourceFile.click();
      await expect.element(tester.certificateFileButton).toHaveTextContent('cert.pem');
      await tester.privateKeyFile.upload(privateKeyFile);
      await tester.save.click();

      expect(await importedFiles(certificateService)).toEqual({
        certificate: { name: 'cert.pem', content: 'cert' },
        privateKey: { name: 'key.pem', content: 'key' },
        certificateChain: null
      });
    });

    test('should import a trusted certificate pasted', async () => {
      certificateService.importCertificate.mockReturnValue(of(testData.certificates.list[0]));

      tester.componentInstance.prepare('trust');
      await tester.name.fill('my CA');
      await tester.certificateSourceText.click();
      await tester.certificateText.fill(certificatePem);
      await tester.save.click();

      expect(await importedFiles(certificateService)).toEqual({
        certificate: { name: 'certificate.pem', content: `${certificatePem}\n` },
        privateKey: null,
        certificateChain: null
      });
    });

    test('should refuse a pasted text larger than a file can be', async () => {
      await tester.name.fill('my cert');
      await tester.privateKeyFile.upload(privateKeyFile);
      await tester.certificateSourceText.click();
      tester.componentInstance.form.controls.certificateText.setValue('a'.repeat(1024 * 1024 + 1));
      tester.componentInstance.form.controls.certificateText.markAsTouched();

      await expect.element(tester.validationErrors).toHaveTextContent('This field must have at most 1,048,576 characters');
      await expect.element(tester.save).toBeDisabled();
    });

    test('should confirm unsaved changes when a text was pasted', async () => {
      unsavedChangesConfirmationService.confirmUnsavedChanges.mockReturnValue(of(true));
      await tester.certificateSourceText.click();
      await tester.certificateText.fill(certificatePem);

      expect(isObservable(tester.componentInstance.canDismiss())).toBe(true);
    });
  });

  test('should cancel', async () => {
    await tester.cancel.click();
    expect(activeModal.dismiss).toHaveBeenCalled();
  });

  describe('unsaved changes', () => {
    test('should return true from canDismiss when nothing was touched', () => {
      expect(tester.componentInstance.canDismiss()).toBe(true);
    });

    test('should confirm unsaved changes when a file was selected', async () => {
      unsavedChangesConfirmationService.confirmUnsavedChanges.mockReturnValue(of(true));
      await tester.certificateFile.upload(certificateFile);

      const result = tester.componentInstance.canDismiss();

      expect(isObservable(result)).toBe(true);
      expect(unsavedChangesConfirmationService.confirmUnsavedChanges).toHaveBeenCalled();
    });
  });
});
