import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';

import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { UserSettingsService } from '../../services/user-settings.service';
import { LoadingSpinnerComponent } from '../../shared/loading-spinner/loading-spinner.component';
import { ModalService } from '../../shared/modal.service';
import { ApiTokenListComponent } from '../api-tokens/api-token-list.component';
import { ChangePasswordModalComponent } from '../change-password-modal/change-password-modal.component';
import { EditUserSettingsComponent, languageDisplayName } from '../edit-user-settings/edit-user-settings.component';
import { SessionListComponent } from '../sessions/session-list.component';

/**
 * The account of the current user, opened from the account menu: their settings, edited and their password changed in
 * modals, their sessions of the web UI, and their API tokens
 */
@Component({
  selector: 'oi-account',
  templateUrl: './account.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective, TranslatePipe, LoadingSpinnerComponent, SessionListComponent, ApiTokenListComponent]
})
export class AccountComponent {
  private readonly modalService = inject(ModalService);
  private readonly userSettingsService = inject(UserSettingsService);

  private readonly userResource = rxResource({ stream: () => this.userSettingsService.currentUser() });
  /** The current user, kept while it is reloaded after an edition */
  readonly user = computed(() => (this.userResource.hasValue() ? this.userResource.value() : undefined));

  readonly languageDisplayName = languageDisplayName;

  /** Edits the settings of the user, asking before closing them with unsaved changes */
  edit() {
    let settings: EditUserSettingsComponent | null = null;
    const modal = this.modalService.open(EditUserSettingsComponent, {
      backdrop: 'static',
      beforeDismiss: () => settings?.canDismiss() ?? true
    });
    settings = modal.componentInstance;
    modal.result.subscribe(() => this.userResource.reload());
  }

  changePassword() {
    this.modalService.open(ChangePasswordModalComponent, { size: 'sm', backdrop: 'static' });
  }
}
