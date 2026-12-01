import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { NgbActiveModal, NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';

import { ClipboardCopyDirective } from '../../shared/clipboard-copy-directive';
import { DatetimePipe } from '../../shared/datetime.pipe';
import { certificateDisplayKind, UsageLinkPipe, VALIDITY_BADGES } from '../certificate-display';
import { CertificateKeyPipe } from '../certificate-key.pipe';

/**
 * Everything the store knows about a certificate: whom it identifies (subject, alternative names, issuer, chain), its
 * fingerprint and key, its validity, what uses it, who added and who revoked it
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
    RouterLink,
    UsageLinkPipe
  ]
})
export class CertificateDetailModalComponent {
  private readonly modal = inject(NgbActiveModal);

  readonly shownCertificate = signal<CertificateDTO | null>(null);
  readonly displayKind = certificateDisplayKind;
  readonly validityBadges = VALIDITY_BADGES;

  prepare(certificate: CertificateDTO) {
    this.shownCertificate.set(certificate);
  }

  close() {
    this.modal.close();
  }
}
