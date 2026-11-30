import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

@Component({
  selector: 'oib-reset-cache-history-query-modal',
  templateUrl: './reset-cache-history-query-modal.component.html',
  styleUrl: './reset-cache-history-query-modal.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, TranslateDirective]
})
export class ResetCacheHistoryQueryModalComponent {
  private readonly modal = inject(NgbActiveModal);

  submit(resetCache: boolean) {
    this.modal.close(resetCache);
  }

  // closing the question cancels the save, as Escape does: "No" saves without resetting the cache
  cancel() {
    this.modal.dismiss();
  }
}
