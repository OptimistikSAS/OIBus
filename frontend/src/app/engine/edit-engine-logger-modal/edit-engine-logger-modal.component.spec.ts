import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { EngineLoggerCommandDTO, EngineSettingsDTO } from '@oibus/shared/api/engine.model';
import { ServerIdentity } from '@oibus/shared/domain/server-identity.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { buildEngineSettings } from '../../../test/builders';
import testData from '../../../test/test-data';
import { catchUnhandledErrors } from '../../../test/unhandled-errors';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { CertificateService } from '../../services/certificate.service';
import { EngineService } from '../../services/engine.service';
import { DefaultValidationErrorsComponent } from '../../shared/default-validation-errors/default-validation-errors.component';
import { chooseSelectOrCreateEntry, selectOrCreateEntryNames } from '../../shared/form/select-or-create/select-or-create.testing';
import { provideModalTesting } from '../../shared/mock-modal.service.testing';
import { NotificationService } from '../../shared/notification.service';
import { EditEngineLoggerModalComponent } from './edit-engine-logger-modal.component';

class EditEngineLoggerModalTester {
  readonly fixture = TestBed.createComponent(EditEngineLoggerModalComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly auditRetentionDuration = this.root.getByLabelText('Audit trail retention');
  readonly metricsRetentionDuration = this.root.getByLabelText('Metrics history retention');
  readonly consoleLevel = this.root.getByLabelText('Console Level');
  readonly fileLevel = this.root.getByLabelText('File Level');
  readonly databaseLevel = this.root.getByLabelText('OIBus log level');
  readonly lokiLevel = this.root.getByLabelText('Loki Level');
  readonly oiaLevel = this.root.getByLabelText('OIAnalytics Level');
  readonly syslogLevel = this.root.getByLabelText('Syslog Level');
  readonly lokiAddress = this.root.getByLabelText('Loki URL');
  readonly lokiCertificateValidation = this.root.getByLabelText('Server certificate validation');
  readonly lokiTrustedCertificate = this.root.getByLabelText('Trusted certificate', { exact: true });
  readonly testLokiButton = this.root.getByRole('button', { name: 'Test Loki' });
  readonly testSuccess = this.root.getByCss('#test-loki-success');
  readonly testError = this.root.getByCss('#test-loki-error');
  readonly notTrusted = this.root.getByCss('#loki-not-trusted');
  readonly trustButton = this.root.getByRole('button', { name: 'Trust this identity' });
  readonly trustedInForm = this.root.getByCss('#loki-trusted-in-form');
  readonly syslogHost = this.root.getByLabelText('Syslog Host');
  readonly syslogPort = this.root.getByLabelText('Syslog Port');
  readonly syslogProtocol = this.root.getByLabelText('Syslog Protocol');
  readonly syslogCertificateValidation = this.root.getByLabelText('Syslog Server certificate validation');
  readonly syslogTrustedCertificate = this.root.getByLabelText('Syslog Trusted certificate');
  readonly syslogClientCertificate = this.root.getByLabelText('Syslog Client certificate');
  readonly syslogClearTextHint = this.root.getByCss('#syslog-clear-text-hint');
  readonly testSyslogButton = this.root.getByRole('button', { name: 'Test syslog' });
  readonly testSyslogSuccess = this.root.getByCss('#test-syslog-success');
  readonly testSyslogError = this.root.getByCss('#test-syslog-error');
  readonly syslogNotTrusted = this.root.getByCss('#syslog-not-trusted');
  readonly syslogTrustedInForm = this.root.getByCss('#syslog-trusted-in-form');
  readonly saveButton = this.root.getByRole('button', { name: 'Save' });
  readonly cancelButton = this.root.getByRole('button', { name: 'Cancel' });

  constructor(loki: Partial<EngineSettingsDTO['logger']['loki']> = {}, syslog: Partial<EngineSettingsDTO['logger']['syslog']> = {}) {
    const settings = buildEngineSettings();
    this.fixture.componentInstance.initialize({
      ...settings,
      logger: { ...settings.logger, loki: { ...settings.logger.loki, ...loki }, syslog: { ...settings.logger.syslog, ...syslog } }
    });
  }
}

const trustedCertificate = testData.certificates.store.find(certificate => certificate.id === 'ca')!;

// the logger settings of buildEngineSettings()
const expectedCommand: EngineLoggerCommandDTO = {
  auditRetentionDuration: 90,
  metricsRetentionDuration: 30,
  console: { level: 'silent' },
  file: { level: 'trace', maxFileSize: 50, numberOfFiles: 5 },
  database: { level: 'silent', retention: { error: 90, info: 30, debug: 7, trace: 1 } },
  loki: { level: 'error', interval: 60, address: 'http://loki:3100', username: 'loki-user', password: 'loki-password' },
  oia: { level: 'silent', interval: 10 },
  syslog: { level: 'silent', host: '', port: 514, protocol: 'udp4' }
};

describe('EditEngineLoggerModalComponent', () => {
  let activeModal: MockObject<NgbActiveModal>;
  let engineService: MockObject<EngineService>;
  let notificationService: MockObject<NotificationService>;
  let certificateService: MockObject<CertificateService>;

  beforeEach(() => {
    activeModal = createMock(NgbActiveModal);
    engineService = createMock(EngineService);
    notificationService = createMock(NotificationService);
    certificateService = createMock(CertificateService, { created: signal([]) });
    certificateService.list.mockReturnValue(of(testData.certificates.store));
    engineService.updateEngineLogger.mockReturnValue(of(undefined));
    engineService.testLoki.mockReturnValue(of({ items: [] }));
    engineService.testSyslog.mockReturnValue(of({ items: [] }));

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

  test('should initialize the form with the logger settings', async () => {
    const tester = new EditEngineLoggerModalTester();

    await expect.element(tester.auditRetentionDuration).toHaveValue(90);
    await expect.element(tester.metricsRetentionDuration).toHaveValue(30);
    await expect.element(tester.consoleLevel).toHaveDisplayValue('Silent');
    await expect.element(tester.fileLevel).toHaveDisplayValue('Trace');
    await expect.element(tester.databaseLevel).toHaveDisplayValue('Silent');
    await expect.element(tester.lokiLevel).toHaveDisplayValue('Error');
    await expect.element(tester.oiaLevel).toHaveDisplayValue('Silent');
    await expect.element(tester.syslogLevel).toHaveDisplayValue('Silent');
    await expect.element(tester.root.getByLabelText('Max file size')).toHaveValue(50);
    await expect.element(tester.root.getByLabelText('Loki URL')).toHaveValue('http://loki:3100');
  });

  test('should warn while the credentials of Loki would cross the network in clear', async () => {
    const tester = new EditEngineLoggerModalTester();
    const warning = tester.root.getByText('The username, the password and the logs cross the network in clear', { exact: false });
    const address = tester.root.getByLabelText('Loki URL');
    const username = tester.root.getByLabelText('Loki Username');
    const password = tester.root.getByLabelText('Loki Password');

    // an http:// URL with a username and a password
    await expect.element(warning).toBeInTheDocument();

    await address.fill('https://loki:3100');
    await expect.element(warning).not.toBeInTheDocument();

    await address.fill('HTTP://loki:3100');
    await expect.element(warning).toBeInTheDocument();

    await username.clear();
    await expect.element(warning).toBeInTheDocument();
    await password.clear();
    await expect.element(warning).not.toBeInTheDocument();
  });

  test('should show the local retention first, then a section per transport', async () => {
    const tester = new EditEngineLoggerModalTester();

    await expect.element(tester.root.getByRole('heading', { name: 'Console' })).toBeInTheDocument();
    const titles = tester.root
      .getByRole('heading', { level: 5 })
      .elements()
      .map(title => title.textContent?.trim());
    expect(titles).toEqual(['Local retention', 'OIAnalytics', 'File', 'Loki', 'Syslog', 'Console']);
  });

  test('should initialize the retention durations to 0 when not set', async () => {
    const tester = new EditEngineLoggerModalTester();
    tester.fixture.componentInstance.initialize(buildEngineSettings({ auditRetentionDuration: null, metricsRetentionDuration: null }));

    await expect.element(tester.auditRetentionDuration).toHaveValue(0);
    await expect.element(tester.metricsRetentionDuration).toHaveValue(0);
  });

  test.each([
    ['OIAnalytics Level', ['OIAnalytics Sending interval']],
    ['OIBus log level', ['Log retention Errors and warnings', 'Log retention Info']],
    ['File Level', ['Max file size', 'Number of files']],
    ['Loki Level', ['Loki Sending interval', 'Loki URL', 'Loki Username', 'Loki Password']],
    ['Syslog Level', ['Syslog Host', 'Syslog Port', 'Syslog Protocol']]
  ])('should only display the settings of %s when it is not silent', async (levelLabel, settingLabels) => {
    const tester = new EditEngineLoggerModalTester();
    const level = tester.root.getByLabelText(levelLabel);

    await level.selectOptions('Silent');
    for (const label of settingLabels) {
      await expect.element(tester.root.getByLabelText(label)).not.toBeInTheDocument();
    }

    await level.selectOptions('Info');
    for (const label of settingLabels) {
      await expect.element(tester.root.getByLabelText(label)).toBeInTheDocument();
    }
  });

  test.each([
    ['Error', ['error']],
    ['Warning', ['error']],
    ['Info', ['error', 'info']],
    ['Debug', ['error', 'info', 'debug']],
    ['Trace', ['error', 'info', 'debug', 'trace']]
  ])('should only display the log retention of the levels kept at the %s level', async (level, retentions) => {
    const tester = new EditEngineLoggerModalTester();

    await tester.databaseLevel.selectOptions(level);

    await expect.element(tester.root.getByLabelText('Log retention Errors and warnings')).toBeInTheDocument();
    const inputs = tester.root.getByRole('group', { name: 'Log retention' }).getByRole('spinbutton').elements();
    expect(inputs.map(input => input.id)).toEqual(retentions.map(retention => `log-retention-${retention}`));
  });

  test('should save the log retention of each level', async () => {
    const tester = new EditEngineLoggerModalTester();

    await tester.databaseLevel.selectOptions('Debug');
    await tester.root.getByLabelText('Log retention Errors and warnings').fill('365');
    await tester.root.getByLabelText('Log retention Debug').fill('3');
    await tester.saveButton.click();

    expect(engineService.updateEngineLogger).toHaveBeenCalledWith({
      ...expectedCommand,
      database: { level: 'debug', retention: { error: 365, info: 30, debug: 3, trace: 1 } }
    });
  });

  test('should restore the default retention of a level no longer kept when it is invalid', async () => {
    const tester = new EditEngineLoggerModalTester();

    await tester.databaseLevel.selectOptions('Trace');
    await tester.root.getByLabelText('Log retention Trace').fill('0');
    await tester.saveButton.click();

    await expect.element(tester.root.getByText('This field must be at least 1')).toBeInTheDocument();
    expect(engineService.updateEngineLogger).not.toHaveBeenCalled();

    await tester.databaseLevel.selectOptions('Info');
    await tester.saveButton.click();

    expect(engineService.updateEngineLogger).toHaveBeenCalledWith({
      ...expectedCommand,
      database: { level: 'info', retention: { error: 90, info: 30, debug: 7, trace: 1 } }
    });
  });

  test('should save the logger settings and close the modal', async () => {
    const tester = new EditEngineLoggerModalTester();

    await tester.saveButton.click();

    expect(engineService.updateEngineLogger).toHaveBeenCalledWith(expectedCommand);
    expect(notificationService.success).toHaveBeenCalledWith('engine.updated');
    expect(activeModal.close).toHaveBeenCalled();
  });

  test('should save the modified levels and settings', async () => {
    const tester = new EditEngineLoggerModalTester();

    await tester.auditRetentionDuration.fill('30');
    await tester.metricsRetentionDuration.fill('7');
    await tester.consoleLevel.selectOptions('Debug');
    await tester.oiaLevel.selectOptions('Warning');
    await tester.root.getByLabelText('OIAnalytics Sending interval').fill('20');
    await tester.syslogLevel.selectOptions('Info');
    await tester.root.getByLabelText('Syslog Host').fill('syslog.example.com');
    await tester.root.getByLabelText('Syslog Protocol').selectOptions('TCP');
    await tester.saveButton.click();

    expect(engineService.updateEngineLogger).toHaveBeenCalledWith({
      ...expectedCommand,
      auditRetentionDuration: 30,
      metricsRetentionDuration: 7,
      console: { level: 'debug' },
      oia: { level: 'warn', interval: 20 },
      syslog: { level: 'info', host: 'syslog.example.com', port: 514, protocol: 'tcp' }
    });
  });

  test('should reject a negative audit retention duration', async () => {
    const tester = new EditEngineLoggerModalTester();

    await tester.auditRetentionDuration.fill('-1');
    await tester.saveButton.click();

    await expect.element(tester.root.getByText('This field must be at least 0')).toBeInTheDocument();
    expect(engineService.updateEngineLogger).not.toHaveBeenCalled();
  });

  test('should reject a negative metrics retention duration', async () => {
    const tester = new EditEngineLoggerModalTester();

    await tester.metricsRetentionDuration.fill('-1');
    await tester.saveButton.click();

    await expect.element(tester.root.getByText('This field must be at least 0')).toBeInTheDocument();
    expect(engineService.updateEngineLogger).not.toHaveBeenCalled();
  });

  test('should only validate the settings of a non silent output', async () => {
    const tester = new EditEngineLoggerModalTester();

    await tester.fileLevel.selectOptions('Info');
    await tester.root.getByLabelText('Max file size').fill('100');
    await tester.saveButton.click();

    await expect.element(tester.root.getByText('This field must be at most 50')).toBeInTheDocument();
    expect(engineService.updateEngineLogger).not.toHaveBeenCalled();

    await tester.fileLevel.selectOptions('Silent');
    await tester.saveButton.click();

    expect(engineService.updateEngineLogger).toHaveBeenCalledWith({
      ...expectedCommand,
      file: { level: 'silent', maxFileSize: 100, numberOfFiles: 5 }
    });
  });

  test('should keep the modal open when the save fails', async () => {
    const unhandledError = catchUnhandledErrors();
    engineService.updateEngineLogger.mockReturnValue(throwError(() => new Error('boom')));
    const tester = new EditEngineLoggerModalTester();

    await tester.saveButton.click();

    await vi.waitFor(() => expect(unhandledError).toHaveBeenCalledWith(new Error('boom')));
    expect(notificationService.success).not.toHaveBeenCalled();
    expect(activeModal.close).not.toHaveBeenCalled();
  });

  describe('certificate of the Loki server', () => {
    const x509: ServerIdentity = { ...testData.serverTrust.identities.x509 };

    test('should only validate the certificate of an https Loki server, against a trusted certificate to select', async () => {
      const tester = new EditEngineLoggerModalTester();
      await expect.element(tester.lokiCertificateValidation).not.toBeInTheDocument();

      await tester.lokiAddress.fill('https://loki:3100');
      await expect.element(tester.lokiCertificateValidation).toHaveDisplayValue('Standard');
      await expect.element(tester.lokiTrustedCertificate).not.toBeInTheDocument();
      await tester.lokiCertificateValidation.selectOptions('Trusted certificate');
      await tester.saveButton.click();
      await expect.element(tester.root.getByText('This field is required').first()).toBeInTheDocument();
      expect(engineService.updateEngineLogger).not.toHaveBeenCalled();

      await chooseSelectOrCreateEntry(tester.lokiTrustedCertificate, trustedCertificate.name);
      await tester.saveButton.click();

      expect(engineService.updateEngineLogger).toHaveBeenCalledWith({
        ...expectedCommand,
        loki: {
          ...expectedCommand.loki,
          address: 'https://loki:3100',
          certificateValidation: 'trusted',
          trustedCertificateId: trustedCertificate.id
        }
      });
    });

    test('should keep the saved validation while the Loki server is reached without TLS or not exported to', async () => {
      const tester = new EditEngineLoggerModalTester({
        address: 'https://loki:3100',
        certificateValidation: 'trusted',
        trustedCertificateId: trustedCertificate.id
      });
      await expect.element(tester.lokiCertificateValidation).toHaveDisplayValue('Trusted certificate');

      await tester.lokiAddress.fill('http://loki:3100');
      await tester.saveButton.click();
      expect(engineService.updateEngineLogger.mock.calls[0][0].loki).toEqual(expectedCommand.loki);

      await tester.lokiAddress.fill('https://loki:3100');
      await tester.lokiLevel.selectOptions('Silent');
      await tester.saveButton.click();
      expect(engineService.updateEngineLogger.mock.calls[1][0].loki.certificateValidation).toBeUndefined();
    });

    test('should test Loki', async () => {
      const tester = new EditEngineLoggerModalTester();

      await tester.testLokiButton.click();

      await expect.element(tester.testSuccess).toBeInTheDocument();
      expect(engineService.testLoki).toHaveBeenCalledWith(expectedCommand);
      expect(activeModal.close).not.toHaveBeenCalled();
    });

    test('should not test Loki without a valid URL', async () => {
      const tester = new EditEngineLoggerModalTester();

      await tester.lokiAddress.fill('loki:3100');
      await tester.testLokiButton.click();
      await tester.lokiAddress.clear();
      await tester.testLokiButton.click();

      expect(engineService.testLoki).not.toHaveBeenCalled();
    });

    test('should show why the test of Loki failed', async () => {
      engineService.testLoki.mockReturnValue(throwError(() => ({ error: { message: 'ECONNREFUSED' } })));
      const tester = new EditEngineLoggerModalTester();

      await tester.testLokiButton.click();

      await expect.element(tester.testError).toMatchTextContent(/ECONNREFUSED/);
      await expect.element(tester.testSuccess).not.toBeInTheDocument();
    });

    test('should show the identity the Loki server presents when its certificate does not validate, and trust it in the form', async () => {
      engineService.testLoki.mockReturnValueOnce(of({ items: [], serverIdentity: { identity: x509, status: 'unknown' } }));
      const tester = new EditEngineLoggerModalTester({ address: 'https://loki:3100' });

      await tester.testLokiButton.click();
      await expect.element(tester.notTrusted).toHaveClass('alert-warning');
      await expect.element(tester.notTrusted).toMatchTextContent(/The certificate of the Loki server does not validate/);
      await expect.element(tester.testSuccess).not.toBeInTheDocument();
      await tester.trustButton.click();

      // tested again, trusting the identity
      expect(engineService.testLoki).toHaveBeenLastCalledWith(
        expect.objectContaining({ loki: expect.objectContaining({ serverTrust: { identity: x509 } }) })
      );
      await expect.element(tester.testSuccess).toBeInTheDocument();
      await expect.element(tester.trustedInForm).toBeInTheDocument();

      await tester.saveButton.click();
      expect(engineService.updateEngineLogger).toHaveBeenCalledWith(
        expect.objectContaining({ loki: expect.objectContaining({ serverTrust: { identity: x509 } }) })
      );
    });

    test('should drop the identity to review and the one trusted when the settings export to another Loki server', async () => {
      engineService.testLoki.mockReturnValueOnce(of({ items: [], serverIdentity: { identity: x509, status: 'changed' } }));
      const tester = new EditEngineLoggerModalTester({ address: 'https://loki:3100' });

      await tester.testLokiButton.click();
      await expect.element(tester.notTrusted).toHaveClass('alert-danger');
      await tester.trustButton.click();
      await expect.element(tester.trustedInForm).toBeInTheDocument();

      await tester.lokiAddress.fill('https://other:3100');
      await expect.element(tester.trustedInForm).not.toBeInTheDocument();
      await tester.saveButton.click();
      expect(engineService.updateEngineLogger.mock.calls[0][0].loki.serverTrust).toBeUndefined();

      engineService.testLoki.mockReturnValueOnce(of({ items: [], serverIdentity: { identity: x509, status: 'unknown' } }));
      await tester.testLokiButton.click();
      await expect.element(tester.notTrusted).toBeInTheDocument();
      await tester.lokiAddress.fill('https://another:3100');
      await expect.element(tester.notTrusted).not.toBeInTheDocument();
    });
  });

  describe('syslog over TLS', () => {
    const x509: ServerIdentity = { ...testData.serverTrust.identities.x509 };
    // a key pair authenticating OIBus as a client
    const clientCertificate = testData.certificates.list[0];
    const exported = { level: 'info' as const, host: 'syslog.example.com' };

    beforeEach(() => {
      certificateService.list.mockReturnValue(of([...testData.certificates.store, clientCertificate]));
    });

    test('should tell that the logs cross the network in clear over UDP or TCP, and switch to the TLS port', async () => {
      const tester = new EditEngineLoggerModalTester({}, exported);

      await expect.element(tester.syslogClearTextHint).toBeInTheDocument();
      await expect.element(tester.syslogCertificateValidation).not.toBeInTheDocument();
      await expect.element(tester.syslogPort).toHaveValue(514);

      await tester.syslogProtocol.selectOptions('TLS');
      await expect.element(tester.syslogClearTextHint).not.toBeInTheDocument();
      await expect.element(tester.syslogCertificateValidation).toHaveDisplayValue('Standard');
      await expect.element(tester.syslogClientCertificate).toBeInTheDocument();
      await expect.element(tester.syslogPort).toHaveValue(6514);

      await tester.syslogProtocol.selectOptions('TCP');
      await expect.element(tester.syslogPort).toHaveValue(514);
      await expect.element(tester.syslogClearTextHint).toBeInTheDocument();
    });

    test('should keep the saved port whatever the protocol', async () => {
      const tester = new EditEngineLoggerModalTester({}, { ...exported, protocol: 'tcp', port: 6514 });

      await expect.element(tester.syslogPort).toHaveValue(6514);
      await tester.syslogPort.fill('1514');
      await tester.syslogProtocol.selectOptions('TLS');
      await expect.element(tester.syslogPort).toHaveValue(1514);
    });

    test('should save the validation of the certificate of the syslog server, and the client certificate', async () => {
      const tester = new EditEngineLoggerModalTester({}, exported);

      await tester.syslogProtocol.selectOptions('TLS');
      await tester.syslogCertificateValidation.selectOptions('Trusted certificate');
      await tester.saveButton.click();
      await expect.element(tester.root.getByText('This field is required').first()).toBeInTheDocument();
      expect(engineService.updateEngineLogger).not.toHaveBeenCalled();

      await chooseSelectOrCreateEntry(tester.syslogTrustedCertificate, trustedCertificate.name);
      await chooseSelectOrCreateEntry(tester.syslogClientCertificate, clientCertificate.name);
      await tester.saveButton.click();

      expect(engineService.updateEngineLogger).toHaveBeenCalledWith({
        ...expectedCommand,
        syslog: {
          level: 'info',
          host: 'syslog.example.com',
          port: 6514,
          protocol: 'tls',
          certificateValidation: 'trusted',
          trustedCertificateId: trustedCertificate.id,
          clientCertificateId: clientCertificate.id
        }
      });
    });

    test('should only offer the certificates of the store it can trust, or present', async () => {
      const tester = new EditEngineLoggerModalTester({}, { ...exported, protocol: 'tls', port: 6514, certificateValidation: 'trusted' });

      expect(await selectOrCreateEntryNames(tester.syslogClientCertificate)).toEqual([
        'None',
        clientCertificate.name,
        'Create a new certificate...'
      ]);
    });

    test('should keep the saved TLS settings while syslog is reached over UDP or TCP, or not exported to', async () => {
      const tester = new EditEngineLoggerModalTester(
        {},
        {
          ...exported,
          protocol: 'tls',
          port: 6514,
          certificateValidation: 'trusted',
          trustedCertificateId: trustedCertificate.id,
          clientCertificateId: clientCertificate.id
        }
      );
      await expect.element(tester.syslogCertificateValidation).toHaveDisplayValue('Trusted certificate');

      await tester.syslogProtocol.selectOptions('TCP');
      await tester.saveButton.click();
      expect(engineService.updateEngineLogger.mock.calls[0][0].syslog).toEqual({
        level: 'info',
        host: 'syslog.example.com',
        port: 514,
        protocol: 'tcp'
      });

      await tester.syslogProtocol.selectOptions('TLS');
      await tester.syslogLevel.selectOptions('Silent');
      await tester.saveButton.click();
      expect(engineService.updateEngineLogger.mock.calls[1][0].syslog.certificateValidation).toBeUndefined();
    });

    test('should test syslog over TCP or TLS, not over UDP', async () => {
      const tester = new EditEngineLoggerModalTester({}, exported);
      await expect.element(tester.testSyslogButton).not.toBeInTheDocument();

      await tester.syslogProtocol.selectOptions('TCP');
      await tester.testSyslogButton.click();

      await expect.element(tester.testSyslogSuccess).toBeInTheDocument();
      expect(engineService.testSyslog).toHaveBeenCalledWith({
        ...expectedCommand,
        syslog: { level: 'info', host: 'syslog.example.com', port: 514, protocol: 'tcp' }
      });
    });

    test('should not test syslog without a host', async () => {
      const tester = new EditEngineLoggerModalTester({}, { ...exported, host: '', protocol: 'tcp' });

      await tester.testSyslogButton.click();

      expect(engineService.testSyslog).not.toHaveBeenCalled();
    });

    test('should show why the test of syslog failed', async () => {
      engineService.testSyslog.mockReturnValue(throwError(() => ({ error: { message: 'ECONNREFUSED' } })));
      const tester = new EditEngineLoggerModalTester({}, { ...exported, protocol: 'tcp' });

      await tester.testSyslogButton.click();

      await expect.element(tester.testSyslogError).toMatchTextContent(/ECONNREFUSED/);
      await expect.element(tester.testSyslogSuccess).not.toBeInTheDocument();
    });

    test('should show the identity the syslog server presents when its certificate does not validate, and trust it in the form', async () => {
      engineService.testSyslog.mockReturnValueOnce(of({ items: [], serverIdentity: { identity: x509, status: 'unknown' } }));
      const tester = new EditEngineLoggerModalTester({}, { ...exported, protocol: 'tls', port: 6514 });

      await tester.testSyslogButton.click();
      await expect.element(tester.syslogNotTrusted).toHaveClass('alert-warning');
      await expect.element(tester.syslogNotTrusted).toMatchTextContent(/The certificate of the syslog server does not validate/);
      await tester.trustButton.click();

      expect(engineService.testSyslog).toHaveBeenLastCalledWith(
        expect.objectContaining({ syslog: expect.objectContaining({ serverTrust: { identity: x509 } }) })
      );
      await expect.element(tester.testSyslogSuccess).toBeInTheDocument();
      await expect.element(tester.syslogTrustedInForm).toBeInTheDocument();

      await tester.saveButton.click();
      expect(engineService.updateEngineLogger).toHaveBeenCalledWith(
        expect.objectContaining({ syslog: expect.objectContaining({ serverTrust: { identity: x509 } }) })
      );
    });

    test('should drop the identity trusted when the settings export to another syslog server', async () => {
      engineService.testSyslog.mockReturnValueOnce(of({ items: [], serverIdentity: { identity: x509, status: 'changed' } }));
      const tester = new EditEngineLoggerModalTester({}, { ...exported, protocol: 'tls', port: 6514 });

      await tester.testSyslogButton.click();
      await expect.element(tester.syslogNotTrusted).toHaveClass('alert-danger');
      await tester.trustButton.click();
      await expect.element(tester.syslogTrustedInForm).toBeInTheDocument();

      await tester.syslogHost.fill('other.example.com');
      await expect.element(tester.syslogTrustedInForm).not.toBeInTheDocument();
      await tester.saveButton.click();
      expect(engineService.updateEngineLogger.mock.calls[0][0].syslog.serverTrust).toBeUndefined();
    });
  });

  test('should dismiss the modal on cancel', async () => {
    const tester = new EditEngineLoggerModalTester();

    await tester.cancelButton.click();

    expect(engineService.updateEngineLogger).not.toHaveBeenCalled();
    expect(activeModal.dismiss).toHaveBeenCalled();
  });
});
