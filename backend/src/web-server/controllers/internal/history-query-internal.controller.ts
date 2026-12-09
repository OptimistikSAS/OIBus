import fs from 'node:fs/promises';

import {
  Body,
  Controller,
  Delete,
  FormField,
  Get,
  Hidden,
  Path,
  Post,
  Put,
  Query,
  Request,
  Route,
  SuccessResponse,
  UploadedFile
} from '@tsoa/runtime';

import type { HistoryQueryItemCommandDTO, HistoryQueryItemDTO } from '../../../../shared/model/api/history-query.model';
import type { SouthConnectorItemCommandDTO, SouthConnectorItemTestResult } from '../../../../shared/model/api/south-connector.model';
import type { OIBusNorthType } from '../../../../shared/model/connector/north-manifest.model';
import type { NorthSettings } from '../../../../shared/model/connector/north-settings.model';
import type { OIBusSouthType } from '../../../../shared/model/connector/south-manifest.model';
import type { SouthItemSettings, SouthSettings } from '../../../../shared/model/connector/south-settings.model';
import type {
  CacheContentUpdateCommand,
  CacheSearchResult,
  DataFolderType,
  FileCacheContent,
  OIBusConnectionTestResult
} from '../../../../shared/model/domain/engine.model';
import type { PresentedServerIdentity } from '../../../../shared/model/domain/server-identity.model';
import type { SouthConnectorItemTestingSettings } from '../../../../shared/model/domain/south-connector.model';
import type { ServerTrustStateDTO, TrustServerIdentityCommandDTO } from '../../../../shared/model/internal/server-identity.model';
import type {
  SouthExploreBrowseCommand,
  SouthExploreBrowseResult,
  SouthExploreStartResult
} from '../../../../shared/model/internal/south-connector.model';

import { OIBusTestingError, OIBusValidationError } from '../../../model/types';
import type HistoryQueryService from '../../../service/history-query.service';
import type OIBusService from '../../../service/oibus.service';
import { toServerTrustStateDTO } from '../../../service/server-trust.utils';
import type SouthService from '../../../service/south.service';
import { itemToFlattenedCSV } from '../../../service/utils';
import type { CustomExpressRequest } from '../../express';

/**
 * @interface HistoryDiscoveredItemsRequest
 * @description Request body for mapping what a discovery scope finds to new items of a history query
 */
interface HistoryDiscoveredItemsRequest {
  /** South settings of the history query, as currently edited */
  southSettings: SouthSettings;
  /** What to discover, e.g. `{ nodeIds: [...] }` for nodes picked in the Explore modal */
  discoveryScope: Record<string, unknown>;
  /** Item field path to a constant or a {{field}} expression of the discovered record */
  itemFieldMapping: Record<string, string>;
}

/**
 * @interface HistorySouthItemTestRequest
 * @description Request body for testing history query items
 */
interface HistorySouthItemTestRequest {
  /** South connector settings */
  southSettings: SouthSettings;
  /** Item-specific settings */
  itemSettings: SouthItemSettings;
  /** Testing settings including time range and optional transformer */
  testingSettings: SouthConnectorItemTestingSettings;
}

/**
 * @interface HistoryCsvImportResponse
 * @description Response for CSV import check operation
 */
interface HistoryCsvImportResponse {
  /** Array of valid items that can be imported */
  items: Array<HistoryQueryItemCommandDTO>;
  /** Array of items with errors */
  errors: Array<{ item: Record<string, string>; error: string }>;
}

@Route('/internal/api/history')
@Hidden()
/**
 * @class HistoryQueryInternalController
 * @description Endpoints the web UI uses for the history queries: an internal API, changing without notice
 */
export class HistoryQueryInternalController extends Controller {
  /**
   * Retrieves the trust of a side of a history query in the identity of its server, with the identity it refused at its
   * last connection (pending, until a user trusts it)
   * @summary Get the trust in the identity of the server
   */
  @Get('/{historyId}/server-trust/{side}')
  getServerTrust(
    @Path() historyId: string,
    @Path() side: 'south' | 'north',
    @Request() request: CustomExpressRequest
  ): ServerTrustStateDTO {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    return toServerTrustStateDTO(historyQueryService.getServerTrustState(historyId, side), id =>
      request.services.userService.getUserInfo(id)
    );
  }

  /**
   * Trusts the identity the server of a side of a history query presents, when its fingerprint is the one given (as the
   * connection test showed it), and restarts the history query when it is running
   * @summary Trust the identity of the server
   */
  @Post('/{historyId}/server-trust/{side}')
  @SuccessResponse(204, 'No Content')
  async trustServerIdentity(
    @Path() historyId: string,
    @Path() side: 'south' | 'north',
    @Body() command: TrustServerIdentityCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    try {
      await historyQueryService.trustServerIdentity(historyId, side, command.fingerprint, request.user.id);
    } catch (error: unknown) {
      throw error instanceof OIBusValidationError ? error : new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Retrieves the identity the server of the North side of a history query presents with these settings, and how it
   * compares with the identity trusted, without connecting further (no credential is sent). Null when it is not checked
   * @summary Retrieve the identity of the North server
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the history query, not saved yet
   */
  @Post('/{historyId}/test/north/server-identity')
  async retrieveNorthServerIdentity(
    @Path() historyId: string,
    @Query() northType: OIBusNorthType,
    @Query() fromNorth: string | undefined,
    @Body() command: NorthSettings,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string
  ): Promise<PresentedServerIdentity | null> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    try {
      return await historyQueryService.retrieveNorthServerIdentity(historyId, northType, fromNorth, command, trustedFingerprint ?? null);
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Retrieves the identity the server of the South side of a history query presents with these settings, and how it
   * compares with the identity trusted, without connecting further (no credential is sent). Null when it is not checked
   * @summary Retrieve the identity of the South server
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the history query, not saved yet
   */
  @Post('/{historyId}/test/south/server-identity')
  async retrieveSouthServerIdentity(
    @Path() historyId: string,
    @Query() southType: OIBusSouthType,
    @Query() fromSouth: string | undefined,
    @Body() command: SouthSettings,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string
  ): Promise<PresentedServerIdentity | null> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    try {
      return await historyQueryService.retrieveSouthServerIdentity(historyId, southType, fromSouth, command, trustedFingerprint ?? null);
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Test north connection for a history query. For a connector checking the identity of its server, the result carries the
   * identity the server presents, and the connection is only tested further when it is trusted
   * @summary Test north connection
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the history query, not saved yet
   * @param withServerIdentity Whether to return the identity of a server not trusted, for the user to review it, instead of failing
   */
  @Post('/{historyId}/test/north')
  async testNorth(
    @Path() historyId: string,
    @Query() northType: OIBusNorthType,
    @Query() fromNorth: string | undefined,
    @Body() command: NorthSettings,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string,
    @Query() withServerIdentity?: boolean
  ): Promise<OIBusConnectionTestResult> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    try {
      return await historyQueryService.testNorth(
        historyId,
        northType,
        fromNorth,
        command,
        trustedFingerprint ?? null,
        withServerIdentity ?? false
      );
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Test south connection for a history query. For a connector checking the identity of its server, the result carries the
   * identity the server presents, and the connection is only tested further when it is trusted
   * @summary Test south connection
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the history query, not saved yet
   * @param withServerIdentity Whether to return the identity of a server not trusted, for the user to review it, instead of failing
   */
  @Post('/{historyId}/test/south')
  async testSouth(
    @Path() historyId: string,
    @Query() southType: OIBusSouthType,
    @Query() fromSouth: string | undefined,
    @Body() command: SouthSettings,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string,
    @Query() withServerIdentity?: boolean
  ): Promise<OIBusConnectionTestResult> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    try {
      return await historyQueryService.testSouth(
        historyId,
        southType,
        fromSouth,
        command,
        trustedFingerprint ?? null,
        withServerIdentity ?? false
      );
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Test a history query item
   * @summary Test history query item
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the history query, not saved yet
   */
  @Post('/{historyId}/test/items')
  async testItem(
    @Path() historyId: string,
    @Query() southType: OIBusSouthType,
    @Query() itemName: string,
    @Query() fromSouth: string | undefined,
    @Body() command: HistorySouthItemTestRequest,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string
  ): Promise<SouthConnectorItemTestResult> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    try {
      return await historyQueryService.testItem(
        historyId,
        southType,
        itemName,
        fromSouth,
        command.southSettings,
        command.itemSettings,
        command.testingSettings,
        trustedFingerprint ?? null
      );
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Start an interactive explore session for a history query's south connector
   * @summary Start south explore session
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the history query, not saved yet
   */
  @Post('/{historyId}/explore')
  async startExplore(
    @Path() historyId: string,
    @Query() southType: OIBusSouthType,
    @Query() fromSouth: string | undefined,
    @Body() command: SouthSettings,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string
  ): Promise<SouthExploreStartResult> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    try {
      return await historyQueryService.startExplore(historyId, southType, fromSouth, command, trustedFingerprint ?? null);
    } catch (error: unknown) {
      // Keeps why the data source could not be explored
      throw error instanceof OIBusTestingError ? error : new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Discovers what a scope holds (e.g. nodes picked in the Explore modal) against the south settings of a history query as
   * currently edited, and maps every record to a new item. Nothing is saved.
   * @summary Map discovered records to new history query items
   * @param historyId The history query id, or "create" for a history query not created yet
   * @param fromSouth The south connector a history query being created is created from, whose secrets it uses
   * @returns {Promise<Array<SouthConnectorItemCommandDTO>>} One item to create per discovered record
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the history query, not saved yet
   */
  @Post('/{historyId}/test/discovered-items')
  async discoverItems(
    @Path() historyId: string,
    @Query() southType: OIBusSouthType,
    @Query() fromSouth: string | undefined,
    @Body() command: HistoryDiscoveredItemsRequest,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string
  ): Promise<Array<SouthConnectorItemCommandDTO>> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    try {
      const southSettings = await historyQueryService.southSettingsToTest(historyId, southType, fromSouth, command.southSettings);
      return await request.services.configurationWorkflowRunService.discoverItems(
        'history',
        southType,
        southSettings,
        command.discoveryScope,
        command.itemFieldMapping,
        trustedFingerprint ?? null
      );
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Browse (expand) an entry within a history query explore session
   * @summary Browse south explore session
   */
  @Put('/{historyId}/explore/{sessionId}')
  async browseExplore(
    @Path('historyId') _historyId: string,
    @Path() sessionId: string,
    @Body() command: SouthExploreBrowseCommand,
    @Request() request: CustomExpressRequest
  ): Promise<SouthExploreBrowseResult> {
    const southService = request.services.southService as SouthService;
    try {
      return await southService.browseExplore(sessionId, command.parentId);
    } catch (error: unknown) {
      // Keeps why the data source could not be explored
      throw error instanceof OIBusTestingError ? error : new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Close a history query explore session
   * @summary Close south explore session
   */
  @Delete('/{historyId}/explore/{sessionId}')
  async closeExplore(
    @Path('historyId') _historyId: string,
    @Path() sessionId: string,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.closeExplore(sessionId);
  }

  /**
   * Converts frontend in memory items to CSV format
   * @summary Convert items to CSV
   * @responseHeader Content-Type text/csv; charset=utf-8
   * @responseHeader Content-Disposition attachment; filename=items.csv
   */
  @Post('/{southType}/items/to-csv')
  async itemsToCsv(
    @Path() southType: string,
    @FormField() delimiter: string,
    @UploadedFile('items') itemsFile: Express.Multer.File,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    if (!itemsFile || !itemsFile.path) {
      throw new OIBusValidationError('Missing "items" file');
    }
    try {
      const fileContent = await fs.readFile(itemsFile.path, 'utf8');
      const items: Array<HistoryQueryItemDTO> = JSON.parse(fileContent);

      const southService = request.services.southService as SouthService;
      const itemSettingsSchema = southService.getManifest(southType).items.rootAttribute;
      const csv = itemToFlattenedCSV(items, delimiter, itemSettingsSchema);
      request.res!.attachment('items.csv');
      request.res!.contentType('text/csv; charset=utf-8');
      request.res!.status(200).send(csv);
    } finally {
      try {
        await fs.unlink(itemsFile.path);
      } catch {
        // catch the error but don't fail the request
      }
    }
  }

  /**
   * Validates a CSV file before import and checks for conflicts with existing items
   * @summary Check CSV import
   * @returns {Promise<HistoryCsvImportResponse>} Import validation results
   */
  @Post('/{southType}/items/import/check')
  async checkImportItems(
    @Path() southType: string,
    @FormField() delimiter: string,
    @FormField() deleteItemsNotPresent: string,
    @UploadedFile('itemsToImport') itemsToImportFile: Express.Multer.File,
    @UploadedFile('currentItems') currentItemsFile: Express.Multer.File,
    @Request() request: CustomExpressRequest
  ): Promise<HistoryCsvImportResponse> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;

    if (!itemsToImportFile || !currentItemsFile || !itemsToImportFile.path || !currentItemsFile.path) {
      throw new OIBusValidationError('Missing "itemsToImport" or "currentItems"');
    }

    try {
      const itemsToImportContent = await fs.readFile(itemsToImportFile.path, 'utf8');
      const existingItems =
        deleteItemsNotPresent === 'true'
          ? []
          : (JSON.parse(await fs.readFile(currentItemsFile.path, 'utf8')) as Array<HistoryQueryItemDTO>);
      return await historyQueryService.checkImportItems(southType, itemsToImportContent, delimiter, existingItems);
    } finally {
      try {
        await fs.unlink(itemsToImportFile.path);
      } catch {
        // catch the error but don't fail the request
      }

      try {
        await fs.unlink(currentItemsFile.path);
      } catch {
        // catch the error but don't fail the request
      }
    }
  }

  /**
   * Searches for files in the history query cache
   * @summary Search files in cache, error and archive folders
   * @returns {Promise<CacheSearchResult>} The cache search result
   */
  @Get('/{historyId}/cache/search')
  async searchCacheContent(
    @Path() historyId: string,
    @Query() nameContains: string | undefined,
    @Query() start: string | undefined,
    @Query() end: string | undefined,
    @Query() maxNumberOfFilesReturned: number | undefined,
    @Request() request: CustomExpressRequest
  ): Promise<CacheSearchResult> {
    const engineService = request.services.oIBusService as OIBusService;
    return await engineService.searchCacheContent('history', historyId, {
      start,
      end,
      nameContains,
      maxNumberOfFilesReturned: maxNumberOfFilesReturned || 0
    });
  }

  /**
   * Retrieve a file from a north connector cache
   * @summary Retrieve cache file content
   * @returns {Promise<FileCacheContent>} The content of the file - may be truncated
   */
  @Get('/{historyId}/cache/content/{filename}')
  async getCacheFileContent(
    @Path() historyId: string,
    @Path() filename: string,
    @Query() folder: DataFolderType,
    @Request() request: CustomExpressRequest
  ): Promise<FileCacheContent> {
    const engineService = request.services.oIBusService as OIBusService;
    return await engineService.getFileFromCache('history', historyId, folder, filename);
  }

  /**
   * Update cache content by moving or removing files from cache, archive and error folders
   * @summary Move or remove files from cache, error and archive folders
   */
  @Delete('/{historyId}/cache/update')
  @SuccessResponse(204, 'No Content')
  async updateCacheContent(
    @Path() historyId: string,
    @Body() updateCommand: CacheContentUpdateCommand,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const engineService = request.services.oIBusService as OIBusService;
    await engineService.updateCacheContent('history', historyId, updateCommand);
  }
}
