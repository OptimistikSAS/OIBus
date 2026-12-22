import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';

import { NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { switchMap } from 'rxjs';

import { CertificateAuthorityDTO } from '@oibus/shared/api/certificate.model';

import { CertificateService } from '../../services/certificate.service';
import { ConfirmationService } from '../../shared/confirmation.service';
import { DatetimePipe } from '../../shared/datetime.pipe';
import { EmptyStateComponent } from '../../shared/empty-state/empty-state.component';
import { ModalService } from '../../shared/modal.service';
import { NotificationService } from '../../shared/notification.service';
import { authorityName } from '../certificate-display';
import { RevokeCertificateModalComponent } from '../revoke-certificate-modal/revoke-certificate-modal.component';

/** The status of a certification authority for the standard validation */
export type CertificateAuthorityStatus = 'trusted' | 'not-trusted' | 'revoked';

/**
 * The certification authorities bundled with Node.js and the ones of the operating system, in one list collapsed at first:
 * one line for an authority of both, with its sources. OIBus never changes these lists: it can only revoke one of them (and
 * reinstate it), and export it.
 */
@Component({
  selector: 'oi-certificate-authorities',
  templateUrl: './certificate-authorities.component.html',
  styleUrl: './certificate-authorities.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslateDirective, TranslatePipe, NgbTooltip, DatetimePipe, EmptyStateComponent]
})
export class CertificateAuthoritiesComponent {
  private readonly certificateService = inject(CertificateService);
  private readonly confirmationService = inject(ConfirmationService);
  private readonly modalService = inject(ModalService);
  private readonly notificationService = inject(NotificationService);
  private readonly fb = inject(NonNullableFormBuilder);

  /** The certification authorities, each one once with its sources, null while they are loaded */
  readonly authorities = input.required<Array<CertificateAuthorityDTO> | null>();

  readonly expanded = signal(false);
  readonly searchControl = this.fb.control('');
  private readonly search = toSignal(this.searchControl.valueChanges, { initialValue: '' });
  readonly name = authorityName;

  readonly allAuthorities = computed(() => this.authorities() ?? []);
  readonly revokedCount = computed(() => this.allAuthorities().filter(authority => authority.revokedCertificateId).length);
  readonly displayedAuthorities = computed(() => {
    const search = this.search().trim().toLowerCase();
    return this.allAuthorities().filter(
      authority => !search || [authority.subject, authority.fingerprint].some(text => text.toLowerCase().includes(search))
    );
  });

  toggle() {
    this.expanded.update(expanded => !expanded);
  }

  status(authority: CertificateAuthorityDTO): CertificateAuthorityStatus {
    if (authority.revokedCertificateId) {
      return 'revoked';
    }
    return authority.trusted ? 'trusted' : 'not-trusted';
  }

  revoke(authority: CertificateAuthorityDTO) {
    const modalRef = this.modalService.open(RevokeCertificateModalComponent, { size: 'lg' });
    modalRef.componentInstance.prepareAuthority(authority);
    modalRef.result.subscribe(() => this.notificationService.success('engine.certificate.revoked', { name: authorityName(authority) }));
  }

  reinstate(authority: CertificateAuthorityDTO) {
    const name = authorityName(authority);
    this.confirmationService
      .confirm({
        titleKey: 'engine.certificate.reinstate.title',
        messageKey: 'engine.certificate.authorities.reinstate-message',
        yesKey: 'engine.certificate.reinstate.button',
        interpolateParams: { name }
      })
      .pipe(switchMap(() => this.certificateService.reinstate(authority.revokedCertificateId!)))
      .subscribe(() => this.notificationService.success('engine.certificate.reinstated', { name }));
  }

  export(authority: CertificateAuthorityDTO) {
    this.certificateService.exportAuthority(authority.fingerprint, `${authorityName(authority)}.pem`).subscribe();
  }
}
