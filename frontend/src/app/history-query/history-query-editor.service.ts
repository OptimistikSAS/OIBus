import { inject, Injector, Service } from '@angular/core';
import { Router } from '@angular/router';

import { Observable, tap } from 'rxjs';

import { HistoryQueryDTO } from '@oibus/shared/api/history-query.model';

import { ModalService } from '../shared/modal.service';
import { HistoryQueryEdition, openHistoryQueryEditor } from './edit-history-query/edit-history-query.component';

/** Opens the history query editor, from the pages that create, duplicate or edit a history query */
@Service()
export class HistoryQueryEditorService {
  private readonly modalService = inject(ModalService);
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);

  /**
   * Opens the editor on a new history query (its connectors chosen in its first step, unless connectors, their types or a duplicated
   * history query are given) or on an existing one: the returned observable emits the saved history query. A new history query,
   * once saved, is shown on its page.
   */
  open(edition: HistoryQueryEdition = {}): Observable<HistoryQueryDTO> {
    return openHistoryQueryEditor(this.modalService, this.injector, edition).pipe(
      tap(historyQuery => {
        if (!edition.historyQueryId) {
          this.router.navigate(['/history-queries', historyQuery.id]);
        }
      })
    );
  }
}
