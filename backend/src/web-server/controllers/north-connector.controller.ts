import { Body, Controller, Delete, Get, Path, Post, Put, Query, Request, Route, Security, SuccessResponse, Tags } from '@tsoa/runtime';

import type { NorthConnectorCommandDTO, NorthConnectorDTO, NorthConnectorLightDTO } from '../../../shared/model/api/north-connector.model';
import type { TransformerDTOWithOptions } from '../../../shared/model/api/transformer.model';
import type { NorthConnectorMetrics } from '../../../shared/model/domain/engine.model';

import type { NorthTransformerWithOptions } from '../../model/transformer.model';
import type NorthService from '../../service/north.service';
import { toNorthConnectorDTO, toNorthConnectorLightDTO } from '../../service/north.service';
import { SECURITY_SCHEME } from '../authentication';
import type { CustomExpressRequest } from '../express';

@Route('/api/north')
@Tags('North Connectors')
/**
 * @class NorthConnectorController
 * @description Endpoints for managing north connectors, transformers, and cache operations
 */
export class NorthConnectorController extends Controller {
  /**
   * Retrieves a list of all configured north connectors
   * @summary List all north connectors
   * @returns {Array<NorthConnectorLightDTO>} Array of north connector objects
   */
  @Get('/')
  @Security(SECURITY_SCHEME, ['read:config'])
  list(@Request() request: CustomExpressRequest): Array<NorthConnectorLightDTO> {
    const northService = request.services.northService as NorthService;
    const northConnectors = northService.list();
    return northConnectors.map(connector => toNorthConnectorLightDTO(connector, id => request.services.userService.getUserInfo(id)));
  }

  /**
   * Retrieves a specific north connector by its unique identifier
   * @summary Get north connector by ID
   * @returns {NorthConnectorDTO} The north connector object
   */
  @Get('/{northId}')
  @Security(SECURITY_SCHEME, ['read:config'])
  findById(@Path() northId: string, @Request() request: CustomExpressRequest): NorthConnectorDTO {
    const northService = request.services.northService as NorthService;
    return toNorthConnectorDTO(
      northService.findById(northId),
      id => request.services.userService.getUserInfo(id),
      id => request.services.certificateService.findEntry(id)
    ) as NorthConnectorDTO;
  }

  /**
   * Creates a new north connector with the provided configuration
   * @summary Create north connector
   * @returns {Promise<NorthConnectorDTO>} The created north connector
   */
  @Post('/')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(201, 'Created')
  async create(
    @Body() command: NorthConnectorCommandDTO,
    @Query() duplicate: string | undefined,
    @Request() request: CustomExpressRequest
  ): Promise<NorthConnectorDTO> {
    const northService = request.services.northService as NorthService;
    return toNorthConnectorDTO(
      await northService.create(command, duplicate || null, request.user.id),
      id => request.services.userService.getUserInfo(id),
      id => request.services.certificateService.findEntry(id)
    ) as NorthConnectorDTO;
  }

  /**
   * Updates an existing north connector configuration
   * @summary Update north connector
   */
  @Put('/{northId}')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async update(
    @Path() northId: string,
    @Body() command: NorthConnectorCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const northService = request.services.northService as NorthService;
    await northService.update(northId, command, request.user.id);
  }

  /**
   * Deletes a north connector by its ID
   * @summary Delete north connector
   */
  @Delete('/{northId}')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  async delete(@Path() northId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const northService = request.services.northService as NorthService;
    await northService.delete(northId, request.user.id);
  }

  /**
   * Starts a north connector
   * @summary Start north connector
   */
  @Post('/{northId}/start')
  @Security(SECURITY_SCHEME, ['operate:oibus'])
  @SuccessResponse(204, 'No Content')
  async start(@Path() northId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const northService = request.services.northService as NorthService;
    await northService.start(northId, request.user.id);
  }

  /**
   * Stops a north connector
   * @summary Stop north connector
   */
  @Post('/{northId}/stop')
  @Security(SECURITY_SCHEME, ['operate:oibus'])
  @SuccessResponse(204, 'No Content')
  async stop(@Path() northId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const northService = request.services.northService as NorthService;
    await northService.stop(northId, request.user.id);
  }

  /**
   * Retrieves the current metrics of a north connector
   * @summary Get north connector metrics
   * @returns {NorthConnectorMetrics} The north connector metrics
   */
  @Get('/{northId}/metrics')
  @Security(SECURITY_SCHEME, ['read:metrics'])
  getMetrics(@Path() northId: string, @Request() request: CustomExpressRequest): NorthConnectorMetrics {
    const northService = request.services.northService as NorthService;
    return northService.getNorthMetric(northId);
  }

  /**
   * Adds or updates a transformer configuration for a north connector
   * @summary Add/edit transformer
   */
  @Post('/{northId}/transformers')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  addOrEditTransformer(
    @Path() northId: string,
    @Body() command: TransformerDTOWithOptions,
    @Request() request: CustomExpressRequest
  ): void {
    const northService = request.services.northService as NorthService;
    northService.addOrEditTransformer(northId, command as unknown as NorthTransformerWithOptions, request.user.id);
  }

  /**
   * Remove a transformer from a north connector
   * @summary Remove transformer
   */
  @Delete('/{northId}/transformers/{transformerId}')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'No Content')
  removeTransformer(@Path() northId: string, @Path() transformerId: string, @Request() request: CustomExpressRequest): void {
    const northService = request.services.northService as NorthService;
    northService.removeTransformer(northId, transformerId, request.user.id);
  }
}
