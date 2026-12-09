import { Body, Controller, Delete, Get, Path, Post, Put, Query, Request, Route, SuccessResponse, Tags } from '@tsoa/runtime';

import type {
  ScanModeCommandDTO,
  ScanModeDTO,
  ScanModeNextExecutionsDTO,
  ValidatedCronExpression
} from '../../../shared/model/api/scan-mode.model';
import type { ScanModeUsage } from '../../../shared/model/domain/scan-mode.model';

import type ScanModeService from '../../service/scan-mode.service';
import { toScanModeDTO } from '../../service/scan-mode.service';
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
  list(@Request() request: CustomExpressRequest): Array<ScanModeDTO> {
    const scanModeService: ScanModeService = request.services.scanModeService;
    return scanModeService.list().map(scanMode => toScanModeDTO(scanMode, id => request.services.userService.getUserInfo(id)));
  }

  /**
   * Retrieves what uses the scan modes: the items, item groups and configuration workflows of the souths, and the cache
   * of the norths and history queries
   * @summary List the usages of the scan modes
   * @returns {Array<ScanModeUsage>} The usages, by scan mode, south, north or history query and purpose
   */
  @Get('/usages')
  findAllUsages(@Request() request: CustomExpressRequest): Array<ScanModeUsage> {
    const scanModeService: ScanModeService = request.services.scanModeService;
    return scanModeService.findAllUsages();
  }

  /**
   * Retrieves the next executions of the scan modes: the ticks of their schedule their activation window lets through
   * @summary List the next executions of the scan modes
   * @param count How many executions to compute for each scan mode (1 to 10)
   * @returns {Array<ScanModeNextExecutionsDTO>} The next executions of each scan mode
   */
  @Get('/next-executions')
  findAllNextExecutions(@Query() count = 3, @Request() request: CustomExpressRequest): Array<ScanModeNextExecutionsDTO> {
    const scanModeService: ScanModeService = request.services.scanModeService;
    return scanModeService.findAllNextExecutions(Math.min(Math.max(Math.trunc(Number(count)) || 3, 1), 10));
  }

  /**
   * Retrieves a specific scan mode by its unique identifier
   * @summary Get scan mode
   * @returns {Promise<ScanModeDTO>} The scan mode object
   */
  @Get('/{scanModeId}')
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
  @SuccessResponse(204, 'Scan mode deleted successfully')
  delete(@Path() scanModeId: string, @Request() request: CustomExpressRequest): void {
    const scanModeService: ScanModeService = request.services.scanModeService;
    scanModeService.delete(scanModeId, request.user.id);
  }

  /**
   * Validates a cron expression to ensure it's properly formatted
   * @summary Validate cron expression
   * @returns {Promise<ValidatedCronExpression>} The cron validation with next execution times
   */
  @Post('/verify')
  verifyCron(@Body() command: { cron: string }, @Request() request: CustomExpressRequest): ValidatedCronExpression {
    const scanModeService: ScanModeService = request.services.scanModeService;
    return scanModeService.verifyCron(command);
  }
}
