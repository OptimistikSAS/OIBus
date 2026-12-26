import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter, Router } from '@angular/router';

import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { RegistrationSettingsDTO } from '@oibus/shared/api/engine.model';
import { OIBusCommandDTO } from '@oibus/shared/oia/command.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject, stubRoute } from '../../../test/vitest-create-mock';
import { EngineService } from '../../services/engine.service';
import { OibusCommandService } from '../../services/oibus-command.service';
import { AuditHistoryModalComponent } from '../../shared/audit-history-modal/audit-history-modal.component';
import { ConfirmationService } from '../../shared/confirmation.service';
import { provideCurrentUser } from '../../shared/current-user-testing';
import { MockModalService, provideModalTesting } from '../../shared/mock-modal.service.testing';
import { NotificationService } from '../../shared/notification.service';
import { ServerTrustModalComponent } from '../../shared/server-trust/server-trust-modal/server-trust-modal.component';
import { toPage } from '../../shared/utils/page.utils';
import { OIARegistrationComponent } from './oia-registration.component';
import { OiaCommandDetailsModalComponent } from './oibus-command-details-modal/oia-command-details-modal.component';
import { RegisterOibusModalComponent } from './register-oibus-modal/register-oibus-modal.component';

const registered = testData.oIAnalytics.registration.completed;
const notRegistered: RegistrationSettingsDTO = { ...registered, status: 'NOT_REGISTERED', activationDate: '', activationCode: '' };
const pending: RegistrationSettingsDTO = { ...registered, status: 'PENDING', activationDate: '', activationCode: 'ABC123' };
const commands: Array<OIBusCommandDTO> = [
  { ...testData.oIAnalytics.commands.oIBusList[0], status: 'COMPLETED', completedDate: '2020-03-16T00:00:00.000Z' },
  { ...testData.oIAnalytics.commands.oIBusList[1], status: 'RETRIEVED' }
];

class OIARegistrationComponentTester {
  readonly fixture = TestBed.createComponent(OIARegistrationComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading', { level: 1 }).first();
  readonly registerButton = this.root.getByRole('button', { name: 'Register' });
  readonly unregisterButton = this.root.getByRole('button', { name: 'Unregister' });
  readonly editRegisterButton = this.root.getByRole('button', { name: 'Edit registration' });
  readonly status = this.root.getByCss('#registration-status');
  readonly activationCode = this.root.getByText('ABC123', { exact: true });
  readonly settings = this.root.getByCss('#registration-settings');
  readonly hostLink = this.root.getByRole('link', { name: registered.host });
  readonly commandRows = this.root.getByCss('tbody tr');
  readonly noCommand = this.root.getByText('No command');
  readonly searchButton = this.root.getByRole('button', { name: 'Search' });
  readonly pagination = this.root.getByCss('oi-pagination');

  commandCell(row: number, column: number) {
    return this.commandRows.nth(row).getByCss('td').nth(column);
  }
}

describe('OIARegistrationComponent', () => {
  let engineService: MockObject<EngineService>;
  let oibusCommandService: MockObject<OibusCommandService>;
  let confirmationService: MockObject<ConfirmationService>;
  let notificationService: MockObject<NotificationService>;
  let modalService: MockModalService<
    RegisterOibusModalComponent | OiaCommandDetailsModalComponent | ServerTrustModalComponent | AuditHistoryModalComponent
  >;

  beforeEach(() => {
    engineService = createMock(EngineService);
    oibusCommandService = createMock(OibusCommandService);
    confirmationService = createMock(ConfirmationService);
    notificationService = createMock(NotificationService);

    engineService.getInfo.mockReturnValue(of(testData.engine.oIBusInfo));
    engineService.getRegistrationSettings.mockReturnValue(of(registered));
    engineService.getRegistrationServerTrust.mockReturnValue(of(testData.serverTrust.states.none));
    oibusCommandService.search.mockReturnValue(of(toPage(commands)));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideRouter([]),
        provideModalTesting(),
        provideCurrentUser(),
        { provide: ActivatedRoute, useValue: stubRoute({ queryParams: { types: 'restart-engine' } }) },
        { provide: EngineService, useValue: engineService },
        { provide: OibusCommandService, useValue: oibusCommandService },
        { provide: ConfirmationService, useValue: confirmationService },
        { provide: NotificationService, useValue: notificationService }
      ]
    });
    modalService = TestBed.inject(MockModalService);
  });

  afterEach(() => vi.useRealTimers());

  describe('not registered', () => {
    beforeEach(() => engineService.getRegistrationSettings.mockReturnValue(of(notRegistered)));

    test('should display the register button', async () => {
      const tester = new OIARegistrationComponentTester();

      await expect.element(tester.title).toHaveTextContent('OIAnalytics registration');
      await expect.element(tester.status).toHaveTextContent('Not registered');
      await expect.element(tester.registerButton).toBeInTheDocument();
      await expect.element(tester.unregisterButton).not.toBeInTheDocument();
      await expect.element(tester.settings).not.toBeInTheDocument();
      await expect.element(tester.commandRows).toHaveLength(0);
    });

    test('should register and check the registration again', async () => {
      const fakeModal = createMock(RegisterOibusModalComponent);
      modalService.mockClosedModal(fakeModal);
      const tester = new OIARegistrationComponentTester();
      await expect.element(tester.registerButton).toBeInTheDocument();
      engineService.getRegistrationSettings.mockReturnValue(of(pending));

      await tester.registerButton.click();

      expect(fakeModal.prepare).toHaveBeenCalledWith(notRegistered, 'register', testData.engine.oIBusInfo.ignoreRemoteUpdate);
      expect(notificationService.success).toHaveBeenCalledWith('oia-module.registration.saved');
      await expect.element(tester.activationCode).toBeInTheDocument();
    });

    test('should not check the registration again when the registration is cancelled', async () => {
      modalService.mockDismissedModal(createMock(RegisterOibusModalComponent));
      const tester = new OIARegistrationComponentTester();

      await tester.registerButton.click();

      expect(engineService.getRegistrationSettings).toHaveBeenCalledTimes(1);
      expect(notificationService.success).not.toHaveBeenCalled();
    });
  });

  describe('pending', () => {
    test('should display the activation code', async () => {
      engineService.getRegistrationSettings.mockReturnValue(of(pending));
      const tester = new OIARegistrationComponentTester();

      await expect.element(tester.status).toHaveTextContent('Activation pending');
      await expect.element(tester.activationCode).toBeInTheDocument();
      await expect.element(tester.root.getByRole('button', { name: 'Copy the activation code' })).toBeInTheDocument();
      await expect.element(tester.root.getByText(/^The code expires on/)).toBeInTheDocument();
      await expect.element(tester.registerButton).not.toBeInTheDocument();
      // the settings are shown, but only edited once registered
      await expect.element(tester.settings).toBeInTheDocument();
      await expect.element(tester.editRegisterButton).not.toBeInTheDocument();
    });

    test('should check the registration every 3 seconds until it is no longer pending', async () => {
      vi.useFakeTimers();
      engineService.getRegistrationSettings.mockReturnValue(of(pending));
      const tester = new OIARegistrationComponentTester();
      await vi.advanceTimersByTimeAsync(0);
      expect(engineService.getRegistrationSettings).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(3000);
      expect(engineService.getRegistrationSettings).toHaveBeenCalledTimes(2);

      engineService.getRegistrationSettings.mockReturnValue(of(registered));
      await vi.advanceTimersByTimeAsync(3000);
      expect(engineService.getRegistrationSettings).toHaveBeenCalledTimes(3);
      expect(tester.fixture.componentInstance.registration()).toEqual(registered);

      await vi.advanceTimersByTimeAsync(9000);
      expect(engineService.getRegistrationSettings).toHaveBeenCalledTimes(3);
    });

    test('should unregister and stop checking the registration', async () => {
      vi.useFakeTimers();
      engineService.getRegistrationSettings.mockReturnValue(of(pending));
      engineService.unregister.mockReturnValue(of(undefined));
      confirmationService.confirm.mockReturnValue(of(undefined));
      const tester = new OIARegistrationComponentTester();
      await vi.advanceTimersByTimeAsync(0);
      engineService.getRegistrationSettings.mockReturnValue(of(notRegistered));

      tester.root.getByRole('button', { name: 'Unregister' }).element().dispatchEvent(new MouseEvent('click'));

      expect(confirmationService.confirm).toHaveBeenCalledWith({
        messageKey: 'oia-module.registration.confirm-unregistration',
        danger: true
      });
      expect(engineService.unregister).toHaveBeenCalled();
      expect(notificationService.success).toHaveBeenCalledWith('oia-module.registration.unregistered');
      expect(tester.fixture.componentInstance.registration()).toEqual(notRegistered);
      const calls = engineService.getRegistrationSettings.mock.calls.length;
      await vi.advanceTimersByTimeAsync(9000);
      expect(engineService.getRegistrationSettings).toHaveBeenCalledTimes(calls);
    });
  });

  describe('registered', () => {
    test('should display the registration and the commands', async () => {
      const tester = new OIARegistrationComponentTester();

      await expect.element(tester.hostLink).toHaveAttribute('href', registered.host);
      await expect.element(tester.status).toHaveTextContent('Registered');
      await expect.element(tester.commandRows).toHaveLength(2);
      await expect.element(tester.commandCell(0, 1)).toHaveTextContent(`Upgrade version ${commands[0].id}`);
      await expect.element(tester.commandCell(0, 2)).toHaveTextContent('Completed');
      await expect.element(tester.commandCell(1, 2)).toHaveTextContent('Pending');
      // details only for the completed or errored commands
      await expect.element(tester.commandRows.nth(0).getByRole('button', { name: 'Command details' })).toBeInTheDocument();
      await expect.element(tester.commandRows.nth(1).getByRole('button', { name: 'Command details' })).not.toBeInTheDocument();
      // a single page of commands
      await expect.element(tester.pagination.getByRole('link')).toHaveLength(0);
      expect(oibusCommandService.search).toHaveBeenCalledWith({
        page: 0,
        types: ['restart-engine'],
        status: [],
        start: undefined,
        end: undefined,
        ack: undefined
      });
    });

    test('should paginate the commands on several pages', async () => {
      oibusCommandService.search.mockReturnValue(of({ ...toPage(commands), totalElements: 30, totalPages: 2 }));
      const tester = new OIARegistrationComponentTester();

      await expect.element(tester.pagination).toBeInTheDocument();
    });

    test('should sum up the settings of the registration', async () => {
      engineService.getRegistrationSettings.mockReturnValue(
        of({
          ...registered,
          proxy: { ...registered.proxy, enabled: true, url: 'http://proxy:3128', username: 'proxy-user' },
          commandPermissions: { ...registered.commandPermissions, configureCustomCode: false, diagnostics: false, setpoint: false },
          partialCommandPermissions: []
        })
      );
      const tester = new OIARegistrationComponentTester();

      await expect.element(tester.settings.getByCss('#summary-proxy')).toHaveTextContent('http://proxy:3128 proxy-user');
      // the proxy is reached over HTTP: no certificate is validated
      await expect.element(tester.settings.getByCss('#summary-proxy-certificate-validation')).not.toBeInTheDocument();
      await expect.element(tester.settings.getByCss('#summary-api-gateway')).toHaveTextContent('Disabled');
      await expect.element(tester.settings.getByCss('#summary-permissions-configuration')).toHaveTextContent('Engine settingsData flow');
      await expect.element(tester.settings.getByCss('#summary-permissions-data')).toHaveTextContent('Connect to data sourcesManage cache');
      // OIAnalytics is reached over HTTP: no certificate is validated, and the tokens cross the network in clear
      await expect.element(tester.settings.getByCss('#summary-certificate-validation')).not.toBeInTheDocument();
      await expect
        .element(tester.settings.getByCss('#clear-text-warning'))
        .toHaveTextContent(
          'OIBus talks to OIAnalytics on an http:// host: its tokens, the commands and the data cross the network in clear. Unless ' +
            'OIBus reaches OIAnalytics through a trusted network, unregister and register again on an https:// host.'
        );
    });

    test('should sum up how the certificate of an https:// proxy is validated', async () => {
      engineService.getRegistrationSettings.mockReturnValue(
        of({
          ...registered,
          proxy: {
            ...registered.proxy,
            enabled: true,
            url: 'https://proxy:3128',
            certificateValidation: 'trusted',
            trustedCertificateId: 'ca'
          }
        })
      );
      const tester = new OIARegistrationComponentTester();

      await expect
        .element(tester.settings.getByCss('#summary-proxy-certificate-validation'))
        .toHaveTextContent('Proxy certificate validation: Trusted certificate');
    });

    test('should not show Update version as granted while remote update is disabled', async () => {
      engineService.getInfo.mockReturnValue(of({ ...testData.engine.oIBusInfo, ignoreRemoteUpdate: true }));
      const tester = new OIARegistrationComponentTester();

      await expect.element(tester.settings.getByCss('#summary-permissions-lifecycle .badge')).toHaveLength(1);
      await expect.element(tester.settings.getByCss('#summary-permissions-lifecycle .badge')).toHaveTextContent('Operate');
      await expect.element(tester.settings.getByCss('#summary-remote-update-disabled')).toBeInTheDocument();
    });

    test('should show the validation of the certificate of OIAnalytics with TLS', async () => {
      engineService.getRegistrationSettings.mockReturnValue(
        of({ ...registered, host: 'https://oianalytics.example.com', certificateValidation: 'trusted' as const })
      );
      const tester = new OIARegistrationComponentTester();

      await expect.element(tester.settings.getByCss('#summary-certificate-validation')).toHaveTextContent('Trusted certificate');
      await expect.element(tester.settings.getByCss('#clear-text-warning')).not.toBeInTheDocument();
    });

    test('should show the history of the registration', async () => {
      const fakeModal = createMock(AuditHistoryModalComponent);
      modalService.mockClosedModal(fakeModal);
      const tester = new OIARegistrationComponentTester();

      await tester.root.getByRole('button', { name: 'Registration history' }).click();

      expect(fakeModal.prepare).toHaveBeenCalledWith('oianalytics_registration', registered.id);
    });

    test('should display an empty command list', async () => {
      oibusCommandService.search.mockReturnValue(of(toPage([])));
      const tester = new OIARegistrationComponentTester();

      await expect.element(tester.noCommand).toBeInTheDocument();
      await expect.element(tester.pagination).not.toBeInTheDocument();
    });

    test('should refresh the commands every 10 seconds', async () => {
      vi.useFakeTimers();
      new OIARegistrationComponentTester();
      await vi.advanceTimersByTimeAsync(0);
      expect(oibusCommandService.search).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(10_000);

      expect(oibusCommandService.search).toHaveBeenCalledTimes(2);
    });

    test('should search the commands', async () => {
      const tester = new OIARegistrationComponentTester();
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);

      await tester.searchButton.click();

      expect(navigate).toHaveBeenCalledWith(['.'], {
        queryParams: { types: ['restart-engine'], status: [], page: 0 },
        relativeTo: TestBed.inject(ActivatedRoute)
      });
    });

    test('should display the commands which do not exist anymore on OIAnalytics', async () => {
      oibusCommandService.search.mockReturnValue(
        of(
          toPage<OIBusCommandDTO>([
            { ...commands[0], status: 'DELETED', result: 'South connector created' },
            { ...commands[1], status: 'DELETED', result: null }
          ])
        )
      );
      const tester = new OIARegistrationComponentTester();

      await expect.element(tester.commandCell(0, 2)).toHaveTextContent('Deleted');
      // details only when the command has been executed
      await expect.element(tester.commandRows.nth(0).getByRole('button', { name: 'Command details' })).toBeInTheDocument();
      await expect.element(tester.commandRows.nth(1).getByRole('button', { name: 'Command details' })).not.toBeInTheDocument();
    });

    test('should open the details of a command', async () => {
      const fakeModal = createMock(OiaCommandDetailsModalComponent);
      modalService.mockClosedModal(fakeModal);
      const tester = new OIARegistrationComponentTester();

      await tester.commandRows.nth(0).getByRole('button', { name: 'Command details' }).click();

      expect(fakeModal.prepare).toHaveBeenCalledWith(commands[0]);
    });

    test('should delete a command and refresh the list', async () => {
      confirmationService.confirm.mockReturnValue(of(undefined));
      oibusCommandService.delete.mockReturnValue(of(undefined));
      const tester = new OIARegistrationComponentTester();
      await expect.element(tester.commandRows).toHaveLength(2);
      oibusCommandService.search.mockReturnValue(of(toPage([commands[1]])));

      await tester.commandRows.nth(0).getByRole('button', { name: 'Delete command' }).click();

      expect(confirmationService.confirm).toHaveBeenCalledWith({ messageKey: 'oia-module.commands.confirm-delete', danger: true });
      expect(oibusCommandService.delete).toHaveBeenCalledWith(commands[0]);
      expect(notificationService.success).toHaveBeenCalledWith('oia-module.commands.deleted');
      await expect.element(tester.commandRows).toHaveLength(1);
    });

    test('should edit the registration', async () => {
      const fakeModal = createMock(RegisterOibusModalComponent);
      modalService.mockClosedModal(fakeModal);
      const tester = new OIARegistrationComponentTester();
      await expect.element(tester.hostLink).toBeInTheDocument();
      const updated = { ...registered, host: 'http://updated:4200' };
      engineService.getRegistrationSettings.mockReturnValue(of(updated));

      await tester.editRegisterButton.click();

      expect(fakeModal.prepare).toHaveBeenCalledWith(registered, 'edit', testData.engine.oIBusInfo.ignoreRemoteUpdate);
      expect(notificationService.success).toHaveBeenCalledWith('oia-module.registration.saved');
      await expect.element(tester.root.getByRole('link', { name: 'http://updated:4200' })).toBeInTheDocument();
    });

    test('should unregister', async () => {
      engineService.unregister.mockReturnValue(of(undefined));
      confirmationService.confirm.mockReturnValue(of(undefined));
      const tester = new OIARegistrationComponentTester();
      await expect.element(tester.hostLink).toBeInTheDocument();
      engineService.getRegistrationSettings.mockReturnValue(of(notRegistered));

      await tester.unregisterButton.click();

      await expect.element(tester.registerButton).toBeInTheDocument();
      await expect.element(tester.commandRows).toHaveLength(0);
    });
  });

  describe('identity of OIAnalytics', () => {
    const { unknownRefused } = testData.serverTrust.states;

    test('should show nothing when there is nothing to review', async () => {
      const tester = new OIARegistrationComponentTester();

      await expect.element(tester.hostLink).toBeInTheDocument();
      await vi.waitFor(() => expect(engineService.getRegistrationServerTrust).toHaveBeenCalled());
      await expect.element(tester.root.getByRole('heading', { name: 'Identity of OIAnalytics' })).not.toBeInTheDocument();
    });

    test('should not read the identity of OIAnalytics when OIBus is not registered', async () => {
      engineService.getRegistrationSettings.mockReturnValue(of(notRegistered));
      const tester = new OIARegistrationComponentTester();

      await expect.element(tester.registerButton).toBeInTheDocument();
      expect(engineService.getRegistrationServerTrust).not.toHaveBeenCalled();
    });

    test('should review the identity OIAnalytics presented, and trust it', async () => {
      engineService.getRegistrationServerTrust.mockReturnValue(of(unknownRefused));
      engineService.trustRegistrationServerIdentity.mockReturnValue(of(undefined));
      const trustModal = createMock(ServerTrustModalComponent);
      modalService.mockClosedModal(trustModal, 'trust');
      const tester = new OIARegistrationComponentTester();

      await expect.element(tester.root.getByRole('heading', { name: 'Identity of OIAnalytics' })).toBeInTheDocument();
      await expect.element(tester.root.getByCss('#server-not-trusted')).toMatchTextContent(/OIBus refused to connect to OIAnalytics/);
      await tester.root.getByRole('button', { name: 'Review and trust' }).click();

      expect(trustModal.prepare).toHaveBeenCalledWith('review', unknownRefused.pending, null);
      expect(engineService.trustRegistrationServerIdentity).toHaveBeenCalledWith(unknownRefused.pending!.identity.fingerprint);
      expect(notificationService.success).toHaveBeenCalledWith('oia-module.registration.server-trust.trusted');
    });

    test('should not trust the identity of OIAnalytics when the review is cancelled', async () => {
      engineService.getRegistrationServerTrust.mockReturnValue(of(unknownRefused));
      modalService.mockDismissedModal(createMock(ServerTrustModalComponent));
      const tester = new OIARegistrationComponentTester();

      await tester.root.getByRole('button', { name: 'Review and trust' }).click();

      expect(engineService.trustRegistrationServerIdentity).not.toHaveBeenCalled();
    });
  });
});
