import { Clipboard } from '@angular/cdk/clipboard';
import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { Router, RouterLink } from '@angular/router';

import { NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { TranslatePipe } from '@ngx-translate/core';

import { NotificationService } from '../notification.service';

/**
 * A link to a section of the page (see SectionAnchorDirective), next to its title: the URL it leads to, with the search
 * and the filters of the page, can be shared to show the section. A click shows the section and copies that URL.
 */
@Component({
  selector: 'oi-section-link',
  template: `<a
    class="section-link text-secondary ms-2"
    [routerLink]="[]"
    [fragment]="fragment()"
    queryParamsHandling="preserve"
    [replaceUrl]="true"
    [ngbTooltip]="'common.section-link' | translate"
    [attr.aria-label]="'common.section-link' | translate"
    (click)="showAndCopy()"
    ><span class="fa-solid fa-link fa-xs" aria-hidden="true"></span
  ></a>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, NgbTooltip, TranslatePipe]
})
export class SectionLinkComponent {
  private readonly document = inject(DOCUMENT);
  private readonly router = inject(Router);
  private readonly clipboard = inject(Clipboard);
  private readonly notificationService = inject(NotificationService);

  /** The name of the section, as given to SectionAnchorDirective */
  readonly fragment = input.required<string>();

  /**
   * Scrolls to the section: SectionAnchorDirective only does when the fragment of the URL changes, and the router
   * ignores a click on the link when the URL already has this fragment (e.g. when the user has scrolled away since)
   */
  protected showAndCopy() {
    // copied first: the copy moves the focus, which would stop the (smooth) scroll midway
    const url = this.router.createUrlTree([], { fragment: this.fragment(), queryParamsHandling: 'preserve' });
    if (this.clipboard.copy(new URL(this.router.serializeUrl(url), this.document.baseURI).href)) {
      this.notificationService.success('common.section-link-copied');
    }
    this.document.querySelector(`[data-section="${this.fragment()}"]`)?.scrollIntoView({ block: 'start' });
  }
}
