import { Clipboard } from '@angular/cdk/clipboard';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { NotificationService } from '../notification.service';
import { SectionAnchorDirective } from './section-anchor.directive';
import { SectionLinkComponent } from './section-link.component';

@Component({
  template: `
    <!-- the logs are below the window -->
    <section oiSectionAnchor="items" class="tall">
      <h5>Items <oi-section-link fragment="items" /></h5>
    </section>
    <section oiSectionAnchor="logs">
      <h5>Logs <oi-section-link fragment="logs" /></h5>
    </section>
  `,
  styles: '.tall { display: block; height: 150vh; scroll-margin-top: 0 }',
  imports: [SectionAnchorDirective, SectionLinkComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class HostComponent {}

describe('SectionAnchorDirective and SectionLinkComponent', () => {
  let scrolled: Array<string | null>;
  let clipboard: MockObject<Clipboard>;
  let notificationService: MockObject<NotificationService>;

  beforeEach(() => {
    scrolled = [];
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) {
      scrolled.push(this.getAttribute('data-section'));
    });
    clipboard = createMock(Clipboard);
    clipboard.copy.mockReturnValue(true);
    notificationService = createMock(NotificationService);
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideRouter([]),
        { provide: Clipboard, useValue: clipboard },
        { provide: NotificationService, useValue: notificationService }
      ]
    });
  });

  afterEach(() => vi.restoreAllMocks());

  test('should scroll to the section of the fragment of the URL', async () => {
    await TestBed.inject(Router).navigateByUrl('/?itemsSearch=temp#logs');

    TestBed.createComponent(HostComponent);

    await vi.waitFor(() => expect(scrolled).toEqual(['logs']));
  });

  test('should not scroll to a section whose top is in view, e.g. when one of its tabs changes the fragment', async () => {
    await TestBed.inject(Router).navigateByUrl('/?itemsSearch=temp#items');
    const fixture = TestBed.createComponent(HostComponent);
    await fixture.whenStable();

    expect(scrolled).toEqual([]);
  });

  test('should link to a section, keeping the query params, and scroll to it on each click', async () => {
    const router = TestBed.inject(Router);
    await router.navigateByUrl('/?itemsSearch=temp');
    const fixture = TestBed.createComponent(HostComponent);
    const root = page.elementLocator(fixture.nativeElement);
    const logsLink = root.getByRole('link', { name: 'Link to this section' }).nth(1);
    await expect.element(logsLink).toHaveAttribute('href', '/?itemsSearch=temp#logs');

    await logsLink.click();
    await vi.waitFor(() => expect(router.url).toBe('/?itemsSearch=temp#logs'));
    expect(scrolled).toContain('logs');
    expect(clipboard.copy).toHaveBeenCalledWith(`${location.origin}/?itemsSearch=temp#logs`);
    expect(notificationService.success).toHaveBeenCalledWith('common.section-link-copied');

    // the URL does not change anymore, the section is scrolled to anyway
    scrolled = [];
    await logsLink.click();
    expect(scrolled).toEqual(['logs']);
    expect(scrolled).not.toContain('items');
  });
});
