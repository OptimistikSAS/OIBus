import { Body, Controller, Delete, Get, Path, Post, Put, Query, Request, Route, Security, SuccessResponse, Tags } from '@tsoa/runtime';

import type { CustomTransformerCommandDTO, CustomTransformerDTO, TransformerDTO } from '../../../shared/model/api/transformer.model';
import type { OIBusDataType } from '../../../shared/model/common/content.model';
import type { Page } from '../../../shared/model/common/types';
import type { TransformerSearchParam } from '../../../shared/model/domain/transformer.model';

import { toTransformerDTO } from '../../service/transformer.service';
import { SECURITY_SCHEME } from '../authentication';
import type { CustomExpressRequest } from '../express';

@Route('/api/transformers')
@Tags('Transformers')
/**
 * Transformer Management API
 * @description Endpoints for managing data transformers used to convert data between different formats
 */
export class TransformerController extends Controller {
  /**
   * Searches for transformers with optional filtering by type, input type, and output type
   * @summary Search transformers
   * @returns {Promise<Page<TransformerDTO>>} Paginated list of transformers
   */
  @Get('/search')
  @Security(SECURITY_SCHEME, ['read:config'])
  search(
    @Query() type: 'standard' | 'custom' | undefined,
    @Query() inputType: OIBusDataType | undefined,
    @Query() outputType: OIBusDataType | undefined,
    @Query() page = 0,
    @Request() request: CustomExpressRequest
  ): Page<TransformerDTO> {
    const searchParams: TransformerSearchParam = {
      type,
      inputType,
      outputType,
      page: page ? parseInt(page.toString(), 10) : 0
    };

    const transformerService = request.services.transformerService;
    const result = transformerService.search(searchParams);

    return {
      content: result.content.map(transformer => toTransformerDTO(transformer, id => request.services.userService.getUserInfo(id))),
      totalElements: result.totalElements,
      size: result.size,
      number: result.number,
      totalPages: result.totalPages
    };
  }

  /**
   * Retrieves a complete list of all available transformers
   * @summary List all transformers
   * @returns {Promise<Array<TransformerDTO>>} Array of all transformer objects
   */
  @Get('/list')
  @Security(SECURITY_SCHEME, ['read:config'])
  list(@Request() request: CustomExpressRequest): Array<TransformerDTO> {
    const transformerService = request.services.transformerService;
    const result = transformerService.findAll();
    return result.map(element => toTransformerDTO(element, id => request.services.userService.getUserInfo(id)));
  }

  /**
   * Retrieves a specific transformer by its unique identifier
   * @summary Get transformer by ID
   * @returns {Promise<TransformerDTO>} The transformer object
   */
  @Get('/{transformerId}')
  @Security(SECURITY_SCHEME, ['read:config'])
  findById(@Path() transformerId: string, @Request() request: CustomExpressRequest): TransformerDTO {
    const transformerService = request.services.transformerService;
    return toTransformerDTO(transformerService.findById(transformerId), id => request.services.userService.getUserInfo(id));
  }

  /**
   * Creates a new data transformer with the provided configuration
   * @summary Create transformer
   * @param {CustomTransformerCommandDTO} command.body.required - Transformer configuration
   * @returns {Promise<TransformerDTO>} The created transformer
   */
  @Post('/')
  @Security(SECURITY_SCHEME, ['write:custom-code'])
  @SuccessResponse(201, 'Transformer created successfully')
  async create(@Body() command: CustomTransformerCommandDTO, @Request() request: CustomExpressRequest): Promise<CustomTransformerDTO> {
    const transformerService = request.services.transformerService;
    return toTransformerDTO(await transformerService.create(command, request.user.id), id =>
      request.services.userService.getUserInfo(id)
    ) as CustomTransformerDTO;
  }

  /**
   * Updates an existing custom transformer with new configuration
   * @summary Update transformer
   * @param {CustomTransformerCommandDTO} command.body.required - Updated transformer configuration
   */
  @Put('/{transformerId}')
  @Security(SECURITY_SCHEME, ['write:custom-code'])
  @SuccessResponse(204, 'Transformer updated successfully')
  async update(
    @Path() transformerId: string,
    @Body() command: CustomTransformerCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const transformerService = request.services.transformerService;
    await transformerService.update(transformerId, command, request.user.id);
  }

  /**
   * Deletes a transformer by its unique identifier
   * @summary Delete transformer
   */
  @Delete('/{transformerId}')
  @Security(SECURITY_SCHEME, ['write:custom-code'])
  @SuccessResponse(204, 'Transformer deleted successfully')
  async delete(@Path() transformerId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const transformerService = request.services.transformerService;
    await transformerService.delete(transformerId, request.user.id);
  }
}
