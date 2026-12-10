import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';

import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';

import { NorthConnectorDTO } from '@oibus/shared/api/north-connector.model';
import { SouthConnectorCommandDTO, SouthItemTransformerScope } from '@oibus/shared/api/south-connector.model';
import { TransformerDTO } from '@oibus/shared/api/transformer.model';
import { SouthConnectorManifest } from '@oibus/shared/connector/south-manifest.model';

import { transformerName } from '../../../north/north-summary';
import { ItemRouting, resolveItemRouting } from '../../../north/north-transformers/transformer-routing';
import { NorthConnectorService } from '../../../services/north-connector.service';
import { OIBusSettingsSummaryComponent } from '../../../shared/form/oibus-settings-summary/oibus-settings-summary.component';
import { SettingSummary, summarizeSettings } from '../../../shared/form/oibus-settings-summary/settings-summary';
import { OIBusNorthTypeEnumPipe } from '../../../shared/oibus-north-type-enum.pipe';
import { loadNorthsWithTypes, RoutedSouthItem } from '../south-item-routes';
import SouthItemTestComponent, { ItemTestTransformer } from '../south-item-test/south-item-test.component';

/** Where the data of the item goes for one North */
export interface NorthRoute {
  north: NorthConnectorDTO;
  /** The transformer of the North the item is routed to, `null` when its data is dropped */
  routing: ItemRouting | null;
}

/**
 * Tests a south item raw, or through the transformer each North sends its data with: one attached to the item, to its
 * group, or to all the items of its south. The transformers are attached from the item modal, and their options changed
 * from the North.
 */
@Component({
  selector: 'oi-south-item-norths',
  templateUrl: './south-item-norths.component.html',
  styleUrls: ['./south-item-norths.component.scss', '../../../north/north-transformers/routing-rows.scss'],
  imports: [TranslateDirective, TranslatePipe, OIBusSettingsSummaryComponent, OIBusNorthTypeEnumPipe, SouthItemTestComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SouthItemNorthsComponent {
  private readonly northConnectorService = inject(NorthConnectorService);
  private readonly translateService = inject(TranslateService);

  /** The south of the item */
  readonly southId = input.required<string>();
  readonly item = input.required<RoutedSouthItem>();
  /** The connector of the item, to test it */
  readonly connectorCommand = input.required<Pick<SouthConnectorCommandDTO, 'type' | 'settings'>>();
  readonly manifest = input.required<SouthConnectorManifest>();

  private readonly northsResource = rxResource({ stream: () => loadNorthsWithTypes(this.northConnectorService) });
  readonly loading = computed(() => this.northsResource.isLoading());

  readonly routes = computed<Array<NorthRoute>>(() => {
    const item = this.item();
    const norths = this.northsResource.hasValue() ? this.northsResource.value() : [];
    return norths.map(({ north }) => ({
      north,
      routing: resolveItemRouting(north.transformers, this.southId(), { id: item.id ?? '', groupId: item.groupId })
    }));
  });

  /** The North the item is tested through: none at first, to test it raw */
  readonly selectedNorthId = signal<string | null>(null);
  readonly selectedRoute = computed(() => this.routes().find(route => route.north.id === this.selectedNorthId()) ?? null);

  /** What the item is tested with for the selected North: the transformer it is routed to */
  readonly testTransformer = computed<ItemTestTransformer | null>(() => {
    const routing = this.selectedRoute()?.routing;
    return routing ? { transformer: routing.transformer.transformer, options: routing.transformer.options } : null;
  });

  /** Selects a North, or none to test the item raw */
  selectNorth(northId: string | null) {
    this.selectedNorthId.set(northId);
  }

  summarizeOptions(transformer: TransformerDTO, options: Record<string, unknown>): Array<SettingSummary> {
    return summarizeSettings(transformer.manifest, options, { translateService: this.translateService, applyEnablingConditions: true });
  }

  transformerName(transformer: TransformerDTO): string {
    return transformerName(transformer, this.translateService);
  }

  /** What a scope applies to, e.g. "its group (Line A)" */
  scopeLabel(scope: SouthItemTransformerScope): string {
    return this.translateService.instant(`south.items.norths.scope.${scope}`, { group: this.item().groupName ?? '' });
  }
}
