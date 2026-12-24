import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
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
import { firstValueFrom, switchMap } from 'rxjs';

import { CertificateDTO } from '@oibus/shared/api/certificate.model';
import { createPageFromArray } from '@oibus/shared/common/types';
import {
  CERTIFICATE_FORMATS,
  CERTIFICATE_PURPOSES,
  CERTIFICATE_STATUSES,
  CERTIFICATE_VALIDITIES
} from '@oibus/shared/domain/certificate.model';

import { CertificateService } from '../services/certificate.service';
import { AuditHistoryModalComponent } from '../shared/audit-history-modal/audit-history-modal.component';
import { AuditInfoComponent } from '../shared/audit-info/audit-info.component';
import { ConfirmationService } from '../shared/confirmation.service';
import { DatetimePipe } from '../shared/datetime.pipe';
import { DocsUrlService } from '../shared/docs-url.service';
import { EmptyStateComponent } from '../shared/empty-state/empty-state.component';
import { FilterChip, FilterGroup, ListFiltersComponent, translatedChips } from '../shared/list-filters/list-filters.component';
import { MenuFocusDirective } from '../shared/menu-focus.directive';
import { ModalService } from '../shared/modal.service';
import { NotificationService } from '../shared/notification.service';
import { OiHelpComponent } from '../shared/oi-help/oi-help.component';
import { PaginationComponent } from '../shared/pagination/pagination.component';
import { ResizableColumnsDirective } from '../shared/resizable-columns.directive';
import { SkeletonComponent } from '../shared/skeleton/skeleton.component';
import { UnavailableDirective } from '../shared/unavailable.directive';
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
} from '../shared/url-state';
import { UsageSummaryComponent } from '../shared/usages/usage-summary.component';
import { CertificateAuthoritiesComponent } from './certificate-authorities/certificate-authorities.component';
import { CertificateCreator } from './certificate-creator.service';
import { CertificateDetailModalComponent } from './certificate-detail-modal/certificate-detail-modal.component';
import { certificateDisplayKind, certificateUsages, needsRenewal, VALIDITY_BADGES } from './certificate-display';
import { CertificateKeyPipe } from './certificate-key.pipe';
import { EditCertificateModalComponent } from './edit-certificate-modal/edit-certificate-modal.component';
import { ExportCertificateModalComponent } from './export-certificate-modal/export-certificate-modal.component';
import { RevokeCertificateModalComponent } from './revoke-certificate-modal/revoke-certificate-modal.component';

const SORT_FIELDS = ['name', 'expiry', 'updatedAt'] as const;
type CertificateSortField = (typeof SORT_FIELDS)[number];
const USAGE_FILTERS = ['used', 'unused'] as const;
const PAGE_SIZE = 20;

/** A list of values not known in advance, such as the key types of the store */
function valuesParam(name: string): QueryParam<Array<string>> {
  return {
    name,
    parse: values => values.filter(value => value),
    format: value => (value.length ? [...value] : null)
  };
}

/** The search, the filters, the sort, the page and the certificate shown, kept in the URL */
const PARAMS = {
  search: textParam('search'),
  purpose: listParam('purpose', CERTIFICATE_PURPOSES),
  format: listParam('format', CERTIFICATE_FORMATS),
  status: listParam('status', CERTIFICATE_STATUSES),
  validity: listParam('validity', CERTIFICATE_VALIDITIES),
  usage: listParam('usage', USAGE_FILTERS),
  keyType: valuesParam('keyType'),
  sort: sortParam('sort', SORT_FIELDS, { field: 'name', direction: 'asc' }),
  page: pageParam('page'),
  certificate: optionalParam('certificate')
};
const FIRST_PAGE = paramValue(PARAMS.page, 0);

/** The filters of the list, each a group of chips */
type FilterName = 'purpose' | 'format' | 'status' | 'validity' | 'usage' | 'keyType';
const FILTERS: ReadonlyArray<FilterName> = ['purpose', 'format', 'status', 'validity', 'usage', 'keyType'];

/**
 * The certificate store: the certificates OIBus presents, the certificates and SSH host keys it trusts, what uses them,
 * and their validity. Below, the certification authorities of Node.js and of the operating system, in one list, which
 * OIBus can only revoke.
 */
@Component({
  selector: 'oi-certificate-store',
  imports: [
    MenuFocusDirective,
    ResizableColumnsDirective,
    TranslateDirective,
    TranslatePipe,
    DatetimePipe,
    OiHelpComponent,
    NgbTooltip,
    PaginationComponent,
    CertificateKeyPipe,
    SkeletonComponent,
    ListFiltersComponent,
    UsageSummaryComponent,
    AuditInfoComponent,
    CertificateAuthoritiesComponent,
    EmptyStateComponent,
    UnavailableDirective,
    NgbDropdown,
    NgbDropdownToggle,
    NgbDropdownMenu,
    NgbDropdownItem,
    NgbDropdownButtonItem
  ],
  templateUrl: './certificate-store.component.html',
  styleUrl: './certificate-store.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [UrlState]
})
export class CertificateStoreComponent {
  private readonly confirmationService = inject(ConfirmationService);
  private readonly modalService = inject(ModalService);
  private readonly notificationService = inject(NotificationService);
  private readonly certificateService = inject(CertificateService);
  private readonly certificateCreator = inject(CertificateCreator);
  private readonly urlState = inject(UrlState);
  private readonly fb = inject(NonNullableFormBuilder);

  private readonly docsUrlService = inject(DocsUrlService);

  readonly helpUrl = this.docsUrlService.resolve('guide/security/certificates');
  readonly searchControl = this.fb.control('');
  readonly displayKind = certificateDisplayKind;
  readonly needsRenewal = needsRenewal;
  readonly validityBadges = VALIDITY_BADGES;

  private readonly certificatesResource = rxResource({ stream: () => this.certificateService.list() });
  /** All the certificates, null while they are loaded for the first time (or if loading failed) */
  readonly allCertificates = computed(() => (this.certificatesResource.hasValue() ? this.certificatesResource.value() : null));
  private readonly authoritiesResource = rxResource({ stream: () => this.certificateService.listAuthorities() });
  /** The certification authorities of Node.js and of the operating system, null while they are loaded */
  readonly authorities = computed(() => (this.authoritiesResource.hasValue() ? this.authoritiesResource.value() : null));
  /** What uses each certificate, by id, as every list shows it */
  readonly usages = computed(
    () => new Map((this.allCertificates() ?? []).map(certificate => [certificate.id, certificateUsages(certificate)]))
  );

  private readonly search = this.urlState.get(PARAMS.search);
  private readonly sort = this.urlState.get(PARAMS.sort);
  private readonly activeFilters = computed(
    () =>
      Object.fromEntries(FILTERS.map(filter => [filter, this.urlState.value(PARAMS[filter] as QueryParam<Array<string>>)])) as Record<
        FilterName,
        Array<string>
      >
  );

  /** The chips of each filter: the key types are the ones of the store, and the ones filtered on (from a link) */
  readonly filterGroups = computed<Array<FilterGroup>>(() => {
    const keyTypes = new Set([
      ...(this.allCertificates() ?? []).flatMap(certificate => (certificate.keyType ? [certificate.keyType] : [])),
      ...this.activeFilters().keyType
    ]);
    const chips: Record<FilterName, Array<FilterChip>> = {
      purpose: translatedChips(CERTIFICATE_PURPOSES, 'engine.certificate.purposes.'),
      format: translatedChips(CERTIFICATE_FORMATS, 'engine.certificate.formats.'),
      status: translatedChips(CERTIFICATE_STATUSES, 'engine.certificate.statuses.'),
      validity: translatedChips(CERTIFICATE_VALIDITIES, 'engine.certificate.validities.'),
      usage: translatedChips(USAGE_FILTERS, 'usages.filter.'),
      keyType: [...keyTypes]
        .sort((a, b) => a.localeCompare(b))
        .map(value => ({
          value,
          label: new CertificateKeyPipe().transform({ keyType: value, keySize: null, keyCurve: null }),
          translated: false
        }))
    };
    return FILTERS.map(name => ({
      name,
      label: name === 'usage' ? 'usages.filter.title' : `engine.certificate.filters.${name}`,
      chips: chips[name],
      active: this.activeFilters()[name]
    }));
  });

  /** True when the search or a filter hides certificates, once they are loaded */
  readonly filtered = computed(
    () => !!this.allCertificates() && (!!this.search() || Object.values(this.activeFilters()).some(v => v.length))
  );

  readonly filteredCertificates = computed(() => this.sortCertificates(this.filter(this.allCertificates() ?? [])));
  /** The displayed page, the last one when the page of the URL is beyond */
  readonly displayedCertificates = computed(() => {
    const certificates = this.filteredCertificates();
    const lastPage = Math.max(0, Math.ceil(certificates.length / PAGE_SIZE) - 1);
    return createPageFromArray(certificates, PAGE_SIZE, Math.min(this.urlState.value(PARAMS.page), lastPage));
  });

  constructor() {
    this.urlState.syncControl(PARAMS.search, this.searchControl, { debounce: 200, otherChanges: () => FIRST_PAGE });
    this.urlState.openLinked(PARAMS.certificate, this.allCertificates, certificate => this.showDetail(certificate));
  }

  /** The names of what uses a certificate, for its warning tooltip */
  usageNames(certificate: CertificateDTO): string {
    return certificate.usages.map(usage => usage.name).join(', ');
  }

  /** Why a certificate cannot be revoked, null when it can */
  revocationBlocker(certificate: CertificateDTO): string | null {
    if (certificate.usages.some(usage => usage.type === 'web-server')) {
      return 'engine.certificate.revoke.web-server';
    }
    if (certificate.usages.some(usage => usage.type === 'proxy-server')) {
      return 'engine.certificate.revoke.proxy-server';
    }
    if (certificate.usages.some(usage => usage.type === 'registration')) {
      return 'engine.certificate.revoke.registration';
    }
    return null;
  }

  /** Why a certificate cannot be deleted, null when it can: in use, or revoked (kept to stay refused) and not expired */
  deletionBlocker(certificate: CertificateDTO): string | null {
    if (certificate.status === 'revoked' && certificate.validity !== 'expired') {
      return certificate.validity === 'no-expiry' ? 'engine.certificate.delete-revoked-for-good' : 'engine.certificate.delete-revoked';
    }
    if (certificate.usages.length > 0) {
      return 'engine.certificate.delete-used';
    }
    return null;
  }

  addCertificate() {
    this.certificateCreator.add().subscribe();
  }

  /** Displays a certificate, and edits it if the user chooses to */
  showDetail(certificate: CertificateDTO) {
    const modalRef = this.modalService.open(CertificateDetailModalComponent, { size: 'lg' });
    modalRef.componentInstance.prepare(certificate);
    modalRef.result.subscribe(() => this.editCertificate(certificate));
    this.urlState.showInUrl(PARAMS.certificate, certificate.id, modalRef.result);
  }

  editCertificate(certificate: CertificateDTO) {
    const modalRef = this.modalService.open(EditCertificateModalComponent, {
      size: 'lg',
      beforeDismiss: () => {
        const component: EditCertificateModalComponent = modalRef.componentInstance;
        const result = component.canDismiss();
        return typeof result === 'boolean' ? result : firstValueFrom(result);
      }
    });
    modalRef.componentInstance.prepareForEdition(certificate);
    modalRef.result.subscribe((updated: CertificateDTO) =>
      this.notificationService.success('engine.certificate.updated', { name: updated.name })
    );
  }

  exportCertificate(certificate: CertificateDTO) {
    const modalRef = this.modalService.open(ExportCertificateModalComponent, {
      size: 'lg',
      beforeDismiss: () => {
        const component: ExportCertificateModalComponent = modalRef.componentInstance;
        const result = component.canDismiss();
        return typeof result === 'boolean' ? result : firstValueFrom(result);
      }
    });
    modalRef.componentInstance.prepare(certificate);
  }

  revokeCertificate(certificate: CertificateDTO) {
    const modalRef = this.modalService.open(RevokeCertificateModalComponent, { size: 'lg' });
    modalRef.componentInstance.prepare(certificate);
    modalRef.result.subscribe(() => this.notificationService.success('engine.certificate.revoked', { name: certificate.name }));
  }

  reinstateCertificate(certificate: CertificateDTO) {
    this.confirmationService
      .confirm({
        titleKey: 'engine.certificate.reinstate.title',
        messageKey: 'engine.certificate.reinstate.message',
        yesKey: 'engine.certificate.reinstate.button',
        interpolateParams: { name: certificate.name }
      })
      .pipe(switchMap(() => this.certificateService.reinstate(certificate.id)))
      .subscribe(() => this.notificationService.success('engine.certificate.reinstated', { name: certificate.name }));
  }

  deleteCertificate(certificate: CertificateDTO) {
    this.confirmationService
      .confirm({
        messageKey: 'engine.certificate.confirm-deletion',
        danger: true,
        interpolateParams: { name: certificate.name }
      })
      .pipe(switchMap(() => this.certificateService.delete(certificate.id)))
      .subscribe(() => this.notificationService.success('engine.certificate.deleted', { name: certificate.name }));
  }

  showAudit(certificate: CertificateDTO) {
    const modalRef = this.modalService.open(AuditHistoryModalComponent, { size: 'xl' });
    modalRef.componentInstance.prepare('certificate', certificate.id);
  }

  toggleFilter(name: string, value: string) {
    const param = PARAMS[name as FilterName] as QueryParam<Array<string>>;
    this.urlState.patch({ ...paramValue(param, toggled(this.activeFilters()[name as FilterName], value)), ...FIRST_PAGE });
  }

  clearFilter(name: string) {
    this.urlState.patch({ ...paramValue(PARAMS[name as FilterName] as QueryParam<Array<string>>, []), ...FIRST_PAGE });
  }

  /** Shows all the certificates: no search, no filter (the sort is kept) */
  resetFilters() {
    this.urlState.patch({
      ...paramValue(PARAMS.search, ''),
      ...Object.assign({}, ...FILTERS.map(name => paramValue(PARAMS[name] as QueryParam<Array<string>>, []))),
      ...FIRST_PAGE
    });
  }

  toggleSort(field: CertificateSortField) {
    this.urlState.patch({ ...paramValue(PARAMS.sort, nextSort(this.sort(), field)), ...FIRST_PAGE });
  }

  getSortIcon(field: CertificateSortField): string {
    const sort = this.sort();
    if (sort.field !== field) {
      return 'fa-sort';
    }
    return sort.direction === 'asc' ? 'fa-sort-up' : 'fa-sort-down';
  }

  changePage(pageNumber: number) {
    this.urlState.patch(paramValue(PARAMS.page, pageNumber));
  }

  private filter(certificates: Array<CertificateDTO>): Array<CertificateDTO> {
    const search = this.search().trim().toLowerCase();
    const filters = this.activeFilters();
    return certificates.filter(
      certificate =>
        (!search ||
          [certificate.name, certificate.description, certificate.subject, certificate.issuer, certificate.fingerprint].some(text =>
            text?.toLowerCase().includes(search)
          )) &&
        (!filters.purpose.length || certificate.purposes.some(purpose => filters.purpose.includes(purpose))) &&
        (!filters.format.length || filters.format.includes(certificate.format)) &&
        (!filters.status.length || filters.status.includes(certificate.status)) &&
        (!filters.validity.length || filters.validity.includes(certificate.validity)) &&
        (!filters.usage.length || filters.usage.includes(certificate.usages.length > 0 ? 'used' : 'unused')) &&
        (!filters.keyType.length || (certificate.keyType !== null && filters.keyType.includes(certificate.keyType)))
    );
  }

  private sortCertificates(certificates: Array<CertificateDTO>): Array<CertificateDTO> {
    const { field, direction } = this.sort();
    const factor = direction === 'asc' ? 1 : -1;
    return [...certificates].sort((a, b) => {
      if (field === 'expiry') {
        // the entries without expiry (SSH host keys) last, whatever the direction
        if (!a.expiry || !b.expiry) {
          return (a.expiry ? 0 : 1) - (b.expiry ? 0 : 1);
        }
        return a.expiry.localeCompare(b.expiry) * factor;
      }
      if (field === 'updatedAt') {
        return (a.updatedAt ?? '').localeCompare(b.updatedAt ?? '') * factor;
      }
      return a.name.localeCompare(b.name) * factor;
    });
  }
}
