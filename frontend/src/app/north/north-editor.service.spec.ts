import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { firstValueFrom } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import testData from '../../test/test-data';
import { createMock } from '../../test/vitest-create-mock';
import { MockModalService, provideModalTesting } from '../shared/mock-modal.service.testing';
import { ModalOptions } from '../shared/modal.service';
import { EditNorthComponent, NORTH_EDITION } from './edit-north/edit-north.component';
import { NorthEditorService } from './north-editor.service';

describe('NorthEditorService', () => {
  let editor: NorthEditorService;
  let modalService: MockModalService<EditNorthComponent>;
  let router: Router;
  const saved = testData.north.list[0];

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideModalTesting()] });
    editor = TestBed.inject(NorthEditorService);
    modalService = TestBed.inject(MockModalService<EditNorthComponent>);
    router = TestBed.inject(Router);
    vi.spyOn(router, 'navigate').mockResolvedValue(true);
  });

  /** The options the editor was opened with */
  function openedWith(): ModalOptions {
    return vi.mocked(modalService.open).mock.calls[0][1]!;
  }

  test('should open the editor in a large modal, asking it before it is dismissed', async () => {
    const component = createMock(EditNorthComponent);
    component.canDismiss.mockReturnValue(false);
    modalService.mockDismissedModal(component);
    vi.spyOn(modalService, 'open');

    await firstValueFrom(editor.open({ northId: 'id1' }), { defaultValue: null });

    expect(modalService.open).toHaveBeenCalledWith(
      EditNorthComponent,
      expect.objectContaining({ size: 'xl', backdrop: 'static', scrollable: true })
    );
    expect(openedWith().injector!.get(NORTH_EDITION)).toEqual({ northId: 'id1' });
    expect(openedWith().beforeDismiss!()).toBe(false);
  });

  test('should show a new connector on its page once saved', async () => {
    modalService.mockClosedModal(createMock(EditNorthComponent), saved);

    await expect(firstValueFrom(editor.open({ duplicateId: 'id1' }))).resolves.toEqual(saved);

    expect(router.navigate).toHaveBeenCalledWith(['/north', saved.id]);
  });

  test('should open the editor on a new connector by default', async () => {
    modalService.mockClosedModal(createMock(EditNorthComponent), saved);
    vi.spyOn(modalService, 'open');

    await firstValueFrom(editor.open());

    expect(openedWith().injector!.get(NORTH_EDITION)).toEqual({});
    expect(router.navigate).toHaveBeenCalledWith(['/north', saved.id]);
  });

  test('should leave the page of an edited connector to its opener', async () => {
    modalService.mockClosedModal(createMock(EditNorthComponent), saved);

    await expect(firstValueFrom(editor.open({ northId: saved.id }))).resolves.toEqual(saved);

    expect(router.navigate).not.toHaveBeenCalled();
  });

  test('should complete without emitting nor navigating when dismissed', async () => {
    modalService.mockDismissedModal(createMock(EditNorthComponent));

    await expect(firstValueFrom(editor.open(), { defaultValue: 'dismissed' })).resolves.toBe('dismissed');

    expect(router.navigate).not.toHaveBeenCalled();
  });
});
