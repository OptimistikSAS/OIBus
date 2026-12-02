import { computed, Signal } from '@angular/core';

import { OIBUS_NORTH_TYPES } from '@oibus/shared/connector/north-manifest.model';
import { OIBUS_SOUTH_TYPES } from '@oibus/shared/connector/south-manifest.model';

import { listParam, optionalParam, QueryParam, textParam, UrlState } from '../../shared/url-state';

/** The status a filter of the data flow keeps: the enabled connectors, or the disabled ones */
export const CONNECTOR_FILTER_STATUSES = ['enabled', 'disabled'] as const;
export type ConnectorFilterStatus = (typeof CONNECTOR_FILTER_STATUSES)[number];

/** Which connectors of a side of the data flow are shown: the ones matching the name, of one of the types and of the status */
export interface ConnectorFilter<T extends string> {
  /** A part of their name, whatever the case; empty for any name */
  name: string;
  /** Empty for any type */
  types: Array<T>;
  /** Null for any status */
  status: ConnectorFilterStatus | null;
}

export const NO_CONNECTOR_FILTER: ConnectorFilter<never> = { name: '', types: [], status: null };

/** The filter of a side of the data flow, kept in the URL of the home page */
export interface ConnectorFilterParams<T extends string> {
  name: QueryParam<string>;
  types: QueryParam<Array<T>>;
  status: QueryParam<ConnectorFilterStatus | null>;
}

function connectorFilterParams<T extends string>(side: 'south' | 'north', types: ReadonlyArray<T>): ConnectorFilterParams<T> {
  return {
    name: textParam(`${side}Name`),
    types: listParam(`${side}Type`, types),
    status: optionalParam(`${side}Status`, CONNECTOR_FILTER_STATUSES)
  };
}

export const SOUTH_FILTER_PARAMS = connectorFilterParams('south', OIBUS_SOUTH_TYPES);
export const NORTH_FILTER_PARAMS = connectorFilterParams('north', OIBUS_NORTH_TYPES);

/** The filter kept in the URL, updated when the URL changes */
export function connectorFilterOf<T extends string>(
  urlState: UrlState,
  params: () => ConnectorFilterParams<T>
): Signal<ConnectorFilter<T>> {
  return computed(() => {
    const { name, types, status } = params();
    return { name: urlState.value(name), types: urlState.value(types), status: urlState.value(status) };
  });
}

/** True when the filter hides connectors */
export function isFiltering(filter: ConnectorFilter<string>): boolean {
  return !!filter.name.trim() || filter.types.length > 0 || filter.status !== null;
}

export function matchesFilter<T extends string>(connector: { name: string; type: T; enabled: boolean }, filter: ConnectorFilter<T>) {
  const name = filter.name.trim().toLowerCase();
  return (
    (!name || connector.name.toLowerCase().includes(name)) &&
    (filter.types.length === 0 || filter.types.includes(connector.type)) &&
    (filter.status === null || connector.enabled === (filter.status === 'enabled'))
  );
}
