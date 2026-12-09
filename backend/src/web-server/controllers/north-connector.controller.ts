import { Body, Controller, Delete, Get, Path, Post, Put, Query, Request, Route, SuccessResponse, Tags } from '@tsoa/runtime';

import type { NorthConnectorCommandDTO, NorthConnectorDTO, NorthConnectorLightDTO } from '../../../shared/model/api/north-connector.model';
import type { ServerTrustStateDTO, TrustServerIdentityCommandDTO } from '../../../shared/model/api/server-identity.model';
import type { TransformerDTOWithOptions } from '../../../shared/model/api/transformer.model';
import type { NorthConnectorManifest, OIBusNorthCategory, OIBusNorthType } from '../../../shared/model/connector/north-manifest.model';
import type { NorthSettings } from '../../../shared/model/connector/north-settings.model';
import type {
  CacheContentUpdateCommand,
  CacheSearchResult,
  DataFolderType,
  FileCacheContent,
  NorthConnectorMetrics,
  OIBusConnectionTestResult
} from '../../../shared/model/domain/engine.model';
import type { PresentedServerIdentity } from '../../../shared/model/domain/server-identity.model';

import type { NorthTransformerWithOptions } from '../../model/transformer.model';
import { OIBusTestingError, OIBusValidationError } from '../../model/types';
import type NorthService from '../../service/north.service';
import { toNorthConnectorDTO, toNorthConnectorLightDTO } from '../../service/north.service';
import type OIBusService from '../../service/oibus.service';
import { toServerTrustStateDTO } from '../../service/server-trust.utils';
import type { CustomExpressRequest } from '../express';

/**
 * @interface NorthConnectorType
 * @description North connector type information
 */
interface NorthConnectorType {
  /** North connector type ID */
  id: OIBusNorthType;
  /** Category of the north connector */
  category: OIBusNorthCategory;
  /** Whether this connector type is in beta */
  beta?: boolean;
  /** Supported types */
  types: Array<string>;
}

@Route('/api/north')
@Tags('North Connectors')
/**
 * @class NorthConnectorController
 * @description Endpoints for managing north connectors, transformers, and cache operations
 */
export class NorthConnectorController extends Controller {
  /**
   * Retrieves a list of all available north connector types
   * @summary List all north connector types
   * @returns {Array<NorthConnectorType>} Array of north connector type objects
   */
  @Get('/types')
  listManifest(@Request() request: CustomExpressRequest): Array<NorthConnectorType> {
    const northService = request.services.northService as NorthService;
    return northService.listManifest().map(manifest => ({
      id: manifest.id,
      category: manifest.category,
      beta: manifest.beta,
      types: manifest.types
    }));
  }

  /**
   * Retrieves a specific north connector manifest by its type
   * @summary Get north connector manifest
   * @returns {NorthConnectorManifest} The north connector manifest
   */
  @Get('/manifests/{type}')
  getManifest(@Path() type: string, @Request() request: CustomExpressRequest): NorthConnectorManifest {
    const northService = request.services.northService as NorthService;
    return northService.getManifest(type);
  }

  /**
   * Retrieves a list of all configured north connectors
   * @summary List all north connectors
   * @returns {Array<NorthConnectorLightDTO>} Array of north connector objects
   */
  @Get('/')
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
  @SuccessResponse(204, 'No Content')
  async start(@Path() northId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const northService = request.services.northService as NorthService;
    await northService.start(northId);
  }

  /**
   * Stops a north connector
   * @summary Stop north connector
   */
  @Post('/{northId}/stop')
  @SuccessResponse(204, 'No Content')
  async stop(@Path() northId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const northService = request.services.northService as NorthService;
    await northService.stop(northId);
  }

  /**
   * Retrieves the current metrics of a north connector
   * @summary Get north connector metrics
   * @returns {NorthConnectorMetrics} The north connector metrics
   */
  @Get('/{northId}/metrics')
  getMetrics(@Path() northId: string, @Request() request: CustomExpressRequest): NorthConnectorMetrics {
    const northService = request.services.northService as NorthService;
    return northService.getNorthMetric(northId);
  }

  /**
   * Resets all metrics for a north connector
   * @summary Reset north connector metrics
   */
  @Post('/{northId}/metrics/reset')
  @SuccessResponse(204, 'No Content')
  async resetMetrics(@Path() northId: string, @Request() request: CustomExpressRequest): Promise<void> {
    const oIBusService = request.services.oIBusService as OIBusService;
    await oIBusService.resetNorthMetrics(northId);
  }

  /**
   * Retrieves the trust of a north connector in the identity of its server, with the identity the connector refused at its
   * last connection (pending, until a user trusts it)
   * @summary Get the trust in the identity of the server
   */
  @Get('/{northId}/server-trust')
  getServerTrust(@Path() northId: string, @Request() request: CustomExpressRequest): ServerTrustStateDTO {
    const northService = request.services.northService as NorthService;
    return toServerTrustStateDTO(northService.getServerTrustState(northId), id => request.services.userService.getUserInfo(id));
  }

  /**
   * Trusts the identity the server of a north connector presents, when its fingerprint is the one given (as the connection
   * test showed it), and restarts the connector
   * @summary Trust the identity of the server
   */
  @Post('/{northId}/server-trust')
  @SuccessResponse(204, 'No Content')
  async trustServerIdentity(
    @Path() northId: string,
    @Body() command: TrustServerIdentityCommandDTO,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const northService = request.services.northService as NorthService;
    try {
      await northService.trustServerIdentity(northId, command.fingerprint, request.user.id);
    } catch (error: unknown) {
      throw error instanceof OIBusValidationError ? error : new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Retrieves the identity the server of a north connector presents with these settings, and how it compares with the
   * identity trusted, without connecting further (no credential is sent). Null when the connector does not check it
   * @summary Retrieve the identity of the server
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the connector, not saved yet
   */
  @Post('/{northId}/test/server-identity')
  async retrieveServerIdentity(
    @Path() northId: string,
    @Query() northType: OIBusNorthType,
    @Body() command: NorthSettings,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string
  ): Promise<PresentedServerIdentity | null> {
    const northService = request.services.northService as NorthService;
    try {
      return await northService.retrieveServerIdentity(northId, northType, command, trustedFingerprint ?? null);
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Tests the connection for a north connector. For a connector checking the identity of its server, the result carries the
   * identity the server presents, and the connection is only tested further when it is trusted
   * @summary Test north connection
   * @param trustedFingerprint The fingerprint of the identity of the server trusted in the form of the connector, not saved yet
   * @param withServerIdentity Whether to return the identity of a server not trusted, for the user to review it, instead of failing
   */
  @Post('/{northId}/test/connection')
  async testNorth(
    @Path() northId: string,
    @Query() northType: OIBusNorthType,
    @Body() command: NorthSettings,
    @Request() request: CustomExpressRequest,
    @Query() trustedFingerprint?: string,
    @Query() withServerIdentity?: boolean
  ): Promise<OIBusConnectionTestResult> {
    const northService = request.services.northService as NorthService;
    try {
      return await northService.testNorth(northId, northType, command, trustedFingerprint ?? null, withServerIdentity ?? false);
    } catch (error: unknown) {
      throw new OIBusTestingError((error as Error).message);
    }
  }

  /**
   * Adds or updates a transformer configuration for a north connector
   * @summary Add/edit transformer
   */
  @Post('/{northId}/transformers')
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
  @SuccessResponse(204, 'No Content')
  removeTransformer(@Path() northId: string, @Path() transformerId: string, @Request() request: CustomExpressRequest): void {
    const northService = request.services.northService as NorthService;
    northService.removeTransformer(northId, transformerId, request.user.id);
  }

  /**
   * Searches for files in the north connector cache
   * @summary Search files in cache, error and archive folders
   * @returns {Promise<CacheSearchResult>} The cache search result
   */
  @Get('/{northId}/cache/search')
  async searchCacheContent(
    @Path() northId: string,
    @Query() nameContains: string | undefined,
    @Query() start: string | undefined,
    @Query() end: string | undefined,
    @Query() maxNumberOfFilesReturned: number | undefined,
    @Request() request: CustomExpressRequest
  ): Promise<CacheSearchResult> {
    const engineService = request.services.oIBusService as OIBusService;
    return await engineService.searchCacheContent('north', northId, {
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
  @Get('/{northId}/cache/content/{filename}')
  async getCacheFileContent(
    @Path() northId: string,
    @Path() filename: string,
    @Query() folder: DataFolderType,
    @Request() request: CustomExpressRequest
  ): Promise<FileCacheContent> {
    const engineService = request.services.oIBusService as OIBusService;
    return await engineService.getFileFromCache('north', northId, folder, filename);
  }

  /**
   * Update cache content by moving or removing files from cache, archive and error folders
   * @summary Move or remove files from cache, error and archive folders
   */
  @Post('/{northId}/cache/update')
  @SuccessResponse(204, 'No Content')
  async updateCacheContent(
    @Path() northId: string,
    @Body() updateCommand: CacheContentUpdateCommand,
    @Request() request: CustomExpressRequest
  ): Promise<void> {
    const engineService = request.services.oIBusService as OIBusService;
    await engineService.updateCacheContent('north', northId, updateCommand);
  }
}
