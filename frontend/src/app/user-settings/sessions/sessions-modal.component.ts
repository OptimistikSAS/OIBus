import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';

import { NgbActiveModal, NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { switchMap } from 'rxjs';

import { UserSessionDTO } from '@oibus/shared/internal/user-session.model';

import { UserSessionService } from '../../services/user-session.service';
import { ConfirmationService } from '../../shared/confirmation.service';
import { CurrentUserService } from '../../shared/current-user.service';
import { DatetimePipe } from '../../shared/datetime.pipe';
import { DocsUrlService } from '../../shared/docs-url.service';
import { LoadingSpinnerComponent } from '../../shared/loading-spinner/loading-spinner.component';
import { NotificationService } from '../../shared/notification.service';
import { describeUserAgent } from './user-agent';

/**
 * The active sessions of the web UI, opened from the account menu: those of the current user, or of every user, any of
 * which can be ended. Ending the current session signs the user out
 */
@Component({
  selector: 'oi-sessions-modal',
  templateUrl: './sessions-modal.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective, TranslatePipe, NgbTooltip, DatetimePipe, LoadingSpinnerComponent]
})
export class SessionsModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly userSessionService = inject(UserSessionService);
  private readonly currentUserService = inject(CurrentUserService);
  private readonly confirmationService = inject(ConfirmationService);
  private readonly notificationService = inject(NotificationService);

  readonly helpUrl = inject(DocsUrlService).resolve('guide/advanced/oibus-security#sessions');
  readonly allUsers = signal(false);
  readonly sessions = signal<Array<UserSessionDTO> | null>(null);
  readonly describeUserAgent = describeUserAgent;

  constructor() {
    this.load();
  }

  showAllUsers(allUsers: boolean) {
    this.allUsers.set(allUsers);
    this.load();
  }

  end(session: UserSessionDTO) {
    this.confirmationService
      .confirm({
        messageKey: session.current ? 'user-settings.sessions.confirm-end-current' : 'user-settings.sessions.confirm-end',
        interpolateParams: { user: session.user.friendlyName },
        danger: true
      })
      .pipe(switchMap(() => this.userSessionService.end(session.id)))
      .subscribe(() => {
        if (session.current) {
          // the token of the session is refused from now on
          this.currentUserService.logout();
          return;
        }
        this.notificationService.success('user-settings.sessions.ended', { user: session.user.friendlyName });
        this.load();
      });
  }

  close() {
    this.modal.close();
  }

  private load() {
    this.sessions.set(null);
    this.userSessionService.list(this.allUsers()).subscribe(sessions => this.sessions.set(sessions));
  }
}
