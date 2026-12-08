import { inject, Injector, Service } from '@angular/core';
import { Router } from '@angular/router';

import { Observable, tap } from 'rxjs';

import { NorthConnectorDTO } from '@oibus/shared/api/north-connector.model';

import { ModalService } from '../shared/modal.service';
import { NorthEdition, openNorthEditor } from './edit-north/edit-north.component';

/** Opens the north connector editor, from the pages that create, duplicate or edit a connector */
@Service()
export class NorthEditorService {
  private readonly modalService = inject(ModalService);
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);

  /**
   * Opens the editor on a new connector (chosen in its first step, unless a type or a duplicated connector is given) or on an
   * existing one: the returned observable emits the saved connector. A new connector, once saved, is shown on its page.
   */
  open(edition: NorthEdition = {}): Observable<NorthConnectorDTO> {
    return openNorthEditor(this.modalService, this.injector, edition).pipe(
      tap(northConnector => {
        if (!edition.northId) {
          this.router.navigate(['/north', northConnector.id]);
        }
      })
    );
  }
}
