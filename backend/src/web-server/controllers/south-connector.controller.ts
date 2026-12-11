import fs from 'node:fs/promises';

import {
  Body,
  Controller,
  Delete,
  FormField,
  Get,
  Path,
  Post,
  Put,
  Query,
  Request,
  Route,
  SuccessResponse,
  Tags,
  UploadedFile
} from '@tsoa/runtime';

import type { ConfigurationWorkflowCommandDTO, WorkflowPreviewResultDTO } from '../../../shared/model/api/configuration-workflow.model';
import type { ServerTrustStateDTO, TrustServerIdentityCommandDTO } from '../../../shared/model/api/server-identity.model';
import type {
  SouthConnectorCommandBodyDTO,
  SouthConnectorCommandDTO,
  SouthConnectorDTO,
  SouthConnectorItemCommandDTO,
  SouthConnectorItemDTO,
  SouthConnectorItemTestResult,
  SouthConnectorListDTO,
  SouthExploreBrowseCommand,
  SouthExploreBrowseResult,
  SouthExploreStartResult,
  SouthItemGroupCommandDTO,
  SouthItemGroupDTO,
  SouthItemLastValueResponse
} from '../../../shared/model/api/south-connector.model';
import type { OIBusRecord } from '../../../shared/model/common/content.model';
import type { Page } from '../../../shared/model/common/types';
import type { OIBusSouthType, SouthConnectorManifest, SouthType } from '../../../shared/model/connector/south-manifest.model';
import type { SouthItemSettings, SouthSettings } from '../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult, SouthConnectorMetrics } from '../../../shared/model/domain/engine.model';
import type { PresentedServerIdentity } from '../../../shared/model/domain/server-identity.model';
import type { SouthConnectorItemSearchParam, SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import { OIBusTestingError, OIBusValidationError } from '../../model/types';
import { toServerTrustStateDTO } from '../../service/server-trust.utils';
import type SouthService from '../../service/south.service';
import { toSouthConnectorDTO, toSouthConnectorItemDTO, toSouthConnectorListDTO, toSouthItemGroupDTO } from '../../service/south.service';
import { itemToFlattenedCSV, toItemCsvColumns } from '../../service/utils';
import type { CustomExpressRequest } from '../express';

/**
 * @interface SouthItemTestRequest
 * @description Request body for testing south connector items
 */
interface SouthItemTestRequest {
  /** South connector settings */
  southSettings: SouthSettings;
  /** Item-specific settings */
  itemSettings: SouthItemSettings;
  /** Testing settings including time range */
  testingSettings: SouthConnectorItemTestingSettings;
}

/**
 * @interface SouthDiscoveryQueryTestRequest
 * @description Request body for testing a Configuration Workflow discovery query
 */
interface SouthDiscoveryQueryTestRequest {
  /** South connector settings */
  southSettings: SouthSettings;
  /** The dedicated metadata query to run, as currently typed (before the workflow is saved) */
  query: string;
}

/**
 * @interface SouthWorkflowPreviewRequest
 * @description Request body for previewing a Configuration Workflow as currently edited
 */
interface SouthWorkflowPreviewRequest {
  /** South connector settings, as currently edited */
  southSettings: SouthSettings;
  /** The saved workflow being edited, to classify entries against its previous run - null for a workflow not saved yet */
  workflowId: string | null;
  /** The workflow as currently edited */
  workflow: ConfigurationWorkflowCommandDTO;
}

/**
 * @interface SouthDiscoveredItemsRequest
 * @description Request body for mapping what a discovery scope finds to new items
 */
interface SouthDiscoveredItemsRequest {
  /** South connector settings, as currently edited */
  southSettings: SouthSettings;
  /** What to discover, e.g. `{ nodeIds: [...] }` for nodes picked in the Explore modal */
  discoveryScope: Record<string, unknown>;
  /** Item field path to a constant or a {{field}} expression of the discovered record */
  itemFieldMapping: Record<string, string>;
}

/**
 * @interface SouthCsvImportResponse
 * @description Response for CSV import check operation
 */
interface SouthCsvImportResponse {
  /** Array of valid items that can be imported */
  items: Array<SouthConnectorItemDTO>;
  /** Array of items with errors */
  errors: Array<{ item: Record<string, string>; error: string }>;
}

/**
 * @interface SouthCsvDelimiterRequest
 * @description Request body for CSV delimiter specification
 */
interface SouthCsvDelimiterRequest {
  /** CSV delimiter character */
  delimiter: string;
}

@Route('/api/south')
@Tags('South Connectors')
/**
 * @class SouthConnectorController
 * @description Endpoints for managing south connectors, items, and related operations
 */
export class SouthConnectorController extends Controller {
  /**
   * Retrieves a list of all available south connector types
   * @summary List all south connector types
   * @returns {Promise<Array<SouthType>>} Array of south connector type objects
   */
  @Get('/types')
  listManifest(@Request() request: CustomExpressRequest): Array<SouthType> {
    const southService = request.services.southService as SouthService;
    return southService.listManifest().map(manifest => ({
      id: manifest.id,
      category: manifest.category,
      beta: manifest.beta,
      modes: manifest.modes
    }));
  }

  /**
   * Retrieves a specific south connector manifest by its type
   * @summary Get south connector manifest
   * @returns {Promise<SouthConnectorManifest>} The south connector manifest
   */
  @Get('/manifests/{type}')
  getManifest(@Path() type: OIBusSouthType, @Request() request: CustomExpressRequest): SouthConnectorManifest {
    const southService = request.services.southService as SouthService;
    return southService.getManifest(type);
  }

  /**
   * Retrieves a list of all configured south connectors
   * @summary List all south connectors
   * @returns {Promise<Array<SouthConnectorListDTO>>} Array of south connector objects, with how many items they have
   */
  @Get('/')
  list(@Request() request: CustomExpressRequest): Array<SouthConnectorListDTO> {
    const southService = request.services.southService as SouthService;
    const southConnectors = southService.list();
    return southConnectors.map(connector => toSouthConnectorListDTO(connector, id => request.services.userService.getUserInfo(id)));
  }

  /**
   * Retrieves a specific south connector by its unique identifier
   * @summary Get south connector by ID
   * @returns {Promise<SouthConnectorDTO>} The south connector object
   */
  @Get('/{southId}')
  findById(@Path() southId: string, @Request() request: CustomExpressRequest): SouthConnectorDTO {
    const southService = request.services.southService as SouthService;
    return toSouthConnectorDTO(
      southService.findById(southId),
      id => request.services.userService.getUserInfo(id),
      id => request.services.certificateService.findEntry(id)
    ) as SouthConnectorDTO;
  }

  /**
   * Creates a new south connector with the provided configuration
   * @summary Create south connector
   * @returns {Promise<SouthConnectorDTO>} The created south connector
   */
  @Post('/')
  @SuccessResponse(201, 'Created')
  async create(
    @Body() command: SouthConnectorCommandBodyDTO,
    @Query() duplicate: string | undefined,
    @Request() request: CustomExpressRequest
  ): Promise<SouthConnectorDTO> {
    const southService = request.services.southService as SouthService;
    // The service checks the connector and item settings against the manifest of the South type
    return toSouthConnectorDTO(
      await southService.create(command as SouthConnectorCommandDTO, duplicate || null, request.user.id),
      id => request.services.userService.getUserInfo(id),
      id => request.services.certificateService.findEntry(id)
    ) as SouthConnectorDTO;
  }

  /**
   * Updates an existing south connector configuration
   * @summary Update south connector
   */
  @Put('/{southId}')
  @SuccessResponse(204, 'No Content')
  async update(
    @Path() southId: string,
    @Body() command: SouthConnectorCommandBodyDTO,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const southService = request.services.southService as SouthService;
    // The service checks the connector and item settings against the manifest of the South type
    await southService.update(southId, command as SouthConnectorCommandDTO, request.user.id);
  }

  /**
   * Deletes a south connector by its ID
   * @summary Delete south connector
   */
  @Delete('/{southId}')
  @SuccessResponse(204, 'No Content')
  async delete(@Path() southId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.delete(southId, request.user.id);
  }

  /**
   * Start a south connector
   * @summary Start south connector
   */
  @Post('/{southId}/start')
  @SuccessResponse(204, 'No Content')
  async start(@Path() southId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.start(southId);
  }

  /**
   * Stop a south connector
   * @summary Stop south connector
   */
  @Post('/{southId}/stop')
  @SuccessResponse(204, 'No Content')
  async stop(@Path() southId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.stop(southId);
  }

  /**
   * Retrieves the current metrics of a south connector
   * @summary Get south connector metrics
   * @returns {SouthConnectorMetrics} The south connector metrics
   */
  @Get('/{southId}/metrics')
  getMetrics(@Path() southId: string, @Request() request: CustomExpressRequest): SouthConnectorMetrics {
    return request.services.southService.getSouthMetric(southId);
  }

  /**
   * Resets all metrics for a south connector
   * @summary Reset south connector metrics
   */
  @Post('/{southId}/metrics/reset')
  @SuccessResponse(204, 'No Content')
  async resetSouthMetrics(@Path() southId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const oIBusService = request.services.oIBusService;
    await oIBusService.resetSouthMetrics(southId);
  }

  /**
   * Retrieves the trust of a south connector in the identity of its server, with the identity the connector refused at its
   * last connection (pending, until a user trusts it)
   * @summary Get the trust in the identity of the server
   */
  @Get('/{southId}/server-trust')
  getServerTrust(@Path() southId: string, @Request() request: CustomExpressRequest): ServerTrustStateDTO {
    const southService = request.services.southService as SouthService;
    return toServerTrustStateDTO(southService.getServerTrustState(southId), id => request.services.userService.getUserInfo(id));
  }

  /**
   * Trusts the identity the server of a south connector presents, when its fingerprint is the one given (as the connection
   * test showed it), and restarts the connector
   * @summary Trust the identity of the server
   */
  @Post('/{southId}/server-trust')
  @SuccessResponse(204, 'No Content')
  async trustServerIdentity(
    @Path() southId: string,
    @Body() command: TrustServerIdentityCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const southService = request.services.southService as SouthService;
    try {
      await southService.trustServerIdentity(southId, command.fingerprint, request.user.id);
    } catch (error: unknown) {
      throw error instanceof OIBusValidationError ? error : new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Retrieves the identity the server of a south connector presents with these settings, and how it compares with the
   * identity trusted, without connecting further (no credential is sent). Null when the connector does not check it
   * @summary Retrieve the identity of the server
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the connector, not saved yet
   */
  @Post('/{southId}/test/server-identity')
  async retrieveServerIdentity(
    @Path() southId: string,
    @Query() southType: OIBusSouthType,
    @Body() command: SouthSettings,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string
  ): Promise<PresentedServerIdentity | null> {
    const southService = request.services.southService as SouthService;
    try {
      return await southService.retrieveServerIdentity(southId, southType, command, trustedFingerprint ?? null);
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Tests the connection for a south connector. For a connector checking the identity of its server, the result carries the
   * identity the server presents, and the connection is only tested further when it is trusted
   * @summary Test south connection
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the connector, not saved yet
   * @param withServerIdentity Whether to return the identity of a server not trusted, for the user to review it, instead of failing
   */
  @Post('/{southId}/test/connection')
  async testConnection(
    @Path() southId: string,
    @Query() southType: OIBusSouthType,
    @Body() command: SouthSettings,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string,
    @Query() withServerIdentity?: boolean
  ): Promise<OIBusConnectionTestResult> {
    const southService = request.services.southService as SouthService;
    try {
      return await southService.testSouth(southId, southType, command, trustedFingerprint ?? null, withServerIdentity ?? false);
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Test a south connector item
   * @summary Test south connector item
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the connector, not saved yet
   * @returns {Promise<SouthConnectorItemTestResult>} Raw and (optionally) transformed test results
   */
  @Post('/{southId}/items/test')
  async testItem(
    @Path() southId: string,
    @Query() southType: OIBusSouthType,
    @Query() itemName: string,
    @Body() command: SouthItemTestRequest,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string
  ): Promise<SouthConnectorItemTestResult> {
    const southService = request.services.southService as SouthService;
    try {
      return await southService.testItem(
        southId,
        southType,
        itemName,
        command.southSettings,
        command.itemSettings,
        command.testingSettings,
        undefined,
        trustedFingerprint ?? null
      );
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Test a Configuration Workflow discovery query as currently typed, against an ephemeral or the
   * live connector (mirrors testItem), and return its raw rows
   * @summary Test a discovery query
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the connector, not saved yet
   * @returns {Promise<Array<OIBusRecord>>} The rows returned by the query
   */
  @Post('/{southId}/test/discovery-query')
  async testDiscoveryQuery(
    @Path() southId: string,
    @Query() southType: OIBusSouthType,
    @Body() command: SouthDiscoveryQueryTestRequest,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string
  ): Promise<Array<OIBusRecord>> {
    const southService = request.services.southService as SouthService;
    try {
      return await southService.testDiscoveryQuery(southId, southType, command.southSettings, command.query, trustedFingerprint ?? null);
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Dry-runs a configuration workflow as currently edited (possibly never saved) against the south
   * connector settings as currently edited: identical discovery and classification as a real run, but
   * nothing is written. Used from the south connector edit page, where workflows can be previewed but not run.
   * @summary Preview a configuration workflow before saving it
   * @param southId The south connector id, or "create" for a connector not created yet
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the connector, not saved yet
   * @returns {Promise<WorkflowPreviewResultDTO>} What a run would find and how it would classify it
   */
  @Post('/{southId}/test/workflow-preview')
  async testWorkflowPreview(
    @Path() southId: string,
    @Query() southType: OIBusSouthType,
    @Body() command: SouthWorkflowPreviewRequest,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string
  ): Promise<WorkflowPreviewResultDTO> {
    try {
      return await request.services.configurationWorkflowRunService.previewCommand(
        southId,
        southType,
        command.southSettings,
        command.workflowId,
        command.workflow,
        trustedFingerprint ?? null
      );
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Discovers what a scope holds (e.g. nodes picked in the Explore modal) against the south connector settings
   * as currently edited, and maps every record to a new item, as a configuration workflow would. Nothing is saved.
   * @summary Map discovered records to new items
   * @param southId The south connector id, or "create" for a connector not created yet
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the connector, not saved yet
   * @returns {Promise<Array<SouthConnectorItemCommandDTO>>} One item to create per discovered record
   */
  @Post('/{southId}/test/discovered-items')
  async discoverItems(
    @Path() southId: string,
    @Query() southType: OIBusSouthType,
    @Body() command: SouthDiscoveredItemsRequest,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string
  ): Promise<Array<SouthConnectorItemCommandDTO>> {
    try {
      return await request.services.configurationWorkflowRunService.discoverItems(
        southId,
        southType,
        command.southSettings,
        command.discoveryScope,
        command.itemFieldMapping,
        trustedFingerprint ?? null
      );
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Start an interactive explore session for a south connector
   * @summary Start south explore session
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the connector, not saved yet
   */
  @Post('/{southId}/explore')
  async startExplore(
    @Path() southId: string,
    @Query() southType: OIBusSouthType,
    @Body() command: SouthSettings,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string
  ): Promise<SouthExploreStartResult> {
    const southService = request.services.southService as SouthService;
    try {
      return await southService.startExplore(southId, southType, command, trustedFingerprint ?? null);
    } catch (error: unknown) {
      // Keeps why the data source could not be explored
      throw error instanceof OIBusTestingError ? error : new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Browse (expand) an entry within an explore session
   * @summary Browse south explore session
   */
  @Put('/{southId}/explore/{sessionId}')
  async browseExplore(
    @Path('southId') _southId: string,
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
   * Close an explore session
   * @summary Close south explore session
   */
  @Delete('/{southId}/explore/{sessionId}')
  async closeExplore(
    @Path('southId') _southId: string,
    @Path() sessionId: string,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.closeExplore(sessionId);
  }

  /**
   * List all items for a south connector
   * @summary List south connector items
   * @returns {Promise<Array<SouthConnectorItemDTO>>} Array of south connector item objects
   */
  @Get('/{southId}/items/list')
  listItems(@Path() southId: string, @Request() request: CustomExpressRequest): Array<SouthConnectorItemDTO> {
    const southService = request.services.southService as SouthService;
    const southConnector = southService.findById(southId);
    const southItems = southService.listItems(southId);
    return southItems.map(
      item =>
        toSouthConnectorItemDTO(item, southConnector.type, id => request.services.userService.getUserInfo(id)) as SouthConnectorItemDTO
    );
  }

  /**
   * Searches for items in a south connector with optional filtering
   * @summary Search south connector items
   * @returns {Promise<Page<SouthConnectorItemDTO>>} Paginated list of items
   */
  @Get('/{southId}/items/search')
  async searchItems(
    @Path() southId: string,
    @Query() name: string | undefined,
    @Query() scanModeId: string | undefined,
    @Query() enabled: boolean | undefined,
    @Query() page = 0,
    @Request() request: CustomExpressRequest
  ): Promise<Page<SouthConnectorItemDTO>> {
    const southService = request.services.southService as SouthService;
    const southConnector = southService.findById(southId);
    const searchParams: SouthConnectorItemSearchParam = {
      name,
      scanModeId,
      enabled,
      page: page ? parseInt(page.toString(), 10) : 0
    };
    const pageResult = await southService.searchItems(southId, searchParams);
    return {
      content: pageResult.content.map(
        item =>
          toSouthConnectorItemDTO(item, southConnector.type, id => request.services.userService.getUserInfo(id)) as SouthConnectorItemDTO
      ),
      totalElements: pageResult.totalElements,
      size: pageResult.size,
      number: pageResult.number,
      totalPages: pageResult.totalPages
    };
  }

  /**
   * Retrieves a specific item from a south connector
   * @summary Get south connector item
   * @returns {Promise<SouthConnectorItemDTO>} The south connector item
   */
  @Get('/{southId}/items/{itemId}')
  findItemById(@Path() southId: string, @Path() itemId: string, @Request() request: CustomExpressRequest): SouthConnectorItemDTO {
    const southService = request.services.southService as SouthService;
    const southConnector = southService.findById(southId);
    const item = southService.findItemById(southId, itemId);
    return toSouthConnectorItemDTO(item, southConnector.type, id => request.services.userService.getUserInfo(id)) as SouthConnectorItemDTO;
  }

  /**
   * Retrieves the last cached value for a specific item, and its group's last tracked value when grouped
   * @summary Get item last value
   * @returns {Promise<SouthItemLastValueResponse>} The item's own last cached value, plus the group's last value when grouped
   */
  @Get('/{southId}/items/{itemId}/last-value')
  getItemLastValue(@Path() southId: string, @Path() itemId: string, @Request() request: CustomExpressRequest): SouthItemLastValueResponse {
    const southService = request.services.southService as SouthService;
    return southService.getItemLastValue(southId, itemId);
  }

  /**
   * Creates a new item in a south connector
   * @summary Create south connector item
   * @returns {Promise<SouthConnectorItemDTO>} The created item
   */
  @Post('/{southId}/items')
  @SuccessResponse(201, 'Created')
  async createItem(
    @Path() southId: string,
    @Body() command: SouthConnectorItemCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<SouthConnectorItemDTO> {
    const southService = request.services.southService as SouthService;
    const southConnector = southService.findById(southId);
    const item = await southService.createItem(southId, command, request.user.id);
    return toSouthConnectorItemDTO(item, southConnector.type, id => request.services.userService.getUserInfo(id)) as SouthConnectorItemDTO;
  }

  /**
   * Updates an existing item in a south connector
   * @summary Update south connector item
   */
  @Put('/{southId}/items/{itemId}')
  @SuccessResponse(204, 'No Content')
  async updateItem(
    @Path() southId: string,
    @Path() itemId: string,
    @Body() requestBody: SouthConnectorItemCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.updateItem(southId, itemId, requestBody, request.user.id);
  }

  /**
   * Enable a south connector item
   * @summary Enable south connector item
   */
  @Post('/{southId}/items/{itemId}/enable')
  @SuccessResponse(204, 'No Content')
  async enableItem(@Path() southId: string, @Path() itemId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.enableItem(southId, itemId);
  }

  /**
   * Disable a south connector item
   * @summary Disable south connector item
   */
  @Post('/{southId}/items/{itemId}/disable')
  @SuccessResponse(204, 'No Content')
  async disableItem(@Path() southId: string, @Path() itemId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.disableItem(southId, itemId);
  }

  /**
   * Enable a list of south connector items
   * @summary Enable south connector items
   */
  @Post('/{southId}/items/enable')
  @SuccessResponse(204, 'No Content')
  async enableItems(
    @Path() southId: string,
    @Body() command: { itemIds: Array<string> },
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.enableItems(southId, command.itemIds);
  }

  /**
   * Disable a list of south connector items
   * @summary Disable south connector items
   */
  @Post('/{southId}/items/disable')
  @SuccessResponse(204, 'No Content')
  async disableItems(
    @Path() southId: string,
    @Body() command: { itemIds: Array<string> },
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.disableItems(southId, command.itemIds);
  }

  /**
   * Delete a south item
   * @summary Delete south item
   */
  @Delete('/{southId}/items/{itemId}')
  @SuccessResponse(204, 'No Content')
  async deleteItem(@Path() southId: string, @Path() itemId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.deleteItem(southId, itemId, request.user.id);
  }

  /**
   * Delete a list of south connector items
   * @summary Delete south connector items
   */
  @Post('/{southId}/items/delete')
  @SuccessResponse(204, 'No Content')
  async deleteItems(
    @Path() southId: string,
    @Body() command: { itemIds: Array<string> },
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.deleteItems(southId, command.itemIds, request.user.id);
  }

  /**
   * Deletes all items from a south connector
   * @summary Delete all south connector items
   */
  @Delete('/{southId}/items')
  @SuccessResponse(204, 'No Content')
  async deleteAllItems(@Path() southId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.deleteAllItems(southId, request.user.id);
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
      const items: Array<SouthConnectorItemDTO> = JSON.parse(fileContent).map((item: Record<string, string>) => {
        item.scanMode = item.scanModeName;
        delete item.scanModeName;
        return item;
      });
      const southService = request.services.southService as SouthService;
      const manifest = southService.getManifest(southType);
      const csv = itemToFlattenedCSV(items, delimiter, manifest.items.rootAttribute, toItemCsvColumns(manifest));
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
   * Exports all items from a history query as a CSV file
   * @summary Export items to CSV
   * @responseHeader Content-Type text/csv; charset=utf-8
   * @responseHeader Content-Disposition attachment; filename=items.csv
   */
  @Post('/{southId}/items/export')
  exportItems(@Path() southId: string, @Body() command: SouthCsvDelimiterRequest, @Request() request: CustomExpressRequest): void {
    const southService = request.services.southService as SouthService;
    const southConnector = southService.findById(southId);
    const manifest = southService.getManifest(southConnector.type);
    const csv = itemToFlattenedCSV(
      southConnector.items.map(
        item =>
          toSouthConnectorItemDTO(item, southConnector.type, id => request.services.userService.getUserInfo(id)) as SouthConnectorItemDTO
      ),
      command.delimiter,
      manifest.items.rootAttribute,
      toItemCsvColumns(manifest)
    );
    request.res!.attachment('items.csv');
    request.res!.contentType('text/csv; charset=utf-8');
    request.res!.status(200).send(csv);
  }

  /**
   * Validates a CSV file before import and checks for conflicts with existing items
   * @summary Check CSV import
   * @param groupNames The names of the groups of the connector, as a JSON array: a row of a group missing from it, without
   * scan mode, is rejected when no row gives that group a scan mode to create it with. Not checked when absent
   * @returns {Promise<SouthCsvImportResponse>} Import validation results
   */
  @Post('/{southType}/items/import/check')
  async checkImportItems(
    @Path() southType: string,
    @FormField() delimiter: string,
    @FormField() deleteItemsNotPresent: string,
    @UploadedFile('itemsToImport') itemsToImportFile: Express.Multer.File,
    @UploadedFile('currentItems') currentItemsFile: Express.Multer.File,
    @Request() request: CustomExpressRequest,
    @FormField() groupNames?: string
  ): Promise<SouthCsvImportResponse> {
    const southService = request.services.southService as SouthService;

    if (!itemsToImportFile || !currentItemsFile || !itemsToImportFile.path || !currentItemsFile.path) {
      throw new OIBusValidationError('Missing "itemsToImport" or "currentItems"');
    }

    try {
      const itemsToImportContent = await fs.readFile(itemsToImportFile.path, 'utf8');
      const existingItems =
        deleteItemsNotPresent === 'true'
          ? []
          : (JSON.parse(await fs.readFile(currentItemsFile.path, 'utf8')) as Array<SouthConnectorItemDTO>);
      // the names of the groups of the connector (a JSON array), to tell the rows of a group the import cannot create
      const existingGroupNames = groupNames ? (JSON.parse(groupNames) as Array<string>) : null;
      return await southService.checkImportItems(southType, itemsToImportContent, delimiter, existingItems, existingGroupNames);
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
   * Imports items from a CSV file into a history query
   * @summary Import items from CSV
   */
  @Post('/{southId}/items/import')
  @SuccessResponse(204, 'No Content')
  async importItems(
    @Path() southId: string,
    @UploadedFile('items') itemsFile: Express.Multer.File,
    @FormField() deleteItemsNotPresent: string,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const southService = request.services.southService as SouthService;
    if (!itemsFile || !itemsFile.path) {
      throw new OIBusValidationError('Missing file "items"');
    }
    try {
      const fileContent = await fs.readFile(itemsFile.path, 'utf8');
      const items: Array<SouthConnectorItemCommandDTO> = JSON.parse(fileContent);
      await southService.importItems(southId, items, request.user.id, deleteItemsNotPresent === 'true');
    } finally {
      try {
        await fs.unlink(itemsFile.path);
      } catch {
        // catch the error but don't fail the request
      }
    }
  }

  /**
   * Lists all groups for a south connector
   * @summary List south item groups
   * @returns {Promise<Array<SouthItemGroupDTO>>} Array of group objects
   */
  @Get('/{southId}/groups')
  listGroups(@Path() southId: string, @Request() request: CustomExpressRequest): Array<SouthItemGroupDTO> {
    const southService = request.services.southService as SouthService;
    return southService.getGroups(southId).map(group => toSouthItemGroupDTO(group, id => request.services.userService.getUserInfo(id)));
  }

  /**
   * Gets a specific group by ID
   * @summary Get south item group
   * @returns {Promise<SouthItemGroupDTO>} The group object
   */
  @Get('/{southId}/groups/{groupId}')
  getGroup(@Path() southId: string, @Path() groupId: string, @Request() request: CustomExpressRequest): SouthItemGroupDTO {
    const southService = request.services.southService as SouthService;
    return toSouthItemGroupDTO(southService.getGroup(southId, groupId), id => request.services.userService.getUserInfo(id));
  }

  /**
   * Creates a new group for a south connector
   * @summary Create south item group
   * @returns {Promise<SouthItemGroupDTO>} The created group
   */
  @Post('/{southId}/groups')
  @SuccessResponse(201, 'Created')
  createGroup(
    @Path() southId: string,
    @Body() command: SouthItemGroupCommandDTO,
    @Request() request: CustomExpressRequest
  ): SouthItemGroupDTO {
    const southService = request.services.southService as SouthService;
    return toSouthItemGroupDTO(southService.createGroup(southId, command, request.user.id), id =>
      request.services.userService.getUserInfo(id)
    );
  }

  /**
   * Updates an existing group
   * @summary Update south item group
   */
  @Put('/{southId}/groups/{groupId}')
  @SuccessResponse(204, 'No Content')
  async updateGroup(
    @Path() southId: string,
    @Path() groupId: string,
    @Body() command: SouthItemGroupCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.updateGroup(southId, groupId, request.user.id, command);
  }

  /**
   * Deletes a group
   * @summary Delete south item group
   */
  @Delete('/{southId}/groups/{groupId}')
  @SuccessResponse(204, 'No Content')
  async deleteGroup(@Path() southId: string, @Path() groupId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.deleteGroup(southId, groupId, request.user.id);
  }

  /**
   * Moves items to a group (or removes them from a group if groupId is null)
   * @summary Move items to group
   */
  @Post('/{southId}/items/move-to-group')
  @SuccessResponse(204, 'No Content')
  async moveItemsToGroup(
    @Path() southId: string,
    @Body() body: { itemIds: Array<string>; groupId: string | null },
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.moveItemsToGroup(southId, body.itemIds, body.groupId, request.user.id);
  }
}
