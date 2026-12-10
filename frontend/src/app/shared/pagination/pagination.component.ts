import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { NgbPaginationModule } from '@ng-bootstrap/ng-bootstrap';

import { Page } from '@oibus/shared/common/types';

@Component({
  selector: 'oi-pagination',
  templateUrl: './pagination.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgbPaginationModule]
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
