import { TestBed } from '@angular/core/testing';
import { Title } from '@angular/platform-browser';
import { provideRouter, Router } from '@angular/router';

import { NEVER, Observable, of } from 'rxjs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { OIBusInfo } from '@oibus/shared/api/engine.model';
import { UserDTO } from '@oibus/shared/internal/user.model';

import { provideI18nTesting } from '../../i18n/mock-i18n';
import { EmptyRouteComponent } from '../../test/empty-route.component';
import testData from '../../test/test-data';
import { createMock, MockObject } from '../../test/vitest-create-mock';
import { EngineService } from '../services/engine.service';
import { CurrentUserService } from '../shared/current-user.service';
import { MockModalService, provideModalTesting } from '../shared/mock-modal.service.testing';
import { ApiTokensModalComponent } from '../user-settings/api-tokens/api-tokens-modal.component';
import { EditUserSettingsComponent } from '../user-settings/edit-user-settings/edit-user-settings.component';
import { SessionsModalComponent } from '../user-settings/sessions/sessions-modal.component';
import { NavbarComponent } from './navbar.component';

const currentUser: UserDTO = testData.users.list[0];

class NavbarComponentTester {
  readonly fixture = TestBed.createComponent(NavbarComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly navItems = this.root.getByCss('.nav-item');
  readonly version = this.root.getByText(/^Version:/);
  readonly userLogin = this.root.getByCss('#user-login');
  readonly accountMenu = this.root.getByRole('button', { name: 'Account' });
  readonly logoutButton = this.root.getByRole('button', { name: 'Logout' });
  readonly settingsButton = this.root.getByRole('button', { name: 'User settings' });
  readonly apiTokensButton = this.root.getByRole('button', { name: 'API tokens' });
  readonly sessionsButton = this.root.getByRole('button', { name: 'Sessions' });
  readonly documentationLink = this.root.getByRole('link', { name: 'Documentation' });
}

describe('NavbarComponent', () => {
  let currentUserService: MockObject<CurrentUserService>;

  function setup(user: UserDTO | null, info$: Observable<OIBusInfo> = of(testData.engine.oIBusInfo)) {
    currentUserService = createMock(CurrentUserService);
    currentUserService.get.mockReturnValue(of(user));

    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: '**', component: EmptyRouteComponent }]),
        provideI18nTesting(),
        provideModalTesting(),
        { provide: CurrentUserService, useValue: currentUserService },
        { provide: EngineService, useValue: createMock(EngineService, { info$ }) }
      ]
    });
    return new NavbarComponentTester();
  }

  describe('without user', () => {
    let tester: NavbarComponentTester;

    beforeEach(() => {
      tester = setup(null);
    });

    test('should not display menu items, version nor login', async () => {
      await expect.element(tester.root.getByRole('img', { name: 'logo' })).toBeVisible();
      await expect.element(tester.navItems).not.toBeInTheDocument();
      await expect.element(tester.version).not.toBeInTheDocument();
    });

    test('should set the default page title', async () => {
      await tester.fixture.whenStable();
      expect(TestBed.inject(Title).getTitle()).toBe('OIBus');
    });
  });

  describe('with user', () => {
    let tester: NavbarComponentTester;

    beforeEach(() => {
      tester = setup(currentUser);
    });

    test('should display the nav items', async () => {
      // the pages, then the documentation and the account menu at the bottom of the rail
      await expect.element(tester.navItems).toHaveLength(8);
      // the destinations of the data first, then the engine and the sources
      await expect.element(tester.navItems.nth(0)).toHaveTextContent('North');
      await expect.element(tester.navItems.nth(1)).toHaveTextContent('Engine');
      await expect.element(tester.navItems.nth(2)).toHaveTextContent('South');
      await expect.element(tester.navItems.nth(3)).toHaveTextContent('History');
      await expect.element(tester.navItems.nth(4)).toHaveTextContent('Monitoring');
      await expect.element(tester.navItems.nth(5)).toHaveTextContent('About');
      await expect.element(tester.documentationLink).toBeVisible();
    });

    test.each([
      { url: '/engine/scan-modes', current: 'Engine' },
      // the certificates are managed from the engine
      { url: '/certificates', current: 'Engine' },
      { url: '/south/southId1?items.page=2', current: 'South' },
      { url: '/history-queries', current: 'History' }
    ])('should show the item of $url as the current page', async ({ url, current }) => {
      await TestBed.inject(Router).navigateByUrl(url);

      await expect.element(tester.root.getByCss('.oi-rail-item.active')).toHaveTextContent(current);
      await expect.element(tester.root.getByCss('[aria-current="page"]')).toHaveTextContent(current);
    });

    test('should show no item as the current page on the home page', async () => {
      await TestBed.inject(Router).navigateByUrl('/');

      await expect.element(tester.navItems).toHaveLength(8);
      await expect.element(tester.root.getByCss('.oi-rail-item.active')).not.toBeInTheDocument();
    });

    test('should display the version and the user login', async () => {
      await expect.element(tester.version).toHaveTextContent(`Version: ${testData.engine.oIBusInfo.version}`);
      await expect.element(tester.userLogin).toHaveTextContent(currentUser.login);
    });

    test('should set the page title with the OIBus name', async () => {
      await expect.element(tester.version).toBeVisible();
      expect(TestBed.inject(Title).getTitle()).toBe(`OIBus - ${testData.engine.oIBusInfo.oibusName}`);
    });

    test('should logout when clicking on logout', async () => {
      await tester.accountMenu.click();
      await tester.logoutButton.click();

      expect(currentUserService.signOut).toHaveBeenCalledTimes(1);
    });

    test('should open the settings of the user in a modal, asking before closing them with unsaved changes', async () => {
      const modalService = TestBed.inject(MockModalService<EditUserSettingsComponent>);
      const settings = createMock(EditUserSettingsComponent);
      settings.canDismiss.mockReturnValue(false);
      modalService.mockClosedModal(settings);
      const open = vi.spyOn(modalService, 'open');

      await tester.accountMenu.click();
      await tester.settingsButton.click();

      expect(open).toHaveBeenCalledWith(EditUserSettingsComponent, expect.objectContaining({ size: 'lg', backdrop: 'static' }));
      expect(open.mock.calls[0][1]!.beforeDismiss!()).toBe(false);
    });

    test('should open the API tokens of the user in a modal', async () => {
      const modalService = TestBed.inject(MockModalService<ApiTokensModalComponent>);
      modalService.mockClosedModal(createMock(ApiTokensModalComponent));
      const open = vi.spyOn(modalService, 'open');

      await tester.accountMenu.click();
      await tester.apiTokensButton.click();

      expect(open).toHaveBeenCalledWith(ApiTokensModalComponent, { size: 'lg' });
    });

    test('should open the sessions in a modal', async () => {
      const modalService = TestBed.inject(MockModalService<SessionsModalComponent>);
      modalService.mockClosedModal(createMock(SessionsModalComponent));
      const open = vi.spyOn(modalService, 'open');

      await tester.accountMenu.click();
      await tester.sessionsButton.click();

      expect(open).toHaveBeenCalledWith(SessionsModalComponent, { size: 'xl' });
    });
  });

  test('should not display the menus to a user who must change their password', async () => {
    const tester = setup({ ...currentUser, mustChangePassword: true });

    await expect.element(tester.root.getByRole('img', { name: 'logo' })).toBeVisible();
    await expect.element(tester.navItems).toHaveLength(0);
    await expect.element(tester.userLogin).not.toBeInTheDocument();
  });

  test('should not display the version when the info is not available', async () => {
    const tester = setup(currentUser, NEVER);

    await expect.element(tester.userLogin).toBeVisible();
    await expect.element(tester.version).not.toBeInTheDocument();
  });
});
