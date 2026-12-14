import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';

import { NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { DateTime } from 'luxon';
import { switchMap, tap } from 'rxjs';

import { ApiTokenDTO } from '@oibus/shared/internal/api-token.model';

import { ApiTokenService } from '../../services/api-token.service';
import { ConfirmationService } from '../../shared/confirmation.service';
import { DatetimePipe } from '../../shared/datetime.pipe';
import { DocsUrlService } from '../../shared/docs-url.service';
import { LoadingSpinnerComponent } from '../../shared/loading-spinner/loading-spinner.component';
import { ModalService } from '../../shared/modal.service';
import { NotificationService } from '../../shared/notification.service';
import { CreateApiTokenModalComponent } from './create-api-token-modal.component';

/**
 * The API tokens of the current user, with which scripts and integrations call the public API: a section of the account
 * page, listing them, created in a modal and revoked
 */
@Component({
  selector: 'oi-api-token-list',
  templateUrl: './api-token-list.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective, TranslatePipe, NgbTooltip, DatetimePipe, LoadingSpinnerComponent]
})
export class ApiTokenListComponent {
  private readonly modalService = inject(ModalService);
  private readonly apiTokenService = inject(ApiTokenService);
  private readonly confirmationService = inject(ConfirmationService);
  private readonly notificationService = inject(NotificationService);

  readonly helpUrl = inject(DocsUrlService).resolve('guide/advanced/oibus-security#api-tokens');
  readonly tokens = signal<Array<ApiTokenDTO> | null>(null);

  constructor() {
    this.load();
  }

  isExpired(token: ApiTokenDTO): boolean {
    return token.expiresAt !== null && DateTime.fromISO(token.expiresAt) <= DateTime.now();
  }

  create() {
    this.modalService.open(CreateApiTokenModalComponent).result.subscribe(() => this.load());
  }

  revoke(token: ApiTokenDTO) {
    this.confirmationService
      .confirm({ messageKey: 'user-settings.api-tokens.confirm-revocation', interpolateParams: { name: token.name }, danger: true })
      .pipe(
        switchMap(() => this.apiTokenService.delete(token.id)),
        tap(() => this.notificationService.success('user-settings.api-tokens.revoked', { name: token.name }))
      )
      .subscribe(() => this.load());
  }

  private load() {
    this.apiTokenService.list().subscribe(tokens => this.tokens.set(tokens));
  }
}
