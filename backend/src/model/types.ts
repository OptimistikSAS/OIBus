import type { SouthExploreErrorKind } from '../../shared/model/domain/south-connector.model';

export type Instant = string;

export interface BaseEntity {
  id: string;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export type BaseFolders = Record<'archive' | 'error' | 'cache', string>;

export class NotFoundError extends Error {}
export class OIBusValidationError extends Error {}
export class OIBusTestingError extends Error {}

/** OIAnalytics answered a request with an error status */
export class OIAnalyticsResponseError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, body: string) {
    super(`${statusCode} - ${body}`);
    this.statusCode = statusCode;
  }
}

/** A data source could not be explored, with why when it can be told (see `exploreErrorKind()`) */
export class OIBusExploreError extends OIBusTestingError {
  readonly kind: SouthExploreErrorKind | null;

  constructor(message: string, kind: SouthExploreErrorKind | null) {
    super(message);
    this.kind = kind;
  }
}
