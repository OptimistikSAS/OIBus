import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';

import { NgbActiveModal, NgbCollapse } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { switchMap } from 'rxjs';

import { PASSWORD_CHANGED_PARAM } from '../../auth/authentication.guard';
import { UserSettingsService } from '../../services/user-settings.service';
import { CurrentUserService } from '../../shared/current-user.service';
import {
  ChangePasswordFieldsComponent,
  createChangePasswordForm,
  toChangePasswordCommand
} from '../change-password-fields/change-password-fields.component';

/**
 * Changes the password of the current user from their account page. A user who must change it first does it on the
 * password change page instead, which can't be left without changing it. Changing it ends every session of the user,
 * the current one included: the user signs in again with the new one.
 */
@Component({
  selector: 'oi-change-password-modal',
  templateUrl: './change-password-modal.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, TranslateDirective, NgbCollapse, ReactiveFormsModule, ChangePasswordFieldsComponent]
})
export class ChangePasswordModalComponent {
  private modal = inject(NgbActiveModal);
  private currentUserService = inject(CurrentUserService);
  private userSettingsService = inject(UserSettingsService);

  readonly form = createChangePasswordForm(inject(NonNullableFormBuilder));
  readonly error = signal(false);

  save() {
    if (!this.form.valid) {
      return;
    }

    this.error.set(false);
    const command = toChangePasswordCommand(this.form);
    this.userSettingsService
      .currentUser()
      .pipe(switchMap(user => this.userSettingsService.updatePassword(user.id, command)))
      .subscribe({
        next: () => this.currentUserService.logout(`/login?${PASSWORD_CHANGED_PARAM}=true`),
        error: () => this.error.set(true)
      });
  }

  cancel() {
    this.modal.dismiss();
  }
}
