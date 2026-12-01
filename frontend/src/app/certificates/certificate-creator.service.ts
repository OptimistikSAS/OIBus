import { computed, inject, Service, Type } from '@angular/core';

import { firstValueFrom, Observable, of, switchMap, tap } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { CertificateFormat, CertificateKeyType, CertificatePurpose } from '@oibus/shared/domain/certificate.model';

import { CertificateService } from '../services/certificate.service';
import { OptionCreator } from '../shared/form/select-or-create/select-or-create.component';
import { Modal, ModalService } from '../shared/modal.service';
import { NotificationService } from '../shared/notification.service';
import { AddCertificateModalComponent, CertificateAddChoice } from './add-certificate-modal/add-certificate-modal.component';
import { EditCertificateModalComponent } from './edit-certificate-modal/edit-certificate-modal.component';
import { ImportCertificateModalComponent } from './import-certificate-modal/import-certificate-modal.component';
import { ImportSshHostKeyModalComponent } from './import-ssh-host-key-modal/import-ssh-host-key-modal.component';

/**
 * What the certificate added must be, when it is added for a field selecting a certificate: its purpose (kept), its
 * format, and the key types the field accepts (OPC UA and the Azure authentication only accept RSA)
 */
export interface CertificatePreset {
  purpose: CertificatePurpose;
  format?: CertificateFormat;
  keyTypes?: ReadonlyArray<CertificateKeyType>;
}

/** A modal whose unsaved changes are confirmed before it is dismissed */
interface DismissConfirmed {
  canDismiss(): Observable<boolean> | boolean;
}

/**
 * Adds a certificate to the store, from the store page or from a field selecting a certificate: the purpose is asked
 * first (unless the field gives it), then how it is added: a certificate trusted is imported (from a file or its pasted
 * PEM) or is the host key of an SSH server; a key pair is generated (self-signed) or imported.
 */
@Service()
export class CertificateCreator {
  private readonly modalService = inject(ModalService);
  private readonly notificationService = inject(NotificationService);
  private readonly certificateService = inject(CertificateService);

  /** The certificates added since the application was loaded */
  readonly created = this.certificateService.created;

  /**
   * Opens the add flow, and emits the certificate added once saved
   * @param preset what the certificate must be, for a field selecting it: the purpose is not asked then, and kept
   */
  add(preset?: CertificatePreset): Observable<CertificateDTO> {
    return this.choose(preset).pipe(switchMap(choice => this.addAs(choice, preset)));
  }

  /**
   * Creates the certificates a field selects: of its purpose and format, of a key type it accepts
   * @param selectable whether the field can select a certificate, to offer the ones added since the field was loaded
   */
  creatorFor(preset: CertificatePreset, selectable: (certificate: CertificateDTO) => boolean): OptionCreator<CertificateDTO> {
    let createLabel = 'engine.certificate.create-new';
    if (preset.format === 'ssh') {
      createLabel = 'engine.certificate.add-ssh-host-key';
    } else if (preset.purpose === 'trust') {
      createLabel = 'engine.certificate.import-trusted';
    }
    return {
      createLabel,
      created: computed(() => this.created().filter(selectable)),
      create: () => this.add(preset)
    };
  }

  /** What is added and how: asked, unless the preset leaves a single way (a trusted certificate, an SSH host key) */
  private choose(preset?: CertificatePreset): Observable<CertificateAddChoice> {
    if (preset?.format === 'ssh') {
      return of({ purpose: 'trust', method: 'ssh-host-key' });
    }
    if (preset?.purpose === 'trust') {
      return of({ purpose: 'trust', method: 'import' });
    }
    const modalRef = this.modalService.open(AddCertificateModalComponent, { size: 'lg' });
    if (preset) {
      modalRef.componentInstance.prepare(preset.purpose);
    }
    return modalRef.result;
  }

  private addAs(choice: CertificateAddChoice, preset?: CertificatePreset): Observable<CertificateDTO> {
    // the purpose given by a field is kept: the certificate added must be one it can select
    const purposeLocked = !!preset;
    switch (choice.method) {
      case 'generate': {
        const modalRef = this.openConfirmingDismiss(EditCertificateModalComponent);
        modalRef.componentInstance.prepareForCreation({ keyTypes: preset?.keyTypes, purpose: choice.purpose, purposeLocked });
        return this.notified(modalRef, 'engine.certificate.created');
      }
      case 'import': {
        const modalRef = this.openConfirmingDismiss(ImportCertificateModalComponent);
        modalRef.componentInstance.prepare(choice.purpose, purposeLocked);
        return this.notified(modalRef, 'engine.certificate.imported');
      }
      case 'ssh-host-key': {
        const modalRef = this.openConfirmingDismiss(ImportSshHostKeyModalComponent);
        return this.notified(modalRef, 'engine.certificate.imported');
      }
    }
  }

  private openConfirmingDismiss<T extends DismissConfirmed>(component: Type<T>): Modal<T> {
    const modalRef: Modal<T> = this.modalService.open(component, {
      size: 'lg',
      beforeDismiss: () => {
        const result = modalRef.componentInstance.canDismiss();
        return typeof result === 'boolean' ? result : firstValueFrom(result);
      }
    });
    return modalRef;
  }

  private notified(modalRef: Modal<unknown>, messageKey: string): Observable<CertificateDTO> {
    return modalRef.result.pipe(
      tap((certificate: CertificateDTO) => this.notificationService.success(messageKey, { name: certificate.name }))
    );
  }
}
