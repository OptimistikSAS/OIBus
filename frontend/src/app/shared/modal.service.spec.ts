import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { dismissModalsGuard, ModalService } from './modal.service';
import { noAnimation } from './test-utils';

@Component({ selector: 'oi-test-modal-component', template: 'Hello', changeDetection: ChangeDetectionStrategy.OnPush })
class TestModalComponent {
  readonly activeModal = inject(NgbActiveModal);
}

describe('ModalService', () => {
  let ngbModal: NgbModal;
  let modalService: ModalService;
  const dialog = page.getByRole('dialog');

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [noAnimation] });
    ngbModal = TestBed.inject(NgbModal);
    modalService = TestBed.inject(ModalService);
  });

  afterEach(() => ngbModal.dismissAll());

  test('should open a modal with the given component and options', async () => {
    vi.spyOn(ngbModal, 'open');

    const modal = modalService.open(TestModalComponent, { size: 'lg' });

    // its body scrolls, its header and footer staying on the screen, unless told otherwise
    expect(ngbModal.open).toHaveBeenCalledWith(TestModalComponent, { scrollable: true, size: 'lg' });
    modalService.open(TestModalComponent, { scrollable: false });
    expect(ngbModal.open).toHaveBeenLastCalledWith(TestModalComponent, { scrollable: false });
    expect(modal.componentInstance).toBeInstanceOf(TestModalComponent);
    await expect.element(dialog).toHaveTextContent('Hello');
  });

  test('should emit the result on close', async () => {
    const modal = modalService.open(TestModalComponent);

    modal.componentInstance.activeModal.close('result');

    await expect(firstValueFrom(modal.result)).resolves.toBe('result');
    await expect.element(dialog).not.toBeInTheDocument();
  });

  test('should complete without emitting on cancel', async () => {
    const modal = modalService.open(TestModalComponent);

    modal.componentInstance.activeModal.dismiss('cancel');

    await expect(firstValueFrom(modal.result, { defaultValue: 'completed' })).resolves.toBe('completed');
  });

  test('should throw the dismiss reason on cancel if options says so', async () => {
    const modal = modalService.open(TestModalComponent, { errorOnClose: true });

    modal.componentInstance.activeModal.dismiss('cancel');

    await expect(firstValueFrom(modal.result)).rejects.toBe('cancel');
  });

  test('should throw a default error on cancel without reason if options says so', async () => {
    const modal = modalService.open(TestModalComponent, { errorOnClose: true });

    modal.dismiss();

    await expect(firstValueFrom(modal.result)).rejects.toBe('not confirmed');
    await expect.element(dialog).not.toBeInTheDocument();
  });

  describe('dismissAll', () => {
    test('should dismiss the open modals, the last opened first', async () => {
      const first = modalService.open(TestModalComponent);
      const second = modalService.open(TestModalComponent);
      const dismissed: Array<string> = [];
      first.result.subscribe({ complete: () => dismissed.push('first') });
      second.result.subscribe({ complete: () => dismissed.push('second') });

      await expect(modalService.dismissAll()).resolves.toBe(true);

      await vi.waitFor(() => expect(dismissed).toEqual(['second', 'first']));
      await expect.element(dialog).not.toBeInTheDocument();
    });

    test('should ask each modal once before dismissing it', async () => {
      const beforeDismiss = vi.fn(() => Promise.resolve(true));
      const modal = modalService.open(TestModalComponent, { beforeDismiss });

      await expect(modalService.dismissAll()).resolves.toBe(true);

      expect(beforeDismiss).toHaveBeenCalledTimes(1);
      await expect(firstValueFrom(modal.result, { defaultValue: 'dismissed' })).resolves.toBe('dismissed');
    });

    test('should leave open the modal refusing to be dismissed, and the ones under it', async () => {
      const under = vi.fn(() => true);
      let refuse = true;
      modalService.open(TestModalComponent, { beforeDismiss: under });
      modalService.open(TestModalComponent, { beforeDismiss: () => !refuse });

      await expect(modalService.dismissAll()).resolves.toBe(false);

      expect(under).not.toHaveBeenCalled();
      expect(document.querySelectorAll('ngb-modal-window')).toHaveLength(2);
      // let the modals be dismissed after the test
      refuse = false;
    });

    test('should not ask the modals already closed', async () => {
      const beforeDismiss = vi.fn(() => true);
      const modal = modalService.open(TestModalComponent, { beforeDismiss });
      modal.componentInstance.activeModal.close('result');
      await firstValueFrom(modal.result);

      await expect(modalService.dismissAll()).resolves.toBe(true);

      expect(beforeDismiss).not.toHaveBeenCalled();
    });

    test('should let a page be left only once its modals are dismissed', async () => {
      let refuse = true;
      modalService.open(TestModalComponent, { beforeDismiss: () => !refuse });

      const canLeave = TestBed.runInInjectionContext(() => dismissModalsGuard(null!, null!));

      await expect(canLeave).resolves.toBe(false);
      refuse = false;
      await expect(TestBed.runInInjectionContext(() => dismissModalsGuard(null!, null!))).resolves.toBe(true);
    });
  });
});
