import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';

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
import { ItemRouting, resolveItemRouting, RoutingLevel, secretsSource } from '../../../north/north-transformers/transformer-routing';
import { NorthConnectorService } from '../../../services/north-connector.service';
import { TransformerService } from '../../../services/transformer.service';
import { ModalService } from '../../../shared/modal.service';
import { OIBusNorthTypeEnumPipe } from '../../../shared/oibus-north-type-enum.pipe';
import { getAssociatedInputType, isTransformerApplicable } from '../../../shared/utils/utils';
import { SentToTransformerModalComponent } from '../sent-to-transformer-modal/sent-to-transformer-modal.component';
import { loadNorthsWithTypes, RoutedSouthItem } from '../south-item-routes';
import { ItemTestTransformerChoice } from '../south-item-test/south-item-test.component';

/** The scopes a transformer is attached at along with an item, the narrowest first: a narrower one takes over a wider one */
const SCOPES: Array<SouthItemTransformerScope> = ['item', 'group', 'south'];
const SCOPE_RANKS: Record<RoutingLevel, number> = { south: 0, group: 1, item: 2 };

/**
 * Whether a transformer attached at a scope takes over the one the item is routed through: a narrower one does, and one
 * attached to the item replaces the one attached to it on the North (it is taken out of it when the item is saved)
 */
function takesOver(scope: SouthItemTransformerScope, level: RoutingLevel): boolean {
  return SCOPE_RANKS[scope] > SCOPE_RANKS[level] || (scope === 'item' && level === 'item');
}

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

/**
 * The Norths the data of a south item is sent to, one row each, and through which transformer: one attached to the item,
 * to its group, or to all the items of its south. A transformer can be attached along with the item, to send its data to
 * a North it does not reach, or through another transformer, chosen in a modal: it is saved with the item (see `attachments`). The options of
 * the transformers of a North, and the test of the item through them, are on the North.
 */
@Component({
  selector: 'oi-south-item-sent-to',
  templateUrl: './south-item-sent-to.component.html',
  styleUrl: './south-item-sent-to.component.scss',
  imports: [TranslateDirective, TranslatePipe, OIBusNorthTypeEnumPipe],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SouthItemSentToComponent {
  private readonly northConnectorService = inject(NorthConnectorService);
  private readonly transformerService = inject(TransformerService);
  private readonly translateService = inject(TranslateService);
  private readonly modalService = inject(ModalService);

  /** The south of the item ('create' while it is created) */
  readonly southId = input.required<string>();
  readonly item = input.required<RoutedSouthItem>();
  readonly manifest = input.required<SouthConnectorManifest>();
  /** The items of the south, to tell how many others a transformer of the group or of the south would send */
  readonly items = input<Array<SouthConnectorItemDTO | SouthConnectorItemCommandDTO>>([]);
  /** The transformers to attach along with the item when it is saved, one per North at most */
  readonly attachments = model<Array<SouthItemNorthTransformerCommandDTO>>([]);
  /** The North whose transformer the item is tested through, highlighted */
  readonly testedNorthId = input<string | null>(null);
  /** Only where the data of the item goes, without changing it (an item viewed) */
  readonly readonly = input(false);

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
        scopes: SCOPES.filter(scope => (!routing || takesOver(scope, routing.level)) && (scope !== 'group' || hasGroup)),
        transformers: transformers.filter(transformer => isTransformerApplicable(transformer, dataType, acceptedTypes))
      };
    });
  });

  /** The transformers to test the item through: the one it is sent with to each North, named after the North */
  readonly testTransformers = computed<Array<ItemTestTransformerChoice>>(() =>
    this.routes().flatMap(route => {
      const transformer = route.attachment
        ? this.findTransformer(route.attachment.transformerId)
        : (route.routing?.transformer.transformer ?? null);
      if (!transformer) return [];
      const options = route.attachment ? route.attachment.options : route.routing!.transformer.options;
      return [
        {
          key: route.north.id,
          label: this.translateService.instant('south.items.sent-to.test-through', {
            north: route.north.name,
            transformer: this.transformerName(transformer)
          }),
          transformer: {
            transformer,
            options,
            retrieveSecretsFromTransformer: route.attachment
              ? route.attachment.retrieveSecretsFromTransformer
              : secretsSource(route.routing!.transformer)
          }
        }
      ];
    })
  );

  /** Chooses the transformer to send the item through to the North, in a modal: attaches it along with the item */
  chooseTransformer(route: SentToRoute) {
    const modal = this.modalService.open(SentToTransformerModalComponent, { size: 'lg' });
    modal.componentInstance.prepare({
      route,
      item: this.item(),
      southId: this.southId(),
      items: this.items(),
      dataType: getAssociatedInputType(this.manifest().id)
    });
    modal.result.subscribe(attachment =>
      this.attachments.update(attachments => [...attachments.filter(element => element.northId !== attachment.northId), attachment])
    );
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
