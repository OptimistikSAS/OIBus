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
  HistoryQueryCommandBodyDTO,
  HistoryQueryCommandDTO,
  HistoryQueryDTO,
  HistoryQueryItemCommandDTO,
  HistoryQueryItemDTO,
  HistoryQueryLightDTO
} from '../../../shared/model/api/history-query.model';
import type { HistoryTransformerDTOWithOptions } from '../../../shared/model/api/transformer.model';
import type { Page } from '../../../shared/model/common/types';
import type { HistoryQueryMetrics } from '../../../shared/model/domain/engine.model';
import type { HistoryQueryItemSearchParam } from '../../../shared/model/domain/history-query.model';

import type { HistoryTransformerWithOptions } from '../../model/transformer.model';
import { OIBusValidationError } from '../../model/types';
import type HistoryQueryService from '../../service/history-query.service';
import { toHistoryQueryDTO, toHistoryQueryItemDTO, toHistoryQueryLightDTO } from '../../service/history-query.service';
import type SouthService from '../../service/south.service';
import { itemToFlattenedCSV } from '../../service/utils';
import { SECURITY_SCHEME } from '../authentication';
import type { CustomExpressRequest } from '../express';

/**
 * @interface HistoryCsvDelimiterRequest
 * @description Request body for CSV delimiter specification
 */
interface HistoryCsvDelimiterRequest {
  /** CSV delimiter character */
  delimiter: string;
}

@Route('/api/history')
@Tags('History Queries')
/**
 * @class HistoryQueryController
 * @description Endpoints for managing history queries, items, and cache operations
 * @tags HistoryQueries
 */
export class HistoryQueryController extends Controller {
  /**
   * Retrieves a list of all configured history queries
   * @summary List all history queries
   * @returns {Promise<Array<HistoryQueryLightDTO>>} Array of history query objects
   */
  @Get('/')
  @Security(SECURITY_SCHEME, ['read:config'])
  list(@Request() request: CustomExpressRequest): Array<HistoryQueryLightDTO> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    const historyQueries = historyQueryService.list();
    return historyQueries.map(historyQuery =>
      toHistoryQueryLightDTO(
        historyQuery,
        id => request.services.userService.getUserInfo(id),
        id => historyQueryService.getHistoryMetric(id)
      )
    );
  }

  /**
   * Retrieves a specific history query by its unique identifier
   * @summary Get history query by ID
   * @returns {Promise<HistoryQueryDTO>} The history query object
   */
  @Get('/{historyId}')
  @Security(SECURITY_SCHEME, ['read:config'])
  findById(@Path() historyId: string, @Request() request: CustomExpressRequest): HistoryQueryDTO {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    return toHistoryQueryDTO(
      historyQueryService.findById(historyId),
      id => request.services.userService.getUserInfo(id),
      id => request.services.certificateService.findEntry(id)
    ) as HistoryQueryDTO;
  }

  /**
   * Creates a new history query with the provided configuration
   * @summary Create history query
   * @returns {Promise<HistoryQueryDTO>} The created history query
   */
  @Post('/')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(201, 'Created')
  async create(
    @Body() command: HistoryQueryCommandBodyDTO,
    @Query() fromSouth: string | undefined,
    @Query() fromNorth: string | undefined,
    @Query() duplicate: string | undefined,
    @Request() request: CustomExpressRequest
  ): Promise<HistoryQueryDTO> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    // The service checks the settings against the manifests of the South and North types
    const historyQuery = await historyQueryService.create(
      command as HistoryQueryCommandDTO,
      fromSouth,
      fromNorth,
      duplicate,
      request.user.id
    );
    return toHistoryQueryDTO(
      historyQuery,
      id => request.services.userService.getUserInfo(id),
      id => request.services.certificateService.findEntry(id)
    ) as HistoryQueryDTO;
  }

  /**
   * Updates an existing history query configuration
   * @summary Update history query
   */
  @Put('/{historyId}')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async update(
    @Path() historyId: string,
    @Body() command: HistoryQueryCommandBodyDTO,
    @Query() resetCache: string | undefined,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    // The service checks the settings against the manifests of the South and North types
    await historyQueryService.update(historyId, command as HistoryQueryCommandDTO, resetCache === 'true', request.user.id);
  }

  /**
   * Deletes a history query by its ID
   * @summary Delete history query
   */
  @Delete('/{historyId}')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async delete(@Path() historyId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    await historyQueryService.delete(historyId, request.user.id);
  }

  /**
   * Starts a history query
   * @summary Start history query
   */
  @Post('/{historyId}/start')
  @Security(SECURITY_SCHEME, ['operate:oibus'])
  @SuccessResponse(204, 'No Content')
  async start(@Path() historyId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    await historyQueryService.start(historyId, request.user.id);
  }

  /**
   * Pause a history query
   * @summary Pause history query
   */
  @Post('/{historyId}/pause')
  @Security(SECURITY_SCHEME, ['operate:oibus'])
  @SuccessResponse(204, 'No Content')
  async pause(@Path() historyId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    await historyQueryService.pause(historyId, request.user.id);
  }

  /**
   * Retrieves the current metrics of a history query
   * @summary Get history query metrics
   * @returns {HistoryQueryMetrics} The history query metrics
   */
  @Get('/{historyId}/metrics')
  @Security(SECURITY_SCHEME, ['read:metrics'])
  getMetrics(@Path() historyId: string, @Request() request: CustomExpressRequest): HistoryQueryMetrics {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    return historyQueryService.getHistoryMetric(historyId);
  }

  /**
   * List all items for a history query
   * @summary List history query items
   * @returns {Promise<Array<HistoryQueryItemDTO>>} List of items
   */
  @Get('/{historyId}/items/list')
  @Security(SECURITY_SCHEME, ['read:config'])
  listItems(@Path() historyId: string, @Request() request: CustomExpressRequest): Array<HistoryQueryItemDTO> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    const historyQuery = historyQueryService.findById(historyId);
    const items = historyQueryService.listItems(historyId);
    return items.map(
      item => toHistoryQueryItemDTO(item, historyQuery.southType, id => request.services.userService.getUserInfo(id)) as HistoryQueryItemDTO
    );
  }

  /**
   * Searches for items in a history query with optional filtering
   * @summary Search history query items
   * @returns {Promise<Page<HistoryQueryItemDTO>>} Paginated list of items
   */
  @Get('/{historyId}/items/search')
  @Security(SECURITY_SCHEME, ['read:config'])
  async searchItems(
    @Path() historyId: string,
    @Query() name: string | undefined,
    @Query() enabled: boolean | undefined,
    @Query() page = 0,
    @Request() request: CustomExpressRequest
  ): Promise<Page<HistoryQueryItemDTO>> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    const historyQuery = historyQueryService.findById(historyId);
    const searchParams: HistoryQueryItemSearchParam = {
      name,
      enabled,
      page: page ? parseInt(page.toString(), 10) : 0
    };
    const pageResult = await historyQueryService.searchItems(historyId, searchParams);
    return {
      content: pageResult.content.map(
        item =>
          toHistoryQueryItemDTO(item, historyQuery.southType, id => request.services.userService.getUserInfo(id)) as HistoryQueryItemDTO
      ),
      totalElements: pageResult.totalElements,
      size: pageResult.size,
      number: pageResult.number,
      totalPages: pageResult.totalPages
    };
  }

  /**
   * Retrieves a specific item from a history query
   * @summary Get history query item
   * @returns {Promise<HistoryQueryItemDTO>} The history query item
   */
  @Get('/{historyId}/items/{itemId}')
  @Security(SECURITY_SCHEME, ['read:config'])
  findItemById(@Path() historyId: string, @Path() itemId: string, @Request() request: CustomExpressRequest): HistoryQueryItemDTO {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    const historyQuery = historyQueryService.findById(historyId);
    const historyQueryItem = historyQueryService.findItemById(historyId, itemId);
    return toHistoryQueryItemDTO(historyQueryItem, historyQuery.southType, id =>
      request.services.userService.getUserInfo(id)
    ) as HistoryQueryItemDTO;
  }

  /**
   * Creates a new item in a history query
   * @summary Create history query item
   * @returns {Promise<HistoryQueryItemDTO>} The created item
   */
  @Post('/{historyId}/items')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(201, 'Created')
  async createItem(
    @Path() historyId: string,
    @Body() command: HistoryQueryItemCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<HistoryQueryItemDTO> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    const historyQuery = historyQueryService.findById(historyId);
    const item = await historyQueryService.createItem(historyId, command, request.user.id);
    return toHistoryQueryItemDTO(item, historyQuery.southType, id => request.services.userService.getUserInfo(id)) as HistoryQueryItemDTO;
  }

  /**
   * Updates an existing item in a history query
   * @summary Update history query item
   */
  @Put('/{historyId}/items/{itemId}')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async updateItem(
    @Path() historyId: string,
    @Path() itemId: string,
    @Body() command: HistoryQueryItemCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    await historyQueryService.updateItem(historyId, itemId, command, request.user.id);
  }

  /**
   * Enable a history query item
   * @summary Enable history query item
   */
  @Post('/{historyId}/items/{itemId}/enable')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async enableItem(@Path() historyId: string, @Path() itemId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    await historyQueryService.enableItem(historyId, itemId, request.user.id);
  }

  /**
   * Disable a history query item
   * @summary Disable history query item
   */
  @Post('/{historyId}/items/{itemId}/disable')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async disableItem(@Path() historyId: string, @Path() itemId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    await historyQueryService.disableItem(historyId, itemId, request.user.id);
  }

  /**
   * Enable a list of history query items
   * @summary Enable history query items
   */
  @Post('/{historyId}/items/enable')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async enableItems(
    @Path() historyId: string,
    @Body() command: { itemIds: Array<string> },
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    await historyQueryService.enableItems(historyId, command.itemIds, request.user.id);
  }

  /**
   * Disable a list of history query items
   * @summary Disable history query items
   */
  @Post('/{historyId}/items/disable')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async disableItems(
    @Path() historyId: string,
    @Body() command: { itemIds: Array<string> },
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    await historyQueryService.disableItems(historyId, command.itemIds, request.user.id);
  }

  /**
   * Delete a history query item
   * @summary Delete history query item
   */
  @Delete('/{historyId}/items/{itemId}')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async deleteItem(@Path() historyId: string, @Path() itemId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    await historyQueryService.deleteItem(historyId, itemId, request.user.id);
  }

  /**
   * Delete a list of history query items
   * @summary Delete history query items
   */
  @Post('/{historyId}/items/delete')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async deleteItems(
    @Path() historyId: string,
    @Body() command: { itemIds: Array<string> },
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    await historyQueryService.deleteItems(historyId, command.itemIds, request.user.id);
  }

  /**
   * Delete all items from a history query
   * @summary Delete all items
   */
  @Delete('/{historyId}/items')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async deleteAllItems(@Path() historyId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    await historyQueryService.deleteAllItems(historyId, request.user.id);
  }

  /**
   * Exports all items from a history query as a CSV file
   * @summary Export items to CSV
   * @responseHeader Content-Type text/csv; charset=utf-8
   * @responseHeader Content-Disposition attachment; filename=items.csv
   */
  @Post('/{historyId}/items/export')
  @Security(SECURITY_SCHEME, ['read:config'])
  exportItems(@Path() historyId: string, @Body() command: HistoryCsvDelimiterRequest, @Request() request: CustomExpressRequest): void {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    const southService = request.services.southService as SouthService;
    const historyQuery = historyQueryService.findById(historyId);
    const itemSettingsSchema = southService.getManifest(historyQuery.southType).items.rootAttribute;
    const csv = itemToFlattenedCSV(
      historyQuery.items.map(
        item =>
          toHistoryQueryItemDTO(item, historyQuery.southType, id => request.services.userService.getUserInfo(id)) as HistoryQueryItemDTO
      ),
      command.delimiter,
      itemSettingsSchema
    );
    request.res!.attachment('items.csv');
    request.res!.contentType('text/csv; charset=utf-8');
    request.res!.status(200).send(csv);
  }

  /**
   * Imports items from a CSV file into a history query
   * @summary Import items from CSV
   */
  @Post('/{historyId}/items/import')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async importItems(
    @Path() historyId: string,
    @UploadedFile('items') itemsFile: Express.Multer.File,
    @FormField() deleteItemsNotPresent: string,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    if (!itemsFile || !itemsFile.path) {
      throw new OIBusValidationError('Missing file "items"');
    }
    try {
      const fileContent = await fs.readFile(itemsFile.path, 'utf8');
      const items: Array<HistoryQueryItemCommandDTO> = JSON.parse(fileContent);
      await historyQueryService.importItems(historyId, items, request.user.id, deleteItemsNotPresent === 'true');
    } finally {
      try {
        await fs.unlink(itemsFile.path);
      } catch {
        // catch the error but don't fail the request
      }
    }
  }

  /**
   * Adds or updates a transformer configuration for a history query
   * @summary Add/edit transformer
   */
  @Post('/{historyId}/transformers')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async addOrEditTransformer(
    @Path() historyId: string,
    @Body() command: HistoryTransformerDTOWithOptions,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    await historyQueryService.addOrEditTransformer(historyId, command as unknown as HistoryTransformerWithOptions, request.user.id);
  }

  /**
   * Remove a transformer from a history query
   * @summary Remove transformer
   */
  @Delete('/{historyId}/transformers/{transformerId}')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async removeTransformer(
    @Path() historyId: string,
    @Path() transformerId: string,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const historyQueryService = request.services.historyQueryService as HistoryQueryService;
    await historyQueryService.removeTransformer(historyId, transformerId, request.user.id);
  }
}
