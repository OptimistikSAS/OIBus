import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { EMPTY, of, Subject } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';

import { provideI18nTesting } from '../../i18n/mock-i18n';
import testData from '../../test/test-data';
import { createMock, MockObject } from '../../test/vitest-create-mock';
import { CertificateService } from '../services/certificate.service';
import { AuditHistoryModalComponent } from '../shared/audit-history-modal/audit-history-modal.component';
import { ConfirmationService } from '../shared/confirmation.service';
import { provideCurrentUser } from '../shared/current-user-testing';
import { fakeModal, MockModalService, provideModalTesting } from '../shared/mock-modal.service.testing';
import { NotificationService } from '../shared/notification.service';
import { UsagesModalComponent } from '../shared/usages/usages-modal.component';
import { CertificateCreator } from './certificate-creator.service';
import { CertificateDetailModalComponent } from './certificate-detail-modal/certificate-detail-modal.component';
import { CertificateStoreComponent } from './certificate-store.component';
import { EditCertificateModalComponent } from './edit-certificate-modal/edit-certificate-modal.component';
import { ExportCertificateModalComponent } from './export-certificate-modal/export-certificate-modal.component';
import { RevokeCertificateModalComponent } from './revoke-certificate-modal/revoke-certificate-modal.component';

// Certificate 1 (key pair, expired, unused), HTTPS (key pair of the web server), Old server (revoked), Plant CA (expiring,
// in use), SFTP server (SSH host key)
const [plantCa, sftpServer, oldServer, https] = testData.certificates.store;
const certificate1 = testData.certificates.list[0];
const certificates: Array<CertificateDTO> = [...testData.certificates.store, certificate1];

class CertificateStoreComponentTester {
  readonly fixture = TestBed.createComponent(CertificateStoreComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading', { level: 1 });
  readonly addButton = this.root.getByRole('button', { name: 'Add', exact: true });
  readonly search = this.root.getByLabelText('Search by name, subject, issuer or fingerprint');
  readonly sortByExpiry = this.root.getByRole('button', { name: 'Expires' });
  readonly rows = this.root.getByCss('tbody tr');
  readonly names = this.root.getByCss('tbody tr .certificate-name');
  readonly noCertificate = this.root.getByText('No certificate', { exact: true });
  readonly noMatch = this.root.getByText('No certificate matches the search and the filters');
  readonly filterCount = this.root.getByCss('.filter-count');
  readonly resetFilters = this.root.getByRole('button', { name: 'Reset filters' });

  row(certificate: CertificateDTO) {
    return this.root.getByTestId(`certificate-${certificate.id}`);
  }

  chip(name: string) {
    return this.root.getByRole('button', { name, exact: true });
  }

  async displayedNames(): Promise<Array<string>> {
    await expect.element(this.rows.first()).toBeInTheDocument();
    return this.names.elements().map(element => element.textContent!.trim());
  }
}

describe('CertificateStoreComponent', () => {
  let certificateService: MockObject<CertificateService>;
  let certificateCreator: MockObject<CertificateCreator>;
  let confirmationService: MockObject<ConfirmationService>;
  let notificationService: MockObject<NotificationService>;
  let modalService: MockModalService<
    | CertificateDetailModalComponent
    | EditCertificateModalComponent
    | ExportCertificateModalComponent
    | RevokeCertificateModalComponent
    | AuditHistoryModalComponent
    | UsagesModalComponent
  >;

  async function createTester(url = '/'): Promise<CertificateStoreComponentTester> {
    await TestBed.inject(Router).navigateByUrl(url);
    return new CertificateStoreComponentTester();
  }

  function queryParams() {
    const router = TestBed.inject(Router);
    return router.parseUrl(router.url).queryParams;
  }

  beforeEach(() => {
    certificateService = createMock(CertificateService);
    certificateCreator = createMock(CertificateCreator);
    confirmationService = createMock(ConfirmationService);
    notificationService = createMock(NotificationService);
    certificateService.list.mockReturnValue(of(certificates));
    certificateService.listAuthorities.mockReturnValue(of(testData.certificates.authorities));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideModalTesting(),
        provideCurrentUser(),
        provideRouter([]),
        { provide: CertificateService, useValue: certificateService },
        { provide: CertificateCreator, useValue: certificateCreator },
        { provide: ConfirmationService, useValue: confirmationService },
        { provide: NotificationService, useValue: notificationService }
      ]
    });
    modalService = TestBed.inject(MockModalService);
  });

  test('should display the certificates sorted by name, with what they are and whom they identify', async () => {
    const tester = await createTester();

    await expect.element(tester.title).toHaveTextContent('Certificates(5)');
    expect(await tester.displayedNames()).toEqual(['Certificate 1', 'HTTPS', 'Old server', 'Plant CA', 'SFTP server']);
    const caRow = tester.row(plantCa);
    await expect.element(caRow).toMatchTextContent('Issues the certificates of the OPC UA servers');
    await expect.element(caRow).toMatchTextContent('Trust');
    await expect.element(caRow).toMatchTextContent('Certification authority');
    await expect.element(caRow).toMatchTextContent('CN=Plant CA, O=Plant, C=FR');
    await expect.element(caRow).toMatchTextContent('Issued by CN=Root CA, O=Plant, C=FR');
    await expect.element(caRow).toMatchTextContent('EC P-384');
    await expect.element(caRow).toMatchTextContent('Expiring');
    await expect.element(tester.row(https)).toMatchTextContent('Key pair');
    await expect.element(tester.row(https)).toMatchTextContent('Server authentication');
    await expect.element(tester.row(https)).toMatchTextContent('Self-signed');
    await expect.element(tester.row(oldServer)).toMatchTextContent('Server certificate');
    await expect.element(tester.row(sftpServer)).toMatchTextContent('SSH host key');
    await expect.element(tester.row(sftpServer)).toMatchTextContent('SHA256:abcdef');
    await expect.element(tester.row(sftpServer)).toMatchTextContent('ssh-ed25519');
    await expect.element(tester.row(sftpServer)).toMatchTextContent('No expiry');
    await expect.element(tester.row(sftpServer)).toMatchTextContent('Unused');
  });

  test('should show the certification authorities of Node.js and of the operating system below, in one collapsed list', async () => {
    const tester = await createTester();

    const authorities = tester.root.getByTestId('certificate-authorities');
    await expect
      .element(authorities.getByRole('button', { name: /Certification authorities of Node.js and of the operating system/ }))
      .toMatchTextContent(/\(3\)\s*1 revoked/);
    await expect.element(authorities.getByCss('.authority-row')).not.toBeInTheDocument();
  });

  test('should mute an expired certificate, its expiry in red, and grey a revoked one', async () => {
    const tester = await createTester();

    await expect.element(tester.row(certificate1)).toHaveClass('expired-row');
    await expect.element(tester.row(certificate1).getByCss('.expiry')).toHaveClass('text-danger');
    await expect.element(tester.row(certificate1)).toMatchTextContent('Expired');
    await expect.element(tester.row(plantCa).getByCss('.expiry')).not.toHaveClass('text-danger');
    await expect.element(tester.row(oldServer)).toHaveClass('revoked-row');
    await expect.element(tester.row(oldServer).getByCss('.badge.text-bg-secondary').first()).toHaveTextContent('Revoked');
  });

  test('should warn about a certificate in use that expires soon, naming its users', async () => {
    const tester = await createTester();

    await expect
      .element(tester.row(plantCa).getByRole('img', { name: 'Expires soon and used by OPC UA south, oia.example.com' }))
      .toBeVisible();
    // expired, but unused
    await expect.element(tester.row(certificate1).getByRole('img')).not.toBeInTheDocument();
  });

  test('should link to what uses a certificate', async () => {
    const usagesModal = createMock(UsagesModalComponent);
    modalService.mockClosedModal(usagesModal);
    const tester = await createTester();

    await expect.element(tester.row(plantCa)).toMatchTextContent('South1Engine1');
    await tester.row(plantCa).getByRole('button', { name: 'Show what uses Plant CA' }).click();

    expect(usagesModal.prepare).toHaveBeenCalledWith('Plant CA', [
      { category: 'south', name: 'OPC UA south', link: ['/south', 'southId'], details: [{ key: 'engine.certificate.purposes.trust' }] },
      {
        category: 'engine',
        name: 'oia.example.com',
        link: ['/engine', 'oianalytics'],
        details: [{ key: 'engine.certificate.usages.types.registration' }, { key: 'engine.certificate.purposes.trust' }]
      }
    ]);
  });

  test('should display a caption when the store is empty', async () => {
    certificateService.list.mockReturnValue(of([]));
    const tester = await createTester();

    await expect.element(tester.noCertificate).toBeVisible();
  });

  test('should show a spinner while the certificates are loaded', async () => {
    certificateService.list.mockReturnValue(new Subject<Array<CertificateDTO>>());
    const tester = await createTester();

    await expect.element(tester.root.getByCss('oi-loading-spinner')).toBeInTheDocument();
  });

  test('should sort by update date, and show who updated each certificate', async () => {
    certificateService.list.mockReturnValue(
      of([
        { ...plantCa, updatedAt: '2026-03-01T00:00:00.000Z' },
        { ...https, updatedAt: '2026-01-01T00:00:00.000Z' },
        { ...certificate1, updatedAt: '2026-02-01T00:00:00.000Z' }
      ])
    );
    const tester = await createTester();

    await tester.root.getByRole('button', { name: 'Updated on' }).click();

    await vi.waitFor(() => expect(queryParams()).toEqual({ sort: 'updatedAt:asc' }));
    await expect
      .poll(() => tester.names.elements().map(element => element.textContent!.trim()))
      .toEqual(['HTTPS', 'Certificate 1', 'Plant CA']);
    await expect.element(tester.row(plantCa)).toMatchTextContent('1 Mar 2026');
  });

  test('should sort by expiry, the entries without expiry last', async () => {
    const tester = await createTester();

    await tester.sortByExpiry.click();

    await vi.waitFor(() => expect(queryParams()).toEqual({ sort: 'expiry:asc' }));
    expect(await tester.displayedNames()).toEqual(['Certificate 1', 'Plant CA', 'Old server', 'HTTPS', 'SFTP server']);

    await tester.sortByExpiry.click();

    await vi.waitFor(() => expect(queryParams()).toEqual({ sort: 'expiry:desc' }));
    await expect.element(tester.names.first()).toHaveTextContent('Old server');
    await expect.element(tester.names.last()).toHaveTextContent('SFTP server');
  });

  test('should show the certificates by page, kept in the URL', async () => {
    certificateService.list.mockReturnValue(
      of(
        Array.from({ length: 25 }, (_, index) => ({
          ...certificate1,
          id: `id${index}`,
          name: `Certificate ${String(index).padStart(2, '0')}`
        }))
      )
    );
    const tester = await createTester();
    await expect.element(tester.rows).toHaveLength(20);

    await tester.root.getByCss('oi-pagination').getByRole('link', { name: '2' }).click();

    await vi.waitFor(() => expect(queryParams()).toEqual({ page: '1' }));
    await expect.element(tester.rows).toHaveLength(5);
  });

  describe('filters kept in the URL', () => {
    test.each([
      { url: '/?search=plant', names: ['Plant CA'] },
      { url: '/?search=root%20ca', names: ['Plant CA'] },
      { url: '/?search=de:ad', names: ['Old server'] },
      { url: '/?search=old.example', names: ['Old server'] },
      { url: '/?purpose=server-authentication', names: ['Certificate 1', 'HTTPS'] },
      { url: '/?purpose=trust&format=x509', names: ['Old server', 'Plant CA'] },
      { url: '/?status=revoked', names: ['Old server'] },
      { url: '/?validity=expiring&validity=expired&usage=used&status=active', names: ['Plant CA'] },
      { url: '/?usage=unused', names: ['Certificate 1', 'SFTP server'] },
      { url: '/?keyType=ssh-ed25519&keyType=ec', names: ['Plant CA', 'SFTP server'] }
    ])('should show the certificates matching $url', async ({ url, names }) => {
      const tester = await createTester(url);

      expect(await tester.displayedNames()).toEqual(names);
      await expect.element(tester.filterCount).toHaveTextContent(`${names.length} of 5`);
    });

    test('should show the filters of the URL, and ignore its invalid values', async () => {
      const tester = await createTester('/?purpose=trust&purpose=unknown&validity=never&keyType=dsa');

      await expect.element(tester.chip('Trust')).toHaveAttribute('aria-pressed', 'true');
      await expect.element(tester.chip('Expired')).toHaveAttribute('aria-pressed', 'false');
      // a key type no certificate has, to unselect it
      await expect.element(tester.chip('DSA')).toHaveAttribute('aria-pressed', 'true');
      await expect.element(tester.noMatch).toBeVisible();

      await tester.chip('DSA').click();

      await vi.waitFor(() => expect(queryParams()).not.toHaveProperty('keyType'));
      await expect.element(tester.chip('DSA')).not.toBeInTheDocument();
    });

    test('should keep the search and the filters in the URL', async () => {
      const tester = await createTester('/?other=kept');

      await tester.search.fill('server');
      await vi.waitFor(() => expect(queryParams()).toEqual({ search: 'server', other: 'kept' }));
      await tester.chip('Trust').click();
      await tester.chip('SSH host key').click();
      await tester.chip('Unused').click();
      await vi.waitFor(() =>
        expect(queryParams()).toEqual({ search: 'server', purpose: 'trust', format: 'ssh', usage: 'unused', other: 'kept' })
      );
      expect(await tester.displayedNames()).toEqual(['SFTP server']);

      await tester.root.getByRole('button', { name: 'Clear Format' }).click();
      await vi.waitFor(() => expect(queryParams()).toEqual({ search: 'server', purpose: 'trust', usage: 'unused', other: 'kept' }));

      await tester.resetFilters.click();

      await vi.waitFor(() => expect(queryParams()).toEqual({ other: 'kept' }));
      await expect.element(tester.search).toHaveValue('');
      await expect.element(tester.rows).toHaveLength(5);
    });
  });

  describe('actions', () => {
    test('should add a certificate', async () => {
      certificateCreator.add.mockReturnValue(of(certificate1));
      const tester = await createTester();

      await tester.addButton.click();

      expect(certificateCreator.add).toHaveBeenCalledWith();
    });

    test('should show the detail of a certificate, kept in the URL while shown', async () => {
      const detail = createMock(CertificateDetailModalComponent);
      const closed = new Subject<void>();
      modalService.mockOpenModal(detail, closed);
      const tester = await createTester();

      await tester.row(plantCa).getByRole('button', { name: 'Show the details of Plant CA' }).click();

      expect(detail.prepare).toHaveBeenCalledWith(plantCa);
      await vi.waitFor(() => expect(queryParams()).toEqual({ certificate: 'ca' }));

      closed.complete();

      await vi.waitFor(() => expect(queryParams()).toEqual({}));
    });

    test('should show the detail of the certificate of the URL', async () => {
      const detail = createMock(CertificateDetailModalComponent);
      modalService.mockOpenModal(detail, new Subject<void>());

      await createTester('/?certificate=revoked');

      await vi.waitFor(() => expect(detail.prepare).toHaveBeenCalledWith(oldServer));
    });

    test('should edit a certificate from its detail', async () => {
      const edit = createMock(EditCertificateModalComponent);
      vi.spyOn(modalService, 'open')
        .mockReturnValueOnce(fakeModal(createMock(CertificateDetailModalComponent), Promise.resolve()))
        .mockReturnValueOnce(fakeModal(edit));
      const tester = await createTester();

      await tester.row(https).getByRole('button', { name: 'Show the details of HTTPS' }).click();

      await vi.waitFor(() => expect(edit.prepareForEdition).toHaveBeenCalledWith(https));
    });

    test('should edit a certificate', async () => {
      const edit = createMock(EditCertificateModalComponent);
      modalService.mockClosedModal(edit, { ...https, name: 'Renamed' });
      const tester = await createTester();

      await tester.row(https).getByRole('button', { name: 'Edit certificate' }).click();

      expect(edit.prepareForEdition).toHaveBeenCalledWith(https);
      expect(notificationService.success).toHaveBeenCalledWith('engine.certificate.updated', { name: 'Renamed' });
    });

    test('should export a certificate', async () => {
      const exportModal = createMock(ExportCertificateModalComponent);
      modalService.mockClosedModal(exportModal);
      const tester = await createTester();

      await tester.row(sftpServer).getByRole('button', { name: 'Export certificate' }).click();

      expect(exportModal.prepare).toHaveBeenCalledWith(sftpServer);
    });

    test('should revoke a certificate', async () => {
      const revoke = createMock(RevokeCertificateModalComponent);
      modalService.mockClosedModal(revoke);
      const tester = await createTester();

      await tester.row(certificate1).getByRole('button', { name: 'Revoke certificate' }).click();

      expect(revoke.prepare).toHaveBeenCalledWith(certificate1);
      expect(notificationService.success).toHaveBeenCalledWith('engine.certificate.revoked', { name: 'Certificate 1' });
    });

    test('should not revoke the certificate of the web server or of the registration', async () => {
      const tester = await createTester();

      await expect.element(tester.row(https).getByRole('button', { name: 'Revoke certificate' })).toBeDisabled();
      await expect.element(tester.row(plantCa).getByRole('button', { name: 'Revoke certificate' })).toBeDisabled();
      await expect.element(tester.row(oldServer).getByRole('button', { name: 'Revoke certificate' })).not.toBeInTheDocument();
    });

    test('should reinstate a revoked certificate after confirmation', async () => {
      confirmationService.confirm.mockReturnValue(of(undefined));
      certificateService.reinstate.mockReturnValue(of(undefined));
      const tester = await createTester();

      await tester.row(oldServer).getByRole('button', { name: 'Reinstate certificate' }).click();

      expect(confirmationService.confirm).toHaveBeenCalledWith({
        titleKey: 'engine.certificate.reinstate.title',
        messageKey: 'engine.certificate.reinstate.message',
        yesKey: 'engine.certificate.reinstate.button',
        interpolateParams: { name: 'Old server' }
      });
      expect(certificateService.reinstate).toHaveBeenCalledWith('revoked');
      expect(notificationService.success).toHaveBeenCalledWith('engine.certificate.reinstated', { name: 'Old server' });
    });

    test('should delete a certificate after confirmation', async () => {
      confirmationService.confirm.mockReturnValue(of(undefined));
      certificateService.delete.mockReturnValue(of(undefined));
      const tester = await createTester();

      await tester.row(sftpServer).getByRole('button', { name: 'Delete certificate' }).click();

      expect(confirmationService.confirm).toHaveBeenCalledWith({
        messageKey: 'engine.certificate.confirm-deletion',
        danger: true,
        interpolateParams: { name: 'SFTP server' }
      });
      expect(certificateService.delete).toHaveBeenCalledWith('ssh');
      expect(notificationService.success).toHaveBeenCalledWith('engine.certificate.deleted', { name: 'SFTP server' });
    });

    test('should not delete a certificate if not confirmed', async () => {
      confirmationService.confirm.mockReturnValue(EMPTY);
      const tester = await createTester();

      await tester.row(certificate1).getByRole('button', { name: 'Delete certificate' }).click();

      expect(certificateService.delete).not.toHaveBeenCalled();
    });

    test('should not delete a certificate in use, or revoked and not expired', async () => {
      const tester = await createTester();

      await expect.element(tester.row(plantCa).getByRole('button', { name: 'Delete certificate' })).toBeDisabled();
      await expect.element(tester.row(oldServer).getByRole('button', { name: 'Delete certificate' })).toBeDisabled();
    });

    test('should show the audit history of a certificate', async () => {
      const audit = createMock(AuditHistoryModalComponent);
      modalService.mockClosedModal(audit);
      const tester = await createTester();

      await tester.row(plantCa).getByRole('button', { name: 'View certificate audit history' }).click();

      expect(audit.prepare).toHaveBeenCalledWith('certificate', 'ca');
    });
  });
});
