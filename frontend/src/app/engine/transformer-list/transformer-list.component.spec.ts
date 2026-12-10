import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { BehaviorSubject, EMPTY, of, Subject, throwError } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { CustomTransformerDTO, StandardTransformerDTO, TransformerDTO } from '@oibus/shared/api/transformer.model';
import { TransformerUsage } from '@oibus/shared/domain/transformer.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { buildEngineSettings } from '../../../test/builders';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { EngineService } from '../../services/engine.service';
import { TransformerService } from '../../services/transformer.service';
import { AuditHistoryModalComponent } from '../../shared/audit-history-modal/audit-history-modal.component';
import { ConfirmationService } from '../../shared/confirmation.service';
import { provideCurrentUser } from '../../shared/current-user-testing';
import { fakeModal, MockModalService, provideModalTesting } from '../../shared/mock-modal.service.testing';
import { NotificationService } from '../../shared/notification.service';
import { UsagesModalComponent } from '../../shared/usages/usages-modal.component';
import { EditTransformationSettingsModalComponent } from './edit-transformation-settings-modal/edit-transformation-settings-modal.component';
import { EditTransformerModalComponent } from './edit-transformer-modal/edit-transformer-modal.component';
import { TransformerDetailModalComponent } from './transformer-detail-modal/transformer-detail-modal.component';
import { TransformerListComponent } from './transformer-list.component';

class TransformerListComponentTester {
  readonly fixture = TestBed.createComponent(TransformerListComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('heading', { level: 1 });
  readonly rows = this.root.getByCss('tbody tr');
  readonly names = this.root.getByCss('tbody tr .transformer-name');
  readonly addButton = this.root.getByRole('button', { name: 'Add a Custom Transformer' });
  readonly search = this.root.getByLabelText('Search by name or description');
  readonly noTransformer = this.root.getByText('No Custom Transformer', { exact: true });
  readonly noMatch = this.root.getByCss('#no-matching-transformer');
  readonly resetFilters = this.root.getByRole('button', { name: 'Reset filters' });
  readonly pagination = this.root.getByCss('oi-pagination');
  readonly nameSort = this.root.getByRole('button', { name: 'Name' });
  readonly updatedAtSort = this.root.getByRole('button', { name: 'Updated on' });
  readonly settingRows = this.root.getByCss('#transformation-settings .oi-summary-entry');
  readonly editSettingsButton = this.root.getByCss('#edit-transformation-button');
  readonly settingsAuditButton = this.root.getByCss('#show-audit-transformation-button');

  row(transformer: Pick<TransformerDTO, 'id'>) {
    return this.root.getByTestId(`transformer-${transformer.id}`);
  }

  button(
    transformer: Pick<TransformerDTO, 'id'>,
    name: 'Edit this Custom Transformer' | 'Delete this Custom Transformer' | "View this Custom Transformer's audit history" | string
  ) {
    return this.row(transformer).getByRole('button', { name });
  }

  chip(name: string) {
    return this.root.getByRole('button', { name, exact: true });
  }

  /** The names of the transformers displayed, once they are (they change a task after the URL) */
  async expectNames(expected: Array<string>) {
    await expect.poll(() => this.names.elements().map(element => element.textContent!.trim())).toEqual(expected);
  }
}

function buildTransformer(index: number, overrides: Partial<CustomTransformerDTO> = {}): CustomTransformerDTO {
  return {
    ...testData.transformers.customList[0],
    id: `transformer${index}`,
    name: `transformer ${String(index).padStart(2, '0')}`,
    ...overrides
  };
}

const standardTransformer: StandardTransformerDTO = {
  id: 'file-to-file',
  type: 'standard',
  functionName: 'file-to-file',
  inputType: 'file',
  outputType: 'file',
  manifest: testData.transformers.customList[0].manifest
};

const transformer1 = buildTransformer(1, { updatedAt: '2024-01-02T00:00:00.000Z', description: 'converts' });
const transformer2 = buildTransformer(2, {
  updatedAt: '2024-01-01T00:00:00.000Z',
  inputType: 'file',
  outputType: 'record-list',
  language: 'typescript'
});
const usages: Array<TransformerUsage> = [
  { transformerId: 'transformer1', type: 'north', id: 'northId', name: 'OIAnalytics', count: 2 },
  { transformerId: 'transformer1', type: 'history-query', id: 'historyId', name: 'Backfill', count: 1 }
];

describe('TransformerListComponent', () => {
  let transformerService: MockObject<TransformerService>;
  let engineService: MockObject<EngineService>;
  let confirmationService: MockObject<ConfirmationService>;
  let notificationService: MockObject<NotificationService>;
  let modalService: MockModalService<
    | EditTransformerModalComponent
    | TransformerDetailModalComponent
    | AuditHistoryModalComponent
    | UsagesModalComponent
    | EditTransformationSettingsModalComponent
  >;
  let transformers: BehaviorSubject<Array<TransformerDTO>>;

  async function createTester(url = '/'): Promise<TransformerListComponentTester> {
    await TestBed.inject(Router).navigateByUrl(url);
    return new TransformerListComponentTester();
  }

  function queryParams() {
    const router = TestBed.inject(Router);
    return router.parseUrl(router.url).queryParams;
  }

  beforeEach(() => {
    transformerService = createMock(TransformerService);
    engineService = createMock(EngineService);
    engineService.getEngineSettings.mockReturnValue(of(buildEngineSettings()));
    confirmationService = createMock(ConfirmationService);
    notificationService = createMock(NotificationService);
    // like the real service, the list is emitted again after each modification
    transformers = new BehaviorSubject<Array<TransformerDTO>>([transformer2, standardTransformer, transformer1]);
    transformerService.list.mockReturnValue(transformers);
    transformerService.listUsages.mockReturnValue(of(usages));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideModalTesting(),
        provideCurrentUser(),
        provideRouter([]),
        { provide: TransformerService, useValue: transformerService },
        { provide: EngineService, useValue: engineService },
        { provide: ConfirmationService, useValue: confirmationService },
        { provide: NotificationService, useValue: notificationService }
      ]
    });
    modalService = TestBed.inject(MockModalService);
  });

  describe('with transformers', () => {
    let tester: TransformerListComponentTester;

    beforeEach(async () => {
      tester = await createTester();
      await expect.element(tester.rows).toHaveLength(2);
    });

    test('should display the custom transformers only, sorted by name', async () => {
      await expect.element(tester.title).toHaveTextContent('Custom Transformers(2)');
      await tester.expectNames(['transformer 01', 'transformer 02']);
      await expect.element(tester.row(transformer1)).toMatchTextContent('converts');
      await expect.element(tester.row(transformer2)).toMatchTextContent('TypeScript');
    });

    test('should display what uses each transformer, and show it', async () => {
      const usagesModal = createMock(UsagesModalComponent);
      modalService.mockClosedModal(usagesModal);

      await expect.element(tester.row(transformer2)).toMatchTextContent('Unused');
      await expect.element(tester.row(transformer1)).toMatchTextContent('North1History query1');
      await tester.button(transformer1, 'Show what uses transformer 01').click();

      expect(usagesModal.prepare).toHaveBeenCalledWith('transformer 01', [
        {
          category: 'north',
          name: 'OIAnalytics',
          link: ['/north', 'northId'],
          details: [{ key: 'configuration.oibus.manifest.transformers.usage.transformations', params: { count: 2 } }]
        },
        {
          category: 'history-query',
          name: 'Backfill',
          link: ['/history-queries', 'historyId'],
          details: [{ key: 'configuration.oibus.manifest.transformers.usage.transformations', params: { count: 1 } }]
        }
      ]);
    });

    test('should delete a used transformer after a warning', async () => {
      confirmationService.confirm.mockReturnValue(of(undefined));
      transformerService.delete.mockReturnValue(of(undefined));

      await tester.button(transformer1, 'Delete this Custom Transformer').click();

      expect(confirmationService.confirm).toHaveBeenCalledWith({
        messageKey: 'configuration.oibus.manifest.transformers.confirm-deletion',
        danger: true,
        interpolateParams: { name: 'transformer 01' }
      });
      expect(transformerService.delete).toHaveBeenCalledWith('transformer1');
      expect(notificationService.success).toHaveBeenCalledWith('configuration.oibus.manifest.transformers.deleted', {
        name: 'transformer 01'
      });
    });

    test('should delete an unused transformer after a simple confirmation', async () => {
      confirmationService.confirm.mockReturnValue(of(undefined));
      transformerService.delete.mockReturnValue(of(undefined));

      await tester.button(transformer2, 'Delete this Custom Transformer').click();

      expect(confirmationService.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ messageKey: 'configuration.oibus.manifest.transformers.confirm-deletion-unused' })
      );
      expect(transformerService.delete).toHaveBeenCalledWith('transformer2');
    });

    test('should not delete a transformer without confirmation', async () => {
      confirmationService.confirm.mockReturnValue(EMPTY);

      await tester.button(transformer1, 'Delete this Custom Transformer').click();

      expect(transformerService.delete).not.toHaveBeenCalled();
    });

    test('should display the transformers emitted again by the service, and reload their usages', async () => {
      transformers.next([transformer2]);

      await expect.element(tester.rows).toHaveLength(1);
      expect(transformerService.listUsages).toHaveBeenCalledTimes(2);
    });

    test('should create a transformer', async () => {
      const editModal = createMock(EditTransformerModalComponent);
      modalService.mockClosedModal(editModal, buildTransformer(3));

      await tester.addButton.click();

      expect(editModal.prepareForCreation).toHaveBeenCalled();
      expect(notificationService.success).toHaveBeenCalledWith('configuration.oibus.manifest.transformers.created', {
        name: 'transformer 03'
      });
    });

    test('should edit a transformer', async () => {
      const editModal = createMock(EditTransformerModalComponent);
      modalService.mockClosedModal(editModal, transformer1);

      await tester.button(transformer1, 'Edit this Custom Transformer').click();

      expect(editModal.prepareForEdition).toHaveBeenCalledWith(transformer1);
      expect(notificationService.success).toHaveBeenCalledWith('configuration.oibus.manifest.transformers.updated', {
        name: 'transformer 01'
      });
    });

    test('should not notify when the edition is cancelled', async () => {
      modalService.mockDismissedModal(createMock(EditTransformerModalComponent));

      await tester.button(transformer1, 'Edit this Custom Transformer').click();

      expect(notificationService.success).not.toHaveBeenCalled();
    });

    test('should show the detail of a transformer, kept in the URL while shown', async () => {
      const detail = createMock(TransformerDetailModalComponent);
      const closed = new Subject<void>();
      modalService.mockOpenModal(detail, closed);

      await tester.button(transformer1, 'Show the details of transformer 01').click();

      const [shown, shownUsages] = detail.prepare.mock.calls[0];
      expect(shown).toEqual(transformer1);
      expect(shownUsages()).toEqual({
        usages: [expect.objectContaining({ name: 'OIAnalytics' }), expect.objectContaining({ name: 'Backfill' })],
        unavailable: false
      });
      await vi.waitFor(() => expect(queryParams()).toEqual({ transformer: 'transformer1' }));

      closed.complete();

      await vi.waitFor(() => expect(queryParams()).toEqual({}));
    });

    test('should edit a transformer from its detail', async () => {
      const edit = createMock(EditTransformerModalComponent);
      vi.spyOn(modalService, 'open')
        .mockReturnValueOnce(fakeModal(createMock(TransformerDetailModalComponent), Promise.resolve()))
        .mockReturnValueOnce(fakeModal(edit));

      await tester.button(transformer2, 'Show the details of transformer 02').click();

      await vi.waitFor(() => expect(edit.prepareForEdition).toHaveBeenCalledWith(transformer2));
    });

    test('should open the audit history modal with the transformer entity type and id', async () => {
      const auditModal = createMock(AuditHistoryModalComponent);
      modalService.mockClosedModal(auditModal);

      await tester.button(transformer1, "View this Custom Transformer's audit history").click();

      expect(auditModal.prepare).toHaveBeenCalledWith('transformer', 'transformer1');
    });

    test('should display the run limits of the custom transformers', async () => {
      await expect.element(tester.settingRows.nth(0)).toMatchTextContent(/Large file size\s*16 MiB/);
      await expect.element(tester.settingRows.nth(1)).toMatchTextContent(/Large files transformed at once\s*2/);
      await expect.element(tester.settingRows.nth(2)).toMatchTextContent(/Custom transformers running at once\s*3/);
      await expect.element(tester.settingRows.nth(3)).toMatchTextContent(/Custom transformer memory\s*256 MiB/);
      await expect.element(tester.settingRows).toHaveLength(4);
    });

    test('should edit the run limits and display them once saved', async () => {
      const settingsModal = createMock(EditTransformationSettingsModalComponent);
      modalService.mockClosedModal(settingsModal);
      const openSpy = vi.spyOn(modalService, 'open');
      const engineSettings = buildEngineSettings();
      const updated = buildEngineSettings({ transformation: { ...engineSettings.transformation, customTransformerMemory: 512 } });
      engineService.getEngineSettings.mockReturnValue(of(updated));

      await tester.editSettingsButton.click();

      expect(openSpy.mock.lastCall?.[0]).toBe(EditTransformationSettingsModalComponent);
      expect(settingsModal.initialize).toHaveBeenCalledWith(engineSettings);
      await expect.element(tester.settingRows.nth(3)).toMatchTextContent(/Custom transformer memory\s*512 MiB/);
    });

    test('should not reload the run limits when their edition is cancelled', async () => {
      modalService.mockDismissedModal(createMock(EditTransformationSettingsModalComponent));

      await tester.editSettingsButton.click();

      expect(engineService.getEngineSettings).toHaveBeenCalledTimes(1);
    });

    test('should open the audit history of the run limits', async () => {
      const auditModal = createMock(AuditHistoryModalComponent);
      modalService.mockClosedModal(auditModal);

      await tester.settingsAuditButton.click();

      expect(auditModal.prepare).toHaveBeenCalledWith('engine_transformation', 'engineId1');
    });

    test('should sort by name and update date, kept in the URL', async () => {
      await tester.nameSort.click();
      await vi.waitFor(() => expect(queryParams()).toEqual({ sort: 'name:desc' }));
      await tester.expectNames(['transformer 02', 'transformer 01']);

      await tester.updatedAtSort.click();
      await vi.waitFor(() => expect(queryParams()).toEqual({ sort: 'updatedAt:asc' }));
      await tester.expectNames(['transformer 02', 'transformer 01']);

      await tester.updatedAtSort.click();
      await tester.expectNames(['transformer 01', 'transformer 02']);
    });

    test('should search and filter the transformers, kept in the URL', async () => {
      await tester.chip('TypeScript').click();
      await vi.waitFor(() => expect(queryParams()).toEqual({ language: 'typescript' }));
      await tester.expectNames(['transformer 02']);

      await tester.resetFilters.click();
      await tester.chip('Used').click();
      await vi.waitFor(() => expect(queryParams()).toEqual({ usage: 'used' }));
      await tester.expectNames(['transformer 01']);

      await tester.resetFilters.click();
      await tester.search.fill('convert');
      await vi.waitFor(() => expect(queryParams()).toEqual({ search: 'convert' }));
      await tester.expectNames(['transformer 01']);

      await tester.search.fill('nothing');
      await expect.element(tester.noMatch).toBeVisible();
    });
  });

  test('should only offer the input and output types of the transformers', async () => {
    const tester = await createTester('/?inputType=file');

    await tester.expectNames(['transformer 02']);
    const inputTypes = tester.root.getByRole('group', { name: 'Input' }).getByRole('button');
    await expect.element(inputTypes).toHaveLength(2);
    await expect.element(tester.root.getByRole('group', { name: 'Output' }).getByRole('button')).toHaveLength(2);
  });

  test('should show the detail of the transformer of the URL', async () => {
    const detail = createMock(TransformerDetailModalComponent);
    modalService.mockOpenModal(detail, new Subject<void>());

    await createTester('/?transformer=transformer2');

    await vi.waitFor(() => expect(detail.prepare).toHaveBeenCalled());
    expect(detail.prepare.mock.calls[0][0]).toEqual(transformer2);
    expect(detail.prepare.mock.calls[0][1]()).toEqual({ usages: [], unavailable: false });
  });

  test('should tell when what uses the transformers cannot be loaded, and warn before deleting one', async () => {
    transformerService.listUsages.mockReturnValue(throwError(() => new Error('failed')));
    confirmationService.confirm.mockReturnValue(EMPTY);
    const tester = await createTester();

    await expect.element(tester.row(transformer2)).toMatchTextContent('Unavailable');
    await tester.button(transformer2, 'Delete this Custom Transformer').click();

    expect(confirmationService.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ messageKey: 'configuration.oibus.manifest.transformers.confirm-deletion' })
    );
  });

  test('should paginate the list', async () => {
    transformers.next(Array.from({ length: 25 }, (_, index) => buildTransformer(index + 1)));
    const tester = await createTester();
    await expect.element(tester.rows).toHaveLength(20);

    await tester.pagination.getByRole('link', { name: '2' }).click();

    await expect.element(tester.rows).toHaveLength(5);
    await expect.element(tester.names.first()).toHaveTextContent('transformer 21');
  });

  test('should display an empty list', async () => {
    transformers.next([standardTransformer]);
    const tester = await createTester();

    await expect.element(tester.noTransformer).toBeVisible();
  });
});
