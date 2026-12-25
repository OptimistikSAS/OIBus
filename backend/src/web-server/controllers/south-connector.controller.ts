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
  Security,
  SuccessResponse,
  Tags,
  UploadedFile
} from '@tsoa/runtime';

import type {
  SouthConnectorCommandBodyDTO,
  SouthConnectorCommandDTO,
  SouthConnectorDTO,
  SouthConnectorItemCommandDTO,
  SouthConnectorItemDTO,
  SouthConnectorListDTO,
  SouthItemGroupCommandDTO,
  SouthItemGroupDTO,
  SouthItemLastValueResponse
} from '../../../shared/model/api/south-connector.model';
import type { Page } from '../../../shared/model/common/types';
import type { SouthConnectorMetrics } from '../../../shared/model/domain/engine.model';
import type { SouthConnectorItemSearchParam } from '../../../shared/model/domain/south-connector.model';

import { OIBusValidationError } from '../../model/types';
import type SouthService from '../../service/south.service';
import { toSouthConnectorDTO, toSouthConnectorItemDTO, toSouthConnectorListDTO, toSouthItemGroupDTO } from '../../service/south.service';
import { itemToFlattenedCSV, toItemCsvColumns } from '../../service/utils';
import { SECURITY_SCHEME } from '../authentication';
import type { CustomExpressRequest } from '../express';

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
   * Retrieves a list of all configured south connectors
   * @summary List all south connectors
   * @returns {Promise<Array<SouthConnectorListDTO>>} Array of south connector objects, with how many items they have
   */
  @Get('/')
  @Security(SECURITY_SCHEME, ['read:config'])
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
  @Security(SECURITY_SCHEME, ['read:config'])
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
  @Security(SECURITY_SCHEME, ['write:data-flow'])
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
  @Security(SECURITY_SCHEME, ['write:data-flow'])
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
  @Security(SECURITY_SCHEME, ['write:data-flow'])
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
  @Security(SECURITY_SCHEME, ['operate:oibus'])
  @SuccessResponse(204, 'No Content')
  async start(@Path() southId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.start(southId, request.user.id);
  }

  /**
   * Stop a south connector
   * @summary Stop south connector
   */
  @Post('/{southId}/stop')
  @Security(SECURITY_SCHEME, ['operate:oibus'])
  @SuccessResponse(204, 'No Content')
  async stop(@Path() southId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.stop(southId, request.user.id);
  }

  /**
   * Retrieves the current metrics of a south connector
   * @summary Get south connector metrics
   * @returns {SouthConnectorMetrics} The south connector metrics
   */
  @Get('/{southId}/metrics')
  @Security(SECURITY_SCHEME, ['read:metrics'])
  getMetrics(@Path() southId: string, @Request() request: CustomExpressRequest): SouthConnectorMetrics {
    return request.services.southService.getSouthMetric(southId);
  }

  /**
   * List all items for a south connector
   * @summary List south connector items
   * @returns {Promise<Array<SouthConnectorItemDTO>>} Array of south connector item objects
   */
  @Get('/{southId}/items/list')
  @Security(SECURITY_SCHEME, ['read:config'])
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
  @Security(SECURITY_SCHEME, ['read:config'])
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
  @Security(SECURITY_SCHEME, ['read:config'])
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
  @Security(SECURITY_SCHEME, ['read:data'])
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
  @Security(SECURITY_SCHEME, ['write:data-flow'])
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
  @Security(SECURITY_SCHEME, ['write:data-flow'])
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
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async enableItem(@Path() southId: string, @Path() itemId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.enableItem(southId, itemId, request.user.id);
  }

  /**
   * Disable a south connector item
   * @summary Disable south connector item
   */
  @Post('/{southId}/items/{itemId}/disable')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async disableItem(@Path() southId: string, @Path() itemId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.disableItem(southId, itemId, request.user.id);
  }

  /**
   * Enable a list of south connector items
   * @summary Enable south connector items
   */
  @Post('/{southId}/items/enable')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async enableItems(
    @Path() southId: string,
    @Body() command: { itemIds: Array<string> },
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.enableItems(southId, command.itemIds, request.user.id);
  }

  /**
   * Disable a list of south connector items
   * @summary Disable south connector items
   */
  @Post('/{southId}/items/disable')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async disableItems(
    @Path() southId: string,
    @Body() command: { itemIds: Array<string> },
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.disableItems(southId, command.itemIds, request.user.id);
  }

  /**
   * Delete a south item
   * @summary Delete south item
   */
  @Delete('/{southId}/items/{itemId}')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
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
  @Security(SECURITY_SCHEME, ['write:data-flow'])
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
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async deleteAllItems(@Path() southId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const southService = request.services.southService as SouthService;
    await southService.deleteAllItems(southId, request.user.id);
  }

  /**
   * Exports all items from a history query as a CSV file
   * @summary Export items to CSV
   * @responseHeader Content-Type text/csv; charset=utf-8
   * @responseHeader Content-Disposition attachment; filename=items.csv
   */
  @Post('/{southId}/items/export')
  @Security(SECURITY_SCHEME, ['read:config'])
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
   * Imports items from a CSV file into a history query
   * @summary Import items from CSV
   */
  @Post('/{southId}/items/import')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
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
  @Security(SECURITY_SCHEME, ['read:config'])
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
  @Security(SECURITY_SCHEME, ['read:config'])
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
  @Security(SECURITY_SCHEME, ['write:data-flow'])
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
  @Security(SECURITY_SCHEME, ['write:data-flow'])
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
  @Security(SECURITY_SCHEME, ['write:data-flow'])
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
  @Security(SECURITY_SCHEME, ['write:data-flow'])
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
