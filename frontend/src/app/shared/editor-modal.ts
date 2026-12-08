import { Injector, StaticProvider, Type } from '@angular/core';

import { Observable } from 'rxjs';

import { ModalService } from './modal.service';

/** An editor shown in a modal, asked before the modal is dismissed (its close button, Cancel, Escape) not to lose unsaved changes */
export interface DismissibleEditor {
  /** Whether the modal can be dismissed: it asks the user to confirm when the edited object has unsaved changes */
  canDismiss(): boolean | Promise<boolean>;
}

/**
 * Opens an editor (a connector, a history query) in a large modal: its steps and its actions stay at the top and the bottom while the
 * body scrolls. The editor is given what it edits through the providers, and the returned observable emits the saved object, or
 * completes without emitting when the editor is dismissed.
 */
export function openEditorModal<E extends DismissibleEditor, R>(
  modalService: ModalService,
  injector: Injector,
  editor: Type<E>,
  providers: Array<StaticProvider>
): Observable<R> {
  let instance: E | null = null;
  const modal = modalService.open(editor, {
    size: 'xl',
    backdrop: 'static',
    scrollable: true,
    windowClass: 'oi-editor-modal',
    injector: Injector.create({ providers, parent: injector }),
    beforeDismiss: () => instance?.canDismiss() ?? true
  });
  instance = modal.componentInstance;
  return modal.result as Observable<R>;
}
