import { afterNextRender, DestroyRef, Directive, ElementRef, inject, Injector, input } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';

/**
 * A section of a page that a link can show: the page is scrolled to the section when the fragment of its URL is the
 * name of the section (e.g. `/south/id#logs`), once the section is displayed, unless its top is in view already (e.g. a
 * tab of the section changing the fragment). See SectionLinkComponent for the link.
 */
/** Whether the top of the section shows, below what covers the top of the page (its scroll margin, see styles.scss) */
function topInView(element: HTMLElement): boolean {
  const top = element.getBoundingClientRect().top;
  const covered = parseFloat(getComputedStyle(element).scrollMarginTop) || 0;
  return top >= covered && top < element.ownerDocument.documentElement.clientHeight;
}

@Directive({
  selector: '[oiSectionAnchor]',
  host: { '[attr.data-section]': 'oiSectionAnchor()' }
})
export class SectionAnchorDirective {
  /** The name of the section, as the fragment of the URL */
  readonly oiSectionAnchor = input.required<string>();

  constructor() {
    const element: HTMLElement = inject(ElementRef).nativeElement;
    const injector = inject(Injector);
    inject(ActivatedRoute)
      .fragment.pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe(fragment => {
        // once the section and what comes before it are rendered, so that it does not move after the scroll (and once
        // the name of the section is set: the current fragment is given as soon as the directive is created)
        afterNextRender(
          () => {
            if (fragment && fragment === this.oiSectionAnchor() && !topInView(element)) {
              // at once: a smooth scroll would end where the section was when it started, while the page is still loading
              element.scrollIntoView({ block: 'start', behavior: 'instant' });
            }
          },
          { injector }
        );
      });
  }
}
