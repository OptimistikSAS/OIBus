import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { EngineSettingsDTO } from '@oibus/shared/api/engine.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { buildEngineSettings } from '../../../test/builders';
import testData from '../../../test/test-data';
import { catchUnhandledErrors } from '../../../test/unhandled-errors';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { CertificateService } from '../../services/certificate.service';
import { EngineService } from '../../services/engine.service';
import { DefaultValidationErrorsComponent } from '../../shared/default-validation-errors/default-validation-errors.component';
import { chooseSelectOrCreateEntry } from '../../shared/form/select-or-create/select-or-create.testing';
import { MockModalService, provideModalTesting } from '../../shared/mock-modal.service.testing';
import { NotificationService } from '../../shared/notification.service';
import { PortRedirectModalComponent } from '../../shared/port-redirect-modal/port-redirect-modal.component';
import { EditEngineWebServerModalComponent } from './edit-engine-web-server-modal.component';

const HTTP: EngineSettingsDTO['webServer']['https'] = { enabled: false, certificateId: null };
const CONTENT_ENDPOINT: EngineSettingsDTO['webServer']['contentEndpoint'] = {
  enabled: false,
  allowedAddresses: [],
  maxFileSize: 1024,
  maxContentSize: 20
};

class EditEngineWebServerModalTester {
  readonly fixture = TestBed.createComponent(EditEngineWebServerModalComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly port = this.root.getByLabelText('Port');
  readonly authTokenDuration = this.root.getByLabelText('Authentication duration');
  readonly httpsEnabled = this.root.getByLabelText('Serve HTTPS');
  readonly certificate = this.root.getByLabelText('Certificate', { exact: true });
  readonly strictTransportSecurity = this.root.getByLabelText('Send Strict-Transport-Security (HSTS)');
  readonly enableContentEndpoint = this.root.getByLabelText('Enable the content endpoints');
  readonly maxFileSize = this.root.getByLabelText('Maximum file size');
  readonly maxContentSize = this.root.getByLabelText('Maximum JSON content size');
  readonly addWebServerAddress = this.root.getByCss('#web-server-add');
  readonly addContentEndpointAddress = this.root.getByCss('#content-endpoint-add');
  readonly addresses = this.root.getByRole('textbox', { name: 'Address' });
  readonly descriptions = this.root.getByRole('textbox', { name: 'Description' });
  readonly removeButtons = this.root.getByRole('button', { name: 'Remove the address' });
  readonly saveButton = this.root.getByRole('button', { name: 'Save' });
  readonly cancelButton = this.root.getByRole('button', { name: 'Cancel' });

  initialize(
    https: EngineSettingsDTO['webServer']['https'] = HTTP,
    contentEndpoint: EngineSettingsDTO['webServer']['contentEndpoint'] = CONTENT_ENDPOINT,
    allowedAddresses: EngineSettingsDTO['webServer']['allowedAddresses'] = [],
    strictTransportSecurity = false
  ) {
    this.fixture.componentInstance.initialize(
      buildEngineSettings({
        webServer: { port: 2223, authTokenDuration: '1d', https, strictTransportSecurity, allowedAddresses, contentEndpoint }
      })
    );
  }
}

describe('EditEngineWebServerModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;
  let engineService: MockObject<EngineService>;
  let certificateService: MockObject<CertificateService>;
  let notificationService: MockObject<NotificationService>;
  let modalService: MockModalService<PortRedirectModalComponent>;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    engineService = createMock(EngineService);
    engineService.getInfo.mockReturnValue(of(testData.engine.oIBusInfo));
    certificateService = createMock(CertificateService, { created: signal([]) });
    certificateService.list.mockReturnValue(of(testData.certificates.list));
    notificationService = createMock(NotificationService);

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
    modalService = TestBed.inject(MockModalService);

    TestBed.createComponent(DefaultValidationErrorsComponent).detectChanges();
  });

  test('should initialize the form with the web server settings', async () => {
    const tester = new EditEngineWebServerModalTester();
    tester.initialize();

    await expect.element(tester.port).toHaveValue(2223);
    await expect.element(tester.authTokenDuration).toHaveDisplayValue('1 day');
    await expect.element(tester.httpsEnabled).not.toBeChecked();
    await expect.element(tester.certificate).not.toBeInTheDocument();
  });

  test('should initialize the form with the https settings', async () => {
    const tester = new EditEngineWebServerModalTester();
    tester.initialize({ ...HTTP, enabled: true, certificateId: testData.certificates.list[1].id });

    await expect.element(tester.httpsEnabled).toBeChecked();
    await expect.element(tester.certificate).toHaveTextContent(testData.certificates.list[1].name);
  });

  test('should default the auth token duration to 7 days on a fresh form', async () => {
    const tester = new EditEngineWebServerModalTester();

    await expect.element(tester.authTokenDuration).toHaveDisplayValue('7 days');
  });

  test('should not save when the port is empty', async () => {
    const tester = new EditEngineWebServerModalTester();
    tester.initialize();

    await tester.port.fill('');
    await tester.saveButton.click();

    await expect.element(tester.root.getByText('This field is required')).toBeInTheDocument();
    expect(engineService.updateEngineWebServer).not.toHaveBeenCalled();
  });

  test('should save and show a success when the port did not change', async () => {
    engineService.updateEngineWebServer.mockReturnValue(of({ needsRedirect: false, newPort: null, newProtocol: null }));
    const tester = new EditEngineWebServerModalTester();
    tester.initialize();

    await tester.authTokenDuration.selectOptions('30 days');
    await tester.saveButton.click();

    expect(engineService.updateEngineWebServer).toHaveBeenCalledWith({
      port: 2223,
      authTokenDuration: '30d',
      https: HTTP,
      strictTransportSecurity: false,
      allowedAddresses: [],
      contentEndpoint: { enabled: false, allowedAddresses: [], maxFileSize: 1024, maxContentSize: 20 }
    });
    expect(notificationService.success).toHaveBeenCalledWith('engine.updated');
    expect(activeModal.close).toHaveBeenCalled();
  });

  test('should initialize and save the content endpoint setting, keeping its allowed addresses', async () => {
    engineService.updateEngineWebServer.mockReturnValue(of({ needsRedirect: false, newPort: null, newProtocol: null }));
    const tester = new EditEngineWebServerModalTester();
    tester.initialize(HTTP, { ...CONTENT_ENDPOINT, enabled: true, allowedAddresses: [{ address: '10.0.0.12', description: 'MES' }] });

    await expect.element(tester.enableContentEndpoint).toBeChecked();
    await expect.element(tester.addresses).toHaveValue('10.0.0.12');
    await tester.enableContentEndpoint.click();
    await expect.element(tester.addresses).not.toBeInTheDocument();
    await tester.saveButton.click();

    expect(engineService.updateEngineWebServer).toHaveBeenCalledWith({
      port: 2223,
      authTokenDuration: '1d',
      https: HTTP,
      strictTransportSecurity: false,
      allowedAddresses: [],
      contentEndpoint: {
        enabled: false,
        allowedAddresses: [{ address: '10.0.0.12', description: 'MES' }],
        maxFileSize: 1024,
        maxContentSize: 20
      }
    });
  });

  test('should initialize and save the size limits of the content endpoints, shown when they are enabled', async () => {
    engineService.updateEngineWebServer.mockReturnValue(of({ needsRedirect: false, newPort: null, newProtocol: null }));
    const tester = new EditEngineWebServerModalTester();
    tester.initialize(HTTP, { ...CONTENT_ENDPOINT, maxFileSize: 512, maxContentSize: 50 });

    await expect.element(tester.maxFileSize).not.toBeInTheDocument();
    await expect.element(tester.maxContentSize).not.toBeInTheDocument();
    await tester.enableContentEndpoint.click();
    await expect.element(tester.maxFileSize).toHaveValue(512);
    await expect.element(tester.maxContentSize).toHaveValue(50);
    await tester.maxFileSize.fill('2048');
    await tester.maxContentSize.fill('100');
    await tester.saveButton.click();

    expect(engineService.updateEngineWebServer).toHaveBeenCalledWith({
      port: 2223,
      authTokenDuration: '1d',
      https: HTTP,
      strictTransportSecurity: false,
      allowedAddresses: [],
      contentEndpoint: { enabled: true, allowedAddresses: [], maxFileSize: 2048, maxContentSize: 100 }
    });
  });

  test.each([
    { maxFileSize: '0', maxContentSize: '20', error: 'The number must be a positive integer' },
    { maxFileSize: '1.5', maxContentSize: '20', error: 'The number must be a positive integer' },
    { maxFileSize: '', maxContentSize: '20', error: 'This field is required' },
    { maxFileSize: '1048577', maxContentSize: '20', error: 'This field must be at most 1,048,576' },
    { maxFileSize: '1024', maxContentSize: '257', error: 'This field must be at most 256' }
  ])(
    'should not save the size limits $maxFileSize and $maxContentSize of the content endpoints',
    async ({ maxFileSize, maxContentSize, error }) => {
      const tester = new EditEngineWebServerModalTester();
      tester.initialize(HTTP, { ...CONTENT_ENDPOINT, enabled: true });

      await tester.maxFileSize.fill(maxFileSize);
      await tester.maxContentSize.fill(maxContentSize);
      await tester.saveButton.click();

      await expect.element(tester.root.getByText(error)).toBeInTheDocument();
      expect(engineService.updateEngineWebServer).not.toHaveBeenCalled();
    }
  );

  test('should edit the addresses allowed on the web server', async () => {
    engineService.updateEngineWebServer.mockReturnValue(of({ needsRedirect: false, newPort: null, newProtocol: null }));
    const tester = new EditEngineWebServerModalTester();
    tester.initialize(HTTP, undefined, [
      { address: '192.168.1.0/24', description: 'Plant' },
      { address: '192.168.2.10', description: 'Removed' }
    ]);

    await expect.element(tester.addresses).toHaveLength(2);
    await tester.removeButtons.nth(1).click();
    await tester.addWebServerAddress.click();
    await tester.addresses.nth(1).fill(' fd00::/8 ');
    await tester.descriptions.nth(1).fill('IPv6 network');
    await tester.saveButton.click();

    expect(engineService.updateEngineWebServer).toHaveBeenCalledWith({
      port: 2223,
      authTokenDuration: '1d',
      https: HTTP,
      strictTransportSecurity: false,
      allowedAddresses: [
        { address: '192.168.1.0/24', description: 'Plant' },
        { address: 'fd00::/8', description: 'IPv6 network' }
      ],
      contentEndpoint: { enabled: false, allowedAddresses: [], maxFileSize: 1024, maxContentSize: 20 }
    });
  });

  test('should tell that only local connections are allowed without address', async () => {
    const tester = new EditEngineWebServerModalTester();
    tester.initialize();

    await expect.element(tester.root.getByTestId('web-server-none')).toMatchTextContent('No address: only local connections are allowed.');
  });

  test('should not save an invalid or repeated address', async () => {
    const tester = new EditEngineWebServerModalTester();
    tester.initialize(HTTP, undefined, [{ address: '192.168.1.0/24', description: '' }]);

    await tester.addWebServerAddress.click();
    await tester.addresses.nth(1).fill('192.168.1.*');
    await tester.saveButton.click();

    await expect.element(tester.root.getByText(/^Must be an IP address/)).toBeInTheDocument();
    await tester.addresses.nth(1).fill('192.168.1.0/24');
    await tester.saveButton.click();

    await expect.element(tester.root.getByText('Must be unique')).toBeInTheDocument();
    expect(engineService.updateEngineWebServer).not.toHaveBeenCalled();
  });

  test('should add an address allowed on the content endpoints once they are enabled', async () => {
    engineService.updateEngineWebServer.mockReturnValue(of({ needsRedirect: false, newPort: null, newProtocol: null }));
    const tester = new EditEngineWebServerModalTester();
    tester.initialize();

    await expect.element(tester.addContentEndpointAddress).not.toBeInTheDocument();
    await tester.enableContentEndpoint.click();
    await tester.addContentEndpointAddress.click();
    await tester.addresses.fill('10.0.0.12');
    await tester.saveButton.click();

    expect(engineService.updateEngineWebServer).toHaveBeenCalledWith({
      port: 2223,
      authTokenDuration: '1d',
      https: HTTP,
      strictTransportSecurity: false,
      allowedAddresses: [],
      contentEndpoint: {
        enabled: true,
        allowedAddresses: [{ address: '10.0.0.12', description: '' }],
        maxFileSize: 1024,
        maxContentSize: 20
      }
    });
  });

  test('should leave out the invalid addresses of the disabled content endpoints', async () => {
    engineService.updateEngineWebServer.mockReturnValue(of({ needsRedirect: false, newPort: null, newProtocol: null }));
    const tester = new EditEngineWebServerModalTester();
    tester.initialize(HTTP, { ...CONTENT_ENDPOINT, enabled: true, allowedAddresses: [{ address: '10.0.0.12', description: 'MES' }] });

    await tester.addContentEndpointAddress.click();
    await tester.addContentEndpointAddress.click();
    await tester.addresses.nth(2).fill('10.0.0.12');
    await tester.enableContentEndpoint.click();
    await tester.saveButton.click();

    expect(engineService.updateEngineWebServer).toHaveBeenCalledWith({
      port: 2223,
      authTokenDuration: '1d',
      https: HTTP,
      strictTransportSecurity: false,
      allowedAddresses: [],
      contentEndpoint: {
        enabled: false,
        allowedAddresses: [{ address: '10.0.0.12', description: 'MES' }],
        maxFileSize: 1024,
        maxContentSize: 20
      }
    });
  });

  test('should tell when OIBus does not check the allowed addresses', async () => {
    engineService.getInfo.mockReturnValue(of({ ...testData.engine.oIBusInfo, ignoreIpFilters: true }));
    const tester = new EditEngineWebServerModalTester();
    tester.initialize();

    await expect.element(tester.root.getByText(/started with --ignoreIpFilters/)).toBeInTheDocument();
  });

  test('should close and open the redirect modal when the port changed', async () => {
    engineService.updateEngineWebServer.mockReturnValue(of({ needsRedirect: true, newPort: 3333, newProtocol: 'http' }));
    const redirectComponent = createMock(PortRedirectModalComponent);
    modalService.mockDismissedModal(redirectComponent);
    const openSpy = vi.spyOn(modalService, 'open');
    const tester = new EditEngineWebServerModalTester();
    tester.initialize();

    await tester.port.fill('3333');
    await tester.saveButton.click();

    expect(engineService.updateEngineWebServer).toHaveBeenCalledWith({
      port: 3333,
      authTokenDuration: '1d',
      https: HTTP,
      strictTransportSecurity: false,
      allowedAddresses: [],
      contentEndpoint: { enabled: false, allowedAddresses: [], maxFileSize: 1024, maxContentSize: 20 }
    });
    expect(activeModal.close).toHaveBeenCalled();
    expect(openSpy).toHaveBeenCalledWith(PortRedirectModalComponent, { backdrop: 'static', keyboard: false });
    expect(redirectComponent.initialize).toHaveBeenCalledWith(3333, 'http');
    expect(notificationService.success).not.toHaveBeenCalled();
  });

  test('should enable https with a certificate of the store and redirect to it', async () => {
    engineService.updateEngineWebServer.mockReturnValue(of({ needsRedirect: true, newPort: 2223, newProtocol: 'https' }));
    const redirectComponent = createMock(PortRedirectModalComponent);
    modalService.mockDismissedModal(redirectComponent);
    const tester = new EditEngineWebServerModalTester();
    tester.initialize();

    await tester.httpsEnabled.click();
    await tester.saveButton.click();

    // the certificate is required
    await expect.element(tester.root.getByText('This field is required')).toBeInTheDocument();
    expect(engineService.updateEngineWebServer).not.toHaveBeenCalled();

    await chooseSelectOrCreateEntry(tester.certificate, testData.certificates.list[0].name);
    await tester.saveButton.click();

    expect(engineService.updateEngineWebServer).toHaveBeenCalledWith({
      port: 2223,
      authTokenDuration: '1d',
      https: { ...HTTP, enabled: true, certificateId: testData.certificates.list[0].id },
      strictTransportSecurity: false,
      allowedAddresses: [],
      contentEndpoint: { enabled: false, allowedAddresses: [], maxFileSize: 1024, maxContentSize: 20 }
    });
    expect(redirectComponent.initialize).toHaveBeenCalledWith(2223, 'https');
  });

  test('should send Strict-Transport-Security, set under HTTPS only', async () => {
    engineService.updateEngineWebServer.mockReturnValue(of({ needsRedirect: false, newPort: null, newProtocol: null }));
    const https = { enabled: true, certificateId: testData.certificates.list[1].id };
    const tester = new EditEngineWebServerModalTester();
    tester.initialize(HTTP);
    await expect.element(tester.strictTransportSecurity).not.toBeInTheDocument();

    tester.initialize(https);
    await expect.element(tester.strictTransportSecurity).not.toBeChecked();
    await tester.strictTransportSecurity.click();
    await tester.saveButton.click();

    expect(engineService.updateEngineWebServer).toHaveBeenCalledWith({
      port: 2223,
      authTokenDuration: '1d',
      https,
      strictTransportSecurity: true,
      allowedAddresses: [],
      contentEndpoint: { enabled: false, allowedAddresses: [], maxFileSize: 1024, maxContentSize: 20 }
    });
  });

  test('should tell when the store has no certificate', async () => {
    certificateService.list.mockReturnValue(of([]));
    const tester = new EditEngineWebServerModalTester();
    tester.initialize({ ...HTTP, enabled: true });

    await expect.element(tester.root.getByText(/No certificate in the store/)).toBeInTheDocument();
  });

  test('should disable https, keeping its certificate settings', async () => {
    engineService.updateEngineWebServer.mockReturnValue(of({ needsRedirect: true, newPort: 2223, newProtocol: 'http' }));
    modalService.mockDismissedModal(createMock(PortRedirectModalComponent));
    const https = { enabled: true, certificateId: testData.certificates.list[1].id };
    const tester = new EditEngineWebServerModalTester();
    tester.initialize(https);

    await expect.element(tester.certificate).toHaveTextContent(testData.certificates.list[1].name);
    await tester.httpsEnabled.click();
    await tester.saveButton.click();

    expect(engineService.updateEngineWebServer).toHaveBeenCalledWith({
      port: 2223,
      authTokenDuration: '1d',
      https: { ...https, enabled: false },
      strictTransportSecurity: false,
      allowedAddresses: [],
      contentEndpoint: { enabled: false, allowedAddresses: [], maxFileSize: 1024, maxContentSize: 20 }
    });
  });

  test('should keep the modal open when the save fails', async () => {
    const unhandledError = catchUnhandledErrors();
    engineService.updateEngineWebServer.mockReturnValue(throwError(() => new Error('boom')));
    const tester = new EditEngineWebServerModalTester();
    tester.initialize();

    await tester.saveButton.click();

    await vi.waitFor(() => expect(unhandledError).toHaveBeenCalledWith(new Error('boom')));
    expect(activeModal.close).not.toHaveBeenCalled();
  });

  test('should dismiss the modal on cancel', async () => {
    const tester = new EditEngineWebServerModalTester();

    await tester.cancelButton.click();

    expect(engineService.updateEngineWebServer).not.toHaveBeenCalled();
    expect(activeModal.dismiss).toHaveBeenCalled();
  });
});
