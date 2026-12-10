import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  contentChild,
  Directive,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  signal,
  viewChild,
  viewChildren
} from '@angular/core';

import { NgbDropdown, NgbDropdownModule } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { OIBusContent } from '@oibus/shared/common/content.model';

import {
  ContentDisplayMode,
  ItemTestResultComponent
} from '../../south/south-items/south-item-test/item-test-result/item-test-result.component';

type PipelinePane = 'raw' | 'output';

/** Marks the actions a parent projects into the result, shown on the far right of the choice of the panes */
@Directive({
  selector: '[oiPipelineActions]'
})
export class PipelineActionsDirective {}

/**
 * Displays a transformer test as raw result and transformer output, in tabs so that each fits a narrow panel (the raw result
 * alone when no transformer is involved). Reuses {@link ItemTestResultComponent} for each content section. The result can be
 * opened in full screen, over the whole window, with both side by side: the same views, keeping their page and display
 * mode. Actions projected with {@link PipelineActionsDirective} sit on the far right of the tabs.
 */
@Component({
  selector: 'oi-transformer-test-result',
  templateUrl: './transformer-test-result.component.html',
  styleUrl: './transformer-test-result.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslateDirective, TranslatePipe, NgbDropdownModule, ItemTestResultComponent],
  host: { '(keydown.escape)': 'fullScreen() && closeFullScreen($event)' }
})
export class TransformerTestResultComponent {
  private readonly injector = inject(Injector);

  readonly raw = input<OIBusContent | null>(null);
  readonly hasTransformer = input<boolean>(false);
  readonly output = input<OIBusContent | null>(null);
  readonly actions = contentChild(PipelineActionsDirective);

  /** The pane shown once a transformer is involved, its output first */
  readonly pane = signal<PipelinePane>('output');
  readonly paneChoices: ReadonlyArray<PipelinePane> = ['raw', 'output'];
  /** Both panes side by side over the whole window */
  readonly fullScreen = signal(false);
  private readonly pipeline = viewChild.required<ElementRef<HTMLDivElement>>('pipeline');
  private readonly closeButton = viewChild<ElementRef<HTMLButtonElement>>('closeButton');
  private readonly expandButton = viewChild<ElementRef<HTMLButtonElement>>('expandButton');
  private readonly dropdowns = viewChildren(NgbDropdown);

  readonly rawView = viewChild<ItemTestResultComponent>('rawView');
  readonly outputView = viewChild<ItemTestResultComponent>('outputView');

  readonly rawModes = signal<Array<ContentDisplayMode>>([]);
  readonly rawMode = signal<ContentDisplayMode | null>(null);
  readonly outputModes = signal<Array<ContentDisplayMode>>([]);
  readonly outputMode = signal<ContentDisplayMode | null>(null);

  constructor() {
    effect(() => {
      const content = this.raw();
      const view = this.rawView();
      if (view && content) {
        view.displayResult(content);
      }
    });
    effect(() => {
      const content = this.output();
      const view = this.outputView();
      if (view && content) {
        view.displayResult(content);
      }
    });
  }

  /** In the top layer of the page (a popover), above the modal the result may be in, whatever the stacking of its ancestors */
  openFullScreen() {
    this.fullScreen.set(true);
    afterNextRender(
      () => {
        this.pipeline().nativeElement.showPopover();
        this.closeButton()?.nativeElement.focus();
      },
      { injector: this.injector }
    );
  }

  /** Closes the full screen, and only it: the Escape key does not reach the modal the result may be in */
  closeFullScreen(event?: Event) {
    event?.stopPropagation();
    // Escape closes a menu of the display modes first
    const openDropdown = event ? this.dropdowns().find(dropdown => dropdown.isOpen()) : undefined;
    if (openDropdown) {
      openDropdown.close();
      return;
    }
    this.pipeline().nativeElement.hidePopover();
    this.fullScreen.set(false);
    afterNextRender(() => this.expandButton()?.nativeElement.focus(), { injector: this.injector });
  }

  changeRawMode(mode: ContentDisplayMode) {
    this.rawView()?.changeDisplayMode(mode);
    this.rawView()?.displayResult();
  }

  changeOutputMode(mode: ContentDisplayMode) {
    this.outputView()?.changeDisplayMode(mode);
    this.outputView()?.displayResult();
  }
}
