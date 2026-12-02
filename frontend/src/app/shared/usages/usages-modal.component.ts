import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { Usage } from './usage';
import { UsageListComponent } from './usage-list.component';

/** What uses an element of the engine, each linking to its page */
@Component({
  selector: 'oib-usages-modal',
  templateUrl: './usages-modal.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective, TranslatePipe, UsageListComponent]
})
export class UsagesModalComponent {
  private readonly modal = inject(NgbActiveModal);

  readonly name = signal('');
  readonly usages = signal<ReadonlyArray<Usage>>([]);

  /** @param name the name of the element used */
  prepare(name: string, usages: ReadonlyArray<Usage>) {
    this.name.set(name);
    this.usages.set(usages);
  }

  close() {
    this.modal.dismiss();
  }
}
