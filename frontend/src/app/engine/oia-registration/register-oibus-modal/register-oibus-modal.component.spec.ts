import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { RegistrationSettingsCommandDTO } from '@oibus/shared/api/engine.model';
import { ServerIdentity } from '@oibus/shared/domain/server-identity.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import testData from '../../../../test/test-data';
import { createMock, MockObject } from '../../../../test/vitest-create-mock';
import { CertificateCreator } from '../../../certificates/certificate-creator.service';
import { CertificateService } from '../../../services/certificate.service';
import { EngineService } from '../../../services/engine.service';
import { DefaultValidationErrorsComponent } from '../../../shared/default-validation-errors/default-validation-errors.component';
import { chooseSelectOrCreateEntry, selectOrCreateEntryNames } from '../../../shared/form/select-or-create/select-or-create.testing';
import { NotificationService } from '../../../shared/notification.service';
import { RegisterOibusModalComponent } from './register-oibus-modal.component';

const registration = testData.oIAnalytics.registration.completed;

class RegisterOibusModalComponentTester {
  readonly fixture = TestBed.createComponent(RegisterOibusModalComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly host = this.root.getByLabelText('Host');
  readonly certificateValidation = this.root.getByLabelText('Server certificate validation');
  readonly trustedCertificate = this.root.getByLabelText('Trusted certificate', { exact: true });
  readonly useProxy = this.root.getByLabelText('Use a proxy');
  readonly proxyUrl = this.root.getByLabelText('Proxy URL');
  readonly proxyPassword = this.root.getByLabelText('Password', { exact: true });
  readonly proxyCertificateValidation = this.root.getByLabelText('Proxy certificate validation');
  readonly useApiGateway = this.root.getByLabelText('Use API Gateway');
  readonly apiGatewayHeaderValue = this.root.getByLabelText('Secret Header Value');
  readonly commandRefreshInterval = this.root.getByLabelText('Command retrieve interval (from OIAnalytics)');
  readonly updateVersion = this.root.getByRole('switch', { name: 'Update version' });
  readonly operate = this.root.getByRole('switch', { name: 'Operate' });
  readonly configureDataFlow = this.root.getByRole('switch', { name: 'Data flow' });
  readonly manageCertificates = this.root.getByRole('switch', { name: 'Manage certificates' });
  readonly diagnostics = this.root.getByRole('switch', { name: 'Diagnostics' });
  readonly permissions = this.root.getByCss('[formgroupname="commandPermissions"] input[role="switch"]');
  readonly lifecycleGroup = this.root.getByRole('checkbox', { name: 'Lifecycle', exact: true });
  readonly configurationGroup = this.root.getByRole('checkbox', { name: 'Configuration', exact: true });
  readonly securityGroup = this.root.getByRole('checkbox', { name: 'Security', exact: true });
  readonly dataGroup = this.root.getByRole('checkbox', { name: 'Data and equipment', exact: true });
  readonly remoteUpdateDisabled = this.root.getByCss('#remote-update-disabled');
  readonly testButton = this.root.getByRole('button', { name: 'Test connection' });
  readonly testSuccess = this.root.getByCss('#test-success');
  readonly testError = this.root.getByCss('#test-error');
  readonly saveButton = this.root.getByRole('button', { name: 'Save' });
  readonly cancelButton = this.root.getByRole('button', { name: 'Cancel' });
}

describe('RegisterOibusModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;
  let engineService: MockObject<EngineService>;
  let notificationService: MockObject<NotificationService>;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    engineService = createMock(EngineService);
    notificationService = createMock(NotificationService);
    engineService.register.mockReturnValue(of(undefined));
    engineService.editRegistrationSettings.mockReturnValue(of(undefined));
    engineService.testOIAnalyticsConnection.mockReturnValue(of({ items: [] }));
    // the platform the settings of the proxy are shown for
    engineService.getInfo.mockReturnValue(of(testData.engine.oIBusInfo));
    const certificateService = createMock(CertificateService);
    certificateService.list.mockReturnValue(
      of([
        { ...testData.certificates.list[0], id: 'presented', name: 'Presented', kind: 'key-pair' as const },
        { ...testData.certificates.list[1], id: 'trusted', name: 'OIAnalytics CA', kind: 'trusted' as const, purposes: ['trust' as const] },
        // never offered: revoked
        {
          ...testData.certificates.list[1],
          id: 'revoked',
          name: 'Revoked CA',
          kind: 'trusted' as const,
          purposes: ['trust' as const],
          status: 'revoked' as const
        }
      ])
    );
    const certificateCreator = createMock(CertificateCreator, { created: signal([]) });
    certificateCreator.creatorFor.mockImplementation(CertificateCreator.prototype.creatorFor.bind(certificateCreator));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        { provide: NgbActiveModal, useValue: activeModal },
        { provide: EngineService, useValue: engineService },
        { provide: CertificateService, useValue: certificateService },
        { provide: CertificateCreator, useValue: certificateCreator },
        { provide: NotificationService, useValue: notificationService }
      ]
    });
    TestBed.createComponent(DefaultValidationErrorsComponent);
  });

  function expectedCommand(overrides: Partial<RegistrationSettingsCommandDTO> = {}): RegistrationSettingsCommandDTO {
    return {
      host: registration.host,
      certificateValidation: registration.certificateValidation,
      trustedCertificateId: registration.trustedCertificateId,
      // the settings of the proxy that do not apply are left out
      proxy: { enabled: false },
      useApiGateway: registration.useApiGateway,
      apiGatewayHeaderKey: '',
      apiGatewayHeaderValue: '',
      apiGatewayBaseEndpoint: '',
      commandRefreshInterval: registration.commandRefreshInterval,
      commandRetryInterval: registration.commandRetryInterval,
      messageRetryInterval: registration.messageRetryInterval,
      commandPermissions: registration.commandPermissions,
      ...overrides
    };
  }

  test('should validate the certificate of OIAnalytics against a trusted certificate', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare({ ...registration, host: 'https://oia' }, 'register', false);

    await expect.element(tester.certificateValidation).toHaveDisplayValue('Standard');
    await expect.element(tester.trustedCertificate).not.toBeInTheDocument();
    await tester.certificateValidation.selectOptions('Trusted certificate');
    expect(await selectOrCreateEntryNames(tester.trustedCertificate)).toEqual(['OIAnalytics CA', 'Import a trusted certificate...']);
    await chooseSelectOrCreateEntry(tester.trustedCertificate, 'OIAnalytics CA');
    await tester.saveButton.click();

    expect(engineService.register).toHaveBeenCalledWith(
      expectedCommand({ host: 'https://oia', certificateValidation: 'trusted', trustedCertificateId: 'trusted' })
    );
  });

  test('should not validate the certificate of OIAnalytics without TLS', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(
      { ...registration, host: 'https://oia', certificateValidation: 'trusted', trustedCertificateId: 'trusted' },
      'register',
      false
    );
    await expect.element(tester.trustedCertificate).toBeInTheDocument();

    await tester.host.fill('http://oia');

    await expect.element(tester.certificateValidation).not.toBeInTheDocument();
    await expect.element(tester.trustedCertificate).not.toBeInTheDocument();
    await tester.saveButton.click();
    expect(engineService.register).toHaveBeenCalledWith(
      expectedCommand({ host: 'http://oia', certificateValidation: 'standard', trustedCertificateId: null })
    );
  });

  test('should warn while the tokens would cross the network in clear, without refusing the host', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare({ ...registration, host: 'https://oia' }, 'register', false);
    const warning = tester.root.getByText('With an http:// host, the tokens of OIBus', { exact: false });
    await expect.element(tester.host).toHaveValue('https://oia');
    await expect.element(warning).not.toBeInTheDocument();

    await tester.host.fill('http://oia');
    await expect.element(warning).toBeInTheDocument();
    await tester.saveButton.click();
    expect(engineService.register).toHaveBeenCalledWith(
      expectedCommand({ host: 'http://oia', certificateValidation: 'standard', trustedCertificateId: null })
    );
  });

  test('should require a trusted certificate with the trusted validation', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(
      { ...registration, host: 'https://oia', certificateValidation: 'trusted', trustedCertificateId: null },
      'register',
      false
    );

    await expect.element(tester.trustedCertificate).toBeInTheDocument();
    await tester.saveButton.click();

    expect(engineService.register).not.toHaveBeenCalled();
  });

  test('should register with the given settings', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(registration, 'register', false);

    await expect.element(tester.host).toHaveValue(registration.host);
    await expect.element(tester.host).toBeEnabled();
    await expect.element(tester.proxyUrl).not.toBeInTheDocument();
    await tester.host.fill('http://oia:4200');
    await tester.useProxy.click();
    await tester.proxyUrl.fill('http://proxy');
    await tester.proxyPassword.fill('secret');
    await tester.useApiGateway.click();
    await tester.apiGatewayHeaderValue.fill('gateway-secret');
    await tester.operate.click();
    await tester.saveButton.click();

    expect(engineService.register).toHaveBeenCalledWith(
      expectedCommand({
        host: 'http://oia:4200',
        proxy: { enabled: true, url: 'http://proxy', username: null, password: 'secret' },
        useApiGateway: true,
        apiGatewayHeaderValue: 'gateway-secret',
        commandPermissions: { ...registration.commandPermissions, operate: !registration.commandPermissions.operate }
      })
    );
    expect(engineService.editRegistrationSettings).not.toHaveBeenCalled();
    expect(activeModal.close).toHaveBeenCalled();
  });

  test('should validate the certificate of an https:// proxy against a trusted certificate', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(registration, 'register', false);

    await tester.useProxy.click();
    await tester.proxyUrl.fill('http://proxy');
    // the certificate of an http:// proxy is not validated
    await expect.element(tester.proxyCertificateValidation).not.toBeInTheDocument();
    await tester.proxyUrl.fill('https://proxy');
    await tester.proxyCertificateValidation.selectOptions('Trusted certificate');
    // OIAnalytics is reached over HTTP: the only trusted certificate to select is the one of the proxy
    expect(await selectOrCreateEntryNames(tester.trustedCertificate)).toEqual([
      'No certificate',
      'OIAnalytics CA',
      'Import a trusted certificate...'
    ]);
    await chooseSelectOrCreateEntry(tester.trustedCertificate, 'OIAnalytics CA');
    await tester.saveButton.click();

    expect(engineService.register).toHaveBeenCalledWith(
      expectedCommand({
        proxy: {
          enabled: true,
          url: 'https://proxy',
          username: null,
          password: null,
          certificateValidation: 'trusted',
          trustedCertificateId: 'trusted'
        }
      })
    );
  });

  test('should refuse a proxy URL which is not an http:// or https:// one', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(registration, 'register', false);

    await tester.useProxy.click();
    await tester.proxyUrl.fill('socks5://proxy:1080');
    await tester.saveButton.click();

    expect(engineService.register).not.toHaveBeenCalled();
  });

  test('should not save an invalid form', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(registration, 'register', false);

    await tester.commandRefreshInterval.fill('0');
    await tester.saveButton.click();
    await tester.testButton.click();

    expect(engineService.register).not.toHaveBeenCalled();
    expect(engineService.testOIAnalyticsConnection).not.toHaveBeenCalled();
  });

  test('should edit the registration settings with the original host', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(
      { ...registration, proxy: { ...registration.proxy, enabled: true, url: 'http://proxy', username: 'user', password: '' } },
      'edit',
      false
    );

    await expect.element(tester.host).toBeDisabled();
    await expect.element(tester.proxyUrl).toHaveValue('http://proxy');
    // the password is not shown: left empty, the saved one is kept
    await expect.element(tester.proxyPassword).toHaveValue('');
    await tester.saveButton.click();

    expect(engineService.editRegistrationSettings).toHaveBeenCalledWith(
      expectedCommand({ proxy: { enabled: true, url: 'http://proxy', username: 'user', password: null } })
    );
    expect(engineService.register).not.toHaveBeenCalled();
    expect(activeModal.close).toHaveBeenCalled();
  });

  test('should edit the validation of the certificate of an https registration', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(
      { ...registration, host: 'https://oia', certificateValidation: 'trusted', trustedCertificateId: 'trusted' },
      'edit',
      false
    );

    await expect.element(tester.host).toBeDisabled();
    await expect.element(tester.certificateValidation).toHaveDisplayValue('Trusted certificate');
    await expect.element(tester.trustedCertificate).toBeInTheDocument();
    await tester.saveButton.click();

    expect(engineService.editRegistrationSettings).toHaveBeenCalledWith(
      expectedCommand({ host: 'https://oia', certificateValidation: 'trusted', trustedCertificateId: 'trusted' })
    );
  });

  test('should test the connection', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(registration, 'register', false);

    await tester.testButton.click();

    expect(engineService.testOIAnalyticsConnection).toHaveBeenCalledWith(expectedCommand());
    await expect.element(tester.testSuccess).toBeInTheDocument();
    await expect.element(tester.testError).not.toBeInTheDocument();
    expect(notificationService.success).toHaveBeenCalledWith('oia-module.registration.test-connection-success');
    expect(activeModal.close).not.toHaveBeenCalled();
  });

  describe('identity of OIAnalytics', () => {
    const { presented } = testData.serverTrust;
    const x509: ServerIdentity = { ...testData.serverTrust.identities.x509 };

    test('should show the identity OIAnalytics presents when its certificate does not validate, and trust it in the form', async () => {
      engineService.testOIAnalyticsConnection.mockReturnValueOnce(of({ items: [], serverIdentity: { identity: x509, status: 'unknown' } }));
      const tester = new RegisterOibusModalComponentTester();
      tester.fixture.componentInstance.prepare(registration, 'register', false);

      await tester.testButton.click();
      await expect
        .element(tester.root.getByCss('#server-not-trusted'))
        .toMatchTextContent(/The certificate of OIAnalytics does not validate/);
      await expect.element(tester.testSuccess).not.toBeInTheDocument();
      await tester.root.getByRole('button', { name: 'Trust this identity' }).click();

      // tested again, trusting the identity
      expect(engineService.testOIAnalyticsConnection).toHaveBeenLastCalledWith(expectedCommand({ serverTrust: { identity: x509 } }));
      await expect.element(tester.testSuccess).toBeInTheDocument();
      await expect.element(tester.root.getByCss('#server-trusted-in-form')).toBeInTheDocument();

      await tester.saveButton.click();
      expect(engineService.register).toHaveBeenCalledWith(expectedCommand({ serverTrust: { identity: x509 } }));
    });

    test('should drop the identity to review when the settings connect to another server', async () => {
      engineService.testOIAnalyticsConnection.mockReturnValueOnce(of({ items: [], serverIdentity: { identity: x509, status: 'unknown' } }));
      const tester = new RegisterOibusModalComponentTester();
      tester.fixture.componentInstance.prepare({ ...registration, host: 'https://oia' }, 'register', false);

      await tester.testButton.click();
      await expect.element(tester.root.getByCss('#server-not-trusted')).toBeInTheDocument();
      await tester.host.fill('http://oia');

      await expect.element(tester.root.getByCss('#server-not-trusted')).not.toBeInTheDocument();
      await expect.element(tester.root.getByRole('button', { name: 'Trust this identity' })).not.toBeInTheDocument();
    });

    test('should drop the identity trusted in the form when the settings connect to another server', async () => {
      engineService.testOIAnalyticsConnection.mockReturnValueOnce(of({ items: [], serverIdentity: presented.changed }));
      const tester = new RegisterOibusModalComponentTester();
      tester.fixture.componentInstance.prepare(registration, 'register', false);

      await tester.testButton.click();
      await expect.element(tester.root.getByCss('#server-not-trusted')).toHaveClass('alert-danger');
      await tester.root.getByRole('button', { name: 'Trust this identity' }).click();
      await tester.host.fill('https://another-oia');
      await tester.saveButton.click();

      expect(engineService.register).toHaveBeenCalledWith(expectedCommand({ host: 'https://another-oia' }));
    });
  });

  test('should display the error of a failed connection test', async () => {
    engineService.testOIAnalyticsConnection.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 500, error: { message: 'Connection refused' } }))
    );
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(registration, 'register', false);

    await tester.testButton.click();

    await expect.element(tester.testError).toHaveTextContent('Error when testing connectionConnection refused');
    await expect.element(tester.testSuccess).not.toBeInTheDocument();
    await expect.element(tester.testButton).toBeEnabled();
  });

  test('should display the fields rejected by the validation of the connection test', async () => {
    const rejected = {
      'command.commandPermissions.restartEngine': {
        message: '"restartEngine" is an excess property with value true',
        value: true
      }
    };
    engineService.testOIAnalyticsConnection.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 400, error: { message: rejected } }))
    );
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(registration, 'register', false);

    await tester.testButton.click();

    await expect
      .element(tester.testError)
      .toHaveTextContent(
        'Error when testing connectioncommandPermissions.restartEngine: "restartEngine" is an excess property with value true'
      );
  });

  test('should allow or revoke all the permissions of a group with its checkbox', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(registration, 'register', false);
    await expect.element(tester.lifecycleGroup).toBeChecked();
    await expect.element(tester.lifecycleGroup).not.toBePartiallyChecked();

    await tester.lifecycleGroup.click();

    await expect.element(tester.lifecycleGroup).not.toBeChecked();
    await expect.element(tester.updateVersion).not.toBeChecked();
    await expect.element(tester.operate).not.toBeChecked();
    // the other groups are left untouched
    await expect.element(tester.configureDataFlow).toBeChecked();

    // only some permissions allowed: the group is mixed, and its checkbox allows all of them
    await tester.operate.click();
    await expect.element(tester.lifecycleGroup).toBePartiallyChecked();
    await tester.lifecycleGroup.click();
    await expect.element(tester.lifecycleGroup).toBeChecked();
    await expect.element(tester.updateVersion).toBeChecked();

    for (const group of [tester.lifecycleGroup, tester.configurationGroup, tester.securityGroup, tester.dataGroup]) {
      await group.click();
    }
    for (const checkbox of tester.permissions.elements()) {
      expect(checkbox).not.toBeChecked();
    }

    for (const group of [tester.lifecycleGroup, tester.configurationGroup, tester.securityGroup, tester.dataGroup]) {
      await group.click();
    }
    for (const checkbox of tester.permissions.elements()) {
      expect(checkbox).toBeChecked();
    }
  });

  test('should disable the update-version permission when remote update is ignored', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(registration, 'register', true);

    await expect.element(tester.remoteUpdateDisabled).toBeInTheDocument();
    await expect.element(tester.updateVersion).toBeDisabled();
    await expect.element(tester.updateVersion).not.toBeChecked();
    // the locked permission is ignored by the group checkbox
    await expect.element(tester.lifecycleGroup).toBeChecked();

    await tester.lifecycleGroup.click();
    await expect.element(tester.operate).not.toBeChecked();
    await tester.lifecycleGroup.click();
    await expect.element(tester.operate).toBeChecked();
    await expect.element(tester.updateVersion).not.toBeChecked();
    await tester.saveButton.click();

    expect(engineService.register).toHaveBeenCalledWith(
      expectedCommand({ commandPermissions: { ...registration.commandPermissions, updateVersion: false } })
    );
  });

  test('should display the permissions grouped by risk, with what each one allows', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(registration, 'register', false);

    await expect.element(tester.permissions).toHaveLength(12);
    await expect
      .element(tester.manageCertificates)
      .toHaveAccessibleDescription(
        'Create, import, update, revoke and delete the certificates of the store, which decide the servers OIBus trusts and the identity it presents'
      );
    await expect
      .element(tester.diagnostics)
      .toHaveAccessibleDescription('Retrieve a memory dump, whose texts are removed but where some names may remain, or the logs database');
    await tester.diagnostics.click();
    await tester.saveButton.click();

    expect(engineService.register).toHaveBeenCalledWith(
      expectedCommand({ commandPermissions: { ...registration.commandPermissions, diagnostics: false } })
    );
  });

  test('should warn that saving a partly allowed permission applies it to all its commands', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(
      {
        ...registration,
        commandPermissions: { ...registration.commandPermissions, diagnostics: false },
        partialCommandPermissions: ['diagnostics']
      },
      'register',
      false
    );

    await expect.element(tester.diagnostics).not.toBeChecked();
    await expect
      .element(tester.diagnostics)
      .toHaveAccessibleDescription(
        'Retrieve a memory dump, whose texts are removed but where some names may remain, or the logs database ' +
          'Partly allowed: an OIBus update changed the commands this permission covers, so it is shown revoked. Saving applies this setting to all of them.'
      );
    await expect.element(tester.root.getByCss('#permission-partial-setpoint')).not.toBeInTheDocument();
  });

  test('should cancel', async () => {
    const tester = new RegisterOibusModalComponentTester();
    tester.fixture.componentInstance.prepare(registration, 'register', false);

    await tester.cancelButton.click();

    expect(activeModal.dismiss).toHaveBeenCalled();
  });
});
