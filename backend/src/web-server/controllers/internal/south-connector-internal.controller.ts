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

import type { ConfigurationWorkflowCommandDTO, WorkflowPreviewResultDTO } from '../../../../shared/model/api/configuration-workflow.model';
import type {
  SouthConnectorItemCommandDTO,
  SouthConnectorItemDTO,
  SouthConnectorItemTestResult
} from '../../../../shared/model/api/south-connector.model';
import type { OIBusRecord } from '../../../../shared/model/common/content.model';
import type { OIBusSouthType, SouthConnectorManifest, SouthType } from '../../../../shared/model/connector/south-manifest.model';
import type { SouthItemSettings, SouthSettings } from '../../../../shared/model/connector/south-settings.model';
import type { OIBusConnectionTestResult } from '../../../../shared/model/domain/engine.model';
import type { PresentedServerIdentity } from '../../../../shared/model/domain/server-identity.model';
import type { SouthConnectorItemTestingSettings } from '../../../../shared/model/domain/south-connector.model';
import type { ServerTrustStateDTO, TrustServerIdentityCommandDTO } from '../../../../shared/model/internal/server-identity.model';
import type {
  SouthExploreBrowseCommand,
  SouthExploreBrowseResult,
  SouthExploreStartResult
} from '../../../../shared/model/internal/south-connector.model';

import { OIBusTestingError, OIBusValidationError } from '../../../model/types';
import { toServerTrustStateDTO } from '../../../service/server-trust.utils';
import type SouthService from '../../../service/south.service';
import { itemToFlattenedCSV, toItemCsvColumns } from '../../../service/utils';
import type { CustomExpressRequest } from '../../express';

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

@Route('/internal/api/south')
@Hidden()
/**
 * @class SouthConnectorInternalController
 * @description Endpoints the web UI uses for the South connectors: an internal API, changing without notice
 */
export class SouthConnectorInternalController extends Controller {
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
   * Resets all metrics for a south connector
   * @summary Reset south connector metrics
   */
  @Post('/{southId}/metrics/reset')
  @SuccessResponse(204, 'No Content')
  async resetSouthMetrics(@Path() southId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const oIBusService = request.services.oIBusService;
    await oIBusService.resetSouthMetrics(southId);
  }
}
