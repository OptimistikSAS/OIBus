import { TestBed } from '@angular/core/testing';

import { of } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { HistoryQueryDTO } from '@oibus/shared/api/history-query.model';
import { HistoryTransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { EngineService } from '../../services/engine.service';
import { HistoryQueryService } from '../../services/history-query.service';
import { NorthConnectorService } from '../../services/north-connector.service';
import { SouthConnectorService } from '../../services/south-connector.service';
import { TransformerService } from '../../services/transformer.service';
import { AuditHistoryModalComponent } from '../../shared/audit-history-modal/audit-history-modal.component';
import { ConfirmationService } from '../../shared/confirmation.service';
import { MockModalService, provideModalTesting } from '../../shared/mock-modal.service.testing';
import { NotificationService } from '../../shared/notification.service';
import { HistoryQueryTransformersComponent } from './history-query-transformers.component';

class HistoryQueryTransformersComponentTester {
  readonly fixture = TestBed.createComponent(HistoryQueryTransformersComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly rules = this.root.getByRole('list', { name: 'Transformers of the history query' }).getByRole('listitem');
  readonly ruleToggles = this.root.getByCss('.rule-toggle');
  readonly editor = this.root.getByCss('oi-north-transformer-editor');
  readonly noRule = this.root.getByCss('#no-rule');
  readonly addForAllItems = this.root.getByRole('button', { name: 'Choose a transformer for all the items' });
  readonly addException = this.root.getByRole('button', { name: 'Add a transformer for some items' });
  // the editor
  readonly allItems = this.root.getByRole('radio', { name: /^All the items/ });
  readonly chosenItems = this.root.getByRole('radio', { name: /^Chosen items/ });
  readonly leaveOut = this.root.getByCss('#exclude-items');
  readonly nextButton = this.root.getByRole('button', { name: 'Next' });
  readonly doneButton = this.root.getByRole('button', { name: 'Done' });
  readonly emitted = vi.fn<(transformers: Array<HistoryTransformerDTOWithOptions> | null) => void>();

  constructor(inputs: {
    historyQuery: HistoryQueryDTO | null;
    saveChangesDirectly: boolean;
    transformersFromNorth?: Array<HistoryTransformerDTOWithOptions>;
  }) {
    this.fixture.componentRef.setInput('northManifest', testData.north.manifest);
    this.fixture.componentRef.setInput('transformers', testData.transformers.customList);
    this.fixture.componentRef.setInput('certificates', []);
    this.fixture.componentRef.setInput('scanModes', testData.scanMode.list);
    this.fixture.componentRef.setInput('southType', 'mssql');
    this.fixture.componentRef.setInput('historyQuery', inputs.historyQuery);
    this.fixture.componentRef.setInput('saveChangesDirectly', inputs.saveChangesDirectly);
    if (inputs.transformersFromNorth) {
      this.fixture.componentRef.setInput('transformersFromNorth', inputs.transformersFromNorth);
    }
    this.fixture.componentInstance.inMemoryTransformersWithOptions.subscribe(this.emitted);
  }

  rule(text: string) {
    return this.rules.filter({ hasText: text });
  }

  output(name: string) {
    return this.root.getByRole('radiogroup', { name: 'Transformer' }).getByRole('radio', { name, exact: true });
  }

  item(name: string) {
    return this.root.getByRole('checkbox', { name, exact: true });
  }
}

const historyQuery = testData.historyQueries.list[0];
const [transformer1, transformer2] = historyQuery.northTransformers;

describe('HistoryQueryTransformersComponent', () => {
  let historyQueryService: MockObject<HistoryQueryService>;
  let confirmationService: MockObject<ConfirmationService>;
  let notificationService: MockObject<NotificationService>;

  beforeEach(() => {
    historyQueryService = createMock(HistoryQueryService);
    confirmationService = createMock(ConfirmationService);
    notificationService = createMock(NotificationService);
    historyQueryService.addOrEditTransformer.mockImplementation((_id, transformer) => of(transformer));
    historyQueryService.removeTransformer.mockReturnValue(of(undefined));
    historyQueryService.list.mockReturnValue(of([]));
    confirmationService.confirm.mockReturnValue(of(undefined));
    // the services of the editor: the copy of another transformer and the test panel
    const northConnectorService = createMock(NorthConnectorService);
    northConnectorService.list.mockReturnValue(of(testData.north.listLight));
    const transformerService = createMock(TransformerService);
    transformerService.getInputTemplate.mockReturnValue(of({ type: 'file', data: '', description: '' }));
    const engineService = createMock(EngineService, { info$: of(testData.engine.oIBusInfo) });
    engineService.getInfo.mockReturnValue(of(testData.engine.oIBusInfo));

    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideModalTesting(),
        { provide: HistoryQueryService, useValue: historyQueryService },
        { provide: ConfirmationService, useValue: confirmationService },
        { provide: NotificationService, useValue: notificationService },
        { provide: SouthConnectorService, useValue: createMock(SouthConnectorService) },
        { provide: NorthConnectorService, useValue: northConnectorService },
        { provide: TransformerService, useValue: transformerService },
        { provide: EngineService, useValue: engineService }
      ]
    });
  });

  test('should not offer the items deleted while editing the history query', async () => {
    const tester = new HistoryQueryTransformersComponentTester({ historyQuery, saveChangesDirectly: false });
    tester.fixture.componentRef.setInput('items', []);

    await tester.addException.click();

    await expect.element(tester.chosenItems).toBeChecked();
    await expect.element(tester.item(historyQuery.items[0].name)).not.toBeInTheDocument();
  });

  test('should list the transformers of the history query, the one for all the items first', async () => {
    const tester = new HistoryQueryTransformersComponentTester({ historyQuery, saveChangesDirectly: true });

    await expect.element(tester.rules).toHaveLength(2);
    await expect.element(tester.rules.nth(0)).toMatchTextContent(/All the items\s*my transformer 2/);
    await expect.element(tester.rules.nth(1)).toMatchTextContent(/Items\s*item2\s*my transformer 1/);
    // all the items are handled: only some items can be added
    await expect.element(tester.addForAllItems).not.toBeInTheDocument();
    await expect.element(tester.addException).toBeVisible();
  });

  test('should list the transformers from the north when creating a history query', async () => {
    const tester = new HistoryQueryTransformersComponentTester({ historyQuery: null, saveChangesDirectly: false });
    await expect.element(tester.noRule).toMatchTextContent(/^Nothing sent to the North/);
    await expect.element(tester.addForAllItems).toBeVisible();

    tester.fixture.componentRef.setInput('transformersFromNorth', [transformer2]);

    await expect.element(tester.rules).toHaveLength(1);
    await expect.element(tester.noRule).not.toBeInTheDocument();
  });

  test('should add a transformer for all the items in memory', async () => {
    const tester = new HistoryQueryTransformersComponentTester({ historyQuery: null, saveChangesDirectly: false });
    tester.fixture.componentRef.setInput('items', [testData.historyQueries.itemCommand]);

    await tester.addForAllItems.click();
    await expect.element(tester.editor).toBeVisible();
    await expect.element(tester.allItems).toBeChecked();
    // the items of a history query are never left out
    await expect.element(tester.leaveOut).not.toBeInTheDocument();
    await tester.nextButton.click();
    await tester.output('my transformer 1').click();
    await tester.doneButton.click();

    await expect.element(tester.editor).not.toBeInTheDocument();
    await expect.element(tester.rules).toHaveLength(1);
    expect(historyQueryService.addOrEditTransformer).not.toHaveBeenCalled();
    expect(tester.emitted).toHaveBeenCalledWith([
      expect.objectContaining({ id: expect.stringMatching(/^temp_/), transformer: testData.transformers.customList[0], items: [] })
    ]);
  });

  test('should add chosen items directly to the transformer already handling items the same way', async () => {
    const tester = new HistoryQueryTransformersComponentTester({ historyQuery, saveChangesDirectly: true });

    await tester.addException.click();
    await expect.element(tester.chosenItems).toBeChecked();
    // the items of a history query have no scan mode to filter them by
    await expect.element(tester.root.getByRole('combobox', { name: 'Schedule' })).not.toBeInTheDocument();
    await tester.item(historyQuery.items[0].name).click();
    await tester.nextButton.click();
    await tester.output('my transformer 1').click();
    await tester.doneButton.click();

    expect(historyQueryService.addOrEditTransformer).toHaveBeenCalledWith(
      historyQuery.id,
      expect.objectContaining({
        id: transformer1.id,
        transformer: transformer1.transformer,
        items: [expect.objectContaining({ id: transformer1.items[0].id }), expect.objectContaining({ id: historyQuery.items[0].id })]
      })
    );
    expect(notificationService.success).toHaveBeenCalledWith('history-query.transformers.saved');
    expect(tester.emitted).toHaveBeenCalledWith(null);
  });

  test('should edit a transformer in memory', async () => {
    const tester = new HistoryQueryTransformersComponentTester({ historyQuery, saveChangesDirectly: false });

    await tester.rule('my transformer 2').getByCss('.rule-toggle').click();
    await expect.element(tester.editor).toBeVisible();
    await tester.output('my transformer 1').click();
    await tester.doneButton.click();

    expect(historyQueryService.addOrEditTransformer).not.toHaveBeenCalled();
    expect(tester.emitted).toHaveBeenCalledWith([
      transformer1,
      expect.objectContaining({ id: transformer2.id, transformer: testData.transformers.customList[0], items: [] })
    ]);
  });

  test('should edit a transformer directly in the history query', async () => {
    const tester = new HistoryQueryTransformersComponentTester({ historyQuery, saveChangesDirectly: true });

    await tester.rule('my transformer 2').getByCss('.rule-toggle').click();
    await tester.output('my transformer 1').click();
    await tester.doneButton.click();

    expect(historyQueryService.addOrEditTransformer).toHaveBeenCalledWith(
      historyQuery.id,
      expect.objectContaining({ id: transformer2.id, transformer: testData.transformers.customList[0], items: [] })
    );
  });

  test('should close an unchanged transformer from its toggle', async () => {
    const tester = new HistoryQueryTransformersComponentTester({ historyQuery, saveChangesDirectly: true });

    await tester.rule('my transformer 1').getByCss('.rule-toggle').click();
    await expect.element(tester.editor).toBeVisible();
    await tester.rule('my transformer 1').getByCss('.rule-toggle').click();

    await expect.element(tester.editor).not.toBeInTheDocument();
    expect(historyQueryService.addOrEditTransformer).not.toHaveBeenCalled();
  });

  test('should remove a transformer in memory', async () => {
    const tester = new HistoryQueryTransformersComponentTester({ historyQuery, saveChangesDirectly: false });

    await tester.root.getByRole('button', { name: 'Remove my transformer 1' }).click();

    await expect.element(tester.rules).toHaveLength(1);
    expect(confirmationService.confirm).not.toHaveBeenCalled();
    expect(historyQueryService.removeTransformer).not.toHaveBeenCalled();
    expect(tester.emitted).toHaveBeenCalledWith([transformer2]);
  });

  test('should remove a transformer directly from the history query, once confirmed', async () => {
    const tester = new HistoryQueryTransformersComponentTester({ historyQuery, saveChangesDirectly: true });

    await tester.root.getByRole('button', { name: 'Remove my transformer 2' }).click();

    expect(confirmationService.confirm).toHaveBeenCalledWith({ messageKey: 'history-query.transformers.confirm-deletion', danger: true });
    expect(historyQueryService.removeTransformer).toHaveBeenCalledWith(historyQuery.id, transformer2.id);
    expect(notificationService.success).toHaveBeenCalledWith('history-query.transformers.removed');
    expect(tester.emitted).toHaveBeenCalledWith(null);
  });

  test('should open the audit trail of a saved transformer', async () => {
    const auditModal = createMock(AuditHistoryModalComponent);
    TestBed.inject<MockModalService<AuditHistoryModalComponent>>(MockModalService).mockClosedModal(auditModal);
    const tester = new HistoryQueryTransformersComponentTester({ historyQuery, saveChangesDirectly: true });

    await tester.root.getByRole('button', { name: 'Audit trail of my transformer 1' }).click();

    expect(auditModal.prepare).toHaveBeenCalledWith('history_query_transformer', transformer1.id);
  });

  test('should not show the audit trail when the transformers are edited in memory', async () => {
    const tester = new HistoryQueryTransformersComponentTester({ historyQuery, saveChangesDirectly: false });

    await expect.element(tester.rules).toHaveLength(2);
    await expect.element(tester.root.getByRole('button', { name: /^Audit trail of/ })).not.toBeInTheDocument();
  });
});
