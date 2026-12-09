import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { PresentedServerIdentity } from '@oibus/shared/domain/server-identity.model';
import { ServerTrustStateDTO } from '@oibus/shared/internal/server-identity.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import testData from '../../../../test/test-data';
import { provideCurrentUser } from '../../current-user-testing';
import { ServerTrustPanelComponent } from './server-trust-panel.component';

const { trustedIdentities, presented, states } = testData.serverTrust;

class ServerTrustPanelComponentTester {
  readonly fixture = TestBed.createComponent(ServerTrustPanelComponent);
  readonly component = this.fixture.componentInstance;
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading', { level: 5 });
  readonly notTrusted = this.root.getByCss('#server-not-trusted');
  readonly notTrustedMessage = this.root.getByCss('#server-not-trusted span');
  readonly reviewButton = this.root.getByRole('button', { name: 'Review and trust' });
  readonly trustedEntry = this.root.getByCss('#server-trusted-entry');
  readonly trustedEntryLink = this.root.getByCss('#server-trusted-entry-link');
  readonly trustedBy = this.root.getByCss('#server-trusted-by');
  readonly certificationAuthority = this.root.getByCss('#server-identity-certification-authority');
  readonly fingerprint = this.root.getByCss('#server-identity-fingerprint');

  constructor(serverTrust: ServerTrustStateDTO, titleKey?: string) {
    this.fixture.componentRef.setInput('serverTrust', serverTrust);
    if (titleKey) {
      this.fixture.componentRef.setInput('titleKey', titleKey);
    }
  }
}

describe('ServerTrustPanelComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideI18nTesting(), provideCurrentUser(), provideRouter([])]
    });
  });

  test('should display the messages of another client than a connector', async () => {
    const tester = new ServerTrustPanelComponentTester(states.unknownRefused, 'oia-module.registration.server-trust.title');
    tester.fixture.componentRef.setInput('refusedKey', 'oia-module.registration.server-trust.refused');

    await expect.element(tester.title).toHaveTextContent('Identity of OIAnalytics');
    await expect
      .element(tester.notTrustedMessage)
      .toHaveTextContent(
        'OIBus refused to connect to OIAnalytics: its certificate does not validate, and no certificate is trusted for it.'
      );
  });

  test('should display the identity trusted', async () => {
    const tester = new ServerTrustPanelComponentTester(states.trusted);

    await expect.element(tester.title).toHaveTextContent('Identity of the server');
    await expect.element(tester.trustedEntry).toMatchTextContent(/^Trusted host key of the certificate store:\s*SFTP server/);
    await expect.element(tester.trustedEntryLink).toHaveTextContent('SFTP server');
    await expect
      .element(tester.trustedEntryLink)
      .toHaveAttribute('href', `/certificates?certificate=${trustedIdentities.sshHostKey.certificateId}`);
    await expect.element(tester.trustedBy).toHaveTextContent('(added by Admin on 1 Jan 2026, 01:00)');
    await expect.element(tester.fingerprint).toHaveTextContent(trustedIdentities.sshHostKey.fingerprint);
    await expect.element(tester.notTrusted).not.toBeInTheDocument();
  });

  test('should display the certification authority trusted', async () => {
    const tester = new ServerTrustPanelComponentTester({
      identity: {
        ...trustedIdentities.x509,
        details: { ...trustedIdentities.x509.details, certificationAuthority: true }
      },
      pending: null
    });

    await expect.element(tester.trustedEntry).toMatchTextContent(/^Trusted certificate of the certificate store:\s*OPC UA server/);
    await expect.element(tester.certificationAuthority).toBeInTheDocument();
  });

  test('should show no identity when none is trusted nor refused', async () => {
    // the page shows no panel then (see toDisplayedServerTrust)
    const tester = new ServerTrustPanelComponentTester(states.none);

    await expect.element(tester.title).toBeInTheDocument();
    await expect.element(tester.trustedBy).not.toBeInTheDocument();
    await expect.element(tester.fingerprint).not.toBeInTheDocument();
    await expect.element(tester.notTrusted).not.toBeInTheDocument();
  });

  test('should display the unknown identity refused, to review', async () => {
    const tester = new ServerTrustPanelComponentTester(states.unknownRefused);
    const reviewed: Array<PresentedServerIdentity> = [];
    tester.component.review.subscribe(presented => reviewed.push(presented));

    await expect
      .element(tester.notTrustedMessage)
      .toHaveTextContent('The connector refused to connect: its server presents an identity which is not trusted.');
    await expect.element(tester.notTrusted).toHaveClass('alert-danger');

    await tester.reviewButton.click();

    expect(reviewed).toEqual([presented.unknown]);
  });

  test('should display the changed identity refused, with the identity trusted', async () => {
    const tester = new ServerTrustPanelComponentTester(states.changedRefused);
    const reviewed: Array<PresentedServerIdentity> = [];
    tester.component.review.subscribe(presented => reviewed.push(presented));

    await expect
      .element(tester.notTrustedMessage)
      .toHaveTextContent('The connector refused to connect: its server presents another identity than the one trusted.');
    await expect.element(tester.trustedBy).toBeInTheDocument();
    await expect.element(tester.fingerprint).toHaveTextContent(trustedIdentities.otherSshHostKey.fingerprint);

    await tester.reviewButton.click();

    expect(reviewed).toEqual([presented.changed]);
  });

  test('should display a custom title', async () => {
    const tester = new ServerTrustPanelComponentTester(states.none, 'server-trust.panel.north-title');

    await expect.element(tester.title).toHaveTextContent('Identity of the North server');
  });

  describe('folded in the settings', () => {
    test('should fold the identity trusted behind its name', async () => {
      const tester = new ServerTrustPanelComponentTester(states.trusted);
      tester.fixture.componentRef.setInput('folded', true);
      const toggle = tester.root.getByCss('#server-identity-toggle');

      await expect.element(tester.title).not.toBeInTheDocument();
      await expect.element(toggle).toMatchTextContent(/Identity of the server\s*SFTP server/);
      await expect.element(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect.element(tester.trustedEntry).not.toBeInTheDocument();

      await toggle.click();

      await expect.element(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect.element(tester.root.getByCss('#server-identity-summary')).not.toBeInTheDocument();
      await expect.element(tester.trustedEntryLink).toHaveTextContent('SFTP server');
      await expect.element(tester.fingerprint).toHaveTextContent(trustedIdentities.sshHostKey.fingerprint);
    });

    test('should keep the identity refused shown, and tell when none is trusted', async () => {
      const tester = new ServerTrustPanelComponentTester(states.unknownRefused);
      tester.fixture.componentRef.setInput('folded', true);

      await expect.element(tester.reviewButton).toBeVisible();
      await expect.element(tester.root.getByCss('#server-identity-summary')).toHaveTextContent('No identity trusted yet');
      await tester.root.getByCss('#server-identity-toggle').click();
      await expect.element(tester.root.getByCss('#no-server-identity')).toHaveTextContent('No identity trusted yet');
    });
  });
});
