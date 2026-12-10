import { afterNextRender, DestroyRef, Directive, ElementRef, inject, Injector, input } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';

/**
 * A section of a page that a link can show: the page is scrolled to the section when the fragment of its URL is the
 * name of the section (e.g. `/south/id#logs`), once the section is displayed. See SectionLinkComponent for the link.
 */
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
            if (fragment && fragment === this.oiSectionAnchor()) {
              // at once: a smooth scroll would end where the section was when it started, while the page is still loading
              element.scrollIntoView({ block: 'start', behavior: 'instant' });
            }
          },
          { injector }
        );
      });
  }
}
