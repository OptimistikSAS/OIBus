import { signal, Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { EMPTY, of, Subject, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { CertificateAuthoritiesDTO } from '@oibus/shared/internal/engine.model';
import { ConfigImportResponseDTO } from '@oibus/shared/oia/config-transfer.model';

import { provideI18nTesting } from '../../i18n/mock-i18n';
import { buildEngineSettings } from '../../test/builders';
import testData from '../../test/test-data';
import { createMock, MockObject } from '../../test/vitest-create-mock';
import { CertificateService } from '../services/certificate.service';
import { ConfigTransferService } from '../services/config-transfer.service';
import { EngineService } from '../services/engine.service';
import { ScanModeService } from '../services/scan-mode.service';
import { TransformerService } from '../services/transformer.service';
import { AuditHistoryModalComponent } from '../shared/audit-history-modal/audit-history-modal.component';
import { ConfirmationService } from '../shared/confirmation.service';
import { fakeModal, MockModalService, provideModalTesting } from '../shared/mock-modal.service.testing';
import { NotificationService } from '../shared/notification.service';
import { METRICS_REFRESH_INTERVAL_MS } from '../shared/polling';
import { PortRedirectModalComponent } from '../shared/port-redirect-modal/port-redirect-modal.component';
import { ThemeService } from '../shared/theme.service';
import { WindowService } from '../shared/window.service';
import { ImportConfigModalComponent } from './config-transfer/import-config-modal/import-config-modal.component';
import { EditEngineGeneralModalComponent } from './edit-engine-general-modal/edit-engine-general-modal.component';
import { EditEngineLoggerModalComponent } from './edit-engine-logger-modal/edit-engine-logger-modal.component';
import { EditEngineProxyModalComponent } from './edit-engine-proxy-modal/edit-engine-proxy-modal.component';
import { EditEngineWebServerModalComponent } from './edit-engine-web-server-modal/edit-engine-web-server-modal.component';
import { EngineDetailComponent } from './engine-detail.component';

class EngineDetailComponentTester {
  readonly fixture = TestBed.createComponent(EngineDetailComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading', { level: 1 });
  readonly settingRows = this.root.getByCss('.engine-settings .oi-summary-entry');
  readonly actionsToggle = this.root.getByCss('#advanced-actions');
  readonly restartButton = this.root.getByCss('#restart');
  readonly exportConfigButton = this.root.getByCss('#export-config');
  readonly importConfigButton = this.root.getByCss('#import-config');
  readonly memoryDumpButton = this.root.getByCss('#memory-dump');

  /** The actions on the whole OIBus are in a menu */
  async openActions() {
    await this.actionsToggle.click();
  }
  readonly engineMetrics = this.root.getByCss('oi-engine-metrics');
  readonly engineCpu = this.root.getByCss('#engine-cpu');
  readonly registrationStatus = this.root.getByCss('#registration-status');
  readonly certificateCounts = this.root.getByCss('.certificate-count');
}

type EngineSettingsModal =
  EditEngineGeneralModalComponent | EditEngineWebServerModalComponent | EditEngineProxyModalComponent | EditEngineLoggerModalComponent;

const importResponse: ConfigImportResponseDTO = {
  fromVersion: '3.10.0',
  toVersion: '3.10.0',
  appliedUpgrades: [],
  warnings: [],
  newPort: null,
  newProtocol: null
};

describe('EngineDetailComponent', () => {
  let engineService: MockObject<EngineService>;
  let windowService: MockObject<WindowService>;
  let confirmationService: MockObject<ConfirmationService>;
  let notificationService: MockObject<NotificationService>;
  let configTransferService: MockObject<ConfigTransferService>;
  let certificateService: MockObject<CertificateService>;
  let scanModeService: MockObject<ScanModeService>;
  let transformerService: MockObject<TransformerService>;
  let modalService: MockModalService<
    ImportConfigModalComponent | AuditHistoryModalComponent | PortRedirectModalComponent | EngineSettingsModal
  >;
  const engineSettings = buildEngineSettings();

  beforeEach(() => {
    engineService = createMock(EngineService);
    windowService = createMock(WindowService);
    confirmationService = createMock(ConfirmationService);
    notificationService = createMock(NotificationService);
    configTransferService = createMock(ConfigTransferService);
    scanModeService = createMock(ScanModeService, { created: signal([]) });
    certificateService = createMock(CertificateService, { created: signal([]) });
    transformerService = createMock(TransformerService);

    // used by the help links of the lists
    windowService.languageToUse.mockReturnValue('en');
    engineService.getEngineSettings.mockReturnValue(of(engineSettings));
    engineService.getInfo.mockReturnValue(of(testData.engine.oIBusInfo));
    engineService.getEngineMetrics.mockReturnValue(of(testData.engine.metrics));
    engineService.getRegistrationSettings.mockReturnValue(of(testData.oIAnalytics.registration.completed));
    engineService.getSecurityWarnings.mockReturnValue(of([]));
    // not displayed when they cannot be loaded
    engineService.getCertificateAuthorities.mockReturnValue(throwError(() => new Error('not loaded')));
    scanModeService.list.mockReturnValue(of([]));
    certificateService.list.mockReturnValue(of([]));
    transformerService.list.mockReturnValue(of([]));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideRouter([]),
        provideModalTesting(),
        { provide: EngineService, useValue: engineService },
        { provide: WindowService, useValue: windowService },
        // the window is mocked: the charts get the light theme
        { provide: ThemeService, useValue: createMock(ThemeService, { dark: signal(false) }) },
        { provide: ConfirmationService, useValue: confirmationService },
        { provide: NotificationService, useValue: notificationService },
        { provide: ScanModeService, useValue: scanModeService },
        { provide: CertificateService, useValue: certificateService },
        { provide: TransformerService, useValue: transformerService },
        { provide: ConfigTransferService, useValue: configTransferService }
      ]
    });
    modalService = TestBed.inject(MockModalService);
  });

  test('should display engine settings', async () => {
    scanModeService.list.mockReturnValue(of(testData.scanMode.list));
    transformerService.list.mockReturnValue(of(testData.transformers.customList));
    const tester = new EngineDetailComponentTester();

    await expect.element(tester.title).toHaveTextContent('Engine');
    await expect.element(tester.settingRows.nth(0)).toMatchTextContent('NameOIBus Test');
    // the silent loggers are not displayed
    await expect.element(tester.settingRows.nth(1)).toMatchTextContent('File levelTrace');
    await expect.element(tester.settingRows.nth(2)).toMatchTextContent('Loki levelError');
    await expect.element(tester.settingRows.nth(3)).toMatchTextContent('Audit trail retention90 daysView the audit trail');
    await expect.element(tester.settingRows.nth(4)).toMatchTextContent('Metrics history retention30 daysView the metrics history');
    await expect.element(tester.settingRows.nth(5)).toMatchTextContent('ProtocolHTTP');
    await expect.element(tester.settingRows.nth(6)).toMatchTextContent('Port2223');
    await expect.element(tester.settingRows.nth(7)).toMatchTextContent('Authentication duration7 days');
    // no address allowed: the entry is hidden
    await expect.element(tester.settingRows.nth(8)).toMatchTextContent('Content endpointsDisabled');
    await expect.element(tester.settingRows.nth(9)).toMatchTextContent('Proxy serverEnabled on port 8888');
    await expect.element(tester.settingRows.nth(10)).toMatchTextContent('ProtocolHTTP');
    await expect.element(tester.settingRows.nth(11)).toMatchTextContent('Allowed destinations*.example.com:443');
    await expect.element(tester.settingRows).toHaveLength(12);
    await expect.element(tester.root.getByCss('#proxy-anonymous-warning')).not.toBeInTheDocument();
    await expect.element(tester.root.getByCss('#proxy-every-destination-warning')).not.toBeInTheDocument();
    // the pages of the resources shared by the connectors, with their number
    await expect
      .element(tester.root.getByCss('#scan-mode-count'))
      .toHaveTextContent(`${testData.scanMode.list.filter(scanMode => scanMode.id !== 'subscription').length}`);
    await expect.element(tester.root.getByCss('#transformer-count')).toHaveTextContent(`${testData.transformers.customList.length}`);
    await expect.element(tester.engineMetrics).toBeInTheDocument();
  });

  test('should tell when all the loggers are silent', async () => {
    const silent = { level: 'silent' as const };
    engineService.getEngineSettings.mockReturnValue(
      of(
        buildEngineSettings({
          logger: {
            ...engineSettings.logger,
            file: { ...engineSettings.logger.file, ...silent },
            loki: { ...engineSettings.logger.loki, ...silent }
          }
        })
      )
    );
    const tester = new EngineDetailComponentTester();

    await expect.element(tester.root.getByCss('#no-logger')).toHaveTextContent('All loggers are silent');
  });

  test('should display the OIBus log level first, with the retention of the levels it keeps', async () => {
    engineService.getEngineSettings.mockReturnValue(
      of(
        buildEngineSettings({
          logger: { ...engineSettings.logger, database: { level: 'info', retention: { error: 90, info: 30, debug: 7, trace: 1 } } }
        })
      )
    );
    const tester = new EngineDetailComponentTester();

    await expect.element(tester.settingRows.nth(1)).toMatchTextContent('OIBus log levelInfo');
    await expect.element(tester.settingRows.nth(2)).toMatchTextContent('File levelTrace');
    await expect.element(tester.root.getByCss('#log-retention')).toMatchTextContent('Errors and warnings: 90 days, Info: 30 days');
    await expect.element(tester.root.getByCss('#logs-link')).toHaveAttribute('href', '/monitoring/logs');
  });

  test('should display the engine description', async () => {
    engineService.getEngineSettings.mockReturnValue(
      of(buildEngineSettings({ general: { name: 'OIBus Test', description: 'Plant A', standardCertificateAuthorities: 'bundled' } }))
    );
    const tester = new EngineDetailComponentTester();

    await expect.element(tester.settingRows.nth(0)).toMatchTextContent('NameOIBus Test');
    await expect.element(tester.settingRows.nth(1)).toMatchTextContent('DescriptionPlant A');
  });

  describe('certification authorities of the standard validation', () => {
    const authorities: CertificateAuthoritiesDTO = {
      standardCertificateAuthorities: 'bundled',
      bundled: 118,
      extra: 0,
      system: 0,
      systemNotBundled: 0,
      systemStore: 'openssl',
      systemLocations: ['/etc/ssl/cert.pem', '/etc/ssl/certs'],
      revoked: 0,
      error: null
    };

    test('should display the ones of Node.js', async () => {
      engineService.getCertificateAuthorities.mockReturnValue(of(authorities));
      const tester = new EngineDetailComponentTester();

      await expect
        .element(tester.settingRows.nth(1))
        .toMatchTextContent('Standard validation trustsThe 118 certification authorities of Node.js');
    });

    test('should display the ones of the operating system, and where they are read', async () => {
      engineService.getCertificateAuthorities.mockReturnValue(
        of({ ...authorities, standardCertificateAuthorities: 'bundled-and-system', system: 140, systemNotBundled: 2 })
      );
      const tester = new EngineDetailComponentTester();

      await expect
        .element(tester.root.getByCss('#standard-certificate-authorities'))
        .toMatchTextContent(
          'The 118 certification authorities of Node.js, and the 140 of the OpenSSL certificate file and directory (2 not bundled with Node.js) (/etc/ssl/cert.pem, /etc/ssl/certs)'
        );
    });

    test('should tell how many of them are revoked in the certificate store', async () => {
      engineService.getCertificateAuthorities.mockReturnValue(of({ ...authorities, revoked: 2 }));
      const tester = new EngineDetailComponentTester();

      await expect
        .element(tester.root.getByCss('#standard-certificate-authorities'))
        .toMatchTextContent('The 118 certification authorities of Node.js (2 revoked in the certificate store)');
    });

    test('should tell when the ones of the operating system could not be read', async () => {
      engineService.getCertificateAuthorities.mockReturnValue(
        of({
          ...authorities,
          standardCertificateAuthorities: 'bundled-and-system',
          systemStore: 'windows',
          systemLocations: [],
          error: 'failed'
        })
      );
      const tester = new EngineDetailComponentTester();

      await expect
        .element(tester.root.getByCss('#standard-certificate-authorities'))
        .toMatchTextContent(
          'The 118 certification authorities of Node.js only: the ones of the operating system could not be read (failed)'
        );
    });
  });

  test('should display the status of the registration with OIAnalytics and link to it', async () => {
    const tester = new EngineDetailComponentTester();

    await expect.element(tester.registrationStatus).toHaveTextContent('Registered');
    await expect.element(tester.root.getByCss('#registration-host')).toHaveTextContent(testData.oIAnalytics.registration.completed.host);
    await expect.element(tester.root.getByCss('#oianalytics-module')).toHaveAttribute('href', '/oianalytics');
  });

  test('should not display the host of OIAnalytics when OIBus is not registered', async () => {
    engineService.getRegistrationSettings.mockReturnValue(of({ ...testData.oIAnalytics.registration.completed, status: 'NOT_REGISTERED' }));
    const tester = new EngineDetailComponentTester();

    await expect.element(tester.registrationStatus).toHaveTextContent('Not registered');
    await expect.element(tester.root.getByCss('#registration-host')).not.toBeInTheDocument();
    await expect
      .element(tester.root.getByCss('#oianalytics-module'))
      .toMatchTextContent(/Remote management of this OIBus from OIAnalytics/);
  });

  test('should count the active certificates of the store by kind, with the ones to renew, and link to the store', async () => {
    certificateService.list.mockReturnValue(of(testData.certificates.store));
    const tester = new EngineDetailComponentTester();

    // the revoked certificate (a server certificate) is not counted with the others, but on its own
    await expect.element(tester.root.getByCss('#certificate-count')).toHaveTextContent('3');
    await expect.element(tester.certificateCounts).toHaveLength(3);
    await expect.element(tester.certificateCounts.nth(0)).toMatchTextContent('Certification authorities: 1');
    await expect.element(tester.certificateCounts.nth(1)).toMatchTextContent('Key pairs: 1');
    await expect.element(tester.certificateCounts.nth(2)).toMatchTextContent('SSH host keys: 1');
    await expect.element(tester.root.getByCss('#revoked-certificates')).toMatchTextContent('· 1 revoked');
    await expect.element(tester.root.getByCss('#certificates-to-renew')).toHaveTextContent('1 to renew');
    await expect.element(tester.root.getByCss('#certificate-store-link')).toHaveAttribute('href', '/certificates');
  });

  test('should display the settings even when what the page sums up of the other pages cannot be loaded', async () => {
    engineService.getRegistrationSettings.mockReturnValue(throwError(() => new Error('registration')));
    certificateService.list.mockReturnValue(throwError(() => new Error('certificates')));
    scanModeService.list.mockReturnValue(throwError(() => new Error('scan modes')));
    transformerService.list.mockReturnValue(throwError(() => new Error('transformers')));
    const tester = new EngineDetailComponentTester();

    await expect.element(tester.settingRows.nth(0)).toMatchTextContent('NameOIBus Test');
    await expect.element(tester.registrationStatus).not.toBeInTheDocument();
    await expect
      .element(tester.root.getByCss('#oianalytics-module'))
      .toMatchTextContent(/Remote management of this OIBus from OIAnalytics/);
    await expect.element(tester.root.getByCss('#certificate-count')).toHaveTextContent('0');
    await expect.element(tester.root.getByCss('#scan-mode-count')).toHaveTextContent('0');
    await expect.element(tester.root.getByCss('#transformer-count')).toHaveTextContent('0');
  });

  test('should tell that only the local connections reach the enabled services without allowed address', async () => {
    engineService.getEngineSettings.mockReturnValue(
      of(
        buildEngineSettings({
          webServer: {
            ...engineSettings.webServer,
            contentEndpoint: { enabled: true, allowedAddresses: [], maxFileSize: 1024, maxContentSize: 20 }
          }
        })
      )
    );
    const tester = new EngineDetailComponentTester();

    await expect.element(tester.root.getByCss('#content-endpoint')).toMatchTextContent('Enabled · Local connections only');
    await expect.element(tester.root.getByCss('#proxy-status')).toMatchTextContent('Enabled on port 8888 · Local connections only');
  });

  test('should display an empty certificate store', async () => {
    const tester = new EngineDetailComponentTester();

    await expect.element(tester.root.getByCss('#certificate-store')).toHaveTextContent('No certificate');
    await expect.element(tester.certificateCounts).toHaveLength(0);
    await expect.element(tester.root.getByCss('#certificates-to-renew')).not.toBeInTheDocument();
  });

  test('should link to the audit trail, the metrics history, the scan modes and the custom transformers', async () => {
    const tester = new EngineDetailComponentTester();

    await expect.element(tester.root.getByCss('#audit-log-link')).toHaveAttribute('href', '/monitoring/audit');
    await expect.element(tester.root.getByCss('#metrics-link')).toHaveAttribute('href', '/monitoring/metrics');
    await expect.element(tester.root.getByCss('#scan-modes-link')).toHaveAttribute('href', '/scan-modes');
    await expect.element(tester.root.getByCss('#transformers-link')).toHaveAttribute('href', '/transformers');
  });

  test('should display the certificate of the store the web server serves https with', async () => {
    certificateService.list.mockReturnValue(of([testData.certificates.list[0]]));
    engineService.getEngineSettings.mockReturnValue(
      of(
        buildEngineSettings({
          webServer: {
            ...engineSettings.webServer,
            https: { enabled: true, certificateId: testData.certificates.list[0].id }
          }
        })
      )
    );
    const tester = new EngineDetailComponentTester();

    await expect.element(tester.root.getByCss('#web-server-protocol')).toMatchTextContent(`HTTPS (${testData.certificates.list[0].name})`);
    await expect.element(tester.root.getByCss('#web-server-hsts')).not.toBeInTheDocument();
  });

  describe('Strict-Transport-Security', () => {
    beforeEach(() => {
      certificateService.list.mockReturnValue(of([testData.certificates.list[0]]));
      engineService.getEngineSettings.mockReturnValue(
        of(
          buildEngineSettings({
            webServer: {
              ...engineSettings.webServer,
              https: { enabled: true, certificateId: testData.certificates.list[0].id },
              strictTransportSecurity: true
            }
          })
        )
      );
    });

    test('should display that the web server sends it', async () => {
      const tester = new EngineDetailComponentTester();

      await expect.element(tester.root.getByCss('#web-server-hsts')).toHaveTextContent('· HSTS');
    });

    test('should display that the web server does not send it with a self-signed certificate, even ignored', async () => {
      engineService.getSecurityWarnings.mockReturnValue(
        of([
          {
            warning: 'web-server-self-signed',
            certificateId: 'certificateId',
            certificateName: 'Certificate 1',
            connector: null,
            ignored: true
          }
        ])
      );
      const tester = new EngineDetailComponentTester();

      await expect
        .element(tester.root.getByCss('#web-server-hsts'))
        .toHaveTextContent('· HSTS not sent: the web server serves HTTP or a self-signed certificate');
    });
  });

  test('should display a disabled proxy server and no retention durations', async () => {
    engineService.getEngineSettings.mockReturnValue(
      of(
        buildEngineSettings({
          auditRetentionDuration: null,
          metricsRetentionDuration: null,
          proxyServer: {
            ...engineSettings.proxyServer,
            enabled: false,
            forward: { ...engineSettings.proxyServer.forward, enabled: true, url: 'http://upstream:3128' },
            allowedAddresses: [{ address: '192.168.2.0/24', description: 'Devices' }]
          }
        })
      )
    );
    const tester = new EngineDetailComponentTester();

    await expect.element(tester.root.getByCss('#audit-retention-duration')).toHaveTextContent('0 days');
    await expect.element(tester.root.getByCss('#metrics-retention-duration')).toHaveTextContent('0 days');
    await expect.element(tester.settingRows.nth(9)).toMatchTextContent('Proxy serverDisabled');
    // the upstream proxy and the addresses allowed on a disabled proxy server are not displayed
    await expect.element(tester.settingRows).toHaveLength(10);
  });

  test('should warn about a proxy server without authentication, forwarding requests to every destination', async () => {
    engineService.getEngineSettings.mockReturnValue(
      of(
        buildEngineSettings({
          proxyServer: {
            ...engineSettings.proxyServer,
            username: null,
            allowedDestinations: [
              { host: '*', port: null, description: 'Every destination' },
              { host: 'localhost', port: 8080, description: '' }
            ]
          }
        })
      )
    );
    const tester = new EngineDetailComponentTester();

    await expect
      .element(tester.root.getByCss('#proxy-anonymous-warning'))
      .toHaveTextContent(
        'The proxy server accepts clients without authentication. Set a username and a password: they are required to save its settings.'
      );
    await expect
      .element(tester.root.getByCss('#proxy-every-destination-warning'))
      .toHaveTextContent(
        'The proxy server forwards requests to every destination (*): restrict its destinations to the hosts its clients need to reach.'
      );
    await expect.element(tester.root.getByCss('#proxy-allowed-destinations')).toHaveTextContent('*, localhost:8080');
  });

  test('should tell a proxy server without destination refuses every request', async () => {
    engineService.getEngineSettings.mockReturnValue(
      of(buildEngineSettings({ proxyServer: { ...engineSettings.proxyServer, allowedDestinations: [] } }))
    );
    const tester = new EngineDetailComponentTester();

    await expect
      .element(tester.root.getByCss('#proxy-allowed-destinations'))
      .toHaveTextContent('No destination: the proxy server refuses every request.');
  });

  test('should display the certificate the proxy server serves HTTPS with', async () => {
    certificateService.list.mockReturnValue(of(testData.certificates.list));
    engineService.getEngineSettings.mockReturnValue(
      of(
        buildEngineSettings({
          proxyServer: { ...engineSettings.proxyServer, https: { enabled: true, certificateId: testData.certificates.list[0].id } }
        })
      )
    );
    const tester = new EngineDetailComponentTester();

    await expect.element(tester.root.getByCss('#proxy-protocol')).toMatchTextContent(`HTTPS (${testData.certificates.list[0].name})`);
  });

  test('should display the upstream proxy the proxy server forwards to', async () => {
    engineService.getEngineSettings.mockReturnValue(
      of(
        buildEngineSettings({
          proxyServer: {
            ...engineSettings.proxyServer,
            forward: { ...engineSettings.proxyServer.forward, enabled: true, url: 'http://upstream:3128' }
          }
        })
      )
    );
    const tester = new EngineDetailComponentTester();

    await expect.element(tester.root.getByCss('#forward-proxy')).toHaveTextContent('http://upstream:3128');
  });

  test('should display the addresses allowed on the web server, the content endpoints and the proxy server', async () => {
    engineService.getEngineSettings.mockReturnValue(
      of(
        buildEngineSettings({
          webServer: {
            ...engineSettings.webServer,
            allowedAddresses: [
              { address: '192.168.1.0/24', description: 'Plant' },
              { address: 'fd00::/8', description: '' }
            ],
            contentEndpoint: {
              enabled: true,
              allowedAddresses: [{ address: '10.0.0.12', description: 'MES' }],
              maxFileSize: 1024,
              maxContentSize: 20
            }
          },
          proxyServer: { ...engineSettings.proxyServer, allowedAddresses: [{ address: '192.168.2.0/24', description: 'Devices' }] }
        })
      )
    );
    const tester = new EngineDetailComponentTester();

    await expect.element(tester.root.getByCss('#web-server-allowed-addresses')).toHaveTextContent('192.168.1.0/24, fd00::/8');
    await expect.element(tester.root.getByText('192.168.1.0/24')).toHaveAttribute('title', 'Plant');
    await expect.element(tester.root.getByCss('#content-endpoint')).toHaveTextContent('Enabled');
    await expect.element(tester.root.getByCss('#content-endpoint-allowed-addresses')).toHaveTextContent('10.0.0.12');
    await expect.element(tester.root.getByCss('#content-endpoint-max-file-size')).toHaveTextContent('1024 MiB');
    await expect.element(tester.root.getByCss('#content-endpoint-max-content-size')).toHaveTextContent('20 MiB');
    await expect.element(tester.root.getByCss('#proxy-allowed-addresses')).toHaveTextContent('192.168.2.0/24');
  });

  test.each<[string, Type<EngineSettingsModal>]>([
    ['#edit-name-button', EditEngineGeneralModalComponent],
    ['#edit-web-server-button', EditEngineWebServerModalComponent],
    ['#edit-proxy-button', EditEngineProxyModalComponent],
    ['#edit-logger-button', EditEngineLoggerModalComponent]
  ])('should open the edit modal with %s and refresh the settings once it is closed', async (button, modalComponent) => {
    const fakeModalComponent = createMock(modalComponent);
    modalService.mockClosedModal(fakeModalComponent);
    const openSpy = vi.spyOn(modalService, 'open');
    const tester = new EngineDetailComponentTester();
    await expect.element(tester.settingRows.nth(0)).toMatchTextContent('OIBus Test');
    engineService.getEngineSettings.mockReturnValue(
      of(buildEngineSettings({ general: { name: 'Renamed', description: null, standardCertificateAuthorities: 'bundled' } }))
    );

    await tester.root.getByCss(button).click();

    expect(openSpy.mock.lastCall?.[0]).toBe(modalComponent);
    expect(fakeModalComponent.initialize).toHaveBeenCalledWith(engineSettings);
    await expect.element(tester.settingRows.nth(0)).toMatchTextContent('Renamed');
    expect(engineService.getEngineSettings).toHaveBeenCalledTimes(2);
  });

  test('should not refresh the settings when an edit modal is dismissed', async () => {
    modalService.mockDismissedModal(createMock(EditEngineGeneralModalComponent));
    const tester = new EngineDetailComponentTester();

    await tester.root.getByCss('#edit-name-button').click();

    expect(engineService.getEngineSettings).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['#show-audit-general-button', 'engine_general'],
    ['#show-audit-web-server-button', 'engine_web_server'],
    ['#show-audit-proxy-button', 'engine_proxy_server'],
    ['#show-audit-logger-button', 'engine_logging']
  ])('should open the audit history of an engine settings section with %s', async (button, section) => {
    const fakeAuditComponent = createMock(AuditHistoryModalComponent);
    modalService.mockClosedModal(fakeAuditComponent);
    const tester = new EngineDetailComponentTester();

    await tester.root.getByCss(button).click();

    expect(fakeAuditComponent.prepare).toHaveBeenCalledWith(section, engineSettings.id);
  });

  describe('metrics polling', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    });

    afterEach(() => vi.useRealTimers());

    test('should display the engine metrics and refresh them periodically', async () => {
      engineService.getEngineMetrics.mockReturnValueOnce(of(testData.engine.metrics));
      engineService.getEngineMetrics.mockReturnValue(of({ ...testData.engine.metrics, processCpuUsageInstant: 0.5 }));
      const tester = new EngineDetailComponentTester();

      await vi.advanceTimersByTimeAsync(0);
      expect(engineService.getEngineMetrics).toHaveBeenCalledTimes(1);
      await expect.element(tester.engineCpu).toHaveTextContent('0%');

      await vi.advanceTimersByTimeAsync(METRICS_REFRESH_INTERVAL_MS);
      expect(engineService.getEngineMetrics).toHaveBeenCalledTimes(2);
      await expect.element(tester.engineCpu).toHaveTextContent('50%');

      tester.fixture.destroy();
      await vi.advanceTimersByTimeAsync(METRICS_REFRESH_INTERVAL_MS);
      expect(engineService.getEngineMetrics).toHaveBeenCalledTimes(2);
    });
  });

  test('should restart after confirmation', async () => {
    const restartSubject = new Subject<void>();
    engineService.restart.mockReturnValue(restartSubject);
    confirmationService.confirm.mockReturnValue(of(undefined));
    const tester = new EngineDetailComponentTester();

    await tester.openActions();

    await tester.restartButton.click();

    expect(confirmationService.confirm).toHaveBeenCalledWith({ messageKey: 'engine.confirm-restart' });
    expect(engineService.restart).toHaveBeenCalled();
    await expect.element(tester.restartButton).toBeDisabled();
    // the toggle of the menu, closed once an action is chosen, shows that the action runs
    await expect.element(tester.actionsToggle.getByCss('.spinner-border')).toBeInTheDocument();

    restartSubject.next();
    restartSubject.complete();

    expect(notificationService.success).toHaveBeenCalledWith('engine.restart-complete');
    await expect.element(tester.restartButton).toBeEnabled();
    await expect.element(tester.actionsToggle.getByCss('.spinner-border')).not.toBeInTheDocument();
  });

  test('should not restart if not confirmed', async () => {
    confirmationService.confirm.mockReturnValue(EMPTY);
    const tester = new EngineDetailComponentTester();

    await tester.openActions();

    await tester.restartButton.click();

    expect(engineService.restart).not.toHaveBeenCalled();
    expect(notificationService.success).not.toHaveBeenCalled();
  });

  test('should dump memory after confirmation', async () => {
    engineService.dumpMemory.mockReturnValue(of({ filename: 'oibus-memory-dump.heapsnapshot' }));
    confirmationService.confirm.mockReturnValue(of(undefined));
    const tester = new EngineDetailComponentTester();

    await tester.openActions();

    await tester.memoryDumpButton.click();

    expect(confirmationService.confirm).toHaveBeenCalledWith({
      titleKey: 'engine.confirm-memory-dump-title',
      messageKey: 'engine.confirm-memory-dump'
    });
    expect(notificationService.success).toHaveBeenCalledWith('engine.memory-dump-complete', {
      filename: 'oibus-memory-dump.heapsnapshot'
    });
  });

  test('should not dump memory if not confirmed', async () => {
    confirmationService.confirm.mockReturnValue(EMPTY);
    const tester = new EngineDetailComponentTester();

    await tester.openActions();

    await tester.memoryDumpButton.click();

    expect(engineService.dumpMemory).not.toHaveBeenCalled();
  });

  test('should export the configuration', async () => {
    const exportSubject = new Subject<void>();
    configTransferService.export.mockReturnValue(exportSubject);
    const tester = new EngineDetailComponentTester();

    await tester.openActions();

    await tester.exportConfigButton.click();

    expect(configTransferService.export).toHaveBeenCalled();
    await expect.element(tester.exportConfigButton).toBeDisabled();
    exportSubject.complete();
    await expect.element(tester.exportConfigButton).toBeEnabled();
  });

  test('should show an error notification when the export fails', async () => {
    configTransferService.export.mockReturnValue(throwError(() => 'boom'));
    const tester = new EngineDetailComponentTester();

    await tester.openActions();

    await tester.exportConfigButton.click();

    expect(notificationService.errorMessage).toHaveBeenCalledWith('boom');
  });

  describe('config import', () => {
    test('should reload the page once the import modal closes with a result', async () => {
      modalService.mockClosedModal(createMock(ImportConfigModalComponent), importResponse);
      const tester = new EngineDetailComponentTester();

      await tester.openActions();

      await tester.importConfigButton.click();

      expect(windowService.reload).toHaveBeenCalled();
    });

    test('should reload the page when the import modal is dismissed (e.g. Escape/backdrop) after a successful import', async () => {
      const fakeImportComponent = createMock(ImportConfigModalComponent, { result: signal(importResponse) });
      fakeImportComponent.canDismiss.mockReturnValue(true);
      // A dismissal (unlike an explicit close) completes the result without a value: only `beforeDismiss` can reload.
      modalService.mockDismissedModal(fakeImportComponent);
      const openSpy = vi.spyOn(modalService, 'open');
      const tester = new EngineDetailComponentTester();
      await tester.openActions();
      await tester.importConfigButton.click();

      const canDismiss = await openSpy.mock.lastCall![1]!.beforeDismiss!();

      expect(canDismiss).toBe(true);
      expect(windowService.reload).toHaveBeenCalled();
    });

    test('should not reload the page when the import modal is dismissed before any import has completed', async () => {
      const fakeImportComponent = createMock(ImportConfigModalComponent, { result: signal(null) });
      fakeImportComponent.canDismiss.mockReturnValue(true);
      modalService.mockDismissedModal(fakeImportComponent);
      const openSpy = vi.spyOn(modalService, 'open');
      const tester = new EngineDetailComponentTester();
      await tester.openActions();
      await tester.importConfigButton.click();

      const canDismiss = await openSpy.mock.lastCall![1]!.beforeDismiss!();

      expect(canDismiss).toBe(true);
      expect(windowService.reload).not.toHaveBeenCalled();
    });

    test('should not reload the page when the dismissal of the import modal is refused', async () => {
      const fakeImportComponent = createMock(ImportConfigModalComponent, { result: signal(importResponse) });
      fakeImportComponent.canDismiss.mockReturnValue(of(false));
      modalService.mockDismissedModal(fakeImportComponent);
      const openSpy = vi.spyOn(modalService, 'open');
      const tester = new EngineDetailComponentTester();
      await tester.openActions();
      await tester.importConfigButton.click();

      const canDismiss = await openSpy.mock.lastCall![1]!.beforeDismiss!();

      expect(canDismiss).toBe(false);
      expect(windowService.reload).not.toHaveBeenCalled();
    });

    test('should redirect to the new port instead of reloading when the import changed the web server port', async () => {
      const redirectComponent = createMock(PortRedirectModalComponent);
      const openSpy = vi
        .spyOn(modalService, 'open')
        .mockImplementation(component =>
          component === PortRedirectModalComponent
            ? fakeModal(redirectComponent)
            : fakeModal(
                createMock(ImportConfigModalComponent),
                Promise.resolve({ ...importResponse, newPort: 2224, newProtocol: 'http' as const })
              )
        );
      const tester = new EngineDetailComponentTester();

      await tester.openActions();

      await tester.importConfigButton.click();

      await vi.waitFor(() => expect(redirectComponent.initialize).toHaveBeenCalledWith(2224, 'http'));
      expect(openSpy.mock.lastCall?.[1]).toEqual({ backdrop: 'static', keyboard: false });
      expect(windowService.reload).not.toHaveBeenCalled();
    });
  });
});
