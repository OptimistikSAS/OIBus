import { HttpClient, HttpContext, HttpStatusCode } from '@angular/common/http';
import { inject, Service } from '@angular/core';

import { map, Observable, tap } from 'rxjs';

import { ServerTrustCommandDTO } from '@oibus/shared/api/server-identity.model';
import {
  SouthConnectorCommandDTO,
  SouthConnectorDTO,
  SouthConnectorItemCommandDTO,
  SouthConnectorItemDTO,
  SouthConnectorItemTestResult,
  SouthConnectorListDTO,
  SouthItemGroupCommandDTO,
  SouthItemGroupDTO,
  SouthItemLastValueResponse
} from '@oibus/shared/api/south-connector.model';
import { OIBusRecord } from '@oibus/shared/common/content.model';
import { Page } from '@oibus/shared/common/types';
import { OIBusSouthType, SouthConnectorManifest, SouthType } from '@oibus/shared/connector/south-manifest.model';
import { SouthItemSettings, SouthSettings } from '@oibus/shared/connector/south-settings.model';
import { OIBusConnectionTestResult, SouthConnectorMetrics } from '@oibus/shared/domain/engine.model';
import { PresentedServerIdentity } from '@oibus/shared/domain/server-identity.model';
import { SouthConnectorItemSearchParam, SouthConnectorItemTestingSettings } from '@oibus/shared/domain/south-connector.model';
import { ServerTrustStateDTO } from '@oibus/shared/internal/server-identity.model';
import { SouthExploreBrowseResult, SouthExploreStartResult } from '@oibus/shared/internal/south-connector.model';

import { ignoreErrorUnlessStatusIs, SHOULD_IGNORE_ERROR_PREDICATE } from '../shared/error-interceptor.service';
import { FormServerTrustService } from '../shared/server-trust/form-server-trust.service';
import { CertificateService } from './certificate.service';
import { DownloadService } from './download.service';

/**
 * Service used to interact with the backend for CRUD operations on South connectors
 */
@Service()
export class SouthConnectorService {
  private readonly http = inject(HttpClient);
  private readonly certificateService = inject(CertificateService);
  private readonly downloadService = inject(DownloadService);
  private readonly formServerTrust = inject(FormServerTrustService);

  /**
   * Get South connectors manifests
   */
  getSouthTypes(): Observable<Array<SouthType>> {
    return this.http.get<Array<SouthType>>(`/internal/api/south/types`);
  }

  /**
   * Get a South connector manifest
   */
  getSouthManifest(type: OIBusSouthType): Observable<SouthConnectorManifest> {
    return this.http.get<SouthConnectorManifest>(`/internal/api/south/manifests/${type}`);
  }

  /**
   * Get the South connectors
   */
  list(): Observable<Array<SouthConnectorListDTO>> {
    return this.http.get<Array<SouthConnectorListDTO>>(`/api/south`);
  }

  /**
   * Get one South connector
   * @param southId - the ID of the South connector
   */
  findById(southId: string): Observable<SouthConnectorDTO> {
    return this.http.get<SouthConnectorDTO>(`/api/south/${southId}`);
  }

  /**
   * Create a new South connector
   * @param command - the new South connector
   * @param retrieveSecretsFromSouth - The ID of the duplicated South used to retrieved secrets in the backend
   */
  create(command: SouthConnectorCommandDTO, retrieveSecretsFromSouth: string): Observable<SouthConnectorDTO> {
    const params: Record<string, string | Array<string>> = {};
    if (retrieveSecretsFromSouth) {
      params['duplicate'] = retrieveSecretsFromSouth;
    }
    return this.http
      .post<SouthConnectorDTO>(`/api/south`, command, { params })
      .pipe(tap(() => this.refreshCertificatesWhenTrusting(command.serverTrust)));
  }

  /**
   * Update the selected South connector
   * @param southId - the ID of the South connector
   * @param command - the new values of the selected South connector
   */
  update(southId: string, command: SouthConnectorCommandDTO) {
    return this.http.put<void>(`/api/south/${southId}`, command).pipe(tap(() => this.refreshCertificatesWhenTrusting(command.serverTrust)));
  }

  /**
   * Delete the selected South connector
   * @param southId - the ID of the South connector to delete
   */
  delete(southId: string) {
    return this.http.delete<void>(`/api/south/${southId}`);
  }

  start(southId: string): Observable<void> {
    return this.http.post<void>(`/api/south/${southId}/start`, null);
  }

  stop(southId: string): Observable<void> {
    return this.http.post<void>(`/api/south/${southId}/stop`, null);
  }

  /**
   * Reset the selected South metrics
   * @param southId - the ID of the South connector to reset
   */
  resetMetrics(southId: string): Observable<void> {
    return this.http.post<void>(`/internal/api/south/${southId}/metrics/reset`, null);
  }

  /**
   * Get the current metrics of the selected South. Polled in the background, so only an expired session is notified
   * @param southId - the ID of the South connector
   */
  getMetrics(southId: string): Observable<SouthConnectorMetrics> {
    return this.http.get<SouthConnectorMetrics>(`/api/south/${southId}/metrics`, {
      context: ignoreErrorUnlessStatusIs(HttpStatusCode.Unauthorized)
    });
  }

  testConnection(southId: string, settings: SouthSettings, southType: OIBusSouthType): Observable<OIBusConnectionTestResult> {
    return this.http.post<OIBusConnectionTestResult>(`/internal/api/south/${southId}/test/connection`, settings, {
      // the identity of a server not trusted is shown, for the user to review and trust it
      params: this.formServerTrust.withTrustedFingerprint('south', { southType, withServerIdentity: 'true' }),
      // the test connection modal already displays the error inline, so skip the global error notification
      context: new HttpContext().set(SHOULD_IGNORE_ERROR_PREDICATE, error => error.status !== HttpStatusCode.Unauthorized)
    });
  }

  testItem(
    southId: string,
    southType: OIBusSouthType,
    itemName: string,
    southSettings: SouthSettings,
    itemSettings: SouthItemSettings,
    testingSettings: SouthConnectorItemTestingSettings
  ): Observable<SouthConnectorItemTestResult> {
    return this.http.post<SouthConnectorItemTestResult>(
      `/internal/api/south/${southId}/items/test`,
      { southSettings, itemSettings, testingSettings },
      {
        params: this.formServerTrust.withTrustedFingerprint('south', { southType, itemName }),
        // the test panel already displays the error inline, so skip the global error notification
        context: new HttpContext().set(SHOULD_IGNORE_ERROR_PREDICATE, error => error.status !== HttpStatusCode.Unauthorized)
      }
    );
  }

  /**
   * Test a Configuration Workflow discovery query as currently typed (before the workflow is saved)
   * and return its raw rows.
   */
  testDiscoveryQuery(
    southId: string,
    southType: OIBusSouthType,
    southSettings: SouthSettings,
    query: string
  ): Observable<Array<OIBusRecord>> {
    return this.http.post<Array<OIBusRecord>>(
      `/internal/api/south/${southId}/test/discovery-query`,
      { southSettings, query },
      { params: this.formServerTrust.withTrustedFingerprint('south', { southType }) }
    );
  }

  /**
   * Discover what a scope holds (e.g. nodes picked in the Explore modal) and map every record to a new item
   * with `itemFieldMapping`, as a configuration workflow would. Nothing is saved.
   */
  discoverItems(
    southId: string,
    southType: OIBusSouthType,
    southSettings: SouthSettings,
    discoveryScope: Record<string, unknown>,
    itemFieldMapping: Record<string, string>
  ): Observable<Array<SouthConnectorItemCommandDTO>> {
    return this.http.post<Array<SouthConnectorItemCommandDTO>>(
      `/internal/api/south/${southId}/test/discovered-items`,
      { southSettings, discoveryScope, itemFieldMapping },
      { params: this.formServerTrust.withTrustedFingerprint('south', { southType }) }
    );
  }

  /**
   * Start an interactive explore session and return the root-level entries
   */
  startExplore(southId: string, settings: SouthSettings, southType: OIBusSouthType): Observable<SouthExploreStartResult> {
    return this.http.post<SouthExploreStartResult>(`/internal/api/south/${southId}/explore`, settings, {
      params: this.formServerTrust.withTrustedFingerprint('south', { southType })
    });
  }

  /**
   * The identity the server of the South presents with these settings, and how it compares with the identity trusted
   * (by the connector, or in its form), without connecting further: null when the connector does not check it
   */
  retrieveServerIdentity(southId: string, settings: SouthSettings, southType: OIBusSouthType): Observable<PresentedServerIdentity | null> {
    return this.http.post<PresentedServerIdentity | null>(`/internal/api/south/${southId}/test/server-identity`, settings, {
      params: this.formServerTrust.withTrustedFingerprint('south', { southType }),
      // a server which cannot be reached does not prevent saving or starting the connector
      context: new HttpContext().set(SHOULD_IGNORE_ERROR_PREDICATE, error => error.status !== HttpStatusCode.Unauthorized)
    });
  }

  /**
   * The trust of the South in the identity of its server, with the identity it refused. Polled in the background, so only
   * an expired session is notified
   */
  getServerTrust(southId: string): Observable<ServerTrustStateDTO> {
    return this.http.get<ServerTrustStateDTO>(`/internal/api/south/${southId}/server-trust`, {
      context: ignoreErrorUnlessStatusIs(HttpStatusCode.Unauthorized)
    });
  }

  /** Trust the identity the server of the South presents (with this fingerprint), and restart the connector */
  trustServerIdentity(southId: string, fingerprint: string): Observable<void> {
    return this.http
      .post<void>(`/internal/api/south/${southId}/server-trust`, { fingerprint })
      .pipe(tap(() => this.certificateService.refreshList()));
  }

  /** The certificate or host key of an identity trusted in the form is added to the store with the connector */
  private refreshCertificatesWhenTrusting(serverTrust: ServerTrustCommandDTO | undefined) {
    if (serverTrust?.identity) {
      this.certificateService.refreshList();
    }
  }

  /**
   * Browse (expand) an entry within an explore session
   */
  browseExplore(southId: string, sessionId: string, parentId: string | null): Observable<SouthExploreBrowseResult> {
    return this.http.put<SouthExploreBrowseResult>(`/internal/api/south/${southId}/explore/${sessionId}`, { parentId });
  }

  /**
   * Close an explore session
   */
  closeExplore(southId: string, sessionId: string): Observable<void> {
    return this.http.delete<void>(`/internal/api/south/${southId}/explore/${sessionId}`);
  }

  /**
   * Retrieve the South items from search params
   * @param southId - the ID of the South connector
   * @param searchParams - The search params
   */
  searchItems(southId: string, searchParams: SouthConnectorItemSearchParam): Observable<Page<SouthConnectorItemDTO>> {
    const params: Record<string, string | Array<string>> = {
      page: `${searchParams.page || 0}`
    };
    if (searchParams.name) {
      params['name'] = searchParams.name;
    }
    return this.http.get<Page<SouthConnectorItemDTO>>(`/api/south/${southId}/items/search`, { params });
  }

  /**
   * Get a South connector item
   * @param southId - the ID of the South connector
   * @param itemId - the ID of the South connector item
   */
  getItem(southId: string, itemId: string): Observable<SouthConnectorItemDTO> {
    return this.http.get<SouthConnectorItemDTO>(`/api/south/${southId}/items/${itemId}`);
  }

  /**
   * Get the last cached value for a South connector item, and its group's last tracked value when grouped
   * @param southId - the ID of the South connector
   * @param itemId - the ID of the South connector item
   */
  getItemLastValue(southId: string, itemId: string): Observable<SouthItemLastValueResponse> {
    return this.http.get<SouthItemLastValueResponse>(`/api/south/${southId}/items/${itemId}/last-value`);
  }

  /**
   * Create a new South connector item
   * @param southId - the ID of the South connector
   * @param command - The values of the South connector item to create
   */
  createItem(southId: string, command: SouthConnectorItemCommandDTO): Observable<SouthConnectorItemDTO> {
    return this.http.post<SouthConnectorItemDTO>(`/api/south/${southId}/items`, command);
  }

  /**
   * Update the selected South connector item
   * @param southId - the ID of the South connector
   * @param itemId - the ID of the South connector item
   * @param command - the new values of the selected South connector item
   */
  updateItem(southId: string, itemId: string, command: SouthConnectorItemCommandDTO) {
    return this.http.put<void>(`/api/south/${southId}/items/${itemId}`, command);
  }

  /**
   * Delete the selected South connector item
   * @param southId - the ID of the South connector
   * @param itemId - the ID of the South connector item to delete
   */
  deleteItem(southId: string, itemId: string) {
    return this.http.delete<void>(`/api/south/${southId}/items/${itemId}`);
  }

  /**
   * Enable an item in the South connector
   * @param southId - the ID of the South connector
   * @param itemId - the ID of the South connector item to enable
   */
  enableItem(southId: string, itemId: string) {
    return this.http.post<void>(`/api/south/${southId}/items/${itemId}/enable`, null);
  }

  /**
   * Disable an item in the South connector
   * @param southId - the ID of the South connector
   * @param itemId - the ID of the South connector item to disable
   */
  disableItem(southId: string, itemId: string) {
    return this.http.post<void>(`/api/south/${southId}/items/${itemId}/disable`, null);
  }

  /**
   * Enable multiple South items
   * @param southId - the ID of the South connector
   * @param itemIds - array of item IDs to enable
   */
  enableItems(southId: string, itemIds: Array<string>) {
    return this.http.post<void>(`/api/south/${southId}/items/enable`, { itemIds });
  }

  /**
   * Disable multiple South items
   * @param southId - the ID of the South connector
   * @param itemIds - array of item IDs to disable
   */
  disableItems(southId: string, itemIds: Array<string>) {
    return this.http.post<void>(`/api/south/${southId}/items/disable`, { itemIds });
  }

  /**
   * Delete multiple South items
   * @param southId - the ID of the South connector
   * @param itemIds - array of item IDs to delete
   */
  deleteItems(southId: string, itemIds: Array<string>) {
    return this.http.post<void>(`/api/south/${southId}/items/delete`, { itemIds });
  }

  /**
   * Delete all South items
   * @param southId - the ID of the South connector
   */
  deleteAllItems(southId: string) {
    return this.http.delete<void>(`/api/south/${southId}/items`);
  }

  /**
   * Export south items in CSV file
   */
  itemsToCsv(southType: string, items: Array<SouthConnectorItemCommandDTO>, filename: string, delimiter: string): Observable<void> {
    const formData = new FormData();
    // Convert the string to a Blob and append it as a file
    formData.set('items', new Blob([JSON.stringify(items)], { type: 'application/json' }), 'items.json');
    formData.set('delimiter', delimiter);

    return this.http
      .post(`/internal/api/south/${southType}/items/to-csv`, formData, { responseType: 'blob', observe: 'response' })
      .pipe(map(response => this.downloadService.download(response, filename)));
  }

  /**
   * Export south items in CSV file
   */
  exportItems(southId: string, filename: string, delimiter: string): Observable<void> {
    return this.http
      .post(`/api/south/${southId}/items/export`, { delimiter }, { responseType: 'blob', observe: 'response' })
      .pipe(map(response => this.downloadService.download(response, filename)));
  }

  /**
   * Upload south items from a CSV file to check if they can be imported
   */
  checkImportItems(
    southType: string,
    currentItems: Array<SouthConnectorItemDTO> | Array<SouthConnectorItemCommandDTO>,
    groupNames: Array<string>,
    file: File,
    delimiter: string,
    deleteItemsNotPresent = false
  ): Observable<{
    items: Array<SouthConnectorItemDTO>;
    errors: Array<{
      item: Record<string, string>;
      error: string;
    }>;
  }> {
    const formData = new FormData();
    formData.set('itemsToImport', file);
    // Convert the current items to a Blob and append it as a file
    formData.set('currentItems', new Blob([JSON.stringify(currentItems)], { type: 'application/json' }), 'currentItems.json');
    formData.set('delimiter', delimiter);
    formData.set('deleteItemsNotPresent', String(deleteItemsNotPresent));
    // the rows of a group missing from them can only be imported if a row gives the group a scan mode to create it with
    formData.set('groupNames', JSON.stringify(groupNames));
    return this.http.post<{
      items: Array<SouthConnectorItemDTO>;
      errors: Array<{ item: Record<string, string>; error: string }>;
    }>(`/internal/api/south/${southType}/items/import/check`, formData);
  }

  importItems(southId: string, items: Array<SouthConnectorItemCommandDTO>, deleteItemsNotPresent = false): Observable<void> {
    const formData = new FormData();
    // Convert the string to a Blob and append it as a file
    formData.set('items', new Blob([JSON.stringify(items)], { type: 'application/json' }), 'items.json');
    formData.set('deleteItemsNotPresent', String(deleteItemsNotPresent));

    return this.http.post<void>(`/api/south/${southId}/items/import`, formData);
  }

  /**
   * Get all groups for a south connector
   * @param southId - the ID of the South connector
   */
  getGroups(southId: string): Observable<Array<SouthItemGroupDTO>> {
    return this.http.get<Array<SouthItemGroupDTO>>(`/api/south/${southId}/groups`);
  }

  /**
   * Get a specific group by ID
   * @param southId - the ID of the South connector
   * @param groupId - the ID of the group
   */
  getGroup(southId: string, groupId: string): Observable<SouthItemGroupDTO> {
    return this.http.get<SouthItemGroupDTO>(`/api/south/${southId}/groups/${groupId}`);
  }

  /**
   * Create a new group
   * @param southId - the ID of the South connector
   * @param command - the group to create
   */
  createGroup(southId: string, command: SouthItemGroupCommandDTO): Observable<SouthItemGroupDTO> {
    return this.http.post<SouthItemGroupDTO>(`/api/south/${southId}/groups`, command);
  }

  /**
   * Update an existing group
   * @param southId - the ID of the South connector
   * @param groupId - the ID of the group
   * @param command - the updated group values
   */
  updateGroup(southId: string, groupId: string, command: SouthItemGroupCommandDTO): Observable<void> {
    return this.http.put<void>(`/api/south/${southId}/groups/${groupId}`, command);
  }

  /**
   * Delete a group
   * @param southId - the ID of the South connector
   * @param groupId - the ID of the group to delete
   */
  deleteGroup(southId: string, groupId: string): Observable<void> {
    return this.http.delete<void>(`/api/south/${southId}/groups/${groupId}`);
  }

  /**
   * Move items to a group (or remove from group if groupId is null)
   * @param southId - the ID of the South connector
   * @param itemIds - array of item IDs to move
   * @param groupId - the ID of the group (or null to remove from group)
   */
  moveItemsToGroup(southId: string, itemIds: Array<string>, groupId: string | null): Observable<void> {
    return this.http.post<void>(`/api/south/${southId}/items/move-to-group`, { itemIds, groupId });
  }
}
