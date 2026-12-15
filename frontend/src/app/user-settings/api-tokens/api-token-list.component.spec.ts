import { TestBed } from '@angular/core/testing';

import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { ApiTokenDTO } from '@oibus/shared/internal/api-token.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { ApiTokenService } from '../../services/api-token.service';
import { ConfirmationService } from '../../shared/confirmation.service';
import { provideCurrentUser } from '../../shared/current-user-testing';
import { provideNgbConfigTesting } from '../../shared/form/oi-ngb-testing';
import { MockModalService, provideModalTesting } from '../../shared/mock-modal.service.testing';
import { NotificationService } from '../../shared/notification.service';
import { ApiTokenListComponent } from './api-token-list.component';
import { CreateApiTokenModalComponent } from './create-api-token-modal.component';

class ApiTokenListComponentTester {
  readonly fixture = TestBed.createComponent(ApiTokenListComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly rows = this.root.getByCss('tbody tr');
  readonly createButton = this.root.getByRole('button', { name: 'Create a token' });

  row(index: number) {
    return this.rows.nth(index);
  }
}

describe('ApiTokenListComponent', () => {
  let apiTokenService: MockObject<ApiTokenService>;
  let confirmationService: MockObject<ConfirmationService>;
  let notificationService: MockObject<NotificationService>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-09T10:00:00.000Z'));
    apiTokenService = createMock(ApiTokenService);
    confirmationService = createMock(ConfirmationService);
    notificationService = createMock(NotificationService);
    apiTokenService.list.mockReturnValue(of(testData.apiTokens.list));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideNgbConfigTesting(),
        provideCurrentUser(),
        provideModalTesting(),
        { provide: ApiTokenService, useValue: apiTokenService },
        { provide: ConfirmationService, useValue: confirmationService },
        { provide: NotificationService, useValue: notificationService }
      ]
    });
  });

  afterEach(() => vi.useRealTimers());

  test('should list the tokens of the user, without their secret', async () => {
    const tester = new ApiTokenListComponentTester();

    await expect.element(tester.rows).toHaveLength(2);
    await expect.element(tester.row(0)).toHaveTextContent('Export scriptoibus_AbCdEf…read:config 1 Mar 2027 8 Dec 2026, 11:00');
    await expect
      .element(tester.row(1))
      .toHaveTextContent('Supervision pushoibus_GhIjKl…read:configoperate:oibuspush:contentNeverNever used');
  });

  test('should show the expired tokens', async () => {
    const expired: ApiTokenDTO = { ...testData.apiTokens.list[0], expiresAt: '2026-12-01T00:00:00.000Z' };
    apiTokenService.list.mockReturnValue(of([expired]));
    const tester = new ApiTokenListComponentTester();

    await expect.element(tester.row(0).getByText('Expired')).toBeVisible();
  });

  test('should tell when the user has no token', async () => {
    apiTokenService.list.mockReturnValue(of([]));
    const tester = new ApiTokenListComponentTester();

    await expect.element(tester.root.getByText('No API token yet')).toBeVisible();
  });

  test('should create a token, then list the tokens again', async () => {
    const tester = new ApiTokenListComponentTester();
    const modalService = TestBed.inject(MockModalService<CreateApiTokenModalComponent>);
    modalService.mockClosedModal(createMock(CreateApiTokenModalComponent), testData.apiTokens.list[0]);
    const open = vi.spyOn(modalService, 'open');

    await tester.createButton.click();

    expect(open).toHaveBeenCalledWith(CreateApiTokenModalComponent);
    expect(apiTokenService.list).toHaveBeenCalledTimes(2);
  });

  test('should revoke a token once confirmed', async () => {
    confirmationService.confirm.mockReturnValue(of(undefined));
    apiTokenService.delete.mockReturnValue(of(undefined));
    const tester = new ApiTokenListComponentTester();

    await tester.row(0).getByRole('button', { name: 'Revoke' }).click();

    expect(confirmationService.confirm).toHaveBeenCalledWith({
      messageKey: 'user-settings.api-tokens.confirm-revocation',
      interpolateParams: { name: 'Export script' },
      danger: true
    });
    expect(apiTokenService.delete).toHaveBeenCalledWith('apiTokenId1');
    expect(notificationService.success).toHaveBeenCalledWith('user-settings.api-tokens.revoked', { name: 'Export script' });
    expect(apiTokenService.list).toHaveBeenCalledTimes(2);
  });
});
