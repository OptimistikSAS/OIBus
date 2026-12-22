import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { NgbPaginationModule } from '@ng-bootstrap/ng-bootstrap';
import { TranslatePipe } from '@ngx-translate/core';

import { Page } from '@oibus/shared/common/types';

/**
 * The strip above a list: which of its elements are shown out of all of them, and its pages when there are several
 */
@Component({
  selector: 'oi-pagination',
  templateUrl: './pagination.component.html',
  styleUrl: './pagination.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgbPaginationModule, TranslatePipe, DecimalPipe],
  host: { '[class.compact]': 'compact()' }
})
export class PaginationComponent {
  private readonly router = inject(Router, { optional: true });
  private readonly route = inject(ActivatedRoute, { optional: true });

  readonly page = input<Page<unknown> | null>(null);
  readonly pageChanged = output<number>();

  readonly navigate = input(false);
  /** The query param of the page number, when the pagination navigates */
  readonly pageParam = input('page');
  /** Only the previous and next links around the current page out of the total, where there is little room */
  readonly compact = input(false);

  readonly firstElement = computed(() => {
    const page = this.page();
    return page ? page.number * page.size + 1 : 0;
  });
  readonly lastElement = computed(() => {
    const page = this.page();
    return page ? Math.min((page.number + 1) * page.size, page.totalElements) : 0;
  });

  onPageChanged($event: number) {
    const newPage = $event - 1;
    this.pageChanged.emit(newPage);

    if (this.navigate() && this.router && this.route) {
      this.router.navigate(['.'], {
        relativeTo: this.route,
        queryParams: { [this.pageParam()]: newPage },
        queryParamsHandling: 'merge'
      });
    }
  }
}
