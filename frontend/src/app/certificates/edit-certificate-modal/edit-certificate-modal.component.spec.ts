import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom, isObservable, Observable, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { CertificateCommandDTO, CertificateDTO } from '@oibus/shared/api/certificate.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { catchUnhandledErrors } from '../../../test/unhandled-errors';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { CertificateService } from '../../services/certificate.service';
import { DefaultValidationErrorsComponent } from '../../shared/default-validation-errors/default-validation-errors.component';
import { UnsavedChangesConfirmationService } from '../../shared/unsaved-changes-confirmation.service';
import { EditCertificateModalComponent } from './edit-certificate-modal.component';

class EditCertificateModalComponentTester {
  readonly fixture = TestBed.createComponent(EditCertificateModalComponent);
  readonly componentInstance = this.fixture.componentInstance;
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading');
  readonly name = this.root.getByLabelText('Name', { exact: true });
  readonly description = this.root.getByLabelText('Description');
  readonly regenerateCertificate = this.root.getByLabelText('Regenerate certificate');
  readonly commonName = this.root.getByLabelText('Common name');
  readonly countryName = this.root.getByLabelText('Country name');
  readonly stateOrProvinceName = this.root.getByLabelText('State/Province name');
  readonly localityName = this.root.getByLabelText('Locality name');
  readonly organizationName = this.root.getByLabelText('Organization name');
  readonly keySize = this.root.getByLabelText('Key size');
  readonly keyType = this.root.getByLabelText('Key type');
  readonly keyCurve = this.root.getByLabelText('Curve');
  readonly ecHint = this.root.getByCss('#key-type-ec-hint');
  readonly daysBeforeExpiry = this.root.getByLabelText('Days before expiry');
  readonly serverAuthentication = this.root.getByLabelText('Server authentication');
  readonly clientAuthentication = this.root.getByLabelText('Client authentication');
  readonly validationErrors = this.root.getByCss('val-errors div');
  readonly saveButton = this.root.getByRole('button', { name: 'Save' });
  readonly cancelButton = this.root.getByRole('button', { name: 'Cancel' });

  async fillCertificateOptions() {
    await this.countryName.fill('fr');
    await this.stateOrProvinceName.fill('sa');
    await this.localityName.fill('ch');
    await this.organizationName.fill('opt');
    await this.commonName.fill('oib');
  }
}

/** Resolves the result of `canDismiss()`, be it a boolean or an observable */
function resolveCanDismiss(result: Observable<boolean> | boolean): Promise<boolean> {
  return typeof result === 'boolean' ? Promise.resolve(result) : firstValueFrom(result);
}

const certificateToUpdate: CertificateDTO = { ...testData.certificates.list[0], id: 'id1', name: 'cert1', description: 'My certificate' };

describe('EditCertificateModalComponent', () => {
  let tester: EditCertificateModalComponentTester;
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
    tester = new EditCertificateModalComponentTester();
  });

  describe('create mode', () => {
    beforeEach(() => {
      tester.componentInstance.prepareForCreation();
    });

    test('should have an empty form with defaults, and no regenerate toggle', async () => {
      await expect.element(tester.title).toHaveTextContent('Create a certificate');
      await expect.element(tester.name).toHaveValue('');
      await expect.element(tester.description).toHaveValue('');
      await expect.element(tester.regenerateCertificate).not.toBeInTheDocument();
      await expect.element(tester.countryName).toBeInTheDocument();
      await expect.element(tester.keySize).toHaveValue(4096);
      await expect.element(tester.daysBeforeExpiry).toHaveValue(3650);
    });

    test('should create an EC certificate on the curve chosen', async () => {
      certificateService.create.mockReturnValue(of(certificateToUpdate));
      await expect.element(tester.ecHint).not.toBeInTheDocument();

      await tester.name.fill('cert1');
      await tester.fillCertificateOptions();
      await tester.keyType.selectOptions('EC (ECDSA)');
      await expect.element(tester.keySize).not.toBeInTheDocument();
      await expect.element(tester.keyCurve).toHaveDisplayValue('P-256');
      await expect
        .element(tester.ecHint)
        .toHaveTextContent(
          'Smaller and faster than RSA, for HTTPS and the TLS connections (MQTT, REST...). OPC UA and the Azure authentication only accept RSA certificates.'
        );
      await tester.keyCurve.selectOptions('P-384');
      await tester.saveButton.click();

      expect(certificateService.create.mock.lastCall![0].options).toEqual(expect.objectContaining({ keyType: 'ec', keySize: 384 }));
    });

    test('should get back to the default RSA key size', async () => {
      await tester.keyType.selectOptions('EC (ECDSA)');
      await tester.keyType.selectOptions('RSA');

      await expect.element(tester.keySize).toHaveValue(4096);
    });

    test('should not save if invalid', async () => {
      await tester.saveButton.click();

      // name + 5 certificate fields
      await expect.element(tester.validationErrors).toHaveLength(6);
      expect(certificateService.create).not.toHaveBeenCalled();
    });

    test('should not save a key size out of bounds', async () => {
      await tester.name.fill('cert1');
      await tester.fillCertificateOptions();

      for (const [keySize, message] of [
        ['1024', 'This field must be at least 2,048'],
        ['16385', 'This field must be at most 16,384']
      ]) {
        await tester.keySize.fill(keySize);
        await tester.saveButton.click();

        await expect.element(tester.validationErrors).toHaveTextContent(message);
      }
      expect(certificateService.create).not.toHaveBeenCalled();
    });

    test('should save if valid', async () => {
      const createdCertificate: CertificateDTO = { ...certificateToUpdate, name: 'cert1' };
      certificateService.create.mockReturnValue(of(createdCertificate));

      await tester.name.fill('cert1');
      await tester.description.fill('desc');
      await tester.fillCertificateOptions();
      await tester.keySize.fill('2048');
      await tester.daysBeforeExpiry.fill('4');
      await tester.saveButton.click();

      const expectedCommand: CertificateCommandDTO = {
        name: 'cert1',
        description: 'desc',
        purposes: ['client-authentication'],
        regenerateCertificate: true,
        options: {
          commonName: 'oib',
          countryName: 'fr',
          stateOrProvinceName: 'sa',
          localityName: 'ch',
          organizationName: 'opt',
          daysBeforeExpiry: 4,
          keyType: 'rsa',
          keySize: 2048
        }
      };
      expect(certificateService.create).toHaveBeenCalledWith(expectedCommand);
      expect(activeModal.close).toHaveBeenCalledWith(createdCertificate);
    });

    test('should keep the modal open when the creation fails', async () => {
      const unhandledError = catchUnhandledErrors();
      certificateService.create.mockReturnValue(throwError(() => new Error('boom')));

      await tester.name.fill('cert1');
      await tester.fillCertificateOptions();
      await tester.saveButton.click();

      await vi.waitFor(() => expect(unhandledError).toHaveBeenCalledWith(new Error('boom')));
      expect(activeModal.close).not.toHaveBeenCalled();
      await expect.element(tester.saveButton).toBeEnabled();
    });

    test('should cancel', async () => {
      await tester.cancelButton.click();

      expect(activeModal.dismiss).toHaveBeenCalled();
    });

    test('should present the certificate as a client by default, and require a purpose', async () => {
      await expect.element(tester.clientAuthentication).toBeChecked();
      await expect.element(tester.serverAuthentication).not.toBeChecked();

      await tester.name.fill('cert1');
      await tester.fillCertificateOptions();
      await tester.clientAuthentication.click();
      await tester.saveButton.click();

      await expect.element(tester.validationErrors).toHaveTextContent('Select at least one purpose');
      expect(certificateService.create).not.toHaveBeenCalled();
    });
  });

  test('should create a certificate of the purpose given, kept when the field it is created for gives it', async () => {
    certificateService.create.mockReturnValue(of(certificateToUpdate));
    tester.componentInstance.prepareForCreation({ purpose: 'server-authentication', purposeLocked: true });

    await expect.element(tester.serverAuthentication).toBeChecked();
    await expect.element(tester.serverAuthentication).toBeDisabled();
    await tester.clientAuthentication.click();
    await tester.name.fill('cert1');
    await tester.fillCertificateOptions();
    await tester.saveButton.click();

    expect(certificateService.create.mock.lastCall![0].purposes).toEqual(['server-authentication', 'client-authentication']);
  });

  test('should not offer to regenerate a trusted certificate, which has no private key', async () => {
    certificateService.update.mockReturnValue(of(undefined));
    certificateService.findById.mockReturnValue(of(certificateToUpdate));
    tester.componentInstance.prepareForEdition({ ...certificateToUpdate, kind: 'trusted', purposes: ['trust'] });

    await expect.element(tester.name).toHaveValue('cert1');
    await expect.element(tester.regenerateCertificate).not.toBeInTheDocument();
    // a trusted certificate is only trusted: its purposes are kept
    await expect.element(tester.clientAuthentication).not.toBeInTheDocument();
    await tester.saveButton.click();

    expect(certificateService.update.mock.lastCall![1]).not.toHaveProperty('purposes');
  });

  test('should only offer the key types asked for', async () => {
    tester.componentInstance.prepareForCreation({ keyTypes: ['rsa'] });

    await expect.element(tester.keyType).toHaveDisplayValue('RSA');
    expect(Array.from((tester.keyType.element() as HTMLSelectElement).options).map(option => option.text)).toEqual(['RSA']);
  });

  describe('regenerating an EC certificate', () => {
    test('should keep its key type and curve by default', async () => {
      tester.componentInstance.prepareForEdition({ ...certificateToUpdate, keyType: 'ec', keySize: 384, keyCurve: 'P-384' });

      await tester.regenerateCertificate.click();

      await expect.element(tester.keyType).toHaveDisplayValue('EC (ECDSA)');
      await expect.element(tester.keyCurve).toHaveDisplayValue('P-384');
    });

    test('should get the default curve when its own is not one OIBus generates', async () => {
      tester.componentInstance.prepareForEdition({ ...certificateToUpdate, keyType: 'ec', keySize: 521, keyCurve: 'P-521' });

      await tester.regenerateCertificate.click();

      await expect.element(tester.keyCurve).toHaveDisplayValue('P-256');
    });
  });

  describe('edit mode', () => {
    beforeEach(() => {
      certificateService.findById.mockReturnValue(of(certificateToUpdate));
      certificateService.update.mockReturnValue(of(undefined));
      tester.componentInstance.prepareForEdition(certificateToUpdate);
    });

    test('should have a populated form', async () => {
      await expect.element(tester.title).toHaveTextContent('Edit certificate');
      await expect.element(tester.name).toHaveValue('cert1');
      await expect.element(tester.description).toHaveValue('My certificate');
      await expect.element(tester.regenerateCertificate).not.toBeChecked();
      await expect.element(tester.countryName).not.toBeInTheDocument();
    });

    test('should not save if invalid', async () => {
      await tester.name.fill('');
      await tester.saveButton.click();

      await expect.element(tester.validationErrors).toHaveLength(1);
      expect(certificateService.update).not.toHaveBeenCalled();
    });

    test('should save if valid without regenerating the certificate', async () => {
      await tester.name.fill('new-name');
      await tester.description.fill('A longer and updated description of my certificate');
      await tester.saveButton.click();

      const expectedCommand: CertificateCommandDTO = {
        name: 'new-name',
        description: 'A longer and updated description of my certificate',
        purposes: ['server-authentication', 'client-authentication'],
        regenerateCertificate: false,
        options: null
      };
      expect(certificateService.update).toHaveBeenCalledWith('id1', expectedCommand);
      expect(certificateService.findById).toHaveBeenCalledWith('id1');
      expect(activeModal.close).toHaveBeenCalledWith(certificateToUpdate);
    });

    test('should save if valid regenerating the certificate', async () => {
      await tester.name.fill('new-name');
      await tester.regenerateCertificate.click();
      await tester.fillCertificateOptions();
      await tester.saveButton.click();

      const expectedCommand: CertificateCommandDTO = {
        name: 'new-name',
        description: 'My certificate',
        purposes: ['server-authentication', 'client-authentication'],
        regenerateCertificate: true,
        options: {
          commonName: 'oib',
          countryName: 'fr',
          stateOrProvinceName: 'sa',
          localityName: 'ch',
          organizationName: 'opt',
          daysBeforeExpiry: 3650,
          // regenerated with the same key by default
          keyType: 'rsa',
          keySize: 2048
        }
      };
      expect(certificateService.update).toHaveBeenCalledWith('id1', expectedCommand);
      expect(activeModal.close).toHaveBeenCalledWith(certificateToUpdate);
    });

    test('should change the purposes of a key pair', async () => {
      await expect.element(tester.serverAuthentication).toBeChecked();
      await tester.serverAuthentication.click();
      await tester.saveButton.click();

      expect(certificateService.update.mock.lastCall![1].purposes).toEqual(['client-authentication']);
    });

    test('should keep the modal open when the update fails', async () => {
      const unhandledError = catchUnhandledErrors();
      certificateService.update.mockReturnValue(throwError(() => new Error('boom')));

      await tester.saveButton.click();

      await vi.waitFor(() => expect(unhandledError).toHaveBeenCalledWith(new Error('boom')));
      expect(certificateService.findById).not.toHaveBeenCalled();
      expect(activeModal.close).not.toHaveBeenCalled();
    });
  });

  describe('unsaved changes', () => {
    beforeEach(() => {
      tester.componentInstance.prepareForCreation();
    });

    test('should allow dismissal without confirmation when the form is pristine', () => {
      expect(tester.componentInstance.canDismiss()).toBe(true);
      expect(unsavedChangesConfirmationService.confirmUnsavedChanges).not.toHaveBeenCalled();
    });

    test.each([true, false])('should ask for a confirmation when the form is dirty, and follow the answer (%s)', async confirmed => {
      unsavedChangesConfirmationService.confirmUnsavedChanges.mockReturnValue(of(confirmed));
      await tester.name.fill('test name');

      const result = tester.componentInstance.canDismiss();

      expect(isObservable(result)).toBe(true);
      await expect(resolveCanDismiss(result)).resolves.toBe(confirmed);
      expect(unsavedChangesConfirmationService.confirmUnsavedChanges).toHaveBeenCalled();
    });
  });
});
