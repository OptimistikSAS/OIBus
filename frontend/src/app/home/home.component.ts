import { PercentPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';

import { TranslateDirective } from '@ngx-translate/core';
import { catchError, of } from 'rxjs';

import { DataFlowLinkDTO } from '@oibus/shared/api/engine.model';

import { EngineService } from '../services/engine.service';
import { NorthConnectorService } from '../services/north-connector.service';
import { SouthConnectorService } from '../services/south-connector.service';
import { DurationPipe } from '../shared/duration.pipe';
import { FileSizePipe } from '../shared/file-size.pipe';
import { pollMetrics } from '../shared/polling';
import { DataFlowComponent } from './data-flow/data-flow.component';
import { HomeAttentionComponent } from './home-attention/home-attention.component';

@Component({
  selector: 'oib-home',
  imports: [TranslateDirective, RouterLink, PercentPipe, FileSizePipe, DurationPipe, DataFlowComponent, HomeAttentionComponent],
  templateUrl: './home.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './home.component.scss'
})
export class HomeComponent {
  private readonly engineService = inject(EngineService);

  /** Every connector, the disabled ones shown as such; null until loaded */
  readonly souths = toSignal(inject(SouthConnectorService).list(), { initialValue: null });
  readonly norths = toSignal(inject(NorthConnectorService).list(), { initialValue: null });
  /** No connector yet: the page invites to create the first ones */
  readonly empty = computed(() => this.souths()?.length === 0 && this.norths()?.length === 0);
  /** Which north takes the data of which source, through its transformers */
  readonly dataFlow = toSignal(this.engineService.getDataFlow().pipe(catchError(() => of([]))), {
    initialValue: [] as Array<DataFlowLinkDTO>
  });
  readonly homeMetrics = toSignal(
    pollMetrics(() => this.engineService.getHomeMetrics()),
    { initialValue: null }
  );
}
