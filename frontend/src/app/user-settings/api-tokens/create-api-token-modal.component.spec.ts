import { Clipboard } from '@angular/cdk/clipboard';
import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { CreatedApiTokenDTO } from '@oibus/shared/internal/api-token.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { ApiTokenService } from '../../services/api-token.service';
import { provideCurrentUser } from '../../shared/current-user-testing';
import { DefaultValidationErrorsComponent } from '../../shared/default-validation-errors/default-validation-errors.component';
import { provideNgbConfigTesting } from '../../shared/form/oi-ngb-testing';
import { NotificationService } from '../../shared/notification.service';
import { CreateApiTokenModalComponent } from './create-api-token-modal.component';

class CreateApiTokenModalComponentTester {
  readonly fixture = TestBed.createComponent(CreateApiTokenModalComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly name = this.root.getByLabelText('Name');
  readonly readConfig = this.root.getByRole('checkbox', { name: /^Configuration read:config/ });
  readonly readLogs = this.root.getByRole('checkbox', { name: /^Logs read:logs/ });
  readonly writeDataFlow = this.root.getByRole('checkbox', { name: /^Data flow write:data-flow/ });
  readonly pushContent = this.root.getByRole('checkbox', { name: /^Push content push:content/ });
  preset(name: string) {
    return this.root.getByRole('button', { name, exact: true });
  }
  readonly expiry = this.root.getByLabelText('Expiry', { exact: true });
  readonly customExpiry = this.root.getByCss('oi-datetimepicker');
  readonly createButton = this.root.getByRole('button', { name: 'Create a token' });
  readonly secret = this.root.getByLabelText('Secret');
  readonly copyButton = this.root.getByRole('button', { name: 'Copy the secret' });
  readonly doneButton = this.root.getByRole('button', { name: 'Done' });
}

describe('CreateApiTokenModalComponent', () => {
  let tester: CreateApiTokenModalComponentTester;
  let activeModal: MockObject<NgbActiveModal>;
  let apiTokenService: MockObject<ApiTokenService>;
  let notificationService: MockObject<NotificationService>;
  let clipboard: MockObject<Clipboard>;
  const created: CreatedApiTokenDTO = { token: testData.apiTokens.list[0], secret: 'oibus_secret' };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-09T10:00:00.000Z'));
    activeModal = createMock(NgbActiveModal);
    apiTokenService = createMock(ApiTokenService);
    notificationService = createMock(NotificationService);
    clipboard = createMock(Clipboard);
    apiTokenService.create.mockReturnValue(of(created));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideNgbConfigTesting(),
        provideCurrentUser(),
        { provide: NgbActiveModal, useValue: activeModal },
        { provide: ApiTokenService, useValue: apiTokenService },
        { provide: NotificationService, useValue: notificationService },
        { provide: Clipboard, useValue: clipboard }
      ]
    });

    TestBed.createComponent(DefaultValidationErrorsComponent);
    tester = new CreateApiTokenModalComponentTester();
  });

  afterEach(() => vi.useRealTimers());

  test('should create a token reading the configuration expiring in 90 days by default, then show its secret once', async () => {
    await expect.element(tester.readConfig).toBeChecked();
    await expect.element(tester.readLogs).not.toBeChecked();
    await expect.element(tester.expiry).toHaveDisplayValue('90 days');

    await tester.name.fill(' Export script ');
    await tester.createButton.click();

    expect(apiTokenService.create).toHaveBeenCalledWith({
      name: 'Export script',
      scopes: ['read:config'],
      // 90 days after now, the clock going on while the test runs
      expiresAt: expect.stringMatching(/^2027-03-09T10:00:/)
    });
    await expect.element(tester.secret).toHaveValue('oibus_secret');
    await expect
      .element(tester.root.getByRole('alert'))
      .toHaveTextContent('Copy the secret of the token now: it is not stored, and will not be shown again.');

    await tester.copyButton.click();
    expect(clipboard.copy).toHaveBeenCalledWith('oibus_secret');
    expect(notificationService.success).toHaveBeenCalledWith('user-settings.api-tokens.secret-copied');

    await tester.doneButton.click();
    expect(activeModal.close).toHaveBeenCalledWith(created.token);
  });

  test('should create a token with the chosen scopes, which never expires', async () => {
    await tester.name.fill('Supervision');
    await tester.writeDataFlow.click();
    await tester.pushContent.click();
    await tester.expiry.selectOptions('Never expires');
    await tester.createButton.click();

    expect(apiTokenService.create).toHaveBeenCalledWith({
      name: 'Supervision',
      scopes: ['read:config', 'write:data-flow', 'push:content'],
      expiresAt: null
    });
  });

  test('should tick the scopes of a preset, and only them', async () => {
    await tester.name.fill('Supervision');
    await tester.pushContent.click();
    await tester.preset('Monitoring').click();
    await tester.createButton.click();
    expect(apiTokenService.create).toHaveBeenLastCalledWith({
      name: 'Supervision',
      scopes: ['read:config', 'read:metrics', 'read:logs', 'operate:oibus'],
      expiresAt: expect.any(String)
    });
  });

  test('should offer a preset for the other usual tokens', async () => {
    await tester.preset('Read only').click();
    await expect.element(tester.readLogs).toBeChecked();
    await expect.element(tester.writeDataFlow).not.toBeChecked();

    await tester.preset('Full configuration').click();
    await expect.element(tester.writeDataFlow).toBeChecked();
    await expect.element(tester.pushContent).not.toBeChecked();

    await tester.preset('Push content').click();
    await expect.element(tester.pushContent).toBeChecked();
    await expect.element(tester.readConfig).not.toBeChecked();
  });

  test('should create a token expiring on a chosen date, in the future', async () => {
    await tester.name.fill('Supervision');
    await tester.expiry.selectOptions('Custom date');

    await tester.customExpiry.fillWithDate('01/12/2026', '10', '00');
    await tester.createButton.click();
    await expect.element(tester.root.getByText('The expiry date must be in the future')).toBeVisible();
    expect(apiTokenService.create).not.toHaveBeenCalled();

    await tester.customExpiry.fillWithDate('01/06/2027', '12', '00');
    await tester.createButton.click();
    expect(apiTokenService.create).toHaveBeenCalledWith({
      name: 'Supervision',
      scopes: ['read:config'],
      expiresAt: '2027-06-01T10:00:00.000Z'
    });
  });

  test('should require a name and a scope', async () => {
    await tester.readConfig.click();
    await tester.createButton.click();

    await expect.element(tester.root.getByText('This field is required')).toBeVisible();
    await expect.element(tester.root.getByText('Select at least one scope')).toBeVisible();
    expect(apiTokenService.create).not.toHaveBeenCalled();
  });

  test('should be dismissed when cancelled', async () => {
    await tester.root.getByRole('button', { name: 'Cancel' }).click();

    expect(activeModal.dismiss).toHaveBeenCalled();
  });
});
