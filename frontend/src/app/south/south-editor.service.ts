import { inject, Injector, Service } from '@angular/core';
import { Router } from '@angular/router';

import { Observable, tap } from 'rxjs';

import { SouthConnectorDTO } from '@oibus/shared/api/south-connector.model';

import { ModalService } from '../shared/modal.service';
import { openSouthEditor, SouthEdition } from './edit-south/edit-south.component';

/** Opens the south connector editor, from the pages that create, duplicate or edit a connector */
@Service()
export class SouthEditorService {
  private readonly modalService = inject(ModalService);
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);

  /**
   * Opens the editor on a new connector (chosen in its first step, unless a type or a duplicated connector is given) or on an
   * existing one: the returned observable emits the saved connector. A new connector, once saved, is shown on its page.
   */
  open(edition: SouthEdition = {}): Observable<SouthConnectorDTO> {
    return openSouthEditor(this.modalService, this.injector, edition).pipe(
      tap(southConnector => {
        if (!edition.southId) {
          this.router.navigate(['/south', southConnector.id]);
        }
      })
    );
  }
}
