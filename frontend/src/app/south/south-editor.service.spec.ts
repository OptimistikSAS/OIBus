import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { firstValueFrom } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import testData from '../../test/test-data';
import { createMock } from '../../test/vitest-create-mock';
import { MockModalService, provideModalTesting } from '../shared/mock-modal.service.testing';
import { ModalOptions } from '../shared/modal.service';
import { EditSouthComponent, SOUTH_EDITION } from './edit-south/edit-south.component';
import { SouthEditorService } from './south-editor.service';

describe('SouthEditorService', () => {
  let editor: SouthEditorService;
  let modalService: MockModalService<EditSouthComponent>;
  let router: Router;
  const saved = testData.south.list[0];

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideModalTesting()] });
    editor = TestBed.inject(SouthEditorService);
    modalService = TestBed.inject(MockModalService<EditSouthComponent>);
    router = TestBed.inject(Router);
    vi.spyOn(router, 'navigate').mockResolvedValue(true);
  });

  /** The options the editor was opened with */
  function openedWith(): ModalOptions {
    return vi.mocked(modalService.open).mock.calls[0][1]!;
  }

  test('should open the editor in a large modal, asking it before it is dismissed', async () => {
    const component = createMock(EditSouthComponent);
    component.canDismiss.mockReturnValue(false);
    modalService.mockDismissedModal(component);
    vi.spyOn(modalService, 'open');

    await firstValueFrom(editor.open({ southId: 'id1' }), { defaultValue: null });

    expect(modalService.open).toHaveBeenCalledWith(
      EditSouthComponent,
      expect.objectContaining({ size: 'xl', backdrop: 'static', scrollable: true })
    );
    expect(openedWith().injector!.get(SOUTH_EDITION)).toEqual({ southId: 'id1' });
    expect(openedWith().beforeDismiss!()).toBe(false);
  });

  test('should show a new connector on its page once saved', async () => {
    modalService.mockClosedModal(createMock(EditSouthComponent), saved);

    await expect(firstValueFrom(editor.open({ duplicateId: 'id1' }))).resolves.toEqual(saved);

    expect(router.navigate).toHaveBeenCalledWith(['/south', saved.id]);
  });

  test('should open the editor on a new connector by default', async () => {
    modalService.mockClosedModal(createMock(EditSouthComponent), saved);
    vi.spyOn(modalService, 'open');

    await firstValueFrom(editor.open());

    expect(openedWith().injector!.get(SOUTH_EDITION)).toEqual({});
    expect(router.navigate).toHaveBeenCalledWith(['/south', saved.id]);
  });

  test('should leave the page of an edited connector to its opener', async () => {
    modalService.mockClosedModal(createMock(EditSouthComponent), saved);

    await expect(firstValueFrom(editor.open({ southId: saved.id }))).resolves.toEqual(saved);

    expect(router.navigate).not.toHaveBeenCalled();
  });

  test('should complete without emitting nor navigating when dismissed', async () => {
    modalService.mockDismissedModal(createMock(EditSouthComponent));

    await expect(firstValueFrom(editor.open(), { defaultValue: 'dismissed' })).resolves.toBe('dismissed');

    expect(router.navigate).not.toHaveBeenCalled();
  });
});
