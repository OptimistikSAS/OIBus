import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { NgbActiveModal, NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';

import { AuditInfoComponent } from '../../shared/audit-info/audit-info.component';
import { ClipboardCopyDirective } from '../../shared/clipboard-copy-directive';
import { DatetimePipe } from '../../shared/datetime.pipe';
import { UsageListComponent } from '../../shared/usages/usage-list.component';
import { certificateDisplayKind, certificateUsages, VALIDITY_BADGES } from '../certificate-display';
import { CertificateKeyPipe } from '../certificate-key.pipe';

/**
 * Everything the store knows about a certificate: whom it identifies (subject, alternative names, issuer, chain), its
 * fingerprint and key, its validity, what uses it, who added and who revoked it. Closed (rather than dismissed) to edit it.
 */
@Component({
  selector: 'oib-certificate-detail-modal',
  templateUrl: './certificate-detail-modal.component.html',
  styleUrl: './certificate-detail-modal.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TranslateDirective,
    TranslatePipe,
    DatetimePipe,
    CertificateKeyPipe,
    ClipboardCopyDirective,
    NgbTooltip,
    UsageListComponent,
    AuditInfoComponent
  ]
})
export class CertificateDetailModalComponent {
  private readonly modal = inject(NgbActiveModal);

  readonly shownCertificate = signal<CertificateDTO | null>(null);
  readonly displayKind = certificateDisplayKind;
  readonly validityBadges = VALIDITY_BADGES;
  readonly usages = computed(() => {
    const certificate = this.shownCertificate();
    return certificate ? certificateUsages(certificate) : [];
  });

  prepare(certificate: CertificateDTO) {
    this.shownCertificate.set(certificate);
  }

  edit() {
    this.modal.close();
  }

  close() {
    this.modal.dismiss();
  }
}
