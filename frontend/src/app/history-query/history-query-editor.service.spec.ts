import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { firstValueFrom } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import testData from '../../test/test-data';
import { createMock } from '../../test/vitest-create-mock';
import { MockModalService, provideModalTesting } from '../shared/mock-modal.service.testing';
import { ModalOptions } from '../shared/modal.service';
import { EditHistoryQueryComponent, HISTORY_QUERY_EDITION } from './edit-history-query/edit-history-query.component';
import { HistoryQueryEditorService } from './history-query-editor.service';

describe('HistoryQueryEditorService', () => {
  let editor: HistoryQueryEditorService;
  let modalService: MockModalService<EditHistoryQueryComponent>;
  let router: Router;
  const saved = testData.historyQueries.list[0];

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideModalTesting()] });
    editor = TestBed.inject(HistoryQueryEditorService);
    modalService = TestBed.inject(MockModalService<EditHistoryQueryComponent>);
    router = TestBed.inject(Router);
    vi.spyOn(router, 'navigate').mockResolvedValue(true);
  });

  /** The options the editor was opened with */
  function openedWith(): ModalOptions {
    return vi.mocked(modalService.open).mock.calls[0][1]!;
  }

  test('should open the editor in a large modal, asking it before it is dismissed', async () => {
    const component = createMock(EditHistoryQueryComponent);
    component.canDismiss.mockReturnValue(false);
    modalService.mockDismissedModal(component);
    vi.spyOn(modalService, 'open');

    await firstValueFrom(editor.open({ historyQueryId: 'id1' }), { defaultValue: null });

    expect(modalService.open).toHaveBeenCalledWith(
      EditHistoryQueryComponent,
      expect.objectContaining({ size: 'xl', backdrop: 'static', scrollable: true })
    );
    expect(openedWith().injector!.get(HISTORY_QUERY_EDITION)).toEqual({ historyQueryId: 'id1' });
    expect(openedWith().beforeDismiss!()).toBe(false);
  });

  test('should show a new history query on its page once saved', async () => {
    modalService.mockClosedModal(createMock(EditHistoryQueryComponent), saved);

    await expect(firstValueFrom(editor.open({ duplicateId: 'id1' }))).resolves.toEqual(saved);

    expect(router.navigate).toHaveBeenCalledWith(['/history-queries', saved.id]);
  });

  test('should open the editor on a new history query by default', async () => {
    modalService.mockClosedModal(createMock(EditHistoryQueryComponent), saved);
    vi.spyOn(modalService, 'open');

    await firstValueFrom(editor.open());

    expect(openedWith().injector!.get(HISTORY_QUERY_EDITION)).toEqual({});
    expect(router.navigate).toHaveBeenCalledWith(['/history-queries', saved.id]);
  });

  test('should leave the page of an edited history query to its opener', async () => {
    modalService.mockClosedModal(createMock(EditHistoryQueryComponent), saved);

    await expect(firstValueFrom(editor.open({ historyQueryId: saved.id }))).resolves.toEqual(saved);

    expect(router.navigate).not.toHaveBeenCalled();
  });

  test('should complete without emitting nor navigating when dismissed', async () => {
    modalService.mockDismissedModal(createMock(EditHistoryQueryComponent));

    await expect(firstValueFrom(editor.open(), { defaultValue: 'dismissed' })).resolves.toBe('dismissed');

    expect(router.navigate).not.toHaveBeenCalled();
  });
});
