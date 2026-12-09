import { HttpClient, HttpContext, HttpStatusCode } from '@angular/common/http';
import { inject, Service } from '@angular/core';

import { map, Observable, tap } from 'rxjs';

import {
  HistoryQueryCommandDTO,
  HistoryQueryDTO,
  HistoryQueryItemCommandDTO,
  HistoryQueryItemDTO,
  HistoryQueryLightDTO
} from '@oibus/shared/api/history-query.model';
import { SouthConnectorItemCommandDTO, SouthConnectorItemTestResult } from '@oibus/shared/api/south-connector.model';
import { HistoryTransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';
import { Page } from '@oibus/shared/common/types';
import { OIBusNorthType } from '@oibus/shared/connector/north-manifest.model';
import { NorthSettings } from '@oibus/shared/connector/north-settings.model';
import { OIBusSouthType } from '@oibus/shared/connector/south-manifest.model';
import { SouthItemSettings, SouthSettings } from '@oibus/shared/connector/south-settings.model';
import {
  CacheContentUpdateCommand,
  CacheSearchParam,
  CacheSearchResult,
  DataFolderType,
  FileCacheContent,
  HistoryQueryMetrics,
  OIBusConnectionTestResult
} from '@oibus/shared/domain/engine.model';
import { HistoryQueryItemSearchParam } from '@oibus/shared/domain/history-query.model';
import { PresentedServerIdentity } from '@oibus/shared/domain/server-identity.model';
import { SouthConnectorItemTestingSettings } from '@oibus/shared/domain/south-connector.model';
import { ServerTrustStateDTO } from '@oibus/shared/internal/server-identity.model';
import { SouthExploreBrowseResult, SouthExploreStartResult } from '@oibus/shared/internal/south-connector.model';

import { ignoreErrorUnlessStatusIs, SHOULD_IGNORE_ERROR_PREDICATE } from '../shared/error-interceptor.service';
import { FormServerTrustService } from '../shared/server-trust/form-server-trust.service';
import { CertificateService } from './certificate.service';
import { DownloadService } from './download.service';

/**
 * Service used to interact with the backend for CRUD operations on History queries
 */
@Service()
export class HistoryQueryService {
  private readonly http = inject(HttpClient);
  private readonly certificateService = inject(CertificateService);
  private readonly formServerTrust = inject(FormServerTrustService);
  private readonly downloadService = inject(DownloadService);

  /**
   * Get History queries
   */
  list(): Observable<Array<HistoryQueryLightDTO>> {
    return this.http.get<Array<HistoryQueryLightDTO>>(`/api/history`);
  }

  /**
   * Get one History query
   * @param historyId - the ID of the History query
   */
  findById(historyId: string): Observable<HistoryQueryDTO> {
    return this.http.get<HistoryQueryDTO>(`/api/history/${historyId}`);
  }

  /**
   * Create a new History query
   * @param command - the new History query
   * @param retrieveSecretsFromSouth - The source south (used to encrypt password in the backend)
   * @param retrieveSecretsFromNorth - The source north (used to encrypt password in the backend)
   * @param retrieveSecretsFromHistory - The ID of the duplicated History Query used to retrieved secrets in the backend
   */
  create(
    command: HistoryQueryCommandDTO,
    retrieveSecretsFromSouth: string | null,
    retrieveSecretsFromNorth: string | null,
    retrieveSecretsFromHistory: string | null
  ): Observable<HistoryQueryDTO> {
    const params: Record<string, string | Array<string>> = {};
    if (retrieveSecretsFromHistory) {
      params['duplicate'] = retrieveSecretsFromHistory;
    }
    if (retrieveSecretsFromSouth) {
      params['fromSouth'] = retrieveSecretsFromSouth;
    }
    if (retrieveSecretsFromNorth) {
      params['fromNorth'] = retrieveSecretsFromNorth;
    }
    return this.http
      .post<HistoryQueryDTO>(`/api/history`, command, { params })
      .pipe(tap(() => this.refreshCertificatesWhenTrusting(command)));
  }

  /**
   * Update the selected History query
   * @param historyId - the ID of the History query
   * @param command - the new values of the selected History query
   * @param resetCache - The user wants to reset the history cache to restart from scratch
   */
  update(historyId: string, command: HistoryQueryCommandDTO, resetCache: boolean) {
    const params: Record<string, string | Array<string>> = {};
    if (resetCache) {
      params['resetCache'] = resetCache.toString();
    }
    return this.http
      .put<void>(`/api/history/${historyId}`, command, { params })
      .pipe(tap(() => this.refreshCertificatesWhenTrusting(command)));
  }

  /**
   * Delete the selected History query
   * @param historyId - the ID of the History query to delete
   */
  delete(historyId: string) {
    return this.http.delete<void>(`/api/history/${historyId}`);
  }

  start(historyId: string): Observable<void> {
    return this.http.post<void>(`/api/history/${historyId}/start`, null);
  }

  pause(historyId: string): Observable<void> {
    return this.http.post<void>(`/api/history/${historyId}/pause`, null);
  }

  /**
   * Get the current metrics of the selected history query. Polled in the background, so only an expired session is notified
   * @param historyId - the ID of the history query
   */
  getMetrics(historyId: string): Observable<HistoryQueryMetrics> {
    return this.http.get<HistoryQueryMetrics>(`/api/history/${historyId}/metrics`, {
      context: ignoreErrorUnlessStatusIs(HttpStatusCode.Unauthorized)
    });
  }

  testNorthConnection(
    historyId: string,
    settings: NorthSettings,
    northType: OIBusNorthType,
    fromNorth: string | null = null
  ): Observable<OIBusConnectionTestResult> {
    return this.http.post<OIBusConnectionTestResult>(`/internal/api/history/${historyId}/test/north`, settings, {
      // the identity of a server not trusted is shown, for the user to review and trust it
      params: this.formServerTrust.withTrustedFingerprint('history-north', {
        ...(fromNorth ? { fromNorth } : {}),
        northType,
        withServerIdentity: 'true'
      }),
      // the test connection modal already displays the error inline, so skip the global error notification
      context: new HttpContext().set(SHOULD_IGNORE_ERROR_PREDICATE, error => error.status !== HttpStatusCode.Unauthorized)
    });
  }

  testSouthConnection(
    historyId: string,
    settings: SouthSettings,
    southType: OIBusSouthType,
    fromSouth: string | null = null
  ): Observable<OIBusConnectionTestResult> {
    return this.http.post<OIBusConnectionTestResult>(`/internal/api/history/${historyId}/test/south`, settings, {
      // the identity of a server not trusted is shown, for the user to review and trust it
      params: this.formServerTrust.withTrustedFingerprint('history-south', {
        ...(fromSouth ? { fromSouth } : {}),
        southType,
        withServerIdentity: 'true'
      }),
      // the test connection modal already displays the error inline, so skip the global error notification
      context: new HttpContext().set(SHOULD_IGNORE_ERROR_PREDICATE, error => error.status !== HttpStatusCode.Unauthorized)
    });
  }

  /**
   * The identity the server of a side of the history query presents with these settings, and how it compares with the
   * identity trusted (by the history query, or in its form), without connecting further: null when it is not checked
   */
  retrieveServerIdentity(
    historyId: string,
    side: 'south' | 'north',
    settings: SouthSettings | NorthSettings,
    connectorType: OIBusSouthType | OIBusNorthType,
    fromConnector: string | null = null
  ): Observable<PresentedServerIdentity | null> {
    const params: Record<string, string> =
      side === 'south'
        ? { southType: connectorType, ...(fromConnector ? { fromSouth: fromConnector } : {}) }
        : { northType: connectorType, ...(fromConnector ? { fromNorth: fromConnector } : {}) };
    return this.http.post<PresentedServerIdentity | null>(`/internal/api/history/${historyId}/test/${side}/server-identity`, settings, {
      params: this.formServerTrust.withTrustedFingerprint(`history-${side}`, params),
      // a server which cannot be reached does not prevent saving or starting the history query
      context: new HttpContext().set(SHOULD_IGNORE_ERROR_PREDICATE, error => error.status !== HttpStatusCode.Unauthorized)
    });
  }

  /**
   * The trust of a side of the history query in the identity of its server, with the identity it refused. Polled in the
   * background, so only an expired session is notified
   */
  getServerTrust(historyId: string, side: 'south' | 'north'): Observable<ServerTrustStateDTO> {
    return this.http.get<ServerTrustStateDTO>(`/internal/api/history/${historyId}/server-trust/${side}`, {
      context: ignoreErrorUnlessStatusIs(HttpStatusCode.Unauthorized)
    });
  }

  /** Trust the identity the server of a side of the history query presents (with this fingerprint) */
  trustServerIdentity(historyId: string, side: 'south' | 'north', fingerprint: string): Observable<void> {
    return this.http
      .post<void>(`/internal/api/history/${historyId}/server-trust/${side}`, { fingerprint })
      .pipe(tap(() => this.certificateService.refreshList()));
  }

  /** The certificates or host keys of the identities trusted in the form are added to the store with the history query */
  private refreshCertificatesWhenTrusting(command: HistoryQueryCommandDTO) {
    if (command.southServerTrust?.identity || command.northServerTrust?.identity) {
      this.certificateService.refreshList();
    }
  }

  /**
   * Start an interactive explore session for a history query's south connector and return the
   * root-level entries
   */
  startExplore(
    historyId: string,
    settings: SouthSettings,
    southType: OIBusSouthType,
    fromSouth: string | null = null
  ): Observable<SouthExploreStartResult> {
    return this.http.post<SouthExploreStartResult>(`/internal/api/history/${historyId}/explore`, settings, {
      params: this.formServerTrust.withTrustedFingerprint('history-south', fromSouth ? { fromSouth, southType } : { southType })
    });
  }

  /**
   * Discovers what a scope holds (e.g. the nodes checked in the Explore modal) against the south settings of a history query,
   * and maps every record to a new item. Nothing is saved.
   */
  discoverItems(
    historyId: string,
    southType: OIBusSouthType,
    southSettings: SouthSettings,
    discoveryScope: Record<string, unknown>,
    itemFieldMapping: Record<string, string>,
    fromSouth: string | null = null
  ): Observable<Array<SouthConnectorItemCommandDTO>> {
    return this.http.post<Array<SouthConnectorItemCommandDTO>>(
      `/internal/api/history/${historyId}/test/discovered-items`,
      { southSettings, discoveryScope, itemFieldMapping },
      { params: this.formServerTrust.withTrustedFingerprint('history-south', fromSouth ? { fromSouth, southType } : { southType }) }
    );
  }

  /**
   * Browse (expand) an entry within an explore session
   */
  browseExplore(historyId: string, sessionId: string, parentId: string | null): Observable<SouthExploreBrowseResult> {
    return this.http.put<SouthExploreBrowseResult>(`/internal/api/history/${historyId}/explore/${sessionId}`, { parentId });
  }

  /**
   * Close an explore session
   */
  closeExplore(historyId: string, sessionId: string): Observable<void> {
    return this.http.delete<void>(`/internal/api/history/${historyId}/explore/${sessionId}`);
  }

  testItem(
    historyId: string,
    fromSouth: string | null,
    southType: OIBusSouthType,
    itemName: string,
    southSettings: SouthSettings,
    itemSettings: SouthItemSettings,
    testingSettings: SouthConnectorItemTestingSettings
  ): Observable<SouthConnectorItemTestResult> {
    return this.http.post<SouthConnectorItemTestResult>(
      `/internal/api/history/${historyId}/test/items`,
      {
        southSettings,
        itemSettings,
        testingSettings
      },
      {
        params: this.formServerTrust.withTrustedFingerprint(
          'history-south',
          fromSouth ? { fromSouth, southType, itemName } : { southType, itemName }
        ),
        // the test panel already displays the error inline, so skip the global error notification
        context: new HttpContext().set(SHOULD_IGNORE_ERROR_PREDICATE, error => error.status !== HttpStatusCode.Unauthorized)
      }
    );
  }

  /**
   * Retrieve the South items from search params
   * @param historyId - the ID of the South connector
   * @param searchParams - The search params
   */
  searchItems(historyId: string, searchParams: HistoryQueryItemSearchParam): Observable<Page<HistoryQueryItemDTO>> {
    const params: Record<string, string | Array<string>> = {
      page: `${searchParams.page || 0}`
    };
    if (searchParams.name) {
      params['name'] = searchParams.name;
    }
    return this.http.get<Page<HistoryQueryItemDTO>>(`/api/history/${historyId}/items/search`, { params });
  }

  /**
   * Get a History query item
   * @param historyId - the ID of the History query
   * @param itemId - the ID of the History query item
   */
  getItem(historyId: string, itemId: string): Observable<HistoryQueryItemDTO> {
    return this.http.get<HistoryQueryItemDTO>(`/api/history/${historyId}/items/${itemId}`);
  }

  /**
   * Create a new History query item
   * @param historyId - the ID of the History query
   * @param command - The values of the History query item to create
   */
  createItem(historyId: string, command: HistoryQueryItemCommandDTO): Observable<HistoryQueryItemDTO> {
    return this.http.post<HistoryQueryItemDTO>(`/api/history/${historyId}/items`, command);
  }

  /**
   * Update the selected History query item
   * @param historyId - the ID of the History query
   * @param itemId - the ID of the History query item
   * @param command - the new values of the selected History query item
   */
  updateItem(historyId: string, itemId: string, command: HistoryQueryItemCommandDTO) {
    return this.http.put<void>(`/api/history/${historyId}/items/${itemId}`, command);
  }

  /**
   * Enable an item in the History query
   * @param historyId - the ID of the History query
   * @param itemId - the ID of the History query item to enable
   */
  enableItem(historyId: string, itemId: string) {
    return this.http.post<void>(`/api/history/${historyId}/items/${itemId}/enable`, null);
  }

  /**
   * Disable an item in the History query
   * @param historyId - the ID of the History query
   * @param itemId - the ID of the History query item to disable
   */
  disableItem(historyId: string, itemId: string) {
    return this.http.post<void>(`/api/history/${historyId}/items/${itemId}/disable`, null);
  }

  /**
   * Delete the selected History query item
   * @param historyId - the ID of the History query
   * @param itemId - the ID of the History query item to delete
   */
  deleteItem(historyId: string, itemId: string) {
    return this.http.delete<void>(`/api/history/${historyId}/items/${itemId}`);
  }

  /**
   * Enable multiple History query items
   * @param historyId - the ID of the History query
   * @param itemIds - array of item IDs to enable
   */
  enableItems(historyId: string, itemIds: Array<string>) {
    return this.http.post<void>(`/api/history/${historyId}/items/enable`, { itemIds });
  }

  /**
   * Disable multiple History query items
   * @param historyId - the ID of the History query
   * @param itemIds - array of item IDs to disable
   */
  disableItems(historyId: string, itemIds: Array<string>) {
    return this.http.post<void>(`/api/history/${historyId}/items/disable`, { itemIds });
  }

  /**
   * Delete multiple History query items
   * @param historyId - the ID of the History query
   * @param itemIds - array of item IDs to delete
   */
  deleteItems(historyId: string, itemIds: Array<string>) {
    return this.http.post<void>(`/api/history/${historyId}/items/delete`, { itemIds });
  }

  /**
   * Delete all items
   * @param historyId - the ID of the History Query connector
   */
  deleteAllItems(historyId: string) {
    return this.http.delete<void>(`/api/history/${historyId}/items`);
  }

  itemsToCsv(
    southType: string,
    items: Array<HistoryQueryItemDTO | HistoryQueryItemCommandDTO>,
    filename: string,
    delimiter: string
  ): Observable<void> {
    const formData = new FormData();
    // Convert the string to a Blob and append it as a file
    formData.set('items', new Blob([JSON.stringify(items)], { type: 'application/json' }), 'items.json');
    formData.set('delimiter', delimiter);

    return this.http
      .post(`/internal/api/history/${southType}/items/to-csv`, formData, { responseType: 'blob', observe: 'response' })
      .pipe(map(response => this.downloadService.download(response, filename)));
  }

  exportItems(historyQueryId: string, filename: string, delimiter: string): Observable<void> {
    return this.http
      .post(`/api/history/${historyQueryId}/items/export`, { delimiter }, { responseType: 'blob', observe: 'response' })
      .pipe(map(response => this.downloadService.download(response, filename)));
  }

  /**
   * Upload History Query items from a CSV file to check if they can be imported
   */
  checkImportItems(
    southType: string,
    currentItems: Array<HistoryQueryItemDTO | HistoryQueryItemCommandDTO>,
    file: File,
    delimiter: string,
    deleteItemsNotPresent = false
  ): Observable<{
    items: Array<HistoryQueryItemDTO>;
    errors: Array<{
      item: HistoryQueryItemDTO;
      error: string;
    }>;
  }> {
    const formData = new FormData();
    formData.set('itemsToImport', file);
    // Convert the string to a Blob and append it as a file
    formData.set('currentItems', new Blob([JSON.stringify(currentItems)], { type: 'application/json' }), 'currentItems.json');
    formData.set('delimiter', delimiter);
    formData.set('deleteItemsNotPresent', String(deleteItemsNotPresent));
    return this.http.post<{
      items: Array<HistoryQueryItemDTO>;
      errors: Array<{ item: HistoryQueryItemDTO; error: string }>;
    }>(`/internal/api/history/${southType}/items/import/check`, formData);
  }

  importItems(historyId: string, items: Array<HistoryQueryItemCommandDTO>, deleteItemsNotPresent = false): Observable<void> {
    const formData = new FormData();
    // Convert the string to a Blob and append it as a file
    formData.set('items', new Blob([JSON.stringify(items)], { type: 'application/json' }), 'items.json');
    formData.set('deleteItemsNotPresent', String(deleteItemsNotPresent));
    return this.http.post<void>(`/api/history/${historyId}/items/import`, formData);
  }

  /**
   * Add or edit a History query transformer
   */
  addOrEditTransformer(
    historyId: string,
    transformerWithOptions: HistoryTransformerDTOWithOptions
  ): Observable<HistoryTransformerDTOWithOptions> {
    return this.http.post<HistoryTransformerDTOWithOptions>(`/api/history/${historyId}/transformers`, transformerWithOptions);
  }

  /**
   * Remove the selected History query transformer
   */
  removeTransformer(historyId: string, transformerId: string): Observable<void> {
    return this.http.delete<void>(`/api/history/${historyId}/transformers/${transformerId}`);
  }

  /**
   * List files from history cache by search params
   */
  searchCacheContent(historyId: string, searchParams: CacheSearchParam): Observable<CacheSearchResult> {
    const params: Record<string, number | string | Array<string>> = {
      maxNumberOfFilesReturned: searchParams.maxNumberOfFilesReturned
    };
    if (searchParams.start) {
      params['start'] = searchParams.start;
    }
    if (searchParams.end) {
      params['end'] = searchParams.end;
    }
    if (searchParams.nameContains) {
      params['nameContains'] = searchParams.nameContains;
    }
    return this.http.get<CacheSearchResult>(`/internal/api/history/${historyId}/cache/search`, {
      params
    });
  }

  /**
   * Retrieve file content from history cache
   */
  getCacheFileContent(historyId: string, folder: DataFolderType, filename: string): Observable<FileCacheContent> {
    return this.http.get<FileCacheContent>(`/internal/api/history/${historyId}/cache/content/${filename}`, {
      params: {
        folder
      }
    });
  }

  /**
   * Update history cache content by moving or removing files from cache, archive and error folders
   */
  updateCacheContent(historyId: string, updateCommand: CacheContentUpdateCommand): Observable<void> {
    return this.http.post<void>(`/internal/api/history/${historyId}/cache/update`, updateCommand);
  }
}
