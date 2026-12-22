import { ChangeDetectionStrategy, Component, computed, forwardRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';

import {
  SouthConnectorItemCommandDTO,
  SouthConnectorItemDTO,
  SouthItemNorthTransformerCommandDTO,
  SouthItemTransformerScope
} from '@oibus/shared/api/south-connector.model';
import { TransformerDTO } from '@oibus/shared/api/transformer.model';

import { transformerName } from '../../../north/north-summary';
import { findDefaultTransformer, resolveItemRouting, secretsSource } from '../../../north/north-transformers/transformer-routing';
import { addAttributeToForm, addEnablingConditions } from '../../../shared/form/dynamic-form.builder';
import { OIBUS_FORM_MODE } from '../../../shared/form/oibus-form-mode.token';
import { OIBusObjectFormControlComponent } from '../../../shared/form/oibus-object-form-control/oibus-object-form-control.component';
import { getAssociatedInputType } from '../../../shared/utils/utils';
import { groupOf, RoutedSouthItem } from '../south-item-routes';
import type { SentToRoute } from '../south-item-sent-to/south-item-sent-to.component';

/** What the transformer is chosen for: the item, sent to the North of the route */
export interface SentToTransformerContext {
  route: SentToRoute;
  item: RoutedSouthItem;
  /** The south of the item ('create' while it is created) */
  southId: string;
  /** The items of the south, to tell how many others a transformer of the group or of the south would send */
  items: Array<SouthConnectorItemDTO | SouthConnectorItemCommandDTO>;
  /** The type of the data of the item */
  dataType: ReturnType<typeof getAssociatedInputType>;
}

type AttachmentForm = FormGroup<{
  scope: FormControl<SouthItemTransformerScope>;
  transformer: FormControl<TransformerDTO | null>;
  options: FormGroup;
}>;

/**
 * The transformer to send a south item through to a North, attached along with the item: the suggested one first, what it
 * applies to (the item, its group or all the items of its south), and its options. Closed with the attachment, dismissed
 * when cancelled.
 */
@Component({
  selector: 'oi-sent-to-transformer-modal',
  templateUrl: './sent-to-transformer-modal.component.html',
  imports: [ReactiveFormsModule, TranslateDirective, TranslatePipe, OIBusObjectFormControlComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // the options of a transformer being attached are new ones, whether the item is new or edited
  viewProviders: [
    {
      provide: OIBUS_FORM_MODE,
      // the secrets left empty of the transformer being changed are kept
      useFactory: (component: SentToTransformerModalComponent) => () => (component.keptSecretsSource() ? 'edit' : 'create'),
      deps: [forwardRef(() => SentToTransformerModalComponent)]
    }
  ]
})
export class SentToTransformerModalComponent {
  private readonly modal = inject(NgbActiveModal);
  private readonly translateService = inject(TranslateService);
  private readonly fb = inject(NonNullableFormBuilder);

  readonly context = signal<SentToTransformerContext | null>(null);
  readonly route = computed(() => this.context()?.route ?? null);
  /** The title: sending the item to a North it does not reach, through another transformer, or changing the one attached */
  readonly titleKey = computed(() => {
    const route = this.route();
    if (route?.attachment || route?.routing?.level === 'item') return 'south.items.sent-to.edit-label';
    return route?.routing ? 'south.items.sent-to.change-label' : 'south.items.sent-to.send-label';
  });
  /** The transformer being changed: the one attached along with the item, or the one attached to the item on the North */
  private readonly current = computed(() => {
    const route = this.route();
    if (route?.attachment) return route.attachment;
    if (route?.routing?.level !== 'item') return null;
    const { transformer } = route.routing;
    return {
      transformerId: transformer.transformer.id,
      options: transformer.options,
      retrieveSecretsFromTransformer: secretsSource(transformer)
    };
  });
  readonly suggestedTransformer = computed(() => {
    const context = this.context();
    return context ? findDefaultTransformer(context.route.transformers, context.dataType, context.route.acceptedTypes) : null;
  });

  readonly form: AttachmentForm = this.fb.group({
    scope: this.fb.control<SouthItemTransformerScope>('item'),
    transformer: this.fb.control<TransformerDTO | null>(null, Validators.required),
    options: this.fb.group({})
  });
  private readonly formEvents = toSignal(this.form.events);
  readonly transformer = computed(() => {
    this.formEvents();
    return this.form.controls.transformer.value;
  });

  /** The saved transformer holding the secrets left empty, while the transformer is still the one being changed */
  readonly keptSecretsSource = computed(() => {
    const current = this.current();
    return current && current.transformerId === this.transformer()?.id ? current.retrieveSecretsFromTransformer : undefined;
  });

  /**
   * How many other items of the south the transformer attached to their group, or to the whole south, would also send to
   * the North: the ones it does not get yet. `null` for a transformer of the item alone.
   */
  readonly impact = computed(() => {
    this.formEvents();
    const context = this.context();
    const scope = this.form.controls.scope.value;
    if (!context || scope === 'item') return null;
    const { item, route } = context;
    return context.items.filter(other => {
      if (item.id ? other.id === item.id : other.name === item.name) return false;
      const group = groupOf(other);
      if (scope === 'group' && !(item.groupId ? group.id === item.groupId : group.name === item.groupName)) return false;
      return !resolveItemRouting(route.north.transformers, context.southId, { id: other.id ?? '', groupId: group.id });
    }).length;
  });

  constructor() {
    // the options of a transformer are those of its manifest
    this.form.controls.transformer.valueChanges.pipe(takeUntilDestroyed()).subscribe(transformer => this.resetOptions(transformer));
  }

  /**
   * Chooses the transformer of the route: the one attached along with the item, or the one attached to the item on the
   * North, to change it, else the suggested one
   */
  prepare(context: SentToTransformerContext) {
    this.context.set(context);
    const { attachment } = context.route;
    const current = this.current();
    this.form.reset({
      scope: attachment?.scope ?? context.route.scopes[0],
      transformer: current
        ? (context.route.transformers.find(transformer => transformer.id === current.transformerId) ?? null)
        : this.suggestedTransformer()
    });
    if (current) {
      this.form.controls.options.patchValue(current.options);
    }
  }

  private resetOptions(transformer: TransformerDTO | null) {
    const options = this.fb.group({});
    for (const attribute of transformer?.manifest.attributes ?? []) {
      addAttributeToForm(this.fb, options, attribute);
    }
    if (transformer) {
      addEnablingConditions(options, transformer.manifest.enablingConditions);
    }
    this.form.setControl('options', options);
  }

  save() {
    const route = this.route();
    const transformer = this.form.controls.transformer.value;
    if (!route || !transformer || this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    const retrieveSecretsFromTransformer = this.keptSecretsSource();
    const attachment: SouthItemNorthTransformerCommandDTO = {
      northId: route.north.id,
      scope: this.form.controls.scope.value,
      transformerId: transformer.id,
      options: this.form.controls.options.getRawValue(),
      ...(retrieveSecretsFromTransformer && { retrieveSecretsFromTransformer })
    };
    this.modal.close(attachment);
  }

  cancel() {
    this.modal.dismiss();
  }

  /** A transformer to choose: its name, telling the suggested one */
  transformerOption(transformer: TransformerDTO): string {
    const name = transformerName(transformer, this.translateService);
    return transformer === this.suggestedTransformer()
      ? this.translateService.instant('south.items.sent-to.suggested', { transformer: name })
      : name;
  }
}
