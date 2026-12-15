import { Body, Controller, Delete, Get, Path, Post, Put, Request, Route, Security, SuccessResponse, Tags } from '@tsoa/runtime';

import type { ScanModeCommandDTO, ScanModeDTO } from '../../../shared/model/api/scan-mode.model';

import type ScanModeService from '../../service/scan-mode.service';
import { toScanModeDTO } from '../../service/scan-mode.service';
import { SECURITY_SCHEME } from '../authentication';
import type { CustomExpressRequest } from '../express';

@Route('/api/scan-modes')
@Tags('Scan Modes')
/**
 * Scan Mode Management API
 * @description Endpoints for managing scan modes used to schedule data collection and processing
 */
export class ScanModeController extends Controller {
  /**
   * Retrieves a list of all scan modes
   * @summary List all scan modes
   * @returns {Promise<Array<ScanModeDTO>>} Array of scan mode objects
   */
  @Get('/')
  @Security(SECURITY_SCHEME, ['read:config'])
  list(@Request() request: CustomExpressRequest): Array<ScanModeDTO> {
    const scanModeService: ScanModeService = request.services.scanModeService;
    return scanModeService.list().map(scanMode => toScanModeDTO(scanMode, id => request.services.userService.getUserInfo(id)));
  }

  /**
   * Retrieves a specific scan mode by its unique identifier
   * @summary Get scan mode
   * @returns {Promise<ScanModeDTO>} The scan mode object
   */
  @Get('/{scanModeId}')
  @Security(SECURITY_SCHEME, ['read:config'])
  findById(@Path() scanModeId: string, @Request() request: CustomExpressRequest): ScanModeDTO {
    const scanModeService: ScanModeService = request.services.scanModeService;
    return toScanModeDTO(scanModeService.findById(scanModeId), id => request.services.userService.getUserInfo(id));
  }

  /**
   * Creates a new scan mode with the provided configuration
   * @summary Create scan mode
   * @returns {Promise<ScanModeDTO>} The created scan mode
   */
  @Post('/')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(201, 'Scan mode created successfully')
  async create(@Body() command: ScanModeCommandDTO, @Request() request: CustomExpressRequest): Promise<ScanModeDTO> {
    const scanModeService: ScanModeService = request.services.scanModeService;
    return toScanModeDTO(await scanModeService.create(command, request.user.id), id => request.services.userService.getUserInfo(id));
  }

  /**
   * Updates an existing scan mode with new configuration
   * @summary Update scan mode
   */
  @Put('/{scanModeId}')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'Scan mode updated successfully')
  async update(@Path() scanModeId: string, @Body() command: ScanModeCommandDTO, @Request() request: CustomExpressRequest): Promise<void> {
    const scanModeService: ScanModeService = request.services.scanModeService;
    await scanModeService.update(scanModeId, command, request.user.id);
  }

  /**
   * Deletes a scan mode by its unique identifier
   * @summary Delete scan mode
   */
  @Delete('/{scanModeId}')
  @Security(SECURITY_SCHEME, ['write:data-flow'])
  @SuccessResponse(204, 'Scan mode deleted successfully')
  delete(@Path() scanModeId: string, @Request() request: CustomExpressRequest): void {
    const scanModeService: ScanModeService = request.services.scanModeService;
    scanModeService.delete(scanModeId, request.user.id);
  }
}
