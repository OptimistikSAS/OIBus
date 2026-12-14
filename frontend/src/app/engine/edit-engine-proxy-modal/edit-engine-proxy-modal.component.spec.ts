import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { EngineProxyCommandDTO, EngineSettingsDTO } from '@oibus/shared/api/engine.model';
import { ServerIdentity } from '@oibus/shared/domain/server-identity.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { buildEngineSettings } from '../../../test/builders';
import testData from '../../../test/test-data';
import { catchUnhandledErrors } from '../../../test/unhandled-errors';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { CertificateService } from '../../services/certificate.service';
import { EngineService } from '../../services/engine.service';
import { DefaultValidationErrorsComponent } from '../../shared/default-validation-errors/default-validation-errors.component';
import { chooseSelectOrCreateEntry } from '../../shared/form/select-or-create/select-or-create.testing';
import { provideModalTesting } from '../../shared/mock-modal.service.testing';
import { NotificationService } from '../../shared/notification.service';
import { EditEngineProxyModalComponent } from './edit-engine-proxy-modal.component';

const disabledForward: EngineSettingsDTO['proxyServer']['forward'] = {
  enabled: false,
  url: null,
  certificateValidation: 'standard',
  trustedCertificateId: null,
  username: null,
  password: null
};

const disabledProxy: EngineSettingsDTO['proxyServer'] = {
  enabled: false,
  port: null,
  username: null,
  password: null,
  https: { enabled: false, certificateId: null },
  forward: disabledForward,
  allowedAddresses: [],
  allowedDestinations: []
};

const forwardingProxy: EngineSettingsDTO['proxyServer'] = {
  enabled: true,
  port: 3128,
  username: 'proxy-user',
  password: 'proxy-password',
  https: { enabled: false, certificateId: null },
  forward: { ...disabledForward, enabled: true, url: 'http://upstream:3128', username: 'forward-user', password: 'forward-password' },
  allowedAddresses: [{ address: '192.168.2.0/24', description: 'Devices' }],
  allowedDestinations: [{ host: '*.example.com', port: 443, description: 'Cloud' }]
};

/** An enabled proxy server, its clients authenticating with the saved password, forwarding requests to the hosts of a domain */
const enabledProxy: EngineSettingsDTO['proxyServer'] = {
  ...disabledProxy,
  enabled: true,
  port: 9000,
  username: 'proxy-user',
  password: '',
  allowedDestinations: [{ host: '*.example.com', port: 443, description: 'Cloud' }]
};

/** The forward proxy of a command, disabled: the validation of the certificate of the upstream proxy is left out, to keep the saved one */
const disabledForwardCommand: EngineProxyCommandDTO['forward'] = {
  enabled: false,
  url: undefined,
  username: null,
  password: null
};

const serverCertificate = testData.certificates.store.find(certificate => certificate.id === 'https')!;
const trustedCertificate = testData.certificates.store.find(certificate => certificate.id === 'ca')!;

class EditEngineProxyModalTester {
  readonly fixture = TestBed.createComponent(EditEngineProxyModalComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly proxyEnabled = this.root.getByLabelText('Enabled');
  readonly port = this.root.getByLabelText('Port', { exact: true });
  readonly username = this.root.getByCss('#proxy-username');
  readonly password = this.root.getByCss('#proxy-password');
  readonly httpsEnabled = this.root.getByLabelText('Serve HTTPS');
  readonly certificate = this.root.getByLabelText('Certificate', { exact: true });
  readonly forwardEnabled = this.root.getByLabelText('Forward to upstream proxy');
  readonly forwardUrl = this.root.getByLabelText('URL');
  readonly forwardUsername = this.root.getByCss('#forward-proxy-username');
  readonly forwardPassword = this.root.getByCss('#forward-proxy-password');
  readonly certificateValidation = this.root.getByLabelText('Upstream proxy certificate validation');
  readonly trustedCertificate = this.root.getByLabelText('Trusted certificate', { exact: true });
  readonly testButton = this.root.getByRole('button', { name: 'Test the upstream proxy' });
  readonly testSuccess = this.root.getByCss('#test-upstream-success');
  readonly testError = this.root.getByCss('#test-upstream-error');
  readonly notTrusted = this.root.getByCss('#upstream-not-trusted');
  readonly trustButton = this.root.getByRole('button', { name: 'Trust this identity' });
  readonly trustedInForm = this.root.getByCss('#upstream-trusted-in-form');
  readonly addresses = this.root.getByRole('textbox', { name: 'Address' });
  readonly addAddressButton = this.root.getByRole('button', { name: 'Add an address' });
  readonly removeAddressButtons = this.root.getByRole('button', { name: 'Remove the address' });
  readonly destinationHosts = this.root.getByRole('textbox', { name: 'Destination host' });
  readonly destinationPorts = this.root.getByRole('spinbutton', { name: 'Destination port' });
  readonly addDestinationButton = this.root.getByRole('button', { name: 'Add a destination' });
  readonly removeDestinationButtons = this.root.getByRole('button', { name: 'Remove the destination' });
  readonly noDestination = this.root.getByText(/^Add at least one destination/);
  readonly anonymousWarning = this.root.getByCss('#proxy-anonymous-warning');
  readonly everyDestinationWarning = this.root.getByCss('#proxy-every-destination-warning');
  readonly passwordKept = this.root.getByText('Leave empty to keep the saved password.');
  readonly saveButton = this.root.getByRole('button', { name: 'Save' });
  readonly cancelButton = this.root.getByRole('button', { name: 'Cancel' });

  constructor(proxyServer: EngineSettingsDTO['proxyServer']) {
    this.fixture.componentInstance.initialize(buildEngineSettings({ proxyServer }));
  }
}

describe('EditEngineProxyModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;
  let engineService: MockObject<EngineService>;
  let certificateService: MockObject<CertificateService>;
  let notificationService: MockObject<NotificationService>;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    engineService = createMock(EngineService);
    certificateService = createMock(CertificateService, { created: signal([]) });
    certificateService.list.mockReturnValue(of(testData.certificates.store));
    notificationService = createMock(NotificationService);
    engineService.updateEngineProxy.mockReturnValue(of(undefined));
    engineService.testUpstreamProxy.mockReturnValue(of({ items: [] }));
    engineService.getInfo.mockReturnValue(of(testData.engine.oIBusInfo));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideModalTesting(),
        { provide: NgbActiveModal, useValue: activeModal },
        { provide: EngineService, useValue: engineService },
        { provide: CertificateService, useValue: certificateService },
        { provide: NotificationService, useValue: notificationService }
      ]
    });

    TestBed.createComponent(DefaultValidationErrorsComponent).detectChanges();
  });

  test('should only display the toggle when the proxy is disabled', async () => {
    const tester = new EditEngineProxyModalTester(disabledProxy);

    await expect.element(tester.proxyEnabled).not.toBeChecked();
    await expect.element(tester.port).not.toBeInTheDocument();
    await expect.element(tester.httpsEnabled).not.toBeInTheDocument();
    await expect.element(tester.forwardEnabled).not.toBeInTheDocument();
    await expect.element(tester.forwardUrl).not.toBeInTheDocument();
  });

  test('should save a disabled proxy and close the modal', async () => {
    const tester = new EditEngineProxyModalTester(disabledProxy);

    await tester.saveButton.click();

    expect(engineService.updateEngineProxy).toHaveBeenCalledWith({
      enabled: false,
      port: null,
      username: null,
      password: null,
      forward: disabledForwardCommand,
      allowedAddresses: [],
      allowedDestinations: []
    });
    expect(notificationService.success).toHaveBeenCalledWith('engine.updated');
    expect(activeModal.close).toHaveBeenCalled();
  });

  test('should display every field of a forwarding proxy', async () => {
    const tester = new EditEngineProxyModalTester(forwardingProxy);

    await expect.element(tester.proxyEnabled).toBeChecked();
    await expect.element(tester.port).toHaveValue(3128);
    await expect.element(tester.username).toHaveValue('proxy-user');
    await expect.element(tester.password).toHaveValue('proxy-password');
    await expect.element(tester.httpsEnabled).not.toBeChecked();
    await expect.element(tester.certificate).not.toBeInTheDocument();
    await expect.element(tester.forwardEnabled).toBeChecked();
    await expect.element(tester.forwardUrl).toHaveValue('http://upstream:3128');
    await expect.element(tester.forwardUsername).toHaveValue('forward-user');
    await expect.element(tester.forwardPassword).toHaveValue('forward-password');
    // an http:// upstream proxy validates no certificate
    await expect.element(tester.certificateValidation).not.toBeInTheDocument();
  });

  test('should enable the proxy on the default port and save its own credentials', async () => {
    const tester = new EditEngineProxyModalTester(disabledProxy);

    await tester.proxyEnabled.click();
    await expect.element(tester.port).toHaveValue(9000);
    await expect.element(tester.forwardEnabled).not.toBeChecked();
    await expect.element(tester.forwardUrl).not.toBeInTheDocument();

    await tester.port.fill('');
    await tester.saveButton.click();
    await expect.element(tester.root.getByText('This field is required').first()).toBeInTheDocument();
    expect(engineService.updateEngineProxy).not.toHaveBeenCalled();

    await tester.port.fill('3128');
    await tester.username.fill('proxy-user');
    await tester.password.fill('proxy-password');
    await tester.saveButton.click();
    // a proxy server forwards requests to at least one destination
    await expect.element(tester.noDestination).toBeInTheDocument();
    expect(engineService.updateEngineProxy).not.toHaveBeenCalled();

    await tester.addDestinationButton.click();
    await tester.destinationHosts.fill(' *.Example.com ');
    await tester.destinationPorts.fill('443');
    await tester.saveButton.click();

    expect(engineService.updateEngineProxy).toHaveBeenCalledWith({
      enabled: true,
      port: 3128,
      username: 'proxy-user',
      password: 'proxy-password',
      https: { enabled: false, certificateId: null },
      forward: disabledForwardCommand,
      allowedAddresses: [],
      allowedDestinations: [{ host: '*.Example.com', port: 443, description: '' }]
    });
  });

  test('should serve HTTPS with a certificate of the store presented as a server', async () => {
    const tester = new EditEngineProxyModalTester(enabledProxy);

    await tester.httpsEnabled.click();
    await tester.saveButton.click();
    await expect.element(tester.root.getByText('This field is required').first()).toBeInTheDocument();
    expect(engineService.updateEngineProxy).not.toHaveBeenCalled();

    await chooseSelectOrCreateEntry(tester.certificate, serverCertificate.name);
    await tester.saveButton.click();

    expect(engineService.updateEngineProxy).toHaveBeenCalledWith(
      expect.objectContaining({ https: { enabled: true, certificateId: serverCertificate.id } })
    );
  });

  test('should display the certificate the proxy server serves HTTPS with', async () => {
    const tester = new EditEngineProxyModalTester({ ...enabledProxy, https: { enabled: true, certificateId: serverCertificate.id } });

    await expect.element(tester.httpsEnabled).toBeChecked();
    await expect.element(tester.certificate).toHaveTextContent(serverCertificate.name);
  });

  test('should save the forward proxy credentials, separate from the proxy server ones', async () => {
    const tester = new EditEngineProxyModalTester({ ...enabledProxy, port: 3128 });

    await tester.forwardEnabled.click();
    await tester.saveButton.click();
    await expect.element(tester.root.getByText('This field is required').first()).toBeInTheDocument();
    expect(engineService.updateEngineProxy).not.toHaveBeenCalled();

    await tester.username.fill('proxy-user');
    await tester.forwardUrl.fill('http://upstream:3128');
    await tester.forwardUsername.fill('forward-user');
    await tester.forwardPassword.fill('forward-password');
    await tester.saveButton.click();

    expect(engineService.updateEngineProxy).toHaveBeenCalledWith({
      enabled: true,
      port: 3128,
      username: 'proxy-user',
      password: null,
      https: { enabled: false, certificateId: null },
      forward: {
        enabled: true,
        url: 'http://upstream:3128',
        username: 'forward-user',
        password: 'forward-password'
      },
      allowedAddresses: [],
      allowedDestinations: enabledProxy.allowedDestinations
    });
  });

  test('should validate the certificate of an https upstream proxy against a trusted certificate', async () => {
    const tester = new EditEngineProxyModalTester(forwardingProxy);

    await tester.forwardUrl.fill('https://upstream:8443');
    await expect.element(tester.certificateValidation).toHaveDisplayValue('Standard');
    await expect.element(tester.trustedCertificate).not.toBeInTheDocument();
    await tester.certificateValidation.selectOptions('Trusted certificate');
    await tester.saveButton.click();
    await expect.element(tester.root.getByText('This field is required').first()).toBeInTheDocument();
    expect(engineService.updateEngineProxy).not.toHaveBeenCalled();

    await chooseSelectOrCreateEntry(tester.trustedCertificate, trustedCertificate.name);
    await tester.saveButton.click();

    expect(engineService.updateEngineProxy).toHaveBeenCalledWith(
      expect.objectContaining({
        forward: expect.objectContaining({
          url: 'https://upstream:8443',
          certificateValidation: 'trusted',
          trustedCertificateId: trustedCertificate.id
        })
      })
    );
  });

  test('should test the upstream proxy', async () => {
    const tester = new EditEngineProxyModalTester(forwardingProxy);

    await tester.testButton.click();

    await expect.element(tester.testSuccess).toBeInTheDocument();
    expect(engineService.testUpstreamProxy).toHaveBeenCalledWith({
      enabled: true,
      forward: expect.objectContaining({ enabled: true, url: 'http://upstream:3128' })
    });
    expect(activeModal.close).not.toHaveBeenCalled();
  });

  test('should test an https upstream proxy before a trusted certificate is selected, to show its certificate', async () => {
    const tester = new EditEngineProxyModalTester({
      ...forwardingProxy,
      forward: { ...forwardingProxy.forward, url: 'https://upstream:8443', certificateValidation: 'trusted', trustedCertificateId: null }
    });

    await tester.testButton.click();

    expect(engineService.testUpstreamProxy).toHaveBeenCalledWith({
      enabled: true,
      forward: expect.objectContaining({ url: 'https://upstream:8443', certificateValidation: 'trusted', trustedCertificateId: null })
    });
  });

  test('should keep the saved HTTPS and validation of the upstream proxy while they are not in use', async () => {
    const tester = new EditEngineProxyModalTester({
      ...forwardingProxy,
      https: { enabled: true, certificateId: serverCertificate.id },
      forward: { ...forwardingProxy.forward, url: 'https://upstream:8443', certificateValidation: 'trusted', trustedCertificateId: 'ca' }
    });

    // an http:// upstream proxy validates no certificate: the saved validation is kept
    await tester.forwardUrl.fill('http://upstream:3128');
    await tester.saveButton.click();
    const forward = engineService.updateEngineProxy.mock.calls[0][0].forward!;
    expect(forward.certificateValidation).toBeUndefined();
    expect(forward.trustedCertificateId).toBeUndefined();

    // the HTTPS of a disabled proxy server is kept too
    await tester.proxyEnabled.click();
    await tester.saveButton.click();
    expect(engineService.updateEngineProxy.mock.calls[1][0].https).toBeUndefined();
  });

  test('should test the upstream proxy while the HTTPS of the proxy server has no certificate yet', async () => {
    const tester = new EditEngineProxyModalTester({ ...forwardingProxy, https: { enabled: true, certificateId: null } });

    await tester.testButton.click();

    await expect.element(tester.testSuccess).toBeInTheDocument();
    expect(engineService.testUpstreamProxy).toHaveBeenCalledWith({ enabled: true, forward: expect.objectContaining({ enabled: true }) });
  });

  test('should not test an upstream proxy without URL', async () => {
    const tester = new EditEngineProxyModalTester({ ...forwardingProxy, forward: { ...forwardingProxy.forward, url: null } });

    await tester.testButton.click();

    await expect.element(tester.root.getByText('This field is required').first()).toBeInTheDocument();
    expect(engineService.testUpstreamProxy).not.toHaveBeenCalled();
  });

  test('should not test an upstream proxy which is not an http:// or https:// one', async () => {
    const tester = new EditEngineProxyModalTester({
      ...forwardingProxy,
      forward: { ...forwardingProxy.forward, url: 'socks5://proxy:1080' }
    });

    await tester.testButton.click();

    await expect.element(tester.root.getByText("This field doesn't have the required format")).toBeInTheDocument();
    expect(engineService.testUpstreamProxy).not.toHaveBeenCalled();
  });

  test('should show why the test of the upstream proxy failed', async () => {
    engineService.testUpstreamProxy.mockReturnValue(throwError(() => ({ error: { message: 'ECONNREFUSED' } })));
    const tester = new EditEngineProxyModalTester(forwardingProxy);

    await tester.testButton.click();

    await expect.element(tester.testError).toMatchTextContent(/ECONNREFUSED/);
    await expect.element(tester.testSuccess).not.toBeInTheDocument();
  });

  describe('identity of the upstream proxy', () => {
    const httpsProxy: EngineSettingsDTO['proxyServer'] = {
      ...forwardingProxy,
      forward: { ...forwardingProxy.forward, url: 'https://upstream:8443' }
    };
    const x509: ServerIdentity = { ...testData.serverTrust.identities.x509 };

    test('should show the identity the upstream proxy presents when its certificate does not validate, and trust it in the form', async () => {
      engineService.testUpstreamProxy.mockReturnValueOnce(of({ items: [], serverIdentity: { identity: x509, status: 'unknown' } }));
      const tester = new EditEngineProxyModalTester(httpsProxy);

      await tester.testButton.click();
      await expect.element(tester.notTrusted).toHaveClass('alert-warning');
      await expect.element(tester.notTrusted).toMatchTextContent(/The certificate of the upstream proxy does not validate/);
      await expect.element(tester.testSuccess).not.toBeInTheDocument();
      await tester.trustButton.click();

      // tested again, trusting the identity
      expect(engineService.testUpstreamProxy).toHaveBeenLastCalledWith(
        expect.objectContaining({ forward: expect.objectContaining({ serverTrust: { identity: x509 } }) })
      );
      await expect.element(tester.testSuccess).toBeInTheDocument();
      await expect.element(tester.trustedInForm).toBeInTheDocument();

      await tester.saveButton.click();
      expect(engineService.updateEngineProxy).toHaveBeenCalledWith(
        expect.objectContaining({ forward: expect.objectContaining({ serverTrust: { identity: x509 } }) })
      );
    });

    test('should drop the identity to review and the one trusted when the settings connect to another upstream proxy', async () => {
      engineService.testUpstreamProxy.mockReturnValueOnce(of({ items: [], serverIdentity: { identity: x509, status: 'changed' } }));
      const tester = new EditEngineProxyModalTester(httpsProxy);

      await tester.testButton.click();
      await expect.element(tester.notTrusted).toHaveClass('alert-danger');
      await tester.trustButton.click();
      await expect.element(tester.trustedInForm).toBeInTheDocument();

      await tester.forwardUrl.fill('https://other:8443');
      await expect.element(tester.trustedInForm).not.toBeInTheDocument();
      await tester.saveButton.click();
      expect(engineService.updateEngineProxy.mock.calls[0][0].forward!.serverTrust).toBeUndefined();

      engineService.testUpstreamProxy.mockReturnValueOnce(of({ items: [], serverIdentity: { identity: x509, status: 'unknown' } }));
      await tester.testButton.click();
      await expect.element(tester.notTrusted).toBeInTheDocument();
      await tester.forwardUrl.fill('https://another:8443');
      await expect.element(tester.notTrusted).not.toBeInTheDocument();
    });
  });

  test('should keep the forward proxy settings but not save them when it is disabled', async () => {
    const tester = new EditEngineProxyModalTester(forwardingProxy);

    await tester.forwardEnabled.click();
    await expect.element(tester.forwardUrl).not.toBeInTheDocument();
    await tester.saveButton.click();

    expect(engineService.updateEngineProxy).toHaveBeenCalledWith({
      enabled: true,
      port: 3128,
      username: 'proxy-user',
      password: 'proxy-password',
      https: { enabled: false, certificateId: null },
      forward: disabledForwardCommand,
      allowedAddresses: forwardingProxy.allowedAddresses,
      allowedDestinations: forwardingProxy.allowedDestinations
    });

    await tester.forwardEnabled.click();
    await expect.element(tester.forwardUrl).toHaveValue('http://upstream:3128');
  });

  test('should keep the settings of a proxy disabled, without saving them', async () => {
    const tester = new EditEngineProxyModalTester(forwardingProxy);

    await tester.proxyEnabled.click();
    await expect.element(tester.port).not.toBeInTheDocument();
    await expect.element(tester.forwardEnabled).not.toBeInTheDocument();
    await tester.saveButton.click();

    expect(engineService.updateEngineProxy).toHaveBeenCalledWith({
      enabled: false,
      port: null,
      username: null,
      password: null,
      forward: disabledForwardCommand,
      allowedAddresses: forwardingProxy.allowedAddresses,
      allowedDestinations: forwardingProxy.allowedDestinations
    });

    await tester.proxyEnabled.click();
    await expect.element(tester.port).toHaveValue(3128);
    await expect.element(tester.username).toHaveValue('proxy-user');
    await expect.element(tester.forwardEnabled).toBeChecked();
  });

  test('should edit the addresses allowed to use the proxy server', async () => {
    const tester = new EditEngineProxyModalTester(forwardingProxy);

    await expect.element(tester.addresses).toHaveValue('192.168.2.0/24');
    await tester.removeAddressButtons.click();
    await tester.addAddressButton.click();
    await tester.addresses.fill('192.168.3.0/24');
    await tester.saveButton.click();

    expect(engineService.updateEngineProxy).toHaveBeenCalledWith(
      expect.objectContaining({ allowedAddresses: [{ address: '192.168.3.0/24', description: '' }] })
    );
  });

  test('should leave out the empty addresses of a disabled proxy server', async () => {
    const tester = new EditEngineProxyModalTester(forwardingProxy);

    await tester.addAddressButton.click();
    await tester.proxyEnabled.click();
    await tester.saveButton.click();

    expect(engineService.updateEngineProxy).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false, allowedAddresses: forwardingProxy.allowedAddresses })
    );
  });

  test('should not display the allowed addresses of a disabled proxy server', async () => {
    const tester = new EditEngineProxyModalTester(disabledProxy);

    await expect.element(tester.addAddressButton).not.toBeInTheDocument();
  });

  test('should edit the destinations the proxy server forwards requests to', async () => {
    const tester = new EditEngineProxyModalTester(enabledProxy);

    await tester.addDestinationButton.click();
    await tester.destinationHosts.nth(1).fill('not a host');
    await tester.saveButton.click();
    await expect.element(tester.root.getByText(/^Must be a host name/)).toBeInTheDocument();

    await tester.destinationHosts.nth(1).fill('*.EXAMPLE.com');
    await tester.destinationPorts.nth(1).fill('443');
    await tester.saveButton.click();
    await expect.element(tester.root.getByText('Must be unique')).toBeInTheDocument();
    expect(engineService.updateEngineProxy).not.toHaveBeenCalled();

    await tester.destinationHosts.nth(1).fill('10.0.0.0/8');
    await tester.destinationPorts.nth(1).fill('');
    await tester.saveButton.click();

    expect(engineService.updateEngineProxy).toHaveBeenCalledWith(
      expect.objectContaining({
        allowedDestinations: [...enabledProxy.allowedDestinations, { host: '10.0.0.0/8', port: null, description: '' }]
      })
    );
  });

  test('should warn when every destination is allowed', async () => {
    const tester = new EditEngineProxyModalTester(enabledProxy);

    await expect.element(tester.everyDestinationWarning).not.toBeInTheDocument();
    await tester.addDestinationButton.click();
    await tester.destinationHosts.nth(1).fill('*');

    await expect.element(tester.everyDestinationWarning).toBeInTheDocument();
  });

  test('should keep the saved password when left empty', async () => {
    const tester = new EditEngineProxyModalTester(enabledProxy);

    await expect.element(tester.passwordKept).toBeInTheDocument();
    await tester.saveButton.click();

    expect(engineService.updateEngineProxy).toHaveBeenCalledWith(expect.objectContaining({ username: 'proxy-user', password: null }));
  });

  test('should require a password for another username than the saved one', async () => {
    const tester = new EditEngineProxyModalTester(enabledProxy);

    await tester.username.fill('other-user');
    await expect.element(tester.passwordKept).not.toBeInTheDocument();
    await tester.saveButton.click();
    expect(engineService.updateEngineProxy).not.toHaveBeenCalled();

    await tester.password.fill('other-password');
    await tester.saveButton.click();

    expect(engineService.updateEngineProxy).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'other-user', password: 'other-password' })
    );
  });

  test('should require credentials to save a proxy server enabled without authentication', async () => {
    const tester = new EditEngineProxyModalTester({ ...enabledProxy, username: null });

    await expect.element(tester.anonymousWarning).toBeInTheDocument();
    await expect.element(tester.passwordKept).not.toBeInTheDocument();
    await tester.saveButton.click();
    expect(engineService.updateEngineProxy).not.toHaveBeenCalled();

    await tester.username.fill('proxy-user');
    await tester.password.fill('proxy-password');
    await tester.saveButton.click();

    expect(engineService.updateEngineProxy).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'proxy-user', password: 'proxy-password' })
    );
  });

  test('should keep the modal open when the save fails', async () => {
    const unhandledError = catchUnhandledErrors();
    engineService.updateEngineProxy.mockReturnValue(throwError(() => new Error('boom')));
    const tester = new EditEngineProxyModalTester(disabledProxy);

    await tester.saveButton.click();

    await vi.waitFor(() => expect(unhandledError).toHaveBeenCalledWith(new Error('boom')));
    expect(notificationService.success).not.toHaveBeenCalled();
    expect(activeModal.close).not.toHaveBeenCalled();
  });

  test('should dismiss the modal on cancel', async () => {
    const tester = new EditEngineProxyModalTester(disabledProxy);

    await tester.cancelButton.click();

    expect(engineService.updateEngineProxy).not.toHaveBeenCalled();
    expect(activeModal.dismiss).toHaveBeenCalled();
  });
});
