import { PercentPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';

import { TranslateDirective } from '@ngx-translate/core';
import { catchError, finalize, Observable, of, switchMap, tap } from 'rxjs';

import { NorthConnectorLightDTO } from '@oibus/shared/api/north-connector.model';
import { SouthConnectorListDTO } from '@oibus/shared/api/south-connector.model';
import { DataFlowLinkDTO } from '@oibus/shared/internal/engine.model';

import { NorthEditorService } from '../north/north-editor.service';
import { EngineService } from '../services/engine.service';
import { NorthConnectorService } from '../services/north-connector.service';
import { SouthConnectorService } from '../services/south-connector.service';
import { DurationPipe } from '../shared/duration.pipe';
import { FileSizePipe } from '../shared/file-size.pipe';
import { NotificationService } from '../shared/notification.service';
import { pollMetrics } from '../shared/polling';
import { UrlState } from '../shared/url-state';
import { SouthEditorService } from '../south/south-editor.service';
import { connectorFilterOf, NORTH_FILTER_PARAMS, SOUTH_FILTER_PARAMS } from './connector-filter/connector-filter';
import { ConnectorFilterComponent } from './connector-filter/connector-filter.component';
import { DataFlowComponent, northKey, southKey } from './data-flow/data-flow.component';
import { HomeAttentionComponent } from './home-attention/home-attention.component';
import { HomeHistoryQueriesComponent } from './home-history-queries/home-history-queries.component';

@Component({
  selector: 'oi-home',
  imports: [
    TranslateDirective,
    RouterLink,
    PercentPipe,
    FileSizePipe,
    DurationPipe,
    DataFlowComponent,
    HomeAttentionComponent,
    ConnectorFilterComponent,
    HomeHistoryQueriesComponent
  ],
  templateUrl: './home.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './home.component.scss',
  providers: [UrlState]
})
export class HomeComponent {
  private readonly engineService = inject(EngineService);
  private readonly urlState = inject(UrlState);

  private readonly southConnectorService = inject(SouthConnectorService);
  private readonly northConnectorService = inject(NorthConnectorService);
  private readonly notificationService = inject(NotificationService);
  private readonly southEditor = inject(SouthEditorService);
  private readonly northEditor = inject(NorthEditorService);
  private readonly southsResource = rxResource({ stream: () => this.southConnectorService.list() });
  private readonly northsResource = rxResource({ stream: () => this.northConnectorService.list() });
  /** Every connector, the disabled ones shown as such; null until loaded */
  readonly souths = computed(() => (this.southsResource.hasValue() ? this.southsResource.value() : null));
  readonly norths = computed(() => (this.northsResource.hasValue() ? this.northsResource.value() : null));
  readonly SOUTH_FILTER_PARAMS = SOUTH_FILTER_PARAMS;
  readonly NORTH_FILTER_PARAMS = NORTH_FILTER_PARAMS;
  /** Opens the editor on a new south connector: once saved, it is shown on its page */
  createSouth() {
    this.southEditor.open().subscribe();
  }

  /** Opens the editor on a new north connector: once saved, it is shown on its page */
  createNorth() {
    this.northEditor.open().subscribe();
  }

  /** No connector yet: the page invites to create the first ones */
  readonly empty = computed(() => this.souths()?.length === 0 && this.norths()?.length === 0);
  /** Which north takes the data of which source, through its transformers */
  readonly dataFlow = toSignal(this.engineService.getDataFlow().pipe(catchError(() => of([]))), {
    initialValue: [] as Array<DataFlowLinkDTO>
  });
  /** The connectors of each side shown in the data flow, kept in the URL */
  readonly southFilter = connectorFilterOf(this.urlState, () => SOUTH_FILTER_PARAMS);
  readonly northFilter = connectorFilterOf(this.urlState, () => NORTH_FILTER_PARAMS);
  readonly homeMetrics = toSignal(
    pollMetrics(() => this.engineService.getHomeMetrics()),
    { initialValue: null }
  );

  /** The nodes of the data flow whose connector is being started or stopped, until the connectors are loaded again */
  readonly pendingToggles = signal<ReadonlySet<string>>(new Set());

  toggleSouth(south: SouthConnectorListDTO) {
    const start = !south.enabled;
    this.toggle(
      southKey(south.id),
      start ? this.southConnectorService.start(south.id) : this.southConnectorService.stop(south.id),
      start ? 'south.started' : 'south.stopped',
      south.name,
      () => this.southConnectorService.list()
    ).subscribe(souths => this.southsResource.set(souths));
  }

  toggleNorth(north: NorthConnectorLightDTO) {
    const start = !north.enabled;
    this.toggle(
      northKey(north.id),
      start ? this.northConnectorService.start(north.id) : this.northConnectorService.stop(north.id),
      start ? 'north.started' : 'north.stopped',
      north.name,
      () => this.northConnectorService.list()
    ).subscribe(norths => this.northsResource.set(norths));
  }

  /**
   * Starts or stops a connector, then loads its side again, so that it is shown enabled or disabled with its links. The
   * connectors shown are only replaced once loaded: they stay shown if loading them fails, and the button of the connector
   * waits for them, not to be clicked again for the same action in the meantime.
   */
  private toggle<T>(key: string, request: Observable<void>, messageKey: string, name: string, list: () => Observable<T>): Observable<T> {
    this.pendingToggles.update(keys => new Set(keys).add(key));
    return request.pipe(
      tap(() => this.notificationService.success(messageKey, { name })),
      switchMap(() => list()),
      finalize(() =>
        this.pendingToggles.update(keys => {
          const remaining = new Set(keys);
          remaining.delete(key);
          return remaining;
        })
      )
    );
  }
}
