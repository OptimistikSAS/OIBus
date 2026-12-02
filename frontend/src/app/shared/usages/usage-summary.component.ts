import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { ModalService } from '../modal.service';
import { countByCategory, Usage } from './usage';
import { UsagesModalComponent } from './usages-modal.component';

/**
 * The "Used by" cell of a list: how many souths, norths, history queries (and parts of the engine) use an element,
 * opening the details in a modal. Nothing while the usages are loaded, and a mention when they could not be.
 */
@Component({
  selector: 'oib-usage-summary',
  templateUrl: './usage-summary.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective, TranslatePipe]
})
export class UsageSummaryComponent {
  private readonly modalService = inject(ModalService);

  /** The usages, null while they are loaded */
  readonly usages = input.required<ReadonlyArray<Usage> | null>();
  /** True when the usages could not be loaded */
  readonly unavailable = input(false);
  /** The name of the element used, for the title of the modal */
  readonly name = input.required<string>();

  readonly counts = computed(() => countByCategory(this.usages() ?? []));

  showUsages() {
    const modalRef = this.modalService.open(UsagesModalComponent, { size: 'lg' });
    modalRef.componentInstance.prepare(this.name(), this.usages() ?? []);
  }
}
