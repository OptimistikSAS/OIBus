import { signal, Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { firstValueFrom, of } from 'rxjs';
import { beforeEach, describe, expect, MockInstance, test, vi } from 'vitest';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';

import testData from '../../test/test-data';
import { createMock, MockObject } from '../../test/vitest-create-mock';
import { CertificateService } from '../services/certificate.service';
import { fakeModal, MockModalService, provideModalTesting } from '../shared/mock-modal.service.testing';
import { ModalOptions } from '../shared/modal.service';
import { NotificationService } from '../shared/notification.service';
import { AddCertificateModalComponent, CertificateAddChoice } from './add-certificate-modal/add-certificate-modal.component';
import { CertificateCreator, CertificatePreset } from './certificate-creator.service';
import { EditCertificateModalComponent } from './edit-certificate-modal/edit-certificate-modal.component';
import { ImportCertificateModalComponent } from './import-certificate-modal/import-certificate-modal.component';
import { ImportSshHostKeyModalComponent } from './import-ssh-host-key-modal/import-ssh-host-key-modal.component';

const added: CertificateDTO = { ...testData.certificates.list[0], id: 'added', name: 'Added' };

describe('CertificateCreator', () => {
  let creator: CertificateCreator;
  let notificationService: MockObject<NotificationService>;
  let open: MockInstance<MockModalService<unknown>['open']>;
  const created = signal<Array<CertificateDTO>>([]);

  beforeEach(() => {
    notificationService = createMock(NotificationService);
    TestBed.configureTestingModule({
      providers: [
        provideModalTesting(),
        { provide: NotificationService, useValue: notificationService },
        { provide: CertificateService, useValue: createMock(CertificateService, { created }) }
      ]
    });
    open = vi.spyOn(TestBed.inject(MockModalService), 'open');
    creator = TestBed.inject(CertificateCreator);
  });

  /** The choice of the add modal, then the modal adding the certificate, closed with it */
  function mockAddFlow<T>(choice: CertificateAddChoice | null, modal: T) {
    const addModal = createMock(AddCertificateModalComponent);
    if (choice) {
      open.mockReturnValueOnce(fakeModal(addModal, Promise.resolve(choice)));
    }
    open.mockReturnValueOnce(fakeModal(modal, Promise.resolve(added)));
    return addModal;
  }

  /** The options the modal adding the certificate was opened with, which confirm its dismissal */
  function addingModalOptions(): ModalOptions {
    return open.mock.lastCall![1]!;
  }

  test('should ask what is added, and generate a key pair', async () => {
    const edit = createMock(EditCertificateModalComponent);
    edit.canDismiss.mockReturnValue(of(false));
    mockAddFlow({ purpose: 'server-authentication', method: 'generate' }, edit);

    await expect(firstValueFrom(creator.add())).resolves.toEqual(added);

    expect(open.mock.calls[0][0]).toBe(AddCertificateModalComponent);
    expect(open.mock.calls[1][0]).toBe(EditCertificateModalComponent);
    expect(edit.prepareForCreation).toHaveBeenCalledWith({ keyTypes: undefined, purpose: 'server-authentication', purposeLocked: false });
    expect(notificationService.success).toHaveBeenCalledWith('engine.certificate.created', { name: 'Added' });
    await expect((addingModalOptions().beforeDismiss as () => Promise<boolean>)()).resolves.toBe(false);
  });

  test('should import a certificate trusted or presented', async () => {
    const importModal = createMock(ImportCertificateModalComponent);
    importModal.canDismiss.mockReturnValue(true);
    mockAddFlow({ purpose: 'trust', method: 'import' }, importModal);

    await firstValueFrom(creator.add());

    expect(importModal.prepare).toHaveBeenCalledWith('trust', false);
    expect(notificationService.success).toHaveBeenCalledWith('engine.certificate.imported', { name: 'Added' });
    expect((addingModalOptions().beforeDismiss as () => boolean)()).toBe(true);
  });

  test('should add an SSH host key', async () => {
    const sshModal = createMock(ImportSshHostKeyModalComponent);
    mockAddFlow({ purpose: 'trust', method: 'ssh-host-key' }, sshModal);

    await firstValueFrom(creator.add());

    expect(open.mock.calls[1][0]).toBe(ImportSshHostKeyModalComponent);
  });

  test('should only ask how a certificate of the purpose of a field is added, keeping its purpose and key types', async () => {
    const edit = createMock(EditCertificateModalComponent);
    const addModal = mockAddFlow({ purpose: 'client-authentication', method: 'generate' }, edit);

    await firstValueFrom(creator.add({ purpose: 'client-authentication', keyTypes: ['rsa'] }));

    expect(addModal.prepare).toHaveBeenCalledWith('client-authentication');
    expect(edit.prepareForCreation).toHaveBeenCalledWith({ keyTypes: ['rsa'], purpose: 'client-authentication', purposeLocked: true });
  });

  test.each<{ preset: CertificatePreset; modal: Type<ImportCertificateModalComponent | ImportSshHostKeyModalComponent> }>([
    { preset: { purpose: 'trust' }, modal: ImportCertificateModalComponent },
    { preset: { purpose: 'trust', format: 'ssh' }, modal: ImportSshHostKeyModalComponent }
  ])('should add the only kind of certificate a field selecting $preset can select, without asking', async ({ preset, modal }) => {
    mockAddFlow(null, createMock(modal));

    await firstValueFrom(creator.add(preset));

    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0]).toBe(modal);
  });

  test('should create the certificates of a field, offering the ones added it can select', async () => {
    const importModal = createMock(ImportCertificateModalComponent);
    mockAddFlow(null, importModal);
    const fieldCreator = creator.creatorFor({ purpose: 'trust' }, certificate => certificate.purposes.includes('trust'));

    expect(fieldCreator.createLabel).toBe('engine.certificate.import-trusted');
    expect(creator.creatorFor({ purpose: 'trust', format: 'ssh' }, () => true).createLabel).toBe('engine.certificate.add-ssh-host-key');
    expect(creator.creatorFor({ purpose: 'client-authentication' }, () => true).createLabel).toBe('engine.certificate.create-new');

    created.set([added, testData.certificates.store[0]]);
    expect(fieldCreator.created()).toEqual([testData.certificates.store[0]]);

    await expect(firstValueFrom(fieldCreator.create())).resolves.toEqual(added);
    expect(importModal.prepare).toHaveBeenCalledWith('trust', true);
  });
});
