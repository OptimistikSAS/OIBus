import { TestBed } from '@angular/core/testing';

import { of } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { UserDTO } from '@oibus/shared/internal/user.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { ApiTokenService } from '../../services/api-token.service';
import { UserSessionService } from '../../services/user-session.service';
import { UserSettingsService } from '../../services/user-settings.service';
import { provideCurrentUser } from '../../shared/current-user-testing';
import { provideNgbConfigTesting } from '../../shared/form/oi-ngb-testing';
import { MockModalService, provideModalTesting } from '../../shared/mock-modal.service.testing';
import { ChangePasswordModalComponent } from '../change-password-modal/change-password-modal.component';
import { EditUserSettingsComponent } from '../edit-user-settings/edit-user-settings.component';
import { AccountComponent } from './account.component';

class AccountComponentTester {
  readonly fixture = TestBed.createComponent(AccountComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading', { level: 1 });
  readonly userInfo = this.root.getByCss('#user-info dl');
  readonly sections = this.root.getByRole('heading', { level: 5 });
  readonly editButton = this.root.getByRole('button', { name: 'Edit' });
  readonly changePasswordButton = this.root.getByRole('button', { name: 'Change password' });
}

describe('AccountComponent', () => {
  let tester: AccountComponentTester;
  let userSettingsService: MockObject<UserSettingsService>;

  const user: UserDTO = { ...testData.users.list[0], firstName: 'Ada', lastName: null, theme: 'dark' };

  beforeEach(() => {
    userSettingsService = createMock(UserSettingsService);
    userSettingsService.currentUser.mockReturnValue(of(user));
    const userSessionService = createMock(UserSessionService);
    userSessionService.list.mockReturnValue(of(testData.userSessions.list));
    const apiTokenService = createMock(ApiTokenService);
    apiTokenService.list.mockReturnValue(of(testData.apiTokens.list));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideNgbConfigTesting(),
        provideCurrentUser(),
        provideModalTesting(),
        { provide: UserSettingsService, useValue: userSettingsService },
        { provide: UserSessionService, useValue: userSessionService },
        { provide: ApiTokenService, useValue: apiTokenService }
      ]
    });

    tester = new AccountComponentTester();
  });

  test('should show the user, their sessions and their API tokens', async () => {
    await expect.element(tester.title).toHaveTextContent('My account');
    await expect
      .element(tester.userInfo)
      .toHaveTextContent(`Login${user.login}First nameAdaLast name–TimezoneEurope/ParisLanguageEnglishThemeDark`);
    expect(tester.sections.elements().map(section => section.textContent)).toEqual(['User information', 'Sessions', 'API tokens']);
  });

  test('should edit the settings of the user, asking before closing them with unsaved changes, and show them again', async () => {
    const modalService = TestBed.inject(MockModalService<EditUserSettingsComponent>);
    const settings = createMock(EditUserSettingsComponent);
    settings.canDismiss.mockReturnValue(false);
    modalService.mockClosedModal(settings);
    const open = vi.spyOn(modalService, 'open');
    await expect.element(tester.userInfo).toBeVisible();

    await tester.editButton.click();

    expect(open).toHaveBeenCalledWith(EditUserSettingsComponent, expect.objectContaining({ backdrop: 'static' }));
    expect(open.mock.calls[0][1]!.beforeDismiss!()).toBe(false);
    expect(userSettingsService.currentUser).toHaveBeenCalledTimes(2);
  });

  test('should change the password of the user', async () => {
    const modalService = TestBed.inject(MockModalService<ChangePasswordModalComponent>);
    modalService.mockClosedModal(createMock(ChangePasswordModalComponent));
    const open = vi.spyOn(modalService, 'open');

    await tester.changePasswordButton.click();

    expect(open).toHaveBeenCalledWith(ChangePasswordModalComponent, { size: 'sm', backdrop: 'static' });
  });
});
