import { DecimalPipe } from '@angular/common';
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  output,
  signal,
  viewChild
} from '@angular/core';
import { RouterLink } from '@angular/router';

import { NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';

import { NorthConnectorLightDTO } from '@oibus/shared/api/north-connector.model';
import { SouthConnectorListDTO } from '@oibus/shared/api/south-connector.model';
import { OIBusNorthType } from '@oibus/shared/connector/north-manifest.model';
import { OIBusSouthType } from '@oibus/shared/connector/south-manifest.model';
import { DataFlowLinkDTO, DataFlowTransformerDTO, HomeMetrics } from '@oibus/shared/internal/engine.model';

import { NorthEditorService } from '../../north/north-editor.service';
import { FileSizePipe } from '../../shared/file-size.pipe';
import { OIBusNorthTypeEnumPipe } from '../../shared/oibus-north-type-enum.pipe';
import { OIBusSouthTypeEnumPipe } from '../../shared/oibus-south-type-enum.pipe';
import { SouthEditorService } from '../../south/south-editor.service';
import { ConnectorFilter, matchesFilter, NO_CONNECTOR_FILTER } from '../connector-filter/connector-filter';

/** Where the data of a north comes from: a south, or the sources which are not connectors (the OIBus API, OIAnalytics) */
export type FlowSource = SouthSource | OtherSource;
export interface SouthSource {
  key: string;
  type: 'south';
  south: SouthConnectorListDTO;
}
export interface OtherSource {
  key: string;
  type: 'oibus-api' | 'oianalytics-setpoint';
}

/** The data of a source a north takes, through its transformers */
export interface FlowLink {
  key: string;
  sourceKey: string;
  northKey: string;
  /** The number of enabled items of the south the north takes, null for the other sources */
  itemCount: number | null;
  /** The names of the transformers of the north applying to the data of the source */
  transformerNames: Array<string>;
  /** No data goes through a link joining a disabled connector */
  inactive: boolean;
}

/** Where a link is drawn, in pixels from the top left corner of the flow */
export interface FlowLinkGeometry {
  key: string;
  path: string;
  /** Where its label starts: next to the source */
  labelX: number;
  labelY: number;
}

/** The vertical room a link takes on a source, so that the labels of its links never overlap */
const LINK_SPACING_REM = 1.75;
const NODE_MIN_HEIGHT_REM = 4.5;

/** The key of the node of a south, or of a north */
export const southKey = (southId: string) => `south:${southId}`;
export const northKey = (northId: string) => `north:${northId}`;
const sourceKeyOf = (link: DataFlowLinkDTO) => (link.sourceType === 'south' ? southKey(link.southId!) : link.sourceType);
/** The enabled connectors first, each group by name, in ascending order */
const enabledFirst = <T extends { name: string; enabled: boolean }>(connectors: Array<T>): Array<T> =>
  [...connectors].sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));

/**
 * The data flow of OIBus: the souths (and the other sources) on the left, the norths on the right, and a link from a source to
 * each north which takes its data through one of its transformers, with the number of items of the south it takes
 */
@Component({
  selector: 'oi-data-flow',
  imports: [
    TranslateDirective,
    TranslatePipe,
    RouterLink,
    NgbTooltip,
    DecimalPipe,
    FileSizePipe,
    OIBusSouthTypeEnumPipe,
    OIBusNorthTypeEnumPipe
  ],
  templateUrl: './data-flow.component.html',
  styleUrl: './data-flow.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class DataFlowComponent {
  private readonly translateService = inject(TranslateService);
  private readonly southEditor = inject(SouthEditorService);
  private readonly northEditor = inject(NorthEditorService);

  /** Every south, the disabled ones shown as such */
  readonly souths = input.required<Array<SouthConnectorListDTO>>();
  /** Every north, the disabled ones shown as such */
  readonly norths = input.required<Array<NorthConnectorLightDTO>>();
  readonly links = input.required<Array<DataFlowLinkDTO>>();
  readonly metrics = input<HomeMetrics | null>(null);
  /** The souths shown, the others hidden with their links */
  readonly southFilter = input<ConnectorFilter<OIBusSouthType>>(NO_CONNECTOR_FILTER);
  /** The norths shown, the others hidden with their links */
  readonly northFilter = input<ConnectorFilter<OIBusNorthType>>(NO_CONNECTOR_FILTER);
  /** The nodes of the connectors being started or stopped (see southKey() and northKey()) */
  readonly pendingToggles = input<ReadonlySet<string>>(new Set());
  /** The start/stop button of a connector clicked: to start it when disabled, to stop it otherwise */
  readonly toggleSouth = output<SouthConnectorListDTO>();
  readonly toggleNorth = output<NorthConnectorLightDTO>();

  private readonly flow = viewChild.required<ElementRef<HTMLElement>>('flow');

  /** The node hovered or focused: its links stand out, the others fade */
  readonly highlighted = signal<string | null>(null);
  readonly geometry = signal<Array<FlowLinkGeometry>>([], {
    equal: (a, b) => a.length === b.length && a.every((geometry, i) => JSON.stringify(geometry) === JSON.stringify(b[i]))
  });

  /** The links between all the connectors, the ones joining a disabled connector inactive, whether the connectors are shown or not */
  private readonly allLinks = computed<Array<FlowLink>>(() => {
    const southsById = new Map(this.souths().map(south => [south.id, south]));
    const northsById = new Map(this.norths().map(north => [north.id, north]));
    return this.links()
      .filter(link => northsById.has(link.northId) && (link.sourceType !== 'south' || southsById.has(link.southId!)))
      .map(link => ({
        key: `${sourceKeyOf(link)}>${link.northId}`,
        sourceKey: sourceKeyOf(link),
        northKey: northKey(link.northId),
        itemCount: link.itemCount,
        transformerNames: link.transformers.map(transformer => this.transformerName(transformer)),
        inactive: !northsById.get(link.northId)!.enabled || (link.sourceType === 'south' && !southsById.get(link.southId!)!.enabled)
      }));
  });

  /**
   * The souths shown, then the sources which are not connectors, only when a north takes their data; the filter of the souths
   * does not apply to them
   */
  readonly sources = computed<Array<FlowSource>>(() => {
    const southFilter = this.southFilter();
    const linkedSources = new Set(this.allLinks().map(link => link.sourceKey));
    return [
      ...enabledFirst(this.souths().filter(south => matchesFilter(south, southFilter))).map(south => ({
        key: southKey(south.id),
        type: 'south' as const,
        south
      })),
      ...(['oibus-api', 'oianalytics-setpoint'] as const).filter(type => linkedSources.has(type)).map(type => ({ key: type, type }))
    ];
  });

  readonly southSources = computed(() => this.sources().filter((source): source is SouthSource => source.type === 'south'));
  /** Shown apart from the souths */
  readonly otherSources = computed(() => this.sources().filter((source): source is OtherSource => source.type !== 'south'));

  readonly northNodes = computed(() =>
    enabledFirst(this.norths().filter(north => matchesFilter(north, this.northFilter()))).map(north => ({ key: northKey(north.id), north }))
  );

  /** The links between the nodes shown */
  readonly flowLinks = computed<Array<FlowLink>>(() => {
    const shown = new Set([...this.sources().map(source => source.key), ...this.northNodes().map(node => node.key)]);
    return this.allLinks().filter(link => shown.has(link.sourceKey) && shown.has(link.northKey));
  });

  /** True when every connector of a side is hidden by its filter */
  readonly allSouthsHidden = computed(() => this.souths().length > 0 && this.southSources().length === 0);
  readonly allNorthsHidden = computed(() => this.norths().length > 0 && this.northNodes().length === 0);

  /** The links of each source, to give it room for their labels */
  readonly linkCounts = computed(() => {
    const counts = new Map<string, number>();
    for (const link of this.flowLinks()) {
      counts.set(link.sourceKey, (counts.get(link.sourceKey) ?? 0) + 1);
      counts.set(link.northKey, (counts.get(link.northKey) ?? 0) + 1);
    }
    return counts;
  });

  /**
   * The nodes data goes through, to tell the enabled connectors whose data goes nowhere, or which take none; the links of the
   * connectors hidden by the filters count
   */
  private readonly activeNodes = computed(
    () => new Set(this.allLinks().flatMap(link => (link.inactive ? [] : [link.sourceKey, link.northKey])))
  );

  /** Opens the editor on a new south connector: once saved, it is shown on its page */
  createSouth() {
    this.southEditor.open().subscribe();
  }

  /** Opens the editor on a new north connector: once saved, it is shown on its page */
  createNorth() {
    this.northEditor.open().subscribe();
  }

  constructor() {
    // The links join the nodes where the browser lays them out: they are drawn again once the nodes are rendered, when their
    // content changes (the metrics), and when the flow is resized
    afterRenderEffect(() => {
      this.flowLinks();
      this.metrics();
      this.measure();
    });
    const resizeObserver = new ResizeObserver(() => this.measure());
    afterRenderEffect(() => resizeObserver.observe(this.flow().nativeElement));
    inject(DestroyRef).onDestroy(() => resizeObserver.disconnect());
  }

  /**
   * The height of a source, for the labels of its links to stay apart; the links of a disabled source have no label, and a
   * north has none to make room for
   */
  sourceMinHeight(key: string, enabled = true): number {
    if (!enabled) return NODE_MIN_HEIGHT_REM;
    return Math.max(NODE_MIN_HEIGHT_REM, (this.linkCounts().get(key) ?? 0) * LINK_SPACING_REM + 0.75);
  }

  isActive(key: string): boolean {
    return this.activeNodes().has(key);
  }

  /** Whether a node fades, as another node is highlighted and no link joins them */
  isNodeDimmed(key: string): boolean {
    const highlighted = this.highlighted();
    if (!highlighted || highlighted === key) return false;
    return !this.flowLinks().some(
      link => (link.sourceKey === highlighted && link.northKey === key) || (link.northKey === highlighted && link.sourceKey === key)
    );
  }

  /** Whether a link fades, as a node it does not join is highlighted */
  isLinkDimmed(key: string): boolean {
    const highlighted = this.highlighted();
    const link = this.flowLinks().find(other => other.key === key);
    return !!highlighted && !!link && link.sourceKey !== highlighted && link.northKey !== highlighted;
  }

  linkOf(key: string): FlowLink | undefined {
    return this.flowLinks().find(link => link.key === key);
  }

  private transformerName(transformer: DataFlowTransformerDTO): string {
    return transformer.type === 'standard'
      ? this.translateService.instant('configuration.oibus.manifest.transformers.standard.' + transformer.functionName)
      : transformer.name;
  }

  /**
   * Draw each link from the right side of its source to the left side of its north. The links of a node leave it (or reach it)
   * one under the other, in the order of the nodes at their other end, so that they cross as little as possible
   */
  private measure() {
    const flow = this.flow().nativeElement;
    const origin = flow.getBoundingClientRect();
    const rectOf = (key: string) => flow.querySelector(`[data-node="${CSS.escape(key)}"]`)?.getBoundingClientRect();
    const sourceOrder = new Map(this.sources().map((source, i) => [source.key, i]));
    const northOrder = new Map(this.northNodes().map((node, i) => [node.key, i]));
    const links = this.flowLinks();
    const portOf = (link: FlowLink, side: 'source' | 'north') => {
      const siblings =
        side === 'source'
          ? links
              .filter(other => other.sourceKey === link.sourceKey)
              .sort((a, b) => northOrder.get(a.northKey)! - northOrder.get(b.northKey)!)
          : links
              .filter(other => other.northKey === link.northKey)
              .sort((a, b) => sourceOrder.get(a.sourceKey)! - sourceOrder.get(b.sourceKey)!);
      return { index: siblings.indexOf(link), count: siblings.length };
    };
    const geometry: Array<FlowLinkGeometry> = [];
    for (const link of links) {
      const source = rectOf(link.sourceKey);
      const north = rectOf(link.northKey);
      if (!source || !north) continue;
      const sourcePort = portOf(link, 'source');
      const northPort = portOf(link, 'north');
      const x1 = source.right - origin.left;
      const y1 = source.top - origin.top + (source.height * (sourcePort.index + 1)) / (sourcePort.count + 1);
      const x2 = north.left - origin.left;
      const y2 = north.top - origin.top + (north.height * (northPort.index + 1)) / (northPort.count + 1);
      const curve = (x2 - x1) / 2;
      geometry.push({
        key: link.key,
        path: `M ${x1} ${y1} C ${x1 + curve} ${y1}, ${x2 - curve} ${y2}, ${x2} ${y2}`,
        labelX: x1,
        labelY: y1
      });
    }
    this.geometry.set(geometry);
  }
}
