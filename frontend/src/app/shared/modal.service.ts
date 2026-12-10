import { inject, Service, Type } from '@angular/core';
import { CanActivateChildFn } from '@angular/router';

import { NgbModal, NgbModalOptions, NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { catchError, EMPTY, from, throwError } from 'rxjs';

/**
 * The options that are passed when opening a modal.
 * If `errorOnClose` is true, then canceling the modal makes the returned observable emit an error.
 * Otherwise, the observable just doesn't emit anything and completes.
 */
export interface ModalOptions extends NgbModalOptions {
  errorOnClose?: boolean;
}

export class Modal<T> {
  private readonly options: ModalOptions;

  constructor(
    private readonly ngbModalRef: NgbModalRef,
    options?: ModalOptions
  ) {
    this.options = { errorOnClose: false, ...options };
  }

  get componentInstance(): T {
    return this.ngbModalRef.componentInstance;
  }

  get result() {
    return from(this.ngbModalRef.result).pipe(
      catchError(err => (this.options.errorOnClose ? throwError(() => err || 'not confirmed') : EMPTY))
    );
  }

  dismiss() {
    this.ngbModalRef.dismiss();
  }
}

/** An open modal, dismissed once its `beforeDismiss` agrees */
interface OpenModal {
  /** Asks the modal through its `beforeDismiss` and dismisses it if it agrees: resolves to whether it is dismissed */
  dismiss(): Promise<boolean>;
}

@Service()
export class ModalService {
  private readonly ngbModal = inject(NgbModal);
  /** The modals still open, the last opened last */
  private readonly openModals: Array<OpenModal> = [];

  /**
   * Opens a modal containing an instance of the given component, and returns a `Modal` instance,
   * The `Modal` instance contains the `componentInstance`,
   * and a `result` field, which is an observable, which emits and completes if the user validates.
   * You can also give options to the modal.
   * If `errorOnClose` is true, then canceling the modal makes the returned observable emit an error.
   * Otherwise, the observable just doesn't emit anything and completes.
   */
  open<T>(modalComponent: Type<T>, options?: ModalOptions): Modal<T> {
    const beforeDismiss = options?.beforeDismiss;
    // once dismissAll has asked the modal, it is dismissed without being asked again
    let agreed = false;
    // the header and the footer (its actions) stay on the screen, only the body scrolls
    const ngbOptions: ModalOptions = { scrollable: true, ...options };
    const ngbModalRef = this.ngbModal.open(
      modalComponent,
      beforeDismiss ? { ...ngbOptions, beforeDismiss: () => agreed || beforeDismiss() } : ngbOptions
    );
    const openModal: OpenModal = {
      dismiss: async () => {
        if (beforeDismiss && (await beforeDismiss()) === false) {
          return false;
        }
        agreed = true;
        ngbModalRef.dismiss();
        return true;
      }
    };
    this.openModals.push(openModal);
    const forget = () => {
      const index = this.openModals.indexOf(openModal);
      if (index >= 0) {
        this.openModals.splice(index, 1);
      }
    };
    ngbModalRef.result.then(forget, forget);
    return new Modal(ngbModalRef, options);
  }

  /**
   * Dismisses the open modals, the last opened first, each one asked before through its `beforeDismiss` (an editor asks not to
   * lose its unsaved changes): resolves to whether they are all dismissed, the ones left open being the one which refused and
   * the ones under it.
   */
  async dismissAll(): Promise<boolean> {
    for (const openModal of [...this.openModals].reverse()) {
      if (!(await openModal.dismiss())) {
        return false;
      }
    }
    return true;
  }
}

/** Leaving a page dismisses the modals open on it, once they agree: an editor asks not to lose its unsaved changes */
export const dismissModalsGuard: CanActivateChildFn = () => inject(ModalService).dismissAll();
