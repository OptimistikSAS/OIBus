import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink } from '@angular/router';

import { NgbDropdown, NgbDropdownItem, NgbDropdownMenu, NgbDropdownToggle, NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { filter, map, of, switchMap } from 'rxjs';

import { EngineService } from '../services/engine.service';
import { PageTitleDirective } from '../services/page-title.directive';
import { CurrentUserService } from '../shared/current-user.service';
import { DocsUrlService } from '../shared/docs-url.service';
import { ModalService } from '../shared/modal.service';
import { ApiTokensModalComponent } from '../user-settings/api-tokens/api-tokens-modal.component';
import { EditUserSettingsComponent } from '../user-settings/edit-user-settings/edit-user-settings.component';
import { SessionsModalComponent } from '../user-settings/sessions/sessions-modal.component';

/** A page of the rail */
interface RailItem {
  id: string;
  route: string;
  label: string;
  icon: string;
  /** The other pages the item is current on */
  sections?: ReadonlyArray<string>;
}

@Component({
  selector: 'oi-navbar',
  imports: [
    RouterLink,
    TranslateDirective,
    NgbDropdown,
    NgbDropdownToggle,
    NgbDropdownMenu,
    NgbDropdownItem,
    PageTitleDirective,
    NgbTooltip,
    TranslatePipe
  ],
  templateUrl: './navbar.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './navbar.component.scss'
})
export class NavbarComponent {
  private readonly currentUserService = inject(CurrentUserService);
  private readonly engineService = inject(EngineService);
  private readonly docsUrlService = inject(DocsUrlService);
  private readonly modalService = inject(ModalService);
  private readonly router = inject(Router);

  readonly docsHomeUrl = this.docsUrlService.resolve('');
  /** The pages of the rail, in order, each one current on its pages and on the other pages it lists in `sections` */
  readonly items: ReadonlyArray<RailItem> = [
    // the certificates are managed from the engine
    { id: 'north', route: '/north', label: 'nav.north-list', icon: 'fa-cloud-arrow-up' },
    { id: 'engine', route: '/engine', label: 'nav.engine', icon: 'fa-gears', sections: ['/certificates'] },
    { id: 'south', route: '/south', label: 'nav.south-list', icon: 'fa-plug' },
    { id: 'history-queries', route: '/history-queries', label: 'nav.history-queries', icon: 'fa-clock-rotate-left' },
    { id: 'monitoring', route: '/monitoring', label: 'nav.monitoring', icon: 'fa-chart-line' },
    { id: 'about', route: '/about', label: 'nav.about', icon: 'fa-circle-info' }
  ];

  private readonly user$ = this.currentUserService.get();
  readonly user = toSignal(this.user$, { initialValue: null });
  /**
   * The user the menus are shown for: none for a user who must change their password, whom every page but the password
   * change sends back to it
   */
  readonly menuUser = computed(() => {
    const user = this.user();
    return user?.mustChangePassword ? null : user;
  });
  private readonly path = toSignal(
    this.router.events.pipe(
      filter(event => event instanceof NavigationEnd),
      map(event => event.urlAfterRedirects)
    ),
    { initialValue: this.router.url }
  );
  /** The item of the page displayed, shown in brand yellow */
  readonly currentItem = computed(() => {
    const path = this.path().split(/[?#]/)[0];
    return (
      this.items.find(item => [item.route, ...(item.sections ?? [])].some(route => path === route || path.startsWith(`${route}/`))) ?? null
    );
  });
  readonly info = toSignal(this.user$.pipe(switchMap(user => (user ? this.engineService.info$ : of(null)))), { initialValue: null });

  /** Opens the settings of the user, asking before closing them with unsaved changes */
  openSettings() {
    let settings: EditUserSettingsComponent | null = null;
    settings = this.modalService.open(EditUserSettingsComponent, {
      size: 'lg',
      backdrop: 'static',
      beforeDismiss: () => settings?.canDismiss() ?? true
    }).componentInstance;
  }

  /** Opens the API tokens of the user, with which their scripts and integrations call the public API */
  openApiTokens() {
    this.modalService.open(ApiTokensModalComponent, { size: 'lg' });
  }

  /** Opens the sessions of the user, and of the other users, to end them */
  openSessions() {
    this.modalService.open(SessionsModalComponent, { size: 'xl' });
  }

  logout() {
    this.currentUserService.signOut();
  }
}
