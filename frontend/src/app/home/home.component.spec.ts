import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { EMPTY, of, Subject, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { HomeMetrics } from '@oibus/shared/internal/engine.model';

import { provideI18nTesting } from '../../i18n/mock-i18n';
import testData from '../../test/test-data';
import { catchUnhandledErrors } from '../../test/unhandled-errors';
import { createMock, MockObject } from '../../test/vitest-create-mock';
import { NorthEditorService } from '../north/north-editor.service';
import { CertificateService } from '../services/certificate.service';
import { EngineService } from '../services/engine.service';
import { HistoryQueryService } from '../services/history-query.service';
import { NorthConnectorService } from '../services/north-connector.service';
import { SouthConnectorService } from '../services/south-connector.service';
import { provideCurrentUser } from '../shared/current-user-testing';
import { NotificationService } from '../shared/notification.service';
import { METRICS_REFRESH_INTERVAL_MS } from '../shared/polling';
import { SouthEditorService } from '../south/south-editor.service';
import { HomeComponent } from './home.component';

class HomeComponentTester {
  readonly fixture = TestBed.createComponent(HomeComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly flowTitle = this.root.getByRole('heading', { name: 'Data flow' });
  readonly engineCard = this.root.getByCss('#engine-card');
  readonly engineCpu = this.root.getByCss('#engine-cpu');
  readonly engineMemory = this.root.getByCss('#engine-memory');
  readonly engineFreeMemory = this.root.getByCss('#engine-free-memory');
  readonly engineUptime = this.root.getByCss('#engine-uptime');
  readonly nodes = this.root.getByCss('.data-flow-node');
  readonly labels = this.root.getByCss('.data-flow-label');
  readonly northMetrics = this.root.getByCss('.north-metrics');
  readonly attention = this.root.getByCss('#attention');
  readonly empty = this.root.getByCss('#home-empty');
  readonly createSouth = this.root.getByCss('#create-south');
  readonly createNorth = this.root.getByCss('#create-north');
  readonly southFilter = this.root.getByCss('#south-filter');
  readonly northFilter = this.root.getByCss('#north-filter');
  readonly historyQueries = this.root.getByCss('#history-queries-card');
}

describe('HomeComponent', () => {
  let southService: MockObject<SouthConnectorService>;
  let northService: MockObject<NorthConnectorService>;
  let engineService: MockObject<EngineService>;
  let certificateService: MockObject<CertificateService>;
  let historyQueryService: MockObject<HistoryQueryService>;
  let notificationService: MockObject<NotificationService>;
  let southEditor: MockObject<SouthEditorService>;
  let northEditor: MockObject<NorthEditorService>;

  // the second connector of each list is disabled
  const [north1, north2] = testData.north.listLight;
  const [south1, south2, south3] = testData.south.listLight;
  const homeMetrics: HomeMetrics = {
    norths: { [north1.id]: testData.north.metrics, [north2.id]: testData.north.metrics },
    engine: testData.engine.metrics,
    souths: { [south1.id]: testData.south.metrics, [south2.id]: testData.south.metrics, [south3.id]: testData.south.metrics }
  };

  beforeEach(() => {
    southService = createMock(SouthConnectorService);
    northService = createMock(NorthConnectorService);
    engineService = createMock(EngineService);
    certificateService = createMock(CertificateService);
    historyQueryService = createMock(HistoryQueryService);
    notificationService = createMock(NotificationService);
    southEditor = createMock(SouthEditorService);
    northEditor = createMock(NorthEditorService);
    southEditor.open.mockReturnValue(EMPTY);
    northEditor.open.mockReturnValue(EMPTY);
    historyQueryService.list.mockReturnValue(of(testData.historyQueries.listLight));
    certificateService.list.mockReturnValue(of([]));
    engineService.getHomeMetrics.mockReturnValue(of(homeMetrics));
    engineService.getServerIdentityReviews.mockReturnValue(of([]));
    engineService.getWebServerCertificate.mockReturnValue(of({ selfSigned: false, certificateId: null, certificateName: null }));
    engineService.getDataFlow.mockReturnValue(of(testData.engine.dataFlow));
    southService.list.mockReturnValue(of(testData.south.listLight));
    northService.list.mockReturnValue(of(testData.north.listLight));

    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideI18nTesting(),
        provideCurrentUser(),
        { provide: SouthConnectorService, useValue: southService },
        { provide: NorthConnectorService, useValue: northService },
        { provide: EngineService, useValue: engineService },
        { provide: CertificateService, useValue: certificateService },
        { provide: HistoryQueryService, useValue: historyQueryService },
        { provide: NotificationService, useValue: notificationService },
        { provide: SouthEditorService, useValue: southEditor },
        { provide: NorthEditorService, useValue: northEditor }
      ]
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('should display the data flow', async () => {
    const tester = new HomeComponentTester();

    await expect.element(tester.flowTitle).toBeVisible();
    await expect.element(tester.empty).not.toBeInTheDocument();
  });

  test('should display every connector, the disabled ones after, linked through the transformers', async () => {
    const tester = new HomeComponentTester();

    // South 1, South 3, South 2 (disabled), the OIBus API, then North 1 and North 2 (disabled)
    await expect.element(tester.nodes).toHaveLength(6);
    await expect.element(tester.nodes.nth(0)).toMatchTextContent(south1.name);
    await expect.element(tester.nodes.nth(1)).toMatchTextContent(south3.name);
    await expect.element(tester.nodes.nth(2)).toMatchTextContent(`${south2.name}Microsoft SQL Server™Disabled`);
    await expect.element(tester.nodes.nth(3)).toMatchTextContent('OIBus API');
    await expect.element(tester.nodes.nth(4)).toMatchTextContent(north1.name);
    await expect.element(tester.nodes.nth(5)).toMatchTextContent(north2.name);
    await expect.element(tester.labels).toHaveLength(3);
    await expect.element(tester.labels.nth(0)).toHaveTextContent('2 items');
  });

  test('should only display the connectors matching the filters of the URL', async () => {
    await TestBed.inject(Router).navigateByUrl('/?southStatus=enabled&southType=opcua&northName=north%202');
    const tester = new HomeComponentTester();

    // South 3, the only enabled OPC UA south, the OIBus API (not filtered), and North 2
    await expect.element(tester.nodes).toHaveLength(3);
    await expect.element(tester.nodes.nth(0)).toMatchTextContent(south3.name);
    await expect.element(tester.nodes.nth(1)).toMatchTextContent('OIBus API');
    await expect.element(tester.nodes.nth(2)).toMatchTextContent(north2.name);
    await expect.element(tester.southFilter).toMatchTextContent('1 of 3');
    await expect.element(tester.northFilter).toMatchTextContent('1 of 2');
  });

  test('should start a connector from the data flow, then load its side again', async () => {
    const started = new Subject<void>();
    southService.start.mockReturnValue(started);
    const tester = new HomeComponentTester();
    const toggle = tester.root.getByCss(`[data-node="south:${south2.id}"] .data-flow-toggle`);
    await expect.element(tester.nodes).toHaveLength(6);
    southService.list.mockReturnValue(of(testData.south.listLight.map(south => ({ ...south, enabled: true }))));

    await toggle.click();

    expect(southService.start).toHaveBeenCalledWith(south2.id);
    await expect.element(toggle).toBeDisabled();

    started.next();
    started.complete();

    await expect.element(tester.root.getByCss(`[data-node="south:${south2.id}"]`)).not.toHaveClass('disabled');
    await expect.element(toggle).toBeEnabled();
    expect(notificationService.success).toHaveBeenCalledWith('south.started', { name: south2.name });
    expect(northService.list).toHaveBeenCalledOnce();
  });

  test('should stop a north from the data flow', async () => {
    northService.stop.mockReturnValue(of(undefined));
    const tester = new HomeComponentTester();
    await expect.element(tester.nodes).toHaveLength(6);
    northService.list.mockReturnValue(of(testData.north.listLight.map(north => ({ ...north, enabled: false }))));

    await tester.root.getByCss(`[data-node="north:${north1.id}"] .data-flow-toggle`).click();

    expect(northService.stop).toHaveBeenCalledWith(north1.id);
    await expect.element(tester.root.getByCss(`[data-node="north:${north1.id}"]`)).toHaveClass('disabled');
    expect(notificationService.success).toHaveBeenCalledWith('north.stopped', { name: north1.name });
  });

  test('should keep the connectors shown when loading them again fails', async () => {
    southService.stop.mockReturnValue(of(undefined));
    const tester = new HomeComponentTester();
    await expect.element(tester.nodes).toHaveLength(6);
    southService.list.mockReturnValue(throwError(() => new Error('failed')));
    const unhandledErrors = catchUnhandledErrors();

    await tester.root.getByCss(`[data-node="south:${south1.id}"] .data-flow-toggle`).click();

    await expect.element(tester.root.getByCss(`[data-node="south:${south1.id}"] .data-flow-toggle`)).toBeEnabled();
    await expect.element(tester.nodes).toHaveLength(6);
    await expect.element(tester.flowTitle).toBeVisible();
    expect(unhandledErrors).toHaveBeenCalledOnce();
  });

  test('should display the running history queries', async () => {
    const tester = new HomeComponentTester();

    await expect.element(tester.historyQueries).toMatchTextContent(testData.historyQueries.listLight[0].name);
  });

  test('should display the engine metrics in a card linking to the engine page', async () => {
    const tester = new HomeComponentTester();

    await expect.element(tester.engineCard).toHaveAttribute('href', '/engine');
    await expect.element(tester.engineCpu).toHaveTextContent('0%');
    await expect.element(tester.engineMemory).toHaveTextContent('5 B');
    await expect.element(tester.engineFreeMemory).toHaveTextContent('13%');
    await expect.element(tester.engineUptime).not.toBeEmptyDOMElement();
  });

  test('should display the connectors without their metrics until they come', async () => {
    engineService.getHomeMetrics.mockReturnValue(of({ ...homeMetrics, norths: {} }));
    const tester = new HomeComponentTester();

    await expect.element(tester.nodes).toHaveLength(6);
    await expect.element(tester.northMetrics).not.toBeInTheDocument();
  });

  test('should display the connectors without links when the data flow cannot be retrieved', async () => {
    engineService.getDataFlow.mockReturnValue(throwError(() => new Error('failed')));
    const tester = new HomeComponentTester();

    // no OIBus API: no north takes data
    await expect.element(tester.nodes).toHaveLength(5);
    await expect.element(tester.labels).not.toBeInTheDocument();
  });

  test('should poll the home metrics', async () => {
    vi.useFakeTimers();
    engineService.getHomeMetrics.mockReturnValueOnce(of({ norths: {}, engine: testData.engine.metrics, souths: {} }));
    const tester = new HomeComponentTester();

    await vi.advanceTimersByTimeAsync(0);
    expect(engineService.getHomeMetrics).toHaveBeenCalledTimes(1);
    await expect.element(tester.engineCpu).toBeInTheDocument();
    await expect.element(tester.northMetrics).not.toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(METRICS_REFRESH_INTERVAL_MS);

    expect(engineService.getHomeMetrics).toHaveBeenCalledTimes(2);
    await expect.element(tester.northMetrics).toHaveLength(1);
    tester.fixture.destroy();
  });

  test('should show what needs attention', async () => {
    certificateService.list.mockReturnValue(of(testData.certificates.store));
    const tester = new HomeComponentTester();

    await expect.element(tester.attention).toMatchTextContent('Certificate Plant CA');
    // the enabled north with data in error
    await expect.element(tester.attention).toMatchTextContent('North North 1: 20 B of data in error');
  });

  test('should invite to create the first connectors of a new OIBus', async () => {
    southService.list.mockReturnValue(of([]));
    northService.list.mockReturnValue(of([]));
    const tester = new HomeComponentTester();

    await expect.element(tester.empty).toMatchTextContent('Set up your first data flow');
    await tester.createSouth.click();
    expect(southEditor.open).toHaveBeenCalledWith();
    await tester.createNorth.click();
    expect(northEditor.open).toHaveBeenCalledWith();
    await expect.element(tester.flowTitle).not.toBeInTheDocument();
    await expect.element(tester.engineCard).toBeInTheDocument();
  });

  test('should display the flow when only one side has connectors', async () => {
    northService.list.mockReturnValue(of([]));
    const tester = new HomeComponentTester();

    await expect.element(tester.flowTitle).toBeVisible();
    await expect.element(tester.empty).not.toBeInTheDocument();
  });
});
