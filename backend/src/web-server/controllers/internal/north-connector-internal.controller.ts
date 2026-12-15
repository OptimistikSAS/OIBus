import { Body, Controller, Get, Hidden, Path, Post, Query, Request, Route, SuccessResponse } from '@tsoa/runtime';

import type { NorthConnectorManifest, OIBusNorthCategory, OIBusNorthType } from '../../../../shared/model/connector/north-manifest.model';
import type { NorthSettings } from '../../../../shared/model/connector/north-settings.model';
import type {
  CacheContentUpdateCommand,
  CacheSearchResult,
  DataFolderType,
  FileCacheContent,
  OIBusConnectionTestResult
} from '../../../../shared/model/domain/engine.model';
import type { PresentedServerIdentity } from '../../../../shared/model/domain/server-identity.model';
import type { ServerTrustStateDTO, TrustServerIdentityCommandDTO } from '../../../../shared/model/internal/server-identity.model';

import { OIBusTestingError, OIBusValidationError } from '../../../model/types';
import type NorthService from '../../../service/north.service';
import type OIBusService from '../../../service/oibus.service';
import { toServerTrustStateDTO } from '../../../service/server-trust.utils';
import type { CustomExpressRequest } from '../../express';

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

@Route('/internal/api/north')
@Hidden()
/**
 * @class NorthConnectorInternalController
 * @description Endpoints the web UI uses for the North connectors: an internal API, changing without notice
 */
export class NorthConnectorInternalController extends Controller {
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
}
