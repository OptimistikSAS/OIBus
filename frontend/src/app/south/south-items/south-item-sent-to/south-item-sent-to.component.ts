import { ChangeDetectionStrategy, Component, computed, inject, input, model, signal } from '@angular/core';
import { rxResource, takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { catchError, of } from 'rxjs';

import { NorthConnectorDTO } from '@oibus/shared/api/north-connector.model';
import {
  SouthConnectorItemCommandDTO,
  SouthConnectorItemDTO,
  SouthItemNorthTransformerCommandDTO,
  SouthItemTransformerScope
} from '@oibus/shared/api/south-connector.model';
import { TransformerDTO } from '@oibus/shared/api/transformer.model';
import { SouthConnectorManifest } from '@oibus/shared/connector/south-manifest.model';

import { transformerName } from '../../../north/north-summary';
import {
  findDefaultTransformer,
  ItemRouting,
  resolveItemRouting,
  RoutingLevel
} from '../../../north/north-transformers/transformer-routing';
import { NorthConnectorService } from '../../../services/north-connector.service';
import { TransformerService } from '../../../services/transformer.service';
import { addAttributeToForm, addEnablingConditions } from '../../../shared/form/dynamic-form.builder';
import { OIBUS_FORM_MODE } from '../../../shared/form/oibus-form-mode.token';
import { OIBusObjectFormControlComponent } from '../../../shared/form/oibus-object-form-control/oibus-object-form-control.component';
import { getAssociatedInputType, isTransformerApplicable } from '../../../shared/utils/utils';
import { groupOf, loadNorthsWithTypes, RoutedSouthItem } from '../south-item-routes';

/** The scopes a transformer is attached at along with an item, the narrowest first: a narrower one takes over a wider one */
const SCOPES: Array<SouthItemTransformerScope> = ['item', 'group', 'south'];
const SCOPE_RANKS: Record<RoutingLevel, number> = { south: 0, group: 1, item: 2 };

/** Where the data of the item goes for one North */
export interface SentToRoute {
  north: NorthConnectorDTO;
  /** The data types the North accepts */
  acceptedTypes: Array<string>;
  /** The transformer of the North the item is routed to, `null` when its data is dropped */
  routing: ItemRouting | null;
  /** The transformer attached along with the item, saved with it */
  attachment: SouthItemNorthTransformerCommandDTO | null;
  /** The scopes a transformer can be attached at, to take over the routing: narrower than its own */
  scopes: Array<SouthItemTransformerScope>;
  /** The transformers that can be attached: they take the data of the item and give a type the North accepts */
  transformers: Array<TransformerDTO>;
}

type AttachmentForm = FormGroup<{
  scope: FormControl<SouthItemTransformerScope>;
  transformer: FormControl<TransformerDTO | null>;
  options: FormGroup;
}>;

/**
 * The Norths the data of a south item is sent to, one row each, and through which transformer: one attached to the item,
 * to its group, or to all the items of its south. A transformer can be attached along with the item, to send its data to
 * a North it does not reach, or through another transformer: it is saved with the item (see `attachments`). The options of
 * the transformers of a North, and the test of the item through them, are on the North.
 */
@Component({
  selector: 'oi-south-item-sent-to',
  templateUrl: './south-item-sent-to.component.html',
  styleUrl: './south-item-sent-to.component.scss',
  imports: [ReactiveFormsModule, TranslateDirective, TranslatePipe, OIBusObjectFormControlComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // the options of a transformer being attached are new ones, whether the item is new or edited
  viewProviders: [{ provide: OIBUS_FORM_MODE, useValue: () => 'create' }]
})
export class SouthItemSentToComponent {
  private readonly northConnectorService = inject(NorthConnectorService);
  private readonly transformerService = inject(TransformerService);
  private readonly translateService = inject(TranslateService);
  private readonly fb = inject(NonNullableFormBuilder);

  /** The south of the item ('create' while it is created) */
  readonly southId = input.required<string>();
  readonly item = input.required<RoutedSouthItem>();
  readonly manifest = input.required<SouthConnectorManifest>();
  /** The items of the south, to tell how many others a transformer of the group or of the south would send */
  readonly items = input<Array<SouthConnectorItemDTO | SouthConnectorItemCommandDTO>>([]);
  /** The transformers to attach along with the item when it is saved, one per North at most */
  readonly attachments = model<Array<SouthItemNorthTransformerCommandDTO>>([]);

  private readonly northsResource = rxResource({ stream: () => loadNorthsWithTypes(this.northConnectorService) });
  private readonly transformersResource = rxResource({
    stream: () => this.transformerService.list().pipe(catchError(() => of([])))
  });
  readonly loading = computed(() => this.northsResource.isLoading());

  readonly routes = computed<Array<SentToRoute>>(() => {
    const item = this.item();
    const dataType = getAssociatedInputType(this.manifest().id);
    const transformers = this.transformersResource.hasValue() ? this.transformersResource.value() : [];
    const hasGroup = !!(item.groupId || item.groupName);
    const norths = this.northsResource.hasValue() ? this.northsResource.value() : [];
    return norths.map(({ north, acceptedTypes }) => {
      const routing = resolveItemRouting(north.transformers, this.southId(), { id: item.id ?? '', groupId: item.groupId });
      return {
        north,
        acceptedTypes,
        routing,
        attachment: this.attachments().find(attachment => attachment.northId === north.id) ?? null,
        scopes: SCOPES.filter(scope => (!routing || SCOPE_RANKS[scope] > SCOPE_RANKS[routing.level]) && (scope !== 'group' || hasGroup)),
        transformers: transformers.filter(transformer => isTransformerApplicable(transformer, dataType, acceptedTypes))
      };
    });
  });

  /** The North a transformer is being attached to, until it is added or the attachment cancelled */
  readonly draftNorthId = signal<string | null>(null);
  readonly draftRoute = computed(() => this.routes().find(route => route.north.id === this.draftNorthId()) ?? null);
  /** The transformer suggested for the North a transformer is being attached to */
  readonly suggestedTransformer = computed(() => {
    const route = this.draftRoute();
    return route ? findDefaultTransformer(route.transformers, getAssociatedInputType(this.manifest().id), route.acceptedTypes) : null;
  });
  readonly draftForm: AttachmentForm = this.fb.group({
    scope: this.fb.control<SouthItemTransformerScope>('item'),
    transformer: this.fb.control<TransformerDTO | null>(null, Validators.required),
    options: this.fb.group({})
  });
  private readonly draftEvents = toSignal(this.draftForm.events);
  readonly draftTransformer = computed(() => {
    this.draftEvents();
    return this.draftForm.controls.transformer.value;
  });

  /**
   * How many other items of the south the transformer being attached to their group, or to the whole south, would also
   * send to the North: the ones it does not get yet. `null` for a transformer of the item alone.
   */
  readonly draftImpact = computed(() => {
    this.draftEvents();
    const route = this.draftRoute();
    const scope = this.draftForm.controls.scope.value;
    if (!route || scope === 'item') return null;
    const item = this.item();
    return this.items().filter(other => {
      if (item.id ? other.id === item.id : other.name === item.name) return false;
      const group = groupOf(other);
      if (scope === 'group' && !(item.groupId ? group.id === item.groupId : group.name === item.groupName)) return false;
      return !resolveItemRouting(route.north.transformers, this.southId(), { id: other.id ?? '', groupId: group.id });
    }).length;
  });

  constructor() {
    // the options of a transformer are those of its manifest
    this.draftForm.controls.transformer.valueChanges.pipe(takeUntilDestroyed()).subscribe(transformer => this.resetOptions(transformer));
  }

  /** Opens the form to attach a transformer to the North, or to change the one attached: the suggested one first */
  startAttachment(route: SentToRoute) {
    const attachment = route.attachment;
    this.draftNorthId.set(route.north.id);
    this.draftForm.reset({
      scope: attachment?.scope ?? route.scopes[0],
      transformer: attachment ? this.findTransformer(attachment.transformerId) : this.suggestedTransformer()
    });
    if (attachment) {
      this.draftForm.controls.options.patchValue(attachment.options);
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
    this.draftForm.setControl('options', options);
  }

  /** Adds the transformer being attached, replacing the one attached to the same North */
  addAttachment() {
    const northId = this.draftNorthId();
    const transformer = this.draftForm.controls.transformer.value;
    if (!northId || !transformer || this.draftForm.invalid) {
      this.draftForm.markAllAsTouched();
      return;
    }
    const attachment: SouthItemNorthTransformerCommandDTO = {
      northId,
      scope: this.draftForm.controls.scope.value,
      transformerId: transformer.id,
      options: this.draftForm.controls.options.getRawValue()
    };
    this.attachments.update(attachments => [...attachments.filter(element => element.northId !== northId), attachment]);
    this.draftNorthId.set(null);
  }

  cancelAttachment() {
    this.draftNorthId.set(null);
  }

  removeAttachment(route: SentToRoute) {
    this.attachments.update(attachments => attachments.filter(attachment => attachment.northId !== route.north.id));
  }

  findTransformer(transformerId: string): TransformerDTO | null {
    return (
      (this.transformersResource.hasValue() ? this.transformersResource.value() : []).find(
        transformer => transformer.id === transformerId
      ) ?? null
    );
  }

  transformerName(transformer: TransformerDTO): string {
    return transformerName(transformer, this.translateService);
  }

  /** A transformer to choose: its name, telling the suggested one */
  transformerOption(transformer: TransformerDTO): string {
    const name = this.transformerName(transformer);
    return transformer === this.suggestedTransformer()
      ? this.translateService.instant('south.items.sent-to.suggested', { transformer: name })
      : name;
  }

  /** The name of a transformer attached, or its id until the transformers are loaded */
  attachedTransformerName(transformerId: string): string {
    const transformer = this.findTransformer(transformerId);
    return transformer ? this.transformerName(transformer) : transformerId;
  }

  /** What a scope applies to, e.g. "its group (Line A)" */
  scopeLabel(scope: SouthItemTransformerScope): string {
    return this.translateService.instant(`south.items.norths.scope.${scope}`, { group: this.item().groupName ?? '' });
  }
}
