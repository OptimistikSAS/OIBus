import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { rxResource, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder } from '@angular/forms';

import {
  NgbDropdown,
  NgbDropdownButtonItem,
  NgbDropdownItem,
  NgbDropdownMenu,
  NgbDropdownToggle,
  NgbTooltip
} from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { DateTime } from 'luxon';
import { filter, firstValueFrom, map, switchMap, tap } from 'rxjs';

import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { createPageFromArray } from '@oibus/shared/common/types';
import { SCAN_MODE_TYPES, ScanModeUsage } from '@oibus/shared/domain/scan-mode.model';

import { ScanModeService } from '../../services/scan-mode.service';
import { ActivationWindowSummaryPipe } from '../../shared/activation-window-summary';
import { AuditHistoryModalComponent } from '../../shared/audit-history-modal/audit-history-modal.component';
import { AuditInfoComponent } from '../../shared/audit-info/audit-info.component';
import { ConfirmationService } from '../../shared/confirmation.service';
import { CurrentUserService } from '../../shared/current-user.service';
import { DatetimePipe } from '../../shared/datetime.pipe';
import { DocsUrlService } from '../../shared/docs-url.service';
import { EmptyStateComponent } from '../../shared/empty-state/empty-state.component';
import { FilterGroup, ListFiltersComponent, translatedChips } from '../../shared/list-filters/list-filters.component';
import { MenuFocusDirective } from '../../shared/menu-focus.directive';
import { ModalService } from '../../shared/modal.service';
import { NotificationService } from '../../shared/notification.service';
import { OiHelpComponent } from '../../shared/oi-help/oi-help.component';
import { PaginationComponent } from '../../shared/pagination/pagination.component';
import { pollMetrics, visibleTimer } from '../../shared/polling';
import { ResizableColumnsDirective } from '../../shared/resizable-columns.directive';
import { isScanModeWindowExpired, ScanModeSchedulePipe } from '../../shared/scan-mode-schedule.pipe';
import { SkeletonComponent } from '../../shared/skeleton/skeleton.component';
import { UnavailableDirective } from '../../shared/unavailable.directive';
import {
  listParam,
  nextSort,
  optionalParam,
  pageParam,
  paramValue,
  QueryParam,
  sortParam,
  textParam,
  toggled,
  UrlState
} from '../../shared/url-state';
import { groupUsages, Usage, usageLink } from '../../shared/usages/usage';
import { UsageSummaryComponent } from '../../shared/usages/usage-summary.component';
import { EditScanModeModalComponent } from './edit-scan-mode-modal/edit-scan-mode-modal.component';
import { ScanModeCreator } from './scan-mode-creator.service';
import { ScanModeDetailModalComponent } from './scan-mode-detail-modal/scan-mode-detail-modal.component';
import { DisplayedExecution, executionFormat, isSubSecond, toDisplayedExecutions } from './scan-mode-executions';

const SORT_FIELDS = ['name', 'updatedAt'] as const;
type ScanModeSortField = (typeof SORT_FIELDS)[number];
const WINDOW_FILTERS = ['restricted', 'unrestricted'] as const;
const USAGE_FILTERS = ['used', 'unused'] as const;
const PAGE_SIZE = 20;
/** How many next executions are shown for each scan mode */
export const NEXT_EXECUTIONS_SHOWN = 3;
/**
 * How many next executions are fetched for each scan mode, and how often: more than shown, so that a scan mode
 * ticking every second still shows its next three between two fetches (the past ones are hidden every second)
 */
const NEXT_EXECUTIONS_FETCHED = 10;
const NEXT_EXECUTIONS_REFRESH_MS = 5_000;

/** The search, the filters, the sort, the page and the scan mode shown, kept in the URL */
const PARAMS = {
  search: textParam('search'),
  type: listParam('type', SCAN_MODE_TYPES),
  window: listParam('window', WINDOW_FILTERS),
  usage: listParam('usage', USAGE_FILTERS),
  sort: sortParam('sort', SORT_FIELDS, { field: 'name', direction: 'asc' }),
  page: pageParam('page'),
  scanMode: optionalParam('scanMode')
};
const FIRST_PAGE = paramValue(PARAMS.page, 0);

type FilterName = 'type' | 'window' | 'usage';
const FILTERS: ReadonlyArray<FilterName> = ['type', 'window', 'usage'];

/** How the souths, norths and history queries use a scan mode */
function toUsage(usage: ScanModeUsage): Usage {
  return {
    category: usage.type,
    name: usage.name,
    link: usageLink(usage.type, usage.id),
    details: [{ key: `engine.scan-mode.usage.${usage.purpose}`, params: { count: usage.count } }]
  };
}

@Component({
  selector: 'oi-scan-mode-list',
  imports: [
    MenuFocusDirective,
    ResizableColumnsDirective,
    TranslateDirective,
    OiHelpComponent,
    NgbTooltip,
    TranslatePipe,
    PaginationComponent,
    AuditInfoComponent,
    ScanModeSchedulePipe,
    ActivationWindowSummaryPipe,
    DatetimePipe,
    ListFiltersComponent,
    UsageSummaryComponent,
    SkeletonComponent,
    EmptyStateComponent,
    UnavailableDirective,
    NgbDropdown,
    NgbDropdownToggle,
    NgbDropdownMenu,
    NgbDropdownItem,
    NgbDropdownButtonItem
  ],
  templateUrl: './scan-mode-list.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './scan-mode-list.component.scss',
  providers: [UrlState]
})
export class ScanModeListComponent {
  private readonly confirmationService = inject(ConfirmationService);
  private readonly modalService = inject(ModalService);
  private readonly notificationService = inject(NotificationService);
  private readonly scanModeService = inject(ScanModeService);
  private readonly docsUrlService = inject(DocsUrlService);
  private readonly scanModeCreator = inject(ScanModeCreator);
  private readonly urlState = inject(UrlState);
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly currentUserService = inject(CurrentUserService);

  readonly helpUrl = this.docsUrlService.resolve('guide/data-flow/scan-modes');
  readonly searchControl = this.fb.control('');

  /** The scan modes (but the subscription one), null while loaded; the service emits them again after each change */
  readonly allScanModes = toSignal(this.scanModeService.list().pipe(map(list => list.filter(scanMode => scanMode.id !== 'subscription'))), {
    initialValue: null
  });

  /** What uses each scan mode, by id: reloaded with the scan modes (a deleted one is not used anymore) */
  private readonly usagesResource = rxResource({
    params: () => this.allScanModes() ?? undefined,
    stream: () => this.scanModeService.listUsages().pipe(map(usages => groupUsages(usages, usage => usage.scanModeId, toUsage)))
  });
  /** The usages, null while they are loaded (or when they could not be) */
  readonly usages = computed(() => (this.usagesResource.hasValue() ? this.usagesResource.value() : null));
  /** True when the usages could not be loaded */
  readonly usagesUnavailable = computed(() => this.usagesResource.status() === 'error');

  /** The current time, every second: the next executions already past are hidden */
  private readonly now = toSignal(visibleTimer(1_000).pipe(map(() => DateTime.now())), { initialValue: DateTime.now() });
  /** The next executions of each scan mode, by id, refreshed regularly and when the scan modes change */
  private readonly fetchedExecutions = toSignal(
    toObservable(this.allScanModes).pipe(
      filter(scanModes => !!scanModes),
      switchMap(() => pollMetrics(() => this.scanModeService.listNextExecutions(NEXT_EXECUTIONS_FETCHED), NEXT_EXECUTIONS_REFRESH_MS)),
      map(list => new Map(list.map(entry => [entry.scanModeId, entry.nextExecutions])))
    ),
    { initialValue: null }
  );
  /** The next executions shown for each scan mode, by id, null while they are loaded */
  readonly nextExecutions = computed(() => {
    const fetched = this.fetchedExecutions();
    if (!fetched) {
      return null;
    }
    const now = this.now();
    const timezone = this.currentUserService.getTimezone();
    const subSecond = new Set((this.allScanModes() ?? []).filter(scanMode => isSubSecond(scanMode)).map(scanMode => scanMode.id));
    const displayed = new Map<string, Array<DisplayedExecution>>();
    for (const [scanModeId, executions] of fetched) {
      const future = executions.filter(execution => DateTime.fromISO(execution) > now);
      // a scan mode ticking faster than every second has its executions past before the next fetch: the last ones are shown
      const shown =
        subSecond.has(scanModeId) && future.length < NEXT_EXECUTIONS_SHOWN
          ? executions.slice(-NEXT_EXECUTIONS_SHOWN)
          : future.slice(0, NEXT_EXECUTIONS_SHOWN);
      displayed.set(scanModeId, toDisplayedExecutions(shown, now, timezone));
    }
    return displayed;
  });

  private readonly search = this.urlState.get(PARAMS.search);
  private readonly sort = this.urlState.get(PARAMS.sort);
  private readonly activeFilters = computed(
    () =>
      Object.fromEntries(FILTERS.map(filter => [filter, this.urlState.value(PARAMS[filter] as QueryParam<Array<string>>)])) as Record<
        FilterName,
        Array<string>
      >
  );

  readonly filterGroups = computed<Array<FilterGroup>>(() => {
    const active = this.activeFilters();
    return [
      {
        name: 'type',
        label: 'engine.scan-mode.filters.type',
        chips: translatedChips(SCAN_MODE_TYPES, 'engine.scan-mode.type-'),
        active: active.type
      },
      {
        name: 'window',
        label: 'engine.scan-mode.filters.window',
        chips: translatedChips(WINDOW_FILTERS, 'engine.scan-mode.filters.'),
        active: active.window
      },
      { name: 'usage', label: 'usages.filter.title', chips: translatedChips(USAGE_FILTERS, 'usages.filter.'), active: active.usage }
    ];
  });

  /** True when the search or a filter hides scan modes, once they are loaded */
  readonly filtered = computed(() => !!this.allScanModes() && (!!this.search() || Object.values(this.activeFilters()).some(v => v.length)));

  readonly filteredScanModes = computed(() => this.sortScanModes(this.filter(this.allScanModes() ?? [])));
  /** The displayed page, the last one when the page of the URL is beyond */
  readonly displayedScanModes = computed(() => {
    const scanModes = this.filteredScanModes();
    const lastPage = Math.max(0, Math.ceil(scanModes.length / PAGE_SIZE) - 1);
    return createPageFromArray(scanModes, PAGE_SIZE, Math.min(this.urlState.value(PARAMS.page), lastPage));
  });

  constructor() {
    this.urlState.syncControl(PARAMS.search, this.searchControl, { debounce: 200, otherChanges: () => FIRST_PAGE });
    this.urlState.openLinked(PARAMS.scanMode, this.allScanModes, scanMode => this.showDetail(scanMode));
  }

  /** The usages of a scan mode, null while they are loaded */
  usagesOf(scanMode: ScanModeDTO): Array<Usage> | null {
    return this.usages()?.get(scanMode.id) ?? (this.usages() ? [] : null);
  }

  /** Why a scan mode cannot be deleted (it is in use), null when it can or while its usages are loaded */
  deletionBlocker(scanMode: ScanModeDTO): string | null {
    return this.usagesOf(scanMode)?.length ? 'engine.scan-mode.delete-used' : null;
  }

  /**
   * Displays a scan mode, and edits it if the user chooses to. Its usages and next executions follow the ones of the list:
   * the modal can be opened (e.g. from a link) before they are loaded.
   */
  showDetail(scanMode: ScanModeDTO) {
    const modalRef = this.modalService.open(ScanModeDetailModalComponent, { size: 'lg' });
    modalRef.componentInstance.prepare(
      scanMode,
      computed(() => ({ usages: this.usagesOf(scanMode), unavailable: this.usagesUnavailable() })),
      computed(() => {
        const nextExecutions = this.nextExecutions();
        return nextExecutions ? (nextExecutions.get(scanMode.id) ?? []) : null;
      })
    );
    modalRef.result.subscribe(() => this.editScanMode(scanMode));
    this.urlState.showInUrl(PARAMS.scanMode, scanMode.id, modalRef.result);
  }

  editScanMode(scanMode: ScanModeDTO) {
    const modalRef = this.modalService.open(EditScanModeModalComponent, {
      size: 'lg',
      beforeDismiss: () => {
        const component: EditScanModeModalComponent = modalRef.componentInstance;
        const result = component.canDismiss();
        return typeof result === 'boolean' ? result : firstValueFrom(result);
      }
    });
    const component: EditScanModeModalComponent = modalRef.componentInstance;
    component.prepareForEdition(scanMode);
    modalRef.result.subscribe((updated: ScanModeDTO) =>
      this.notificationService.success('engine.scan-mode.updated', { name: updated.name })
    );
  }

  addScanMode() {
    this.scanModeCreator.create().subscribe();
  }

  deleteScanMode(scanMode: ScanModeDTO) {
    this.confirmationService
      .confirm({
        messageKey: 'engine.scan-mode.confirm-deletion',
        danger: true,
        interpolateParams: { name: scanMode.name }
      })
      .pipe(
        switchMap(() => this.scanModeService.delete(scanMode.id)),
        tap(() => this.notificationService.success('engine.scan-mode.deleted', { name: scanMode.name }))
      )
      .subscribe();
  }

  showAudit(scanMode: ScanModeDTO) {
    const modalRef = this.modalService.open(AuditHistoryModalComponent, { size: 'xl' });
    modalRef.componentInstance.prepare('scan_mode', scanMode.id);
  }

  readonly executionFormat = executionFormat;

  isWindowExpired(scanMode: ScanModeDTO): boolean {
    return isScanModeWindowExpired(scanMode);
  }

  toggleFilter(name: string, value: string) {
    const param = PARAMS[name as FilterName] as QueryParam<Array<string>>;
    this.urlState.patch({ ...paramValue(param, toggled(this.activeFilters()[name as FilterName], value)), ...FIRST_PAGE });
  }

  clearFilter(name: string) {
    this.urlState.patch({ ...paramValue(PARAMS[name as FilterName] as QueryParam<Array<string>>, []), ...FIRST_PAGE });
  }

  /** Shows all the scan modes: no search, no filter (the sort is kept) */
  resetFilters() {
    this.urlState.patch({
      ...paramValue(PARAMS.search, ''),
      ...Object.assign({}, ...FILTERS.map(name => paramValue(PARAMS[name] as QueryParam<Array<string>>, []))),
      ...FIRST_PAGE
    });
  }

  toggleSort(field: ScanModeSortField) {
    this.urlState.patch({ ...paramValue(PARAMS.sort, nextSort(this.sort(), field)), ...FIRST_PAGE });
  }

  getSortIcon(field: ScanModeSortField): string {
    const sort = this.sort();
    if (sort.field !== field) {
      return 'fa-sort';
    }
    return sort.direction === 'asc' ? 'fa-sort-up' : 'fa-sort-down';
  }

  changePage(pageNumber: number) {
    this.urlState.patch(paramValue(PARAMS.page, pageNumber));
  }

  private filter(scanModes: Array<ScanModeDTO>): Array<ScanModeDTO> {
    const search = this.search().trim().toLowerCase();
    const filters = this.activeFilters();
    const usages = this.usages();
    return scanModes.filter(
      scanMode =>
        (!search || [scanMode.name, scanMode.description, scanMode.cron].some(text => text?.toLowerCase().includes(search))) &&
        (!filters.type.length || filters.type.includes(scanMode.type)) &&
        (!filters.window.length || filters.window.includes(scanMode.activationWindow ? 'restricted' : 'unrestricted')) &&
        // the usages unknown yet filter nothing
        (!filters.usage.length || !usages || filters.usage.includes(usages.get(scanMode.id)?.length ? 'used' : 'unused'))
    );
  }

  private sortScanModes(scanModes: Array<ScanModeDTO>): Array<ScanModeDTO> {
    const { field, direction } = this.sort();
    const factor = direction === 'asc' ? 1 : -1;
    return [...scanModes].sort((a, b) =>
      field === 'name' ? a.name.localeCompare(b.name) * factor : (a.updatedAt ?? '').localeCompare(b.updatedAt ?? '') * factor
    );
  }
}
