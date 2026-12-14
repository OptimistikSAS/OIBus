import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { UserSessionDTO } from '@oibus/shared/internal/user-session.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { UserSessionService } from '../../services/user-session.service';
import { ConfirmationService } from '../../shared/confirmation.service';
import { CurrentUserService } from '../../shared/current-user.service';
import { provideNgbConfigTesting } from '../../shared/form/oi-ngb-testing';
import { NotificationService } from '../../shared/notification.service';
import { SessionsModalComponent } from './sessions-modal.component';

class SessionsModalComponentTester {
  readonly fixture = TestBed.createComponent(SessionsModalComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly headers = this.root.getByCss('thead th');
  readonly rows = this.root.getByCss('tbody tr');
  readonly allUsers = this.root.getByLabelText('Show the sessions of all users');

  row(index: number) {
    return this.rows.nth(index);
  }
}

describe('SessionsModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;
  let userSessionService: MockObject<UserSessionService>;
  let currentUserService: MockObject<CurrentUserService>;
  let confirmationService: MockObject<ConfirmationService>;
  let notificationService: MockObject<NotificationService>;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    userSessionService = createMock(UserSessionService);
    currentUserService = createMock(CurrentUserService);
    confirmationService = createMock(ConfirmationService);
    notificationService = createMock(NotificationService);
    userSessionService.list.mockReturnValue(of(testData.userSessions.list));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideNgbConfigTesting(),
        { provide: NgbActiveModal, useValue: activeModal },
        { provide: UserSessionService, useValue: userSessionService },
        { provide: CurrentUserService, useValue: currentUserService },
        { provide: ConfirmationService, useValue: confirmationService },
        { provide: NotificationService, useValue: notificationService }
      ]
    });
  });

  test('should list the sessions of the current user, telling the current one', async () => {
    const tester = new SessionsModalComponentTester();

    await expect.element(tester.rows).toHaveLength(2);
    expect(userSessionService.list).toHaveBeenCalledWith(false);
    await expect.element(tester.headers).toHaveLength(5);
    await expect
      .element(tester.row(0))
      .toHaveTextContent('Firefox · WindowsThis session14 Dec 2026, 09:0014 Dec 2026, 10:30192.168.1.1021 Dec 2026, 09:00');
    // never used after signing in: the sign-in is its last use
    await expect.element(tester.row(1)).toHaveTextContent('Unknown browser13 Dec 2026, 09:0013 Dec 2026, 09:0010.0.0.520 Dec 2026, 09:00');
  });

  test('should list the sessions of every user, with their user', async () => {
    const tester = new SessionsModalComponentTester();
    await expect.element(tester.rows).toHaveLength(2);

    await tester.allUsers.click();

    expect(userSessionService.list).toHaveBeenLastCalledWith(true);
    await expect.element(tester.headers).toHaveLength(6);
    await expect
      .element(tester.row(0))
      .toHaveTextContent('AdminFirefox · WindowsThis session14 Dec 2026, 09:0014 Dec 2026, 10:30192.168.1.1021 Dec 2026, 09:00');
  });

  test('should tell when there is no session', async () => {
    userSessionService.list.mockReturnValue(of([]));
    const tester = new SessionsModalComponentTester();

    await expect.element(tester.root.getByText('No active session')).toBeVisible();
  });

  test('should end another session once confirmed, then list the sessions again', async () => {
    confirmationService.confirm.mockReturnValue(of(undefined));
    userSessionService.end.mockReturnValue(of(undefined));
    const tester = new SessionsModalComponentTester();

    await tester.row(1).getByRole('button', { name: 'End the session' }).click();

    expect(confirmationService.confirm).toHaveBeenCalledWith({
      messageKey: 'user-settings.sessions.confirm-end',
      interpolateParams: { user: 'Admin' },
      danger: true
    });
    expect(userSessionService.end).toHaveBeenCalledWith('sessionId2');
    expect(notificationService.success).toHaveBeenCalledWith('user-settings.sessions.ended', { user: 'Admin' });
    expect(userSessionService.list).toHaveBeenCalledTimes(2);
    expect(currentUserService.logout).not.toHaveBeenCalled();
  });

  test('should sign out once the current session is ended', async () => {
    confirmationService.confirm.mockReturnValue(of(undefined));
    userSessionService.end.mockReturnValue(of(undefined));
    const tester = new SessionsModalComponentTester();

    await tester.row(0).getByRole('button', { name: 'End the session' }).click();

    expect(confirmationService.confirm).toHaveBeenCalledWith({
      messageKey: 'user-settings.sessions.confirm-end-current',
      interpolateParams: { user: 'Admin' },
      danger: true
    });
    expect(userSessionService.end).toHaveBeenCalledWith('sessionId1');
    expect(currentUserService.logout).toHaveBeenCalled();
    expect(notificationService.success).not.toHaveBeenCalled();
  });

  test('should show the user agent of a session it does not recognise', async () => {
    const session: UserSessionDTO = { ...testData.userSessions.list[0], userAgent: 'curl/8.7.1' };
    userSessionService.list.mockReturnValue(of([session]));
    const tester = new SessionsModalComponentTester();

    await expect
      .element(tester.row(0))
      .toHaveTextContent('curl/8.7.1This session14 Dec 2026, 09:0014 Dec 2026, 10:30192.168.1.1021 Dec 2026, 09:00');
  });

  test('should close', async () => {
    const tester = new SessionsModalComponentTester();

    await tester.root.getByRole('button', { name: 'Close' }).first().click();

    expect(activeModal.close).toHaveBeenCalled();
  });
});
