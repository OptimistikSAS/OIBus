import { TestBed } from '@angular/core/testing';

import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { SecurityWarningConnectorReferenceDTO, SecurityWarningDTO } from '@oibus/shared/internal/engine.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { EngineService } from '../../services/engine.service';
import { ConnectorSecurityWarningsComponent } from './connector-security-warnings.component';

class ConnectorSecurityWarningsComponentTester {
  readonly fixture = TestBed.createComponent(ConnectorSecurityWarningsComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly warnings = this.root.getByRole('status');

  constructor(connector: SecurityWarningConnectorReferenceDTO, active = true) {
    this.fixture.componentRef.setInput('connector', connector);
    this.fixture.componentRef.setInput('active', active);
  }
}

const warning = (
  type: SecurityWarningDTO['warning'],
  connector: NonNullable<SecurityWarningDTO['connector']>,
  ignored = false
): SecurityWarningDTO => ({ warning: type, certificateId: null, certificateName: null, connector, ignored });

describe('ConnectorSecurityWarningsComponent', () => {
  let engineService: MockObject<EngineService>;

  beforeEach(() => {
    engineService = createMock(EngineService);
    engineService.getSecurityWarnings.mockReturnValue(
      of([
        { warning: 'web-server-http', certificateId: null, certificateName: null, connector: null, ignored: false },
        warning('clear-text-credentials', { type: 'south', id: 'southId', name: 'Broker', side: null }),
        // ignored: only hidden from the home page
        warning('clear-text-credentials', { type: 'north', id: 'northId', name: 'Broker', side: null }, true),
        warning('opcua-security-none', { type: 'history-query', id: 'historyId', name: 'Backfill', side: 'south' }),
        warning('clear-text-credentials', { type: 'history-query', id: 'historyId', name: 'Backfill', side: 'north' }),
        warning('clear-text-credentials', { type: 'south', id: 'otherSouthId', name: 'Other', side: null })
      ])
    );
    TestBed.configureTestingModule({
      providers: [provideI18nTesting(), { provide: EngineService, useValue: engineService }]
    });
  });

  test('should show the warnings of the connector, ignored or not, with how to fix them', async () => {
    const tester = new ConnectorSecurityWarningsComponentTester({ type: 'north', id: 'northId', side: null });

    await expect.element(tester.warnings).toHaveLength(1);
    await expect
      .element(tester.warnings)
      .toHaveTextContent(
        'This connector sends its credentials without TLS, so they cross the network in clear: use a URL with TLS (https://, ' +
          'mqtts://, wss://), FTPS in an FTP connector, or tls=true in a MongoDB connection string, unless the network is trusted. How to fix it'
      );
    await expect
      .element(tester.warnings.getByRole('link', { name: 'How to fix it' }))
      .toHaveAttribute('href', '/documentation/docs/guide/advanced/oibus-security#credentials-sent-in-clear');
  });

  test('should show the warnings of one side of a history query', async () => {
    const tester = new ConnectorSecurityWarningsComponentTester({ type: 'history-query', id: 'historyId', side: 'south' });

    await expect.element(tester.warnings).toHaveLength(1);
    await expect
      .element(tester.warnings)
      .toHaveTextContent(
        'Its South connector uses the OPC UA security mode None: no signature, no encryption, and the server is not ' +
          'authenticated. Select Sign and encrypt if the server supports it. How to secure it'
      );
  });

  test('should read the warnings again when the connector is enabled or disabled', async () => {
    const tester = new ConnectorSecurityWarningsComponentTester({ type: 'south', id: 'southId', side: null });
    await expect.element(tester.warnings).toHaveLength(1);
    expect(engineService.getSecurityWarnings).toHaveBeenCalledTimes(1);

    engineService.getSecurityWarnings.mockReturnValue(of([]));
    tester.fixture.componentRef.setInput('active', false);

    await expect.element(tester.warnings).toHaveLength(0);
    expect(engineService.getSecurityWarnings).toHaveBeenCalledTimes(2);
  });

  test('should show nothing when the warnings cannot be read', async () => {
    engineService.getSecurityWarnings.mockReturnValue(throwError(() => new Error('Internal Server Error')));
    const tester = new ConnectorSecurityWarningsComponentTester({ type: 'south', id: 'southId', side: null });

    await tester.fixture.whenStable();
    await expect.element(tester.warnings).toHaveLength(0);
  });
});
