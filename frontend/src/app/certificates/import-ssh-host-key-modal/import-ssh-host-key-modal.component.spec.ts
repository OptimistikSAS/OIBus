import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom, isObservable, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { CertificateService } from '../../services/certificate.service';
import { DefaultValidationErrorsComponent } from '../../shared/default-validation-errors/default-validation-errors.component';
import { UnsavedChangesConfirmationService } from '../../shared/unsaved-changes-confirmation.service';
import { ImportSshHostKeyModalComponent } from './import-ssh-host-key-modal.component';

const sftpServer = testData.certificates.store[1];

class ImportSshHostKeyModalComponentTester {
  readonly fixture = TestBed.createComponent(ImportSshHostKeyModalComponent);
  readonly componentInstance = this.fixture.componentInstance;
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading');
  readonly name = this.root.getByLabelText('Name');
  readonly description = this.root.getByLabelText('Description');
  readonly publicKey = this.root.getByLabelText('SSH host key');
  readonly validationErrors = this.root.getByCss('val-errors div');
  readonly saveButton = this.root.getByRole('button', { name: 'Save' });
  readonly cancelButton = this.root.getByRole('button', { name: 'Cancel' });
  readonly error = this.root.getByRole('alert');
}

describe('ImportSshHostKeyModalComponent', () => {
  let tester: ImportSshHostKeyModalComponentTester;
  let activeModal: MockObject<NgbActiveModal>;
  let certificateService: MockObject<CertificateService>;
  let unsavedChangesConfirmationService: MockObject<UnsavedChangesConfirmationService>;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    certificateService = createMock(CertificateService);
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
    tester = new ImportSshHostKeyModalComponentTester();
  });

  test('should add the host key pasted', async () => {
    certificateService.importSshHostKey.mockReturnValue(of(sftpServer));

    await expect.element(tester.title).toHaveTextContent('Add an SSH host key');
    await tester.name.fill('SFTP server');
    await tester.description.fill('Plant SFTP');
    await tester.publicKey.fill('sftp.local ssh-ed25519 AAAA');
    await tester.saveButton.click();

    expect(certificateService.importSshHostKey).toHaveBeenCalledWith({
      name: 'SFTP server',
      description: 'Plant SFTP',
      publicKey: 'sftp.local ssh-ed25519 AAAA'
    });
    expect(activeModal.close).toHaveBeenCalledWith(sftpServer);
  });

  test('should require a name and a host key', async () => {
    await tester.saveButton.click();

    await expect.element(tester.validationErrors).toHaveLength(2);
    expect(certificateService.importSshHostKey).not.toHaveBeenCalled();
  });

  test('should show why the backend refused the host key', async () => {
    certificateService.importSshHostKey.mockReturnValue(throwError(() => 'The SSH host key is not valid base64'));

    await tester.name.fill('SFTP server');
    await tester.publicKey.fill('ssh-ed25519 ???');
    await tester.saveButton.click();

    await expect.element(tester.error).toHaveTextContent('The SSH host key is not valid base64');
    expect(activeModal.close).not.toHaveBeenCalled();
  });

  test('should cancel', async () => {
    await tester.cancelButton.click();

    expect(activeModal.dismiss).toHaveBeenCalled();
  });

  test('should confirm the dismissal once something was typed', async () => {
    expect(tester.componentInstance.canDismiss()).toBe(true);
    unsavedChangesConfirmationService.confirmUnsavedChanges.mockReturnValue(of(false));

    await tester.name.fill('SFTP');
    const result = tester.componentInstance.canDismiss();

    expect(isObservable(result)).toBe(true);
    await expect(firstValueFrom(result as ReturnType<UnsavedChangesConfirmationService['confirmUnsavedChanges']>)).resolves.toBe(false);
  });
});
